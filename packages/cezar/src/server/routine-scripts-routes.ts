/**
 * The routine scripts store routes: list, read, write and restore the scripts routines run, move
 * them out of a project, and attach a git repository. The store itself is `script-store.ts`.
 * Local cockpit only, like every prepare-script write (spec 2026-12-15-automation-prepare-scripts).
 */
import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  routineScriptGitAttachInputSchema,
  routineScriptGitSettingsInputSchema,
  routineScriptMigrateInputSchema,
  routineScriptPathSchema,
  routineScriptRefs,
  routineScriptRestoreInputSchema,
  routineScriptWriteInputSchema,
  type AutomationPrepare,
  type RoutineScriptAuthor,
  type RoutineScriptCopy,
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
  runsProjectScript,
  scriptsDir,
  setStoreAutoPush,
  storeCommitCount,
  storeFileAt,
  storeFiles,
  storeGitStatus,
  storeHistory,
  storeProjectKey,
  writeStoreFile,
} from '../automations/script-store.ts';
import { pinPrepare } from '../automations/prepare.ts';
import type { PrepareLifecycle } from '../automations/prepare-lifecycle.ts';
import type { AutomationDefinition } from '../automations/types.ts';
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
  scriptBaseRef: (project: ProjectContext) => Promise<string>;
  lifecycle: PrepareLifecycle;
  otherProject: (projectId: string) => Promise<ProjectContext | undefined>;
  /** The project's folder in the store. */
  projectKey: (project: ProjectContext) => Promise<string>;
  onChanged?: (project: ProjectContext, automationId: string, revision: number) => void;
}

/** Project scope and the automations gate are mounted ahead of this family in server.ts. */
export function routineScriptsRoutes(deps: RoutineScriptsRouteDeps) {
  const { scriptWritesAllowed, scriptBaseRef, lifecycle, otherProject } = deps;
  const scripts = deps;
  return new Hono<{ Variables: { project: ProjectContext } }>()
    .get('/routine-scripts', queryZodValidator(z.object({ fresh: z.string().optional() })), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      const project = c.get('project');
      const key = storeProjectKey(await scripts.projectKey(project));
      const routines = project.automationStore.list().filter((a) => a.prepare).map((a) => ({
        id: a.id, name: a.name, enabled: a.enabled, refs: prepareScriptRefs(a.prepare!.run, project.root),
      }));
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
        if (author.kind === 'you') {
          for (const automation of project.automationStore.list()) {
            if (!automation.prepare?.pins || !routineScriptRefs(automation.prepare.run).includes(path)) continue;
            await saveRoutine(project, automation, await repin(project, automation.prepare, automation.projects));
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
      if (!automation?.prepare) return c.json({ error: 'This routine runs no script.' }, 404);
      const found = await copiesOf(project, automation.prepare.run);
      return c.json(found ?? { path: '', copies: [] }, 200);
    })
    .post('/routine-scripts/restore', jsonZodValidator(routineScriptRestoreInputSchema.extend({ id: z.string().min(1).max(200) })), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: 'Restore a script from the cockpit.' }, 409);
      const project = c.get('project');
      const { id, copyId } = c.req.valid('json');
      const automation = project.automationStore.get(id);
      if (!automation?.prepare) return c.json({ error: 'This routine runs no script.' }, 404);
      const found = await copiesOf(project, automation.prepare.run);
      const copy = found?.copies.find((x) => x.id === copyId);
      if (!found || !copy) return c.json({ error: 'That copy is no longer there.' }, 409);
      try {
        let prepare: AutomationPrepare = automation.prepare;
        if (isStorePath(found.path)) await writeStoreFile(found.path, copy.content, { kind: 'you', label: 'you' }, `Restore ${found.path.split('/').pop()} from ${copy.ref.slice(0, 12)}`);
        else prepare = (await adoptPrepareScripts(prepare, { root: project.root, project: await scripts.projectKey(project), author: { kind: 'you', label: 'you' }, copy })).prepare;
        const next = automation.prepare.pins ? await repin(project, prepare, automation.projects) : prepare;
        const saved = await saveRoutine(project, automation, next);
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
        if (!automation?.prepare || !runsProjectScript(automation.prepare.run, project.root)) { result.failed.push({ id, error: 'Nothing to move.' }); continue; }
        try {
          const adopted = await adoptPrepareScripts(automation.prepare, { root: project.root, project: key, author: { kind: 'you', label: 'you' } });
          if (!adopted.moved.length) { result.failed.push({ id, error: `Missing with no copy: ${adopted.missing.join(', ')}` }); continue; }
          const next = automation.prepare.pins ? await repin(project, adopted.prepare, automation.projects) : adopted.prepare;
          await saveRoutine(project, automation, next);
          result.moved.push({ id, paths: adopted.moved });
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
      return c.json(await gitReply(await pushStore()), 200);
    })
    .post('/routine-scripts/git/pull', async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: 'Pull from the cockpit.' }, 409);
      return c.json(await gitReply(await pullStore()), 200);
    })
    .put('/routine-scripts/git/settings', jsonZodValidator(routineScriptGitSettingsInputSchema), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      await setStoreAutoPush(c.req.valid('json').autoPush);
      return c.json(await gitReply({ ok: true }), 200);
    });

  async function gitReply(result: { ok: boolean; error?: string }) {
    const git = await storeGitStatus();
    return { ok: result.ok, ...(result.error ? { error: result.error } : {}), ...(git ? { git } : {}) };
  }

  /** Pin a script as it is now, in every project the routine covers (the user approved it by acting). */
  async function repin(project: ProjectContext, prepare: AutomationPrepare, projects: readonly string[] | undefined): Promise<AutomationPrepare> {
    const own = await pinPrepare(prepare, project.root, prepare.cwd === 'worktree' ? await scriptBaseRef(project) : undefined);
    const others = (projects ?? []).filter((id) => id !== project.id);
    if (!others.length) return own;
    const pinsByProject: Record<string, NonNullable<AutomationPrepare['pins']>> = {};
    for (const id of others) {
      const target = await otherProject(id);
      if (!target) throw new Error(`Project ${id} is not available to approve the script there.`);
      pinsByProject[id] = (await pinPrepare(prepare, target.root, prepare.cwd === 'worktree' ? await scriptBaseRef(target) : undefined)).pins ?? [];
    }
    return { ...own, pinsByProject };
  }

  async function saveRoutine(project: ProjectContext, automation: AutomationDefinition, prepare: AutomationPrepare) {
    const { id, revision, createdAt, updatedAt, ...rest } = automation;
    void createdAt; void updatedAt;
    const saved = project.automationStore.update(id, revision, { ...rest, prepare });
    lifecycle.abort(project.automationStore.dataDir, id);
    scripts.onChanged?.(project, saved.id, saved.revision);
    return saved;
  }

  /** The first missing script a command runs, with the copies that could replace it. */
  async function copiesOf(project: ProjectContext, run: string): Promise<{ path: string; copies: RoutineScriptCopy[] } | undefined> {
    const refs = prepareScriptRefs(run, project.root);
    const ref = refs.find((r) => !r.exists) ?? refs.find((r) => r.kind === 'project');
    if (!ref) return undefined;
    if (ref.kind === 'project') return { path: ref.path, copies: await findScriptCopies(project.root, ref.path) };
    const copies: RoutineScriptCopy[] = [];
    for (const commit of await storeHistory(ref.path, 10)) {
      const file = await storeFileAt(ref.path, commit.sha);
      if (file && !copies.some((x) => x.content === file.content)) {
        copies.push({ id: `store:${commit.sha}`, source: 'history', ref: commit.sha, at: commit.at, sha256: createHash('sha256').update(file.content).digest('hex'), size: Buffer.byteLength(file.content), content: file.content });
      }
    }
    return { path: ref.path, copies };
  }
}

export type RoutineScriptsRoutes = ReturnType<typeof routineScriptsRoutes>;
