import type { SwitchRunAgentInput, WorkflowAgentSwitch } from '@open-mercato/cezar-contract';
import { stepKind } from '../workflows/types.ts';
import { RUNNER_IDS, type RunnerId } from '../core/agent-runner.ts';
import type { AgentAccountStore } from '../workspace/agent-accounts.ts';
import { selectProfile, type ResolvedAgentProfile } from '../workspace/agent-profiles.ts';
import type { RunRecord } from './store.ts';

export type RunAccountBinding = {
  agentProfileAddedAt?: string;
  agentProfileIncarnation?: string;
};

export function runAccountBinding(profile: Pick<ResolvedAgentProfile, 'addedAt' | 'apiKeyIncarnation'> | undefined): RunAccountBinding {
  return {
    agentProfileAddedAt: profile?.addedAt,
    agentProfileIncarnation: profile?.apiKeyIncarnation,
  };
}

export function matchesRunAccountBinding(binding: RunAccountBinding | undefined, profile: ResolvedAgentProfile): boolean {
  if (binding?.agentProfileIncarnation !== undefined) {
    return profile.apiKeyAccount === true && binding.agentProfileIncarnation === profile.apiKeyIncarnation;
  }
  return binding?.agentProfileAddedAt === undefined || binding.agentProfileAddedAt === profile.addedAt;
}

/** Only enrollment identity belongs on the run. Ordinary logins keep project defaults. */
export function selectedAccountIdentity(
  accounts: AgentAccountStore, repoRoot: string, runner: RunnerId, profileId?: string,
): (RunAccountBinding & { runner: RunnerId; agentProfile: string }) | undefined {
  const profile = selectProfile(accounts, { provider: runner, repoRoot, profileId });
  if (!profile.apiKeyAccount) return undefined;
  const { agentProfileAddedAt, agentProfileIncarnation } = runAccountBinding(profile);
  return { runner, agentProfile: profile.id, agentProfileAddedAt, agentProfileIncarnation };
}

type AgentPin = { runner?: RunnerId; model?: string; reasoningEffort?: string };
type WorkflowSwitchInput = Pick<SwitchRunAgentInput, 'runner' | 'model' | 'reasoningEffort'> & RunAccountBinding & {
  agentProfile: string;
};

export function workflowAgentSwitch(
  run: RunRecord,
  from: RunnerId,
  target: WorkflowSwitchInput,
  defaultRunner: RunnerId,
  /** False when agent models are locked: an earlier override's model must not carry over. */
  keepModels = true,
): WorkflowAgentSwitch {
  const previous = run.agentSwitch?.workflowSelection;
  const original = previous?.original ?? {
    runner: run.runner ?? defaultRunner,
    agentProfile: run.agentProfile,
    ...(run.agentProfileAddedAt !== undefined ? { agentProfileAddedAt: run.agentProfileAddedAt } : {}),
    ...(run.agentProfileIncarnation !== undefined ? { agentProfileIncarnation: run.agentProfileIncarnation } : {}),
    model: run.model,
    reasoningEffort: run.reasoningEffort,
  };
  const overrides = { ...previous?.overrides };
  for (const slot of ['unpinned', ...RUNNER_IDS] as const) {
    const old = overrides[slot];
    const effective = old?.runner ?? (slot === 'unpinned' ? original.runner : slot);
    if (effective !== from) continue;
    const keepsRunner = keepModels && effective === target.runner;
    overrides[slot] = {
      runner: target.runner,
      agentProfile: target.agentProfile,
      ...(target.agentProfileAddedAt !== undefined ? { agentProfileAddedAt: target.agentProfileAddedAt } : {}),
      ...(target.agentProfileIncarnation !== undefined ? { agentProfileIncarnation: target.agentProfileIncarnation } : {}),
      model: target.model === undefined ? (keepsRunner ? old?.model : null) : target.model || null,
      reasoningEffort: target.reasoningEffort ?? (keepsRunner && target.model === undefined ? old?.reasoningEffort : null),
    };
  }
  return { original, overrides };
}

/** Resolve a node against the original task defaults and its own switch, if any. */
export function switchedWorkflowAgent(run: RunRecord, pin: AgentPin) {
  const plan = run.agentSwitch?.workflowSelection;
  if (!plan) {
    // Older records applied the selected agent to every node.
    return run.agentSwitch?.workflow && run.runner
      ? {
        runner: run.runner, model: run.model, reasoningEffort: run.reasoningEffort, agentProfile: run.agentProfile,
        agentProfileAddedAt: run.agentProfileAddedAt, agentProfileIncarnation: run.agentProfileIncarnation, replaced: true,
      }
      : undefined;
  }
  const { original, overrides } = plan;
  const runner = pin.runner ?? original.runner;
  const override = overrides[pin.runner ?? 'unpinned'];
  const usesTaskDefaults = runner === original.runner;
  const model = pin.model ?? (usesTaskDefaults ? original.model : undefined);
  const reasoningEffort = pin.reasoningEffort ?? (usesTaskDefaults ? original.reasoningEffort : undefined);
  const account = override ?? (usesTaskDefaults ? original : undefined);
  return {
    runner: override?.runner ?? runner,
    agentProfile: account?.agentProfile,
    agentProfileAddedAt: account?.agentProfileAddedAt,
    agentProfileIncarnation: account?.agentProfileIncarnation,
    model: override?.model === undefined ? model : override.model ?? undefined,
    reasoningEffort: override?.reasoningEffort === undefined ? reasoningEffort : override.reasoningEffort ?? undefined,
    replaced: Boolean(override),
  };
}

/** The agent a switch replaces, including a workflow pin the task itself did not request. */
export function taskAgentSelection(run: RunRecord, defaultRunner: RunnerId = 'claude') {
  let live = run.status === 'queued' ? undefined : run.steps.find((step) => step.id === run.currentStepId && step.backend);
  if (!live && run.status !== 'queued') {
    // Repair turns and graph loops can run outside the order of the stored steps.
    for (const step of run.steps) {
      if (step.backend && (step.startedAt ?? '') >= (live?.startedAt ?? '')) live = step;
    }
  }
  const queuedWorkflow = run.status === 'queued'
    && !run.agentSwitch?.checkRepair
    && !run.steps.some((step) => step.status === 'pending' && step.id.startsWith('continue-'));
  const definition = live ? run.workflowDef?.steps.find((step) => step.id === live.id)
    : queuedWorkflow ? run.workflowDef?.steps.find((step) => step.id === run.graphState?.cursor && stepKind(step) === 'agent')
      ?? run.workflowDef?.steps.find((step) => stepKind(step) === 'agent') : undefined;
  const planned = definition && switchedWorkflowAgent(run, definition);
  if (planned && (!live?.backend || planned.runner === live.backend)) {
    const recordedOtherAccount = live?.profileId !== undefined && live.profileId !== planned.agentProfile;
    return {
      ...planned,
      agentProfile: live?.profileId ?? planned.agentProfile,
      ...(recordedOtherAccount ? runAccountBinding(undefined) : {}),
      actualModel: live?.actualModel,
    };
  }
  const taskRunner = run.runner ?? defaultRunner;
  const runner = live?.backend ?? definition?.runner ?? taskRunner;
  const usesTaskAgent = runner === taskRunner;
  const usesBoundAccount = usesTaskAgent && (live?.profileId === undefined || live.profileId === run.agentProfile);
  return {
    runner,
    agentProfile: live?.profileId ?? (usesTaskAgent ? run.agentProfile : undefined),
    agentProfileAddedAt: usesBoundAccount ? run.agentProfileAddedAt : undefined,
    agentProfileIncarnation: usesBoundAccount ? run.agentProfileIncarnation : undefined,
    model: live?.model ?? definition?.model ?? (usesTaskAgent ? run.model : undefined),
    reasoningEffort: live?.reasoningEffort ?? definition?.reasoningEffort ?? (usesTaskAgent ? run.reasoningEffort : undefined),
    actualModel: live?.actualModel ?? (usesTaskAgent ? run.actualModel : undefined),
  };
}
