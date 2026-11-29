export type Units = 'km' | 'miles';

export const KM_PER_MILE = 1.609344;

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

// The pace that goes with a speed in m/s — used for the current pace, which comes from the
// last few seconds of movement. Rounded to 5 s: finer than that is GPS noise. "--:--" when
// there is no speed to go on.
export function formatPaceOfSpeed(speedMps: number | null | undefined, units: Units): string {
  if (!speedMps || speedMps < 0.5) return '--:--';
  const metresPerUnit = units === 'miles' ? KM_PER_MILE * 1000 : 1000;
  const secondsPerUnit = Math.round(metresPerUnit / speedMps / 5) * 5;
  const m = Math.floor(secondsPerUnit / 60).toString().padStart(2, '0');
  const s = (secondsPerUnit % 60).toString().padStart(2, '0');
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

// "Saturday Evening Run". `taken` holds the names already used, so a second evening run that
// day becomes "Saturday Evening Run 2" — a list of identical names is hard to tell apart.
export function defaultRunName(now: Date = new Date(), taken: string[] = []): string {
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const day = days[now.getDay()];
  const hour = now.getHours();
  const period = hour < 5 ? 'Night' : hour < 12 ? 'Morning' : hour < 17 ? 'Afternoon' : hour < 21 ? 'Evening' : 'Night';
  const base = `${day} ${period} Run`;
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}
