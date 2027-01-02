/**
 * The `cez-manager` command words, in one place: the CLI dispatches on them, and turn stats read
 * them to tell routing from lookups (spec 2026-11-21-manager-short-sessions-and-memory § 2.3).
 */

export const MANAGER_COMMANDS = ['status', 'attention', 'tasks', 'prs', 'task', 'workflows', 'merge', 'automation', 'job', 'propose-action', 'propose-split', 'propose-handoff', 'rename', 'memory', 'history', 'goal', 'watch'] as const;
export const MANAGER_TASK_SUBCOMMANDS = ['create', 'files', 'log', 'say', 'switch', 'cancel', 'retry', 'follow', 'unfollow', 'needs-you', 'retrying', 'clear-call'] as const;
export const MANAGER_JOB_SUBCOMMANDS = ['add', 'list', 'run', 'remove'] as const;
export const MANAGER_WATCH_SUBCOMMANDS = ['add', 'list', 'remove'] as const;
export const MANAGER_MEMORY_SUBCOMMANDS = ['list', 'show', 'compact', 'set', 'remove'] as const;
export const MANAGER_GOAL_SUBCOMMANDS = ['create', 'list', 'link', 'unlink', 'routine', 'tasks', 'task', 'item', 'color', 'propose-completion', 'propose-cleanup'] as const;
/** `cez automation`'s own subcommands, which `cez-manager automation` passes through. */
export const MANAGER_AUTOMATION_SUBCOMMANDS = ['create', 'add', 'report', 'run', 'update', 'check', 'list', 'show', 'enable', 'pause', 'delete', 'export', 'import', 'schema'] as const;

type Command = (typeof MANAGER_COMMANDS)[number];

/** Each command's subcommands; a command missing here takes none. */
export const MANAGER_SUBCOMMANDS: Partial<Record<Command, readonly string[]>> = {
  task: MANAGER_TASK_SUBCOMMANDS,
  job: MANAGER_JOB_SUBCOMMANDS,
  memory: MANAGER_MEMORY_SUBCOMMANDS,
  goal: MANAGER_GOAL_SUBCOMMANDS,
  automation: MANAGER_AUTOMATION_SUBCOMMANDS,
  watch: MANAGER_WATCH_SUBCOMMANDS,
};

/** What acts on cezar or hands work on; every other command word only reads. `true`: the command
 *  itself acts; a set: those subcommands act. */
export const MANAGER_ROUTES: Partial<Record<Command, true | ReadonlySet<string>>> = {
  merge: true,
  'propose-action': true,
  'propose-split': true,
  'propose-handoff': true,
  rename: true,
  task: new Set(['create', 'say', 'switch', 'follow', 'unfollow', 'cancel', 'retry', 'needs-you', 'retrying', 'clear-call']),
  job: new Set(['add', 'run', 'remove']),
  memory: new Set(['set', 'remove']),
  watch: new Set(['add', 'remove']),
  goal: new Set(['create', 'link', 'unlink', 'routine', 'task', 'item', 'color', 'propose-completion', 'propose-cleanup']),
  automation: new Set(['create', 'add', 'report', 'run', 'update', 'enable', 'pause', 'delete', 'import']),
};

export const isManagerCommand = (word: string): word is Command => (MANAGER_COMMANDS as readonly string[]).includes(word);
