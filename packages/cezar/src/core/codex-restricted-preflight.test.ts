import { describe, expect, it } from 'vitest';
import { CODEX_ALLOWED_TO_STAY_ON, codexFeaturesToDisable, verifyRestrictedCodexFeatures, type CodexFeature } from './codex-restricted-preflight.ts';
import { CODEX_DISABLED_FEATURES } from './codex-restricted-policy.ts';

const feature = (name: string, enabled: boolean, stage = 'stable'): CodexFeature => ({ name, stage, enabled });
const allOff = CODEX_DISABLED_FEATURES.map(name => feature(name, false));

describe('Codex features allowed to stay on', () => {
  it('passes the check when daemon_updates stays on after the disable request', () => {
    expect([...CODEX_ALLOWED_TO_STAY_ON]).toEqual(['daemon_updates']);
    expect(() => verifyRestrictedCodexFeatures([...allOff, feature('daemon_updates', true)])).not.toThrow();
  });

  it('still asks Codex to turn daemon_updates off', () => {
    expect(codexFeaturesToDisable([feature('daemon_updates', true), feature('unified_exec', true)])).toEqual(['daemon_updates']);
  });

  it('still refuses any other enabled feature', () => {
    expect(() => verifyRestrictedCodexFeatures([...allOff, feature('daemon_updates', true), feature('some_new_tool', true)]))
      .toThrow(/native Codex features stayed enabled \(some_new_tool\)/);
    const shellOn = allOff.map(f => f.name === 'shell_tool' ? feature('shell_tool', true) : f);
    expect(() => verifyRestrictedCodexFeatures([...shellOn, feature('daemon_updates', true)]))
      .toThrow(/stayed enabled \(shell_tool\)/);
  });

  it('refuses a CODEX_DISABLED_FEATURES entry that is on even when the allow list names it', () => {
    for (const name of CODEX_DISABLED_FEATURES) {
      const features = allOff.map(f => f.name === name ? feature(name, true, 'removed') : f);
      expect(() => verifyRestrictedCodexFeatures(features, new Set([name, 'daemon_updates']))).toThrow(new RegExp(`stayed enabled \\(${name}\\)`));
    }
  });
});
