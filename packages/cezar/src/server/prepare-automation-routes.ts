import { basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
<<<<<<< HEAD
import { PREPARE_TIMEOUT_DEFAULT_SEC, prepareTryInputSchema } from '@open-mercato/cezar-contract';
import { judgePrepare, prepareEnv, prepareFilesNow, preparePlace, preparePrompt, runPrepareProcess } from '../automations/prepare.ts';
=======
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
>>>>>>> ed9b271 (fix(automations): save a prepare script's full output when the prompt gets a shortened copy (#3088))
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

/** Project scope and the automations gate are mounted ahead of this family in server.ts. */
export function prepareAutomationRoutes(
  scriptWritesAllowed: () => boolean,
  scriptBaseRef: (project: ProjectContext) => Promise<string>,
  lifecycle: PrepareLifecycle,
  /** Another covered project's context, for a routine across projects (spec 2026-12-16 § 5). */
  otherProject: (projectId: string) => Promise<ProjectContext | undefined> = async () => undefined,
) {
  return new Hono<{ Variables: { project: ProjectContext } }>()
    // "Try it" (spec 2026-12-15-automation-prepare-scripts): run a prepare command now, show the
    // verdict and the prompt the agent would get, launch nothing. Local cockpit only.
    .post('/automations/prepare/try', jsonZodValidator(prepareTryInputSchema), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: 'Try the script from the local cockpit or your terminal.' }, 409);
      const project = c.get('project');
      const { prepare, prompt, automationId } = c.req.valid('json');
      const store = project.automationStore;
      const definition = automationId ? store.get(automationId) : undefined;
      if (automationId && !definition) return c.json({ error: 'Automation not found.' }, 404);
      const scratchId = `try-${randomUUID()}`;
      const id = definition?.id ?? scratchId;
      const name = definition?.name ?? 'Try it';
      const dataDir = store.dataDir;
      const now = new Date().toISOString();
      const lease = definition ? store.acquirePrepareLease(id, { occurrenceAt: now, trigger: 'manual', preview: true }) : undefined;
      if (definition && !lease) return c.json({ error: 'A script is already preparing for this automation. Try again when it finishes.' }, 409);
      const timeoutSec = Math.min(prepare.timeoutSec ?? PREPARE_TIMEOUT_DEFAULT_SEC, PREPARE_TRY_TIMEOUT_SEC);
      return lifecycle.run(store, definition, async signal => {
        let place: Awaited<ReturnType<typeof preparePlace>> | undefined;
        let scratch: Awaited<ReturnType<typeof preparePreviewState>> | undefined;
        try {
          signal.throwIfAborted();
          const state = definition ? store.state(id) : undefined;
          scratch = await preparePreviewState(dataDir, scratchId);
          if (definition) await copyPrepareState(dataDir, id, scratch.dir, signal);
          place = await preparePlace(project.root, dataDir, prepare.cwd, () => scriptBaseRef(project));
          signal.throwIfAborted();
          if (lease && !lease.isValid()) return c.json({ error: 'The script preview lost its execution lease.' }, 409);
          const result = await runPrepareProcess({
            command: prepare.run, cwd: place.dir, timeoutSec, signal,
            env: prepareEnv({ prepare, automationId: id, automationName: name, occurrenceAt: now, lastRunAt: state?.lastRunAt,
              lastWorkAt: state?.lastWorkAt, projectDir: project.root, stateDir: scratch.dir }),
          });
          signal.throwIfAborted();
          const outcome = judgePrepare({ ...prepare, timeoutSec }, result);
          const rendered = outcome.agentStarts && prompt?.trim() ? tryPrompt(prompt, outcome.context, basename(project.root), name, now) : undefined;
          return c.json({
            verdict: outcome.verdict, agentStarts: outcome.agentStarts, exitCode: result.exitCode, timedOut: result.timedOut,
            durationMs: result.durationMs, stdout: outcome.display.stdout, stderr: outcome.display.stderr,
            ...(outcome.summary ? { summary: outcome.summary } : {}),
            ...(rendered ? { prompt: rendered } : {}),
          });
        } catch (error) {
          if (signal.aborted) return c.json({ error: 'The script preview was stopped.' }, 409);
          return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
        } finally {
          try { await place?.cleanup(); }
          finally { await scratch?.cleanup(); }
        }
      }).finally(() => lease?.release());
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
        const others = prepare ? (automation.projects ?? []).filter((id) => id !== project.id) : [];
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
