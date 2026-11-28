import { Coordinate, RoadSegment } from '../../src/types';

// Tests describe streets and runs in metres on a flat grid (x = east, y = north) around a
// point in central Auckland; these helpers turn them into the latitude/longitude the app uses.

const ORIGIN = { latitude: -36.85, longitude: 174.76 };
const M_PER_DEG_LAT = 111194.9;
const M_PER_DEG_LON = M_PER_DEG_LAT * Math.cos((ORIGIN.latitude * Math.PI) / 180);

export function at(xM: number, yM: number): Coordinate {
  return {
    latitude: ORIGIN.latitude + yM / M_PER_DEG_LAT,
    longitude: ORIGIN.longitude + xM / M_PER_DEG_LON,
  };
}

export function street(id: string, ...points: [number, number][]): RoadSegment {
  return { id, coordinates: points.map(([x, y]) => at(x, y)) };
}

// GPS fixes every `stepM` metres along a path given by its corner points — what a runner's
// phone records at an ordinary pace.
export function run(corners: [number, number][], stepM = 10): Coordinate[] {
  const out: Coordinate[] = [at(corners[0][0], corners[0][1])];
  for (let i = 0; i < corners.length - 1; i++) {
    const [ax, ay] = corners[i];
    const [bx, by] = corners[i + 1];
    const len = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(1, Math.round(len / stepM));
    for (let s = 1; s <= steps; s++) {
      out.push(at(ax + ((bx - ax) * s) / steps, ay + ((by - ay) * s) / steps));
    }
  }
  return out;
}

// Small deterministic random generator, so "random" tests fail the same way every time.
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}
