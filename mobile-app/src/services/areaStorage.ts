import { Area, Coordinate, CoverageMap, RoadSegment, RunRecord, TracePoint } from '../types';
import { deleteRunRecord, loadRunHistory, patchRunRecord } from './storage';
import { fetchSegmentsInPolygon } from './overpassApi';
import { coverTrace, isComplete, mergeCoverage, prepareStreets } from './matching';
import { PaintPlan, isConquered, planRunPaint } from '../utils/stats';
import { polygonCenter } from '../utils/geo';
import { dataDir, deleteJsonFile, readAllJsonFiles, readJsonFile, writeJsonFile } from './fileStore';

function haversineKm(a: Coordinate, b: Coordinate): number {
  const R = 6371;
  const dLat = ((b.latitude - a.latitude) * Math.PI) / 180;
  const dLon = ((b.longitude - a.longitude) * Math.PI) / 180;
  const lat1 = (a.latitude * Math.PI) / 180;
  const lat2 = (b.latitude * Math.PI) / 180;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.asin(Math.sqrt(x));
}

function cross2D(o: Coordinate, a: Coordinate, b: Coordinate): number {
  return (a.longitude - o.longitude) * (b.latitude - o.latitude) -
         (a.latitude - o.latitude) * (b.longitude - o.longitude);
}

function convexHull(points: Coordinate[]): Coordinate[] {
  if (points.length < 3) return [...points];
  const sorted = [...points].sort((a, b) =>
    a.longitude !== b.longitude ? a.longitude - b.longitude : a.latitude - b.latitude,
  );
  const lower: Coordinate[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross2D(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Coordinate[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross2D(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

export function areAreasAdjacent(a: Area, b: Area, thresholdKm = 0.3): boolean {
  const aVerts = a.polygon ?? [a.center];
  const bVerts = b.polygon ?? [b.center];
  for (const pa of aVerts) {
    for (const pb of bVerts) {
      if (haversineKm(pa, pb) <= thresholdKm) return true;
    }
  }
  return false;
}

// The recorded GPS path of a run. It is stored once, as routeCoordinates; gpsTrace is
// only present on records written by older versions.
function runTrace(run: RunRecord): TracePoint[] {
  return run.gpsTrace ?? run.routeCoordinates ?? [];
}

// Splits everything covered so far into complete streets and partly-run ones.
function splitCoverage(
  segments: Area['segments'],
  center: Coordinate,
  covered: CoverageMap,
  alreadyComplete: Iterable<string> = [],
): { coloredSegmentIds: string[]; coverage: CoverageMap } {
  const streets = prepareStreets(segments, center.latitude);
  const done = new Set<string>();
  for (const id of alreadyComplete) if (streets.byId.has(id)) done.add(id);
  const coverage: CoverageMap = {};
  for (const id of Object.keys(covered)) {
    const street = streets.byId.get(id);
    if (!street || done.has(id)) continue;
    if (isComplete(street, covered[id])) done.add(id);
    else if (covered[id].length > 0) coverage[id] = covered[id];
  }
  return { coloredSegmentIds: [...done], coverage };
}

// What a run's record says it did to its area.
type RunPaint = Required<Pick<RunRecord, 'coverage' | 'coloredSegmentIds' | 'paintedM'>>;

interface Repaint {
  coloredSegmentIds: string[];
  coverage: CoverageMap;
  perRun: Map<string, RunPaint>;
}

// Works out from scratch what a set of runs paints on a set of streets, taking the runs
// oldest first — the same sums the summary screen does as each run is saved. Used whenever
// the streets change under the runs (two areas merged, new street data, a new outline): the
// sample numbers in the old records belong to the old streets and mean nothing on the new ones.
async function repaintFromRuns(segments: RoadSegment[], center: Coordinate, runs: RunRecord[]): Promise<Repaint> {
  const streets = prepareStreets(segments, center.latitude);
  const oldestFirst = [...runs].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  let painted = { segments, center, coloredSegmentIds: [] as string[], coverage: {} as CoverageMap };
  const perRun = new Map<string, RunPaint>();
  for (const run of oldestFirst) {
    const trace = runTrace(run);
    const runCoverage = trace.length >= 1 ? coverTrace(streets, trace) : {};
    const plan = planRunPaint(painted, runCoverage);
    perRun.set(run.id, { coverage: runCoverage, coloredSegmentIds: plan.newlyCompleted, paintedM: Math.round(plan.paintedM) });
    painted = { ...painted, coloredSegmentIds: plan.coloredSegmentIds, coverage: plan.coverage };
    // Matching a long run takes a moment. Pausing between runs lets the loading animation move.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return { coloredSegmentIds: painted.coloredSegmentIds, coverage: painted.coverage, perRun };
}

function radiusKmOf(center: Coordinate, polygon: Coordinate[]): number {
  return Math.round(Math.max(...polygon.map((p) => haversineKm(center, p))) * 10) / 10;
}

export async function mergeAreas(areaA: Area, areaB: Area, newName: string): Promise<Area> {
  const allVertices = [...(areaA.polygon ?? [areaA.center]), ...(areaB.polygon ?? [areaB.center])];
  const hullPolygon = convexHull(allVertices);

  const newSegments = await fetchSegmentsInPolygon(hullPolygon);

  const allRuns = await loadRunHistory();
  const relevantRuns = allRuns.filter(r => r.areaId === areaA.id || r.areaId === areaB.id);

  const center = polygonCenter(hullPolygon);

  // The merged area has its own streets, so every run's route is matched against them again.
  const painted = await repaintFromRuns(newSegments, center, relevantRuns);

  const newArea: Area = {
    id: String(Date.now()),
    name: newName,
    center,
    radiusKm: radiusKmOf(center, hullPolygon),
    polygon: hullPolygon,
    segments: newSegments,
    coloredSegmentIds: painted.coloredSegmentIds,
    coverage: painted.coverage,
    createdAt: new Date().toISOString(),
  };
  newArea.conquered = isConquered(newArea);

  for (const run of relevantRuns) {
    await patchRunRecord(run.id, { areaId: newArea.id, ...painted.perRun.get(run.id) });
  }

  await deleteArea(areaA.id);
  await deleteArea(areaB.id);
  await saveArea(newArea);

  return newArea;
}

// Thrown by rebuildArea when the map data has no streets inside the outline. Nothing is
// changed: an area with no streets could never be painted.
export class NoStreetsError extends Error {
  constructor() {
    super('No streets inside this outline');
    this.name = 'NoStreetsError';
  }
}

export interface RebuildOptions {
  // A new outline for the area. Left out: the outline stays and only the street data is renewed.
  polygon?: Coordinate[];
}

// Gives an area the map's current streets (and optionally a new outline), then works out its
// painted streets again from the saved routes of its runs. This is how an area made with
// older street data — sidewalks and crossings counted as streets — gets the cleaned-up data.
//
// The streets are fetched first and nothing is written until they have arrived, so a failed
// download (it throws) leaves the area and its runs exactly as they were.
export async function rebuildArea(areaId: string, options: RebuildOptions = {}): Promise<Area> {
  const current = (await loadAreas()).find((a) => a.id === areaId);
  if (!current) throw new Error(`Area ${areaId} does not exist`);
  const polygon = options.polygon ?? current.polygon;
  if (!polygon || polygon.length < 3) throw new Error('This area has no outline to fetch streets for');

  // Always from the servers, never the cached copy: the point is to pick up what has changed.
  const segments = await fetchSegmentsInPolygon(polygon, { fresh: true });
  if (segments.length === 0) throw new NoStreetsError();

  // A new outline moves the centre, and with it the grid the street samples are numbered on.
  // That is fine here because every number is worked out again below.
  const center = options.polygon ? polygonCenter(polygon) : current.center;
  const runs = (await loadRunHistory()).filter((r) => r.areaId === areaId);
  const painted = await repaintFromRuns(segments, center, runs);

  const rebuilt: Area = {
    ...current,
    center,
    radiusKm: options.polygon ? radiusKmOf(center, polygon) : current.radiusKm,
    polygon,
    segments,
    coloredSegmentIds: painted.coloredSegmentIds,
    coverage: painted.coverage,
  };
  rebuilt.conquered = isConquered(rebuilt);

  await saveArea(rebuilt);
  for (const run of runs) await patchRunRecord(run.id, painted.perRun.get(run.id)!);
  return rebuilt;
}

// One JSON file per area: <documents>/areas/<id>.json
const areasDir = () => dataDir('areas');
const fileName = (id: string) => `${id}.json`;

// In-memory copy, newest first. Every write goes through this module, so the cache
// stays in sync and screens don't re-read every file each time they gain focus.
let cache: Area[] | null = null;

export async function loadAreas(): Promise<Area[]> {
  if (!cache) {
    const areas = await readAllJsonFiles<Area>(areasDir());
    areas.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    cache = areas;
  }
  return [...cache];
}

// Reads a single area straight from disk. Used by the background location task, which
// can run in its own JS context and does not share this module's cache.
export async function loadAreaFromDisk(id: string): Promise<Area | null> {
  return readJsonFile<Area>(areasDir(), fileName(id));
}

export async function saveArea(area: Area): Promise<void> {
  const existing = await loadAreas();
  writeJsonFile(areasDir(), fileName(area.id), area);
  cache = [area, ...existing.filter((a) => a.id !== area.id)];
}

async function updateArea(id: string, change: (area: Area) => Area): Promise<void> {
  const existing = await loadAreas();
  const current = existing.find((a) => a.id === id);
  if (!current) return;
  const updated = change(current);
  writeJsonFile(areasDir(), fileName(id), updated);
  cache = existing.map((a) => (a.id === id ? updated : a));
}

// Saves what a run painted (worked out by planRunPaint). Returns true when this run took the
// area over the conquest mark.
export async function applyRunPaint(areaId: string, plan: PaintPlan): Promise<boolean> {
  let conqueredNow = false;
  await updateArea(areaId, (a) => {
    const next: Area = { ...a, coloredSegmentIds: plan.coloredSegmentIds, coverage: plan.coverage };
    if (!a.conquered && isConquered(next)) {
      next.conquered = true;
      conqueredNow = true;
    }
    return next;
  });
  return conqueredNow;
}

export async function renameArea(id: string, newName: string): Promise<void> {
  await updateArea(id, (a) => ({ ...a, name: newName }));
}

// Deletes the area only. Its runs stay in history, no longer belonging to any area.
export async function deleteArea(id: string): Promise<void> {
  const existing = await loadAreas();
  deleteJsonFile(areasDir(), fileName(id));
  cache = existing.filter((a) => a.id !== id);
}

export async function countRunsInArea(id: string): Promise<number> {
  return (await loadRunHistory()).filter((r) => r.areaId === id).length;
}

// Deletes the area and every run recorded in it. Returns how many runs were deleted.
export async function deleteAreaWithRuns(id: string): Promise<number> {
  const runs = (await loadRunHistory()).filter((r) => r.areaId === id);
  for (const run of runs) await deleteRunRecord(run.id);
  await deleteArea(id);
  return runs.length;
}

export async function getTotalColoredSegmentCount(): Promise<number> {
  const areas = await loadAreas();
  const allIds = new Set<string>();
  for (const area of areas) {
    for (const id of area.coloredSegmentIds) {
      allIds.add(id);
    }
  }
  return allIds.size;
}

// Works an area's painted streets out again from the saved routes of all its runs, on the
// streets it has now, and rewrites what each run's record says it painted. Used after runs
// are added from a backup: their sample numbers may belong to a different copy of the
// streets, and the order of the runs decides which one completed which street.
export async function repaintArea(areaId: string): Promise<void> {
  const current = (await loadAreas()).find((a) => a.id === areaId);
  if (!current) return;
  const runs = (await loadRunHistory()).filter((r) => r.areaId === areaId);
  const painted = await repaintFromRuns(current.segments, current.center, runs);
  await updateArea(areaId, (a) => {
    const next: Area = { ...a, coloredSegmentIds: painted.coloredSegmentIds, coverage: painted.coverage };
    next.conquered = isConquered(next);
    return next;
  });
  for (const run of runs) await patchRunRecord(run.id, painted.perRun.get(run.id)!);
}

// Works the area out again from the runs that are left — after a run is deleted, the streets
// only it had covered go back to unpainted, and the conquered flag comes down if the area
// drops under the mark (otherwise the map would keep showing a flag on an area that no
// longer is conquered).
export async function recalculateAreaColoredSegments(areaId: string): Promise<void> {
  const allHistory = await loadRunHistory();
  let covered: CoverageMap = {};
  const completeFromOldRuns = new Set<string>();
  for (const run of allHistory.filter((r) => r.areaId === areaId)) {
    if (run.coverage) covered = mergeCoverage(covered, run.coverage);
    // Runs saved before coverage was recorded only know which streets they completed.
    else (run.coloredSegmentIds ?? []).forEach((id) => completeFromOldRuns.add(id));
  }
  await updateArea(areaId, (a) => {
    const next: Area = { ...a, ...splitCoverage(a.segments, a.center, covered, completeFromOldRuns) };
    next.conquered = isConquered(next);
    return next;
  });
}
