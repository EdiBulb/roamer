import { Area, Coordinate, RunRecord } from '../types';
import { loadRunHistory, patchRunRecord } from './storage';
import { fetchSegmentsInPolygon } from './overpassApi';
import { matchTraceToSegments } from './matching';
import { isConquered } from '../utils/stats';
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
function runTrace(run: RunRecord): Coordinate[] {
  return run.gpsTrace ?? run.routeCoordinates ?? [];
}

export async function mergeAreas(areaA: Area, areaB: Area, newName: string): Promise<Area> {
  const allVertices = [...(areaA.polygon ?? [areaA.center]), ...(areaB.polygon ?? [areaB.center])];
  const hullPolygon = convexHull(allVertices);

  const newSegments = await fetchSegmentsInPolygon(hullPolygon);

  const allRuns = await loadRunHistory();
  const relevantRuns = allRuns.filter(r => r.areaId === areaA.id || r.areaId === areaB.id);

  const newColoredIds = new Set<string>();
  for (const run of relevantRuns) {
    const trace = runTrace(run);
    if (trace.length >= 2) {
      matchTraceToSegments(trace, newSegments).forEach(id => newColoredIds.add(id));
    }
  }

  const centerLat = hullPolygon.reduce((s, c) => s + c.latitude, 0) / hullPolygon.length;
  const centerLng = hullPolygon.reduce((s, c) => s + c.longitude, 0) / hullPolygon.length;
  const center: Coordinate = { latitude: centerLat, longitude: centerLng };
  const radiusKm = Math.max(...hullPolygon.map(p => haversineKm(center, p)));

  const newArea: Area = {
    id: String(Date.now()),
    name: newName,
    center,
    radiusKm: Math.round(radiusKm * 10) / 10,
    polygon: hullPolygon,
    segments: newSegments,
    coloredSegmentIds: Array.from(newColoredIds),
    createdAt: new Date().toISOString(),
    conquered: isConquered({ segments: newSegments, coloredSegmentIds: Array.from(newColoredIds) }),
  };

  for (const run of relevantRuns) {
    const trace = runTrace(run);
    const runColored = trace.length >= 2 ? matchTraceToSegments(trace, newSegments) : [];
    await patchRunRecord(run.id, { areaId: newArea.id, coloredSegmentIds: runColored });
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

export async function updateAreaColoredSegments(
  areaId: string,
  newColoredIds: string[],
): Promise<void> {
  await updateArea(areaId, (a) => ({
    ...a,
    coloredSegmentIds: Array.from(new Set([...a.coloredSegmentIds, ...newColoredIds])),
  }));
}

export async function renameArea(id: string, newName: string): Promise<void> {
  await updateArea(id, (a) => ({ ...a, name: newName }));
}

export async function deleteArea(id: string): Promise<void> {
  const existing = await loadAreas();
  deleteJsonFile(areasDir(), fileName(id));
  cache = existing.filter((a) => a.id !== id);
}

export async function setAreaConquered(areaId: string): Promise<void> {
  await updateArea(areaId, (a) => ({ ...a, conquered: true }));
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

export async function recalculateAreaColoredSegments(areaId: string): Promise<void> {
  const allHistory = await loadRunHistory();
  const allColoredIds = new Set<string>();
  for (const run of allHistory.filter((r) => r.areaId === areaId)) {
    (run.coloredSegmentIds ?? []).forEach((id) => allColoredIds.add(id));
  }
  // Recomputed from the runs that are left, so deleting a run can also take the flag back
  // down — otherwise the map would keep showing a conquered flag on an area that no longer is.
  await updateArea(areaId, (a) => {
    const coloredSegmentIds = Array.from(allColoredIds);
    return { ...a, coloredSegmentIds, conquered: isConquered({ segments: a.segments, coloredSegmentIds }) };
  });
}
