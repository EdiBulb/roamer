import { Coordinate, CoverageMap, RoadSegment, TracePoint } from '../types';
import { XY, distPointToSegment, distXY, makeProjector, makeUnprojector, slicePolyline } from '../utils/geo';

// ── Street painting ───────────────────────────────────────────────────────────
// Works out which parts of which streets a run covered. The same code handles one GPS fix at
// a time while running and the whole route when it is saved, so the two always agree.
//
// Every street is divided into sample points SAMPLE_SPACING_M apart. A sample is covered when
// the runner passes within MATCH_TOLERANCE_M of it while moving along the street — the
// direction of travel has to roughly match the street's direction there, so crossing a street
// at an intersection does not paint it. Covered samples are what gets painted, metre for metre,
// and they add up from run to run. Once COMPLETE_AT of a street's samples are covered the
// whole street counts as complete (small gaps left by GPS are filled in).
//
// Very short pieces (under SHORT_SEGMENT_M) have no meaningful direction; passing close by is
// enough for those.
//
// A road with a median is mapped as two one-way lines, one per direction. A runner on one
// footpath is next to only one of them, and nobody thinks of the far side as a different
// street — so the two lines are linked sample by sample ("twins"), and covering a sample on
// one covers its twin on the other.

export const MATCH_TOLERANCE_M = 20;   // GPS is rarely better than ~10 m between buildings
export const SAMPLE_SPACING_M = 10;
export const COMPLETE_AT = 0.8;
// Two consecutive GPS fixes further apart than this are never joined by a line.
export const MAX_JOIN_M = 150;
export const SHORT_SEGMENT_M = 15;
// The direction of travel is also judged over this distance back along the route, which is
// far steadier than the direction between two neighbouring (noisy) fixes.
export const HEADING_BASELINE_M = 25;
// Travel within 50° of the street's direction (either way along it) counts as "along".
const ALIGNED_COS = 0.643;
// Below this a step is GPS jitter while standing still — it has no usable direction.
const MIN_STEP_M = 2;
// How many recent fixes are kept for working out the direction of travel.
export const HEADING_TAIL = 6;
// On roads with four or more lanes the footpath is 10–15 m from the centre line before any
// GPS error; they get this much extra tolerance.
export const WIDE_ROAD_EXTRA_M = 6;
// The two halves of a divided road are at most this far apart…
export const TWIN_MAX_M = 40;
// …and at least this far (closer than that it is the same line drawn twice).
const TWIN_MIN_M = 3;
// They run parallel: within about 45° of each other, in either direction.
const TWIN_PARALLEL_COS = 0.7;

// A point on a street together with the street's direction there (unit vector).
export interface Sample extends XY { tx: number; ty: number }

// Points along a line: both ends plus one every `spacing` metres in between.
export function sampleLine(points: XY[], spacing = SAMPLE_SPACING_M): Sample[] {
  if (points.length === 0) return [];
  const out: Sample[] = [];
  let sinceLast = 0;
  let lastTx = 0, lastTy = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const len = distXY(a, b);
    if (len === 0) continue;
    const tx = (b.x - a.x) / len;
    const ty = (b.y - a.y) / len;
    if (out.length === 0) out.push({ x: a.x, y: a.y, tx, ty });
    let d = spacing - sinceLast;
    while (d < len) {
      const t = d / len;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, tx, ty });
      d += spacing;
    }
    sinceLast = len - (d - spacing);
    lastTx = tx;
    lastTy = ty;
  }
  const end = points[points.length - 1];
  if (out.length === 0) return [{ x: end.x, y: end.y, tx: 0, ty: 0 }]; // every point coincides
  if (distXY(end, out[out.length - 1]) > 0.5) out.push({ x: end.x, y: end.y, tx: lastTx, ty: lastTy });
  return out;
}

export function lineLength(points: XY[]): number {
  let total = 0;
  for (let i = 0; i < points.length - 1; i++) total += distXY(points[i], points[i + 1]);
  return total;
}

// ── Streets prepared for matching ─────────────────────────────────────────────

export interface Street {
  id: string;
  line: XY[];
  samples: Sample[];
  lengthM: number;
  // false for very short pieces, which are covered by passing close by in any direction.
  directional: boolean;
  extraToleranceM: number;
  minX: number; maxX: number; minY: number; maxY: number;
  // For one half of a divided road: for each sample, the matching sample on the other half
  // (null where the other half has none nearby).
  twins?: (Twin | null)[];
}

interface Twin { street: Street; index: number }

export interface PreparedStreets {
  list: Street[];
  byId: Map<string, Street>;
  totalLengthM: number;
  project: (c: Coordinate) => XY;
  unproject: (p: XY) => Coordinate;
}

const preparedCache = new WeakMap<RoadSegment[], PreparedStreets>();

// Samples every street once and remembers the result for that list of streets. The sample
// positions depend only on the streets and the reference latitude, so the sample indexes
// stored in a CoverageMap stay valid from run to run. Always pass the same reference latitude
// for the same streets (for an area: its centre — see streetsOfArea).
export function prepareStreets(segments: RoadSegment[], refLatitude: number): PreparedStreets {
  const cached = preparedCache.get(segments);
  if (cached) return cached;

  const project = makeProjector(refLatitude);
  const list: Street[] = [];
  let totalLengthM = 0;
  // One-way streets by name: the candidates for being one half of a divided road.
  const onewayByName = new Map<string, Street[]>();
  for (const seg of segments) {
    if (seg.coordinates.length < 2) continue;
    const line = seg.coordinates.map(project);
    const samples = sampleLine(line);
    const lengthM = lineLength(line);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of line) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const street: Street = {
      id: seg.id, line, samples, lengthM,
      directional: lengthM >= SHORT_SEGMENT_M,
      extraToleranceM: seg.wide ? WIDE_ROAD_EXTRA_M : 0,
      minX, maxX, minY, maxY,
    };
    list.push(street);
    totalLengthM += lengthM;
    if (seg.oneway && seg.name) {
      if (!onewayByName.has(seg.name)) onewayByName.set(seg.name, []);
      onewayByName.get(seg.name)!.push(street);
    }
  }
  for (const sameName of onewayByName.values()) linkTwins(sameName);
  const prepared: PreparedStreets = {
    list,
    byId: new Map(list.map((s) => [s.id, s])),
    totalLengthM,
    project,
    unproject: makeUnprojector(refLatitude),
  };
  preparedCache.set(segments, prepared);
  return prepared;
}

export function streetsOfArea(area: { segments: RoadSegment[]; center: Coordinate }): PreparedStreets {
  return prepareStreets(area.segments, area.center.latitude);
}

// Links the samples of one-way streets that share a name and run side by side.
function linkTwins(streets: Street[]): void {
  if (streets.length < 2) return;
  for (const street of streets) {
    for (const other of streets) {
      if (other === street) continue;
      if (street.maxX + TWIN_MAX_M < other.minX || street.minX - TWIN_MAX_M > other.maxX) continue;
      if (street.maxY + TWIN_MAX_M < other.minY || street.minY - TWIN_MAX_M > other.maxY) continue;
      for (let i = 0; i < street.samples.length; i++) {
        const s = street.samples[i];
        const current = street.twins?.[i];
        let best = current ? distXY(s, current.street.samples[current.index]) : TWIN_MAX_M;
        for (let j = 0; j < other.samples.length; j++) {
          const o = other.samples[j];
          const d = distXY(s, o);
          if (d >= best || d < TWIN_MIN_M) continue;
          if (Math.abs(s.tx * o.tx + s.ty * o.ty) < TWIN_PARALLEL_COS) continue;
          // Beside this sample, not further along the road: two one-way streets that meet end
          // to end are not halves of one road.
          if (Math.abs((o.x - s.x) * s.tx + (o.y - s.y) * s.ty) > SAMPLE_SPACING_M) continue;
          best = d;
          if (!street.twins) street.twins = new Array(street.samples.length).fill(null);
          street.twins[i] = { street: other, index: j };
        }
      }
    }
  }
}

// ── Covering samples ──────────────────────────────────────────────────────────

function isAligned(sample: Sample, ux: number, uy: number): boolean {
  return Math.abs(sample.tx * ux + sample.ty * uy) >= ALIGNED_COS;
}

// From the recent connected fixes (oldest first, not including `to`), picks the one about
// HEADING_BASELINE_M back along the route. The direction from there to `to` is the runner's
// steady direction of travel. null when the stretch is too short to say.
export function pickHeadingAnchor(tail: XY[], to: XY): XY | null {
  if (tail.length === 0) return null;
  let walked = distXY(tail[tail.length - 1], to);
  for (let i = tail.length - 1; i >= 0; i--) {
    if (walked >= HEADING_BASELINE_M) return tail[i];
    if (i > 0) walked += distXY(tail[i - 1], tail[i]);
  }
  return walked >= HEADING_BASELINE_M / 3 ? tail[0] : null;
}

// Marks the samples covered by moving from `from` to `to` (or by being at `to`, when `from`
// is null). `headingAnchor` comes from pickHeadingAnchor. Adds to `coverage` and returns the
// ids of the streets that gained samples.
export function coverStep(
  streets: PreparedStreets,
  coverage: CoverageMap,
  from: XY | null,
  to: XY,
  headingAnchor: XY | null,
  toleranceM = MATCH_TOLERANCE_M,
): string[] {
  const a = from ?? to;
  const stepLen = distXY(a, to);
  const moving = stepLen >= MIN_STEP_M;
  const ux = moving ? (to.x - a.x) / stepLen : 0;
  const uy = moving ? (to.y - a.y) / stepLen : 0;

  let hx = 0, hy = 0, steady = false;
  if (headingAnchor) {
    const d = distXY(headingAnchor, to);
    if (d >= MIN_STEP_M) {
      hx = (to.x - headingAnchor.x) / d;
      hy = (to.y - headingAnchor.y) / d;
      steady = true;
    }
  }
  const hasDirection = moving || steady;

  const reach = toleranceM + WIDE_ROAD_EXTRA_M;
  const loX = Math.min(a.x, to.x) - reach, hiX = Math.max(a.x, to.x) + reach;
  const loY = Math.min(a.y, to.y) - reach, hiY = Math.max(a.y, to.y) + reach;

  const touched: string[] = [];
  for (const street of streets.list) {
    if (street.directional && !hasDirection) continue; // standing still says nothing about direction
    if (hiX < street.minX || loX > street.maxX || hiY < street.minY || loY > street.maxY) continue;

    let hits = coverage[street.id];
    if (hits && hits.length === street.samples.length) continue;
    const tolerance = toleranceM + street.extraToleranceM;
    let added = false;
    for (let i = 0; i < street.samples.length; i++) {
      if (hits && hits.includes(i)) continue;
      const sample = street.samples[i];
      if (distPointToSegment(sample, a, to) > tolerance) continue;
      // The steady direction decides when there is one; the single step only at the very
      // start of a stretch. (Accepting either one let GPS wobble paint the first metres of
      // cross streets — about twice as much wrong paint in simulation, for no gain.)
      if (street.directional && !(steady ? isAligned(sample, hx, hy) : isAligned(sample, ux, uy))) continue;
      if (!hits) hits = coverage[street.id] = [];
      hits.push(i);
      added = true;
      // The other half of a divided road is covered along with this one.
      const twin = street.twins?.[i];
      if (twin) {
        const twinHits = coverage[twin.street.id] ?? (coverage[twin.street.id] = []);
        if (!twinHits.includes(twin.index)) {
          twinHits.push(twin.index);
          if (!touched.includes(twin.street.id)) touched.push(twin.street.id);
        }
      }
    }
    if (added && !touched.includes(street.id)) touched.push(street.id);
  }
  return touched;
}

// Whether `point` continues the stretch that `previous` belongs to.
export function isJoined(previous: XY, point: XY, flaggedGap: boolean | undefined): boolean {
  return !flaggedGap && distXY(previous, point) <= MAX_JOIN_M * 1.01;
}

// Everything a whole route covered.
export function coverTrace(streets: PreparedStreets, trace: TracePoint[], toleranceM = MATCH_TOLERANCE_M): CoverageMap {
  const coverage: CoverageMap = {};
  let tail: XY[] = [];
  for (const point of trace) {
    const xy = streets.project(point);
    const joined = tail.length > 0 && isJoined(tail[tail.length - 1], xy, point.gap);
    if (!joined) tail = [];
    coverStep(streets, coverage, joined ? tail[tail.length - 1] : null, xy, joined ? pickHeadingAnchor(tail, xy) : null, toleranceM);
    tail.push(xy);
    if (tail.length > HEADING_TAIL) tail.shift();
  }
  return coverage;
}

// ── Reading a coverage map ────────────────────────────────────────────────────

export function isComplete(street: Street, hits: number[] | undefined): boolean {
  if (!hits) return false;
  return hits.length >= Math.max(1, Math.ceil(street.samples.length * COMPLETE_AT - 1e-9));
}

export function mergeHits(a: number[] | undefined, b: number[] | undefined): number[] {
  if (!a || a.length === 0) return b ? [...b] : [];
  if (!b || b.length === 0) return [...a];
  const out = [...a];
  for (const i of b) if (!out.includes(i)) out.push(i);
  return out;
}

export function mergeCoverage(a: CoverageMap | undefined, b: CoverageMap | undefined): CoverageMap {
  const out: CoverageMap = {};
  if (a) for (const id of Object.keys(a)) out[id] = [...a[id]];
  if (b) for (const id of Object.keys(b)) out[id] = mergeHits(out[id], b[id]);
  return out;
}

// Metres of this street that count as painted with these samples covered.
export function paintedLengthM(street: Street, hits: number[] | undefined): number {
  if (!hits || hits.length === 0) return 0;
  if (isComplete(street, hits)) return street.lengthM;
  return (hits.length / street.samples.length) * street.lengthM;
}

// The ids of the streets that are complete in this coverage map.
export function completeStreetIds(streets: PreparedStreets, coverage: CoverageMap): string[] {
  const out: string[] = [];
  for (const id of Object.keys(coverage)) {
    const street = streets.byId.get(id);
    if (street && isComplete(street, coverage[id])) out.push(id);
  }
  return out;
}

// The covered stretches of partly-run streets, as lines ready to draw on the map.
export function coveragePieces(
  streets: PreparedStreets,
  coverage: CoverageMap | undefined,
  skip?: (id: string) => boolean,
): Coordinate[][] {
  const pieces: Coordinate[][] = [];
  if (!coverage) return pieces;
  const half = SAMPLE_SPACING_M / 2;
  for (const id of Object.keys(coverage)) {
    const street = streets.byId.get(id);
    const hits = coverage[id];
    if (!street || hits.length === 0 || skip?.(id)) continue;
    const last = street.samples.length - 1;
    // Where sample k sits, measured along the street.
    const along = (k: number) => (k >= last ? street.lengthM : k * SAMPLE_SPACING_M);
    const sorted = [...hits].sort((p, q) => p - q);
    let start = sorted[0];
    for (let n = 1; n <= sorted.length; n++) {
      if (n < sorted.length && sorted[n] === sorted[n - 1] + 1) continue;
      const end = sorted[n - 1];
      const line = slicePolyline(street.line, Math.max(0, along(start) - half), Math.min(street.lengthM, along(end) + half));
      if (line.length >= 2) pieces.push(line.map(streets.unproject));
      if (n < sorted.length) start = sorted[n];
    }
  }
  return pieces;
}

// Streets that a route, taken on its own, ran from end to end (COMPLETE_AT of their length).
export function matchTraceToSegments(trace: TracePoint[], segments: RoadSegment[], refLatitude?: number): string[] {
  if (trace.length === 0 || segments.length === 0) return [];
  const streets = prepareStreets(segments, refLatitude ?? segments[0].coordinates[0]?.latitude ?? trace[0].latitude);
  return completeStreetIds(streets, coverTrace(streets, trace));
}
