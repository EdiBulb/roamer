import { Coordinate, RoadSegment } from '../types';
import { clipLineToPolygon, isPointInPolygon, polylineLengthM } from '../utils/geo';
import { dataDir, readJsonFile, writeJsonFile } from './fileStore';

export { isPointInPolygon } from '../utils/geo';
export { matchTraceToSegments } from './matching';

// ── Segment cache ─────────────────────────────────────────────────────────────
// Kept as files in the OS cache directory (not AsyncStorage) — street data for one
// bounding box can be several hundred KB.
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const cacheDir = () => dataDir('segments', 'cache');
// v3: the cached streets are already filtered by isRunnableWay.
const cacheFile = (key: string) => `segs_v4_${key}.json`;

export interface BBox { south: number; west: number; north: number; east: number }

interface CachedStreets { bbox: BBox; segments: RoadSegment[]; fetchedAt: number }

export function bboxOf(polygon: Coordinate[]): BBox {
  const lats = polygon.map((c) => c.latitude);
  const lngs = polygon.map((c) => c.longitude);
  return { south: Math.min(...lats), west: Math.min(...lngs), north: Math.max(...lats), east: Math.max(...lngs) };
}

// Rounded to 2 decimal places (~1 km grid) so re-drawing roughly the same area reuses the file.
export function bboxCacheKey(b: BBox): string {
  const r = (n: number) => Math.round(n * 100) / 100;
  return `${r(b.south)}_${r(b.west)}_${r(b.north)}_${r(b.east)}`;
}

export function bboxContains(outer: BBox, inner: BBox): boolean {
  return outer.south <= inner.south && outer.west <= inner.west && outer.north >= inner.north && outer.east >= inner.east;
}

// The cache key is rounded, so two different boxes can share it. The cached streets are only
// reused when they were fetched for a box that fully covers the one asked for — otherwise the
// new area would silently be missing the streets near its edges.
export function isCacheUsable(cached: CachedStreets | null, wanted: BBox, now: number): cached is CachedStreets {
  if (!cached || !cached.bbox) return false;
  if (now - cached.fetchedAt > CACHE_TTL_MS) return false;
  return bboxContains(cached.bbox, wanted);
}

async function readCache(key: string, wanted: BBox): Promise<RoadSegment[] | null> {
  try {
    const cached = await readJsonFile<CachedStreets>(cacheDir(), cacheFile(key));
    if (!isCacheUsable(cached, wanted, Date.now())) return null;
    console.log('[Overpass] cache hit:', key);
    return cached.segments;
  } catch { return null; }
}

async function writeCache(key: string, bbox: BBox, segments: RoadSegment[]): Promise<void> {
  try {
    writeJsonFile(cacheDir(), cacheFile(key), { bbox, segments, fetchedAt: Date.now() });
  } catch {}
}

// Free public servers. Any of them can be slow or down at a given moment (it is common for
// only one to answer), so all are asked at once and the first answer is used.
const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

// The main Overpass server turns away requests that do not say which app is asking (the
// phone's default "okhttp/…" is answered with HTTP 406), which used to leave area creation
// depending on a single mirror.
const REQUEST_HEADERS = { 'User-Agent': 'Roamer/1.0 (Android running app)', Accept: 'application/json' };

const ATTEMPTS = 3;
const PAUSE_BETWEEN_ATTEMPTS_MS = 2500;

// One round: every server is asked at once; resolves as soon as one answers, and only fails
// once all of them have failed or timed out.
function askAllServers(query: string, timeoutMs: number): Promise<any> {
  const ask = (url: string) => {
    let timer: ReturnType<typeof setTimeout>;
    return Promise.race([
      fetch(`${url}?data=${encodeURIComponent(query)}`, { method: 'GET', headers: REQUEST_HEADERS }).then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
        return res.json();
      }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Timeout from ${url}`)), timeoutMs); }),
    ]).finally(() => clearTimeout(timer)); // an answered request must not leave its timeout running
  };

  return new Promise((resolve, reject) => {
    const errors: string[] = [];
    for (const url of OVERPASS_ENDPOINTS) {
      ask(url).then(resolve, (e) => {
        errors.push(e?.message ?? String(e));
        if (errors.length === OVERPASS_ENDPOINTS.length) {
          reject(new Error(`All Overpass endpoints failed: ${errors.join(' | ')}`));
        }
      });
    }
  });
}

async function fetchOverpass(query: string, timeoutMs: number): Promise<any> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      return await askAllServers(query, timeoutMs);
    } catch (e) {
      lastError = e;
      console.warn(`[Overpass] attempt ${attempt} of ${ATTEMPTS} failed`, e);
      if (attempt < ATTEMPTS) await new Promise((res) => setTimeout(res, PAUSE_BETWEEN_ATTEMPTS_MS));
    }
  }
  throw lastError;
}

// ── Which OpenStreetMap ways count as streets to run ──────────────────────────

const RUNNABLE_HIGHWAY = [
  'residential', 'living_street', 'pedestrian', 'unclassified', 'tertiary', 'secondary', 'primary',
  'footway', 'path', 'cycleway', 'track',
];
// Pieces of pavement that belong to a road rather than being a route of their own. Each side
// of a street is usually mapped as its own sidewalk line; keeping them meant three parallel
// lines per street (and a 5 m line per crossing), most of which stayed unpainted after
// running the street.
const NOT_A_ROUTE_FOOTWAY = ['sidewalk', 'crossing', 'traffic_island', 'access_aisle', 'link'];
const NOT_A_LANE_SERVICE = ['driveway', 'parking_aisle', 'drive-through', 'emergency_access'];

export type OsmTags = Record<string, string | undefined>;

// A street is its centre line. Running on either footpath beside it is within the matching
// tolerance of that line, so the footpaths themselves are left out — along with everything a
// runner cannot get to or GPS cannot follow (private, indoor, underground).
export function isRunnableWay(tags: OsmTags = {}): boolean {
  const kind = tags.highway;
  if (!kind) return false;
  const named = !!tags.name;

  if (kind === 'service') {
    // Named lanes are real streets; unnamed service roads are driveways and car parks.
    if (!named || NOT_A_LANE_SERVICE.includes(tags.service ?? '')) return false;
  } else if (!RUNNABLE_HIGHWAY.includes(kind)) {
    return false;
  }

  if (NOT_A_ROUTE_FOOTWAY.includes(tags.footway ?? '')) return false;
  if (tags.area === 'yes') return false; // a square's outline, not a route
  if (tags.indoor && tags.indoor !== 'no') return false;
  if (tags.conveying && tags.conveying !== 'no') return false; // escalators, moving walkways
  if (tags.motorroad === 'yes') return false;

  const footpathLike = kind === 'footway' || kind === 'path';
  if (footpathLike && tags.level !== undefined) return false; // inside a building or station
  if (footpathLike && tags.tunnel === 'yes' && Number(tags.layer) < 0) return false; // underground passage

  const footAllowed = ['yes', 'designated', 'permissive'].includes(tags.foot ?? '');
  if (tags.foot === 'no' || tags.foot === 'private') return false;
  if ((tags.access === 'private' || tags.access === 'no') && !footAllowed) return false;
  return true;
}

const ONEWAY_VALUES = ['yes', 'true', '1', '-1', 'reverse'];

interface OverpassWay {
  type: string;
  id: number;
  tags?: OsmTags;
  geometry?: { lat: number; lon: number }[];
}

// Turns an Overpass response into streets, leaving out the ways that are not routes.
export function parseOverpassWays(elements: OverpassWay[] | undefined): RoadSegment[] {
  const streets: RoadSegment[] = [];
  for (const el of elements ?? []) {
    if (el.type !== 'way' || !el.geometry || el.geometry.length < 2) continue;
    if (!isRunnableWay(el.tags)) continue;
    const street: RoadSegment = {
      id: String(el.id),
      coordinates: el.geometry.map((pt) => ({ latitude: pt.lat, longitude: pt.lon })),
    };
    if (el.tags?.name) street.name = el.tags.name;
    if (Number(el.tags?.lanes) >= 4) street.wide = true;
    // Roundabouts are one-way too, but their two sides are not the two halves of one road.
    if (ONEWAY_VALUES.includes(el.tags?.oneway ?? '') && !el.tags?.junction) street.oneway = true;
    streets.push(street);
  }
  return streets;
}

export function buildStreetQuery(b: BBox): string {
  const box = `(${b.south},${b.west},${b.north},${b.east})`;
  // Sidewalks and crossings are the bulk of the data in a city centre; leaving them out on the
  // server roughly halves the download. isRunnableWay applies the full set of rules afterwards.
  return `
    [out:json][timeout:25];
    (
      way["highway"~"^(${RUNNABLE_HIGHWAY.join('|')})$"]["footway"!~"^(${NOT_A_ROUTE_FOOTWAY.join('|')})$"]${box};
      way["highway"="service"]["name"]${box};
    );
    out geom;
  `;
}

// Pieces of street shorter than this are not worth keeping: nobody can tell a 3 m stub at the
// edge of an area from the street next to it.
const MIN_PIECE_M = 5;

// Keeps the part of each street that lies inside the polygon, cutting exactly at its outline.
// A street that leaves the area and comes back becomes separate pieces ("id", "id:2", …).
export function clipSegmentsToPolygon(all: RoadSegment[], polygon: Coordinate[]): RoadSegment[] {
  const out: RoadSegment[] = [];
  for (const seg of all) {
    // Entirely inside is by far the common case, and needs no cutting.
    const inside = seg.coordinates.filter((c) => isPointInPolygon(c, polygon)).length;
    const pieces = inside === seg.coordinates.length && !crossesOutline(seg.coordinates, polygon)
      ? [seg.coordinates]
      : clipLineToPolygon(seg.coordinates, polygon);
    let n = 0;
    for (const coordinates of pieces) {
      if (polylineLengthM(coordinates) < MIN_PIECE_M) continue;
      n++;
      out.push({ ...seg, id: n === 1 ? seg.id : `${seg.id}:${n}`, coordinates });
    }
  }
  return out;
}

// True when a line whose points are all inside still dips outside between two of them
// (possible where the outline has a dent).
function crossesOutline(line: Coordinate[], polygon: Coordinate[]): boolean {
  for (let i = 0; i < line.length - 1; i++) {
    const mid = {
      latitude: (line[i].latitude + line[i + 1].latitude) / 2,
      longitude: (line[i].longitude + line[i + 1].longitude) / 2,
    };
    if (!isPointInPolygon(mid, polygon)) return true;
  }
  return false;
}

export interface FetchStreetsOptions {
  // Ask the map servers even when a recent copy is cached — for "update street data", where
  // the whole point is to pick up what has changed since the area was made.
  fresh?: boolean;
}

export async function fetchSegmentsInPolygon(polygon: Coordinate[], options: FetchStreetsOptions = {}): Promise<RoadSegment[]> {
  const bbox = bboxOf(polygon);
  const cacheKey = bboxCacheKey(bbox);
  let allSegments = options.fresh ? null : await readCache(cacheKey, bbox);

  if (!allSegments) {
    // bbox query is faster server-side than poly; filter to polygon client-side
    const json = await fetchOverpass(buildStreetQuery(bbox), 20000);
    const fetched = parseOverpassWays(json.elements);
    allSegments = fetched;
    await writeCache(cacheKey, bbox, fetched);
    console.log(`[Overpass] fetched ${fetched.length} segments, cached as ${cacheKey}`);
  }

  const segments = clipSegmentsToPolygon(allSegments, polygon);
  console.log(`[Overpass] fetchSegmentsInPolygon: ${segments.length} segments in polygon`);
  return segments;
}
