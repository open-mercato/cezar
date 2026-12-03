import { describe, expect, it } from 'vitest';
import { ENDPOINT_ACCOUNT, ENDPOINT_KEY, ENDPOINT_REVISION } from './api-key-endpoint.ts';
import { apiKeySession } from './api-key-session.ts';
import type { AgentEvent, AgentRunSpec } from './agent-runner.ts';
import type { UiEvent, UiItemDeltaEvent } from './ui-events.ts';

const key = 'synthetic-endpoint-key-for-tests';
const shapedKey = 'sk-syntheticOnly0123456789-do-not-use';
const result = { text: '', toolCalls: [], tokensUsed: 0 };
const spec: AgentRunSpec = { cwd: '.', userPrompt: 'test' };

function session(secret = key, joinTextDeltas = false) {
  const events: AgentEvent[] = [];
  const ui: UiEvent[] = [];
  const received: Array<AgentEvent | UiEvent> = [];
  const env = { [ENDPOINT_ACCOUNT]: 'test-account', [ENDPOINT_REVISION]: 'test-revision', [ENDPOINT_KEY]: secret };
  const wrapper = apiKeySession('codex', { ...spec, env }, (event) => {
    events.push(event);
    received.push(event);
  }, {
    joinTextDeltas,
    onUiEvent: (event) => {
      ui.push(event);
      received.push(event);
    },
  })!;
  const emit = wrapper.options!.onUiEvent!;
  const delta = (text: string, itemId = 'a', field: UiItemDeltaEvent['field'] = 'text') => {
    emit({ type: 'item.delta', itemId, field, delta: text });
  };
  const chunks = (itemId = 'a', field: UiItemDeltaEvent['field'] = 'text') => ui.flatMap((event) =>
    event.type === 'item.delta' && event.itemId === itemId && event.field === field ? [event.delta] : []).join('');
  return { wrapper, events, ui, received, emit, delta, chunks };
}

describe('API key session output', () => {
  it('redacts known keys at every split in the live text stream', () => {
    // Include a shaped key whose first fragment can itself match the generic token regex.
    for (const secret of [key, shapedKey]) {
      for (let split = 1; split < secret.length; split++) {
        const { delta, chunks } = session(secret);
        delta(`before ${secret.slice(0, split)}`);
        expect(chunks()).toBe('before ');
        delta(`${secret.slice(split)} after`);
        expect(chunks()).toBe('before [REDACTED] after');
      }
    }
  });

  it('keeps pending text separate per item and field, and preserves unrelated events', () => {
    const { delta, emit, ui, chunks } = session();
    delta(key.slice(0, 7));
    delta(key.slice(7, 17));
    delta('tool output', 'a', 'output');
    delta('other message', 'b');
    const usage = { type: 'usage.updated', usage: { input: 5, output: 2, total: 7 } } as const;
    emit(usage);
    expect(ui.at(-1)).toEqual(usage);
    expect(chunks()).toBe('');
    delta(key.slice(17));
    expect(chunks()).toBe('[REDACTED]');
    expect(chunks('a', 'output')).toBe('tool output');
    expect(chunks('b')).toBe('other message');
  });

  it('resets the joined draft on a committed text block while keeping other fields separate', () => {
    const { wrapper, delta, chunks, events } = session(key, true);
    const prefix = key.slice(0, 7);
    const suffix = key.slice(7);
    delta(`discarded ${prefix}`);
    delta(prefix, 'tool', 'output');
    wrapper.onEvent({ type: 'text', text: `committed ${key}` });
    delta(`${suffix} is ordinary here.`, 'new');
    delta(suffix, 'tool', 'output');
    expect(chunks()).toBe('discarded ');
    expect(chunks('new')).toBe(`${suffix} is ordinary here.`);
    expect(chunks('tool', 'output')).toBe('[REDACTED]');
    expect(events).toEqual([{ type: 'text', text: 'committed [REDACTED]' }]);
  });

  it('holds an unresolved joined tail through all lifecycle frames until settlement', async () => {
    const { wrapper, emit, delta, chunks } = session(key, true);
    const prefix = key.slice(0, 7);
    delta(`ordinary ${prefix}`);
    emit({ type: 'turn.completed', turnId: 't', stopReason: 'end_turn' });
    wrapper.onEvent({ type: 'turn-end' });
    expect(chunks()).toBe('ordinary ');
    emit({ type: 'session.ended', reason: 'end_turn' });
    expect(chunks()).toBe('ordinary ');
    await wrapper.settle(Promise.resolve(result));
    expect(chunks()).toBe(`ordinary ${prefix}`);
  });

  it('buffers the replacement snapshot tail and redacts the completed snapshot', () => {
    const { emit, delta, ui, chunks } = session();
    const message = { id: 'a', kind: 'message', role: 'assistant' } as const;
    emit({ type: 'item.started', item: { ...message, text: key.slice(0, 3) } });
    expect(ui.at(-1)).toEqual({ type: 'item.started', item: { ...message, text: '' } });
    emit({ type: 'item.updated', item: { ...message, text: `before ${key.slice(0, 10)}` } });
    expect(ui.at(-1)).toEqual({ type: 'item.updated', item: { ...message, text: 'before ' } });
    delta(key.slice(10));
    expect(chunks()).toBe('[REDACTED]');
    emit({ type: 'item.completed', item: { ...message, text: `before ${key}` } });
    expect(ui.at(-1)).toEqual({ type: 'item.completed', item: { ...message, text: 'before [REDACTED]' } });
  });

  it('keeps a held key prefix out of live deltas when the completed snapshot contains the key', () => {
    const { emit, delta, ui, chunks } = session();
    const message = { id: 'a', kind: 'message', role: 'assistant' } as const;
    const prefix = key.slice(0, -1);
    delta(`before ${prefix}`);
    emit({ type: 'item.completed', item: { ...message, text: `before ${key} after` } });

    expect(chunks()).toBe('before ');
    expect(ui.at(-1)).toEqual({ type: 'item.completed', item: { ...message, text: 'before [REDACTED] after' } });
    expect(JSON.stringify(ui)).not.toContain(prefix);
  });

  it('masks a joined draft prefix confirmed by the completed snapshot and still joins subsequent deltas', () => {
    const { emit, delta, ui, chunks } = session(key, true);
    const prefix = key.slice(0, -1);
    const message = { id: 'a', kind: 'message', role: 'assistant' } as const;
    delta(`before ${prefix}`);
    emit({ type: 'item.completed', item: { ...message, text: `before ${key}` } });
    expect(chunks()).toBe('before [REDACTED]');
    delta(`${key.slice(-1)} after`, 'b');
    emit({ type: 'session.ended', reason: 'end_turn' });

    expect(ui.flatMap((event) => event.type === 'item.delta' ? [event.delta] : []).join('')).toBe('before [REDACTED] after');
    expect(JSON.stringify(ui)).not.toContain(prefix);
  });

  it('drains ordinary prefixes before their lifecycle boundaries and clears the item context', () => {
    const { emit, delta, ui, chunks } = session();
    const prefix = key.slice(0, 7);
    delta(`ordinary ${prefix}`);
    expect(chunks()).toBe('ordinary ');
    delta(prefix, 'b', 'reasoning');
    const completed = { type: 'item.completed', item: { id: 'a', kind: 'message', role: 'assistant', text: `ordinary ${prefix}` } } as const;
    emit(completed);
    expect(ui.slice(-2)).toEqual([{ type: 'item.delta', itemId: 'a', field: 'text', delta: prefix }, completed]);
    expect(chunks('b', 'reasoning')).toBe('');
    const turn = { type: 'turn.completed', turnId: 't', stopReason: 'end_turn' } as const;
    emit(turn);
    expect(ui.slice(-2)).toEqual([{ type: 'item.delta', itemId: 'b', field: 'reasoning', delta: prefix }, turn]);
    delta(' is ordinary', 'a');
    expect(ui.at(-1)).toEqual({ type: 'item.delta', itemId: 'a', field: 'text', delta: ' is ordinary' });
  });

  it('drains reasoning before the v1 turn boundary when the v2 boundary is absent', () => {
    const { wrapper, delta, received } = session();
    const prefix = key.slice(0, 7);
    delta(prefix, 'a', 'reasoning');
    wrapper.onEvent({ type: 'turn-end' });
    expect(received.slice(-2)).toEqual([{ type: 'item.delta', itemId: 'a', field: 'reasoning', delta: prefix }, { type: 'turn-end' }]);
  });

  it('releases mismatched prefixes and drains a terminal tail only once', async () => {
    const { wrapper, emit, delta, chunks, received } = session();
    const prefix = key.slice(0, 7);
    delta(prefix);
    delta(' is ordinary');
    expect(chunks()).toBe(`${prefix} is ordinary`);
    delta(` ${prefix}`);
    const ended = { type: 'session.ended', reason: 'end_turn' } as const;
    emit(ended);
    wrapper.onEvent({ type: 'done' });
    await wrapper.settle(Promise.resolve(result));
    expect(received.slice(-3)).toEqual([ended, { type: 'done' }, { type: 'item.delta', itemId: 'a', field: 'text', delta: prefix }]);
  });

  it('still masks a recognizable token shape in an unfinished key at turn end', () => {
    const { emit, delta, chunks } = session(shapedKey);
    delta(`before ${shapedKey.slice(0, -3)}`);
    expect(chunks()).toBe('before ');
    emit({ type: 'turn.completed', turnId: 't', stopReason: 'end_turn' });
    expect(chunks()).toBe('before [REDACTED]');
  });

  it('does not release a held prefix on success when the result contains the complete key', async () => {
    const { wrapper, delta, chunks, ui } = session();
    const prefix = key.slice(0, -1);
    delta(`before ${prefix}`);
    delta(prefix, 'tool', 'output');
    await expect(wrapper.settle(Promise.resolve({ ...result, text: `before ${key} after` })))
      .resolves.toEqual({ ...result, text: 'before [REDACTED] after' });
    expect(chunks()).toBe('before [REDACTED]');
    expect(chunks('tool', 'output')).toBe(prefix);
    expect(ui.flatMap((event) => event.type === 'item.delta' && event.field === 'text' ? [event.delta] : []))
      .toEqual(['before ', '[REDACTED]']);
  });

  it.each([
    { type: 'done' },
    { type: 'turn-end' },
    { type: 'turn.completed', turnId: 't', stopReason: 'end_turn' },
    { type: 'session.ended', reason: 'end_turn' },
  ] as const)('holds a prefix at $type until the result confirms it', async (boundary) => {
    const { wrapper, emit, delta, chunks, received } = session();
    const prefix = key.slice(0, -1);
    delta(`before ${prefix}`);
    if (boundary.type === 'done' || boundary.type === 'turn-end') wrapper.onEvent(boundary);
    else emit(boundary);
    expect(received.at(-1)).toEqual(boundary);
    await expect(wrapper.settle(Promise.resolve({ ...result, text: `before ${key} after` })))
      .resolves.toEqual({ ...result, text: 'before [REDACTED] after' });

    expect(chunks()).toBe('before [REDACTED]');
    expect(JSON.stringify(received)).not.toContain(prefix);
  });

  it.each([false, true])('preserves a safe suffix after an unrelated full key (joined draft: %s)', async (joined) => {
    const { wrapper, delta, chunks } = session(key, joined);
    const prefix = key.slice(0, 7);
    const item = joined ? 'b' : 'a';
    const separator = joined ? '\n' : ' ';
    delta(`${key} earlier.`);
    delta(' Ordinary ', item);
    delta(prefix, item);
    await expect(wrapper.settle(Promise.resolve({ ...result, text: `${key} earlier.${separator}Ordinary ${prefix}` })))
      .resolves.toEqual({ ...result, text: `[REDACTED] earlier.${separator}Ordinary ${prefix}` });

    expect(chunks('a') + (joined ? chunks('b') : '')).toBe(`[REDACTED] earlier. Ordinary ${prefix}`);
  });

  it('uses the completed item position when an unrelated full key follows an ordinary prefix', () => {
    const { delta, emit, chunks } = session();
    const prefix = key.slice(0, 7);
    delta('Ordinary ');
    delta(prefix);
    emit({ type: 'item.completed', item: { id: 'a', kind: 'message', role: 'assistant', text: `Ordinary ${prefix}. Then ${key}.` } });

    expect(chunks()).toBe(`Ordinary ${prefix}`);
  });

  it('uses the outstanding occurrence in a completed snapshot with repeated context', () => {
    const { delta, emit, chunks } = session();
    const context = 'Repeated context '.repeat(5);
    const prefix = key.slice(0, 7);
    delta(`${context}${key}. `);
    delta(`${context}${prefix}`);
    const completed = { id: 'a', kind: 'message', role: 'assistant', text: `${context}${key}. ${context}${prefix}.` } as const;
    emit({ type: 'item.completed', item: completed });

    expect(chunks()).toBe(`${context}[REDACTED]. ${context}${prefix}`);
  });

  it.each([false, true])('uses the outstanding item in a result with repeated context (joined draft: %s)', async (joined) => {
    const { wrapper, delta, emit, chunks } = session(key, joined);
    const context = 'Repeated context ';
    const prefix = key.slice(0, 7);
    const earlier = { id: 'a', kind: 'message', role: 'assistant', text: `${context}${key}.` } as const;
    delta(earlier.text);
    emit({ type: 'item.completed', item: earlier });
    delta(`${context}${prefix}`, 'b');
    await wrapper.settle(Promise.resolve({ ...result, text: `${earlier.text}\n${context}${prefix}.` }));

    expect(chunks('a')).toBe(`${context}[REDACTED].`);
    expect(chunks('b')).toBe(`${context}${prefix}`);
  });

  it('keeps a held prefix out of live deltas when a revised snapshot only matches at a different position', () => {
    const { delta, emit, chunks } = session();
    const prefix = key.slice(0, 7);
    delta(`Ordinary ${prefix}`);
    const item = { id: 'a', kind: 'message', role: 'assistant', text: `Revised: ${key}. Ordinary ${prefix}.` } as const;
    emit({ type: 'item.completed', item });

    expect(chunks()).toBe('Ordinary ');
  });

  it('keeps a held prefix masked when the result could put it in a later item', async () => {
    const { wrapper, delta, chunks } = session(key, true);
    const prefix = key.slice(0, 7);
    delta(`Ordinary ${prefix}`);
    await wrapper.settle(Promise.resolve({ ...result, text: `Ordinary ${prefix}.\nOrdinary ${key}.` }));

    expect(chunks()).toBe('Ordinary [REDACTED]');
  });

  it('drains safe prefixes on success without a terminal frame', async () => {
    const { wrapper, delta, chunks, ui } = session();
    const prefix = key.slice(0, 7);
    delta(`ordinary ${prefix}`);
    expect(chunks()).toBe('ordinary ');
    await expect(wrapper.settle(Promise.resolve({ ...result, text: `ordinary ${prefix}` })))
      .resolves.toEqual({ ...result, text: `ordinary ${prefix}` });
    expect(chunks()).toBe(`ordinary ${prefix}`);
    expect(ui.at(-1)).toEqual({ type: 'item.delta', itemId: 'a', field: 'text', delta: prefix });
  });

  it('discards the pending tail when the result rejects without a terminal frame', async () => {
    const { wrapper, delta, chunks } = session();
    delta(`ordinary ${key.slice(0, 7)}`);
    await expect(wrapper.settle(Promise.reject(new Error(`gateway error ${key}`)))).rejects.toThrow('gateway error [REDACTED]');
    expect(chunks()).toBe('ordinary ');
  });

  it.each([
    { type: 'error', message: key },
    { type: 'session.error', fatal: true, message: key },
    { type: 'turn.completed', turnId: 't', stopReason: 'error' },
    { type: 'session.ended', reason: 'error' },
  ] as const)('discards pending tails at a terminal $type frame', async (terminal) => {
    const { wrapper, delta, emit, chunks, received } = session();
    delta(`ordinary ${key.slice(0, 7)}`);
    if (terminal.type === 'error') wrapper.onEvent(terminal);
    else emit(terminal);
    delta(key.slice(7));
    emit({ type: 'item.completed', item: { id: 'a', kind: 'message', role: 'assistant', text: '' } });
    wrapper.onEvent({ type: 'turn-end' });
    wrapper.onEvent({ type: 'done' });
    await wrapper.settle(Promise.resolve(result));
    expect(chunks()).toBe('ordinary ');
    expect(JSON.stringify(received)).not.toContain(key);
  });

  it('keeps buffering after a nonfatal warning and allows a new turn after a failure', () => {
    const { delta, emit, chunks } = session();
    delta(key.slice(0, 7));
    emit({ type: 'session.error', fatal: false, message: 'recoverable' });
    delta(key.slice(7));
    expect(chunks()).toBe('[REDACTED]');
    emit({ type: 'turn.completed', turnId: 't1', stopReason: 'error' });
    emit({ type: 'turn.started', turnId: 't2' });
    delta('next turn');
    expect(chunks()).toBe('[REDACTED]next turn');
  });

  it('preserves complete v1 text blocks, deep scrubbing, and usage handling', () => {
    const { wrapper, events } = session();
    wrapper.onEvent({ type: 'text', text: `ordinary ${key.slice(0, 7)}` });
    wrapper.onEvent({ type: 'text', text: `before ${key} after` });
    wrapper.onEvent({ type: 'tool-call', id: 'tool', tool: 'Bash', input: { value: key } });
    wrapper.onEvent({ type: 'usage-status', status: { contextTokens: 7, limits: [{ window: 'weekly', utilization: 0.1, resetsAt: 'later' }] } });
    expect(events).toEqual([
      { type: 'text', text: `ordinary ${key.slice(0, 7)}` },
      { type: 'text', text: 'before [REDACTED] after' },
      { type: 'tool-call', id: 'tool', tool: 'Bash', input: { value: '[REDACTED]' } },
      { type: 'usage-status', status: { contextTokens: 7 } },
    ]);
  });

  it('scrubs tool output already formatted as JSON by the tool', () => {
    const secret = 'fixture-"tool-key';
    const { wrapper, emit, events, ui } = session(secret);
    const output = JSON.stringify({ result: secret });
    const expected = JSON.stringify({ result: '[REDACTED]' });
    wrapper.onEvent({ type: 'tool-result', toolCallId: 'tool', result: output, isError: false });
    emit({
      type: 'item.completed',
      item: { kind: 'tool', id: 'tool', name: 'fixture', toolKind: 'other', title: 'Result', status: 'completed', output },
    });

    expect(events).toEqual([{ type: 'tool-result', toolCallId: 'tool', result: expected, isError: false }]);
    expect(ui[0]).toMatchObject({ type: 'item.completed', item: { output: expected } });
  });

  it.each(['type', 'text', 'input', 'tool', 'field', 'end_turn'])('preserves protocol fields and result shape with short key %s', async (secret) => {
    const { wrapper, emit, delta, events, ui } = session(secret);
    const input = { entries: [{ [secret]: secret }] };
    const safeInput = { entries: [{ '[REDACTED]': '[REDACTED]' }] };
    const call = { type: 'tool-call', id: 'a', tool: 'Bash', input } as const;
    const item = { kind: 'tool', id: 'a', name: 'Bash', toolKind: 'execute', title: 'Run', status: 'running' } as const;
    wrapper.onEvent({ type: 'text', text: secret });
    wrapper.onEvent(call);
    emit({ type: 'item.started', item: { ...item, input } });
    delta(secret);
    emit({ type: 'turn.completed', turnId: 't', stopReason: 'end_turn', usage: { input: 1, output: 1, total: 2 } });

    expect(events).toEqual([{ type: 'text', text: '[REDACTED]' }, { ...call, input: safeInput }]);
    expect(ui).toEqual([
      { type: 'item.started', item: { ...item, input: safeInput } },
      { type: 'item.delta', itemId: 'a', field: 'text', delta: '[REDACTED]' },
      { type: 'turn.completed', turnId: 't', stopReason: 'end_turn', usage: { input: 1, output: 1, total: 2 } },
    ]);
    await expect(wrapper.settle(Promise.resolve({ ...result, text: secret, toolCalls: [{ id: 'a', name: 'Bash', input }] })))
      .resolves.toEqual({ ...result, text: '[REDACTED]', toolCalls: [{ id: 'a', name: 'Bash', input: safeInput }] });
  });

  it('leaves other accounts and sessions without a v2 callback on their existing paths', () => {
    expect(apiKeySession('codex', spec)).toBeUndefined();
    const options = { autoEndAfterFirstTurn: true, canAskPermission: () => false };
    const env = { [ENDPOINT_ACCOUNT]: 'test-claude', [ENDPOINT_REVISION]: 'test-revision', ANTHROPIC_API_KEY: key };
    const events: AgentEvent[] = [];
    const wrapper = apiKeySession('claude', { ...spec, env }, (event) => events.push(event), options)!;
    expect(wrapper.options).toBe(options);
    wrapper.onEvent({ type: 'text', text: key });
    expect(events).toEqual([{ type: 'text', text: '[REDACTED]' }]);
  });
});
