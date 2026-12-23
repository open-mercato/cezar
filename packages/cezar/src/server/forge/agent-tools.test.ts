import { expect, it } from 'vitest';
import { CODEX_READ_PREFIXES } from '../../core/codex-restricted-policy.ts';
import { MANAGER_BASH_ALLOWLIST, MANAGER_BASH_DENIED } from '../../managers/bash-policy.ts';
import { READ_ONLY_BASH_PREFIXES } from '../../workflows/capabilities.ts';

/** A widened grant is a security change, so the lists are pinned word for word. */
it('grants a read-only task step exactly these prefixes, on Claude and Codex alike', () => {
  const reads = [
    'gh pr view', 'gh pr diff', 'gh pr checks', 'gh pr list', 'gh issue view', 'gh issue list', 'gh repo view',
    'git status', 'git ls-files', 'git rev-parse', 'git merge-base',
  ];
  expect(READ_ONLY_BASH_PREFIXES).toEqual(reads);
  expect(CODEX_READ_PREFIXES).toEqual(reads);
});

it('grants and denies a manager exactly these commands', () => {
  expect(MANAGER_BASH_ALLOWLIST).toEqual([
    'cez-manager',
    'gh pr view', 'gh pr list', 'gh pr diff', 'gh pr checks', 'gh pr status',
    'gh issue view', 'gh issue list', 'gh run view', 'gh run list', 'gh release view', 'gh release list', 'gh repo view',
    'gh search code', 'gh search commits', 'gh search issues', 'gh search prs', 'gh search repos',
  ]);
  expect(MANAGER_BASH_DENIED).toEqual([
    'gh pr merge', 'gh pr review', 'gh pr comment', 'gh pr edit', 'gh pr close', 'gh pr ready',
    'gh issue comment', 'gh issue edit', 'gh issue close', 'gh workflow run', 'gh run rerun', 'git push',
  ]);
});
