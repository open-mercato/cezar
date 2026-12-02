import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Manager } from '@open-mercato/cezar-contract';
import { GoalsStore } from './goals-store.ts';
import { readMemory, writeMemory } from './memory.ts';
import { isManagerReadOnly, WorkspaceReorg } from './reorg.ts';
import { ManagerStore } from './store.ts';

const textOf = (message: object): string => ('text' in message && typeof message.text === 'string' ? message.text : '');

const NOW = '2026-12-02T16:00:00.000Z';

function mkManager(id: string, name: string, over: Partial<Manager> = {}): Manager {
  return {
    id,
    name,
    instructions: '',
    projects: ['shop'],
    cronMinutes: 15,
    avatar: 1,
    notify: true,
    followUp: true,
    jobs: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

describe('WorkspaceReorg', () => {
  let home: string;
  let prevHome: string | undefined;
  let managerStore: ManagerStore;
  let goalsStore: GoalsStore;
  let clock: number;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cezar-reorg-'));
    prevHome = process.env.CEZ_HOME;
    process.env.CEZ_HOME = home;
    managerStore = new ManagerStore();
    goalsStore = new GoalsStore();
    clock = Date.parse(NOW);
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
  });

  function makeReorg() {
    const removed: string[] = [];
    const changed: string[][] = [];
    const restored: string[] = [];
    const reorg = new WorkspaceReorg({
      managerStore,
      goalsStore,
      removeManager: async (id) => {
        removed.push(id);
        managerStore.mutate((all) => all.filter((m) => m.id !== id));
        managerStore.removeFiles(id);
        return true;
      },
      onChanged: (ids) => changed.push([...ids]),
      onRestored: (id) => restored.push(id),
      now: () => clock,
    });
    return { reorg, removed, changed, restored };
  }

  it('detects read-only workspaces accurately', () => {
    expect(isManagerReadOnly(mkManager('a', 'A', { access: 'read' }))).toBe(true);
    expect(isManagerReadOnly(mkManager('a', 'A', { access: 'read', projectAccess: { shop: 'write' } }))).toBe(false);
    expect(isManagerReadOnly(mkManager('a', 'A', { projects: ['shop', 'api'], projectAccess: { shop: 'read', api: 'read' } }))).toBe(true);
    expect(isManagerReadOnly(mkManager('a', 'A', { projects: ['shop', 'api'], projectAccess: { shop: 'read', api: 'write' } }))).toBe(false);
    expect(isManagerReadOnly(mkManager('a', 'A', { projects: 'all' }))).toBe(false);
  });

  it('moves a goal with tasks, routines, checklist, chat, memory, and adds missing projects (write or read-only), with full undo', () => {
    const job = { id: 'j-sync', name: 'Nightly sync', prompt: 'Check sync', everyMinutes: 60, enabled: true };
    managerStore.mutate(() => [
      mkManager('dl', 'Delivery', { projects: ['shop', 'mobile'], jobs: [job] }),
      mkManager('rev', 'Reviews', { projects: ['api'], projectAccess: { api: 'read' } }),
    ]);
    // Existing goal in target so we verify moved goal lands at the top
    goalsStore.create('rev', { title: 'Existing review goal' }, NOW);

    const g = goalsStore.create('dl', { title: 'Offline mode', purpose: 'Work offline', projects: ['mobile'] }, NOW);
    goalsStore.linkTask('dl', g.id, { projectId: 'mobile', runId: 'r-1' }, NOW);
    goalsStore.linkRoutine('dl', g.id, { kind: 'manager-job', jobId: 'j-sync' }, NOW);
    goalsStore.update('dl', g.id, { checklist: { mine: [{ id: 'm1', title: 'Test airplane mode', done: false }] } }, NOW);
    goalsStore.appendUserMessage('dl', g.id, 'Can we ship offline sync?', NOW);
    goalsStore.setMemory('dl', g.id, 'offline-note', { kind: 'decision', text: 'Use IndexedDB', source: 'user' }, NOW);

    const { reorg } = makeReorg();
    const moved = reorg.moveGoal('dl', g.id, 'rev', '2026-12-02T16:05:00.000Z');
    expect('error' in moved).toBe(false);
    if ('error' in moved) return;

    expect(moved.addedProjects).toEqual(['mobile']);
    expect(goalsStore.list('dl')).toHaveLength(0);
    // Moved goal lands at the TOP of target's goals
    const revGoals = goalsStore.list('rev');
    expect(revGoals[0]!.id).toBe(moved.goal.id);
    expect(revGoals[0]!.taskRefs).toHaveLength(1);
    expect(revGoals[0]!.routineRefs).toHaveLength(1);
    expect(revGoals[0]!.checklist?.mine).toHaveLength(1);
    // Chat + memory moved, plus quiet "Moved here from Delivery." notice
    const revMsgs = goalsStore.allMessages('rev', moved.goal.id);
    expect(revMsgs.map((m) => textOf(m))).toEqual(['Can we ship offline sync?', 'Moved here from Delivery.']);
    expect(goalsStore.memory('rev', moved.goal.id).entries).toHaveLength(1);
    // Target is read-only, so added project gets read-only access; routine moved to target
    const revMgr = managerStore.get('rev')!;
    expect(revMgr.projects).toEqual(['api', 'mobile']);
    expect(revMgr.projectAccess).toEqual({ api: 'read', mobile: 'read' });
    expect(revMgr.jobs.map((j) => j.id)).toEqual(['j-sync']);
    expect(managerStore.get('dl')!.jobs).toEqual([]);
    expect(managerStore.messages('dl').some((m) => textOf(m).includes('Moved “Offline mode” to Reviews.'))).toBe(true);

    // Undo restores everything cleanly
    const undone = reorg.undoMoveGoal(moved.undoToken, '2026-12-02T16:05:05.000Z');
    expect('error' in undone).toBe(false);
    expect(goalsStore.list('rev')).toHaveLength(1);
    expect(goalsStore.list('dl')).toHaveLength(1);
    expect(goalsStore.allMessages('dl', g.id).map((m) => textOf(m))).toEqual(['Can we ship offline sync?']);
    expect(goalsStore.memory('dl', g.id).entries).toHaveLength(1);
    expect(managerStore.get('rev')!.projects).toEqual(['api']);
    expect(managerStore.get('rev')!.projectAccess).toEqual({ api: 'read' });
    expect(managerStore.get('rev')!.jobs).toEqual([]);
    expect(managerStore.get('dl')!.jobs.map((j) => j.id)).toEqual(['j-sync']);
    expect(managerStore.messages('dl')).toEqual([]);
  });

  it('keeps pasted attachments reachable through a merge, its undo, and a goal move (#2616 review)', async () => {
    managerStore.mutate(() => [mkManager('a', 'Alpha'), mkManager('b', 'Beta'), mkManager('c', 'Gamma')]);
    const png = { data: Buffer.from('img').toString('base64'), mediaType: 'image/png' as const };
    const chat = managerStore.saveAttachment('a', png, 1).saved;
    managerStore.persistMessage('a', { id: 'u1', seq: 1, at: NOW, kind: 'user', text: 'see this', attachments: [chat] });
    const goal = goalsStore.create('a', { title: 'Fix the header' }, NOW);
    const goalFile = managerStore.saveAttachment('a', png, 2).saved;
    goalsStore.persistMessage('a', goal.id, { id: 'g1', seq: goalsStore.nextSeq('a', goal.id), at: NOW, kind: 'user', text: 'and this', attachments: [goalFile] });

    const { reorg } = makeReorg();
    const moved = reorg.moveGoal('a', goal.id, 'c', NOW);
    expect('error' in moved).toBe(false);
    expect(existsSync(join(managerStore.attachmentsDir('c'), goalFile.file))).toBe(true);
    expect(existsSync(join(managerStore.attachmentsDir('c'), chat.file))).toBe(false);

    const merged = await reorg.mergeWorkspace('a', 'b', NOW);
    if ('error' in merged) throw new Error(merged.error);
    expect(existsSync(managerStore.dir('a'))).toBe(false);
    expect(existsSync(join(managerStore.attachmentsDir('b'), chat.file))).toBe(true);

    reorg.undoMergeWorkspace(merged.undoToken);
    expect(existsSync(join(managerStore.attachmentsDir('a'), chat.file))).toBe(true);
  });

  it('undo keeps what was written after the merge or move: messages and settings (#2616 review)', async () => {
    managerStore.mutate(() => [mkManager('a', 'Alpha'), mkManager('b', 'Beta', { instructions: 'Be brief' }), mkManager('c', 'Gamma')]);
    managerStore.persistMessage('a', { id: 'old', seq: 1, at: NOW, kind: 'user', text: 'from alpha' });
    const goal = goalsStore.create('b', { title: 'Move me' }, NOW);
    const { reorg } = makeReorg();

    const moved = reorg.moveGoal('b', goal.id, 'c', NOW);
    if ('error' in moved) throw new Error(moved.error);
    managerStore.persistMessage('b', { id: 'after-move', seq: managerStore.nextSeq('b'), at: NOW, kind: 'user', text: 'typed meanwhile' });
    reorg.undoMoveGoal(moved.undoToken, NOW);
    expect(managerStore.messages('b').map((m) => m.id)).toEqual(['after-move']);

    const merged = await reorg.mergeWorkspace('a', 'b', NOW);
    if ('error' in merged) throw new Error(merged.error);
    managerStore.persistMessage('b', { id: 'after-merge', seq: managerStore.nextSeq('b'), at: NOW, kind: 'user', text: 'typed meanwhile' });
    managerStore.update('b', (current) => ({ ...current, notify: false }));
    reorg.undoMergeWorkspace(merged.undoToken);
    expect(managerStore.messages('b').map((m) => m.id)).toEqual(['after-move', 'after-merge']);
    expect(managerStore.get('b')).toMatchObject({ instructions: 'Be brief', notify: false });
    expect(managerStore.messages('a').map((m) => m.id)).toEqual(['old']);
  });

  it('refuses a merge or move the target has no routine room for, instead of dropping routines (#2616 review)', async () => {
    const jobs = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, name: `${prefix}${i}`, prompt: 'p', everyMinutes: 60, enabled: true }));
    managerStore.mutate(() => [mkManager('a', 'Alpha', { jobs: jobs('a', 2) }), mkManager('b', 'Beta', { jobs: jobs('b', 31) })]);
    const goal = goalsStore.create('a', { title: 'Two routines' }, NOW);
    goalsStore.linkRoutine('a', goal.id, { kind: 'manager-job', jobId: 'a0' }, NOW);
    goalsStore.linkRoutine('a', goal.id, { kind: 'manager-job', jobId: 'a1' }, NOW);
    const { reorg } = makeReorg();
    expect(reorg.moveGoal('a', goal.id, 'b', NOW)).toMatchObject({ status: 409 });
    expect(await reorg.mergeWorkspace('a', 'b', NOW)).toMatchObject({ status: 409 });
    expect(managerStore.get('a')?.jobs).toHaveLength(2);
    expect(goalsStore.get('a', goal.id)?.routineRefs).toHaveLength(2);
  });

  it('merges an active or closed workspace into another, keeping target settings, and supports full undo', async () => {
    const docsJob = { id: 'j-docs', name: 'Check broken links', prompt: 'Check links', everyMinutes: 120, enabled: true };
    managerStore.mutate(() => [
      mkManager('dl', 'Delivery', {
        projects: ['shop'],
        instructions: 'Ship fast',
        runner: 'claude',
        agentProfile: 'work',
        autonomy: 'routine',
        notifyMode: 'decisions',
        mergeProposals: 'card',
      }),
      mkManager('dk', 'Docs site', {
        projects: ['docs'],
        instructions: 'Keep guides concise',
        runner: 'codex',
        agentProfile: 'personal',
        autonomy: 'all',
        notifyMode: 'off',
        mergeProposals: 'off',
        inactive: { since: NOW },
        closed: { reason: 'No activity', closedAt: NOW },
        jobs: [docsJob],
      }),
    ]);

    const activeGoal = goalsStore.create('dk', { title: 'Update quickstart', projects: ['docs'] }, NOW);
    goalsStore.linkRoutine('dk', activeGoal.id, { kind: 'manager-job', jobId: 'j-docs' }, NOW);
    const doneGoal = goalsStore.create('dk', { title: 'Launch v1 docs', projects: ['docs'] }, NOW);
    goalsStore.setLifecycle('dk', doneGoal.id, 'done', NOW);

    managerStore.persistMessage('dk', { id: 'm1', seq: 0, at: NOW, kind: 'user', text: 'Check the sidebar links' });
    writeMemory(managerStore.dir('dk'), {
      entries: [{ key: 'tone', kind: 'preference', text: 'Use short sentences', updatedAt: NOW, source: 'user' }],
    });

    const { reorg, removed, restored } = makeReorg();
    const merged = await reorg.mergeWorkspace('dk', 'dl', '2026-12-02T16:10:00.000Z');
    expect('error' in merged).toBe(false);
    if ('error' in merged) return;

    expect(merged.movedGoals).toBe(2);
    expect(merged.movedActiveGoals).toBe(1);
    expect(merged.movedRoutines).toBe(1);
    expect(merged.addedProjects).toEqual(['docs']);
    expect(removed).toEqual(['dk']);
    expect(managerStore.get('dk')).toBeUndefined();

    const dl = managerStore.get('dl')!;
    // Target's agent, accounts, autonomy, and notification settings WIN
    expect(dl.runner).toBe('claude');
    expect(dl.agentProfile).toBe('work');
    expect(dl.autonomy).toBe('routine');
    expect(dl.notifyMode).toBe('decisions');
    expect(dl.mergeProposals).toBe('card');
    // Projects, rules, routines, goals, memory, and chat (under "From Docs site") moved in
    expect(dl.projects).toEqual(['shop', 'docs']);
    expect(dl.instructions).toContain('Ship fast');
    expect(dl.instructions).toContain('From Docs site:\nKeep guides concise');
    expect(dl.jobs.map((j) => j.id)).toEqual(['j-docs']);
    expect(goalsStore.list('dl').map((g) => g.title)).toEqual(['Update quickstart', 'Launch v1 docs']);
    expect(readMemory(managerStore.dir('dl'))?.entries.map((e) => e.key)).toEqual(['tone']);
    const dlTexts = managerStore.messages('dl').map((m) => textOf(m));
    expect(dlTexts[0]).toBe('From Docs site');
    expect(dlTexts[1]).toBe('Check the sidebar links');
    expect(dlTexts[2]).toContain('Merged Docs site in:');

    // Undo restores Docs site (closed) and reverts Delivery completely
    const undone = reorg.undoMergeWorkspace(merged.undoToken);
    expect('error' in undone).toBe(false);
    expect(restored).toEqual(['dk']);
    const dkBack = managerStore.get('dk')!;
    expect(dkBack.name).toBe('Docs site');
    expect(dkBack.inactive).toEqual({ since: NOW });
    expect(dkBack.closed?.reason).toBe('No activity');
    expect(dkBack.jobs.map((j) => j.id)).toEqual(['j-docs']);
    expect(goalsStore.list('dk').map((g) => g.title)).toEqual(['Update quickstart', 'Launch v1 docs']);
    expect(managerStore.messages('dk').map((m) => textOf(m))).toEqual(['Check the sidebar links']);
    expect(readMemory(managerStore.dir('dk'))?.entries.map((e) => e.key)).toEqual(['tone']);

    const dlBack = managerStore.get('dl')!;
    expect(dlBack.projects).toEqual(['shop']);
    expect(dlBack.instructions).toBe('Ship fast');
    expect(dlBack.jobs).toEqual([]);
    expect(goalsStore.list('dl')).toEqual([]);
    expect(managerStore.messages('dl')).toEqual([]);
    expect(readMemory(managerStore.dir('dl'))).toBeUndefined();
  });
});
