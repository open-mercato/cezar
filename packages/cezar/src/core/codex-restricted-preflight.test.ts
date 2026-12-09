import { describe, expect, it } from 'vitest';
import { codexFeaturesToDisable, verifyRestrictedCodexFeatures } from './codex-restricted-preflight.ts';

const feature = (name: string, enabled: boolean, stage = 'stable') => ({ name, stage, enabled });

describe('restricted Codex feature preflight', () => {
  it('tolerates the daemon plumbing Codex 0.174+ keeps on, but nothing else', () => {
    const features = [feature('daemon_updates', true), feature('daemon_auto_start', true), feature('unified_exec', true), feature('shell_tool', true)];
    expect(codexFeaturesToDisable(features)).toEqual(['shell_tool']);
    expect(() => verifyRestrictedCodexFeatures(features)).toThrow('native Codex features stayed enabled (shell_tool)');
    expect(() => verifyRestrictedCodexFeatures(features.filter((f) => f.name !== 'shell_tool'))).not.toThrow();
  });
});
