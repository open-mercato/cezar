import { githubReviewPrRef } from './github.ts';
import type { QuestionPreview } from './questions.ts';

type TaskReport = {
  id: string;
  pullRequestUrl?: string | undefined;
  referencedPullRequestUrl?: string | undefined;
};

const httpUrl = (url: string | undefined) => url && /^https?:\/\/\S+$/.test(url) ? url : undefined;

/** Use the same defaults in the task's draft view and the server's copy of its card. */
export function previewWithTaskReport(preview: QuestionPreview, projectId: string | null, task: TaskReport): QuestionPreview {
  const report = preview.report ?? (projectId ? `${projectId}/${task.id}` : undefined);
  const prUrl = preview.prUrl ?? httpUrl(task.pullRequestUrl) ?? httpUrl(task.referencedPullRequestUrl);
  return { ...preview, ...(report ? { report } : {}), ...(prUrl ? { prUrl } : {}) };
}

/** Equivalent GitHub URLs share choices. Keep other URLs distinct from a missing target. */
export function reviewDraftPrKey(url: string | undefined): string | undefined {
  return githubReviewPrRef(url)?.url.toLowerCase() ?? url;
}
