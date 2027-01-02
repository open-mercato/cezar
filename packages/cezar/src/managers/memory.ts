import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import {
  MANAGER_MEMORY_LIMITS,
  managerMemoryEntrySchema,
  managerMemoryKeySchema,
  type ManagerMemoryCompaction,
  type ManagerMemoryEntry,
  type ManagerMemoryKind,
  type ManagerMemoryResponse,
  type PutManagerMemoryInput,
} from '@open-mercato/cezar-contract';
import { atomicWriteJsonSync } from '../workspace/config.ts';

/**
 * A manager's memory, owned by cezar and the same on every runner (spec
 * 2026-11-21-manager-short-sessions-and-memory § 2.1): what the user wants remembered, carried
 * into every new session's system prompt. `~/.cezar/managers/<id>/memory.json`.
 */

const fileSchema = z
  .object({
    entries: z.array(z.unknown()).catch([]),
    /** The one-time import of Claude Code's own auto-memory for this manager's workdir. */
    imported: z.object({ at: z.string(), count: z.number().int().min(0) }).optional().catch(undefined),
    pendingOverflow: z.object({ key: managerMemoryKeySchema, token: z.uuid() }).optional().catch(undefined),
    overflow: z.object({ key: managerMemoryKeySchema, bytes: z.number().int().positive() }).optional().catch(undefined),
  })
  .passthrough();

export interface MemoryFile {
  entries: ManagerMemoryEntry[];
  imported?: { at: string; count: number };
  pendingOverflow?: { key: string; token: string };
  overflow?: { key: string; bytes: number };
}

export const memoryPath = (dir: string): string => join(dir, 'memory.json');

/** Undefined when the manager has no memory file yet (it has not been imported or written). */
export function readMemory(dir: string, warn: (message: string) => void = () => {}): MemoryFile | undefined {
  const path = memoryPath(dir);
  if (!existsSync(path)) return undefined;
  try {
    const raw = fileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
    // One bad entry never costs the others.
    const entries = raw.entries.flatMap((entry) => {
      const parsed = managerMemoryEntrySchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    });
    return {
      entries,
      ...(raw.imported ? { imported: raw.imported } : {}),
      ...(raw.pendingOverflow ? { pendingOverflow: raw.pendingOverflow } : {}),
      ...(raw.overflow ? { overflow: raw.overflow } : {}),
    };
  } catch (error) {
    warn(`manager memory ${path}: ${error instanceof Error ? error.message : String(error)}`);
    return { entries: [] };
  }
}

export function writeMemory(dir: string, file: MemoryFile): void {
  atomicWriteJsonSync(memoryPath(dir), file);
}

const entryLine = ({ key, kind, text }: ManagerMemoryEntry): string => `- ${text} [${kind}: ${key}]`;
const memoryLines = (entries: ManagerMemoryEntry[]): string => entries.map(entryLine).join('\n');

/** The system prompt's block; empty when there is nothing to remember. */
export function renderMemory(entries: ManagerMemoryEntry[], heading = 'What the user asked you to remember (your memory; keep it current with `cez-manager memory`):'): string {
  if (entries.length === 0) return '';
  return `${heading}\n${memoryLines(entries)}`;
}

/** UTF-8 bytes of the joined rule lines, excluding fixed prompt headings. */
export const memoryBytes = (entries: ManagerMemoryEntry[]): number => Buffer.byteLength(memoryLines(entries), 'utf8');

const normalized = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
const lineBytes = (entry: ManagerMemoryEntry) => Buffer.byteLength(entryLine(entry), 'utf8');
const byKey = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const limits = { entries: MANAGER_MEMORY_LIMITS.entries, bytes: MANAGER_MEMORY_LIMITS.bytes };

export type MemoryInstructionSource = { label: string; text: string };
export type MemoryRefusal = { error: string; status: 400 | 404 | 409; file?: MemoryFile };

function exceeds(entries: ManagerMemoryEntry[], { key, bytes }: NonNullable<MemoryFile['overflow']>): boolean {
  const existing = entries.find((entry) => entry.key === key);
  const count = entries.length + (existing ? 0 : 1);
  const extra = existing ? -lineBytes(existing) : Number(entries.length > 0);
  return count > limits.entries || memoryBytes(entries) + extra + bytes > limits.bytes;
}

export function memoryResponse(file: MemoryFile): ManagerMemoryResponse {
  return {
    entries: file.entries, limits, usedBytes: memoryBytes(file.entries),
    ...(file.overflow && exceeds(file.entries, file.overflow) ? { full: true as const } : {}),
  };
}

/** A refused write may still update the same store's compaction state. */
export function persistMemoryResult(dir: string, result: MemoryFile | MemoryRefusal): ManagerMemoryResponse | Omit<MemoryRefusal, 'file'> {
  if ('error' in result) {
    const { file, ...refusal } = result;
    if (file) writeMemory(dir, file);
    return refusal;
  }
  writeMemory(dir, result);
  return memoryResponse(result);
}

/** Match wording conservatively. Source labels and memory keys suffice to review a match. */
function candidates(entries: ManagerMemoryEntry[], sources: readonly MemoryInstructionSource[], proposed?: ManagerMemoryEntry) {
  const rules = (proposed ? [...entries, proposed] : entries).map(({ key, text }) => ({ key, text: normalized(text) }));
  const duplicates = sources.flatMap(({ label, text }) => {
    const lines = text.split(/\r?\n|[;.!?]\s+/u).map(normalized).filter(Boolean);
    const keys = rules.filter(({ text }) => lines.some((line) => {
      if (line === text) return true;
      return text.split(' ').length >= 4 && ` ${line} `.includes(` ${text} `);
    })).map(({ key }) => key).sort(byKey);
    return keys.length ? [{ source: label, keys }] : [];
  });
  const longest = entries.map((entry) => ({ key: entry.key, bytes: lineBytes(entry) }))
    .sort((a, b) => b.bytes - a.bytes || byKey(a.key, b.key)).slice(0, 5);
  return { duplicates, longest };
}

/** Deterministic inspection of the current file, including the token for a previously refused key. */
export function memoryCompaction(file: MemoryFile, sources: readonly MemoryInstructionSource[]): ManagerMemoryCompaction {
  return {
    ...memoryResponse(file),
    entries: file.entries.map(({ key, kind, text }) => ({ key, kind, text })),
    ...candidates(file.entries, sources),
    ...(file.pendingOverflow ? { retry: file.pendingOverflow } : {}),
  };
}

function updateEntries(file: MemoryFile, entries: ManagerMemoryEntry[], savedKey?: string): MemoryFile {
  const next = { ...file, entries };
  if (next.overflow && (next.overflow.key === savedKey || !exceeds(entries, next.overflow))) delete next.overflow;
  if (savedKey && next.pendingOverflow?.key === savedKey) delete next.pendingOverflow;
  return next;
}

/** Same key replaces; a near-duplicate under another key or a write over budget is refused. */
export function setMemoryEntry(
  file: MemoryFile,
  key: string,
  input: Omit<PutManagerMemoryInput, 'source'>,
  at: string,
  source: ManagerMemoryEntry['source'],
  sources: readonly MemoryInstructionSource[] = [],
): MemoryFile | MemoryRefusal {
  const pending = file.pendingOverflow;
  if (input.retryToken !== undefined && (source !== 'manager' || pending?.key !== key || pending.token !== input.retryToken)) {
    return { error: 'The compaction token does not match this memory store and key. Run cez-manager memory compact in the same scope.', status: 409 };
  }
  const previous = file.entries.find((other) => other.key === key);
  const why = input.why === undefined ? previous?.why : input.why.trim();
  const entry: ManagerMemoryEntry = {
    key,
    kind: input.kind,
    text: input.text.trim(),
    ...(why ? { why } : {}),
    updatedAt: at,
    source,
  };
  const text = normalized(entry.text);
  const duplicate = file.entries.find((other) => other.key !== key && (text ? normalized(other.text) === text : other.text === entry.text));
  if (duplicate) return { error: `memory "${duplicate.key}" already says this: replace that key instead`, status: 409 };
  const others = file.entries.filter((other) => other.key !== key);
  const entries = previous ? file.entries.map((other) => (other.key === key ? entry : other)) : [...file.entries, entry];
  const usedBytes = memoryBytes(entries);
  if (entries.length > limits.entries || usedBytes > limits.bytes) {
    const review = candidates(others, sources, entry);
    const details = [
      `Memory is full. Saving "${key}" would use ${entries.length}/${limits.entries} entries and ${usedBytes}/${limits.bytes} bytes.`,
      ...review.duplicates.map(({ source, keys }) => `Likely duplicates with ${source}: ${keys.join(', ')}.`),
      ...(review.longest.length ? [`Longest rules: ${review.longest.map(({ key, bytes }) => `${key} (${bytes} bytes)`).join(', ')}.`] : []),
    ];
    if (source !== 'manager') return { error: [...details, 'Shorten or remove a rule and try again.'].join('\n'), status: 409 };
    if (input.retryToken !== undefined) {
      details.push('The retry still exceeds capacity. Shorten or delete a rule in Memory in manager settings.');
      return { error: details.join('\n'), status: 409, file: { ...file, overflow: { key, bytes: lineBytes(entry) } } };
    }
    details.push('Run cez-manager memory compact to review the rules, then merge, shorten or remove entries and retry with --after-compact.');
    return {
      error: details.join('\n'), status: 409,
      ...(pending?.key === key ? {} : { file: { ...file, pendingOverflow: { key, token: randomUUID() } } }),
    };
  }
  return updateEntries(file, entries, key);
}

export function removeMemoryEntry(file: MemoryFile, key: string): MemoryFile | MemoryRefusal {
  if (!file.entries.some((entry) => entry.key === key)) return { error: `no memory "${key}"`, status: 404 };
  return updateEntries(file, file.entries.filter((entry) => entry.key !== key));
}

// ---- the one-time import of Claude Code's auto-memory ---------------------------------------

/** Claude's project directory name for a cwd: every non-alphanumeric character becomes `-`. */
const claudeSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-');

const KIND_OF: Record<string, ManagerMemoryKind> = { feedback: 'feedback', user: 'preference', project: 'pointer', reference: 'pointer' };

function frontmatter(source: string): { fields: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(source);
  if (!match) return { fields: {}, body: source };
  const fields: Record<string, string> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const field = /^\s*([A-Za-z_]+):\s*(.*)$/.exec(line);
    if (field && field[2]) fields[field[1]!] = field[2].replace(/^["']|["']$/g, '').trim();
  }
  return { fields, body: match[2]! };
}

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

const keyOf = (name: string): string | undefined => {
  const key = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '');
  return managerMemoryKeySchema.safeParse(key).success ? key : undefined;
};

/**
 * Claude Code's auto-memory for the manager's workdir (`<config>/projects/<slug>/memory/*.md`, one
 * fact per file with `name`/`description`/`type` frontmatter), as entries within the budget.
 */
export function claudeAutoMemory(workdir: string, configDir: string | undefined, at: string): ManagerMemoryEntry[] {
  const root = join(configDir || join(homedir(), '.claude'), 'projects');
  const dirs = [workdir];
  try {
    const real = realpathSync(workdir);
    if (real !== workdir) dirs.push(real);
  } catch {
    // a missing workdir: nothing to import from its real path
  }
  for (const dir of dirs) {
    const memoryDir = join(root, claudeSlug(dir), 'memory');
    let names: string[];
    try {
      names = readdirSync(memoryDir).filter((name) => name.endsWith('.md') && name !== 'MEMORY.md').sort();
    } catch {
      continue;
    }
    const entries: ManagerMemoryEntry[] = [];
    for (const name of names) {
      let source: string;
      try {
        source = readFileSync(join(memoryDir, name), 'utf8');
      } catch {
        continue;
      }
      const { fields, body } = frontmatter(source);
      const key = keyOf(fields.name ?? name.replace(/\.md$/, ''));
      const text = (fields.description ?? body.split(/\r?\n/).find((line) => line.trim())) ?? '';
      if (!key || !text.trim() || entries.some((entry) => entry.key === key)) continue;
      const why = /\*\*Why:\*\*\s*(.+)/.exec(body)?.[1]?.trim();
      const entry: ManagerMemoryEntry = {
        key,
        kind: KIND_OF[fields.type ?? ''] ?? 'preference',
        text: clip(text.trim(), MANAGER_MEMORY_LIMITS.text),
        ...(why ? { why: clip(why, MANAGER_MEMORY_LIMITS.why) } : {}),
        updatedAt: at,
        source: 'import',
      };
      if (entries.length + 1 > MANAGER_MEMORY_LIMITS.entries || memoryBytes([...entries, entry]) > MANAGER_MEMORY_LIMITS.bytes) break;
      entries.push(entry);
    }
    return entries;
  }
  return [];
}
