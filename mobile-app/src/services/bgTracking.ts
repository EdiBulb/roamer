import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Area, Coordinate, CoverageMap, TracePoint } from '../types';
import { loadAreaFromDisk } from './areaStorage';
import { streetsOfArea } from './matching';
import { Fix } from './gpsFilter';
import { AreaContext, TrackerState, markResumed, newTrackerState, trackFix } from './runTracker';
import { appendGpsLog, flushGpsLog, startGpsLog } from './gpsLog';

export const LOCATION_TASK = 'roamer-location-task';

// AsyncStorage keys shared between background task context and React UI.
// Both contexts live in separate JS environments when backgrounded,
// so AsyncStorage is the only safe cross-context communication channel.
const K = {
  areaId:     '@roamer/bg_area_id',
  startTime:  '@roamer/bg_start_time',
  pausedMs:   '@roamer/bg_paused_ms',
  pauseStart: '@roamer/bg_pause_start',
  isPaused:   '@roamer/bg_is_paused',
  // When the run was last resumed after a pause. The tracker starts a new stretch when it
  // sees a value it has not handled yet.
  resumedAt:  '@roamer/bg_resumed_at',
  // The tracker's whole state (route, distance, covered streets) — see runTracker.ts.
  // Only the tracker writes it.
  state:      '@roamer/bg_state',
};
// Written by earlier versions; removed along with the rest when a run's state is cleared.
const LEGACY_KEYS = [
  '@roamer/bg_zone_hits', '@roamer/bg_coverage', '@roamer/bg_colored_ids', '@roamer/bg_gps_trace',
  '@roamer/bg_covered_m', '@roamer/bg_last_coord', '@roamer/bg_last_time', '@roamer/bg_speed_rejects',
];

// The area being run in, prepared for matching once per run.
let areaContext: { id: string; context: AreaContext } | null = null;

function contextFor(area: Area): AreaContext {
  return { streets: streetsOfArea(area), done: new Set(area.coloredSegmentIds), prior: area.coverage ?? {} };
}

async function getAreaContext(areaId: string | null): Promise<AreaContext | null> {
  if (!areaId) return null;
  if (areaContext?.id !== areaId) {
    const area = await loadAreaFromDisk(areaId);
    areaContext = area ? { id: areaId, context: contextFor(area) } : null;
  }
  return areaContext?.context ?? null;
}

// Fixes are handled strictly one after another. Each one reads the run's state, changes it
// and writes it back; two overlapping would have the second overwrite the first.
let queue: Promise<unknown> = Promise.resolve();
function inOrder<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => {});
  return run;
}

// What is stored under K.state: the tracker's state plus the last resume it has acted on.
interface StoredState extends TrackerState { seenResume?: string }

// The state of the run in progress, kept in memory so that it is not read back and parsed for
// every GPS fix (it holds the whole route). It is tied to the run's start time: if storage
// says a different run is in progress, the copy is stale and is read again.
let memory: { startTime: string; state: StoredState } | null = null;

async function loadState(startTime: string): Promise<StoredState> {
  if (memory?.startTime === startTime) return memory.state;
  const raw = await AsyncStorage.getItem(K.state);
  const state: StoredState = raw ? JSON.parse(raw) : newTrackerState();
  memory = { startTime, state };
  return state;
}

async function saveState(startTime: string, state: StoredState): Promise<void> {
  memory = { startTime, state };
  await AsyncStorage.setItem(K.state, JSON.stringify(state));
}

export interface FixMeta {
  accuracy?: number | null; // the phone's own error estimate, in metres
  timestamp?: number;       // when the fix was taken (ms since epoch)
  speed?: number | null;    // as reported by the phone, m/s (only written to the GPS log)
}

export function processLocationUpdate(coord: Coordinate, meta: FixMeta = {}): Promise<void> {
  return inOrder(async () => {
    const results = await AsyncStorage.multiGet([K.startTime, K.isPaused, K.areaId, K.resumedAt]);
    const get = (key: string) => results.find(([k]) => k === key)?.[1] ?? null;

    // A fix can still arrive just after the run was finished and its state cleared.
    const startTime = get(K.startTime);
    if (!startTime) return;
    if (get(K.isPaused) === 'true') return;

    const fix: Fix = { coord, timeMs: meta.timestamp ?? Date.now(), accuracyM: meta.accuracy, speedMps: meta.speed };
    const state = await loadState(startTime);
    const resumedAt = get(K.resumedAt) ?? undefined;
    if (resumedAt !== state.seenResume) {
      markResumed(state);
      state.seenResume = resumedAt;
    }
    const area = await getAreaContext(get(K.areaId) || null);
    const decision = trackFix(state, fix, area);

    if (decision !== 'hold' && decision !== 'reject-accuracy') await saveState(startTime, state);
    await appendGpsLog({ ...coord, timeMs: fix.timeMs, accuracyM: meta.accuracy, speedMps: meta.speed }, decision);
  });
}

// defineTask MUST be called at module load time (not inside a component or function).
// When this file is imported by App.tsx, this line runs before any component mounts,
// registering the task with the OS so it can fire even when the app is backgrounded.
TaskManager.defineTask(LOCATION_TASK, async ({ data, error }: TaskManager.TaskManagerTaskBody) => {
  if (error) { console.error('[BG] location task error:', error.message); return; }
  const { locations } = data as { locations: Location.LocationObject[] };
  for (const loc of locations) {
    await processLocationUpdate(
      { latitude: loc.coords.latitude, longitude: loc.coords.longitude },
      { accuracy: loc.coords.accuracy, timestamp: loc.timestamp, speed: loc.coords.speed },
    );
  }
});

// ── Public API ────────────────────────────────────────────────────────────────

// How often the phone is asked for a position. The tracker itself decides which of these
// positions are far enough apart to count (see gpsFilter.ts), so asking often costs little
// and keeps corners from being cut.
export const WATCH_OPTIONS = {
  accuracy: Location.Accuracy.BestForNavigation,
  timeInterval: 1000,
  distanceInterval: 3,
};

const TRACKING_OPTIONS = {
  ...WATCH_OPTIONS,
  showsBackgroundLocationIndicator: true,
  foregroundService: {
    notificationTitle: 'Roamer is tracking your run',
    notificationBody: 'Tap to return to the app',
    notificationColor: '#4CAF50',
  },
};

export interface StartFix {
  coord: Coordinate;
  accuracyM?: number | null;
}

// Returns true if the OS background task started successfully (screen-off tracking OK).
// Returns false if startLocationUpdatesAsync failed — caller should fall back to watchPositionAsync.
// area is null when the user runs without an Area — the run is still tracked (trace, distance),
// there are just no segments to color.
// `first` is where the runner is standing, if the screen already has a live position. It goes
// through the same checks as every other fix; when there is none (or it is too inaccurate),
// the run simply starts at the first position the tracker accepts.
export async function startBackgroundTracking(area: Area | null, first: StartFix | null): Promise<boolean> {
  const now = Date.now();
  await inOrder(async () => {
    areaContext = area ? { id: area.id, context: contextFor(area) } : null;
    const state: StoredState = newTrackerState();
    await startGpsLog(now, area?.id ?? null);
    if (first) {
      const fix: Fix = { coord: first.coord, timeMs: now, accuracyM: first.accuracyM };
      const decision = trackFix(state, fix, areaContext?.context ?? null);
      await appendGpsLog({ ...first.coord, timeMs: now, accuracyM: first.accuracyM }, decision);
    }
    await AsyncStorage.multiRemove([...LEGACY_KEYS, K.pauseStart, K.resumedAt]);
    await AsyncStorage.multiSet([
      [K.areaId,     area?.id ?? ''],
      [K.startTime,  String(now)],
      [K.pausedMs,   '0'],
      [K.isPaused,   'false'],
    ]);
    await saveState(String(now), state);
  });

  try {
    await Location.startLocationUpdatesAsync(LOCATION_TASK, TRACKING_OPTIONS);
    return true;
  } catch {
    // Device rejected background task (strict permission model). Caller will fall back
    // to watchPositionAsync which keeps tracking while the screen is on.
    return false;
  }
}

export function pauseBackgroundTracking(): Promise<void> {
  return inOrder(async () => {
    await AsyncStorage.multiSet([
      [K.isPaused,   'true'],
      [K.pauseStart, String(Date.now())],
    ]);
  });
}

export function resumeBackgroundTracking(): Promise<void> {
  return inOrder(async () => {
    const [pauseStartRaw, pausedMsRaw] = await Promise.all([
      AsyncStorage.getItem(K.pauseStart),
      AsyncStorage.getItem(K.pausedMs),
    ]);
    const pausedSoFar = pausedMsRaw ? parseInt(pausedMsRaw) : 0;
    const now = Date.now();
    const additionalPause = pauseStartRaw ? now - parseInt(pauseStartRaw) : 0;
    // The ground between where the user paused and where they resumed is not part of the run:
    // the tracker starts a new stretch at the next position.
    await AsyncStorage.multiSet([
      [K.resumedAt, String(now)],
      [K.pausedMs,  String(pausedSoFar + additionalPause)],
      [K.isPaused,  'false'],
    ]);
    await AsyncStorage.removeItem(K.pauseStart);
  });
}

export async function stopBackgroundTracking(): Promise<void> {
  try {
    const isRunning = await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK);
    if (isRunning) await Location.stopLocationUpdatesAsync(LOCATION_TASK);
  } catch {
    // Safe to ignore — task may not have started (e.g. permission denied)
  }
  // Let any fix that is still being handled finish, so the final numbers include it.
  await inOrder(async () => { await flushGpsLog(); });
}

export interface BgState {
  // Streets this run has completed so far.
  coloredIds: Set<string>;
  // Everything this run has covered, street by street.
  coverage: CoverageMap;
  gpsTrace: TracePoint[];
  coveredKm: number;
  // The distance again, from the phone's speed readings (recorded for comparison only).
  speedKm: number;
  elapsedSeconds: number;
  isPaused: boolean;
}

// `untilLastFix` measures the run's time up to its last recorded position instead of up to
// now — used when the tracker stopped on its own some unknown time ago.
export async function readBgState(options: { untilLastFix?: boolean } = {}): Promise<BgState> {
  const results = await AsyncStorage.multiGet([K.startTime, K.pausedMs, K.isPaused, K.pauseStart]);
  const get = (key: string) => results.find(([k]) => k === key)?.[1] ?? null;

  const startRaw = get(K.startTime);
  let state: TrackerState = newTrackerState();
  if (startRaw) {
    // Prefer the copy in memory (it is the same object the tracker updates) over parsing the
    // stored one, which is only needed when the tracker runs in another JS context.
    if (memory?.startTime === startRaw) state = memory.state;
    else {
      const raw = await AsyncStorage.getItem(K.state);
      if (raw) state = JSON.parse(raw);
    }
  }
  const isPaused = get(K.isPaused) === 'true';
  const now = Date.now();
  const startTime = startRaw ? parseInt(startRaw) : now;
  const end = options.untilLastFix ? Math.max(startTime, state.last?.timeMs ?? startTime) : now;
  let pausedMs = get(K.pausedMs) ? parseInt(get(K.pausedMs)!) : 0;
  // pausedMs only includes completed pauses. If a pause is still in progress (e.g. the
  // user finishes the run while paused), exclude it too.
  if (isPaused && get(K.pauseStart)) {
    pausedMs += Math.max(0, end - parseInt(get(K.pauseStart)!));
  }
  const elapsedSeconds = Math.max(0, Math.floor((end - startTime - pausedMs) / 1000));

  return {
    coloredIds: new Set(state.completed),
    // Copies, so the screen never holds on to arrays the tracker keeps changing.
    coverage: { ...state.coverage },
    gpsTrace: [...state.trace],
    coveredKm: state.distanceM / 1000,
    speedKm: (state.speedDistanceM ?? state.distanceM) / 1000,
    elapsedSeconds,
    isPaused,
  };
}

export async function clearBgState(): Promise<void> {
  await inOrder(async () => {
    memory = null;
    await AsyncStorage.multiRemove([...Object.values(K), ...LEGACY_KEYS]);
  });
}

// ── Run interrupted by the app being closed ───────────────────────────────────
// Android can close the app's screen while a run is in progress (memory pressure, the user
// swiping it away). The run's state is still in storage; this tells the UI what to do with it.

export interface UnfinishedRun {
  areaId: string | null;
  isPaused: boolean;
  // true: the OS is still delivering locations — carry on as if nothing happened.
  // false: tracking died too — the run can only be wrapped up with what was recorded.
  trackingAlive: boolean;
}

export async function getUnfinishedRun(): Promise<UnfinishedRun | null> {
  const results = await AsyncStorage.multiGet([K.startTime, K.isPaused, K.areaId]);
  const get = (key: string) => results.find(([k]) => k === key)?.[1] ?? null;
  if (!get(K.startTime)) return null;

  let trackingAlive = false;
  try {
    trackingAlive = await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK);
  } catch {
    trackingAlive = false;
  }
  return { areaId: get(K.areaId) || null, isPaused: get(K.isPaused) === 'true', trackingAlive };
}

// ── Finished-but-unsaved run ──────────────────────────────────────────────────
// Kept on disk between "End Run" and "Save" so the summary screen can be restored
// if the app is closed before the user saves.

const PENDING_RUN_KEY = '@roamer/pending_run';

export interface PendingRun {
  gpsTrace: TracePoint[];
  coveredKm: number;
  elapsedSeconds: number;
  coloredIds: string[];
  coverage?: CoverageMap;
  areaId: string | null;
}

export async function savePendingRun(run: PendingRun): Promise<void> {
  await AsyncStorage.setItem(PENDING_RUN_KEY, JSON.stringify(run));
}

export async function loadPendingRun(): Promise<PendingRun | null> {
  try {
    const raw = await AsyncStorage.getItem(PENDING_RUN_KEY);
    return raw ? (JSON.parse(raw) as PendingRun) : null;
  } catch {
    return null;
  }
}

export async function clearPendingRun(): Promise<void> {
  await AsyncStorage.removeItem(PENDING_RUN_KEY);
}
