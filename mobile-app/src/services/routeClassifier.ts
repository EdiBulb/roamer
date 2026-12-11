import { Coordinate, RoadSegment, TracePoint } from '../types';
import { XY, distPointToSegment, isPointInPolygon, makeProjector } from '../utils/geo';

const OVERLAP_THRESHOLD_KM = 0.035; // 35 meters

export interface RouteClassification {
  overlapLines: Coordinate[][];
  newLines: Coordinate[][];
  outsideLines: Coordinate[][];
}

// ── "Is this point on a street that was already explored?" ────────────────────
// Asked once for every point of the route when the summary opens. Comparing each point with
// every explored street took seconds for a long run in a well-explored area — long enough,
// right after "End Run", to look like the app had frozen. So the explored streets are laid out
// on a grid first, and a point is only compared with the pieces of street in its own cell.

const OVERLAP_THRESHOLD_M = OVERLAP_THRESHOLD_KM * 1000;
const CELL_M = 60;

interface ExploredIndex {
  project: (c: Coordinate) => XY;
  // Pieces of street (from → to, in metres) by grid cell. A piece is filed under every cell
  // it comes within the threshold of.
  cells: Map<string, number[]>;
}

function buildExploredIndex(exploredSegments: RoadSegment[], refLatitude: number): ExploredIndex {
  const project = makeProjector(refLatitude);
  const cells = new Map<string, number[]>();
  for (const seg of exploredSegments) {
    for (let i = 0; i < seg.coordinates.length - 1; i++) {
      const a = project(seg.coordinates[i]);
      const b = project(seg.coordinates[i + 1]);
      const x0 = Math.floor((Math.min(a.x, b.x) - OVERLAP_THRESHOLD_M) / CELL_M);
      const x1 = Math.floor((Math.max(a.x, b.x) + OVERLAP_THRESHOLD_M) / CELL_M);
      const y0 = Math.floor((Math.min(a.y, b.y) - OVERLAP_THRESHOLD_M) / CELL_M);
      const y1 = Math.floor((Math.max(a.y, b.y) + OVERLAP_THRESHOLD_M) / CELL_M);
      for (let cx = x0; cx <= x1; cx++) {
        for (let cy = y0; cy <= y1; cy++) {
          const key = `${cx},${cy}`;
          let list = cells.get(key);
          if (!list) cells.set(key, (list = []));
          list.push(a.x, a.y, b.x, b.y);
        }
      }
    }
  }
  return { project, cells };
}

function isNearExplored(pt: Coordinate, index: ExploredIndex): boolean {
  const p = index.project(pt);
  const list = index.cells.get(`${Math.floor(p.x / CELL_M)},${Math.floor(p.y / CELL_M)}`);
  if (!list) return false;
  for (let i = 0; i < list.length; i += 4) {
    if (distPointToSegment(p, { x: list[i], y: list[i + 1] }, { x: list[i + 2], y: list[i + 3] }) < OVERLAP_THRESHOLD_M) return true;
  }
  return false;
}

function haversineKm(a: Coordinate, b: Coordinate): number {
  const R = 6371;
  const dLat = ((b.latitude - a.latitude) * Math.PI) / 180;
  const dLon = ((b.longitude - a.longitude) * Math.PI) / 180;
  const lat1 = (a.latitude * Math.PI) / 180;
  const lat2 = (b.latitude * Math.PI) / 180;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.asin(Math.sqrt(x));
}

export function classifyRouteCoordinates(
  routeCoords: TracePoint[],
  exploredSegments: RoadSegment[],
  areaCenter?: Coordinate,
  areaRadiusKm?: number,
  // The area's drawn outline. When given it decides what is "outside"; the centre + radius
  // circle is only a fallback for areas that have no outline.
  areaPolygon?: Coordinate[],
): RouteClassification {
  if (routeCoords.length === 0) return { overlapLines: [], newLines: [], outsideLines: [] };
  if (exploredSegments.length === 0 && !areaCenter) {
    return { overlapLines: [], newLines: [routeCoords], outsideLines: [] };
  }

  type Tag = 'overlap' | 'new' | 'outside';
  const isOutside = (pt: Coordinate): boolean => {
    if (areaPolygon && areaPolygon.length >= 3) return !isPointInPolygon(pt, areaPolygon);
    return !!areaCenter && areaRadiusKm !== undefined && haversineKm(pt, areaCenter) > areaRadiusKm;
  };
  const explored = buildExploredIndex(exploredSegments, areaCenter?.latitude ?? routeCoords[0].latitude);
  const rawTags: Tag[] = routeCoords.map(pt => {
    if (isOutside(pt)) return 'outside';
    return isNearExplored(pt, explored) ? 'overlap' : 'new';
  });

  // Smooth out short 'new' gaps (≤3 points) flanked by 'overlap' on both sides
  const tags = [...rawTags];
  const SMOOTH_SPAN = 5;
  for (let i = 1; i < tags.length - 1; i++) {
    if (tags[i] !== 'new') continue;
    let end = i;
    while (end < tags.length && tags[end] === 'new') end++;
    const spanLen = end - i;
    if (spanLen <= SMOOTH_SPAN && tags[i - 1] === 'overlap' && tags[end] === 'overlap') {
      for (let k = i; k < end; k++) tags[k] = 'overlap';
    }
  }

  const overlapLines: Coordinate[][] = [];
  const newLines: Coordinate[][] = [];
  const outsideLines: Coordinate[][] = [];

  let i = 0;
  while (i < routeCoords.length) {
    const tag = tags[i];
    const line: Coordinate[] = [routeCoords[i]];
    let j = i + 1;
    // A point marked `gap` starts a new stretch (pause, or GPS lost): the line stops before it.
    while (j < routeCoords.length && tags[j] === tag && !routeCoords[j].gap) {
      line.push(routeCoords[j]);
      j++;
    }
    // Include one boundary point from the next segment so lines connect
    if (j < routeCoords.length && !routeCoords[j].gap) line.push(routeCoords[j]);

    if (tag === 'overlap') overlapLines.push(line);
    else if (tag === 'new') newLines.push(line);
    else outsideLines.push(line);
    i = j;
  }

  return { overlapLines, newLines, outsideLines };
}
