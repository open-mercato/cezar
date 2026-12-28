import { closedReads } from '../closed.ts';
import type { ForgeItem, ForgeReads } from '../types.ts';

/** `CEZ_DRY_RUN=1`: a small fixed catalog, so a GitLab project's pages work offline. */
export function mockGitlabReads(host: string): ForgeReads {
  const web = `https://${host}/mock/shop/widget`;
  const mk = (over: Pick<ForgeItem, 'kind' | 'number' | 'title' | 'body'> & Partial<ForgeItem>): ForgeItem => ({
    author: 'mock',
    createdAt: new Date(Date.now() - (60 - over.number) * 3_600_000).toISOString(),
    labels: [],
    url: `${web}/-/${over.kind === 'pr' ? 'merge_requests' : 'issues'}/${over.number}`,
    comments: 1,
    ...(over.kind === 'pr' ? { isDraft: false, additions: 6, deletions: 3, pushable: true, checks: null } : { assignees: [] }),
    ...over,
  });
  const issues = [
    mk({ kind: 'issue', number: 42, title: 'Cart total ignores the voucher', labels: ['bug'], assignees: ['ada'], body: 'The voucher is taken off after tax.' }),
    mk({ kind: 'issue', number: 39, title: 'Remember the last delivery address', labels: ['enhancement'], body: 'Prefill the form from the last order.' }),
  ];
  const prs = [
    mk({ kind: 'pr', number: 28, title: 'Apply vouchers before tax', labels: ['bug'], body: 'Takes the voucher off **before** tax.' }),
    mk({ kind: 'pr', number: 24, title: 'Split the checkout page', labels: ['draft'], isDraft: true, body: 'Work in progress.' }),
  ];
  const labelColors = { bug: 'd73a4a', enhancement: '5cb85c' };
  return {
    ...closedReads('gitlab', 'Not in the offline demo'),
    listItems: async ({ limit = 30, cursors = {} } = {}) => ({
      available: true, repo: 'mock/shop/widget', syncedAt: new Date().toISOString(), labelColors,
      issues: cursors.issuesDone ? [] : issues.slice(0, limit), prs: cursors.prsDone ? [] : prs.slice(0, limit),
      issuesTotal: issues.length, prsTotal: prs.length, issuesNextCursor: null, prsNextCursor: null,
    }),
    searchItems: async (kind, query) => {
      const needle = query.trim().replace(/^[#!]/, '').toLowerCase();
      const items = (kind === 'issue' ? issues : prs).filter((item) => String(item.number) === needle || item.title.toLowerCase().includes(needle));
      return { available: true, items: needle ? items : [], labelColors };
    },
    comments: async (kind, number) => {
      const item = (kind === 'issue' ? issues : prs).find((candidate) => candidate.number === number);
      return {
        available: true,
        comments: [{ id: 1, author: 'ada', createdAt: new Date(Date.now() - 3_600_000).toISOString(), body: 'Looks right to me.', kind: 'comment', url: `${item?.url ?? web}#note_1` }],
        detail: { body: item?.body ?? '' },
      };
    },
    prDiff: async (number) => ({
      available: true, number, headSha: '0123456789abcdef0123456789abcdef01234567', additions: 1, deletions: 1, truncated: false,
      files: [{ path: 'src/cart/total.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-return tax(sum) - voucher\n+return tax(sum - voucher)' }],
    }),
  };
}
