import { describe, expect, it } from 'vitest';
import { QUICK_TASKS_GOAL, type Goal, type Manager } from '@open-mercato/cezar-contract';

import { routeSay, type SayWorkspace } from './say-route.ts';

const AT = '2026-12-01T10:00:00.000Z';
const manager = (id: string, name: string, extra: Partial<Manager> = {}): Manager => ({
  id, name, instructions: '', avatar: 0, projects: [], cronMinutes: 0, jobs: [], createdAt: AT, updatedAt: AT, ...extra,
});
const goal = (managerId: string, id: string, title: string, extra: Partial<Goal> = {}): Goal => ({
  id, managerId, title, kind: 'ongoing', status: 'active', taskRefs: [], routineRefs: [], createdAt: AT, updatedAt: AT, ...extra,
});
const ws = (m: Manager, goals: Goal[] = [], lastUsedAt = AT): SayWorkspace => ({ manager: m, goals, lastUsedAt });

const shop = ws(manager('shop', 'Storefront', { projects: ['shop-web'] }), [
  goal('shop', 'checkout', 'Ship checkout redesign'),
  goal('shop', 'quick-tasks', QUICK_TASKS_GOAL.title),
], '2026-12-03T10:00:00.000Z');
const notes = ws(manager('notes', 'Notes app', { projects: ['notes'] }), [
  goal('notes', 'empty', 'Friendlier empty states'),
], '2026-12-02T10:00:00.000Z');
const ref = (w: SayWorkspace, goalId?: string, goalTitle?: string) => ({
  workspaceId: w.manager.id, workspaceName: w.manager.name, paused: false, ...(goalId ? { goalId, goalTitle } : {}),
});

describe('routeSay', () => {
  it('answers no target when there is no open workspace', () => {
    expect(routeSay({ text: 'hello' }, [])).toEqual({ target: null, sure: true, alternative: null, reason: 'a new workspace for the repository cezar runs in' });
    const closed = ws(manager('old', 'Old', { closed: { reason: 'manual', closedAt: AT } as Manager['closed'] }));
    expect(routeSay({ text: 'hello' }, [closed])).toEqual({ target: null, sure: true, alternative: null, reason: 'a new workspace for the repository cezar runs in' });
  });

  it('is sure of a goal whose title words the text uses', () => {
    expect(routeSay({ text: 'The checkout redesign needs a coupon field', currentWorkspaceId: 'notes' }, [shop, notes]))
      .toEqual({ target: ref(shop, 'checkout', 'Ship checkout redesign'), sure: true, alternative: null, reason: 'as a message · matches “checkout redesign”' });
  });

  it('is sure of a goal named by the existing follow-up rule, across workspaces', () => {
    expect(routeSay({ text: 'For Friendlier empty states, add an illustration' }, [shop, notes]))
      .toEqual({ target: ref(notes, 'empty', 'Friendlier empty states'), sure: true, alternative: null, reason: 'as a message · you named “Friendlier empty states”' });
  });

  it('is sure of the goal tracking a referenced task', () => {
    const tracked = ws(manager('ops', 'Ops'), [goal('ops', 'ci', 'Green CI', { taskRefs: [{ projectId: 'shop-web', runId: 'abcdef12-0000', linkedAt: AT }] })]);
    expect(routeSay({ text: 'Continue [[task:shop-web/abcdef12-0000]] please' }, [shop, notes, tracked]))
      .toMatchObject({ target: ref(tracked, 'ci', 'Green CI'), reason: 'as a message · it tracks that task' });
  });

  it('is sure of an @name or a named project, without a goal when none fits', () => {
    expect(routeSay({ text: '@notes tidy the sidebar' }, [shop, notes])).toEqual({ target: ref(notes), sure: true, alternative: null, reason: 'the workspace decides · you wrote @notes' });
    expect(routeSay({ text: 'tidy the shop-web header' }, [shop, notes], new Map([['shop-web', 'Shop Web']])))
      .toEqual({ target: ref(shop), sure: true, alternative: null, reason: 'the workspace decides · mentions Shop Web' });
  });

  it('guesses the workspace in view and offers one alternative', () => {
    expect(routeSay({ text: 'Make it nicer', currentWorkspaceId: 'notes' }, [shop, notes]))
      .toEqual({ target: ref(notes), sure: false, alternative: ref(shop), reason: 'the workspace decides · best guess: the workspace you are in' });
    expect(routeSay({ text: 'Make it nicer' }, [notes, shop]))
      .toEqual({ target: ref(shop), sure: false, alternative: ref(notes), reason: 'the workspace decides · best guess: the last workspace you used' });
  });

  it('breaks a tie with the workspace in view and offers the other match', () => {
    const blog = ws(manager('blog', 'Blog'), [goal('blog', 'redesign', 'Checkout redesign copy')], '2026-11-01T00:00:00.000Z');
    const text = 'the checkout redesign is slow';
    expect(routeSay({ text, currentWorkspaceId: 'blog' }, [shop, blog]))
      .toEqual({ target: ref(blog, 'redesign', 'Checkout redesign copy'), sure: false, alternative: ref(shop, 'checkout', 'Ship checkout redesign'), reason: 'as a message · best guess: matches “checkout redesign”' });
    expect(routeSay({ text }, [blog, shop]).target).toEqual(ref(shop, 'checkout', 'Ship checkout redesign'));
  });

  it('flags a paused target and leaves paused workspaces out of guesses', () => {
    const paused = ws(manager('notes', 'Notes app', { inactive: { since: AT } }), [...notes.goals], '2026-12-09T00:00:00.000Z');
    expect(routeSay({ text: '@notes tidy' }, [shop, paused]).target).toEqual({ ...ref(paused), paused: true });
    expect(routeSay({ text: 'Make it nicer' }, [shop, paused])).toMatchObject({ target: ref(shop), sure: false, alternative: { ...ref(paused), paused: true } });
    expect(routeSay({ text: 'Make it nicer', currentWorkspaceId: 'notes' }, [shop, paused]).target).toEqual({ ...ref(paused), paused: true });
  });

  it('is sure when only one workspace exists', () => {
    expect(routeSay({ text: 'Make it nicer' }, [shop])).toEqual({ target: ref(shop), sure: true, alternative: null, reason: 'the workspace decides · your only workspace' });
  });
});
