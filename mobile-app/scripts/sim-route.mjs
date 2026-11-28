// Replays a run on the Android emulator by feeding it GPS positions along a route, at a
// realistic pace. Start a run in the app first, then:
//
//   node scripts/sim-route.mjs                         the block around St Patrick's, 3.3 m/s
//   node scripts/sim-route.mjs --route queen-st        up Queen Street
//   node scripts/sim-route.mjs --offset 8              the same route, 8 m off to the side (GPS error / sidewalk)
//   node scripts/sim-route.mjs --speed 5 --jitter 6    faster, with ±6 m of random GPS noise
//   node scripts/sim-route.mjs --jump 600              add one wild 600 m GPS jump half-way through
//   node scripts/sim-route.mjs --route high-st --to 0.5   only the first half of the route (--from 0.5 for the second)
//
// Only works on an emulator (it uses the emulator console's "geo fix").
import { adb, parseArgs, requireDevice, sleep } from './lib/adb.mjs';

const ROUTES = {
  // 360 m loop on real streets in central Auckland. OSM way 1025117248.
  'block-loop': [
    [-36.846362, 174.762536], [-36.845934, 174.762733], [-36.845545, 174.762912], [-36.845697, 174.763438],
    [-36.845769, 174.763689], [-36.845801, 174.763799], [-36.845856, 174.76399], [-36.845996, 174.764469],
    [-36.846813, 174.764135], [-36.846827, 174.764118], [-36.846831, 174.764098], [-36.846707, 174.763677],
  ],
  // 345 m: a short stretch east, then down High Street. OSM way 1189402821.
  'high-st': [
    [-36.846461, 174.766209], [-36.846505, 174.76639], [-36.846597, 174.76673], [-36.846617, 174.766807],
    [-36.847147, 174.766672], [-36.847415, 174.7666], [-36.847859, 174.766469], [-36.848189, 174.766379],
    [-36.848495, 174.766286], [-36.848767, 174.766229], [-36.849056, 174.76612], [-36.849143, 174.766079],
  ],
  // 700 m up Queen Street, crossing five side streets — the route for "crossing must not paint".
  'queen-st': [[-36.851, 174.7645], [-36.8447, 174.7667]],
};

const args = parseArgs({ route: 'block-loop', speed: '3.3', step: '10', offset: '0', jitter: '0', jump: '0', from: '0', to: '1' });
const speed = Number(args.speed);     // metres per second
const stepM = Number(args.step);      // metres between fixes
const offsetM = Number(args.offset);  // metres to the left of the direction of travel
const jitterM = Number(args.jitter);
const jumpM = Number(args.jump);

const corners = ROUTES[args.route];
if (!corners) {
  console.error(`Unknown route "${args.route}". Available: ${Object.keys(ROUTES).join(', ')}`);
  process.exit(2);
}

const device = requireDevice();
if (!device.startsWith('emulator-')) {
  console.error('sim-route only works on an emulator. On a real phone, go for an actual run.');
  process.exit(2);
}

// Work in metres on a flat grid around the first point, then convert back.
const lat0 = corners[0][0];
const M_PER_DEG_LAT = 111194.9;
const M_PER_DEG_LON = M_PER_DEG_LAT * Math.cos((lat0 * Math.PI) / 180);
const toXY = ([lat, lon]) => [lon * M_PER_DEG_LON, lat * M_PER_DEG_LAT];
const toLatLon = ([x, y]) => [y / M_PER_DEG_LAT, x / M_PER_DEG_LON];

const points = [];
let carried = 0;
const xy = corners.map(toXY);
for (let i = 0; i < xy.length - 1; i++) {
  const [ax, ay] = xy[i];
  const [bx, by] = xy[i + 1];
  const len = Math.hypot(bx - ax, by - ay);
  if (len === 0) continue;
  const nx = -(by - ay) / len;
  const ny = (bx - ax) / len;
  let d = carried;
  while (d <= len) {
    const t = d / len;
    points.push([ax + (bx - ax) * t + nx * offsetM, ay + (by - ay) * t + ny * offsetM]);
    d += stepM;
  }
  carried = d - len;
}

// Only part of the route, e.g. --from 0 --to 0.5 for the first half.
const firstIndex = Math.floor(points.length * Number(args.from));
const lastIndex = Math.ceil(points.length * Number(args.to));
points.splice(lastIndex);
points.splice(0, firstIndex);

const totalM = (points.length - 1) * stepM;
console.log(`Route "${args.route}": ${points.length} GPS fixes over ~${totalM} m at ${speed} m/s (about ${Math.round(totalM / speed)} s).`);
if (offsetM) console.log(`  shifted ${offsetM} m sideways`);
if (jitterM) console.log(`  with ±${jitterM} m random noise`);
if (jumpM) console.log(`  with one ${jumpM} m jump half-way`);

const jumpAt = jumpM ? Math.floor(points.length / 2) : -1;
for (let i = 0; i < points.length; i++) {
  let [x, y] = points[i];
  if (jitterM) {
    x += (Math.random() * 2 - 1) * jitterM;
    y += (Math.random() * 2 - 1) * jitterM;
  }
  const send = ([px, py]) => {
    const [lat, lon] = toLatLon([px, py]);
    adb(['emu', 'geo', 'fix', lon.toFixed(6), lat.toFixed(6)]);
  };
  if (i === jumpAt) {
    send([x + jumpM, y]);
    await sleep(1000);
  }
  send([x, y]);
  process.stdout.write(`\r  fix ${i + 1}/${points.length}`);
  await sleep((stepM / speed) * 1000);
}
console.log('\nDone. Finish the run in the app to see what was painted.');
