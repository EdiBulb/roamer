export type Units = 'km' | 'miles';

const KM_PER_MILE = 1.609344;

function toUnits(km: number, units: Units): number {
  return units === 'miles' ? km / KM_PER_MILE : km;
}

// "05:07", or "1:02:09" once the run passes an hour.
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = m.toString().padStart(2, '0');
  const ss = sec.toString().padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

// "1h 12m" / "45m" — for totals, where seconds are noise.
export function formatTotalTime(totalSeconds: number): string {
  const totalMinutes = Math.round(Math.max(0, totalSeconds) / 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0) return `${m}m`;
  return `${h}h ${m}m`;
}

export function formatDistance(km: number, units: Units, digits = 2): string {
  return toUnits(km, units).toFixed(digits);
}

// Minutes per km (or mile). "--:--" until there is enough distance for a meaningful pace.
export function formatPace(km: number, seconds: number, units: Units): string {
  if (km < 0.01) return '--:--';
  const secondsPerUnit = seconds / toUnits(km, units);
  const m = Math.floor(secondsPerUnit / 60).toString().padStart(2, '0');
  const s = Math.floor(secondsPerUnit % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

export function distanceUnit(units: Units): string {
  return units === 'miles' ? 'mi' : 'km';
}

export function distanceUnitLong(units: Units): string {
  return units === 'miles' ? 'miles' : 'kilometers';
}

export function paceUnit(units: Units): string {
  return `min/${distanceUnit(units)}`;
}

// A length of street: "420 m" / "1.25 km", or "0.26 mi" when the app is set to miles.
export function formatStreetLength(metres: number, units: Units): string {
  if (units === 'miles') return `${(metres / 1000 / KM_PER_MILE).toFixed(2)} mi`;
  if (metres < 1000) return `${Math.round(metres)} m`;
  return `${(metres / 1000).toFixed(2)} km`;
}
