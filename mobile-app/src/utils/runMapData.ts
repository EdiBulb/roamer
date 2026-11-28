import { Area, Coordinate, RunRecord } from '../types';
import { coveragePieces, streetsOfArea } from '../services/matching';
import { splitAtGaps } from './geo';

// ── What the map of one saved run draws ───────────────────────────────────────
// Everything here comes from data stored on the phone (the run and its area), so the picture
// can be drawn with no connection: only the background map needs the internet.

export type Lines = GeoJSON.FeatureCollection<GeoJSON.LineString>;
export type Points = GeoJSON.FeatureCollection<GeoJSON.Point>;

export interface MapBounds {
  ne: [number, number]; // [longitude, latitude]
  sw: [number, number];
}

export interface RunMapData {
  streets: Lines | null;  // every street of the run's area
  painted: Lines | null;  // the parts of those streets this run covered
  route: Lines | null;    // the route as recorded, broken where the run was paused or GPS was lost
  ends: Points | null;    // where the run started and finished
  bounds: MapBounds | null;
}

function toLines(lines: Coordinate[][]): Lines | null {
  const features = lines
    .filter((line) => line.length >= 2)
    .map((line): GeoJSON.Feature<GeoJSON.LineString> => ({
      type: 'Feature',
      properties: {},
      geometry: { type: 'LineString', coordinates: line.map((c) => [c.longitude, c.latitude]) },
    }));
  return features.length > 0 ? { type: 'FeatureCollection', features } : null;
}

// A box around the points with a margin, so the route does not touch the edge of the map.
// A run of a few metres (or a single point) still gets a box of about 150 m.
export function boundsAround(points: Coordinate[]): MapBounds | null {
  if (points.length === 0) return null;
  let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
  for (const p of points) {
    if (p.latitude < minLat) minLat = p.latitude;
    if (p.latitude > maxLat) maxLat = p.latitude;
    if (p.longitude < minLng) minLng = p.longitude;
    if (p.longitude > maxLng) maxLng = p.longitude;
  }
  const latMargin = Math.max((maxLat - minLat) * 0.08, 0.0007);
  const lngMargin = Math.max((maxLng - minLng) * 0.08, 0.0007);
  return {
    ne: [maxLng + lngMargin, maxLat + latMargin],
    sw: [minLng - lngMargin, minLat - latMargin],
  };
}

// What the run covered, as lines. Runs saved by older versions have no record of the parts
// covered, only of the streets they completed — those are drawn whole.
function paintedLines(record: RunRecord, area: Area): Coordinate[][] {
  if (record.coverage && Object.keys(record.coverage).length > 0) {
    return coveragePieces(streetsOfArea(area), record.coverage);
  }
  const completed = new Set(record.coloredSegmentIds ?? []);
  if (completed.size === 0) return [];
  return area.segments.filter((s) => completed.has(s.id)).map((s) => s.coordinates);
}

// `area` is the area the run was in, or null when it had none or the area has been deleted —
// the route is then all there is to draw.
export function buildRunMapData(record: RunRecord, area: Area | null | undefined): RunMapData {
  const trace = record.routeCoordinates ?? [];
  const stretches = splitAtGaps(trace);
  const painted = area ? paintedLines(record, area) : [];

  const ends: Points | null = trace.length === 0 ? null : {
    type: 'FeatureCollection',
    features: [trace[0], trace[trace.length - 1]].map((p, i) => ({
      type: 'Feature',
      properties: { kind: i === 0 ? 'start' : 'finish' },
      geometry: { type: 'Point', coordinates: [p.longitude, p.latitude] },
    })),
  };

  // Framed on the route. A run with no recorded route falls back to what it painted, then to
  // the area itself.
  const bounds =
    boundsAround(trace) ??
    boundsAround(painted.flat()) ??
    boundsAround(area?.polygon ?? []);

  return {
    streets: area ? toLines(area.segments.map((s) => s.coordinates)) : null,
    painted: toLines(painted),
    route: toLines(stretches),
    ends,
    bounds,
  };
}
