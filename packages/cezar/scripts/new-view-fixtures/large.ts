// The `large` scenario: a workspace sized like a long-lived real one, for timing goal and task loads.
// Synthetic text only. Sizes are env-tunable: LARGE_GOALS, LARGE_TASKS_PER_GOAL, LARGE_CHAT, LARGE_SPARE_RUNS.
import { appendFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Goal, ManagerMessage } from '@open-mercato/cezar-contract';
import { GoalsStore } from '../../src/managers/goals-store.ts';
import { ManagerStore } from '../../src/managers/store.ts';
import type { RunRecord } from '../../src/runs/store.ts';
import { ago, buildRun, D, H, toMessages, writeManagers, writeRuns, type FixtureProject, type MessageSpec, type TaskVariant } from './write.ts';

const num = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
};

// About 5% live, as in a long-lived workspace; the rest settled.
const SETTLED: TaskVariant[] = ['done', 'done', 'done', 'done', 'review', 'failed', 'cancelled'];
const LIVE: TaskVariant[] = ['running', 'waiting-answer', 'queued'];
// A heavy user often has an account in a usage-limit hold: a few tasks wait on its reset.
const variantOf = (n: number): TaskVariant =>
  n % 400 === 13 ? 'usage-limit' : n % 20 === 7 ? LIVE[(n / 20 | 0) % LIVE.length]! : SETTLED[n % SETTLED.length]!;
const WORDS = ['parser', 'cache', 'checkout', 'search', 'export', 'billing', 'session', 'upload', 'report', 'sync', 'queue', 'index'];
const word = (i: number) => WORDS[i % WORDS.length]!;
const sentence = (i: number) =>
  `Step ${i}: looked at the ${word(i)} module and the ${word(i + 3)} tests. ` +
  `The change keeps the ${word(i + 5)} path as it was and adds a guard for empty input. ` +
  'Next I will run the related tests and report back with the numbers.';
// Real replies run to a few KB; real task prompts and records to about 12 KB.
const paragraph = (i: number) => Array.from({ length: 10 }, (_, k) => sentence(i + k)).join('\n\n');
const prompt = (i: number) => Array.from({ length: 40 }, (_, k) => sentence(i + k)).join('\n');

export interface LargeSummary {
  managerId: string;
  goalIds: string[];
  lines: string[];
}

export function seedLarge(projects: FixtureProject[]): LargeSummary {
  const goals = num('LARGE_GOALS', 30);
  const perGoal = num('LARGE_TASKS_PER_GOAL', 200);
  const chat = num('LARGE_CHAT', 1500);
  const spare = num('LARGE_SPARE_RUNS', 400);
  const lines: string[] = [];

  // Runs: every goal's tasks spread over the projects, plus unassigned ones.
  const byProject = new Map<string, RunRecord[]>(projects.map((p) => [p.id, []]));
  const goalTasks: { projectId: string; runId: string }[][] = [];
  let n = 0;
  const addRun = (projectId: string, title: string) => {
    const id = randomUUID();
    const variant = variantOf(n);
    const pr = n % 3 === 0 ? { number: 1000 + n, repo: `acme/${projectId}` } : undefined;
    const run = buildRun({ key: id, project: projectId, title, variant, age: (n % 600) * 30 + 5, ...(pr ? { pr } : {}), costUsd: 0.5 }, id);
    byProject.get(projectId)!.push({ ...run, task: prompt(n), systemPrompt: paragraph(n + 1) });
    n += 1;
    return id;
  };
  for (let g = 0; g < goals; g += 1) {
    const refs: { projectId: string; runId: string }[] = [];
    for (let t = 0; t < perGoal; t += 1) {
      const projectId = projects[(g + t) % projects.length]!.id;
      refs.push({ projectId, runId: addRun(projectId, `Goal ${g + 1} task ${t + 1}: update the ${word(t)} module`) });
    }
    goalTasks.push(refs);
  }
  for (let s = 0; s < spare; s += 1) addRun(projects[s % projects.length]!.id, `Loose task ${s + 1}: tidy the ${word(s)} code`);
  for (const project of projects) {
    // Within the default retention (300 kept, 500 archived): past it, boot pruning rewrites the fixture.
    const runs = byProject.get(project.id)!.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    let kept = 0;
    for (const run of runs) {
      if (['queued', 'running', 'waiting'].includes(run.status)) continue;
      if (kept < 280) kept += 1;
      else run.archived = true;
    }
    if (runs.filter((run) => run.archived).length > 500) throw new Error(`${project.id}: more runs than retention keeps; lower LARGE_* sizes`);
    writeRuns(project, runs);
    lines.push(`${project.id}: ${byProject.get(project.id)!.length} tasks`);
  }

  const managerId = 'large';
  const managerStore = new ManagerStore();
  const managerChat: MessageSpec[] = [];
  for (let i = 0; i < chat; i += 1) {
    managerChat.push(i % 2 === 0
      ? { age: (chat - i) * 10, kind: 'user', text: `Question ${i}: how is the ${word(i)} work going?` }
      : { age: (chat - i) * 10, kind: 'assistant', turn: 'chat', commands: [], streaming: false, text: paragraph(i) });
  }
  writeManagers(managerStore, [{
    manager: { id: managerId, name: 'Large workspace', avatar: 1, runner: 'claude', cronMinutes: 0, followUp: true, jobs: [], instructions: 'Keep the synthetic goals moving.', projects: projects.map((p) => p.id), age: 120 * D },
    memory: [],
    messages: managerChat,
  }]);

  // Goals: one bulk write of goals.json (linking one task at a time rewrites the file per link).
  const store = new GoalsStore();
  const goalIds: string[] = [];
  for (let g = 0; g < goals; g += 1) {
    const goal = store.create(managerId, { title: `Synthetic goal ${g + 1}`, purpose: `Improve the ${word(g)} area end to end.`, kind: 'once' }, ago(100 * D - g * H));
    goalIds.push(goal.id);
  }
  const at = ago(1);
  store.mutate(managerId, (all) => all.map((goal): Goal => {
    const g = goalIds.indexOf(goal.id);
    if (g === -1) return goal;
    const refs = goalTasks[g]!;
    const mine = Array.from({ length: Math.min(24, refs.length) }, (_, i) => ({
      id: `item-${g.toString(16).padStart(2, '0')}${i.toString(16).padStart(4, '0')}`,
      title: `Checklist item ${i + 1} of goal ${g + 1}`,
      done: i % 3 === 0,
      ...(i % 4 === 0 ? { task: refs[i * 2]! } : {}),
      addedBy: 'manager' as const,
      addedAt: ago(50 * D - i * H),
    }));
    return {
      ...goal,
      taskRefs: refs.map((ref, i) => ({ ...ref, linkedAt: ago(90 * D - i * 10) })),
      checklist: { ...goal.checklist, mine },
      updatedAt: at,
    };
  }));

  // A long-lived workspace already follows its checklist tasks: boot has nothing to catch up.
  const linked = store.list(managerId).flatMap((goal) => goal.checklist?.mine ?? []).flatMap((item) => (item.task ? [item.task] : []));
  managerStore.updateState(managerId, (state) => ({
    ...state,
    follows: { ...state.follows, ...Object.fromEntries(linked.map((task) => [`${task.projectId}/${task.runId}`, { at: ago(40 * D) }])) },
  }));

  // Goal threads: long chats with task cards, as a busy goal collects.
  for (let g = 0; g < goals; g += 1) {
    const refs = goalTasks[g]!;
    const specs: MessageSpec[] = [];
    for (let i = 0; i < chat; i += 1) {
      const ref = refs[i % refs.length]!;
      specs.push(i % 3 === 0
        ? { age: (chat - i) * 5 + 1, kind: 'user', text: `Note ${i}: please look at the ${word(i)} task next.` }
        : { age: (chat - i) * 5 + 1, kind: 'assistant', turn: 'chat', commands: [], streaming: false, text: `${paragraph(i)}\n\nStarted [[task:${ref.projectId}/${ref.runId}]].` });
    }
    const dir = store.goalDir(managerId, goalIds[g]!);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const messages: ManagerMessage[] = toMessages(specs);
    appendFileSync(join(dir, 'chat.ndjson'), `${messages.map((m) => JSON.stringify(m)).join('\n')}\n`, { mode: 0o600 });
  }
  lines.push(`${managerId}: ${goals} goals × ${perGoal} tasks, ${chat}-message threads (goal and workspace)`);
  void H;
  return { managerId, goalIds, lines };
}
