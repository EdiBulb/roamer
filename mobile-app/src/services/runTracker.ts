import { CoverageMap, TracePoint } from '../types';
import { haversineM } from '../utils/geo';
import { DEFAULT_RULES, Fix, FixDecision, TrackingRules, judgeFix, matchTolerance, minMove, thinTrace } from './gpsFilter';
import {
  HEADING_TAIL, MAX_JOIN_M, PreparedStreets, coverStep, isComplete, mergeHits, pickHeadingAnchor,
} from './matching';

// ── The tracker ───────────────────────────────────────────────────────────────
// Everything that happens to a run when a GPS fix arrives, with no storage or phone APIs
// involved: decide whether to trust the fix, add the distance, extend the route, mark the
// streets it covered, and notice when the runner is standing still. bgTracking.ts loads the
// state, calls trackFix, and saves it again — so this file is also what the simulations and
// tests exercise.

export interface TrackerState {
  trace: TracePoint[];
  distanceM: number;
  // The same distance worked out from the speed the phone reports instead of from positions.
  // Not shown anywhere yet: it is recorded so the two can be compared on real runs.
  speedDistanceM: number;
  // The last fix that was accepted. Distance and speed are measured from here.
  last: Fix | null;
  speedRejects: number;
  // The next accepted fix starts a new stretch: it is not joined to `last` and adds no
  // distance. Set when the run is resumed after a pause.
  breakNext: boolean;
  // Street samples covered by this run.
  coverage: CoverageMap;
  // Streets this run completed, counting what earlier runs had already covered of them.
  completed: string[];

  // ── Standing still ──
  // Time spent standing still so far, in ms (finished stops only).
  stoppedMs: number;
  // While the runner seems to be standing still: when that began. null while moving.
  stillFrom: number | null;
  // The runner's usual speed over the recent steps, m/s. Used to work out how much of a slow
  // stretch was standing and how much was getting there.
  usualMps: number;
  // The phone has reported a real running speed on this run — so when it reports (nearly)
  // zero, that means standing still rather than "speed not known".
  speedSeen: boolean;
  // How many fixes in a row have reported (nearly) zero speed.
  slowFixes: number;
  // Since the last counted move: fixes that were too close to count but reported a running
  // speed. Any of those means the runner was moving, not standing.
  movingHolds: number;

  // ── Live readings ──
  // The most recent fix of any kind (used or not) — for the GPS signal indicator.
  lastFixMs: number | null;
  lastAccuracyM: number | null;
  // [time, distance so far, time stopped so far] at the recent accepted fixes, oldest first —
  // for the current pace.
  recent: [number, number, number][];
}

// What the tracker needs to know about the area being run in.
export interface AreaContext {
  streets: PreparedStreets;
  // Streets that were already complete before this run.
  done: Set<string>;
  // What earlier runs covered of the streets that are not complete yet.
  prior: CoverageMap;
}

export function newTrackerState(): TrackerState {
  return {
    trace: [], distanceM: 0, speedDistanceM: 0, last: null, speedRejects: 0, breakNext: false, coverage: {}, completed: [],
    stoppedMs: 0, stillFrom: null, usualMps: 0, speedSeen: false, slowFixes: 0, movingHolds: 0, lastFixMs: null, lastAccuracyM: null, recent: [],
  };
}

// The run was paused by hand at `pausedAtMs`. Standing still up to that moment was a stop the
// tracker had noticed; from here on it is the manual pause that keeps the clock stopped.
export function markPaused(state: TrackerState, pausedAtMs: number): void {
  if (state.stillFrom != null) state.stoppedMs = (state.stoppedMs ?? 0) + Math.max(0, pausedAtMs - state.stillFrom);
  state.stillFrom = null;
}

// The run was resumed: whatever ground lies between the pause and here is not part of the run.
export function markResumed(state: TrackerState): void {
  state.breakNext = true;
  state.speedRejects = 0;
  state.stillFrom = null;
  state.slowFixes = 0;
  state.recent = [];
}

// Feeds one GPS fix to the run. Changes `state` in place and says what was done with the fix.
export function trackFix(
  state: TrackerState,
  fix: Fix,
  area: AreaContext | null,
  rules: TrackingRules = DEFAULT_RULES,
): FixDecision {
  state.lastFixMs = fix.timeMs;
  state.lastAccuracyM = fix.accuracyM ?? null;
  noteSpeed(state, fix, rules);

  let decision = judgeFix(state.breakNext ? null : state.last, fix, state.speedRejects, rules);
  // Standing still according to the phone's speed: a position that has wandered just past the
  // "too small to count" distance is drift, and is held like any other small move.
  if (decision === 'accept' && state.last && !state.breakNext && standingBySpeed(state)
    && haversineM(state.last.coord, fix.coord) < minMove(fix, rules) + rules.stillOverrideM) {
    decision = 'hold';
  }
  if (decision === 'reject-accuracy') return decision;
  if (decision === 'hold') {
    noteStandingStill(state, fix, rules);
    return decision;
  }
  if (decision === 'reject-speed') {
    state.speedRejects++;
    return decision;
  }

  const previous = state.last;
  const stretchContinues = decision === 'accept' && previous !== null && !state.breakNext;
  // The distance counts whenever the stretch continues, however long the silence was. The
  // line on the map (and the painting along it) is only drawn across short silences.
  const metres = stretchContinues ? haversineM(previous!.coord, fix.coord) : 0;
  const joined = stretchContinues && metres <= MAX_JOIN_M;

  if (stretchContinues) settleStep(state, previous!, fix, metres, rules);
  else {
    state.stillFrom = null;
    state.movingHolds = 0;
  }

  state.distanceM += metres;
  state.speedDistanceM = (state.speedDistanceM ?? 0) + (stretchContinues ? speedBasedMetres(previous!, fix, metres) : 0);

  if (area) {
    const project = area.streets.project;
    const to = project(fix.coord);
    let from = null;
    let anchor = null;
    if (joined) {
      const tail = connectedTail(state.trace).map(project);
      from = tail[tail.length - 1];
      anchor = pickHeadingAnchor(tail, to);
    }
    const touched = coverStep(area.streets, state.coverage, from, to, anchor, matchTolerance(fix.accuracyM, rules));
    for (const id of touched) {
      if (area.done.has(id) || state.completed.includes(id)) continue;
      const street = area.streets.byId.get(id)!;
      if (isComplete(street, mergeHits(area.prior[id], state.coverage[id]))) state.completed.push(id);
    }
  }

  const point: TracePoint = { latitude: fix.coord.latitude, longitude: fix.coord.longitude };
  if (!joined && state.trace.length > 0) point.gap = true;
  state.trace.push(point);
  state.trace = thinTrace(state.trace);

  state.last = fix;
  state.speedRejects = 0;
  state.breakNext = false;
  rememberRecent(state, fix.timeMs);
  return decision;
}

// ── Standing still ────────────────────────────────────────────────────────────
// A fix that is too close to the last counted position to be a move ("hold") is also the
// evidence that the runner has stopped. The stop is dated back to when they arrived, not to
// when it was noticed, so the few seconds it takes to be sure are not counted as running.

const DEFAULT_USUAL_MPS = 2.8;
// Readings in a row before "the phone says zero" is believed.
const SLOW_FIXES_TO_STAND = 3;
// Getting somewhere is credited at this share of the runner's usual speed when a stop is
// measured, so that only time clearly not spent moving is taken off.
const TRAVEL_CREDIT = 0.7;
// With the phone saying zero, a stop is called this soon, without waiting out a possible turn-round.
const STOP_BY_SPEED_AFTER_S = 4;

function noteSpeed(state: TrackerState, fix: Fix, rules: TrackingRules): void {
  const v = fix.speedMps;
  if (v == null) {
    state.slowFixes = 0;
    return;
  }
  if (v >= rules.movingSpeedMps * 1.5) state.speedSeen = true;
  state.slowFixes = v < rules.stillSpeedMps ? (state.slowFixes ?? 0) + 1 : 0;
}

function standingBySpeed(state: TrackerState): boolean {
  return !!state.speedSeen && (state.slowFixes ?? 0) >= SLOW_FIXES_TO_STAND;
}

function usualSpeed(state: TrackerState): number {
  const v = state.usualMps > 0 ? state.usualMps : DEFAULT_USUAL_MPS;
  return Math.min(6, Math.max(1.2, v));
}

// How long the runner has to have gone nowhere before it is a stop. A runner who turns round
// (a dead end, an out-and-back) stays within the "too small to count" distance of the last
// counted position for as long as it takes to cross it twice; a stop has to outlast that.
function stopNeedsSeconds(state: TrackerState, fix: Fix, rules: TrackingRules): number {
  return Math.max(rules.stopAfterS, (2 * minMove(fix, rules)) / usualSpeed(state) + rules.stopMarginS);
}

function hasGoneNowhere(state: TrackerState, seconds: number, metres: number, fix: Fix, rules: TrackingRules): boolean {
  return seconds >= stopNeedsSeconds(state, fix, rules) && metres < seconds * rules.stopSpeedMps;
}

function noteStandingStill(state: TrackerState, fix: Fix, rules: TrackingRules): void {
  const last = state.last;
  if (!last || state.stillFrom != null) return;
  // The phone measures speed separately from position. When it says the runner is moving,
  // they are — circling on the spot, or the position is lagging behind.
  if (fix.speedMps != null && fix.speedMps >= rules.movingSpeedMps) {
    state.movingHolds = (state.movingHolds ?? 0) + 1;
    return;
  }
  const seconds = (fix.timeMs - last.timeMs) / 1000;
  const metres = haversineM(last.coord, fix.coord);
  const bySpeed = standingBySpeed(state) && seconds >= STOP_BY_SPEED_AFTER_S;
  if (!bySpeed && !hasGoneNowhere(state, seconds, metres, fix, rules)) return;
  // They covered `metres` at their usual speed and have been standing since.
  state.stillFrom = Math.min(fix.timeMs, last.timeMs + (metres / usualSpeed(state)) * 1000);
}

// An accepted step of `metres` from `previous` to `fix`: works out how much of its time was
// spent standing, and keeps the usual speed up to date.
function settleStep(state: TrackerState, previous: Fix, fix: Fix, metres: number, rules: TrackingRules): void {
  const seconds = (fix.timeMs - previous.timeMs) / 1000;
  // The second test catches a stop during which no fixes arrived at all (or none said
  // anything about speed).
  const wasStill = state.stillFrom != null
    || (!(state.movingHolds > 0) && hasGoneNowhere(state, seconds, metres, fix, rules));
  if (wasStill) {
    // Whatever the step did not need for getting here was standing. A step that was run all
    // the way (the GPS merely slow to show it) needs all of its time, so a stop suspected by
    // mistake takes nothing off.
    const travelS = metres / (usualSpeed(state) * TRAVEL_CREDIT);
    state.stoppedMs = (state.stoppedMs ?? 0) + Math.max(0, seconds - travelS) * 1000;
  } else if (seconds > 0) {
    const v = metres / seconds;
    if (v >= 0.8 && v <= 7) state.usualMps = state.usualMps > 0 ? state.usualMps * 0.8 + v * 0.2 : v;
  }
  state.stillFrom = null;
  state.movingHolds = 0;
}

// ── Current pace ──────────────────────────────────────────────────────────────

// How much moving time the current pace is averaged over, and the least that is enough.
const PACE_WINDOW_MS = 15_000;
const PACE_MIN_WINDOW_MS = 5_000;
// With no counted move for this long the last pace says nothing about now.
const PACE_STALE_MS = 12_000;

function rememberRecent(state: TrackerState, timeMs: number): void {
  const recent = state.recent ?? (state.recent = []);
  const stopped = state.stoppedMs ?? 0;
  recent.push([timeMs, state.distanceM, stopped]);
  // Moving time between entry i and now. One entry beyond the window is kept so that the
  // window can always be spanned.
  const moving = (i: number) => (timeMs - recent[i][0]) - (stopped - recent[i][2]);
  while (recent.length > 2 && moving(1) >= PACE_WINDOW_MS) recent.shift();
}

// The runner's speed over the last few seconds of movement, m/s. null while standing still,
// just after starting, or when no move has been counted recently (GPS lost).
export function currentSpeedMps(state: TrackerState, nowMs: number): number | null {
  const recent = state.recent ?? [];
  if (state.stillFrom != null || recent.length < 2) return null;
  const newest = recent[recent.length - 1];
  if (nowMs - newest[0] > PACE_STALE_MS) return null;
  const oldest = recent[0];
  const movingMs = (newest[0] - oldest[0]) - (newest[2] - oldest[2]);
  if (movingMs < PACE_MIN_WINDOW_MS) return null;
  const metres = newest[1] - oldest[1];
  return metres <= 0 ? null : metres / (movingMs / 1000);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

// Average reported speed × time, when the phone is clearly reporting real speeds at both ends
// and the time between the fixes is short; otherwise the position-based distance.
function speedBasedMetres(previous: Fix, fix: Fix, positionMetres: number): number {
  const seconds = (fix.timeMs - previous.timeMs) / 1000;
  const v0 = previous.speedMps ?? 0;
  const v1 = fix.speedMps ?? 0;
  if (v0 > 0.5 && v1 > 0.5 && seconds > 0 && seconds <= 15) return ((v0 + v1) / 2) * seconds;
  return positionMetres;
}

// The most recent fixes that form one unbroken stretch (oldest first), for judging direction.
function connectedTail(trace: TracePoint[]): TracePoint[] {
  const out: TracePoint[] = [];
  for (let i = trace.length - 1; i >= 0 && out.length < HEADING_TAIL; i--) {
    out.unshift(trace[i]);
    if (trace[i].gap) break;
  }
  return out;
}
