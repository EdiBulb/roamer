import { Area, Coordinate } from '../../src/types';
import { at, run, street } from '../helpers/geoTestUtils';

// A whole run, driven the way the phone drives it: start, GPS fixes arriving one by one,
// pauses, the app being restarted mid-run, finish. Only the clock and the native location
// module are faked.

type Tracking = typeof import('../../src/services/bgTracking');
type AreaStorage = typeof import('../../src/services/areaStorage');
type Matching = typeof import('../../src/services/matching');

let tracking: Tracking;
let areaStorage: AreaStorage;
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

// Feeds GPS fixes at running pace: one every 3 seconds.
async function feed(points: Coordinate[], accuracy = 5) {
  for (const p of points) {
    advance(3);
    await tracking.processLocationUpdate(p, { accuracy, timestamp: nowMs });
  }
}

describe('a normal run', () => {
  it('records distance, time, the route and the streets painted', async () => {
    const route = run([[0, 0], [200, 0]]);
    await tracking.startBackgroundTracking(town, route[0]);
    await feed(route.slice(1));

    const state = await tracking.readBgState();
    expect(state.coveredKm).toBeCloseTo(0.2, 2);
    expect(state.elapsedSeconds).toBe(60);
    expect(state.gpsTrace).toHaveLength(21);
    expect([...state.coloredIds]).toEqual(['main']); // the crossed street is not painted
    expect(state.isPaused).toBe(false);
  });

  it('starts the OS location service with a visible notification', async () => {
    await tracking.startBackgroundTracking(town, at(0, 0));
    expect(Location.startLocationUpdatesAsync).toHaveBeenCalledWith(
      tracking.LOCATION_TASK,
      expect.objectContaining({ foregroundService: expect.objectContaining({ notificationTitle: expect.any(String) }) }),
    );
  });

  it('reports failure when the OS refuses to start background tracking', async () => {
    Location.startLocationUpdatesAsync.mockRejectedValueOnce(new Error('not allowed'));
    expect(await tracking.startBackgroundTracking(town, at(0, 0))).toBe(false);
  });

  it('tracks distance without painting anything when there is no area', async () => {
    const route = run([[0, 0], [200, 0]]);
    await tracking.startBackgroundTracking(null, route[0]);
    await feed(route.slice(1));
    const state = await tracking.readBgState();
    expect(state.coveredKm).toBeCloseTo(0.2, 2);
    expect(state.coloredIds.size).toBe(0);
  });

  it('paints the same streets live as the whole-trace check does when the run is saved', async () => {
    const route = run([[0, 0], [100, 0], [100, 100]]);
    await tracking.startBackgroundTracking(town, route[0]);
    await feed(route.slice(1));
    const state = await tracking.readBgState();
    const { matchTraceToSegments } = require('../../src/services/matching') as Matching;
    expect([...state.coloredIds].sort()).toEqual(matchTraceToSegments(state.gpsTrace, town.segments).sort());
  });
});

describe('pausing', () => {
  it('ignores positions and stops the clock while paused', async () => {
    const route = run([[0, 0], [100, 0]]);
    await tracking.startBackgroundTracking(town, route[0]);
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

  it('does not count the walk from where you paused to where you resumed', async () => {
    await tracking.startBackgroundTracking(town, at(0, 0));
    await feed(run([[0, 0], [50, 0]]).slice(1));
    await tracking.pauseBackgroundTracking();
    advance(300);
    await tracking.resumeBackgroundTracking();
    await feed([at(50, 90)]);              // resumed 90 m away
    await feed([at(50, 100)]);
    const state = await tracking.readBgState();
    expect(state.coveredKm).toBeCloseTo(0.06, 2); // 50 m before + 10 m after, not the 90 m between
  });

  it('excludes a pause that is still going when the run is finished', async () => {
    await tracking.startBackgroundTracking(town, at(0, 0));
    advance(100);
    await tracking.pauseBackgroundTracking();
    advance(500);
    const state = await tracking.readBgState();
    expect(state.elapsedSeconds).toBe(100);
    expect(state.isPaused).toBe(true);
  });

  it('adds up several pauses', async () => {
    await tracking.startBackgroundTracking(town, at(0, 0));
    advance(60);
    await tracking.pauseBackgroundTracking(); advance(30); await tracking.resumeBackgroundTracking();
    advance(60);
    await tracking.pauseBackgroundTracking(); advance(45); await tracking.resumeBackgroundTracking();
    advance(60);
    expect((await tracking.readBgState()).elapsedSeconds).toBe(180);
  });
});

describe('bad GPS', () => {
  it('ignores a single wild jump', async () => {
    await tracking.startBackgroundTracking(town, at(0, 0));
    await feed(run([[0, 0], [50, 0]]).slice(1));
    await feed([at(50, 600)]);              // 600 m away, 3 s later
    await feed(run([[50, 0], [100, 0]]).slice(1));
    const state = await tracking.readBgState();
    expect(state.coveredKm).toBeCloseTo(0.1, 2);
    expect(state.gpsTrace).toHaveLength(11);
  });

  it('ignores fixes the phone marks as inaccurate', async () => {
    await tracking.startBackgroundTracking(town, at(0, 0));
    await feed([at(10, 0)]);
    await feed([at(40, 30)], 80);
    await feed([at(20, 0)]);
    const state = await tracking.readBgState();
    expect(state.coveredKm).toBeCloseTo(0.02, 3);
    expect(state.gpsTrace).toHaveLength(3);
  });

  it('accepts a new place after it keeps being reported, without counting the jump as distance', async () => {
    await tracking.startBackgroundTracking(town, at(0, 0));
    await feed([at(10, 0)]);
    // The runner really is 800 m away now (e.g. GPS came back after a tunnel).
    await feed([at(800, 0), at(805, 0), at(810, 0), at(815, 0), at(825, 0)]);
    const state = await tracking.readBgState();
    expect(state.gpsTrace.length).toBeGreaterThanOrEqual(3);
    expect(state.coveredKm).toBeLessThan(0.05);
    const last = state.gpsTrace[state.gpsTrace.length - 1];
    expect(last).toEqual(at(825, 0));
  });
});

describe('the app being closed mid-run', () => {
  it('keeps painting a street that was half run before the restart', async () => {
    await areaStorage.saveArea(town); // the restarted tracker has to load the area from disk
    const route = run([[0, 0], [200, 0]]);
    await tracking.startBackgroundTracking(town, route[0]);
    await feed(route.slice(1, 9));         // 80 m: not enough to paint yet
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

    await tracking.startBackgroundTracking(town, at(0, 0));
    restartApp();
    Location.hasStartedLocationUpdatesAsync.mockResolvedValueOnce(true);
    expect(await tracking.getUnfinishedRun()).toEqual({ areaId: 'town', isPaused: false, trackingAlive: true });

    Location.hasStartedLocationUpdatesAsync.mockResolvedValueOnce(false);
    expect((await tracking.getUnfinishedRun())?.trackingAlive).toBe(false);
  });

  it('remembers that the run was paused', async () => {
    await tracking.startBackgroundTracking(null, at(0, 0));
    await tracking.pauseBackgroundTracking();
    restartApp();
    expect(await tracking.getUnfinishedRun()).toMatchObject({ areaId: null, isPaused: true });
  });

  it('measures a dead run up to its last recorded position, not up to "now"', async () => {
    await tracking.startBackgroundTracking(town, at(0, 0));
    await feed(run([[0, 0], [100, 0]]).slice(1)); // 30 s of running
    advance(6 * 3600);                             // the phone sat in a drawer for six hours
    expect((await tracking.readBgState()).elapsedSeconds).toBe(30 + 6 * 3600);
    expect((await tracking.readBgState({ untilLastFix: true })).elapsedSeconds).toBe(30);
  });
});

describe('finishing', () => {
  it('leaves nothing behind once the run is cleared', async () => {
    await tracking.startBackgroundTracking(town, at(0, 0));
    await feed([at(10, 0)]);
    await tracking.clearBgState();
    expect(await tracking.getUnfinishedRun()).toBeNull();
    const keys = await AsyncStorage.getAllKeys();
    expect(keys.filter((k) => k.startsWith('@roamer/bg_'))).toEqual([]);
  });

  it('ignores a late GPS fix that arrives after the run was cleared', async () => {
    await tracking.startBackgroundTracking(town, at(0, 0));
    await tracking.clearBgState();
    await feed([at(10, 0)]);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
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
  const pending = { gpsTrace: run([[0, 0], [50, 0]]), coveredKm: 0.05, elapsedSeconds: 15, coloredIds: ['main'], areaId: 'town' };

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

describe('very long runs', () => {
  it('keeps the stored route bounded without losing its start or the distance', async () => {
    await tracking.startBackgroundTracking(null, at(0, 0));
    // 45 km in a straight line: 4,500 fixes.
    for (let i = 1; i <= 4500; i++) {
      advance(3);
      await tracking.processLocationUpdate(at(i * 10, 0), { accuracy: 5, timestamp: nowMs });
    }
    const state = await tracking.readBgState();
    expect(state.coveredKm).toBeCloseTo(45, 0);
    expect(state.gpsTrace.length).toBeLessThanOrEqual(4000);
    expect(state.gpsTrace[0]).toEqual(at(0, 0));
    expect(state.gpsTrace[state.gpsTrace.length - 1]).toEqual(at(45000, 0));
  }, 60000);
});
