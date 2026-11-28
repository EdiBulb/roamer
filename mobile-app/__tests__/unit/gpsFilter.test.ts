import { DEFAULT_RULES, judgeFix, matchTolerance, thinTrace } from '../../src/services/gpsFilter';
import { at } from '../helpers/geoTestUtils';

const T0 = 1_800_000_000_000;
const fix = (xM: number, yM: number, secondsAfterStart: number, accuracyM: number | null = 4) => ({
  coord: at(xM, yM),
  timeMs: T0 + secondsAfterStart * 1000,
  accuracyM,
});
const R = DEFAULT_RULES;

describe('judgeFix', () => {
  it('accepts the first fix of a run', () => {
    expect(judgeFix(null, fix(0, 0, 0), 0)).toBe('accept');
  });

  it('accepts an ordinary running step (10 m in 3 s)', () => {
    expect(judgeFix(fix(0, 0, 0), fix(10, 0, 3), 0)).toBe('accept');
  });

  it('accepts a fast sprint (9 m/s)', () => {
    expect(judgeFix(fix(0, 0, 0), fix(36, 0, 4), 0)).toBe('accept');
  });

  it('rejects a fix the phone itself reports as inaccurate', () => {
    expect(judgeFix(fix(0, 0, 0), fix(10, 0, 3, R.maxAccuracyM + 1), 0)).toBe('reject-accuracy');
  });

  it('rejects an inaccurate fix even as the first fix', () => {
    expect(judgeFix(null, fix(0, 0, 0, 80), 0)).toBe('reject-accuracy');
  });

  it('does not reject when the phone gives no accuracy at all', () => {
    expect(judgeFix(fix(0, 0, 0), fix(10, 0, 3, null), 0)).toBe('accept');
  });

  describe('moves too small to tell from GPS wobble', () => {
    it(`holds a move under ${R.minMoveM} m`, () => {
      // With a very confident phone (error estimate 2 m) the fixed minimum is what applies.
      expect(judgeFix(fix(0, 0, 0), fix(R.minMoveM - 1, 0, 2, 2), 0)).toBe('hold');
      expect(judgeFix(fix(0, 0, 0), fix(R.minMoveM + 0.5, 0, 2, 2), 0)).toBe('accept');
    });

    it('needs a bigger move when the phone is less sure of its position', () => {
      // Error estimate 12 m → the runner has to be 18 m away before the move counts.
      expect(judgeFix(fix(0, 0, 0), fix(12, 0, 4, 12), 0)).toBe('hold');
      expect(judgeFix(fix(0, 0, 0), fix(19, 0, 6, 12), 0)).toBe('accept');
    });

    it('loses no distance by waiting: the move is measured from the last accepted fix', () => {
      const anchor = fix(0, 0, 0);
      expect(judgeFix(anchor, fix(6, 0, 2, 8), 0)).toBe('hold');
      expect(judgeFix(anchor, fix(11, 0, 4, 8), 0)).toBe('hold');
      expect(judgeFix(anchor, fix(16, 0, 6, 8), 0)).toBe('accept'); // 16 m counted in one go
    });
  });

  describe('jumps', () => {
    it('rejects a 600 m jump that arrives 3 s after the last fix', () => {
      expect(judgeFix(fix(0, 0, 0), fix(600, 0, 3), 0)).toBe('reject-speed');
    });

    it('accepts a far-away fix after a long silence (GPS lost in a tunnel for 5 minutes)', () => {
      expect(judgeFix(fix(0, 0, 0), fix(600, 0, 300), 0)).toBe('accept');
    });

    it('gives in after several "too fast" fixes in a row and restarts from the new place', () => {
      expect(judgeFix(fix(0, 0, 0), fix(600, 0, 3), R.rejectsBeforeRestart - 1)).toBe('reject-speed');
      expect(judgeFix(fix(0, 0, 0), fix(600, 0, 3), R.rejectsBeforeRestart)).toBe('restart');
    });

    it('never calls a short move "too fast", whatever the timestamps say', () => {
      expect(judgeFix(fix(0, 0, 10), fix(20, 0, 10), 0)).toBe('accept'); // same second
      expect(judgeFix(fix(0, 0, 10), fix(20, 0, 8), 0)).toBe('accept');  // clock went backwards
      expect(judgeFix(fix(0, 0, 10), fix(300, 0, 8), 0)).toBe('reject-speed');
    });
  });
});

describe('matchTolerance', () => {
  it('is 20 m while the phone is confident', () => {
    expect(matchTolerance(4)).toBe(20);
    expect(matchTolerance(null)).toBe(20);
  });

  it('widens as the phone becomes less sure, up to 25 m', () => {
    expect(matchTolerance(15)).toBe(22);
    expect(matchTolerance(30)).toBe(25);
  });
});

describe('thinTrace', () => {
  const points = (n: number) => Array.from({ length: n }, (_, i) => ({ i })) as { i: number; gap?: boolean }[];

  it('leaves a trace alone until it passes the limit', () => {
    expect(thinTrace(points(4000))).toHaveLength(4000);
  });

  it('drops every other point from the older half once over the limit', () => {
    const thinned = thinTrace(points(4001));
    expect(thinned).toHaveLength(1000 + 2001);
    expect(thinned.slice(0, 3).map((p) => p.i)).toEqual([0, 2, 4]);
  });

  it('always keeps the start and the most recent point', () => {
    const thinned = thinTrace(points(4001));
    expect(thinned[0].i).toBe(0);
    expect(thinned[thinned.length - 1].i).toBe(4000);
  });

  it('never drops a point that starts a new stretch', () => {
    const trace = points(4001);
    trace[7].gap = true; // an odd index, which thinning would otherwise remove
    expect(thinTrace(trace).some((p) => p.i === 7 && p.gap)).toBe(true);
  });

  it('keeps a very long run bounded (a fix every 10 m for 100 km)', () => {
    let trace: { i: number; gap?: boolean }[] = [];
    for (let i = 0; i < 10000; i++) trace = thinTrace([...trace, { i }]);
    expect(trace.length).toBeLessThanOrEqual(4000);
    expect(trace[0].i).toBe(0);
  });
});
