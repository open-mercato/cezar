import { existsSync, readFileSync } from 'node:fs';
import type { Manager, SortAccount, SortFailure, SortFallback } from '@open-mercato/cezar-contract';
import { loadConfig } from '../config.ts';
import { isRunnerId, type AgentEvent, type RunnerId } from '../core/agent-runner.ts';
import { supportsProfiles } from '../core/agent-profiles.ts';
import { mockProviderSignedOut } from '../core/provider-auth.ts';
import { createRunner, trialRealAiRunner } from '../core/runner-factory.ts';
import { isUsageExhaustion, isUsageLimitMessage, parseUsageLimit } from '../core/usage-limit.ts';
import { INTERNAL_CONSUMERS, trackOneShot } from '../usage-ledger/recorder.ts';
import { oneShotAccountRef } from '../usage-ledger/identity.ts';
import { DEFAULT_AGENT_ACCOUNT_ID, loadAgentAccounts, type AgentAccountStore } from '../workspace/agent-accounts.ts';
import { profilesForProvider, resolveProfileEnvForRoot } from '../workspace/agent-profiles.ts';
import type { AccountHolds } from '../workspace/semaphore.ts';
import { blockingUsageWindow, fiveHourUsedPercent } from '../workspace/usage-windows.ts';
import type { ManagerState } from './store.ts';
import { dryRunAnswerPath, type AskModel } from './migration-sort.ts';

/**
 * Account choice and model invocation for the first-visit migration sort:
 * - Picks from the user's configured manager accounts using the same Main → Backup rule tasks use,
 *   skipping accounts held for usage limits / credits or missing on disk.
 * - Uses the workspace / runner main model (never the cheap namer model) so goal quality is high.
 * - Records plain-words failures and limits so the UI can explain why and offer retry on another account.
 */

const SORT_TIMEOUT_MS = 180_000;

const RUNNER_NAMES: Record<string, string> = {
  claude: 'Claude',
  'claude-cli': 'Claude',
  codex: 'Codex',
  opencode: 'OpenCode',
  cursor: 'Cursor',
  pi: 'Pi',
  junie: 'Junie',
  copilot: 'Copilot',
  omp: 'Omp',
  antigravity: 'Antigravity',
  gemini: 'Gemini',
  kimi: 'Kimi',
  vibe: 'Vibe',
};

const runnerName = (runner: RunnerId) => RUNNER_NAMES[runner] ?? runner;

interface SortHoldRecord {
  reason: string;
  until?: number;
}

/** Process-local memory of accounts that failed a sort due to credits/limits/auth. */
const sortAccountHolds = new Map<string, SortHoldRecord>();

/** Test helper: clear remembered sort holds between tests. */
export function clearSortAccountHolds(): void {
  sortAccountHolds.clear();
}

export interface SortModelDeps {
  accountHolds?: () => AccountHolds | undefined;
  accountLoad?: () => ReadonlyMap<string, number>;
  managerState?: (id: string) => ManagerState | undefined;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
}

/** The workspace that sees the most: its settings are read first when ordering manager accounts. */
export function leadManager(managers: readonly Manager[]): Manager | undefined {
  const reach = (m: Manager) => (m.projects === 'all' ? Number.POSITIVE_INFINITY : m.projects.length);
  return [...managers].sort((a, b) => reach(b) - reach(a) || a.createdAt.localeCompare(b.createdAt))[0];
}

function orderedManagers(managers: readonly Manager[]): Manager[] {
  const reach = (m: Manager) => (m.projects === 'all' ? Number.POSITIVE_INFINITY : m.projects.length);
  return [...managers].sort((a, b) => reach(b) - reach(a) || a.createdAt.localeCompare(b.createdAt));
}

function formatReset(untilMs: number, now: number): string {
  const d = new Date(untilMs);
  const sameDay = new Date(now).toDateString() === d.toDateString();
  const fmt = sameDay
    ? new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })
    : new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return fmt.format(d);
}

/** Extract the single clearest plain-words error line from a CLI failure or text payload. */
export function cleanSortError(raw: string | undefined): string {
  if (!raw?.trim()) return 'The model returned an empty response.';
  if (/timed?\s*out|inactivity/i.test(raw)) {
    return 'Timed out waiting for the model to finish this batch.';
  }
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^warning:/i.test(line));
  const limitLine = lines.find((line) => isUsageLimitMessage(line) || isUsageExhaustion(line));
  const picked = limitLine ?? lines.find((line) => !/^at\s+\S/.test(line)) ?? lines[0] ?? raw.trim();
  const compact = picked.replace(/\s+/g, ' ').trim();
  return compact.length > 280 ? `${compact.slice(0, 279)}…` : compact;
}

function holdReasonText(reason: string | undefined, untilMs: number | undefined, now: number): string {
  if (reason === 'auth') return 'Not signed in';
  if (reason === 'billing') return untilMs && untilMs > now ? `Out of credits until ${formatReset(untilMs, now)}` : 'Out of credits';
  if (reason === 'cli') return 'Agent CLI not installed';
  if (untilMs && untilMs > now) return `Out of limits until ${formatReset(untilMs, now)}`;
  return 'Out of limits';
}

interface CandidateDraft {
  id: string;
  runner: RunnerId;
  agentProfile?: string;
  account: string;
  model?: string;
  role?: 'main' | 'backup';
  order: number;
}

export interface SortAccountResolution {
  accounts: SortAccount[];
  selectedAccountId?: string;
}

function profileLabelOf(store: AgentAccountStore | undefined, runner: RunnerId, account: string): string {
  if (account === DEFAULT_AGENT_ACCOUNT_ID) return 'Default';
  const stored = store?.accounts.find((a) => a.provider === runner && a.id === account);
  return stored?.label || account;
}

function canonicalAccount(
  store: AgentAccountStore | undefined,
  runner: RunnerId,
  agentProfile: string | undefined,
): string {
  if (!supportsProfiles(runner)) return DEFAULT_AGENT_ACCOUNT_ID;
  if (!agentProfile || agentProfile === DEFAULT_AGENT_ACCOUNT_ID) return DEFAULT_AGENT_ACCOUNT_ID;
  const known = store?.accounts.some((a) => a.provider === runner && a.id === agentProfile);
  return known ? agentProfile : agentProfile;
}

/**
 * List every account the sort may use, ordered Main → Backup → other configured accounts,
 * with live availability, plain-words unavailability reasons, and the preselected account id.
 */
export async function resolveSortAccounts(
  managers: readonly Manager[],
  configRoot: string | undefined,
  deps: SortModelDeps = {},
): Promise<SortAccountResolution> {
  const env = deps.env ?? process.env;
  const now = deps.now ? deps.now() : Date.now();
  const config = configRoot ? await loadConfig(configRoot).catch(() => undefined) : undefined;
  const defaultRunner: RunnerId = config?.defaultRunner && isRunnerId(config.defaultRunner) ? config.defaultRunner : 'claude';
  const accountStore = await loadAgentAccounts().catch(() => undefined);

  const byId = new Map<string, CandidateDraft>();
  let order = 0;
  const add = (runner: RunnerId, agentProfile: string | undefined, role: 'main' | 'backup' | undefined, model?: string) => {
    const account = canonicalAccount(accountStore, runner, agentProfile);
    const id = `${runner}:${account}`;
    const existing = byId.get(id);
    if (!existing) {
      byId.set(id, {
        id,
        runner,
        ...(supportsProfiles(runner) ? { agentProfile: account } : {}),
        account,
        ...(model ? { model } : {}),
        ...(role ? { role } : {}),
        order: order++,
      });
      return;
    }
    // Upgrade role when the same account appears as Main in one workspace and Backup in another.
    if (role === 'main' && existing.role !== 'main') existing.role = 'main';
    else if (role === 'backup' && existing.role === undefined) existing.role = 'backup';
    if (!existing.model && model) existing.model = model;
  };

  // 1. Manager settings: Main task accounts and primary manager agents first, then Backup rows.
  const sorted = orderedManagers(managers);
  for (const m of sorted) {
    const mRunner: RunnerId = m.runner && isRunnerId(m.runner) ? m.runner : defaultRunner;
    for (const ta of m.taskAgents ?? []) {
      if (!isRunnerId(ta.runner)) continue;
      if (ta.role !== 'backup') add(ta.runner, ta.agentProfile, 'main', ta.model ?? (ta.runner === mRunner ? m.model : undefined));
    }
    add(mRunner, m.agentProfile, 'main', m.model);
  }
  for (const m of sorted) {
    const mRunner: RunnerId = m.runner && isRunnerId(m.runner) ? m.runner : defaultRunner;
    for (const ta of m.taskAgents ?? []) {
      if (!isRunnerId(ta.runner)) continue;
      if (ta.role === 'backup') add(ta.runner, ta.agentProfile, 'backup', ta.model ?? (ta.runner === mRunner ? m.model : undefined));
    }
    for (const b of m.backups ?? []) {
      if (!isRunnerId(b.runner)) continue;
      add(b.runner, b.agentProfile, 'backup', b.model);
    }
  }

  // 2. Other configured accounts from agent-accounts.json + default account of the default runner.
  add(defaultRunner, DEFAULT_AGENT_ACCOUNT_ID, undefined);
  if (accountStore) {
    const providers = new Set<RunnerId>([defaultRunner]);
    for (const a of accountStore.accounts) {
      if (isRunnerId(a.provider)) providers.add(a.provider);
    }
    for (const provider of providers) {
      if (!supportsProfiles(provider)) continue;
      for (const p of profilesForProvider(accountStore, provider, env)) {
        add(provider, p.id, undefined);
      }
    }
  }

  // Gather holds from live semaphore, persisted manager chain states, usage-windows.json, and sort memory.
  const liveDeadlines = deps.accountHolds?.()?.deadlines;
  const chainHolds = new Map<string, { until?: number; reason?: string }>();
  for (const m of managers) {
    const holds = deps.managerState?.(m.id)?.chain?.holds;
    if (!holds) continue;
    for (const [rawKey, entry] of Object.entries(holds)) {
      const pipe = rawKey.indexOf('|');
      const colonKey = entry.accountKey ?? (pipe < 0 ? rawKey : `${rawKey.slice(0, pipe)}:${rawKey.slice(pipe + 1)}`);
      const untilMs = entry.until ? Date.parse(entry.until) : undefined;
      if (untilMs !== undefined && Number.isFinite(untilMs) && untilMs <= now) continue;
      const prev = chainHolds.get(colonKey);
      if (!prev || (untilMs ?? Infinity) > (prev.until ?? 0)) {
        chainHolds.set(colonKey, { ...(untilMs && Number.isFinite(untilMs) ? { until: untilMs } : {}), reason: entry.reason });
      }
    }
  }

  const trial = env.CEZ_TRIAL === '1' && env.CEZ_DRY_RUN === '1';
  const dry = env.CEZ_DRY_RUN === '1' && !trial;
  const loadMap = deps.accountLoad?.();

  const resolved: Array<SortAccount & { _order: number; _load: number; _usage?: number }> = [];
  for (const draft of byId.values()) {
    const model = draft.model ?? config?.defaultModels?.[draft.runner];
    const profileLabel = profileLabelOf(accountStore, draft.runner, draft.account);
    const label = `${runnerName(draft.runner)} · ${profileLabel}`;

    let unavailableReason: string | undefined;

    // Missing profile directory on disk (an account whose folder has not been created yet).
    if (supportsProfiles(draft.runner) && draft.account !== DEFAULT_AGENT_ACCOUNT_ID && accountStore) {
      const stored = accountStore.accounts.find((a) => a.provider === draft.runner && a.id === draft.account);
      if (stored) {
        const profile = profilesForProvider(accountStore, draft.runner, env).find((p) => p.id === draft.account);
        if (profile && !existsSync(profile.path)) {
          unavailableReason = 'Account folder is missing';
        }
      }
    }

    if (!unavailableReason && dry && mockProviderSignedOut(draft.runner, env)) {
      unavailableReason = 'Not signed in';
    }

    // Check remembered sort failure hold first (carries the exact plain-words error, e.g. monthly credits).
    const sortHold = sortAccountHolds.get(draft.id);
    if (!unavailableReason && sortHold && (sortHold.until === undefined || sortHold.until > now)) {
      unavailableReason = sortHold.reason;
    }

    // Check live queue/manager hold.
    const liveUntil = liveDeadlines?.get(draft.id);
    if (!unavailableReason && liveUntil !== undefined && liveUntil > now) {
      unavailableReason = holdReasonText('usage-limit', liveUntil, now);
    }

    // Check persisted manager chain hold (works even right after boot before any live turn).
    const persisted = chainHolds.get(draft.id);
    if (!unavailableReason && persisted) {
      unavailableReason = holdReasonText(persisted.reason, persisted.until, now);
    }

    // Check persisted usage-windows.json blocking window.
    if (!unavailableReason) {
      const blocked = blockingUsageWindow(draft.runner, draft.account, now);
      if (blocked) {
        unavailableReason = holdReasonText('usage-limit', blocked.resetsAt ?? undefined, now);
      }
    }

    const usage = fiveHourUsedPercent(draft.runner, draft.account, now);
    resolved.push({
      id: draft.id,
      runner: draft.runner,
      ...(draft.agentProfile ? { agentProfile: draft.agentProfile } : {}),
      label,
      ...(model ? { model } : {}),
      ...(draft.role ? { role: draft.role } : {}),
      available: !unavailableReason,
      ...(unavailableReason ? { unavailableReason } : {}),
      _order: draft.order,
      _load: loadMap?.get(draft.id) ?? 0,
      ...(usage !== undefined ? { _usage: usage } : {}),
    });
  }

  // Sort display order: Mains first, then Backups, then other configured accounts (preserving discovery order within each).
  const roleRank = (r?: 'main' | 'backup') => (r === 'main' ? 0 : r === 'backup' ? 1 : 2);
  resolved.sort((a, b) => roleRank(a.role) - roleRank(b.role) || a._order - b._order);

  // Preselection: open Main by load → 5h usage → order; else first open Backup; else first open other.
  const openMains = resolved
    .filter((a) => a.available && a.role === 'main')
    .sort((a, b) => a._load - b._load || (a._usage !== undefined && b._usage !== undefined ? a._usage - b._usage : 0) || a._order - b._order);
  const chosen =
    openMains[0] ??
    resolved.find((a) => a.available && a.role === 'backup') ??
    resolved.find((a) => a.available);

  const accounts: SortAccount[] = resolved.map(({ _order: _o, _load: _l, _usage: _u, ...account }) => account);
  return {
    accounts,
    ...(chosen ? { selectedAccountId: chosen.id } : {}),
  };
}

export async function sortAvailability(
  managers: readonly Manager[],
  configRoot: string | undefined,
  envOrDeps: NodeJS.ProcessEnv | SortModelDeps = process.env,
): Promise<{ available: boolean; reason?: SortFallback; selectedAccountId?: string; accounts: SortAccount[] }> {
  const deps: SortModelDeps = 'env' in envOrDeps || 'accountHolds' in envOrDeps || 'managerState' in envOrDeps || 'now' in envOrDeps
    ? (envOrDeps as SortModelDeps)
    : { env: envOrDeps as NodeJS.ProcessEnv };
  const env = deps.env ?? process.env;
  const { accounts, selectedAccountId } = await resolveSortAccounts(managers, configRoot, deps);
  const trial = env.CEZ_TRIAL === '1' && env.CEZ_DRY_RUN === '1';

  if (env.CEZ_DRY_RUN === '1' && !trial) {
    const anySignedIn = accounts.some((a) => a.available);
    if (!anySignedIn) return { available: false, reason: 'no-agent', accounts };
    if (!existsSync(dryRunAnswerPath())) return { available: false, reason: 'no-answer', ...(selectedAccountId ? { selectedAccountId } : {}), accounts };
    return { available: true, ...(selectedAccountId ? { selectedAccountId } : {}), accounts };
  }

  if (!selectedAccountId) {
    return { available: false, reason: 'no-agent', accounts };
  }
  return { available: true, selectedAccountId, accounts };
}

export interface SortModelSession {
  ask: AskModel;
  /** Account actually used (updated if automatic failover moved to a Backup). */
  usedAccount: () => SortAccount | undefined;
  /** Plain-words failure if a call failed. */
  failure: () => SortFailure | undefined;
  /** Sum of backend-reported cost across all sort batches. */
  costUsd: () => number;
}

/**
 * Create a sort session that invokes the workspace/runner main model (never the small namer model).
 * If `accountId` is omitted, uses the preselected Main/Backup account and automatically fails over
 * to the next available account when a live call hits a usage/credit limit.
 */
export async function createSortSession(
  managers: readonly Manager[],
  configRoot: string | undefined,
  options: SortModelDeps & { accountId?: string } = {},
): Promise<SortModelSession> {
  const env = options.env ?? process.env;
  const now = () => (options.now ? options.now() : Date.now());
  const { accounts, selectedAccountId } = await resolveSortAccounts(managers, configRoot, options);
  const explicit = Boolean(options.accountId);
  const initialId = options.accountId ?? selectedAccountId;
  const trial = env.CEZ_TRIAL === '1' && env.CEZ_DRY_RUN === '1';

  let currentAccount: SortAccount | undefined = accounts.find((a) => a.id === initialId) ?? accounts.find((a) => a.available);
  let lastFailure: SortFailure | undefined;
  let totalCostUsd = 0;
  const attempted = new Set<string>();

  const runOnce = async (account: SortAccount, system: string, user: string): Promise<{ text: string | null; error?: string; isLimit?: boolean }> => {
    const runner = (isRunnerId(account.runner) ? account.runner : 'claude') as RunnerId;
    const trialRunner = trialRealAiRunner(runner, env);
    if (env.CEZ_DRY_RUN === '1' && !trialRunner) {
      try {
        return { text: readFileSync(dryRunAnswerPath(), 'utf8') };
      } catch {
        return { text: null, error: 'No dry-run answer file is available.' };
      }
    }

    const resolved = supportsProfiles(runner)
      ? await resolveProfileEnvForRoot(undefined, runner, account.agentProfile, env)
      : undefined;
    const ledgerRef = await oneShotAccountRef(runner, resolved?.profile);
    const tracked = trackOneShot(runner, ledgerRef, INTERNAL_CONSUMERS.naming);

    let eventError: string | undefined;
    let streamedText = '';
    const onEvent = (event: AgentEvent) => {
      tracked.onEvent(event);
      if (event.type === 'cost' && Number.isFinite(event.usd)) totalCostUsd += event.usd;
      // Keep the real error (e.g. credit/limit message); never let a trailing "exited with code 1" overwrite it.
      if (event.type === 'error' && event.message && (!eventError || !/exited with code/i.test(event.message))) {
        eventError = event.message;
      }
      if (event.type === 'text' && event.text) streamedText += event.text;
    };

    let result: Awaited<ReturnType<ReturnType<typeof createRunner>['run']>> | undefined;
    try {
      result = await (trialRunner ?? createRunner(runner)).run(
        {
          systemPrompt: system,
          userPrompt: user,
          globalInstructions: 'format-bound',
          cwd: configRoot ?? process.cwd(),
          allowedTools: [],
          ...(account.model ? { model: account.model } : {}),
          timeoutMs: SORT_TIMEOUT_MS,
          env: { ...(resolved?.env ?? {}), CEZ_MOCK_ARGS_FILE: '' },
        },
        onEvent,
      );
    } catch (err) {
      const thrown = err instanceof Error ? err.message : String(err);
      const streamed = streamedText.trim();
      // Claude prints credit/limit messages as assistant text before exiting non-zero.
      const msg = eventError
        ?? (streamed && (/exited with code/i.test(thrown) || isUsageLimitMessage(streamed) || isUsageExhaustion(streamed)) ? streamed : thrown);
      const clean = cleanSortError(msg);
      const isTimeout = /timed?\s*out|inactivity/i.test(msg);
      return { text: null, error: clean, isLimit: !isTimeout && (isUsageLimitMessage(msg) || isUsageExhaustion(msg) || /auth|sign.?in|login|credit/i.test(msg)) };
    } finally {
      tracked.done(result);
    }

    const text = result?.text ?? '';
    if (eventError) {
      const clean = cleanSortError(eventError);
      return { text: null, error: clean, isLimit: isUsageLimitMessage(eventError) || isUsageExhaustion(eventError) };
    }
    // Some CLIs print credit/limit errors to stdout with exit 0 instead of throwing.
    if (!text || ((isUsageLimitMessage(text) || isUsageExhaustion(text)) && !text.includes('{'))) {
      const clean = cleanSortError(text || 'The model returned an empty answer.');
      return { text: null, error: clean, isLimit: isUsageLimitMessage(text) || isUsageExhaustion(text) };
    }
    return { text };
  };

  const ask: AskModel = async (system, user) => {
    if (!currentAccount) {
      const blocked = accounts.find((a) => !a.available && a.unavailableReason);
      lastFailure = {
        ...(blocked ? { accountId: blocked.id, accountLabel: blocked.label } : {}),
        reason: blocked?.unavailableReason
          ? `No working account is available (${blocked.label}: ${blocked.unavailableReason}).`
          : 'No signed-in agent account is available.',
      };
      return null;
    }

    // In dry-run (non-trial), single call straight to dryRunAnswerPath.
    if (env.CEZ_DRY_RUN === '1' && !trial) {
      const out = await runOnce(currentAccount, system, user);
      if (out.text !== null) return out.text;
      lastFailure = { accountId: currentAccount.id, accountLabel: currentAccount.label, reason: out.error ?? 'No dry-run answer.' };
      return null;
    }

    while (currentAccount) {
      attempted.add(currentAccount.id);
      const out = await runOnce(currentAccount, system, user);
      if (out.text !== null) return out.text;

      const reason = out.error ?? 'The model did not return a valid goal list.';
      if (out.isLimit) {
        const hit = parseUsageLimit(reason, now());
        sortAccountHolds.set(currentAccount.id, {
          reason,
          until: hit ? hit.resetAt.getTime() : now() + 60 * 60_000,
        });
      }

      lastFailure = {
        accountId: currentAccount.id,
        accountLabel: currentAccount.label,
        reason,
      };

      // If the user explicitly picked this account, report its error directly instead of silently switching.
      if (explicit || !out.isLimit) return null;

      // Auto-selected account hit a limit/auth block: fail over to the next available Main/Backup account.
      const next = accounts.find((a) => a.available && !attempted.has(a.id));
      if (!next) return null;
      currentAccount = next;
    }
    return null;
  };

  return {
    ask,
    usedAccount: () => currentAccount,
    failure: () => lastFailure,
    costUsd: () => Math.round(totalCostUsd * 10_000) / 10_000,
  };
}

/** Backwards-compatible wrapper used by older callers/tests. */
export function sortModel(managers: readonly Manager[], configRoot: string | undefined, env: NodeJS.ProcessEnv = process.env): AskModel {
  let sessionPromise: Promise<SortModelSession> | undefined;
  return async (system, user) => {
    sessionPromise ??= createSortSession(managers, configRoot, { env });
    return (await sessionPromise).ask(system, user);
  };
}
