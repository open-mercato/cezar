import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AgentEvent } from './agent-runner.ts';
import { detectEnvironment } from './backend-detect.ts';
import { createRunner } from './runner-factory.ts';
import { VIBE_AUTH_FAILURE_MESSAGE } from './vibe-ui-mapper.ts';
import { VibeAcpRunner, buildVibeArgs, vibeExitMessage } from './vibe-acp-runner.ts';
import type { UiEvent } from './ui-events.ts';

/**
 * The `vibe` runner (spec 2026-09-19-runner-seam-native-backends Phase 2, Mistral Vibe backend)
 * over the bundled `scripts/mock-vibe-acp.mjs`, whose frames mirror the real `vibe-acp` 3.2.4's
 * captured wire (`__fixtures__/vibe/` — see its README for the dialect's deviations).
 */
const MOCK = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'mock-vibe-acp.mjs');

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'cez-vibe-run-'));
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

function collect() {
  const events: AgentEvent[] = [];
  const ui: UiEvent[] = [];
  return { events, ui, onEvent: (e: AgentEvent) => events.push(e), onUiEvent: (e: UiEvent) => ui.push(e) };
}

function waitFor(predicate: () => boolean, ms = 10_000): Promise<void> {
  return new Promise((resolveWait, reject) => {
    const started = Date.now();
    const tick = () => {
      if (predicate()) return resolveWait();
      if (Date.now() - started > ms) return reject(new Error('timed out waiting'));
      setTimeout(tick, 10);
    };
    tick();
  });
}

describe('VibeAcpRunner — one turn over the mock', () => {
  const saved = process.env.CEZ_DRY_RUN;
  afterEach(() => {
    if (saved === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = saved;
  });

  it('CEZ_DRY_RUN=1 swaps in the bundled mock and streams both protocols to one done', async () => {
    process.env.CEZ_DRY_RUN = '1';
    const argsFile = join(cwd, 'args.json');
    const c = collect();
    const session = new VibeAcpRunner().startSession(
      { userPrompt: 'fix the login redirect', systemPrompt: 'Be terse.', cwd, env: { CEZ_MOCK_VIBE_ARGS_FILE: argsFile } },
      c.onEvent,
      { autoEndAfterFirstTurn: true, onUiEvent: c.onUiEvent },
    );
    const result = await session.result;

    const types = c.events.map((e) => e.type);
    expect(types).toContain('session');
    expect(types).toContain('text');
    // One v1 text event per message item, not per `agent_message_chunk` (the mock sends two):
    // the run manager matches `CEZ:DONE` on newline-joined v1 blocks, so a split marker would
    // never match and every turn would be nudged to continue.
    expect(c.events.filter((e) => e.type === 'text').map((e) => e.text)).toEqual(['Investigating: fix the login redirect']);
    expect(types).toContain('tool-call');
    expect(types).toContain('tool-result');
    expect(types).toContain('token-usage');
    expect(types.filter((t) => t === 'turn-end')).toHaveLength(1);
    expect(types.filter((t) => t === 'done')).toHaveLength(1);
    expect(types).not.toContain('error');
    // The system prompt rides in the first message (no native channel), so the mock echoes the task.
    expect(result.text).toBe('Investigating: fix the login redirect');
    expect(result.tokensUsed).toBe(140);
    expect(result.sessionId).toMatch(/^[0-9a-f-]{36}$/);

    // `vibe-acp` spawns with NO arguments — the model and mode arrive over the session.
    const spawned = JSON.parse(readFileSync(argsFile, 'utf8')) as { argv: string[] };
    expect(spawned.argv).toEqual([]);

    expect(c.ui.slice(0, 2).map((e) => e.type)).toEqual(['session.started', 'turn.started']);
    expect(c.ui).toContainEqual(expect.objectContaining({ type: 'session.started', backend: 'vibe', cwd }));
    expect(c.ui).toContainEqual({ type: 'turn.completed', turnId: 'turn_1', stopReason: 'end_turn', usage: { input: 120, output: 20, total: 140 } });
    expect(c.ui.at(-1)).toEqual({ type: 'session.ended', reason: 'end_turn' });
  });

  it('the model rides session/set_config_option, never session/set_model (Method not found on 3.2.4)', async () => {
    process.env.CEZ_DRY_RUN = '1';
    const c = collect();
    const result = await new VibeAcpRunner().startSession(
      { userPrompt: 'say hi', cwd, model: 'zai-glm-5-3-flash-vibe-free' },
      c.onEvent,
      { autoEndAfterFirstTurn: true, onUiEvent: c.onUiEvent },
    ).result;
    // The mock answers set_config_option with OK and set_model with -32601; the turn succeeding
    // with the requested model and no "kept its model" note means the right method was used.
    expect(result.text).toBe('Investigating: say hi');
    expect(c.events.some((e) => e.type === 'note' && e.message.includes('kept its model'))).toBe(false);
  });

  it('a read-only run starts in ask mode and declines the permission request', async () => {
    const c = collect();
    const result = await new VibeAcpRunner({ bin: MOCK }).startSession(
      { userPrompt: 'run it', cwd, enforceReadOnly: true, env: { CEZ_MOCK_VIBE_PERMISSION: '1' } },
      c.onEvent,
      { autoEndAfterFirstTurn: true, onUiEvent: c.onUiEvent },
    ).result;
    // The mock's permission request is declined (reject_once), so the shell tool fails while the
    // file edit (auto-approved under ask's edit rule) still completes.
    const failed = c.ui.filter((e) => e.type === 'item.completed' && e.item.kind === 'tool' && e.item.status === 'failed');
    expect(failed.length).toBeGreaterThanOrEqual(1);
    expect(c.events.some((e) => e.type === 'note' && e.message.includes('auto-approved'))).toBe(false);
    expect(c.ui.some((e) => e.type === 'permission.requested')).toBe(false);
    expect(result.text).toBe('Investigating: run it');
  });
});

describe('VibeAcpRunner — session lifecycle', () => {
  it('follow-ups are further session/prompt calls on the same process, in order', async () => {
    const c = collect();
    const session = new VibeAcpRunner({ bin: MOCK }).startSession({ userPrompt: 'first', cwd }, c.onEvent, { onUiEvent: c.onUiEvent });
    const pid = session.pid;
    // Sent while the first turn may still be running: queued, never interleaved.
    expect(session.sendMessage([{ type: 'text', text: 'second' }])).toBe(true);
    await waitFor(() => c.events.filter((e) => e.type === 'turn-end').length === 2);
    session.end();
    const result = await session.result;
    expect(result.text).toBe('Investigating: firstInvestigating: second');
    expect(session.pid).toBe(pid);
    expect(c.ui.filter((e) => e.type === 'turn.completed').map((e) => (e as { turnId: string }).turnId)).toEqual(['turn_1', 'turn_2']);
    expect(session.sendMessage([{ type: 'text', text: 'too late' }])).toBe(false);
  });

  it('a stale resume falls back to a fresh session with a note (the real -32602)', async () => {
    const c = collect();
    const sessionId = '11111111-2222-4333-8444-555555555555';
    const result = await new VibeAcpRunner({ bin: MOCK })
      .startSession({ userPrompt: 'carry on', cwd, sessionId, resume: true }, c.onEvent, { autoEndAfterFirstTurn: true, onUiEvent: c.onUiEvent })
      .result;
    expect(result.sessionId).not.toBe(sessionId);
    expect(result.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(c.events).toContainEqual(
      expect.objectContaining({ type: 'note', message: expect.stringContaining(`Vibe could not resume session ${sessionId}`) }),
    );
  });

  it('starts a fresh session with a note when the agent does not advertise session/load', async () => {
    const c = collect();
    const result = await new VibeAcpRunner({ bin: MOCK })
      .startSession(
        { userPrompt: 'carry on', cwd, sessionId: '11111111-2222-4333-8444-555555555555', resume: true, env: { CEZ_MOCK_VIBE_NO_LOAD: '1' } },
        c.onEvent,
        { autoEndAfterFirstTurn: true },
      )
      .result;
    expect(result.sessionId).not.toBe('11111111-2222-4333-8444-555555555555');
    expect(c.events).toContainEqual({ type: 'note', message: 'vibe-acp does not advertise session/load — starting a fresh session' });
  });

  it('answers a permission request allow_always with a note, and the turn continues', async () => {
    const c = collect();
    const result = await new VibeAcpRunner({ bin: MOCK })
      .startSession({ userPrompt: 'run it', cwd, env: { CEZ_MOCK_VIBE_PERMISSION: '1' } }, c.onEvent, {
        autoEndAfterFirstTurn: true,
        onUiEvent: c.onUiEvent,
      })
      .result;
    expect(c.events).toContainEqual(
      expect.objectContaining({
        type: 'note',
        // The real 3.2.4 sends no title on the permission request (captured in main.ndjson), so
        // the note names "a tool call" rather than the command.
        message: 'Vibe asked permission for a tool call; auto-approved (allow_always) — cezar runs Vibe in auto-approve mode',
      }),
    );
    expect(result.text).toBe('Investigating: run it');
    expect(c.ui.some((e) => e.type === 'permission.requested')).toBe(false);
  });

  it('interrupt() cancels the in-flight prompt and stops the child; the stop is not an agent failure', async () => {
    const c = collect();
    const session = new VibeAcpRunner({ bin: MOCK }).startSession({ userPrompt: 'slow', cwd, env: { CEZ_MOCK_VIBE_SLOW: '1' } }, c.onEvent, {
      onUiEvent: c.onUiEvent,
    });
    await waitFor(() => c.ui.some((e) => e.type === 'item.started' && e.item.kind === 'tool'));
    session.interrupt();
    await session.result;
    expect(c.events.map((e) => e.type)).not.toContain('error');
    expect(c.ui).toContainEqual(expect.objectContaining({ type: 'turn.completed', turnId: 'turn_1', stopReason: 'cancelled' }));
    // The running tool is settled, not left spinning.
    expect(c.ui).toContainEqual(expect.objectContaining({ type: 'item.completed', item: expect.objectContaining({ id: 'effect-mock-11', status: 'failed' }) }));
    expect(session.open).toBe(false);
  });

  it('the run deadline stops a turn as a timeout error', async () => {
    const c = collect();
    await new VibeAcpRunner({ bin: MOCK }).startSession({ userPrompt: 'slow', cwd, timeoutMs: 1_500, env: { CEZ_MOCK_VIBE_SLOW: '1' } }, c.onEvent, {
      onUiEvent: c.onUiEvent,
    }).result;
    expect(c.events).toContainEqual(
      expect.objectContaining({
        type: 'error',
        message: expect.stringContaining('Mistral Vibe timed out'),
      }),
    );
    expect(c.ui).toContainEqual(expect.objectContaining({ type: 'turn.completed', stopReason: 'timeout' }));
  });
});

describe('VibeAcpRunner — failures', () => {
  it('an unsigned-in machine (session/new "not signed in") fails fast with the setup hint, never the vendor text', async () => {
    const c = collect();
    await new VibeAcpRunner({ bin: MOCK }).startSession({ userPrompt: 'x', cwd, env: { CEZ_MOCK_VIBE_AUTH_FAIL: '1' } }, c.onEvent, {
      onUiEvent: c.onUiEvent,
    }).result;
    expect(c.events.filter((e) => e.type === 'error')).toEqual([{ type: 'error', message: VIBE_AUTH_FAILURE_MESSAGE }]);
    expect(JSON.stringify([c.events, c.ui])).not.toContain('AI Studio');
    expect(c.events.at(-1)).toEqual({ type: 'done' });
  });

  it('a child that dies before answering is a clear cezar line', async () => {
    const c = collect();
    await expect(
      new VibeAcpRunner({ bin: MOCK }).startSession({ userPrompt: 'x', cwd, env: { CEZ_MOCK_VIBE_EXIT: '41' } }, c.onEvent).result,
    ).rejects.toThrow('Mistral Vibe exited with code 41');
    expect(c.events).toContainEqual({ type: 'error', message: 'Mistral Vibe exited with code 41' });
  });

  it('a child that dies mid-turn fails the turn (turn.completed{error}) and the step', async () => {
    const c = collect();
    await new VibeAcpRunner({ bin: MOCK }).startSession({ userPrompt: 'x', cwd, env: { CEZ_MOCK_VIBE_DIE_MID_TURN: '1' } }, c.onEvent, {
      onUiEvent: c.onUiEvent,
    }).result;
    expect(c.events).toContainEqual({ type: 'error', message: 'Mistral Vibe quit mid-turn without answering the prompt (exit code 1)' });
    expect(c.ui).toContainEqual(expect.objectContaining({ type: 'turn.completed', stopReason: 'error' }));
  });

  it('a CLI that quits cleanly mid-turn on its own says the prompt went unanswered', async () => {
    const c = collect();
    await new VibeAcpRunner({ bin: MOCK }).startSession({ userPrompt: 'x', cwd, env: { CEZ_MOCK_VIBE_EXIT_MID_TURN: '1' } }, c.onEvent, {
      onUiEvent: c.onUiEvent,
    }).result;
    expect(c.events).toContainEqual({ type: 'error', message: 'Mistral Vibe quit mid-turn without answering the prompt (exit code 0)' });
  });

  it('end() mid-turn is cezar closing the session, not an agent failure', async () => {
    const c = collect();
    const session = new VibeAcpRunner({ bin: MOCK }).startSession(
      { userPrompt: 'slow', cwd, env: { CEZ_MOCK_VIBE_SLOW: '1', CEZ_MOCK_VIBE_EXIT_ON_EOF: '1' } },
      c.onEvent,
      { onUiEvent: c.onUiEvent },
    );
    await waitFor(() => c.ui.some((e) => e.type === 'item.started' && e.item.kind === 'tool'));
    session.end();
    await session.result;
    expect(c.events.filter((e) => e.type === 'error')).toEqual([]);
    expect(c.ui).toContainEqual(expect.objectContaining({ type: 'turn.completed', stopReason: 'cancelled' }));
  });

  it('a missing binary is a clear install hint', async () => {
    await expect(
      new VibeAcpRunner({ bin: join(tmpdir(), 'cez-vibe-does-not-exist-xyz') }).startSession({ userPrompt: 'x', cwd }).result,
    ).rejects.toThrow('vibe-acp');
  });
});

describe('the vibe runner behind the seam (Phase 2 Step 5)', () => {
  const saved = { bin: process.env.CEZ_VIBE_BIN, dry: process.env.CEZ_DRY_RUN };
  afterEach(() => {
    if (saved.bin === undefined) delete process.env.CEZ_VIBE_BIN;
    else process.env.CEZ_VIBE_BIN = saved.bin;
    if (saved.dry === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = saved.dry;
  });

  it('createRunner maps "vibe" to the ACP runner', () => {
    const runner = createRunner('vibe');
    expect(runner).toBeInstanceOf(VibeAcpRunner);
    expect(runner.backend).toBe('vibe');
  });

  it('detection reports an absent vibe-acp as unavailable with the install and setup hint — never a boot failure', async () => {
    delete process.env.CEZ_DRY_RUN;
    process.env.CEZ_VIBE_BIN = join(tmpdir(), 'cez-vibe-does-not-exist-xyz');
    const vibe = (await detectEnvironment()).find((check) => check.name === 'vibe');
    expect(vibe).toMatchObject({ available: false });
    expect(vibe!.hint).toContain('vibe-acp --setup');
  });

  it('detection answers for the mock under CEZ_DRY_RUN=1', async () => {
    process.env.CEZ_DRY_RUN = '1';
    const vibe = (await detectEnvironment()).find((check) => check.name === 'vibe');
    expect(vibe).toEqual({ name: 'vibe', available: true, version: 'mock (CEZ_DRY_RUN=1)' });
  });
});

describe('vibe runner helpers', () => {
  it('builds an empty ACP command line: nothing per-run goes on the command line', () => {
    expect(buildVibeArgs({})).toEqual([]);
    expect(buildVibeArgs({ model: 'zai-glm-5-3-flash-vibe-free' })).toEqual([]);
    expect(buildVibeArgs({ enforceReadOnly: true })).toEqual([]);
  });

  it('turns exits and stderr into cezar-authored lines', () => {
    expect(vibeExitMessage(41, 'Error: not signed in')).toBe(VIBE_AUTH_FAILURE_MESSAGE);
    expect(vibeExitMessage(3, 'a\nb\nc')).toBe('Mistral Vibe exited with code 3 — a | b | c');
    expect(vibeExitMessage(1, '', true)).toBe('Mistral Vibe quit mid-turn without answering the prompt (exit code 1)');
  });
});
