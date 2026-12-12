// Plans ci.yml's unit-test shards: picks the test files a run owes, sizes the shard count by their
// expected duration, and balances the shards by duration (longest first, onto the lightest shard).
//
//   node scripts/ci-plan-tests.mjs plan        TESTS=full|related, RELATED=<newline list> in env;
//                                              prints $GITHUB_OUTPUT lines `count`, `shards`, `matrix`
//   FILES=<JSON array> node scripts/ci-plan-tests.mjs run
//                                              runs exactly those files (no substring filters) and
//                                              fails unless vitest found every one of them
//   gh run view --log <run> | node scripts/ci-plan-tests.mjs durations
//                                              refreshes scripts/ci-test-durations.json from a full run
import { readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const DURATIONS = fileURLToPath(new URL('ci-test-durations.json', import.meta.url));

// Seconds, as measured under WORKERS workers per runner. A file missing from the durations list
// (under 1 s in the last full run) is assumed at DEFAULT; every file also pays OVERHEAD for
// import, environment and transform (the measured average per file).
export const DEFAULT = 0.3;
export const OVERHEAD = 1.2;
// Vitest workers per runner (ubuntu-latest has 4 vCPUs) and the wall time one shard aims for.
export const WORKERS = 4;
export const TARGET = 60;
export const MAX_SHARDS = 8;

// A planned path must be a plain repo-relative test file: no spaces, quotes or shell metacharacters.
export const TEST_FILE = /^[\w@+-]+(\/[\w@.+-]+)*\.test\.(ts|tsx|mts|mjs)$/;

const cost = (file, durations) => (durations[file] ?? DEFAULT) + OVERHEAD;

/** Splits `files` into duration-balanced shards; an empty list plans none. */
export function planShards(files, durations = {}) {
  const bad = files.filter((file) => !TEST_FILE.test(file));
  if (bad.length > 0) throw new Error(`not a plain test file path: ${bad.join(', ')}`);
  const sorted = [...new Set(files)].sort((a, b) => cost(b, durations) - cost(a, durations) || a.localeCompare(b));
  const total = sorted.reduce((sum, file) => sum + cost(file, durations), 0);
  const count = Math.min(sorted.length, MAX_SHARDS, Math.max(1, Math.ceil(total / WORKERS / TARGET)));
  const shards = Array.from({ length: count }, () => ({ files: [], seconds: 0 }));
  for (const file of sorted) {
    const lightest = shards.reduce((min, shard) => (shard.seconds < min.seconds ? shard : min));
    lightest.files.push(file);
    lightest.seconds += cost(file, durations);
  }
  return shards.map((shard, index) => ({
    shard: index + 1,
    of: count,
    seconds: Math.round(shard.seconds),
    files: shard.files.sort(),
  }));
}

/** Per-file durations (seconds, ≥ 1 s) parsed from vitest's default reporter output. */
export function parseDurations(log) {
  const projects = { server: 'packages/cezar/', web: 'packages/web/', 'api-client': 'packages/api-client/', desktop: 'packages/desktop/' };
  const out = {};
  for (const raw of log.split('\n')) {
    const line = raw.replace(/\x1b\[[0-9;]*m/g, '').replace(/\^\[\[[0-9;]*m/g, '');
    const m = line.match(/[✓❯×]\s+(server|web|api-client|desktop)\s+(\S+)\s+\((\d+) tests?[^)]*\)\s+([\d.]+)(ms|s)\b/);
    if (!m) continue;
    const seconds = m[5] === 's' ? Number(m[4]) : Number(m[4]) / 1000;
    if (seconds >= 1) out[projects[m[1]] + m[2]] = Math.round(seconds * 10) / 10;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** The test files vitest would run: every one for `full`, the import-graph matches for `related`. */
async function selectFiles(tests, related) {
  const { createVitest } = await import('vitest/node');
  const options = { run: true, watch: false, passWithNoTests: true };
  if (tests === 'related') options.related = related.map((path) => resolve(root, path));
  const vitest = await createVitest('test', options);
  try {
    const specs = await vitest.getRelevantTestSpecifications();
    return [...new Set(specs.map((spec) => relative(root, spec.moduleId).split('\\').join('/')))];
  } finally {
    await vitest.close();
  }
}

/** Runs exactly `files` (repo-relative); throws when vitest does not find each of them once. */
async function runFiles(files, maxWorkers) {
  const { createVitest } = await import('vitest/node');
  const wanted = new Set(files);
  const vitest = await createVitest('test', { run: true, watch: false, passWithNoTests: false, maxWorkers });
  try {
    await vitest.standalone(); // reporters, as `vitest run` sets them up
    const all = await vitest.getRelevantTestSpecifications();
    const specs = all.filter((spec) => wanted.has(relative(root, spec.moduleId).split('\\').join('/')));
    const found = new Set(specs.map((spec) => relative(root, spec.moduleId).split('\\').join('/')));
    const missing = files.filter((file) => !found.has(file));
    if (missing.length > 0 || specs.length !== files.length) {
      throw new Error(`planned ${files.length} files, vitest found ${specs.length}; missing: ${missing.join(', ') || 'none'}`);
    }
    const result = await vitest.runTestSpecifications(specs, false);
    const failed = result.testModules.filter((module) => !module.ok()).length;
    console.error(`ran ${result.testModules.length} of ${files.length} planned files, ${failed} failed, ${result.unhandledErrors.length} unhandled errors`);
    return result.testModules.length === files.length && failed === 0 && result.unhandledErrors.length === 0;
  } finally {
    await vitest.close();
  }
}

async function main(command) {
  if (command === 'run') {
    const files = JSON.parse(process.env.FILES ?? '[]');
    if (!Array.isArray(files) || files.length === 0 || !files.every((file) => typeof file === 'string' && TEST_FILE.test(file))) {
      throw new Error('FILES must be a non-empty JSON array of test file paths');
    }
    const ok = await runFiles(files, Number(process.env.MAX_WORKERS) || undefined);
    process.exit(ok ? 0 : 1);
  }
  if (command === 'durations') {
    writeFileSync(DURATIONS, `${JSON.stringify(parseDurations(readFileSync(0, 'utf8')), null, 2)}\n`);
    return;
  }
  const tests = process.env.TESTS;
  const related = (process.env.RELATED ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
  const files = tests === 'full' || tests === 'related' ? await selectFiles(tests, related) : [];
  const shards = planShards(files, JSON.parse(readFileSync(DURATIONS, 'utf8')));
  for (const shard of shards) console.error(`shard ${shard.shard}/${shard.of}: ~${shard.seconds}s of work, ${shard.files.length} files`);
  console.log(`count=${files.length}`);
  console.log(`shards=${shards.length}`);
  console.log(`matrix=${JSON.stringify({ include: shards.map(({ shard, of, files: list }) => ({ shard, of, files: list })) })}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main(process.argv[2]);
  // vitest's server keeps handles open after close() on some platforms.
  process.exit(0);
}
