import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import * as Speech from 'expo-speech';
import { Area, Coordinate, CoverageMap, TracePoint } from '../types';
import { isPointInPolygon } from '../utils/geo';
import { Units } from '../utils/format';
import { loadAreaFromDisk } from './areaStorage';
import { streetsOfArea } from './matching';
import { Fix, GpsSignal, gpsSignal } from './gpsFilter';
import { AreaContext, TrackerState, currentSpeedMps, markPaused, markResumed, newTrackerState, trackFix } from './runTracker';
import { appendGpsLog, flushGpsLog, startGpsLog } from './gpsLog';
import { BACK_IN_AREA, LEFT_AREA, distanceAnnouncement, unitMetres } from './runAnnouncer';
import { note, report } from './diagnostics';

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
  // How this run is set up (auto-pause, voice, units) — see RunOptions.
  options:    '@roamer/bg_options',
  // The time (on the fixes' clock) of the last fix handled, written every half minute or so.
  // The state above is only written when a fix counts, so after a restart it can be minutes
  // behind for a runner who was standing still.
  heard:      '@roamer/bg_heard',
  // The latest stretch in which no fix arrived at all — see noteHeard.
  gap:        '@roamer/bg_gap',
};
// Written by earlier versions; removed along with the rest when a run's state is cleared.
const LEGACY_KEYS = [
  '@roamer/bg_zone_hits', '@roamer/bg_coverage', '@roamer/bg_colored_ids', '@roamer/bg_gps_trace',
  '@roamer/bg_covered_m', '@roamer/bg_last_coord', '@roamer/bg_last_time', '@roamer/bg_speed_rejects',
];

// The area being run in, prepared for matching once per run.
interface RunArea { id: string; context: AreaContext; polygon: Coordinate[] | null }
let areaContext: RunArea | null = null;

function runAreaFor(area: Area): RunArea {
  return {
    id: area.id,
    context: { streets: streetsOfArea(area), done: new Set(area.coloredSegmentIds), prior: area.coverage ?? {} },
    polygon: area.polygon && area.polygon.length >= 3 ? area.polygon : null,
  };
}

async function getRunArea(areaId: string | null): Promise<RunArea | null> {
  if (!areaId) return null;
  if (areaContext?.id !== areaId) {
    const area = await loadAreaFromDisk(areaId);
    areaContext = area ? runAreaFor(area) : null;
  }
  return areaContext;
}

// ── How a run is set up ───────────────────────────────────────────────────────
// Read from the settings when the run starts (and again if they change during it). Stored
// with the run because the tracker may be running with no screen to ask.

export interface RunOptions {
  // Time spent standing still does not count towards the run's time.
  autoPause: boolean;
  // Speak every kilometre/mile and when leaving or re-entering the area.
  voice: boolean;
  units: Units;
}

export const DEFAULT_RUN_OPTIONS: RunOptions = { autoPause: true, voice: true, units: 'km' };

function parseOptions(raw: string | null): RunOptions {
  if (!raw) return DEFAULT_RUN_OPTIONS;
  try {
    return { ...DEFAULT_RUN_OPTIONS, ...(JSON.parse(raw) as Partial<RunOptions>) };
  } catch {
    return DEFAULT_RUN_OPTIONS;
  }
}

export async function setRunOptions(options: RunOptions): Promise<void> {
  await AsyncStorage.setItem(K.options, JSON.stringify(options));
}

// Fixes are handled strictly one after another. Each one reads the run's state, changes it
// and writes it back; two overlapping would have the second overwrite the first.
let queue: Promise<unknown> = Promise.resolve();
function inOrder<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => {});
  return run;
}

// What is stored under K.state: the tracker's state, the last resume it has acted on, and what
// has been announced so far.
interface StoredState extends TrackerState {
  seenResume?: string;
  // Whole kilometres/miles already spoken.
  announced?: number;
  // Whether the runner was inside the area at the last counted fix, and when leaving or
  // returning was last spoken.
  inside?: boolean | null;
  boundarySpokenMs?: number;
  // How far the phone's clock runs ahead of the clock the fixes are stamped with (see noteLag).
  lagMs?: number;
  lagCandidate?: number;
}

// ── Two clocks ────────────────────────────────────────────────────────────────
// A fix carries the time it was taken, on the GPS's clock. The run's start, its pauses and
// "now" are on the phone's clock. The two normally agree to within a second, but a phone whose
// clock is set by hand can be minutes out — and then "no fix for 15 s" or "this fix is old news"
// would be judged wrongly for the whole run. So the gap between the clocks is measured: it is
// the smallest "arrived − taken" seen (a fix that arrives late only makes that number bigger).

const LAG_STEP_MS = 2000;

// Takes in how late a fix arrived. Returns false for a fix whose timestamp cannot be right:
// one stamped well after "now" as far as the two clocks are known to relate. Such a fix is
// left out altogether — believing its time would make every later fix look old.
function noteLag(state: StoredState, lag: number): boolean {
  if (state.lagMs == null) { state.lagMs = lag; return true; }
  if (lag >= state.lagMs) { state.lagCandidate = undefined; return true; }
  // A much smaller value is only believed when the fix before it said the same kind of thing
  // (the phone's clock really was corrected). One garbled timestamp on its own changes
  // nothing, and no more than one fix in a row is ever left out on these grounds.
  const confirmed = state.lagCandidate != null;
  if (state.lagMs - lag <= LAG_STEP_MS || confirmed) {
    state.lagMs = lag;
    state.lagCandidate = undefined;
    return true;
  }
  state.lagCandidate = lag;
  return false;
}

// A time on the fixes' clock, as the phone's clock would show it.
function onPhoneClock(state: StoredState | TrackerState, fixTimeMs: number): number {
  return fixTimeMs + ((state as StoredState).lagMs ?? 0);
}

// ── The run's clock ───────────────────────────────────────────────────────────

interface ClockKeys { startMs: number; pausedMs: number; pauseStartMs: number | null; isPaused: boolean }

// total:  start to `endMs`, minus manual pauses.
// moving: that, minus the time spent standing still.
function clock(keys: ClockKeys, state: TrackerState, endMs: number): { totalMs: number; movingMs: number } {
  // pausedMs only holds finished pauses; one still in progress is taken off as well.
  const pauseInProgress = keys.isPaused && keys.pauseStartMs != null;
  const pausedMs = keys.pausedMs + (pauseInProgress ? Math.max(0, endMs - keys.pauseStartMs!) : 0);
  const totalMs = Math.max(0, endMs - keys.startMs - pausedMs);
  const stillMs = state.stillFrom != null ? Math.max(0, endMs - onPhoneClock(state, state.stillFrom)) : 0;
  return { totalMs, movingMs: Math.max(0, totalMs - (state.stoppedMs ?? 0) - stillMs) };
}

function say(text: string): void {
  try {
    Speech.speak(text, { language: 'en', rate: 0.95 });
  } catch {
    // No speech engine on this phone — the run carries on without announcements.
  }
}

const BOUNDARY_COOLDOWN_MS = 30_000;

// A fix older than this is being handled late (the phone held it back while dozing); what it
// would have announced is no longer news.
const STALE_FIX_MS = 20_000;

// Speaks what the latest counted fix calls for: a completed kilometre/mile, leaving the area,
// coming back into it. Runs with every counted fix, screen on or off.
function announce(state: StoredState, fix: Fix, area: RunArea | null, options: RunOptions, keys: ClockKeys): void {
  const takenAt = onPhoneClock(state, fix.timeMs);
  const speak = options.voice && Date.now() - takenAt < STALE_FIX_MS;
  const units = Math.floor(state.distanceM / unitMetres(options.units));
  if (units > (state.announced ?? 0)) {
    state.announced = units;
    if (speak) {
      const { totalMs, movingMs } = clock(keys, state, takenAt);
      say(distanceAnnouncement(units, options.units, (options.autoPause ? movingMs : totalMs) / 1000));
    }
  }

  if (area?.polygon) {
    const inside = isPointInPolygon(fix.coord, area.polygon);
    const before = state.inside ?? null;
    state.inside = inside;
    if (before !== null && before !== inside && fix.timeMs - (state.boundarySpokenMs ?? 0) > BOUNDARY_COOLDOWN_MS) {
      state.boundarySpokenMs = fix.timeMs;
      if (speak) say(inside ? BACK_IN_AREA : LEFT_AREA);
    }
  }
}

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

// ── Time in which nothing was recorded ────────────────────────────────────────
// If Android closes the app in the middle of a run, no fix arrives until the runner opens it
// again — and the first thing that happens then is that fixes start arriving. So "nothing is
// arriving right now" cannot be how the screen finds out: by the time it looks, something
// has. Instead the silence is written down by the fix that ends it.
export const SILENCE_MS = 120_000;
const HEARD_SAVE_EVERY_MS = 30_000;

interface Gap { ms: number; endedAt: number } // how long, and when it ended (phone clock)
let heard: { startTime: string; fixMs: number; savedMs: number } | null = null;

async function noteHeard(
  startTime: string, state: StoredState, fixMs: number, nowMs: number, paused: boolean, resumedAtMs: number,
): Promise<void> {
  if (heard?.startTime !== startTime) {
    // The first fix of this run that this copy of the app handles: it was restarted mid-run.
    const raw = await AsyncStorage.getItem(K.heard);
    const before = Math.max(state.lastFixMs ?? 0, raw ? parseInt(raw) || 0 : 0);
    heard = { startTime, fixMs: before || fixMs, savedMs: before };
  }
  const silentMs = fixMs - heard.fixMs;
  // A manual pause is not a silence, and neither is whatever happened during one.
  if (silentMs > SILENCE_MS && !paused && onPhoneClock(state, heard.fixMs) >= resumedAtMs) {
    const gap: Gap = { ms: silentMs, endedAt: nowMs };
    await AsyncStorage.setItem(K.gap, JSON.stringify(gap));
    note('nothing was recorded for a while', { seconds: Math.round(silentMs / 1000) });
  }
  if (fixMs > heard.fixMs) heard.fixMs = fixMs;
  if (fixMs - heard.savedMs >= HEARD_SAVE_EVERY_MS) {
    heard.savedMs = fixMs;
    await AsyncStorage.setItem(K.heard, String(fixMs));
  }
}

// The runner has been told about the interruption and chose to carry on: the silence up to
// this moment is settled, whether or not a fix has arrived yet to end it.
export function acknowledgeInterruption(): Promise<void> {
  return inOrder(async () => {
    await AsyncStorage.removeItem(K.gap);
    const startTime = await AsyncStorage.getItem(K.startTime);
    if (!startTime) return;
    const state = await loadState(startTime);
    const nowOnFixClock = Date.now() - (state.lagMs ?? 0);
    const fixMs = Math.max(nowOnFixClock, heard?.startTime === startTime ? heard.fixMs : 0);
    heard = { startTime, fixMs, savedMs: fixMs };
    await AsyncStorage.setItem(K.heard, String(fixMs));
  });
}

export interface FixMeta {
  accuracy?: number | null; // the phone's own error estimate, in metres
  timestamp?: number;       // when the fix was taken (ms since epoch)
  speed?: number | null;    // as reported by the phone, m/s (only written to the GPS log)
}

export function processLocationUpdate(coord: Coordinate, meta: FixMeta = {}): Promise<void> {
  // Already seen (it came in by the other route, or in a late batch): nothing to do, and not
  // worth a place in the queue — finishing a run waits for that queue to empty.
  if (memory && meta.timestamp != null && memory.state.lastFixMs != null
    && meta.timestamp - memory.state.lastFixMs < MIN_FIX_SPACING_MS) {
    return Promise.resolve();
  }
  return inOrder(async () => {
    const results = await AsyncStorage.multiGet([K.startTime, K.isPaused, K.pauseStart, K.areaId, K.resumedAt, K.pausedMs, K.options]);
    const get = (key: string) => results.find(([k]) => k === key)?.[1] ?? null;

    // A fix can still arrive just after the run was finished and its state cleared.
    const startTime = get(K.startTime);
    if (!startTime) return;

    // Fixes reach this function twice over (see startLiveWatch) and sometimes minutes late.
    // One that is no newer than the last one seen has been dealt with already.
    const now = Date.now();
    const fix: Fix = { coord, timeMs: meta.timestamp ?? now, accuracyM: meta.accuracy, speedMps: meta.speed };
    const state = await loadState(startTime);
    if (state.lastFixMs != null && fix.timeMs - state.lastFixMs < MIN_FIX_SPACING_MS) return;
    if (!noteLag(state, now - fix.timeMs)) return;
    const paused = get(K.isPaused) === 'true';
    await noteHeard(startTime, state, fix.timeMs, now, paused, parseInt(get(K.resumedAt) ?? '0') || 0);

    if (paused) {
      // Not part of the run — but remembered as seen, so that the same fix turning up again
      // after the run is resumed is not taken for a new one.
      state.lastFixMs = fix.timeMs;
      return;
    }
    const resumedAt = get(K.resumedAt) ?? undefined;
    if (resumedAt !== state.seenResume) {
      markResumed(state);
      state.seenResume = resumedAt;
    }
    const area = await getRunArea(get(K.areaId) || null);
    const wasStill = state.stillFrom != null;
    const decision = trackFix(state, fix, area?.context ?? null);

    const counted = decision === 'accept' || decision === 'restart';
    if (counted) {
      announce(state, fix, area, parseOptions(get(K.options)), {
        startMs: parseInt(startTime), pausedMs: parseInt(get(K.pausedMs) ?? '0') || 0, pauseStartMs: null, isPaused: false,
      });
    }
    // The state holds the whole route, so it is only written when something worth keeping
    // changed: a counted fix, a suspected jump, or the runner coming to a stop.
    const stopBegan = !wasStill && state.stillFrom != null;
    if (counted || decision === 'reject-speed' || stopBegan) await saveState(startTime, state);
    await appendGpsLog({ ...coord, timeMs: fix.timeMs, accuracyM: meta.accuracy, speedMps: meta.speed }, decision);
  });
}

// defineTask MUST be called at module load time (not inside a component or function).
// When this file is imported by App.tsx, this line runs before any component mounts,
// registering the task with the OS so it can fire even when the app is backgrounded.
TaskManager.defineTask(LOCATION_TASK, async ({ data, error }: TaskManager.TaskManagerTaskBody) => {
  if (error) { console.error('[BG] location task error:', error.message); return; }
  const { locations } = data as { locations: Location.LocationObject[] };
  await reviveLiveWatchIfQuiet();
  for (const loc of locations) {
    await processLocationUpdate(
      { latitude: loc.coords.latitude, longitude: loc.coords.longitude },
      { accuracy: loc.coords.accuracy, timestamp: loc.timestamp, speed: loc.coords.speed },
    );
  }
});

// ── Public API ────────────────────────────────────────────────────────────────

// How often the phone is asked for a position: every second, moving or not. The tracker
// itself decides which of these positions are far enough apart to count (see gpsFilter.ts),
// so asking often costs little and keeps corners from being cut — and the fixes that arrive
// while the runner is not moving are what tells a stop at the lights from a lost signal.
export const WATCH_OPTIONS = {
  accuracy: Location.Accuracy.BestForNavigation,
  timeInterval: 1000,
  distanceInterval: 0,
};

// Two fixes closer together in time than this are the same fix arriving by both routes.
const MIN_FIX_SPACING_MS = 300;

// ── A second, direct line for fixes ───────────────────────────────────────────
// The location task below hands each fix to JavaScript through Android's job scheduler. That
// works with no screen and even with the app closed — but once the phone dozes (a few minutes
// after the screen goes off) the scheduler holds jobs back for minutes at a time, so the
// fixes pile up and arrive in bursts. Nothing is lost, but the run is not being followed
// live: no kilometre announcements, no "you've left your area".
// So while a run is on, the app also listens for fixes directly. That line is not held back
// while the app is alive. Each fix then arrives twice; processLocationUpdate keeps the first.
let liveWatch: Location.LocationSubscription | null = null;
let liveWatchStarting: Promise<void> | null = null;
// When the direct line last delivered a fix (phone clock), or was (re)started.
let liveWatchHeardAt = 0;
// Set when the run's tracking has been stopped: a delivery from the task that turns up
// afterwards must not switch the direct line (and with it the GPS) back on.
let liveWatchStopped = false;
// Restarts in a row that brought nothing. A few of those and the run is down to the task's
// one fix a minute — worth knowing about, since on the phone it shows only as a coarse route.
let revivalsUnanswered = 0;

// The direct line is the only thing following the run second by second, so it is checked on:
// each time the task's slow stream delivers, if the direct line has been silent for a while,
// it is set up again. (Silence while the task is still getting fixes means the subscription
// was lost, not the GPS signal.)
const LIVE_WATCH_QUIET_MS = 20_000;

async function reviveLiveWatchIfQuiet(): Promise<void> {
  if (liveWatchStopped || liveWatchStarting || Date.now() - liveWatchHeardAt < LIVE_WATCH_QUIET_MS) return;
  // Only for a run that is still on (a job left over from an earlier run can be delivered
  // long after it, even into a freshly opened app).
  if (!(await AsyncStorage.getItem(K.startTime))) return;
  if (liveWatchStopped || liveWatchStarting) return;
  note('direct line was quiet — restarting it', { quietSeconds: liveWatchHeardAt ? Math.round((Date.now() - liveWatchHeardAt) / 1000) : -1 });
  if (++revivalsUnanswered === 3) report('Direct line stays quiet: the run is down to one fix a minute');
  liveWatch?.remove();
  liveWatch = null;
  startLiveWatch();
}

export function startLiveWatch(): Promise<void> {
  liveWatchStopped = false;
  if (liveWatch) return Promise.resolve();
  if (!liveWatchStarting) {
    liveWatchHeardAt = Date.now();
    liveWatchStarting = Location.watchPositionAsync(WATCH_OPTIONS, (pos) => {
      liveWatchHeardAt = Date.now();
      revivalsUnanswered = 0;
      processLocationUpdate(
        { latitude: pos.coords.latitude, longitude: pos.coords.longitude },
        { accuracy: pos.coords.accuracy, timestamp: pos.timestamp, speed: pos.coords.speed },
      );
    })
      .then((sub) => { liveWatch = sub; })
      .catch(() => {})
      .finally(() => { liveWatchStarting = null; });
  }
  return liveWatchStarting;
}

async function stopLiveWatch(): Promise<void> {
  liveWatchStopped = true;
  if (liveWatchStarting) await liveWatchStarting;
  liveWatch?.remove();
  liveWatch = null;
}

// ── The location task: there for its notification, not for its fixes ──────────
// Starting the task is what puts up the "Roamer is tracking your run" notification, and that
// notification is what lets the app keep receiving location with the screen off. The fixes
// that follow the run come in over the direct line above.
//
// The task's own fixes are asked for only once a minute, and that is deliberate. Android hands
// them to the app through its job scheduler, and whenever the scheduler holds a job back
// (the phone is dozing, or the app has used up its job allowance — which, from Android 16 on,
// applies during a run too) every further fix is added to that one waiting job. At one fix a
// second the job passed the size Android can deliver (about 500 KB) after 20–40 minutes;
// Android then could not start it, waited eight seconds for an answer that could not come,
// and reported the app as not responding — closing it in the middle of the run, or showing
// "Roamer isn't responding" when the runner came back to finish. One fix a minute stays far
// under that size for any run (500 KB is about 18 hours' worth).
export const TASK_FIX_INTERVAL_MS = 60_000;
// …and no fix at all until the runner is this far from the last one. The interval alone is
// not enough: if Android restarts the app's process mid-run, expo-location reads the task's
// options back from disk and loses the interval (it comes back as an Integer where a Long is
// expected — see LocationOptions in expo-location), falling back to two fixes a second: the
// very thing the interval is there to prevent. The distance survives that round trip.
// It is measured as the crow flies from the last fix delivered, so it must stay well under
// the width of the places people run laps in (a 400 m track is about 175 m across) or the
// task would never fire there. At 100 m a marathon is some 420 fixes — under 200 KB even if
// every one of them were held back.
export const TASK_FIX_DISTANCE_M = 100;

const TRACKING_OPTIONS = {
  accuracy: Location.Accuracy.BestForNavigation,
  timeInterval: TASK_FIX_INTERVAL_MS,
  distanceInterval: TASK_FIX_DISTANCE_M,
  showsBackgroundLocationIndicator: true,
  foregroundService: {
    notificationTitle: 'Roamer is tracking your run',
    notificationBody: 'Tap to return to the app',
    notificationColor: '#10B981',
  },
};

export interface StartFix {
  coord: Coordinate;
  accuracyM?: number | null;
  // How far the phone's clock is ahead of the GPS's, if the screen has measured it (see
  // "Two clocks" above). The run starts now, wherever the runner has been standing until now —
  // so the start position is stamped with the present moment, on the GPS's clock.
  clockLagMs?: number | null;
}

// Returns true if the OS location task started (tracking survives the app being closed).
// Either way the app also listens for fixes directly while it is alive — see startLiveWatch.
// area is null when the user runs without an Area — the run is still tracked (trace, distance),
// there are just no segments to color.
// `first` is where the runner is standing, if the screen already has a live position. It goes
// through the same checks as every other fix; when there is none (or it is too inaccurate),
// the run simply starts at the first position the tracker accepts.
export async function startBackgroundTracking(
  area: Area | null, first: StartFix | null, options: RunOptions = DEFAULT_RUN_OPTIONS,
): Promise<boolean> {
  const now = Date.now();
  await inOrder(async () => {
    areaContext = area ? runAreaFor(area) : null;
    const state: StoredState = newTrackerState();
    await startGpsLog(now, area?.id ?? null);
    if (first) {
      state.lagMs = first.clockLagMs ?? 0;
      const fix: Fix = { coord: first.coord, timeMs: now - state.lagMs, accuracyM: first.accuracyM };
      const decision = trackFix(state, fix, areaContext?.context ?? null);
      if (decision === 'accept' && areaContext?.polygon) state.inside = isPointInPolygon(first.coord, areaContext.polygon);
      await appendGpsLog({ ...first.coord, timeMs: fix.timeMs, accuracyM: first.accuracyM }, decision);
    }
    const startOnFixClock = now - (state.lagMs ?? 0);
    heard = { startTime: String(now), fixMs: startOnFixClock, savedMs: startOnFixClock };
    await AsyncStorage.multiRemove([...LEGACY_KEYS, K.pauseStart, K.resumedAt, K.gap]);
    await AsyncStorage.multiSet([
      [K.heard,      String(startOnFixClock)],
      [K.areaId,     area?.id ?? ''],
      [K.startTime,  String(now)],
      [K.pausedMs,   '0'],
      [K.isPaused,   'false'],
      [K.options,    JSON.stringify(options)],
    ]);
    await saveState(String(now), state);
  });

  let taskStarted = true;
  try {
    await Location.startLocationUpdatesAsync(LOCATION_TASK, TRACKING_OPTIONS);
  } catch {
    // The phone refused the location task. The direct line still records the run for as long
    // as the app stays open.
    taskStarted = false;
  }
  await startLiveWatch();
  return taskStarted;
}

export function pauseBackgroundTracking(): Promise<void> {
  return inOrder(async () => {
    const now = Date.now();
    await AsyncStorage.multiSet([
      [K.isPaused,   'true'],
      [K.pauseStart, String(now)],
    ]);
    // A stop the tracker had noticed ends here; the manual pause takes over.
    const startTime = await AsyncStorage.getItem(K.startTime);
    if (!startTime) return;
    const state = await loadState(startTime);
    if (state.stillFrom != null) {
      markPaused(state, now - (state.lagMs ?? 0));
      await saveState(startTime, state);
    }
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

// Called when the app comes back to a run that is still being tracked (the app's screen was
// closed, or the whole app was stopped and reopened). The location task picks itself up again,
// but the notification service that keeps it going with the screen off may not have survived —
// without it the run would quietly stop recording the next time the screen goes dark. Asking
// for the updates again restarts it; this is only possible while the app is on screen.
export async function ensureTrackingService(): Promise<void> {
  try {
    await Location.startLocationUpdatesAsync(LOCATION_TASK, TRACKING_OPTIONS);
  } catch {}
  // A new direct line, not whatever is there: if Android restarted the app in the background
  // mid-run, the task will have set one up while the app had no screen, and a line set up
  // then exists but is never sent anything.
  await stopLiveWatch();
  await startLiveWatch();
}

export async function stopBackgroundTracking(): Promise<void> {
  await stopLiveWatch();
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
  // The run's time as it is shown: with auto-pause on, standing still is not part of it.
  elapsedSeconds: number;
  // Start to now minus manual pauses, standing still included.
  totalSeconds: number;
  isPaused: boolean;
  // Auto-pause is on and the runner is standing still right now.
  isStill: boolean;
  // Speed over the last few seconds of movement, m/s (null when there is none to show).
  currentSpeedMps: number | null;
  gps: GpsSignal;
  // Seconds since the last fix of any kind was handled (null before the first one).
  lastFixAgoS: number | null;
  // For a screen that is opening onto a run already in progress: how many seconds of it were
  // not recorded just now — a silence that is still going on, or one that ended within the
  // last two minutes (the app being reopened is what ends it). 0 when there was none.
  interruptedForS: number;
}

// `untilLastFix` measures the run's time up to its last recorded position instead of up to
// now — used when the tracker stopped on its own some unknown time ago.
export async function readBgState(options: { untilLastFix?: boolean } = {}): Promise<BgState> {
  const results = await AsyncStorage.multiGet([K.startTime, K.pausedMs, K.isPaused, K.pauseStart, K.resumedAt, K.options, K.heard, K.gap]);
  const get = (key: string) => results.find(([k]) => k === key)?.[1] ?? null;

  const startRaw = get(K.startTime);
  let state: StoredState = newTrackerState();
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
  const end = options.untilLastFix ? Math.max(startTime, state.last ? onPhoneClock(state, state.last.timeMs) : startTime) : now;
  const runOptions = parseOptions(get(K.options));
  const { totalMs, movingMs } = clock({
    startMs: startTime,
    pausedMs: get(K.pausedMs) ? parseInt(get(K.pausedMs)!) : 0,
    pauseStartMs: get(K.pauseStart) ? parseInt(get(K.pauseStart)!) : null,
    isPaused,
  }, state, end);
  const totalSeconds = Math.floor(totalMs / 1000);
  const elapsedSeconds = runOptions.autoPause ? Math.floor(movingMs / 1000) : totalSeconds;

  // "No signal" is measured from the last time anything could have arrived: a fix, the start
  // of the run, or the end of a pause (fixes are not looked at while paused). Standing still
  // is not reported as a lost signal — some phones stop sending fixes until they move again.
  const heardAt = Math.max(
    state.lastFixMs != null ? onPhoneClock(state, state.lastFixMs) : 0,
    startTime,
    get(K.resumedAt) ? parseInt(get(K.resumedAt)!) : 0,
  );
  let gps: GpsSignal = isPaused ? 'good' : gpsSignal(heardAt, state.lastAccuracyM, now);
  if (gps === 'lost' && state.stillFrom != null) gps = 'good';

  const lastFixMs = Math.max(
    state.lastFixMs ?? 0,
    heard && heard.startTime === startRaw ? heard.fixMs : 0,
    parseInt(get(K.heard) ?? '0') || 0,
  );
  const lastFixAgoS = startRaw && lastFixMs > 0 ? Math.max(0, Math.round((now - onPhoneClock(state, lastFixMs)) / 1000)) : null;
  let gap: Gap | null = null;
  try { gap = get(K.gap) ? JSON.parse(get(K.gap)!) : null; } catch { gap = null; }
  const stillSilentS = !isPaused && lastFixAgoS != null && lastFixAgoS * 1000 > SILENCE_MS ? lastFixAgoS : 0;
  const justEndedS = gap && now - gap.endedAt <= SILENCE_MS ? Math.round(gap.ms / 1000) : 0;

  return {
    coloredIds: new Set(state.completed),
    // Copies, so the screen never holds on to arrays the tracker keeps changing.
    coverage: { ...state.coverage },
    gpsTrace: [...state.trace],
    coveredKm: state.distanceM / 1000,
    speedKm: (state.speedDistanceM ?? state.distanceM) / 1000,
    elapsedSeconds,
    totalSeconds,
    isPaused,
    isStill: runOptions.autoPause && !isPaused && state.stillFrom != null,
    currentSpeedMps: isPaused ? null : currentSpeedMps(state, now - (state.lagMs ?? 0)),
    gps,
    lastFixAgoS,
    interruptedForS: Math.max(stillSilentS, justEndedS),
  };
}

export async function clearBgState(): Promise<void> {
  await inOrder(async () => {
    memory = null;
    heard = null;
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
  // Standing still included; only differs from elapsedSeconds when auto-pause took time off.
  totalSeconds?: number;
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
