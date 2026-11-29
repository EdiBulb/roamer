import { Area, RunRecord } from '../../src/types';
import { at, run, street } from '../helpers/geoTestUtils';

// Backing up all runs and areas to one file, and restoring it — on the same phone (nothing
// changes) or on a new one (everything comes back, painted the same).

type Storage = typeof import('../../src/services/storage');
type AreaStorage = typeof import('../../src/services/areaStorage');
type Backup = typeof import('../../src/services/backup');
type FsMock = typeof import('../helpers/fakeFileSystem');

let storage: Storage;
let areaStorage: AreaStorage;
let backup: Backup;
let fs: FsMock;

// Fresh modules over the same "disk", as after the app restarts.
function restartApp() {
  jest.resetModules();
  storage = require('../../src/services/storage');
  areaStorage = require('../../src/services/areaStorage');
  backup = require('../../src/services/backup');
}

// A new phone: empty disk, empty storage.
async function newPhone() {
  jest.resetModules();
  fs = require('expo-file-system');
  fs.__reset();
  await require('@react-native-async-storage/async-storage').default.clear();
  restartApp();
}

beforeEach(newPhone);

const main = street('main', [0, 0], [200, 0]);
const side = street('side', [0, 100], [200, 100]);
const town = (): Area => ({
  id: 'town', name: 'Town', center: at(100, 50), radiusKm: 0.2,
  polygon: [at(-10, -10), at(210, -10), at(210, 110), at(-10, 110)],
  segments: [main, side], coloredSegmentIds: [], createdAt: '2026-11-01T00:00:00.000Z',
});

function runRecord(id: string, date: string, points: [number, number][]): RunRecord {
  return {
    id, name: `Run ${id}`, date, distanceKm: 0.2, elapsedSeconds: 70,
    routeCoordinates: run(points), newStreets: [], areaId: 'town',
  };
}

// Records two runs in Town the way the app does: the area is painted from them.
async function phoneWithTwoRuns() {
  await areaStorage.saveArea(town());
  await storage.saveRunRecord(runRecord('1', '2026-11-20T08:00:00.000Z', [[0, 0], [200, 0]]));
  await storage.saveRunRecord(runRecord('2', '2026-11-21T08:00:00.000Z', [[0, 100], [120, 100]]));
  await areaStorage.repaintArea('town');
}

describe('making a backup', () => {
  it('contains every run and area', async () => {
    await phoneWithTwoRuns();
    const file = await backup.buildBackup(new Date('2026-11-29T10:00:00.000Z'));
    expect(file.app).toBe('roamer');
    expect(file.version).toBe(backup.BACKUP_VERSION);
    expect(file.runs.map((r) => r.id).sort()).toEqual(['1', '2']);
    expect(file.areas.map((a) => a.id)).toEqual(['town']);
    expect(file.exportedAt).toBe('2026-11-29T10:00:00.000Z');
  });

  it('is named after the day it was made', () => {
    expect(backup.backupFileName(new Date(2026, 10, 9))).toBe('roamer-backup-2026-11-09.json');
  });
});

describe('restoring on a new phone', () => {
  it('brings back every run and area, painted the same', async () => {
    await phoneWithTwoRuns();
    const before = (await areaStorage.loadAreas())[0];
    const text = JSON.stringify(await backup.buildBackup());

    await newPhone();
    expect(await storage.loadRunHistory()).toHaveLength(0);

    const result = await backup.importBackup(backup.parseBackup(text));
    expect(result).toEqual({ runsAdded: 2, runsAlreadyHere: 0, areasAdded: 1, areasAlreadyHere: 0 });

    restartApp(); // and it is all still there after the app restarts
    const runs = await storage.loadRunHistory();
    expect(runs.map((r) => r.id).sort()).toEqual(['1', '2']);
    const after = (await areaStorage.loadAreas())[0];
    expect(after.coloredSegmentIds).toEqual(before.coloredSegmentIds);
    expect(after.coverage).toEqual(before.coverage);
    expect(after.coloredSegmentIds).toEqual(['main']);
  });
});

describe('restoring on a phone that already has data', () => {
  it('changes nothing when the same backup is restored again', async () => {
    await phoneWithTwoRuns();
    const file = await backup.buildBackup();
    const result = await backup.importBackup(file);
    expect(result).toEqual({ runsAdded: 0, runsAlreadyHere: 2, areasAdded: 0, areasAlreadyHere: 1 });
    expect(await storage.loadRunHistory()).toHaveLength(2);
  });

  it('adds only the runs that are missing, keeps the rest, and paints the area from all of them', async () => {
    await phoneWithTwoRuns();
    const old = await backup.buildBackup();
    // After the backup, this phone recorded another run…
    await storage.saveRunRecord(runRecord('3', '2026-11-25T08:00:00.000Z', [[120, 100], [200, 100]]));
    await areaStorage.repaintArea('town');
    // …and lost run 1 (deleted by mistake).
    await storage.deleteRunRecord('1');
    await areaStorage.recalculateAreaColoredSegments('town');
    expect((await areaStorage.loadAreas())[0].coloredSegmentIds).toEqual(['side']);

    const result = await backup.importBackup(old);
    expect(result.runsAdded).toBe(1);        // run 1 is back
    expect(result.runsAlreadyHere).toBe(1);  // run 2 was still here
    expect((await storage.loadRunHistory()).map((r) => r.id).sort()).toEqual(['1', '2', '3']);
    expect((await areaStorage.loadAreas())[0].coloredSegmentIds.sort()).toEqual(['main', 'side']);
  });

  it('works out the painting again when the runs were matched to other street data', async () => {
    // The backup's copy of the area has different streets from this phone's (one of them
    // updated its street data); the restored run's own record of what it covered is ignored.
    await areaStorage.saveArea(town());
    const stale = { ...runRecord('9', '2026-11-22T08:00:00.000Z', [[0, 0], [200, 0]]), coverage: { gone: [0, 1, 2] }, coloredSegmentIds: ['gone'] };
    const file = { app: 'roamer' as const, version: 1, exportedAt: '', runs: [stale], areas: [] };
    await backup.importBackup(file);
    expect((await areaStorage.loadAreas())[0].coloredSegmentIds).toEqual(['main']);
    const restored = (await storage.loadRunHistory()).find((r) => r.id === '9')!;
    expect(Object.keys(restored.coverage ?? {})).toEqual(['main']);
  });
});

describe('reading a backup file', () => {
  it('refuses a file that is not a Roamer backup, saying so', () => {
    expect(() => backup.parseBackup('not json')).toThrow(backup.BackupError);
    expect(() => backup.parseBackup('{"hello": 1}')).toThrow(/isn't a Roamer backup/);
    expect(() => backup.parseBackup(JSON.stringify({ app: 'strava', runs: [], areas: [] }))).toThrow(backup.BackupError);
  });

  it('asks for an update when the backup comes from a newer version', () => {
    const text = JSON.stringify({ app: 'roamer', version: 99, runs: [], areas: [] });
    expect(() => backup.parseBackup(text)).toThrow(/newer version/);
  });

  it('skips damaged entries but keeps the rest', () => {
    const good = runRecord('1', '2026-11-20T08:00:00.000Z', [[0, 0], [200, 0]]);
    const text = JSON.stringify({ app: 'roamer', version: 1, runs: [good, { id: 2 }, null], areas: [town(), { name: 'no id' }] });
    const file = backup.parseBackup(text);
    expect(file.runs.map((r) => r.id)).toEqual(['1']);
    expect(file.areas.map((a) => a.id)).toEqual(['town']);
  });
});
