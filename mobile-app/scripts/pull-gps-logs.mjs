// Copies the raw GPS logs of recent runs off a connected phone, together with the area each
// run was in, into __tests__/fixtures/gpslogs/ — where `npm run replay:gpslogs` replays them
// through the tracker.
//
//   node scripts/pull-gps-logs.mjs
//
// Needs a development build (it reads the app's private files with "run-as"). With a preview
// or release build, use "Export GPS log" on a run's detail screen instead and put the file in
// that folder yourself.
//
// The logs show exactly where you ran, so the folder is git-ignored.
import fs from 'node:fs';
import path from 'node:path';
import { APP_ID, adb, adbBytes, requireDevice } from './lib/adb.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const outDir = path.join(root, '__tests__', 'fixtures', 'gpslogs');

requireDevice();

function list(dir) {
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

const logs = list('gpslogs');
if (logs.length === 0) {
  console.error('No GPS logs on the device. (Is this a development build, and has a run been saved since the update?)');
  process.exit(2);
}

fs.mkdirSync(outDir, { recursive: true });
const areas = new Map();
for (const file of logs) {
  const log = readJson(`files/gpslogs/${file}`);
  if (!log) continue;
  if (log.areaId && !areas.has(log.areaId)) {
    const area = readJson(`files/areas/${log.areaId}.json`);
    // Only what the replay needs — not the painting done so far.
    areas.set(log.areaId, area ? { id: area.id, name: area.name, center: area.center, radiusKm: area.radiusKm, polygon: area.polygon, segments: area.segments, coloredSegmentIds: [], createdAt: area.createdAt } : null);
  }
  const run = readJson(`files/runs/${log.runId}.json`);
  const bundle = {
    log,
    area: log.areaId ? areas.get(log.areaId) : null,
    run: run ? { name: run.name, distanceKm: run.distanceKm, elapsedSeconds: run.elapsedSeconds, paintedM: run.paintedM } : null,
  };
  fs.writeFileSync(path.join(outDir, file), JSON.stringify(bundle));
  console.log(`✓ ${file}: ${log.fixes.length} fixes${run ? `, "${run.name}"` : ''}${bundle.area ? `, area "${bundle.area.name}"` : ''}`);
}
console.log(`\nSaved to ${path.relative(root, outDir)}. Now run: npm run replay:gpslogs`);
