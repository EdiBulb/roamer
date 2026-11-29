import { defaultRunName } from '../../src/utils/format';
import { buildNearbyNameUrl } from '../../src/services/placeSearch';

// Small things a user notices: run names, and the name offered for a new area.

describe('default run names', () => {
  const at = (hour: number) => new Date(2026, 10, 28, hour, 30); // a Saturday

  it('names the run after the day and the time of day', () => {
    expect(defaultRunName(at(7))).toBe('Saturday Morning Run');
    expect(defaultRunName(at(14))).toBe('Saturday Afternoon Run');
    expect(defaultRunName(at(19))).toBe('Saturday Evening Run');
  });

  it('calls a run late at night or before dawn a night run', () => {
    expect(defaultRunName(at(22))).toBe('Saturday Night Run');
    expect(defaultRunName(at(3))).toBe('Saturday Night Run');
  });

  it('does not repeat a name already used that day', () => {
    expect(defaultRunName(at(19), ['Saturday Evening Run'])).toBe('Saturday Evening Run 2');
    expect(defaultRunName(at(19), ['Saturday Evening Run', 'Saturday Evening Run 2'])).toBe('Saturday Evening Run 3');
    expect(defaultRunName(at(19), ['Saturday Morning Run'])).toBe('Saturday Evening Run');
  });
});

describe('the name offered for a new area', () => {
  it('asks for the neighbourhood, suburb or town at the middle of the area', () => {
    const url = buildNearbyNameUrl({ latitude: -36.8485, longitude: 174.7633 }, 'pk.test');
    expect(url).toContain('/search/geocode/v6/reverse?');
    expect(url).toContain('longitude=174.76330');
    expect(url).toContain('latitude=-36.84850');
    expect(url).toContain('types=neighborhood,locality,place');
    expect(url).toContain('limit=1');
  });
});
