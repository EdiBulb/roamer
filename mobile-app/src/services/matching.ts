import { Coordinate, RoadSegment } from '../types';
import { XY, distPointToSegment, distXY, makeProjector } from '../utils/geo';

// ── Street matching ───────────────────────────────────────────────────────────
// Decides which streets a run painted. One rule is used both while running (live) and
// when the run is saved, so what the runner sees on the map is what ends up in the record:
//
//   a street is painted once the runner has moved along at least COVERAGE_TO_COLOR of it,
//   passing within MATCH_TOLERANCE_M.
//
// Each street is checked at sample points every SAMPLE_SPACING_M metres. "Moved along" means
// the runner's direction of travel was roughly the street's direction at that point — so
// crossing a street at an intersection does not paint it, however short the block is.
// Very short pieces (crosswalks, connectors under SHORT_SEGMENT_M) have no meaningful
// direction; for those, passing close by is enough.

export const MATCH_TOLERANCE_M = 20;   // GPS is rarely better than ~10 m between buildings
export const SAMPLE_SPACING_M = 10;
export const COVERAGE_TO_COLOR = 0.6;
// Two consecutive GPS fixes further apart than this are not joined by a line — the gap is a
// pause or a GPS jump, not ground the runner covered.
export const MAX_TRACE_GAP_M = 60;
export const SHORT_SEGMENT_M = 30;
// Travel within 60° of the street's direction (either way along it) counts as "along".
const ALIGNED_COS = 0.5;
// Below this a step is GPS jitter while standing still — it has no usable direction.
const MIN_STEP_M = 2;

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

function samplesNeeded(sampleCount: number): number {
  return Math.max(1, Math.ceil(sampleCount * COVERAGE_TO_COLOR - 1e-9));
}

function isAligned(sample: Sample, ux: number, uy: number): boolean {
  return Math.abs(sample.tx * ux + sample.ty * uy) >= ALIGNED_COS;
}

// ── Save-time matching (whole trace at once) ──────────────────────────────────

const CELL_M = 50;

// One step of the run: from a to b, with its unit direction (0,0 for a lone point).
interface Step { a: XY; b: XY; ux: number; uy: number }

// Looks up "did the runner pass this point (and in which direction)?" quickly, by bucketing
// the run's steps into a grid instead of scanning the whole trace for every point.
function buildTraceIndex(trace: XY[], toleranceM: number) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of trace) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  minX -= toleranceM; minY -= toleranceM; maxX += toleranceM; maxY += toleranceM;

  const cells = new Map<number, number[]>();
  const steps: Step[] = [];
  const key = (cx: number, cy: number) => cx * 1_000_000 + cy;
  const addStep = (a: XY, b: XY) => {
    const len = distXY(a, b);
    const idx = steps.push({ a, b, ux: len > 0 ? (b.x - a.x) / len : 0, uy: len > 0 ? (b.y - a.y) / len : 0 }) - 1;
    const x0 = Math.floor((Math.min(a.x, b.x) - toleranceM - minX) / CELL_M);
    const x1 = Math.floor((Math.max(a.x, b.x) + toleranceM - minX) / CELL_M);
    const y0 = Math.floor((Math.min(a.y, b.y) - toleranceM - minY) / CELL_M);
    const y1 = Math.floor((Math.max(a.y, b.y) + toleranceM - minY) / CELL_M);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const k = key(cx, cy);
        const list = cells.get(k);
        if (list) list.push(idx); else cells.set(k, [idx]);
      }
    }
  };

  const joined = new Array<boolean>(trace.length).fill(false);
  for (let i = 0; i < trace.length - 1; i++) {
    const d = distXY(trace[i], trace[i + 1]);
    if (d <= MAX_TRACE_GAP_M) {
      addStep(trace[i], trace[i + 1]);
      joined[i] = joined[i + 1] = true;
    }
  }
  // A fix with a gap on both sides still counts for the spot it was recorded at.
  for (let i = 0; i < trace.length; i++) if (!joined[i]) addStep(trace[i], trace[i]);

  return {
    // `directional`: the sample only counts if a step passed it while heading along the street.
    covers(sample: Sample, directional: boolean): boolean {
      if (sample.x < minX || sample.x > maxX || sample.y < minY || sample.y > maxY) return false;
      const list = cells.get(key(Math.floor((sample.x - minX) / CELL_M), Math.floor((sample.y - minY) / CELL_M)));
      if (!list) return false;
      for (const idx of list) {
        const step = steps[idx];
        if (distPointToSegment(sample, step.a, step.b) > toleranceM) continue;
        if (!directional) return true;
        if (distXY(step.a, step.b) >= MIN_STEP_M && isAligned(sample, step.ux, step.uy)) return true;
      }
      return false;
    },
  };
}

// Ids of the streets painted by a finished run.
export function matchTraceToSegments(
  trace: Coordinate[],
  segments: RoadSegment[],
  toleranceM = MATCH_TOLERANCE_M,
): string[] {
  if (trace.length === 0 || segments.length === 0) return [];
  const project = makeProjector(trace[0].latitude);
  const index = buildTraceIndex(trace.map(project), toleranceM);

  const painted: string[] = [];
  for (const seg of segments) {
    if (seg.coordinates.length < 2) continue;
    const line = seg.coordinates.map(project);
    const samples = sampleLine(line);
    const directional = lineLength(line) >= SHORT_SEGMENT_M;
    const need = samplesNeeded(samples.length);
    let covered = 0;
    for (let i = 0; i < samples.length; i++) {
      if (index.covers(samples[i], directional)) covered++;
      if (covered >= need) break;
      if (covered + (samples.length - 1 - i) < need) break; // can no longer reach the threshold
    }
    if (covered >= need) painted.push(seg.id);
  }
  return painted;
}

// ── Live matching (one GPS fix at a time) ─────────────────────────────────────

export interface LiveSegment {
  id: string;
  samples: Sample[];
  // false for very short pieces, which are painted by passing close by in any direction.
  directional: boolean;
  // Bounding box, already widened by the tolerance, for a cheap "is this fix anywhere near?" test.
  minX: number; maxX: number; minY: number; maxY: number;
}

// For each partly-run street: the sample indexes the runner has already passed.
export type CoverageMap = Record<string, number[]>;

export function prepareLiveSegments(
  segments: RoadSegment[],
  project: (c: Coordinate) => XY,
  toleranceM = MATCH_TOLERANCE_M,
): LiveSegment[] {
  const out: LiveSegment[] = [];
  for (const seg of segments) {
    if (seg.coordinates.length < 2) continue;
    const line = seg.coordinates.map(project);
    const samples = sampleLine(line);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of samples) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    out.push({
      id: seg.id, samples,
      directional: lineLength(line) >= SHORT_SEGMENT_M,
      minX: minX - toleranceM, maxX: maxX + toleranceM, minY: minY - toleranceM, maxY: maxY + toleranceM,
    });
  }
  return out;
}

// Records the ground covered by the newest GPS fix (and the line from the previous fix, when
// the two are close enough to be one continuous stretch). Mutates `coverage` and `painted`;
// returns the ids of streets that crossed the threshold with this fix.
export function applyFix(
  live: LiveSegment[],
  coverage: CoverageMap,
  painted: Set<string>,
  fix: XY,
  previous: XY | null,
  toleranceM = MATCH_TOLERANCE_M,
): string[] {
  const from = previous && distXY(previous, fix) <= MAX_TRACE_GAP_M ? previous : fix;
  const stepLen = distXY(from, fix);
  const moving = stepLen >= MIN_STEP_M;
  const ux = moving ? (fix.x - from.x) / stepLen : 0;
  const uy = moving ? (fix.y - from.y) / stepLen : 0;
  const loX = Math.min(from.x, fix.x), hiX = Math.max(from.x, fix.x);
  const loY = Math.min(from.y, fix.y), hiY = Math.max(from.y, fix.y);

  const newlyPainted: string[] = [];
  for (const seg of live) {
    if (painted.has(seg.id)) continue;
    if (seg.directional && !moving) continue; // standing still says nothing about direction
    if (hiX < seg.minX || loX > seg.maxX || hiY < seg.minY || loY > seg.maxY) continue;

    let hits = coverage[seg.id];
    for (let i = 0; i < seg.samples.length; i++) {
      if (hits && hits.includes(i)) continue;
      const sample = seg.samples[i];
      if (distPointToSegment(sample, from, fix) > toleranceM) continue;
      if (seg.directional && !isAligned(sample, ux, uy)) continue;
      if (!hits) hits = coverage[seg.id] = [];
      hits.push(i);
    }
    if (hits && hits.length >= samplesNeeded(seg.samples.length)) {
      painted.add(seg.id);
      delete coverage[seg.id];
      newlyPainted.push(seg.id);
    }
  }
  return newlyPainted;
}
