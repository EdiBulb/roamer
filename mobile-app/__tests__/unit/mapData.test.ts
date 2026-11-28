import { MAX_STATIC_URL_LENGTH, buildShareMapUrl, encodePolyline } from '../../src/utils/staticMap';
import {
  bboxCacheKey, bboxContains, bboxOf, buildStreetQuery, clipSegmentsToPolygon, isCacheUsable, isRunnableWay, parseOverpassWays,
} from '../../src/services/overpassApi';
import { classifyRouteCoordinates } from '../../src/services/routeClassifier';
import { buildStaticMapUrl } from '../../src/components/RunCard';
import { clipLineToPolygon, haversineM, polylineLengthM, splitAtGaps } from '../../src/utils/geo';
import { RoadSegment } from '../../src/types';
import { at, run, street } from '../helpers/geoTestUtils';

const cityCentre = require('../fixtures/osm_cityCentre.json');
const suburb = require('../fixtures/osm_suburb.json');
const cityStreets: RoadSegment[] = parseOverpassWays(cityCentre.elements);

describe('which OpenStreetMap ways count as streets', () => {
  it('keeps ordinary streets and paths', () => {
    expect(isRunnableWay({ highway: 'residential', name: 'Queen Street' })).toBe(true);
    expect(isRunnableWay({ highway: 'tertiary' })).toBe(true);
    expect(isRunnableWay({ highway: 'footway' })).toBe(true);        // a path through a park
    expect(isRunnableWay({ highway: 'path', foot: 'yes' })).toBe(true);
    expect(isRunnableWay({ highway: 'cycleway' })).toBe(true);       // shared paths are tagged this way
    expect(isRunnableWay({ highway: 'pedestrian', name: 'Vulcan Lane' })).toBe(true);
  });

  it('leaves out the footpaths and crossings that belong to a road', () => {
    expect(isRunnableWay({ highway: 'footway', footway: 'sidewalk' })).toBe(false);
    expect(isRunnableWay({ highway: 'footway', footway: 'crossing' })).toBe(false);
    expect(isRunnableWay({ highway: 'footway', footway: 'traffic_island' })).toBe(false);
  });

  it('leaves out what a runner cannot get to', () => {
    expect(isRunnableWay({ highway: 'residential', access: 'private' })).toBe(false);
    expect(isRunnableWay({ highway: 'path', foot: 'no' })).toBe(false);
    expect(isRunnableWay({ highway: 'cycleway', foot: 'no' })).toBe(false);
    expect(isRunnableWay({ highway: 'primary', motorroad: 'yes' })).toBe(false);
    // Private in general but open to walkers is fine.
    expect(isRunnableWay({ highway: 'path', access: 'private', foot: 'permissive' })).toBe(true);
  });

  it('leaves out what GPS cannot follow', () => {
    expect(isRunnableWay({ highway: 'footway', indoor: 'yes' })).toBe(false);
    expect(isRunnableWay({ highway: 'footway', level: '1' })).toBe(false);
    expect(isRunnableWay({ highway: 'footway', tunnel: 'yes', layer: '-1' })).toBe(false);
    expect(isRunnableWay({ highway: 'footway', conveying: 'yes' })).toBe(false);
    // A short passage through a building at street level stays.
    expect(isRunnableWay({ highway: 'footway', tunnel: 'building_passage' })).toBe(true);
  });

  it('leaves out outlines of squares, driveways and car parks', () => {
    expect(isRunnableWay({ highway: 'pedestrian', area: 'yes' })).toBe(false);
    expect(isRunnableWay({ highway: 'service' })).toBe(false);
    expect(isRunnableWay({ highway: 'service', name: 'Some Driveway', service: 'driveway' })).toBe(false);
    expect(isRunnableWay({ highway: 'service', name: 'Fort Lane' })).toBe(true); // a named lane is a street
  });

  it('leaves out motorways and anything that is not a way for people', () => {
    expect(isRunnableWay({ highway: 'motorway' })).toBe(false);
    expect(isRunnableWay({ highway: 'steps' })).toBe(false);
    expect(isRunnableWay({})).toBe(false);
    expect(isRunnableWay(undefined)).toBe(false);
  });

  it('drops every sidewalk and crossing in real data, even if the server sent them', () => {
    for (const fixture of [cityCentre, suburb]) {
      expect(fixture.sidewalksAndCrossings.length).toBeGreaterThan(10);
      expect(parseOverpassWays(fixture.sidewalksAndCrossings)).toEqual([]);
    }
  });

  it('turns real data into named streets, marking the wide ones', () => {
    expect(cityStreets.length).toBeGreaterThan(250);
    expect(cityStreets.length).toBeLessThanOrEqual(cityCentre.elements.length);
    expect(cityStreets.some((s) => s.name === 'Queen Street')).toBe(true);
    expect(cityStreets.some((s) => s.wide)).toBe(true);
    for (const s of cityStreets) expect(s.coordinates.length).toBeGreaterThanOrEqual(2);
  });

  it('asks the server to leave sidewalks and crossings out, and for named service lanes', () => {
    const query = buildStreetQuery({ south: -36.85, west: 174.76, north: -36.84, east: 174.77 });
    expect(query).toContain('(-36.85,174.76,-36.84,174.77)');
    expect(query).toContain('"footway"!~"^(sidewalk|crossing');
    expect(query).toContain('way["highway"="service"]["name"]');
    expect(query).toContain('out geom');
  });
});

describe('cutting streets at the edge of the area', () => {
  const square = [at(0, 0), at(100, 0), at(100, 100), at(0, 100)];

  it('keeps exactly the stretch inside', () => {
    const through = street('through', [-50, 50], [150, 50]);
    const [piece] = clipSegmentsToPolygon([through], square);
    expect(piece.id).toBe('through');
    expect(polylineLengthM(piece.coordinates)).toBeCloseTo(100, 0);
    expect(haversineM(piece.coordinates[0], at(0, 50))).toBeLessThan(0.5);
  });

  it('keeps a long straight street that passes through without having any point inside', () => {
    // This street used to disappear from the area: neither of its two points is inside.
    const pieces = clipLineToPolygon([at(-300, 30), at(400, 30)], square);
    expect(pieces).toHaveLength(1);
    expect(polylineLengthM(pieces[0])).toBeCloseTo(100, 0);
  });

  it('gives two separate pieces for a street that leaves and comes back', () => {
    // An area with a dent in its top edge; the street runs straight across the dent.
    const dented = [at(0, 0), at(300, 0), at(300, 100), at(200, 100), at(200, 20), at(100, 20), at(100, 100), at(0, 100)];
    const across = street('across', [10, 60], [290, 60]);
    const pieces = clipSegmentsToPolygon([across], dented);
    expect(pieces.map((p) => p.id)).toEqual(['across', 'across:2']);
    expect(polylineLengthM(pieces[0].coordinates)).toBeCloseTo(90, 0);
    expect(polylineLengthM(pieces[1].coordinates)).toBeCloseTo(90, 0);
  });

  it('leaves a street that is wholly inside untouched', () => {
    const inside = street('inside', [10, 10], [50, 40], [90, 90]);
    expect(clipSegmentsToPolygon([inside], square)).toEqual([inside]);
  });

  it('drops streets that are outside, and stubs too short to matter', () => {
    const outside = street('outside', [200, 200], [300, 200]);
    const stubIn = street('stub', [-50, 50], [3, 50]); // 3 m inside
    expect(clipSegmentsToPolygon([outside, stubIn], square)).toEqual([]);
  });

  it('keeps the street name and width on the pieces', () => {
    const named: RoadSegment = { ...street('q', [-50, 50], [150, 50]), name: 'Queen Street', wide: true };
    expect(clipSegmentsToPolygon([named], square)[0]).toMatchObject({ name: 'Queen Street', wide: true });
  });

  it('never returns a piece that sticks out of the area (real streets, drawn area)', () => {
    const b = cityCentre.bbox;
    const midLat = (b.south + b.north) / 2, midLon = (b.west + b.east) / 2;
    const area = [
      { latitude: b.south + 0.001, longitude: b.west + 0.001 }, { latitude: midLat, longitude: midLon - 0.0005 },
      { latitude: b.south + 0.0015, longitude: b.east - 0.001 }, { latitude: b.north - 0.001, longitude: b.east - 0.002 },
      { latitude: b.north - 0.0005, longitude: b.west + 0.002 },
    ];
    const box = bboxOf(area);
    const pieces = clipSegmentsToPolygon(cityStreets, area);
    expect(pieces.length).toBeGreaterThan(50);
    for (const piece of pieces) {
      for (const c of piece.coordinates) {
        expect(c.latitude).toBeGreaterThanOrEqual(box.south - 1e-9);
        expect(c.latitude).toBeLessThanOrEqual(box.north + 1e-9);
        expect(c.longitude).toBeGreaterThanOrEqual(box.west - 1e-9);
        expect(c.longitude).toBeLessThanOrEqual(box.east + 1e-9);
      }
    }
    // Clipping only ever removes length.
    const before = cityStreets.reduce((sum, s) => sum + polylineLengthM(s.coordinates), 0);
    const after = pieces.reduce((sum, s) => sum + polylineLengthM(s.coordinates), 0);
    expect(after).toBeLessThan(before);
    expect(new Set(pieces.map((p) => p.id)).size).toBe(pieces.length); // ids stay unique
  });
});

describe('street download cache', () => {
  const now = 1_800_000_000_000;
  const small = { south: -36.8520, west: 174.7610, north: -36.8460, east: 174.7680 };
  // Rounds to the same cache key as `small`, but reaches about 400 m further south.
  const bigger = { ...small, south: -36.8549 };

  it('rounds nearby boxes to the same key', () => {
    expect(bboxCacheKey(small)).toBe(bboxCacheKey(bigger));
  });

  it('reuses cached streets fetched for a box that covers the one asked for', () => {
    expect(isCacheUsable({ bbox: bigger, segments: [], fetchedAt: now }, small, now)).toBe(true);
  });

  it('does NOT reuse streets fetched for a smaller box — the new area would miss streets at its edge', () => {
    expect(isCacheUsable({ bbox: small, segments: [], fetchedAt: now }, bigger, now)).toBe(false);
  });

  it('expires after a week', () => {
    const eightDays = 8 * 24 * 60 * 60 * 1000;
    expect(isCacheUsable({ bbox: small, segments: [], fetchedAt: now - eightDays }, small, now)).toBe(false);
  });

  it('ignores cache files written by older versions (no box recorded)', () => {
    expect(isCacheUsable({ segments: [], fetchedAt: now } as any, small, now)).toBe(false);
    expect(isCacheUsable(null, small, now)).toBe(false);
  });

  it('computes the box around a polygon', () => {
    const box = bboxOf([at(0, 0), at(100, 0), at(100, 50)]);
    expect(bboxContains(box, bboxOf([at(10, 10), at(90, 40)]))).toBe(true);
    expect(bboxContains(box, bboxOf([at(10, 10), at(190, 40)]))).toBe(false);
  });
});

describe('encodePolyline', () => {
  it('matches the reference example from the polyline format documentation', () => {
    const encoded = encodePolyline([
      { latitude: 38.5, longitude: -120.2 },
      { latitude: 40.7, longitude: -120.95 },
      { latitude: 43.252, longitude: -126.453 },
    ]);
    expect(encoded).toBe('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  });
});

describe('share card map URL', () => {
  const token = 'pk.test';
  const allIds = new Set(cityStreets.map((s) => s.id));

  it('is empty when nothing has been painted', () => {
    expect(buildShareMapUrl(cityStreets, new Set(), new Set(), { token })).toBe('');
  });

  it('never exceeds the length Mapbox accepts, even with every street painted', () => {
    const url = buildShareMapUrl(cityStreets, allIds, new Set(), { token });
    expect(url.length).toBeLessThanOrEqual(MAX_STATIC_URL_LENGTH);
    expect(url.startsWith('https://api.mapbox.com/styles/v1/mapbox/dark-v11/static/path-')).toBe(true);
    expect(url.endsWith(`access_token=${token}`)).toBe(true);
  });

  it('keeps today’s streets when there is not room for everything', () => {
    const today = new Set(cityStreets.slice(0, 30).map((s) => s.id));
    const url = buildShareMapUrl(cityStreets, allIds, today, { token });
    expect((url.match(/path-4\+FF6B6B/g) ?? []).length).toBe(30);
    expect(url.length).toBeLessThanOrEqual(MAX_STATIC_URL_LENGTH);
  });

  it('draws today’s streets on top (listed after the older ones)', () => {
    const [a, b] = [street('a', [0, 0], [50, 0]), street('b', [0, 20], [50, 20])];
    const url = buildShareMapUrl([a, b], new Set(['a']), new Set(['b']), { token });
    expect(url.indexOf('4CAF50')).toBeLessThan(url.indexOf('FF6B6B'));
  });

  it('does not draw a street twice when it was painted before and again today', () => {
    const a = street('a', [0, 0], [50, 0]);
    const url = buildShareMapUrl([a], new Set(['a']), new Set(['a']), { token });
    expect((url.match(/path-/g) ?? []).length).toBe(1);
  });
});

describe('drawing a recorded route', () => {
  it('splits it into its unbroken stretches', () => {
    const route = [at(0, 0), at(10, 0), { ...at(200, 0), gap: true }, at(210, 0), { ...at(500, 0), gap: true }];
    expect(splitAtGaps(route).map((s) => s.length)).toEqual([2, 2, 1]);
    expect(splitAtGaps([])).toEqual([]);
    expect(splitAtGaps(run([[0, 0], [50, 0]]))).toHaveLength(1);
  });

  it('has no thumbnail for a run with a single recorded position (a line needs two points)', () => {
    expect(buildStaticMapUrl([at(0, 0)])).toBeNull();
    expect(buildStaticMapUrl([])).toBeNull();
  });

  it('draws a paused run as separate lines, not one line across the pause', () => {
    const url = buildStaticMapUrl([...run([[0, 0], [100, 0]]), { ...at(400, 0), gap: true }, at(410, 0)])!;
    const geo = JSON.parse(decodeURIComponent(url.match(/geojson\((.*)\)\/auto/)![1]));
    expect(geo.geometry.type).toBe('MultiLineString');
    expect(geo.geometry.coordinates).toHaveLength(2);
  });
});

describe('route colours on the summary map', () => {
  const lShape = [at(0, 0), at(200, 0), at(200, 100), at(100, 100), at(100, 200), at(0, 200)];
  const centre = at(100, 100);

  it('marks the part of a run outside the drawn outline — not outside a circle around it', () => {
    // (150,150) is in the notch of the L: inside the 150 m circle, outside the area.
    const route = [at(50, 150), at(150, 150)];
    expect(classifyRouteCoordinates(route, [], centre, 0.15, lShape).outsideLines.length).toBe(1);
    expect(classifyRouteCoordinates(route, [], centre, 0.15).outsideLines.length).toBe(0);
  });

  it('separates new ground from streets already explored', () => {
    const explored = [street('old', [0, 50], [100, 50])];
    const result = classifyRouteCoordinates(run([[0, 50], [100, 50], [100, 20]]), explored, centre, 0.3, lShape);
    expect(result.overlapLines.length).toBeGreaterThan(0);
    expect(result.outsideLines).toEqual([]);
  });

  it('does not connect the two sides of a pause', () => {
    const route = [...run([[10, 50], [50, 50]]), { ...at(50, 150), gap: true }, ...run([[60, 150], [90, 150]])];
    const result = classifyRouteCoordinates(route, [], centre, 0.3, lShape);
    for (const line of result.newLines) {
      for (let i = 0; i < line.length - 1; i++) expect(haversineM(line[i], line[i + 1])).toBeLessThan(30);
    }
  });

  it('returns nothing for an empty route', () => {
    expect(classifyRouteCoordinates([], [], centre, 0.3, lShape)).toEqual({ overlapLines: [], newLines: [], outsideLines: [] });
  });
});
