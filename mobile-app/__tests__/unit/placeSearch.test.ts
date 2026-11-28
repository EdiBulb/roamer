import { MIN_QUERY_LENGTH, buildPlaceSearchUrl, parsePlaces, searchPlaces } from '../../src/services/placeSearch';

// The place search in "Create area": the request it sends and how it reads the answer.

const auckland = { latitude: -36.8485, longitude: 174.7633 };

// Shaped like a Mapbox Geocoding v6 answer.
const answer = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 'place.1',
      geometry: { type: 'Point', coordinates: [174.7645, -36.8772] },
      properties: {
        name: 'Mount Eden',
        place_formatted: 'Auckland, New Zealand',
        bbox: [174.74, -36.895, 174.78, -36.865],
      },
    },
    {
      type: 'Feature',
      id: 'address.2',
      geometry: { type: 'Point', coordinates: [174.766, -36.847] },
      properties: { name: '12 High Street', name_preferred: '12 High St', place_formatted: 'Auckland 1010, New Zealand' },
    },
  ],
};

describe('the request', () => {
  it('asks for a few suggestions near where the map is', () => {
    const url = buildPlaceSearchUrl('  mount eden ', auckland, 'pk.test');
    expect(url).toContain('https://api.mapbox.com/search/geocode/v6/forward?');
    expect(url).toContain('q=mount%20eden');
    expect(url).toContain('proximity=174.76330,-36.84850');
    expect(url).toContain('limit=5');
    expect(url).toContain('access_token=pk.test');
  });

  it('escapes whatever the user types', () => {
    expect(buildPlaceSearchUrl('K Road & Queen/St?', null, 't')).toContain('q=K%20Road%20%26%20Queen%2FSt%3F');
  });

  it('leaves the location out when there is none', () => {
    expect(buildPlaceSearchUrl('paris', null, 't')).not.toContain('proximity');
  });
});

describe('reading the answer', () => {
  it('lists each place with its name, where it is, and its position', () => {
    const places = parsePlaces(answer);
    expect(places).toHaveLength(2);
    expect(places[0]).toMatchObject({
      id: 'place.1',
      name: 'Mount Eden',
      detail: 'Auckland, New Zealand',
      coordinate: { latitude: -36.8772, longitude: 174.7645 },
    });
  });

  it('keeps the extent of a suburb or town, so the map can show all of it', () => {
    const [suburb, address] = parsePlaces(answer);
    expect(suburb.bounds).toEqual({
      southWest: { latitude: -36.895, longitude: 174.74 },
      northEast: { latitude: -36.865, longitude: 174.78 },
    });
    expect(address.bounds).toBeUndefined();
  });

  it('prefers the short form of a name when the service gives one', () => {
    expect(parsePlaces(answer)[1].name).toBe('12 High St');
  });

  it('skips entries without a position or a name', () => {
    const places = parsePlaces({
      features: [
        { id: 'a', geometry: { coordinates: [174.7, -36.8] }, properties: {} },
        { id: 'b', geometry: {}, properties: { name: 'Nowhere' } },
        { id: 'c', geometry: { coordinates: ['x', 'y'] }, properties: { name: 'Bad numbers' } },
        { id: 'd', geometry: { coordinates: [174.7, -36.8] }, properties: { name: 'Fine' } },
      ],
    });
    expect(places.map((p) => p.name)).toEqual(['Fine']);
    expect(places[0].detail).toBe('');
  });

  it('never shows more than five', () => {
    const many = { features: Array.from({ length: 9 }, (_, i) => ({ id: `p${i}`, geometry: { coordinates: [174.7, -36.8] }, properties: { name: `Place ${i}` } })) };
    expect(parsePlaces(many)).toHaveLength(5);
  });

  it('treats an answer it does not understand as "no places" instead of failing', () => {
    expect(parsePlaces(null)).toEqual([]);
    expect(parsePlaces({})).toEqual([]);
    expect(parsePlaces({ features: 'oops' })).toEqual([]);
    expect(parsePlaces({ message: 'Not Authorized - Invalid Token' })).toEqual([]);
  });
});

describe('searching', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });

  it('does not send a request for one or two letters', async () => {
    global.fetch = jest.fn() as any;
    expect(MIN_QUERY_LENGTH).toBe(3);
    expect(await searchPlaces('mo', auckland)).toEqual([]);
    expect(await searchPlaces('   ', auckland)).toEqual([]);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('returns the places the service found', async () => {
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => answer })) as any;
    const places = await searchPlaces('mount eden', auckland);
    expect(places.map((p) => p.name)).toEqual(['Mount Eden', '12 High St']);
    expect((global.fetch as jest.Mock).mock.calls[0][0]).toContain('q=mount%20eden');
  });

  it('fails (for the screen to mention quietly) when the service refuses or cannot be reached', async () => {
    global.fetch = jest.fn(async () => ({ ok: false, status: 401, json: async () => ({}) })) as any;
    await expect(searchPlaces('mount eden', auckland)).rejects.toThrow('HTTP 401');
    global.fetch = jest.fn(async () => { throw new Error('Network request failed'); }) as any;
    await expect(searchPlaces('mount eden', auckland)).rejects.toThrow('Network request failed');
  });
});
