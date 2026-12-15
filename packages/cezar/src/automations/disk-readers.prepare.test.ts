import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AutomationStore } from './store.ts';
import { readProjectAutomationsFromDisk } from '../managers/routines.ts';
import { readDashboardAutomations } from '../workspace/dashboard-automations.ts';

// Readers outside the store must decode the `action: {prepare, task}` row (spec 2026-12-15-automation-prepare-scripts § Downgrade).
const dirs: string[] = [];
afterEach(async () => Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))));

async function projectWithPrepareRow() {
  const root = await mkdtemp(join(tmpdir(), 'cezar-prepare-readers-'));
  dirs.push(root);
  const dataDir = join(root, '.ai/cezar');
  const store = AutomationStore.open(dataDir);
  store.create({
    name: 'Nightly audit', enabled: false, kind: 'schedule', schedule: { type: 'daily', hour: 4, minute: 0 },
    task: { prompt: 'Fix these: {{script.output}}', workflow: 'quick-task' },
    prepare: { run: 'scripts/audit.sh' },
  });
  return { root, dataDir };
}

describe('disk readers and prepare rows', () => {
  it('the manager snapshot reader restores the task of a prepare row', async () => {
    const { dataDir } = await projectWithPrepareRow();
    const [definition] = readProjectAutomationsFromDisk(dataDir).definitions;
    expect(definition?.task.prompt).toBe('Fix these: {{script.output}}');
    expect(definition?.prepare?.run).toBe('scripts/audit.sh');
  });

  it('the dashboard reader parses a prepare row', async () => {
    const { root } = await projectWithPrepareRow();
    const dashboard = await readDashboardAutomations(root);
    expect(dashboard.automations).toHaveLength(1);
  });
});

describe('AutomationStore.logsSince', () => {
  it('returns every row since the cutoff, past the 100-row page cap', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cezar-logs-since-'));
    dirs.push(root);
    const store = AutomationStore.open(root);
    store.appendLog({ automationId: 'a', revision: 1, result: 'nothing-to-do', ts: '2026-09-01T00:00:00.000Z' });
    for (let hour = 0; hour < 168; hour++) {
      store.appendLog({ automationId: 'a', revision: 1, result: 'nothing-to-do', ts: new Date(Date.parse('2026-09-08T00:00:00Z') + hour * 3_600_000).toISOString() });
    }
    expect(store.logs({ automationId: 'a' })).toHaveLength(100);
    expect(store.logsSince('2026-09-08T00:00:00.000Z')).toHaveLength(168);
  });
});
