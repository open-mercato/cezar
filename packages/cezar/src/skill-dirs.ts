/** Dependency-free leaf: shared by skill provisioning and Windows worktree cleanup (#2557). */

/** Claude Code (and OpenCode) read `.claude/skills`; Codex, Cursor and OpenCode read `.agents/skills`. */
export const PROVISION_SKILL_DIRS = ['.claude/skills', '.agents/skills'] as const;

/** Header line of cezar-owned `<skillsDir>/.gitignore` files provisioned into task worktrees. */
export const TASK_SKILL_IGNORE_MARK = '# cezar: skills installed for this task, not part of the repository';
