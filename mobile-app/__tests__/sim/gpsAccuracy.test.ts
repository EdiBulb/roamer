import {
  CONDITIONS, Summary, World, footpathPath, gpsFixes, loadWorld, makeRng, randomRoute, runAlong, score, simulate, track,
} from '../helpers/gpsSim';
import { mergeCoverage } from '../../src/services/matching';

// How well the tracker does with realistic GPS, measured on real street networks.
// Each case is 40 simulated runs of about 1.5 km along random routes, with the runner on the
// footpath (5 m from the centre of the street, 11 m on roads with four or more lanes).
// See __tests__/helpers/gpsSim.ts for the GPS model.
//
// These are simulations: they catch regressions and show how the tracker degrades as GPS gets
// worse, but real phones in real streets are the final word (see TESTING.md, "GPS 로그").

const worlds: World[] = [
  loadWorld('city centre', require('../fixtures/osm_cityCentre.json')),
  loadWorld('suburb', require('../fixtures/osm_suburb.json')),
];

const RUNS = 40;
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

const results: { world: string; gps: string; summary: Summary }[] = [];

afterAll(() => {
  const lines = [
    '',
    'GPS simulation — how much of what was run got painted, and how far off the distance was',
    'place        GPS                    painted   worst 10%   distance (mean)   distance (per run)   wrong paint',
  ];
  for (const r of results) {
    const s = r.summary;
    lines.push(
      `${r.world.padEnd(12)} ${r.gps.padEnd(22)} ${pct(s.paintedOfRun).padStart(7)}   ${pct(s.paintedOfRunWorst).padStart(9)}   ` +
      `${((s.distanceError >= 0 ? '+' : '') + pct(s.distanceError)).padStart(15)}   ${('±' + pct(s.distanceErrorAbs)).padStart(18)}   ` +
      `${(s.wrongPerKm.toFixed(0) + ' m/km').padStart(11)}`,
    );
  }
  process.stdout.write(lines.join('\n') + '\n\n');
});

describe.each(worlds.map((w) => [w.name, w] as const))('%s', (_name, world) => {
  it('has a usable street network', () => {
    expect(world.segments.length).toBeGreaterThan(100);
    expect(world.graph.size).toBeGreaterThan(200);
  });

  it.each([
    //            painted ≥   distance per run ≤   mean distance bias ≤   wrong paint ≤ (m per km run)
    ['openSky',   0.99,       0.03,                0.02,                  15],
    ['suburb',    0.985,      0.04,                0.02,                  20],
    ['city',      0.94,       0.075,               0.025,                 60],
    ['canyon',    0.88,       0.14,                0.07,                  190],
  ] as const)('%s: paints what was run, and measures the distance', (key, minPainted, maxDistanceError, maxBias, maxWrongPerKm) => {
    const conditions = CONDITIONS[key];
    const summary = simulate(world, conditions, { runs: RUNS, routeM: 1500, seed: 1000 });
    results.push({ world: world.name, gps: conditions.label, summary });
    expect(summary.paintedOfRun).toBeGreaterThanOrEqual(minPainted);
    expect(summary.distanceErrorAbs).toBeLessThanOrEqual(maxDistanceError);
    expect(Math.abs(summary.distanceError)).toBeLessThanOrEqual(maxBias);
    expect(summary.wrongPerKm).toBeLessThanOrEqual(maxWrongPerKm);
  });

  it('fills in what one run missed when the same streets are run again', () => {
    // The same route three times in poor GPS: each run misses different bits, and because
    // coverage adds up from run to run, together they leave almost nothing unpainted.
    let single = 0, combined = 0;
    const routes = 12;
    for (let n = 0; n < routes; n++) {
      const routeRng = makeRng(77 + n * 13);
      const route = randomRoute(world, routeRng, 1200);
      const path = footpathPath(world, route, 5, 11);
      let coverage = {};
      for (let pass = 0; pass < 3; pass++) {
        const rng = makeRng(9000 + n * 100 + pass);
        const speed = 2.8 + rng.next();
        const truth = runAlong(path, speed);
        const result = track(gpsFixes(truth, world, CONDITIONS.canyon, rng, speed), world, { coverage });
        if (pass === 0) single += score(result, truth, world).paintedOfRun;
        coverage = mergeCoverage(coverage, result.state.coverage);
        if (pass === 2) {
          result.state.coverage = coverage;
          combined += score(result, truth, world).paintedOfRun;
        }
      }
    }
    expect(combined / routes).toBeGreaterThan(single / routes);
    expect(combined / routes).toBeGreaterThanOrEqual(0.97);
  });
});
