import fs from 'fs';
import path from 'path';
import { Area } from '../../src/types';
import { GpsLogFile } from '../../src/services/gpsLog';
import { streetsOfArea } from '../../src/services/matching';
import { FixDecision } from '../../src/services/gpsFilter';
import { AreaContext, newTrackerState, trackFix } from '../../src/services/runTracker';
import { planRunPaint } from '../../src/utils/stats';

// Replays GPS logs recorded on a real phone through the tracker, exactly as the app would
// process them now. This is how a change to the tracking rules is checked against real runs:
//
//   npm run pull:gpslogs      copy the logs (and their areas) off a connected phone
//   npm run replay:gpslogs    run this file and print the table
//
// or export a log from a run's detail screen ("Export GPS log") and drop the file into
// __tests__/fixtures/gpslogs/. That folder is not committed — the logs show where you run.

const dir = path.join(__dirname, '..', 'fixtures', 'gpslogs');
const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : [];

interface Bundle {
  log: GpsLogFile;
  area?: Area | null;
  run?: { name?: string; distanceKm?: number; elapsedSeconds?: number; paintedM?: number } | null;
}

function load(file: string): Bundle {
  const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  // A file straight from "Export GPS log" is the log itself; pull:gpslogs wraps it with its area.
  return parsed.log ? parsed : { log: parsed };
}

const lines: string[] = [];
afterAll(() => {
  if (lines.length === 0) return;
  process.stdout.write([
    '',
    'Recorded GPS logs replayed through the current tracker',
    'run                     fixes  used   held  inaccurate  jumps   distance   by speed   saved as   painted    time   standing   fixes with a speed',
    ...lines,
    '',
  ].join('\n') + '\n');
});

if (files.length === 0) {
  it.skip('no GPS logs to replay (see the comment at the top of this file)', () => {});
} else {
  it.each(files)('%s', (file) => {
    const { log, area, run } = load(file);
    const startMs = Date.parse(log.startedAt);
    const context: AreaContext | null = area
      ? { streets: streetsOfArea(area), done: new Set<string>(), prior: {} }
      : null;

    const state = newTrackerState();
    const counts: Record<FixDecision, number> = { accept: 0, hold: 0, 'reject-accuracy': 0, 'reject-speed': 0, restart: 0 };
    for (const [t, latitude, longitude, accuracyM, speedMps] of log.fixes) {
      counts[trackFix(state, { coord: { latitude, longitude }, timeMs: startMs + t * 1000, accuracyM, speedMps }, context)]++;
    }

    const painted = area ? planRunPaint({ ...area, coloredSegmentIds: [], coverage: {} }, state.coverage).paintedM : null;
    const km = (m: number) => `${(m / 1000).toFixed(2)} km`;
    // How long the log covers, how much of that the tracker counts as standing still, and how
    // many fixes came with a speed reading (auto-pause leans on those when the phone has them).
    const spanS = log.fixes.length > 1 ? log.fixes[log.fixes.length - 1][0] - log.fixes[0][0] : 0;
    const stillMs = state.stillFrom != null && state.lastFixMs != null ? Math.max(0, state.lastFixMs - state.stillFrom) : 0;
    const standingS = (state.stoppedMs + stillMs) / 1000;
    const withSpeed = log.fixes.filter((f) => f[4] != null && f[4] > 0.1).length;
    const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
    lines.push(
      `${(run?.name ?? log.runId).slice(0, 22).padEnd(22)} ${String(log.fixes.length).padStart(6)} ${String(counts.accept + counts.restart).padStart(5)} ` +
      `${String(counts.hold).padStart(6)} ${String(counts['reject-accuracy']).padStart(11)} ${String(counts['reject-speed']).padStart(6)}   ` +
      `${km(state.distanceM).padStart(8)}   ${km(state.speedDistanceM).padStart(8)}   ${(run?.distanceKm != null ? km(run.distanceKm * 1000) : '—').padStart(8)}   ` +
      `${(painted == null ? '—' : `${Math.round(painted)} m`).padEnd(8)} ${clock(spanS).padStart(6)}   ${clock(standingS).padStart(8)}   ` +
      `${withSpeed} of ${log.fixes.length}`,
    );

    // The log must make sense as a run: time moves forward and some of it was usable.
    expect(log.fixes.length).toBeGreaterThan(0);
    if (log.fixes.length >= 10) expect(counts.accept).toBeGreaterThan(0);
    expect(state.distanceM).toBeGreaterThanOrEqual(0);
  });
}
