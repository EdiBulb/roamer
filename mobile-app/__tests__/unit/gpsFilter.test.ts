import { MAX_ACCURACY_M, REJECTS_BEFORE_RESTART, judgeFix, thinTrace } from '../../src/services/gpsFilter';
import { at } from '../helpers/geoTestUtils';

const T0 = 1_800_000_000_000;
const fix = (xM: number, yM: number, secondsAfterStart: number, accuracyM: number | null = 5) => ({
  coord: at(xM, yM),
  timeMs: T0 + secondsAfterStart * 1000,
  accuracyM,
});

describe('judgeFix', () => {
  it('accepts the first fix of a run', () => {
    expect(judgeFix(null, fix(0, 0, 0), 0)).toBe('accept');
  });

  it('accepts an ordinary running step (10 m in 3 s)', () => {
    expect(judgeFix(fix(0, 0, 0), fix(10, 0, 3), 0)).toBe('accept');
  });

  it('accepts a fast sprint (9 m/s)', () => {
    expect(judgeFix(fix(0, 0, 0), fix(18, 0, 2), 0)).toBe('accept');
  });

  it('rejects a fix the phone itself reports as inaccurate', () => {
    expect(judgeFix(fix(0, 0, 0), fix(10, 0, 3, MAX_ACCURACY_M + 1), 0)).toBe('reject-accuracy');
  });

  it('rejects an inaccurate fix even as the first fix', () => {
    expect(judgeFix(null, fix(0, 0, 0, 80), 0)).toBe('reject-accuracy');
  });

  it('does not reject when the phone gives no accuracy at all', () => {
    expect(judgeFix(fix(0, 0, 0), fix(10, 0, 3, null), 0)).toBe('accept');
  });

  it('rejects a 600 m jump that arrives 3 s after the last fix', () => {
    expect(judgeFix(fix(0, 0, 0), fix(600, 0, 3), 0)).toBe('reject-speed');
  });

  it('accepts a far-away fix after a long silence (GPS lost in a tunnel for 5 minutes)', () => {
    expect(judgeFix(fix(0, 0, 0), fix(600, 0, 300), 0)).toBe('accept');
  });

  it('gives in after several "too fast" fixes in a row and restarts from the new place', () => {
    expect(judgeFix(fix(0, 0, 0), fix(600, 0, 3), REJECTS_BEFORE_RESTART - 1)).toBe('reject-speed');
    expect(judgeFix(fix(0, 0, 0), fix(600, 0, 3), REJECTS_BEFORE_RESTART)).toBe('restart');
  });

  it('copes with repeated or out-of-order timestamps', () => {
    expect(judgeFix(fix(0, 0, 10), fix(5, 0, 10), 0)).toBe('accept');   // same second, small move
    expect(judgeFix(fix(0, 0, 10), fix(5, 0, 8), 0)).toBe('accept');    // older timestamp, small move
    expect(judgeFix(fix(0, 0, 10), fix(300, 0, 8), 0)).toBe('reject-speed');
  });
});

describe('thinTrace', () => {
  const points = (n: number) => Array.from({ length: n }, (_, i) => i);

  it('leaves a trace alone until it passes the limit', () => {
    expect(thinTrace(points(4000))).toHaveLength(4000);
  });

  it('drops every other point from the older half once over the limit', () => {
    const thinned = thinTrace(points(4001));
    expect(thinned).toHaveLength(1000 + 2001);
    expect(thinned.slice(0, 3)).toEqual([0, 2, 4]);
  });

  it('always keeps the start and the most recent point', () => {
    const thinned = thinTrace(points(4001));
    expect(thinned[0]).toBe(0);
    expect(thinned[thinned.length - 1]).toBe(4000);
  });

  it('keeps a very long run bounded (a fix every 10 m for 100 km)', () => {
    let trace: number[] = [];
    for (let i = 0; i < 10000; i++) trace = thinTrace([...trace, i]);
    expect(trace.length).toBeLessThanOrEqual(4000);
    expect(trace[0]).toBe(0);
  });
});
