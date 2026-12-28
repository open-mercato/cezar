import type { Manager, ManagerCreateTaskInput, ManagerMessage, SayTaskDefaults } from '@open-mercato/cezar-contract';

/**
 * Say something's Options (item-7d3375): the runner, model and workflow the user chose for any task
 * a message's turn starts. They fill only what the manager left out, and a choice the workspace
 * cannot honor is dropped rather than refusing the task.
 */

/** The options with empty keys dropped; undefined when nothing is left. */
export function cleanTaskDefaults(defaults: SayTaskDefaults | undefined): SayTaskDefaults | undefined {
  if (!defaults) return undefined;
  const clean: SayTaskDefaults = {
    ...(defaults.runner ? { runner: defaults.runner } : {}),
    ...(defaults.model?.trim() ? { model: defaults.model.trim() } : {}),
    ...(defaults.workflow ? { workflow: defaults.workflow } : {}),
  };
  return Object.keys(clean).length ? clean : undefined;
}

/** The newest of the turn's user messages that carries options (a later message's choice wins). */
export function messagesTaskDefaults(messages: readonly (ManagerMessage | undefined)[]): SayTaskDefaults | undefined {
  for (const message of [...messages].reverse()) {
    if (message?.kind === 'user' && message.taskDefaults) return message.taskDefaults;
  }
  return undefined;
}

/** One line for the turn's prompt, so the manager leaves the flags out and cezar fills them. */
export function taskDefaultsNote(defaults: SayTaskDefaults | undefined): string {
  const parts = [defaults?.runner && `runner ${defaults.runner}`, defaults?.model && `model ${defaults.model}`, defaults?.workflow && `workflow ${defaults.workflow}`].filter(Boolean);
  if (!parts.length) return '';
  return `(The user set Options for any task this message starts: ${parts.join(', ')}. cezar applies them to \`task create\` when you leave out --runner, --model and --workflow; leave them out unless the user asks otherwise.)`;
}

/**
 * The task input with the options filled in where the manager left them out. A runner the workspace
 * does not allow for tasks is left out, and the model with it (it was picked for that runner).
 */
export function applyTaskDefaults(
  input: ManagerCreateTaskInput,
  defaults: SayTaskDefaults | undefined,
  manager: Pick<Manager, 'taskRunner' | 'taskAgents'>,
  readOnly: boolean,
): { input: ManagerCreateTaskInput; applied: string[] } {
  if (!defaults) return { input, applied: [] };
  const next: ManagerCreateTaskInput = { ...input };
  const applied: string[] = [];
  const pointed = input.runner !== undefined || input.agentProfile !== undefined;
  const runnerAllowed = (runner: string) => (manager.taskRunner === undefined || manager.taskRunner === runner)
    && (manager.taskAgents === undefined || manager.taskAgents.some((agent) => agent.runner === runner));
  const runnerOk = defaults.runner !== undefined && !pointed && runnerAllowed(defaults.runner);
  if (runnerOk) {
    next.runner = defaults.runner;
    applied.push(`runner ${defaults.runner}`);
  }
  // A model goes with the runner it was picked for: kept with that runner, or with no runner chosen.
  if (defaults.model && input.model === undefined && (defaults.runner === undefined ? !pointed : runnerOk)) {
    next.model = defaults.model;
    applied.push(`model ${defaults.model}`);
  }
  // A read-only project runs only a plain read-only task.
  if (defaults.workflow && input.workflow === undefined && !readOnly) {
    next.workflow = defaults.workflow;
    applied.push(`workflow ${defaults.workflow}`);
  }
  return { input: next, applied };
}
