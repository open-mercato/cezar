import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isStalled,
  latestAntigravitySubagentActivityMs,
  MAX_TRACKED_SUBAGENTS,
  noteAgentOutput,
  noteUiEvent,
  OPEN_TOOL_STALL_FACTOR,
  resetAgentOutputTracker,
  stallWindowMs,
  type AgentOutputTracker,
  type StallProbe,
} from './stall-watchdog.ts';

const MIN = 60_000;
const UUID_A = '8b8414f9-1a44-488c-80cd-fc448c105df9';
const UUID_B = '0b0f5bc8-94e1-40ef-9c65-708234df4b58';

const probe = (over: Partial<StallProbe> = {}): StallProbe => ({
  runningTurn: true,
  sessionLive: true,
  inFlightChildren: false,
  checkInProgress: false,
  lastOutputAt: 0,
  openToolCalls: 0,
  ...over,
});

describe('isStalled', () => {
  it('flags a running turn silent for the whole window', () => {
    expect(isStalled(probe(), 10 * MIN, 10 * MIN - 1)).toBe(false);
    expect(isStalled(probe(), 10 * MIN, 10 * MIN)).toBe(true);
  });

  it('never flags a run that waits on children, a check, the user or monitoring', () => {
    const now = 60 * MIN;
    expect(isStalled(probe({ inFlightChildren: true }), 10 * MIN, now)).toBe(false);
    expect(isStalled(probe({ checkInProgress: true }), 10 * MIN, now)).toBe(false);
    expect(isStalled(probe({ runningTurn: false }), 10 * MIN, now)).toBe(false);
    expect(isStalled(probe({ sessionLive: false }), 10 * MIN, now)).toBe(false);
    expect(isStalled(probe({ lastOutputAt: undefined }), 10 * MIN, now)).toBe(false);
  });

  it('gives an open tool call (a long build) more room before calling it stuck', () => {
    const open = probe({ openToolCalls: 1 });
    expect(stallWindowMs(open, 10 * MIN)).toBe(10 * MIN * OPEN_TOOL_STALL_FACTOR);
    expect(isStalled(open, 10 * MIN, 10 * MIN)).toBe(false);
    expect(isStalled(open, 10 * MIN, 10 * MIN * OPEN_TOOL_STALL_FACTOR)).toBe(true);
  });

  it('gives async subagent or background work the same 6x window once tool-result returns', () => {
    const asyncWork = probe({ openToolCalls: 0, pendingAsyncWork: true });
    expect(stallWindowMs(asyncWork, 10 * MIN)).toBe(10 * MIN * OPEN_TOOL_STALL_FACTOR);
    expect(isStalled(asyncWork, 10 * MIN, 10 * MIN)).toBe(false);
    expect(isStalled(asyncWork, 10 * MIN, 10 * MIN * OPEN_TOOL_STALL_FACTOR - 1)).toBe(false);
    expect(isStalled(asyncWork, 10 * MIN, 10 * MIN * OPEN_TOOL_STALL_FACTOR)).toBe(true);
  });

  it('is off at 0', () => {
    expect(isStalled(probe(), 0, 600 * MIN)).toBe(false);
  });
});

describe('noteAgentOutput', () => {
  it('stamps every event and tracks tool calls until their result', () => {
    const tracker: AgentOutputTracker = {};
    noteAgentOutput(tracker, { type: 'tool-call', id: 'a', tool: 'Bash', input: {} }, 1);
    expect(tracker.lastOutputAt).toBe(1);
    expect(tracker.openToolCalls?.size).toBe(1);
    noteAgentOutput(tracker, { type: 'tool-result', toolCallId: 'a', result: '', isError: false }, 2);
    expect(tracker.lastOutputAt).toBe(2);
    expect(tracker.openToolCalls?.size).toBe(0);
    noteAgentOutput(tracker, { type: 'tool-call', id: 'b', tool: 'Bash', input: {} }, 3);
    noteAgentOutput(tracker, { type: 'turn-end' }, 4);
    expect(tracker.openToolCalls?.size).toBe(0);
  });

  it('tracks Antigravity subagent launches across subsequent text until turn-end', () => {
    const tracker: AgentOutputTracker = {};
    noteAgentOutput(tracker, { type: 'tool-call', id: 'step_101', tool: 'Task', input: { description: 'QA' } }, 10);
    noteAgentOutput(
      tracker,
      { type: 'tool-result', toolCallId: 'step_101', result: `Round 1 Auto QA: conversation ${UUID_A}`, isError: false },
      20,
    );
    expect(tracker.openToolCalls?.size).toBe(0);
    expect(tracker.pendingAsyncWork).toBe(true);
    expect([...(tracker.antigravitySubagents ?? [])]).toEqual([UUID_A]);

    // Status text printed right after invoking a subagent must not clear async tracking.
    noteAgentOutput(tracker, { type: 'text', text: 'Launched subagent...' }, 30);
    expect(tracker.pendingAsyncWork).toBe(true);
    expect(tracker.antigravitySubagents?.has(UUID_A)).toBe(true);

    noteAgentOutput(tracker, { type: 'turn-end' }, 40);
    expect(tracker.pendingAsyncWork).toBe(false);
    expect(tracker.antigravitySubagents?.size).toBe(0);
  });

  it('tracks background shell commands, run_in_background, schedule and manage_subagents', () => {
    const bg: AgentOutputTracker = {};
    noteAgentOutput(bg, { type: 'tool-call', id: 'c1', tool: 'Bash', input: { command: 'npm test', run_in_background: true } }, 1);
    noteAgentOutput(bg, { type: 'tool-result', toolCallId: 'c1', result: 'started', isError: false }, 2);
    expect(bg.pendingAsyncWork).toBe(true);

    const taskStatus: AgentOutputTracker = {};
    noteAgentOutput(taskStatus, { type: 'tool-call', id: 'c2', tool: 'manage_task', input: { Action: 'status' } }, 1);
    noteAgentOutput(taskStatus, { type: 'tool-result', toolCallId: 'c2', result: 'Task: x/task-1\nStatus: RUNNING\n', isError: false }, 2);
    expect(taskStatus.pendingAsyncWork).toBe(true);

    const timer: AgentOutputTracker = {};
    noteAgentOutput(timer, { type: 'tool-call', id: 'c3', tool: 'schedule', input: { DurationSeconds: 180 } }, 1);
    expect(timer.pendingAsyncWork).toBe(true);

    const managed: AgentOutputTracker = {};
    noteAgentOutput(managed, { type: 'tool-call', id: 'm1', tool: 'manage_subagents', input: { Action: 'list' } }, 1);
    noteAgentOutput(
      managed,
      { type: 'tool-result', toolCallId: 'm1', result: `You have 1 active subagent(s):\n[{"conversationId":"${UUID_A}","state":"running"}]`, isError: false },
      2,
    );
    expect(managed.antigravitySubagents?.has(UUID_A)).toBe(true);
    noteAgentOutput(managed, { type: 'tool-call', id: 'm1b', tool: 'manage_subagents', input: { Action: 'list' } }, 2.5);
    noteAgentOutput(
      managed,
      { type: 'tool-result', toolCallId: 'm1b', result: `[{"conversationId":"${UUID_A}","state":"completed"},{"conversationId":"${UUID_B}","state":"working"}]`, isError: false },
      2.6,
    );
    expect([...(managed.antigravitySubagents ?? [])]).toEqual([UUID_B]);
    noteAgentOutput(managed, { type: 'tool-call', id: 'm1c', tool: 'manage_subagents', input: { Action: 'list' } }, 2.7);
    noteAgentOutput(
      managed,
      { type: 'tool-result', toolCallId: 'm1c', result: `[{"conversationId":"${UUID_B}","state":"completed"}]`, isError: false },
      2.8,
    );
    expect(managed.antigravitySubagents?.size).toBe(0);
    noteAgentOutput(managed, { type: 'tool-call', id: 'm1d', tool: 'manage_subagents', input: { Action: 'list' } }, 2.9);
    noteAgentOutput(
      managed,
      { type: 'tool-result', toolCallId: 'm1d', result: `[{"conversationId":"${UUID_A}","state":"running"}]`, isError: false },
      2.95,
    );
    noteAgentOutput(managed, { type: 'tool-call', id: 'm2', tool: 'manage_subagents', input: { Action: 'kill', ConversationIds: [UUID_A] } }, 3);
    expect(managed.antigravitySubagents?.has(UUID_A)).toBe(false);

    // Failed subagent launches do not count as active async work.
    const failed: AgentOutputTracker = {};
    noteAgentOutput(failed, { type: 'tool-call', id: 'f1', tool: 'Task', input: {} }, 1);
    noteAgentOutput(failed, { type: 'tool-result', toolCallId: 'f1', result: `error: conversation ${UUID_A}`, isError: true }, 2);
    expect(failed.pendingAsyncWork).toBeUndefined();
    expect(failed.antigravitySubagents).toBeUndefined();
  });

  it('caps tracked subagent IDs and clears everything on resetAgentOutputTracker', () => {
    const tracker: AgentOutputTracker = {};
    for (let i = 0; i < MAX_TRACKED_SUBAGENTS + 5; i++) {
      const hex = i.toString(16).padStart(12, '0');
      noteAgentOutput(tracker, { type: 'tool-call', id: `t${i}`, tool: 'Task', input: {} }, i * 2);
      noteAgentOutput(tracker, { type: 'tool-result', toolCallId: `t${i}`, result: `w: conversation 00000000-0000-4000-8000-${hex}`, isError: false }, i * 2 + 1);
    }
    expect(tracker.antigravitySubagents?.size).toBe(MAX_TRACKED_SUBAGENTS);
    resetAgentOutputTracker(tracker, 999);
    expect(tracker.lastOutputAt).toBe(999);
    expect(tracker.openToolCalls).toBeUndefined();
    expect(tracker.openToolNames).toBeUndefined();
    expect(tracker.pendingAsyncWork).toBeUndefined();
    expect(tracker.antigravitySubagents).toBeUndefined();
  });
});

describe('noteUiEvent', () => {
  it('stamps activity UI events and ignores terminal or ask events', () => {
    const tracker: AgentOutputTracker = { lastOutputAt: 10 };
    noteUiEvent(tracker, { type: 'item.delta', itemId: 'msg_1', field: 'text', delta: 'hi' }, 50);
    expect(tracker.lastOutputAt).toBe(50);
    noteUiEvent(tracker, { type: 'session.ended', reason: 'end_turn' }, 90);
    noteUiEvent(tracker, { type: 'session.error', message: 'boom', fatal: true }, 95);
    noteUiEvent(tracker, { type: 'ask.requested', requestId: 'a1', questions: [] }, 100);
    expect(tracker.lastOutputAt).toBe(50);
  });
});

describe('latestAntigravitySubagentActivityMs', () => {
  it('returns the newest transcript mtime across valid UUIDs and ignores traversal or missing files', () => {
    const home = mkdtempSync(join(tmpdir(), 'cez-agy-home-'));
    try {
      const logA = join(home, 'brain', UUID_A, '.system_generated', 'logs');
      const logB = join(home, 'brain', UUID_B, '.system_generated', 'logs');
      mkdirSync(logA, { recursive: true });
      mkdirSync(logB, { recursive: true });
      const fileA = join(logA, 'transcript.jsonl');
      const fileB = join(logB, 'transcript.jsonl');
      writeFileSync(fileA, '{}\n');
      writeFileSync(fileB, '{}\n');
      const tA = new Date('2026-12-27T17:15:00.000Z');
      const tB = new Date('2026-12-27T17:21:00.000Z');
      utimesSync(fileA, tA, tA);
      utimesSync(fileB, tB, tB);

      expect(latestAntigravitySubagentActivityMs(new Set([UUID_A, UUID_B, '../../etc/passwd', '11111111-1111-1111-1111-111111111111']), home))
        .toBe(tB.getTime());
      expect(latestAntigravitySubagentActivityMs(new Set(['../../etc/passwd']), home)).toBeUndefined();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('lastActivityAt (live run 78b662fd read idle since its step opened)', () => {
  it('counts a turn finished inside a long Continue step', async () => {
    const { lastActivityAt } = await import('../runs/run-index.ts');
    const run = {
      createdAt: '2026-12-04T10:00:00.000Z',
      startedAt: '2026-12-04T10:00:00.000Z',
      steps: [{ startedAt: '2026-12-04T17:34:19.000Z' }],
    };
    expect(lastActivityAt(run)).toBe('2026-12-04T17:34:19.000Z');
    expect(lastActivityAt({ ...run, lastTurnAt: '2026-12-04T17:55:25.000Z' })).toBe('2026-12-04T17:55:25.000Z');
  });
});
