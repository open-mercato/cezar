import type { ProviderId } from './provider-auth.ts';

/**
 * Agent profiles — a second (third, …) login of the SAME agent CLI.
 *
 * The binary never changes; only the environment does. `CLAUDE_CONFIG_DIR=~/.claude-klaudiusz claude`
 * is the same Claude Code talking to a different account, because that one variable relocates the
 * agent's ENTIRE per-user home: credentials, settings, projects and — the part that bites —
 * `sessions/`, so a session id only means something inside the dir it was created in.
 *
 * This module is the single maintenance surface for that vendor knowledge, and it is deliberately
 * the SIBLING of `src/agent-config/catalog.ts` rather than part of it: the catalog owns config
 * *file* knowledge (paths, formats, verbatim precedence strings), this owns the *home-relocation*
 * variable. Splitting them also keeps the layering honest — `agent-config/` may import `paths.ts`,
 * while this is imported BY the runners, provider auth and the terminal handoff.
 *
 * Pure by construction: no filesystem, no `process.env`, nothing to stub. Resolution against the
 * workspace config lives in `src/workspace/agent-profiles.ts`.
 *
 * Facts verified against the shipped CLIs on 2026-07-29.
 */

/**
 * Which env var relocates each agent's whole per-user home.
 *
 * `null` means the agent has no such variable and therefore cannot carry profiles:
 *
 * - **claude** → `CLAUDE_CONFIG_DIR`. Documented; moves credentials, settings, projects, sessions.
 * - **codex** → `CODEX_HOME`. Documented; `auth.json` lives inside it, so identity moves too.
 * - **opencode** → nothing usable. `OPENCODE_CONFIG_DIR`/`OPENCODE_CONFIG` move CONFIG ONLY;
 *   credentials live in `~/.local/share/opencode/opencode.db`, behind a separate `OPENCODE_DB`.
 *   A config-dir-only profile would swap settings while still billing the other account — the UI
 *   would say "Work" and the run would not be — so OpenCode is unsupported until it documents a
 *   single home variable. `XDG_CONFIG_HOME` is rejected regardless: it is machine-wide and would
 *   relocate every other XDG-aware tool the agent's own Bash calls touch.
 * - **cursor** → `CURSOR_CONFIG_DIR` exists and is honoured for the default profile's home
 *   (`paths.ts`), but a second-account carry through it is unverified against a real Cursor
 *   login the way Claude's was. `null` until that is confirmed rather than assumed.
 * - **pi** → nothing verified. The `PI_` spelling of omp's variable below is inherited — omp is
 *   pi's fork and kept the names — but whether the current pi CLI reads `PI_CODING_AGENT_DIR` at
 *   all, and whether a stored login would travel with it, is untested here. So, exactly like
 *   OpenCode, a second account cannot be carried without risking a silent bill to the wrong one.
 *   `null` until one variable is confirmed to move credentials as well as config.
 * - **junie** → nothing documented. Its shim's `JUNIE_DATA` relocates only the installed BINARY
 *   versions directory (`~/.local/share/junie`); the actual per-user state — `secure_credentials.json`,
 *   `config.json`, `sessions/` — lives under `~/.junie` with no override var in `junie --help`
 *   (`--config-location`/`--cache-dir` add or redirect narrower pieces, not the whole home). `null`
 *   until junie documents one, same rule as OpenCode/pi.
 * - **copilot** → `COPILOT_HOME` moves config and state, but whether it also moves the stored
 *   login has not been tested, and Copilot reads `COPILOT_GITHUB_TOKEN` / `GH_TOKEN` /
 *   `GITHUB_TOKEN` ahead of any stored credential regardless. `null` until a test proves one
 *   variable moves both (spec 2026-09-19-runner-seam-native-backends Q14) — being wrong here
 *   bills the wrong account.
 * - **omp** → `PI_CODING_AGENT_DIR`. OMP owns this variable despite the legacy `PI_` spelling it
 *   inherited as pi's fork: `omp --help` (verified against the installed 18.4.2) documents it as
 *   the agent dir, default `~/.omp/agent`, and that dir holds `config.yml` AND the auth store
 *   (`agent.db`) next to `AGENTS.md` and `mcp.json` — so credentials move with it, which is what
 *   makes a profile safe here and not for pi. cezar's omp credential probe reads the same dir, so
 *   the probe agrees with the CLI, and cezar sets the variable per account per omp run only
 *   (`profileEnv`), never host-wide. A host that exports it for pi therefore also repoints omp's
 *   base — omp's own behaviour, not cezar's, and the reason the pi entry above stays `null`.
 * - **gemini** → `null` for now (spec 2026-09-19 Q14). `GEMINI_CLI_HOME` relocates `.gemini`, but
 *   on 2026-09-19 a fresh `GEMINI_CLI_HOME` (and even a fresh `HOME`) still authenticated with the
 *   stored API key (`__fixtures__/gemini/README.md`), so it does not provably move credentials.
 * - **kimi** → `KIMI_CODE_HOME`. Verified against `kimi` 0.39.1 on 2026-09-30: under a fresh
 *   `KIMI_CODE_HOME` the CLI reports "No providers configured" — config AND the OAuth
 *   credential live under that home, so a second account can be carried the same way as Claude.
 */
export const PROFILE_ENV_VAR: Record<ProviderId, string | null> = {
  claude: 'CLAUDE_CONFIG_DIR',
  codex: 'CODEX_HOME',
  opencode: null,
  cursor: null,
  pi: null,
  junie: null,
  copilot: null,
  omp: 'PI_CODING_AGENT_DIR',
  // The CLI documents no home variable; its state is `~/.gemini/antigravity-cli`, relocated only
  // by moving `HOME` itself, which would also move every tool the agent's Bash calls touch.
  antigravity: null,
  gemini: null,
  kimi: 'KIMI_CODE_HOME',
  vibe: null,
};

/** Providers that can carry more than one account — what the UI offers "Add account" for. */
export const PROFILE_CAPABLE_PROVIDERS: readonly ProviderId[] = (
  Object.keys(PROFILE_ENV_VAR) as ProviderId[]
).filter((provider) => PROFILE_ENV_VAR[provider] !== null);

export function supportsProfiles(provider: ProviderId): boolean {
  return PROFILE_ENV_VAR[provider] !== null;
}

/**
 * The env a spawned agent needs to run under `configDir`, or `{}` for the default profile.
 *
 * `{}` is load-bearing, not a convenience: `buildChildEnv` applies `extraEnv` AFTER its allowlist
 * and so bypasses it entirely, which makes this function the only thing standing between a
 * profile and the child environment. Returning nothing for the zero-config case means the
 * overwhelmingly common path adds literally no variable — the same environment cezar has always
 * spawned. It also means this can never emit one provider's variable for another provider's
 * process: the name comes from `PROFILE_ENV_VAR[provider]` and nowhere else.
 */
export function profileEnv(provider: ProviderId, configDir: string | null | undefined): Record<string, string> {
  const name = PROFILE_ENV_VAR[provider];
  const dir = configDir?.trim();
  if (name === null || !dir) return {};
  return { [name]: dir };
}

/**
 * Does `entries` look like a config dir this provider actually wrote?
 *
 * ADVISORY, never a gate. The honest first-run flow for a second account is *add the profile →
 * Connect → the CLI creates the dir on login*, so refusing an unrecognized directory would break
 * the very case the feature exists for. The answer drives a warning line in the UI, nothing more.
 *
 * Takes the directory listing rather than a path so it stays pure; the caller reads the dir.
 */
export function looksLikeProfileDir(provider: ProviderId, entries: readonly string[]): boolean {
  const present = new Set(entries);
  const markers = PROFILE_DIR_MARKERS[provider];
  return markers.some((marker) => present.has(marker));
}

/** What each agent drops into its home on first login. Any one is enough. */
const PROFILE_DIR_MARKERS: Record<ProviderId, readonly string[]> = {
  // `.claude.json` sits INSIDE the dir once it is overridden (see `claudeStateFilePath`), which
  // is exactly the case being probed here.
  claude: ['.claude.json', 'settings.json', 'projects', 'sessions'],
  codex: ['auth.json', 'config.toml'],
  opencode: [],
  cursor: ['cli-config.json'],
  // pi cannot carry profiles (`PROFILE_ENV_VAR.pi === null`), so nothing ever probes a pi
  // profile dir; the entry exists to keep this table exhaustive over `ProviderId`.
  pi: [],
  // junie cannot carry profiles either (`PROFILE_ENV_VAR.junie === null`) — same reason.
  junie: [],
  // Same for copilot (`PROFILE_ENV_VAR.copilot === null`) and antigravity.
  copilot: [],
  // `PI_CODING_AGENT_DIR` moves the whole base; `config.yml` + `agent.db` are its signature files.
  omp: ['config.yml', 'agent.db'],
  antigravity: [],
  // Same as pi: `PROFILE_ENV_VAR.gemini === null`, kept only for exhaustiveness.
  gemini: [],
  kimi: ['config.toml', 'credentials'],
  vibe: ['config.toml', 'auth_mechanism.json'],
};
