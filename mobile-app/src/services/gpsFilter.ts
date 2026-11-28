import { Coordinate } from '../types';
import { haversineM } from '../utils/geo';

// ── GPS fix filter ────────────────────────────────────────────────────────────
// Phones occasionally report a position tens or hundreds of metres off (tall buildings,
// tunnels, just after the GPS wakes up). Counting those would add distance the runner never
// covered and could paint streets they never ran, so each fix is judged before it is used.

export interface TrackingRules {
  // The phone's own error estimate; a fix worse than this is ignored.
  maxAccuracyM: number;
  // Faster than any runner (~43 km/h), so it is a GPS jump.
  maxSpeedMps: number;
  // After this many "too fast" fixes in a row, trust the new place.
  rejectsBeforeRestart: number;
  // A move is only counted once it is at least minMoveM long, or minMoveAccuracyShare × the
  // phone's error estimate if that is more. Shorter moves cannot be told from GPS wobble.
  // Waiting until the runner is clearly somewhere else loses no distance (the whole move is
  // counted then), and it is what keeps wobble from being added up as running: with poor GPS,
  // counting every small step overstated the distance by 10–35% in simulation.
  minMoveM: number;
  minMoveAccuracyShare: number;
  // Moves shorter than this are never treated as "too fast" — at that size the speed estimate
  // says more about timestamp quirks than about the runner.
  speedCheckFromM: number;
  // How close to a street the route has to pass to paint it (see matching.ts): toleranceM
  // while the phone's error estimate is under toleranceGrowFromM, then wider by
  // toleranceGrowShare of the extra, up to toleranceMaxM.
  toleranceM: number;
  toleranceMaxM: number;
  toleranceGrowFromM: number;
  toleranceGrowShare: number;
  // Standing still (traffic lights, a drink stop): the runner has stopped once they have
  // averaged under stopSpeedMps since the last counted move, for at least stopAfterS — and for
  // longer than turning round on the spot would take (see runTracker.ts). A fix that reports
  // a speed of movingSpeedMps or more says they are moving, whatever the positions suggest.
  // The time stopped is taken off the moving time.
  stopAfterS: number;
  stopSpeedMps: number;
  stopMarginS: number;
  movingSpeedMps: number;
  // On a phone that reports real speeds, readings under stillSpeedMps mean the runner is
  // standing: positions that wander meanwhile are GPS drift, not movement, unless they end up
  // more than stillOverrideM beyond what would normally count as a move.
  stillSpeedMps: number;
  stillOverrideM: number;
}

// Chosen with the GPS simulation in __tests__/sim (see TESTING.md): these keep the distance
// within about ±1% on average from open sky to dense city, where the earlier settings ran
// from −3% to +10% (and far more between very tall buildings).
export const DEFAULT_RULES: TrackingRules = {
  maxAccuracyM: 35,
  maxSpeedMps: 12,
  rejectsBeforeRestart: 3,
  minMoveM: 5,
  minMoveAccuracyShare: 1.5,
  speedCheckFromM: 30,
  toleranceM: 20,
  toleranceMaxM: 25,
  toleranceGrowFromM: 10,
  toleranceGrowShare: 0.4,
  stopAfterS: 6,
  stopSpeedMps: 0.75, // slower than a stroll
  stopMarginS: 3,
  movingSpeedMps: 1.0,
  stillSpeedMps: 0.5,
  stillOverrideM: 30,
};

export function matchTolerance(accuracyM: number | null | undefined, rules: TrackingRules = DEFAULT_RULES): number {
  const extra = Math.max(0, (accuracyM ?? 0) - rules.toleranceGrowFromM) * rules.toleranceGrowShare;
  return Math.min(rules.toleranceMaxM, rules.toleranceM + extra);
}

// How well the phone can currently tell where it is, for the indicator on the running screen.
//   good — fixes are arriving and are accurate
//   fair — usable, but the distance and the painting are a little less exact
//   weak — the phone's own error estimate is so large that fixes are being ignored
//   lost — nothing has arrived for a while (tunnel, indoors)
export type GpsSignal = 'good' | 'fair' | 'weak' | 'lost';

export const GPS_LOST_AFTER_MS = 15_000;
const FAIR_FROM_M = 15;

export function gpsSignal(
  lastFixMs: number | null | undefined, accuracyM: number | null | undefined, nowMs: number, rules: TrackingRules = DEFAULT_RULES,
): GpsSignal {
  if (lastFixMs == null || nowMs - lastFixMs > GPS_LOST_AFTER_MS) return 'lost';
  if (accuracyM == null) return 'good';
  if (accuracyM > rules.maxAccuracyM) return 'weak';
  return accuracyM > FAIR_FROM_M ? 'fair' : 'good';
}

export interface Fix {
  coord: Coordinate;
  timeMs: number;
  accuracyM?: number | null;
  // As reported by the phone, m/s. 0 can mean "standing still" or "not known".
  speedMps?: number | null;
}

// accept          — a normal step: add the distance and join it to the previous fix
// hold            — too small a move to tell from GPS wobble; wait for the next fix
// reject-accuracy — the phone itself says this position is unreliable
// reject-speed    — too far from the last fix for the time that passed
// restart         — the runner really is somewhere else now (e.g. GPS was lost for a while):
//                   continue from here, but do not count the jump as distance run
export type FixDecision = 'accept' | 'hold' | 'reject-accuracy' | 'reject-speed' | 'restart';

// The shortest move that counts for a fix this accurate (see minMoveM above).
export function minMove(fix: Fix, rules: TrackingRules = DEFAULT_RULES): number {
  return Math.max(rules.minMoveM, (fix.accuracyM ?? 0) * rules.minMoveAccuracyShare);
}

export function judgeFix(
  previous: Fix | null,
  next: Fix,
  speedRejectsInARow: number,
  rules: TrackingRules = DEFAULT_RULES,
): FixDecision {
  if (next.accuracyM != null && next.accuracyM > rules.maxAccuracyM) return 'reject-accuracy';
  if (!previous) return 'accept';

  const metres = haversineM(previous.coord, next.coord);
  if (metres < minMove(next, rules)) return 'hold';
  if (metres < rules.speedCheckFromM) return 'accept';

  // Timestamps can repeat or arrive out of order; treat anything under a second as one second.
  const seconds = Math.max(1, (next.timeMs - previous.timeMs) / 1000);
  if (metres / seconds <= rules.maxSpeedMps) return 'accept';

  return speedRejectsInARow >= rules.rejectsBeforeRestart ? 'restart' : 'reject-speed';
}

// Keeps a long run's trace from growing without limit: once it passes `max` points, every
// other point in the older half is dropped. The route keeps its full shape (start included),
// just with less detail in the early part. Points that start a new stretch are always kept.
export function thinTrace<T extends { gap?: boolean }>(trace: T[], max = 4000): T[] {
  if (trace.length <= max) return trace;
  const half = Math.floor(trace.length / 2);
  const older = trace.slice(0, half).filter((p, i) => i % 2 === 0 || p.gap);
  return [...older, ...trace.slice(half)];
}
