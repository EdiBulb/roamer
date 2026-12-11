import { CONDITIONS, footpathPath, gpsFixes, loadWorld, makeRng, randomRoute, runAlong, track } from '../helpers/gpsSim';
import { classifyRouteCoordinates } from '../../src/services/routeClassifier';
import { planRunPaint } from '../../src/utils/stats';
import { polygonCenter } from '../../src/utils/geo';
import { Area } from '../../src/types';

// A long run in a well-explored area: the case the short test runs never reach. Everything
// that happens per fix, and everything that happens when the run is ended, has to stay quick
// and small however long the run was — a pause of several seconds after "End Run" looks like
// a crash.

const world = loadWorld('suburb', require('../fixtures/osm_suburb.json'));

// About 14 km: seven 2 km legs one after the other (the test area is too small for one route).
function longRun() {
  const rng = makeRng(42);
  let fixes: ReturnType<typeof gpsFixes> = [];
  for (let leg = 0; leg < 7; leg++) {
    const route = randomRoute(world, rng, 2000);
    const truth = runAlong(footpathPath(world, route, 5, 11), 3);
    const legFixes = gpsFixes(truth, world, CONDITIONS.suburb, rng, 3);
    const shift = fixes.length ? fixes[fixes.length - 1].timeMs - legFixes[0].timeMs + 1000 : 0;
    fixes = fixes.concat(legFixes.map((f) => ({ ...f, timeMs: f.timeMs + shift })));
  }
  return fixes;
}

const fixes = longRun();
const startedAt = Date.now();
const { state } = track(fixes, world);
const trackingMs = Date.now() - startedAt;

const center = polygonCenter(world.polygon);
const area: Area = {
  id: 'a', name: 'A', center, radiusKm: 1.5, polygon: world.polygon, segments: world.segments,
  coloredSegmentIds: [], createdAt: '2026-01-01T00:00:00.000Z',
};
// Seven streets in ten were explored before this run.
const explored = world.segments.filter((_, i) => i % 10 < 7);

function timed<T>(work: () => T): { result: T; ms: number } {
  const from = Date.now();
  const result = work();
  return { result, ms: Date.now() - from };
}

describe('a 14 km run in a well-explored area', () => {
  it('is a long run', () => {
    expect(fixes.length).toBeGreaterThan(4000);       // well over an hour of fixes
    expect(state.distanceM).toBeGreaterThan(12_000);
  });

  it('handles each fix in a fraction of a millisecond', () => {
    expect(trackingMs / fixes.length).toBeLessThan(0.5);
  });

  it('keeps what is saved after every counted fix small', () => {
    // The whole state is written to storage each time; storage holds 2 MB per item.
    expect(state.trace.length).toBeLessThanOrEqual(4000);
    expect(JSON.stringify(state).length).toBeLessThan(500 * 1024);
  });

  it('works out the summary without a pause when the run is ended', () => {
    // Sorting the route into new / already explored / outside used to compare every point with
    // every explored street: 0.4 s here on a computer, several seconds on a phone, and far
    // more in a bigger area.
    const classified = timed(() => classifyRouteCoordinates(state.trace, explored, center, 1.5, world.polygon));
    const painted = timed(() => planRunPaint(area, state.coverage));
    expect(classified.ms).toBeLessThan(100);
    expect(painted.ms).toBeLessThan(100);
    const points = (lines: unknown[][]) => lines.reduce((n, line) => n + line.length, 0);
    const { newLines, overlapLines, outsideLines } = classified.result;
    // Every point of the route ends up in a line (plus one shared point where lines join).
    expect(points(newLines) + points(overlapLines) + points(outsideLines)).toBeGreaterThanOrEqual(state.trace.length);
    expect(points(overlapLines)).toBeGreaterThan(points(newLines)); // mostly streets run before
  });
});
