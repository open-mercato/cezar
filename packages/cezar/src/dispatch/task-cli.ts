/**
 * `cez task …` — the CLI a running agent uses to dispatch other tasks and to report
 * (spec `.ai/specs/2026-09-10-dispatch.md`).
 *
 * It is a thin HTTP client over the dispatch family, addressed by three variables the engine puts
 * in every agent's environment while dispatch is on (the default; `CEZ_DISPATCH=0` turns it off): `CEZ_API_URL` (the cockpit), `CEZ_PROJECT_ID`
 * (which project the run belongs to) and `CEZ_TASK_ID` (the run itself). A human at a shell can
 * set the same three and use it too. No server, no dispatch: the command says so (`cockpit-address.ts`,
 * worded for whoever is asking) and exits 2.
 */
import { parseArgs } from 'node:util';
import { missingCockpitMessage } from '../cockpit-address.ts';
import { TASK_NOTIFY_KINDS, TASK_TAG_ID_RE } from '@open-mercato/cezar-contract';
import { RUNNER_IDS } from '../core/agent-runner.ts';
import { withLocalApiToken } from '../server/local-api-token.ts';

export interface TaskCliEnv {
  CEZ_API_URL?: string;
  CEZ_PROJECT_ID?: string;
  CEZ_TASK_ID?: string;
}

export interface TaskCliIo {
  fetch: typeof fetch;
  log: (line: string) => void;
  error: (line: string) => void;
}

const USAGE = `cez task — dispatch cezar tasks from inside a task (on by default; CEZ_DISPATCH=0 on the cockpit turns it off)

  cez task create "<objective>" [--title "…"] [--kind implement|review] [--review-of <branch|run>] [--verify]
                  [--scope "…"] [--budget <usd>] [--success "…"] [--evidence "…"] [--tools A,B]
                  [--runner ${RUNNER_IDS.join('|')}] [--model <model>] [--account <profile>] [--retry-limit <0-3>]
                  [--tag <name|id>]…
                                      --verify marks a check or QA task that reports its findings
  cez task report --status done|partial|failed|blocked --result "…" [--evidence "…"]…
                  [--verdict approve|changes|reject] [--suggestions "…"]… [--confidence <0-1>]
                  [--side-effect "…"]… [--error "…"]… [--next "…"]
  cez task notify --kind ${TASK_NOTIFY_KINDS.join('|')} [--pr <n>] [--head <sha>] [--note "…"]
                                      wake the manager following this task now; the task keeps running
  cez task tag [<run id>] [--add <name|id>]… [--remove <name|id>]…
                                      edit a task's tags (default: this task); prints the result
  cez task list                       the tree this task belongs to, with status and cost
  cez task tree <run id>              the tree rooted at (or containing) another run`;

function base(env: TaskCliEnv): { url: string; scope: string } | null {
  const url = env.CEZ_API_URL?.replace(/\/+$/, '');
  if (!url) return null;
  const scope = env.CEZ_PROJECT_ID ? `${url}/api/v1/p/${encodeURIComponent(env.CEZ_PROJECT_ID)}` : `${url}/api/v1`;
  return { url, scope };
}

async function readError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === 'string') return body.error;
  } catch {
    // not JSON
  }
  return `${response.status} ${response.statusText}`;
}

/** A tag id when it looks like one, else a name to reuse-or-create (spec 2026-11-23-task-tags § 6). */
function tagRef(value: string): { id: string } | { name: string } {
  const trimmed = value.trim();
  return TASK_TAG_ID_RE.test(trimmed) ? { id: trimmed } : { name: trimmed };
}

function number(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`--${name} must be a number`);
  return parsed;
}

/** `cez task items` / `item link` after the goal checklist was removed (spec 2026-12-17-goal-checklist-removal). */
export const TASK_ITEMS_REMOVED = "removed: goal checklists are gone; a goal's branches are its list, so there is no item to link";

export async function runTaskCommand(
  args: string[],
  env: TaskCliEnv = process.env,
  io: TaskCliIo = { fetch, log: console.log, error: console.error },
): Promise<number> {
  io = { ...io, fetch: withLocalApiToken(io.fetch) };
  const [command, ...rest] = args;
  if (!command || command === 'help' || command === '--help') {
    io.log(USAGE);
    return command ? 0 : 2;
  }
  const api = base(env);
  if (!api) {
    io.error(missingCockpitMessage({
      command: 'cez task',
      example: 'cez task tree <run id>',
      insideTask: 'this command only works inside a task run by a cockpit with dispatch on (it is on by default; CEZ_DISPATCH=0 turns it off). Do not substitute sub-agents or do the delegated work yourself: stop and report that dispatch is unavailable.',
    }, env));
    return 2;
  }

  if (rest.includes('--help') || rest.includes('-h')) {
    io.log(USAGE);
    return 0;
  }

  try {
    switch (command) {
      case 'create': {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: {
            title: { type: 'string' },
            kind: { type: 'string' },
            verify: { type: 'boolean' },
            'review-of': { type: 'string', multiple: true },
            scope: { type: 'string' },
            budget: { type: 'string' },
            success: { type: 'string' },
            evidence: { type: 'string' },
            tools: { type: 'string' },
            runner: { type: 'string' },
            model: { type: 'string' },
            account: { type: 'string' },
            'retry-limit': { type: 'string' },
            tag: { type: 'string', multiple: true },
            'goal-item': { type: 'string' },
            item: { type: 'string' },
          },
        });
        const objective = positionals.join(' ').trim();
        if (!objective) throw new Error('an objective is required: cez task create "<objective>"');
        if (!env.CEZ_TASK_ID) throw new Error('CEZ_TASK_ID is not set — only a running task can dispatch');
        // Accepted and ignored for one release, so an older prompt in flight still dispatches.
        if (values['goal-item'] !== undefined || values.item !== undefined) {
          io.error('cez task: --goal-item is ignored: goal checklists were removed, the child shows as a branch of its lead');
        }
        const body = {
          objective,
          ...(values.title ? { title: values.title } : {}),
          ...(values.kind ? { kind: values.kind } : {}),
          ...(values.verify ? { verification: true as const } : {}),
          ...(values['review-of']?.length ? { review_of: values['review-of'] } : {}),
          ...(values.scope ? { scope: values.scope } : {}),
          ...(values.budget !== undefined ? { max_cost: number(values.budget, 'budget') } : {}),
          ...(values.success ? { success_criteria: values.success } : {}),
          ...(values.evidence ? { required_evidence: values.evidence } : {}),
          ...(values.tools ? { allowed_tools: values.tools.split(',').map((tool) => tool.trim()).filter(Boolean) } : {}),
          ...(values.runner ? { runner: values.runner } : {}),
          ...(values.model ? { model: values.model } : {}),
          ...(values.account ? { account: values.account } : {}),
          ...(values['retry-limit'] !== undefined ? { retry_limit: number(values['retry-limit'], 'retry-limit') } : {}),
          ...(values.tag?.length ? { tags: values.tag.filter((t) => t.trim()).map(tagRef) } : {}),
        };
        const response = await io.fetch(`${api.scope}/runs/${encodeURIComponent(env.CEZ_TASK_ID)}/dispatch`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error(`dispatch refused — ${await readError(response)}`);
        const created = (await response.json()) as { id: string; branch?: string };
        io.log(`dispatched ${created.id}${created.branch ? ` on branch ${created.branch}` : ''}`);
        io.log('It reports into this session when it settles. End your turn with CEZ:MONITORING to wait for it.');
        return 0;
      }
      case 'report': {
        const { values } = parseArgs({
          args: rest,
          allowPositionals: false,
          options: {
            status: { type: 'string' },
            result: { type: 'string' },
            evidence: { type: 'string', multiple: true },
            verdict: { type: 'string' },
            suggestions: { type: 'string', multiple: true },
            confidence: { type: 'string' },
            'side-effect': { type: 'string', multiple: true },
            error: { type: 'string', multiple: true },
            next: { type: 'string' },
          },
        });
        if (!values.status || !values.result) throw new Error('--status and --result are required');
        if (!env.CEZ_TASK_ID) throw new Error('CEZ_TASK_ID is not set — only a running task can report');
        const body = {
          status: values.status,
          result: values.result,
          evidence: values.evidence ?? [],
          side_effects: values['side-effect'] ?? [],
          errors: values.error ?? [],
          suggestions: values.suggestions ?? [],
          ...(values.verdict ? { verdict: values.verdict } : {}),
          ...(values.confidence !== undefined ? { confidence: number(values.confidence, 'confidence') } : {}),
          ...(values.next ? { recommended_next_action: values.next } : {}),
        };
        const response = await io.fetch(`${api.scope}/runs/${encodeURIComponent(env.CEZ_TASK_ID)}/report`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error(`report refused — ${await readError(response)}`);
        io.log(`report recorded — status ${values.status}${values.verdict ? `, verdict ${values.verdict}` : ''}. It is delivered to your parent when this task settles.`);
        return 0;
      }
      case 'notify': {
        const { values } = parseArgs({
          args: rest,
          allowPositionals: false,
          options: { kind: { type: 'string' }, pr: { type: 'string' }, head: { type: 'string' }, note: { type: 'string' } },
        });
        if (!values.kind || !(TASK_NOTIFY_KINDS as readonly string[]).includes(values.kind)) {
          throw new Error(`--kind is required: one of ${TASK_NOTIFY_KINDS.join(', ')}`);
        }
        if (!env.CEZ_TASK_ID) throw new Error('CEZ_TASK_ID is not set — only a running task can notify');
        const body = {
          kind: values.kind,
          ...(values.pr !== undefined ? { pr: number(values.pr.replace(/^#/, ''), 'pr') } : {}),
          ...(values.head ? { head: values.head.trim() } : {}),
          ...(values.note ? { note: values.note } : {}),
        };
        const response = await io.fetch(`${api.scope}/runs/${encodeURIComponent(env.CEZ_TASK_ID)}/notify`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error(`notify refused — ${await readError(response)}`);
        io.log(`notified — ${values.kind}${values.pr ? ` for PR ${values.pr}` : ''}. A manager following this task, if any, hears it now; keep working.`);
        return 0;
      }
      case 'tag': {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: { add: { type: 'string', multiple: true }, remove: { type: 'string', multiple: true } },
        });
        const runId = positionals[0] ?? env.CEZ_TASK_ID;
        if (!runId) throw new Error('a run id is required (or run this inside a task, where CEZ_TASK_ID is set)');
        const add = (values.add ?? []).filter((v) => v.trim()).map(tagRef);
        const removeArgs = (values.remove ?? []).map((v) => v.trim()).filter(Boolean);
        if (add.length === 0 && removeArgs.length === 0) throw new Error('name a tag with --add or --remove');
        type TaggedRun = { id: string; tags?: Array<{ id: string; name: string }> };
        let run: TaggedRun | undefined;
        const one = await io.fetch(`${api.scope}/runs/${encodeURIComponent(runId)}`);
        if (one.ok) run = (await one.json()) as TaggedRun;
        else {
          const all = await io.fetch(`${api.scope}/runs`);
          if (!all.ok) throw new Error(`could not list runs — ${await readError(all)}`);
          const matches = ((await all.json()) as TaggedRun[]).filter((r) => r.id.startsWith(runId));
          if (matches.length > 1) throw new Error(`run id ${runId} is ambiguous`);
          run = matches[0];
        }
        if (!run) throw new Error(`no run ${runId}`);
        // `--remove` by name matches the run's current tags; an id is passed through as-is.
        const remove = removeArgs.flatMap((value) => {
          if (TASK_TAG_ID_RE.test(value)) return [value];
          const key = value.toLowerCase();
          const hit = run.tags?.filter((t) => t.name.toLowerCase() === key).map((t) => t.id) ?? [];
          if (hit.length === 0) throw new Error(`run ${run.id.slice(0, 8)} has no tag named "${value}"`);
          return hit;
        });
        const response = await io.fetch(`${api.scope}/runs/${encodeURIComponent(run.id)}/tags`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}) }),
        });
        if (!response.ok) throw new Error(`tag refused — ${await readError(response)}`);
        const { tags } = (await response.json()) as { tags: Array<{ name: string }> };
        io.log(tags.length > 0 ? tags.map((t) => t.name).join(', ') : '(no tags)');
        return 0;
      }
      case 'items':
      case 'item':
        io.error(`cez task: ${TASK_ITEMS_REMOVED}`);
        return 1;
      case 'list':
      case 'tree': {
        const anchor = command === 'tree' ? rest[0] : env.CEZ_TASK_ID;
        if (!anchor) throw new Error(command === 'tree' ? 'a run id is required' : 'CEZ_TASK_ID is not set');
        const response = await io.fetch(`${api.scope}/runs`);
        if (!response.ok) throw new Error(`could not list runs — ${await readError(response)}`);
        const runs = (await response.json()) as Array<{
          id: string;
          title: string;
          status: string;
          costUsd?: number;
          branch?: string;
          dispatch?: { rootRunId: string; parentRunId?: string; kind?: string; report?: { status: string; verdict?: string } };
        }>;
        const me = runs.find((run) => run.id === anchor || run.id.startsWith(anchor));
        if (!me) throw new Error(`no run ${anchor}`);
        const rootId = me.dispatch?.rootRunId ?? me.id;
        const byParent = new Map<string, typeof runs>();
        for (const run of runs) {
          if (run.dispatch?.rootRunId !== rootId) continue;
          const key = run.dispatch.parentRunId ?? '';
          byParent.set(key, [...(byParent.get(key) ?? []), run]);
        }
        const print = (run: (typeof runs)[number], depth: number): void => {
          const cost = run.costUsd !== undefined ? ` $${run.costUsd.toFixed(2)}` : '';
          const report = run.dispatch?.report ? ` → ${run.dispatch.report.status}${run.dispatch.report.verdict ? ` (${run.dispatch.report.verdict})` : ''}` : '';
          io.log(`${'  '.repeat(depth)}${run.id.slice(0, 8)}  ${run.status}${cost}  ${run.title}${run.branch ? `  [${run.branch}]` : ''}${report}`);
          for (const child of byParent.get(run.id) ?? []) print(child, depth + 1);
        };
        const root = runs.find((run) => run.id === rootId);
        if (root) print(root, 0);
        else for (const child of byParent.get('') ?? []) print(child, 0);
        return 0;
      }
      default:
        io.error(`cez task: unknown command "${command}"\n\n${USAGE}`);
        return 2;
    }
  } catch (error) {
    io.error(`cez task: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
