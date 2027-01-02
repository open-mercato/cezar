#!/usr/bin/env node
// Lints the agent context files: dead relative links / repo paths and SKILL.md frontmatter (#2570).
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PATH_ROOTS = ['packages', 'docs', '.ai', 'scripts', '.agents', '.github'];
const SKILL_ROOTS = ['.agents/skills', '.ai/skills'];
const SKIP_DIRS = new Set(['node_modules', '.git']);
// Vendored skills document another package's layout; only their frontmatter is ours to lint.
const VENDORED_SKILLS = ['.agents/skills/e2e/'];
// Written or generated at runtime, never committed: absent from a clean checkout by design.
const RUNTIME_PATH = /^\.ai\/(?:cezar|qa)(?:\/|$)|(?:^|\/)dist(?:\/|$)/;

function exists(root, path) {
  if (existsSync(join(root, path))) return true;
  // Prose abbreviates a package-relative path (`scripts/x.mjs` inside `packages/cezar`).
  const packages = join(root, 'packages');
  return existsSync(packages) && readdirSync(packages).some((pkg) => existsSync(join(packages, pkg, path)));
}

function walk(dir, out) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name === 'SKILL.md') out.push(full);
  }
}

export function contextFiles(root) {
  const files = ['AGENTS.md', 'docs/site/AGENTS.md'].map((f) => join(root, f)).filter((f) => existsSync(f));
  for (const skillRoot of SKILL_ROOTS) walk(join(root, skillRoot), files);
  return files;
}

/** Frontmatter keys of a leading `---` block, or undefined when there is none. */
function frontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return undefined;
  const keys = new Map();
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (kv) keys.set(kv[1], kv[2].trim());
  }
  return keys;
}

// Backticked text that is plainly a repo path: a known root + slash, no spaces/placeholders/globs.
const PATH_RE = new RegExp(`^(?:${PATH_ROOTS.map((r) => r.replace('.', '\\.')).join('|')})/[A-Za-z0-9_@./-]+$`);

export function checkFile(root, file) {
  const findings = [];
  const rel = relative(root, file).split(sep).join('/');
  const text = readFileSync(file, 'utf8');
  const lines = text.split(/\r?\n/);
  const add = (line, message) => findings.push(`${rel}:${line}: ${message}`);

  if (file.endsWith('SKILL.md')) {
    const fm = frontmatter(text);
    if (!fm) add(1, 'missing frontmatter (name, description)');
    else for (const key of ['name', 'description']) if (!fm.get(key)) add(1, `frontmatter is missing "${key}"`);
  }

  const vendored = VENDORED_SKILLS.some((dir) => rel.startsWith(dir));
  let fenced = false;
  lines.forEach((line, index) => {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; return; }
    if (fenced) return;
    const n = index + 1;
    for (const m of line.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = m[1];
      // Scheme, anchor, and site-absolute (`/docs/...`, a rendered route) links are not file links.
      if (/^(?:[a-z][a-z0-9+.-]*:|#|\/)/i.test(target)) continue;
      const path = decodeURI(target.split('#')[0].split('?')[0]);
      if (!path) continue;
      const abs = resolve(dirname(file), path);
      if (!existsSync(abs)) add(n, `broken link: ${target}`);
    }
    for (const m of line.matchAll(/`([^`\n]+)`/g)) {
      const raw = m[1].replace(/[.,;:]+$/, '');
      if (vendored || !PATH_RE.test(raw) || /\.\.\.|\*/.test(raw)) continue;
      const path = raw.replace(/\/$/, '');
      if (RUNTIME_PATH.test(path)) continue;
      if (!exists(root, path)) add(n, `path does not exist: ${raw}`);
    }
  });
  return findings;
}

export function checkAgents(root) {
  return contextFiles(root).flatMap((file) => checkFile(root, file));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
  const findings = checkAgents(root);
  for (const finding of findings) console.log(finding);
  if (findings.length) {
    console.error(`check:agents: ${findings.length} finding${findings.length === 1 ? '' : 's'}`);
    process.exit(1);
  }
  console.log(`check:agents: ${contextFiles(root).length} files OK`);
}
