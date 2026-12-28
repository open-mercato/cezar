/**
 * The routine scripts store routes: list, read, write and restore the scripts routines run, move
 * them out of a project, and attach a git repository. The store itself is `script-store.ts`.
 * Local cockpit only, like every prepare-script write (spec 2026-12-15-automation-prepare-scripts).
 */
import { execFile } from '../core/process-launch.ts';
import { randomUUID } from 'node:crypto';
import { closeSync, constants as fsConstants, cpSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  ROUTINE_SCRIPT_DRAFT_DIR,
  routineScriptAgentSchema,
  routineScriptGitAttachInputSchema,
  routineScriptImproveInputSchema,
  routineScriptKeepInputSchema,
  routineScriptRunInputSchema,
  routineScriptGitSettingsInputSchema,
  routineScriptMigrateInputSchema,
  routineScriptCommand,
  routineScriptPathSchema,
  routineScriptRestoreInputSchema,
  routineScriptWriteInputSchema,
  type AutomationPrepare,
  type RoutineScriptAgent,
  type RoutineScriptAgentChoices,
  type RoutineScriptAuthor,
  type RoutineScriptCopy,
  type RoutineScriptRef,
  type RoutineScriptImprovement,
  type RoutineScriptMigrateResponse,
  type RoutineScriptRun,
  type RoutineScriptsResponse,
} from '@open-mercato/cezar-contract';
import {
  adoptPrepareScripts,
  attachStoreRemote,
  detachStoreRemote,
  findScriptCopies,
  isStorePath,
  prepareScriptRefs,
  pullStore,
  pushStore,
  readStoreFile,
  runsProjectScript,
  scriptsDir,
  sha256,
  setStoreAutoPush,
  storeCommitCount,
  storeFileAt,
  storeFiles,
  storeGitStatus,
  storeHistory,
  storeProjectKey,
  writeStoreFile,
} from '../automations/script-store.ts';
import { approveStoreScripts, carryScriptPins, storeScriptFiles } from '../automations/prepare.ts';
import type { PrepareLifecycle } from '../automations/prepare-lifecycle.ts';
import { approveStepScripts, stepScriptFiles, type RoutineStep } from '../automations/step-kinds.ts';
import type { AutomationDefinition } from '../automations/types.ts';
import type { WorkflowStepDef } from '../workflows/types.ts';
import { AGENT_HEADER, fromAgent, SCRIPT_REMOTE_REFUSAL, type createPrepareTrier } from './prepare-automation-routes.ts';
import { addScriptImprovement, getScriptRun, listScriptImprovements, listScriptRuns, removeScriptImprovement, saveScriptRun, type ScriptImprovementRecord } from '../automations/script-runs.ts';
import { scriptDraftPath, scriptImprovePrompt, scriptRunCommand } from '../automations/script-improve.ts';
import type { RunRecord } from '../runs/store.ts';
import type { ProjectContext } from './project-context.ts';
import { jsonZodValidator, paramZodValidator, queryZodValidator } from './validators.ts';

/** Who wrote a script: an agent's `cez` sends its header; anything else is the user. */
export function scriptAuthor(agentHeader: string | undefined): RoutineScriptAuthor {
  const agent = agentHeader?.trim();
  if (!agent) return { kind: 'you', label: 'you' };
  return /^manager/i.test(agent) ? { kind: 'manager', label: agent.slice(0, 120) } : { kind: 'task', label: agent.slice(0, 120) };
}

export interface RoutineScriptsRouteDeps {
  scriptWritesAllowed: () => boolean;
  lifecycle: PrepareLifecycle;
  otherProject: (projectId: string) => Promise<ProjectContext | undefined>;
  /** Every registered project: a stored script is shared, so a save re-approves it wherever it runs. */
  projectIds: () => Promise<string[]>;
  /** The project's folder in the store. */
  projectKey: (project: ProjectContext) => Promise<string>;
  onChanged?: (project: ProjectContext, automationId: string, revision: number) => void;
  /** The prepare Try it machinery: a test run is exactly what the routine's own run would do. */
  tryPrepare?: ReturnType<typeof createPrepareTrier>;
  /** Start an Edit with agent task: an ordinary, autonomous cezar task, on the picked agent or routed like a workspace task. */
  startTask?: (project: ProjectContext, prompt: string, title: string, options: { routine?: AutomationDefinition; agent?: RoutineScriptAgent }) => Promise<{ runId: string }>;
  /** Move a live Edit with agent task to another agent, keeping its conversation. */
  switchTaskAgent?: (project: ProjectContext, runId: string, agent: RoutineScriptAgent) => Promise<{ summary: string } | { error: string }>;
  /** What Automatic would pick right now, and the accounts out of limits. */
  agentChoices?: (project: ProjectContext, routine: AutomationDefinition | undefined, withAutomatic: boolean) => Promise<RoutineScriptAgentChoices>;
  /** The runner a run without its own uses. */
  defaultRunner?: (project: ProjectContext) => Promise<RoutineScriptAgent['runner']>;
  /** Settle a task: Keep finishes it, Discard cancels it. */
  finishTask?: (project: ProjectContext, runId: string) => boolean;
  cancelTask?: (project: ProjectContext, runId: string) => boolean;
}

const ACTIVE_TASK = new Set(['queued', 'running', 'waiting']);
/** The largest script the store accepts (`routineScriptWriteInputSchema`). */
const DRAFT_MAX_BYTES = 200_000;

/** Project scope and the automations gate are mounted ahead of this family in server.ts. */
export function routineScriptsRoutes(deps: RoutineScriptsRouteDeps) {
  const { scriptWritesAllowed, lifecycle, otherProject } = deps;
  const scripts = deps;
  const running = new Map<string, AbortController>();
  return new Hono<{ Variables: { project: ProjectContext } }>()
    .get('/routine-scripts', queryZodValidator(z.object({ fresh: z.string().optional() })), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      const project = c.get('project');
      const key = storeProjectKey(await scripts.projectKey(project));
      const routines = (await Promise.all(project.automationStore.list().map(async (a) => {
        const prepareRefs = a.prepare ? await prepareScriptRefs(a.prepare.run, project.root) : undefined;
        const commandRefs = await Promise.all(projectScriptSteps(a, project.root).map(step => prepareScriptRefs(step.command, project.root)));
        const refs = [...(prepareRefs ?? []), ...stepScriptRefs(a), ...commandRefs.flat()];
        return { id: a.id, name: a.name, enabled: a.enabled, refs, ...(prepareRefs ? { prepareRefs } : {}) };
      }))).filter(routine => routine.prepareRefs || routine.refs.length);
      const files = (await storeFiles()).filter((f) => f.path.startsWith(`${key}/`) || f.path.startsWith('tests/')).map((f) => ({
        ...f, routines: routines.filter((r) => r.refs.some((ref) => ref.kind === 'store' && ref.path === f.path)).map(({ id, name, enabled }) => ({ id, name, enabled })),
      }));
      const git = await storeGitStatus(c.req.valid('query').fresh === '1');
      const body: RoutineScriptsResponse = { dir: scriptsDir(), project: key, commits: await storeCommitCount(), files, routines, ...(git ? { git } : {}) };
      return c.json(body, 200);
    })
    .get('/routine-scripts/history', queryZodValidator(z.object({ path: routineScriptPathSchema.optional() })), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      return c.json({ commits: await storeHistory(c.req.valid('query').path) }, 200);
    })
    .get('/routine-scripts/file', queryZodValidator(z.object({ path: routineScriptPathSchema, sha: z.string().regex(/^[0-9a-f]{7,64}$/).optional() })), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      const { path, sha } = c.req.valid('query');
      const file = await storeFileAt(path, sha);
      if (!file) return c.json({ error: 'No such script.' }, 404);
      return c.json({ path, ...file, ...(sha ? { sha } : {}) }, 200);
    })
    // Save a script. The user's save approves it for the routines that run it; an agent's leaves
    // them waiting for approval (the pin no longer matches), as a changed repository file does.
    .put('/routine-scripts/file', jsonZodValidator(routineScriptWriteInputSchema), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      const project = c.get('project');
      const { path, content, message } = c.req.valid('json');
      const author = scriptAuthor(c.req.header(AGENT_HEADER));
      try {
        const sha = await saveScript(project, path, content, author, message);
        return c.json({ ok: true as const, ...(sha ? { sha } : {}) }, 200);
      } catch (error) {
        return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
      }
    })
    // Run a stored script now, where and how its routine would (the prepare Try it), and keep the
    // newest 5 runs. Answers at once; the run is read back until it settles.
    .post('/routine-scripts/run', jsonZodValidator(routineScriptRunInputSchema), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: 'Run a script from the cockpit or your terminal.' }, 409);
      if (!deps.tryPrepare) return c.json({ error: 'Test runs are not available here.' }, 409);
      const project = c.get('project');
      const input = c.req.valid('json');
      const started = await startScriptRun(project, input, c.req.url);
      return 'error' in started ? c.json({ error: started.error }, started.status) : c.json({ runId: started.runId }, 200);
    })
    .get('/routine-scripts/runs', queryZodValidator(z.object({ path: routineScriptPathSchema })), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      return c.json({ runs: listScriptRuns(c.req.valid('query').path).map(settleOrphan) }, 200);
    })
    .get('/routine-scripts/runs/:runId', paramZodValidator(z.object({ runId: z.string().min(1).max(100) })), queryZodValidator(z.object({ path: routineScriptPathSchema })), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      const run = getScriptRun(c.req.valid('query').path, c.req.valid('param').runId);
      if (!run) return c.json({ error: 'No such run.' }, 404);
      return c.json(settleOrphan(run), 200);
    })
    .post('/routine-scripts/runs/:runId/stop', paramZodValidator(z.object({ runId: z.string().min(1).max(100) })), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      const controller = running.get(c.req.valid('param').runId);
      controller?.abort();
      return c.json({ ok: Boolean(controller) }, 200);
    })
    // Edit with agent: an ordinary cezar task changes a copy of the script and stops; the change
    // waits on that task until Keep (commits it as you) or Discard (the script is untouched).
    .get('/routine-scripts/improvements', async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      const project = c.get('project');
      const improvements = (await Promise.all(listScriptImprovements().filter((row) => row.projectId === project.id).map((row) => improvementOf(project, row))))
        .filter((row): row is RoutineScriptImprovement => Boolean(row));
      return c.json({ improvements }, 200);
    })
    .post('/routine-scripts/improve', jsonZodValidator(routineScriptImproveInputSchema), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: 'Ask for a change from the cockpit.' }, 409);
      if (!deps.startTask) return c.json({ error: 'Agent edits are not available here.' }, 409);
      const project = c.get('project');
      const { path, request, automationId, fromTaskId, agent } = c.req.valid('json');
      const stored = readStoreFile(path);
      if (!stored) return c.json({ error: 'No such script.' }, 404);
      const open = listScriptImprovements().find((row) => row.projectId === project.id && row.path === path && row.taskId !== fromTaskId);
      if (open) return c.json({ error: 'An agent is already working on this script. Keep or discard its change first.' }, 409);
      let base = stored.toString('utf8');
      let storedSha256 = sha256(stored);
      const earlier = fromTaskId ? listScriptImprovements().find((row) => row.taskId === fromTaskId && row.path === path) : undefined;
      if (earlier) {
        base = (await draftOf(project, earlier)) ?? base;
        // Further rounds still answer to the script as it was when the first one started.
        storedSha256 = earlier.storedSha256 ?? storedSha256;
      }
      const routine = automationId ? project.automationStore.get(automationId) : runnersOf(project, path)[0];
      const prompt = scriptImprovePrompt({ path, content: base, request, command: scriptRunCommand(path, base), gate: Boolean(routine && isGateOf(routine, path)), ...(routine ? { routineName: routine.name } : {}) });
      let started: { runId: string };
      try {
        started = await deps.startTask(project, prompt, `Edit ${basename(path)}: ${request.split('\n')[0]!.slice(0, 60)}`, { ...(routine ? { routine } : {}), ...(agent ? { agent } : {}) });
      } catch (error) {
        return c.json({ error: error instanceof Error ? error.message : String(error) }, 409);
      }
      const baseSha = (await storeHistory(path, 1))[0]?.sha;
      addScriptImprovement({
        taskId: started.runId, projectId: project.id, path, request, base, storedSha256, createdAt: new Date().toISOString(),
        ...(baseSha ? { baseSha } : {}), ...(routine ? { automationId: routine.id } : {}),
      });
      // The earlier round is set aside: its draft became this round's base.
      if (earlier) dropImprovement(project, earlier);
      return c.json({ taskId: started.runId }, 200);
    })
    .post('/routine-scripts/improve/:taskId/keep', paramZodValidator(z.object({ taskId: z.string().min(1).max(100) })), jsonZodValidator(routineScriptKeepInputSchema), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: 'Keep a change from the cockpit.' }, 409);
      const project = c.get('project');
      const record = listScriptImprovements().find((row) => row.taskId === c.req.valid('param').taskId && row.projectId === project.id);
      if (!record) return c.json({ error: 'That change is no longer waiting.' }, 404);
      const draft = await draftOf(project, record);
      if (draft === undefined) return c.json({ error: 'The agent left no change to keep.' }, 409);
      const { draftSha256 } = c.req.valid('json');
      if (sha256(draft) !== draftSha256) return c.json({ error: 'The agent’s change is not the one you reviewed. Review it again.' }, 409);
      const stored = readStoreFile(record.path);
      if (record.storedSha256 && (!stored || sha256(stored) !== record.storedSha256)) {
        return c.json({ error: 'The script changed since the agent started. Review it again.' }, 409);
      }
      const message = c.req.valid('json').message || `Edit with agent: ${record.request.split('\n')[0]!.slice(0, 120)}`;
      try {
        const sha = await saveScript(project, record.path, draft, { kind: 'you', label: 'you' }, message);
        removeScriptImprovement(record.taskId);
        settleTask(project, record.taskId, 'keep');
        return c.json({ ok: true as const, ...(sha ? { sha } : {}) }, 200);
      } catch (error) {
        return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
      }
    })
    // `automatic=0`: only the limits, for a picker that offers no Automatic row (a live round's switch).
    .get('/routine-scripts/agents', queryZodValidator(z.object({ automationId: z.string().min(1).max(200).optional(), automatic: z.enum(['0', '1']).optional() })), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      const project = c.get('project');
      const { automationId, automatic } = c.req.valid('query');
      const routine = automationId ? project.automationStore.get(automationId) : undefined;
      const body: RoutineScriptAgentChoices = deps.agentChoices ? await deps.agentChoices(project, routine, automatic !== '0') : { limits: [] };
      return c.json(body, 200);
    })
    // Switch agent: the round goes on on another account, its conversation handed over.
    .post('/routine-scripts/improve/:taskId/agent', paramZodValidator(z.object({ taskId: z.string().min(1).max(100) })), jsonZodValidator(routineScriptAgentSchema), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: 'Switch the agent from the cockpit.' }, 409);
      if (!deps.switchTaskAgent) return c.json({ error: 'Switching agents is not available here.' }, 409);
      const project = c.get('project');
      const record = listScriptImprovements().find((row) => row.taskId === c.req.valid('param').taskId && row.projectId === project.id);
      const run = record && project.store.getRun(record.taskId);
      if (!record || !run) return c.json({ error: 'No such agent edit.' }, 404);
      // A settled round waits for Keep or Discard: switching would restart its agent.
      if (!ACTIVE_TASK.has(run.status) && !(run.status === 'failed' && run.autoResumeAt)) {
        return c.json({ error: 'This agent edit has finished. Keep or discard it, then ask for a new change.' }, 409);
      }
      const switched = await deps.switchTaskAgent(project, record.taskId, c.req.valid('json'));
      if ('error' in switched) return c.json({ error: switched.error }, project.store.getRun(record.taskId) ? 409 : 404);
      return c.json({ summary: switched.summary }, 200);
    })
    .post('/routine-scripts/improve/:taskId/discard', paramZodValidator(z.object({ taskId: z.string().min(1).max(100) })), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: 'Discard a change from the cockpit.' }, 409);
      const project = c.get('project');
      const record = listScriptImprovements().find((row) => row.taskId === c.req.valid('param').taskId && row.projectId === project.id);
      if (record) dropImprovement(project, record);
      return c.json({ ok: true as const }, 200);
    })
    // Copies of a routine's missing script: its task worktrees and branches, or the store's history.
    .get('/routine-scripts/copies', queryZodValidator(z.object({ id: z.string().min(1).max(200) })), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      const project = c.get('project');
      const automation = project.automationStore.get(c.req.valid('query').id);
      if (!automation || !runsAnyScript(automation, project.root)) return c.json({ error: 'This routine runs no script.' }, 404);
      const found = await copiesOf(project, routineCommand(automation, project.root));
      return c.json(found ?? { path: '', copies: [] }, 200);
    })
    .post('/routine-scripts/restore', jsonZodValidator(routineScriptRestoreInputSchema.extend({ id: z.string().min(1).max(200) })), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: 'Restore a script from the cockpit.' }, 409);
      const project = c.get('project');
      const { id, copyId } = c.req.valid('json');
      const automation = project.automationStore.get(id);
      if (!automation || !runsAnyScript(automation, project.root)) return c.json({ error: 'This routine runs no script.' }, 404);
      const found = await copiesOf(project, routineCommand(automation, project.root));
      const copy = found?.copies.find((x) => x.id === copyId);
      if (!found || !copy) return c.json({ error: 'That copy is no longer there.' }, 409);
      try {
        let next: AutomationPrepare | undefined = automation.prepare;
        if (isStorePath(found.path)) {
          await writeStoreFile(found.path, copy.content, { kind: 'you', label: 'you' }, `Restore ${found.path.split('/').pop()} from ${copy.ref.slice(0, 12)}`);
          if (next && storeScriptFiles(next.run).includes(found.path)) next = approveStoreScripts(next, { [found.path]: copy.sha256 });
          const steps = stepScriptFiles(automation.task.steps).includes(found.path);
          const saved = await saveRoutine(project, automation, next, steps ? approveStepScripts(automation.stepPins, { [found.path]: copy.sha256 }) : automation.stepPins);
          return c.json({ ok: true as const, revision: saved.revision }, 200);
        }
        const options = { root: project.root, project: await scripts.projectKey(project), author: { kind: 'you' as const, label: 'you' }, copy: { path: found.path, copy }, strict: true };
        const matchingRef = (ref: RoutineScriptRef) => ref.kind === 'project' && ref.path === found.path;
        const steps = (await Promise.all(projectScriptSteps(automation, project.root).map(async (step) =>
          (await prepareScriptRefs(step.command, project.root)).some(matchingRef) ? [step] : [],
        ))).flat();
        if (next && (await prepareScriptRefs(next.run, project.root)).some(matchingRef)) {
          const adopted = await adoptPrepareScripts(next, options);
          const restored = adopted.moves.find(move => move.from === found.path);
          if (!restored) return c.json({ error: 'That copy could not be restored.' }, 409);
          // The picked copy is approved by this click; every other moved script keeps the approval it had (#3043).
          const picked = adopted.moves.filter(move => move === restored || move.of === restored.to);
          next = approveStoreScripts(carryScriptPins(adopted.prepare, adopted.moves), Object.fromEntries(picked.map(move => [move.to, move.sha256])));
        }
        const migrated = await moveStepScripts(automation, steps, options);
        const saved = await saveRoutine(project, migrated.automation, next);
        return c.json({ ok: true as const, revision: saved.revision }, 200);
      } catch (error) {
        return c.json({ error: error instanceof Error ? error.message : String(error) }, 409);
      }
    })
    // Move routines' scripts out of the project's `.ai/cezar/` into the store.
    .post('/routine-scripts/migrate', jsonZodValidator(routineScriptMigrateInputSchema), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: 'Move scripts from the cockpit.' }, 409);
      const project = c.get('project');
      const key = await scripts.projectKey(project);
      const result: RoutineScriptMigrateResponse = { moved: [], failed: [] };
      for (const id of c.req.valid('json').ids) {
        const automation = project.automationStore.get(id);
        if (!automation) { result.failed.push({ id, error: 'Nothing to move.' }); continue; }
        const steps = projectScriptSteps(automation, project.root);
        const prepare = automation.prepare && runsProjectScript(automation.prepare.run, project.root) ? automation.prepare : undefined;
        if (!prepare && !steps.length) { result.failed.push({ id, error: 'Nothing to move.' }); continue; }
        try {
          const options = { root: project.root, project: key, author: { kind: 'you' as const, label: 'you' }, strict: true };
          const adopted = prepare ? await adoptPrepareScripts(prepare, options) : undefined;
          const migrated = await moveStepScripts(automation, steps, options);
          const paths = [...(adopted?.moved ?? []), ...migrated.paths];
          if (!paths.length) { result.failed.push({ id, error: `Missing: ${[...(adopted?.missing ?? []), ...migrated.missing].join(', ')}. Restore it from the routine.` }); continue; }
          // Prepare scripts carry their earlier pins. A plain command gets pins for the file the user just moved.
          await saveRoutine(project, migrated.automation, adopted ? carryScriptPins(adopted.prepare, adopted.moves) : automation.prepare);
          result.moved.push({ id, paths });
        } catch (error) {
          result.failed.push({ id, error: error instanceof Error ? error.message : String(error) });
        }
      }
      return c.json(result, 200);
    })
    .post('/routine-scripts/git/attach', jsonZodValidator(routineScriptGitAttachInputSchema), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: 'Attach a repository from the cockpit.' }, 409);
      const result = await attachStoreRemote(c.req.valid('json'));
      return c.json(await gitReply(result), result.ok ? 200 : 400);
    })
    .post('/routine-scripts/git/detach', async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: 'Detach the repository from the cockpit.' }, 409);
      await detachStoreRemote();
      return c.json({ ok: true as const }, 200);
    })
    .post('/routine-scripts/git/push', async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: 'Push from the cockpit.' }, 409);
      return c.json(await gitReply(await pushStore()), 200);
    })
    .post('/routine-scripts/git/pull', async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: 'Pull from the cockpit.' }, 409);
      return c.json(await gitReply(await pullStore()), 200);
    })
    .put('/routine-scripts/git/settings', jsonZodValidator(routineScriptGitSettingsInputSchema), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: 'Change git settings from the cockpit.' }, 409);
      await setStoreAutoPush(c.req.valid('json').autoPush);
      return c.json(await gitReply({ ok: true }), 200);
    });

  /** Save a script; the user's own save approves it, in every project that runs it, and nothing else. */
  async function saveScript(project: ProjectContext, path: string, content: string, author: RoutineScriptAuthor, message?: string) {
    const sha = await writeStoreFile(path, content, author, message);
    if (author.kind === 'you') {
      for (const target of await everyProject(project)) {
        for (const automation of target.automationStore.list()) {
          const prepare = automation.prepare?.pins && storeScriptFiles(automation.prepare.run).includes(path)
            ? approveStoreScripts(automation.prepare, { [path]: sha256(content) }) : automation.prepare;
          const steps = automation.stepPins && stepScriptFiles(automation.task.steps).includes(path);
          if (prepare === automation.prepare && !steps) continue;
          await saveRoutine(target, automation, prepare, steps ? approveStepScripts(automation.stepPins, { [path]: sha256(content) }) : automation.stepPins);
        }
      }
    }
    return sha;
  }

  /** The routines in this project that run a stored script: its gate first. */
  function runnersOf(project: ProjectContext, path: string): AutomationDefinition[] {
    const runs = (automation: AutomationDefinition) => isGateOf(automation, path) || stepScriptFiles(automation.task.steps).includes(path)
      || (automation.task.steps ?? []).some((step) => 'command' in step && typeof step.command === 'string' && storeScriptFiles(step.command).includes(path));
    return project.automationStore.list().filter(runs).sort((a, b) => Number(isGateOf(b, path)) - Number(isGateOf(a, path)));
  }

  async function startScriptRun(project: ProjectContext, input: z.infer<typeof routineScriptRunInputSchema>, requestUrl: string):
    Promise<{ runId: string } | { error: string; status: 400 | 404 | 409 }> {
    const { path, sha, content, automationId, taskId } = input;
    let text = content;
    if (text === undefined) {
      const file = await storeFileAt(path, sha);
      if (!file) return { error: 'No such script.', status: 404 };
      if (sha) text = file.content;
    }
    const definition = automationId ? project.automationStore.get(automationId) : undefined;
    if (automationId && !definition) return { error: 'Routine not found.', status: 404 };
    const runners = runnersOf(project, path);
    const routine = definition ?? (runners.length === 1 ? runners[0] : undefined);
    const gate = Boolean(routine && isGateOf(routine, path));
    const prepare = gate ? { ...routine!.prepare! } : {
      run: scriptRunCommand(path, text ?? readStoreFile(path)?.toString('utf8') ?? ''),
      ...(routine?.prepare?.cwd ? { cwd: routine.prepare.cwd } : {}),
      ...(routine?.prepare?.timeoutSec ? { timeoutSec: routine.prepare.timeoutSec } : {}),
    };
    const id = randomUUID();
    const run: RoutineScriptRun = {
      id, path, draft: content !== undefined, gate, command: prepare.run, cwd: prepare.cwd === 'worktree' ? 'a fresh checkout of the base branch' : 'the project folder',
      timeoutSec: Math.min(prepare.timeoutSec ?? 300, 300), startedAt: new Date().toISOString(), status: 'running',
      ...(sha ? { sha } : {}), ...(taskId ? { taskId } : {}),
      ...(routine ? { automationId: routine.id, automationName: routine.name } : {}),
    };
    // A draft or an older version runs from a copy of the store with that one file replaced.
    let overlay: string | undefined;
    if (text !== undefined) {
      try {
        overlay = mkdtempSync(join(tmpdir(), 'cez-script-run-'));
        cpSync(scriptsDir(), overlay, { recursive: true, filter: (source) => basename(source) !== '.git' });
        mkdirSync(dirname(join(overlay, path)), { recursive: true });
        writeFileSync(join(overlay, path), text);
      } catch (error) {
        if (overlay) rmSync(overlay, { recursive: true, force: true });
        return { error: `Could not prepare the run: ${error instanceof Error ? error.message : String(error)}`, status: 409 };
      }
    }
    saveScriptRun(run);
    const controller = new AbortController();
    running.set(id, controller);
    void deps.tryPrepare!({
      project, prepare, ...(routine ? { definition: routine } : {}), requestUrl, signal: controller.signal,
      ...(overlay ? { scriptsDir: overlay } : {}),
    }).then((answer) => {
      const finishedAt = new Date().toISOString();
      if (answer.status === 200) {
        const { prompt: _prompt, ...result } = answer.body;
        void _prompt;
        saveScriptRun({ ...run, finishedAt, status: 'done', result });
      } else {
        // A Stop is the user's own; only a failure (or a restart, in settleOrphan) carries a reason.
        saveScriptRun({ ...run, finishedAt, ...(controller.signal.aborted ? { status: 'stopped' as const } : { status: 'error' as const, error: answer.body.error }) });
      }
    }, (error: unknown) => {
      saveScriptRun({ ...run, finishedAt: new Date().toISOString(), status: 'error', error: error instanceof Error ? error.message : String(error) });
    }).finally(() => {
      running.delete(id);
      if (overlay) rmSync(overlay, { recursive: true, force: true });
    });
    return { runId: id };
  }

  /** A run this process no longer owns (the server restarted mid-run) is over. */
  function settleOrphan(run: RoutineScriptRun): RoutineScriptRun {
    return run.status === 'running' && !running.has(run.id) ? { ...run, status: 'stopped', error: 'cezar restarted during the run.' } : run;
  }

  /** The agent's version: its worktree's copy, else the copy on its branch (a reclaimed worktree). */
  // A plain file inside the draft folder, no symlink anywhere on the way, at most a script's size.
  async function draftOf(project: ProjectContext, record: ScriptImprovementRecord): Promise<string | undefined> {
    const run = project.store.getRun(record.taskId);
    const rel = scriptDraftPath(record.path);
    if (run?.worktreePath && existsSync(join(run.worktreePath, rel))) {
      try {
        const dir = join(run.worktreePath, ROUTINE_SCRIPT_DRAFT_DIR);
        const file = join(run.worktreePath, rel);
        if (!lstatSync(dir).isDirectory() || realpathSync(dir) !== join(realpathSync(run.worktreePath), ROUTINE_SCRIPT_DRAFT_DIR)) return undefined;
        // Checked on the open descriptor, never the path: no symlink, no swap between check and read.
        // O_NONBLOCK: opening a FIFO would otherwise block the event loop; isFile() then refuses it.
        const fd = openSync(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
        try {
          const stat = fstatSync(fd);
          if (!stat.isFile() || stat.size > DRAFT_MAX_BYTES) return undefined;
          return readFileSync(fd, 'utf8');
        } finally {
          closeSync(fd);
        }
      } catch { return undefined; }
    }
    if (!run?.branch) return undefined;
    // The branch copy (a reclaimed worktree): a regular blob, never a symlink entry.
    const entry = await new Promise<string>((done) => execFile('git', ['ls-tree', '-l', run.branch!, '--', rel], { cwd: project.root, encoding: 'utf8' },
      (error, stdout) => done(error ? '' : String(stdout))));
    const match = /^(100644|100755) blob ([0-9a-f]+)\s+(\d+)\t/.exec(entry);
    if (!match || Number(match[3]) > DRAFT_MAX_BYTES) return undefined;
    return new Promise((done) => execFile('git', ['cat-file', 'blob', match[2]!], { cwd: project.root, encoding: 'utf8', maxBuffer: DRAFT_MAX_BYTES + 1024 },
      (error, stdout) => done(error ? undefined : String(stdout))));
  }

  async function improvementOf(project: ProjectContext, record: ScriptImprovementRecord): Promise<RoutineScriptImprovement | undefined> {
    const run: RunRecord | undefined = project.store.getRun(record.taskId);
    if (!run) return undefined;
    // A booked resume parks the task as failed: it waits, it has not stopped. Only a usage limit is "out of limits".
    const resumeAt = run.status === 'failed' && run.autoResumeAt ? run.autoResumeAt : undefined;
    const limitResetsAt = resumeAt && run.autoResumeReason !== 'transient' ? resumeAt : undefined;
    const retryAt = resumeAt && !limitResetsAt ? resumeAt : undefined;
    const draft = ACTIVE_TASK.has(run.status) || resumeAt ? undefined : await draftOf(project, record);
    const changed = draft !== undefined && draft !== record.base;
    const runner = run.runner ?? await deps.defaultRunner?.(project);
    // The account the session is on: the step that spawned it, like a task's Continue.
    const account = [...run.steps].reverse().find((step) => step.profileId)?.profileId ?? run.agentProfile;
    const agent = runner ? { runner, ...(account ? { agentProfile: account } : {}), ...(run.actualModel || run.model ? { model: run.actualModel || run.model } : {}) } : undefined;
    const status: RoutineScriptImprovement['status'] = run.status === 'waiting' || resumeAt ? 'waiting'
      : ACTIVE_TASK.has(run.status) ? 'working'
      : changed ? 'ready' : run.status === 'failed' || run.status === 'cancelled' ? 'failed' : 'unchanged';
    return {
      taskId: record.taskId, path: record.path, request: record.request, createdAt: record.createdAt, status, taskStatus: run.status, base: record.base,
      ...(changed ? { draft, draftSha256: sha256(draft) } : {}), ...(run.titleSummary && !ACTIVE_TASK.has(run.status) && !resumeAt ? { summary: run.titleSummary } : {}),
      ...(agent ? { agent } : {}), ...(limitResetsAt ? { limitResetsAt } : {}), ...(retryAt ? { retryAt } : {}),
    };
  }

  /** Discard a round: forget it, settle its task and remove its draft. */
  function dropImprovement(project: ProjectContext, record: ScriptImprovementRecord) {
    removeScriptImprovement(record.taskId);
    settleTask(project, record.taskId, 'discard');
    const run = project.store.getRun(record.taskId);
    if (run?.worktreePath) rmSync(join(run.worktreePath, ROUTINE_SCRIPT_DRAFT_DIR), { recursive: true, force: true });
  }

  function settleTask(project: ProjectContext, taskId: string, how: 'keep' | 'discard') {
    const status = project.store.getRun(taskId)?.status;
    if (!status) return;
    const limited = status === 'failed' && Boolean(project.store.getRun(taskId)?.autoResumeAt);
    if ((ACTIVE_TASK.has(status) || limited) && how === 'discard') deps.cancelTask?.(project, taskId);
    else if (status === 'review' || status === 'waiting') deps.finishTask?.(project, taskId);
  }

  async function gitReply(result: { ok: boolean; error?: string }) {
    const git = await storeGitStatus();
    return { ok: result.ok, ...(result.error ? { error: result.error } : {}), ...(git ? { git } : {}) };
  }

  /** This project first, then every other registered one that is available. */
  async function everyProject(project: ProjectContext): Promise<ProjectContext[]> {
    const all = [project];
    for (const id of await deps.projectIds().catch(() => [] as string[])) {
      const other = await otherProject(id);
      if (other && !all.some((known) => known === other || known.root === other.root)) all.push(other);
    }
    return all;
  }

  async function saveRoutine(project: ProjectContext, automation: AutomationDefinition, prepare: AutomationPrepare | undefined, stepPins = automation.stepPins) {
    const { id, revision, createdAt, updatedAt, ...rest } = automation;
    void createdAt; void updatedAt;
    const saved = project.automationStore.update(id, revision, { ...rest, prepare, stepPins });
    lifecycle.abort(project.automationStore.dataDir, id);
    scripts.onChanged?.(project, saved.id, saved.revision);
    return saved;
  }

  /** The first missing script a command runs, with the copies that could replace it. */
  async function copiesOf(project: ProjectContext, run: string): Promise<{ path: string; copies: RoutineScriptCopy[] } | undefined> {
    const refs = await prepareScriptRefs(run, project.root);
    const ref = refs.find((r) => !r.exists) ?? refs.find((r) => r.kind === 'project');
    if (!ref) return undefined;
    if (ref.kind === 'project') return { path: ref.path, copies: await findScriptCopies(project.root, ref.path) };
    const copies: RoutineScriptCopy[] = [];
    for (const commit of await storeHistory(ref.path, 10)) {
      const file = await storeFileAt(ref.path, commit.sha);
      if (file && !copies.some((x) => x.content === file.content)) {
        copies.push({ id: `store:${commit.sha}`, source: 'history', ref: commit.sha, at: commit.at, sha256: sha256(file.content), size: Buffer.byteLength(file.content), content: file.content });
      }
    }
    return { path: ref.path, copies };
  }
}

/** The script is (part of) the routine's prepare: its gate, whose output decides whether the agent starts. */
function isGateOf(automation: AutomationDefinition, path: string): boolean {
  return Boolean(automation.prepare && storeScriptFiles(automation.prepare.run).includes(path));
}

/** A routine's script steps as store refs, for "used by" and the missing-script warning. */
function stepScriptRefs(automation: AutomationDefinition): RoutineScriptRef[] {
  return stepScriptFiles(automation.task.steps).map((path) => ({ kind: 'store' as const, path, exists: Boolean(readStoreFile(path)) }));
}

function runsAnyScript(automation: AutomationDefinition, root: string): boolean {
  return Boolean(automation.prepare) || stepScriptFiles(automation.task.steps).length > 0 || projectScriptSteps(automation, root).length > 0;
}

/** The commands a routine runs, as one string the ref finder reads: its prepare, then its script steps. */
function routineCommand(automation: AutomationDefinition, root: string): string {
  const steps = (automation.task.steps ?? []).flatMap((step) => 'script' in step && typeof step.script === 'string' ? [routineScriptCommand(step.script)] : []);
  return [automation.prepare?.run ?? '', ...steps, ...projectScriptSteps(automation, root).map(step => step.command)].filter(Boolean).join('\n');
}

type CommandStep = WorkflowStepDef & { command: string };

/** A single script invocation can migrate without changing arguments or shell behavior. */
function projectScriptSteps(automation: AutomationDefinition, root: string): CommandStep[] {
  return (automation.task.steps ?? []).filter((step): step is CommandStep => {
    if (!('command' in step) || !step.command || step.onFail) return false;
    const invocation = /^(bash|node|python3)\s+(?:"([\w./-]+)"|'([\w./-]+)'|([\w./-]+))$/.exec(step.command.trim());
    if (!invocation) return false;
    const path = invocation[2] ?? invocation[3] ?? invocation[4] ?? '';
    const interpreter = /\.(?:m|c)?js$/.test(path) ? 'node' : path.endsWith('.py') ? 'python3' : 'bash';
    return invocation[1] === interpreter && runsProjectScript(step.command, root);
  });
}

async function moveStepScripts(automation: AutomationDefinition, steps: CommandStep[], options: Parameters<typeof adoptPrepareScripts>[1]) {
  const paths: string[] = [];
  const missing: string[] = [];
  const replacements = new Map<string, RoutineStep>();
  const approved: Record<string, string> = {};
  for (const step of steps) {
    const adopted = await adoptPrepareScripts({ run: step.command }, options);
    missing.push(...adopted.missing);
    const script = adopted.moved[0];
    if (!script) continue;
    paths.push(script);
    for (const move of adopted.moves) approved[move.to] = move.sha256;
    const { id, name, timeoutMs, secrets } = step;
    replacements.set(id, { id, name, timeoutMs, secrets, script });
  }
  return {
    automation: paths.length ? {
      ...automation, task: { ...automation.task, steps: automation.task.steps?.map(step => replacements.get(step.id) ?? step) },
      stepPins: approveStepScripts(automation.stepPins, approved),
    } : automation,
    paths, missing,
  };
}

export type RoutineScriptsRoutes = ReturnType<typeof routineScriptsRoutes>;
