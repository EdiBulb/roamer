import { TrackerState, currentSpeedMps, markPaused, markResumed, newTrackerState, trackFix } from '../../src/services/runTracker';
import { gpsSignal } from '../../src/services/gpsFilter';
import { BACK_IN_AREA, LEFT_AREA, distanceAnnouncement, unitMetres } from '../../src/services/runAnnouncer';
import { formatPaceOfSpeed } from '../../src/utils/format';
import { at } from '../helpers/geoTestUtils';

// Standing still, the current pace and the GPS signal: what the tracker works out besides
// distance and painting. One fix a second, as on the phone.

const T0 = 1_800_000_000_000;

interface Step { x: number; y?: number; speed?: number | null; accuracy?: number }

// Feeds one fix per second starting at second `from`. Returns the second after the last one.
function feed(state: TrackerState, from: number, steps: Step[]): number {
  let t = from;
  for (const s of steps) {
    trackFix(state, { coord: at(s.x, s.y ?? 0), timeMs: T0 + t * 1000, accuracyM: s.accuracy ?? 4, speedMps: s.speed }, null);
    t++;
  }
  return t;
}

// Running east along y=0 at `speed` m/s for `seconds`, starting at x=`fromX`.
const running = (fromX: number, seconds: number, speed = 3, report: number | null | undefined = undefined): Step[] =>
  Array.from({ length: seconds }, (_, i) => ({ x: fromX + speed * (i + 1), speed: report === undefined ? undefined : report }));

// Standing at x with a metre or two of GPS wobble.
const standing = (x: number, seconds: number, report: number | null | undefined = undefined): Step[] =>
  Array.from({ length: seconds }, (_, i) => ({ x: x + Math.sin(i * 1.7) * 1.5, y: Math.cos(i * 2.3) * 1.5, speed: report === undefined ? undefined : report }));

// Moving time as the app shows it at second `now`.
function movingS(state: TrackerState, now: number): number {
  const still = state.stillFrom != null ? Math.max(0, T0 + now * 1000 - state.stillFrom) : 0;
  return now - (state.stoppedMs + still) / 1000;
}

describe('standing still', () => {
  it('takes a wait at the lights off the moving time', () => {
    const state = newTrackerState();
    let t = feed(state, 0, [{ x: 0 }]);
    t = feed(state, t, running(0, 30));            // 30 s of running, to x=90
    t = feed(state, t, standing(90, 40));          // 40 s at the lights
    t = feed(state, t, running(90, 30));           // and on
    expect(state.distanceM).toBeGreaterThan(175);
    expect(state.distanceM).toBeLessThan(185);     // the wobble at the lights added nothing
    const moving = movingS(state, t - 1);
    expect(moving).toBeGreaterThan(57);
    expect(moving).toBeLessThan(66);               // 60 s of running, give or take
  });

  it('shows the stop while it is happening, dated back to when the runner arrived', () => {
    const state = newTrackerState();
    let t = feed(state, 0, [{ x: 0 }]);
    t = feed(state, t, running(0, 20));
    const arrived = t - 1;
    t = feed(state, t, standing(60, 5));
    expect(state.stillFrom).toBeNull();            // too soon to tell
    t = feed(state, t, standing(60, 10));
    expect(state.stillFrom).not.toBeNull();
    expect(Math.abs((state.stillFrom! - T0) / 1000 - arrived)).toBeLessThanOrEqual(2);
  });

  it('notices within a few seconds when the phone reports its speed', () => {
    const state = newTrackerState();
    let t = feed(state, 0, [{ x: 0, speed: 3 }]);
    t = feed(state, t, running(0, 20, 3, 3));
    t = feed(state, t, standing(60, 5, 0.1));
    expect(state.stillFrom).not.toBeNull();
  });

  it('does not call it a stop when the phone says the runner is moving', () => {
    // Circling a tiny roundabout: the position goes nowhere, the speed says running.
    const state = newTrackerState();
    let t = feed(state, 0, [{ x: 0, speed: 3 }]);
    t = feed(state, t, running(0, 20, 3, 3));
    const circle: Step[] = Array.from({ length: 30 }, (_, i) => ({ x: 60 + Math.cos(i) * 2, y: Math.sin(i) * 2, speed: 3 }));
    t = feed(state, t, circle);
    t = feed(state, t, running(60, 10, 3, 3));
    expect(state.stoppedMs).toBe(0);
    expect(state.stillFrom).toBeNull();
  });

  it('does not mistake a turn-round for a stop', () => {
    // Out to a dead end and straight back: for a few seconds the runner is close to where
    // the last counted position was.
    const state = newTrackerState();
    let t = feed(state, 0, [{ x: 0 }]);
    t = feed(state, t, running(0, 20));
    t = feed(state, t, [{ x: 62 }, { x: 64 }, { x: 62 }, { x: 59 }, { x: 56 }, { x: 53 }, { x: 50 }, { x: 47 }]);
    expect(state.stoppedMs).toBe(0);
    expect(state.stillFrom).toBeNull();
  });

  it('holds the position while the phone says zero speed, even if GPS drifts', () => {
    const state = newTrackerState();
    let t = feed(state, 0, [{ x: 0, speed: 3 }]);
    t = feed(state, t, running(0, 20, 3, 3));
    const before = state.distanceM;
    // Standing, but the reported position slides 12 m away and back (tall buildings).
    const drift: Step[] = Array.from({ length: 40 }, (_, i) => ({ x: 60 + Math.sin(i / 6) * 12, y: Math.cos(i / 6) * 12 - 12, speed: 0 }));
    t = feed(state, t, drift);
    expect(state.distanceM).toBe(before);
  });

  it('still counts a real move when the phone wrongly keeps reporting zero', () => {
    const state = newTrackerState();
    let t = feed(state, 0, [{ x: 0, speed: 3 }]);
    t = feed(state, t, running(0, 10, 3, 3));
    t = feed(state, t, running(30, 60, 3, 0)); // 180 m further, speed stuck at 0
    expect(state.distanceM).toBeGreaterThan(170);
    expect(state.distanceM).toBeLessThanOrEqual(210.5);
    // Run all the way, so nothing was standing time.
    expect(state.stoppedMs / 1000).toBeLessThan(3);
  });

  it('treats zero speed as "not known" on a phone that never reports a real speed', () => {
    const state = newTrackerState();
    let t = feed(state, 0, [{ x: 0, speed: 0 }]);
    t = feed(state, t, running(0, 30, 3, 0));
    expect(state.distanceM).toBeCloseTo(90, 0);
    expect(state.stoppedMs).toBe(0);
  });

  it('counts a silent stretch as a stop only if the runner got nowhere', () => {
    // No fixes for 40 s, then 120 m further on: a tunnel, run all the way.
    const tunnel = newTrackerState();
    let t = feed(tunnel, 0, [{ x: 0 }]);
    t = feed(tunnel, t, running(0, 10));
    feed(tunnel, t + 40, [{ x: 150 }]);
    expect(tunnel.stoppedMs).toBe(0);

    // No fixes for 40 s, then 8 m further on: they were standing somewhere.
    const waited = newTrackerState();
    t = feed(waited, 0, [{ x: 0 }]);
    t = feed(waited, t, running(0, 10));
    feed(waited, t + 40, [{ x: 38 }]);
    expect(waited.stoppedMs / 1000).toBeGreaterThan(30);
  });

  it('hands a stop over to a manual pause', () => {
    const state = newTrackerState();
    let t = feed(state, 0, [{ x: 0 }]);
    t = feed(state, t, running(0, 20));
    t = feed(state, t, standing(60, 20));
    expect(state.stillFrom).not.toBeNull();
    markPaused(state, T0 + t * 1000);
    expect(state.stillFrom).toBeNull();
    expect(state.stoppedMs / 1000).toBeGreaterThan(15);
    const stopped = state.stoppedMs;
    // …paused for a minute, then resumed 100 m away: no further standing time, no distance.
    markResumed(state);
    feed(state, t + 60, [{ x: 160 }, { x: 163 }, { x: 166 }, { x: 169 }]);
    expect(state.stoppedMs).toBe(stopped);
    expect(state.distanceM).toBeLessThan(75);
  });
});

describe('current pace', () => {
  it('follows the last few seconds, not the whole run', () => {
    const state = newTrackerState();
    let t = feed(state, 0, [{ x: 0 }]);
    t = feed(state, t, running(0, 60, 2.5));
    expect(currentSpeedMps(state, T0 + (t - 1) * 1000)).toBeCloseTo(2.5, 0);
    t = feed(state, t, running(150, 30, 4));
    const v = currentSpeedMps(state, T0 + (t - 1) * 1000)!;
    expect(v).toBeGreaterThan(3.6);
    expect(v).toBeLessThan(4.4);
  });

  it('has nothing to show at the start, while standing, or when GPS has gone quiet', () => {
    const state = newTrackerState();
    let t = feed(state, 0, [{ x: 0 }]);
    expect(currentSpeedMps(state, T0)).toBeNull();
    t = feed(state, t, running(0, 30));
    expect(currentSpeedMps(state, T0 + (t - 1) * 1000)).not.toBeNull();
    expect(currentSpeedMps(state, T0 + (t + 20) * 1000)).toBeNull(); // nothing for 20 s
    t = feed(state, t, standing(90, 20));
    expect(currentSpeedMps(state, T0 + (t - 1) * 1000)).toBeNull();
  });

  it('is not dragged down by a stop that has just ended', () => {
    const state = newTrackerState();
    let t = feed(state, 0, [{ x: 0 }]);
    t = feed(state, t, running(0, 30));
    t = feed(state, t, standing(90, 40));
    t = feed(state, t, running(90, 12));
    const v = currentSpeedMps(state, T0 + (t - 1) * 1000)!;
    expect(v).toBeGreaterThan(2.4);
    expect(v).toBeLessThan(3.6);
  });

  it('is shown as a pace rounded to 5 seconds', () => {
    expect(formatPaceOfSpeed(3, 'km')).toBe('05:35');     // 333 s/km
    expect(formatPaceOfSpeed(3, 'miles')).toBe('08:55');  // 536 s/mile
    expect(formatPaceOfSpeed(null, 'km')).toBe('--:--');
    expect(formatPaceOfSpeed(0.2, 'km')).toBe('--:--');
  });
});

describe('GPS signal', () => {
  const now = T0 + 60_000;
  it('is good with fresh, accurate fixes', () => {
    expect(gpsSignal(now - 1000, 5, now)).toBe('good');
    expect(gpsSignal(now - 1000, null, now)).toBe('good');
  });
  it('is fair when fixes are usable but vague', () => {
    expect(gpsSignal(now - 1000, 22, now)).toBe('fair');
  });
  it('is weak when fixes are too vague to use', () => {
    expect(gpsSignal(now - 1000, 60, now)).toBe('weak');
  });
  it('is lost when nothing has arrived for a while', () => {
    expect(gpsSignal(now - 20_000, 5, now)).toBe('lost');
    expect(gpsSignal(null, null, now)).toBe('lost');
  });
});

describe('spoken announcements', () => {
  it('says the distance, time and average pace', () => {
    expect(distanceAnnouncement(1, 'km', 330)).toBe('1 kilometre. Time, 5 minutes 30 seconds. Average pace, 5 minutes 30 seconds per kilometre.');
    expect(distanceAnnouncement(3, 'km', 965)).toBe('3 kilometres. Time, 16 minutes 5 seconds. Average pace, 5 minutes 22 seconds per kilometre.');
    expect(distanceAnnouncement(2, 'miles', 3720)).toBe('2 miles. Time, 1 hour 2 minutes. Average pace, 31 minutes per mile.');
  });
  it('announces in the unit the app is set to', () => {
    expect(unitMetres('km')).toBe(1000);
    expect(unitMetres('miles')).toBeCloseTo(1609.344, 3);
  });
  it('has wording for leaving and re-entering the area', () => {
    expect(LEFT_AREA).toMatch(/left/i);
    expect(BACK_IN_AREA).toMatch(/back/i);
  });
});
