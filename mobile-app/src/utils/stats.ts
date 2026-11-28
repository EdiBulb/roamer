import { Area } from '../types';

export const CONQUER_THRESHOLD = 0.8;

// Share of an area's streets that are painted, as a whole percent (0–100).
export function areaPercent(area: Pick<Area, 'segments' | 'coloredSegmentIds'>, extraIds: Iterable<string> = []): number {
  if (area.segments.length === 0) return 0;
  const painted = new Set(area.coloredSegmentIds);
  for (const id of extraIds) painted.add(id);
  return Math.round((painted.size / area.segments.length) * 100);
}

export function isConquered(area: Pick<Area, 'segments' | 'coloredSegmentIds'>, extraIds: Iterable<string> = []): boolean {
  if (area.segments.length === 0) return false;
  const painted = new Set(area.coloredSegmentIds);
  for (const id of extraIds) painted.add(id);
  return painted.size >= area.segments.length * CONQUER_THRESHOLD;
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
