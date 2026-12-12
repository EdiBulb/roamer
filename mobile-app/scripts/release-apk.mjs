// Publishes an EAS preview build on the download site (https://roamer-khaki.vercel.app).
//
//   node scripts/release-apk.mjs                 the newest finished Android preview build
//   node scripts/release-apk.mjs <build id>      a particular build
//   add --dry-run to see what would happen without uploading or changing anything
//
// What it does:
//   1. Downloads the APK from EAS (EAS keeps it for only two weeks, hence the copy).
//   2. Puts it on GitHub as a release, named roamer.apk. The site links to
//      github.com/EdiBulb/roamer/releases/latest/download/roamer.apk, which always serves the
//      newest release, so the link itself never changes.
//   3. Writes the version, size and date into landing-page/src/lib/release.ts.
// Then commit that file and push: Vercel redeploys the site with the new details.
//
// Needs: the EAS CLI logged in (npx eas-cli whoami) and the GitHub CLI logged in (gh auth status).
import { spawnSync } from 'node:child_process';
import { createWriteStream, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const REPO = 'EdiBulb/roamer';
const ASSET_NAME = 'roamer.apk';
const here = path.dirname(fileURLToPath(import.meta.url));
const RELEASE_FILE = path.resolve(here, '../../landing-page/src/lib/release.ts');
const MIN_ANDROID = '7.0'; // minSdk 24, from React Native

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const buildId = args.find((a) => !a.startsWith('--'));

// npx is a script on Windows and needs a shell; gh is a real program and is run without one,
// so its arguments (the release notes, the title) reach it exactly as written.
function run(cmd, cmdArgs, { json = false } = {}) {
  const shell = cmd === 'npx' && process.platform === 'win32';
  const result = spawnSync(cmd, cmdArgs, { encoding: 'utf8', shell, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    console.error(`✗ ${cmd} ${cmdArgs.join(' ')}\n${result.stderr || result.stdout}`);
    process.exit(1);
  }
  if (!json) return result.stdout;
  const text = result.stdout;
  return JSON.parse(text.slice(Math.min(...['[', '{'].map((c) => text.indexOf(c)).filter((i) => i >= 0))));
}

// 1. Which build
const build = buildId
  ? run('npx', ['eas-cli', 'build:view', buildId, '--json'], { json: true })
  : run('npx', ['eas-cli', 'build:list', '--platform', 'android', '--build-profile', 'preview', '--status', 'finished', '--limit', '1', '--json', '--non-interactive'], { json: true })[0];
if (!build) { console.error('✗ No finished Android preview build found.'); process.exit(1); }
if (build.status !== 'FINISHED' || build.platform !== 'ANDROID' || !build.artifacts?.buildUrl?.endsWith('.apk')) {
  console.error(`✗ Build ${build.id} is not a finished Android APK (status ${build.status}, platform ${build.platform}).`);
  process.exit(1);
}
const version = build.appVersion;
const buildNumber = Number(build.appBuildVersion);
const date = (build.completedAt ?? build.createdAt).slice(0, 10);
const tag = `android-v${version}-${buildNumber}`;
console.log(`Build ${build.id}: version ${version} (${buildNumber}), finished ${date}, commit ${build.gitCommitHash?.slice(0, 7)}`);

// A release with this tag already exists: the same build number would be published twice, and
// phones that have it would not see the new file as an update.
const existing = spawnSync('gh', ['release', 'view', tag, '--repo', REPO], { encoding: 'utf8' });
if (existing.status === 0) {
  console.error(`✗ Release ${tag} already exists. Build numbers must go up with every build (eas.json → preview → "autoIncrement": true).`);
  process.exit(1);
}

// 2. Download
const dir = mkdtempSync(path.join(tmpdir(), 'roamer-release-'));
const apk = path.join(dir, ASSET_NAME);
console.log(`Downloading ${build.artifacts.buildUrl} …`);
const response = await fetch(build.artifacts.buildUrl);
if (!response.ok) { console.error(`✗ Download failed: HTTP ${response.status}`); process.exit(1); }
await pipeline(Readable.fromWeb(response.body), createWriteStream(apk));
const bytes = statSync(apk).size;
const sizeMB = Math.round(bytes / 1_000_000); // Android shows sizes in decimal megabytes
console.log(`Downloaded ${sizeMB} MB → ${apk}`);

const notes = [
  `Roamer ${version} (build ${buildNumber}) for Android ${MIN_ANDROID} or later.`,
  '',
  `Install it from https://roamer-khaki.vercel.app — the page explains the steps.`,
  '',
  `Built ${date} from ${build.gitCommitHash ?? 'unknown commit'}.`,
].join('\n');

if (dryRun) {
  rmSync(dir, { recursive: true, force: true });
  console.log(`\n(dry run) Would create release ${tag} with ${ASSET_NAME} (${bytes} bytes) and set the site to ${version} · ${sizeMB} MB · ${date}.`);
  process.exit(0);
}

// 3. Publish on GitHub
console.log(`Creating release ${tag} …`);
const notesFile = path.join(dir, 'notes.md');
writeFileSync(notesFile, notes);
run('gh', ['release', 'create', tag, apk, '--repo', REPO, '--title', `Roamer ${version} (${buildNumber})`, '--notes-file', notesFile, '--latest']);

// 4. Update the site's details
const source = readFileSync(RELEASE_FILE, 'utf8');
const updated = source.replace(
  /export const RELEASE = \{[\s\S]*?\};/,
  `export const RELEASE = {\n  version: "${version}",\n  build: ${buildNumber},\n  date: "${date}",\n  sizeMB: ${sizeMB},\n  minAndroid: "${MIN_ANDROID}",\n};`,
);
if (updated === source) console.warn('! landing-page/src/lib/release.ts was not changed — check it by hand.');
writeFileSync(RELEASE_FILE, updated);

rmSync(dir, { recursive: true, force: true });
console.log(`\n✓ Published https://github.com/${REPO}/releases/tag/${tag}`);
console.log('  Next: commit landing-page/src/lib/release.ts and push — Vercel then shows the new version on the site.');
