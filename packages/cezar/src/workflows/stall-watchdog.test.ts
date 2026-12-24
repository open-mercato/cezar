import { describe, expect, it } from 'vitest';
import { isStalled, noteAgentOutput, OPEN_TOOL_STALL_FACTOR, type AgentOutputTracker, type StallProbe } from './stall-watchdog.ts';

const MIN = 60_000;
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
    expect(isStalled(open, 10 * MIN, 10 * MIN)).toBe(false);
    expect(isStalled(open, 10 * MIN, 10 * MIN * OPEN_TOOL_STALL_FACTOR)).toBe(true);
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
