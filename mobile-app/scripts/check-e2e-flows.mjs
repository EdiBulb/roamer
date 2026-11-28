// Checks that every Maestro flow is valid YAML and only refers to subflows and testIDs that
// exist — so a renamed button is caught here instead of in the middle of an E2E run.
//
//   node scripts/check-e2e-flows.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const flowsDir = path.join(root, 'e2e', 'maestro');

let yaml;
try {
  yaml = require('js-yaml');
} catch {
  console.error('js-yaml is not installed (it normally comes with Expo). Run npm install first.');
  process.exit(1);
}

const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)],
  );

// Every testID the app declares, including template ones like `segment-${opt}`.
const sourceFiles = walk(path.join(root, 'src')).filter((f) => /\.tsx?$/.test(f));
const declared = new Set();
const patterns = [];
for (const file of sourceFiles) {
  const text = fs.readFileSync(file, 'utf8');
  for (const m of text.matchAll(/(?:testID|tabBarButtonTestID)[=:]\s*\{?["'`]([^"'`]+)["'`]/g)) {
    if (m[1].includes('${')) patterns.push(new RegExp('^' + m[1].replace(/\$\{[^}]+\}/g, '.+') + '$'));
    else declared.add(m[1]);
  }
}
const isDeclared = (id) => declared.has(id) || patterns.some((p) => p.test(id));

function collectIds(node, out) {
  if (Array.isArray(node)) node.forEach((n) => collectIds(n, out));
  else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'id' && typeof value === 'string') out.push(value);
      else collectIds(value, out);
    }
  }
}

function collectSubflows(node, out) {
  if (Array.isArray(node)) node.forEach((n) => collectSubflows(n, out));
  else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'runFlow' && typeof value === 'string') out.push(value);
      else if (key === 'file' && typeof value === 'string') out.push(value);
      else collectSubflows(value, out);
    }
  }
}

let problems = 0;
const flowFiles = walk(flowsDir).filter((f) => f.endsWith('.yaml') && path.basename(f) !== 'config.yaml');
for (const file of flowFiles) {
  const rel = path.relative(root, file).replaceAll('\\', '/');
  let docs;
  try {
    docs = yaml.loadAll(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.error(`✗ ${rel}: not valid YAML — ${e.message.split('\n')[0]}`);
    problems++;
    continue;
  }
  const [header, steps] = docs;
  if (!header?.appId || !Array.isArray(steps)) {
    console.error(`✗ ${rel}: expected a header with appId, then a list of steps`);
    problems++;
    continue;
  }

  const ids = [];
  collectIds(steps, ids);
  const missingIds = [...new Set(ids)].filter((id) => !isDeclared(id));

  const subflows = [];
  collectSubflows(steps, subflows);
  const missingFlows = [...new Set(subflows)].filter((f) => !fs.existsSync(path.resolve(path.dirname(file), f)));

  if (missingIds.length || missingFlows.length) {
    problems++;
    if (missingIds.length) console.error(`✗ ${rel}: testID not found in the app: ${missingIds.join(', ')}`);
    if (missingFlows.length) console.error(`✗ ${rel}: subflow file not found: ${missingFlows.join(', ')}`);
  } else {
    console.log(`✓ ${rel} (${steps.length} steps, ${new Set(ids).size} testIDs)`);
  }
}

console.log(`\n${flowFiles.length} flows checked against ${declared.size + patterns.length} testIDs in the app.`);
if (problems) {
  console.error(`${problems} flow(s) have problems.`);
  process.exit(1);
}
