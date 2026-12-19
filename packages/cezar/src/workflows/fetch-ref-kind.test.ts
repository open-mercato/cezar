import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchGithubRefStatus } from '../server/forge/github.ts';
import { fetchRefKind } from './run.ts';

vi.mock('../server/forge/github.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchGithubRefStatus: vi.fn(),
}));

const status = vi.mocked(fetchGithubRefStatus);

afterEach(() => {
  status.mockReset();
});

/** #2587: the default probe reads the kind off the ref-status answer and never throws. */
describe('fetchRefKind', () => {
  it('answers pr or issue by where the forge filed the number', async () => {
    status.mockResolvedValueOnce({ available: true, prs: { 671: 'open' }, issues: {}, recheckAfterMs: null });
    await expect(fetchRefKind('/repo', 671)).resolves.toBe('pr');
    status.mockResolvedValueOnce({ available: true, prs: {}, issues: { 88: 'open' }, recheckAfterMs: null });
    await expect(fetchRefKind('/repo', 88)).resolves.toBe('issue');
    expect(status).toHaveBeenCalledWith('/repo', { prs: [88] });
  });

  it('answers undefined for a number the repository does not have', async () => {
    status.mockResolvedValueOnce({ available: true, prs: {}, issues: {}, recheckAfterMs: null });
    await expect(fetchRefKind('/repo', 5)).resolves.toBeUndefined();
  });

  it('answers undefined when the forge is unavailable or the lookup throws', async () => {
    status.mockResolvedValueOnce({ available: false, reason: 'gh missing', recheckAfterMs: null });
    await expect(fetchRefKind('/repo', 5)).resolves.toBeUndefined();
    status.mockRejectedValueOnce(new Error('boom'));
    await expect(fetchRefKind('/repo', 5)).resolves.toBeUndefined();
  });
});
