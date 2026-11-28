import { Coordinate, RoadSegment } from '../types';
import { isPointInPolygon, polylineLengthM } from '../utils/geo';
import { dataDir, readJsonFile, writeJsonFile } from './fileStore';

export { isPointInPolygon } from '../utils/geo';
export { matchTraceToSegments } from './matching';

// ── Segment cache ─────────────────────────────────────────────────────────────
// Kept as files in the OS cache directory (not AsyncStorage) — street data for one
// bounding box can be several hundred KB.
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const cacheDir = () => dataDir('segments', 'cache');
const cacheFile = (key: string) => `segs_v2_${key}.json`;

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

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

// Race all endpoints simultaneously — first successful response wins.
// If all fail, waits 2s and retries once before throwing.
async function fetchOverpass(query: string, timeoutMs: number): Promise<any> {
  const race = async (): Promise<any> => {
    const attempt = (url: string) =>
      Promise.race([
        fetch(`${url}?data=${encodeURIComponent(query)}`, { method: 'GET' }).then(res => {
          if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
          return res.json();
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`Timeout from ${url}`)), timeoutMs),
        ),
      ]);

    const results = await Promise.allSettled(OVERPASS_ENDPOINTS.map(url => attempt(url)));
    const success = results.find((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled');
    if (success) return success.value;

    const errors = results
      .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      .map(r => r.reason?.message ?? String(r.reason))
      .join(' | ');
    throw new Error(`All Overpass endpoints failed: ${errors}`);
  };

  try {
    return await race();
  } catch (firstError) {
    console.warn('[Overpass] First attempt failed, retrying in 2s…', firstError);
    await new Promise(res => setTimeout(res, 2000));
    return await race(); // throws if second attempt also fails
  }
}

const WALKABLE_HIGHWAY = [
  'residential', 'living_street', 'pedestrian', 'footway',
  'path', 'tertiary', 'secondary', 'primary', 'unclassified',
];

// Keeps the part of each street that lies inside the polygon. Streets left with less than a
// metre of length (a stray node pair on the boundary) are dropped — they can never be "run".
export function clipSegmentsToPolygon(all: RoadSegment[], polygon: Coordinate[]): RoadSegment[] {
  return all
    .map((seg) => ({
      ...seg,
      coordinates: seg.coordinates.filter((c) => isPointInPolygon(c, polygon)),
    }))
    .filter((seg) => seg.coordinates.length >= 2 && polylineLengthM(seg.coordinates) >= 1);
}

export async function fetchSegmentsInPolygon(polygon: Coordinate[]): Promise<RoadSegment[]> {
  const bbox = bboxOf(polygon);
  const cacheKey = bboxCacheKey(bbox);
  let allSegments = await readCache(cacheKey, bbox);

  if (!allSegments) {
    // bbox query is faster server-side than poly; filter to polygon client-side
    const query = `
      [out:json][timeout:25];
      way["highway"~"^(${WALKABLE_HIGHWAY.join('|')})$"]
        (${bbox.south},${bbox.west},${bbox.north},${bbox.east});
      out geom;
    `;
    const json = await fetchOverpass(query, 20000);
    const fetched: RoadSegment[] = (json.elements ?? [])
      .filter((el: any) => el.type === 'way' && el.geometry?.length >= 2)
      .map((el: any) => ({
        id: String(el.id),
        coordinates: el.geometry.map((pt: any) => ({
          latitude: pt.lat,
          longitude: pt.lon,
        })),
      }));
    allSegments = fetched;
    await writeCache(cacheKey, bbox, fetched);
    console.log(`[Overpass] fetched ${fetched.length} segments, cached as ${cacheKey}`);
  }

  const segments = clipSegmentsToPolygon(allSegments, polygon);
  console.log(`[Overpass] fetchSegmentsInPolygon: ${segments.length} segments in polygon`);
  return segments;
}
