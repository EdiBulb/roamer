import { areaPercent, areaProgress, currentStreak, formatPercent, isConquered, localDateKey, planRunPaint } from '../../src/utils/stats';
import { BADGES, badgeDescription, getEarnedBadges, getNewlyEarnedBadges, getNextBadge, totalPaintedKm } from '../../src/services/badges';
import { coverTrace, streetsOfArea } from '../../src/services/matching';
import { Area } from '../../src/types';
import { at, run, street } from '../helpers/geoTestUtils';

// An area with one 400 m road and six 100 m side streets: 1,000 m of street in all.
function makeArea(extra: Partial<Area> = {}): Area {
  return {
    id: 'a',
    name: 'Test',
    center: at(200, 50),
    radiusKm: 0.3,
    polygon: [at(-50, -50), at(450, -50), at(450, 150), at(-50, 150)],
    segments: [
      street('road', [0, 0], [400, 0]),
      ...[0, 1, 2, 3, 4, 5].map((i) => street(`side${i}`, [i * 80, 0], [i * 80, 100])),
    ],
    coloredSegmentIds: [],
    createdAt: '2026-11-01T00:00:00.000Z',
    ...extra,
  };
}

describe('area progress', () => {
  it('is 0% for an area with no streets (and never divides by zero)', () => {
    const empty = makeArea({ segments: [] });
    expect(areaProgress(empty)).toEqual({ totalM: 0, paintedM: 0, fraction: 0 });
    expect(areaPercent(empty)).toBe(0);
    expect(isConquered(empty)).toBe(false);
  });

  it('measures by length of street, not by the number of streets', () => {
    // The one long road is 40% of the area's street length, though it is 1 of 7 streets.
    const area = makeArea({ coloredSegmentIds: ['road'] });
    expect(areaProgress(area).totalM).toBeCloseTo(1000, 0);
    expect(areaProgress(area).paintedM).toBeCloseTo(400, 0);
    expect(areaPercent(area)).toBe(40);
  });

  it('counts the run part of a street that is not complete yet', () => {
    // 100 m of the 400 m road: 11 of its 41 samples.
    const area = makeArea({ coverage: { road: Array.from({ length: 11 }, (_, i) => i) } });
    expect(areaProgress(area).paintedM).toBeCloseTo(400 * 11 / 41, 0);
    expect(areaPercent(area)).toBe(10);
  });

  it('adds coverage that is not saved yet, without counting anything twice', () => {
    const area = makeArea({ coverage: { road: [0, 1, 2, 3, 4, 5] } });
    const alone = areaProgress(area).paintedM;
    const withSame = areaProgress(area, { road: [3, 4, 5] }).paintedM;
    const withMore = areaProgress(area, { road: [6, 7, 8] }).paintedM;
    expect(withSame).toBeCloseTo(alone, 5);
    expect(withMore).toBeGreaterThan(alone);
  });

  it('rounds the percentage down, so "80%" on screen means conquered', () => {
    // About 773 m of 1,000 m painted: four complete streets and 8 of 11 samples of a fifth.
    const area = makeArea({ coloredSegmentIds: ['road', 'side0', 'side1', 'side2'], coverage: { side3: [0, 1, 2, 3, 4, 5, 6, 7] } });
    expect(areaProgress(area).fraction).toBeGreaterThan(0.76);
    expect(areaProgress(area).fraction).toBeLessThan(0.8);
    expect(areaPercent(area)).toBeLessThan(80);
    expect(isConquered(area)).toBe(false);
  });

  it('is conquered at 80% of the street length', () => {
    expect(isConquered(makeArea({ coloredSegmentIds: ['road', 'side0', 'side1', 'side2', 'side3'] }))).toBe(true);
  });

  it('shows one decimal under 10%, so a first run in a big area is not "0%"', () => {
    expect(formatPercent(0)).toBe('0%');
    expect(formatPercent(0.0074)).toBe('0.7%');
    expect(formatPercent(0.0999)).toBe('9.9%');
    expect(formatPercent(0.1)).toBe('10%');
    expect(formatPercent(0.799)).toBe('79%');
    expect(formatPercent(1)).toBe('100%');
  });
});

describe('what a run adds to an area', () => {
  const cover = (area: Area, corners: [number, number][]) => coverTrace(streetsOfArea(area), run(corners));

  it('paints the part of a street that was run and leaves it "partly run"', () => {
    const area = makeArea();
    const plan = planRunPaint(area, cover(area, [[0, 0], [150, 0]]));
    expect(plan.newlyCompleted).toEqual([]);
    expect(plan.coverage.road.length).toBeGreaterThan(14);
    expect(plan.paintedM).toBeGreaterThan(140);
    expect(plan.paintedM).toBeLessThan(190);
    expect(plan.before.fraction).toBe(0);
    expect(plan.after.fraction).toBeCloseTo(plan.paintedM / 1000, 3);
  });

  it('completes a street once enough of it is run, and stops tracking it as partial', () => {
    const area = makeArea();
    const plan = planRunPaint(area, cover(area, [[0, 0], [400, 0]]));
    expect(plan.newlyCompleted).toEqual(['road']);
    expect(plan.coloredSegmentIds).toEqual(['road']);
    expect(plan.coverage.road).toBeUndefined();
    expect(plan.paintedM).toBeGreaterThanOrEqual(400);
  });

  it('completes a street across two runs', () => {
    let area = makeArea();
    const first = planRunPaint(area, cover(area, [[0, 0], [190, 0]]));
    expect(first.newlyCompleted).toEqual([]);
    area = makeArea({ coloredSegmentIds: first.coloredSegmentIds, coverage: first.coverage });
    const second = planRunPaint(area, cover(area, [[400, 0], [210, 0]]));
    expect(second.newlyCompleted).toEqual(['road']);
  });

  it('adds nothing for re-running a street that is already complete', () => {
    const area = makeArea({ coloredSegmentIds: ['road'] });
    const plan = planRunPaint(area, cover(area, [[0, 0], [400, 0]]));
    expect(plan.newlyCompleted).toEqual([]);
    expect(plan.paintedM).toBeLessThan(45); // only the first metres of the side streets it passes
  });

  it('does not change the area it was given', () => {
    const area = makeArea({ coverage: { road: [0, 1] } });
    planRunPaint(area, { road: [2, 3, 4] });
    expect(area.coverage).toEqual({ road: [0, 1] });
    expect(area.coloredSegmentIds).toEqual([]);
  });

  it('ignores coverage for streets the area does not have', () => {
    const plan = planRunPaint(makeArea(), { gone: [0, 1, 2] });
    expect(plan.paintedM).toBe(0);
    expect(plan.coverage).toEqual({});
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
    const thresholds = BADGES.map((b) => b.requiredKm);
    expect(thresholds).toEqual([...thresholds].sort((a, b) => a - b));
  });

  it('are earned by kilometres of street painted, at their threshold', () => {
    expect(getEarnedBadges(0)).toHaveLength(0);
    expect(getEarnedBadges(0.99)).toHaveLength(0);
    expect(getEarnedBadges(1).map((b) => b.id)).toEqual(['first_step']);
    expect(getEarnedBadges(75).map((b) => b.id)).toContain('city_roamer');
  });

  it('are not handed out by a couple of short runs', () => {
    // Two 3 km runs on new streets: one badge, not four of the six.
    expect(getEarnedBadges(totalPaintedKm([{ paintedM: 3000 }, { paintedM: 3000 }]))).toHaveLength(1);
  });

  it('add up the painted length of the saved runs, counting older runs without one as 0', () => {
    expect(totalPaintedKm([])).toBe(0);
    expect(totalPaintedKm([{ paintedM: 626 }, {}, { paintedM: 374 }])).toBe(1);
  });

  it('reports only the badges a run newly unlocked', () => {
    expect(getNewlyEarnedBadges(0, 31).map((b) => b.id)).toEqual(['first_step', 'trailblazer', 'wayfinder']);
    expect(getNewlyEarnedBadges(31, 80).map((b) => b.id)).toEqual(['city_roamer']);
    expect(getNewlyEarnedBadges(80, 90)).toEqual([]);
  });

  it('knows the next badge to aim for', () => {
    expect(getNextBadge(80)?.id).toBe('urban_nomad');
    expect(getNextBadge(5000)).toBeNull();
  });

  it('describes its goal in the units the app is set to', () => {
    expect(badgeDescription(BADGES[0], 'km')).toBe('Painted your first 1 km of street');
    expect(badgeDescription(BADGES[1], 'km')).toBe('Painted 10 km of street in total');
    expect(badgeDescription(BADGES[1], 'miles')).toBe('Painted 6.2 mi of street in total');
  });

  it('do not reuse the names of the area levels', () => {
    const levelNames = ['Wanderer', 'Scout', 'Explorer', 'Pathfinder', 'Cartographer', 'Master Explorer'];
    for (const badge of BADGES) for (const level of levelNames) expect(badge.name).not.toContain(level);
  });
});
