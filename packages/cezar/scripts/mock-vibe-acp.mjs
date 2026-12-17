#!/usr/bin/env node
// Mock `vibe-acp` for CEZ_DRY_RUN=1 and the runner tests. Every frame mirrors a shape captured
// from the real `vibe-acp` 3.2.4 in src/core/__fixtures__/vibe/ — see its README. Differences
// from the standard ACP shape that the mock reproduces on purpose:
//   • no `models` on session/new — the model rides `configOptions` (`configId: 'model'`);
//   • `session/set_model` is Method-not-found (the runner must use `session/set_config_option`);
//   • `session/load` replays history and answers with NO trailing available_commands marker;
//   • tool frames carry opaque `effect-…` ids with the name in `_meta.tool_name`;
//   • the prompt result carries `usage {totalTokens, inputTokens, outputTokens, cachedReadTokens?}`.
//
// Test hooks (env):
//   CEZ_MOCK_VIBE_ARGS_FILE       write {argv} there on start
//   CEZ_MOCK_VIBE_EXIT            exit with this code before answering anything (41 auth, …)
//   CEZ_MOCK_VIBE_AUTH_FAIL=1     fail session/new like an unsigned-in machine ("not signed in")
//   CEZ_MOCK_VIBE_PERMISSION=1    ask session/request_permission before the shell tool
//   CEZ_MOCK_VIBE_SLOW=1          stream a long thought and wait for session/cancel
//   CEZ_MOCK_VIBE_DIE_MID_TURN=1  exit(1) in the middle of the first prompt
//   CEZ_MOCK_VIBE_EXIT_MID_TURN=1 exit(0) in the middle of the first prompt, answering nothing
//   CEZ_MOCK_VIBE_EXIT_ON_EOF=1   exit(0) as soon as stdin closes, even mid-turn
//   CEZ_MOCK_VIBE_NO_LOAD=1       advertise loadSession: false
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import readline from 'node:readline';

const env = process.env;
if (env.CEZ_MOCK_VIBE_ARGS_FILE) {
  // `vibe-acp` takes no ACP-mode CLI flags (the model and mode arrive over the session), so the
  // args file records the empty argv the runner must spawn with.
  writeFileSync(env.CEZ_MOCK_VIBE_ARGS_FILE, JSON.stringify({ argv: process.argv.slice(2) }));
}
if (env.CEZ_MOCK_VIBE_EXIT) process.exit(Number(env.CEZ_MOCK_VIBE_EXIT));

const send = (value) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`);
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } });
const MODEL = 'zai-glm-5-3-flash-vibe-free';
const modes = (currentModeId) => ({
  currentModeId,
  availableModes: [
    { id: 'ask', name: 'Ask', description: 'Requires approval for tool executions' },
    { id: 'accept-edits', name: 'Accept Edits', description: 'Auto-approves file edits only' },
    { id: 'smart-approve', name: 'Smart Approve', description: 'Classifies each tool call and auto-runs the safe ones, prompting only for risky ones' },
    { id: 'auto-approve', name: 'Auto Approve', description: 'Auto-approves all tool executions' },
  ],
});
const configOptions = (modeId) => [
  {
    currentValue: modeId,
    options: modes(modeId).availableModes,
    id: 'mode', name: 'Session Mode', category: 'mode', type: 'select',
  },
  {
    currentValue: MODEL,
    options: [{ value: MODEL, name: 'GLM 5.3 Flash (Mistral Hosted)', description: MODEL, _meta: { thinking_levels: ['low', 'high', 'max'] } }],
    id: 'model', name: 'Model', category: 'model', type: 'select',
  },
  {
    currentValue: 'high',
    options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }, { value: 'max', name: 'Max' }],
    id: 'thinking', name: 'Thinking', category: 'thought_level', type: 'select',
  },
];
const usageUpdate = (sessionId, used) =>
  update(sessionId, { used, size: 202144, _meta: { steps: promptCount, promptTokens: used, completionTokens: 0, cachedTokens: 0, totalTokens: used, tokensPerSecond: 0, lastTurnDuration: 0, lastTurnTotalTokens: 0 } });
const commands = (sessionId) =>
  update(sessionId, { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact', description: 'Compact conversation history by summarizing.' }, { name: 'help', description: 'Show available commands and keyboard shortcuts' }] });

let nextOutboundId = 0;
const waiting = new Map(); // our outbound request id -> resolver
const cancelled = new Set();
let promptCount = 0;

async function prompt(id, params) {
  const sessionId = params.sessionId;
  const text = (params.prompt ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  promptCount += 1;
  commands(sessionId);
  update(sessionId, { sessionUpdate: 'config_option_update', configOptions: configOptions('accept-edits') });
  update(sessionId, { sessionUpdate: 'session_info_update', title: text.slice(0, 80), updatedAt: new Date().toISOString() });
  usageUpdate(sessionId, 0);
  if (env.CEZ_MOCK_VIBE_SLOW === '1') {
    update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '**Thinking hard**\nThis will take a while.' }, messageId: `reasoning-mock-${promptCount}-0` });
    update(sessionId, { sessionUpdate: 'tool_call', toolCallId: `effect-mock-${promptCount}1`, title: 'bash: sleep 600', kind: 'execute', status: 'in_progress', content: [], locations: [], rawInput: { command: 'sleep 600', description: 'sleep' }, _meta: { tool_name: 'bash', effect_kind: 'shell' } });
    while (!cancelled.has(sessionId)) await new Promise((r) => setTimeout(r, 20));
    cancelled.delete(sessionId);
    send({ id, result: { stopReason: 'cancelled' } });
    return;
  }
  update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '**Planning the change**\nRead the file first.' }, messageId: `reasoning-mock-${promptCount}-0` });
  if (env.CEZ_MOCK_VIBE_DIE_MID_TURN === '1') process.exit(1);
  if (env.CEZ_MOCK_VIBE_EXIT_MID_TURN === '1') process.exit(0);
  usageUpdate(sessionId, 100);
  const shellId = `effect-mock-${promptCount}1`;
  const command = 'echo mock';
  const shell = {
    toolCallId: shellId,
    title: `bash: ${command}`,
    kind: 'execute',
    status: 'in_progress',
    content: [],
    locations: [],
    rawInput: { command, description: 'echo mock' },
    _meta: { tool_name: 'bash', effect_kind: 'shell' },
  };
  update(sessionId, { sessionUpdate: 'tool_call', ...shell });
  usageUpdate(sessionId, 120);
  if (env.CEZ_MOCK_VIBE_PERMISSION === '1') {
    const reqId = nextOutboundId++;
    const answer = new Promise((resolve) => waiting.set(reqId, resolve));
    send({
      id: reqId,
      method: 'session/request_permission',
      params: {
        sessionId,
        options: [
          { optionId: 'proceed_always', name: 'Allow for this session', kind: 'allow_always' },
          { optionId: 'proceed_once', name: 'Allow', kind: 'allow_once' },
          { optionId: 'cancel', name: 'Reject', kind: 'reject_once' },
        ],
        toolCall: { toolCallId: shellId },
      },
    });
    const outcome = await answer;
    if (outcome?.result?.outcome?.optionId === 'cancel') {
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: shellId,
        kind: 'execute',
        status: 'failed',
        content: [{ type: 'content', content: { type: 'text', text: 'Tool "bash" was canceled by the user.' } }],
        _meta: { tool_name: 'bash', effect_kind: 'shell' },
      });
    } else {
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: shellId,
        kind: 'execute',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'mock\n' } }],
        rawOutput: { stdout: 'mock\n', stderr: '', output: '', truncated: false },
        _meta: { tool_name: 'bash', effect_kind: 'shell' },
      });
    }
  } else {
    update(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: shellId,
      kind: 'execute',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'mock\n' } }],
      rawOutput: { stdout: 'mock\n', stderr: '', output: '', truncated: false },
      _meta: { tool_name: 'bash', effect_kind: 'shell' },
    });
  }
  // Like the gemini mock, touch notes.md so a dry run leaves a real worktree diff (and can park at
  // review). Reported as a second `edit`-kind effect whose `_meta.tool_name` names `write_file`.
  const notesId = `effect-mock-${promptCount}2`;
  let before = null;
  try {
    before = readFileSync('notes.md', 'utf8');
  } catch {
    before = null;
  }
  const line = `mock notes — ${new Date().toISOString()}: ${text.replace(/\s+/g, ' ').trim().slice(0, 400)}\n`;
  update(sessionId, { sessionUpdate: 'tool_call', toolCallId: notesId, title: 'write_file: notes.md', kind: 'edit', status: 'in_progress', content: [], locations: [{ path: 'notes.md' }], rawInput: { path: 'notes.md' }, _meta: { tool_name: 'write_file', effect_kind: 'file_edit' } });
  try {
    appendFileSync('notes.md', line);
    update(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: notesId,
      kind: 'edit',
      status: 'completed',
      title: 'write_file: notes.md',
      content: [{ type: 'diff', path: 'notes.md', oldText: before ?? '', newText: `${before ?? ''}${line}`, _meta: { kind: before ? 'modify' : 'add' } }],
      locations: [{ path: 'notes.md' }],
      _meta: { tool_name: 'write_file', effect_kind: 'file_edit' },
    });
  } catch (error) {
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: notesId, kind: 'edit', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: String(error) } }], _meta: { tool_name: 'write_file', effect_kind: 'file_edit' } });
  }
  update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Investigating: ' }, messageId: `assistant-mock-${promptCount}` });
  update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: text.split('\n').pop() ?? '' }, messageId: `assistant-mock-${promptCount}` });
  usageUpdate(sessionId, 140);
  send({
    id,
    result: {
      stopReason: 'end_turn',
      // Vibe's usage block (verified against 3.2.4): flat counters, not Gemini's `_meta.quota`.
      usage: { totalTokens: 140, inputTokens: 120, outputTokens: 20, cachedReadTokens: 90 },
    },
  });
}

if (env.CEZ_MOCK_VIBE_EXIT_ON_EOF === '1') process.stdin.on('end', () => process.exit(0));
const knownSessions = new Set();
for await (const line of readline.createInterface({ input: process.stdin })) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    continue;
  }
  const { id, method, params = {} } = message;
  if (method === undefined && waiting.has(id)) {
    waiting.get(id)(message);
    waiting.delete(id);
    continue;
  }
  switch (method) {
    case 'initialize':
      send({
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: env.CEZ_MOCK_VIBE_NO_LOAD !== '1',
            promptCapabilities: { image: true, audio: false, embeddedContext: true },
            mcpCapabilities: { http: true, sse: false },
            sessionCapabilities: { list: {}, delete: {}, fork: {}, resume: {}, close: {} },
            auth: { logout: {} },
          },
          authMethods: [{ id: 'browser-auth', name: 'Sign in through Mistral AI Studio', description: 'Sign into Mistral Vibe through your Mistral AI Studio account.' }],
          agentInfo: { name: '@mistralai/mistral-vibe', title: 'Mistral Vibe', version: '3.2.4-mock' },
        },
      });
      break;
    case 'session/new': {
      if (env.CEZ_MOCK_VIBE_AUTH_FAIL === '1') {
        process.stderr.write('Error: not signed in. Run `vibe-acp --setup` to authenticate with Mistral.\n');
        send({ id, error: { code: -32000, message: 'Not signed in: no Mistral account or MISTRAL_API_KEY available. Run `vibe-acp --setup`.' } });
        break;
      }
      const sessionId = randomUUID();
      knownSessions.add(sessionId);
      update(sessionId, { sessionUpdate: 'usage_update', used: 0, size: 202144, _meta: { steps: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, totalTokens: 0, tokensPerSecond: 0, lastTurnDuration: 0, lastTurnTotalTokens: 0 } });
      // `accept-edits` is the real CLI's default mode; the runner switches with set_mode.
      send({ id, result: { sessionId, modes: modes('accept-edits'), configOptions: configOptions('accept-edits') } });
      break;
    }
    case 'session/load': {
      if (!knownSessions.has(params.sessionId)) {
        // Mirrors the real -32602 for a stale/unknown session id (captured in controls.ndjson).
        send({ id, error: { code: -32602, message: `Session not found: ${params.sessionId}`, data: { session_id: params.sessionId } } });
        break;
      }
      // Replay part of the history (as the real CLI does) and answer — with NO trailing
      // available_commands marker; the runner's replay-wait fallback bounds this.
      update(params.sessionId, { sessionUpdate: 'session_info_update', title: 'an earlier prompt', updatedAt: new Date().toISOString() });
      update(params.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'an earlier prompt' }, messageId: 'user-mock-0' });
      send({ id, result: { modes: modes('accept-edits'), configOptions: configOptions('accept-edits') } });
      update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'an earlier answer' }, messageId: 'assistant-mock-0' });
      usageUpdate(params.sessionId, 0);
      break;
    }
    case 'session/prompt':
      void prompt(id, params);
      break;
    case 'session/cancel':
      cancelled.add(params.sessionId);
      break;
    case 'session/set_mode': {
      const modeId = typeof params.modeId === 'string' ? params.modeId : 'accept-edits';
      send({ id, result: {} });
      // The real CLI echoes the new state as a config_option_update.
      update(params.sessionId, { sessionUpdate: 'config_option_update', configOptions: configOptions(modeId) });
      break;
    }
    case 'session/set_config_option': {
      const configId = typeof params.configId === 'string' ? params.configId : '';
      const value = typeof params.value === 'string' ? params.value : '';
      const options = configOptions('accept-edits').map((option) => (option.id === configId ? { ...option, currentValue: value } : option));
      send({ id, result: { configOptions: options } });
      update(params.sessionId, { sessionUpdate: 'config_option_update', configOptions: options });
      break;
    }
    case 'session/set_model':
      // Method-not-found on the real 3.2.4 — the model is a config option, not a set_model.
      send({ id, error: { code: -32601, message: 'Method not found', data: { method } } });
      break;
    default:
      if (id !== undefined) send({ id, error: { code: -32601, message: `"Method not found": ${method}`, data: { method } } });
  }
}
