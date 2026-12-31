import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent } from './agent-runner.js';
import type { UiEvent } from './ui-events.ts';
import { KILL_GRACE_MS } from './claude-cli-runner.js';
import { CodexAppServerRunner, codexThreadOverrides, userInputAnswers } from './codex-app-server-runner.js';
import { recordOwnSignal, resetOwnSignalsForTests } from './process-signals.ts';
import { RunStore } from '../runs/store.ts';
import { ENDPOINT_KEY, ENDPOINT_URL } from './api-key-endpoint.ts';

const MOCK_BIN = fileURLToPath(
  new URL('./__fixtures__/codex/mock-codex-app-server.mjs', import.meta.url),
);

type RpcRequest = { method?: string; params?: Record<string, unknown> };

function requestsFrom(file: string): RpcRequest[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as RpcRequest);
}

async function waitForRequest(file: string, method: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (requestsFrom(file).some((request) => request.method === method)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for mock Codex request: ${method}`);
}

function paramsFor(requests: RpcRequest[], method: string): Record<string, unknown> {
  const request = requests.find((candidate) => candidate.method === method);
  if (!request) throw new Error(`missing mock Codex request: ${method}`);
  return request.params ?? {};
}

/** Only the escalation tests below swap the child out; every other test in this
 *  file keeps spawning the real mock app-server through the untouched `spawn`. */
const spawnHook = vi.hoisted(() => ({ override: null as null | (() => unknown) }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) =>
      spawnHook.override ? spawnHook.override() : actual.spawn(...args),
  };
});

/**
 * #703 backend parity — `claude-cli-runner.test.ts` proves the Claude half;
 * this is the same session-level shape for Codex. The fix only holds if BOTH
 * runners classify a cezar-initiated 128+signal exit as a teardown note rather
 * than an agent failure, so the Codex branch needs its own regression.
 */
describe('a teardown cezar initiated (codex app-server)', () => {
  it('settles the session instead of failing it when the app-server exits 143', async () => {
    const runner = new CodexAppServerRunner({ bin: MOCK_BIN, timeoutMs: 0 });
    const events: AgentEvent[] = [];
    let sawText: () => void = () => {};
    const firstText = new Promise<void>((resolve) => {
      sawText = resolve;
    });
    const session = runner.startSession(
      // MOCK_CODEX_IGNORE_EOF makes the mock stay deaf to stdin EOF and exit
      // 143 on SIGTERM — the real shape reported in #703.
      { userPrompt: 'check the working tree', cwd: process.cwd(), env: { MOCK_CODEX_IGNORE_EOF: '1' } },
      (event) => {
        events.push(event);
        if (event.type === 'text') sawText();
      },
    );
    await firstText;

    // The cancel path; the EOF watchdog reaches the same `terminatedByCezar`.
    session.interrupt();
    const result = await session.result;

    expect(result.text).toBe('Checking the working tree.');
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(events.at(-1)).toEqual({ type: 'done' });
    expect(
      events.some((e) => e.type === 'note' && e.message.includes('terminated by cezar (code 143)')),
    ).toBe(true);
  }, 15_000);

  // Telemetry 3ac6bbe3 parity: the same SIGTERM reaching cezar and the app-server at once.
  describe('a 143 exit while cezar itself is being signalled', () => {
    afterEach(() => resetOwnSignalsForTests());

    async function killedFromOutside(cezarSignalled = false): Promise<{ outcome: Promise<string>; events: AgentEvent[] }> {
      const events: AgentEvent[] = [];
      let sawText: () => void = () => {};
      const firstText = new Promise<void>((resolve) => { sawText = resolve; });
      const session = new CodexAppServerRunner({ bin: MOCK_BIN, timeoutMs: 0 }).startSession(
        { userPrompt: 'check the working tree', cwd: process.cwd(), env: { MOCK_CODEX_IGNORE_EOF: '1' } },
        (event) => {
          events.push(event);
          if (event.type === 'text') sawText();
        },
      );
      await firstText;
      // After the session started: a signal older than its `startedAt` is ignored by design.
      if (cezarSignalled) recordOwnSignal('SIGTERM');
      process.kill(session.pid!, 'SIGTERM');
      return { outcome: session.result.then(() => 'resolved', (err: Error) => err.message), events };
    }

    it('settles as an interruption once the hold ends, not a crash', async () => {
      resetOwnSignalsForTests(500);
      const { outcome, events } = await killedFromOutside(true);
      expect(await outcome).toBe('interrupted — cezar received SIGTERM and the codex app-server stopped with it (code 143)');
      expect(events.filter((e) => e.type === 'error')).toHaveLength(1);
    }, 15_000);

    it('still fails with the exit code when only the app-server was signalled', async () => {
      const { outcome } = await killedFromOutside();
      expect(await outcome).toMatch(/^codex app-server exited with code 143/);
    }, 15_000);
  });

  it('surfaces a failed turn as an AgentEvent error', async () => {
    const runner = new CodexAppServerRunner({ bin: MOCK_BIN, timeoutMs: 0 });
    const events: AgentEvent[] = [];
    const session = runner.startSession(
      { userPrompt: 'mock:turn-failed', cwd: process.cwd() },
      (event) => events.push(event),
      { autoEndAfterFirstTurn: true },
    );

    await session.result;

    expect(events).toContainEqual({ type: 'error', message: 'model unavailable' });
    expect(events).toContainEqual({ type: 'turn-end' });
  }, 15_000);

  it('surfaces a turn/completed whose status is failed as an AgentEvent error', async () => {
    const runner = new CodexAppServerRunner({ bin: MOCK_BIN, timeoutMs: 0 });
    const events: AgentEvent[] = [];
    const session = runner.startSession(
      { userPrompt: 'mock:turn-completed-failed', cwd: process.cwd() },
      (event) => events.push(event),
      { autoEndAfterFirstTurn: true },
    );

    await session.result;

    expect(events).toContainEqual({ type: 'error', message: "The 'fable' model is not supported [other]" });
    expect(events).toContainEqual({ type: 'turn-end' });
  }, 15_000);

  it.each([
    ['mock:retry-error', 'model unavailable'],
    ['mock:nested-error', 'exceeded retry limit, last status: 429 Too Many Requests [rateLimitExceeded]'],
    ['mock:nested-error mock:retry-error', 'exceeded retry limit, last status: 429 Too Many Requests [rateLimitExceeded]'],
    ['mock:nested-limit', "You've hit your usage limit. Try again in 60 minutes. [usageLimitExceeded]"],
    ['mock:nested-error mock:usage-limit', 'exceeded retry limit, last status: 429 Too Many Requests [rateLimitExceeded]'],
  ])('prefers the terminal turn.error (%s)', async (scenario, message) => {
    const runner = new CodexAppServerRunner({ bin: MOCK_BIN, timeoutMs: 0 });
    const events: AgentEvent[] = [];
    const session = runner.startSession(
      { userPrompt: `mock:turn-failed mock:turn-completed-failed ${scenario}`, cwd: process.cwd() },
      (event) => events.push(event),
      { autoEndAfterFirstTurn: true },
    );
    await session.result;
    expect(events.filter((event) => event.type === 'error')).toEqual([{ type: 'error', message }]);
  }, 15_000);

  it('preserves a standalone Codex usage-limit error before the failed turn', async () => {
    const runner = new CodexAppServerRunner({ bin: MOCK_BIN, timeoutMs: 0 });
    const events: AgentEvent[] = [];
    const session = runner.startSession(
      { userPrompt: 'mock:turn-failed mock:usage-limit', cwd: process.cwd() },
      (event) => events.push(event),
      { autoEndAfterFirstTurn: true },
    );

    await session.result;

    expect(events).toContainEqual({
      type: 'error',
      message: "You've hit your usage limit. Try again in 60 minutes. [usageLimitExceeded]",
    });
    expect(events).toContainEqual({ type: 'turn-end' });
  }, 15_000);
});

describe('a model the ChatGPT-plan login cannot use (1350055f)', () => {
  const mockBin = fileURLToPath(
    new URL('./__fixtures__/codex/mock-codex-app-server.mjs', import.meta.url),
  );

  it('names the model cezar sent and where to change it', async () => {
    const events: AgentEvent[] = [];
    const session = new CodexAppServerRunner({ bin: mockBin, timeoutMs: 0 }).startSession(
      { userPrompt: 'mock:chatgpt-model', cwd: process.cwd(), model: 'gpt-5.1-codex' },
      (event) => events.push(event),
      { autoEndAfterFirstTurn: true },
    );
    await session.result;

    const error = events.find((e) => e.type === 'error');
    expect(error).toEqual({
      type: 'error',
      message:
        "400 invalid_request_error: The 'gpt-5.1-codex' model is not supported when using Codex with a ChatGPT account."
        + ' — "gpt-5.1-codex" needs an OpenAI API-key login: pick another model for the task (auto uses your Codex default),'
        + ' check the workflow step and the Codex default in Settings → Agents, or sign Codex in with an API key',
    });
  }, 15_000);
});

/** Telemetry 4c9de01a: Continue resumed a thread a still-live app-server held the writer lock for. */
describe('resuming a thread another Codex process still holds', () => {
  const mockBin = fileURLToPath(
    new URL('./__fixtures__/codex/mock-codex-app-server.mjs', import.meta.url),
  );
  const resume = async (locked: string) => {
    const events: AgentEvent[] = [];
    const uiEvents: UiEvent[] = [];
    const session = new CodexAppServerRunner({ bin: mockBin, timeoutMs: 0, resumeLockRetryMs: [5, 5] }).startSession(
      { userPrompt: 'continue', cwd: process.cwd(), sessionId: 'th_old', resume: true, env: { MOCK_CODEX_RESUME_LOCKED: locked } },
      (event) => events.push(event),
      { autoEndAfterFirstTurn: true, onUiEvent: (event) => uiEvents.push(event) },
    );
    const result = await session.result;
    return { events, uiEvents, result };
  };

  it('resumes the same thread once the other writer lets go', async () => {
    const { events, uiEvents, result } = await resume('2');
    expect(result.sessionId).toBe('th_old');
    expect(events).toContainEqual({ type: 'session', sessionId: 'th_old' });
    expect(uiEvents[0]).toEqual({
      type: 'session.started', backend: 'codex', sessionId: 'th_old', model: 'gpt-mock-resumed',
    });
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(result.text).toBe('Checking the working tree.');
  }, 15_000);

  it('continues in a fork of the thread when the lock is never released', async () => {
    const { events, uiEvents, result } = await resume('always');
    expect(result.sessionId).toBe('fork_of_th_old');
    expect(events).toContainEqual({ type: 'session', sessionId: 'fork_of_th_old' });
    expect(uiEvents[0]).toEqual({
      type: 'session.started', backend: 'codex', sessionId: 'fork_of_th_old', model: 'gpt-mock-forked',
    });
    expect(events.some((e) => e.type === 'note' && e.message.includes('continuing in a fork'))).toBe(true);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(result.text).toBe('Checking the working tree.');
  }, 15_000);
});

describe('late Codex teardown events (#1105)', () => {
  const mockBin = fileURLToPath(
    new URL('./__fixtures__/codex/mock-codex-app-server.mjs', import.meta.url),
  );

  it('does not route a teardown follow-up failure into a removed run store', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cez-1105-'));
    const store = RunStore.open(join(dir, '.ai/cezar'));
    const run = store.createRun({
      title: 't', workflow: 'quick-task', task: 'check the working tree', runner: 'codex', worktree: false,
      steps: [{ id: 'task', name: 'Task', kind: 'agent' }],
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (error: unknown) => unhandled.push(error);
    process.on('unhandledRejection', onUnhandled);
    let session: ReturnType<CodexAppServerRunner['startSession']> | undefined;
    try {
      const events: AgentEvent[] = [];
      session = new CodexAppServerRunner({ bin: mockBin, timeoutMs: 0 }).startSession(
        { userPrompt: 'mock:steer-silent keep going', cwd: dir },
        (event) => {
          events.push(event);
          // A late event would synchronously reproduce the removed-store failure
          // from the issue, including through the floating follow-up catch path.
          store.appendEvent(run.id, { ...event, stepId: 'task' });
        },
      );

      await expect.poll(() => events.some((event) => event.type === 'text'), { timeout: 10_000 }).toBe(true);
      expect(session.sendMessage([{ type: 'text', text: 'Continue' }])).toBe(true);
      session.interrupt();
      store.flush();
      rmSync(dir, { recursive: true, force: true });

      const resultError = await session.result.then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(resultError).toBeInstanceOf(Error);
      expect((resultError as NodeJS.ErrnoException).code).toBe('ENOENT');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      if (session?.open) session.interrupt();
      if (session) {
        await session.result.then(
          () => undefined,
          (error: unknown) => {
            // The removed fixture intentionally makes the late `done` append fail;
            // the assertion above already verifies that exact, expected ENOENT.
            if (!(error instanceof Error) || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          },
        );
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it('still rejects the live session when its event callback fails', async () => {
    const session = new CodexAppServerRunner({ bin: mockBin, timeoutMs: 0 }).startSession(
      { userPrompt: 'check the working tree', cwd: process.cwd() },
      (event) => {
        if (event.type === 'session') throw new Error('active store corruption');
      },
    );

    await expect(session.result).rejects.toThrow('active store corruption');
  }, 15_000);
});

/**
 * #955 — a `contextCompaction` item is internal session maintenance, not the user being
 * handed the next action. The runner is the only layer that can tell the two apart, because
 * `turn/completed` looks identical either way by the time it reaches `RunManager`. These pin
 * the seam: the boundary rides out on the v1 `turn-end` as an ADDITIVE optional `reason`,
 * never as a new event type and never in place of the existing `contextCompaction` tool item.
 *
 * No redacted Luna trace was obtainable, so the fixture is built from the documented wire
 * contract — see the header of `mock-codex-app-server.mjs`.
 */
describe('a turn that ended at a context-compaction boundary (#955)', () => {
  const mockBin = fileURLToPath(
    new URL('./__fixtures__/codex/mock-codex-app-server.mjs', import.meta.url),
  );

  /** Run one scripted prompt to completion and collect the v1 stream. */
  async function collect(userPrompt: string): Promise<AgentEvent[]> {
    const runner = new CodexAppServerRunner({ bin: mockBin, timeoutMs: 0 });
    const events: AgentEvent[] = [];
    const session = runner.startSession({ userPrompt, cwd: process.cwd() }, (event) => events.push(event), {
      autoEndAfterFirstTurn: true,
    });
    await session.result;
    return events;
  }

  it('marks the turn-end as context-compaction and still emits the tool item', async () => {
    const events = await collect('mock:compaction-hold refactor the parser');
    // ADDITIVE, not a replacement: the "Compacted context" row still renders from the
    // unchanged tool-call/tool-result pair, so nothing that reads v1 today loses a frame.
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'tool-call', tool: 'contextCompaction' }),
    );
    expect(events.filter((e) => e.type === 'turn-end')).toEqual([
      { type: 'turn-end', reason: 'context-compaction' },
    ]);
  }, 15_000);

  it('leaves an ordinary turn-end bare, so old consumers see no new field', async () => {
    const events = await collect('check the working tree');
    expect(events.filter((e) => e.type === 'turn-end')).toEqual([{ type: 'turn-end' }]);
  }, 15_000);

  it('does not claim a compaction boundary when the model spoke after it', async () => {
    // `mock:compaction-done` compacts AFTER a `CEZ:DONE` message. The compaction is still
    // the last ITEM, which is exactly why the runner reports the boundary and `run.ts` —
    // not the runner — owns marker precedence. The text must survive intact either way.
    const events = await collect('mock:compaction-done wrap it up');
    expect(events.some((e) => e.type === 'text' && e.text.includes('CEZ:DONE'))).toBe(true);
  }, 15_000);

  it('never lets a CHILD thread compaction end the parent turn (#600 holds)', async () => {
    const events = await collect('mock:child-compaction fan out');
    // The child's own turn lifecycle is dropped, and its compaction item must not colour
    // the parent's boundary — the parent ended on its own message, so no reason at all.
    expect(events.filter((e) => e.type === 'turn-end')).toEqual([{ type: 'turn-end' }]);
    expect(events.some((e) => e.type === 'text' && e.text.includes('after the sub-agent compacted'))).toBe(true);
  }, 15_000);
});

/**
 * #955, second half — `sendMessage()` answers `true` the moment the frame is written to
 * stdin, long before the app-server's JSON-RPC response settles. `RunManager.deliverMessage`
 * takes that `true` as delivery, clears `waiting` and writes `running`; a later rejection
 * used to surface only as a quiet `note`, so the run sat there looking alive forever. The
 * rejection now speaks with the SAME authority `turn/failed` already has: an `error` event.
 */
describe('an asynchronous turn/start or turn/steer rejection (#955)', () => {
  const mockBin = fileURLToPath(
    new URL('./__fixtures__/codex/mock-codex-app-server.mjs', import.meta.url),
  );

  it('keeps the final answer last when abandoned commentary was never completed (#2197)', async () => {
    const runner = new CodexAppServerRunner({ bin: mockBin, timeoutMs: 0 });
    const events: AgentEvent[] = [];
    let ended: () => void = () => {};
    const turnEnd = new Promise<void>((resolve) => {
      ended = resolve;
    });
    const session = runner.startSession(
      { userPrompt: 'mock:abandoned-commentary go', cwd: process.cwd() },
      (event) => {
        events.push(event);
        if (event.type === 'turn-end') ended();
      },
    );
    await turnEnd;
    const texts = events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text);
    expect(texts).toEqual(['abandoned fragment', 'Still working.\nCEZ:MONITORING']);
    session.end();
    await session.result.catch(() => undefined);
  }, 20_000);

  it('surfaces a refused follow-up turn/start as an error, not a quiet note', async () => {
    const runner = new CodexAppServerRunner({ bin: mockBin, timeoutMs: 0 });
    const events: AgentEvent[] = [];
    let sawTurnEnd: () => void = () => {};
    const firstTurnEnd = new Promise<void>((resolve) => {
      sawTurnEnd = resolve;
    });
    const session = runner.startSession(
      { userPrompt: 'mock:compaction-reject refactor the parser', cwd: process.cwd() },
      (event) => {
        events.push(event);
        if (event.type === 'turn-end') sawTurnEnd();
      },
    );
    await firstTurnEnd;

    expect(session.sendMessage([{ type: 'text', text: 'Continue' }])).toBe(true);
    await expect
      .poll(() => events.some((e) => e.type === 'error'), { timeout: 10_000 })
      .toBe(true);
    const error = events.find((e) => e.type === 'error');
    expect(error).toMatchObject({ type: 'error', message: expect.stringContaining('busy compacting context') });
    session.end();
    await session.result.catch(() => undefined);
  }, 20_000);

  it('reports a refused turn/steer WITHOUT killing the turn still in flight', async () => {
    // The other half of the rule, and the reason it is not "escalate every rejection": a
    // refused steer leaves no zombie — the turn is genuinely running and `running` is
    // genuinely true. Escalating would interrupt it and throw away real work to report a
    // problem the run does not have. What was lost is the follow-up, and the note says so.
    const runner = new CodexAppServerRunner({ bin: mockBin, timeoutMs: 0 });
    const events: AgentEvent[] = [];
    let sawText: () => void = () => {};
    const firstText = new Promise<void>((resolve) => {
      sawText = resolve;
    });
    const session = runner.startSession(
      // The turn stays OPEN, so the follow-up steers it instead of starting a new turn.
      { userPrompt: 'mock:steer-reject keep going', cwd: process.cwd() },
      (event) => {
        events.push(event);
        if (event.type === 'text') sawText();
      },
    );
    await firstText;

    expect(session.sendMessage([{ type: 'text', text: 'Continue' }])).toBe(true);
    await expect
      .poll(() => events.some((e) => e.type === 'note' && e.message.includes('did not reach the model')), {
        timeout: 10_000,
      })
      .toBe(true);
    expect(events.find((e) => e.type === 'note' && e.message.includes('did not reach the model'))).toMatchObject({
      message: expect.stringContaining('expectedTurnId'),
    });
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(session.open).toBe(true); // the live turn was NOT torn down
    session.end();
    await session.result.catch(() => undefined);
  }, 20_000);

  it("keeps cezar's OWN teardown a note, so cancelling never fails the run (#703 parity)", async () => {
    // The in-flight request the escalation must NOT fire on: `mock:steer-silent` never
    // answers the steer, so it is still pending when `interrupt()` tears the session down
    // and `rejectPending` settles it. Escalating that to `error` would turn every cancel
    // into a failed run — the exact class of self-inflicted failure #703 removed.
    const runner = new CodexAppServerRunner({ bin: mockBin, timeoutMs: 0 });
    const events: AgentEvent[] = [];
    let sawText: () => void = () => {};
    const firstText = new Promise<void>((resolve) => {
      sawText = resolve;
    });
    const session = runner.startSession(
      { userPrompt: 'mock:steer-silent keep going', cwd: process.cwd() },
      (event) => {
        events.push(event);
        if (event.type === 'text') sawText();
      },
    );
    await firstText;

    expect(session.sendMessage([{ type: 'text', text: 'Continue' }])).toBe(true);
    session.interrupt();
    await session.result.catch(() => undefined);

    expect(events.some((e) => e.type === 'error')).toBe(false);
  }, 20_000);
});

describe('Codex instruction App Server mapping', () => {
  it.each([
    { resume: false, instructions: 'Do not run the full test suite.', locked: undefined },
    { resume: true, instructions: 'Do not run the full test suite.', locked: undefined },
    { resume: true, instructions: 'Updated instructions: run only focused tests.', locked: 'always' },
    { resume: true, instructions: undefined, locked: undefined },
  ])('preserves native guidance and delivers current instructions once ($resume, $instructions, locked=$locked)', async ({ resume, instructions, locked }) => {
    const dir = mkdtempSync(join(tmpdir(), 'cezar-codex-instructions-'));
    const file = join(dir, 'requests.ndjson');
    const session = new CodexAppServerRunner({ bin: MOCK_BIN, timeoutMs: 0, resumeLockRetryMs: [1] }).startSession({
      userPrompt: 'Fix the regression', systemPrompt: instructions, cwd: process.cwd(),
      ...(resume ? { resume: true, sessionId: 'th_saved' } : {}),
      env: { CEZ_MOCK_CODEX_REQUESTS_FILE: file, ...(locked ? { MOCK_CODEX_RESUME_LOCKED: locked } : {}) },
    }, undefined, { autoEndAfterFirstTurn: true });
    try {
      await session.result;
      const requests = requestsFrom(file);
      expect(paramsFor(requests, resume ? 'thread/resume' : 'thread/start')).not.toHaveProperty('developerInstructions');
      if (locked) expect(paramsFor(requests, 'thread/fork')).not.toHaveProperty('developerInstructions');
      const turn = JSON.stringify(paramsFor(requests, 'turn/start'));
      if (instructions) expect(turn.split(instructions)).toHaveLength(2);
      else expect(turn).not.toContain('instructions');
      expect(turn).toContain('Fix the regression');
    } finally {
      session.interrupt();
      await session.result.catch(() => undefined);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('managed Codex shell environment', () => {
  it.each([
    {
      label: 'unset shell policy from Codex 0.173.0', methods: ['thread/start'],
      policy: {
        exclude: null, experimental_use_profile: null, filters: null, ignore_default_excludes: null,
        include_only: null, inherit: null, set: null,
      },
      expected: { 'shell_environment_policy.exclude': [ENDPOINT_KEY] },
    },
    {
      label: 'legacy shell filters on start', methods: ['thread/start'],
      policy: { exclude: ['PRIVATE_FIXTURE'], filters: null, include_only: ['*'] },
      expected: { 'shell_environment_policy.exclude': ['PRIVATE_FIXTURE', ENDPOINT_KEY] },
    },
    {
      label: 'named filters on resume and fork', methods: ['thread/resume', 'thread/fork'],
      policy: { filters: { PRIVATE_FIXTURE: 'exclude', PATH: 'include' }, exclude: null },
      expected: { [`shell_environment_policy.filters.${ENDPOINT_KEY}`]: 'exclude' },
    },
  ])('preserves $label and excludes the managed variable', async ({ methods, policy, expected }) => {
    const dir = mkdtempSync(join(tmpdir(), 'cezar-codex-shell-policy-'));
    const file = join(dir, 'requests.ndjson');
    try {
      const resume = methods.includes('thread/resume');
      await new CodexAppServerRunner({ bin: MOCK_BIN, resumeLockRetryMs: [] }).run({
        userPrompt: 'Use the account environment', cwd: dir,
        ...(resume ? { resume: true, sessionId: 'th_saved' } : {}),
        env: {
          [ENDPOINT_URL]: 'https://codex.fixture.invalid/v1',
          [ENDPOINT_KEY]: 'fixture-selected',
          CEZ_MOCK_CODEX_REQUESTS_FILE: file,
          MOCK_CODEX_SHELL_CONFIG: JSON.stringify({ shell_environment_policy: policy }),
          ...(resume ? { MOCK_CODEX_RESUME_LOCKED: 'always' } : {}),
        },
      });
      const requests = requestsFrom(file);
      expect(requests.map(({ method }) => method)).toEqual([
        'initialize', 'initialized', 'config/read', ...methods, 'turn/start',
      ]);
      for (const method of methods) expect(paramsFor(requests, method).config).toEqual(expected);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['missing config', null],
    ['invalid named filters', { shell_environment_policy: { filters: [] } }],
    ['invalid legacy exclusions', { shell_environment_policy: { exclude: ['PRIVATE_FIXTURE', 1] } }],
  ])('refuses to open a managed thread with %s', async (_label, config) => {
    const dir = mkdtempSync(join(tmpdir(), 'cezar-codex-shell-policy-'));
    const file = join(dir, 'requests.ndjson');
    try {
      await expect(new CodexAppServerRunner({ bin: MOCK_BIN }).run({
        userPrompt: 'Use the account environment', cwd: dir,
        env: {
          [ENDPOINT_URL]: 'https://codex.fixture.invalid/v1',
          [ENDPOINT_KEY]: 'fixture-selected',
          CEZ_MOCK_CODEX_REQUESTS_FILE: file,
          MOCK_CODEX_SHELL_CONFIG: JSON.stringify(config),
        },
      })).rejects.toThrow('could not protect the managed API key from native shell tools');
      expect(requestsFrom(file).some(({ method }) => method === 'thread/start')).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Codex reasoning effort App Server mapping', () => {
  it('sends effort only on turn/start, including a resumed thread, and never on steer', async () => {
    const captureDir = mkdtempSync(join(tmpdir(), 'cezar-codex-effort-'));
    const requestsFile = join(captureDir, 'requests.ndjson');
    const runner = new CodexAppServerRunner({ bin: MOCK_BIN, timeoutMs: 0 });
    const session = runner.startSession(
      {
        userPrompt: 'mock:hold-turn',
        cwd: process.cwd(),
        reasoningEffort: 'high',
        env: { CEZ_MOCK_CODEX_REQUESTS_FILE: requestsFile },
      },
      undefined,
      { autoEndAfterFirstTurn: true },
    );

    try {
      await waitForRequest(requestsFile, 'turn/start');
      expect(session.sendMessage([{ type: 'text', text: 'steer this turn' }])).toBe(true);
      await session.result;

      const requests = requestsFrom(requestsFile);
      expect(paramsFor(requests, 'turn/start')).toMatchObject({ effort: 'high' });
      expect(paramsFor(requests, 'thread/start')).not.toHaveProperty('effort');
      expect(paramsFor(requests, 'turn/steer')).not.toHaveProperty('effort');
    } finally {
      session.interrupt();
      await session.result.catch(() => undefined);
      rmSync(captureDir, { recursive: true, force: true });
    }

    const resumedDir = mkdtempSync(join(tmpdir(), 'cezar-codex-effort-'));
    const resumedRequestsFile = join(resumedDir, 'requests.ndjson');
    const resumed = new CodexAppServerRunner({ bin: MOCK_BIN, timeoutMs: 0 }).startSession(
      {
        userPrompt: 'continue',
        cwd: process.cwd(),
        sessionId: 'th_saved',
        resume: true,
        reasoningEffort: 'low',
        env: { CEZ_MOCK_CODEX_REQUESTS_FILE: resumedRequestsFile },
      },
      undefined,
      { autoEndAfterFirstTurn: true },
    );
    try {
      await resumed.result;
      const requests = requestsFrom(resumedRequestsFile);
      expect(paramsFor(requests, 'turn/start')).toMatchObject({ effort: 'low' });
      expect(paramsFor(requests, 'thread/resume')).not.toHaveProperty('effort');
    } finally {
      resumed.interrupt();
      await resumed.result.catch(() => undefined);
      rmSync(resumedDir, { recursive: true, force: true });
    }
  }, 15_000);

  it('omits effort entirely when preserving Codex native defaults', async () => {
    const captureDir = mkdtempSync(join(tmpdir(), 'cezar-codex-effort-'));
    const requestsFile = join(captureDir, 'requests.ndjson');
    const session = new CodexAppServerRunner({ bin: MOCK_BIN, timeoutMs: 0 }).startSession(
      {
        userPrompt: 'use native defaults',
        cwd: process.cwd(),
        env: { CEZ_MOCK_CODEX_REQUESTS_FILE: requestsFile },
      },
      undefined,
      { autoEndAfterFirstTurn: true },
    );
    try {
      await session.result;
      expect(paramsFor(requestsFrom(requestsFile), 'turn/start')).not.toHaveProperty('effort');
    } finally {
      session.interrupt();
      await session.result.catch(() => undefined);
      rmSync(captureDir, { recursive: true, force: true });
    }
  }, 15_000);
});

/**
 * #844 — the runner's own SIGTERM sets `ChildProcess.killed`, so a watchdog
 * gated on `!child.killed` refused to escalate for exactly the app-server it
 * was written for: one that handles the signal and keeps running. The guard now
 * tracks real termination, and `terminatedByCezar` (#703) is still set before
 * every signal so the resulting 137/143 stays a teardown note, not a failure.
 */
describe('SIGTERM→SIGKILL escalation for an app-server that survives SIGTERM', () => {
  function signallableChild(): {
    child: ChildProcessWithoutNullStreams;
    signals: NodeJS.Signals[];
    exit: (code: number) => void;
  } {
    const signals: NodeJS.Signals[] = [];
    const emitter = new EventEmitter();
    const child = Object.assign(emitter, {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      killed: false,
      pid: 4243,
      // Node's semantics: delivery flips `killed` whether or not the child dies.
      kill: (signal: NodeJS.Signals) => {
        signals.push(signal);
        Object.assign(child, { killed: true });
        return true;
      },
    }) as unknown as ChildProcessWithoutNullStreams;
    const exit = (code: number) => {
      Object.assign(child, { exitCode: code });
      emitter.emit('exit', code, null);
    };
    return { child, signals, exit };
  }

  function withFakeChild(run: (fake: ReturnType<typeof signallableChild>) => void): void {
    const fake = signallableChild();
    spawnHook.override = () => fake.child;
    vi.useFakeTimers();
    try {
      run(fake);
    } finally {
      vi.useRealTimers();
      spawnHook.override = null;
    }
  }

  it.each([false, true])(
    'stops accepting messages after spontaneous child exit (stdout held open: %s)',
    async (holdStdoutOpen) => {
      const fake = signallableChild();
      const stdout = fake.child.stdout as PassThrough;
      spawnHook.override = () => fake.child;
      let firstTurn: () => void = () => {};
      const started = new Promise<void>((resolve) => { firstTurn = resolve; });
      fake.child.stdin.on('data', (chunk: Buffer) => {
        const request = JSON.parse(chunk.toString()) as { id?: number; method: string };
        if (request.id === undefined) return;
        const result = request.method === 'thread/start'
          ? { thread: { id: 'thread-1' } }
          : request.method === 'turn/start' ? { turn: { id: 'turn-1' } } : {};
        stdout.write(`${JSON.stringify({ id: request.id, result })}\n`);
        if (request.method === 'turn/start') firstTurn();
      });
      const session = new CodexAppServerRunner({ bin: 'codex', timeoutMs: 0 }).startSession({
        userPrompt: 'do it', cwd: process.cwd(),
      });
      let resultSettled = false;
      void session.result.then(() => { resultSettled = true; }, () => { resultSettled = true; });
      try {
        await started;
        expect(session.open).toBe(true);
        expect(fake.child.stdin.writable).toBe(true);
        fake.exit(0);
        if (!holdStdoutOpen) stdout.end();

        expect(session.open).toBe(false);
        expect(session.sendMessage([{ type: 'text', text: 'x' }])).toBe(false);
        if (holdStdoutOpen) {
          // A grandchild can inherit stdout and keep the result loop waiting after exit.
          await new Promise<void>((resolve) => setImmediate(resolve));
          expect(stdout.readableEnded).toBe(false);
          expect(resultSettled).toBe(false);
          expect(session.open).toBe(false);
          expect(session.sendMessage([{ type: 'text', text: 'x' }])).toBe(false);
        }
      } finally {
        stdout.end();
        await session.result;
        fake.child.stdin.destroy();
        fake.child.stderr.destroy();
        spawnHook.override = null;
      }
    },
  );

  it('escalates on the wall-clock timeout even after Node flagged the child as killed', () => {
    withFakeChild((fake) => {
      const session = new CodexAppServerRunner({ bin: 'codex', timeoutMs: 20 }).startSession({
        userPrompt: 'do it',
        cwd: process.cwd(),
      });
      void session.result.catch(() => undefined);

      vi.advanceTimersByTime(20);
      expect(fake.signals).toEqual(['SIGTERM']);
      // Delivered, not dead — the state that used to disable the escalation.
      expect(fake.child.killed).toBe(true);
      expect(fake.child.exitCode).toBeNull();

      vi.advanceTimersByTime(KILL_GRACE_MS);
      expect(fake.signals).toEqual(['SIGTERM', 'SIGKILL']);
    });
  });

  it('stops escalating once the app-server really exits after SIGTERM', () => {
    withFakeChild((fake) => {
      const session = new CodexAppServerRunner({ bin: 'codex', timeoutMs: 20 }).startSession({
        userPrompt: 'do it',
        cwd: process.cwd(),
      });
      void session.result.catch(() => undefined);

      vi.advanceTimersByTime(20);
      expect(fake.signals).toEqual(['SIGTERM']);
      fake.exit(143);

      vi.advanceTimersByTime(KILL_GRACE_MS);
      expect(fake.signals).toEqual(['SIGTERM']);
    });
  });

  it('does not signal a second time once interrupt() saw the child exit', () => {
    withFakeChild((fake) => {
      const session = new CodexAppServerRunner({ bin: 'codex', timeoutMs: 0 }).startSession({
        userPrompt: 'do it',
        cwd: process.cwd(),
      });
      void session.result.catch(() => undefined);
      fake.exit(0);

      session.interrupt();
      expect(fake.signals).toEqual([]);
    });
  });

  it('hard-stops a SIGTERM-ignoring app-server within the bounded grace', () => {
    withFakeChild((fake) => {
      const session = new CodexAppServerRunner({ bin: 'codex', timeoutMs: 0 }).startSession({
        userPrompt: 'do it',
        cwd: process.cwd(),
      });
      void session.result.catch(() => undefined);

      session.hardStop?.();
      expect(fake.signals).toEqual(['SIGTERM']);
      vi.advanceTimersByTime(KILL_GRACE_MS);
      expect(fake.signals).toEqual(['SIGTERM', 'SIGKILL']);
    });
  });

  it('settles a hard-stopped session whose stdout a descendant keeps open after exit (#1929)', async () => {
    const fake = signallableChild();
    const stdout = fake.child.stdout as PassThrough;
    spawnHook.override = () => fake.child;
    let firstTurn: () => void = () => {};
    const started = new Promise<void>((resolve) => { firstTurn = resolve; });
    fake.child.stdin.on('data', (chunk: Buffer) => {
      const request = JSON.parse(chunk.toString()) as { id?: number; method: string };
      if (request.id === undefined) return;
      const result = request.method === 'thread/start'
        ? { thread: { id: 'thread-1' } }
        : request.method === 'turn/start' ? { turn: { id: 'turn-1' } } : {};
      stdout.write(`${JSON.stringify({ id: request.id, result })}\n`);
      if (request.method === 'turn/start') firstTurn();
    });
    const session = new CodexAppServerRunner({ bin: 'codex', timeoutMs: 0 }).startSession({
      userPrompt: 'do it', cwd: process.cwd(),
    });
    let exited = false;
    void session.processExited?.then(() => { exited = true; });
    try {
      await started;
      session.hardStop?.();
      fake.exit(143); // the app-server is gone; stdout stays open, as if a grandchild held it
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(exited).toBe(true);
      expect(stdout.readableEnded).toBe(false);

      await expect(session.result).resolves.toMatchObject({ sessionId: 'thread-1' });
      expect(stdout.destroyed).toBe(true);
    } finally {
      fake.child.stdin.destroy();
      fake.child.stderr.destroy();
      spawnHook.override = null;
    }
  }, 15_000);

  it('settles a session hard-stopped mid-handshake whose stdout stays open after exit (#1929)', async () => {
    const fake = signallableChild();
    const stdout = fake.child.stdout as PassThrough;
    spawnHook.override = () => fake.child;
    let sawInitialize: () => void = () => {};
    const initializing = new Promise<void>((resolve) => { sawInitialize = resolve; });
    fake.child.stdin.on('data', () => sawInitialize()); // never answers: the handshake stays in flight
    const session = new CodexAppServerRunner({ bin: 'codex', timeoutMs: 0 }).startSession({
      userPrompt: 'do it', cwd: process.cwd(),
    });
    try {
      await initializing;
      session.hardStop?.();
      fake.exit(143);
      await expect(session.result).resolves.toBeDefined();
      expect(stdout.destroyed).toBe(true);
    } finally {
      fake.child.stdin.destroy();
      fake.child.stderr.destroy();
      spawnHook.override = null;
    }
  }, 15_000);
});

describe('the artifacts directory under the Codex sandbox (spec 2026-10-22-html-artifacts)', () => {
  const spec = { cwd: '/wt', model: 'gpt-5', env: { CEZ_ARTIFACTS_DIR: '/data/artifacts/r1' } };

  it('adds it as a workspace-write writable root when CEZ_CODEX_NETWORK=0', () => {
    expect(codexThreadOverrides(spec, { 'mcp_servers.x.command': 'y' }, { CEZ_CODEX_NETWORK: '0' })).toEqual({
      model: 'gpt-5',
      cwd: '/wt',
      sandbox: 'workspace-write',
      approvalPolicy: 'never',
      config: { 'mcp_servers.x.command': 'y', 'sandbox_workspace_write.writable_roots': ['/data/artifacts/r1'] },
    });
  });

  it('keeps the default full-access policy', () => {
    expect(codexThreadOverrides(spec, undefined, {})).toEqual({
      model: 'gpt-5',
      cwd: '/wt',
      sandbox: 'danger-full-access',
      approvalPolicy: 'never',
      config: undefined,
    });
  });
});

describe('userInputAnswers — the ask card answer read back for requestUserInput', () => {
  const questions = [
    { id: 'library', header: 'Library', question: 'Which library?', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false },
    { id: 'parts', header: 'Parts', question: 'Which parts?', options: [{ label: 'A' }, { label: 'B' }], multiSelect: true },
  ];

  it('keeps a single-select answer whole, so the user\'s own text survives its commas', () => {
    expect(userInputAnswers(questions, 'Library: Temporal, once it ships\nParts: A, B')).toEqual({
      library: { answers: ['Temporal, once it ships'] },
      parts: { answers: ['A', 'B'] },
    });
  });

  it('maps published headers and labels back to the original Codex answer', () => {
    const published = [
      { ...questions[0]!, id: 'public-library', header: '[REDACTED]', options: [{ label: '[REDACTED]' }, { label: 'B' }] },
      questions[1]!,
    ];
    expect(userInputAnswers(questions, '[REDACTED]: [REDACTED]\nParts: B', published)).toEqual({
      library: { answers: ['A'] },
      parts: { answers: ['B'] },
    });
  });

  it('passes a request for more information through as the answer', () => {
    const more = 'I need more information to answer this — please explain the context and ask again.';
    expect(userInputAnswers(questions, `Library: ${more}\nParts: A`).library).toEqual({ answers: [more] });
  });
});

/**
 * #3132 — when the Codex executable is missing, `spawn` fails with ENOENT and
 * never hands back a process: `child.pid` stays undefined and no `exit` event
 * ever arrives. The child `error` handler must settle the session then —
 * reject the in-flight RPCs and resolve `processExited` — instead of leaving
 * the caller waiting forever on a process that never existed. A live child,
 * by contrast, is never released by an unrelated `error`; only its `exit`
 * ends it.
 */
describe('spawn failure without a child process (#3132)', () => {
  /** A fake child in the shape of `signallableChild()` above, parameterised by
   *  whether the spawn produced a process at all (`pid` undefined = ENOENT). */
  function fakeChild(overrides: { pid: number | undefined }): {
    child: ChildProcessWithoutNullStreams;
    emitter: EventEmitter;
  } {
    const emitter = new EventEmitter();
    const child = Object.assign(emitter, {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      killed: false,
      pid: overrides.pid,
      kill: (signal: NodeJS.Signals) => {
        Object.assign(child, { killed: true });
        return true;
      },
    }) as unknown as ChildProcessWithoutNullStreams;
    return { child, emitter };
  }

  function within<T>(promise: Promise<T>, label: string): Promise<T> {
    return Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error(label)), 2000);
      }),
    ]);
  }

  it('settles the session when the executable is missing (spawn ENOENT)', async () => {
    const { child, emitter } = fakeChild({ pid: undefined });
    spawnHook.override = () => {
      // Node's contract for a failed spawn: `error` first, then `close` — and
      // no `exit`, because there was never a process to exit.
      setImmediate(() => {
        emitter.emit('error', Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' }));
        emitter.emit('close', null);
      });
      return child;
    };
    const session = new CodexAppServerRunner({ bin: 'codex', timeoutMs: 0 }).startSession({
      userPrompt: 'do it', cwd: process.cwd(),
    });
    try {
      expect(session.processExited).toBeDefined();
      await within(session.processExited!.then(() => undefined), 'processExited did not settle');

      const settled = await within(
        session.result.then(
          (value) => ({ outcome: 'resolved' as const, value }),
          (error: unknown) => ({ outcome: 'rejected' as const, error }),
        ),
        'result did not settle',
      );
      expect(settled.outcome).toBe('rejected');
      if (settled.outcome !== 'rejected') throw new Error('unreachable');
      const message = settled.error instanceof Error ? settled.error.message : String(settled.error);
      expect(message).toContain('not found on PATH');
      // The spawn failure itself, not a generic "the process exited" report.
      expect(message).not.toMatch(/exited/i);
    } finally {
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      spawnHook.override = null;
    }
  }, 15_000);

  it('settles the session when spawn fails with EACCES and no process exists', async () => {
    const { child, emitter } = fakeChild({ pid: undefined });
    spawnHook.override = () => {
      // A permission failure also leaves `pid` undefined: Node emits `error`
      // then `close`, and never `exit`. The same `pid === undefined` branch
      // must settle the session here, and the error must not become a
      // "not found on PATH" report.
      setImmediate(() => {
        emitter.emit('error', Object.assign(new Error('spawn codex EACCES'), { code: 'EACCES' }));
        emitter.emit('close', null);
      });
      return child;
    };
    const session = new CodexAppServerRunner({ bin: 'codex', timeoutMs: 0 }).startSession({
      userPrompt: 'do it', cwd: process.cwd(),
    });
    try {
      expect(session.processExited).toBeDefined();
      await within(session.processExited!.then(() => undefined), 'processExited did not settle');

      const settled = await within(
        session.result.then(
          (value) => ({ outcome: 'resolved' as const, value }),
          (error: unknown) => ({ outcome: 'rejected' as const, error }),
        ),
        'result did not settle',
      );
      expect(settled.outcome).toBe('rejected');
      if (settled.outcome !== 'rejected') throw new Error('unreachable');
      const message = settled.error instanceof Error ? settled.error.message : String(settled.error);
      expect(message).toContain('EACCES');
      expect(message).not.toContain('not found on PATH');
    } finally {
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      spawnHook.override = null;
    }
  }, 15_000);

  it('does not settle a live child on an unrelated error (negative control)', async () => {
    const { child, emitter } = fakeChild({ pid: 4243 });
    const stdout = child.stdout as PassThrough;
    child.stdin.on('data', (chunk: Buffer) => {
      const request = JSON.parse(chunk.toString()) as { id?: number; method: string };
      if (request.id === undefined) return;
      const result = request.method === 'thread/start'
        ? { thread: { id: 'thread-1' } }
        : request.method === 'turn/start' ? { turn: { id: 'turn-1' } } : {};
      stdout.write(`${JSON.stringify({ id: request.id, result })}\n`);
    });
    spawnHook.override = () => child;
    const session = new CodexAppServerRunner({ bin: 'codex', timeoutMs: 0 }).startSession({
      userPrompt: 'do it', cwd: process.cwd(),
    });
    void session.result.catch(() => undefined);
    let processExitedSettled = false;
    void session.processExited?.then(
      () => { processExitedSettled = true; },
      () => { processExitedSettled = true; },
    );
    try {
      // The child is alive (it has a pid): an unrelated error must not end it.
      emitter.emit('error', Object.assign(new Error('permission denied'), { code: 'EACCES' }));
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      expect(processExitedSettled).toBe(false);

      // Only the real exit ends it.
      Object.assign(child, { exitCode: 0 });
      emitter.emit('exit', 0, null);
      stdout.end();
      await within(session.result.catch(() => undefined), 'result did not settle after exit');
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(processExitedSettled).toBe(true);
    } finally {
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      spawnHook.override = null;
    }
  }, 15_000);
});
