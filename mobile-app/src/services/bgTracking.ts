import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Area, Coordinate } from '../types';
import { loadAreaFromDisk } from './areaStorage';
import { XY, haversineM, makeProjector } from '../utils/geo';
import { CoverageMap, LiveSegment, applyFix, prepareLiveSegments } from './matching';
import { judgeFix, thinTrace } from './gpsFilter';

export const LOCATION_TASK = 'roamer-location-task';

// AsyncStorage keys shared between background task context and React UI.
// Both contexts live in separate JS environments when backgrounded,
// so AsyncStorage is the only safe cross-context communication channel.
const K = {
  areaId:       '@roamer/bg_area_id',
  coverage:     '@roamer/bg_coverage',
  coloredIds:   '@roamer/bg_colored_ids',
  gpsTrace:     '@roamer/bg_gps_trace',
  coveredM:     '@roamer/bg_covered_m',
  startTime:    '@roamer/bg_start_time',
  pausedMs:     '@roamer/bg_paused_ms',
  pauseStart:   '@roamer/bg_pause_start',
  lastCoord:    '@roamer/bg_last_coord',
  lastTime:     '@roamer/bg_last_time',
  speedRejects: '@roamer/bg_speed_rejects',
  isPaused:     '@roamer/bg_is_paused',
};
// Written by earlier versions; removed along with the rest when a run's state is cleared.
const LEGACY_KEYS = ['@roamer/bg_zone_hits'];

// The area being run in, loaded from its file once per run instead of being copied
// into AsyncStorage and re-parsed on every GPS update. Its streets are pre-sampled for
// matching the first time a fix arrives.
let runArea: Area | null = null;
let liveSegments: LiveSegment[] | null = null;
let project: ((c: Coordinate) => XY) | null = null;

async function loadRunArea(areaId: string | null): Promise<void> {
  if (!areaId) {
    runArea = null;
    liveSegments = null;
    project = null;
    return;
  }
  if (runArea?.id !== areaId) {
    runArea = await loadAreaFromDisk(areaId);
    liveSegments = null;
  }
  if (runArea && !liveSegments) {
    project = makeProjector(runArea.center.latitude);
    liveSegments = prepareLiveSegments(runArea.segments, project);
  }
}

export interface FixMeta {
  accuracy?: number | null; // the phone's own error estimate, in metres
  timestamp?: number;       // when the fix was taken (ms since epoch)
}

export async function processLocationUpdate(coord: Coordinate, meta: FixMeta = {}): Promise<void> {
  const results = await AsyncStorage.multiGet([
    K.areaId, K.coverage, K.coloredIds, K.gpsTrace, K.coveredM,
    K.lastCoord, K.lastTime, K.speedRejects, K.isPaused, K.startTime,
  ]);
  const get = (key: string) => results.find(([k]) => k === key)?.[1] ?? null;

  // A fix can still arrive just after the run was finished and its state cleared.
  if (!get(K.startTime)) return;
  if (get(K.isPaused) === 'true') return;

  const lastCoord: Coordinate | null = get(K.lastCoord) ? JSON.parse(get(K.lastCoord)!) : null;
  const lastTime = Number(get(K.lastTime)) || 0;
  const speedRejects = Number(get(K.speedRejects)) || 0;
  const timeMs = meta.timestamp ?? Date.now();

  const decision = judgeFix(
    lastCoord ? { coord: lastCoord, timeMs: lastTime } : null,
    { coord, timeMs, accuracyM: meta.accuracy },
    speedRejects,
  );
  if (decision === 'reject-accuracy') return;
  if (decision === 'reject-speed') {
    await AsyncStorage.setItem(K.speedRejects, String(speedRejects + 1));
    return;
  }
  // 'restart' continues from the new position without joining it to the old one.
  const previous = decision === 'accept' ? lastCoord : null;

  const coverage: CoverageMap = get(K.coverage) ? JSON.parse(get(K.coverage)!) : {};
  const painted = new Set<string>(get(K.coloredIds) ? JSON.parse(get(K.coloredIds)!) : []);
  const gpsTrace: Coordinate[] = get(K.gpsTrace) ? JSON.parse(get(K.gpsTrace)!) : [];
  let coveredM = get(K.coveredM) ? parseFloat(get(K.coveredM)!) : 0;

  await loadRunArea(get(K.areaId) || null);
  if (liveSegments && project) {
    applyFix(liveSegments, coverage, painted, project(coord), previous ? project(previous) : null);
  }

  if (previous) coveredM += haversineM(previous, coord);
  gpsTrace.push(coord);

  await AsyncStorage.multiSet([
    [K.coverage,     JSON.stringify(coverage)],
    [K.coloredIds,   JSON.stringify([...painted])],
    [K.gpsTrace,     JSON.stringify(thinTrace(gpsTrace))],
    [K.coveredM,     String(coveredM)],
    [K.lastCoord,    JSON.stringify(coord)],
    [K.lastTime,     String(timeMs)],
    [K.speedRejects, '0'],
  ]);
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
      { accuracy: loc.coords.accuracy, timestamp: loc.timestamp },
    );
  }
});

// ── Public API ────────────────────────────────────────────────────────────────

// Returns true if the OS background task started successfully (screen-off tracking OK).
// Returns false if startLocationUpdatesAsync failed — caller should fall back to watchPositionAsync.
// area is null when the user runs without an Area — the run is still tracked (trace, distance),
// there are just no segments to color.
export async function startBackgroundTracking(area: Area | null, firstCoord: Coordinate): Promise<boolean> {
  runArea = area;
  liveSegments = null;
  const now = Date.now();
  await AsyncStorage.multiSet([
    [K.areaId,       area?.id ?? ''],
    [K.coverage,     '{}'],
    [K.coloredIds,   '[]'],
    [K.gpsTrace,     JSON.stringify([firstCoord])],
    [K.coveredM,     '0'],
    [K.startTime,    String(now)],
    [K.pausedMs,     '0'],
    [K.lastCoord,    JSON.stringify(firstCoord)],
    [K.lastTime,     String(now)],
    [K.speedRejects, '0'],
    [K.isPaused,     'false'],
  ]);

  try {
    await Location.startLocationUpdatesAsync(LOCATION_TASK, {
      accuracy: Location.Accuracy.BestForNavigation,
      timeInterval: 2000,
      distanceInterval: 10,
      showsBackgroundLocationIndicator: true,
      foregroundService: {
        notificationTitle: 'Roamer is tracking your run',
        notificationBody: 'Tap to return to the app',
        notificationColor: '#4CAF50',
      },
    });
    return true;
  } catch {
    // Device rejected background task (strict permission model). Caller will fall back
    // to watchPositionAsync which keeps tracking while the screen is on.
    return false;
  }
}

export async function pauseBackgroundTracking(): Promise<void> {
  await AsyncStorage.multiSet([
    [K.isPaused,   'true'],
    [K.pauseStart, String(Date.now())],
  ]);
}

export async function resumeBackgroundTracking(): Promise<void> {
  const [pauseStartRaw, pausedMsRaw] = await Promise.all([
    AsyncStorage.getItem(K.pauseStart),
    AsyncStorage.getItem(K.pausedMs),
  ]);
  const pausedSoFar = pausedMsRaw ? parseInt(pausedMsRaw) : 0;
  const additionalPause = pauseStartRaw ? Date.now() - parseInt(pauseStartRaw) : 0;
  // Drop the last known position so the gap between where the user paused and where
  // they resumed is not counted as distance run.
  await AsyncStorage.removeItem(K.lastCoord);
  await AsyncStorage.multiSet([
    [K.pausedMs, String(pausedSoFar + additionalPause)],
    [K.isPaused, 'false'],
  ]);
}

export async function stopBackgroundTracking(): Promise<void> {
  try {
    const isRunning = await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK);
    if (isRunning) await Location.stopLocationUpdatesAsync(LOCATION_TASK);
  } catch {
    // Safe to ignore — task may not have started (e.g. permission denied)
  }
}

export interface BgState {
  coloredIds: Set<string>;
  gpsTrace: Coordinate[];
  coveredKm: number;
  elapsedSeconds: number;
  isPaused: boolean;
}

// `untilLastFix` measures the run's time up to its last recorded position instead of up to
// now — used when the tracker stopped on its own some unknown time ago.
export async function readBgState(options: { untilLastFix?: boolean } = {}): Promise<BgState> {
  const results = await AsyncStorage.multiGet([
    K.coloredIds, K.gpsTrace, K.coveredM, K.startTime, K.pausedMs, K.isPaused, K.pauseStart, K.lastTime,
  ]);
  const get = (key: string) => results.find(([k]) => k === key)?.[1] ?? null;

  const coloredIds = new Set<string>(get(K.coloredIds) ? JSON.parse(get(K.coloredIds)!) : []);
  const gpsTrace: Coordinate[] = get(K.gpsTrace) ? JSON.parse(get(K.gpsTrace)!) : [];
  const coveredKm = get(K.coveredM) ? parseFloat(get(K.coveredM)!) / 1000 : 0;
  const isPaused = get(K.isPaused) === 'true';
  const now = Date.now();
  const startTime = get(K.startTime) ? parseInt(get(K.startTime)!) : now;
  const lastTime = get(K.lastTime) ? parseInt(get(K.lastTime)!) : now;
  const end = options.untilLastFix ? Math.max(startTime, lastTime) : now;
  let pausedMs = get(K.pausedMs) ? parseInt(get(K.pausedMs)!) : 0;
  // pausedMs only includes completed pauses. If a pause is still in progress (e.g. the
  // user finishes the run while paused), exclude it too.
  if (isPaused && get(K.pauseStart)) {
    pausedMs += Math.max(0, end - parseInt(get(K.pauseStart)!));
  }
  const elapsedSeconds = Math.max(0, Math.floor((end - startTime - pausedMs) / 1000));

  return { coloredIds, gpsTrace, coveredKm, elapsedSeconds, isPaused };
}

export async function clearBgState(): Promise<void> {
  await AsyncStorage.multiRemove([...Object.values(K), ...LEGACY_KEYS]);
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
  gpsTrace: Coordinate[];
  coveredKm: number;
  elapsedSeconds: number;
  coloredIds: string[];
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
