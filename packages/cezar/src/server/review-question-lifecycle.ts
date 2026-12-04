import { githubReviewPrRef, isReviewPreview, questionKey, reviewRunPrPin, type ManagerMessage, type QuestionClosed, type QuestionPreview, type RunRecord, type TaskAskRecord } from '@open-mercato/cezar-contract';
import { isGithubHost } from '../github-hosts.ts';
import { openAsk, prRefs, type AskMessage } from '../managers/questions.ts';
import { isReviewQuestion, readTaskDrafts, taskDraftReference } from '../runs/task-drafts.ts';
import type { RunStore } from '../runs/store.ts';
import { prRemoteMatch } from '../workflows/pr-checkout.ts';
import { fetchGithubRefStatus, githubReadsMocked, readExactPrStatus } from './forge/github.ts';

type Pr = NonNullable<ReturnType<typeof githubReviewPrRef>>;
type Project = { id: string; root: string; runs: () => readonly RunRecord[] };
type Scope = { managerId: string; goalId?: string };
type TaskProject = { id: string; root: string; dataDir: string };
type Card = Pick<AskMessage['ask'], 'about' | 'preview'>;
const prKey = (pr: Pr | undefined) => pr?.url.toLowerCase();

function declaredPrMatches(card: Card, pr: Pr) {
  return (card.about ?? []).every((ref) => !('pr' in ref) || ref.pr === pr.number);
}

/** Prefer the reviewed export or referenced PR to a PR the task filed for its own branch. */
function runPr(run: RunRecord) {
  const reviewed = run.workflow === 'review-pr' ? run.graphState?.outputs?.checkout?.reviewedPrUrl : undefined;
  return githubReviewPrRef((typeof reviewed === 'string' ? reviewed : undefined) ?? run.referencedPullRequestUrl ?? run.pullRequestUrl);
}

function taskPr(run: RunRecord, preview: QuestionPreview, projectId: string) {
  if (preview.report && preview.report !== `${projectId}/${run.id}`) return undefined;
  const pin = reviewRunPrPin(run);
  const recorded = runPr(run);
  const requested = githubReviewPrRef(preview.prUrl);
  if ((preview.prUrl && !requested) || (requested && recorded && prKey(requested) !== prKey(recorded))) return undefined;
  const pr = recorded ?? requested;
  if (!pr || (pin && pin.number !== pr.number) || (!recorded && !(pin && 'repo' in pin && pin.repo))) return undefined;
  if (pin && 'repo' in pin && pin.repo && pin.repo.toLowerCase() !== `${pr.owner}/${pr.repo}`.toLowerCase()) return undefined;
  return pr;
}

async function matchesRemote(root: string, pr: Pr): Promise<boolean> {
  return isGithubHost(pr.host) && (await prRemoteMatch(root, pr))?.viaAlias === false;
}

/** Accept a fresh answer for the exact URL. A cached close can be invalidated by a reopen. */
async function confirmedEnd(root: string, pr: Pr, askedAt: string): Promise<QuestionClosed | undefined> {
  const asked = Date.parse(askedAt);
  const now = Date.now();
  if (!Number.isFinite(asked) || asked > now) return undefined;
  const previous = readExactPrStatus(root, pr);
  const maxAge = previous?.status === 'closed' || previous?.status === 'merged' ? 5_000 : 25_000;
  const checkedAfter = Math.max(asked, now - maxAge);
  const result = await fetchGithubRefStatus(root, { prs: [pr.number] }, pr, checkedAfter);
  const observed = readExactPrStatus(root, pr);
  if (!result.available || !observed || observed.checkedAt < checkedAfter
      || result.prs[pr.number] !== observed.status || prKey(githubReviewPrRef(observed.url)) !== prKey(pr)
      || (observed.status !== 'merged' && observed.status !== 'closed')) return undefined;
  return { reason: 'pr-ended', at: new Date().toISOString(), detail: `PR #${pr.number} ${observed.status}` };
}

function openReview(message: ManagerMessage): message is AskMessage {
  return openAsk(message) && !message.streaming && !message.reviewPublishReceipt && isReviewQuestion(message.ask);
}

export function createReviewQuestionLifecycle(deps: {
  projects: (scope: Scope) => Promise<readonly Project[]>;
  decorate: (managerId: string, messages: readonly AskMessage[]) => Promise<AskMessage[]>;
  currentMessage: (scope: Scope, id: string) => ManagerMessage | undefined;
  closeMessage: (scope: Scope, id: string, closed: QuestionClosed) => ManagerMessage | undefined;
  taskReceiptPending: (projectId: string, key: string) => boolean;
}) {
  const taskReceiptPending = (project: TaskProject, run: RunRecord, ask: TaskAskRecord) =>
    deps.taskReceiptPending(project.id, questionKey({ kind: 'task', projectId: project.id, runId: run.id, requestId: ask.requestId }));

  async function taskClosure(project: TaskProject, run: RunRecord, ask: TaskAskRecord) {
    const preview = ask.preview ?? await readTaskDrafts(project.id, project.dataDir, run, ask);
    if (!preview || !isReviewPreview(preview)) return undefined;
    const pr = taskPr(run, preview, project.id);
    if (!pr || !declaredPrMatches(ask, pr) || !await matchesRemote(project.root, pr)) return undefined;
    const closed = await confirmedEnd(project.root, pr, ask.askedAt);
    if (!closed) return undefined;
    return { closed, preview, pr };
  }

  async function task(project: TaskProject & { store: RunStore }, run: RunRecord): Promise<void> {
    if (githubReadsMocked() || run.archived) return;
    await Promise.allSettled((run.asks ?? []).filter((ask) => !ask.closed && isReviewQuestion(ask)).map(async (ask) => {
      const ended = await taskClosure(project, run, ask);
      if (!ended) return;
      const latest = project.store.getRun(run.id);
      if (!latest || latest.archived || latest.createdAt !== run.createdAt
          || prKey(taskPr(latest, ended.preview, project.id)) !== prKey(ended.pr)
          || taskReceiptPending(project, run, ask)) return;
      project.store.closeTaskAsks(run.id, (candidate: TaskAskRecord) => candidate === ask, ended.closed);
    }));
  }

  /** Show the withdrawal on a read-only index snapshot. The live task read persists it. */
  async function coldTask(project: TaskProject, run: RunRecord): Promise<RunRecord> {
    if (githubReadsMocked() || run.archived || !run.asks?.some((ask) => !ask.closed && isReviewQuestion(ask))) return run;
    const asks = await Promise.all(run.asks.map(async (ask) => {
      if (ask.closed || !isReviewQuestion(ask)) return ask;
      const ended = await taskClosure(project, run, ask).catch(() => undefined);
      return ended && !taskReceiptPending(project, run, ask) ? { ...ask, stale: undefined, closed: ended.closed } : ask;
    }));
    return { ...run, asks };
  }

  async function target(projects: readonly Project[], message: AskMessage, decorated: AskMessage) {
    const preview = decorated.ask.preview;
    if (!preview || !isReviewPreview(preview)) return undefined;
    const exact = githubReviewPrRef(preview.prUrl);
    if (preview.prUrl && !exact) return undefined;
    const reports = new Set((message.ask.about ?? []).flatMap((ref) => 'task' in ref ? [ref.task] : []));
    if (preview.report) reports.add(preview.report);
    const linked = taskDraftReference(message.ask);
    if (linked) reports.add(`${linked.projectId}/${linked.runId}`);
    if (reports.size > 1) return undefined;
    const report = reports.values().next().value;
    if (report) {
      const [projectId, runId, extra] = report.split('/');
      if (!projectId || !runId || extra !== undefined) return undefined;
      const project = projects.find((entry) => entry.id === projectId);
      const run = project?.runs().find((entry) => entry.id === runId);
      const pr = run && !run.archived && taskPr(run, preview, projectId);
      if (project && run && pr && declaredPrMatches(message.ask, pr) && await matchesRemote(project.root, pr)) {
        return { project, pr, createdAt: run.createdAt };
      }
      return undefined;
    }
    if (!exact || !declaredPrMatches(message.ask, exact)) return undefined;
    const pinned = new Set(prRefs(message.text).filter((ref) => ref.number === exact.number).map((ref) => ref.projectId));
    const possible = projects.filter((project) => !pinned.size || pinned.has(project.id));
    const matches = (await Promise.all(possible.map(async (project) => await matchesRemote(project.root, exact) ? project : undefined))).filter(Boolean);
    return matches.length === 1 && matches[0] ? { project: matches[0], pr: exact, createdAt: undefined } : undefined;
  }

  async function messages(scope: Scope, rows: readonly ManagerMessage[]): Promise<Map<string, ManagerMessage>> {
    const closedMessages = new Map<string, ManagerMessage>();
    const candidates = rows.filter(openReview);
    if (!candidates.length || githubReadsMocked()) return closedMessages;
    try {
      const [projects, decorated] = await Promise.all([deps.projects(scope), deps.decorate(scope.managerId, candidates)]);
      await Promise.allSettled(candidates.map(async (message, index) => {
        const draft = decorated[index] ?? message;
        const found = await target(projects, message, draft);
        if (!found) return;
        const closed = await confirmedEnd(found.project.root, found.pr, message.at);
        if (!closed) return;
        const latest = await target(await deps.projects(scope), message, draft);
        if (!latest || latest.project.id !== found.project.id || latest.project.root !== found.project.root
            || latest.createdAt !== found.createdAt || prKey(latest.pr) !== prKey(found.pr)) return;
        const current = deps.currentMessage(scope, message.id);
        if (!current || !openReview(current) || JSON.stringify(current.ask) !== JSON.stringify(message.ask)
            || current.at !== message.at || current.seq !== message.seq) return;
        const written = deps.closeMessage(scope, message.id, closed);
        if (written) closedMessages.set(message.id, written);
      }));
    } catch { /* An unverified target leaves the question open. */ }
    return closedMessages;
  }

  return { task, coldTask, messages };
}
