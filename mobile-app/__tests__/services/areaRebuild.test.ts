import { Area, Coordinate, RoadSegment, RunRecord } from '../../src/types';
import { at, run, street } from '../helpers/geoTestUtils';

// Updating an area's street data, changing its outline, and deleting an area together with
// its runs. The map server is replaced by `serverStreets`: whatever is in that list is what
// "the server" has inside the outline it is asked about.

type Storage = typeof import('../../src/services/storage');
type AreaStorage = typeof import('../../src/services/areaStorage');
type Overpass = typeof import('../../src/services/overpassApi');
type Stats = typeof import('../../src/utils/stats');
type FsMock = typeof import('../helpers/fakeFileSystem');

let storage: Storage;
let areaStorage: AreaStorage;
let stats: Stats;
let fs: FsMock;

let serverStreets: RoadSegment[];
let serverDown: boolean;
let fetchCalls: { polygon: Coordinate[]; fresh: boolean }[];

function freshModules() {
  jest.resetModules();
  jest.doMock('../../src/services/overpassApi', () => {
    const actual: Overpass = jest.requireActual('../../src/services/overpassApi');
    return {
      ...actual,
      fetchSegmentsInPolygon: jest.fn(async (polygon: Coordinate[], options: { fresh?: boolean } = {}) => {
        fetchCalls.push({ polygon, fresh: !!options.fresh });
        if (serverDown) throw new Error('All Overpass endpoints failed');
        return actual.clipSegmentsToPolygon(serverStreets, polygon);
      }),
    };
  });
  storage = require('../../src/services/storage');
  areaStorage = require('../../src/services/areaStorage');
  stats = require('../../src/utils/stats');
}

beforeEach(() => {
  jest.resetModules();
  fs = require('expo-file-system');
  fs.__reset();
  serverStreets = [];
  serverDown = false;
  fetchCalls = [];
  freshModules();
});

afterEach(() => {
  jest.dontMock('../../src/services/overpassApi');
});

const SQUARE = [at(-10, -10), at(210, -10), at(210, 110), at(-10, 110)];

// Two parallel 200 m streets, 100 m apart.
const south = () => street('south', [0, 0], [200, 0]);
const north = () => street('north', [0, 100], [200, 100]);

const area = (extra: Partial<Area> = {}): Area => ({
  id: 'a1',
  name: 'Home',
  center: at(100, 50),
  radiusKm: 0.2,
  polygon: SQUARE,
  segments: [south(), north()],
  coloredSegmentIds: [],
  createdAt: '2026-11-01T00:00:00.000Z',
  ...extra,
});

const record = (id: string, date: string, corners: [number, number][], extra: Partial<RunRecord> = {}): RunRecord => ({
  id,
  name: `Run ${id}`,
  date,
  distanceKm: 0.1,
  elapsedSeconds: 60,
  routeCoordinates: run(corners),
  newStreets: [],
  areaId: 'a1',
  ...extra,
});

const savedArea = async (id = 'a1') => (await areaStorage.loadAreas()).find((a) => a.id === id)!;
const savedRun = async (id: string) => (await storage.loadRunHistory()).find((r) => r.id === id)!;

describe('updating an area\'s street data', () => {
  it('asks the map servers again instead of using the cached copy', async () => {
    serverStreets = [south(), north()];
    await areaStorage.saveArea(area());
    await areaStorage.rebuildArea('a1');
    expect(fetchCalls).toEqual([{ polygon: SQUARE, fresh: true }]);
  });

  it('swaps in the new streets and keeps the name, id, outline and creation date', async () => {
    // The area was made with a sidewalk line beside the street; the map no longer has it.
    await areaStorage.saveArea(area({ segments: [south(), street('sidewalk', [0, 6], [200, 6]), north()] }));
    serverStreets = [south(), north()];

    const rebuilt = await areaStorage.rebuildArea('a1');

    expect(rebuilt.segments.map((s) => s.id)).toEqual(['south', 'north']);
    expect(rebuilt).toMatchObject({ id: 'a1', name: 'Home', polygon: SQUARE, createdAt: '2026-11-01T00:00:00.000Z', center: at(100, 50) });
    expect((await savedArea()).segments.map((s) => s.id)).toEqual(['south', 'north']);
  });

  it('works the painted streets out again from the routes of the saved runs', async () => {
    // Old data: everything the run did was credited to a sidewalk line that no longer exists.
    await areaStorage.saveArea(area({ segments: [street('sidewalk', [0, 6], [200, 6])], coloredSegmentIds: ['sidewalk'] }));
    await storage.saveRunRecord(record('r1', '2026-11-02T08:00:00.000Z', [[0, 6], [200, 6]], { coloredSegmentIds: ['sidewalk'] }));
    serverStreets = [south(), north()];

    const rebuilt = await areaStorage.rebuildArea('a1');

    // The run went along the south street (6 m to its side), not the north one.
    expect(rebuilt.coloredSegmentIds).toEqual(['south']);
    expect(stats.areaPercent(rebuilt)).toBe(50);
    const r1 = await savedRun('r1');
    expect(r1.coloredSegmentIds).toEqual(['south']);
    expect(Object.keys(r1.coverage!)).toEqual(['south']);
    expect(r1.paintedM).toBeGreaterThan(190);
    expect(r1.paintedM).toBeLessThanOrEqual(200);
  });

  it('credits each street to the run that completed it, oldest run first', async () => {
    await areaStorage.saveArea(area());
    // Saved newest-first on purpose: the order must come from the dates, not from the list.
    await storage.saveRunRecord(record('later', '2026-11-05T08:00:00.000Z', [[100, 0], [200, 0]]));
    await storage.saveRunRecord(record('earlier', '2026-11-03T08:00:00.000Z', [[0, 0], [100, 0]]));
    serverStreets = [south(), north()];

    const rebuilt = await areaStorage.rebuildArea('a1');

    expect(rebuilt.coloredSegmentIds).toEqual(['south']);
    const earlier = await savedRun('earlier');
    const later = await savedRun('later');
    expect(earlier.coloredSegmentIds).toEqual([]);   // half a street: not complete yet
    expect(later.coloredSegmentIds).toEqual(['south']);
    // Between them the two runs added the whole street. The earlier run gets a little more
    // than half: a run paints up to the matching tolerance past where it stopped.
    expect(earlier.paintedM! + later.paintedM!).toBeGreaterThan(195);
    expect(earlier.paintedM! + later.paintedM!).toBeLessThanOrEqual(200);
    expect(earlier.paintedM).toBeGreaterThanOrEqual(100);
    expect(earlier.paintedM).toBeLessThan(130);
    expect(later.paintedM).toBeGreaterThan(65);
  });

  it('keeps a half-run street as partly painted', async () => {
    await areaStorage.saveArea(area());
    await storage.saveRunRecord(record('r1', '2026-11-02T08:00:00.000Z', [[0, 0], [100, 0]]));
    serverStreets = [south(), north()];

    const rebuilt = await areaStorage.rebuildArea('a1');

    expect(rebuilt.coloredSegmentIds).toEqual([]);
    expect(rebuilt.coverage!.south.length).toBeGreaterThan(8);
    // Half of one of two equal streets, plus the tolerance past the end of the run.
    expect(stats.areaPercent(rebuilt)).toBeGreaterThanOrEqual(25);
    expect(stats.areaPercent(rebuilt)).toBeLessThanOrEqual(32);
  });

  it('gives runs saved before coverage was recorded a proper record', async () => {
    await areaStorage.saveArea(area({ coloredSegmentIds: ['south'] }));
    await storage.saveRunRecord(record('old', '2026-08-01T08:00:00.000Z', [[0, 0], [200, 0]], { coloredSegmentIds: ['south'] }));
    serverStreets = [south(), north()];

    await areaStorage.rebuildArea('a1');

    const old = await savedRun('old');
    expect(old.coverage!.south.length).toBeGreaterThan(18);
    expect(old.coloredSegmentIds).toEqual(['south']);
  });

  it('leaves runs of other areas, and runs outside any area, alone', async () => {
    await areaStorage.saveArea(area());
    const elsewhere = record('elsewhere', '2026-11-02T08:00:00.000Z', [[0, 0], [200, 0]], { areaId: 'other', coloredSegmentIds: ['x'], paintedM: 7 });
    const free = record('free', '2026-11-02T09:00:00.000Z', [[0, 0], [200, 0]], { areaId: undefined });
    await storage.saveRunRecord(elsewhere);
    await storage.saveRunRecord(free);
    serverStreets = [south(), north()];

    const rebuilt = await areaStorage.rebuildArea('a1');

    expect(rebuilt.coloredSegmentIds).toEqual([]);
    expect(await savedRun('elsewhere')).toEqual(elsewhere);
    expect(await savedRun('free')).toEqual(free);
  });

  it('takes the conquered flag down, or puts it up, to match the new streets', async () => {
    // One street, fully run: conquered. The map now has a second street nobody has run.
    await areaStorage.saveArea(area({ segments: [south()], coloredSegmentIds: ['south'], conquered: true }));
    await storage.saveRunRecord(record('r1', '2026-11-02T08:00:00.000Z', [[0, 0], [200, 0]]));
    serverStreets = [south(), north()];
    expect((await areaStorage.rebuildArea('a1')).conquered).toBe(false);

    serverStreets = [south()];
    expect((await areaStorage.rebuildArea('a1')).conquered).toBe(true);
  });

  it('is still there after the app restarts', async () => {
    await areaStorage.saveArea(area());
    await storage.saveRunRecord(record('r1', '2026-11-02T08:00:00.000Z', [[0, 0], [200, 0]]));
    serverStreets = [south(), north()];
    await areaStorage.rebuildArea('a1');

    freshModules();

    expect((await savedArea()).coloredSegmentIds).toEqual(['south']);
    expect((await savedRun('r1')).coloredSegmentIds).toEqual(['south']);
  });

  describe('when it cannot be done', () => {
    const before = area({ segments: [street('sidewalk', [0, 6], [200, 6])], coloredSegmentIds: ['sidewalk'], conquered: true });
    const beforeRun = record('r1', '2026-11-02T08:00:00.000Z', [[0, 6], [200, 6]], { coloredSegmentIds: ['sidewalk'], paintedM: 200 });

    beforeEach(async () => {
      await areaStorage.saveArea(before);
      await storage.saveRunRecord(beforeRun);
    });

    it('changes nothing when the map servers do not answer', async () => {
      serverDown = true;
      await expect(areaStorage.rebuildArea('a1')).rejects.toThrow('All Overpass endpoints failed');
      expect(await savedArea()).toEqual(before);
      expect(await savedRun('r1')).toEqual(beforeRun);
    });

    it('changes nothing when the map has no streets inside the outline', async () => {
      serverStreets = [];
      await expect(areaStorage.rebuildArea('a1')).rejects.toBeInstanceOf(areaStorage.NoStreetsError);
      expect(await savedArea()).toEqual(before);
      expect(await savedRun('r1')).toEqual(beforeRun);
    });

    it('refuses an area that does not exist or has no outline', async () => {
      await expect(areaStorage.rebuildArea('nope')).rejects.toThrow();
      await areaStorage.saveArea(area({ id: 'round', polygon: undefined }));
      await expect(areaStorage.rebuildArea('round')).rejects.toThrow();
      expect(fetchCalls).toEqual([]);
    });
  });
});

describe('changing an area\'s outline', () => {
  // The south half of the square only: the north street is no longer inside.
  const SOUTH_HALF = [at(-10, -10), at(210, -10), at(210, 50), at(-10, 50)];

  it('fetches streets for the new outline and moves the centre with it', async () => {
    await areaStorage.saveArea(area());
    serverStreets = [south(), north()];

    const rebuilt = await areaStorage.rebuildArea('a1', { polygon: SOUTH_HALF });

    expect(fetchCalls).toEqual([{ polygon: SOUTH_HALF, fresh: true }]);
    expect(rebuilt.polygon).toEqual(SOUTH_HALF);
    expect(rebuilt.segments.map((s) => s.id)).toEqual(['south']);
    expect(rebuilt.center.latitude).toBeCloseTo(at(100, 20).latitude, 6);
    expect(rebuilt.center.longitude).toBeCloseTo(at(100, 20).longitude, 6);
    expect(rebuilt.radiusKm).toBe(0.1);
    expect(rebuilt.name).toBe('Home');
  });

  it('drops the paint on streets left outside, and keeps it on the ones still inside', async () => {
    await areaStorage.saveArea(area({ coloredSegmentIds: ['south', 'north'], conquered: true }));
    await storage.saveRunRecord(record('r1', '2026-11-02T08:00:00.000Z', [[0, 0], [200, 0]]));
    await storage.saveRunRecord(record('r2', '2026-11-03T08:00:00.000Z', [[0, 100], [200, 100]]));
    serverStreets = [south(), north()];

    const rebuilt = await areaStorage.rebuildArea('a1', { polygon: SOUTH_HALF });

    expect(rebuilt.coloredSegmentIds).toEqual(['south']);
    expect(stats.areaPercent(rebuilt)).toBe(100);
    expect((await savedRun('r1')).coloredSegmentIds).toEqual(['south']);
    // The second run is still in the area's history, but none of its streets are inside now.
    const r2 = await savedRun('r2');
    expect(r2.areaId).toBe('a1');
    expect(r2.coloredSegmentIds).toEqual([]);
    expect(r2.coverage).toEqual({});
    expect(r2.paintedM).toBe(0);
  });

  it('cuts a street at the new outline and counts only the part inside', async () => {
    const WEST_HALF = [at(-10, -10), at(100, -10), at(100, 110), at(-10, 110)];
    await areaStorage.saveArea(area());
    await storage.saveRunRecord(record('r1', '2026-11-02T08:00:00.000Z', [[0, 0], [200, 0]]));
    serverStreets = [south(), north()];

    const rebuilt = await areaStorage.rebuildArea('a1', { polygon: WEST_HALF });

    // Each street is now a 100 m piece; the run covered the whole of the south piece.
    expect(stats.areaProgress(rebuilt).totalM).toBeCloseTo(200, 0);
    expect(rebuilt.coloredSegmentIds).toEqual(['south']);
    expect(stats.areaPercent(rebuilt)).toBe(50);
  });
});

describe('deleting an area', () => {
  beforeEach(async () => {
    await areaStorage.saveArea(area());
    await areaStorage.saveArea(area({ id: 'a2', name: 'Work' }));
    await storage.saveRunRecord(record('r1', '2026-11-02T08:00:00.000Z', [[0, 0], [200, 0]]));
    await storage.saveRunRecord(record('r2', '2026-11-03T08:00:00.000Z', [[0, 0], [200, 0]]));
    await storage.saveRunRecord(record('r3', '2026-11-04T08:00:00.000Z', [[0, 0], [200, 0]], { areaId: 'a2' }));
    await storage.saveRunRecord(record('r4', '2026-11-05T08:00:00.000Z', [[0, 0], [200, 0]], { areaId: undefined }));
  });

  it('counts the runs recorded in an area', async () => {
    expect(await areaStorage.countRunsInArea('a1')).toBe(2);
    expect(await areaStorage.countRunsInArea('a2')).toBe(1);
    expect(await areaStorage.countRunsInArea('nope')).toBe(0);
  });

  it('keeps the runs when only the area is deleted', async () => {
    await areaStorage.deleteArea('a1');
    expect((await areaStorage.loadAreas()).map((a) => a.id)).toEqual(['a2']);
    expect((await storage.loadRunHistory()).map((r) => r.id).sort()).toEqual(['r1', 'r2', 'r3', 'r4']);
  });

  it('deletes the area together with its runs, and only its runs', async () => {
    expect(await areaStorage.deleteAreaWithRuns('a1')).toBe(2);
    expect((await areaStorage.loadAreas()).map((a) => a.id)).toEqual(['a2']);
    expect((await storage.loadRunHistory()).map((r) => r.id).sort()).toEqual(['r3', 'r4']);

    // Gone for good, not just from memory.
    freshModules();
    expect((await areaStorage.loadAreas()).map((a) => a.id)).toEqual(['a2']);
    expect((await storage.loadRunHistory()).map((r) => r.id).sort()).toEqual(['r3', 'r4']);
  });
});

describe('merging two areas', () => {
  it('records for each run what it added to the merged area, oldest first', async () => {
    const west = area({ id: 'w', name: 'West', polygon: [at(-10, -10), at(100, -10), at(100, 110), at(-10, 110)] });
    const east = area({ id: 'e', name: 'East', polygon: [at(100, -10), at(210, -10), at(210, 110), at(100, 110)] });
    await areaStorage.saveArea(west);
    await areaStorage.saveArea(east);
    await storage.saveRunRecord(record('second', '2026-11-05T08:00:00.000Z', [[100, 0], [200, 0]], { areaId: 'e' }));
    await storage.saveRunRecord(record('first', '2026-11-03T08:00:00.000Z', [[0, 0], [100, 0]], { areaId: 'w' }));
    serverStreets = [south(), north()];

    const merged = await areaStorage.mergeAreas(west, east, 'Both');

    expect(fetchCalls[0].fresh).toBe(false);
    expect(merged.coloredSegmentIds).toEqual(['south']);
    expect((await areaStorage.loadAreas()).map((a) => a.name)).toEqual(['Both']);
    const first = await savedRun('first');
    const second = await savedRun('second');
    expect(first.areaId).toBe(merged.id);
    expect(second.areaId).toBe(merged.id);
    expect(first.coloredSegmentIds).toEqual([]);
    expect(second.coloredSegmentIds).toEqual(['south']);
    expect(first.paintedM! + second.paintedM!).toBeGreaterThan(195);
  });
});
