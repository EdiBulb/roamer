import AsyncStorage from '@react-native-async-storage/async-storage';
import { File } from 'expo-file-system';
import { FixDecision } from './gpsFilter';
import { dataDir, writeJsonFile } from './fileStore';

// ── Raw GPS log ───────────────────────────────────────────────────────────────
// Every position the phone reports during a run is written down together with what the
// tracker decided to do with it. The saved route only contains the fixes that were used; this
// log also has the ones that were thrown away, which is what is needed to work out afterwards
// why a street was not painted or why a distance looks wrong. A run's log can be exported from
// its detail screen and replayed through the tracker in a test.

const LIVE_KEY = '@roamer/bg_gps_log';
const KEEP_FILES = 10;
const MAX_ENTRIES = 20000;
// The whole log is written out each time, so it is written less often once it is long: every
// 10 fixes for the first ten minutes or so, then once a minute. (At every 10 fixes a two-hour
// run was rewriting half a megabyte every ten seconds.)
const FLUSH_EVERY = 10;
const FLUSH_EVERY_WHEN_LONG = 60;
const LONG_FROM_ENTRIES = 600;

// [seconds since the run started, latitude, longitude, accuracy in metres (or null),
//  speed in m/s as reported by the phone (or null), decision]
// decision: a accept · h hold · r reject-accuracy · s reject-speed · x restart
export type GpsLogEntry = [number, number, number, number | null, number | null, string];

export interface GpsLogFile {
  version: 1;
  runId: string;
  startedAt: string;
  areaId: string | null;
  fixes: GpsLogEntry[];
}

interface LiveLog { startedAt: string; startMs: number; areaId: string | null; fixes: GpsLogEntry[] }

const CODES: Record<FixDecision, string> = {
  accept: 'a', hold: 'h', 'reject-accuracy': 'r', 'reject-speed': 's', restart: 'x',
};

// The log of the run in progress, held in memory and written out every few fixes. It is read
// back from storage if this code was restarted in the middle of a run.
let live: LiveLog | null = null;
let unsaved = 0;

async function load(): Promise<LiveLog | null> {
  if (live) return live;
  try {
    const raw = await AsyncStorage.getItem(LIVE_KEY);
    live = raw ? (JSON.parse(raw) as LiveLog) : null;
  } catch {
    live = null;
  }
  return live;
}

export async function startGpsLog(startMs: number, areaId: string | null): Promise<void> {
  live = { startedAt: new Date(startMs).toISOString(), startMs, areaId, fixes: [] };
  unsaved = 0;
  await AsyncStorage.setItem(LIVE_KEY, JSON.stringify(live));
}

export async function appendGpsLog(
  fix: { latitude: number; longitude: number; timeMs: number; accuracyM?: number | null; speedMps?: number | null },
  decision: FixDecision,
): Promise<void> {
  const log = await load();
  if (!log || log.fixes.length >= MAX_ENTRIES) return;
  const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
  log.fixes.push([
    round((fix.timeMs - log.startMs) / 1000, 1),
    round(fix.latitude, 6),
    round(fix.longitude, 6),
    fix.accuracyM == null ? null : round(fix.accuracyM, 1),
    fix.speedMps == null || fix.speedMps < 0 ? null : round(fix.speedMps, 1),
    CODES[decision],
  ]);
  if (++unsaved >= (log.fixes.length < LONG_FROM_ENTRIES ? FLUSH_EVERY : FLUSH_EVERY_WHEN_LONG)) await flushGpsLog();
}

export async function flushGpsLog(): Promise<void> {
  if (!live || unsaved === 0) return;
  unsaved = 0;
  try {
    await AsyncStorage.setItem(LIVE_KEY, JSON.stringify(live));
  } catch {}
}

const logsDir = () => dataDir('gpslogs');
const fileName = (runId: string) => `${runId}.json`;

// Keeps the finished run's log as a file under the run's id, and drops the oldest files.
export async function archiveGpsLog(runId: string): Promise<void> {
  await flushGpsLog();
  const log = await load();
  if (log && log.fixes.length > 0) {
    try {
      const file: GpsLogFile = { version: 1, runId, startedAt: log.startedAt, areaId: log.areaId, fixes: log.fixes };
      writeJsonFile(logsDir(), fileName(runId), file);
      const old = logsDir()
        .list()
        .filter((entry): entry is File => entry instanceof File && entry.name.endsWith('.json'))
        .sort((a, b) => (a.name < b.name ? 1 : -1)) // run ids are timestamps: newest first
        .slice(KEEP_FILES);
      for (const entry of old) entry.delete();
    } catch {}
  }
  await discardGpsLog();
}

export async function discardGpsLog(): Promise<void> {
  live = null;
  unsaved = 0;
  await AsyncStorage.removeItem(LIVE_KEY);
}

// The exported log of a saved run, if it still exists.
export function gpsLogFileFor(runId: string): File | null {
  try {
    const file = new File(logsDir(), fileName(runId));
    return file.exists ? file : null;
  } catch {
    return null;
  }
}

// A deleted run takes its log with it — the log shows where the run went.
export function deleteGpsLog(runId: string): void {
  try {
    gpsLogFileFor(runId)?.delete();
  } catch {}
}

// Test hook: forget the in-memory copy, as after the app restarts.
export function resetGpsLogForTests(): void {
  live = null;
  unsaved = 0;
}
