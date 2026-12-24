/**
 * Edit with agent for stored scripts (design 2026-12-21 scripts-run-improve): the command a test run
 * uses for a script no routine gates, and the order of the ordinary task that changes a copy.
 */
import { ROUTINE_SCRIPT_DRAFT_DIR, ROUTINE_SCRIPTS_ENV } from '@open-mercato/cezar-contract';

const quoted = (path: string) => `"$${ROUTINE_SCRIPTS_ENV}/${path}"`;

/** How to start a stored script on its own: its shebang first, then its extension, else bash. */
export function scriptRunCommand(path: string, content: string): string {
  const shebang = /^#!\s*(\S+)(?:[ \t]+(.*))?$/m.exec(content.split('\n', 1)[0] ?? '');
  if (shebang) {
    const program = shebang[1]!;
    const args = (shebang[2] ?? '').trim();
    // `/usr/bin/env node` and `/usr/bin/env -S node --flag` keep their words; only plain words pass.
    const safe = /^[\w./=+-]+(?:\s+[\w./=+-]+)*$/;
    if (safe.test(program) && (!args || safe.test(args))) return `${program}${args ? ` ${args}` : ''} ${quoted(path)}`;
  }
  if (/\.(?:m|c)?js$/.test(path)) return `node ${quoted(path)}`;
  if (/\.(?:m|c)?ts$/.test(path)) return `node ${quoted(path)}`;
  if (/\.py$/.test(path)) return `python3 ${quoted(path)}`;
  return `bash ${quoted(path)}`;
}

export function scriptDraftPath(path: string): string {
  return `${ROUTINE_SCRIPT_DRAFT_DIR}/${path.split('/').pop() ?? path}`;
}

/** The task's order: change a copy, run it, stop. Keep and Discard happen in the cockpit. */
export function scriptImprovePrompt(input: { path: string; content: string; request: string; command: string; gate: boolean; routineName?: string }): string {
  const draft = scriptDraftPath(input.path);
  const fence = '`'.repeat(Math.max(3, ...[...input.content.matchAll(/`{3,}/g)].map((m) => m[0].length + 1)));
  return [
    `Change the stored routine script \`${input.path}\` as asked, test it, and stop.`,
    '',
    '## The change',
    input.request.trim(),
    '',
    '## How to work',
    `1. Write the WHOLE changed script to \`${draft}\` in your working directory (create the folder). That file is your answer: the user sees its diff and keeps or discards it.`,
    `2. Do not edit the stored script itself (\`$${ROUTINE_SCRIPTS_ENV}/${input.path}\`), the routine, or any other file in this repository.`,
    `3. Run your version once to check it works: \`${input.command.replace(`"$${ROUTINE_SCRIPTS_ENV}/${input.path}"`, `"${draft}"`)}\`. ${input.gate
      ? `It is the gate of the routine${input.routineName ? ` "${input.routineName}"` : ''}: printing nothing means the agent is skipped, anything printed starts it.`
      : 'Keep it read-only unless the change asks otherwise.'}`,
    '4. Finish with two or three sentences on what you changed and what the run printed.',
    '',
    '## The script now',
    `${fence}`,
    input.content,
    fence,
  ].join('\n');
}
