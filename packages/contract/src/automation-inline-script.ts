/**
 * A converter proposal's script is a file the user can open, edit and run; the command only names
 * its interpreter and path. This spots a whole program inlined into the command instead
 * (`node -e '…'`, `python3 -c '…'`, `bash -c '…'` with a long body, a heredoc, a program piped into
 * an interpreter), so the converter is told to write a file and the card can say why Apply waits.
 * Node-free: the cockpit uses it too.
 */

export const INLINE_SCRIPT_REFUSAL =
  'The script is written inline in the command. Write it to a file and run that file (for example `node path/to/check.ts` or `bash path/to/check.sh`), so it can be opened, reviewed and edited.';

/** A `-c` body longer than this, or spanning lines, is a script that belongs in a file. */
export const INLINE_SHELL_BODY_MAX = 200;

interface Interpreter {
  /** Short-option letters that run the next argument (or the rest of the cluster) as code. */
  evalChars: string;
  /** Short-option letters that take an argument: the rest of the cluster, else the next word. */
  argChars: string;
  /** Short-option letters after which the program comes from elsewhere (python `-m`). */
  stopChars?: string;
  /** Long options that run code, with or without `=value` (compared lower-case). */
  evalLong: readonly string[];
  /** A first positional that runs code (`deno eval`). */
  evalCommand?: string;
  /** Single-dash long options matched whole or by prefix (PowerShell), never letter by letter:
   *  each entry is the full name and the shortest prefix that still means it. */
  evalPrefixes?: ReadonlyArray<readonly [full: string, shortest: number]>;
}

// `-NonInteractive` and `-ExecutionPolicy` hold a `c` too: only whole names or prefixes count.
const POWERSHELL: Interpreter = {
  evalChars: '', argChars: '', evalLong: ['-ec', '-e', '-cwa'],
  evalPrefixes: [['-command', 2], ['-encodedcommand', 3], ['-commandwithargs', 9]],
};
const NODE_LIKE: Interpreter = { evalChars: 'ep', argChars: 'r', evalLong: ['--eval', '--print'] };
// A Map, not an object literal: `toString` or `__proto__` as a command word must find nothing.
const INTERPRETERS = new Map<string, Interpreter>([
  ['node', NODE_LIKE],
  ['nodejs', NODE_LIKE],
  ['bun', NODE_LIKE],
  ['tsx', NODE_LIKE],
  ['ts-node', NODE_LIKE],
  ['deno', { evalChars: '', argChars: '', evalLong: [], evalCommand: 'eval' }],
  ['python', { evalChars: 'c', argChars: 'WX', stopChars: 'm', evalLong: [] }],
  ['python3', { evalChars: 'c', argChars: 'WX', stopChars: 'm', evalLong: [] }],
  ['ruby', { evalChars: 'e', argChars: 'rICTxE', evalLong: [] }],
  ['perl', { evalChars: 'eE', argChars: 'IMmx0', evalLong: [] }],
  ['php', { evalChars: 'rBRFE', argChars: 'cdfz', evalLong: [] }],
  ['osascript', { evalChars: 'e', argChars: 'lis', evalLong: [] }],
  ['pwsh', POWERSHELL],
  ['powershell', POWERSHELL],
]);
/** Shells: `bash -c 'a short one-liner'` is fine, a whole script in the argument is not. */
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash', 'fish']);
const SHELL_LONG_WITH_ARG = new Set(['--rcfile', '--init-file']);
/** Words that run the command after them. */
const WRAPPERS = new Set(['env', 'exec', 'command', 'builtin', 'time', 'nohup', 'nice', 'timeout', 'sudo', 'stdbuf', 'npx', 'bunx', 'xargs']);
/** Package runners whose subcommand runs the command after it (`pnpm dlx tsx …`). */
const RUNNER_SUBCOMMANDS = new Map<string, ReadonlySet<string>>([
  ['pnpm', new Set(['dlx', 'exec'])],
  ['yarn', new Set(['dlx', 'exec'])],
  ['npm', new Set(['exec', 'x'])],
  ['bun', new Set(['x'])],
]);
/** Wrapper options that take the next word (`nice -n 5`, `npx -p pkg`, `xargs -I {}`). */
const WRAPPER_OPTION_WITH_ARG = /^(-[nugkspILP]|--package|--max-args|--replace)$/;

interface Word { text: string; raw: string }
interface Segment { words: Word[]; piped: boolean }

/** Split a shell command into pipeline segments of words, or report a heredoc. Quoted text,
 *  `$((…))` and `<<<` here-strings are word content, never operators. */
function parse(command: string): { segments: Segment[]; heredoc: boolean; nested: string[] } {
  const segments: Segment[] = [];
  const nested: string[] = [];
  let words: Word[] = [];
  let piped = false;
  let text = '';
  let raw = '';
  let inWord = false;
  let dropNext = false;
  const endWord = () => {
    if (inWord) {
      if (dropNext) dropNext = false;
      else words.push({ text, raw });
    }
    text = ''; raw = ''; inWord = false;
  };
  const endSegment = (nextPiped: boolean) => {
    endWord();
    if (words.length) segments.push({ words, piped });
    words = []; piped = nextPiped;
  };
  /** The end of a balanced `(`…`)` run starting at `open`, skipping quoted text. */
  const closing = (open: number): number => {
    let depth = 0;
    for (let k = open; k < command.length; k++) {
      const ch = command[k]!;
      if (ch === '\\') { k++; continue; }
      if (ch === "'") { const end = command.indexOf("'", k + 1); k = end < 0 ? command.length : end; continue; }
      if (ch === '"') { for (k++; k < command.length && command[k] !== '"'; k++) if (command[k] === '\\') k++; continue; }
      if (ch === '(') depth++;
      else if (ch === ')' && --depth === 0) return k;
    }
    return command.length - 1;
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (ch === ' ' || ch === '\t') { endWord(); continue; }
    if (ch === '\n' || ch === ';') { endSegment(false); continue; }
    if (ch === "'") {
      const end = command.indexOf("'", i + 1);
      const stop = end < 0 ? command.length : end;
      text += command.slice(i + 1, stop); raw += command.slice(i, stop + 1); inWord = true; i = stop;
      continue;
    }
    if (ch === '"') {
      let k = i + 1;
      for (; k < command.length && command[k] !== '"'; k++) {
        if (command[k] === '\\' && k + 1 < command.length) { text += command[k + 1]; k++; }
        else text += command[k];
      }
      raw += command.slice(i, k + 1); inWord = true; i = k;
      continue;
    }
    if (ch === '\\') { text += command[i + 1] ?? ''; raw += command.slice(i, i + 2); inWord = true; i++; continue; }
    if (ch === '$' && command[i + 1] === '(') {
      const end = closing(i + 1);
      // `$((…))` is arithmetic; `$(…)` is a command of its own, checked on its own.
      if (command[i + 2] !== '(') nested.push(command.slice(i + 2, end));
      text += command.slice(i, end + 1); raw += command.slice(i, end + 1); inWord = true; i = end;
      continue;
    }
    if (ch === '`') {
      const end = command.indexOf('`', i + 1);
      const stop = end < 0 ? command.length : end;
      nested.push(command.slice(i + 1, stop));
      text += command.slice(i, stop + 1); raw += command.slice(i, stop + 1); inWord = true; i = stop;
      continue;
    }
    if (ch === '|') {
      if (command[i + 1] === '|') { endSegment(false); i++; }
      else { if (command[i + 1] === '&') i++; endSegment(true); }
      continue;
    }
    if (ch === '&') {
      if (command[i + 1] === '>') { endWord(); i++; if (command[i + 1] === '>') i++; dropNext = true; continue; }
      if (command[i + 1] === '&') i++;
      endSegment(false);
      continue;
    }
    if (ch === '(' || ch === ')' || (ch === '{' || ch === '}') && !inWord) {
      endSegment(false);
      continue;
    }
    if (ch === '<' || ch === '>') {
      if (ch === '<' && command[i + 1] === '<') {
        if (command[i + 2] === '<') { endWord(); i += 2; continue; } // here-string: its word is plain data
        return { segments, heredoc: true, nested };
      }
      // A file descriptor number before a redirection is not an argument.
      if (inWord && /^\d+$/.test(raw)) { text = ''; raw = ''; inWord = false; }
      endWord();
      while (command[i + 1] === '>' || command[i + 1] === '&' || command[i + 1] === '|') i++;
      dropNext = true;
      continue;
    }
    text += ch; raw += ch; inWord = true;
  }
  endSegment(false);
  return { segments, heredoc: false, nested };
}

/** `node22`, `python3.12`, `/usr/bin/node`, `node.exe` → the table's name. */
function programName(word: string): string {
  const base = word.slice(Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\')) + 1).replace(/\.exe$/i, '').toLowerCase();
  if (INTERPRETERS.has(base) || SHELLS.has(base)) return base;
  const unversioned = base.replace(/[\d.]+$/, '');
  if (INTERPRETERS.has(unversioned) || SHELLS.has(unversioned)) return unversioned;
  return base;
}

/** The segment's command word and its arguments, past assignments and wrappers like `env`. */
function commandOf(words: Word[]): { name: string; args: Word[] } | undefined {
  let i = 0;
  while (i < words.length) {
    const word = words[i]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word.raw)) { i++; continue; }
    const name = programName(word.text);
    const sub = RUNNER_SUBCOMMANDS.get(name);
    const runnerSub = sub?.has(words[i + 1]?.text ?? '') ? words[i + 1] : undefined;
    if (!WRAPPERS.has(name) && !runnerSub) return { name, args: words.slice(i + 1) };
    i++;
    // A wrapper's own options, and `timeout`'s duration or `nice -n`'s number.
    while (i < words.length && (words[i]!.text.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!.raw) || runnerSub && words[i] === runnerSub)) {
      if (WRAPPER_OPTION_WITH_ARG.test(words[i]!.text)) i++;
      i++;
    }
    if (name === 'timeout' && i < words.length && /^\d/.test(words[i]!.text)) i++;
  }
  return undefined;
}

function interpreterIssue(spec: Interpreter, args: Word[], piped: boolean): boolean {
  let positional: string | undefined;
  for (let j = 0; j < args.length; j++) {
    const arg = args[j]!.text;
    if (arg === '--') { positional = args[j + 1]?.text; break; }
    if (spec.evalPrefixes && arg.startsWith('-')) {
      const name = arg.toLowerCase().split(':')[0]!;
      if (spec.evalLong.includes(name) || spec.evalPrefixes.some(([full, shortest]) => name.length >= shortest && full.startsWith(name))) return true;
      continue;
    }
    if (arg.startsWith('--') || spec.evalLong.includes(arg.toLowerCase().split('=')[0]!)) {
      const name = arg.toLowerCase().split('=')[0]!;
      if (spec.evalLong.includes(name)) return true;
      continue;
    }
    if (arg.startsWith('-') && arg.length > 1) {
      for (let k = 1; k < arg.length; k++) {
        const letter = arg[k]!;
        if (spec.evalChars.includes(letter)) return true;
        if (spec.stopChars?.includes(letter)) return false;
        if (spec.argChars.includes(letter)) {
          if (k === arg.length - 1) j++;
          break;
        }
      }
      continue;
    }
    positional = arg;
    break;
  }
  if (spec.evalCommand && positional === spec.evalCommand) return true;
  // `… | node`: the program arrives on stdin.
  return piped && (positional === undefined || positional === '-');
}

function shellIssue(args: Word[], piped: boolean): boolean {
  let runsBody = false;
  let j = 0;
  for (; j < args.length; j++) {
    const arg = args[j]!.text;
    if (arg === '--' || arg === '-') { j++; break; }
    if (SHELL_LONG_WITH_ARG.has(arg)) { j++; continue; }
    if (arg.startsWith('--')) continue;
    if (/^[-+][A-Za-z]+$/.test(arg)) {
      if (arg.includes('c')) runsBody = true;
      // Each `o` (`-o pipefail`, `-euo pipefail`) takes the next word.
      j += (arg.match(/[oO]/g) ?? []).length;
      continue;
    }
    break;
  }
  const first = args[j]?.text;
  if (runsBody) return first !== undefined && (first.length > INLINE_SHELL_BODY_MAX || first.includes('\n'));
  return piped && first === undefined;
}

/** Why `command` inlines a whole script, or undefined when it runs a file or a short command. */
export function inlineScriptIssue(command: string, depth = 0): string | undefined {
  const { segments, heredoc, nested } = parse(command);
  if (heredoc) return INLINE_SCRIPT_REFUSAL;
  for (const segment of segments) {
    const found = commandOf(segment.words);
    if (!found) continue;
    const spec = INTERPRETERS.get(found.name);
    if (spec && interpreterIssue(spec, found.args, segment.piped)) return INLINE_SCRIPT_REFUSAL;
    if (SHELLS.has(found.name) && shellIssue(found.args, segment.piped)) return INLINE_SCRIPT_REFUSAL;
  }
  if (depth < 3) {
    for (const inner of nested) {
      const issue = inlineScriptIssue(inner, depth + 1);
      if (issue) return issue;
    }
  }
  return undefined;
}

/** The inline-script issue of a proposal: a `trim` keeps the agent and runs no script. */
export function proposalInlineScriptIssue(proposal: { choice: string; change?: { prepare?: { run: string } } }): string | undefined {
  if (proposal.choice === 'trim' || !proposal.change?.prepare) return undefined;
  return inlineScriptIssue(proposal.change.prepare.run);
}
