import { Coordinate, RoadSegment } from '../types';

// ── Mapbox Static Images URL for the share card ───────────────────────────────
// The whole picture is described in the URL, and Mapbox rejects URLs over 8192 characters —
// the card then shows an empty map. Streets are therefore written in the compact "encoded
// polyline" form and added only while they still fit; today's streets go in first.

export const MAX_STATIC_URL_LENGTH = 8000; // a little under Mapbox's 8192 limit
const MAX_POINTS_PER_STREET = 6;

// Google's encoded polyline format (precision 5), which Mapbox path overlays accept.
export function encodePolyline(coords: Coordinate[]): string {
  let out = '';
  let prevLat = 0;
  let prevLng = 0;
  const encode = (delta: number) => {
    let v = delta < 0 ? ~(delta << 1) : delta << 1;
    while (v >= 0x20) {
      out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    out += String.fromCharCode(v + 63);
  };
  for (const c of coords) {
    const lat = Math.round(c.latitude * 1e5);
    const lng = Math.round(c.longitude * 1e5);
    encode(lat - prevLat);
    encode(lng - prevLng);
    prevLat = lat;
    prevLng = lng;
  }
  return out;
}

function thin(coords: Coordinate[], max: number): Coordinate[] {
  if (coords.length <= max) return coords;
  const step = (coords.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => coords[Math.round(i * step)]);
}

function pathOverlay(coords: Coordinate[], color: string, width: number): string {
  return `path-${width}+${color}(${encodeURIComponent(encodePolyline(thin(coords, MAX_POINTS_PER_STREET)))})`;
}

export interface ShareMapOptions {
  token: string;
  existingColor?: string; // hex without '#'
  todayColor?: string;
  style?: string;
  size?: string;
}

// Returns '' when there is nothing to draw.
export function buildShareMapUrl(
  segments: RoadSegment[],
  existingIds: Set<string>,
  todayIds: Set<string>,
  { token, existingColor = '4CAF50', todayColor = 'FF6B6B', style = 'mapbox/dark-v11', size = '600x330@2x' }: ShareMapOptions,
): string {
  const drawable = segments.filter((s) => s.coordinates.length >= 2);
  const today = drawable.filter((s) => todayIds.has(s.id));
  const existing = drawable.filter((s) => existingIds.has(s.id) && !todayIds.has(s.id));
  if (today.length === 0 && existing.length === 0) return '';

  const prefix = `https://api.mapbox.com/styles/v1/${style}/static/`;
  const suffix = `/auto/${size}?padding=40&access_token=${token}`;
  let budget = MAX_STATIC_URL_LENGTH - prefix.length - suffix.length;

  // Mapbox draws overlays in the order given, so today's streets are written last (on top) —
  // but they are budgeted first, so it is the older streets that get left out when space runs short.
  const todayParts: string[] = [];
  for (const s of today) {
    const part = pathOverlay(s.coordinates, todayColor, 4);
    if (part.length + 1 > budget) break;
    todayParts.push(part);
    budget -= part.length + 1;
  }
  const existingParts: string[] = [];
  for (const s of existing) {
    const part = pathOverlay(s.coordinates, existingColor, 3);
    if (part.length + 1 > budget) break;
    existingParts.push(part);
    budget -= part.length + 1;
  }

  const overlays = [...existingParts, ...todayParts].join(',');
  return `${prefix}${overlays}${suffix}`;
}
