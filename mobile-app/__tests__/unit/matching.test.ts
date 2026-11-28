import {
  CoverageMap, SHORT_SEGMENT_M, applyFix, lineLength, matchTraceToSegments, prepareLiveSegments, sampleLine,
} from '../../src/services/matching';
import { haversineM, makeProjector, polylineLengthM } from '../../src/utils/geo';
import { Coordinate, RoadSegment } from '../../src/types';
import { at, run, seededRandom, street } from '../helpers/geoTestUtils';

const fixture = require('../fixtures/cityCentre.json') as {
  segments: RoadSegment[];
  traceQueenSt: Coordinate[];
  traceBlockLoop: Coordinate[];
  blockLoopStreetId: string;
};

// A small neighbourhood:
//   main      200 m east–west street, described by just its two ends (as long straight streets are in OSM)
//   sidewalk  runs alongside main, 8 m to the north
//   cross     200 m north–south street crossing main at its middle
//   stub      15 m connector at the crossing (a crosswalk-sized piece)
//   far       parallel street 40 m north — too far to be the one being run
const main = street('main', [0, 0], [200, 0]);
const sidewalk = street('sidewalk', [0, 8], [200, 8]);
const cross = street('cross', [100, -100], [100, 100]);
const stub = street('stub', [100, 0], [100, 15]);
const far = street('far', [0, 40], [200, 40]);
const town = [main, sidewalk, cross, stub, far];

// Paints a trace the way the app does while running: one GPS fix at a time.
function paintLive(trace: Coordinate[], segments: RoadSegment[]): string[] {
  const project = makeProjector(segments[0].coordinates[0].latitude);
  const live = prepareLiveSegments(segments, project);
  const coverage: CoverageMap = {};
  const painted = new Set<string>();
  let previous = null as ReturnType<typeof project> | null;
  for (const fix of trace) {
    const xy = project(fix);
    applyFix(live, coverage, painted, xy, previous);
    previous = xy;
  }
  return [...painted].sort();
}

const paintSaved = (trace: Coordinate[], segments: RoadSegment[]) => matchTraceToSegments(trace, segments).sort();

describe('sampleLine', () => {
  it('puts a sample at both ends and every 10 m in between', () => {
    const samples = sampleLine([{ x: 0, y: 0 }, { x: 35, y: 0 }]);
    expect(samples.map((s) => s.x)).toEqual([0, 10, 20, 30, 35]);
  });

  it('keeps counting distance across corners', () => {
    const samples = sampleLine([{ x: 0, y: 0 }, { x: 15, y: 0 }, { x: 15, y: 15 }]);
    // 30 m of street → samples at 0, 10, 20, 30 m along it
    expect(samples).toHaveLength(4);
    expect(samples[2]).toMatchObject({ x: 15, y: 5 });
  });

  it('records the direction of the street at each sample', () => {
    const samples = sampleLine([{ x: 0, y: 0 }, { x: 0, y: 40 }]);
    for (const s of samples) expect([s.tx, s.ty]).toEqual([0, 1]);
  });

  it('returns a single sample for a street whose points all coincide', () => {
    expect(sampleLine([{ x: 5, y: 5 }, { x: 5, y: 5 }])).toHaveLength(1);
  });
});

describe.each([
  ['when the run is saved', paintSaved],
  ['live, fix by fix', paintLive],
])('painting streets %s', (_name, paint) => {
  it('paints the street that was run, and the sidewalk beside it', () => {
    const painted = paint(run([[0, 0], [200, 0]]), town);
    expect(painted).toContain('main');
    expect(painted).toContain('sidewalk');
  });

  it('does not paint a street that was only crossed at an intersection', () => {
    const painted = paint(run([[0, 0], [200, 0]]), town);
    expect(painted).not.toContain('cross');
  });

  it('does not paint a parallel street 40 m away', () => {
    expect(paint(run([[0, 0], [200, 0]]), town)).not.toContain('far');
  });

  it('paints a crosswalk-sized piece when the runner passes right by it', () => {
    expect(paint(run([[0, 0], [200, 0]]), town)).toContain('stub');
  });

  it('paints the cross street when that is the one being run', () => {
    const painted = paint(run([[100, -100], [100, 100]]), town);
    expect(painted).toContain('cross');
    expect(painted).not.toContain('main');
  });

  it('still paints the street when GPS is 8 m off to the side', () => {
    expect(paint(run([[0, -8], [200, -8]]), [main])).toEqual(['main']);
  });

  it('does not paint the street when the runner is 30 m away from it', () => {
    expect(paint(run([[0, 30], [200, 30]]), [main])).toEqual([]);
  });

  it('needs most of the street: 40% is not enough, 70% is', () => {
    expect(paint(run([[0, 0], [80, 0]]), [main])).toEqual([]);
    expect(paint(run([[0, 0], [140, 0]]), [main])).toEqual(['main']);
  });

  it('does not paint a long street for standing at one end of it', () => {
    const standing = Array.from({ length: 20 }, () => at(0, 0));
    expect(paint(standing, [main])).toEqual([]);
  });

  it('does not bridge a GPS jump: two fixes 200 m apart paint nothing in between', () => {
    expect(paint([at(0, 0), at(200, 0)], [main])).toEqual([]);
  });

  it('counts a street run in two visits', () => {
    // First half, a detour far away, then the second half.
    const trace = [...run([[0, 0], [100, 0]]), ...run([[100, 300], [100, 400]]), ...run([[100, 0], [200, 0]])];
    expect(paint(trace, [main])).toEqual(['main']);
  });

  it('paints nothing for an empty trace', () => {
    expect(paint([], town)).toEqual([]);
  });
});

describe('live painting and saved painting agree', () => {
  it('gives the same streets for 40 random runs around a street grid', () => {
    // 5 × 5 grid of 100 m blocks, each block edge its own street.
    const grid: RoadSegment[] = [];
    for (let i = 0; i <= 5; i++) {
      for (let j = 0; j < 5; j++) {
        grid.push(street(`h${i}_${j}`, [j * 100, i * 100], [(j + 1) * 100, i * 100]));
        grid.push(street(`v${i}_${j}`, [i * 100, j * 100], [i * 100, (j + 1) * 100]));
      }
    }
    const random = seededRandom(42);
    for (let n = 0; n < 40; n++) {
      // A walk between random grid corners, with a few metres of GPS noise on every fix.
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
      expect(paintLive(noisy, grid)).toEqual(paintSaved(noisy, grid));
    }
  });
});

describe('real streets: Auckland city centre (1,150 OSM streets)', () => {
  const byId = new Map(fixture.segments.map((s) => [s.id, s]));

  // Share of a street's length that lies within `withinM` of the run.
  function shareNearTrace(seg: RoadSegment, trace: Coordinate[], withinM: number): number {
    let near = 0;
    let total = 0;
    for (let i = 0; i < seg.coordinates.length - 1; i++) {
      const a = seg.coordinates[i];
      const b = seg.coordinates[i + 1];
      const len = haversineM(a, b);
      const pieces = Math.max(1, Math.round(len / 5));
      for (let k = 0; k < pieces; k++) {
        const t = (k + 0.5) / pieces;
        const p = { latitude: a.latitude + (b.latitude - a.latitude) * t, longitude: a.longitude + (b.longitude - a.longitude) * t };
        total += len / pieces;
        if (trace.some((fix) => haversineM(fix, p) <= withinM)) near += len / pieces;
      }
    }
    return total === 0 ? 1 : near / total;
  }

  it('paints the block that was run around St Patrick’s', () => {
    const painted = matchTraceToSegments(fixture.traceBlockLoop, fixture.segments);
    expect(painted).toContain(fixture.blockLoopStreetId);
  });

  it('only paints streets the run actually went along', () => {
    const painted = matchTraceToSegments(fixture.traceBlockLoop, fixture.segments);
    expect(painted.length).toBeGreaterThan(10);
    for (const id of painted) {
      // At least half of every painted street is within 30 m of a recorded GPS fix.
      expect(shareNearTrace(byId.get(id)!, fixture.traceBlockLoop, 30)).toBeGreaterThanOrEqual(0.5);
    }
  });

  it('paints far less street than the old "any point within 20 m" rule did', () => {
    const painted = matchTraceToSegments(fixture.traceBlockLoop, fixture.segments);
    const paintedLength = painted.reduce((sum, id) => sum + polylineLengthM(byId.get(id)!.coordinates), 0);
    const runLength = polylineLengthM(fixture.traceBlockLoop);
    // Streets on both sides of the road count, so some multiple of the run is expected — but
    // the old rule painted whole cross streets and reached well over 3× on this route.
    expect(paintedLength / runLength).toBeLessThan(4);
  });

  it('stays honest on a sparse trace (fixes up to 90 m apart)', () => {
    // On this recording the old rule painted 59 streets, a third of them barely touched.
    const project = makeProjector(fixture.traceQueenSt[0].latitude);
    const painted = matchTraceToSegments(fixture.traceQueenSt, fixture.segments);
    expect(painted.length).toBeLessThan(59);
    for (const id of painted) {
      const seg = byId.get(id)!;
      if (lineLength(seg.coordinates.map(project)) < SHORT_SEGMENT_M) continue; // short pieces only need a pass nearby
      // Fixes can be 60 m apart and still be joined, so a street along the path is at most ~45 m from a fix.
      expect(shareNearTrace(seg, fixture.traceQueenSt, 45)).toBeGreaterThanOrEqual(0.5);
    }
  });

  it('live painting matches saved painting on the real trace', () => {
    expect(paintLive(fixture.traceBlockLoop, fixture.segments)).toEqual(paintSaved(fixture.traceBlockLoop, fixture.segments));
  });
});

describe('speed (the app must stay responsive during and after a run)', () => {
  // A long run: 2,000 fixes zig-zagging through the fixture's streets.
  const longTrace: Coordinate[] = [];
  const random = seededRandom(7);
  for (let i = 0; longTrace.length < 2000; i++) {
    const seg = fixture.segments[Math.floor(random() * fixture.segments.length)];
    for (const c of seg.coordinates) longTrace.push(c);
  }

  it('matches a 2,000-fix run against 1,150 streets in well under two seconds', () => {
    const started = Date.now();
    matchTraceToSegments(longTrace.slice(0, 2000), fixture.segments);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('handles one live GPS fix in a few milliseconds on average', () => {
    const project = makeProjector(fixture.segments[0].coordinates[0].latitude);
    const live = prepareLiveSegments(fixture.segments, project);
    const coverage: CoverageMap = {};
    const painted = new Set<string>();
    const fixes = fixture.traceBlockLoop.map(project);
    const started = Date.now();
    for (let round = 0; round < 20; round++) {
      let previous = null as (typeof fixes)[number] | null;
      for (const fix of fixes) {
        applyFix(live, coverage, painted, fix, previous);
        previous = fix;
      }
    }
    const perFixMs = (Date.now() - started) / (20 * fixes.length);
    expect(perFixMs).toBeLessThan(10);
  });
});
