import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from '@e2e-dev/web';
import { agentFallbackPolicySchema, agentProfileResponseSchema, apiRunSchema, registerProjectResponseSchema } from '@open-mercato/cezar-contract';
import { expect } from 'e2e';

test('composer starts on an automatic backup for a held project account', async ({ app, screen, browser }) => {
  const upstream = createServer((_request, response) => {
    response.writeHead(402).end();
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const endpoint = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`;
  const call = async (path: string, method = 'GET', body?: unknown): Promise<unknown> => {
    const response = await fetch(new URL(`/api/v1${path}`, app.baseUrl), {
      method, headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`${method} ${path} returned ${response.status}`);
    return response.json();
  };
  const accounts = '/workspace/agent-profiles';
  const root = mkdtempSync(join(tmpdir(), 'cezar-composer-fallback-'));
  let projectId: string | undefined;
  let profileId: string | undefined;
  let runPath: string | undefined;
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, timeout: 10_000 });
    git('init', '-q', '-b', 'main');
    git('-c', 'user.name=QA', '-c', 'user.email=qa@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'test: initialize fallback fixture', '--allow-empty');
    const { project } = registerProjectResponseSchema.parse(await call('/projects', 'POST', { root }));
    projectId = project.id;
    const { profile } = agentProfileResponseSchema.parse(await call(`${accounts}/api-key`, 'POST', {
      provider: 'claude', label: 'Composer QA Endpoint', endpoint,
      key: 'fixture-composer-credential', model: 'gateway/fixture-model', allowInference: true, saveWithoutCredit: true,
    }));
    profileId = profile.id;
    expect(profile.apiKey?.state).toBe('no-credit');
    await call(`${accounts}/selection`, 'PUT', { projectId, provider: 'claude', profileId });

    const composer = `/p/${projectId}/new?runner=claude`;
    await app.open(composer);
    const prompt = screen.getByRole('textbox', 'Describe a task for the agent');
    const start = screen.getByRole('button', 'Start task', { exact: true });
    await prompt.fill('Verify the automatic backup for a held endpoint');
    await expect(screen.getByText('Automatic fallback is off.', { exact: false })).toBeVisible();
    await expect(start).toBeDisabled();

    const policy = agentFallbackPolicySchema.parse(await call(`${accounts}/fallback-policy?projectId=${projectId}`));
    await call(`${accounts}/fallback-policy`, 'PUT', {
      projectId, expectedRevision: policy.revision, expectedIncarnation: policy.incarnation,
      enabled: true, candidates: [{ provider: 'claude', profileId: 'default' }],
    });
    await app.open(composer);
    await expect(start).toBeEnabled();
    await start.click();
    await expect(browser).toHaveURL(/\/tasks\//);
    const runId = new URL(await browser.url()).pathname.match(/\/tasks\/([^/]+)/)?.[1];
    if (!runId) throw new Error('The task URL did not contain a run ID');
    runPath = `/p/${projectId}/runs/${runId}`;
    expect(apiRunSchema.parse(await call(runPath)).agentProfile).toBe('default');
  } finally {
    upstream.close();
    if (runPath) await call(`${runPath}/cancel`, 'POST', {}).catch(() => undefined);
    if (profileId) await call(`${accounts}/${profileId}`, 'DELETE');
    if (projectId) await call(`/projects/${projectId}`, 'DELETE');
    rmSync(root, { recursive: true, force: true });
  }
});
