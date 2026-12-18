/** Dependency-free leaf: shared by skill provisioning and Windows worktree cleanup (#2557). */

/** Claude Code (and OpenCode) read `.claude/skills`; Codex, Cursor and OpenCode read `.agents/skills`. */
export const PROVISION_SKILL_DIRS = ['.claude/skills', '.agents/skills'] as const;

/** First line of the self-ignoring `.gitignore` cezar writes into a skills dir. */
export const TASK_SKILL_IGNORE_MARK = '# cezar: skills installed for this task, not part of the repository';

/** In a copied skill dir: `<sha256>  <path>` per file cezar wrote, so an untouched copy is not the user's work. */
export const SKILL_COPY_MANIFEST = '.cezar-files';
