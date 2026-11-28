import { MAX_STATIC_URL_LENGTH, buildShareMapUrl, encodePolyline } from '../../src/utils/staticMap';
import { bboxCacheKey, bboxContains, bboxOf, clipSegmentsToPolygon, isCacheUsable } from '../../src/services/overpassApi';
import { classifyRouteCoordinates } from '../../src/services/routeClassifier';
import { buildStaticMapUrl } from '../../src/components/RunCard';
import { RoadSegment } from '../../src/types';
import { at, run, street } from '../helpers/geoTestUtils';

const fixture = require('../fixtures/cityCentre.json') as { segments: RoadSegment[] };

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
  const allIds = new Set(fixture.segments.map((s) => s.id));

  it('is empty when nothing has been painted', () => {
    expect(buildShareMapUrl(fixture.segments, new Set(), new Set(), { token })).toBe('');
  });

  it('never exceeds the length Mapbox accepts, even with every street painted', () => {
    const url = buildShareMapUrl(fixture.segments, allIds, new Set(), { token });
    expect(url.length).toBeLessThanOrEqual(MAX_STATIC_URL_LENGTH);
    expect(url.startsWith('https://api.mapbox.com/styles/v1/mapbox/dark-v11/static/path-')).toBe(true);
    expect(url.endsWith(`access_token=${token}`)).toBe(true);
  });

  it('keeps today’s streets when there is not room for everything', () => {
    const today = new Set(fixture.segments.slice(0, 30).map((s) => s.id));
    const url = buildShareMapUrl(fixture.segments, allIds, today, { token });
    const todayPaths = (url.match(/path-4\+FF6B6B/g) ?? []).length;
    expect(todayPaths).toBe(30);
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

describe('run thumbnail URL', () => {
  it('has no map for a run with a single recorded position (a line needs two points)', () => {
    expect(buildStaticMapUrl([at(0, 0)])).toBeNull();
    expect(buildStaticMapUrl([])).toBeNull();
  });

  it('builds a URL for a normal run', () => {
    expect(buildStaticMapUrl(run([[0, 0], [500, 0]]))).toContain('/static/geojson(');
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

describe('clipping streets to the drawn area', () => {
  const area = [at(0, 0), at(100, 0), at(100, 100), at(0, 100)];

  it('keeps the part of a street inside the area', () => {
    const through = street('through', [-50, 50], [10, 50], [50, 50], [90, 50], [150, 50]);
    const [clipped] = clipSegmentsToPolygon([through], area);
    expect(clipped.coordinates).toHaveLength(3);
  });

  it('drops streets that are outside, or that only touch the area with one point', () => {
    const outside = street('outside', [200, 200], [300, 200]);
    const touching = street('touching', [-50, 50], [50, 50], [50, 150]);
    expect(clipSegmentsToPolygon([outside, touching], area)).toEqual([]);
  });

  it('drops zero-length leftovers that could never be run', () => {
    const dot = street('dot', [50, 50], [50, 50]);
    expect(clipSegmentsToPolygon([dot], area)).toEqual([]);
  });
});

describe('route colours on the summary map', () => {
  const lShape = [at(0, 0), at(200, 0), at(200, 100), at(100, 100), at(100, 200), at(0, 200)];
  const centre = at(100, 100);

  it('marks the part of a run outside the drawn outline — not outside a circle around it', () => {
    // (150,150) is in the notch of the L: inside the 150 m circle, outside the area.
    const route = [at(50, 150), at(150, 150)];
    const byOutline = classifyRouteCoordinates(route, [], centre, 0.15, lShape);
    expect(byOutline.outsideLines.length).toBe(1);
    const byCircle = classifyRouteCoordinates(route, [], centre, 0.15);
    expect(byCircle.outsideLines.length).toBe(0);
  });

  it('separates new ground from streets already explored', () => {
    const explored = [street('old', [0, 50], [100, 50])];
    const route = run([[0, 50], [100, 50], [100, 20]]);
    const result = classifyRouteCoordinates(route, explored, centre, 0.3, lShape);
    expect(result.overlapLines.length).toBeGreaterThan(0);
    expect(result.outsideLines).toEqual([]);
  });

  it('returns nothing for an empty route', () => {
    expect(classifyRouteCoordinates([], [], centre, 0.3, lShape)).toEqual({ overlapLines: [], newLines: [], outsideLines: [] });
  });
});
