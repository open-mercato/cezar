import { realpathSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { Hono } from 'hono';
import {
  harnessAcceptContestedInputSchema,
  harnessCouncilDecisionInputSchema,
  harnessInvocationParamSchema,
  harnessProbeInputSchema,
  harnessReviewActionInputSchema,
  runIdParamSchema,
} from '@open-mercato/cezar-contract';
import { loadConfig } from '../config.ts';
import type { ProviderId } from '../core/provider-auth.ts';
import { readHarnessFsEntry } from '../fs-read.ts';
import { pinWorktreeGitDir, resolveTrustedGitDir, verifyWorktreeGitPointer } from '../git-pin.ts';
import { remoteDefaultBranch, staleBaseNote } from '../git-worktree.ts';
import { canonicalizeAdvisorRefs } from '../harness/advisor-identity.ts';
import { harnessArtifactDir } from '../harness/driver.ts';
import { verifyHarnessHandoff } from '../harness/handoff.ts';
import { councilDecisionDetail, readLedger, saveLedger } from '../harness/ledger.ts';
import { probeKey, type ModelProber } from '../harness/probe.ts';
import { createProjectProber } from '../harness/probe-transports.ts';
import { requestHarnessReviewAction } from '../harness/review-actions.ts';
import { harnessReviewProjection } from '../harness/review-state.ts';
import { runnerEquivalentOf } from '../harness/reviewer-binding.ts';
import { loadAgenticConfig, resolveHarnessRuntimeInfo } from '../harness/runtime.ts';
import { harnessProfileFor, type HarnessStage } from '../harness/types.ts';
import type { RunRecord } from '../runs/store.ts';
import type { ProjectContext } from './project-context.ts';
import { providersRequiredByHarness, type ProviderAccountScope } from './provider-action-gate.ts';
import { jsonZodValidator, paramZodValidator } from './validators.ts';
import { lifecycleError, withWorktreeMutation } from './worktree-lifecycle.ts';

type ProjectApiEnv = { Variables: { project: ProjectContext } };

const harnessPublishBlockReason = (run: RunRecord, read: ReturnType<typeof readLedger>): string | null => {
  if (!['review', 'done'].includes(run.status)) {
    return 'stage-only: this harness run has not reached its review gate — publishing stays yours after review';
  }
  if (read.status === 'missing') {
    return 'harness recovery state is missing — publishing is blocked until the ledger is restored';
  }
  if (read.status === 'corrupt') {
    return `harness recovery state is corrupt — publishing is blocked: ${read.error}`;
  }
  if (read.status === 'unsupported') {
    return `harness recovery state uses unsupported version ${String(read.version)} — update cezar before publishing`;
  }
  if (read.ledger.stage.status !== 'staged') {
    return 'stage-only: the harness has not produced a verified staged handoff';
  }
  if (read.ledger.outcome.status === 'ready') return null;
  if (read.ledger.outcome.status === 'contested') {
    const accepted =
      read.ledger.outcome.acceptedAt &&
      read.ledger.outcome.acceptedBy === 'user' &&
      read.ledger.outcome.acceptanceReason &&
      read.ledger.decisions.some(
        (decision) =>
          decision.kind === 'accept-contested' &&
          decision.by === 'user' &&
          decision.at === read.ledger.outcome.acceptedAt &&
          decision.detail === read.ledger.outcome.acceptanceReason,
      );
    if (accepted) return null;
    return `harness review is contested — explicitly accept the unresolved findings with a reason before publishing: ${read.ledger.outcome.blockingReasons.join('; ')}`;
  }
  return `harness outcome is ${read.ledger.outcome.status} — publishing requires a verified ready outcome or an explicitly accepted contested outcome${
    read.ledger.outcome.blockingReasons.length > 0
      ? `: ${read.ledger.outcome.blockingReasons.join('; ')}`
      : ''
  }`;
};

const verifyStagedHarness = (project: ProjectContext, run: RunRecord, stage: HarnessStage) => {
  const pin = stage.publishPin;
  const worktree = run.worktreePath;
  if (!pin) throw new Error('This handoff needs a new verification. Open Review and choose Verify final fixes.');
  if (!worktree || run.branch !== pin.branch || project.manager.isActive(run.id)) {
    throw new Error('The reviewed worktree must be available and idle before publishing.');
  }
  const gitDir = resolveTrustedGitDir(project.root, worktree);
  if (!gitDir || !verifyWorktreeGitPointer(worktree, gitDir).ok) throw new Error('The reviewed worktree could not be verified.');
  pinWorktreeGitDir(worktree, gitDir);
  try {
    return { worktree, pin, ...verifyHarnessHandoff(worktree, pin) };
  } catch {
    throw new Error('The reviewed handoff changed. Open Review and choose Verify final fixes before publishing.');
  }
};

// Call inside the worktree mutation lock so a review action cannot invalidate the approval
// between reading the ledger and using the approved Git objects.
export const checkHarnessPublication = (project: ProjectContext, runId: string) => {
  const run = project.store.getRun(runId);
  if (!run) throw new Error('Task no longer exists');
  if (!run.harness) return undefined;
  const read = readLedger(project.dataDir, runId);
  const reason = harnessPublishBlockReason(run, read);
  if (reason || read.status !== 'valid') throw new Error(reason ?? 'The review snapshot is unavailable.');
  return { ...verifyStagedHarness(project, run, read.ledger.stage), stage: read.ledger.stage };
};

const HARNESS_ARTIFACT_CHAR_CAP = 400_000;
const HARNESS_ARTIFACT_READ_MAX_BYTES = 8 * 1024 * 1024;

export const MULTI_MODEL_DISABLED_ERROR =
  'Multi-model runs are disabled for this cezar instance. Start it with CEZ_MULTI_MODEL=1 to enable them for every project.';

export function createHarnessRoutes(
  providerActionError: (required: readonly ProviderId[], scope: ProviderAccountScope) => Promise<string | null>,
  harnessProber?: ModelProber,
) {
  return new Hono<ProjectApiEnv>()
    .get('/harness/status', async (c) => {
      const { root: repoRoot } = c.get('project');
      const [agentic, cezarConfig, remoteDefault] = await Promise.all([
        loadAgenticConfig(repoRoot),
        loadConfig(repoRoot),
        remoteDefaultBranch(repoRoot).catch(() => null),
      ]);
      const rawModels =
        (agentic.agentHarness?.models as Record<string, unknown> | undefined) ?? {};
      const models = [
        {
          id: 'claude',
          family: 'anthropic',
          model: 'host app',
          adapter: 'host',
          roles: ['host', 'reviewer'],
        },
        ...Object.entries(rawModels).map(([id, raw]) => {
          const model = (raw ?? {}) as {
            family?: unknown;
            model?: unknown;
            adapter?: unknown;
            roles?: unknown;
          };
          const sameAs = runnerEquivalentOf(raw);
          return {
            id,
            ...(typeof model.family === 'string' ? { family: model.family } : {}),
            ...(typeof model.model === 'string' ? { model: model.model } : {}),
            ...(typeof model.adapter === 'string' ? { adapter: model.adapter } : {}),
            roles: Array.isArray(model.roles)
              ? model.roles.filter((role): role is string => typeof role === 'string')
              : [],
            ...(sameAs ? { sameAs } : {}),
          };
        }),
      ];
      const note = cezarConfig.baseBranch
        ? staleBaseNote(cezarConfig.baseBranch, remoteDefault)
        : null;
      return c.json({
        // Feature flag (off by default). The status stays readable either way —
        // it only reads config files — so Settings can explain the gate.
        enabled: cezarConfig.multiModel,
        configured: agentic.agentHarness !== undefined,
        models,
        base: {
          configured: cezarConfig.baseBranch ?? null,
          remoteDefault: remoteDefault?.branch ?? null,
          stale: Boolean(note),
          ...(note ? { note } : {}),
        },
        runtime: await resolveHarnessRuntimeInfo(repoRoot),
      });
    })

    .post('/harness/probe', jsonZodValidator(harnessProbeInputSchema), async (c) => {
      const body = c.req.valid('json');
      const { root: repoRoot } = c.get('project');
      // Probing spawns live provider transports — gated with run starts, unlike
      // the read-only status above.
      if (!(await loadConfig(repoRoot)).multiModel) {
        return c.json({ error: MULTI_MODEL_DISABLED_ERROR }, 409);
      }
      const agentic = await loadAgenticConfig(repoRoot);
      const profile = harnessProfileFor(body.roles);
      const canonical = canonicalizeAdvisorRefs(
        body.roles.reviewers,
        (agentic.agentHarness?.models ?? {}) as Record<string, unknown>,
      );
      if (!canonical.ok) {
        return c.json({ profile, ready: false, reason: canonical.error, models: [] });
      }
      const refs = [body.roles.orchestrator, body.roles.implementer, ...canonical.refs];
      // A disabled provider is a settings fact: probing it was a live, billed call the user had
      // turned off, answered `ready`.
      const providersBlocked = await providerActionError(
        providersRequiredByHarness({ roles: body.roles }),
        { repoRoot },
      );
      if (providersBlocked) return c.json({ profile, ready: false, reason: providersBlocked, models: [] });
      const prober =
        harnessProber ??
        (await createProjectProber({ repoRoot, advisors: agentic.agentHarness?.models ?? {} }));
      const verdicts = await prober.probeAll(refs);
      const seen = new Set<string>();
      const models = refs.flatMap((ref) => {
        const key = probeKey(ref);
        if (seen.has(key)) return [];
        seen.add(key);
        const id = ref.runner === 'claude' && !ref.model ? 'claude' : key;
        const verdict = verdicts.get(key);
        return [
          {
            id,
            family: ref.runner === 'harness' ? ref.family : ref.runner,
            binding:
              ref.runner === 'harness'
                ? `council · ${ref.model}`
                : `${ref.runner} · ${ref.model || 'default model'}`,
            roles: [] as string[],
            readiness:
              verdict?.status === 'ready'
                ? ('ready' as const)
                : verdict?.status === 'failed'
                  ? ('failed' as const)
                  : ('unknown' as const),
            ...(verdict?.detail !== undefined ? { readinessDetail: verdict.detail } : {}),
          },
        ];
      });
      const ready = models.every((model) => model.readiness === 'ready');
      return c.json({
        profile,
        ready,
        ...(!ready ? { reason: 'one or more required model bindings could not be verified' } : {}),
        models,
      });
    })

    .get('/runs/:id/harness', paramZodValidator(runIdParamSchema), (c) => {
      const { dataDir, store } = c.get('project');
      const { id } = c.req.valid('param');
      const run = store.getRun(id);
      if (!run) return c.json({ error: 'not found' }, 404);
      const snapshotSeq = store.eventHighWaterMark(id);
      const read = readLedger(dataDir, id);
      if (read.status === 'missing') {
        return c.json({ error: 'no harness ledger for this run' }, 404);
      }
      if (read.status === 'corrupt') {
        return c.json({ error: `harness ledger is corrupt: ${read.error}` }, 409);
      }
      if (read.status === 'unsupported') {
        return c.json(
          { error: `harness ledger version ${String(read.version)} is not supported` },
          409,
        );
      }
      return c.json({ ...harnessReviewProjection(read.ledger, run.worktreePath ?? c.get('project').root), snapshotSeq });
    })

    .post('/runs/:id/harness/review-action', paramZodValidator(runIdParamSchema), jsonZodValidator(harnessReviewActionInputSchema), async (c) => {
      const project = c.get('project');
      const { id } = c.req.valid('param');
      try {
        const result = await withWorktreeMutation(project, id, () => requestHarnessReviewAction(project, id, c.req.valid('json')), Boolean(project.store.getRun(id)?.harness));
        if (!result.ok) return c.json({ error: result.error }, result.status);
        return c.json(result.value);
      } catch (error) { return lifecycleError(c, error); }
    })

    .get('/runs/:id/harness/invocations/:invocationId', paramZodValidator(harnessInvocationParamSchema), (c) => {
      const { dataDir, store } = c.get('project');
      const { id } = c.req.valid('param');
      if (!store.getRun(id)) return c.json({ error: 'not found' }, 404);
      const read = readLedger(dataDir, id);
      if (read.status !== 'valid') {
        return c.json({ error: 'no harness ledger for this run' }, 404);
      }
      const invocation = read.ledger.invocations.find(
        (entry) => entry.id === c.req.valid('param').invocationId,
      );
      if (!invocation) return c.json({ error: 'no such invocation' }, 404);

      const artifactRoot = resolve(harnessArtifactDir(dataDir, id));
      const readArtifact = (path: string | undefined): string | null => {
        if (!path) return null;
        const full = resolve(path);
        if (full !== artifactRoot && !full.startsWith(`${artifactRoot}${sep}`)) return null;
        try {
          // agent-output/ is model-writable: its directories must resolve inside the artifact root,
          // then one no-follow, non-blocking, bounded read — a FIFO there hung the server and a
          // symlink served any host file.
          const realRoot = realpathSync(artifactRoot);
          const parent = realpathSync(dirname(full));
          if (parent !== realRoot && !parent.startsWith(`${realRoot}${sep}`)) return null;
          const entry = readHarnessFsEntry(full, HARNESS_ARTIFACT_READ_MAX_BYTES);
          if (entry.kind !== 'file') return null;
          if (entry.content === null) return `… artifact too large to show (${entry.stat.size} bytes)`;
          const text = entry.content.toString('utf8');
          return text.length > HARNESS_ARTIFACT_CHAR_CAP
            ? `${text.slice(0, HARNESS_ARTIFACT_CHAR_CAP)}\n\n… truncated (${text.length} characters total)`
            : text;
        } catch {
          return null;
        }
      };

      return c.json({
        id: invocation.id,
        ...(invocation.reviewerId !== undefined ? { reviewerId: invocation.reviewerId } : {}),
        role: invocation.role,
        phaseId: invocation.phaseId,
        status: invocation.status,
        attempt: invocation.attempt,
        binding: invocation.binding,
        ...(invocation.startedAt !== undefined ? { startedAt: invocation.startedAt } : {}),
        ...(invocation.endedAt !== undefined ? { endedAt: invocation.endedAt } : {}),
        ...(invocation.durationMs !== undefined ? { durationMs: invocation.durationMs } : {}),
        ...(invocation.error !== undefined ? { error: invocation.error } : {}),
        prompt: readArtifact(invocation.promptPath),
        result: readArtifact(invocation.artifactPath),
      });
    })

    .post(
      '/runs/:id/harness/accept-contested',
      paramZodValidator(runIdParamSchema),
      jsonZodValidator(harnessAcceptContestedInputSchema),
      async (c) => {
        const project = c.get('project');
        const { dataDir, store, manager } = project;
        const { id } = c.req.valid('param');
        const body = c.req.valid('json');
        const candidate = store.getRun(id);
        if (!candidate) return c.json({ error: 'not found' }, 404);
        if (!candidate.harness) return c.json({ error: 'run is not a harness run' }, 409);
        const accept = async () => {
          const run = store.getRun(id);
          if (!run) return c.json({ error: 'not found' }, 404);
          const read = readLedger(dataDir, id);
          if (read.status !== 'valid') {
            return c.json(
              {
                error:
                  read.status === 'missing'
                    ? 'no harness ledger for this run'
                    : read.status === 'corrupt'
                      ? `harness ledger is corrupt: ${read.error}`
                      : `harness ledger version ${String(read.version)} is not supported`,
              },
              409,
            );
          }
          if (read.ledger.outcome.status !== 'contested') {
            return c.json({ error: 'harness outcome is not contested' }, 409);
          }
          const pendingSpec = read.ledger.outcome.pendingDecision;
          if (pendingSpec?.kind === 'spec') {
            if (read.ledger.stage.status !== 'pending' || run.status !== 'failed') {
              return c.json(
                { error: 'specification risk can be accepted only while implementation is paused' },
                409,
              );
            }
            const at = new Date().toISOString();
            const previousOutcome = read.ledger.outcome;
            const decisionStart = read.ledger.decisions.length;
            read.ledger.decisions.push({
              at,
              kind: 'spec.accept',
              by: 'user',
              detail:
                pendingSpec.gate === 'council'
                  ? `council:${pendingSpec.round}`
                  : `pre-implement:${pendingSpec.round}`,
            });
            read.ledger.decisions.push({
              at,
              kind: 'spec.accept.reason',
              by: 'user',
              detail: body.reason,
            });
            read.ledger.outcome = { status: 'pending', blockingReasons: [] };
            saveLedger(dataDir, id, read.ledger);
            const resumed = manager.continueRun(id);
            if (!resumed.ok) {
              read.ledger.decisions.splice(decisionStart);
              read.ledger.outcome = previousOutcome;
              saveLedger(dataDir, id, read.ledger);
              return c.json(
                { error: `acceptance recorded but the run could not resume: ${resumed.error}` },
                409,
              );
            }
            store.appendEvent(id, {
              type: 'harness.outcome.updated',
              outcome: read.ledger.outcome,
            });
            return c.json({
              outcome: read.ledger.outcome,
              decisions: read.ledger.decisions,
              resumed: true,
            });
          }
          if (run.status !== 'review' || read.ledger.stage.status !== 'staged') {
            return c.json(
              { error: 'contested risk can be accepted only at the final staged review gate' },
              409,
            );
          }
          verifyStagedHarness(project, run, read.ledger.stage);
          const at = new Date().toISOString();
          read.ledger.outcome = {
            ...read.ledger.outcome,
            acceptedAt: at,
            acceptedBy: 'user',
            acceptanceReason: body.reason,
          };
          read.ledger.decisions.push({
            at,
            kind: 'accept-contested',
            by: 'user',
            detail: body.reason,
          });
          read.ledger.stage.prBody = [
            read.ledger.stage.prBody ?? '',
            '',
            `Risk accepted by the user at ${at}: ${body.reason}`,
          ]
            .filter(Boolean)
            .join('\n');
          saveLedger(dataDir, id, read.ledger);
          store.appendEvent(id, {
            type: 'harness.outcome.updated',
            outcome: read.ledger.outcome,
          });
          return c.json({ outcome: read.ledger.outcome, decisions: read.ledger.decisions });
        };
        try { return await withWorktreeMutation(project, id, accept, true); }
        catch (error) { return lifecycleError(c, error); }
      },
    )

    .post(
      '/runs/:id/harness/council-decision',
      paramZodValidator(runIdParamSchema),
      jsonZodValidator(harnessCouncilDecisionInputSchema),
      async (c) => {
        const { dataDir, store, manager } = c.get('project');
        const { id } = c.req.valid('param');
        const run = store.getRun(id);
        if (!run) return c.json({ error: 'not found' }, 404);
        if (!run.harness) return c.json({ error: 'run is not a harness run' }, 409);
        const body = c.req.valid('json');
        const read = readLedger(dataDir, id);
        if (read.status !== 'valid') {
          return c.json(
            {
              error:
                read.status === 'missing'
                  ? 'no harness ledger for this run'
                  : read.status === 'corrupt'
                    ? `harness ledger is corrupt: ${read.error}`
                    : `harness ledger version ${String(read.version)} is not supported`,
            },
            409,
          );
        }
        const pending = read.ledger.outcome.pendingDecision;
        if (read.ledger.outcome.status !== 'blocked' || pending?.kind !== 'council') {
          return c.json({ error: 'this run has no council decision to make' }, 409);
        }
        // The pause survives a resume until the council re-runs: a second click while the run is
        // live bought every failed reviewer another paid attempt, or waived quorum.
        if ((run.status !== 'failed' && run.status !== 'cancelled') || manager.isActive(id)) {
          return c.json({ error: 'the run is already resuming — decide again only if it pauses' }, 409);
        }
        if (body.action === 'proceed' && !pending.canProceed) {
          return c.json(
            { error: 'every reviewer failed — there is nothing to proceed with; retry instead' },
            409,
          );
        }
        read.ledger.decisions.push({
          at: new Date().toISOString(),
          kind: `council.${body.action}`,
          by: 'user',
          detail: councilDecisionDetail(pending),
        });
        saveLedger(dataDir, id, read.ledger);
        const resumed = manager.continueRun(id);
        if (!resumed.ok) {
          // An unapplied decision must not count later: a retry would buy an attempt the user
          // was told failed, a proceed would waive quorum.
          read.ledger.decisions.pop();
          saveLedger(dataDir, id, read.ledger);
          return c.json({ error: `the run could not resume, so the decision was not recorded: ${resumed.error}` }, 409);
        }
        store.appendEvent(id, {
          type: 'note',
          message:
            body.action === 'retry'
              ? `council decision: retry the failed reviewer(s) — ${pending.failed.map((failure) => failure.label).join(', ')}`
              : `council decision: proceed with the ${pending.completedCount} completed reviewer(s), ignoring ${pending.failed.map((failure) => failure.label).join(', ')}`,
        });
        return c.json({ resumed: true, decisions: read.ledger.decisions });
      },
    );
}
