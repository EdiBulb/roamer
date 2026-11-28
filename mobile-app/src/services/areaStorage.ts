import { Area, Coordinate, CoverageMap, RunRecord, TracePoint } from '../types';
import { loadRunHistory, patchRunRecord } from './storage';
import { fetchSegmentsInPolygon } from './overpassApi';
import { completeStreetIds, coverTrace, isComplete, mergeCoverage, prepareStreets } from './matching';
import { PaintPlan, isConquered } from '../utils/stats';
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

export async function mergeAreas(areaA: Area, areaB: Area, newName: string): Promise<Area> {
  const allVertices = [...(areaA.polygon ?? [areaA.center]), ...(areaB.polygon ?? [areaB.center])];
  const hullPolygon = convexHull(allVertices);

  const newSegments = await fetchSegmentsInPolygon(hullPolygon);

  const allRuns = await loadRunHistory();
  const relevantRuns = allRuns.filter(r => r.areaId === areaA.id || r.areaId === areaB.id);

  const centerLat = hullPolygon.reduce((s, c) => s + c.latitude, 0) / hullPolygon.length;
  const centerLng = hullPolygon.reduce((s, c) => s + c.longitude, 0) / hullPolygon.length;
  const center: Coordinate = { latitude: centerLat, longitude: centerLng };
  const radiusKm = Math.max(...hullPolygon.map(p => haversineKm(center, p)));

  // The merged area has its own streets, so every run's route is matched against them again.
  const streets = prepareStreets(newSegments, center.latitude);
  let covered: CoverageMap = {};
  const perRun = new Map<string, CoverageMap>();
  for (const run of relevantRuns) {
    const trace = runTrace(run);
    const runCoverage = trace.length >= 1 ? coverTrace(streets, trace) : {};
    perRun.set(run.id, runCoverage);
    covered = mergeCoverage(covered, runCoverage);
  }
  const painted = splitCoverage(newSegments, center, covered);

  const newArea: Area = {
    id: String(Date.now()),
    name: newName,
    center,
    radiusKm: Math.round(radiusKm * 10) / 10,
    polygon: hullPolygon,
    segments: newSegments,
    coloredSegmentIds: painted.coloredSegmentIds,
    coverage: painted.coverage,
    createdAt: new Date().toISOString(),
  };
  newArea.conquered = isConquered(newArea);

  for (const run of relevantRuns) {
    const runCoverage = perRun.get(run.id) ?? {};
    await patchRunRecord(run.id, {
      areaId: newArea.id,
      coverage: runCoverage,
      coloredSegmentIds: completeStreetIds(streets, runCoverage),
    });
  }

  await deleteArea(areaA.id);
  await deleteArea(areaB.id);
  await saveArea(newArea);

  return newArea;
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

export async function deleteArea(id: string): Promise<void> {
  const existing = await loadAreas();
  deleteJsonFile(areasDir(), fileName(id));
  cache = existing.filter((a) => a.id !== id);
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
