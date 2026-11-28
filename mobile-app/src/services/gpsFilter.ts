import { Coordinate } from '../types';
import { haversineM } from '../utils/geo';

// ── GPS fix filter ────────────────────────────────────────────────────────────
// Phones occasionally report a position tens or hundreds of metres off (tall buildings,
// tunnels, just after the GPS wakes up). Counting those would add distance the runner never
// covered and could paint streets they never ran, so each fix is judged before it is used.

export const MAX_ACCURACY_M = 35;       // the phone's own error estimate; worse than this is ignored
export const MAX_SPEED_MPS = 12;        // ~43 km/h — faster than any runner, so it is a jump
export const REJECTS_BEFORE_RESTART = 3; // after this many "too fast" fixes in a row, trust the new place

export interface Fix {
  coord: Coordinate;
  timeMs: number;
  accuracyM?: number | null;
}

// accept          — a normal step: add the distance and join it to the previous fix
// reject-accuracy — the phone itself says this position is unreliable
// reject-speed    — too far from the last fix for the time that passed
// restart         — the runner really is somewhere else now (e.g. GPS was lost for a while):
//                   continue from here, but do not count the jump as distance run
export type FixDecision = 'accept' | 'reject-accuracy' | 'reject-speed' | 'restart';

export function judgeFix(previous: Fix | null, next: Fix, speedRejectsInARow: number): FixDecision {
  if (next.accuracyM != null && next.accuracyM > MAX_ACCURACY_M) return 'reject-accuracy';
  if (!previous) return 'accept';

  const metres = haversineM(previous.coord, next.coord);
  // Timestamps can repeat or arrive out of order; treat anything under a second as one second.
  const seconds = Math.max(1, (next.timeMs - previous.timeMs) / 1000);
  if (metres / seconds <= MAX_SPEED_MPS) return 'accept';

  return speedRejectsInARow >= REJECTS_BEFORE_RESTART ? 'restart' : 'reject-speed';
}

// Keeps a long run's trace from growing without limit: once it passes `max` points, every
// other point in the older half is dropped. The route keeps its full shape (start included),
// just with less detail in the early part.
export function thinTrace<T>(trace: T[], max = 4000): T[] {
  if (trace.length <= max) return trace;
  const half = Math.floor(trace.length / 2);
  const older = trace.slice(0, half).filter((_, i) => i % 2 === 0);
  return [...older, ...trace.slice(half)];
}
