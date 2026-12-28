import type { ForgePrChange, ForgePrDiffResult } from './types.ts';

/** The public caps of a change's diff, the same on every forge. */
export const PR_DIFF_FILE_CAP = 300;
const PATCH_CAP = 512 * 1024;
const JSON_CAP = 4 * 1024 * 1024;

/** Cuts a change's files down to the caps, and says what is missing. */
export function boundPrDiff(number: number, headSha: string, rows: ForgePrChange[]): Extract<ForgePrDiffResult, { available: true }> {
  // A full third page may have a successor. Without fetching a 301st file, conservatively call
  // the response partial rather than claiming completeness we cannot prove.
  let truncated = rows.length >= PR_DIFF_FILE_CAP;
  const reasons: string[] = truncated ? [`Only the first ${PR_DIFF_FILE_CAP} files are shown.`] : [];
  const files = rows.slice(0, PR_DIFF_FILE_CAP).map(({ patch, ...row }): ForgePrChange => {
    if (patch === undefined) return row;
    if (Buffer.byteLength(patch, 'utf8') <= PATCH_CAP) return { ...row, patch };
    return { ...row, patchUnavailableReason: 'too-large', truncated: true };
  });
  if (files.some((file) => file.truncated)) truncated = true;
  let kept = files;
  while (kept.length > 0 && Buffer.byteLength(JSON.stringify({ available: true, number, headSha, files: kept }), 'utf8') > JSON_CAP) {
    kept = kept.slice(0, -1);
    truncated = true;
  }
  if (kept.length < files.length) reasons.push('The response size limit omitted some files.');
  if (files.some((file) => file.truncated)) reasons.push('One or more patches exceeded the per-file limit.');
  return {
    available: true,
    number,
    headSha,
    files: kept,
    additions: rows.reduce((sum, row) => sum + row.additions, 0),
    deletions: rows.reduce((sum, row) => sum + row.deletions, 0),
    truncated,
    ...(reasons.length ? { reason: reasons.join(' ') } : {}),
  };
}
