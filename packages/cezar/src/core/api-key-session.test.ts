import { describe, expect, it } from 'vitest';
import { ENDPOINT_ACCOUNT, ENDPOINT_KEY, ENDPOINT_REVISION } from './api-key-endpoint.ts';
import { apiKeySession } from './api-key-session.ts';
import type { AgentEvent, AgentRunSpec } from './agent-runner.ts';
import type { UiEvent, UiItemDeltaEvent } from './ui-events.ts';

const key = 'synthetic-endpoint-key-for-tests';
const shapedKey = 'sk-syntheticOnly0123456789-do-not-use';
const result = { text: '', toolCalls: [], tokensUsed: 0 };
const spec: AgentRunSpec = { cwd: '.', userPrompt: 'test' };

function session(secret = key) {
  const events: AgentEvent[] = [];
  const ui: UiEvent[] = [];
  const received: Array<AgentEvent | UiEvent> = [];
  const env = { [ENDPOINT_ACCOUNT]: 'test-account', [ENDPOINT_REVISION]: 'test-revision', [ENDPOINT_KEY]: secret };
  const wrapper = apiKeySession('codex', { ...spec, env }, (event) => {
    events.push(event);
    received.push(event);
  }, {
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

  it('drains before the v1 turn boundary when the v2 boundary is absent', () => {
    const { wrapper, delta, received } = session();
    const prefix = key.slice(0, 7);
    delta(prefix);
    wrapper.onEvent({ type: 'turn-end' });
    expect(received.slice(-2)).toEqual([{ type: 'item.delta', itemId: 'a', field: 'text', delta: prefix }, { type: 'turn-end' }]);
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
    expect(received.slice(-3)).toEqual([{ type: 'item.delta', itemId: 'a', field: 'text', delta: prefix }, ended, { type: 'done' }]);
  });

  it('still masks a recognizable token shape in an unfinished key at turn end', () => {
    const { emit, delta, chunks } = session(shapedKey);
    delta(`before ${shapedKey.slice(0, -3)}`);
    expect(chunks()).toBe('before ');
    emit({ type: 'turn.completed', turnId: 't', stopReason: 'end_turn' });
    expect(chunks()).toBe('before [REDACTED]');
  });

  it.each(['resolve', 'reject'])('drains on %s without a terminal frame', async (outcome) => {
    const { wrapper, delta, chunks, ui } = session();
    const prefix = key.slice(0, 7);
    delta(`ordinary ${prefix}`);
    expect(chunks()).toBe('ordinary ');
    if (outcome === 'resolve') {
      await expect(wrapper.settle(Promise.resolve({ ...result, text: key }))).resolves.toEqual({ ...result, text: '[REDACTED]' });
    } else {
      await expect(wrapper.settle(Promise.reject(new Error(`gateway error ${key}`)))).rejects.toThrow('gateway error [REDACTED]');
    }
    expect(chunks()).toBe(`ordinary ${prefix}`);
    expect(ui.at(-1)).toEqual({ type: 'item.delta', itemId: 'a', field: 'text', delta: prefix });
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
