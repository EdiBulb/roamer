import { Units, KM_PER_MILE } from '../utils/format';

// ── Spoken announcements during a run ─────────────────────────────────────────
// What the phone says out loud: every kilometre (or mile), and when the runner leaves or
// comes back into their area. Only the wording lives here, so it can be tested; bgTracking.ts
// decides when to speak, because that has to keep working while the screen is off.

export const LEFT_AREA = "You've left your area";
export const BACK_IN_AREA = 'Back in your area';

// Metres in one announced unit.
export function unitMetres(units: Units): number {
  return units === 'miles' ? KM_PER_MILE * 1000 : 1000;
}

function spokenDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours} hour${hours !== 1 ? 's' : ''}`);
  if (minutes > 0) parts.push(`${minutes} minute${minutes !== 1 ? 's' : ''}`);
  if (seconds > 0 || parts.length === 0) parts.push(`${seconds} second${seconds !== 1 ? 's' : ''}`);
  return parts.join(' ');
}

// "3 kilometres. Time, 16 minutes 5 seconds. Average pace, 5 minutes 22 seconds per kilometre."
// `count` whole units have just been completed in `seconds` of running.
export function distanceAnnouncement(count: number, units: Units, seconds: number): string {
  const unit = units === 'miles' ? 'mile' : 'kilometre';
  const distance = `${count} ${unit}${count !== 1 ? 's' : ''}`;
  if (count <= 0 || seconds <= 0) return `${distance}.`;
  return `${distance}. Time, ${spokenDuration(seconds)}. Average pace, ${spokenDuration(seconds / count)} per ${unit}.`;
}
