import { describe, expect, it } from 'vitest';
import { matchesRegenerablePath, worktreeRegenerablePathsSchema } from './worktree-regenerable-paths.ts';

describe('worktreeRegenerablePaths', () => {
  it('matches a listed path and what is inside it, by whole segments', () => {
    const entries = ['gen/go', 'docs/dist-*', 'web/*.gen.js'];
    for (const rel of ['gen/go', 'gen/go/', 'gen/go/a/b.go', 'docs/dist-root/index.html', 'web/api.gen.js']) expect(matchesRegenerablePath(rel, entries), rel).toBe(true);
    for (const rel of ['gen', 'gen/gopher', 'x/gen/go', 'docs/dist', 'docs/notes.md', 'web/gen.js']) expect(matchesRegenerablePath(rel, entries), rel).toBe(false);
  });

  it('refuses entries that name nothing or leave the repo', () => {
    for (const entry of ['', '*', '**', 'docs/*', 'docs/**/x', '/abs', '../x', './x', 'a//b', 'a\\b', 'a*b*']) expect(worktreeRegenerablePathsSchema.safeParse([entry]).success, entry).toBe(false);
    expect(worktreeRegenerablePathsSchema.safeParse(['gen/go/', 'docs/dist-*', '*.gen']).success).toBe(true);
  });
});
