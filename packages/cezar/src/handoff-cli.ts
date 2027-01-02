/**
 * `cez handoff …` — the CLI a running agent uses to keep its handoff journal (spec 007) current,
 * instead of hand-typing a python heredoc for every Progress-log line (agents-master I049: the
 * same script was retyped across 7+ runs). Managed tasks send edits to the
 * owning process so the journal is sanitized before any bytes reach disk.
 */
import { collectSecretValues, CredentialPublication } from './core/secret-redaction.ts';
import { editPublishedHandoff } from './handoff-writer.ts';
import { updateHandoffFile } from './handoff.ts';

export interface HandoffCliEnv {
  CEZ_HANDOFF_FILE?: string;
  CEZ_HANDOFF_SOCKET?: string;
  CEZ_REDACT_SECRETS?: string;
}

export interface HandoffCliIo {
  log: (line: string) => void;
  error: (line: string) => void;
  /** Whole stdin, or null when stdin is a terminal (nothing was piped in). */
  readStdin: () => Promise<string | null>;
  now: () => Date;
}

const USAGE = `cez handoff — update this task's handoff file ($CEZ_HANDOFF_FILE)

  cez handoff log "<text>"     insert "- <timestamp> — <text>" under ## Progress log (newest at the top)
  cez handoff resume "<text>"  replace the ## Resume notes section with <text>
  cez handoff resume <<'EOF'   … or with stdin (multi-line notes)
  cez handoff resume ""        clear ## Resume notes (only when the task is truly complete)`;

async function readStdin(): Promise<string | null> {
  if (process.stdin.isTTY) return null;
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export async function runHandoffCommand(
  args: string[],
  env: HandoffCliEnv = process.env,
  io: HandoffCliIo = { log: console.log, error: console.error, readStdin, now: () => new Date() },
): Promise<number> {
  const [command, ...rest] = args;
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    io.log(USAGE);
    return command ? 0 : 2;
  }
  if (command !== 'log' && command !== 'resume') {
    io.error(`cez handoff: unknown command "${command}"\n\n${USAGE}`);
    return 2;
  }
  const file = env.CEZ_HANDOFF_FILE;
  if (!file) {
    io.error('cez handoff: CEZ_HANDOFF_FILE is not set — this command only works inside a cezar task.');
    return 2;
  }
  let text: string;
  if (command === 'log') {
    const note = rest.join(' ').trim();
    if (!note) {
      io.error('cez handoff log: give the line to log, e.g. cez handoff log "tests pass"');
      return 2;
    }
    text = note;
  } else {
    // An argument (even "") wins; otherwise piped stdin; a bare `resume` at a terminal is a
    // usage error rather than a silent clear.
    const notes = rest.length > 0 ? rest.join(' ') : await io.readStdin();
    if (notes === null) {
      io.error('cez handoff resume: give the notes as an argument or on stdin ("" clears them)');
      return 2;
    }
    text = notes;
  }

  try {
    if (env.CEZ_HANDOFF_SOCKET) {
      if (env.CEZ_HANDOFF_SOCKET === 'unavailable' || !await editPublishedHandoff(env.CEZ_HANDOFF_SOCKET, { operation: command, text })) {
        io.error('cez handoff: the managed task journal is unavailable');
        return 1;
      }
    } else {
      const publication = env.CEZ_REDACT_SECRETS === '0' ? undefined : new CredentialPublication(collectSecretValues());
      updateHandoffFile(file, command, text, io.now(), publication && ((value) => publication.redactText(value)));
    }
  } catch (err) {
    io.error(`cez handoff: cannot update ${file}: ${(err as Error).message}`);
    return 1;
  }
  io.log(command === 'log' ? 'cez handoff: logged under ## Progress log' : 'cez handoff: ## Resume notes updated');
  return 0;
}
