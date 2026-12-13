import { describe, expect, it, vi } from 'vitest';
import { discoverCursorModels, parseCursorModelsOutput } from './cursor-model-catalog.ts';

describe('parseCursorModelsOutput', () => {
  it('strips terminal colours from model ids and labels', () => {
    expect(parseCursorModelsOutput('\u001b[32mcomposer-2.5\u001b[0m - \u001b[1mComposer 2.5\u001b[0m'))
      .toEqual([{ id: 'composer-2.5', label: 'Composer 2.5', description: '' }]);
  });

  it('parses id/label lines and skips auto, headers, and tips', () => {
    const models = parseCursorModelsOutput(`Available models

auto - Auto (current, default)
composer-2.5 - Composer 2.5
gpt-5.2 - GPT-5.2

Tip: use --model <id> to switch.
`);
    expect(models).toEqual([
      { id: 'composer-2.5', label: 'Composer 2.5', description: '' },
      { id: 'gpt-5.2', label: 'GPT-5.2', description: '' },
    ]);
  });

  it('dedupes repeated ids', () => {
    expect(
      parseCursorModelsOutput(`composer-2.5 - A\ncomposer-2.5 - B\n`),
    ).toEqual([{ id: 'composer-2.5', label: 'A', description: '' }]);
  });

  it('parses the unified CLI list and drops everything outside the section', () => {
    const models = parseCursorModelsOutput(`- unrelated
Default model: grok-4.7

Available models:
  - default
  * grok-4.7 (default)
  - grok-4.6
  - auto
  - grok-4.6
  - composer-2.5

- unrelated
`);
    expect(models).toEqual([
      { id: 'grok-4.7', label: 'grok-4.7', description: '' },
      { id: 'grok-4.6', label: 'grok-4.6', description: '' },
      { id: 'composer-2.5', label: 'composer-2.5', description: '' },
    ]);
  });

  it('ends the unified section at a non-bullet line and drops later bullets', () => {
    const models = parseCursorModelsOutput(`Available models:
- grok-4.7 (default)
- grok-4.6
Usage notes: pass --model to switch.
- composer-2.5
`);
    expect(models).toEqual([
      { id: 'grok-4.7', label: 'grok-4.7', description: '' },
      { id: 'grok-4.6', label: 'grok-4.6', description: '' },
    ]);
  });

  it('parses an ANSI-wrapped unified list identically', () => {
    const models = parseCursorModelsOutput(
      [
        '\u001b[2m- unrelated\u001b[0m',
        '',
        '\u001b[1mAvailable models:\u001b[0m',
        '  \u001b[90m- default\u001b[0m',
        '  \u001b[32m* grok-4.7 (default)\u001b[0m',
        '  - grok-4.6',
        '  - composer-2.5',
      ].join('\n'),
    );
    expect(models).toEqual([
      { id: 'grok-4.7', label: 'grok-4.7', description: '' },
      { id: 'grok-4.6', label: 'grok-4.6', description: '' },
      { id: 'composer-2.5', label: 'composer-2.5', description: '' },
    ]);
  });

  it('still parses the legacy list with labels preserved', () => {
    expect(
      parseCursorModelsOutput('composer-2.5 - Composer 2.5\ngpt-5.2 - GPT-5.2\n'),
    ).toEqual([
      { id: 'composer-2.5', label: 'Composer 2.5', description: '' },
      { id: 'gpt-5.2', label: 'GPT-5.2', description: '' },
    ]);
  });

  it('caps the unified list at MAX_MODELS', () => {
    const bullets = Array.from({ length: 501 }, (_, index) => `- model-${index}`);
    const models = parseCursorModelsOutput(`Available models:\n${bullets.join('\n')}\n`);
    expect(models).toHaveLength(500);
    expect(models.at(-1)?.id).toBe('model-499');
  });
});

describe('discoverCursorModels', () => {
  it('runs agent models and returns parsed options', async () => {
    const run = vi.fn(async () => ({
      stdout: 'Available models\n\ncomposer-2.5 - Composer 2.5\n',
      stderr: '',
    }));
    await expect(discoverCursorModels({ bin: '/bin/agent', run })).resolves.toEqual([
      { id: 'composer-2.5', label: 'Composer 2.5', description: '' },
    ]);
    expect(run).toHaveBeenCalledWith('/bin/agent', process.env, 15_000);
  });

  it('discovers models from the unified CLI list', async () => {
    const run = vi.fn(async () => ({
      stdout:
        'Default model: grok-4.7\n\nAvailable models:\n  - default\n' +
        '  * grok-4.7 (default)\n  - grok-4.6\n  - composer-2.5\n',
      stderr: '',
    }));
    await expect(discoverCursorModels({ bin: '/bin/agent', run })).resolves.toEqual([
      { id: 'grok-4.7', label: 'grok-4.7', description: '' },
      { id: 'grok-4.6', label: 'grok-4.6', description: '' },
      { id: 'composer-2.5', label: 'composer-2.5', description: '' },
    ]);
    expect(run).toHaveBeenCalledWith('/bin/agent', process.env, 15_000);
  });

  it('fails when the CLI returns no parseable models', async () => {
    await expect(
      discoverCursorModels({
        run: async () => ({ stdout: 'Available models\n\n', stderr: '' }),
      }),
    ).rejects.toThrow('no models');
  });
});
