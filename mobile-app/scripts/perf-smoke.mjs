// A quick "does the app feel smooth?" check, with numbers instead of impressions:
//
//   1. cold start   — how long from tapping the icon to the first screen
//   2. frames       — share of frames that took too long while swiping around the current screen
//   3. memory       — how much RAM the app is holding
//
//   node scripts/perf-smoke.mjs                 all three
//   node scripts/perf-smoke.mjs --skip-start    keep the app where it is (e.g. on the map) and only measure frames + memory
//
// Run it against a preview or release build for numbers that mean something: a development
// build loads its code from the computer and is several times slower.
import { APP_ID, adb, parseArgs, requireDevice, sleep } from './lib/adb.mjs';

const LIMITS = {
  coldStartMs: 3000,   // launch to first frame
  jankPercent: 15,     // frames slower than the screen's refresh interval
  p90FrameMs: 32,      // 9 in 10 frames faster than this (two refresh intervals at 60 Hz)
  memoryMb: 450,
};

const args = parseArgs({ 'skip-start': false, launches: '3' });
requireDevice();

const results = [];
const report = (name, value, unit, limit) => {
  const ok = value <= limit;
  results.push(ok);
  console.log(`${ok ? '✓' : '✗'} ${name}: ${value}${unit} (limit ${limit}${unit})`);
};

// ── 1. Cold start ──
if (!args['skip-start']) {
  const times = [];
  for (let i = 0; i < Number(args.launches); i++) {
    adb(['shell', 'am', 'force-stop', APP_ID]);
    await sleep(1500);
    const out = adb(['shell', 'am', 'start', '-W', '-n', `${APP_ID}/.MainActivity`]);
    const match = out.match(/TotalTime:\s*(\d+)/);
    if (match) times.push(Number(match[1]));
    await sleep(4000);
  }
  if (times.length) {
    times.sort((a, b) => a - b);
    report(`cold start (median of ${times.length})`, times[Math.floor(times.length / 2)], ' ms', LIMITS.coldStartMs);
  } else {
    console.log('– cold start: could not be measured');
  }
}

// ── 2. Frames while swiping ──
const size = adb(['shell', 'wm', 'size']).match(/(\d+)x(\d+)/);
const width = Number(size[1]);
const height = Number(size[2]);
const x = Math.round(width / 2);
adb(['shell', 'dumpsys', 'gfxinfo', APP_ID, 'reset']);
for (let i = 0; i < 8; i++) {
  // Up and down in the middle of the screen: scrolls a list, or pans the map.
  adb(['shell', 'input', 'swipe', String(x), String(Math.round(height * 0.6)), String(x), String(Math.round(height * 0.35)), '250']);
  adb(['shell', 'input', 'swipe', String(x), String(Math.round(height * 0.35)), String(x), String(Math.round(height * 0.6)), '250']);
}
await sleep(500);
const gfx = adb(['shell', 'dumpsys', 'gfxinfo', APP_ID]);
const total = Number(gfx.match(/Total frames rendered:\s*(\d+)/)?.[1] ?? 0);
const janky = gfx.match(/Janky frames:\s*(\d+)\s*\(([\d.]+)%\)/);
const p90 = gfx.match(/90th percentile:\s*(\d+)ms/);
if (total >= 20 && janky && p90) {
  console.log(`  (${total} frames measured)`);
  report('slow frames', Number(janky[2]), '%', LIMITS.jankPercent);
  report('90th percentile frame time', Number(p90[1]), ' ms', LIMITS.p90FrameMs);
} else {
  console.log(`– frames: only ${total} frames were drawn, not enough to judge (is the app in the foreground?)`);
}

// ── 3. Memory ──
const mem = adb(['shell', 'dumpsys', 'meminfo', APP_ID]);
const pss = mem.match(/TOTAL PSS:\s*(\d+)/) ?? mem.match(/TOTAL\s+(\d+)/);
if (pss) report('memory in use', Math.round(Number(pss[1]) / 1024), ' MB', LIMITS.memoryMb);
else console.log('– memory: could not be read (is the app running?)');

if (results.some((ok) => !ok)) {
  console.error('\nSome numbers are over their limit. On a development build or a slow emulator that is expected; on a preview build it is worth a look.');
  process.exit(1);
}
console.log('\nAll within limits.');
