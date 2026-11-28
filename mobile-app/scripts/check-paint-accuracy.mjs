// Checks, on a real install, that what a run painted is where the run actually went.
// Reads saved runs and their areas straight from the app's storage and measures, for every
// 10 m of street the run painted, whether the recorded route passes near it.
//
//   node scripts/check-paint-accuracy.mjs            newest run
//   node scripts/check-paint-accuracy.mjs --all      every saved run
//
// Needs a development build (the script reads the app's private files with "run-as").
import { APP_ID, adb, adbBytes, parseArgs, requireDevice } from './lib/adb.mjs';

const NEAR_M = 30;            // "near the route" — matching tolerance plus half the gap between fixes
const TWIN_EXTRA_M = 40;      // the far half of a divided road is painted from the near one (TWIN_MAX_M in matching.ts)
const MAX_STRAY_SHARE = 0.1;  // at most 10% of the painted length may be away from the route
const SAMPLE_SPACING_M = 10;  // must match SAMPLE_SPACING_M in src/services/matching.ts

const args = parseArgs({ all: false });
requireDevice();

function listFiles(dir) {
  try {
    return adb(['shell', 'run-as', APP_ID, 'ls', `files/${dir}`]).split('\n').map((l) => l.trim()).filter((l) => l.endsWith('.json'));
  } catch {
    return [];
  }
}

function readJson(file) {
  const bytes = adbBytes(['exec-out', 'run-as', APP_ID, 'cat', file]);
  if (bytes.length === 0) return null;
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    return null;
  }
}

const runFiles = listFiles('runs').sort();
if (runFiles.length === 0) {
  console.error('No saved runs found. (Is this a development build, and has a run been saved?)');
  process.exit(2);
}

const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;

// The same flat projection and street sampling as the app (src/utils/geo.ts, src/services/matching.ts),
// so sample numbers in a run's coverage point at the same places here.
function projector(refLat) {
  const ky = R * rad(1);
  const kx = ky * Math.cos(rad(refLat));
  return (c) => [c.longitude * kx, c.latitude * ky];
}

function sampleLine(points) {
  const out = [];
  let sinceLast = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const [ax, ay] = points[i], [bx, by] = points[i + 1];
    const len = Math.hypot(bx - ax, by - ay);
    if (len === 0) continue;
    if (out.length === 0) out.push([ax, ay]);
    let d = SAMPLE_SPACING_M - sinceLast;
    while (d < len) {
      out.push([ax + ((bx - ax) * d) / len, ay + ((by - ay) * d) / len]);
      d += SAMPLE_SPACING_M;
    }
    sinceLast = len - (d - SAMPLE_SPACING_M);
  }
  const end = points[points.length - 1];
  if (out.length === 0) return [end];
  const last = out[out.length - 1];
  if (Math.hypot(end[0] - last[0], end[1] - last[1]) > 0.5) out.push(end);
  return out;
}

const areas = new Map();
function loadArea(id) {
  if (!areas.has(id)) areas.set(id, readJson(`files/areas/${id}.json`));
  return areas.get(id);
}

function checkRun(file) {
  const run = readJson(`files/runs/${file}`);
  if (!run) return { ok: false, lines: [`${file}: could not be read`] };
  const label = `"${run.name}" (${(run.distanceKm * 1000).toFixed(0)} m, ${run.routeCoordinates.length} GPS fixes)`;
  if (!run.areaId) return { ok: true, lines: [`– ${label}: no area, nothing painted`] };
  if (!run.coverage) return { ok: true, lines: [`– ${label}: saved by an older version (no record of what it covered), skipped`] };
  const area = loadArea(run.areaId);
  if (!area) return { ok: true, lines: [`– ${label}: its area was deleted, skipped`] };

  const project = projector(area.center.latitude);
  // The route as its unbroken stretches.
  const stretches = [];
  let current = [];
  for (const p of run.routeCoordinates) {
    if (p.gap && current.length) { stretches.push(current); current = []; }
    current.push(project(p));
  }
  if (current.length) stretches.push(current);
  const distToRoute = ([px, py]) => {
    let best = Infinity;
    for (const s of stretches) {
      if (s.length === 1) best = Math.min(best, Math.hypot(px - s[0][0], py - s[0][1]));
      for (let i = 0; i < s.length - 1; i++) {
        const [ax, ay] = s[i], [bx, by] = s[i + 1];
        const dx = bx - ax, dy = by - ay;
        const len2 = dx * dx + dy * dy;
        const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
        best = Math.min(best, Math.hypot(px - (ax + t * dx), py - (ay + t * dy)));
      }
    }
    return best;
  };

  const byId = new Map(area.segments.map((s) => [s.id, s]));
  let painted = 0, stray = 0, streets = 0;
  const offenders = [];
  for (const [id, hits] of Object.entries(run.coverage)) {
    const seg = byId.get(id);
    if (!seg || hits.length === 0) continue;
    streets++;
    const samples = sampleLine(seg.coordinates.map(project));
    const near = seg.oneway && seg.name ? NEAR_M + TWIN_EXTRA_M : NEAR_M;
    let strayHere = 0;
    for (const i of hits) {
      if (!samples[i]) continue;
      painted++;
      if (distToRoute(samples[i]) > near) { stray++; strayHere++; }
    }
    if (strayHere >= 3) offenders.push({ name: seg.name ?? id, metres: strayHere * SAMPLE_SPACING_M });
  }

  const strayShare = painted === 0 ? 0 : stray / painted;
  const ok = strayShare <= MAX_STRAY_SHARE;
  const lines = [
    `${ok ? '✓' : '✗'} ${label}: painted about ${painted * SAMPLE_SPACING_M} m on ${streets} streets` +
      (run.paintedM != null ? ` (${run.paintedM} m of it new)` : '') +
      `; ${(strayShare * 100).toFixed(0)}% of that is away from the route (limit ${MAX_STRAY_SHARE * 100}%)`,
  ];
  for (const o of offenders.slice(0, 5)) lines.push(`    ${o.name}: about ${o.metres} m painted away from the route`);
  return { ok, lines };
}

const toCheck = args.all ? runFiles : runFiles.slice(-1);
let failed = 0;
for (const file of toCheck) {
  const { ok, lines } = checkRun(file);
  lines.forEach((l) => console.log(l));
  if (!ok) failed++;
}
if (failed) {
  console.error(`\n${failed} run(s) painted streets away from where they went.`);
  process.exit(1);
}
console.log('\nWhat was painted matches the routes.');
