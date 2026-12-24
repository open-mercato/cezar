import { changeUrl, changeUrlNumber, CHANGE_PATH, FORGE_LINK, forgeTerms, ISSUE_PATH, issueUrl, parseChangeUrl, repoWebUrl } from '@open-mercato/cezar-contract';
import { expect, it } from 'vitest';

const repo = 'https://github.com/acme/demo';

it('builds the links GitHub serves', () => {
  expect(repoWebUrl({ host: 'github.com', owner: 'acme', repo: 'demo' })).toBe(repo);
  expect(changeUrl(repo, 12)).toBe(`${repo}/pull/12`);
  expect(issueUrl(repo, 12)).toBe(`${repo}/issues/12`);
});

it('keeps the patterns the call sites used before they shared one source', () => {
  expect(new RegExp(`${CHANGE_PATH}(\\d+)`).source).toBe(/\/pull\/(\d+)/.source);
  expect(new RegExp(`${ISSUE_PATH}(\\d+)`).source).toBe(/\/issues\/(\d+)/.source);
  expect(new RegExp(FORGE_LINK).source).toBe(/(https:\/\/github\.com\/[^\s/]+\/[^\s/]+)\/(pull|issues)\/(\d+)/.source);
});

it.each([
  [`${repo}/pull/12`, 12], [`${repo}/pull/12/files`, 12], [`${repo}/pull/12#discussion_r1`, 12], [`${repo}/pull/12?w=1`, 12],
  ['https://gitlab.example/acme/demo/-/merge_requests/7', 7],
  [`${repo}/issues/12`, undefined], [`${repo}/pull/12abc`, undefined], [`${repo}/pull/0`, undefined], [undefined, undefined],
  [`${repo}/pull/${'1'.repeat(20)}`, undefined], [`${repo}/pull/`, undefined], [`${repo}/pull`, undefined],
])('reads the number of %s', (url, number) => {
  expect(changeUrlNumber(url)).toBe(number);
});

it('splits only a pull request’s own page', () => {
  expect(parseChangeUrl(`${repo}/pull/12/`)).toEqual({ repoUrl: repo, number: 12 });
  expect(parseChangeUrl(`${repo}/pull/12/files`)).toBeUndefined();
  expect(parseChangeUrl(`${repo}/pull/12?w=1`)).toBeUndefined();
});

it('names GitHub’s words and has none for an unknown forge', () => {
  expect(forgeTerms('github')).toMatchObject({ name: 'GitHub', cli: 'gh', changeShort: 'PR' });
  expect(forgeTerms('other' as 'github')).toBeUndefined();
});
