#!/usr/bin/env tsx
/**
 * Seeds a throwaway CEZ_HOME for clicking through the new workspaces-and-goals view offline
 * (`.ai/specs/2026-11-26-manager-workspace/FIXTURES.md`):
 *
 *   tsx packages/cezar/scripts/new-view-fixtures.ts --home <dir> --scenario full|existing|first|large [--force]
 *
 * `large` sizes a workspace like a long-lived real one (many goals, hundreds of tasks each, long
 * threads) for timing goal and task loads; see `new-view-fixtures/large.ts`.
 *
 * Never writes the real ~/.cezar; `--force` only wipes a directory this script seeded before.
 */
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const MARKER = '.new-view-fixtures';
const SCENARIOS = ['full', 'existing', 'first', 'large'] as const;
type Scenario = (typeof SCENARIOS)[number];

function fail(message: string): never {
  console.error(`new-view-fixtures: ${message}`);
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    home: { type: 'string' },
    scenario: { type: 'string', default: 'full' },
    force: { type: 'boolean', default: false },
  },
});

if (!values.home) fail('--home <dir> is required');
const scenario = values.scenario as Scenario;
if (!SCENARIOS.includes(scenario)) fail(`--scenario must be one of ${SCENARIOS.join(', ')}`);

const home = resolve(values.home);
const real = (path: string) => (existsSync(path) ? realpathSync(path) : path);
const realCezarHome = real(join(homedir(), '.cezar'));
if (real(home) === realCezarHome || real(home).startsWith(`${realCezarHome}/`) || real(home) === real(homedir())) {
  fail(`refusing to seed ${home}: that is your real cezar home (or your home directory)`);
}
if (existsSync(home) && readdirSync(home).length > 0) {
  if (!values.force) fail(`${home} is not empty; pass --force to replace an earlier fixture home`);
  if (!existsSync(join(home, MARKER))) fail(`${home} is not empty and was not seeded by this script; refusing even with --force`);
  rmSync(home, { recursive: true, force: true });
}
mkdirSync(home, { recursive: true });
writeFileSync(join(home, MARKER), `${JSON.stringify({ scenario, seededAt: new Date().toISOString() })}\n`);

// Every cezar path resolves through cezarHomeDir(), which reads CEZ_HOME at call time.
process.env.CEZ_HOME = home;

const { GoalsStore } = await import('../src/managers/goals-store.ts');
const { ManagerStore } = await import('../src/managers/store.ts');
const { createRepo, toMessages, writeAutomations, writeGoals, writeManagers, writeRuns } = await import('./new-view-fixtures/write.ts');
const { BOOT_PROJECT, PROJECT_NAMES, buildAutomations, buildGoals, buildManagers, buildRuns, buildSmallGoalChat, buildSplit } = await import(
  './new-view-fixtures/scenarios.ts'
);

const projectsDir = join(home, 'projects');
const summary: string[] = [];

if (scenario === 'large') {
  const { seedLarge } = await import('./new-view-fixtures/large.ts');
  const repos = [];
  for (let i = 1; i <= 8; i += 1) repos.push(await createRepo(projectsDir, `project-${i}`, true));
  const seeded = seedLarge(repos);
  summary.push(...seeded.lines, `first goal: /api/v1/workspace/managers/${seeded.managerId}/goals/${seeded.goalIds[0]}`);
  finish(repos.at(-1)!.root);
} else if (scenario === 'first') {
  // An empty home: the dev server registers the one repo it boots in, like a first `cezar` run.
  const repo = await createRepo(projectsDir, 'my-app', false);
  summary.push(`repo ${repo.root} (unregistered; the server registers it on boot)`);
  finish(repo.root);
} else {
  const projects: Record<string, Awaited<ReturnType<typeof createRepo>>> = {};
  for (const name of PROJECT_NAMES) projects[name] = await createRepo(projectsDir, name, true);

  const { byProject, ids } = buildRuns(projects);
  for (const name of PROJECT_NAMES) {
    writeRuns(projects[name]!, byProject[name] ?? []);
    summary.push(`${projects[name]!.id}: ${(byProject[name] ?? []).length} tasks`);
  }

  const automations = buildAutomations(ids, scenario);
  for (const [name, list] of Object.entries(automations)) {
    writeAutomations(projects[name]!, list);
    summary.push(`${projects[name]!.id}: ${list.length} automation(s)`);
  }

  const managerStore = new ManagerStore();
  const managers = buildManagers(ids, projects, scenario);
  writeManagers(managerStore, managers);
  summary.push(`workspaces: ${managers.map((m) => m.manager.id).join(', ')}`);

  if (scenario === 'full') {
    const goalsStore = new GoalsStore();
    for (const [managerId, goals] of Object.entries(buildGoals(ids, projects))) {
      const goalIds = writeGoals(goalsStore, managerId, goals);
      summary.push(`${managerId}: ${goalIds.length} goals (${goalIds.join(', ')})`);
    }
    // One pending split (AI-SORTING.md §3), so a goal's reply line shows it live.
    const goalIdOf = (title: string) => goalsStore.list('delivery').find((goal) => goal.title === title)?.id ?? fail(`no delivery goal "${title}"`);
    const [split] = toMessages([buildSplit(ids, goalIdOf)]);
    managerStore.persistMessage('delivery', { ...split!, seq: managerStore.nextSeq('delivery') });
    summary.push('delivery: one pending split on Ship checkout v2');
    // A question in a small one-off goal beside the other goal's own (item-cfec0d): For you lists both.
    const small = goalsStore.create('delivery', { title: 'Bump the footer year', kind: 'once' }, new Date().toISOString());
    for (const message of toMessages(buildSmallGoalChat())) goalsStore.persistMessage('delivery', small.id, message);
    summary.push('delivery: one open question in Bump the footer year');
    // A user who already works in goals has had their first visit: `/w` opens a workspace, and More ›
    // First-visit setup can still show the review.
    writeFileSync(join(home, 'new-view-setup.json'), `${JSON.stringify({ version: 1, status: 'fresh', at: new Date().toISOString(), created: [] })}\n`);
    summary.push('first-visit setup: already done (fresh)');
  } else {
    summary.push('goals: none (onboarding / migration)');
    // The migration sort's canned model answer (dry run): NEW_VIEW_SORT=unsure for a shaky one, =noai for none.
    const sortMode = process.env.NEW_VIEW_SORT ?? 'sure';
    if (sortMode !== 'noai') {
      const { buildSortAnswer } = await import('./new-view-fixtures/sort-answer.ts');
      const projectIds = Object.fromEntries(PROJECT_NAMES.map((name) => [name, projects[name]!.id]));
      mkdirSync(join(home, 'migrations'), { recursive: true });
      writeFileSync(join(home, 'migrations', 'dry-run-answer.json'), `${JSON.stringify(buildSortAnswer(ids, projectIds, sortMode === 'unsure' ? 'unsure' : 'sure'), null, 2)}\n`);
    }
    summary.push(`migration sort: ${sortMode === 'noai' ? 'no canned answer (guess by project)' : `canned ${sortMode} answer`}`);
  }
  finish(projects[BOOT_PROJECT]!.root);
}

function finish(bootRepo: string): void {
  writeFileSync(join(home, MARKER), `${JSON.stringify({ scenario, seededAt: new Date().toISOString(), bootRepo })}\n`);
  console.log(`seeded "${scenario}" into ${home}`);
  for (const line of summary) console.log(`  ${line}`);
  console.log(`boot repo: ${bootRepo}`);
  console.log(`run: CEZ_HOME=${home} CEZ_DRY_RUN=1 npm run dev:server -- --repo ${bootRepo}`);
}
