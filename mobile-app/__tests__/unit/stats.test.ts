import { areaPercent, currentStreak, isConquered, localDateKey } from '../../src/utils/stats';
import { BADGES, getEarnedBadges, getNewlyEarnedBadges, getNextBadge } from '../../src/services/badges';
import { RoadSegment } from '../../src/types';

const streets = (n: number): RoadSegment[] => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, coordinates: [] }));
const ids = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`);

describe('area progress', () => {
  it('is 0% for an area with no streets (and never divides by zero)', () => {
    expect(areaPercent({ segments: [], coloredSegmentIds: [] })).toBe(0);
    expect(isConquered({ segments: [], coloredSegmentIds: [] })).toBe(false);
  });

  it('counts painted streets as a share of all streets', () => {
    expect(areaPercent({ segments: streets(200), coloredSegmentIds: ids(59) })).toBe(30);
  });

  it('does not count a street twice when this run re-painted it', () => {
    const area = { segments: streets(10), coloredSegmentIds: ids(4) };
    expect(areaPercent(area, ['s0', 's1', 's4'])).toBe(50);
  });

  it('is conquered at exactly 80%, not before', () => {
    expect(isConquered({ segments: streets(10), coloredSegmentIds: ids(7) })).toBe(false);
    expect(isConquered({ segments: streets(10), coloredSegmentIds: ids(8) })).toBe(true);
  });

  it('can be conquered by the streets of the run being saved', () => {
    expect(isConquered({ segments: streets(10), coloredSegmentIds: ids(6) }, ['s6', 's7'])).toBe(true);
  });
});

describe('currentStreak', () => {
  const day = (iso: string) => new Date(`${iso}T08:00:00`);
  const today = new Date('2026-11-29T21:00:00');

  it('is 0 with no runs', () => {
    expect(currentStreak([], today)).toBe(0);
  });

  it('counts consecutive days ending today', () => {
    expect(currentStreak([day('2026-11-27'), day('2026-11-28'), day('2026-11-29')], today)).toBe(3);
  });

  it('still counts when today has no run yet but yesterday does', () => {
    expect(currentStreak([day('2026-11-27'), day('2026-11-28')], today)).toBe(2);
  });

  it('is broken by a missed day', () => {
    expect(currentStreak([day('2026-11-25'), day('2026-11-26')], today)).toBe(0);
    expect(currentStreak([day('2026-11-25'), day('2026-11-26'), day('2026-11-28'), day('2026-11-29')], today)).toBe(2);
  });

  it('counts two runs on the same day once', () => {
    expect(currentStreak([day('2026-11-29'), new Date('2026-11-29T18:00:00')], today)).toBe(1);
  });

  it('carries across a month boundary', () => {
    const dec2 = new Date('2026-12-02T07:00:00');
    expect(currentStreak([day('2026-11-30'), day('2026-12-01'), day('2026-12-02')], dec2)).toBe(3);
  });

  it('uses the phone’s local day, so a run just before midnight counts for that day', () => {
    expect(localDateKey(new Date(2026, 10, 29, 23, 59))).toBe('2026-11-29');
    expect(localDateKey(new Date(2026, 0, 5, 0, 1))).toBe('2026-01-05');
  });
});

describe('badges', () => {
  it('are listed from easiest to hardest', () => {
    const thresholds = BADGES.map((b) => b.requiredStreets);
    expect(thresholds).toEqual([...thresholds].sort((a, b) => a - b));
  });

  it('are earned at their threshold', () => {
    expect(getEarnedBadges(0)).toHaveLength(0);
    expect(getEarnedBadges(1).map((b) => b.id)).toEqual(['first_step']);
    expect(getEarnedBadges(100).map((b) => b.id)).toContain('city_roamer');
  });

  it('reports only the badges a run newly unlocked', () => {
    expect(getNewlyEarnedBadges(0, 59).map((b) => b.id)).toEqual(['first_step', 'explorer', 'wanderer']);
    expect(getNewlyEarnedBadges(59, 105).map((b) => b.id)).toEqual(['city_roamer']);
    expect(getNewlyEarnedBadges(105, 110)).toEqual([]);
  });

  it('knows the next badge to aim for', () => {
    expect(getNextBadge(105)?.id).toBe('urban_nomad');
    expect(getNextBadge(5000)).toBeNull();
  });
});
