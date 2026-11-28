import { Area, CoverageMap } from '../types';
import { isComplete, mergeHits, paintedLengthM, streetsOfArea } from '../services/matching';

export const CONQUER_THRESHOLD = 0.8;

type AreaLike = Pick<Area, 'segments' | 'coloredSegmentIds' | 'center' | 'coverage'>;

export interface AreaProgress {
  totalM: number;    // length of all the streets in the area
  paintedM: number;  // length painted so far (complete streets in full, partly-run streets in part)
  fraction: number;  // paintedM / totalM, 0–1
}

// How much of an area is painted, by length of street — a 400 m road counts for more than a
// 10 m connector. `extra` is coverage that has not been saved to the area yet (the run in
// progress, or the run on the summary screen).
export function areaProgress(area: AreaLike, extra?: CoverageMap): AreaProgress {
  const streets = streetsOfArea(area);
  const totalM = streets.totalLengthM;
  if (totalM === 0) return { totalM: 0, paintedM: 0, fraction: 0 };

  const done = new Set(area.coloredSegmentIds);
  let paintedM = 0;
  for (const street of streets.list) {
    if (done.has(street.id)) {
      paintedM += street.lengthM;
      continue;
    }
    const saved = area.coverage?.[street.id];
    const hits = extra?.[street.id] ? mergeHits(saved, extra[street.id]) : saved;
    paintedM += paintedLengthM(street, hits);
  }
  return { totalM, paintedM, fraction: Math.min(1, paintedM / totalM) };
}

// Whole percent, rounded down — so "80%" on screen always means the 80% mark was reached.
export function areaPercent(area: AreaLike, extra?: CoverageMap): number {
  return Math.floor(areaProgress(area, extra).fraction * 100 + 1e-9);
}

// "0.7%" while under 10% (a first run in a big area should not read as 0%), whole numbers above.
export function formatPercent(fraction: number): string {
  const pct = fraction * 100;
  if (pct > 0 && pct < 10) return `${(Math.floor(pct * 10 + 1e-9) / 10).toFixed(1)}%`;
  return `${Math.floor(pct + 1e-9)}%`;
}

export function isConquered(area: AreaLike, extra?: CoverageMap): boolean {
  const progress = areaProgress(area, extra);
  return progress.totalM > 0 && progress.fraction >= CONQUER_THRESHOLD;
}

export interface PaintPlan {
  coloredSegmentIds: string[];  // every complete street after the run
  coverage: CoverageMap;        // what is left partly run after the run
  newlyCompleted: string[];     // streets this run completed
  paintedM: number;             // metres of street this run added
  before: AreaProgress;
  after: AreaProgress;
}

// What an area looks like once a run's coverage is added to it. Nothing is saved here — the
// summary screen uses this to show the result before the user decides to keep the run.
export function planRunPaint(area: AreaLike, runCoverage: CoverageMap): PaintPlan {
  const streets = streetsOfArea(area);
  const done = new Set(area.coloredSegmentIds);
  const coverage: CoverageMap = {};
  if (area.coverage) for (const id of Object.keys(area.coverage)) if (!done.has(id)) coverage[id] = [...area.coverage[id]];
  const newlyCompleted: string[] = [];

  for (const id of Object.keys(runCoverage)) {
    if (done.has(id)) continue;
    const street = streets.byId.get(id);
    if (!street) continue;
    const merged = mergeHits(coverage[id], runCoverage[id]);
    if (isComplete(street, merged)) {
      done.add(id);
      newlyCompleted.push(id);
      delete coverage[id];
    } else {
      coverage[id] = merged;
    }
  }

  const before = areaProgress(area);
  const coloredSegmentIds = [...done];
  const after = areaProgress({ ...area, coloredSegmentIds, coverage });
  return { coloredSegmentIds, coverage, newlyCompleted, paintedM: Math.max(0, after.paintedM - before.paintedM), before, after };
}

// "2026-11-29" in the phone's own time zone (not UTC), so a late-evening run counts for that day.
export function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

// Consecutive days with a run, ending today — or yesterday, so the streak is not shown as
// broken before the runner has had a chance to run today.
export function currentStreak(runDates: Date[], today: Date = new Date()): number {
  const days = new Set(runDates.map(localDateKey));
  const cursor = new Date(today);
  cursor.setHours(0, 0, 0, 0);
  if (!days.has(localDateKey(cursor))) {
    cursor.setDate(cursor.getDate() - 1);
    if (!days.has(localDateKey(cursor))) return 0;
  }
  let streak = 0;
  while (days.has(localDateKey(cursor))) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

// Monday of the week a date falls in, at midnight local time (weeks run Monday–Sunday, as on
// the Trail calendar).
function startOfWeek(date: Date): Date {
  const monday = new Date(date);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return monday;
}

// Consecutive weeks with at least one run, ending this week — or last week, so the streak is
// not shown as broken before the runner has had a chance to run this week. Most runners do
// not run every day, so this is the streak that reflects a kept-up habit.
export function weeklyStreak(runDates: Date[], today: Date = new Date()): number {
  const weeks = new Set(runDates.map((d) => localDateKey(startOfWeek(d))));
  const cursor = startOfWeek(today);
  if (!weeks.has(localDateKey(cursor))) {
    cursor.setDate(cursor.getDate() - 7);
    if (!weeks.has(localDateKey(cursor))) return 0;
  }
  let streak = 0;
  while (weeks.has(localDateKey(cursor))) {
    streak++;
    cursor.setDate(cursor.getDate() - 7);
  }
  return streak;
}
