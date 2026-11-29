import { MAPBOX_TOKEN } from '../constants';
import { Coordinate } from '../types';

// ── Place search ──────────────────────────────────────────────────────────────
// Finds places by name, so the map can be moved there when drawing an area somewhere other
// than where the user is standing. Uses Mapbox's geocoding service with the app's map token.
// Results are only shown and used to move the map — nothing is stored.

export interface Place {
  id: string;
  name: string;    // "Mount Eden"
  detail: string;  // "Auckland, New Zealand" — empty when the service gives none
  coordinate: Coordinate;
  // The extent of the place when it is more than a point (a suburb, a town), so the map can
  // show all of it rather than zoom in on its middle.
  bounds?: { southWest: Coordinate; northEast: Coordinate };
}

// Shorter text matches half the world and is not worth a request.
export const MIN_QUERY_LENGTH = 3;
const MAX_RESULTS = 5;
const TIMEOUT_MS = 8000;

// `near` biases the results towards places close to it ("High Street" → the one in this city).
export function buildPlaceSearchUrl(query: string, near: Coordinate | null, token: string): string {
  const params = [
    `q=${encodeURIComponent(query.trim())}`,
    `limit=${MAX_RESULTS}`,
    'autocomplete=true',
  ];
  if (near) params.push(`proximity=${near.longitude.toFixed(5)},${near.latitude.toFixed(5)}`);
  params.push(`access_token=${token}`);
  return `https://api.mapbox.com/search/geocode/v6/forward?${params.join('&')}`;
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

// Reads a geocoding response, skipping anything that is not a usable place. Never throws:
// an unexpected response is simply "no places".
export function parsePlaces(json: unknown): Place[] {
  const features = (json as { features?: unknown })?.features;
  if (!Array.isArray(features)) return [];

  const places: Place[] = [];
  for (const feature of features) {
    const properties = feature?.properties ?? {};
    const [longitude, latitude] = feature?.geometry?.coordinates ?? [];
    if (!isNumber(longitude) || !isNumber(latitude)) continue;
    const name = properties.name_preferred ?? properties.name ?? properties.full_address;
    if (typeof name !== 'string' || name === '') continue;

    const place: Place = {
      id: String(feature.id ?? properties.mapbox_id ?? `${longitude},${latitude}`),
      name,
      detail: typeof properties.place_formatted === 'string' ? properties.place_formatted : '',
      coordinate: { latitude, longitude },
    };
    const box = properties.bbox;
    if (Array.isArray(box) && box.length === 4 && box.every(isNumber)) {
      const [west, south, east, north] = box;
      place.bounds = { southWest: { latitude: south, longitude: west }, northEast: { latitude: north, longitude: east } };
    }
    places.push(place);
  }
  return places.slice(0, MAX_RESULTS);
}

// Throws when the service cannot be reached or refuses the request; the caller decides how
// quietly to say so.
export async function searchPlaces(query: string, near: Coordinate | null): Promise<Place[]> {
  if (query.trim().length < MIN_QUERY_LENGTH) return [];
  let timer: ReturnType<typeof setTimeout>;
  const response = await Promise.race([
    fetch(buildPlaceSearchUrl(query, near, MAPBOX_TOKEN)),
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Place search timed out')), TIMEOUT_MS); }),
  ]).finally(() => clearTimeout(timer));
  if (!response.ok) throw new Error(`Place search failed: HTTP ${response.status}`);
  return parsePlaces(await response.json());
}

// ── A name for a new area ─────────────────────────────────────────────────────
// The neighbourhood (or suburb, or town) at the middle of a new area, offered as its name so
// the user can just tap Create. Reverse geocoding: the area's centre goes to Mapbox.

export function buildNearbyNameUrl(at: Coordinate, token: string): string {
  return 'https://api.mapbox.com/search/geocode/v6/reverse?' + [
    `longitude=${at.longitude.toFixed(5)}`,
    `latitude=${at.latitude.toFixed(5)}`,
    'types=neighborhood,locality,place',
    'limit=1',
    `access_token=${token}`,
  ].join('&');
}

// null when there is no name to offer (nothing found, offline, slow) — the field stays empty.
export async function nearbyPlaceName(at: Coordinate): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout>;
  try {
    const response = await Promise.race([
      fetch(buildNearbyNameUrl(at, MAPBOX_TOKEN)),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), 5000); }),
    ]).finally(() => clearTimeout(timer));
    if (!response.ok) return null;
    const name = parsePlaces(await response.json())[0]?.name;
    return name ? name.slice(0, 30) : null;
  } catch {
    return null;
  }
}
