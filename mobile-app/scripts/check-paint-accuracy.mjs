// Checks, on a real install, that the streets a run painted are streets it actually went along.
// Reads the newest saved run and its area straight from the app's storage and measures, for
// every painted street, how much of it lies near the recorded route.
//
//   node scripts/check-paint-accuracy.mjs            newest run
//   node scripts/check-paint-accuracy.mjs --all      every saved run
//
// Needs a development build (the script reads the app's private files with "run-as").
import { APP_ID, adb, adbBytes, parseArgs, requireDevice } from './lib/adb.mjs';

const NEAR_M = 30;            // "near the route" — GPS tolerance plus half the gap between fixes
const MAX_STRAY_SHARE = 0.15; // at most 15% of the painted length may be away from the route
const MIN_STREET_SHARE = 0.4; // no longer street may be painted with under 40% of it near the route
const LONG_STREET_M = 30;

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
function haversine(a, b) {
  const dLat = rad(b.latitude - a.latitude);
  const dLon = rad(b.longitude - a.longitude);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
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
  const painted = run.coloredSegmentIds ?? [];
  if (!run.areaId || painted.length === 0) return { ok: true, lines: [`– ${label}: nothing painted, nothing to check`] };
  const area = loadArea(run.areaId);
  if (!area) return { ok: true, lines: [`– ${label}: its area was deleted, skipped`] };

  const trace = run.routeCoordinates;
  const lat0 = trace[0].latitude;
  const kx = R * rad(1) * Math.cos(rad(lat0));
  const ky = R * rad(1);
  const T = trace.map((p) => [p.longitude * kx, p.latitude * ky]);
  const distToRoute = (p) => {
    const px = p.longitude * kx, py = p.latitude * ky;
    let best = Infinity;
    for (let i = 0; i < T.length - 1; i++) {
      const [ax, ay] = T[i], [bx, by] = T[i + 1];
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
      best = Math.min(best, Math.hypot(px - (ax + t * dx), py - (ay + t * dy)));
    }
    return T.length === 1 ? Math.hypot(px - T[0][0], py - T[0][1]) : best;
  };

  const byId = new Map(area.segments.map((s) => [s.id, s]));
  let paintedLen = 0, nearLen = 0;
  const offenders = [];
  for (const id of painted) {
    const seg = byId.get(id);
    if (!seg) continue;
    let len = 0, near = 0;
    for (let i = 0; i < seg.coordinates.length - 1; i++) {
      const a = seg.coordinates[i], b = seg.coordinates[i + 1];
      const pieceLen = haversine(a, b);
      const pieces = Math.max(1, Math.round(pieceLen / 5));
      for (let k = 0; k < pieces; k++) {
        const t = (k + 0.5) / pieces;
        const p = { latitude: a.latitude + (b.latitude - a.latitude) * t, longitude: a.longitude + (b.longitude - a.longitude) * t };
        len += pieceLen / pieces;
        if (distToRoute(p) <= NEAR_M) near += pieceLen / pieces;
      }
    }
    paintedLen += len;
    nearLen += near;
    if (len >= LONG_STREET_M && near / len < MIN_STREET_SHARE) offenders.push({ id, len, share: near / len });
  }

  const strayShare = paintedLen === 0 ? 0 : (paintedLen - nearLen) / paintedLen;
  const ok = strayShare <= MAX_STRAY_SHARE && offenders.length === 0;
  const lines = [
    `${ok ? '✓' : '✗'} ${label}: ${painted.length} streets painted, ${paintedLen.toFixed(0)} m; ` +
      `${(strayShare * 100).toFixed(0)}% of that is away from the route (limit ${MAX_STRAY_SHARE * 100}%)`,
  ];
  for (const o of offenders.slice(0, 5)) {
    lines.push(`    street ${o.id}: ${o.len.toFixed(0)} m long, only ${(o.share * 100).toFixed(0)}% of it near the route`);
  }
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
  console.error(`\n${failed} run(s) painted streets they did not go along.`);
  process.exit(1);
}
console.log('\nPainted streets match the routes.');
