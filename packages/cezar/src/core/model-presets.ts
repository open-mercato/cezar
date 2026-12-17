import type { RunnerId } from './agent-runner.ts';
import { BACKEND_MODEL_MAP, parseModelIdentity } from './model-identity.ts';

/**
 * The vendor prefixes this module treats as evidence of a mis-paired model. Deliberately local
 * rather than an export of `model-identity.ts` (#548/#831): nothing else may gate on it, because
 * `resolveModelIdentity` lets an unknown provider through on purpose. It is a heuristic for
 * {@link namesAnotherKnownProvider} alone, and being short is a feature — every entry costs a
 * false refusal if cezar is ever wrong about who serves it.
 */
const KNOWN_PROVIDERS = ['anthropic', 'openai', 'google', 'openrouter'] as const;

/**
 * The model-preset ids each runner's picker offers — the ids of the web composer's
 * `MODELS_BY_RUNNER` (packages/web/src/routes/new-task-form.ts), hand-mirrored the same way the
 * API types are. `''` (auto) is implicit and never listed.
 *
 * This is a cross-runner GUARD, not a whitelist: models stay free-form everywhere (custom ids
 * and config presets must keep working), so the only thing ever rejected is a model that is
 * recognizably ANOTHER runner's preset — the corruption a client/server resolution mismatch
 * can produce (#401 review). Unknown ids never conflict (fail-open).
 *
 * OpenCode lists nothing here on purpose (#794): its models are discovered from the host
 * (`opencode-model-catalog.ts`), so any hard-coded list would be one release away from naming
 * models the user's provider does not have. Its half of the guard is the structural check in
 * {@link modelConflictsWithRunner} instead, which needs no vendor knowledge at all.
 */
export const KNOWN_PRESETS_BY_RUNNER: Record<RunnerId, readonly string[]> = {
  // Tier aliases only. The dated ids that used to sit here (`claude-opus-4-8` and friends) came
  // off the picker when Claude gained host discovery (#784) — a guard that names a specific
  // vendor release goes stale the same way the picker did, and this list mirrors the picker.
  claude: ['fable', 'opus', 'sonnet', 'haiku'],
  codex: ['gpt-5.1-codex', 'gpt-5.1-codex-mini', 'gpt-5-codex'],
  opencode: [],
  // Cursor models are discovered from the CLI / Settings — no hard-coded presets
  // that could conflict with another runner's ids.
  cursor: [],
  // pi lists nothing for the same reason OpenCode does (#794), plus one of its own: it picks a
  // model with the canonical `provider/model` convention and has no default provider, so the
  // structural check in {@link modelConflictsWithRunner} already guards it without vendor
  // knowledge. Listing pi's composer presets here would actively break OpenCode — the ids
  // overlap (`anthropic/claude-sonnet-5`), and a shared id present in pi's list but absent from
  // OpenCode's empty one would read as "another runner's preset" and be refused.
  pi: [],
  // junie lists nothing for the same reason OpenCode does (#794): its models come from its own
  // live catalog (`session/new`'s configOptions, discovered per-account/per-host), so a
  // hard-coded list would go stale the same way. `defaultProvider: 'junie'` (model-identity.ts)
  // still gives it a structural guard via `namesAnotherKnownProvider` without any preset list.
  junie: [],
  // Copilot lists nothing for a third reason on top of OpenCode's and pi's: its catalog is fetched
  // from GitHub at run time, and the ids it routes are other vendors' own (`gpt-5.4`,
  // `claude-sonnet-4`). Naming them here would make this guard reject a legitimate codex or
  // claude model as "another runner's preset" — the exact failure pi's comment warns about.
  // Antigravity lists nothing: its slugs come from `agy models` for the signed-in account.
  copilot: [],
  // omp is pi's successor with the same `provider/model` convention and no default provider
  // (#387's reasoning for pi applies verbatim); its picker gets the same structural guard.
  omp: [],
  antigravity: [],
  // The ids Gemini CLI 0.60 lists in its ACP `session/new` answer (`models.availableModels`), minus
  // its own `auto` (cezar's implicit `''`) — the composer's `MODELS_BY_RUNNER.gemini`.
  gemini: ['gemini-3.5-flash', 'gemini-3-flash-preview', 'gemini-3.1-flash-lite', 'gemini-2.5-pro'],
  // Kimi's models are discovered from its config.toml (`kimi-model-catalog.ts`), so nothing is
  // hard-coded here.
  kimi: [],
  vibe: [],
};

/**
 * Bare id shapes that name a backend's OWN vendor — mirrored from the web's
 * `NATIVE_MODEL_ID_PREFIX`. Structural rather than dated so the guard survives the preset lists
 * dropping vendor releases (#784): every `claude-*` id is Anthropic's, including the ones that do
 * not exist yet. A gateway id names its provider explicitly (`anthropic/claude-…`) and is left
 * alone — {@link namesAnotherKnownProvider} is the half of the guard that judges those.
 */
const NATIVE_MODEL_ID_PREFIX: Partial<Record<RunnerId, RegExp>> = {
  claude: /^claude[-.]/,
  codex: /^gpt[-.]/,
  gemini: /^gemini[-.]/,
};

/** Runners whose own bare catalog ids ARE other vendors' ids — Copilot routes `claude-sonnet-4`
 *  and `gpt-5.4`, Cursor `gpt-5` — so a vendor shape is no evidence of a mis-pairing there. Not
 *  junie (opaque `v1:…` ids) nor opencode/pi (`provider/model` only). */
const VENDOR_ID_HOSTING_RUNNERS: readonly RunnerId[] = ['copilot', 'cursor'];

const hasVendorIdShape = (model: string): boolean =>
  Object.values(NATIVE_MODEL_ID_PREFIX).some((prefix) => prefix.test(model));

/**
 * True when the `provider/` prefix on `model` names a provider cezar knows that this
 * single-provider runner does not serve — `anthropic/…` handed to codex.
 *
 * Deliberately narrower than the run-time gate in `model-identity.ts`: this check is
 * synchronous and therefore cannot read the runner's `configuredProvider`, so an UNFAMILIAR
 * prefix (`my-org/custom-tune`) is left alone — it may well be the user's own gateway, which
 * the run-time gate accepts once it has read the config. Only a prefix naming another known
 * vendor is evidence enough to refuse the pairing up front.
 */
function namesAnotherKnownProvider(model: string, runner: RunnerId): boolean {
  const map = BACKEND_MODEL_MAP[runner];
  // Nothing to contradict: OpenCode spans providers (no default of its own), and Claude Code
  // accepts explicit gateway/custom provider ids by design.
  if (map?.defaultProvider === undefined || map.allowExplicitProvider) return false;
  const explicit = parseModelIdentity(model);
  if (!explicit || explicit.provider === map.defaultProvider) return false;
  return (KNOWN_PROVIDERS as readonly string[]).includes(explicit.provider);
}

/** Runners whose `--model` takes only names from their own catalog, which no other runner accepts
 *  either (`agy models` answers account-specific slugs like `gemini-3.8-flash-high`, each with a
 *  display label; `--model` takes the slug). Vibe takes only its `model` config option's values. */
const PRIVATE_MODEL_NAMESPACE: ReadonlySet<RunnerId> = new Set(['antigravity', 'vibe']);

/** Whether a model pinned while the run was on `from` may stay pinned on `to` with no explicit
 *  model — on a real switch only a pin native to `to` survives (8e1173b1), and never one across a
 *  private namespace, whose names are never another runner's to interpret. */
export function pinSurvivesRunnerSwitch(model: string, from: RunnerId, to: RunnerId): boolean {
  if (from === to) return !modelConflictsWithRunner(model, to);
  if (PRIVATE_MODEL_NAMESPACE.has(from) || PRIVATE_MODEL_NAMESPACE.has(to)) return false;
  return modelNativeToRunner(model, to);
}

/** True when `model` is recognizably another runner's — a preset of a runner OTHER than `runner`,
 *  its vendor's bare id shape, or a provider prefix this runner is known not to serve — and not
 *  also one of `runner`'s own. `''`/unknown/custom ids never conflict. */
export function modelConflictsWithRunner(model: string, runner: RunnerId): boolean {
  if (!model) return false;
  if (runner === 'antigravity') return false;
  if (KNOWN_PRESETS_BY_RUNNER[runner]?.includes(model)) return false;
  if (NATIVE_MODEL_ID_PREFIX[runner]?.test(model)) return false;
  // Checked before the preset lists: `gpt-5.1-codex` is codex's preset AND a Copilot id. Tier
  // aliases (`opus`) carry no vendor shape and still conflict.
  if (VENDOR_ID_HOSTING_RUNNERS.includes(runner) && hasVendorIdShape(model)) return false;
  // Both structural halves of the guard need no vendor model knowledge, so — unlike the preset
  // lists — they keep holding for models that do not exist yet. That is what lets OpenCode's
  // entry above be empty (#794) and Claude's shrink to tier aliases (#784) without either
  // losing the protection it used to provide.
  if (namesAnotherKnownProvider(model, runner)) return true;
  return (
    Object.entries(KNOWN_PRESETS_BY_RUNNER).some(
      ([other, presets]) => other !== runner && presets.includes(model),
    ) ||
    Object.entries(NATIVE_MODEL_ID_PREFIX).some(
      ([other, prefix]) => other !== runner && prefix.test(model),
    )
  );
}

/**
 * True when `model` provably belongs to `runner`: one of its presets, its vendor's bare id shape,
 * a `provider/model` naming its own default provider, or a bare id on a runner that has one.
 * Stricter than {@link modelConflictsWithRunner} on purpose: it judges a pin INHERITED across a
 * runner switch, which nobody picked for the target — Claude's open gateway support otherwise
 * lets OpenCode's `openai/gpt-5.1` through to `claude --model` (telemetry 8e1173b1). Spanning
 * runners (OpenCode, pi) only take `provider/model`, so a bare pin is never theirs. Another
 * vendor's bare id is not provably Copilot's or Cursor's either (their spellings differ:
 * `claude-sonnet-4.5` vs `claude-sonnet-4-5`), so an inherited one is dropped there too.
 */
export function modelNativeToRunner(model: string, runner: RunnerId): boolean {
  if (!model || modelConflictsWithRunner(model, runner)) return false;
  if (KNOWN_PRESETS_BY_RUNNER[runner]?.includes(model)) return true;
  if (NATIVE_MODEL_ID_PREFIX[runner]?.test(model)) return true;
  if (hasVendorIdShape(model)) return false;
  const defaultProvider = BACKEND_MODEL_MAP[runner]?.defaultProvider;
  const explicit = parseModelIdentity(model);
  if (explicit) return defaultProvider === undefined || explicit.provider === defaultProvider;
  return defaultProvider !== undefined && !model.includes('/');
}
