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
