import { Coordinate } from '../types';

const EARTH_RADIUS_M = 6371000;
const DEG = Math.PI / 180;

export function haversineM(a: Coordinate, b: Coordinate): number {
  const dLat = (b.latitude - a.latitude) * DEG;
  const dLon = (b.longitude - a.longitude) * DEG;
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * DEG) * Math.cos(b.latitude * DEG) * Math.sin(dLon / 2) ** 2;
  return EARTH_RADIUS_M * 2 * Math.asin(Math.sqrt(x));
}

export interface XY { x: number; y: number }

// Flat-map projection around a reference latitude, in metres. Across a few kilometres
// the error is well under a metre, and it is far cheaper than haversine in tight loops.
export function makeProjector(refLatitude: number): (c: Coordinate) => XY {
  const ky = EARTH_RADIUS_M * DEG;
  const kx = ky * Math.cos(refLatitude * DEG);
  return (c) => ({ x: c.longitude * kx, y: c.latitude * ky });
}

// The reverse of makeProjector (same reference latitude).
export function makeUnprojector(refLatitude: number): (p: XY) => Coordinate {
  const ky = EARTH_RADIUS_M * DEG;
  const kx = ky * Math.cos(refLatitude * DEG);
  return (p) => ({ latitude: p.y / ky, longitude: p.x / kx });
}

export function distXY(a: XY, b: XY): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// Distance from point p to the line piece a–b (not the infinite line).
export function distPointToSegment(p: XY, a: XY, b: XY): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function polylineLengthM(coords: Coordinate[]): number {
  let total = 0;
  for (let i = 0; i < coords.length - 1; i++) total += haversineM(coords[i], coords[i + 1]);
  return total;
}

// The part of a line between two distances measured along it (in the line's own units).
export function slicePolyline(points: XY[], from: number, to: number): XY[] {
  const out: XY[] = [];
  let walked = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const len = distXY(a, b);
    const start = walked;
    const end = walked + len;
    walked = end;
    if (len === 0 || end < from) continue;
    if (start > to) break;
    const t0 = Math.max(0, (from - start) / len);
    const t1 = Math.min(1, (to - start) / len);
    if (out.length === 0) out.push({ x: a.x + (b.x - a.x) * t0, y: a.y + (b.y - a.y) * t0 });
    out.push({ x: a.x + (b.x - a.x) * t1, y: a.y + (b.y - a.y) * t1 });
  }
  return out;
}

export function isPointInPolygon(point: Coordinate, polygon: Coordinate[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].longitude, yi = polygon[i].latitude;
    const xj = polygon[j].longitude, yj = polygon[j].latitude;
    const intersect =
      yi > point.latitude !== yj > point.latitude &&
      point.longitude < ((xj - xi) * (point.latitude - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

// Cuts a line at the polygon's outline and returns the pieces that lie inside it.
// A street that crosses the area keeps the stretch inside — including when none of its own
// points fall inside (a long straight street passing through) — and a street that leaves and
// comes back yields two separate pieces instead of a shortcut across the outside.
export function clipLineToPolygon(line: Coordinate[], polygon: Coordinate[]): Coordinate[][] {
  if (line.length < 2 || polygon.length < 3) return [];
  const pieces: Coordinate[][] = [];
  let current: Coordinate[] | null = null;
  const lerp = (a: Coordinate, b: Coordinate, t: number): Coordinate => ({
    latitude: a.latitude + (b.latitude - a.latitude) * t,
    longitude: a.longitude + (b.longitude - a.longitude) * t,
  });

  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i];
    const b = line[i + 1];
    const rx = b.longitude - a.longitude;
    const ry = b.latitude - a.latitude;

    // Where this stretch crosses the outline, as a share (0–1) of the way from a to b.
    const cuts: number[] = [0, 1];
    for (let j = 0, k = polygon.length - 1; j < polygon.length; k = j++) {
      const c = polygon[k];
      const d = polygon[j];
      const sx = d.longitude - c.longitude;
      const sy = d.latitude - c.latitude;
      const denom = rx * sy - ry * sx;
      if (denom === 0) continue; // parallel
      const qx = c.longitude - a.longitude;
      const qy = c.latitude - a.latitude;
      const t = (qx * sy - qy * sx) / denom;
      const u = (qx * ry - qy * rx) / denom;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
    }
    cuts.sort((p, q) => p - q);

    for (let c = 0; c < cuts.length - 1; c++) {
      const t0 = cuts[c];
      const t1 = cuts[c + 1];
      if (t1 - t0 < 1e-12) continue;
      if (isPointInPolygon(lerp(a, b, (t0 + t1) / 2), polygon)) {
        if (!current) current = [lerp(a, b, t0)];
        current.push(lerp(a, b, t1));
      } else if (current) {
        pieces.push(current);
        current = null;
      }
    }
  }
  if (current) pieces.push(current);
  return pieces.filter((p) => p.length >= 2);
}

// A recorded route as the unbroken stretches it is made of: cut wherever a point is marked as
// not joined to the one before (a pause, or GPS lost for a long stretch). Drawing each stretch
// separately avoids a straight line across ground the runner never covered.
export function splitAtGaps<T extends Coordinate & { gap?: boolean }>(trace: T[]): T[][] {
  const stretches: T[][] = [];
  let current: T[] = [];
  for (const point of trace) {
    if (point.gap && current.length > 0) {
      stretches.push(current);
      current = [];
    }
    current.push(point);
  }
  if (current.length > 0) stretches.push(current);
  return stretches;
}

// Area enclosed by a polygon, in square kilometres (shoelace formula on the flat projection).
export function polygonAreaKm2(polygon: Coordinate[]): number {
  if (polygon.length < 3) return 0;
  const project = makeProjector(polygon[0].latitude);
  const pts = polygon.map(project);
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2 / 1_000_000;
}

export function polygonCenter(polygon: Coordinate[]): Coordinate {
  const latitude = polygon.reduce((s, c) => s + c.latitude, 0) / polygon.length;
  const longitude = polygon.reduce((s, c) => s + c.longitude, 0) / polygon.length;
  return { latitude, longitude };
}
