import type { ForgeKind, ForgeReads, ForgeReviews, ForgeStatuses, ForgeTasks } from './types.ts';

/** The ref a code host keeps a pull or merge request's head under. */
export const changeHeadRef = (kind: ForgeKind, number: number): string =>
  (kind === 'gitlab' ? `refs/merge-requests/${number}/head` : `refs/pull/${number}/head`);

/**
 * A forge that cannot be read or written: a project on a code host cezar has no driver for yet, or
 * one the user said has none. Every answer is the seam's own "cannot tell", so nothing spawns `gh`.
 */

export function closedReads(kind: ForgeKind, reason: string): ForgeReads {
  const unavailable = async () => ({ available: false as const, reason });
  return {
    kind,
    listItems: async () => ({ available: false, reason, issues: [], prs: [] }),
    searchItems: async () => ({ available: false, reason, items: [] }),
    comments: async () => ({ available: false, reason, comments: [] }),
    prChecks: unavailable,
    refStatuses: async () => ({ available: false, reason, recheckAfterMs: null }),
    prDiff: unavailable,
    asset: async () => ({ available: false }),
  };
}

export function closedTasks(kind: ForgeKind, reason: string): ForgeTasks {
  const refused = async () => ({ ok: false as const, error: reason });
  return {
    kind,
    createPR: refused,
    updatePR: refused,
    comment: refused,
    resolvePrTarget: async () => null,
    findBranchPr: async () => null,
    branchHasOpenPr: async () => null, // unknown keeps the branch
    repoHandle: async () => null,
    prEndState: async () => null,
    prHeadChecks: async () => ({ kind: 'unavailable' }),
    prWatchView: async () => null,
    prWatchFingerprint: async () => null,
    prRoutingInfo: async () => undefined,
    prHeadSha: async () => null,
    peekPrHeadSha: () => undefined,
    prHeadRef: (number) => changeHeadRef(kind, number),
  };
}

export function closedStatuses(kind: ForgeKind, reason: string): ForgeStatuses {
  return {
    kind,
    projectRepo: async () => undefined,
    refreshExact: async () => ({ available: false, reason, recheckAfterMs: null }),
    exact: () => undefined,
    forgetExact: () => {},
    branchPrs: async () => new Map(),
    cachedBranchPrs: () => undefined,
    cachedPr: () => undefined,
    cachedRefs: () => ({ prs: {}, issues: {} }),
    cachedPrEnds: () => ({}),
    forgetRef: () => {},
  };
}

export function closedReviews(kind: ForgeKind, reason: string): ForgeReviews {
  return {
    kind,
    comments: async () => ({ available: false, reason, comments: [], recheckAfterMs: null }),
    reply: async () => ({ ok: false, status: 409, error: reason }),
    threads: async () => ({ available: false, reason }),
    findPosted: async () => undefined,
  };
}
