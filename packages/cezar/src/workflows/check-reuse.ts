/**
 * Reusing a check step's own earlier PASS within one task (issue #3027). Opt-in per step
 * (`reuse:`), command checks only, never across tasks, hosts or CI. A key that cannot be
 * computed in full is `null`, and `null` never reuses: the check just runs.
 */

import { execFile } from '../core/process-launch.ts';
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import type { CheckReuseSpec } from './types.ts';

const FINGERPRINT_TIMEOUT_MS = 60_000;
const MAX_INPUT_FILES = 20_000;

/** A passing run remembered in memory for the life of one task session. */
export interface CheckReuseEntry {
  key: string;
  stepId: string;
  finishedAt: string;
  exitCode: number;
  outputDigest: string;
  output: string;
}

export function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((done) => {
    execFile('git', args, { cwd, env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024, timeout: 120_000 }, (err, stdout) =>
      done(err ? null : stdout.toString()),
    );
  });
}

/** The tree git would commit now: tracked, modified and untracked-but-not-ignored files alike. */
export async function worktreeTreeHash(cwd: string): Promise<string | null> {
  const dir = mkdtempSync(join(tmpdir(), 'cez-reuse-'));
  try {
    const env = { GIT_INDEX_FILE: join(dir, 'index') };
    if ((await git(cwd, ['read-tree', 'HEAD'], env)) === null) return null;
    if ((await git(cwd, ['add', '-A', '--', '.'], env)) === null) return null;
    const tree = (await git(cwd, ['write-tree'], env))?.trim();
    return tree && /^[0-9a-f]{40,64}$/.test(tree) ? tree : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function hashPath(root: string, rel: string, h: ReturnType<typeof createHash>, budget: { n: number }): boolean {
  const abs = join(root, rel);
  let fd: number;
  try {
    fd = openSync(abs, 'r');
  } catch {
    return false; // a declared input that is missing is missing evidence
  }
  try {
    // Stat the opened descriptor, not the path, so a file swapped after the check is never read.
    const st = fstatSync(fd);
    if (st.isDirectory()) {
      for (const name of readdirSync(abs).sort()) {
        if (name === '.git') continue;
        if (!hashPath(root, join(rel, name), h, budget)) return false;
      }
      return true;
    }
    if (!st.isFile() || ++budget.n > MAX_INPUT_FILES) return false;
    h.update(`${rel}\0${digest(readFileSync(fd).toString('latin1'))}\n`);
    return true;
  } catch {
    return false;
  } finally {
    closeSync(fd);
  }
}

function runFingerprint(cwd: string, command: string): Promise<string | null> {
  return new Promise((done) => {
    execFile('bash', ['-c', command], { cwd, timeout: FINGERPRINT_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (err, stdout) =>
      done(err ? null : stdout.toString()),
    );
  });
}

export interface CheckReuseKeyInput {
  cwd: string;
  /** The command that will actually run (after global instructions). */
  command: string;
  /** The step's own command text, before any rewrite. */
  declaredCommand: string;
  timeoutMs?: number;
  /** The step's `secrets:` binding (names only, never values). */
  secrets?: unknown;
  spec: CheckReuseSpec;
  env?: NodeJS.ProcessEnv;
}

/** `null` = uncertain, so the check must run. */
export async function computeCheckReuseKey(input: CheckReuseKeyInput): Promise<string | null> {
  const { cwd, spec } = input;
  const tree = await worktreeTreeHash(cwd);
  if (!tree) return null;
  const parts: Record<string, unknown> = {
    tree,
    command: input.command,
    declaredCommand: input.declaredCommand,
    timeoutMs: input.timeoutMs ?? null,
    secrets: input.secrets ?? null,
    runtime: [process.platform, process.arch, process.version],
  };
  if (spec.inputs?.length) {
    const h = createHash('sha256');
    const root = resolve(cwd);
    const budget = { n: 0 };
    for (const raw of [...spec.inputs].sort()) {
      const rel = normalize(raw);
      // Only paths inside the worktree: an absolute or `..` path is outside what this task owns.
      if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`) || relative(root, resolve(root, rel)).startsWith('..')) return null;
      h.update(`[${rel}]\n`);
      if (!hashPath(root, rel, h, budget)) return null;
    }
    parts.inputs = h.digest('hex');
  }
  if (spec.fingerprint) {
    const out = await runFingerprint(cwd, spec.fingerprint);
    if (out === null) return null;
    parts.fingerprint = digest(out);
  }
  if (spec.env?.length) {
    const env = input.env ?? process.env;
    parts.env = [...spec.env].sort().map((name) => [name, env[name] === undefined ? null : digest(env[name]!)]);
  }
  return digest(JSON.stringify(parts));
}
