/**
 * What agents may run with a code host's CLI. One table per forge feeds the manager's shell policy,
 * a workflow's read-only grant and Codex's restricted shell, so the lists cannot drift apart.
 */
export const GITHUB_AGENT_TOOLS = {
  cli: 'gh',
  /** Groups and verbs that only read, for a manager. */
  managerReads: {
    pr: ['view', 'list', 'diff', 'checks', 'status'],
    issue: ['view', 'list'],
    run: ['view', 'list'],
    release: ['view', 'list'],
    repo: ['view'],
  },
  managerSearches: ['code', 'commits', 'issues', 'prs', 'repos'],
  /** Writes a manager leaves to a task or a proposal card. */
  managerDenied: [
    'gh pr merge', 'gh pr review', 'gh pr comment', 'gh pr edit', 'gh pr close', 'gh pr ready',
    'gh issue comment', 'gh issue edit', 'gh issue close', 'gh workflow run', 'gh run rerun',
  ],
  /** Prefixes a read-only task step may run, whatever flags follow. */
  taskReads: ['gh pr view', 'gh pr diff', 'gh pr checks', 'gh pr list', 'gh issue view', 'gh issue list', 'gh repo view'],
} as const;

/** Read-only for a task step on any forge. */
const GIT_READS = ['git status', 'git ls-files', 'git rev-parse', 'git merge-base'] as const;

export const TASK_READ_PREFIXES = [...GITHUB_AGENT_TOOLS.taskReads, ...GIT_READS] as const;
