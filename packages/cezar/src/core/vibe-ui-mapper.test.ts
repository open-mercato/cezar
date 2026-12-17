import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import type { UiEvent } from './ui-events.ts';
import {
  VIBE_AUTH_FAILURE_MESSAGE,
  createVibeUiState,
  isVibeAuthFailure,
  mapVibeFrame,
  vibeToolName,
  type VibeUiMapperState,
} from './vibe-ui-mapper.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, '__fixtures__', 'vibe');

/** Replay a captured transcript exactly as the runner drives the mapper: every frame, both
 *  directions, in wire order (the header line is metadata, not wire). */
function replay(fixture: string): UiEvent[] {
  const lines = readFileSync(join(FIXTURES, `${fixture}.ndjson`), 'utf8').trim().split('\n');
  let state: VibeUiMapperState = createVibeUiState();
  const events: UiEvent[] = [];
  for (const line of lines) {
    const value = JSON.parse(line) as Record<string, unknown>;
    if ('fixture' in value) continue;
    const mapped = mapVibeFrame(value, state);
    state = mapped.state;
    events.push(...mapped.events);
  }
  // Round-trip: these events get persisted as NDJSON, so a stray `undefined` must fail here.
  return JSON.parse(JSON.stringify(events)) as UiEvent[];
}

const FIXTURE_NAMES = readdirSync(FIXTURES)
  .filter((file) => file.endsWith('.ndjson'))
  .map((file) => file.replace(/\.ndjson$/, ''))
  .sort();

describe('vibe-acp → v2 golden fixtures (real Mistral Vibe 3.2.4 transcripts)', () => {
  it('has a fixture for every scenario captured on 3.2.4', () => {
    expect(FIXTURE_NAMES).toEqual([
      'controls',
      'load',
      'main',
      'newonly',
      'signed-out',
    ]);
  });

  for (const name of FIXTURE_NAMES) {
    it(`maps ${name} exactly`, () => {
      const expected = JSON.parse(readFileSync(join(FIXTURES, `${name}.expected.json`), 'utf8')) as UiEvent[];
      expect(replay(name)).toStrictEqual(expected);
    });

    it(`${name}: every fixture line cites the CLI version in its header`, () => {
      const header = JSON.parse(readFileSync(join(FIXTURES, `${name}.ndjson`), 'utf8').split('\n')[0]!) as {
        fixture?: { cli?: string };
      };
      expect(header.fixture?.cli).toBe('@mistralai/mistral-vibe 3.2.4');
    });
  }

  it('does not re-render a session/load replay: only the live turn after it reaches the cockpit', () => {
    const events = replay('load');
    const texts = events.flatMap((e) => (e.type === 'item.completed' && e.item.kind === 'message' ? [e.item.text] : []));
    expect(texts).toEqual(['RESUMED-OK']);
    expect(events.some((e) => e.type === 'item.started' && e.item.kind === 'tool')).toBe(false);
  });

  it('maps the model from configOptions, since 3.2.4 has no models object', () => {
    // The runner's `currentModel` keys on this: session/new answers configOptions, not `models`.
    const header = JSON.parse(readFileSync(join(FIXTURES, 'newonly.ndjson'), 'utf8').split('\n')[0]!) as { fixture?: unknown };
    expect(header.fixture).toBeTruthy();
    const lines = readFileSync(join(FIXTURES, 'newonly.ndjson'), 'utf8').trim().split('\n');
    const sessionNew = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((v) => {
      const frame = v.frame as Record<string, unknown> | undefined;
      return frame && typeof frame === 'object' && 'result' in frame && (frame.result as Record<string, unknown>).sessionId !== undefined;
    });
    const result = (sessionNew!.frame as Record<string, unknown>).result as Record<string, unknown>;
    expect(result.models).toBeUndefined();
    const options = result.configOptions as { id: string; currentValue: string }[];
    expect(options.find((o) => o.id === 'model')!.currentValue).toBe('zai-glm-5-3-flash-vibe-free');
  });

  it('names tools from _meta.tool_name, since the toolCallId is opaque on 3.2.4', () => {
    expect(vibeToolName({ toolCallId: 'effect-9c6df658-e5cf', title: 'bash: echo hi', kind: 'execute', _meta: { tool_name: 'bash', effect_kind: 'shell' } })).toBe('bash');
    expect(vibeToolName({ toolCallId: 'effect-x', title: 'write_file: notes.md', kind: 'edit', _meta: { tool_name: 'write_file' } })).toBe('write_file');
    // Fallbacks, for an agent build that drops _meta: the toolCallId prefix, then the title.
    expect(vibeToolName({ toolCallId: 'run_shell_command__call_1' })).toBe('run_shell_command');
    expect(vibeToolName({ title: 'bash: echo hi', kind: 'execute' })).toBe('bash');
    expect(vibeToolName({ kind: 'read' })).toBe('read');
    expect(vibeToolName({})).toBe('tool');
    // The shell command inside rawInput is NOT a tool name — never returned as one.
    expect(vibeToolName({ toolCallId: 'effect-y', title: 'bash: ls', rawInput: { command: 'echo "Note appended on 2026-12-17" >> notes.md' } })).toBe('bash');
  });

  it('recognizes auth failures, and not errors that merely mention a key or a number', () => {
    // signed-out.ndjson: what 3.2.4 answers session/new with when nobody is signed in.
    expect(isVibeAuthFailure('Sign in to Mistral to continue.')).toBe(true);
    expect(isVibeAuthFailure('authentication required')).toBe(true);
    expect(isVibeAuthFailure('invalid api key')).toBe(true);
    expect(isVibeAuthFailure('HTTP 401 Unauthorized')).toBe(true);
    expect(isVibeAuthFailure('Session not found: 00000000-0000-4000-8000-000000000000')).toBe(false);
    expect(isVibeAuthFailure('Unknown model: mistral-medium. Available: mistral-large-4-0')).toBe(false);
    expect(isVibeAuthFailure('warning: MISTRAL_API_KEY is ignored while signed in')).toBe(false);
    expect(isVibeAuthFailure('read 401 lines from notes.md')).toBe(false);
  });

  it('surfaces a fatal session.error in cezar wording for a signed-out machine, and none when signed in', () => {
    expect(replay('signed-out')).toEqual([{ type: 'session.error', message: VIBE_AUTH_FAILURE_MESSAGE, fatal: true }]);
    expect(replay('main').some((e) => e.type === 'session.error')).toBe(false);
  });
});
