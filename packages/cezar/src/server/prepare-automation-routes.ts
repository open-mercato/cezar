import { basename } from 'node:path';
import { Hono } from 'hono';
import { PREPARE_TIMEOUT_DEFAULT_SEC, prepareTryInputSchema } from '@open-mercato/cezar-contract';
import { judgePrepare, prepareEnv, prepareFilesNow, preparePlace, preparePrompt, prepareStateDir, runPrepareProcess } from '../automations/prepare.ts';
import { collectSecretValues } from '../core/secret-redaction.ts';
import type { ProjectContext } from './project-context.ts';
import { jsonZodValidator } from './validators.ts';

/** "Try it" never holds a request open longer than this, whatever the automation's own timeout. */
const PREPARE_TRY_TIMEOUT_SEC = 300;

/** The prompt "Try it" shows: the template filled as a scheduled run would fill it. */
function tryPrompt(template: string, context: Parameters<typeof preparePrompt>[1], project: string, now: string): string {
  const values: Record<string, string> = { date: now.slice(0, 10), time: now.slice(11, 16), project, automation: 'this automation' };
  return preparePrompt(template, context, (key, whole) => values[key] ?? whole);
}

/** Prepare scripts (spec 2026-12-15-automation-prepare-scripts § Safety). */
export const SCRIPT_REMOTE_REFUSAL = 'Prepare scripts run commands on this computer: create, change and enable them in the local cockpit.';
/** Sent by `cez automation` when an agent (a task or a manager) runs it. A guard rail, not a boundary. */
export const AGENT_HEADER = 'x-cez-agent';
export const fromAgent = (value: string | undefined) => Boolean(value?.trim());

/** Project scope and the automations gate are mounted ahead of this family in server.ts. */
export function prepareAutomationRoutes(scriptWritesAllowed: () => boolean, scriptBaseRef: (project: ProjectContext) => Promise<string>) {
  return new Hono<{ Variables: { project: ProjectContext } }>()
    // "Try it" (spec 2026-12-15-automation-prepare-scripts): run a prepare command now, show the
    // verdict and the prompt the agent would get, launch nothing. Local cockpit only.
    .post('/automations/prepare/try', jsonZodValidator(prepareTryInputSchema), async (c) => {
      if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: 'Try the script from the local cockpit or your terminal.' }, 409);
      const project = c.get('project');
      const { prepare, prompt } = c.req.valid('json');
      const dataDir = project.automationStore.dataDir;
      const timeoutSec = Math.min(prepare.timeoutSec ?? PREPARE_TIMEOUT_DEFAULT_SEC, PREPARE_TRY_TIMEOUT_SEC);
      let place: Awaited<ReturnType<typeof preparePlace>>;
      try { place = await preparePlace(project.root, dataDir, prepare.cwd, () => scriptBaseRef(project)); }
      catch (error) { return c.json({ error: error instanceof Error ? error.message : String(error) }, 400); }
      try {
        const now = new Date().toISOString();
        const result = await runPrepareProcess({
          command: prepare.run, cwd: place.dir, timeoutSec,
          env: prepareEnv({ prepare, automationId: 'try', automationName: 'Try it', occurrenceAt: now, projectDir: project.root, stateDir: prepareStateDir(dataDir, 'try') }),
        });
        const outcome = judgePrepare({ ...prepare, timeoutSec }, result, collectSecretValues());
        const rendered = outcome.agentStarts && prompt?.trim() ? tryPrompt(prompt, outcome.context, basename(project.root), now) : undefined;
        return c.json({
          verdict: outcome.verdict, agentStarts: outcome.agentStarts, exitCode: result.exitCode, timedOut: result.timedOut,
          durationMs: result.durationMs, stdout: outcome.display.stdout, stderr: outcome.display.stderr,
          ...(outcome.summary ? { summary: outcome.summary } : {}),
          ...(rendered ? { prompt: rendered } : {}),
        });
      } finally { await place.cleanup(); }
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
        return c.json({ files: prepare ? await prepareFilesNow(prepare, project.root, ref) : [] });
      } catch {
        return c.json({ error: 'Could not read the repository files for this prepare script.' }, 409);
      }
    });
}
