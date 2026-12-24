import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routineIdOf } from '@open-mercato/cezar-contract';
import { GoalsStore } from './goals-store.ts';

/** Makes every goals.json write throw, as a read-only home does. */
const failGoalWrites = vi.hoisted(() => ({ on: false }));
vi.mock('../workspace/config.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../workspace/config.ts')>();
  return {
    ...actual,
    atomicWriteJsonSync: (path: string, value: unknown) => {
      if (failGoalWrites.on && path.endsWith('goals.json')) throw new Error('EROFS: read-only file system');
      return actual.atomicWriteJsonSync(path, value);
    },
  };
});
import { memoryResponse, readMemory, setMemoryEntry, writeMemory } from './memory.ts';

describe('GoalsStore', () => {
  let home: string;
  let prevHome: string | undefined;
  let store: GoalsStore;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-goals-store-'));
    prevHome = process.env.CEZ_HOME;
    process.env.CEZ_HOME = home;
    store = new GoalsStore(() => {});
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
  });

  it('tells its owner after every write, so open goal pages can refresh', () => {
    const changed: string[] = [];
    const watched = new GoalsStore(() => {}, (managerId) => changed.push(managerId));
    const goal = watched.create('m1', { title: 'Ship it' }, '2026-12-01T10:00:00Z');
    watched.linkTask('m1', goal.id, { projectId: 'p1', runId: 'r1' }, '2026-12-01T10:01:00Z');
    watched.unlinkTask('m1', goal.id, 'p1', 'r1', '2026-12-01T10:02:00Z');
    watched.update('m1', goal.id, { title: 'Ship it now' }, '2026-12-01T10:03:00Z');
    watched.remove('m1', goal.id);
    expect(changed).toEqual(['m1', 'm1', 'm1', 'm1', 'm1']);
    // Reads tell nobody.
    watched.list('m1');
    expect(changed).toHaveLength(5);
  });

  describe('retiring the old Quick tasks goal', () => {
    const at = '2026-12-04T10:00:00Z';
    const legacy = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
      id, managerId: 'm1', title, kind: 'ongoing', status: 'active', taskRefs: [], routineRefs: [], createdAt: at, updatedAt: at, ...extra,
    });
    const writeLegacy = (goals: unknown[]) => {
      mkdirSync(join(home, 'managers', 'm1'), { recursive: true });
      writeFileSync(join(home, 'managers', 'm1', 'goals.json'), JSON.stringify({ version: 1, goals }));
    };

    it('drops it once, leaving its tasks and routines unfiled and keeping its chat on disk', () => {
      writeLegacy([
        legacy('quick-tasks', 'Quick tasks', {
          taskRefs: [{ projectId: 'p1', runId: 'r1', linkedAt: at }],
          routineRefs: [{ kind: 'manager-job', jobId: 'j1', linkedAt: at }],
        }),
        legacy('ship-it', 'Ship it', { kind: 'once' }),
      ]);
      const chatDir = join(home, 'managers', 'm1', 'goals', 'quick-tasks');
      mkdirSync(chatDir, { recursive: true });
      writeFileSync(join(chatDir, 'chat.ndjson'), '');

      expect(store.list('m1').map((goal) => goal.id)).toEqual(['ship-it']);
      expect(existsSync(chatDir)).toBe(false);
      expect(readdirSync(join(home, 'managers', 'm1', 'goals')).some((name) => name.startsWith('quick-tasks.retired-'))).toBe(true);
      expect(JSON.parse(readFileSync(join(home, 'managers', 'm1', 'goals.json'), 'utf8')).quickTasksRetired).toBe(true);
    });

    it('retires one titled Quick tasks from before the id was pinned', () => {
      writeLegacy([legacy('quick-tasks-2', 'Quick tasks'), legacy('ship-it', 'Ship it')]);
      expect(store.list('m1').map((goal) => goal.id)).toEqual(['ship-it']);
    });

    it('retires it when the first touch after upgrade is a write', () => {
      writeLegacy([legacy('quick-tasks', 'Quick tasks'), legacy('ship-it', 'Ship it')]);
      store.create('m1', { title: 'Bump the footer year', kind: 'once' }, at);
      const file = JSON.parse(readFileSync(join(home, 'managers', 'm1', 'goals.json'), 'utf8'));
      expect(file.goals.map((goal: { id: string }) => goal.id)).toEqual(['ship-it', 'bump-the-footer-year']);
      expect(file.quickTasksRetired).toBe(true);
    });

    it('keeps the goal and its chat, unstamped, when its chat cannot be moved aside, and retires it later', () => {
      writeLegacy([legacy('quick-tasks', 'Quick tasks'), legacy('ship-it', 'Ship it')]);
      const goalsDir = join(home, 'managers', 'm1', 'goals');
      const chatDir = join(goalsDir, 'quick-tasks');
      mkdirSync(chatDir, { recursive: true });
      writeFileSync(join(chatDir, 'chat.ndjson'), '');
      // A non-empty directory already at the target name makes the rename fail.
      vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
      const blocker = join(goalsDir, 'quick-tasks.retired-1700000000000');
      mkdirSync(blocker, { recursive: true });
      writeFileSync(join(blocker, 'keep'), '');
      const warn = vi.fn();
      const failing = new GoalsStore(warn);

      expect(failing.list('m1').map((goal) => goal.id)).toEqual(['quick-tasks', 'ship-it']);
      failing.create('m1', { title: 'Bump the footer year' }, at);
      const file = JSON.parse(readFileSync(join(home, 'managers', 'm1', 'goals.json'), 'utf8'));
      expect(file.quickTasksRetired).toBeUndefined();
      expect(file.goals.map((goal: { id: string }) => goal.id)).toContain('quick-tasks');
      expect(existsSync(join(chatDir, 'chat.ndjson'))).toBe(true);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not retire the Quick tasks goal'));

      vi.mocked(Date.now).mockReturnValue(1_700_000_000_001);
      expect(new GoalsStore(() => {}).list('m1').map((goal) => goal.id)).toEqual(['ship-it', 'bump-the-footer-year']);
      expect(existsSync(chatDir)).toBe(false);
      expect(JSON.parse(readFileSync(join(home, 'managers', 'm1', 'goals.json'), 'utf8')).quickTasksRetired).toBe(true);
      vi.restoreAllMocks();
    });

    it('stops retrying on reads when goals.json cannot be written, and the next write finishes it', () => {
      writeLegacy([legacy('quick-tasks', 'Quick tasks'), legacy('ship-it', 'Ship it')]);
      const chatDir = join(home, 'managers', 'm1', 'goals', 'quick-tasks');
      mkdirSync(chatDir, { recursive: true });
      const warn = vi.fn();
      const readOnly = new GoalsStore(warn);
      const mutate = vi.spyOn(readOnly, 'mutate');
      failGoalWrites.on = true;
      try {
        expect(readOnly.list('m1').map((goal) => goal.id)).toEqual(['quick-tasks', 'ship-it']);
        expect(readOnly.list('m1').map((goal) => goal.id)).toEqual(['quick-tasks', 'ship-it']);
        expect(mutate).toHaveBeenCalledTimes(1);
        expect(existsSync(chatDir)).toBe(false);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not retire the Quick tasks goal'));
      } finally {
        failGoalWrites.on = false;
      }
      readOnly.create('m1', { title: 'Bump the footer year' }, at);
      const file = JSON.parse(readFileSync(join(home, 'managers', 'm1', 'goals.json'), 'utf8'));
      expect(file.goals.map((goal: { id: string }) => goal.id)).toEqual(['ship-it', 'bump-the-footer-year']);
      expect(file.quickTasksRetired).toBe(true);
    });

    it('never gives a new goal the id of a goal directory left on disk', () => {
      store.create('m1', { title: 'Ship it' }, at);
      mkdirSync(join(home, 'managers', 'm1', 'goals', 'quick-tasks'), { recursive: true });
      expect(store.create('m1', { title: 'Quick tasks' }, at).id).not.toBe('quick-tasks');
    });

    it('never touches a goal of that name made after the change', () => {
      store.create('m1', { title: 'Ship it' }, at);
      const made = store.create('m1', { title: 'Quick tasks' }, at);
      expect(made.id).toBe('quick-tasks');
      expect(new GoalsStore(() => {}).list('m1').map((goal) => goal.id)).toEqual(['ship-it', 'quick-tasks']);
    });
  });

  it('reuses the parsed goals while goals.json is unchanged, and reads every write, its own or another process\'s', () => {
    const goal = store.create('m1', { title: 'Ship it' }, '2026-12-01T10:00:00Z');
    const first = store.get('m1', goal.id);
    expect(store.get('m1', goal.id)).toBe(first);
    // Another store (the CLI, another cezar) writes the same file.
    new GoalsStore(() => {}).update('m1', goal.id, { title: 'Ship it now' }, '2026-12-01T10:01:00Z');
    expect(store.get('m1', goal.id)?.title).toBe('Ship it now');
    store.linkTask('m1', goal.id, { projectId: 'p1', runId: 'r1' }, '2026-12-01T10:02:00Z');
    expect(store.get('m1', goal.id)?.taskRefs.map((ref) => ref.runId)).toEqual(['r1']);
    // A goal handed out is never written through: it is frozen while tests run.
    expect(() => { (store.get('m1', goal.id) as { title: string }).title = 'changed'; }).toThrow(TypeError);
    rmSync(join(home, 'managers', 'm1', 'goals.json'));
    expect(store.list('m1')).toEqual([]);
  });

  it('creates, lists, updates, and deletes goals with unique slug ids', () => {
    const g1 = store.create('m1', { title: 'Ship checkout redesign', purpose: 'One-page checkout' }, '2026-12-01T10:00:00Z');
    const g2 = store.create('m1', { title: 'Ship checkout redesign', kind: 'ongoing' }, '2026-12-01T10:01:00Z');

    expect(g1.id).toBe('ship-checkout-redesign');
    expect(g2.id).not.toBe(g1.id);
    expect(g1.kind).toBe('once');
    expect(g2.kind).toBe('ongoing');
    expect(store.list('m1')).toHaveLength(2);

    const updated = store.update(
      'm1',
      g1.id,
      { title: 'Ship checkout v2', settings: { mergeProposals: 'chip' }, projects: ['storefront'] },
      '2026-12-01T10:05:00Z',
    );
    expect(updated?.title).toBe('Ship checkout v2');
    expect(updated?.settings?.mergeProposals).toBe('chip');
    expect(updated?.projects).toEqual(['storefront']);

    expect(store.remove('m1', g1.id)).toBe(true);
    expect(store.get('m1', g1.id)).toBeUndefined();
    expect(store.list('m1')).toHaveLength(1);
  });

  it('keeps the latest job attempt on an existing task link across restarts', () => {
    const at = '2026-12-01T10:00:00.000Z';
    const retry = '2026-12-01T11:00:00.000Z';
    const goal = store.create('m1', { title: 'Review requests', kind: 'ongoing' }, at);
    const ref = { projectId: 'sample', runId: 'review' };
    const job = { id: 'check-reviews', requestedAt: at };
    store.linkTask('m1', goal.id, ref, at, job);
    store.linkTask('m1', goal.id, ref, retry, { ...job, requestedAt: retry });
    store.linkTask('m1', goal.id, ref, retry, job);
    store.linkTask('m1', goal.id, ref, retry);
    expect(new GoalsStore(() => {}).get('m1', goal.id)?.taskRefs).toEqual([
      { ...ref, linkedAt: at, job: { ...job, requestedAt: retry } },
    ]);
  });

  it('stores a goal color, keeps it across other edits, clears it on null, and reads an unknown one as the default', () => {
    const goal = store.create('m1', { title: 'Tint me' }, '2026-12-01T10:00:00Z');
    expect(store.update('m1', goal.id, { color: 'violet' }, '2026-12-01T10:01:00Z')?.color).toBe('violet');
    expect(store.update('m1', goal.id, { title: 'Still tinted' }, '2026-12-01T10:02:00Z')?.color).toBe('violet');
    expect(store.update('m1', goal.id, { color: null }, '2026-12-01T10:03:00Z')).not.toHaveProperty('color');

    const path = join(home, 'managers', 'm1', 'goals.json');
    const file = JSON.parse(readFileSync(path, 'utf8')) as { goals: Record<string, unknown>[] };
    file.goals[0]!.color = 'from-a-newer-cezar';
    writeFileSync(path, JSON.stringify(file));
    const read = store.get('m1', goal.id);
    expect(read?.title).toBe('Still tinted');
    expect(read?.color).toBeUndefined();
  });

  it('moves task and routine links cleanly between goals in the same workspace', () => {
    const g1 = store.create('m1', { title: 'Goal A' }, '2026-12-01T10:00:00Z');
    const g2 = store.create('m1', { title: 'Goal B' }, '2026-12-01T10:00:00Z');

    store.linkTask('m1', g1.id, { projectId: 'p1', runId: 'r1' }, '2026-12-01T10:01:00Z');
    store.linkRoutine('m1', g1.id, { kind: 'manager-job', jobId: 'j1' }, '2026-12-01T10:01:00Z');
    expect(store.get('m1', g1.id)?.taskRefs).toHaveLength(1);
    expect(store.get('m1', g1.id)?.routineRefs).toHaveLength(1);

    // Linking the same task/routine to Goal B automatically removes it from Goal A
    store.linkTask('m1', g2.id, { projectId: 'p1', runId: 'r1' }, '2026-12-01T10:02:00Z');
    store.linkRoutine('m1', g2.id, { kind: 'manager-job', jobId: 'j1' }, '2026-12-01T10:02:00Z');

    expect(store.get('m1', g1.id)?.taskRefs).toHaveLength(0);
    expect(store.get('m1', g1.id)?.routineRefs).toHaveLength(0);
    expect(store.get('m1', g2.id)?.taskRefs).toHaveLength(1);
    expect(store.get('m1', g2.id)?.routineRefs).toHaveLength(1);

    store.unlinkTask('m1', g2.id, 'p1', 'r1', '2026-12-01T10:03:00Z');
    store.unlinkRoutine('m1', g2.id, routineIdOf({ kind: 'manager-job', jobId: 'j1' }), '2026-12-01T10:03:00Z');
    expect(store.get('m1', g2.id)?.taskRefs).toHaveLength(0);
    expect(store.get('m1', g2.id)?.routineRefs).toHaveLength(0);
  });

  it('re-linking a routine that now covers more projects refreshes its projects and keeps its link time', () => {
    const goal = store.create('m1', { title: 'Goal A' }, '2026-12-01T10:00:00Z');
    store.linkRoutine('m1', goal.id, { kind: 'automation', projectId: 'web', automationId: 'a1' }, '2026-12-01T10:01:00Z');
    store.linkRoutine('m1', goal.id, { kind: 'automation', projectId: 'web', automationId: 'a1', projectIds: ['web', 'api'] }, '2026-12-01T10:02:00Z');
    expect(store.get('m1', goal.id)?.routineRefs).toEqual([
      { kind: 'automation', projectId: 'web', automationId: 'a1', projectIds: ['web', 'api'], linkedAt: '2026-12-01T10:01:00Z' },
    ]);
  });

  it('persists goal memory and goal chat messages', () => {
    const g = store.create('m1', { title: 'Keep main green' }, '2026-12-01T10:00:00Z');
    const setRes = store.setMemory(
      'm1',
      g.id,
      'flaky-cart',
      { kind: 'feedback', text: 'Cart badge test is flaky on fast machines', source: 'user' },
      '2026-12-01T10:01:00Z',
    );
    expect('entries' in setRes && setRes.entries).toHaveLength(1);
    expect(store.memoryCount('m1', g.id)).toBe(1);

    const rmRes = store.removeMemory('m1', g.id, 'flaky-cart');
    expect('entries' in rmRes && rmRes.entries).toHaveLength(0);

    const m0 = store.appendUserMessage('m1', g.id, 'Hello goal', '2026-12-01T10:02:00Z');
    const m1 = store.appendUserMessage('m1', g.id, 'Second message', '2026-12-01T10:03:00Z');
    expect(m0.seq).toBe(0);
    expect(m1.seq).toBe(1);

    const page = store.messages('m1', g.id, { limit: 1 });
    expect(page.hasMore).toBe(true);
    expect(page.messages).toHaveLength(1);
    expect(page.messages[0]?.id).toBe(m1.id);
  });

  it('parses an unchanged chat once and reads only an appended tail', () => {
    const g = store.create('m1', { title: 'Cached chat' }, '2026-12-01T10:00:00Z');
    store.appendUserMessage('m1', g.id, 'First note', '2026-12-01T10:01:00Z');
    const parse = vi.spyOn(JSON, 'parse');
    try {
      const lines = () => parse.mock.calls.filter(([text]) => typeof text === 'string' && text.includes('"kind":"user"')).length;
      expect(store.allMessages('m1', g.id)).toHaveLength(1);
      expect(store.allMessages('m1', g.id)).toHaveLength(1);
      expect(lines()).toBe(1);

      store.appendUserMessage('m1', g.id, 'Second note', '2026-12-01T10:02:00Z');
      expect(store.allMessages('m1', g.id).map((m) => m.kind === 'user' && m.text)).toEqual(['First note', 'Second note']);
      expect(lines()).toBe(2);
    } finally {
      parse.mockRestore();
    }
  });

  it('updates the cached open ask index when cards open, close or are restored', () => {
    const at = '2026-12-01T10:00:00Z';
    const goal = store.create('m1', { title: 'Print samples' }, at);
    const card = {
      id: 'proof', seq: 1, at, kind: 'assistant' as const, text: '', commands: [], turn: 'chat' as const, streaming: false,
      ask: { questions: [{ header: 'Paper', question: 'Choose a stock?', options: [{ label: 'Matte' }, { label: 'Gloss' }] }] },
    };
    store.persistMessage('m1', goal.id, card);
    expect(store.openAsks('m1', goal.id)).toEqual([card]);
    store.setLiveMessage('m1', goal.id, { ...card, askAnswer: 'Matte' });
    expect(store.openAsks('m1', goal.id)).toEqual([]);
    store.persistMessage('m1', goal.id, { ...card, askClosed: { reason: 'dismissed', at } });
    expect(store.openAsks('m1', goal.id)).toEqual([]);
    store.restoreGoalFiles('m1', goal.id, { chat: `${JSON.stringify(card)}
` });
    expect(store.openAsks('m1', goal.id)).toEqual([card]);
  });

  it('rereads a chat restored in place, even one that grew past a line end it kept', () => {
    const g = store.create('m1', { title: 'Restored chat' }, '2026-12-01T10:00:00Z');
    store.appendUserMessage('m1', g.id, 'First note', '2026-12-01T10:01:00Z');
    store.appendUserMessage('m1', g.id, 'Second note', '2026-12-01T10:02:00Z');
    const two = store.snapshotGoalFiles('m1', g.id);
    store.appendUserMessage('m1', g.id, 'Third note', '2026-12-01T10:03:00Z');
    const three = store.snapshotGoalFiles('m1', g.id);

    store.restoreGoalFiles('m1', g.id, two);
    expect(store.allMessages('m1', g.id)).toHaveLength(2);
    // Same length text, so the old end is still a newline: only the restore can say it changed.
    store.restoreGoalFiles('m1', g.id, { chat: three.chat!.replace('First note', 'Fixed note') });
    expect(store.allMessages('m1', g.id).map((m) => m.kind === 'user' && m.text)).toEqual(['Fixed note', 'Second note', 'Third note']);
  });

  it('never keeps a chat that ends mid-line', () => {
    const g = store.create('m1', { title: 'Partial chat' }, '2026-12-01T10:00:00Z');
    store.appendUserMessage('m1', g.id, 'Only note', '2026-12-01T10:01:00Z');
    const path = join(store.goalDir('m1', g.id), 'chat.ndjson');
    writeFileSync(path, readFileSync(path, 'utf8').trimEnd());
    const parse = vi.spyOn(JSON, 'parse');
    try {
      expect(store.allMessages('m1', g.id)).toHaveLength(1);
      expect(store.allMessages('m1', g.id)).toHaveLength(1);
      expect(parse.mock.calls.filter(([text]) => typeof text === 'string' && text.includes('"kind":"user"'))).toHaveLength(2);
    } finally {
      parse.mockRestore();
    }
  });

  it('persists independent compaction refusals and retry tokens without touching existing rules', () => {
    const at = '2026-12-01T10:00:00Z';
    const a = store.create('m1', { title: 'Alpha guide' }, at);
    const b = store.create('m1', { title: 'Beta guide' }, at);
    const workspace = join(home, 'managers', 'm1');
    const input = { kind: 'decision', source: 'manager', text: 'Write a glossary' } as const;
    for (let i = 0; i < 40; i++) {
      expect(store.setMemory('m1', a.id, `rule-${i}`, { ...input, text: `Update example ${i}`, why: '理'.repeat(600) }, at)).not.toHaveProperty('error');
    }
    expect(store.memory('m1', a.id)).toMatchObject({ limits: { entries: 40, bytes: 6144 }, usedBytes: 1579 });
    const other = setMemoryEntry({ entries: [] }, 'same', input, at, 'user');
    if ('error' in other) throw new Error(other.error);
    writeMemory(workspace, other);
    expect(store.setMemory('m1', b.id, 'same', input, at)).not.toHaveProperty('error');
    expect(store.setMemory('m1', a.id, 'same', input, at)).toMatchObject({ status: 409 });
    const restored = new GoalsStore(() => {});
    const compact = restored.compactMemory('m1', a.id, [{ label: 'goal checklist', text: 'Update example 7' }]);
    expect(compact).toMatchObject({ retry: { key: 'same' }, duplicates: [{ source: 'goal checklist', keys: ['rule-7'] }] });
    expect(compact.entries[0]).not.toHaveProperty('why');
    const retryToken = compact.retry!.token;
    const retry = { ...input, retryToken };
    expect(restored.compactMemory('m1', b.id)).not.toHaveProperty('retry');
    expect(restored.setMemory('m1', b.id, 'same', retry, at)).toMatchObject({ status: 409 });
    expect(setMemoryEntry(other, 'same', retry, at, 'manager')).toMatchObject({ status: 409 });
    expect(restored.setMemory('m1', a.id, 'same', retry, at)).toMatchObject({ status: 409 });
    expect(restored.memory('m1', a.id)).toMatchObject({ full: true, entries: expect.arrayContaining([expect.objectContaining({ why: '理'.repeat(600) })]) });
    expect(restored.memory('m1', b.id)).not.toHaveProperty('full');
    expect(memoryResponse(readMemory(workspace)!)).toEqual(memoryResponse(other));
    expect(restored.removeMemory('m1', a.id, 'rule-0')).not.toHaveProperty('full');
    expect(restored.setMemory('m1', a.id, 'same', retry, at)).not.toHaveProperty('error');
    expect(restored.compactMemory('m1', a.id)).not.toHaveProperty('retry');
  });

  it('archives goal rules in place, restoring instruction text when explicitly reopened', () => {
    const at = '2026-12-01T10:00:00Z';
    const goal = store.create('m1', { title: 'Map testing notes' }, at);
    const rule = { kind: 'decision', source: 'user', text: 'Use orange markers', why: 'Fixture reason' } as const;
    store.setMemory('m1', goal.id, 'markers', rule, at);
    expect(store.renderActiveMemory('m1', goal.id)).toBe('Goal memory:\n- Use orange markers [decision: markers]');
    expect(store.renderActiveMemory('other', goal.id)).toBe('');
    store.setLifecycle('m1', goal.id, 'done', at);
    expect(store.renderActiveMemory('m1', goal.id)).toBe('');
    expect(store.memory('m1', goal.id).entries).toEqual([expect.objectContaining(rule)]);
    store.setLifecycle('m1', goal.id, 'active', at);
    expect(store.renderActiveMemory('m1', goal.id)).toContain(rule.text);
  });

  it('uses the full 6,144-byte rule budget for each goal, independent of why notes and sibling use', () => {
    const at = '2026-12-01T10:00:00Z';
    const a = store.create('m1', { title: 'Alpha guide' }, at);
    const b = store.create('m1', { title: 'Beta guide' }, at);
    const save = (goalId: string, key: string, text: string) => store.setMemory('m1', goalId, key, {
      kind: 'feedback', source: 'user', text, why: '理'.repeat(600),
    }, at);
    for (let i = 0; i < 9; i++) expect(save(a.id, `k${i}`, `${i}${'界'.repeat(199)}`)).not.toHaveProperty('error');
    const last = `9${'界'.repeat(194)}`;
    expect(save(a.id, 'k9', last)).toMatchObject({ usedBytes: 6144 });
    expect(save(a.id, 'k9', last + 'x')).toMatchObject({ status: 409 });
    expect(save(b.id, 'k9', last + 'x')).not.toHaveProperty('error');
    expect(store.memory('m1', a.id).entries.at(-1)).toMatchObject({ text: last, why: '理'.repeat(600) });
  });

  it('preserves unknown fields from newer versions on round-trip', () => {
    const g = store.create('m1', { title: 'Future goal' }, '2026-12-01T10:00:00Z');
    const filePath = join(home, 'managers', 'm1', 'goals.json');
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as { version: number; goals: Array<Record<string, unknown>> };
    raw.goals[0]!.futureKey = 'keep-me';
    writeFileSync(filePath, JSON.stringify(raw), 'utf8');

    store.update('m1', g.id, { title: 'Updated title' }, '2026-12-01T10:05:00Z');
    const after = JSON.parse(readFileSync(filePath, 'utf8')) as { goals: Array<Record<string, unknown>> };
    expect(after.goals[0]?.futureKey).toBe('keep-me');
    expect(after.goals[0]?.title).toBe('Updated title');
  });
  it('writes nothing for a deleted goal, so a new goal reusing its slug starts clean', () => {
    const g = store.create('m1', { title: 'Ship checkout' }, '2026-12-01T10:00:00Z');
    store.appendUserMessage('m1', g.id, 'hello', '2026-12-01T10:01:00Z');
    expect(store.remove('m1', g.id)).toBe(true);

    // A turn still in flight for the deleted goal keeps publishing and saves its session.
    const late = { id: 'late', seq: 1, at: '2026-12-01T10:02:00Z', kind: 'assistant' as const, turn: 'chat' as const, text: 'late', commands: [] };
    store.setLiveMessage('m1', g.id, { ...late, streaming: true });
    store.persistMessage('m1', g.id, { ...late, streaming: false });
    store.saveSession('m1', g.id, 'old-session', 'claude|');
    expect(existsSync(store.goalDir('m1', g.id))).toBe(false);

    const again = store.create('m1', { title: 'Ship checkout' }, '2026-12-01T10:03:00Z');
    expect(again.id).toBe(g.id);
    expect(store.allMessages('m1', again.id)).toEqual([]);
    expect(store.session('m1', again.id)).toEqual({});
  });

  it('keeps a session\'s resume meta while the transcript is the same, and drops it with a new one', () => {
    const g = store.create('m1', { title: 'Ship checkout' }, '2026-12-01T10:00:00Z');
    store.saveSession('m1', g.id, 's1', 'claude|');
    const meta = { startedAt: '2026-12-01T10:00:00Z', lastAt: '2026-12-01T10:05:00Z', turns: 1, contextTokens: 40_000, contextDigest: 'abc' };
    store.saveSessionMeta('m1', g.id, 's1', meta);
    store.saveSession('m1', g.id, 's1', 'claude|');
    expect(store.session('m1', g.id).meta).toEqual(meta);
    store.saveSessionMeta('m1', g.id, 'other', { ...meta, turns: 9 });
    expect(store.session('m1', g.id).meta?.turns).toBe(1);
    store.saveSession('m1', g.id, 's2', 'claude|');
    expect(store.session('m1', g.id)).toEqual({ sessionId: 's2', sessionKey: 'claude|' });
  });

  it('merges a goal into another (moving tasks and routines and noting both chats)', () => {
    const a = store.create('m1', { title: 'Flaky checkout test' }, '2026-12-01T10:00:00Z');
    const b = store.create('m1', { title: 'Ship checkout redesign' }, '2026-12-01T10:01:00Z');
    store.linkTask('m1', a.id, { projectId: 'p1', runId: 'r1' }, '2026-12-01T10:02:00Z');
    store.linkRoutine('m1', a.id, { kind: 'manager-job', jobId: 'j1' }, '2026-12-01T10:02:00Z');

    const res = store.merge('m1', a.id, b.id, '2026-12-01T10:05:00Z');
    expect(res?.movedTasks).toBe(1);
    expect(res?.movedRoutines).toBe(1);
    expect(res?.merged.status).toBe('done');
    expect(res?.target.taskRefs).toHaveLength(1);
    expect(res?.target.routineRefs).toHaveLength(1);
    expect(store.allMessages('m1', a.id)[0]?.kind).toBe('notice');
    expect(store.allMessages('m1', b.id)[0]?.kind).toBe('notice');
  });

  it('skips the file write and change event when a write changes nothing', () => {
    const changes: string[] = [];
    store = new GoalsStore(() => {}, (id) => changes.push(id));
    const goal = store.create('m1', { title: 'Ship it' }, '2026-12-01T10:00:00Z');
    store.linkTask('m1', goal.id, { projectId: 'p1', runId: 'c1' }, '2026-12-01T10:01:00Z');
    store.stampTaskMessages('m1', goal.id, 'p1', 'c1', ['msg-1'], '2026-12-01T10:01:00Z');
    changes.length = 0;
    expect(store.stampTaskMessages('m1', goal.id, 'p1', 'nope', ['msg-1'], '2026-12-01T11:00:00Z')).toBe(false);
    expect(store.stampTaskMessages('m1', goal.id, 'p1', 'c1', ['msg-1'], '2026-12-01T11:00:00Z')).toBe(true);
    expect(changes).toEqual([]);
    expect(store.get('m1', goal.id)?.updatedAt).toBe('2026-12-01T10:01:00Z');
    store.stampTaskMessages('m1', goal.id, 'p1', 'c1', ['msg-2'], '2026-12-01T11:01:00Z');
    expect(changes).toEqual(['m1']);
  });

  it('plain merge leaves chat, memory and files on the done goal', () => {
    const at = '2026-12-01T10:00:00.000Z';
    const target = store.create('m1', { title: 'Plain target' }, at);
    const source = store.create('m1', { title: 'Plain source' }, at);
    store.setMemory('m1', source.id, 'rule-1', { kind: 'decision', text: 'Source only rule', source: 'user' }, at);
    store.persistMessage('m1', source.id, { id: 'u1', seq: 0, at, kind: 'user', sourceTasks: [], text: 'Source only chat' });
    writeFileSync(join(store.goalDir('m1', source.id), 'source-note.txt'), 'stays on source');

    const result = store.merge('m1', source.id, target.id, '2026-12-01T11:00:00.000Z');
    expect(result).toMatchObject({ movedMemory: 0, unmovedMemory: 0, movedMessages: 0, movedFiles: 0 });
    expect(store.memory('m1', target.id).entries).toEqual([]);
    expect(store.allMessages('m1', target.id).some((m) => m.kind === 'user')).toBe(false);
    expect(existsSync(join(store.goalDir('m1', target.id), 'source-note.txt'))).toBe(false);
    expect(existsSync(join(store.goalDir('m1', source.id), 'source-note.txt'))).toBe(true);
  });

  it('merge with carryContents carries chat/memory/files, ignores tmp/lock, and handles memory collisions & full targets without pendingOverflow', () => {
    const at = '2026-12-01T10:00:00.000Z';
    const target = store.create('m1', { title: 'Example goal A' }, at);
    const source = store.create('m1', { title: 'Example goal B' }, at);
    store.setMemory('m1', target.id, 'rule-1', { kind: 'decision', text: 'Target rule', source: 'user' }, at);
    store.setMemory('m1', target.id, 'dup-text-key', { kind: 'decision', text: 'Same text under another key', source: 'user' }, at);
    store.setMemory('m1', source.id, 'rule-1', { kind: 'decision', text: 'Source rule', source: 'user' }, at);
    // Duplicate text under a different key in source must be treated as already moved, not a blocker.
    store.setMemory('m1', source.id, 'other-key', { kind: 'decision', text: 'Same text under another key', source: 'user' }, at);
    store.persistMessage('m1', source.id, { id: 'u1', seq: 0, at, kind: 'user', sourceTasks: [], text: 'First user note' });
    store.persistMessage('m1', source.id, { id: 'a1', seq: 1, at, kind: 'assistant', turn: 'chat', sourceTasks: [], text: 'Manager reply', streaming: false, commands: [] });
    writeFileSync(join(store.goalDir('m1', source.id), 'attachment-note.txt'), 'saved file content');
    writeFileSync(join(store.goalDir('m1', source.id), 'chat.ndjson.tmp'), 'leftover temp');
    writeFileSync(join(store.goalDir('m1', source.id), 'lease.lock'), 'leftover lock');

    const result = store.merge('m1', source.id, target.id, '2026-12-01T11:00:00.000Z', { carryContents: true });
    expect(result).toBeDefined();
    expect(result).toMatchObject({ movedMemory: 1, unmovedMemory: 0, movedMessages: 2, movedFiles: 1 });

    // Memory, chat history, extra files (excluding tmp/lock), and quiet summary note all landed in target.
    expect(store.memory('m1', target.id).entries.map((entry) => entry.text)).toEqual(expect.arrayContaining(['Target rule', 'Source rule', 'Same text under another key']));
    const targetMsgs = store.allMessages('m1', target.id);
    expect(targetMsgs.some((m) => m.kind === 'notice' && m.text.includes('Archived chat merged from “Example goal B”'))).toBe(true);
    expect(targetMsgs.some((m) => m.kind === 'user' && m.text === 'First user note')).toBe(true);
    expect(targetMsgs.some((m) => m.kind === 'assistant' && m.text === 'Manager reply')).toBe(true);
    expect(targetMsgs.at(-1)).toMatchObject({
      kind: 'notice',
      text: expect.stringContaining('1 memory entry, 2 chat messages, 1 file moved here.'),
    });
    expect(existsSync(join(store.goalDir('m1', target.id), 'attachment-note.txt'))).toBe(true);
    expect(existsSync(join(store.goalDir('m1', target.id), 'chat.ndjson.tmp'))).toBe(false);
    expect(existsSync(join(store.goalDir('m1', target.id), 'lease.lock'))).toBe(false);

    // When target memory is full, unmovedMemory is reported and NO pendingOverflow token is written to target.
    const fullMemTarget = store.create('m1', { title: 'Full memory target' }, at);
    const fullMemSource = store.create('m1', { title: 'Full memory source' }, at);
    const filler = Array.from({ length: 30 }, (_, i) => ({
      key: `k-${i}`,
      kind: 'decision' as const,
      text: `Rule number ${i} with enough text to occupy the memory budget cleanly ${'x'.repeat(180)}`,
      updatedAt: at,
      source: 'user' as const,
    }));
    writeMemory(store.goalDir('m1', fullMemTarget.id), { entries: filler });
    store.setMemory('m1', fullMemSource.id, 'extra-rule', { kind: 'decision', text: `Unfitting rule ${'y'.repeat(200)}`, source: 'user' }, at);
    const fullMemResult = store.merge('m1', fullMemSource.id, fullMemTarget.id, '2026-12-01T11:30:00.000Z', { carryContents: true });
    expect(fullMemResult?.unmovedMemory).toBe(1);
    expect(readMemory(store.goalDir('m1', fullMemTarget.id))?.pendingOverflow).toBeUndefined();
  });

  it('nonEmptyReasons detects chat history, memory and files while ignoring tmp/lock files', () => {
    const at = '2026-12-01T10:00:00.000Z';
    const empty = store.create('m1', { title: 'Truly empty' }, at);
    expect(store.nonEmptyReasons('m1', empty.id)).toEqual([]);
    // A single kickoff user message with no reply and leftover tmp/lock files still counts as empty.
    store.persistMessage('m1', empty.id, { id: 'k1', seq: 0, at, kind: 'user', sourceTasks: [], text: 'Kickoff' });
    writeFileSync(join(store.goalDir('m1', empty.id), 'memory.json.tmp'), 'temp');
    writeFileSync(join(store.goalDir('m1', empty.id), 'goal.lock'), 'lock');
    expect(store.nonEmptyReasons('m1', empty.id)).toEqual([]);
    // Adding an assistant reply, memory, or extra file makes it non-empty.
    store.persistMessage('m1', empty.id, { id: 'a1', seq: 1, at, kind: 'assistant', turn: 'chat', sourceTasks: [], text: 'Reply', streaming: false, commands: [] });
    store.setMemory('m1', empty.id, 'k', { kind: 'decision', text: 'Remember this', source: 'user' }, at);
    writeFileSync(join(store.goalDir('m1', empty.id), 'notes.txt'), 'data');
    expect(store.nonEmptyReasons('m1', empty.id)).toEqual(expect.arrayContaining(['chat history', 'memory', 'files']));
  });

  it('merge with carryContents archives an open question closed and drops its review receipt', () => {
    const at = '2026-12-01T10:00:00.000Z';
    const target = store.create('m1', { title: 'Example goal A' }, at);
    const source = store.create('m1', { title: 'Example goal B' }, at);
    const ask = { questions: [{ header: 'Pick', question: 'Which one?', options: [{ label: 'A' }, { label: 'B' }] }] };
    store.persistMessage('m1', source.id, { id: 'open', seq: 0, at, kind: 'assistant', turn: 'chat', sourceTasks: [], text: 'Which one?', streaming: false, commands: [], ask, reviewPublishReceipt: { status: 'discarded' } });
    store.persistMessage('m1', source.id, { id: 'answered', seq: 1, at, kind: 'assistant', turn: 'chat', sourceTasks: [], text: 'Pick again?', streaming: false, commands: [], ask, askAnswer: 'A' });

    store.merge('m1', source.id, target.id, '2026-12-01T11:00:00.000Z', { carryContents: true });

    const carried = store.allMessages('m1', target.id);
    const open = carried.find((message) => message.id === `merged-chat:${source.id}:open`);
    expect(open).toMatchObject({ kind: 'assistant', ask, askClosed: { reason: 'ended', detail: 'Goal merged' } });
    expect(open).not.toHaveProperty('reviewPublishReceipt');
    const answered = carried.find((message) => message.id === `merged-chat:${source.id}:answered`);
    expect(answered).toMatchObject({ askAnswer: 'A' });
    expect(answered).not.toHaveProperty('askClosed');
  });

  it('a goal linked by a handoff is never empty and is refused by merge-and-delete', () => {
    const at = '2026-12-01T10:00:00.000Z';
    const target = store.create('m1', { title: 'Example goal A' }, at);
    const source = store.create('m1', { title: 'Example goal B' }, at);
    expect(store.canMergeAndDelete('m1', source.id, target.id, at)).toEqual({ ok: true });
    store.linkHandoff('m1', source.id, { handoff: { workspaceId: 'w2', workspaceName: 'Other', goalId: 'g-other', goalTitle: 'Fix there', projectId: 'p1', runId: 'r1', at } }, at);
    expect(store.nonEmptyReasons('m1', source.id)).toContain('handoffs');
    expect(store.canMergeAndDelete('m1', source.id, target.id, at)).toEqual({ ok: false, reason: '“Example goal B” is linked to another workspace by a handoff' });
    const handed = store.create('m1', { title: 'Handed here' }, at);
    store.linkHandoff('m1', handed.id, { handedFrom: { workspaceId: 'w2', workspaceName: 'Other', goalId: 'g-other', goalTitle: 'Asked there' } }, at);
    expect(store.nonEmptyReasons('m1', handed.id)).toContain('handoffs');
  });

  it('merge with carryContents is retry-safe after a mid-merge disk error without duplicating chat or files', () => {
    const at = '2026-12-01T10:00:00.000Z';
    const target = store.create('m1', { title: 'Retry target' }, at);
    const source = store.create('m1', { title: 'Retry source' }, at);
    store.persistMessage('m1', source.id, { id: 'm1', seq: 0, at, kind: 'user', sourceTasks: [], text: 'First message' });
    store.persistMessage('m1', source.id, { id: 'm2', seq: 1, at, kind: 'assistant', turn: 'chat', sourceTasks: [], text: 'Second message', streaming: false, commands: [] });
    writeFileSync(join(store.goalDir('m1', source.id), 'report.txt'), 'saved report');

    // Inject a disk error partway through persisting carried chat messages (after file + header + m1 succeeded).
    const origPersist = store.persistMessage.bind(store);
    let calls = 0;
    const spy = vi.spyOn(store, 'persistMessage').mockImplementation((...args) => {
      calls += 1;
      if (calls === 3) throw new Error('EIO: simulated disk write error');
      return origPersist(...args);
    });
    try {
      expect(() => store.merge('m1', source.id, target.id, '2026-12-01T11:00:00.000Z', { carryContents: true })).toThrow('EIO');
    } finally {
      spy.mockRestore();
    }

    // Retry after transient failure: must succeed with exactly one copy of the file and every chat message.
    const retried = store.merge('m1', source.id, target.id, '2026-12-01T11:05:00.000Z', { carryContents: true });
    expect(retried).toBeDefined();
    const msgs = store.allMessages('m1', target.id);
    expect(msgs.filter((m) => m.kind === 'notice' && m.text.includes('Archived chat merged from “Retry source”'))).toHaveLength(1);
    expect(msgs.filter((m) => m.kind === 'user' && m.text === 'First message')).toHaveLength(1);
    expect(msgs.filter((m) => m.kind === 'assistant' && m.text === 'Second message')).toHaveLength(1);
    expect(existsSync(join(store.goalDir('m1', target.id), 'report.txt'))).toBe(true);
    expect(existsSync(join(store.goalDir('m1', target.id), 'report.txt-2'))).toBe(false);
  });
  describe('goal checklist removal (spec 2026-12-17-goal-checklist-removal)', () => {
    const at = '2026-12-01T10:00:00.000Z';
    const seedChecklist = (goalId: string, mine: Array<Record<string, unknown>>) => {
      const path = join(home, 'managers', 'm1', 'goals.json');
      const file = JSON.parse(readFileSync(path, 'utf8')) as { goals: Array<Record<string, unknown>> };
      const row = file.goals.find((goal) => goal.id === goalId)!;
      row.checklist = { mine };
      writeFileSync(path, JSON.stringify(file));
    };

    it('stamps the messages that started a task: merged, deduped and capped at 20', () => {
      const goal = store.create('m1', { title: 'Ship it' }, at);
      store.linkTask('m1', goal.id, { projectId: 'p1', runId: 'r1' }, at);
      expect(store.stampTaskMessages('m1', goal.id, 'p1', 'r1', ['u1', 'u2'], at)).toBe(true);
      store.stampTaskMessages('m1', goal.id, 'p1', 'r1', ['u2', 'u3'], at);
      expect(store.get('m1', goal.id)?.taskRefs[0]?.fromMessageIds).toEqual(['u1', 'u2', 'u3']);
      store.stampTaskMessages('m1', goal.id, 'p1', 'r1', Array.from({ length: 25 }, (_, i) => `m${i}`), at);
      const ids = store.get('m1', goal.id)?.taskRefs[0]?.fromMessageIds ?? [];
      expect(ids).toHaveLength(20);
      expect(ids.at(-1)).toBe('m24');
      expect(store.stampTaskMessages('m1', goal.id, 'p1', 'not-linked', ['u1'], at)).toBe(false);
    });

    it('a task moved to another goal and back keeps its starting messages and Try it', () => {
      const from = store.create('m1', { title: 'Ship it' }, at);
      const to = store.create('m1', { title: 'Polish it' }, at);
      store.linkTask('m1', from.id, { projectId: 'p1', runId: 'r1' }, at);
      store.stampTaskMessages('m1', from.id, 'p1', 'r1', ['u1'], at);
      store.setTaskTryIt('m1', from.id, 'p1', 'r1', { target: '/search' }, at);
      store.linkTask('m1', to.id, { projectId: 'p1', runId: 'r1' }, at);
      expect(store.get('m1', from.id)?.taskRefs).toEqual([]);
      expect(store.get('m1', to.id)?.taskRefs[0]).toMatchObject({ fromMessageIds: ['u1'], tryIt: { target: '/search' } });
      store.linkTask('m1', from.id, { projectId: 'p1', runId: 'r1' }, at);
      expect(store.get('m1', from.id)?.taskRefs[0]).toMatchObject({ fromMessageIds: ['u1'], tryIt: { target: '/search' } });
    });

    it("sets, verdicts and clears a task's Try it; a new Try it asks again", () => {
      const goal = store.create('m1', { title: 'Ship it' }, at);
      store.linkTask('m1', goal.id, { projectId: 'p1', runId: 'r1' }, at);
      expect(store.setTaskTryVerdict('m1', goal.id, 'p1', 'r1', { verdict: 'good' }, at)).toBe('no-try');
      expect(store.setTaskTryIt('m1', goal.id, 'p1', 'nope', { target: '/x' }, at)).toBeNull();
      store.setTaskTryIt('m1', goal.id, 'p1', 'r1', { target: '/search', label: 'Open search' }, at);
      store.setTaskTryVerdict('m1', goal.id, 'p1', 'r1', { verdict: 'not-yet', note: 'Slow' }, at);
      expect(store.get('m1', goal.id)?.taskRefs[0]).toMatchObject({ tryIt: { target: '/search', label: 'Open search' }, tryVerdict: { verdict: 'not-yet', note: 'Slow' } });
      store.setTaskTryIt('m1', goal.id, 'p1', 'r1', { target: '/search' }, at);
      expect(store.get('m1', goal.id)?.taskRefs[0]?.tryVerdict).toBeUndefined();
      store.setTaskTryIt('m1', goal.id, 'p1', 'r1', null, at);
      expect(store.get('m1', goal.id)?.taskRefs[0]?.tryIt).toBeUndefined();
    });

    it('carries the old checklist over once: own tasks get their message, unstarted items one quiet note', () => {
      const goal = store.create('m1', { title: 'Ship it' }, at);
      store.linkTask('m1', goal.id, { projectId: 'p1', runId: 'linked' }, at);
      seedChecklist(goal.id, [
        { id: 'i1', title: 'Fix the badge', done: false, task: { projectId: 'p1', runId: 'linked' }, fromMessageId: 'u1', tryIt: { target: '/badge', at } },
        { id: 'i2', title: 'Fix the cart', done: true, task: { projectId: 'p1', runId: 'unlinked' }, fromMessageId: 'u2' },
        { id: 'i3', title: 'Write the docs', done: false },
        { id: 'i4', title: 'Old finished idea', done: true },
      ]);
      const read = new GoalsStore(() => {});
      const carried = read.get('m1', goal.id)!;
      expect(carried.checklistCarriedAt).toBeDefined();
      // An item's task the goal never linked (a dispatched child, another goal's task) stays out.
      expect(carried.taskRefs).toEqual([
        expect.objectContaining({ runId: 'linked', fromMessageIds: ['u1'], tryIt: { target: '/badge', at } }),
      ]);
      // The old fields stay for a downgrade.
      expect(carried.checklist?.mine).toHaveLength(4);
      const notes = read.allMessages('m1', goal.id).flatMap((message) => (message.kind === 'notice' && message.text.startsWith('Carried over') ? [message.text] : []));
      expect(notes).toEqual(['Carried over from the old checklist, not started yet:\n- Write the docs']);
      // Idempotent: a second store and read change nothing.
      const again = new GoalsStore(() => {});
      expect(again.get('m1', goal.id)).toEqual(carried);
      expect(again.allMessages('m1', goal.id).filter((message) => message.kind === 'notice' && message.text.startsWith('Carried over'))).toHaveLength(1);
    });

    it('carries a done goal over without posting a notice into its finished chat', () => {
      const goal = store.create('m1', { title: 'Ship it' }, at);
      store.setLifecycle('m1', goal.id, 'done', at);
      seedChecklist(goal.id, [{ id: 'i1', title: 'Write the docs', done: false }]);
      const read = new GoalsStore(() => {});
      expect(read.get('m1', goal.id)?.checklistCarriedAt).toBeDefined();
      expect(read.allMessages('m1', goal.id).filter((message) => message.kind === 'notice' && message.text.startsWith('Carried over'))).toEqual([]);
    });

    it('repairs a goal the first carry-over filled with children and other goals\' tasks', () => {
      const own = store.create('m1', { title: 'Ship it' }, at);
      const other = store.create('m1', { title: 'Polish it' }, at);
      store.linkTask('m1', own.id, { projectId: 'p1', runId: 'lead' }, '2026-12-01T09:00:00.000Z');
      store.linkTask('m1', other.id, { projectId: 'p1', runId: 'elsewhere' }, '2026-12-01T09:00:00.000Z');
      const path = join(home, 'managers', 'm1', 'goals.json');
      const file = JSON.parse(readFileSync(path, 'utf8')) as { goals: Array<Record<string, unknown>> };
      const row = file.goals.find((goal) => goal.id === own.id)!;
      const itemAt = '2026-12-01T08:00:00.000Z';
      row.checklist = { mine: [
        { id: 'i1', title: 'Lead work', done: false, task: { projectId: 'p1', runId: 'lead' }, addedAt: itemAt },
        { id: 'i2', title: 'Child work', done: false, task: { projectId: 'p1', runId: 'child' }, addedAt: itemAt },
        { id: 'i3', title: 'Other goal work', done: true, task: { projectId: 'p1', runId: 'elsewhere' }, addedAt: itemAt },
      ] };
      // What the first carry-over wrote: a link per item task, stamped with the item's addedAt.
      row.taskRefs = [...(row.taskRefs as unknown[]), { projectId: 'p1', runId: 'child', linkedAt: itemAt }, { projectId: 'p1', runId: 'elsewhere', linkedAt: itemAt }];
      row.checklistCarriedAt = at;
      writeFileSync(path, JSON.stringify(file));
      const read = new GoalsStore(() => {});
      const repaired = read.get('m1', own.id)!;
      expect(repaired.taskRefs.map((ref) => ref.runId)).toEqual(['lead']);
      expect(repaired.checklistCarryRepairedAt).toBeDefined();
      expect(read.get('m1', other.id)!.taskRefs.map((ref) => ref.runId)).toEqual(['elsewhere']);
      expect(new GoalsStore(() => {}).get('m1', own.id)).toEqual(repaired);
    });

    it('the repair keeps a real link that only matches an item without addedAt, and job links (#2924 review)', () => {
      const own = store.create('m1', { title: 'Ship it' }, at);
      const linkedAt = '2026-12-01T09:00:00.000Z';
      // Linking stamps the goal's updatedAt with the same moment as the link.
      store.linkTask('m1', own.id, { projectId: 'p1', runId: 'real' }, linkedAt);
      const path = join(home, 'managers', 'm1', 'goals.json');
      const file = JSON.parse(readFileSync(path, 'utf8')) as { goals: Array<Record<string, unknown>> };
      const row = file.goals.find((goal) => goal.id === own.id)!;
      expect(row.updatedAt).toBe(linkedAt);
      const itemAt = '2026-12-01T08:00:00.000Z';
      row.checklist = { mine: [
        { id: 'i1', title: 'Real work', done: false, task: { projectId: 'p1', runId: 'real' } },
        { id: 'i2', title: 'Scheduled work', done: false, task: { projectId: 'p1', runId: 'job-run' }, addedAt: itemAt },
      ] };
      row.taskRefs = [...(row.taskRefs as unknown[]), { projectId: 'p1', runId: 'job-run', linkedAt: itemAt, job: { id: 'nightly', requestedAt: itemAt } }];
      row.checklistCarriedAt = at;
      writeFileSync(path, JSON.stringify(file));
      const repaired = new GoalsStore(() => {}).get('m1', own.id)!;
      expect(repaired.taskRefs.map((ref) => ref.runId)).toEqual(['real', 'job-run']);
    });

    it('never throws when the carry-over cannot write', () => {
      const goal = store.create('m1', { title: 'Ship it' }, at);
      seedChecklist(goal.id, [{ id: 'i1', title: 'Write the docs', done: false }]);
      const read = new GoalsStore(() => {});
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const mutate = vi.spyOn(read as unknown as { mutate: () => never }, 'mutate').mockImplementation(() => { throw new Error('EROFS'); });
      expect(read.get('m1', goal.id)?.checklistCarriedAt).toBeUndefined();
      expect(read.list('m1')).toHaveLength(1);
      expect(mutate).toHaveBeenCalledTimes(1);
      mutate.mockRestore();
      warn.mockRestore();
    });
  });
});
