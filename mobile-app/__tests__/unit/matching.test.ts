import {
  COMPLETE_AT, MAX_JOIN_M, completeStreetIds, coverTrace, coveragePieces, isComplete, matchTraceToSegments,
  mergeCoverage, paintedLengthM, prepareStreets, sampleLine,
} from '../../src/services/matching';
import { newTrackerState, trackFix } from '../../src/services/runTracker';
import { haversineM, polylineLengthM } from '../../src/utils/geo';
import { CoverageMap, RoadSegment, TracePoint } from '../../src/types';
import { at, run, seededRandom, street } from '../helpers/geoTestUtils';
import { parseOverpassWays } from '../../src/services/overpassApi';

// A small neighbourhood:
//   main      200 m east–west street, described by just its two ends (as long straight streets are in OSM)
//   cross     200 m north–south street crossing main at its middle
//   stub      10 m connector at the crossing
//   near      parallel street 12 m north (the other carriageway of the same road)
//   far       parallel street 45 m north — a different street
const main = street('main', [0, 0], [200, 0]);
const cross = street('cross', [100, -100], [100, 100]);
const stub = street('stub', [100, 0], [100, 10]);
const near = street('near', [0, 12], [200, 12]);
const far = street('far', [0, 45], [200, 45]);
const town = [main, cross, stub, near, far];
const REF_LAT = -36.85;

const streetsOf = (segments: RoadSegment[]) => prepareStreets(segments, REF_LAT);
const cover = (trace: TracePoint[], segments: RoadSegment[]) => coverTrace(streetsOf(segments), trace);
// Share of a street's samples that a route covered.
const share = (coverage: CoverageMap, segments: RoadSegment[], id: string) =>
  (coverage[id]?.length ?? 0) / streetsOf(segments).byId.get(id)!.samples.length;
const complete = (trace: TracePoint[], segments: RoadSegment[]) =>
  completeStreetIds(streetsOf(segments), cover(trace, segments)).sort();

describe('sampleLine', () => {
  it('puts a sample at both ends and every 10 m in between', () => {
    const samples = sampleLine([{ x: 0, y: 0 }, { x: 35, y: 0 }]);
    expect(samples.map((s) => s.x)).toEqual([0, 10, 20, 30, 35]);
  });

  it('keeps counting distance across corners', () => {
    const samples = sampleLine([{ x: 0, y: 0 }, { x: 15, y: 0 }, { x: 15, y: 15 }]);
    expect(samples).toHaveLength(4);
    expect(samples[2]).toMatchObject({ x: 15, y: 5 });
  });

  it('records the direction of the street at each sample', () => {
    for (const s of sampleLine([{ x: 0, y: 0 }, { x: 0, y: 40 }])) expect([s.tx, s.ty]).toEqual([0, 1]);
  });

  it('returns a single sample for a street whose points all coincide', () => {
    expect(sampleLine([{ x: 5, y: 5 }, { x: 5, y: 5 }])).toHaveLength(1);
  });
});

describe('what a run paints', () => {
  it('paints the street that was run, from end to end', () => {
    const coverage = cover(run([[0, 0], [200, 0]]), town);
    expect(share(coverage, town, 'main')).toBe(1);
    expect(complete(run([[0, 0], [200, 0]]), town)).toContain('main');
  });

  it('paints exactly as far as the runner went', () => {
    // 80 m along a 200 m street: 8 of the 21 samples, plus the 20 m the tolerance reaches ahead.
    const coverage = cover(run([[0, 0], [80, 0]]), [main]);
    const hits = [...coverage.main].sort((a, b) => a - b);
    expect(hits[0]).toBe(0);
    expect(hits[hits.length - 1]).toBe(10); // the sample at 100 m
    expect(hits).toHaveLength(11);
    expect(complete(run([[0, 0], [80, 0]]), [main])).toEqual([]);
  });

  it('does not paint a street that was only crossed at an intersection', () => {
    const coverage = cover(run([[0, 0], [200, 0]]), town);
    expect(coverage.cross).toBeUndefined();
  });

  it('paints the other carriageway 12 m away, but not a different street 45 m away', () => {
    const coverage = cover(run([[0, 0], [200, 0]]), town);
    expect(share(coverage, town, 'near')).toBe(1);
    expect(coverage.far).toBeUndefined();
  });

  it('paints a very short connector when the runner passes right by it', () => {
    expect(complete(run([[0, 0], [200, 0]]), town)).toContain('stub');
  });

  it('paints the cross street when that is the one being run', () => {
    const coverage = cover(run([[100, -100], [100, 100]]), town);
    expect(share(coverage, town, 'cross')).toBe(1);
    expect(coverage.main).toBeUndefined();
  });

  it('paints both streets when the run turns the corner', () => {
    const coverage = cover(run([[0, 0], [100, 0], [100, 100]]), town);
    // main is covered up to the corner (and the tolerance beyond it); cross from the corner on.
    expect(share(coverage, town, 'main')).toBeGreaterThan(0.5);
    expect(share(coverage, town, 'main')).toBeLessThan(0.7);
    expect(share(coverage, town, 'cross')).toBeGreaterThanOrEqual(0.45);
  });

  it('still paints the street when GPS is 12 m off to the side', () => {
    expect(share(cover(run([[0, -12], [200, -12]]), [main]), [main], 'main')).toBe(1);
  });

  it('does not paint the street when the runner is 30 m away from it', () => {
    expect(cover(run([[0, 30], [200, 30]]), [main])).toEqual({});
  });

  it('does not paint a long street for standing at one end of it', () => {
    const standing = Array.from({ length: 20 }, () => at(0, 0));
    expect(cover(standing, [main])).toEqual({});
  });

  it('paints nothing for an empty route', () => {
    expect(cover([], town)).toEqual({});
  });

  it('gives a four-lane road more room than an ordinary street', () => {
    const ordinary = street('ordinary', [0, 0], [200, 0]);
    const wide: RoadSegment = { ...street('wide', [0, 0], [200, 0]), wide: true };
    const footpath = run([[0, 24], [200, 24]]); // 24 m from the centre line
    expect(cover(footpath, [ordinary])).toEqual({});
    expect(share(cover(footpath, [wide]), [wide], 'wide')).toBe(1);
  });
});

describe('breaks in the route', () => {
  it('joins fixes up to 150 m apart (GPS lost for a short stretch) and paints in between', () => {
    const trace = [at(0, 0), at(10, 0), at(20, 0), at(150, 0), at(160, 0)];
    expect(share(cover(trace, [main]), [main], 'main')).toBeGreaterThan(0.8);
  });

  it('does not join fixes further apart than that', () => {
    const longStreet = street('long', [0, 0], [600, 0]);
    const trace = [at(0, 0), at(10, 0), at(20, 0), at(20 + MAX_JOIN_M + 30, 0), at(20 + MAX_JOIN_M + 40, 0)];
    const hits = cover(trace, [longStreet]).long;
    // Nothing between 40 m and 180 m along the street.
    expect(hits.filter((i) => i >= 5 && i <= 17)).toEqual([]);
  });

  it('does not paint across a pause, even when the two ends are close', () => {
    // Paused at 40 m, resumed at 120 m: the 80 m in between was not run.
    const trace: TracePoint[] = [...run([[0, 0], [40, 0]]), { ...at(120, 0), gap: true }, ...run([[130, 0], [200, 0]])];
    const hits = cover(trace, [main]).main;
    expect(hits).not.toContain(8);  // 80 m
    expect(hits).toContain(2);
    expect(hits).toContain(16);
  });
});

describe('completing a street', () => {
  const streets = streetsOf([main]);
  const mainStreet = streets.byId.get('main')!;

  it(`counts a street as complete at ${COMPLETE_AT * 100}% of its length`, () => {
    const upTo = (n: number) => Array.from({ length: n }, (_, i) => i);
    expect(isComplete(mainStreet, upTo(16))).toBe(false); // 16 of 21 samples = 76%
    expect(isComplete(mainStreet, upTo(17))).toBe(true);  // 81%
    expect(isComplete(mainStreet, undefined)).toBe(false);
  });

  it('counts a partly-run street for the part that was run', () => {
    expect(paintedLengthM(mainStreet, [0, 1, 2, 3, 4, 5, 6])).toBeCloseTo(200 / 3, 0);
    expect(paintedLengthM(mainStreet, Array.from({ length: 18 }, (_, i) => i))).toBeCloseTo(200, 0);
    expect(paintedLengthM(mainStreet, undefined)).toBe(0);
  });

  it('adds up two runs that each covered half the street', () => {
    const first = cover(run([[0, 0], [90, 0]]), [main]);
    const second = cover(run([[200, 0], [110, 0]]), [main]);
    expect(isComplete(mainStreet, first.main)).toBe(false);
    expect(isComplete(mainStreet, second.main)).toBe(false);
    expect(isComplete(mainStreet, mergeCoverage(first, second).main)).toBe(true);
  });

  it('merging never loses or duplicates samples', () => {
    const merged = mergeCoverage({ a: [0, 1, 2], b: [5] }, { a: [2, 3], c: [0] });
    expect(merged.a.sort()).toEqual([0, 1, 2, 3]);
    expect(merged.b).toEqual([5]);
    expect(merged.c).toEqual([0]);
  });

  it('matchTraceToSegments lists the streets a route ran end to end', () => {
    expect(matchTraceToSegments(run([[0, 0], [200, 0]]), [main, cross, far]).sort()).toEqual(['main']);
  });
});

describe('drawing partly-run streets', () => {
  const streets = streetsOf([main]);

  it('draws one line for one stretch, as long as the part that was run', () => {
    const pieces = coveragePieces(streets, { main: [0, 1, 2, 3, 4] });
    expect(pieces).toHaveLength(1);
    expect(polylineLengthM(pieces[0])).toBeCloseTo(45, 0); // 0–40 m plus half a spacing beyond
    expect(haversineM(pieces[0][0], at(0, 0))).toBeLessThan(0.5);
  });

  it('draws separate lines for separate stretches', () => {
    const pieces = coveragePieces(streets, { main: [0, 1, 2, 10, 11, 20] });
    expect(pieces).toHaveLength(3);
  });

  it('follows the bends of the street', () => {
    const bent = street('bent', [0, 0], [50, 0], [50, 50]);
    const prepared = streetsOf([bent]);
    const pieces = coveragePieces(prepared, { bent: prepared.byId.get('bent')!.samples.map((_, i) => i) });
    expect(pieces).toHaveLength(1);
    expect(polylineLengthM(pieces[0])).toBeCloseTo(100, 0);
    expect(pieces[0].some((p) => haversineM(p, at(50, 0)) < 0.5)).toBe(true); // the corner is kept
  });

  it('leaves out streets the caller says to skip, and unknown ids', () => {
    expect(coveragePieces(streets, { main: [0, 1], gone: [0] }, (id) => id === 'main')).toEqual([]);
    expect(coveragePieces(streets, undefined)).toEqual([]);
  });
});

describe('painting live, fix by fix, gives the same result as the whole route at once', () => {
  it('for 40 random runs around a street grid, with GPS noise and pauses', () => {
    // 5 × 5 grid of 100 m blocks, each block edge its own street.
    const grid: RoadSegment[] = [];
    for (let i = 0; i <= 5; i++) {
      for (let j = 0; j < 5; j++) {
        grid.push(street(`h${i}_${j}`, [j * 100, i * 100], [(j + 1) * 100, i * 100]));
        grid.push(street(`v${i}_${j}`, [i * 100, j * 100], [i * 100, (j + 1) * 100]));
      }
    }
    const streets = streetsOf(grid);
    const random = seededRandom(42);
    for (let n = 0; n < 40; n++) {
      const corners: [number, number][] = [];
      let x = Math.floor(random() * 6) * 100;
      let y = Math.floor(random() * 6) * 100;
      corners.push([x, y]);
      for (let k = 0; k < 6; k++) {
        if (random() < 0.5) x = Math.max(0, Math.min(500, x + (random() < 0.5 ? 100 : -100)));
        else y = Math.max(0, Math.min(500, y + (random() < 0.5 ? 100 : -100)));
        corners.push([x, y]);
      }
      const noisy = run(corners).map((c) => ({
        latitude: c.latitude + (random() - 0.5) * 0.00008,   // ± ~4.5 m
        longitude: c.longitude + (random() - 0.5) * 0.0001,
      }));

      // Live: through the tracker, one fix every 3 s with good reported accuracy.
      const state = newTrackerState();
      const area = { streets, done: new Set<string>(), prior: {} };
      noisy.forEach((coord, i) => trackFix(state, { coord, timeMs: 1_800_000_000_000 + i * 3000, accuracyM: 4 }, area));

      // Whole route: from the route the tracker recorded.
      const again = coverTrace(streets, state.trace);
      const sorted = (c: CoverageMap) => Object.fromEntries(Object.keys(c).sort().map((id) => [id, [...c[id]].sort((a, b) => a - b)]));
      expect(sorted(state.coverage)).toEqual(sorted(again));
    }
  });
});

describe('speed (the app must stay responsive during and after a run)', () => {
  // 1,500 streets and a 4,000-fix route through them.
  const many: RoadSegment[] = [];
  for (let i = 0; i < 30; i++) for (let j = 0; j < 25; j++) {
    many.push(street(`h${i}_${j}`, [j * 80, i * 80], [(j + 1) * 80, i * 80]));
    many.push(street(`v${i}_${j}`, [i * 80, j * 80], [i * 80, (j + 1) * 80]));
  }
  const corners: [number, number][] = [];
  for (let i = 0; i < 20; i++) corners.push([0, i * 80], [2000, i * 80]);
  const longRoute = run(corners).slice(0, 4000);

  it('matches a 4,000-fix run against 1,500 streets in well under two seconds', () => {
    const streets = prepareStreets(many, REF_LAT);
    const started = Date.now();
    const coverage = coverTrace(streets, longRoute);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(Object.keys(coverage).length).toBeGreaterThan(100);
  });

  it('handles one live GPS fix in a couple of milliseconds on average', () => {
    const streets = prepareStreets(many, REF_LAT);
    const state = newTrackerState();
    const area = { streets, done: new Set<string>(), prior: {} };
    const started = Date.now();
    longRoute.slice(0, 1000).forEach((coord, i) => trackFix(state, { coord, timeMs: i * 3000, accuracyM: 4 }, area));
    expect((Date.now() - started) / 1000).toBeLessThan(5);
  });
});

describe('divided roads', () => {
  // A road with a median: two one-way lines 16 m apart, running in opposite directions.
  const north: RoadSegment = { ...street('north', [0, 8], [300, 8]), name: 'Grand Avenue', oneway: true };
  const south: RoadSegment = { ...street('south', [300, -8], [0, -8]), name: 'Grand Avenue', oneway: true };
  const lane: RoadSegment = { ...street('lane', [150, 60], [150, 300]), name: 'Side Lane', oneway: true };

  it('paints both halves when the runner follows one footpath', () => {
    const streets = prepareStreets([north, south, lane], REF_LAT);
    // On the northern footpath, 6 m beyond the northern line — 22 m from the southern one.
    const coverage = coverTrace(streets, run([[0, 14], [300, 14]]));
    expect(coverage.north).toHaveLength(31);
    expect(coverage.south.length).toBeGreaterThanOrEqual(29);
    expect(completeStreetIds(streets, coverage).sort()).toEqual(['north', 'south']);
    expect(coverage.lane).toBeUndefined();
  });

  it('paints only the part that was run, on both halves', () => {
    const streets = prepareStreets([north, south], REF_LAT);
    const coverage = coverTrace(streets, run([[0, 14], [100, 14]]));
    expect(coverage.north.length).toBeGreaterThanOrEqual(10);
    expect(coverage.north.length).toBeLessThanOrEqual(13);
    expect(coverage.south.length).toBeGreaterThanOrEqual(10);
    expect(coverage.south.length).toBeLessThanOrEqual(13);
  });

  it('does not link two-way streets, streets with different names, or streets far apart', () => {
    const twoWay: RoadSegment = { ...street('a', [300, -8], [0, -8]), name: 'Grand Avenue' };
    const otherName: RoadSegment = { ...street('b', [300, -8], [0, -8]), name: 'Other Street', oneway: true };
    const farAway: RoadSegment = { ...street('c', [300, -60], [0, -60]), name: 'Grand Avenue', oneway: true };
    for (const other of [twoWay, otherName, farAway]) {
      const streets = prepareStreets([north, other], REF_LAT);
      // 16 m beyond the northern line: close enough to paint it, too far from the other one.
      const coverage = coverTrace(streets, run([[0, 24], [300, 24]]));
      expect(coverage.north).toHaveLength(31);
      expect(coverage[other.id]).toBeUndefined();
    }
  });

  it('does not link one-way streets that meet end to end', () => {
    const first: RoadSegment = { ...street('first', [0, 0], [150, 0]), name: 'Grand Avenue', oneway: true };
    const second: RoadSegment = { ...street('second', [300, 0], [150, 0]), name: 'Grand Avenue', oneway: true };
    const streets = prepareStreets([first, second], REF_LAT);
    const coverage = coverTrace(streets, run([[0, 5], [120, 5]]));
    expect(coverage.second).toBeUndefined();
  });

  it('reads the one-way tag from the map data, but not for roundabouts', () => {
    const way = (id: number, tags: Record<string, string>) => ({
      type: 'way', id, tags: { highway: 'primary', name: 'Grand Avenue', ...tags },
      geometry: [{ lat: -36.85, lon: 174.76 }, { lat: -36.851, lon: 174.76 }],
    });
    const parsed = parseOverpassWays([way(1, { oneway: 'yes' }), way(2, {}), way(3, { oneway: 'no' }), way(4, { oneway: 'yes', junction: 'roundabout' })]);
    expect(parsed.map((s) => !!s.oneway)).toEqual([true, false, false, false]);
  });
});
