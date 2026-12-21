/**
 * A converter proposal's script is a file the user can open, edit and run; the command only names
 * its interpreter and path. This spots a whole program inlined into the command instead
 * (`node -e '…'`, `python3 -c '…'`, `bash -c '…'` with a long body, a heredoc), so the converter
 * is told to write a file and the card can say why Apply waits. Node-free: the cockpit uses it too.
 */

/** Interpreters whose flag runs the next argument as source code. */
const EVAL_FLAGS: Record<string, readonly string[]> = {
  node: ['-e', '--eval', '-p', '--print'],
  nodejs: ['-e', '--eval', '-p', '--print'],
  bun: ['-e', '--eval', '-p', '--print'],
  deno: ['eval'],
  tsx: ['-e', '--eval', '-p', '--print'],
  'ts-node': ['-e', '--eval', '-p', '--print'],
  python: ['-c'],
  python3: ['-c'],
  ruby: ['-e'],
  perl: ['-e', '-E'],
  php: ['-r'],
  osascript: ['-e'],
  pwsh: ['-c', '-command', '-Command'],
};
/** Shells: `bash -c 'a short one-liner'` is fine, a whole script in the argument is not. */
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
/** A `-c` body longer than this, or spanning lines, is a script that belongs in a file. */
const SHELL_BODY_MAX = 200;

export const INLINE_SCRIPT_REFUSAL =
  'The script is written inline in the command. Write it to a file and run that file (for example `node path/to/check.ts` or `bash path/to/check.sh`), so it can be opened, reviewed and edited.';

function words(command: string): string[] {
  return (command.match(/(?:'[^']*'|"(?:[^"\\]|\\.)*"|\\[\s\S]|[^\s;|&()<>'"\\])+/g) ?? [])
    .map((word) => word.replace(/'([^']*)'|"((?:[^"\\]|\\.)*)"|\\([\s\S])/g, (_, single, double, escaped) => single ?? double ?? escaped));
}

const programName = (word: string) => word.slice(word.lastIndexOf('/') + 1).replace(/\.exe$/i, '');

/** Why `command` inlines a whole script, or undefined when it runs a file or a short command. */
export function inlineScriptIssue(command: string): string | undefined {
  // A heredoc feeds an interpreter a body that lives only in the command.
  if (/<<-?\s*['"]?[A-Za-z_][\w]*['"]?/.test(command)) return INLINE_SCRIPT_REFUSAL;
  const list = words(command);
  for (let i = 0; i < list.length; i++) {
    const name = programName(list[i]!);
    const evalFlags = EVAL_FLAGS[name] ?? EVAL_FLAGS[name.replace(/\d+(\.\d+)*$/, '')];
    if (evalFlags) {
      // Flags up to the first non-flag argument: the program's own, not the next command's.
      for (let j = i + 1; j < list.length && (list[j]!.startsWith('-') || list[j] === 'eval'); j++) {
        if (evalFlags.includes(list[j]!)) return INLINE_SCRIPT_REFUSAL;
      }
    }
    if (SHELLS.has(name)) {
      for (let j = i + 1; j < list.length && list[j]!.startsWith('-'); j++) {
        if (!/^-[a-z]*c[a-z]*$/.test(list[j]!)) continue;
        const body = list[j + 1] ?? '';
        if (body.length > SHELL_BODY_MAX || body.includes('\n')) return INLINE_SCRIPT_REFUSAL;
      }
    }
  }
  return undefined;
}
