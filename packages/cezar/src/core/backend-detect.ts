import { execFile } from './process-launch.ts';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { resolveCursorAgentBin } from './cursor-agent-runner.ts';
import type { RunnerId } from './agent-runner.ts';
import { resolveAntigravityBin } from './antigravity-runner.ts';
import { isForeignCursorAgent } from './cursor-bin.ts';
import { cliVersionFrom } from './provider-auth.ts';
import { installHintCommand } from './agent-install.ts';
import { resolveClaudeBin } from './claude-bin.ts';
import { geminiHasCredentials } from './gemini-credentials.ts';
import { GEMINI_AUTH_HINT } from './gemini-ui-mapper.ts';
import { resolveKimiExecutable } from './kimi-runner.ts';
import { ghEnv } from './gh-env.ts';
import { isMacOsQuarantined, macOsQuarantineHint } from './macos-quarantine.ts';
import { spawnableCommand } from './windows-shim.ts';

/** Quarantined answers are never reused: the xattr check is memoized and spawns nothing, and an
 *  approval in Gatekeeper should show on the next health tick (#2801, #2849). */
const quarantinedChecks = new WeakSet<BackendCheck>();

function quarantinedCheck(name: RunnerId, bin: string): BackendCheck | null {
  if (!isMacOsQuarantined(bin)) return null;
  const check: BackendCheck = { name, available: false, hint: macOsQuarantineHint(bin) };
  quarantinedChecks.add(check);
  return check;
}

const execAsync = promisify(execFile);
/** Every probe goes through `spawnableCommand`, so a Windows `.cmd` override is detected too. */
const exec = (bin: string, args: readonly string[], opts: { timeout: number; env?: NodeJS.ProcessEnv }) =>
  execAsync(...spawnableCommand(bin, args), opts);

export interface BackendCheck {
  name: RunnerId | 'gh' | 'git';
  available: boolean;
  version?: string;
  hint?: string;
}

/**
 * Probe the host for everything cez leans on: the agent CLIs (`claude`, and
 * the optional `codex` / `opencode` / `cursor` / `pi` / `junie` / `copilot` / `omp` / `agy` / `gemini` / `kimi`
 * alternatives), `gh` (GitHub auth for PR creation) and `git`. Nothing is required except at
 * least one agent CLI — the GUI degrades gracefully, only offers the
 * runners that are present, and shows the hints for the rest.
 */
export function detectEnvironment(): Promise<BackendCheck[]> {
  return environmentRound.get();
}

/** After an agent install or update: the next caller starts a fresh round instead of joining one
 *  that began before the CLI changed. */
export function invalidateEnvironment(): void {
  environmentRound.invalidate();
  for (const probe of cachedProbes) probe.invalidate();
}

/** Concurrent callers share one in-flight `probe` (at boot the banner and health's pre-warm ask
 *  together); `invalidate` detaches it so later callers start their own. */
export function sharedRound<T>(probe: () => Promise<T>): { get(): Promise<T>; invalidate(): void } {
  let inFlight: Promise<T> | undefined;
  return {
    get() {
      if (inFlight) return inFlight;
      const round: Promise<T> = probe().finally(() => {
        if (inFlight === round) inFlight = undefined;
      });
      inFlight = round;
      return round;
    },
    invalidate() {
      inFlight = undefined;
    },
  };
}

/** A found CLI is re-probed every 10 minutes, a missing one every minute: the health topic asks
 *  every 5 s, and re-spawning every agent CLI's `--version` on each tick kept the server busy. */
export const FOUND_PROBE_TTL_MS = 10 * 60_000;
export const MISSING_PROBE_TTL_MS = 60_000;

/** What decides a probe's answer besides the binary itself: PATH, the `CEZ_*` overrides and gh's
 *  auth env. Hashed, so a token never sits in the key itself. */
function probeEnvKey(env: NodeJS.ProcessEnv = process.env): string {
  const keys = Object.keys(env).filter((key) => key.startsWith('CEZ_') || GH_AUTH_ENV.includes(key)).sort();
  return createHash('sha256').update(JSON.stringify([env.PATH ?? '', ...keys.map((key) => [key, env[key]])])).digest('hex');
}
const GH_AUTH_ENV = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_HOST'];

/** One probe's last answer, reused until its TTL or an env change; `invalidate` forgets it. */
export function cachedProbe(
  probe: () => Promise<BackendCheck>,
  now: () => number = () => Date.now(),
  foundTtlMs = FOUND_PROBE_TTL_MS,
): { get(): Promise<BackendCheck>; invalidate(): void } {
  let cached: { at: number; key: string; check: BackendCheck } | undefined;
  let generation = 0;
  let roundKey: string | undefined;
  const round = sharedRound(probe);
  return {
    get() {
      const key = probeEnvKey();
      const ttl = cached?.check.available ? foundTtlMs : MISSING_PROBE_TTL_MS;
      if (cached && cached.key === key && now() - cached.at < ttl && !quarantinedChecks.has(cached.check)) {
        return Promise.resolve(cached.check);
      }
      // A round started under another env answers for that env: never join it, never cache it.
      if (roundKey !== undefined && roundKey !== key) {
        generation++;
        round.invalidate();
      }
      roundKey = key;
      const started = generation;
      return round.get().then((check) => {
        if (started === generation) cached = { at: now(), key, check };
        return check;
      });
    },
    invalidate() {
      generation++;
      cached = undefined;
      round.invalidate();
    },
  };
}

// gh's "available" means signed in: a logout or a revoked token shows within a minute.
const ghProbe = cachedProbe(probeGh, () => Date.now(), MISSING_PROBE_TTL_MS);
const cachedProbes = [
  ...[
    probeClaude, probeCodex, probeOpencode, probeCursor, probePi, probeJunie, probeAntigravity,
    probeCopilot, probeOmp, probeGemini, probeKimi, probeVibe,
  ].map((probe) => cachedProbe(probe)),
  ghProbe,
  cachedProbe(probeGit),
];

/** After `gh auth login` finishes in the cockpit: the next health tick re-reads `gh` alone. */
export function invalidateGithubProbe(): void {
  ghProbe.invalidate();
  environmentRound.invalidate();
}

const environmentRound = sharedRound(() => Promise.all(cachedProbes.map((probe) => probe.get())));

async function probeClaude(): Promise<BackendCheck> {
  if (process.env.CEZ_DRY_RUN === '1') {
    return { name: 'claude', available: true, version: 'mock (CEZ_DRY_RUN=1)' };
  }
  // Resolve the binary like every other claude call site (the runner, provider-auth,
  // open-in-app): `CEZ_CLAUDE_BIN`, PATH, then the installers' known locations. Probing a
  // bare `claude` reported "not installed" for a host whose only install is at a custom
  // path or in `~/.local/bin` off this process's PATH — which drops claude from the
  // composer and the installer's dependency step even though runs would have worked fine.
  const bin = resolveClaudeBin();
  const quarantined = quarantinedCheck('claude', bin);
  if (quarantined) return quarantined;
  try {
    const { stdout } = await exec(bin, ['--version'], { timeout: 10_000 });
    const version = stdout.trim();
    // A generic `claude` binary (a shell wrapper, an unrelated tool) can shadow
    // the real CLI on $PATH — reject anything that doesn't match the banner.
    if (!/^\d+\.\d+|^claude(\s+code)?\s+version\s+\d+\.\d+/i.test(version)) {
      return {
        name: 'claude',
        available: false,
        hint: `\`${bin}\` resolves but doesn't look like Claude Code (got: ${version.slice(0, 80)})`,
      };
    }
    return {
      name: 'claude',
      available: true,
      version,
      hint: 'if not authenticated, run `claude` once and log in',
    };
  } catch {
    return {
      name: 'claude',
      available: false,
      hint: `install Claude Code (${installHintCommand('claude')}) and log in`,
    };
  }
}

async function probeCodex(): Promise<BackendCheck> {
  if (process.env.CEZ_DRY_RUN === '1') {
    return { name: 'codex', available: true, version: 'mock (CEZ_DRY_RUN=1)' };
  }
  const bin = process.env.CEZ_CODEX_BIN ?? 'codex';
  const quarantined = quarantinedCheck('codex', bin);
  if (quarantined) return quarantined;
  try {
    const { stdout } = await exec(bin, ['--version'], { timeout: 10_000 });
    return {
      name: 'codex',
      available: true,
      version: stdout.trim(),
      hint: 'if not authenticated, run `codex` once and log in',
    };
  } catch {
    return {
      name: 'codex',
      available: false,
      hint: `optional: install the Codex CLI (${installHintCommand('codex')}) and log in to use the Codex runner`,
    };
  }
}

async function probeOpencode(): Promise<BackendCheck> {
  if (process.env.CEZ_DRY_RUN === '1') {
    return { name: 'opencode', available: true, version: 'mock (CEZ_DRY_RUN=1)' };
  }
  const bin = process.env.CEZ_OPENCODE_BIN ?? 'opencode';
  const quarantined = quarantinedCheck('opencode', bin);
  if (quarantined) return quarantined;
  try {
    const { stdout } = await exec(bin, ['--version'], { timeout: 10_000 });
    return {
      name: 'opencode',
      available: true,
      version: stdout.trim(),
      hint: 'if no provider is configured, run `opencode` once to set one up',
    };
  } catch {
    return {
      name: 'opencode',
      available: false,
      hint: `optional: install OpenCode (${installHintCommand('opencode')}) and configure a provider to use the OpenCode runner`,
    };
  }
}

async function probeCursor(): Promise<BackendCheck> {
  if (process.env.CEZ_DRY_RUN === '1') {
    return { name: 'cursor', available: true, version: 'mock (CEZ_DRY_RUN=1)' };
  }
  const bin = resolveCursorAgentBin();
  const quarantined = quarantinedCheck('cursor', bin);
  if (quarantined) return quarantined;
  try {
    const { stdout } = await exec(bin, ['--version'], { timeout: 10_000 });
    // Cursor absent, another `agent` on PATH (telemetry 8d304c50) — don't offer a runner that can't run.
    if (isForeignCursorAgent(bin, cliVersionFrom(stdout))) {
      return {
        name: 'cursor',
        available: false,
        hint: `\`${bin}\` resolves but doesn't look like the Cursor CLI (got: ${stdout.trim().slice(0, 80)}); install it (${installHintCommand('cursor')}) or set CEZ_CURSOR_AGENT_BIN`,
      };
    }
    return {
      name: 'cursor',
      available: true,
      version: stdout.trim() || 'installed',
      hint: 'if not authenticated, run `agent login` or set CURSOR_API_KEY',
    };
  } catch {
    return {
      name: 'cursor',
      available: false,
      hint: `optional: install the Cursor CLI (${installHintCommand('cursor')}) and run \`agent login\``,
    };
  }
}

async function probePi(): Promise<BackendCheck> {
  // Dry-run stands the runner up on the shared mock, so report it present.
  if (process.env.CEZ_DRY_RUN === '1') {
    return { name: 'pi', available: true, version: 'mock (CEZ_DRY_RUN=1)' };
  }
  const bin = process.env.CEZ_PI_BIN ?? 'pi';
  const quarantined = quarantinedCheck('pi', bin);
  if (quarantined) return quarantined;
  try {
    const { stdout } = await exec(bin, ['--version'], { timeout: 10_000 });
    return {
      name: 'pi',
      available: true,
      version: stdout.trim(),
      hint: 'if not authenticated, run `pi` once and log in',
    };
  } catch {
    // A missing `pi` CLI is never a boot failure — the runner just isn't
    // offered, exactly like an absent codex/opencode.
    return {
      name: 'pi',
      available: false,
      hint: `optional: install the pi CLI (${installHintCommand('pi')}) and log in to use the pi runner`,
    };
  }
}

async function probeJunie(): Promise<BackendCheck> {
  // Dry-run stands the runner up on the shared mock, so report it present.
  if (process.env.CEZ_DRY_RUN === '1') {
    return { name: 'junie', available: true, version: 'mock (CEZ_DRY_RUN=1)' };
  }
  const bin = process.env.CEZ_JUNIE_BIN ?? 'junie';
  const quarantined = quarantinedCheck('junie', bin);
  if (quarantined) return quarantined;
  try {
    const { stdout } = await exec(bin, ['--version'], { timeout: 10_000 });
    const version = stdout.trim();
    if (!/junie version[:\s]/i.test(version)) {
      return {
        name: 'junie',
        available: false,
        hint: `\`${bin}\` resolves but doesn't look like Junie (got: ${version.slice(0, 80)})`,
      };
    }
    return {
      name: 'junie',
      available: true,
      version,
      hint: 'if not authenticated, run `junie` once and log in',
    };
  } catch {
    return {
      name: 'junie',
      available: false,
      hint: `optional: install Junie (${installHintCommand('junie')}) and log in to use the Junie runner`,
    };
  }
}

async function probeAntigravity(): Promise<BackendCheck> {
  // Dry-run stands the runner up on the shared mock, so report it present.
  if (process.env.CEZ_DRY_RUN === '1') {
    return { name: 'antigravity', available: true, version: 'mock (CEZ_DRY_RUN=1)' };
  }
  const bin = resolveAntigravityBin();
  const quarantined = quarantinedCheck('antigravity', bin);
  if (quarantined) return quarantined;
  try {
    // `--version` needs no login and no network — the auth state is provider-auth.ts's job.
    const { stdout } = await exec(bin, ['--version'], { timeout: 10_000 });
    const version = stdout.trim();
    // agy prints a bare semver ("1.4.0"); anything else is another program that happens to be
    // called `agy` on PATH.
    if (version && !/^v?\d+\.\d+/.test(version)) {
      return {
        name: 'antigravity',
        available: false,
        hint: `\`${bin}\` resolves but doesn't look like the Antigravity CLI (got: ${version.slice(0, 80)})`,
      };
    }
    return {
      name: 'antigravity',
      available: true,
      version: version || 'installed',
      hint: 'if not authenticated, run `agy` once and sign in with your Google account',
    };
  } catch {
    return {
      name: 'antigravity',
      available: false,
      hint: `optional: install the Antigravity CLI (${installHintCommand('antigravity')}) and sign in with \`agy\` to use the Antigravity runner`,
    };
  }
}

async function probeCopilot(): Promise<BackendCheck> {
  // Dry-run stands the runner up on the shared mock, so report it present.
  if (process.env.CEZ_DRY_RUN === '1') {
    return { name: 'copilot', available: true, version: 'mock (CEZ_DRY_RUN=1)' };
  }
  const bin = process.env.CEZ_COPILOT_BIN ?? 'copilot';
  const quarantined = quarantinedCheck('copilot', bin);
  if (quarantined) return quarantined;
  try {
    // `--version` needs no login and no network — the auth state is the provider descriptor's
    // job (`provider-auth.ts`), never detection's (AGENT_PROTOCOL.md §9 step 3).
    const { stdout } = await exec(bin, ['--version'], { timeout: 10_000 });
    return {
      name: 'copilot',
      available: true,
      version: stdout.trim().split(/\r?\n/)[0] ?? '',
      hint: 'if not authenticated, run `copilot login` (COPILOT_GITHUB_TOKEN, GH_TOKEN or GITHUB_TOKEN also work)',
    };
  } catch {
    // A missing Copilot CLI is never a boot failure — the runner just isn't offered.
    return {
      name: 'copilot',
      available: false,
      hint: `optional: install GitHub Copilot CLI (\`${installHintCommand('copilot')}\`) and run \`copilot login\` to use the copilot runner`,
    };
  }
}

async function probeOmp(): Promise<BackendCheck> {
  // Dry-run stands the runner up on the bundled mock (`scripts/mock-omp-rpc.mjs`).
  if (process.env.CEZ_DRY_RUN === '1') {
    return { name: 'omp', available: true, version: 'mock (CEZ_DRY_RUN=1)' };
  }
  const bin = process.env.CEZ_OMP_BIN ?? 'omp';
  const quarantined = quarantinedCheck('omp', bin);
  if (quarantined) return quarantined;
  try {
    // `omp --version` answers `omp/18.4.2` (an oclif banner), so accept any
    // non-empty banner — same tolerance pi gets.
    const { stdout } = await exec(bin, ['--version'], { timeout: 10_000 });
    return {
      name: 'omp',
      available: true,
      version: stdout.trim(),
      hint: 'if not authenticated, run `omp` once and log in',
    };
  } catch {
    // A missing `omp` CLI is never a boot failure — the runner just isn't
    // offered, exactly like an absent pi/opencode.
    return {
      name: 'omp',
      available: false,
      hint: `optional: install OMP (${installHintCommand('omp')}) and log in to use the omp runner`,
    };
  }
}

async function probeGemini(): Promise<BackendCheck> {
  // Dry-run stands the runner up on the bundled ACP mock (`scripts/mock-gemini-acp.mjs`).
  if (process.env.CEZ_DRY_RUN === '1') {
    return { name: 'gemini', available: true, version: 'mock (CEZ_DRY_RUN=1)' };
  }
  const bin = process.env.CEZ_GEMINI_BIN ?? 'gemini';
  const quarantined = quarantinedCheck('gemini', bin);
  if (quarantined) return quarantined;
  try {
    const { stdout } = await exec(bin, ['--version'], { timeout: 10_000 });
    return {
      name: 'gemini',
      available: true,
      version: stdout.trim(),
      // Individuals need an API key: Google sign-in no longer works for Gemini CLI (spec U11).
      ...(geminiHasCredentials() ? {} : { hint: GEMINI_AUTH_HINT }),
    };
  } catch {
    return {
      name: 'gemini',
      available: false,
      hint: `optional: install Gemini CLI (${installHintCommand('gemini')}) to use the Gemini runner. ${GEMINI_AUTH_HINT}`,
    };
  }
}

async function probeVibe(): Promise<BackendCheck> {
  // Dry-run stands the runner up on the bundled ACP mock (`scripts/mock-vibe-acp.mjs`).
  if (process.env.CEZ_DRY_RUN === '1') {
    return { name: 'vibe', available: true, version: 'mock (CEZ_DRY_RUN=1)' };
  }
  const bin = process.env.CEZ_VIBE_BIN ?? 'vibe-acp';
  const quarantined = quarantinedCheck('vibe', bin);
  if (quarantined) return quarantined;
  try {
    const { stdout } = await execAsync(bin, ['--version'], { timeout: 10_000 });
    return {
      name: 'vibe',
      available: true,
      version: stdout.trim(),
      hint: 'if not signed in, run `vibe-acp --setup`',
    };
  } catch {
    return {
      name: 'vibe',
      available: false,
      hint: `optional: install Mistral Vibe (${installHintCommand('vibe')}) and run \`vibe-acp --setup\` to use the Vibe runner`,
    };
  }
}

async function probeKimi(): Promise<BackendCheck> {
  if (process.env.CEZ_DRY_RUN === '1') {
    return { name: 'kimi', available: true, version: 'mock (CEZ_DRY_RUN=1)' };
  }
  const bin = resolveKimiExecutable();
  const quarantined = quarantinedCheck('kimi', bin);
  if (quarantined) return quarantined;
  try {
    const { stdout } = await exec(bin, ['--version'], { timeout: 10_000 });
    return {
      name: 'kimi',
      available: true,
      version: stdout.trim(),
      hint: 'if not authenticated, run `kimi login`',
    };
  } catch {
    return {
      name: 'kimi',
      available: false,
      hint: `optional: install Kimi Code (${installHintCommand('kimi')}) and run \`kimi login\` to use the Kimi runner`,
    };
  }
}

async function probeGh(): Promise<BackendCheck> {
  try {
    const { stdout } = await exec('gh', ['auth', 'token'], { timeout: 10_000, env: ghEnv() });
    return { name: 'gh', available: stdout.trim().length > 0, version: 'authenticated' };
  } catch {
    return {
      name: 'gh',
      available: false,
      hint: 'install the GitHub CLI and run `gh auth login` (only needed for PR creation)',
    };
  }
}

async function probeGit(): Promise<BackendCheck> {
  try {
    const { stdout } = await exec('git', ['--version'], { timeout: 10_000 });
    return { name: 'git', available: true, version: stdout.trim() };
  } catch {
    return { name: 'git', available: false, hint: 'install git' };
  }
}

/** The host's GitHub token: logged-in `gh` first, `GITHUB_TOKEN` fallback. */
export async function readHostGithubToken(): Promise<string | null> {
  try {
    const { stdout } = await exec('gh', ['auth', 'token'], { timeout: 10_000, env: ghEnv() });
    const token = stdout.trim();
    if (token) return token;
  } catch {
    // fall through to the env var
  }
  return process.env.GITHUB_TOKEN?.trim() || null;
}
