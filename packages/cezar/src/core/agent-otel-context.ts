/**
 * Task context on an agent's own OpenTelemetry exports (opt-in: `CEZ_AGENT_OTEL_CONTEXT=1`;
 * spec `.ai/specs/2026-12-08-agent-otel-task-context.md`).
 *
 * Claude Code, Codex and Copilot can export their usage over OTLP to a collector the user runs.
 * Every record says which model ran and what it cost, but not which cezar task it worked for:
 * only cezar knows that. These CLIs copy the standard `OTEL_RESOURCE_ATTRIBUTES` variable into
 * every record they export, and cezar's curated agent env (`agent-env.ts`) does not forward
 * `OTEL_*`. With the toggle on, cezar sets that one variable for each agent it starts, carrying
 * the run's own identifiers under the `cezar.*` namespace.
 *
 * Nothing leaves the machine because of this: an agent exports only when the user already
 * configured its OTel exporter, and to that user's destination. No credential, prompt or path is
 * added. Off by default because the labels name projects, repositories and issues, and a
 * collector the user set up for one purpose should not start receiving them unasked.
 */

import { isTruthy, readVar } from './agent-env.ts';

export const AGENT_OTEL_CONTEXT_FLAG = 'CEZ_AGENT_OTEL_CONTEXT';

/** Longest value cezar writes; resource attributes are labels, not documents. */
const MAX_VALUE = 200;
/** Longest encoded value: non-ASCII text can grow up to 9× once encoded, and the env stays small. */
const MAX_ENCODED = 400;

/**
 * Percent-encode only what would break the variable apart or is outside the spec's printable
 * set: `%` `,` `;` `=` `"` `\`, whitespace, control and non-ASCII. Not `encodeURIComponent`: the Rust SDK
 * Codex uses does not decode values (observed on Codex 0.171), so a blanket encoding turned
 * `cez/612-sync` into `cez%2F612-sync` at the collector. Ordinary values (`owner/name`, branch
 * names) now arrive verbatim, and only a value that had to be encoded needs decoding.
 */
function encodeValue(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    // A lone surrogate (a broken character in a branch or ref name) would make
    // `encodeURIComponent` throw; a label must never abort a launch.
    const piece = code >= 0xd800 && code <= 0xdfff ? '%EF%BF%BD'
      : /[%,;="\\\s]/.test(ch) || code < 0x20 || code > 0x7e ? encodeURIComponent(ch) : ch;
    if (out.length + piece.length > MAX_ENCODED) break;
    out += piece;
  }
  return out;
}

/**
 * The identifiers cezar already holds when it starts an agent. Absent ones are omitted. A task's
 * agent carries `taskId`; a manager's own agent (chat, watch and routine-job turns, connector
 * calls) has no task and carries `managerId` instead, so its spend is attributable too.
 */
export interface AgentTaskContext {
  taskId?: string;
  managerId?: string;
  goalId?: string;
  /** A manager routine job the turn runs for. */
  jobId?: string;
  /** The manager turn kind (`chat`, `watch`, `job`, …). */
  turn?: string;
  projectId?: string;
  /** `owner/name` of the GitHub repository the task works on, when cezar knows it. */
  repo?: string;
  issue?: number;
  pr?: number;
  workflow?: string;
  step?: string;
  branch?: string;
}

const KEYS: ReadonlyArray<[keyof AgentTaskContext, string]> = [
  ['taskId', 'cezar.task_id'],
  ['managerId', 'cezar.manager_id'],
  ['goalId', 'cezar.goal_id'],
  ['jobId', 'cezar.job_id'],
  ['turn', 'cezar.turn'],
  ['projectId', 'cezar.project'],
  ['repo', 'cezar.repo'],
  ['issue', 'cezar.issue'],
  ['pr', 'cezar.pr'],
  ['workflow', 'cezar.workflow'],
  ['step', 'cezar.step'],
  ['branch', 'cezar.branch'],
];

/**
 * `{ OTEL_RESOURCE_ATTRIBUTES }` for one agent launch, or `{}` when the toggle is off.
 *
 * Merged with a host value the operator set (`deployment.environment=…` survives), minus any
 * `cezar.*` entry in it, so a cezar started inside another cezar task never reports the outer
 * task. A value containing `,` or `=` is percent-encoded (`encodeValue`), so it cannot split into
 * extra attributes.
 *
 * `launchValue` is an `OTEL_RESOURCE_ATTRIBUTES` the launch already sets (an agent account's own
 * env): it is merged too, after the host value, and wins for a key both set.
 */
export function agentOtelContextEnv(
  ctx: AgentTaskContext,
  source: NodeJS.ProcessEnv = process.env,
  launchValue?: string,
): Record<string, string> {
  if (!isTruthy(readVar(source, AGENT_OTEL_CONTEXT_FLAG))) return {};
  const inherited = new Map<string, string>();
  for (const raw of [readVar(source, 'OTEL_RESOURCE_ATTRIBUTES') ?? '', launchValue ?? '']) {
    for (const pair of raw.split(',').map((entry) => entry.trim())) {
      // Drop empty, `cezar.*` and malformed (no `key=`) entries: one bad entry can void the variable.
      if (pair === '' || !/^[^=]+=/.test(pair) || pair.toLowerCase().startsWith('cezar.')) continue;
      const key = pair.split('=', 1)[0]!.trim();
      inherited.delete(key);
      inherited.set(key, pair);
    }
  }
  const host = [...inherited.values()];
  const ours: string[] = [];
  for (const [field, key] of KEYS) {
    const value = ctx[field];
    if (value === undefined || value === null) continue;
    if (typeof value === 'number' && !(Number.isSafeInteger(value) && value > 0)) continue;
    // By code point, so an emoji at the cut is never split in half.
    const text = Array.from(String(value).trim()).slice(0, MAX_VALUE).join('');
    if (text) ours.push(`${key}=${encodeValue(text)}`);
  }
  return { OTEL_RESOURCE_ATTRIBUTES: [...host, ...ours].join(',') };
}
