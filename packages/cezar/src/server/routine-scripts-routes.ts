/**
 * The routine scripts store routes: list, read, write and restore the scripts routines run, move
 * them out of a project, and attach a git repository. The store itself is `script-store.ts`.
 * Local cockpit only, like every prepare-script write (spec 2026-12-15-automation-prepare-scripts).
 */
import { Hono } from 'hono';
import { z } from 'zod';
import {
  routineScriptGitAttachInputSchema,
  routineScriptGitSettingsInputSchema,
  routineScriptMigrateInputSchema,
  routineScriptCommand,
  routineScriptPathSchema,
  routineScriptRestoreInputSchema,
  routineScriptWriteInputSchema,
  type AutomationPrepare,
  type RoutineScriptAuthor,
  type RoutineScriptCopy,
  type RoutineScriptRef,
  type RoutineScriptMigrateResponse,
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
import { AGENT_HEADER, fromAgent, SCRIPT_REMOTE_REFUSAL } from './prepare-automation-routes.ts';
import type { ProjectContext } from './project-context.ts';
import { jsonZodValidator, queryZodValidator } from './validators.ts';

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
}

/** Project scope and the automations gate are mounted ahead of this family in server.ts. */
export function routineScriptsRoutes(deps: RoutineScriptsRouteDeps) {
  const { scriptWritesAllowed, lifecycle, otherProject } = deps;
  const scripts = deps;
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
        const sha = await writeStoreFile(path, content, author, message);
        // The user saving it approves this file, in every project that runs it, and nothing else.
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
        return c.json({ ok: true as const, ...(sha ? { sha } : {}) }, 200);
      } catch (error) {
        return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
      }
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
