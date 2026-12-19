import { afterEach, describe, expect, it } from 'vitest';
import { codexEffortIssue, setCodexEffortCatalog } from './codex-effort-check.ts';
import type { RunnerModelCatalogResult } from './runner-model-catalog.ts';

const answer = (over: Partial<RunnerModelCatalogResult> = {}): RunnerModelCatalogResult => ({
  runner: 'codex',
  source: 'live',
  stale: false,
  models: [
    { id: 'gpt-5', label: 'gpt-5', description: '', reasoningEfforts: ['low', 'medium', 'high'].map((id) => ({ id, description: '' })) },
    { id: 'plain', label: 'plain', description: '' },
  ],
  ...over,
});

describe('codexEffortIssue (#980)', () => {
  afterEach(() => setCodexEffortCatalog(undefined));

  it('accepts a discovered effort', async () => {
    setCodexEffortCatalog({ get: async () => answer() });
    expect(await codexEffortIssue('gpt-5', 'high')).toBeUndefined();
  });

  it('rejects a typo and names the accepted values', async () => {
    setCodexEffortCatalog({ get: async () => answer() });
    expect(await codexEffortIssue('gpt-5', 'hgih')).toBe(
      'reasoning effort "hgih" is not supported by Codex model "gpt-5" — accepted: low, medium, high',
    );
  });

  it('passes through with no effort, no model, no catalog, or an unknown model', async () => {
    expect(await codexEffortIssue('gpt-5', 'hgih')).toBeUndefined();
    setCodexEffortCatalog({ get: async () => answer() });
    expect(await codexEffortIssue('gpt-5', undefined)).toBeUndefined();
    expect(await codexEffortIssue(undefined, 'hgih')).toBeUndefined();
    expect(await codexEffortIssue('newer-model', 'hgih')).toBeUndefined();
    expect(await codexEffortIssue('plain', 'hgih')).toBeUndefined();
  });

  it('passes through when the catalog is unavailable, stale or throws', async () => {
    setCodexEffortCatalog({ get: async () => answer({ source: 'unavailable', models: [] }) });
    expect(await codexEffortIssue('gpt-5', 'hgih')).toBeUndefined();
    setCodexEffortCatalog({ get: async () => answer({ stale: true, source: 'cache' }) });
    expect(await codexEffortIssue('gpt-5', 'hgih')).toBeUndefined();
    setCodexEffortCatalog({ get: async () => { throw new Error('boom'); } });
    expect(await codexEffortIssue('gpt-5', 'hgih')).toBeUndefined();
  });
});
