import { Area, Coordinate } from '../../src/types';
import { at, run, street } from '../helpers/geoTestUtils';

// A whole run, driven the way the phone drives it: start, GPS fixes arriving one by one,
// pauses, the app being restarted mid-run, finish. Only the clock and the native location
// module are faked.

type Tracking = typeof import('../../src/services/bgTracking');
type AreaStorage = typeof import('../../src/services/areaStorage');
type GpsLog = typeof import('../../src/services/gpsLog');
type Matching = typeof import('../../src/services/matching');

let tracking: Tracking;
let areaStorage: AreaStorage;
let gpsLog: GpsLog;
let AsyncStorage: typeof import('@react-native-async-storage/async-storage').default;
let Location: jest.Mocked<typeof import('expo-location')>;

const T0 = 1_800_000_000_000;
let nowMs = T0;
const advance = (seconds: number) => { nowMs += seconds * 1000; };

// Fresh copies of the modules, as after the app (or just its background task) restarts.
// Storage on "disk" is kept.
function restartApp() {
  jest.resetModules();
  tracking = require('../../src/services/bgTracking');
  areaStorage = require('../../src/services/areaStorage');
  gpsLog = require('../../src/services/gpsLog');
  AsyncStorage = require('@react-native-async-storage/async-storage').default;
  Location = require('expo-location');
}

beforeEach(async () => {
  nowMs = T0;
  jest.spyOn(Date, 'now').mockImplementation(() => nowMs);
  restartApp();
  await AsyncStorage.clear();
  require('expo-file-system').__reset();
});

afterEach(() => {
  jest.restoreAllMocks();
});

const main = street('main', [0, 0], [200, 0]);
const cross = street('cross', [100, -100], [100, 100]);
const town: Area = {
  id: 'town',
  name: 'Town',
  center: at(100, 0),
  radiusKm: 0.2,
  polygon: [at(-50, -150), at(250, -150), at(250, 150), at(-50, 150)],
  segments: [main, cross],
  coloredSegmentIds: [],
  createdAt: '2026-11-01T00:00:00.000Z',
};

const here = (xM: number, yM: number, accuracyM = 4) => ({ coord: at(xM, yM), accuracyM });

// Feeds GPS fixes at running pace: one every 3 seconds.
async function feed(points: Coordinate[], accuracy = 4) {
  for (const p of points) {
    advance(3);
    await tracking.processLocationUpdate(p, { accuracy, timestamp: nowMs });
  }
}

describe('a normal run', () => {
  it('records distance, time, the route and the streets painted', async () => {
    const route = run([[0, 0], [200, 0]]);
    await tracking.startBackgroundTracking(town, here(0, 0));
    await feed(route.slice(1));

    const state = await tracking.readBgState();
    expect(state.coveredKm).toBeCloseTo(0.2, 2);
    expect(state.elapsedSeconds).toBe(60);
    expect(state.gpsTrace).toHaveLength(21);
    expect([...state.coloredIds]).toEqual(['main']); // the crossed street is not painted
    expect(state.coverage.main).toHaveLength(21);
    expect(state.coverage.cross).toBeUndefined();
    expect(state.isPaused).toBe(false);
  });

  it('asks the phone for a position every second, moving or not, with a visible notification', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    expect(Location.startLocationUpdatesAsync).toHaveBeenCalledWith(
      tracking.LOCATION_TASK,
      expect.objectContaining({
        timeInterval: 1000,
        distanceInterval: 0,
        foregroundService: expect.objectContaining({ notificationTitle: expect.any(String) }),
      }),
    );
  });

  it('reports failure when the OS refuses to start background tracking', async () => {
    Location.startLocationUpdatesAsync.mockRejectedValueOnce(new Error('not allowed'));
    expect(await tracking.startBackgroundTracking(town, here(0, 0))).toBe(false);
  });

  it('tracks distance without painting anything when there is no area', async () => {
    const route = run([[0, 0], [200, 0]]);
    await tracking.startBackgroundTracking(null, here(0, 0));
    await feed(route.slice(1));
    const state = await tracking.readBgState();
    expect(state.coveredKm).toBeCloseTo(0.2, 2);
    expect(state.coloredIds.size).toBe(0);
    expect(state.coverage).toEqual({});
  });

  it('what was painted live matches the route when it is matched again as a whole', async () => {
    const route = run([[0, 0], [100, 0], [100, 100]]);
    await tracking.startBackgroundTracking(town, here(0, 0));
    await feed(route.slice(1));
    const state = await tracking.readBgState();
    const { coverTrace, streetsOfArea } = require('../../src/services/matching') as Matching;
    const again = coverTrace(streetsOfArea(town), state.gpsTrace);
    const sorted = (c: Record<string, number[]>) => Object.fromEntries(Object.keys(c).sort().map((id) => [id, [...c[id]].sort((a, b) => a - b)]));
    expect(sorted(state.coverage)).toEqual(sorted(again));
  });

  it('handles fixes that arrive on top of each other without losing any', async () => {
    const route = run([[0, 0], [200, 0]]);
    await tracking.startBackgroundTracking(town, here(0, 0));
    // All at once, not awaited one by one — as when the OS delivers a batch a minute late.
    advance(63);
    await Promise.all(route.slice(1).map((p, i) => tracking.processLocationUpdate(p, { accuracy: 4, timestamp: T0 + (i + 1) * 3000 })));
    const state = await tracking.readBgState();
    expect(state.gpsTrace).toHaveLength(21);
    expect(state.coveredKm).toBeCloseTo(0.2, 2);
  });
});

describe('where a run starts', () => {
  it('starts from the position on screen when the phone is confident about it', async () => {
    await tracking.startBackgroundTracking(null, here(0, 0, 6));
    expect((await tracking.readBgState()).gpsTrace).toEqual([at(0, 0)]);
  });

  it('does not start from a position the phone is unsure about', async () => {
    // Pressed Start at the front door: the position on screen is 70 m off.
    await tracking.startBackgroundTracking(null, here(70, 40, 60));
    expect((await tracking.readBgState()).gpsTrace).toEqual([]);
    await feed(run([[0, 0], [100, 0]]));
    const state = await tracking.readBgState();
    expect(state.gpsTrace[0]).toEqual(at(0, 0));
    expect(state.coveredKm).toBeCloseTo(0.1, 2); // no 80 m spur from the bad first position
  });

  it('can start with no position at all', async () => {
    await tracking.startBackgroundTracking(null, null);
    await feed(run([[0, 0], [50, 0]]));
    expect((await tracking.readBgState()).coveredKm).toBeCloseTo(0.05, 2);
  });
});

describe('pausing', () => {
  it('ignores positions and stops the clock while paused', async () => {
    const route = run([[0, 0], [100, 0]]);
    await tracking.startBackgroundTracking(town, here(0, 0));
    await feed(route.slice(1));            // 30 s, 100 m
    await tracking.pauseBackgroundTracking();
    await feed(run([[100, 0], [100, 80]])); // wandering around while paused
    advance(120);
    await tracking.resumeBackgroundTracking();

    const state = await tracking.readBgState();
    expect(state.coveredKm).toBeCloseTo(0.1, 2);
    expect(state.elapsedSeconds).toBe(30);
    expect(state.gpsTrace).toHaveLength(11);
  });

  it('does not count or draw the walk from where you paused to where you resumed', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    await feed(run([[0, 0], [50, 0]]).slice(1));
    await tracking.pauseBackgroundTracking();
    advance(300);
    await tracking.resumeBackgroundTracking();
    await feed([at(50, 90)]);              // resumed 90 m away
    await feed([at(50, 100)]);
    const state = await tracking.readBgState();
    expect(state.coveredKm).toBeCloseTo(0.06, 2); // 50 m before + 10 m after, not the 90 m between
    expect(state.gpsTrace[state.gpsTrace.length - 2].gap).toBe(true);
  });

  it('excludes a pause that is still going when the run is finished', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    advance(100);
    await tracking.pauseBackgroundTracking();
    advance(500);
    const state = await tracking.readBgState();
    expect(state.elapsedSeconds).toBe(100);
    expect(state.isPaused).toBe(true);
  });

  it('adds up several pauses', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    advance(60);
    await tracking.pauseBackgroundTracking(); advance(30); await tracking.resumeBackgroundTracking();
    advance(60);
    await tracking.pauseBackgroundTracking(); advance(45); await tracking.resumeBackgroundTracking();
    advance(60);
    expect((await tracking.readBgState()).elapsedSeconds).toBe(180);
  });

  it('a pause made from the screen is seen by a tracker running in a separate process', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    await feed(run([[0, 0], [50, 0]]).slice(1));
    await tracking.pauseBackgroundTracking();
    advance(60);
    await tracking.resumeBackgroundTracking();
    restartApp(); // the tracker's side has none of the screen's memory
    await feed([at(50, 90), at(50, 100)]);
    const state = await tracking.readBgState();
    expect(state.coveredKm).toBeCloseTo(0.06, 2);
  });
});

describe('bad GPS', () => {
  it('ignores a single wild jump', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    await feed(run([[0, 0], [50, 0]]).slice(1));
    await feed([at(50, 600)]);              // 600 m away, 3 s later
    await feed(run([[50, 0], [100, 0]]).slice(1));
    const state = await tracking.readBgState();
    expect(state.coveredKm).toBeCloseTo(0.1, 2);
    expect(state.gpsTrace).toHaveLength(11);
  });

  it('ignores fixes the phone marks as inaccurate', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    await feed([at(10, 0)]);
    await feed([at(40, 30)], 80);
    await feed([at(20, 0)]);
    const state = await tracking.readBgState();
    expect(state.coveredKm).toBeCloseTo(0.02, 3);
    expect(state.gpsTrace).toHaveLength(3);
  });

  it('does not add distance for wobble while standing still', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    for (let i = 0; i < 30; i++) await feed([at(Math.sin(i) * 4, Math.cos(i * 1.3) * 4)], 8);
    const state = await tracking.readBgState();
    expect(state.coveredKm).toBe(0);
    expect(state.totalSeconds).toBe(90);
    // Auto-pause is on by default: standing still is not running time.
    expect(state.elapsedSeconds).toBeLessThan(5);
    expect(state.isStill).toBe(true);
  });

  it('accepts a new place after it keeps being reported, without counting the jump as distance', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    await feed([at(10, 0)]);
    // The runner really is 800 m away now (e.g. GPS came back after a tunnel).
    await feed([at(800, 0), at(808, 0), at(816, 0), at(824, 0), at(832, 0)]);
    const state = await tracking.readBgState();
    expect(state.coveredKm).toBeLessThan(0.05);
    expect(state.gpsTrace[state.gpsTrace.length - 1]).toEqual(at(832, 0));
  });
});

describe('painting across runs', () => {
  it('finishes a street that an earlier run had half done', async () => {
    const halfDone: Area = { ...town, coverage: { main: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] } };
    await tracking.startBackgroundTracking(halfDone, here(110, 0));
    await feed(run([[110, 0], [200, 0]]).slice(1));
    expect([...(await tracking.readBgState()).coloredIds]).toEqual(['main']);
  });

  it('does not report streets that were already complete', async () => {
    await tracking.startBackgroundTracking({ ...town, coloredSegmentIds: ['main'] }, here(0, 0));
    await feed(run([[0, 0], [200, 0]]).slice(1));
    expect((await tracking.readBgState()).coloredIds.size).toBe(0);
  });
});

describe('the app being closed mid-run', () => {
  it('keeps painting a street that was half run before the restart', async () => {
    await areaStorage.saveArea(town); // the restarted tracker has to load the area from disk
    const route = run([[0, 0], [200, 0]]);
    await tracking.startBackgroundTracking(town, here(0, 0));
    await feed(route.slice(1, 9));         // 80 m: not complete yet
    expect((await tracking.readBgState()).coloredIds.size).toBe(0);

    restartApp();
    await feed(route.slice(9));

    const state = await tracking.readBgState();
    expect([...state.coloredIds]).toEqual(['main']);
    expect(state.coveredKm).toBeCloseTo(0.2, 2);
    expect(state.elapsedSeconds).toBe(60);
  });

  it('tells the screen there is a run to pick up, and whether tracking is still alive', async () => {
    expect(await tracking.getUnfinishedRun()).toBeNull();

    await tracking.startBackgroundTracking(town, here(0, 0));
    restartApp();
    Location.hasStartedLocationUpdatesAsync.mockResolvedValueOnce(true);
    expect(await tracking.getUnfinishedRun()).toEqual({ areaId: 'town', isPaused: false, trackingAlive: true });

    Location.hasStartedLocationUpdatesAsync.mockResolvedValueOnce(false);
    expect((await tracking.getUnfinishedRun())?.trackingAlive).toBe(false);
  });

  it('remembers that the run was paused', async () => {
    await tracking.startBackgroundTracking(null, here(0, 0));
    await tracking.pauseBackgroundTracking();
    restartApp();
    expect(await tracking.getUnfinishedRun()).toMatchObject({ areaId: null, isPaused: true });
  });

  it('measures a dead run up to its last recorded position, not up to "now"', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    await feed(run([[0, 0], [100, 0]]).slice(1)); // 30 s of running
    advance(6 * 3600);                             // the phone sat in a drawer for six hours
    expect((await tracking.readBgState()).elapsedSeconds).toBe(30 + 6 * 3600);
    expect((await tracking.readBgState({ untilLastFix: true })).elapsedSeconds).toBe(30);
  });
});

describe('finishing', () => {
  it('leaves nothing behind once the run is cleared', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    await feed([at(10, 0)]);
    await tracking.clearBgState();
    expect(await tracking.getUnfinishedRun()).toBeNull();
    const keys = await AsyncStorage.getAllKeys();
    expect(keys.filter((k) => k.startsWith('@roamer/bg_') && k !== '@roamer/bg_gps_log')).toEqual([]);
  });

  it('ignores a late GPS fix that arrives after the run was cleared', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    await tracking.clearBgState();
    await feed([at(10, 0)]);
    expect((await tracking.readBgState()).gpsTrace).toEqual([]);
  });

  it('a new run does not inherit anything from the one before', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    await feed(run([[0, 0], [200, 0]]).slice(1));
    await tracking.clearBgState();
    advance(600);
    await tracking.startBackgroundTracking(town, here(100, -100));
    const state = await tracking.readBgState();
    expect(state.coveredKm).toBe(0);
    expect(state.gpsTrace).toHaveLength(1);
    expect(state.coloredIds.size).toBe(0);
  });

  it('stops the OS location service only if it is running', async () => {
    Location.hasStartedLocationUpdatesAsync.mockResolvedValueOnce(true);
    await tracking.stopBackgroundTracking();
    expect(Location.stopLocationUpdatesAsync).toHaveBeenCalledTimes(1);

    Location.stopLocationUpdatesAsync.mockClear();
    Location.hasStartedLocationUpdatesAsync.mockResolvedValueOnce(false);
    await tracking.stopBackgroundTracking();
    expect(Location.stopLocationUpdatesAsync).not.toHaveBeenCalled();
  });
});

describe('a finished run waiting to be saved', () => {
  const pending = { gpsTrace: run([[0, 0], [50, 0]]), coveredKm: 0.05, elapsedSeconds: 15, coloredIds: ['main'], coverage: { main: [0, 1, 2] }, areaId: 'town' };

  it('survives an app restart until it is saved or discarded', async () => {
    await tracking.savePendingRun(pending);
    restartApp();
    expect(await tracking.loadPendingRun()).toEqual(pending);
    await tracking.clearPendingRun();
    expect(await tracking.loadPendingRun()).toBeNull();
  });

  it('is treated as absent when the stored copy is unreadable', async () => {
    await AsyncStorage.setItem('@roamer/pending_run', '{"gpsTrace":[');
    expect(await tracking.loadPendingRun()).toBeNull();
  });
});

describe('the raw GPS log', () => {
  it('records every fix with what was done with it, including the ones thrown away', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    await feed([at(10, 0)]);
    await feed([at(12, 0)]);          // too small a move
    await feed([at(40, 30)], 80);     // inaccurate
    await feed([at(20, 600)]);        // a jump
    await feed([at(20, 0)]);
    await tracking.stopBackgroundTracking();
    await gpsLog.archiveGpsLog('run-1');

    const file = gpsLog.gpsLogFileFor('run-1');
    expect(file).not.toBeNull();
    const saved = JSON.parse(await file!.text());
    expect(saved).toMatchObject({ version: 1, runId: 'run-1', areaId: 'town' });
    expect(saved.fixes.map((f: any[]) => f[5])).toEqual(['a', 'a', 'h', 'r', 's', 'a']);
    expect(saved.fixes[1].slice(0, 4)).toEqual([3, at(10, 0).latitude, at(10, 0).longitude, 4].map((n, i) => (i === 0 || i === 3 ? n : Math.round((n as number) * 1e6) / 1e6)));
  });

  it('survives the app restarting in the middle of a run', async () => {
    await tracking.startBackgroundTracking(null, here(0, 0));
    await feed(run([[0, 0], [150, 0]]).slice(1)); // 15 fixes: the first 10 are written out
    restartApp();
    await feed(run([[150, 0], [200, 0]]).slice(1));
    await gpsLog.archiveGpsLog('run-2');
    const saved = JSON.parse(await gpsLog.gpsLogFileFor('run-2')!.text());
    expect(saved.fixes.length).toBeGreaterThanOrEqual(15);
  });

  it('is dropped when the run is discarded, and there is none for a run without one', async () => {
    await tracking.startBackgroundTracking(null, here(0, 0));
    await feed([at(10, 0)]);
    await gpsLog.discardGpsLog();
    await gpsLog.archiveGpsLog('run-3');
    expect(gpsLog.gpsLogFileFor('run-3')).toBeNull();
    expect(gpsLog.gpsLogFileFor('never')).toBeNull();
  });

  it('keeps only the ten most recent logs', async () => {
    for (let i = 1; i <= 12; i++) {
      await tracking.startBackgroundTracking(null, here(0, 0));
      await gpsLog.archiveGpsLog(String(1000 + i));
      await tracking.clearBgState();
    }
    expect(gpsLog.gpsLogFileFor('1001')).toBeNull();
    expect(gpsLog.gpsLogFileFor('1002')).toBeNull();
    expect(gpsLog.gpsLogFileFor('1003')).not.toBeNull();
    expect(gpsLog.gpsLogFileFor('1012')).not.toBeNull();
  });
});

describe('very long runs', () => {
  it('keeps the stored route bounded without losing its start or the distance', async () => {
    await tracking.startBackgroundTracking(null, here(0, 0));
    // 45 km in a straight line: 4,500 fixes.
    for (let i = 1; i <= 4500; i++) {
      advance(3);
      await tracking.processLocationUpdate(at(i * 10, 0), { accuracy: 4, timestamp: nowMs });
    }
    const state = await tracking.readBgState();
    expect(state.coveredKm).toBeCloseTo(45, 0);
    expect(state.gpsTrace.length).toBeLessThanOrEqual(4000);
    expect(state.gpsTrace[0]).toEqual(at(0, 0));
    expect(state.gpsTrace[state.gpsTrace.length - 1]).toEqual(at(45000, 0));
  }, 120000);
});

describe('standing still and the clock', () => {
  // 30 s of running, 60 s standing at the lights, 30 s more running (one fix a second).
  async function runWithAStop() {
    for (let x = 3; x <= 90; x += 3) { advance(1); await tracking.processLocationUpdate(at(x, 0), { accuracy: 4, timestamp: nowMs }); }
    for (let i = 0; i < 60; i++) { advance(1); await tracking.processLocationUpdate(at(90 + Math.sin(i) * 1.5, Math.cos(i * 1.3) * 1.5), { accuracy: 4, timestamp: nowMs }); }
    for (let x = 93; x <= 180; x += 3) { advance(1); await tracking.processLocationUpdate(at(x, 0), { accuracy: 4, timestamp: nowMs }); }
  }

  it('leaves the wait out of the time when auto-pause is on', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0), { autoPause: true, voice: false, units: 'km' });
    await runWithAStop();
    const state = await tracking.readBgState();
    expect(state.totalSeconds).toBe(120);
    expect(state.elapsedSeconds).toBeGreaterThanOrEqual(57);
    expect(state.elapsedSeconds).toBeLessThanOrEqual(66);
    expect(state.coveredKm).toBeCloseTo(0.18, 2);
    expect(state.isStill).toBe(false);
  });

  it('counts the wait when auto-pause is off', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0), { autoPause: false, voice: false, units: 'km' });
    await runWithAStop();
    const state = await tracking.readBgState();
    expect(state.elapsedSeconds).toBe(120);
    expect(state.totalSeconds).toBe(120);
    expect(state.isStill).toBe(false);
  });

  it('says so while the runner is standing, and stops the clock there', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0), { autoPause: true, voice: false, units: 'km' });
    for (let x = 3; x <= 60; x += 3) { advance(1); await tracking.processLocationUpdate(at(x, 0), { accuracy: 4, timestamp: nowMs }); }
    for (let i = 0; i < 30; i++) { advance(1); await tracking.processLocationUpdate(at(60 + Math.sin(i), Math.cos(i)), { accuracy: 4, timestamp: nowMs }); }
    const first = await tracking.readBgState();
    expect(first.isStill).toBe(true);
    expect(first.currentSpeedMps).toBeNull();
    advance(20);
    const later = await tracking.readBgState();
    expect(later.elapsedSeconds).toBe(first.elapsedSeconds); // 20 more seconds of standing, same time
    expect(later.totalSeconds).toBe(first.totalSeconds + 20);
  });

  it('keeps standing time and a manual pause apart', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0), { autoPause: true, voice: false, units: 'km' });
    for (let x = 3; x <= 60; x += 3) { advance(1); await tracking.processLocationUpdate(at(x, 0), { accuracy: 4, timestamp: nowMs }); }
    for (let i = 0; i < 30; i++) { advance(1); await tracking.processLocationUpdate(at(60 + Math.sin(i), Math.cos(i)), { accuracy: 4, timestamp: nowMs }); }
    await tracking.pauseBackgroundTracking();
    advance(100);
    await tracking.resumeBackgroundTracking();
    for (let x = 63; x <= 90; x += 3) { advance(1); await tracking.processLocationUpdate(at(x, 0), { accuracy: 4, timestamp: nowMs }); }
    const state = await tracking.readBgState();
    expect(state.totalSeconds).toBe(60);                 // 20 running + 30 standing + 10 running
    expect(state.elapsedSeconds).toBeGreaterThanOrEqual(28);
    expect(state.elapsedSeconds).toBeLessThanOrEqual(34);
  });

  it('remembers the standing time across an app restart', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0), { autoPause: true, voice: false, units: 'km' });
    await runWithAStop();
    const before = await tracking.readBgState();
    restartApp();
    const after = await tracking.readBgState();
    expect(after.elapsedSeconds).toBe(before.elapsedSeconds);
    expect(after.totalSeconds).toBe(before.totalSeconds);
  });

  it('follows a change of settings made during the run', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0), { autoPause: true, voice: false, units: 'km' });
    await runWithAStop();
    await tracking.setRunOptions({ autoPause: false, voice: false, units: 'km' });
    expect((await tracking.readBgState()).elapsedSeconds).toBe(120);
  });
});

describe('live readings for the running screen', () => {
  it('reports the current speed', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    for (let x = 3; x <= 90; x += 3) { advance(1); await tracking.processLocationUpdate(at(x, 0), { accuracy: 4, timestamp: nowMs }); }
    const state = await tracking.readBgState();
    expect(state.currentSpeedMps!).toBeGreaterThan(2.7);
    expect(state.currentSpeedMps!).toBeLessThan(3.3);
  });

  it('reports the GPS signal: good, vague, too vague to use, gone', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    advance(1); await tracking.processLocationUpdate(at(3, 0), { accuracy: 5, timestamp: nowMs });
    expect((await tracking.readBgState()).gps).toBe('good');
    advance(1); await tracking.processLocationUpdate(at(6, 0), { accuracy: 24, timestamp: nowMs });
    expect((await tracking.readBgState()).gps).toBe('fair');
    advance(1); await tracking.processLocationUpdate(at(9, 0), { accuracy: 70, timestamp: nowMs });
    expect((await tracking.readBgState()).gps).toBe('weak');
    advance(30);
    expect((await tracking.readBgState()).gps).toBe('lost');
  });

  it('does not cry "no signal" just after starting or just after a pause', async () => {
    await tracking.startBackgroundTracking(town, null);
    advance(5);
    expect((await tracking.readBgState()).gps).toBe('good');
    await tracking.pauseBackgroundTracking();
    advance(120);
    expect((await tracking.readBgState()).gps).toBe('good');
    await tracking.resumeBackgroundTracking();
    advance(2);
    expect((await tracking.readBgState()).gps).toBe('good');
  });
});

describe('spoken announcements', () => {
  const spoken = () => (require('expo-speech').speak as jest.Mock).mock.calls.map((c) => c[0] as string);
  const longRoad = street('long', [0, 0], [2500, 0]);
  const bigTown: Area = { ...town, id: 'big', segments: [longRoad], polygon: [at(-50, -150), at(1500, -150), at(1500, 150), at(-50, 150)] };

  // Runs east at 3 m/s from x=0 to x=`toX`.
  async function runEast(toX: number, fromX = 0) {
    for (let x = fromX + 3; x <= toX; x += 3) { advance(1); await tracking.processLocationUpdate(at(x, 0), { accuracy: 4, timestamp: nowMs }); }
  }

  beforeEach(() => { (require('expo-speech').speak as jest.Mock).mockClear(); });

  it('announces every kilometre with the time and pace', async () => {
    await tracking.startBackgroundTracking(null, here(0, 0), { autoPause: true, voice: true, units: 'km' });
    await runEast(996);
    expect(spoken()).toEqual([]);
    await runEast(1005, 996);
    expect(spoken()).toHaveLength(1);
    expect(spoken()[0]).toMatch(/^1 kilometre\. Time, 5 minutes 3\d seconds\. Average pace, 5 minutes 3\d seconds per kilometre\.$/);
    await runEast(2010, 1005);
    expect(spoken()).toHaveLength(2);
    expect(spoken()[1]).toMatch(/^2 kilometres\./);
  });

  it('announces miles when the app is set to miles', async () => {
    await tracking.startBackgroundTracking(null, here(0, 0), { autoPause: true, voice: true, units: 'miles' });
    await runEast(1200);
    expect(spoken()).toEqual([]);
    await runEast(1620, 1200);
    expect(spoken()).toHaveLength(1);
    expect(spoken()[0]).toMatch(/^1 mile\./);
  });

  it('says when the runner leaves the area and when they come back', async () => {
    await tracking.startBackgroundTracking(bigTown, here(0, 0), { autoPause: true, voice: true, units: 'km' });
    const runWest = async (toX: number, fromX: number) => {
      for (let x = fromX - 3; x >= toX; x -= 3) { advance(1); await tracking.processLocationUpdate(at(x, 0), { accuracy: 4, timestamp: nowMs }); }
    };
    await runEast(900);
    expect(spoken()).toEqual([]);
    await runEast(1515, 900);     // the area ends at x=1500; the first kilometre is announced on the way
    expect(spoken()).toEqual([expect.stringMatching(/^1 kilometre/), "You've left your area"]);
    // Straight back in, seconds later: not worth saying.
    await runWest(1470, 1515);
    expect(spoken()).toHaveLength(2);
    // A minute on, out again — and this time long enough to be told about coming back.
    await runWest(1350, 1470);
    await runEast(1620, 1350);
    const aboutTheArea = () => spoken().filter((text) => !/kilometre/.test(text));
    expect(aboutTheArea()).toEqual(["You've left your area", "You've left your area"]);
    await runWest(1470, 1620);
    expect(aboutTheArea()).toEqual(["You've left your area", "You've left your area", 'Back in your area']);
  });

  it('stays silent when voice is off', async () => {
    await tracking.startBackgroundTracking(bigTown, here(0, 0), { autoPause: true, voice: false, units: 'km' });
    await runEast(1560);
    expect(spoken()).toEqual([]);
  });

  it('does not repeat a kilometre after the app restarts', async () => {
    await tracking.startBackgroundTracking(null, here(0, 0), { autoPause: true, voice: true, units: 'km' });
    await runEast(1005);
    expect(spoken()).toHaveLength(1);
    restartApp();
    (require('expo-speech').speak as jest.Mock).mockClear();
    await runEast(1100, 1005);
    expect(spoken()).toEqual([]);
  });
});

describe('fixes that arrive twice, late, or on a different clock', () => {
  // One fix a second while running east at 3 m/s. `stampedBehindMs` is how far the fixes'
  // own clock is behind the phone's.
  async function runEast(toX: number, fromX = 0, stampedBehindMs = 0) {
    for (let x = fromX + 3; x <= toX; x += 3) {
      advance(1);
      await tracking.processLocationUpdate(at(x, 0), { accuracy: 4, timestamp: nowMs - stampedBehindMs });
    }
  }
  async function stand(x: number, seconds: number, stampedBehindMs = 0) {
    for (let i = 0; i < seconds; i++) {
      advance(1);
      await tracking.processLocationUpdate(at(x + Math.sin(i) * 1.5, Math.cos(i * 1.3) * 1.5), { accuracy: 4, timestamp: nowMs - stampedBehindMs });
    }
  }

  it('listens for fixes directly as well as through the location task', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    expect(Location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    const subscription = await (Location.watchPositionAsync as jest.Mock).mock.results[0].value;
    await tracking.stopBackgroundTracking();
    expect(subscription.remove).toHaveBeenCalled();
  });

  it('still records the run when the phone refuses the location task', async () => {
    (Location.startLocationUpdatesAsync as jest.Mock).mockRejectedValueOnce(new Error('not allowed'));
    const taskStarted = await tracking.startBackgroundTracking(town, here(0, 0));
    expect(taskStarted).toBe(false);
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    // The direct line feeds the tracker.
    const deliver = (Location.watchPositionAsync as jest.Mock).mock.calls[0][1];
    for (let x = 3; x <= 60; x += 3) {
      advance(1);
      deliver({ coords: { latitude: at(x, 0).latitude, longitude: at(x, 0).longitude, accuracy: 4, speed: 3 }, timestamp: nowMs });
    }
    await tracking.stopBackgroundTracking();
    expect((await tracking.readBgState()).coveredKm).toBeCloseTo(0.06, 2);
  });

  it('counts a fix once when it arrives by both routes', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    for (let x = 3; x <= 150; x += 3) {
      advance(1);
      await tracking.processLocationUpdate(at(x, 0), { accuracy: 4, timestamp: nowMs });
      await tracking.processLocationUpdate(at(x, 0), { accuracy: 4, timestamp: nowMs });
    }
    const state = await tracking.readBgState();
    expect(state.coveredKm).toBeCloseTo(0.15, 3);
    expect(state.elapsedSeconds).toBe(50);
  });

  it('ignores a batch of old fixes that turns up minutes later', async () => {
    // What the location task does once the phone has dozed: it delivers, in one go, fixes the
    // direct line handled long ago.
    await tracking.startBackgroundTracking(town, here(0, 0));
    const startedAt = nowMs;
    await runEast(180);
    const before = await tracking.readBgState();
    for (let i = 1; i <= 60; i++) {
      await tracking.processLocationUpdate(at(i * 3, 0), { accuracy: 4, timestamp: startedAt + i * 1000 });
    }
    const after = await tracking.readBgState();
    expect(after.coveredKm).toBe(before.coveredKm);
    expect(after.gpsTrace).toHaveLength(before.gpsTrace.length);
  });

  it('handles a late batch in order when nothing arrived live (the app was closed)', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    const startedAt = nowMs;
    advance(600); // ten minutes with no JavaScript running
    for (let i = 1; i <= 60; i++) {
      await tracking.processLocationUpdate(at(i * 3, 0), { accuracy: 4, timestamp: startedAt + i * 1000 });
    }
    const state = await tracking.readBgState({ untilLastFix: true });
    expect(state.coveredKm).toBeCloseTo(0.18, 2);
    expect(state.totalSeconds).toBe(60); // timed by the fixes, not by when they were handled
  });

  it('does not announce a kilometre that was reached minutes ago', async () => {
    const speak = require('expo-speech').speak as jest.Mock;
    speak.mockClear();
    await tracking.startBackgroundTracking(null, here(0, 0), { autoPause: true, voice: true, units: 'km' });
    const startedAt = nowMs;
    advance(900);
    for (let i = 1; i <= 400; i++) {
      await tracking.processLocationUpdate(at(i * 3, 0), { accuracy: 4, timestamp: startedAt + i * 1000 });
    }
    expect((await tracking.readBgState()).coveredKm).toBeCloseTo(1.2, 1);
    expect(speak).not.toHaveBeenCalled();
    // …and it is not announced later either, once fixes are live again.
    for (let i = 401; i <= 420; i++) {
      advance(1);
      await tracking.processLocationUpdate(at(i * 3, 0), { accuracy: 4, timestamp: nowMs });
    }
    expect(speak).not.toHaveBeenCalled();
  });

  it('keeps the time when the run is paused by hand while already standing still', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0), { autoPause: true, voice: false, units: 'km' });
    await runEast(60);
    await stand(60, 90);
    const standing = await tracking.readBgState();
    expect(standing.isStill).toBe(true);
    await tracking.pauseBackgroundTracking();
    // The location task catches up with fixes taken just before the pause.
    await tracking.processLocationUpdate(at(61, 1), { accuracy: 4, timestamp: nowMs - 400 });
    await tracking.processLocationUpdate(at(60, 0), { accuracy: 4, timestamp: nowMs - 100 });
    advance(30);
    const paused = await tracking.readBgState();
    expect(paused.elapsedSeconds).toBe(standing.elapsedSeconds);
    expect(paused.totalSeconds).toBe(standing.totalSeconds);
  });

  it('does not take fixes from during a pause for new ones after resuming', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0), { autoPause: true, voice: false, units: 'km' });
    await runEast(60);
    await tracking.pauseBackgroundTracking();
    const pausedAt = nowMs;
    // Walks 90 m during the pause; the direct line sees those fixes (and ignores them).
    for (let i = 1; i <= 60; i++) {
      advance(1);
      await tracking.processLocationUpdate(at(60 + i * 1.5, 0), { accuracy: 4, timestamp: nowMs });
    }
    await tracking.resumeBackgroundTracking();
    // The location task now delivers the same minute of fixes, late.
    for (let i = 1; i <= 60; i++) {
      await tracking.processLocationUpdate(at(60 + i * 1.5, 0), { accuracy: 4, timestamp: pausedAt + i * 1000 });
    }
    await runEast(180, 150);
    const state = await tracking.readBgState();
    // 60 m before the pause and just under 30 m after it — not the 90 m walked in between.
    expect(state.coveredKm).toBeGreaterThan(0.08);
    expect(state.coveredKm).toBeLessThan(0.092);
    expect(state.gpsTrace.filter((p) => p.gap)).toHaveLength(1);
  });

  it('works on a phone whose clock is five minutes ahead of the GPS', async () => {
    const speak = require('expo-speech').speak as jest.Mock;
    speak.mockClear();
    const behind = 5 * 60_000;
    await tracking.startBackgroundTracking(null, { coord: at(0, 0), accuracyM: 4, clockLagMs: behind }, { autoPause: true, voice: true, units: 'km' });
    await runEast(600, 0, behind);
    const running = await tracking.readBgState();
    expect(running.coveredKm).toBeCloseTo(0.6, 2);
    expect(running.elapsedSeconds).toBe(200);
    expect(running.gps).toBe('good');
    expect(running.isStill).toBe(false);
    expect(running.currentSpeedMps!).toBeCloseTo(3, 0);

    await stand(600, 40, behind);
    const standing = await tracking.readBgState();
    expect(standing.isStill).toBe(true);
    expect(standing.totalSeconds).toBe(240);
    expect(standing.elapsedSeconds).toBeGreaterThanOrEqual(198);
    expect(standing.elapsedSeconds).toBeLessThanOrEqual(206);

    await tracking.pauseBackgroundTracking();
    advance(60);
    await tracking.resumeBackgroundTracking();
    await runEast(1020, 600, behind);
    const end = await tracking.readBgState();
    expect(end.coveredKm).toBeCloseTo(1.02, 1);
    expect(end.totalSeconds).toBe(380);
    expect(end.gps).toBe('good');
    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak.mock.calls[0][0]).toMatch(/^1 kilometre\. Time, 5 minutes/);
  });

  it('is not thrown by a single fix with a garbled timestamp', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    await runEast(60);
    // One fix stamped ten minutes into the future.
    advance(1);
    await tracking.processLocationUpdate(at(63, 0), { accuracy: 4, timestamp: nowMs + 600_000 });
    advance(20);
    // Nothing has arrived for 20 s: that is a lost signal, garbled fix or not.
    expect((await tracking.readBgState()).gps).toBe('lost');
  });

  it('restarts the tracking service when the app comes back to a run in progress', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    restartApp();
    await tracking.ensureTrackingService();
    expect(Location.startLocationUpdatesAsync).toHaveBeenCalledWith(
      tracking.LOCATION_TASK,
      expect.objectContaining({ foregroundService: expect.any(Object) }),
    );
    expect(Location.watchPositionAsync).toHaveBeenCalled();
  });
});
