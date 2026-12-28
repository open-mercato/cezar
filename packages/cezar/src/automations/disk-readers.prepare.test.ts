import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AutomationStore } from './store.ts';
import { readProjectAutomationsFromDisk } from '../managers/routines.ts';
import { readDashboardAutomations } from '../workspace/dashboard-automations.ts';
import { automationLogRecordSchema } from './types.ts';

// Readers outside the store must decode the `action: {prepare, task}` row (spec 2026-12-15-automation-prepare-scripts § Downgrade).
const dirs: string[] = [];
afterEach(async () => Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))));

async function projectWithPrepareRow() {
  const root = await mkdtemp(join(tmpdir(), 'cezar-prepare-readers-'));
  dirs.push(root);
  const dataDir = join(root, '.ai/cezar');
  const store = AutomationStore.open(dataDir);
  const definition = store.create({
    name: 'Nightly audit', enabled: false, kind: 'schedule', schedule: { type: 'daily', hour: 4, minute: 0 },
    task: { prompt: 'Fix these: {{script.output}}', workflow: 'quick-task' },
    prepare: { run: 'scripts/audit.sh' },
  });
  return { root, dataDir, definition };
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

  it('restores a missing primary row from the mirror for both readers and respects deletion', async () => {
    const { root, dataDir, definition } = await projectWithPrepareRow();
    const primary = join(dataDir, 'automations.json');
    const original = JSON.parse(await readFile(primary, 'utf8'));
    await writeFile(primary, JSON.stringify({ ...original, automations: [] }));
    expect(readProjectAutomationsFromDisk(dataDir).definitions[0]).toMatchObject({ id: definition.id, prepare: definition.prepare });
    expect((await readDashboardAutomations(root)).automations[0]).toMatchObject({ id: definition.id });

    await writeFile(primary, JSON.stringify({ ...original, automations: [], tombstones: { [definition.id]: new Date().toISOString() } }));
    expect(readProjectAutomationsFromDisk(dataDir).definitions).toEqual([]);
    expect((await readDashboardAutomations(root)).automations).toEqual([]);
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

  it('parses the list log once per file version and detects appends and compaction from another store', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cezar-list-log-'));
    dirs.push(root);
    const store = AutomationStore.open(root);
    const peer = AutomationStore.open(root);
    const parse = vi.spyOn(automationLogRecordSchema, 'safeParse');
    try {
      const row = { automationId: 'audit', revision: 1, result: 'nothing-to-do' as const };
      peer.appendLog(row);
      const cutoff = '2026-09-08T00:00:00.000Z';
      expect(store.listLogRows(['audit'], cutoff).latestById.get('audit')).toHaveLength(1);
      expect(store.listLogRows(['audit'], cutoff).statsRows).toHaveLength(1);
      expect(parse).toHaveBeenCalledTimes(1);
      peer.appendLog(row);
      expect(store.listLogRows(['audit'], cutoff).statsRows).toHaveLength(2);
      expect(parse).toHaveBeenCalledTimes(3);
      peer.compact();
      parse.mockClear();
      expect(store.listLogRows(['audit'], cutoff).statsRows).toHaveLength(2);
      expect(parse).toHaveBeenCalledTimes(2);
    } finally { parse.mockRestore(); }
  });
});
