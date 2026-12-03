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
