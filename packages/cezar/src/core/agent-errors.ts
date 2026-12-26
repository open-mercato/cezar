/** A backend refusing to run on the installed CLI — "OpenCode 1.18.0 or newer is required to use
 *  the free tier". The cockpit mirrors this pattern (`packages/web/src/lib/agent-errors.ts`) to
 *  offer the agent's update command next to the error. */
const OUTDATED_BACKEND_RE = /\b\d+\.\d+(?:\.\d+)?\+? or (?:newer|later|higher|above) is required\b|\brequires? (?:version |v)?\d+\.\d+(?:\.\d+)? or (?:newer|later|higher)\b/i;

export function isOutdatedBackendError(message: string): boolean {
  return OUTDATED_BACKEND_RE.test(message);
}

/** Above this the text is not a vendor's error line, and parsing it would only cost time. */
const MAX_ENVELOPE_INPUT = 8_192;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/** `<type>: <message>` out of a parsed error envelope — Anthropic/OpenAI/Responses
 *  (`{ error: { type, message, code } }`, optionally `status`) and OpenCode (`{ name, data: { message } }`). */
function envelopeSummary(parsed: Record<string, unknown>, prefix: string): string | undefined {
  const inner = record(parsed.error);
  const data = record(parsed.data);
  // Only an error-shaped object: other JSON an error line quotes (a tool input) stays as it was.
  const bare = text(parsed.error);
  if (!inner && !bare && !(text(parsed.name) && text(data?.message))) return undefined;
  const message = text(inner?.message) ?? bare ?? text(data?.message);
  const kind = text(inner?.type) ?? text(inner?.code) ?? text(parsed.name);
  if (!message && !kind) return undefined;
  // The Responses envelope carries its status only inside the JSON (36b68a95); Claude's
  // `API Error: 400 [400]:` already said it.
  const status = typeof parsed.status === 'number' && !prefix.includes(String(parsed.status)) ? `${parsed.status} ` : '';
  const label = kind && kind !== 'error' ? kind : undefined;
  return `${status}${label && message ? `${label}: ${message}` : (message ?? label)}`;
}

/** A vendor error that embeds its JSON envelope — Codex forwards the Responses API's body as the
 *  turn error, Claude Code prints `API Error: 400 [400]: {…}` — rewritten as the error's own type
 *  and message, so the thread and telemetry show what the vendor said (spec 2026-10-24 item 9,
 *  generalizing #1576). Anything that is not such an envelope comes back unchanged. */
export function unwrapJsonErrorEnvelope(message: string): string {
  const start = message.indexOf('{');
  const end = message.lastIndexOf('}');
  if (start === -1 || end <= start || message.length > MAX_ENVELOPE_INPUT) return message;
  let parsed: Record<string, unknown> | undefined;
  try {
    parsed = record(JSON.parse(message.slice(start, end + 1)));
  } catch {
    return message;
  }
  const prefix = message.slice(0, start);
  const summary = parsed && envelopeSummary(parsed, prefix);
  return summary ? `${prefix}${summary}${message.slice(end + 1)}` : message;
}

/** OpenAI refusing a model for a ChatGPT-plan Codex login (1350055f). */
const CODEX_CHATGPT_MODEL_RE = /model is not supported when using Codex with a ChatGPT account/i;

/** The login cannot use the model it was given — the user's choice, not a crash (81bdc692). */
export function isCodexChatGptModelError(message: string): boolean {
  return CODEX_CHATGPT_MODEL_RE.test(message);
}

/** agy refusing a model its current catalog no longer lists (5e8a4cbb). */
const ANTIGRAVITY_MODEL_RE = /\binvalid model selection\b[^\n]*\bis not recognized as a known model or custom model\b/i;

export function isAntigravityModelError(message: string): boolean {
  return ANTIGRAVITY_MODEL_RE.test(message);
}

/** agy retires model ids, and cezar forwards a saved one as is: lead with what to change. */
export function explainAntigravityModelError(message: string, model: string | undefined): string {
  if (!ANTIGRAVITY_MODEL_RE.test(message)) return message;
  const sent = model?.trim();
  const fix = sent
    ? `Antigravity does not offer the model "${sent}" (agy retires models as new ones ship) — pick another model, or auto for your agy default: check the task, its workflow step, automation or manager, and the Antigravity default in Settings → Agents. \`agy models\` lists what your account has`
    : "Antigravity does not offer its own default model any more (cezar sent no model) — run `agy` and pick another with /model, or pick a model for this task. `agy models` lists what your account has";
  return `${fix}\n${message}`;
}

/** Limit phrasings a provider prints with no reset instant by design — nothing to parse (5432183c). */
const RESETLESS_LIMIT_RES = [
  /\bwould exceed your account(?:'|’)?s rate limit\b/i, // claude 429
  /\bcredentials for model\b[^\n]{0,80}\bcooling down\b/i, // claude behind a credential-pooling proxy
  /\bout of (?:usage )?credits\b[^\n]{0,40}\badd credits\b/i, // codex workspace; claude's wording
  /\bout of credits\b[^\n]{0,80}\brefill\b|\[usageLimitExceeded\]/i, // codex workspace, its structured code (5432183c)
] as const;

export function isResetlessLimitMessage(message: string): boolean {
  return RESETLESS_LIMIT_RES.some((re) => re.test(message));
}

/**
 * Codex's bare refusal names neither where the model came from nor the way out. Every model cezar
 * sends is one somebody picked — the task, a workflow step or the Settings → Agents default — so
 * the fix is the user's, and the message says which knobs to turn. Anything else is unchanged.
 */
export function explainCodexModelError(message: string, model: string | undefined): string {
  if (!CODEX_CHATGPT_MODEL_RE.test(message)) return message;
  const named = model ? `"${model}"` : 'the model this task names';
  return `${message} — ${named} needs an OpenAI API-key login: pick another model for the task (auto uses your Codex default), check the workflow step and the Codex default in Settings → Agents, or sign Codex in with an API key`;
}
