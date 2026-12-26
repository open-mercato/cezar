import { z } from 'zod';
import type { GithubPrPeople } from '@open-mercato/cezar-contract';
import type { GraphqlRunner } from './github.ts';

const personSchema = z.object({ login: z.string(), avatarUrl: z.string().nullish() });
const reviewsSchema = z.object({
  nodes: z.array(z.object({ author: personSchema.nullish(), state: z.string() }).nullable()),
}).nullish();
const responseSchema = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        author: personSchema.nullish(),
        labels: z.object({ nodes: z.array(z.object({ name: z.string(), color: z.string().nullish() }).nullable()) }).nullish(),
        latestReviews: reviewsSchema,
        latestOpinionatedReviews: reviewsSchema,
        reviewRequests: z.object({
          nodes: z.array(z.object({
            requestedReviewer: z.object({
              __typename: z.string(), login: z.string().nullish(), name: z.string().nullish(), avatarUrl: z.string().nullish(),
            }).nullish(),
          }).nullable()),
        }).nullish(),
      }).nullable(),
    }).nullable(),
  }).nullable(),
});

type Reviewer = GithubPrPeople['reviewers'][number];
/** What still needs someone first. */
const ORDER: Record<Reviewer['state'], number> = { 'changes-requested': 0, waiting: 1, commented: 2, approved: 3 };
const VERDICT: Record<string, Reviewer['state']> = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes-requested' };

const avatar = (url: string | null | undefined) => (url ? { avatarUrl: url } : {});

/** One row per reviewer: asked (again) means waiting, else their latest verdict, else a comment. */
export function normalizePrPeople(raw: unknown): GithubPrPeople | undefined {
  const pr = responseSchema.parse(raw).data?.repository?.pullRequest;
  if (!pr) return undefined;
  const author = pr.author ?? { login: 'ghost' };
  const reviewers = new Map<string, Reviewer>();
  for (const review of pr.latestReviews?.nodes ?? []) {
    // A pending review is the viewer's own draft; replies by the author are no review.
    if (!review?.author || review.state === 'PENDING' || review.author.login === author.login) continue;
    reviewers.set(review.author.login, { login: review.author.login, ...avatar(review.author.avatarUrl), state: 'commented' });
  }
  for (const review of pr.latestOpinionatedReviews?.nodes ?? []) {
    const state = review ? VERDICT[review.state] : undefined;
    if (!review?.author || !state) continue;
    reviewers.set(review.author.login, { login: review.author.login, ...avatar(review.author.avatarUrl), state });
  }
  for (const request of pr.reviewRequests?.nodes ?? []) {
    if (!request) continue;
    const asked = request.requestedReviewer;
    // Without the read:org scope GitHub hides which team was asked, not that one was.
    if (!asked || asked.__typename === 'Team') {
      const login = asked?.name ?? 'a team';
      reviewers.set(`team:${login}`, { login, ...avatar(asked?.avatarUrl), team: true, state: 'waiting' });
    } else if (asked.login) {
      reviewers.set(asked.login, { login: asked.login, ...avatar(asked.avatarUrl), state: 'waiting' });
    }
  }
  return {
    author: { login: author.login, ...avatar(author.avatarUrl) },
    reviewers: [...reviewers.values()].sort((a, b) => ORDER[a.state] - ORDER[b.state]),
    labels: (pr.labels?.nodes ?? []).flatMap((label) => (label ? [{ name: label.name, ...(label.color ? { color: label.color } : {}) }] : [])),
  };
}

const PERSON = 'login avatarUrl(size: 40)';
const query = (number: number) => `query($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: ${number}) {
      author { ${PERSON} }
      labels(first: 100) { nodes { name color } }
      latestReviews(first: 50) { nodes { author { ${PERSON} } state } }
      latestOpinionatedReviews(first: 50) { nodes { author { ${PERSON} } state } }
      reviewRequests(first: 50) { nodes { requestedReviewer {
        __typename
        ... on User { ${PERSON} }
        ... on Bot { ${PERSON} }
        ... on Mannequin { ${PERSON} }
        ... on Team { name avatarUrl(size: 40) }
      } } }
    }
  }
}`;

const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; people: GithubPrPeople }>();
/** Test hook. */
export function __clearPrPeopleCacheForTests(): void { cache.clear(); }

/** Author, reviewers and labels of one PR. Its own call, so a token that cannot read them never costs the merge state. */
export async function fetchPrPeople(run: GraphqlRunner, repo: { owner: string; repo: string; host?: string | undefined }, number: number, refresh = false): Promise<GithubPrPeople | undefined> {
  const key = `${repo.host ?? ''}/${repo.owner}/${repo.repo}#${number}`.toLowerCase();
  const hit = cache.get(key);
  if (!refresh && hit && Date.now() - hit.at < CACHE_MS) return hit.people;
  try {
    const people = normalizePrPeople(JSON.parse(await run(query(number), { owner: repo.owner, repo: repo.repo })));
    if (people) cache.set(key, { at: Date.now(), people });
    return people;
  } catch {
    return hit?.people;
  }
}
