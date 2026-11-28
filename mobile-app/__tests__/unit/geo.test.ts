import {
  distPointToSegment, haversineM, isPointInPolygon, makeProjector, polygonAreaKm2, polygonCenter, polylineLengthM,
} from '../../src/utils/geo';
import { at } from '../helpers/geoTestUtils';

describe('haversineM', () => {
  it('is zero for the same point', () => {
    expect(haversineM(at(0, 0), at(0, 0))).toBe(0);
  });

  it('measures 100 m east and 100 m north to within half a metre', () => {
    expect(haversineM(at(0, 0), at(100, 0))).toBeCloseTo(100, 0);
    expect(haversineM(at(0, 0), at(0, 100))).toBeCloseTo(100, 0);
  });

  it('matches a known distance: Auckland Sky Tower to Britomart is about 780 m', () => {
    const skyTower = { latitude: -36.8485, longitude: 174.7622 };
    const britomart = { latitude: -36.8442, longitude: 174.7690 };
    const d = haversineM(skyTower, britomart);
    expect(d).toBeGreaterThan(730);
    expect(d).toBeLessThan(830);
  });
});

describe('makeProjector', () => {
  it('agrees with haversine across a kilometre', () => {
    const project = makeProjector(-36.85);
    const a = at(0, 0);
    const b = at(700, 700);
    const pa = project(a);
    const pb = project(b);
    expect(Math.hypot(pb.x - pa.x, pb.y - pa.y)).toBeCloseTo(haversineM(a, b), 0);
  });
});

describe('distPointToSegment', () => {
  const a = { x: 0, y: 0 };
  const b = { x: 100, y: 0 };

  it('is the perpendicular distance beside the piece', () => {
    expect(distPointToSegment({ x: 50, y: 12 }, a, b)).toBe(12);
  });

  it('is the distance to the nearest end beyond the piece', () => {
    expect(distPointToSegment({ x: 130, y: 40 }, a, b)).toBe(50);
  });

  it('handles a piece of zero length', () => {
    expect(distPointToSegment({ x: 3, y: 4 }, a, a)).toBe(5);
  });
});

describe('isPointInPolygon', () => {
  const square = [at(0, 0), at(100, 0), at(100, 100), at(0, 100)];
  const lShape = [at(0, 0), at(200, 0), at(200, 100), at(100, 100), at(100, 200), at(0, 200)];

  it('finds points inside and outside a square', () => {
    expect(isPointInPolygon(at(50, 50), square)).toBe(true);
    expect(isPointInPolygon(at(150, 50), square)).toBe(false);
    expect(isPointInPolygon(at(50, -1), square)).toBe(false);
  });

  it('handles the notch of an L-shaped area', () => {
    expect(isPointInPolygon(at(50, 150), lShape)).toBe(true);
    expect(isPointInPolygon(at(150, 150), lShape)).toBe(false);
  });
});

describe('polygon measurements', () => {
  it('measures a 500 m square as 0.25 km²', () => {
    expect(polygonAreaKm2([at(0, 0), at(500, 0), at(500, 500), at(0, 500)])).toBeCloseTo(0.25, 2);
  });

  it('gives the same area whichever way round the corners are listed', () => {
    const corners = [at(0, 0), at(300, 0), at(300, 200), at(0, 200)];
    expect(polygonAreaKm2([...corners].reverse())).toBeCloseTo(polygonAreaKm2(corners), 4);
  });

  it('is zero for fewer than three points', () => {
    expect(polygonAreaKm2([at(0, 0), at(100, 0)])).toBe(0);
  });

  it('finds the centre of a square', () => {
    const c = polygonCenter([at(0, 0), at(100, 0), at(100, 100), at(0, 100)]);
    expect(haversineM(c, at(50, 50))).toBeLessThan(0.5);
  });

  it('adds up the length of a path', () => {
    expect(polylineLengthM([at(0, 0), at(100, 0), at(100, 50)])).toBeCloseTo(150, 0);
  });
});
