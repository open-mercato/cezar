// Adds what the branch-list spec needs to a `full` new-view fixture home (synthetic data only):
// a long goal chat to scroll, and one question card whose asset is a page a branch's task wrote.
// Run with CEZ_HOME set to that home: tsx seed.mts (outside the web typecheck: it imports the service)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { GoalsStore } from '../../../cezar/src/managers/goals-store.ts';

export const GOAL_TITLE = 'Ship checkout v2';
const MANAGER = 'delivery';

const store = new GoalsStore();
const goal = store.list(MANAGER).find((candidate) => candidate.title === GOAL_TITLE);
if (!goal) throw new Error(`seed: no "${GOAL_TITLE}" goal in ${MANAGER}`);
const ref = goal.taskRefs[0];
if (!ref) throw new Error('seed: the goal has no task');

// The task's project root, from the registry the fixture wrote.
const config = JSON.parse(readFileSync(join(process.env.CEZ_HOME!, 'config.json'), 'utf8')) as { projects: Array<{ id: string; root: string }> };
const root = config.projects.find((project) => project.id === ref.projectId)?.root;
if (!root) throw new Error(`seed: project ${ref.projectId} is not registered`);
const artifacts = join(root, '.ai/cezar/artifacts', ref.runId);
mkdirSync(artifacts, { recursive: true });
writeFileSync(join(artifacts, 'layouts.html'), '<!doctype html><title>Layouts</title><h1 id="variant-a">Variant A</h1><h1 id="variant-b">Variant B</h1>\n');

let seq = Math.max(0, ...store.allMessages(MANAGER, goal.id).map((message) => message.seq)) + 1;
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
for (let index = 0; index < 40; index += 1) {
  store.persistMessage(MANAGER, goal.id, {
    id: randomUUID(), seq: seq++, at: at(120 - index), kind: 'user', text: `Synthetic note ${index + 1} about the checkout rollout.`,
  } as never);
}
store.persistMessage(MANAGER, goal.id, {
  id: randomUUID(), seq: seq++, at: at(1), kind: 'assistant', turn: 'chat', streaming: false, commands: [],
  text: 'One layout call before I continue.',
  ask: {
    id: 'layout-pick',
    assets: [{ file: 'layouts.html', task: `${ref.projectId}/${ref.runId}`, label: 'Design page' }],
    questions: [{ header: 'Layout', question: 'Which checkout layout should ship?', options: [{ label: 'A: Two columns', view: 'variant-a' }, { label: 'B: One column', view: 'variant-b' }] }],
  },
} as never);
console.log(`seeded goal ${MANAGER}/${goal.id}`);
