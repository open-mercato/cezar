import { basename } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import {
  PREPARE_TIMEOUT_DEFAULT_SEC,
  automationProposalTryInputSchema,
  prepareTryInputSchema,
  PROPOSAL_SCRIPT_CHANGED,
  unsafePrepareEnvName,
  type AutomationProposalScriptResponse,
  type PrepareTryInput,
  type PrepareTryResponse,
} from '@open-mercato/cezar-contract';
import {
  branchChangedFiles,
  overlayCommit,
  commandScriptFiles,
  judgePrepare,
  prepareEnv,
  prepareFilesNow,
  preparePlace,
  preparePrompt,
  resolveCommit,
  runPrepareProcess,
} from '../automations/prepare.ts';
import { AutomationConversionStore } from '../automations/conversion-store.ts';
import type { AutomationDefinition } from '../automations/types.ts';
import { scriptOutputPath } from '../automations/task-template.ts';
import { copyPrepareState, preparePreviewState, type PrepareLifecycle } from '../automations/prepare-lifecycle.ts';
import type { ProjectContext } from './project-context.ts';
import { jsonZodValidator } from './validators.ts';

/** "Try it" never holds a request open longer than this, whatever the automation's own timeout. */
const PREPARE_TRY_TIMEOUT_SEC = 300;

/** The prompt "Try it" shows: the template filled as a scheduled run would fill it. */
function tryPrompt(template: string, context: Parameters<typeof preparePrompt>[1], project: string, automation: string, now: string): string {
  const values: Record<string, string> = { date: now.slice(0, 10), time: now.slice(11, 16), project, automation };
  // A real launch saves a shortened output whole; the preview names where, without writing it.
  return preparePrompt(template, context, (key, whole) => values[key] ?? whole, () => scriptOutputPath('.ai/cezar', '<launch>'));
}

/** Prepare scripts (spec 2026-12-15-automation-prepare-scripts § Safety). */
export const SCRIPT_REMOTE_REFUSAL = 'Prepare scripts run commands on this computer: create, change and enable them in the local cockpit.';
/** Sent by `cez automation` when an agent (a task or a manager) runs it. A guard rail, not a boundary. */
export const AGENT_HEADER = 'x-cez-agent';
export const fromAgent = (value: string | undefined) => Boolean(value?.trim());

export type TryAnswer = { status: 200; body: PrepareTryResponse } | { status: 400 | 404 | 409; body: { error: string } };

/** Runs a prepare command once and judges it; launches nothing. `place` overrides where it runs,
 *  `scriptsDir` the store the command sees (a draft or an older version), `signal` stops it. */
export function createPrepareTrier(
  scriptBaseRef: (project: ProjectContext) => Promise<string>,
  lifecycle: PrepareLifecycle,
  apiUrl?: () => string | undefined,
) {
  return async (options: {
    project: ProjectContext;
    prepare: PrepareTryInput['prepare'];
    definition?: AutomationDefinition;
    prompt?: string;
    occurrenceAt?: string;
    lastRunAt?: string;
    lastWorkAt?: string;
    replay?: boolean;
    requestUrl: string;
    place?: () => Promise<{ dir: string; cleanup: () => Promise<void> }>;
    scriptsDir?: string;
    signal?: AbortSignal;
  }): Promise<TryAnswer> => {
    const { project, prepare, definition, prompt, occurrenceAt, lastRunAt, lastWorkAt, replay } = options;
    const store = project.automationStore;
    const scratchId = `try-${randomUUID()}`;
    const id = definition?.id ?? scratchId;
    const name = definition?.name ?? 'Try it';
    const dataDir = store.dataDir;
    const now = occurrenceAt ?? new Date().toISOString();
    const lease = definition ? store.acquirePrepareLease(id, { occurrenceAt: now, trigger: 'manual', preview: true }) : undefined;
    if (definition && !lease) return { status: 409, body: { error: 'A script is already preparing for this automation. Try again when it finishes.' } };
    const timeoutSec = Math.min(prepare.timeoutSec ?? PREPARE_TIMEOUT_DEFAULT_SEC, PREPARE_TRY_TIMEOUT_SEC);
    return lifecycle.run(store, definition, async (lifecycleSignal): Promise<TryAnswer> => {
      const signal = options.signal ? AbortSignal.any([lifecycleSignal, options.signal]) : lifecycleSignal;
      let place: { dir: string; cleanup: () => Promise<void> } | undefined;
      let scratch: Awaited<ReturnType<typeof preparePreviewState>> | undefined;
      try {
        signal.throwIfAborted();
        const state = definition ? store.state(id) : undefined;
        scratch = await preparePreviewState(dataDir, scratchId);
        if (definition) await copyPrepareState(dataDir, id, scratch.dir, signal);
        place = await (options.place?.() ?? preparePlace(project.root, dataDir, prepare.cwd, () => scriptBaseRef(project)));
        signal.throwIfAborted();
        if (lease && !lease.isValid()) return { status: 409, body: { error: 'The script preview lost its execution lease.' } };
        let reqOrigin: string | undefined;
        try { reqOrigin = new URL(options.requestUrl).origin; } catch { /* ignore */ }
        const resolvedApiUrl = apiUrl?.() ?? process.env.CEZ_API_URL ?? reqOrigin;
        const result = await runPrepareProcess({
          command: prepare.run, cwd: place.dir, timeoutSec, signal,
          env: prepareEnv({
            prepare, automationId: id, automationName: name,
            occurrenceAt: now,
            lastRunAt: lastRunAt ?? state?.lastRunAt,
            lastWorkAt: lastWorkAt ?? state?.lastWorkAt,
            projectDir: project.root, stateDir: scratch.dir,
            projectId: project.id,
            ...(resolvedApiUrl ? { apiUrl: resolvedApiUrl } : {}),
            ...(replay ? { replay: true } : {}),
            ...(options.scriptsDir ? { scriptsDir: options.scriptsDir } : {}),
          }),
        });
        signal.throwIfAborted();
        const outcome = judgePrepare({ ...prepare, timeoutSec }, result);
        const rendered = outcome.agentStarts && prompt?.trim() ? tryPrompt(prompt, outcome.context, basename(project.root), name, now) : undefined;
        return {
          status: 200,
          body: {
            verdict: outcome.verdict, agentStarts: outcome.agentStarts, exitCode: result.exitCode, timedOut: result.timedOut,
            durationMs: result.durationMs, stdout: outcome.display.stdout, stderr: outcome.display.stderr,
            ...(outcome.summary ? { summary: outcome.summary } : {}),
            ...(rendered ? { prompt: rendered } : {}),
          },
        };
      } catch (error) {
        if (signal.aborted) return { status: 409, body: { error: 'The script preview was stopped.' } };
        return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
      } finally {
        try { await place?.cleanup(); }
        finally { await scratch?.cleanup(); }
      }
    }).finally(() => lease?.release());
  };
}

/** Project scope and the automations gate are mounted ahead of this family in server.ts. */
export function prepareAutomationRoutes(
  scriptWritesAllowed: () => boolean,
  scriptBaseRef: (project: ProjectContext) => Promise<string>,
  lifecycle: PrepareLifecycle,
  /** Another covered project's context, for a routine across projects (spec 2026-12-16 § 5). */
  otherProject: (projectId: string) => Promise<ProjectContext | undefined> = async () => undefined,
  apiUrl?: () => string | undefined,
) {
  const tryPrepare = createPrepareTrier(scriptBaseRef, lifecycle, apiUrl);

  /** A proposal's script, the files it runs, and where a try runs it: the routine's own checkout when
   *  every file it names is there, else a temporary checkout of the converter's branch. */
  const proposalScript = async (project: ProjectContext, id: string) => {
    const proposal = new AutomationConversionStore(project.automationStore.dataDir).getProposal(id);
    const prepare = proposal && proposal.choice !== 'trim' ? proposal.change?.prepare : undefined;
    if (!proposal || !prepare) return undefined;
    const ownRefName = prepare.cwd === 'worktree' ? await scriptBaseRef(project) : undefined;
    const ownSha = ownRefName ? await resolveCommit(project.root, ownRefName) : undefined;
    const own = await commandScriptFiles(prepare.run, project.root, ownSha ?? ownRefName);
    const timeoutSec = Math.min(prepare.timeoutSec ?? PREPARE_TIMEOUT_DEFAULT_SEC, PREPARE_TRY_TIMEOUT_SEC);
    const env = prepare.env ?? {};
    const branch = project.store.getRun(proposal.converterRunId)?.branch ?? proposal.scriptFiles?.[0]?.branch;
    const branchSha = branch ? await resolveCommit(project.root, branch) : undefined;
    const baseName = ownRefName ?? await scriptBaseRef(project);
    const baseSha = ownSha ?? await resolveCommit(project.root, baseName);
    // One tree is shown, hashed and run (review of #3008): the base with the branch's changes on
    // top, the whole branch when it shares no history with the base, or the project as it is.
    let runSha: string | undefined;
    let overlaid = false;
    if (branch && branchSha) {
      const onBranch = await commandScriptFiles(prepare.run, project.root, branchSha);
      const differs = (file: { path: string; sha256: string }) => own.find(mine => mine.path === file.path)?.sha256 !== file.sha256;
      const changed = baseSha ? await branchChangedFiles(project.root, baseSha, branchSha) : undefined;
      if (changed && baseSha) {
        // Only what the branch itself changed: main may have moved on since it forked.
        if (onBranch.some(file => changed.has(file.path) && differs(file))) {
          runSha = await overlayCommit(project.root, baseSha, branchSha, [...changed]);
          overlaid = true;
        }
      } else if (onBranch.some(differs)) runSha = branchSha;
    }
    const files = runSha ? await commandScriptFiles(prepare.run, project.root, runSha) : own;
    const version = createHash('sha256')
      .update(JSON.stringify([proposal.createdAt, runSha ? 'branch' : 'project', runSha ?? ownSha ?? null, prepare.run, env, files.map(file => [file.path, file.sha256])]))
      .digest('hex');
    const response: AutomationProposalScriptResponse = runSha
      ? { command: prepare.run, source: 'branch', branch: branch!, ...(overlaid ? { base: baseName } : {}), runsIn: 'checkout', cwd: branch!, timeoutSec, env, files, version }
      : {
          command: prepare.run, source: 'project',
          ...(ownRefName ? { runsIn: 'checkout' as const, cwd: ownRefName } : { runsIn: 'project' as const, cwd: project.root }),
          timeoutSec, env, files, version,
        };
    const dataDir = project.automationStore.dataDir;
    const at = runSha ?? ownSha;
    const place = at ? () => preparePlace(project.root, dataDir, 'worktree', async () => at) : undefined;
    return { prepare, proposal, place, response };
  };
  const NO_PROPOSAL_SCRIPT = 'This routine has no proposal with a script.';

  return new Hono<{ Variables: { project: ProjectContext } }>()
    // "Try it" (spec 2026-12-15-automation-prepare-scripts): run a prepare command now, show the
    // verdict and the prompt the agent would get, launch nothing. Local cockpit only.
    .post('/automations/prepare/try', jsonZodValidator(prepareTryInputSchema), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: 'Try the script from the local cockpit or your terminal.' }, 409);
      const project = c.get('project');
      const { prepare, prompt, automationId, occurrenceAt, lastRunAt, lastWorkAt, replay } = c.req.valid('json');
      const definition = automationId ? project.automationStore.get(automationId) : undefined;
      if (automationId && !definition) return c.json({ error: 'Automation not found.' }, 404);
      const answer = await tryPrepare({
        project, prepare, definition, prompt, occurrenceAt, lastRunAt, lastWorkAt, replay, requestUrl: c.req.url,
      });
      return answer.status === 200 ? c.json(answer.body, 200) : c.json(answer.body, answer.status);
    })

    // The Cost card's script view: the files a proposal's command runs, from wherever they are now.
    .get('/automations/:id/proposal/script', async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      const project = c.get('project');
      try {
        const script = await proposalScript(project, c.req.param('id'));
        if (!script) return c.json({ error: NO_PROPOSAL_SCRIPT }, 404);
        return c.json(script.response, 200);
      } catch {
        return c.json({ error: 'Could not read the files this script runs.' }, 409);
      }
    })

    // Run a proposal's script once, where the routine would run it (or on the converter's branch
    // before the file lands). No agent starts and the routine's own state is untouched.
    .post('/automations/:id/proposal/try', jsonZodValidator(automationProposalTryInputSchema), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: 'Try the script from the local cockpit or your terminal.' }, 409);
      const project = c.get('project');
      const id = c.req.param('id');
      const { replay, version } = c.req.valid('json');
      let script: Awaited<ReturnType<typeof proposalScript>>;
      try {
        script = await proposalScript(project, id);
      } catch {
        return c.json({ error: 'Could not read the files this script runs.' }, 409);
      }
      if (!script) return c.json({ error: NO_PROPOSAL_SCRIPT }, 404);
      // Run only what the user read: the proposal, the place and every shown file as they were.
      if (script.response.version !== version) return c.json({ error: PROPOSAL_SCRIPT_CHANGED }, 409);
      const unsafe = Object.keys(script.prepare.env ?? {}).find(unsafePrepareEnvName);
      if (unsafe) return c.json({ error: `The script may not set ${unsafe}: it changes how the shell or a loader starts.` }, 400);
      const definition = project.automationStore.get(id);
      const answer = await tryPrepare({
        project, prepare: script.prepare, definition,
        prompt: script.proposal.change?.prompt ?? definition?.task.prompt,
        replay, requestUrl: c.req.url,
        ...(script.place ? { place: script.place } : {}),
      });
      return answer.status === 200 ? c.json(answer.body, 200) : c.json(answer.body, answer.status);
    })

    // The repo files a prepare command runs, now, beside the hashes approved when it was enabled.
    .get('/automations/:id/script', async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      const project = c.get('project');
      const automation = project.automationStore.get(c.req.param('id'));
      if (!automation) return c.json({ error: 'not found' }, 404);
      try {
        const prepare = automation.prepare;
        const ref = prepare?.cwd === 'worktree' ? await scriptBaseRef(project) : undefined;
        const files = prepare ? await prepareFilesNow(prepare, project.root, ref) : [];
        // A one-run routine's script runs only here: its other repos have no files to review.
        const others = prepare && prepare.runsIn !== 'once' ? (automation.projects ?? []).filter((id) => id !== project.id) : [];
        if (!others.length) return c.json({ files });
        // Every covered project's files are shown before one approval pins them all.
        const projects = await Promise.all(others.map(async (projectId) => {
          const target = await otherProject(projectId).catch(() => undefined);
          if (!target) return { projectId, files: [], error: `${projectId} is not available in this cockpit.` };
          try {
            const leg = { ...prepare!, pins: prepare!.pinsByProject?.[projectId] };
            return { projectId, files: await prepareFilesNow(leg, target.root, prepare!.cwd === 'worktree' ? await scriptBaseRef(target) : undefined) };
          } catch {
            return { projectId, files: [], error: `Could not read the files in ${projectId}.` };
          }
        }));
        return c.json({ files, projects });
      } catch {
        return c.json({ error: 'Could not read the repository files for this prepare script.' }, 409);
      }
    });
}
