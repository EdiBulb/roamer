import { AreaContext, TrackerState, markResumed, newTrackerState, trackFix } from '../../src/services/runTracker';
import { prepareStreets } from '../../src/services/matching';
import { Coordinate, RoadSegment } from '../../src/types';
import { at, run, street } from '../helpers/geoTestUtils';

// The tracker on its own: one GPS fix at a time, no storage and no phone.

const T0 = 1_800_000_000_000;
const main = street('main', [0, 0], [200, 0]);
const cross = street('cross', [100, -100], [100, 100]);
const segments: RoadSegment[] = [main, cross];

function areaContext(prior: Partial<AreaContext> = {}): AreaContext {
  return { streets: prepareStreets(segments, -36.85), done: new Set(), prior: {}, ...prior };
}

// Feeds positions at running pace (one every 3 s) with the given reported accuracy.
function feed(state: TrackerState, points: Coordinate[], area: AreaContext | null, opts: { from?: number; accuracy?: number } = {}) {
  let t = opts.from ?? (state.last ? (state.last.timeMs - T0) / 1000 + 3 : 0);
  const decisions: string[] = [];
  for (const coord of points) {
    decisions.push(trackFix(state, { coord, timeMs: T0 + t * 1000, accuracyM: opts.accuracy ?? 4 }, area));
    t += 3;
  }
  return decisions;
}

describe('distance', () => {
  it('adds up the route', () => {
    const state = newTrackerState();
    feed(state, run([[0, 0], [200, 0]]), null);
    expect(state.distanceM).toBeCloseTo(200, 0);
    expect(state.trace).toHaveLength(21);
  });

  it('starts at the first position the phone is confident about', () => {
    const state = newTrackerState();
    // Just out of the front door: the first positions are 60–80 m off and the phone knows it.
    feed(state, [at(70, 40), at(-30, 55)], null, { accuracy: 60 });
    expect(state.trace).toHaveLength(0);
    feed(state, run([[0, 0], [100, 0]]), null);
    expect(state.trace[0]).toEqual(at(0, 0));
    expect(state.distanceM).toBeCloseTo(100, 0);
  });

  it('does not add up GPS wobble while standing still', () => {
    const state = newTrackerState();
    feed(state, [at(0, 0)], null);
    // Two minutes at a red light, the position wandering a few metres around the spot.
    const wobble = Array.from({ length: 40 }, (_, i) => at(Math.sin(i) * 4, Math.cos(i * 1.3) * 4));
    const decisions = feed(state, wobble, null, { accuracy: 8 });
    expect(decisions.every((d) => d === 'hold')).toBe(true);
    expect(state.distanceM).toBe(0);
    expect(state.trace).toHaveLength(1);
  });

  it('ignores a single wild jump and carries on from where it was', () => {
    const state = newTrackerState();
    feed(state, run([[0, 0], [50, 0]]), null);
    feed(state, [at(50, 600)], null);
    feed(state, run([[60, 0], [100, 0]]), null);
    expect(state.distanceM).toBeCloseTo(100, 0);
    expect(state.trace.some((p) => p.gap)).toBe(false);
  });

  it('counts the ground covered while GPS was lost, in a straight line', () => {
    const state = newTrackerState();
    feed(state, run([[0, 0], [50, 0]]), null);
    // A 90-second tunnel: the next position is 300 m further on.
    trackFix(state, { coord: at(350, 0), timeMs: state.last!.timeMs + 90_000, accuracyM: 4 }, null);
    expect(state.distanceM).toBeCloseTo(350, 0);
    // …but no line is drawn across a gap that long.
    expect(state.trace[state.trace.length - 1].gap).toBe(true);
  });

  it('moves to a new place the phone keeps reporting, without counting the jump', () => {
    const state = newTrackerState();
    feed(state, run([[0, 0], [20, 0]]), null);
    const before = state.distanceM;
    const decisions = feed(state, [at(800, 0), at(808, 0), at(816, 0), at(824, 0), at(832, 0)], null);
    expect(decisions).toEqual(['reject-speed', 'reject-speed', 'reject-speed', 'restart', 'accept']);
    expect(state.distanceM - before).toBeCloseTo(8, 0);
    expect(state.trace[state.trace.length - 2].gap).toBe(true);
  });

  it('records a second estimate of the distance from the phone’s speed readings', () => {
    const state = newTrackerState();
    const points = run([[0, 0], [100, 0]]);
    points.forEach((coord, i) => trackFix(state, { coord, timeMs: T0 + i * 3000, accuracyM: 4, speedMps: 3.4 }, null));
    expect(state.speedDistanceM).toBeCloseTo(3.4 * 3 * 10, 0);
    // Without speed readings it falls back to positions.
    const other = newTrackerState();
    feed(other, points, null);
    expect(other.speedDistanceM).toBeCloseTo(other.distanceM, 5);
  });
});

describe('pausing', () => {
  it('starts a new stretch after a pause: no distance and no line across it', () => {
    const state = newTrackerState();
    feed(state, run([[0, 0], [50, 0]]), null);
    markResumed(state);
    feed(state, [at(50, 90), at(50, 100)], null);
    expect(state.distanceM).toBeCloseTo(60, 0); // 50 m before + 10 m after
    const resumedAt = state.trace[state.trace.length - 2];
    expect(resumedAt).toMatchObject({ ...at(50, 90), gap: true });
  });

  it('takes the first position after a pause even if it is far from the last one', () => {
    const state = newTrackerState();
    feed(state, run([[0, 0], [50, 0]]), null);
    markResumed(state);
    expect(feed(state, [at(900, 0)], null)).toEqual(['accept']);
  });
});

describe('painting', () => {
  it('paints as the runner goes and completes the street once most of it is run', () => {
    const state = newTrackerState();
    const area = areaContext();
    const route = run([[0, 0], [200, 0]]);
    feed(state, route.slice(0, 9), area);
    expect(state.coverage.main.length).toBeGreaterThan(8);
    expect(state.completed).toEqual([]);
    feed(state, route.slice(9), area);
    expect(state.completed).toEqual(['main']);
    expect(state.coverage.cross).toBeUndefined();
  });

  it('completes a street that an earlier run had half done', () => {
    const area = areaContext({ prior: { main: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] } });
    const state = newTrackerState();
    feed(state, run([[110, 0], [200, 0]]), area);
    expect(state.completed).toEqual(['main']);
    // This run's own record only holds what this run covered.
    expect(Math.min(...state.coverage.main)).toBeGreaterThanOrEqual(9);
  });

  it('does not report a street that was already complete', () => {
    const state = newTrackerState();
    feed(state, run([[0, 0], [200, 0]]), areaContext({ done: new Set(['main']) }));
    expect(state.completed).toEqual([]);
  });

  it('does not paint across a pause', () => {
    const state = newTrackerState();
    const area = areaContext();
    feed(state, run([[0, 0], [40, 0]]), area);
    markResumed(state);
    feed(state, run([[130, 0], [200, 0]]), area);
    expect(state.coverage.main).not.toContain(8);
    expect(state.completed).toEqual([]);
  });

  it('tracks distance with no area at all', () => {
    const state = newTrackerState();
    feed(state, run([[0, 0], [200, 0]]), null);
    expect(state.coverage).toEqual({});
    expect(state.distanceM).toBeCloseTo(200, 0);
  });
});
