import { weeklyStreak } from '../../src/utils/stats';

// Local-time dates, like the ones the app builds from a run's saved timestamp.
const day = (iso: string, hour = 18) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d, hour);
};

// 2026-11-30 is a Monday; 2026-12-06 is the Sunday that ends that week.
describe('weekly streak', () => {
  it('is 0 with no runs', () => {
    expect(weeklyStreak([], day('2026-12-02'))).toBe(0);
  });

  it('counts weeks in a row that have at least one run', () => {
    const runs = [day('2026-11-18'), day('2026-11-24'), day('2026-12-01')];
    expect(weeklyStreak(runs, day('2026-12-02'))).toBe(3);
  });

  it('counts a week once however many runs it has', () => {
    const runs = [day('2026-11-30'), day('2026-12-01'), day('2026-12-02')];
    expect(weeklyStreak(runs, day('2026-12-02'))).toBe(1);
  });

  it('is kept while this week has no run yet, as long as last week had one', () => {
    const runs = [day('2026-11-19'), day('2026-11-28')];
    expect(weeklyStreak(runs, day('2026-12-01'))).toBe(2);
  });

  it('is lost after a whole week without a run', () => {
    const runs = [day('2026-11-10'), day('2026-11-17')];
    expect(weeklyStreak(runs, day('2026-12-01'))).toBe(0);
  });

  it('stops at the first empty week going back', () => {
    const runs = [day('2026-11-03'), day('2026-11-24'), day('2026-12-01')];
    expect(weeklyStreak(runs, day('2026-12-03'))).toBe(2);
  });

  it('treats Monday as the first day of the week and Sunday as the last', () => {
    // Sunday 29 Nov and Monday 30 Nov are in different weeks.
    expect(weeklyStreak([day('2026-11-29'), day('2026-11-30')], day('2026-11-30'))).toBe(2);
    // Monday 30 Nov and Sunday 6 Dec are in the same week.
    expect(weeklyStreak([day('2026-11-30'), day('2026-12-06')], day('2026-12-06'))).toBe(1);
  });

  it('uses the local day for a run just after midnight on Monday', () => {
    expect(weeklyStreak([day('2026-11-29', 23), day('2026-11-30', 0)], day('2026-11-30', 1))).toBe(2);
  });

  it('works across a year boundary', () => {
    const runs = [day('2026-12-23'), day('2026-12-30'), day('2027-01-05')];
    expect(weeklyStreak(runs, day('2027-01-06'))).toBe(3);
  });
});
