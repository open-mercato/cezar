/**
 * Redact credentials before they are persisted to a run's NDJSON transcript
 * (#427). Tool-result output is written verbatim to disk and served back over
 * the API, so the moment an agent runs a command whose output contains a
 * secret (`printenv`, `cat ~/.aws/credentials`, …) that secret would land in
 * `.ai/cezar/` — violating the "No secrets in state files" invariant
 * (AGENTS.md / CODE_REVIEW.md).
 *
 * Two complementary strategies:
 *   1. Value-based — the concrete values of the host's own secret-named env
 *      vars (GITHUB_TOKEN, ANTHROPIC_API_KEY, AWS_SECRET_ACCESS_KEY, …). If
 *      any of them appears in event text, it is scrubbed.
 *   2. Pattern-based — well-known token shapes (gh*, sk-*, AKIA*, AIza*,
 *      xox*-*) so secrets that never lived in cezar's own env are still caught.
 *
 * Zero-config: redaction is on by default; `CEZ_REDACT_SECRETS=0` opts out.
 */

import { createHmac, randomBytes } from 'node:crypto';
import { toolDisplay } from './tool-display.ts';
import type { AgentRunResult } from './agent-runner.ts';

export const REDACTED = '[REDACTED]';

/**
 * Names that look like a credential — the single source of truth for "is this
 * var a secret?", shared with `agent-env.ts` (#427 review). The two used to
 * carry near-identical but subtly different lists, so a var could be stripped
 * from the child env yet never collected for redaction (or vice versa). One
 * constant, one answer: what we refuse to forward is exactly what we scrub.
 */
export const SECRET_NAME_RE =
  /(^CEZ_TRACKER_CAPABILITY$|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|_KEY$|_KEY_|APIKEY|API_KEY|PRIVATE_KEY|ACCESS_KEY|_AUTH$|_AUTH_|SESSION|COOKIE|PASSPHRASE)/i;

/** Names matched above whose value is NOT a secret (a socket path, a pid, a
 *  desktop-session id) — collecting them would scrub ordinary paths from the
 *  transcript for no benefit. */
const SECRET_VALUE_NAME_ALLOW: ReadonlySet<string> = new Set([
  'SSH_AUTH_SOCK',
  'SSH_AGENT_PID',
  'SESSION_MANAGER',
  'SESSIONNAME',
  'XDG_SESSION_ID',
  'XDG_SESSION_TYPE',
  'XDG_SESSION_CLASS',
  'XDG_SESSION_DESKTOP',
]);

/** `GIT_CONFIG_KEY_<n>` holds a git config key name (`_KEY_` matches it); its `GIT_CONFIG_VALUE_<n>`
 *  partner is unaffected. Dropping one of the pair makes every git command fail to parse its config. */
const GIT_CONFIG_KEY_RE = /^GIT_CONFIG_KEY_\d+$/i;

/** A var whose value is a credential: its name looks like one and is not a known non-secret. */
export function isCredentialName(name: string): boolean {
  return SECRET_NAME_RE.test(name) && !SECRET_VALUE_NAME_ALLOW.has(name.toUpperCase()) && !GIT_CONFIG_KEY_RE.test(name);
}

/**
 * Below this length a "secret" value is too common a word to redact safely.
 * Verified over-redaction at the old floor of 8 (#427 review): a dev box with
 * `POSTGRES_PASSWORD=postgres` turned `apt install postgresql-16` into
 * `apt install [REDACTED]ql-16` in the transcript. Real credentials (API keys,
 * PATs, AWS secrets) are 20+ chars, so 12 keeps the catch rate while putting
 * short dictionary words — the whole source of false positives — out of reach.
 * Pattern-based redaction below is unaffected: it matches token *shapes*, not
 * env values, and still catches short-but-real tokens.
 */
export const MIN_SECRET_LEN = 12;

/** Well-known credential shapes, independent of the host env. */
const TOKEN_PATTERNS: readonly RegExp[] = [
  /whsec_[A-Za-z0-9+/=]{32,}/g, // outbound webhook signing keys
  /gh[pousr]_[A-Za-z0-9]{20,}/g, // GitHub PAT / OAuth / server / user / refresh
  /github_pat_[A-Za-z0-9_]{20,}/g, // GitHub fine-grained PAT
  // A key never follows a letter or digit; `task-scheduling-…` ends in "sk-" and is a word.
  /(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9-_]{20,}/g, // Anthropic
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9-_]{20,}/g, // OpenAI & compatible
  /AKIA[0-9A-Z]{16}/g, // AWS access key id
  /ASIA[0-9A-Z]{16}/g, // AWS temporary access key id
  /AIza[0-9A-Za-z_-]{35}/g, // Google API key
  /ya29\.[0-9A-Za-z_-]+/g, // Google OAuth access token
  /(?:xoxe\.(?:xapp|xoxb)|xapp|xox[baprse])-+[0-9A-Za-z-]{10,}/g, // Slack access and refresh tokens
  /glpat-[0-9A-Za-z_-]{20,}/g, // GitLab PAT
];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Collect the concrete secret values present in `env` (deduped, longest
 *  first so a value that contains another is replaced whole). */
export function collectSecretValues(env: NodeJS.ProcessEnv = process.env): string[] {
  const values = new Set<string>();
  for (const [name, value] of Object.entries(env)) {
    if (!value || value.length < MIN_SECRET_LEN) continue;
    if (isCredentialName(name)) values.add(value);
  }
  return [...values].sort((a, b) => b.length - a.length);
}

/** Locate merged secret matches. A stream can carry a masked prefix across its buffer boundary. */
type Span = { start: number; end: number };

export function* secretRedactionSpans(
  text: string,
  secretValues: readonly string[],
  coveredPrefix = 0,
  decoded?: { text: string; offsets: readonly number[] },
  includePatterns = true,
): Generator<Span> {
  // Match against the original text: sequential replacement loses containing
  // and crossing matches, and can even rewrite our own replacement marker.
  // Explicit values may be shorter than the environment collection floor.
  // One furthest endpoint per start, allocated only if anything matches.
  // State is O(text.length), not O(occurrences): repetitive text can contain
  // millions of overlapping matches whose union is just one span.
  let ends: Uint32Array | undefined;
  const cover = (start: number, stop: number): void => {
    ends ??= new Uint32Array(text.length);
    ends[start] = Math.max(ends[start]!, stop);
  };
  if (coveredPrefix > 0) cover(0, coveredPrefix);
  for (const value of new Set(secretValues.filter(value => value.length > 0))) {
    for (let start = text.indexOf(value); start !== -1; start = text.indexOf(value, start + 1)) {
      cover(start, start + value.length);
    }
  }
  // Patterns must also see the original text. Replacing a known prefix or
  // interior first can destroy the token shape and expose the remaining key.
  for (const re of includePatterns ? TOKEN_PATTERNS : []) {
    re.lastIndex = 0;
    for (let match = re.exec(text); match !== null; match = re.exec(text)) {
      cover(match.index, match.index + match[0].length);
    }
  }
  if (decoded) {
    for (const { start, end } of secretRedactionSpans(decoded.text, secretValues, 0, undefined, includePatterns)) {
      cover(decoded.offsets[start]!, decoded.offsets[end]!);
    }
  }
  if (!ends) return;
  for (let start = 0; start < ends.length; start++) {
    let stop = ends[start]!;
    if (stop === 0) continue;
    // Strict overlap: touching matches retain separate replacement markers.
    for (let next = start + 1; next < stop; next++) {
      stop = Math.max(stop, ends[next]!);
    }
    yield { start, end: stop };
    start = stop - 1;
  }
}

/** Replace every known secret value / token shape in `text` with `[REDACTED]`. */
export function redactSecrets(text: string, secretValues: readonly string[]): string {
  return replaceSpans(text, secretRedactionSpans(text, secretValues));
}

function replaceSpans(text: string, spans: Iterable<Span>): string {
  let out = '', copied = 0;
  for (const { start, end } of spans) {
    out += text.slice(copied, start) + REDACTED;
    copied = end;
  }
  return copied ? out + text.slice(copied) : text;
}

/** Decode one layer of JSON escapes while retaining source offsets for replacement. */
function decodeJsonEscapes(text: string): { text: string; offsets: number[] } | undefined {
  if (!text.includes('\\')) return;
  let decoded = '', consumed = 0;
  const offsets: number[] = [];
  for (const match of text.matchAll(/\\(?:["\\/bfnrt]|u[0-9A-Fa-f]{4})/g)) {
    const start = match.index;
    decoded += text.slice(consumed, start) + (JSON.parse(`"${match[0]}"`) as string);
    for (; consumed < start; consumed++) offsets.push(consumed);
    offsets.push(start);
    consumed += match[0].length;
  }
  if (!offsets.length) return;
  decoded += text.slice(consumed);
  for (; consumed <= text.length; consumed++) offsets.push(consumed);
  return { text: decoded, offsets };
}

export function secretPrefixLength(text: string, values: readonly string[]): number {
  let keep = 0;
  for (const value of values) {
    for (let length = Math.min(value.length - 1, text.length); length > keep; length--) {
      if (text.endsWith(value.slice(0, length))) { keep = length; break; }
    }
  }
  return keep;
}

const referenceSalt = randomBytes(32);

type RedactText = (text: string) => string;
type FieldRule = FieldRules | 'literal' | 'opaque' | 'reference';
type FieldRules = { readonly [name: string]: FieldRule };

/** A run's managed credentials and its credential-aware publication operations.
 * Register keys before any producer emits or persists data. The context stays in memory.
 */
export class CredentialPublication {
  #ambient: readonly string[];
  #managed: readonly string[] = [];
  #values: readonly string[];
  #registeredAmbient = false;
  /** cezar's own per-run values (the run token): redacted, but no credential a session must guard. */
  #internal: readonly string[] = [];
  #ambientEnabled: (() => boolean) | undefined;

  constructor(hostValues: readonly string[] = [], ambientEnabled?: () => boolean) {
    this.#ambient = [...new Set(hostValues.filter(Boolean))];
    this.#values = this.#ambient;
    this.#ambientEnabled = ambientEnabled;
  }

  get hasManagedCredentials(): boolean {
    return this.#managed.length > 0;
  }

  get hasRegisteredCredentials(): boolean {
    return this.hasManagedCredentials || (this.#registeredAmbient && this.#ambientEnabled?.() !== false);
  }

  private get values(): readonly string[] {
    const values = this.#ambientEnabled?.() === false ? this.#managed : this.#values;
    return this.#internal.length ? [...new Set([...values, ...this.#internal])] : values;
  }

  /** Redact these values without counting them as registered credentials (`hasRegisteredCredentials`). */
  registerInternal(values: readonly string[]): void {
    const added = values.filter(Boolean);
    if (added.length) this.#internal = [...new Set([...this.#internal, ...added])];
  }

  register(values: readonly string[]): void {
    const added = values.filter(Boolean);
    if (!added.length) return;
    this.#managed = [...new Set([...this.#managed, ...added])];
    this.#values = [...new Set([...this.#ambient, ...this.#managed])];
  }

  registerAmbient(values: readonly string[]): void {
    const added = values.filter(Boolean);
    if (!added.length) return;
    this.#registeredAmbient = true;
    this.#ambient = [...new Set([...this.#ambient, ...added])];
    this.#values = [...new Set([...this.#ambient, ...this.#managed])];
  }

  /** Check an opaque control value without treating JSON syntax as display formatting. */
  containsCredential(text: string): boolean {
    const values = this.values;
    const includePatterns = this.#ambientEnabled?.() !== false;
    for (let candidate: string | undefined = text; candidate !== undefined; candidate = decodeJsonEscapes(candidate)?.text) {
      if (!secretRedactionSpans(candidate, values, 0, undefined, includePatterns).next().done) return true;
    }
    return false;
  }

  *spans(text: string, coveredPrefix = 0): Generator<Span> {
    const decoded = decodeJsonEscapes(text);
    for (const span of secretRedactionSpans(text, this.values, coveredPrefix, decoded, this.#ambientEnabled?.() !== false)) {
      // Producers and sinks can share the context. Leave an existing mask
      // intact when a short credential is a substring of its spelling.
      if ((coveredPrefix && span.start === 0) || !withinMask(text, span)) yield span;
    }
  }

  pendingPrefixLength(text: string): number {
    const values = this.values;
    const literal = secretPrefixLength(text, values);
    if (!values.length || !text.includes('\\')) return literal;
    const decoded = decodeJsonEscapes(text);
    const partial = /\\(?:u[0-9A-Fa-f]{0,3})?$/.exec(text);
    const start = partial && (decoded ? decoded.offsets.indexOf(partial.index) : partial.index);
    const end = start !== null && start >= 0 ? start : (decoded?.text ?? text).length;
    const prefix = (decoded?.text ?? text).slice(0, end);
    let extended = 0;
    if (partial && start === end) {
      // An escape can start a credential or finish any pending suffix.
      const hex = partial[0].slice(2).toLowerCase();
      for (const value of values) {
        for (let length = Math.min(prefix.length, value.length - 1); length >= extended; length--) {
          if (prefix.endsWith(value.slice(0, length)) &&
              value.charCodeAt(length).toString(16).padStart(4, '0').startsWith(hex)) {
            extended = length + 1;
            break;
          }
        }
      }
    }
    const length = Math.max(secretPrefixLength(prefix, values), extended && extended - 1);
    const offset = end - length;
    if (!length && !extended) return literal;
    return Math.max(literal, text.length - (decoded?.offsets[offset] ?? offset));
  }

  redactText(text: string): string {
    if (this.values.includes(text)) return REDACTED;
    if (/^\s*[\[{"]/.test(text)) {
      try {
        JSON.parse(text);
        // Keep the surrounding JSON valid even when a very short credential
        // matches JSON punctuation. A string token can itself contain JSON.
        return text.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|true|false|null/gi, (token) => {
          if (!token.startsWith('"')) return this.redactPlainText(token) === token ? token : JSON.stringify(REDACTED);
          const value = JSON.parse(token) as string;
          const safe = this.redactText(value);
          return safe === value ? token : JSON.stringify(safe);
        });
      } catch {
        // Malformed diagnostics can still contain complete JSON escapes.
      }
    }
    return this.redactPlainText(text);
  }

  private redactPlainText(text: string): string {
    return replaceSpans(text, this.spans(text));
  }

  redactValue<T>(value: T): T {
    return redactValue(value, (text) => this.redactText(text), 'opaque') as T;
  }

  redactEvent<T extends { type: string }>(event: T): T {
    return redactEvent(event, (text) => this.redactText(text), (id) => this.publicReference(id));
  }

  redactResult(result: AgentRunResult): AgentRunResult {
    return redactValue(result, (text) => this.redactText(text), {
      sessionId: 'reference', toolCalls: { id: 'reference', input: 'opaque' },
    }, (id) => this.publicReference(id)) as AgentRunResult;
  }

  /** Sanitize a presentation-only copy before the title formatter caps it. */
  displayTool(name: string, input?: unknown): ReturnType<typeof toolDisplay> {
    const record = input && typeof input === 'object' && 'command' in input ? input : undefined;
    if (Array.isArray(record?.command)) {
      input = { ...record, command: record.command.filter((part): part is string => typeof part === 'string').join(' ') };
    }
    const safeInput = redactValue(input, (text) => this.redactText(text));
    const safeName = this.redactText(name);
    const display = toolDisplay(name, safeInput);
    if (display.toolKind !== 'other' || safeName === name) return display;
    return { ...display, title: toolDisplay(safeName, safeInput).title };
  }

  /** Keep opaque references stable without exposing a matched value or collapsing two IDs. */
  publicReference(id: string): string {
    const values = this.values;
    if (!values.includes(id) && this.redactText(id) === id) return id;
    const digest = createHmac('sha256', referenceSalt).update(id, 'utf16le').digest('hex').slice(0, 40);
    const ref = `ref_${digest}`;
    if (this.redactText(ref) === ref) return ref;
    // A one-character key can appear in the prefix or even the digest.
    // These symbols cannot start a known key or token-shaped secret.
    const rejected = new Set(values.map((value) => value[0]));
    const alphabet = Array.from({ length: 16 }, (_, index) => String.fromCharCode(0x3400 + index));
    let code = 0x3410;
    for (let index = 0; index < alphabet.length; index++) {
      while (rejected.has(alphabet[index]!)) alphabet[index] = String.fromCharCode(code++);
    }
    return [...digest].map((digit) => alphabet[Number.parseInt(digit, 16)]).join('');
  }
}

function withinMask(text: string, { start, end }: Span): boolean {
  if (end - start > REDACTED.length) return false;
  const from = Math.max(0, end - REDACTED.length);
  const marker = text.slice(from, start + REDACTED.length).indexOf(REDACTED);
  return marker >= 0 && from + marker <= start;
}

/** Deep-copy `value`, redacting string leaves and object property names. */
export function redactDeep<T>(value: T, secretValues: readonly string[]): T {
  return redactValue(value, (text) => redactSecrets(text, secretValues), 'opaque') as T;
}

function redactValue(
  value: unknown,
  text: RedactText,
  rule?: FieldRule,
  reference: RedactText = text,
): unknown {
  if (rule === 'literal') return value;
  if (typeof value === 'string') return rule === 'reference' ? reference(value) : text(value);
  if (Array.isArray(value)) {
    return value.map((entry) => redactValue(entry, text, rule, reference));
  }
  if (value && typeof value === 'object') {
    const out = new Map<string, unknown>();
    for (const [key, entry] of Object.entries(value)) {
      const name = rule === 'opaque' ? text(key) : key;
      // Give original names priority, then keep the first redacted name on collision.
      if (name !== key && (Object.hasOwn(value, name) || out.has(name))) continue;
      const child = rule === 'opaque' ? rule : typeof rule === 'object' && Object.hasOwn(rule, key) ? rule[key] : undefined;
      out.set(name, redactValue(entry, text, child, reference));
    }
    // fromEntries creates own data properties, including for __proto__.
    return Object.fromEntries(out);
  }
  return value;
}

// Protocol envelopes have fixed field names. These paths additionally identify
// protocol literals, correlation IDs and opaque inputs whose names come from the agent.
const itemRules = { item: {
  kind: 'literal', role: 'literal', phase: 'literal', toolKind: 'literal', status: 'literal',
  id: 'reference', parentItemId: 'reference', input: 'opaque',
} } as const;
const eventRules: Readonly<Record<string, FieldRules>> = {
  'tool-call': { id: 'reference', input: 'opaque' },
  'tool-result': { toolCallId: 'reference' },
  'turn-end': { reason: 'literal' },
  session: { sessionId: 'reference' },
  'session.started': { sessionId: 'reference', backend: 'literal' },
  'session.ended': { reason: 'literal' },
  'turn.started': { turnId: 'reference' },
  'turn.completed': { turnId: 'reference', stopReason: 'literal' },
  'item.started': itemRules,
  'item.updated': itemRules,
  'item.completed': itemRules,
  'item.delta': { itemId: 'reference', field: 'literal' },
  image: { itemId: 'reference' },
  'plan.updated': { entries: { status: 'literal', priority: 'literal' } },
  'permission.requested': { requestId: 'reference', itemId: 'reference', options: { id: 'reference', kind: 'literal' } },
  'permission.resolved': { requestId: 'reference', optionId: 'reference' },
  'ask.requested': { requestId: 'reference', source: 'literal', questions: { id: 'reference' } },
  'ask.closed': { requestId: 'reference', replacedBy: 'reference', reason: 'literal' },
  'step-start': { kind: 'literal' },
  'step-end': { status: 'literal' },
  'account-reconnected': { provider: 'literal' },
  'provider-auth-required': { provider: 'literal' },
  lifecycle: { tone: 'literal' },
  note: { tone: 'literal' },
};

export function redactAgentEvent<T extends { type: string }>(event: T, secretValues: readonly string[]): T {
  return redactEvent(event, (text) => redactSecrets(text, secretValues));
}

function redactEvent<T extends { type: string }>(event: T, text: RedactText, reference?: RedactText): T {
  const fields = Object.hasOwn(eventRules, event.type) ? eventRules[event.type] : undefined;
  const installSkills = event.type === 'note' && 'action' in event && event.action === 'install-skills';
  return redactValue(event, text, {
    type: 'literal', ts: 'literal', stepId: 'literal', ...fields, ...(installSkills ? { action: 'literal' } : {}),
  }, reference) as T;
}
