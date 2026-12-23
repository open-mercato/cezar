import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routineIdOf, sortGoalChecklistItems } from '@open-mercato/cezar-contract';
import { GoalsStore } from './goals-store.ts';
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

  describe('ensureQuickTasks (item-3ce5f2)', () => {
    const at = '2026-12-04T10:00:00Z';

    it('creates the pinned goal on an empty workspace, and a second ensure writes nothing', () => {
      const changed: string[] = [];
      const watched = new GoalsStore(() => {}, (managerId) => changed.push(managerId));
      const quick = watched.ensureQuickTasks('m1', at);
      expect(quick).toMatchObject({ id: 'quick-tasks', title: 'Quick tasks', kind: 'ongoing', status: 'active', purpose: 'Small one-off tasks you asked for.' });
      expect(watched.list('m1')).toHaveLength(1);
      expect(changed).toEqual(['m1']);
      expect(watched.ensureQuickTasks('m1', '2026-12-04T11:00:00Z')).toEqual(quick);
      expect(watched.list('m1')).toHaveLength(1);
      expect(changed).toEqual(['m1']);
    });

    it('reuses a hand-made Quick tasks goal with a suffixed id instead of adding another', () => {
      store.create('m1', { title: 'Quick tasks' }, at);
      store.create('m1', { title: 'Quick tasks' }, at);
      const existing = store.list('m1').find((goal) => goal.id !== 'quick-tasks')!;
      store.remove('m1', 'quick-tasks');
      expect(store.ensureQuickTasks('m1', at).id).toBe(existing.id);
      expect(store.list('m1').filter((goal) => goal.title === 'Quick tasks')).toHaveLength(1);
    });

    it('reuses the pinned id whatever its title, and reopens a done or paused one', () => {
      const made = store.create('m1', { title: 'Quick tasks', kind: 'ongoing' }, at);
      expect(made.id).toBe('quick-tasks');
      store.setLifecycle('m1', made.id, 'done', at);
      const reopened = store.ensureQuickTasks('m1', '2026-12-04T12:00:00Z');
      expect(reopened).toMatchObject({ id: 'quick-tasks', status: 'active', updatedAt: '2026-12-04T12:00:00Z' });
      expect(reopened.doneAt).toBeUndefined();
      store.setLifecycle('m1', made.id, 'paused', at);
      expect(store.ensureQuickTasks('m1', at).status).toBe('active');
      expect(store.list('m1')).toHaveLength(1);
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

  it('records saved ticks, unticks, verified landings and relinks without duplicate entries', () => {
    const at = '2026-12-01T10:00:00Z';
    const goal = store.create('m1', { title: 'Ship it' }, at);
    const added = store.addChecklistItem('m1', goal.id, { title: 'Sample task', task: { projectId: 'p1', runId: 'first' } }, at);
    if (!added || 'error' in added) throw new Error('test item was not added');
    const { id } = added.item;
    const path = join(store.goalDir('m1', goal.id), 'tick-history.json');
    expect(existsSync(path)).toBe(false);
    store.updateChecklistItem('m1', goal.id, id, { done: true, by: 'manager' }, at);
    store.updateChecklistItem('m1', goal.id, id, { done: true, by: 'manager' }, at);
    const reopened = new GoalsStore(() => {});
    reopened.updateChecklistItem('m1', goal.id, id, { done: false, by: 'manager' }, at);
    reopened.markItemFixed('m1', goal.id, id, { at, sha: '1234567' }, 'first');
    reopened.updateChecklistItem('m1', goal.id, id, { task: { projectId: 'p1', runId: 'second' } }, at);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      ticked: [],
      events: [
        { at, itemId: id, done: true, source: 'goal-write', reason: 'saved-tick', runId: 'first', doneBy: 'manager' },
        { at, itemId: id, done: false, source: 'goal-write', reason: 'saved-untick', runId: 'first' },
        { at, itemId: id, done: true, source: 'goal-write', reason: 'landing-verified', runId: 'first' },
        { at, itemId: id, done: false, source: 'goal-write', reason: 'task-relinked', runId: 'second', previousRunId: 'first' },
      ],
    });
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

  it('keeps checklist ranks through ordinary edits, completion, reopening and a new store', () => {
    const at = '2026-12-01T10:00:00Z';
    const changed: string[] = [];
    const watched = new GoalsStore(() => {}, (managerId) => changed.push(managerId));
    const goal = watched.create('m1', { title: 'Ship it' }, at);
    const add = (title: string) => {
      const result = watched.addChecklistItem('m1', goal.id, { title }, at);
      if (!result || 'error' in result) throw new Error('test item was not added');
      return result.item;
    };
    const a = add('A');
    const b = add('B');
    const c = add('C');
    const open = new Set([a.id, b.id, c.id, 'gap:a']);
    const apply = (ids: string[]) => watched.reorderChecklist('m1', goal.id, ids, () => open, at);
    expect(goal).not.toHaveProperty('checklistOrder');
    changed.length = 0;
    const first = [b.id, a.id, 'gap:a', c.id];
    expect(apply(first)).toMatchObject({ checklistOrder: first });
    expect(apply(first)).toMatchObject({ checklistOrder: first });
    expect(changed).toEqual(['m1']);

    watched.updateChecklistItem('m1', goal.id, b.id, { done: true, by: 'user' }, at);
    open.delete(b.id);
    const second = [b.id, c.id, a.id, 'gap:a'];
    expect(apply([c.id, a.id, b.id, 'gap:a'])).toMatchObject({ checklistOrder: second });
    watched.update('m1', goal.id, { checklist: { gaps: [{ id: 'a', title: 'Renamed gap' }] } }, at);
    watched.updateChecklistItem('m1', goal.id, b.id, { title: 'B renamed', done: false }, at);
    const newest = add('Newest');
    watched.setLifecycle('m1', goal.id, 'done', at);
    expect(apply(first)).toBe('done');
    watched.setLifecycle('m1', goal.id, 'active', at);

    const read = new GoalsStore(() => {}).get('m1', goal.id);
    expect(read?.checklistOrder).toEqual(second);
    const visible = read?.checklist?.mine ?? [];
    expect(sortGoalChecklistItems(visible, read?.checklistOrder).map((item) => item.title)).toEqual(['B renamed', 'C', 'A', newest.title]);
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

  it('merges a goal into another (moving tasks and routines and noting both chats) and persists checklist state', () => {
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

    const updated = store.update('m1', b.id, {
      checklist: {
        gaps: [{ id: 'g-1', title: 'Mobile sign-off' }],
        mine: [{ id: 'm-1', title: 'Update changelog', done: false }],
        ticked: { 'pr-1': true },
        dismissed: { 't-2': true },
      },
    }, '2026-12-01T10:06:00Z');
    expect(updated?.checklist?.gaps).toHaveLength(1);
    expect(updated?.checklist?.mine?.[0]?.title).toBe('Update changelog');
    expect(updated?.checklist?.ticked?.['pr-1']).toBe(true);
    expect(updated?.checklist?.dismissed?.['t-2']).toBe(true);
  });

  it('adds, ticks, relinks and removes checklist items one at a time', () => {
    const goal = store.create('m1', { title: 'Ship it' }, '2026-12-01T10:00:00Z');
    const added = store.addChecklistItem('m1', goal.id, { title: 'Fix the drafts card', task: { projectId: 'p1', runId: 'r1' }, fromMessageId: 'msg-1', addedBy: 'manager' }, '2026-12-01T10:01:00Z');
    if (!added || 'error' in added) throw new Error('not added');
    expect(added.item).toMatchObject({ title: 'Fix the drafts card', done: false, task: { projectId: 'p1', runId: 'r1' }, fromMessageId: 'msg-1', addedBy: 'manager' });
    expect(added.item.id).toMatch(/^item-[0-9a-f]{6}$/);
    expect(store.get('m1', goal.id)?.checklist?.mine).toHaveLength(1);

    const done = store.updateChecklistItem('m1', goal.id, added.item.id, { done: true, by: 'manager' }, '2026-12-01T10:02:00Z');
    expect(done?.item).toMatchObject({ done: true, doneBy: 'manager', doneAt: '2026-12-01T10:02:00Z' });
    // Running `done` again keeps the first stamp (#2616 review).
    expect(store.updateChecklistItem('m1', goal.id, added.item.id, { done: true, by: 'user' }, '2026-12-01T10:02:30Z')?.item).toMatchObject({ doneBy: 'manager', doneAt: '2026-12-01T10:02:00Z' });
    // Unticking a hand tick leaves the item free to tick itself when its task lands.
    const unticked = store.updateChecklistItem('m1', goal.id, added.item.id, { done: false }, '2026-12-01T10:02:40Z');
    expect(unticked?.item.reopened).toBeUndefined();
    // Unticking an item that read landed keeps it open against that tick; a new task starts over.
    const reopened = store.updateChecklistItem('m1', goal.id, added.item.id, { done: false }, '2026-12-01T10:03:00Z', true);
    expect(reopened?.item).toMatchObject({ done: false, reopened: true });
    expect(reopened?.item.doneBy).toBeUndefined();
    const relinked = store.updateChecklistItem('m1', goal.id, added.item.id, { task: { projectId: 'p1', runId: 'r2' } }, '2026-12-01T10:04:00Z');
    expect(relinked?.item.task).toEqual({ projectId: 'p1', runId: 'r2' });
    expect(relinked?.item.reopened).toBeUndefined();

    expect(store.updateChecklistItem('m1', goal.id, 'item-nope', { done: true }, '2026-12-01T10:05:00Z')).toBeNull();
    expect(store.updateChecklistItem('m1', 'no-goal', added.item.id, { done: true }, '2026-12-01T10:05:00Z')).toBeUndefined();
    expect(store.removeChecklistItem('m1', goal.id, added.item.id, '2026-12-01T10:06:00Z')?.checklist?.mine).toEqual([]);
    expect(store.removeChecklistItem('m1', goal.id, added.item.id, '2026-12-01T10:06:00Z')).toBeNull();
  });

  it("stamps where a child's work landed once, and a relink or untick starts the work over", () => {
    const goal = store.create('m1', { title: 'Ship it' }, '2026-12-01T10:00:00Z');
    const added = store.addChecklistItem('m1', goal.id, { title: 'Fix', task: { projectId: 'p1', runId: 'c1' } }, '2026-12-01T10:01:00Z');
    if (!added || 'error' in added) throw new Error('not added');
    const id = added.item.id;
    expect(store.markItemFixed('m1', goal.id, id, { sha: 'abc1234', at: '2026-12-01T11:00:00Z' }, 'other')).toBe(false);
    expect(store.markItemFixed('m1', goal.id, id, { sha: 'abc1234', at: '2026-12-01T11:00:00Z' }, 'c1')).toBe(true);
    expect(store.markItemFixed('m1', goal.id, id, { sha: 'fff0000', at: '2026-12-01T11:05:00Z' }, 'c1')).toBe(false);
    expect(store.get('m1', goal.id)?.checklist?.mine?.[0]?.fixedIn).toEqual({ sha: 'abc1234', at: '2026-12-01T11:00:00Z' });
    expect(store.updateChecklistItem('m1', goal.id, id, { title: 'Fix it' }, '2026-12-01T11:10:00Z')?.item.fixedIn).toBeDefined();
    expect(store.updateChecklistItem('m1', goal.id, id, { task: { projectId: 'p1', runId: 'c2' } }, '2026-12-01T11:11:00Z')?.item.fixedIn).toBeUndefined();
  });

  it('keeps which goal PR the work was pushed into, and never stores the in-goal-PR tick a client sends back', () => {
    const goal = store.create('m1', { title: 'Ship it' }, '2026-12-01T10:00:00Z');
    const added = store.addChecklistItem('m1', goal.id, { title: 'Fix', task: { projectId: 'p1', runId: 'c1' } }, '2026-12-01T10:01:00Z');
    if (!added || 'error' in added) throw new Error('not added');
    const goalPr = { projectId: 'p1', number: 2616 };
    expect(store.markItemFixed('m1', goal.id, added.item.id, { sha: 'abc1234', at: '2026-12-01T11:00:00Z', goalPr }, 'c1')).toBe(true);
    const stored = store.get('m1', goal.id)!.checklist!.mine![0]!;
    expect(stored.fixedIn).toEqual({ sha: 'abc1234', at: '2026-12-01T11:00:00Z', goalPr });
    const echoed = store.update('m1', goal.id, { checklist: { mine: [{ ...stored, done: true, doneBy: 'goal-pr', doneAt: '2026-12-01T11:00:00Z' }] } }, '2026-12-01T11:01:00Z');
    expect(echoed?.checklist?.mine?.[0]).toMatchObject({ done: false, fixedIn: { goalPr } });
    expect(echoed?.checklist?.mine?.[0]?.doneBy).toBeUndefined();
    // Unticking it keeps it open against that tick, like a landed one.
    expect(store.updateChecklistItem('m1', goal.id, added.item.id, { done: false }, '2026-12-01T11:02:00Z', true)?.item).toMatchObject({ done: false, reopened: true });
  });

  it('clears an in-goal-PR stamp without reopening the item, and never a landed one (item-1ff524)', () => {
    const goal = store.create('m1', { title: 'Ship it' }, '2026-12-01T10:00:00Z');
    const inPr = store.addChecklistItem('m1', goal.id, { title: 'In PR', task: { projectId: 'p1', runId: 'lead' } }, '2026-12-01T10:01:00Z');
    const landed = store.addChecklistItem('m1', goal.id, { title: 'Landed', task: { projectId: 'p1', runId: 'c1' } }, '2026-12-01T10:01:00Z');
    if (!inPr || 'error' in inPr || !landed || 'error' in landed) throw new Error('not added');
    store.markItemFixed('m1', goal.id, inPr.item.id, { sha: 'abc1234', at: '2026-12-01T11:00:00Z', goalPr: { projectId: 'p1', number: 2616 } }, 'lead');
    store.markItemFixed('m1', goal.id, landed.item.id, { sha: 'def5678', at: '2026-12-01T11:00:00Z' }, 'c1');
    expect(store.clearItemFixed('m1', goal.id, inPr.item.id, 'other', '2026-12-01T11:05:00Z')).toBe(false);
    expect(store.clearItemFixed('m1', goal.id, landed.item.id, 'c1', '2026-12-01T11:05:00Z')).toBe(false);
    expect(store.clearItemFixed('m1', goal.id, inPr.item.id, 'lead', '2026-12-01T11:05:00Z')).toBe(true);
    const [first, second] = store.get('m1', goal.id)!.checklist!.mine!;
    expect(first).toMatchObject({ done: false, task: { runId: 'lead' } });
    expect(first?.fixedIn).toBeUndefined();
    expect(first?.reopened).toBeUndefined();
    expect(second?.fixedIn).toEqual({ sha: 'def5678', at: '2026-12-01T11:00:00Z' });
  });

  it('keeps stored items when a goal-level checklist patch leaves `mine` out, and never stores a landed tick', () => {
    const goal = store.create('m1', { title: 'Ship it' }, '2026-12-01T10:00:00Z');
    const added = store.addChecklistItem('m1', goal.id, { title: 'Added by the manager meanwhile', addedBy: 'manager' }, '2026-12-01T10:01:00Z');
    if (!added || 'error' in added) throw new Error('not added');
    const patched = store.update('m1', goal.id, { checklist: { ticked: { 'pr-1': true } } }, '2026-12-01T10:02:00Z');
    expect(patched?.checklist).toEqual({
      ticked: { 'pr-1': true }, tickedAt: { 'pr-1': '2026-12-01T10:02:00Z' }, mine: [added.item],
    });
    const sameTick = store.update('m1', goal.id, { checklist: { ticked: { 'pr-1': true }, dismissed: { 'pr-2': true } } }, '2026-12-01T10:04:00Z');
    expect(sameTick?.checklist?.tickedAt).toEqual({ 'pr-1': '2026-12-01T10:02:00Z' });
    const untick = store.update('m1', goal.id, { checklist: { ticked: { 'pr-1': false } } }, '2026-12-01T10:05:00Z');
    expect(untick?.checklist?.tickedAt).toBeUndefined();
    const retick = store.update('m1', goal.id, { checklist: { ticked: { 'pr-1': true } } }, '2026-12-01T10:06:00Z');
    expect(retick?.checklist?.tickedAt).toEqual({ 'pr-1': '2026-12-01T10:06:00Z' });
    const landed = store.update('m1', goal.id, { checklist: { mine: [{ ...added.item, done: true, doneAt: '2026-12-01T09:00:00Z', doneBy: 'landed' }] } }, '2026-12-01T10:07:00Z');
    expect(landed?.checklist?.mine?.[0]).toMatchObject({ id: added.item.id, done: false });
    expect(landed?.checklist?.mine?.[0]?.doneBy).toBeUndefined();
  });

  it('only carries forward the server-written landing proof for the same worker', () => {
    const at = '2026-12-01T10:00:00Z';
    const goal = store.create('m1', { title: 'Ship it' }, at);
    const task = { projectId: 'p1', runId: 'fix' };
    const added = store.addChecklistItem('m1', goal.id, { title: 'Fix the badge', task }, at);
    if (!added || 'error' in added) throw new Error('not added');
    const invented = { at, sha: '1111111' };
    const patch = (item: typeof added.item) => store.update('m1', goal.id, { checklist: { mine: [item] } }, at)?.checklist?.mine?.[0];
    expect(patch({ ...added.item, fixedIn: invented })?.fixedIn).toBeUndefined();
    const proof = { at, sha: '2222222' };
    expect(store.markItemFixed('m1', goal.id, added.item.id, proof, task.runId)).toBe(true);
    expect(patch({ ...added.item, fixedIn: invented })?.fixedIn).toEqual(proof);
    expect(patch({ ...added.item, task: { ...task, runId: 'other' }, fixedIn: proof })?.fixedIn).toBeUndefined();
  });

  it('skips the file write and change event when a write changes nothing', () => {
    const changes: string[] = [];
    store = new GoalsStore(() => {}, (id) => changes.push(id));
    const goal = store.create('m1', { title: 'Ship it' }, '2026-12-01T10:00:00Z');
    const added = store.addChecklistItem('m1', goal.id, { title: 'Fix', task: { projectId: 'p1', runId: 'c1' } }, '2026-12-01T10:01:00Z');
    if (!added || 'error' in added) throw new Error('not added');
    changes.length = 0;
    expect(store.markItemFixed('m1', goal.id, added.item.id, { at: '2026-12-01T11:00:00Z' }, 'other')).toBe(false);
    expect(store.updateChecklistItem('m1', goal.id, 'item-nope', { done: true }, '2026-12-01T11:00:00Z')).toBeNull();
    expect(store.updateChecklistItem('m1', goal.id, added.item.id, { title: 'Fix' }, '2026-12-01T11:00:00Z')?.item.title).toBe('Fix');
    expect(changes).toEqual([]);
    expect(store.get('m1', goal.id)?.updatedAt).toBe('2026-12-01T10:01:00Z');
    store.updateChecklistItem('m1', goal.id, added.item.id, { done: true }, '2026-12-01T11:01:00Z');
    expect(changes).toEqual(['m1']);
  });

  it('archives generated routine rows once and leaves manager and user items untouched', () => {
    const at = '2026-11-24T10:00:00.000Z';
    const goal = store.create('m1', { title: 'Track personal tasks with daily briefs', kind: 'ongoing' }, at);
    store.mutate('m1', (goals) => goals.map((entry) => {
      const { routineChecklistHistory: _history, ...rest } = entry;
      return {
        ...rest,
        checklist: {
          mine: [
            { id: 'routine:p1/task:brief-0', title: 'compiling daily tasks brief', done: false, task: { projectId: 'p1', runId: 'brief-0' } },
            { id: 'user-item', title: 'Buy garden soil', done: false, addedBy: 'user' as const },
            { id: 'manager-item', title: 'Call the library', done: false, addedBy: 'manager' as const, fromMessageId: 'msg-1' },
            { id: 'ticked-item', title: 'Pack a lunch', done: true, doneBy: 'user' as const, doneAt: at },
          ],
        },
      };
    }));
    const current = store.get('m1', goal.id)!;
    const legacy = [
      { id: 'routine:p1/task:brief-0', title: 'Routine run completed', state: 'done' as const, task: { projectId: 'p1', runId: 'brief-0' }, doneAt: at },
      { id: 'routine:p1/task:brief-1', title: 'Routine run completed', state: 'done' as const, task: { projectId: 'p1', runId: 'brief-1' }, doneAt: at },
    ];
    const first = store.migrateRoutineChecklist(current, legacy, '2026-11-25T10:00:00.000Z');
    expect(first.checklist?.mine).toEqual([
      expect.objectContaining({ id: 'routine:p1/task:brief-0', done: true, doneAt: at, title: 'compiling daily tasks brief' }),
      expect.objectContaining({ id: 'user-item', done: false, addedBy: 'user', title: 'Buy garden soil' }),
      expect.objectContaining({ id: 'manager-item', done: false, addedBy: 'manager', title: 'Call the library' }),
      expect.objectContaining({ id: 'ticked-item', done: true, doneBy: 'user', title: 'Pack a lunch' }),
    ]);
    expect(first.routineChecklistHistory).toEqual({ version: 1, items: [legacy[1]] });
    expect(store.migrateRoutineChecklist(first, legacy, '2026-11-26T10:00:00.000Z')).toEqual(first);
    expect(store.migrateRoutineChecklist(first, [], '2026-11-26T10:00:00.000Z').routineChecklistHistory).toEqual(first.routineChecklistHistory);
  });

  it('adds a 101st checklist item and more: a goal holds any number of items', () => {
    const goal = store.create('m1', { title: 'Ship it' }, '2026-12-01T10:00:00Z');
    store.update('m1', goal.id, { checklist: { mine: Array.from({ length: 100 }, (_, i) => ({ id: `mine:${i}`, title: `Item ${i}`, done: i % 2 === 0 })) } }, '2026-12-01T10:01:00Z');
    for (let i = 100; i < 250; i += 1) {
      const added = store.addChecklistItem('m1', goal.id, { title: `Item ${i}` }, '2026-12-01T10:02:00Z');
      expect(added).toMatchObject({ item: { title: `Item ${i}`, done: false } });
    }
    expect(store.get('m1', goal.id)?.checklist?.mine).toHaveLength(250);
    // Survives a reload: the stored file still parses with every item.
    const mine = new GoalsStore(() => {}).get('m1', goal.id)?.checklist?.mine ?? [];
    expect(mine).toHaveLength(250);
    expect(mine.at(-1)?.title).toBe('Item 249');
  });

  it('plain merge preserves source checklist metadata and leaves chat, memory and files on the done goal', () => {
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

  it('merge with carryContents preserves checklist metadata, re-ids collisions, carries chat/memory/files, ignores tmp/lock, and handles memory collisions & full targets without pendingOverflow', () => {
    const at = '2026-12-01T10:00:00.000Z';
    const target = store.create('m1', { title: 'Example goal A' }, at);
    const source = store.create('m1', { title: 'Example goal B' }, at);
    store.update('m1', target.id, {
      checklist: { mine: [{ id: 'shared-id', title: 'Target item', done: false }] },
    }, at);
    store.update('m1', source.id, {
      checklist: {
        mine: [
          { id: 'shared-id', title: 'Source colliding item', done: false },
          { id: 'unique-id', title: 'Source unique item', done: false },
        ],
        gaps: [{ id: 'gap-1', title: 'Uncovered gap' }],
        ticked: { 'tick-1': true },
        dismissed: { 'dismiss-1': true },
      },
    }, at);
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
    expect(result).toMatchObject({ movedChecklistItems: 2, movedMemory: 1, unmovedMemory: 0, movedMessages: 2, movedFiles: 1 });

    // Source keeps its non-mine checklist metadata (gaps, ticked, tickedAt, dismissed).
    expect(result!.merged.checklist).toEqual({
      gaps: [{ id: 'gap-1', title: 'Uncovered gap' }],
      ticked: { 'tick-1': true },
      tickedAt: { 'tick-1': at },
      dismissed: { 'dismiss-1': true },
    });
    // Target keeps its own item and gets both source items, with the colliding id re-id'd.
    const targetMine = result!.target.checklist?.mine ?? [];
    expect(targetMine.map((item) => item.title)).toEqual(['Target item', 'Source colliding item', 'Source unique item']);
    expect(new Set(targetMine.map((item) => item.id)).size).toBe(3);

    // Memory, chat history, extra files (excluding tmp/lock), and quiet summary note all landed in target.
    expect(store.memory('m1', target.id).entries.map((entry) => entry.text)).toEqual(expect.arrayContaining(['Target rule', 'Source rule', 'Same text under another key']));
    const targetMsgs = store.allMessages('m1', target.id);
    expect(targetMsgs.some((m) => m.kind === 'notice' && m.text.includes('Archived chat merged from “Example goal B”'))).toBe(true);
    expect(targetMsgs.some((m) => m.kind === 'user' && m.text === 'First user note')).toBe(true);
    expect(targetMsgs.some((m) => m.kind === 'assistant' && m.text === 'Manager reply')).toBe(true);
    expect(targetMsgs.at(-1)).toMatchObject({
      kind: 'notice',
      text: expect.stringContaining('2 checklist items, 1 memory entry, 2 chat messages, 1 file moved here.'),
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

    // A target with 100+ items still takes every source item: there is no checklist cap.
    const bigTarget = store.create('m1', { title: 'Big target' }, at);
    const bigSource = store.create('m1', { title: 'Big source' }, at);
    store.update('m1', bigTarget.id, {
      checklist: { mine: Array.from({ length: 100 }, (_, i) => ({ id: `t-${i}`, title: `T ${i}`, done: false })) },
    }, at);
    store.addChecklistItem('m1', bigSource.id, { title: 'Extra item' }, at);
    expect(store.canMergeAndDelete('m1', bigSource.id, bigTarget.id, at)).toEqual({ ok: true });
    const moved = store.merge('m1', bigSource.id, bigTarget.id, '2026-12-01T12:00:00.000Z');
    expect(moved?.movedChecklistItems).toBe(1);
    expect(moved?.merged.checklist?.mine).toBeUndefined();
    expect(store.get('m1', bigTarget.id)?.checklist?.mine).toHaveLength(101);
  });

  it('nonEmptyReasons detects chat history, memory, files, and finished or open checklist items while ignoring tmp/lock files', () => {
    const at = '2026-12-01T10:00:00.000Z';
    const empty = store.create('m1', { title: 'Truly empty' }, at);
    expect(store.nonEmptyReasons('m1', empty.id)).toEqual([]);
    // A single kickoff user message with no reply and leftover tmp/lock files still counts as empty.
    store.persistMessage('m1', empty.id, { id: 'k1', seq: 0, at, kind: 'user', sourceTasks: [], text: 'Kickoff' });
    writeFileSync(join(store.goalDir('m1', empty.id), 'memory.json.tmp'), 'temp');
    writeFileSync(join(store.goalDir('m1', empty.id), 'goal.lock'), 'lock');
    expect(store.nonEmptyReasons('m1', empty.id)).toEqual([]);
    // A finished checklist item still counts as non-empty so delete cannot drop its history.
    store.update('m1', empty.id, { checklist: { mine: [{ id: 'done-1', title: 'Finished item', done: true, doneAt: at }] } }, at);
    expect(store.nonEmptyReasons('m1', empty.id)).toEqual(['checklist items']);
    // Adding an assistant reply, memory, or extra file makes it non-empty.
    store.persistMessage('m1', empty.id, { id: 'a1', seq: 1, at, kind: 'assistant', turn: 'chat', sourceTasks: [], text: 'Reply', streaming: false, commands: [] });
    store.setMemory('m1', empty.id, 'k', { kind: 'decision', text: 'Remember this', source: 'user' }, at);
    writeFileSync(join(store.goalDir('m1', empty.id), 'notes.txt'), 'data');
    expect(store.nonEmptyReasons('m1', empty.id)).toEqual(expect.arrayContaining(['checklist items', 'chat history', 'memory', 'files']));
  });

  it('removes pure duplicate PR checklist items on load while keeping user-added items', () => {
    const at = '2026-12-01T10:00:00.000Z';
    const goal = store.create('m1', { title: 'Synthetic load dedupe' }, at);
    const task = { projectId: 'p1', runId: 'r-dup' };
    const goalsPath = join(home, 'managers', 'm1', 'goals.json');
    const raw = JSON.parse(readFileSync(goalsPath, 'utf8'));
    raw.goals = raw.goals.map((entry: Record<string, unknown>) => entry.id === goal.id ? {
      ...entry,
      checklist: {
        mine: [
          { id: 'item-real', title: 'Fix order summary', done: false, task, addedBy: 'user' },
          { id: 'pr:p1#91', title: 'Fix order summary', done: false, task, finalRole: 'merge', addedBy: 'manager' },
          { id: 'item-user-dup', title: 'Double-check PR 91', done: false, task, addedBy: 'user' },
          { id: 'pr:p1#92', title: 'Standalone PR', done: false, finalRole: 'merge', addedBy: 'manager' },
        ],
      },
    } : entry);
    writeFileSync(goalsPath, JSON.stringify(raw, null, 2));

    const loaded = store.get('m1', goal.id);
    expect(loaded?.checklist?.mine?.map((item) => item.id)).toEqual(['item-real', 'item-user-dup', 'pr:p1#92']);
  });

  it('merge with carryContents archives an open question closed, drops its review receipt, and carries the source ticks', () => {
    const at = '2026-12-01T10:00:00.000Z';
    const target = store.create('m1', { title: 'Example goal A' }, at);
    const source = store.create('m1', { title: 'Example goal B' }, at);
    store.update('m1', target.id, { checklist: { ticked: { 'task:p1/shared': false }, mine: [{ id: 'own-item', title: 'Target row', done: false }] } }, at);
    store.update('m1', source.id, { checklist: { ticked: { 'task:p1/r1': true, 'task:p1/shared': true, 'own-item': true }, dismissed: { 'gap-1': true } } }, at);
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
    // The target's own answer for a row wins; the source's other ticks and dismissals come along.
    expect(store.get('m1', target.id)?.checklist).toMatchObject({
      ticked: { 'task:p1/r1': true, 'task:p1/shared': false },
      dismissed: { 'gap-1': true },
    });
    // A source mark keyed like one of the target's own items never lands on the target's row.
    expect(store.get('m1', target.id)?.checklist?.ticked).not.toHaveProperty('own-item');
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
});
