const LEGACY_MERGE_TITLE = /^merged?\s+(?:(?:pr|pull request)\s*(?:#\s*)?|#)(\d+)\b(?:\s*[:–—-])?\s*/i;
const TITLE_PREFIX = /^(?:(?:(?:feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(?:\([^)]*\))?!?:|(?:merged?|draft|wip|failed)\s*[:–—-])\s*)+/i;
const GENERIC_TITLE = /^\(?(?:t|task(?: from \d+ attachments?)?|untitled(?: task)?|review|(?:merged? )?(?:pr|pull request)|merged?)\)?$/i;
const TITLE_LIMIT = 60;

/** Drop Markdown emphasis marks at both ends; a loop, since an unanchored `[*_`]+$` is quadratic. */
function stripEmphasis(text: string): string {
  const marks = '*_`';
  let start = 0;
  let end = text.length;
  while (start < end && marks.includes(text[start]!)) start++;
  while (end > start && marks.includes(text[end - 1]!)) end--;
  return text.slice(start, end);
}

/** The PR number in the old automatic titles, used only to match an existing goal task. */
export function legacyGoalChecklistPrNumber(title: string): number | undefined {
  const number = LEGACY_MERGE_TITLE.exec(title.trim())?.[1];
  return number ? Number(number) : undefined;
}

/** Pick the first useful source and reduce it to one line of outcome text. */
export function goalChecklistOutcome(sources: readonly (string | undefined)[], prNumber?: number): string | undefined {
  for (const source of sources) {
    let title = source?.trim().split(/\r?\n/, 1)[0]?.trim();
    if (!title) continue;
    title = stripEmphasis(title.replace(/^(?:#{1,6}\s+|[-*]\s+)/, ''))
      .replace(TITLE_PREFIX, '')
      .replace(LEGACY_MERGE_TITLE, '')
      .replace(TITLE_PREFIX, '');
    // Task titles can lead with a bare reference number (the task table's compact format).
    if (prNumber !== undefined) title = title.replace(new RegExp(`^${prNumber}\\s*[:–—-]\\s*`), '');
    // Review-only task names say what to do with the PR, without describing the change.
    if (/^(?:(?:re-?)?review|fix review|shepherd)\s+(?:(?:pr|pull request)\s*(?:#?\d+\b|$)|#\d+\b)/i.test(title)) continue;
    title = title
      .replace(/https?:\/\/[^\s)]+\/(?:pull|merge_requests)\/\d+[^\s)]*/gi, '')
      .replace(/\(\s*(?:(?:pr|pull request)\s*#?\s*|#)\d+\s*\)/gi, '')
      .replace(/\b(?:pr|pull request)\s*#?\s*\d+\b|#\d+\b/gi, '')
      .replace(/\s+/g, ' ')
      .replace(/^[\s:–—-]+|[\s:–—-]+$/g, '')
      .trim();
    if (!/\p{L}/u.test(title) || GENERIC_TITLE.test(title) || /^\/[\w-]+$/.test(title)) continue;
    const characters = Array.from(title);
    if (characters.length <= TITLE_LIMIT) return title;
    const clipped = characters.slice(0, TITLE_LIMIT).join('');
    const wordEnd = clipped.lastIndexOf(' ');
    return (wordEnd >= TITLE_LIMIT - 12 && characters[TITLE_LIMIT] !== ' ' ? clipped.slice(0, wordEnd) : clipped).trimEnd();
  }
  return undefined;
}

export function goalChecklistTitle(sources: readonly (string | undefined)[], prNumber?: number): string {
  return goalChecklistOutcome(sources, prNumber) ?? 'Complete goal work';
}

type ChecklistTask = { title: string; taskOutcome?: string; prNumber?: number; prTitle?: string; prUrl?: string };

/** Use a title from the same project/PR group, whose tasks can include reviewers. */
export function goalPrChecklistTitle(goalTitle: string | undefined, main: ChecklistTask, group: readonly ChecklistTask[]): string {
  const url = main.prUrl ?? group.find((task) => task.prUrl)?.prUrl;
  const titles = group.filter((task) => task.prUrl === url).map((task) => task.prTitle);
  return goalChecklistTitle([main.prTitle, ...titles, main.taskOutcome, main.title, goalTitle], main.prNumber);
}
