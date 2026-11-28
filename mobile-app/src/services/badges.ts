import { Badge, RunRecord } from '../types';
import { Units, distanceUnit, formatDistance } from '../utils/format';

// Badges are earned by the total length of street painted across every area — the same
// measure the areas use for progress. (They used to count streets, which made a 5 m connector
// worth as much as a 400 m road: two short runs earned four of the six.)
// Names and emoji are kept different from the area levels in MyAreasSheet (Wanderer, Scout,
// Explorer, Pathfinder, Cartographer, Master Explorer), which used to share two of them.
export const BADGES: Badge[] = [
  { id: 'first_step',  name: 'First Step',  emoji: '👟', requiredKm: 1   },
  { id: 'trailblazer', name: 'Trailblazer', emoji: '🥾', requiredKm: 10  },
  { id: 'wayfinder',   name: 'Wayfinder',   emoji: '📍', requiredKm: 30  },
  { id: 'city_roamer', name: 'City Roamer', emoji: '🏙️', requiredKm: 75  },
  { id: 'urban_nomad', name: 'Urban Nomad', emoji: '🌍', requiredKm: 150 },
  { id: 'legend',      name: 'Legend',      emoji: '⭐', requiredKm: 300 },
];

// Kilometres of street painted by the saved runs. Runs saved before painted length was
// recorded count as 0.
export function totalPaintedKm(runs: Pick<RunRecord, 'paintedM'>[]): number {
  return runs.reduce((sum, run) => sum + (run.paintedM ?? 0), 0) / 1000;
}

export function getEarnedBadges(totalKm: number): Badge[] {
  return BADGES.filter((b) => totalKm >= b.requiredKm);
}

// Returns badges newly earned after this run (prev → new total)
export function getNewlyEarnedBadges(prevKm: number, newKm: number): Badge[] {
  return BADGES.filter((b) => newKm >= b.requiredKm && prevKm < b.requiredKm);
}

export function getNextBadge(totalKm: number): Badge | null {
  return BADGES.find((b) => totalKm < b.requiredKm) ?? null;
}

// "10 km" / "6.2 mi" — the badge's goal in the units the app is set to.
export function badgeGoal(badge: Badge, units: Units): string {
  return `${formatDistance(badge.requiredKm, units, units === 'miles' ? 1 : 0)} ${distanceUnit(units)}`;
}

export function badgeDescription(badge: Badge, units: Units): string {
  const goal = badgeGoal(badge, units);
  return badge.id === BADGES[0].id ? `Painted your first ${goal} of street` : `Painted ${goal} of street in total`;
}
