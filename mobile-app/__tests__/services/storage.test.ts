import { Area, RunRecord } from '../../src/types';
import { at, run, street } from '../helpers/geoTestUtils';

// Each test gets a fresh copy of the storage modules (they keep an in-memory cache) and an
// empty in-memory file system — the same as a freshly installed app.
type Storage = typeof import('../../src/services/storage');
type AreaStorage = typeof import('../../src/services/areaStorage');
type FsMock = typeof import('../helpers/fakeFileSystem');
type Stats = typeof import('../../src/utils/stats');
type Matching = typeof import('../../src/services/matching');

let storage: Storage;
let areaStorage: AreaStorage;
let fs: FsMock;
let stats: Stats;
let matching: Matching;

function freshModules() {
  jest.resetModules();
  storage = require('../../src/services/storage');
  areaStorage = require('../../src/services/areaStorage');
  stats = require('../../src/utils/stats');
  matching = require('../../src/services/matching');
}

beforeEach(() => {
  jest.resetModules();
  fs = require('expo-file-system');
  fs.__reset();
  freshModules();
  fs = require('expo-file-system');
});

const record = (id: string, date: string, extra: Partial<RunRecord> = {}): RunRecord => ({
  id,
  name: `Run ${id}`,
  date,
  distanceKm: 1.2,
  elapsedSeconds: 600,
  routeCoordinates: run([[0, 0], [100, 0]]),
  newStreets: [],
  ...extra,
});

const area = (id: string, extra: Partial<Area> = {}): Area => ({
  id,
  name: `Area ${id}`,
  center: at(50, 50),
  radiusKm: 0.1,
  polygon: [at(0, 0), at(100, 0), at(100, 100), at(0, 100)],
  segments: Array.from({ length: 10 }, (_, i) => street(`s${i}`, [0, i * 10], [100, i * 10])),
  coloredSegmentIds: [],
  createdAt: '2026-11-01T00:00:00.000Z',
  ...extra,
});

describe('run history', () => {
  it('starts empty', async () => {
    expect(await storage.loadRunHistory()).toEqual([]);
  });

  it('saves a run and lists runs newest first', async () => {
    await storage.saveRunRecord(record('1', '2026-11-01T08:00:00.000Z'));
    await storage.saveRunRecord(record('2', '2026-11-03T08:00:00.000Z'));
    await storage.saveRunRecord(record('3', '2026-11-02T08:00:00.000Z'));
    freshModules(); // as after restarting the app: read back from disk, not from memory
    const history = await storage.loadRunHistory();
    expect(history.map((r) => r.id)).toEqual(['2', '3', '1']);
  });

  it('keeps every run after the app restarts', async () => {
    for (let i = 0; i < 25; i++) await storage.saveRunRecord(record(String(i), `2026-10-${String(i + 1).padStart(2, '0')}T08:00:00.000Z`));
    freshModules();
    expect(await storage.loadRunHistory()).toHaveLength(25);
  });

  it('stores one file per run, so one big run cannot push the others out', async () => {
    await storage.saveRunRecord(record('1', '2026-11-01T08:00:00.000Z'));
    await storage.saveRunRecord(record('2', '2026-11-02T08:00:00.000Z'));
    expect(fs.__paths()).toEqual(['/document/runs/1.json', '/document/runs/2.json']);
  });

  it('renames and adds a note without touching the rest of the record', async () => {
    await storage.saveRunRecord(record('1', '2026-11-01T08:00:00.000Z'));
    await storage.updateRunRecord('1', 'Evening loop');
    await storage.updateRunMemo('1', 'Felt good');
    freshModules();
    const [saved] = await storage.loadRunHistory();
    expect(saved).toMatchObject({ name: 'Evening loop', memo: 'Felt good', distanceKm: 1.2 });
  });

  it('deletes a run for good', async () => {
    await storage.saveRunRecord(record('1', '2026-11-01T08:00:00.000Z'));
    await storage.saveRunRecord(record('2', '2026-11-02T08:00:00.000Z'));
    await storage.deleteRunRecord('1');
    freshModules();
    expect((await storage.loadRunHistory()).map((r) => r.id)).toEqual(['2']);
  });

  it('saving the same run twice does not duplicate it', async () => {
    await storage.saveRunRecord(record('1', '2026-11-01T08:00:00.000Z'));
    await storage.saveRunRecord(record('1', '2026-11-01T08:00:00.000Z', { name: 'Renamed' }));
    const history = await storage.loadRunHistory();
    expect(history).toHaveLength(1);
    expect(history[0].name).toBe('Renamed');
  });

  it('ignores a damaged file instead of losing the whole history', async () => {
    await storage.saveRunRecord(record('1', '2026-11-01T08:00:00.000Z'));
    fs.__writeRaw('/document/runs/broken.json', '{"id":"2","name":"cut off mid-wri');
    freshModules();
    expect((await storage.loadRunHistory()).map((r) => r.id)).toEqual(['1']);
  });

  it('ignores a half-written temp file left behind by a crash', async () => {
    await storage.saveRunRecord(record('1', '2026-11-01T08:00:00.000Z'));
    fs.__writeRaw('/document/runs/2.json.tmp', '{"id":"2"');
    freshModules();
    expect(await storage.loadRunHistory()).toHaveLength(1);
  });

  it('does nothing when asked to rename a run that does not exist', async () => {
    await storage.updateRunRecord('nope', 'x');
    expect(await storage.loadRunHistory()).toEqual([]);
  });

  it('hands out a copy of the list, so a screen cannot corrupt the cache by sorting it', async () => {
    await storage.saveRunRecord(record('1', '2026-11-01T08:00:00.000Z'));
    const first = await storage.loadRunHistory();
    first.pop();
    expect(await storage.loadRunHistory()).toHaveLength(1);
  });
});

describe('areas', () => {
  it('saves areas and reads them back after a restart, newest first', async () => {
    await areaStorage.saveArea(area('a', { createdAt: '2026-11-01T00:00:00.000Z' }));
    await areaStorage.saveArea(area('b', { createdAt: '2026-11-05T00:00:00.000Z' }));
    freshModules();
    expect((await areaStorage.loadAreas()).map((a) => a.id)).toEqual(['b', 'a']);
  });

  // What a run along these streets (each 100 m, 10 m apart, running east–west) covers.
  const coverageOf = (a: Area, corners: [number, number][]) => matching.coverTrace(matching.streetsOfArea(a), run(corners));

  it('saves what a run painted: complete streets and partly-run ones', async () => {
    const a = area('a');
    await areaStorage.saveArea(a);
    // All of s0, and the first 40 m of s5 (which is 50 m further north).
    const covered = { ...coverageOf(a, [[0, 0], [100, 0]]), s5: [0, 1, 2, 3, 4] };
    const conqueredNow = await areaStorage.applyRunPaint('a', stats.planRunPaint(a, covered));
    expect(conqueredNow).toBe(false);
    freshModules();
    const [saved] = await areaStorage.loadAreas();
    expect(saved.coloredSegmentIds).toContain('s0');
    expect(saved.coloredSegmentIds).not.toContain('s5');
    expect(saved.coverage?.s5).toEqual([0, 1, 2, 3, 4]);
    expect(saved.coverage?.s0).toBeUndefined(); // complete streets are not also kept as partial
  });

  it('reports the run that takes the area over 80%, once', async () => {
    const a = area('a', { coloredSegmentIds: ['s0', 's1', 's2', 's3', 's4', 's5', 's6'] });
    await areaStorage.saveArea(a);
    const all = (id: string) => ({ [id]: Array.from({ length: 11 }, (_, i) => i) });
    expect(await areaStorage.applyRunPaint('a', stats.planRunPaint(a, all('s7')))).toBe(true);
    const [after] = await areaStorage.loadAreas();
    expect(after.conquered).toBe(true);
    expect(await areaStorage.applyRunPaint('a', stats.planRunPaint(after, all('s8')))).toBe(false);
  });

  it('renames and deletes', async () => {
    await areaStorage.saveArea(area('a'));
    await areaStorage.renameArea('a', 'Home turf');
    expect((await areaStorage.loadAreas())[0].name).toBe('Home turf');
    await areaStorage.deleteArea('a');
    freshModules();
    expect(await areaStorage.loadAreas()).toEqual([]);
  });

  it('reads one area straight from disk for the background tracker', async () => {
    await areaStorage.saveArea(area('a'));
    freshModules();
    expect((await areaStorage.loadAreaFromDisk('a'))?.name).toBe('Area a');
    expect(await areaStorage.loadAreaFromDisk('missing')).toBeNull();
  });

  it('counts each painted street once across all areas', async () => {
    await areaStorage.saveArea(area('a', { coloredSegmentIds: ['s0', 's1'] }));
    await areaStorage.saveArea(area('b', { coloredSegmentIds: ['s1', 's2', 's3'] }));
    expect(await areaStorage.getTotalColoredSegmentCount()).toBe(4);
  });

  describe('after deleting a run', () => {
    const full = Array.from({ length: 11 }, (_, i) => i);

    it('un-paints what only the deleted run had covered', async () => {
      await areaStorage.saveArea(area('a', { coloredSegmentIds: ['s0', 's1', 's2'] }));
      await storage.saveRunRecord(record('1', '2026-11-01T08:00:00.000Z', { areaId: 'a', coverage: { s0: full, s1: full } }));
      await storage.saveRunRecord(record('2', '2026-11-02T08:00:00.000Z', { areaId: 'a', coverage: { s1: full, s2: full } }));
      await storage.deleteRunRecord('2');
      await areaStorage.recalculateAreaColoredSegments('a');
      const [saved] = await areaStorage.loadAreas();
      expect([...saved.coloredSegmentIds].sort()).toEqual(['s0', 's1']);
    });

    it('keeps a street complete when the remaining runs still cover it between them', async () => {
      await areaStorage.saveArea(area('a', { coloredSegmentIds: ['s0'] }));
      await storage.saveRunRecord(record('1', '2026-11-01T08:00:00.000Z', { areaId: 'a', coverage: { s0: [0, 1, 2, 3, 4, 5] } }));
      await storage.saveRunRecord(record('2', '2026-11-02T08:00:00.000Z', { areaId: 'a', coverage: { s0: [5, 6, 7, 8, 9, 10] } }));
      await storage.saveRunRecord(record('3', '2026-11-03T08:00:00.000Z', { areaId: 'a', coverage: { s0: full } }));
      await storage.deleteRunRecord('3');
      await areaStorage.recalculateAreaColoredSegments('a');
      expect((await areaStorage.loadAreas())[0].coloredSegmentIds).toEqual(['s0']);
    });

    it('turns a complete street back into a partly-run one when half of it goes', async () => {
      await areaStorage.saveArea(area('a', { coloredSegmentIds: ['s0'] }));
      await storage.saveRunRecord(record('1', '2026-11-01T08:00:00.000Z', { areaId: 'a', coverage: { s0: [0, 1, 2, 3, 4, 5] } }));
      await storage.saveRunRecord(record('2', '2026-11-02T08:00:00.000Z', { areaId: 'a', coverage: { s0: [6, 7, 8, 9, 10] } }));
      await storage.deleteRunRecord('2');
      await areaStorage.recalculateAreaColoredSegments('a');
      const [saved] = await areaStorage.loadAreas();
      expect(saved.coloredSegmentIds).toEqual([]);
      expect(saved.coverage).toEqual({ s0: [0, 1, 2, 3, 4, 5] });
    });

    it('still understands runs saved before coverage was recorded', async () => {
      await areaStorage.saveArea(area('a', { coloredSegmentIds: ['s0', 's1', 's2'] }));
      await storage.saveRunRecord(record('1', '2026-11-01T08:00:00.000Z', { areaId: 'a', coloredSegmentIds: ['s0', 's1'] }));
      await storage.saveRunRecord(record('2', '2026-11-02T08:00:00.000Z', { areaId: 'a', coverage: { s2: full } }));
      await areaStorage.recalculateAreaColoredSegments('a');
      expect([...(await areaStorage.loadAreas())[0].coloredSegmentIds].sort()).toEqual(['s0', 's1', 's2']);
    });

    it('takes the conquered flag back down when the area drops below 80%', async () => {
      await areaStorage.saveArea(area('a', { coloredSegmentIds: ['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7'], conquered: true }));
      await storage.saveRunRecord(record('1', '2026-11-01T08:00:00.000Z', { areaId: 'a', coverage: { s0: full, s1: full, s2: full, s3: full } }));
      // The run that painted s4–s7 has been deleted; only run 1 is left.
      await areaStorage.recalculateAreaColoredSegments('a');
      const [saved] = await areaStorage.loadAreas();
      expect(saved.conquered).toBe(false);
    });

    it('keeps the flag when the area is still 80% painted', async () => {
      const ids = ['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7'];
      await areaStorage.saveArea(area('a', { coloredSegmentIds: ids, conquered: true }));
      await storage.saveRunRecord(record('1', '2026-11-01T08:00:00.000Z', { areaId: 'a', coverage: Object.fromEntries(ids.map((id) => [id, full])) }));
      await areaStorage.recalculateAreaColoredSegments('a');
      expect((await areaStorage.loadAreas())[0].conquered).toBe(true);
    });
  });

  describe('adjacency (for merging)', () => {
    it('treats areas whose corners are within 300 m as neighbours', () => {
      const a = area('a');
      const near = area('b', { polygon: [at(300, 0), at(400, 0), at(400, 100), at(300, 100)] });
      const farAway = area('c', { polygon: [at(900, 0), at(1000, 0), at(1000, 100), at(900, 100)] });
      expect(areaStorage.areAreasAdjacent(a, near)).toBe(true);
      expect(areaStorage.areAreasAdjacent(a, farAway)).toBe(false);
    });
  });
});
