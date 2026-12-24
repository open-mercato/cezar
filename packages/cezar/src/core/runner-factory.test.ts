import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { RUNNER_IDS, type AgentEvent, type AgentRunSpec } from './agent-runner.ts';
import { ENDPOINT_ACCOUNT, ENDPOINT_KEY, ENDPOINT_REVISION } from './api-key-endpoint.ts';
import { ClaudeCliRunner } from './claude-cli-runner.ts';
import { createRunner, missingWorkingDirectoryMessage } from './runner-factory.ts';
import { lowDiskSpaceMessage } from '../disk-space.ts';
import type { UiEvent } from './ui-events.ts';

const disk = vi.hoisted(() => ({ space: undefined as { freeBytes: number; totalBytes: number } | undefined }));
vi.mock('../disk-space.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../disk-space.ts')>();
  // Only the probe is faked; the floor rule and the message are the real ones.
  return { ...actual, diskFloorRefusal: (backend: string, path: string) => actual.diskFloorRefusal(backend, path, () => disk.space) };
});

/** 27d2e432: an agent spawned in a task worktree that no longer exists. */
describe('createRunner refuses a working directory that is gone', () => {
  const gone = join(tmpdir(), 'cez-gone-worktree-27d2e432', 'never-created');

  it.each(RUNNER_IDS)('%s: startSession throws an actionable error before spawning', (id) => {
    const runner = createRunner(id);
    expect(() => runner.startSession({ userPrompt: 'hi', cwd: gone })).toThrow(
      missingWorkingDirectoryMessage(runner.backend, gone),
    );
  });

  it('run() rejects with the same message instead of a misleading "not found on PATH"', async () => {
    await expect(createRunner('claude').run({ userPrompt: 'hi', cwd: gone })).rejects.toThrow(
      /^claude: cannot start — the working directory .* does not exist/,
    );
  });

  it('keeps the concrete runner reachable', () => {
    const runner = createRunner('claude');
    expect(runner).toBeInstanceOf(ClaudeCliRunner);
    expect(runner.backend).toBe('claude');
  });
});

/** 9cdcedc3: an agent spawned on a full disk dies mid-write with a bare ENOSPC. */
describe('createRunner refuses a volume below the free-space floor', () => {
  const cwd = tmpdir();
  const MIB = 1024 ** 2;
  const GIB = 1024 ** 3;

  it.each(RUNNER_IDS)('%s: startSession throws the actionable low-disk message', (id) => {
    disk.space = { freeBytes: 200 * MIB, totalBytes: 500 * GIB };
    const runner = createRunner(id);
    expect(() => runner.startSession({ userPrompt: 'hi', cwd })).toThrow(lowDiskSpaceMessage(runner.backend, cwd, 200 * MIB));
  });

  it('run() rejects with it too', async () => {
    disk.space = { freeBytes: 200 * MIB, totalBytes: 500 * GIB };
    await expect(createRunner('codex').run({ userPrompt: 'hi', cwd })).rejects.toThrow(/^codex: cannot start — only 200 MB free/);
  });

  it('a gone directory still reports as gone, not as a full disk', () => {
    disk.space = { freeBytes: 0, totalBytes: 500 * GIB };
    const gone = join(tmpdir(), 'cez-gone-worktree-27d2e432', 'never-created');
    expect(() => createRunner('claude').startSession({ userPrompt: 'hi', cwd: gone })).toThrow(/does not exist/);
  });

  it.each([
    ['above the floor', { freeBytes: 2 * GIB, totalBytes: 500 * GIB }],
    ['probe unavailable', undefined],
  ])('never blocks %s', (_label, space) => {
    disk.space = space;
    const session = {} as ReturnType<ClaudeCliRunner['startSession']>;
    const spawn = vi.spyOn(ClaudeCliRunner.prototype, 'startSession').mockReturnValue(session);
    try {
      expect(createRunner('claude').startSession({ userPrompt: 'hi', cwd })).toBe(session);
      expect(spawn).toHaveBeenCalledTimes(1);
    } finally {
      spawn.mockRestore();
    }
  });
});

describe('createRunner sanitizes API key launch failures', () => {
  const key = 'synthetic-start-credential-for-tests';
  const spec = { userPrompt: 'hi', cwd: tmpdir(), env: {
    [ENDPOINT_ACCOUNT]: 'test-account', [ENDPOINT_REVISION]: 'test-revision', [ENDPOINT_KEY]: key,
  } };

  it('sanitizes a backend error thrown synchronously through both runner entry points', async () => {
    const original = new Error(`backend start failed for ${key}`);
    const start = vi.spyOn(ClaudeCliRunner.prototype, 'startSession').mockImplementation(() => { throw original; });
    try {
      const runner = createRunner('claude');
      expect(() => runner.startSession(spec)).toThrow(/^backend start failed for \[REDACTED\]$/);
      await expect(runner.run(spec)).rejects.toThrow(/^backend start failed for \[REDACTED\]$/);
      expect(() => runner.startSession({ ...spec, env: {} })).toThrow(original);
    } finally {
      start.mockRestore();
    }
  });
});

describe('createRunner redacts structured tool results for managed API keys', () => {
  const key = 'synthetic-endpoint-key-for-tests"\\tail';
  const input = { entries: [{ [`header-${key}`]: 'kept', value: key }] };
  const safeInput = { entries: [{ 'header-[REDACTED]': 'kept', value: '[REDACTED]' }] };
  const result = { entries: [{ [key]: 'kept', value: `received ${key}` }] };
  const safeResult = { entries: [{ '[REDACTED]': 'kept', value: 'received [REDACTED]' }] };
  const claudeId = 'toolu_mock_shot_1';
  const claudeFailedId = 'toolu_fixture_failed';
  const codexItem = {
    type: 'mcpToolCall', id: 'item_mcp_1', server: 'playwright', tool: 'screenshot',
    arguments: input, status: 'completed', result,
  };
  const codexOutput = JSON.stringify({ ...codexItem, arguments: safeInput, result: safeResult });

  function fixture(path: string): string[] {
    return readFileSync(new URL(`./__fixtures__/${path}`, import.meta.url), 'utf8').trim().split('\n');
  }

  function claudeStub(): string {
    const [init, , , , startLine, resultLine, , turnEnd] = fixture('claude/bash-and-screenshot.ndjson');
    const start = JSON.parse(startLine!);
    const finish = JSON.parse(resultLine!);
    start.message.content[0].input = input;
    finish.message.content[0].content = [
      { type: 'text', text: 'Tool returned:' },
      finish.message.content[0].content[1], // keep the fixture's image and event
      { type: 'resource', resource: result }, // opaque block serialized as JSON
    ];
    const failed = {
      ...finish,
      message: { ...finish.message, content: [{ type: 'tool_result', tool_use_id: claudeFailedId, content: result, is_error: true }] },
    };
    return `console.log(${JSON.stringify([init, JSON.stringify(start), JSON.stringify(finish), JSON.stringify(failed), turnEnd].join('\n'))});`;
  }

  function codexStub(): string {
    const [, , , turnStart, , , startLine, resultLine, , , turnEnd] = fixture('codex/file-change-and-mcp.ndjson');
    const start = JSON.parse(startLine!);
    const finish = JSON.parse(resultLine!);
    start.params.item.arguments = input;
    finish.params.item = codexItem;
    // Reply to the real runner's handshake, then replay the synthetic turn notifications.
    return `
      import { createInterface } from 'node:readline';
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, method } = JSON.parse(line);
        if (id === undefined) continue;
        const thread = { id: 'th_01J8ZCFCHP6M0B' };
        const turn = { id: 'turn_01J8ZCFC1T' };
        const result = method === 'thread/start' ? { thread } : method === 'turn/start' ? { turn } : {};
        console.log(JSON.stringify({ id, result }));
        if (method === 'turn/start') {
          console.log(${JSON.stringify([turnStart, JSON.stringify(start), JSON.stringify(finish), turnEnd].join('\n'))});
        }
      }`;
  }

  async function replay(backend: 'claude' | 'codex', v2: boolean) {
    const cwd = mkdtempSync(join(tmpdir(), 'cez-structured-redaction-'));
    const bin = join(cwd, 'stub.mjs');
    const events: AgentEvent[] = [];
    const ui: UiEvent[] = [];
    try {
      writeFileSync(bin, `#!/usr/bin/env node\n${backend === 'claude' ? claudeStub() : codexStub()}\n`, { mode: 0o700 });
      vi.stubEnv(backend === 'claude' ? 'CEZ_CLAUDE_BIN' : 'CEZ_CODEX_BIN', bin);
      const spec: AgentRunSpec = { userPrompt: 'test', cwd, timeoutMs: 5000, globalInstructions: false, env: {
        [ENDPOINT_ACCOUNT]: 'test-account', [ENDPOINT_REVISION]: 'test-revision', [ENDPOINT_KEY]: key,
        CLAUDE_CONFIG_DIR: cwd, CODEX_HOME: cwd,
      } };
      const runner = createRunner(backend);
      const onEvent = (event: AgentEvent) => events.push(event);
      const settled = v2
        ? await runner.startSession(spec, onEvent, { autoEndAfterFirstTurn: true, onUiEvent: (event) => ui.push(event) }).result
        : await runner.run(spec, onEvent);
      return { events, ui, settled };
    } finally {
      vi.unstubAllEnvs();
      rmSync(cwd, { recursive: true, force: true });
    }
  }

  const claudeOutput = `Tool returned:\n[screenshot]\n${JSON.stringify({ type: 'resource', resource: safeResult })}`;

  it('redacts Claude v1 inputs and structured results with the v1-only entry point', async () => {
    const { events, settled } = await replay('claude', false);
    expect(events).toContainEqual({ type: 'tool-call', id: claudeId, tool: 'Screenshot', input: safeInput });
    expect(settled.toolCalls).toEqual([{ id: claudeId, name: 'Screenshot', input: safeInput }]);
    expect(events.filter((event) => event.type === 'tool-result')).toEqual([
      { type: 'tool-result', toolCallId: claudeId, result: claudeOutput, isError: false },
      { type: 'tool-result', toolCallId: claudeFailedId, result: JSON.stringify(safeResult), isError: true },
    ]);
    expect(events).toContainEqual(expect.objectContaining({ type: 'image', mediaType: 'image/png' }));
  });

  it('redacts Claude v2 inputs, mixed content and structured errors', async () => {
    const { ui } = await replay('claude', true);
    expect(ui).toContainEqual(expect.objectContaining({ type: 'item.started', item: expect.objectContaining({
      kind: 'tool', id: claudeId, status: 'running', input: safeInput,
    }) }));
    expect(ui.filter((event) => event.type === 'item.completed' && event.item.kind === 'tool')).toEqual([
      { type: 'item.completed', item: expect.objectContaining({ id: claudeId, status: 'completed', input: safeInput, output: claudeOutput }) },
      { type: 'item.completed', item: expect.objectContaining({ id: claudeFailedId, status: 'failed', error: JSON.stringify(safeResult) }) },
    ]);
    expect(ui).toContainEqual(expect.objectContaining({ type: 'image', itemId: claudeId, mediaType: 'image/png' }));
  });

  it('redacts Codex v1 inputs and the JSON result with the v1-only entry point', async () => {
    const { events, settled } = await replay('codex', false);
    const { result: _result, ...item } = codexItem;
    const safeItem = { ...item, arguments: safeInput, status: 'inProgress' };
    expect(events).toContainEqual({ type: 'tool-call', id: item.id, tool: item.type, input: safeItem });
    expect(settled.toolCalls).toEqual([{ id: item.id, name: item.type, input: safeItem }]);
    expect(events).toContainEqual({ type: 'tool-result', toolCallId: item.id, result: codexOutput, isError: false });
  });

  it('redacts Codex v2 inputs and the structured MCP result', async () => {
    const { ui } = await replay('codex', true);
    const item = { kind: 'tool', id: codexItem.id, name: 'playwright.screenshot', input: safeInput };
    expect(ui.filter((event) => event.type === 'item.started' || event.type === 'item.completed')).toEqual([
      { type: 'item.started', item: expect.objectContaining({ ...item, status: 'running' }) },
      { type: 'item.completed', item: expect.objectContaining({ ...item, status: 'completed', output: JSON.stringify(safeResult) }) },
    ]);
  });
});


describe('managed agent publication', () => {
  const credential = 'SYNTHETIC-fixture/for"test\\only';
  const encoded = String.raw`\u0053YNTHETIC-fixture\/for\u0022test\u005conly`;
  const jsonOutput = `{ "before": "${encoded}", "${encoded}": "after" }`;
  const safeJson = '{ "before": "[REDACTED]", "[REDACTED]": "after" }';
  const command = 'x'.repeat(112) + credential;

  async function replay(backend: 'claude' | 'codex', stub: string, key: string, sessionId?: string) {
    const cwd = mkdtempSync(join(tmpdir(), 'cez-managed-publication-'));
    const bin = join(cwd, 'stub.mjs');
    const events: AgentEvent[] = [];
    const ui: UiEvent[] = [];
    const onResumeSession = vi.fn<(handle: { sessionId: string }) => void>();
    try {
      writeFileSync(bin, `#!/usr/bin/env node\n${stub}`, { mode: 0o700 });
      vi.stubEnv(backend === 'claude' ? 'CEZ_CLAUDE_BIN' : 'CEZ_CODEX_BIN', bin);
      const runner = createRunner(backend);
      const agent = runner.startSession({
        userPrompt: 'test', cwd, timeoutMs: 3000, globalInstructions: false,
        ...(sessionId ? { sessionId, resume: true } : {}),
        env: {
          [ENDPOINT_ACCOUNT]: 'test-account', [ENDPOINT_REVISION]: 'test-revision', [ENDPOINT_KEY]: key,
          CLAUDE_CONFIG_DIR: cwd, CODEX_HOME: cwd,
        },
      }, (event) => events.push(event), {
        autoEndAfterFirstTurn: true, onResumeSession, onUiEvent: (event) => ui.push(event),
      });
      return { result: await agent.result, events, ui, onResumeSession };
    } finally {
      vi.unstubAllEnvs();
      rmSync(cwd, { recursive: true, force: true });
    }
  }

  it('sanitizes Claude tool titles and malformed lines before truncation, and preserves preformatted JSON', async () => {
    const frames = [
      { type: 'system', subtype: 'init', session_id: 'session' },
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tool-a', name: 'Bash', input: { command } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tool-a', content: jsonOutput }] } },
      { type: 'result', subtype: 'success', result: '' },
    ];
    const malformed = 'x'.repeat(194) + credential;
    const stub = `console.log(${JSON.stringify([malformed, ...frames.map((frame) => JSON.stringify(frame))].join('\n'))});`;
    const { events, ui } = await replay('claude', stub, credential);
    expect(ui).toContainEqual({ type: 'item.started', item: expect.objectContaining({ title: `Ran ${'x'.repeat(112)}[REDACT…` }) });
    expect(events).toContainEqual({ type: 'note', message: `claude: skipped unparseable stream line: ${'x'.repeat(194)}[REDAC…` });
    expect(events).toContainEqual({ type: 'tool-result', toolCallId: 'tool-a', isError: false, result: safeJson });
    expect(ui).toContainEqual({ type: 'item.completed', item: expect.objectContaining({ id: 'tool-a', output: safeJson }) });
  });

  function codexStub(threadId: string, frames: unknown[]): string {
    return `
      import { createInterface } from 'node:readline';
      const activeThread = ${JSON.stringify(threadId)};
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) continue;
        if (method === 'thread/resume' && params.threadId !== activeThread) {
          console.log(JSON.stringify({ id, error: { code: -32602, message: 'Unexpected resume handle' } }));
          continue;
        }
        const result = method.startsWith('thread/') ? { thread: { id: activeThread } }
          : method === 'turn/start' ? { turn: { id: 'turn-a' } } : {};
        console.log(JSON.stringify({ id, result }));
        if (method === 'turn/start') {
          console.log(${JSON.stringify(frames.map((frame) => JSON.stringify(frame)).join('\n'))});
        }
      }`;
  }

  it('sanitizes Codex tool titles before truncation and preformatted JSON output', async () => {
    const { events, ui } = await replay('codex', codexStub('thread', [
      { method: 'item/started', params: { item: { type: 'commandExecution', id: 'cmd', command } } },
      { method: 'item/completed', params: { item: { type: 'mcpToolCall', id: 'mcp', result: jsonOutput } } },
      { method: 'turn/completed', params: { turn: { id: 'turn-a', status: 'completed' } } },
    ]), credential);
    expect(ui).toContainEqual({ type: 'item.started', item: expect.objectContaining({ title: `Ran ${'x'.repeat(112)}[REDACT…` }) });
    expect(ui).toContainEqual({ type: 'item.completed', item: expect.objectContaining({ id: 'mcp', output: safeJson }) });
    const output = events.find((event) => event.type === 'tool-result');
    expect(output?.type === 'tool-result' && JSON.parse(output.result).result).toBe(safeJson);
  });

  it('does not publish an escaped credential split across Codex text deltas', async () => {
    const itemId = 'message';
    const { events, result, ui } = await replay('codex', codexStub('thread', [
      { method: 'item/agentMessage/delta', params: { itemId, delta: 'before ' + encoded.slice(0, 3) } },
      { method: 'item/agentMessage/delta', params: { itemId, delta: encoded.slice(3, -2) } },
      { method: 'item/agentMessage/delta', params: { itemId, delta: encoded.slice(-2) + ' after' } },
      { method: 'item/completed', params: { item: { type: 'agentMessage', id: itemId, text: `before ${encoded} after` } } },
      { method: 'turn/completed', params: { turn: { id: 'turn-a', status: 'completed' } } },
    ]), credential);
    expect(ui.flatMap((event) => event.type === 'item.delta' ? [event.delta] : []).join('')).toBe('before [REDACTED] after');
    expect(events).toContainEqual({ type: 'text', text: 'before [REDACTED] after' });
    expect(result.text).toBe('before [REDACTED] after');
  });

  it('keeps the Codex resume handle and public references distinct with a short key', async () => {
    const threadId = 'thread-qqq-one';
    const item1 = 'x-qqq-qq';
    const item2 = 'x-qq-qqq';
    const stub = codexStub(threadId, [
      { method: 'item/started', params: { item: { type: 'commandExecution', id: item1, command: 'list' } } },
      { method: 'item/started', params: { item: { type: 'commandExecution', id: item2, command: 'list' } } },
      { method: 'item/commandExecution/outputDelta', params: { itemId: item1, delta: 'ready ' } },
      { method: 'item/completed', params: { item: { type: 'commandExecution', id: item1, command: 'list' } } },
      { method: 'turn/completed', params: { turn: { id: 'turn-a', status: 'completed' } } },
    ]);
    const first = await replay('codex', stub, 'qq');
    expect(first.onResumeSession).toHaveBeenCalledExactlyOnceWith({ sessionId: threadId });
    const publicId = first.events.find((event) => event.type === 'session')?.sessionId;
    expect(publicId).toBeTruthy();
    expect(publicId).not.toContain('qq');
    expect(first.result.sessionId).toBe(publicId);
    expect(first.ui).toContainEqual(expect.objectContaining({ type: 'session.started', sessionId: publicId }));
    const ids = first.ui.flatMap((event) => event.type === 'item.started' ? [event.item.id] : []);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(ids.every((id) => !id.includes('qq'))).toBe(true);
    expect(first.ui).toContainEqual(expect.objectContaining({ type: 'item.delta', itemId: ids[0] }));
    expect(first.ui).toContainEqual(expect.objectContaining({ type: 'item.completed', item: expect.objectContaining({ id: ids[0] }) }));
    expect(first.events).toContainEqual(expect.objectContaining({ type: 'tool-call', id: ids[0] }));
    expect(first.events).toContainEqual(expect.objectContaining({ type: 'tool-result', toolCallId: ids[0] }));
    const handle = first.onResumeSession.mock.calls[0]![0];
    const second = await replay('codex', stub, 'qq', handle.sessionId);
    expect(second.onResumeSession).toHaveBeenCalledExactlyOnceWith(handle);
    expect(second.result.sessionId).toBe(publicId);
  });
});
