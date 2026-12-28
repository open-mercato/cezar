import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// scripts/ci-plan-tests.mjs sizes and balances ci.yml's unit shards. A wrong plan drops files from
// every shard (green and untested) or pays for runners a small PR does not need.

const root = new URL('../../../../', import.meta.url);
type Shard = { shard: number; of: number; seconds: number; files: string[] };
const { planShards, parseDurations, DEFAULT, OVERHEAD, WORKERS, TARGET, MAX_SHARDS } = (await import(
  new URL('scripts/ci-plan-tests.mjs', root).href
)) as {
  planShards: (files: string[], durations?: Record<string, number>) => Shard[];
  parseDurations: (log: string) => Record<string, number>;
  DEFAULT: number;
  OVERHEAD: number;
  WORKERS: number;
  TARGET: number;
  MAX_SHARDS: number;
};
const files = (n: number, prefix = 'packages/web/src/x') => Array.from({ length: n }, (_, i) => `${prefix}${i}.test.ts`);
const listed = (shards: Shard[]) => shards.flatMap((s) => s.files);

describe('ci unit-test plan', () => {
  it('plans nothing for no files', () => {
    expect(planShards([])).toEqual([]);
  });

  it('gives a small change one shard', () => {
    const shards = planShards(files(13));
    expect(shards).toHaveLength(1);
    expect(shards[0]).toMatchObject({ shard: 1, of: 1 });
    expect(listed(shards).sort()).toEqual(files(13).sort());
  });

  it('sizes the shard count by expected time, capped', () => {
    const perShard = WORKERS * TARGET;
    const n = Math.ceil((perShard * 3) / (DEFAULT + OVERHEAD));
    expect(planShards(files(n))).toHaveLength(3);
    expect(planShards(files(5000))).toHaveLength(MAX_SHARDS);
    expect(planShards(files(2), { [files(2)[0]!]: 10_000 })).toHaveLength(2);
  });

  it('runs every file exactly once and balances by duration', () => {
    const all = files(400);
    const durations = { [all[0]!]: 80, [all[1]!]: 45, [all[2]!]: 44 };
    const shards = planShards([...all, all[0]!], durations);
    expect(listed(shards).sort()).toEqual([...all].sort());
    const loads = shards.map((s) => s.seconds);
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(80 + OVERHEAD + 1);
    const heavy = shards.filter((s) => [all[0], all[1], all[2]].some((f) => s.files.includes(f!)));
    expect(new Set(heavy.map((s) => s.shard)).size).toBe(3);
  });

  it('refuses paths that are not plain test files', () => {
    for (const bad of ['packages/web/src/a b.test.ts', 'packages/web/src/x.ts', "packages/web/src/x'.test.ts", 'packages/web/src/$(x).test.ts'])
      expect(() => planShards([bad]), bad).toThrow(/not a plain test file path/);
  });

  it('parses per-file durations from a vitest log and keeps the committed list valid', () => {
    const log = [
      '2026-01-01T00:00:00Z  \x1b[32m✓\x1b[39m server src/a.test.ts (3 tests) 2510ms',
      '2026-01-01T00:00:00Z  ^[[32m✓^[[39m web src/b.test.tsx (1 test | 1 skipped) 1.5s',
      '2026-01-01T00:00:00Z  ✓ web src/fast.test.ts (2 tests) 12ms',
    ].join('\n');
    expect(parseDurations(log)).toEqual({ 'packages/cezar/src/a.test.ts': 2.5, 'packages/web/src/b.test.tsx': 1.5 });
    const committed = JSON.parse(readFileSync(new URL('scripts/ci-test-durations.json', root), 'utf8')) as Record<string, number>;
    expect(Object.keys(committed).length).toBeGreaterThan(0);
    for (const [path, seconds] of Object.entries(committed)) {
      expect(seconds, path).toBeGreaterThan(0);
      expect(path, path).toMatch(/\.test\.(ts|tsx|mjs)$/);
    }
    // A stale entry only skews the balance; most must still exist.
    const present = Object.keys(committed).filter((path) => existsSync(new URL(path, root))).length;
    expect(present / Object.keys(committed).length).toBeGreaterThan(0.9);
  });
});
