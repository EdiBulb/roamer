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

  it('asks the phone for a position every second / 3 m, with a visible notification', async () => {
    await tracking.startBackgroundTracking(town, here(0, 0));
    expect(Location.startLocationUpdatesAsync).toHaveBeenCalledWith(
      tracking.LOCATION_TASK,
      expect.objectContaining({
        timeInterval: 1000,
        distanceInterval: 3,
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
    // All at once, not awaited one by one — as when the OS delivers a batch.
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
    expect(state.elapsedSeconds).toBe(90); // the clock keeps running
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
