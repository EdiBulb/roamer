import { boundsAround, buildRunMapData } from '../../src/utils/runMapData';
import { coverTrace, streetsOfArea } from '../../src/services/matching';
import { polylineLengthM } from '../../src/utils/geo';
import { Area, Coordinate, RunRecord, TracePoint } from '../../src/types';
import { at, run, street } from '../helpers/geoTestUtils';

// One 400 m road with a 100 m side street at each end.
const area: Area = {
  id: 'a',
  name: 'Test',
  center: at(200, 50),
  radiusKm: 0.3,
  polygon: [at(-50, -50), at(450, -50), at(450, 150), at(-50, 150)],
  segments: [street('road', [0, 0], [400, 0]), street('west', [0, 0], [0, 100]), street('east', [400, 0], [400, 100])],
  coloredSegmentIds: [],
  createdAt: '2026-11-01T00:00:00.000Z',
};

function record(route: TracePoint[], extra: Partial<RunRecord> = {}): RunRecord {
  return {
    id: '1', name: 'Run', date: '2026-11-29T06:00:00.000Z', distanceKm: 0.2, elapsedSeconds: 60,
    routeCoordinates: route, newStreets: [], areaId: 'a', ...extra,
  };
}

const lengthOf = (lines: GeoJSON.FeatureCollection<GeoJSON.LineString> | null) =>
  (lines?.features ?? []).reduce(
    (sum, f) => sum + polylineLengthM(f.geometry.coordinates.map(([longitude, latitude]) => ({ latitude, longitude }))),
    0,
  );

describe('the map of a saved run', () => {
  it('draws every street of the area, and in green only the part this run covered', () => {
    const route = run([[0, 3], [200, 3]]); // the first half of the road
    const data = buildRunMapData(record(route, { coverage: coverTrace(streetsOfArea(area), route) }), area);

    expect(data.streets?.features).toHaveLength(3);
    // About 200 m of the 400 m road — not the whole street, and not the side streets beyond
    // their first few metres at the corner.
    expect(lengthOf(data.painted)).toBeGreaterThan(180);
    expect(lengthOf(data.painted)).toBeLessThan(260);
  });

  it('draws whole streets for a run saved before the covered parts were recorded', () => {
    const data = buildRunMapData(record(run([[0, 3], [400, 3]]), { coloredSegmentIds: ['road'] }), area);
    expect(lengthOf(data.painted)).toBeCloseTo(400, 0);
  });

  it('breaks the route where the run was paused instead of drawing a line across', () => {
    const first = run([[0, 0], [100, 0]]);
    const second: TracePoint[] = run([[300, 0], [400, 0]]);
    second[0] = { ...second[0], gap: true };
    const data = buildRunMapData(record([...first, ...second]), area);

    expect(data.route?.features).toHaveLength(2);
    expect(lengthOf(data.route)).toBeCloseTo(200, 0); // not 400
  });

  it('marks where the run started and finished', () => {
    const route = run([[0, 0], [100, 0]]);
    const data = buildRunMapData(record(route), area);
    expect(data.ends?.features.map((f) => f.properties?.kind)).toEqual(['start', 'finish']);
    expect(data.ends?.features[1].geometry.coordinates).toEqual([route[route.length - 1].longitude, route[route.length - 1].latitude]);
  });

  it('still draws the route when the area has been deleted', () => {
    const route = run([[0, 0], [100, 0]]);
    const data = buildRunMapData(record(route, { coverage: { road: [0, 1, 2] } }), null);
    expect(data.streets).toBeNull();
    expect(data.painted).toBeNull();
    expect(data.route?.features).toHaveLength(1);
    expect(data.bounds).not.toBeNull();
  });

  it('ignores covered streets the area no longer has (after a merge or a refresh)', () => {
    const data = buildRunMapData(record(run([[0, 0], [100, 0]]), { coverage: { gone: [0, 1, 2, 3] } }), area);
    expect(data.painted).toBeNull();
  });

  it('frames the route, not the whole area', () => {
    const route = run([[0, 0], [100, 0]]);
    const { bounds } = buildRunMapData(record(route), area);
    const inside = (p: Coordinate) =>
      p.longitude > bounds!.sw[0] && p.longitude < bounds!.ne[0] && p.latitude > bounds!.sw[1] && p.latitude < bounds!.ne[1];
    expect(inside(at(0, 0))).toBe(true);
    expect(inside(at(100, 0))).toBe(true);
    expect(inside(at(400, 0))).toBe(false);
  });

  it('falls back to the area outline when the run has no recorded route', () => {
    const { bounds, route, ends } = buildRunMapData(record([]), area);
    expect(route).toBeNull();
    expect(ends).toBeNull();
    expect(bounds!.sw[0]).toBeLessThan(at(-50, 0).longitude);
    expect(bounds!.ne[0]).toBeGreaterThan(at(450, 0).longitude);
  });

  it('has nothing to frame for a run with no route and no area', () => {
    expect(buildRunMapData(record([]), null).bounds).toBeNull();
  });
});

describe('boundsAround', () => {
  it('gives a single point a box of real size (a zero-size box cannot be shown)', () => {
    const p = at(0, 0);
    const b = boundsAround([p])!;
    expect(b.ne[0] - b.sw[0]).toBeGreaterThan(0.001);
    expect(b.ne[1] - b.sw[1]).toBeGreaterThan(0.001);
  });

  it('is null with no points', () => {
    expect(boundsAround([])).toBeNull();
  });
});
