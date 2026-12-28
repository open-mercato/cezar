import { githubReviewPrRef, isReviewPreview, questionKey, reviewRunPrPin, type ManagerMessage, type QuestionClosed, type QuestionPreview, type QuestionPrEnded, type RunRecord, type TaskAskRecord } from '@open-mercato/cezar-contract';
import { isKnownGithubHost } from '../workspace/forge-setting.ts';
import { openAsk, prRefs, type AskMessage } from '../managers/questions.ts';
import { isReviewQuestion, readTaskDrafts, taskDraftReference } from '../runs/task-drafts.ts';
import type { RunStore } from '../runs/store.ts';
import { prRemoteMatch } from '../workflows/pr-checkout.ts';
import { FORGE_REF_STATUS_MAX, forgeReadsMocked, forgeStatuses } from './forge/index.ts';

type Pr = NonNullable<ReturnType<typeof githubReviewPrRef>>;
type Project = { id: string; root: string; runs: () => readonly RunRecord[] };
type Scope = { managerId: string; goalId?: string };
type TaskProject = { id: string; root: string; dataDir: string };
type Card = Pick<AskMessage['ask'], 'about' | 'preview'>;
const prKey = (pr: Pr | undefined) => pr?.url.toLowerCase();
const repoKey = (root: string, pr: Pr) => `${root}\0${`${pr.host}/${pr.owner}/${pr.repo}`.toLowerCase()}`;
type Withdrawal = { closed: QuestionClosed; prEnded?: QuestionPrEnded };
export type ColdReviewState = { prEnded: QuestionPrEnded } | { closed: QuestionClosed };
/** Key of a cold task ask's read-time state. */
export const coldAskKey = (runId: string, ask: Pick<TaskAskRecord, 'requestId' | 'askedAt'>) => `${runId}\0${ask.requestId}\0${ask.askedAt}`;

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

/** GitHub/GHE, including an SSH host alias of that host. Another forge leaves the card as it is. */
async function matchesRemote(root: string, pr: Pr): Promise<boolean> {
  return isKnownGithubHost(pr.host) && !!(await prRemoteMatch(root, pr));
}

/** A cached close is re-read before it withdraws a card, since a closed PR can be reopened. */
const CLOSED_CONFIRM_MS = 30_000;
/** Review cards re-read an open PR once a minute: a cached answer up to this old is accepted even
 *  after the chips' 15 s TTL, so frequent listings do not re-query GitHub per open review. */
const OPEN_CONFIRM_MS = 60_000;

/**
 * How fresh a status must be to settle this ask. A merge is final, so a merged answer is never
 * re-read: forcing one on every listing ran `gh api graphql` per poll per surface, and every few
 * seconds for a merged PR whose card stays open in an unopened project.
 */
function checkedAfterOf(root: string, pr: Pr, askedAt: string, now: number): number | undefined {
  const asked = Date.parse(askedAt);
  if (!Number.isFinite(asked) || asked > now) return undefined;
  const status = forgeStatuses(root).exact(pr)?.status;
  if (status === 'merged') return asked;
  return Math.max(asked, now - (status === 'closed' ? CLOSED_CONFIRM_MS : OPEN_CONFIRM_MS));
}

/** Check the exact repository and require a fresh read before withdrawing a card. */
async function confirmedStatus(root: string, pr: Pr, askedAt: string) {
  const checkedAfter = checkedAfterOf(root, pr, askedAt, Date.now());
  if (checkedAfter === undefined) return undefined;
  const result = await forgeStatuses(root).refreshExact([pr.number], pr, { checkedAfter, acceptAgeMs: OPEN_CONFIRM_MS });
  const observed = forgeStatuses(root).exact(pr);
  return result.available && observed && observed.checkedAt >= checkedAfter
    && result.prs[pr.number] === observed.status && prKey(githubReviewPrRef(observed.url)) === prKey(pr) ? observed : undefined;
}

function withdrawal(pr: Pr, observed: Awaited<ReturnType<typeof confirmedStatus>>, reviewedHead?: string): Withdrawal | undefined {
  if (!observed) return undefined;
  const { status, headSha } = observed;
  const at = new Date().toISOString();
  if (status === 'merged' || status === 'closed') {
    return { closed: { reason: 'pr-ended', at, detail: `PR #${pr.number} ${status}` }, prEnded: { state: status } };
  }
  if (reviewedHead && headSha && reviewedHead.toLowerCase() !== headSha) {
    return { closed: { reason: 'expired', at, prHeadMoved: true, detail: `PR #${pr.number} moved to a new head` } };
  }
  return undefined;
}

const reviewedTaskHead = (run: RunRecord, preview: QuestionPreview) => preview.reviewHeadSha ?? reviewRunPrPin(run)?.headSha;
const openTaskReview = (ask: TaskAskRecord) => !ask.closed && ask.reviewPublication?.receipt.status !== 'posting';

/** One read-only GraphQL round-trip per repo, chunked at FORGE_REF_STATUS_MAX; `confirmedStatus` then reads the cache. */
async function prefetchStatuses(targets: ReadonlyArray<{ root: string; pr: Pr; askedAt: string }>): Promise<void> {
  const now = Date.now();
  const groups = new Map<string, { root: string; pr: Pr; checkedAfter: number; numbers: Set<number> }>();
  for (const target of targets) {
    const checkedAfter = checkedAfterOf(target.root, target.pr, target.askedAt, now);
    if (checkedAfter === undefined) continue;
    // Already fresh enough for this ask: the group's newest bound must not drag it along (a merged PR).
    if ((forgeStatuses(target.root).exact(target.pr)?.checkedAt ?? -Infinity) >= checkedAfter) continue;
    const key = repoKey(target.root, target.pr);
    const group = groups.get(key) ?? { root: target.root, pr: target.pr, checkedAfter, numbers: new Set<number>() };
    group.checkedAfter = Math.max(group.checkedAfter, checkedAfter);
    group.numbers.add(target.pr.number);
    groups.set(key, group);
  }
  await Promise.allSettled([...groups.values()].map(async (group) => {
    const numbers = [...group.numbers];
    for (let start = 0; start < numbers.length; start += FORGE_REF_STATUS_MAX) {
      await forgeStatuses(group.root).refreshExact(numbers.slice(start, start + FORGE_REF_STATUS_MAX), group.pr, { checkedAfter: group.checkedAfter, acceptAgeMs: OPEN_CONFIRM_MS })
        .catch(() => undefined);
    }
  }));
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

  async function reviewTarget(project: TaskProject, run: RunRecord, ask: TaskAskRecord) {
    const preview = ask.preview ?? await readTaskDrafts(project.id, project.dataDir, run, ask);
    if (!preview || !isReviewPreview(preview)) return undefined;
    const pr = taskPr(run, preview, project.id);
    if (!pr || !declaredPrMatches(ask, pr) || !isKnownGithubHost(pr.host)) return undefined;
    return { preview, pr };
  }

  /** Task asks whose PR ended or moved past the reviewed head, read in batches by repo. */
  async function staleAsks(project: TaskProject, runs: readonly RunRecord[]) {
    if (forgeReadsMocked()) return [];
    const open = runs.flatMap((run) => run.archived ? [] : (run.asks ?? [])
      .filter((ask) => openTaskReview(ask) && isReviewQuestion(ask)).map((ask) => ({ run, ask })));
    if (!open.length) return [];
    const resolved = await Promise.all(open.map(async (entry) => {
      const found = await reviewTarget(project, entry.run, entry.ask).catch(() => undefined);
      return found ? { ...entry, ...found } : undefined;
    }));
    const targets = resolved.filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);
    await prefetchStatuses(targets.map((entry) => ({ root: project.root, pr: entry.pr, askedAt: entry.ask.askedAt })));
    const ended = await Promise.all(targets.map(async (entry) => {
      const status = await confirmedStatus(project.root, entry.pr, entry.ask.askedAt).catch(() => undefined);
      const head = reviewedTaskHead(entry.run, entry.preview);
      const end = withdrawal(entry.pr, status, head);
      return end && !taskReceiptPending(project, entry.run, entry.ask) ? { ...entry, ...end, reviewedHead: head } : undefined;
    }));
    return ended.filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);
  }

  /** A resident project (live store): persist the withdrawal. */
  async function tasks(project: TaskProject & { store: RunStore }, runs: readonly RunRecord[]): Promise<void> {
    for (const entry of await staleAsks(project, runs)) {
      const latest = project.store.getRun(entry.run.id);
      if (!latest || latest.archived || latest.createdAt !== entry.run.createdAt
          || prKey(taskPr(latest, entry.preview, project.id)) !== prKey(entry.pr)
          || taskReceiptPending(project, entry.run, entry.ask)) continue;
      try {
        project.store.closeTaskAsks(entry.run.id, (candidate) =>
          candidate.requestId === entry.ask.requestId && candidate.askedAt === entry.ask.askedAt
          && openTaskReview(candidate) && JSON.stringify(candidate.preview) === JSON.stringify(entry.ask.preview)
          && (!entry.closed.prHeadMoved || reviewedTaskHead(latest, entry.preview) === entry.reviewedHead), entry.closed);
      } catch { /* one run's failure leaves its siblings to close */ }
    }
  }

  const task = (project: TaskProject & { store: RunStore }, run: RunRecord) => tasks(project, [run]);

  /** Report a cold task's state without opening its store. A later resident read persists it. */
  async function coldTasks(project: TaskProject, runs: readonly RunRecord[]): Promise<Map<string, ColdReviewState>> {
    return new Map((await staleAsks(project, runs)).map((entry) => [
      coldAskKey(entry.run.id, entry.ask), entry.prEnded ? { prEnded: entry.prEnded } : { closed: entry.closed },
    ]));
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
      if (project && run && pr && declaredPrMatches(message.ask, pr) && isKnownGithubHost(pr.host)) {
        return { project, pr, createdAt: run.createdAt };
      }
      return undefined;
    }
    if (!exact || !declaredPrMatches(message.ask, exact) || !isKnownGithubHost(exact.host)) return undefined;
    const pinned = new Set(prRefs(message.text).filter((ref) => ref.number === exact.number).map((ref) => ref.projectId));
    const possible = projects.filter((project) => !pinned.size || pinned.has(project.id));
    const matches = (await Promise.all(possible.map(async (project) => await matchesRemote(project.root, exact) ? project : undefined))).filter(Boolean);
    const owner = matches.length === 1 ? matches[0] : !matches.length && possible.length === 1 ? possible[0] : undefined;
    return owner ? { project: owner, pr: exact, createdAt: undefined } : undefined;
  }

  /** Manager chat owns its cards even when the reviewed project has no live run store. */
  async function messages(scope: Scope, rows: readonly ManagerMessage[]): Promise<Map<string, ManagerMessage>> {
    const updated = new Map<string, ManagerMessage>();
    const candidates = rows.filter(openReview);
    if (!candidates.length || forgeReadsMocked()) return updated;
    try {
      const [projects, decorated] = await Promise.all([deps.projects(scope), deps.decorate(scope.managerId, candidates)]);
      const resolved = await Promise.all(candidates.map(async (message, index) => {
        const draft = decorated[index] ?? message;
        const found = await target(projects, message, draft).catch(() => undefined);
        return found ? { message, draft, found } : undefined;
      }));
      const ready = resolved.filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);
      await prefetchStatuses(ready.map((entry) => ({ root: entry.found.project.root, pr: entry.found.pr, askedAt: entry.message.at })));
      await Promise.allSettled(ready.map(async ({ message, draft, found }) => {
        const observed = await confirmedStatus(found.project.root, found.pr, message.at);
        const closed = withdrawal(found.pr, observed, draft.ask.preview?.reviewHeadSha)?.closed;
        if (!closed) return;
        const latest = await target(await deps.projects(scope), message, draft);
        if (!latest || latest.project.id !== found.project.id || latest.project.root !== found.project.root
            || latest.createdAt !== found.createdAt || prKey(latest.pr) !== prKey(found.pr)) return;
        const current = deps.currentMessage(scope, message.id);
        if (!current || !openReview(current) || JSON.stringify(current.ask) !== JSON.stringify(message.ask)
            || current.at !== message.at || current.seq !== message.seq) return;
        const written = deps.closeMessage(scope, message.id, closed);
        if (written) updated.set(message.id, written);
      }));
    } catch { /* An unverified target leaves the question open. */ }
    return updated;
  }

  return { task, tasks, coldTasks, messages };
}
