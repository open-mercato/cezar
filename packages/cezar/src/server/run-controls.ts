import type { AttachmentEntry, ContinueInput, ContinueResponse } from '@open-mercato/cezar-contract';
import type { ProviderId } from '../core/provider-auth.ts';
import { AGENT_MODELS_LOCKED_ERROR, agentModelsLocked } from '../core/agent-model-policy.ts';
import type { RunRecord } from '../runs/store.ts';
import { runAccountBinding } from '../runs/agent-selection.ts';
import { askAlreadyClosed, QUESTION_ALREADY_CLOSED } from '../runs/task-asks.ts';
import type { ResolvedAgentProfile } from '../workspace/agent-profiles.ts';
import type { PastedContent } from '../workflows/run.ts';
import type { ProjectContext } from './project-context.ts';
import { providerForExistingRun, recordedProfileFor, type ProviderAccountScope } from './provider-action-gate.ts';

export interface ContinueDependencies {
  providerActionError(required: readonly ProviderId[], scope: ProviderAccountScope): Promise<string | null>;
  resolveProfile(provider: ProviderId, profileId?: string): Promise<{ profile: ContinueProfile } | { error: string }>;
  /** The account a Continue without an explicit one is admitted on; absent = the run's own. */
  admissionProfile?(repoRoot: string, provider: ProviderId, profileId?: string): Promise<{ profile: ContinueProfile } | { error: string }>;
  resolveAttachments(entries: AttachmentEntry[] | undefined): PastedContent[] | string;
  /** HTTP leaves this absent; remote adapters revalidate after asynchronous gates. */
  beforeEffect?(): string | undefined;
  /** The user's own Continue, not one a manager forwarded: resets the low-disk retry cap. */
  userTurn?: boolean;
}
type ContinueProfile = Pick<ResolvedAgentProfile, 'id' | 'addedAt' | 'apiKeyIncarnation' | 'apiKeyAccount'>;

/** Receipt ownership remains with HTTP; every caller keeps the same engine/account checks. */
export async function continueUserRun(project: Pick<ProjectContext, 'root' | 'manager'>, run: RunRecord, input: ContinueInput, deps: ContinueDependencies):
Promise<{ status: 200; body: ContinueResponse } | { status: 400 | 409; body: { error: string | undefined } }> {
  if (askAlreadyClosed(run, input.askRequestId)) return { status: 409, body: { error: QUESTION_ALREADY_CLOSED } };
  if (agentModelsLocked(project.root) && (input.model?.trim() || input.reasoningEffort?.trim())) return { status: 409, body: { error: AGENT_MODELS_LOCKED_ERROR } };
  const provider = providerForExistingRun(run, input.runner);
  const sameRunner = provider === (run.runner ?? 'claude');
  const inheritedProfile = sameRunner ? run.agentProfile : undefined;
  const followsSession = sameRunner && !input.freshContext && input.agentProfile === undefined;
  const recordedProfile = followsSession ? recordedProfileFor(run, provider) : undefined;
  const admitted = input.agentProfile !== undefined
    ? await deps.resolveProfile(provider, input.agentProfile)
    : inheritedProfile === undefined && recordedProfile === undefined && deps.admissionProfile
      ? await deps.admissionProfile(project.root, provider)
      : undefined;
  const profile = admitted && 'profile' in admitted ? admitted.profile : undefined;
  const selectedProfile = input.agentProfile !== undefined || profile?.apiKeyAccount ? profile : undefined;
  const blocked = await deps.providerActionError([provider], {
    repoRoot: project.root,
    profileFor: () => selectedProfile?.id ?? input.agentProfile ?? recordedProfile ?? inheritedProfile,
  });
  if (blocked) return { status: 409, body: { error: blocked } };
  // A deleted account id answers 400 rather than reopening on another login (billing boundary).
  if (admitted && 'error' in admitted) return { status: 400, body: { error: admitted.error } };
  const images = deps.resolveAttachments(input.images);
  if (typeof images === 'string') return { status: 400, body: { error: images } };
  const refused = deps.beforeEffect?.();
  if (refused) return { status: 409, body: { error: refused } };
  const result = project.manager.continueRun(run.id, {
    text: input.text,
    images,
    runner: input.runner,
    model: input.model,
    reasoningEffort: input.reasoningEffort,
    agentProfile: selectedProfile?.id,
    ...runAccountBinding(selectedProfile),
    ...(input.freshContext ? { freshContext: true } : {}),
    // The user's own Continue: answers its card, or flags open cards as replied in chat.
    reply: input.askRequestId ? { askRequestId: input.askRequestId } : {},
    ...(deps.userTurn ? { userTurn: true } : {}),
  });
  return result.ok ? { status: 200, body: { continued: true } } : { status: 409, body: { error: result.error } };
}
