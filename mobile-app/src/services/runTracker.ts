import { CoverageMap, TracePoint } from '../types';
import { haversineM } from '../utils/geo';
import { DEFAULT_RULES, Fix, FixDecision, TrackingRules, judgeFix, matchTolerance, thinTrace } from './gpsFilter';
import {
  HEADING_TAIL, MAX_JOIN_M, PreparedStreets, coverStep, isComplete, mergeHits, pickHeadingAnchor,
} from './matching';

// ── The tracker ───────────────────────────────────────────────────────────────
// Everything that happens to a run when a GPS fix arrives, with no storage or phone APIs
// involved: decide whether to trust the fix, add the distance, extend the route, and mark the
// streets it covered. bgTracking.ts loads the state, calls trackFix, and saves it again — so
// this file is also what the simulations and tests exercise.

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
  };
}

// The run was paused and resumed: whatever ground lies between the two is not part of the run.
export function markResumed(state: TrackerState): void {
  state.breakNext = true;
  state.speedRejects = 0;
}

// Feeds one GPS fix to the run. Changes `state` in place and says what was done with the fix.
export function trackFix(
  state: TrackerState,
  fix: Fix,
  area: AreaContext | null,
  rules: TrackingRules = DEFAULT_RULES,
): FixDecision {
  const decision = judgeFix(state.breakNext ? null : state.last, fix, state.speedRejects, rules);
  if (decision === 'reject-accuracy' || decision === 'hold') return decision;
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
  return decision;
}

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
