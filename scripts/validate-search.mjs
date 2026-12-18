/**
 * Project search self-validation harness.
 *
 * Run:  npm run validate:search
 *
 * Checks utils/projectSearch: substring-only matching, case-insensitivity,
 * ranking by how near the front the term appears, and that ties keep the
 * incoming (sorted) order.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'photogram-search-'));
const outfile = join(dir, 'bundle.mjs');
execFileSync(
  join(ROOT, 'node_modules/.bin/esbuild'),
  [join(ROOT, 'src/utils/projectSearch.ts'), '--bundle', '--format=esm', '--log-level=error', `--outfile=${outfile}`],
  { stdio: ['ignore', 'ignore', 'inherit'] }
);
const { searchByName } = await import(pathToFileURL(outfile).href);

let passed = 0;
const failures = [];
function check(describe, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    failures.push({ describe, message: err.message });
  }
}
const names = (list) => list.map((p) => p.name);
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}

const projects = [
  { name: 'Summer in Kyoto' },
  { name: 'Tokyo Nights' },
  { name: 'kyoto' },
  { name: 'Wedding' },
  { name: 'Old Kyoto streets' },
];

check('empty or blank query returns everything in order', () => {
  eq(names(searchByName(projects, '')), names(projects), 'empty');
  eq(names(searchByName(projects, '   ')), names(projects), 'blank');
});

check('only literal substrings match (no fuzzy)', () => {
  eq(names(searchByName(projects, 'kyt')), [], 'kyt is not a substring');
  eq(names(searchByName(projects, 'wed')), ['Wedding'], 'wed');
});

check('case-insensitive', () => {
  eq(names(searchByName(projects, 'TOKYO')), ['Tokyo Nights'], 'upper');
});

check('earlier match ranks first, ties keep incoming order', () => {
  eq(names(searchByName(projects, 'kyoto')), ['kyoto', 'Old Kyoto streets', 'Summer in Kyoto'], 'rank');
  const tied = [{ name: 'b-trip' }, { name: 'a-trip' }];
  eq(names(searchByName(tied, 'trip')), ['b-trip', 'a-trip'], 'stable tie');
});

check('surrounding spaces in the query are ignored, inner ones kept', () => {
  eq(names(searchByName(projects, '  in kyoto ')), ['Summer in Kyoto'], 'inner space');
});

check('input is not mutated', () => {
  const copy = [...projects];
  searchByName(projects, 'kyoto');
  eq(names(projects), names(copy), 'unchanged');
});

if (failures.length > 0) {
  for (const f of failures) console.error(`✗ ${f.describe}\n    ${f.message}`);
  console.error(`\n${failures.length} search check(s) failed, ${passed} passed`);
  process.exit(1);
}
console.log(`✓ ${passed} search checks passed`);
