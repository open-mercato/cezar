import { describe, expect, it } from 'vitest';
import type { ManagerMessage, SayTaskDefaults } from '@open-mercato/cezar-contract';

import { applyTaskDefaults, cleanTaskDefaults, messagesTaskDefaults, taskDefaultsNote } from './task-defaults.ts';

const task = { projectId: 'shop', task: 'Fix the totals' };
const user = (id: string, taskDefaults?: SayTaskDefaults): ManagerMessage =>
  ({ id, seq: 1, at: '2026-12-04T00:00:00.000Z', kind: 'user', text: 'x', ...(taskDefaults ? { taskDefaults } : {}) }) as ManagerMessage;

describe('task defaults', () => {
  it('drops empty keys and answers undefined when nothing is left', () => {
    expect(cleanTaskDefaults({ runner: 'codex', model: '  gpt-5 ', workflow: undefined })).toEqual({ runner: 'codex', model: 'gpt-5' });
    expect(cleanTaskDefaults({})).toBeUndefined();
    expect(cleanTaskDefaults(undefined)).toBeUndefined();
  });

  it('reads the newest of the turn messages that carries options', () => {
    expect(messagesTaskDefaults([user('a', { runner: 'codex' }), user('b'), user('c', { workflow: 'bugfix' }), undefined])).toEqual({ workflow: 'bugfix' });
    expect(messagesTaskDefaults([user('a')])).toBeUndefined();
  });

  it('fills only what the manager left out', () => {
    const { input, applied } = applyTaskDefaults({ ...task, model: 'opus' }, { runner: 'codex', model: 'gpt-5', workflow: 'bugfix' }, {}, false);
    expect(input).toEqual({ ...task, runner: 'codex', model: 'opus', workflow: 'bugfix' });
    expect(applied).toEqual(['runner codex', 'workflow bugfix']);
  });

  it('leaves out a runner the workspace does not allow, and the model picked for it', () => {
    const defaults = { runner: 'codex' as const, model: 'gpt-5' };
    expect(applyTaskDefaults(task, defaults, { taskRunner: 'claude' }, false)).toEqual({ input: task, applied: [] });
    expect(applyTaskDefaults(task, defaults, { taskAgents: [{ runner: 'claude' }] }, false)).toEqual({ input: task, applied: [] });
    expect(applyTaskDefaults(task, defaults, { taskAgents: [{ runner: 'codex' }] }, false).applied).toEqual(['runner codex', 'model gpt-5']);
    // The manager pointed the task somewhere itself: its choice stands.
    expect(applyTaskDefaults({ ...task, runner: 'claude' }, defaults, {}, false).input).toEqual({ ...task, runner: 'claude' });
  });

  it('keeps a model alone for the workspace runner, and no workflow in a read-only project', () => {
    expect(applyTaskDefaults(task, { model: 'gpt-5', workflow: 'bugfix' }, {}, true)).toEqual({ input: { ...task, model: 'gpt-5' }, applied: ['model gpt-5'] });
  });

  it('tells the turn about the options, and nothing without them', () => {
    expect(taskDefaultsNote({ runner: 'codex', workflow: 'bugfix' })).toContain('runner codex, workflow bugfix');
    expect(taskDefaultsNote(undefined)).toBe('');
  });
});
