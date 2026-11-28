import {
  distanceUnit, distanceUnitLong, formatDistance, formatDuration, formatPace, formatTotalTime, paceUnit,
} from '../../src/utils/format';

describe('formatDuration', () => {
  it.each([
    [0, '00:00'],
    [59, '00:59'],
    [60, '01:00'],
    [170, '02:50'],
    [3599, '59:59'],
    [3600, '1:00:00'],
    [3729, '1:02:09'],
    [36000, '10:00:00'],
  ])('%d s → %s', (seconds, expected) => {
    expect(formatDuration(seconds)).toBe(expected);
  });

  it('never shows fractions or negative time', () => {
    expect(formatDuration(61.9)).toBe('01:01');
    expect(formatDuration(-5)).toBe('00:00');
  });
});

describe('formatTotalTime', () => {
  it('rounds to the nearest minute instead of always down', () => {
    expect(formatTotalTime(170)).toBe('3m');   // 2 min 50 s used to show as "2m"
    expect(formatTotalTime(20)).toBe('0m');
  });

  it('adds hours past sixty minutes', () => {
    expect(formatTotalTime(3600 + 12 * 60)).toBe('1h 12m');
  });
});

describe('formatDistance', () => {
  it('shows kilometres to two places by default', () => {
    expect(formatDistance(1.164, 'km')).toBe('1.16');
  });

  it('converts to miles', () => {
    expect(formatDistance(1.609344, 'miles')).toBe('1.00');
    expect(formatDistance(10, 'miles', 1)).toBe('6.2');
  });
});

describe('formatPace', () => {
  it('is minutes and seconds per kilometre', () => {
    expect(formatPace(5, 25 * 60, 'km')).toBe('05:00');
  });

  it('is slower per mile than per kilometre for the same run', () => {
    expect(formatPace(5, 25 * 60, 'miles')).toBe('08:02');
  });

  it('shows dashes until there is enough distance to be meaningful', () => {
    expect(formatPace(0, 30, 'km')).toBe('--:--');
    expect(formatPace(0.005, 30, 'km')).toBe('--:--');
  });
});

describe('unit labels', () => {
  it('uses the same unit everywhere', () => {
    expect(distanceUnit('km')).toBe('km');
    expect(distanceUnit('miles')).toBe('mi');
    expect(distanceUnitLong('miles')).toBe('miles');
    expect(paceUnit('km')).toBe('min/km');
    expect(paceUnit('miles')).toBe('min/mi');
  });
});
