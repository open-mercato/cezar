/**
 * Mistral Vibe's ACP dialect — the per-runner mapper `AGENT_PROTOCOL.md` §9 step 4 asks for, over
 * the shared `acp-ui-mapper.ts`.
 *
 * Wire behavior verified against the real `vibe-acp` 3.2.4 (`vibe-acp --help`; initialize →
 * protocolVersion 1, `loadSession`, image prompts, `session/new` permission modes
 * ask/accept-edits/smart-approve/auto-approve, `session/prompt` → `agent_message_chunk` streams
 * and a final result carrying `usage {inputTokens, outputTokens, cachedReadTokens, totalTokens}`).
 */
import {
  createAcpUiState,
  mapAcpFrame,
  type AcpDialect,
  type AcpUiMapperState,
  type AcpUiMapping,
} from './acp-ui-mapper.ts';
import type { TokenUsage } from './ui-events.ts';

/**
 * What an individual needs to run Mistral Vibe today: the CLI installed and a Mistral account or
 * `MISTRAL_API_KEY` (`vibe-acp --setup` signs in or registers a key). Without one,
 * `session/new`/`session/prompt` fails with an auth error.
 */
export const VIBE_AUTH_HINT =
  'Mistral Vibe needs a Mistral account (run `vibe-acp --setup` to sign in) or a MISTRAL_API_KEY.';

/** The run-time line for a rejected credential. "authentication failed" is what
 *  `isRuntimeProviderAuthFailure` keys on, so the server raises `provider-auth-required`. */
export const VIBE_AUTH_FAILURE_MESSAGE = `Mistral Vibe authentication failed — ${VIBE_AUTH_HINT}`;

// "Sign in to Mistral to continue." is what 3.2.4 answers `session/new` with when signed out
// (-32000). A bare `401` or a mention of MISTRAL_API_KEY is too broad: a false match parks the run.
const AUTH_FAILURE_PATTERNS = [
  /sign in to mistral/i,
  /not (?:signed in|logged in|authenticated)/i,
  /authentication required/i,
  /invalid api key/i,
  /\b401\b.*unauthorized|unauthorized.*\b401\b/i,
] as const;

/** True for the Vibe auth failures cezar has seen on the wire or stderr. */
export function isVibeAuthFailure(text: string): boolean {
  return AUTH_FAILURE_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * The agent's own tool name. ACP carries a title and a kind on `tool_call` updates but no name,
 * and Vibe's `toolCallId` is opaque (`effect-<uuid>`, 3.2.4). The name comes from the update's
 * `_meta.tool_name` (what 3.2.4 actually sends — `bash`, with `_meta.effect_kind: 'shell'`), then
 * the update's own name-ish fields, then the `toolCallId` prefix, then the title.
 */
export function vibeToolName(update: Record<string, unknown>): string {
  const meta = isRecord(update._meta) ? update._meta : undefined;
  if (meta && typeof meta.tool_name === 'string' && meta.tool_name) return meta.tool_name;
  for (const key of ['name', 'tool', 'toolName']) {
    if (typeof update[key] === 'string' && update[key]) return update[key] as string;
  }
  const rawInput = isRecord(update.rawInput) ? update.rawInput : undefined;
  for (const key of ['name', 'tool', 'toolName']) {
    if (rawInput && typeof rawInput[key] === 'string' && rawInput[key]) return rawInput[key] as string;
  }
  const id = typeof update.toolCallId === 'string' ? update.toolCallId : '';
  const match = /^(.+?)__/.exec(id);
  if (match?.[1]) return match[1];
  if (typeof update.title === 'string' && update.title.trim()) {
    // A title like "bash: echo …" (3.2.4's execute titles) → the leading word names the tool.
    const title = update.title.trim();
    const first = title.split(/[\s:(]/, 1)[0];
    if (first && first.length <= 40) return first;
  }
  return typeof update.kind === 'string' ? update.kind : 'tool';
}

/** Per-turn counts from the `session/prompt` result's `usage` object (verified on 3.2.4). */
function vibeUsage(result: Record<string, unknown>): TokenUsage | undefined {
  const usage = isRecord(result.usage) ? result.usage : undefined;
  if (!usage) return undefined;
  const input = number(usage.inputTokens) ?? 0;
  const output = number(usage.outputTokens) ?? 0;
  const total = number(usage.totalTokens) ?? input + output;
  return total > 0 ? { input, output, total } : undefined;
}

export const vibeDialect: AcpDialect = {
  backend: 'vibe',
  toolNameOf: vibeToolName,
  usageFromPromptResult: vibeUsage,
  errorMessage: (error) => {
    const text = `${typeof error.message === 'string' ? error.message : ''} ${JSON.stringify(error.data ?? '')}`;
    return isVibeAuthFailure(text) ? VIBE_AUTH_FAILURE_MESSAGE : undefined;
  },
};

export type VibeUiMapperState = AcpUiMapperState;

export function createVibeUiState(): VibeUiMapperState {
  return createAcpUiState();
}

export function mapVibeFrame(frame: unknown, state: VibeUiMapperState): AcpUiMapping {
  return mapAcpFrame(frame, state, vibeDialect);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
