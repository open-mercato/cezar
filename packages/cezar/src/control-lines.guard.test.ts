import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTROL_DIRECTIVES } from '@open-mercato/cezar-contract';
import { describe, expect, it } from 'vitest';

// item-c466d0: every directive the service, its prompts, workflows, skills or mock agents can make
// an agent write must be in the contract's registry, or the cockpit would hide it as unknown.
const root = fileURLToPath(new URL('..', import.meta.url));
const SOURCES = ['src', 'scripts', 'skills', 'workflows'];
const DIRECTIVE = /\b(?:CEZ|MANAGER):[A-Z][A-Z0-9_-]*/g;

function files(dir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  return entries.flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : files(path);
    // Tests write made-up directives on purpose (the unknown fallback); everything else ships.
    return /\.(?:ts|mts|mjs|js|md|ya?ml)$/.test(name) && !/\.test\.[cm]?ts$/.test(name) ? [path] : [];
  });
}

describe('control-line registry', () => {
  it('names every directive the service can emit', () => {
    const known = new Set(CONTROL_DIRECTIVES.map((directive) => directive.name));
    const missing = new Map<string, string>();
    for (const file of SOURCES.flatMap((dir) => files(join(root, dir)))) {
      for (const [name] of readFileSync(file, 'utf8').matchAll(DIRECTIVE)) {
        // A half-written marker in a comment about streaming (`CEZ:D` + `ONE`) is a prefix, not a directive.
        if (known.has(name) || [...known].some((entry) => entry.startsWith(name) && entry !== name)) continue;
        missing.set(name, relative(root, file));
      }
    }
    expect(Object.fromEntries(missing)).toEqual({});
  });

  it('gives every directive a render and a purpose', () => {
    for (const directive of CONTROL_DIRECTIVES) {
      expect(['card', 'note', 'hidden']).toContain(directive.render);
      expect(directive.purpose.length).toBeGreaterThan(0);
    }
    expect(new Set(CONTROL_DIRECTIVES.map((directive) => directive.name)).size).toBe(CONTROL_DIRECTIVES.length);
  });
});
