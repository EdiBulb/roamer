import { at } from '../helpers/geoTestUtils';

// Fetching an area's streets: the cached copy is used when there is one, except when the
// caller asks for fresh data ("Update street data").

type Overpass = typeof import('../../src/services/overpassApi');
type FsMock = typeof import('../helpers/fakeFileSystem');

let overpass: Overpass;
const realFetch = global.fetch;

const SQUARE = [at(-10, -10), at(210, -10), at(210, 110), at(-10, 110)];

// One street as the map server describes it.
const way = (id: number, name: string, y: number) => ({
  type: 'way',
  id,
  tags: { highway: 'residential', name },
  geometry: [at(0, y), at(200, y)].map((c) => ({ lat: c.latitude, lon: c.longitude })),
});

let serverWays: ReturnType<typeof way>[];
let fetchMock: jest.Mock;

beforeEach(() => {
  jest.resetModules();
  const fs: FsMock = require('expo-file-system');
  fs.__reset();
  overpass = require('../../src/services/overpassApi');
  serverWays = [way(1, 'South Street', 0)];
  fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({ elements: serverWays }) }));
  global.fetch = fetchMock as any;
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  global.fetch = realFetch;
  jest.restoreAllMocks();
});

it('uses the cached streets the second time the same outline is asked for', async () => {
  expect((await overpass.fetchSegmentsInPolygon(SQUARE)).map((s) => s.name)).toEqual(['South Street']);
  const requestsForFirstFetch = fetchMock.mock.calls.length;
  expect(requestsForFirstFetch).toBeGreaterThan(0);

  // The map has gained a street since, but the cached copy is recent enough to be used.
  serverWays = [way(1, 'South Street', 0), way(2, 'North Street', 100)];
  expect((await overpass.fetchSegmentsInPolygon(SQUARE)).map((s) => s.name)).toEqual(['South Street']);
  expect(fetchMock.mock.calls.length).toBe(requestsForFirstFetch);
});

it('asks the servers again when fresh data is wanted, and sees what has changed', async () => {
  await overpass.fetchSegmentsInPolygon(SQUARE);
  const requestsForFirstFetch = fetchMock.mock.calls.length;

  serverWays = [way(1, 'South Street', 0), way(2, 'North Street', 100)];
  const fresh = await overpass.fetchSegmentsInPolygon(SQUARE, { fresh: true });

  expect(fresh.map((s) => s.name)).toEqual(['South Street', 'North Street']);
  expect(fetchMock.mock.calls.length).toBeGreaterThan(requestsForFirstFetch);
});

it('keeps the fresh answer as the new cached copy', async () => {
  await overpass.fetchSegmentsInPolygon(SQUARE);
  serverWays = [way(1, 'South Street', 0), way(2, 'North Street', 100)];
  await overpass.fetchSegmentsInPolygon(SQUARE, { fresh: true });
  const requestsSoFar = fetchMock.mock.calls.length;

  // An ordinary fetch afterwards (e.g. drawing a new area over the same place) gets the new data.
  expect((await overpass.fetchSegmentsInPolygon(SQUARE)).map((s) => s.name)).toEqual(['South Street', 'North Street']);
  expect(fetchMock.mock.calls.length).toBe(requestsSoFar);
});
