import { describe, expect, it } from 'vitest';
import { managerTaskRouting, taskAgentsOf } from './engine.ts';

describe('taskAgentsOf: a workspace task runs on the workspace’s accounts', () => {
  it('uses the task list when the workspace has one', () => {
    expect(taskAgentsOf({ runner: 'claude', agentProfile: 'second', taskAgents: [{ runner: 'codex', agentProfile: 'work' }] })).toEqual([{ runner: 'codex', agentProfile: 'work' }]);
  });

  it('without a list, follows the workspace’s own agent chain: #1, then its backups, no repeats', () => {
    expect(taskAgentsOf({
      runner: 'claude',
      agentProfile: 'second',
      backups: [{ runner: 'codex', agentProfile: 'work' }, { runner: 'claude', agentProfile: 'second' }, { runner: 'claude' }],
    })).toEqual([{ runner: 'claude', agentProfile: 'second' }, { runner: 'codex', agentProfile: 'work' }, { runner: 'claude' }]);
  });

  it('keeps an older bare taskRunner pin, and no runner means no list', () => {
    expect(taskAgentsOf({ runner: 'claude', agentProfile: 'second', taskRunner: 'codex' })).toBeUndefined();
    expect(taskAgentsOf({})).toBeUndefined();
  });
});

describe('managerTaskRouting: the run engine’s live view of a workspace’s accounts', () => {
  it('gives a workspace with only an agent chain that chain, with its switch and busy limit', () => {
    expect(managerTaskRouting({ runner: 'claude', agentProfile: 'second', backups: [{ runner: 'codex', agentProfile: 'work' }], taskLimitSwitch: 'same-agent', taskBusyAt: 2 }))
      .toEqual({ agents: [{ runner: 'claude', agentProfile: 'second' }, { runner: 'codex', agentProfile: 'work' }], limitSwitch: 'same-agent', maxRunning: 2 });
  });

  it('is null for a missing workspace or one that no longer limits tasks', () => {
    expect(managerTaskRouting(undefined)).toBeNull();
    expect(managerTaskRouting({ runner: 'claude', taskRunner: 'codex' })).toBeNull();
  });
});
