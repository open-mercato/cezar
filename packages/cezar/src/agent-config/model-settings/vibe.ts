import { firstConfiguredModel, readNativeSettingsFiles } from './shared.ts';
import type { AgentModelSettingsStrategy } from './types.ts';

/**
 * Mistral Vibe's native default: `active_model` in `$VIBE_HOME/config.toml` (the catalog's
 * `modelKey`). The value is the alias Vibe's own picker saves, which is also what cezar hands to
 * the `model` session config option, so it passes through unchanged.
 */
export const vibeModelSettingsStrategy: AgentModelSettingsStrategy = {
  runner: 'vibe',
  async read(repoRoot, env) {
    return { model: firstConfiguredModel(await readNativeSettingsFiles('vibe', repoRoot, env)) };
  },
};
