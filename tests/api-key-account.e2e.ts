import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { agentProfilesResponseSchema, managerSummarySchema } from '@open-mercato/cezar-contract';
import { openManagerSettings } from './helpers/manager-settings';

test('API-key account setup, model choice, replacement and sign-out', { timeout: 90_000 }, async ({ app, screen, browser }) => {
  const valid = 'fixture-browser-credential';
  let inferenceChecks = 0;
  const upstream = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    request.resume();
    const inference = request.method === 'POST' && request.url === '/v1/responses';
    if (inference) inferenceChecks++;
    if (request.headers.authorization !== `Bearer ${valid}`) {
      response.statusCode = 403;
      response.end(JSON.stringify({ error: 'Bad key' }));
    } else if (inference) {
      response.end(JSON.stringify({
        status: 'completed',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hi' }] }],
      }));
    } else if (request.method === 'GET' && request.url === '/v1/models') {
      response.end(JSON.stringify({ data: [{ id: 'vendor/served-model' }] }));
    } else {
      response.statusCode = 404;
      response.end();
    }
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const endpoint = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`;
  const name = `Endpoint QA ${process.pid}`;
  const call = (path: string, method = 'GET', body?: unknown) => fetch(new URL(`/api/v1/workspace/${path}`, app.baseUrl), {
    method, headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const profiles = async () => agentProfilesResponseSchema.parse(await (await call('agent-profiles')).json()).profiles;
  let managerId: string | undefined;
  try {
    await browser.setViewport({ width: 1400, height: 900 });
    await app.open('/settings/global/agents');
    await screen.getByRole('button', 'Add account', { exact: true }).click();
    await screen.getByRole('radio', /Codex/).click();
    await screen.getByRole('radio', /Connect with API key/).click();
    await screen.getByLabel('Account name').fill(name);
    await screen.getByRole('button', 'Continue · sign in').click();
    await screen.getByLabel('Endpoint URL').fill(endpoint);
    await screen.getByLabel('API key', { exact: true }).fill('fixture-rejected-credential');
    await screen.getByRole('button', 'Check and connect').click();
    const consent = screen.getByLabel('Run a short billable model check');
    await expect(consent).toBeVisible();
    expect(inferenceChecks).toBe(0);
    await screen.getByLabel('Model ID').fill('vendor/served-model');
    await consent.check();
    const connect = screen.getByRole('button', 'Check model and connect');
    await connect.click();
    await expect(screen.getByRole('alert')).toContainText('didn’t accept that key');
    expect(inferenceChecks).toBe(1);
    await screen.getByLabel('API key', { exact: true }).fill(valid);
    await connect.click();
    await expect(screen.getByRole('status', { visible: true }).filter({ hasText: 'is signed in' })).toContainText(name);
    expect(inferenceChecks).toBe(2);
    await screen.getByRole('button', 'Done', { exact: true }).click();
    const profile = (await profiles()).find((row) => row.label === name)!;
    expect(profile.apiKey?.models).toEqual(['vendor/served-model']);

    const manager = managerSummarySchema.parse(await (await call('managers', 'POST', {
      name, instructions: '', projects: 'all', runner: 'codex', agentProfile: profile.id, cronMinutes: 0, followUp: false,
    })).json());
    managerId = manager.id;
    await app.open(`/manager/${manager.id}`);
    await openManagerSettings(screen, browser);
    await browser.locator('[data-slot="manager-chain-row"]').click();
    await screen.getByRole('button', 'Model and effort', { exact: true }).click();
    await expect(screen.getByRole('menuitemradio', 'vendor/served-model', { exact: true })).toBeVisible();
    await screen.getByRole('menuitem', 'Enter model ID…').click();
    await screen.getByLabel('Model ID').fill('policy/typed-model');
    await screen.getByRole('button', 'Use model', { exact: true }).click();
    await expect.poll(async () => managerSummarySchema.parse(await (await call(`managers/${manager.id}`)).json()).model).toBe('policy/typed-model');

    await browser.setViewport({ width: 390, height: 844 });
    await app.open('/settings/global/agents');
    const row = browser.locator(`[data-slot="account-row"][data-account="${profile.id}"]`);
    await expect(row).toContainText('Pay per token');
    await row.getByRole('button', { name: 'Manage', exact: true }).click();
    await row.getByRole('button', { name: 'Replace key', exact: true }).click();
    await expect(screen.getByRole('dialog')).toBeVisible();
    await screen.getByLabel('API key', { exact: true }).fill(valid);
    await screen.getByLabel('Run a short billable model check').check();
    await screen.getByRole('button', 'Check and save key').click();
    await expect(screen.getByRole('dialog')).toBeHidden();
    await row.getByRole('button', { name: 'Sign out', exact: true }).click();
    await browser.locator('[role=alertdialog]').getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(row).toContainText('Signed out');
    expect((await profiles()).find((entry) => entry.id === profile.id)?.apiKey?.state).toBe('signed-out');
  } finally {
    upstream.close();
    if (managerId) await call(`managers/${managerId}`, 'DELETE');
    const created = (await profiles()).find((row) => row.label === name);
    if (created) await call(`agent-profiles/${created.id}`, 'DELETE');
  }
});
