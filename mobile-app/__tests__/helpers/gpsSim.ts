import { Coordinate, CoverageMap, RoadSegment, TracePoint } from '../../src/types';
import { XY, distXY, makeProjector, makeUnprojector } from '../../src/utils/geo';
import { bboxOf, clipSegmentsToPolygon, parseOverpassWays } from '../../src/services/overpassApi';
import { PreparedStreets, coverTrace, prepareStreets } from '../../src/services/matching';
import { DEFAULT_RULES, Fix, FixDecision, TrackingRules } from '../../src/services/gpsFilter';
import { AreaContext, TrackerState, newTrackerState, trackFix } from '../../src/services/runTracker';
import { seededRandom } from './geoTestUtils';

// ── A runner with a realistic phone, on real streets ──────────────────────────
// The simulator walks a random route along the street network of a real neighbourhood, moves a
// runner along it, and produces the GPS fixes a phone would report: a slowly drifting offset
// (what tall buildings do), jitter from fix to fix, the odd wild jump, stretches with no signal,
// and the phone's own accuracy estimate. The fixes go through the app's real tracker, and the
// result is compared with where the runner actually went.

export interface World {
  name: string;
  polygon: Coordinate[];
  segments: RoadSegment[];
  streets: PreparedStreets;
  project: (c: Coordinate) => XY;
  unproject: (p: XY) => Coordinate;
  graph: Map<string, Edge[]>;
  nodes: Map<string, XY>;
}

interface Edge { to: string; segId: string }

export function loadWorld(name: string, fixture: { bbox: { south: number; west: number; north: number; east: number }; elements: any[] }): World {
  const b = fixture.bbox;
  const polygon: Coordinate[] = [
    { latitude: b.south, longitude: b.west }, { latitude: b.south, longitude: b.east },
    { latitude: b.north, longitude: b.east }, { latitude: b.north, longitude: b.west },
  ];
  const segments = clipSegmentsToPolygon(parseOverpassWays(fixture.elements), polygon);
  const refLat = (b.south + b.north) / 2;
  const streets = prepareStreets(segments, refLat);
  const project = makeProjector(refLat);

  // Streets join where they share a point.
  const key = (c: Coordinate) => `${c.latitude.toFixed(6)},${c.longitude.toFixed(6)}`;
  const graph = new Map<string, Edge[]>();
  const nodes = new Map<string, XY>();
  const link = (a: string, bKey: string, segId: string) => {
    if (!graph.has(a)) graph.set(a, []);
    graph.get(a)!.push({ to: bKey, segId });
  };
  for (const seg of segments) {
    for (let i = 0; i < seg.coordinates.length - 1; i++) {
      const a = key(seg.coordinates[i]);
      const c = key(seg.coordinates[i + 1]);
      if (a === c) continue;
      nodes.set(a, project(seg.coordinates[i]));
      nodes.set(c, project(seg.coordinates[i + 1]));
      link(a, c, seg.id);
      link(c, a, seg.id);
    }
  }
  return { name, polygon, segments, streets, project, unproject: makeUnprojector(refLat), graph, nodes };
}

export { bboxOf };

// ── Random numbers ────────────────────────────────────────────────────────────

export interface Rng { next: () => number; gauss: () => number }

export function makeRng(seed: number): Rng {
  const next = seededRandom(seed);
  return {
    next,
    gauss: () => {
      const u = Math.max(next(), 1e-12);
      const v = next();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    },
  };
}

// ── The route ─────────────────────────────────────────────────────────────────

// A random route of roughly `targetM` metres through the street network: mostly carries
// straight on, sometimes turns, never doubles straight back unless it hits a dead end.
export interface Route { points: XY[]; streetIds: string[] }

export function randomRoute(world: World, rng: Rng, targetM: number): Route {
  const keys = [...world.graph.keys()];
  for (let attempt = 0; attempt < 50; attempt++) {
    let at = keys[Math.floor(rng.next() * keys.length)];
    let cameFrom: string | null = null;
    const route: XY[] = [world.nodes.get(at)!];
    const streetIds: string[] = [];
    let length = 0;
    while (length < targetM) {
      const options = world.graph.get(at)!.filter((e) => e.to !== cameFrom);
      const choices = options.length > 0 ? options : world.graph.get(at)!;
      let next = choices[Math.floor(rng.next() * choices.length)];
      if (cameFrom && choices.length > 1 && rng.next() < 0.65) {
        // Prefer the option that bends the least.
        const here = world.nodes.get(at)!;
        const prev = world.nodes.get(cameFrom)!;
        const inX = here.x - prev.x, inY = here.y - prev.y;
        let best = -Infinity;
        for (const c of choices) {
          const p = world.nodes.get(c.to)!;
          const d = distXY(here, p) || 1;
          const straightness = (inX * (p.x - here.x) + inY * (p.y - here.y)) / d;
          if (straightness > best) { best = straightness; next = c; }
        }
      }
      const p = world.nodes.get(next.to)!;
      length += distXY(world.nodes.get(at)!, p);
      route.push(p);
      streetIds.push(next.segId);
      cameFrom = at;
      at = next.to;
    }
    // Skip routes that got stuck shuttling in a tiny corner of the map.
    const xs = route.map((p) => p.x), ys = route.map((p) => p.y);
    if (Math.max(...xs) - Math.min(...xs) + Math.max(...ys) - Math.min(...ys) > targetM / 6) return { points: route, streetIds };
  }
  throw new Error('could not find a route');
}

// The line the runner actually follows: each leg of the route moved to the right, onto the
// footpath — `sideM` metres from the centre line, `wideSideM` on roads with four or more lanes.
// The legs are joined end to end, so the path is continuous (the runner cuts or rounds each
// corner rather than jumping).
export function footpathPath(world: World, route: Route, sideM: number, wideSideM = sideM): XY[] {
  const wide = new Set(world.segments.filter((s) => s.wide).map((s) => s.id));
  const out: XY[] = [];
  for (let i = 0; i < route.points.length - 1; i++) {
    const a = route.points[i], b = route.points[i + 1];
    const len = distXY(a, b);
    if (len < 0.01) continue;
    const side = wide.has(route.streetIds[i]) ? wideSideM : sideM;
    const nx = ((b.y - a.y) / len) * side, ny = (-(b.x - a.x) / len) * side; // right-hand side
    out.push({ x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny });
  }
  return out.filter((p, i) => i === 0 || distXY(p, out[i - 1]) > 0.01);
}

// Where the runner really is at time t, and how fast they are really moving (0 while standing).
export interface TruePoint { t: number; p: XY; v?: number }

// Waiting at the lights, tying a shoe: `perKm` stops per kilometre, each `minS`–`maxS` long.
export interface Stops { rng: Rng; perKm: number; minS?: number; maxS?: number }

// The runner's real position every `dt` seconds, moving along `path` at a steady speed —
// and, when `stops` is given, standing still now and then.
export function runAlong(path: XY[], speedMps: number, dt = 1, stops?: Stops): TruePoint[] {
  const out: TruePoint[] = [];
  let t = 0;
  let carry = 0;
  const stopChance = stops ? (stops.perKm * speedMps * dt) / 1000 : 0;
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i], b = path[i + 1];
    const len = distXY(a, b);
    if (len === 0) continue;
    const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
    let d = carry;
    while (d < len) {
      const p = { x: a.x + ux * d, y: a.y + uy * d };
      out.push({ t, p, v: speedMps });
      t += dt;
      if (stops && out.length > 5 && stops.rng.next() < stopChance) {
        const seconds = (stops.minS ?? 15) + stops.rng.next() * ((stops.maxS ?? 60) - (stops.minS ?? 15));
        for (let s = 0; s < seconds; s += dt) {
          out.push({ t, p, v: 0 });
          t += dt;
        }
      }
      d += speedMps * dt;
    }
    carry = d - len;
  }
  return out;
}

export function routeLength(route: XY[]): number {
  let total = 0;
  for (let i = 0; i < route.length - 1; i++) total += distXY(route[i], route[i + 1]);
  return total;
}

// ── The phone's GPS ───────────────────────────────────────────────────────────

export interface GpsConditions {
  label: string;
  driftM: number;        // size of the slowly wandering offset (per axis, 1 sigma)
  jitterM: number;       // fix-to-fix noise (per axis, 1 sigma)
  jumpChance: number;    // chance per reported fix of a wild jump
  outagePerKm: number;   // stretches with no signal at all, per kilometre
}

export const CONDITIONS: Record<string, GpsConditions> = {
  openSky:  { label: 'open sky',            driftM: 2,  jitterM: 1,   jumpChance: 0,     outagePerKm: 0 },
  suburb:   { label: 'suburban streets',    driftM: 4,  jitterM: 1.5, jumpChance: 0.002, outagePerKm: 0 },
  city:     { label: 'city, tall buildings', driftM: 8,  jitterM: 2.5, jumpChance: 0.01,  outagePerKm: 0.5 },
  canyon:   { label: 'urban canyon',        driftM: 14, jitterM: 4,   jumpChance: 0.02,  outagePerKm: 1 },
};

export interface SimFix extends Fix { speedMps: number }

// What the phone reports for a runner at these true positions. Fixes are delivered the way
// the app asks Android for them: one a second, whether or not the runner has moved.
export function gpsFixes(
  truth: TruePoint[], world: World, conditions: GpsConditions, rng: Rng, speedMps: number,
  delivery: { everyM: number; everyS: number } = { everyM: 0, everyS: 1 },
): SimFix[] {
  const fixes: SimFix[] = [];
  const decay = Math.exp(-1 / 40); // the offset wanders over ~40 s
  const kick = Math.sqrt(1 - decay * decay) * conditions.driftM;
  let bx = rng.gauss() * conditions.driftM, by = rng.gauss() * conditions.driftM;
  let confidence = 1;
  let outageUntil = -1;
  const outageChancePerSecond = (conditions.outagePerKm * speedMps) / 1000;
  let lastDelivered: XY | null = null;
  let lastDeliveredT = -Infinity;
  const startMs = 1_800_000_000_000;

  for (const { t, p, v } of truth) {
    bx = bx * decay + rng.gauss() * kick;
    by = by * decay + rng.gauss() * kick;
    confidence = Math.min(1.6, Math.max(0.7, confidence + rng.gauss() * 0.03));
    if (t > outageUntil && rng.next() < outageChancePerSecond) outageUntil = t + 15 + rng.next() * 25;
    if (t <= outageUntil) continue;

    let x = p.x + bx + rng.gauss() * conditions.jitterM;
    let y = p.y + by + rng.gauss() * conditions.jitterM;
    let accuracy = Math.max(3, 1.3 * Math.hypot(conditions.driftM, conditions.jitterM) * confidence);
    if (rng.next() < conditions.jumpChance) {
      const angle = rng.next() * 2 * Math.PI;
      const size = 30 + rng.next() * 60;
      x += Math.cos(angle) * size;
      y += Math.sin(angle) * size;
      if (rng.next() < 0.5) accuracy = 40 + rng.next() * 40; // half the time the phone knows it is off
    }
    const reported = { x, y };
    if (lastDelivered && (t - lastDeliveredT < delivery.everyS || distXY(reported, lastDelivered) < delivery.everyM)) continue;
    lastDelivered = reported;
    lastDeliveredT = t;
    // The phone's speed reading comes from the satellites' Doppler shift, not from positions,
    // and stays accurate to a few tenths of a m/s even when positions are off.
    fixes.push({ coord: world.unproject(reported), timeMs: startMs + t * 1000, accuracyM: accuracy, speedMps: Math.max(0, (v ?? speedMps) + rng.gauss() * 0.2) });
  }
  return fixes;
}

// ── Running the app's tracker and scoring it ──────────────────────────────────

export interface RunResult {
  state: TrackerState;
  decisions: Record<FixDecision, number>;
  fixes: number;
  // From the first fix to the last, in seconds.
  spanS: number;
}

export function track(
  fixes: Fix[], world: World, prior: { done?: Set<string>; coverage?: CoverageMap } = {}, rules: TrackingRules = DEFAULT_RULES,
): RunResult {
  const area: AreaContext = { streets: world.streets, done: prior.done ?? new Set(), prior: prior.coverage ?? {} };
  const state = newTrackerState();
  const decisions: Record<FixDecision, number> = { accept: 0, hold: 0, 'reject-accuracy': 0, 'reject-speed': 0, restart: 0 };
  for (const fix of fixes) decisions[trackFix(state, fix, area, rules)]++;
  const spanS = fixes.length > 1 ? (fixes[fixes.length - 1].timeMs - fixes[0].timeMs) / 1000 : 0;
  return { state, decisions, fixes: fixes.length, spanS };
}

// The run's moving time as the app would show it at the moment of the last fix.
export function movingSeconds(result: RunResult): number {
  const { state } = result;
  const stillMs = state.stillFrom != null && state.lastFixMs != null ? Math.max(0, state.lastFixMs - state.stillFrom) : 0;
  return result.spanS - (state.stoppedMs + stillMs) / 1000;
}

const count = (coverage: CoverageMap) => Object.values(coverage).reduce((n, hits) => n + hits.length, 0);

export interface Score {
  trueM: number;           // how far the runner really went
  trackedM: number;        // what the app counted
  distanceError: number;   // (tracked − true) / true
  speedDistanceError: number; // the same for the speed-based estimate
  runSamples: number;      // 10 m street samples the runner really ran along
  paintedOfRun: number;    // share of those that got painted
  wrongM: number;          // metres painted on streets the runner was not on
  wrongPerKm: number;
  trueMovingS: number;     // how long the runner was really moving
  movingTimeError: number; // (the app's moving time − true) / true
}

// Compares what the tracker painted with where the runner actually went.
//   "really ran along": covered by the true path with a tight 12 m tolerance
//   "not on":           not covered by the true path even with a generous 30 m tolerance
export function score(result: RunResult, truth: TruePoint[], world: World): Score {
  // The true path, densely sampled, as a trace.
  const dense: TracePoint[] = [];
  for (let i = 0; i < truth.length; i++) dense.push(world.unproject(truth[i].p));
  const ran = coverTrace(world.streets, dense, 12);
  const corridor = coverTrace(world.streets, dense, 30);
  const painted = result.state.coverage;

  let hit = 0;
  for (const id of Object.keys(ran)) {
    const got = painted[id];
    if (!got) continue;
    for (const i of ran[id]) if (got.includes(i)) hit++;
  }
  let wrong = 0;
  for (const id of Object.keys(painted)) {
    const ok = corridor[id];
    for (const i of painted[id]) if (!ok || !ok.includes(i)) wrong++;
  }

  // The runner moves at a steady speed, so the distance run is the path length between the
  // first and last positions (a little less than the straight-line sum would give at corners).
  let trueM = 0;
  for (let i = 0; i < truth.length - 1; i++) trueM += distXY(truth[i].p, truth[i + 1].p);
  const trackedM = result.state.distanceM;
  const runSamples = count(ran);
  let trueMovingS = 0;
  for (let i = 0; i < truth.length - 1; i++) if ((truth[i].v ?? 1) > 0) trueMovingS += truth[i + 1].t - truth[i].t;
  return {
    trueM,
    trackedM,
    distanceError: (trackedM - trueM) / trueM,
    speedDistanceError: (result.state.speedDistanceM - trueM) / trueM,
    runSamples,
    paintedOfRun: runSamples === 0 ? 1 : hit / runSamples,
    wrongM: wrong * 10,
    wrongPerKm: (wrong * 10) / (trueM / 1000),
    trueMovingS,
    movingTimeError: trueMovingS === 0 ? 0 : (movingSeconds(result) - trueMovingS) / trueMovingS,
  };
}

export interface Summary {
  runs: number;
  paintedOfRun: number;      // mean
  paintedOfRunWorst: number; // 10th percentile
  distanceError: number;     // mean signed error
  distanceErrorAbs: number;  // mean absolute error
  speedDistanceErrorAbs: number;
  wrongPerKm: number;        // mean
  fixesUsed: number;         // share of fixes accepted
  movingTimeError: number;    // mean signed error of the moving time
  movingTimeErrorAbs: number; // mean absolute error
}

export interface SimOptions {
  runs: number; routeM: number; seed: number; sideM?: number; wideSideM?: number;
  rules?: TrackingRules; delivery?: { everyM: number; everyS: number };
  // Match against this copy of the streets instead (same streets, different settings).
  matchWorld?: World;
  // Stops per kilometre (waiting at the lights). None by default.
  stopsPerKm?: number;
  // The phone's fixes carry no speed reading.
  withoutSpeed?: boolean;
}

export function simulate(world: World, conditions: GpsConditions, options: SimOptions): Summary {
  const scores: Score[] = [];
  let accepted = 0, total = 0;
  for (let n = 0; n < options.runs; n++) {
    const rng = makeRng(options.seed + n * 7919);
    const speed = 2.6 + rng.next() * 1.4; // 2.6–4.0 m/s
    const route = randomRoute(world, rng, options.routeM);
    const stops = options.stopsPerKm ? { rng, perKm: options.stopsPerKm } : undefined;
    const truth = runAlong(footpathPath(world, route, options.sideM ?? 5, options.wideSideM ?? 11), speed, 1, stops);
    const reported = gpsFixes(truth, world, conditions, rng, speed, options.delivery);
    const fixes: Fix[] = options.withoutSpeed ? reported.map((f) => ({ ...f, speedMps: undefined })) : reported;
    const matchWorld = options.matchWorld ?? world;
    const result = track(fixes, matchWorld, {}, options.rules);
    accepted += result.decisions.accept + result.decisions.restart;
    total += result.fixes;
    scores.push(score(result, truth, matchWorld));
  }
  const mean = (f: (s: Score) => number) => scores.reduce((sum, s) => sum + f(s), 0) / scores.length;
  const sorted = scores.map((s) => s.paintedOfRun).sort((a, b) => a - b);
  return {
    runs: scores.length,
    paintedOfRun: mean((s) => s.paintedOfRun),
    paintedOfRunWorst: sorted[Math.floor(sorted.length * 0.1)],
    distanceError: mean((s) => s.distanceError),
    distanceErrorAbs: mean((s) => Math.abs(s.distanceError)),
    speedDistanceErrorAbs: mean((s) => Math.abs(s.speedDistanceError)),
    wrongPerKm: mean((s) => s.wrongPerKm),
    fixesUsed: total === 0 ? 0 : accepted / total,
    movingTimeError: mean((s) => s.movingTimeError),
    movingTimeErrorAbs: mean((s) => Math.abs(s.movingTimeError)),
  };
}
