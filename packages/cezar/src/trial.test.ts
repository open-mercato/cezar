import { describe, expect, it } from 'vitest';
import { trialRealAiRunner } from './core/runner-factory.ts';
import { trialMode, trialRealAi } from './trial.ts';

describe('trial mode switches (TRY-ON-MY-DATA.md)', () => {
  it('is off by default and on only for the exact value 1', () => {
    expect(trialMode({})).toBe(false);
    expect(trialMode({ CEZ_TRIAL: '0' })).toBe(false);
    expect(trialMode({ CEZ_TRIAL: 'true' })).toBe(false);
    expect(trialMode({ CEZ_TRIAL: '1' })).toBe(true);
  });

  it('grants trialRealAi only when paired with CEZ_DRY_RUN=1', () => {
    expect(trialRealAi({})).toBe(false);
    expect(trialRealAi({ CEZ_DRY_RUN: '1' })).toBe(false);
    expect(trialRealAi({ CEZ_TRIAL: '1' })).toBe(false);
    expect(trialRealAi({ CEZ_TRIAL: '1', CEZ_DRY_RUN: '0' })).toBe(false);
    expect(trialRealAi({ CEZ_TRIAL: '1', CEZ_DRY_RUN: '1' })).toBe(true);
  });

  it('hands out real runners for every supported backend in trial mode and undefined outside it', () => {
    const trialEnv = { CEZ_TRIAL: '1', CEZ_DRY_RUN: '1' };
    for (const backend of ['claude', 'codex', 'antigravity', 'opencode', 'cursor', 'gemini', 'pi', 'junie', 'copilot', 'omp', 'kimi'] as const) {
      expect(trialRealAiRunner(backend, {})).toBeUndefined();
      expect(trialRealAiRunner(backend, { CEZ_DRY_RUN: '1' })).toBeUndefined();
      expect(trialRealAiRunner(backend, trialEnv)?.backend).toBe(backend);
    }
  });
});
