/**
 * PR/issue-number extraction from a task prompt (spec 2026-07-17-task-auto-naming,
 * step 0): the always-available programmatic layer under the LLM namer. Pure and
 * synchronous — it runs inline at `startRun` and its result both prefixes the
 * heuristic title and cross-checks the namer's structured output (the regex wins
 * every disagreement).
 */
import { CHANGE_PATH, ISSUE_PATH, type ForgeKind } from '@open-mercato/cezar-contract';

export interface TaskRefs {
  prNumber?: number;
  issueNumber?: number;
  /** A number present in the task whose kind (PR vs issue) is not determinable —
   *  a bare `469` argument or a plain `#469`. Still usable as a title prefix. */
  ambiguousNumber?: number;
}

export const MAX_REF = 10_000_000; // sanity bound — GitHub numbers are far below this

function num(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n < MAX_REF ? n : undefined;
}

/** Past this, a run of URL characters is a pasted blob. The URL patterns are quadratic on one. */
const MAX_URL_RUN = 512;

const REPO_LINK = String.raw`(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+(?::\d+)?\/[\w.-]+\/[\w.-]+`;
const CHANGE_LINK = new RegExp(String.raw`${REPO_LINK}${CHANGE_PATH}(\d+)`, 'i');
const ISSUE_LINK = new RegExp(String.raw`${REPO_LINK}${ISSUE_PATH}(\d+)`, 'i');
const MERGE_REQUEST_WORD = /\b(?:merge\s+request|mr)(?:\s+[#!]?\s*|[#!]\s*)(\d+)\b/gi;

/** GitHub's reference extractor and namer must ignore an MR number even when written as MR #12. */
export function taskReferenceText(task: string, forge?: ForgeKind): string {
  return forge === 'gitlab' ? task : task.replace(MERGE_REQUEST_WORD, ' ');
}

/** The URL patterns only span these characters, so no match crosses a run. */
function urlNumber(text: string, pattern: RegExp): string | undefined {
  for (const [run] of text.matchAll(/[\w.:/-]+/g)) {
    if (run.length > MAX_URL_RUN) continue;
    const found = pattern.exec(run);
    if (found) return found[1];
  }
  return undefined;
}

/** First match wins per kind, scanning the whole prompt. */
export function extractTaskRefs(task: string, forge?: ForgeKind): TaskRefs {
  const refs: TaskRefs = {};
  const text = taskReferenceText(task ?? '', forge);

  // 1. Explicit URLs — the strongest signal.
  refs.prNumber = num(urlNumber(text, CHANGE_LINK));
  refs.issueNumber = num(urlNumber(text, ISSUE_LINK));

  // 2. Worded references — covers the GitHub-tab templates verbatim
  //    ("Address GitHub pull request #N", "Fix GitHub issue #N") and free text
  //    ("pr 437", "PR#437", "review pull request 437", "issue #12"), plus GitLab's
  //    "Address GitLab merge request !N" / "MR !N", whose URLs the link patterns do not read.
  if (refs.prNumber === undefined) {
    const pr = /\b(?:pull\s+request|pr)\s*(?:#\s*)?(\d+)|\b(?:merge\s+request|mr)(?:\s+[#!]?\s*|[#!]\s*)(\d+)\b/i.exec(text);
    if (pr) refs.prNumber = num(pr[1] ?? pr[2]);
  }
  if (refs.issueNumber === undefined) {
    const issue = /\bissue\s*(?:#\s*)?(\d+)/i.exec(text);
    if (issue) refs.issueNumber = num(issue[1]);
  }

  // 3. A task that IS a number — the argument-only skill invocation (`469`).
  if (refs.prNumber === undefined && refs.issueNumber === undefined) {
    const bare = /^\s*#?(\d+)\s*$/.exec(text);
    if (bare) refs.ambiguousNumber = num(bare[1]);
    else {
      // 4. Last resort: the first `#N` anywhere.
      const hash = /#(\d+)\b/.exec(text);
      if (hash) refs.ambiguousNumber = num(hash[1]);
    }
  }
  return refs;
}

/** The single number worth prefixing a title with, strongest kind first. */
export function titleRefNumber(refs: TaskRefs): number | undefined {
  return refs.prNumber ?? refs.issueNumber ?? refs.ambiguousNumber;
}

/**
 * Skill-aware disambiguation for a bare number: `469` handed to a *-review-pr
 * skill is a PR; handed to a *-fix-issue skill it is an issue. Only upgrades
 * `ambiguousNumber` — explicit URL/worded matches are never overridden.
 */
export function refineTaskRefs(refs: TaskRefs, skillName?: string): TaskRefs {
  if (refs.ambiguousNumber === undefined || !skillName) return refs;
  const name = skillName.toLowerCase();
  if (/(^|\W)pr(\W|$)|pull-?request/.test(name)) {
    return { ...refs, prNumber: refs.prNumber ?? refs.ambiguousNumber, ambiguousNumber: undefined };
  }
  if (name.includes('issue')) {
    return { ...refs, issueNumber: refs.issueNumber ?? refs.ambiguousNumber, ambiguousNumber: undefined };
  }
  return refs;
}
