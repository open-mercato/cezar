import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sayRouteResponseSchema } from '@open-mercato/cezar-contract';
import type { ManagerEngine } from '../managers/engine.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp } from './server.ts';

const JSON_HEADERS = { 'content-type': 'application/json', host: '127.0.0.1' };
const MANAGERS = '/api/v1/workspace/managers';
const ROUTE = '/api/v1/workspace/say/route';

describe('POST /api/v1/workspace/say/route', () => {
  let root: string;
  let home: string;
  let store: RunStore;
  let engine: ManagerEngine;
  let app: ReturnType<typeof createApp>;
  const saved = { CEZ_HOME: process.env.CEZ_HOME, CEZ_DRY_RUN: process.env.CEZ_DRY_RUN, CEZ_MANAGERS: process.env.CEZ_MANAGERS };

  const request = (path: string, method: string, body?: unknown) => app.request(path, {
    method, headers: JSON_HEADERS, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const route = async (body: unknown) => {
    const response = await request(ROUTE, 'POST', body);
    expect(response.status).toBe(200);
    return sayRouteResponseSchema.parse(await response.json());
  };
  const workspace = async (name: string) => {
    const response = await request(MANAGERS, 'POST', { name, instructions: 'Watch', projects: 'all' });
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  };
  const goal = async (managerId: string, title: string) => {
    const response = await request(`${MANAGERS}/${managerId}/goals`, 'POST', { title, kind: 'ongoing' });
    expect(response.status).toBe(201);
    return ((await response.json()) as { goal: { id: string } }).goal.id;
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cez-say-route-'));
    home = mkdtempSync(join(tmpdir(), 'cez-say-route-home-'));
    process.env.CEZ_HOME = home;
    process.env.CEZ_DRY_RUN = '1';
    delete process.env.CEZ_MANAGERS;
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    store = RunStore.open(join(root, '.ai/cezar'));
    app = createApp({
      repoRoot: root,
      version: 'test',
      store,
      manager: { startRun: vi.fn(), isActive: () => false } as unknown as RunManager,
      onManagerEngine: (built) => { engine = built; },
    });
  });

  afterEach(async () => {
    await engine.shutdown();
    store.flush();
    Object.assign(process.env, saved);
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key];
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  it('answers no target before any workspace exists', async () => {
    expect(await route({ text: 'Set up the release notes' })).toEqual({ target: null, sure: true, alternative: null, reason: 'a new workspace for the repository cezar runs in' });
  });

  it('is sure of a goal of the workspace in view that the text clearly means, never one of another workspace', async () => {
    const shop = await workspace('Storefront');
    const notes = await workspace('Notes');
    const checkout = await goal(shop, 'Ship checkout redesign');
    expect(await route({ text: 'Ship the checkout redesign', currentWorkspaceId: shop })).toEqual({
      target: { workspaceId: shop, workspaceName: 'Storefront', goalId: checkout, goalTitle: 'Ship checkout redesign', paused: false },
      sure: true,
      alternative: null,
      reason: 'as a message · matches “Ship checkout redesign”',
    });
    // Shared title words, typed in Notes (item-a7bf0f): the Notes chat decides.
    const answer = await route({ text: 'The checkout redesign needs a coupon field', currentWorkspaceId: notes });
    expect(answer.target).toEqual({ workspaceId: notes, workspaceName: 'Notes', paused: false });
  });

  it('guesses the workspace in view, offers one alternative, and breaks a tie with it', async () => {
    const shop = await workspace('Storefront');
    const notes = await workspace('Notes');
    const guess = await route({ text: 'Make it nicer', currentWorkspaceId: shop });
    expect(guess.sure).toBe(false);
    expect(guess.target?.workspaceId).toBe(shop);
    expect(guess.alternative?.workspaceId).toBe(notes);

    const a = await goal(shop, 'Faster search results');
    const b = await goal(notes, 'Faster search results');
    // The same goal name in two workspaces: the one in view keeps it, and the other is never offered.
    const tie = await route({ text: 'faster search results please', currentWorkspaceId: notes });
    expect(tie).toMatchObject({ target: { workspaceId: notes, goalId: b }, sure: true, alternative: null });
    expect((await route({ text: 'faster search results please', currentWorkspaceId: shop })).target).toMatchObject({ workspaceId: shop, goalId: a });
  });

  it('flags a paused workspace instead of resuming it', async () => {
    const shop = await workspace('Storefront');
    expect((await request(`${MANAGERS}/${shop}`, 'PATCH', { active: false })).status).toBe(200);
    const answer = await route({ text: '@storefront tidy the header' });
    expect(answer.target).toEqual({ workspaceId: shop, workspaceName: 'Storefront', paused: true });
    expect(((await (await request(`${MANAGERS}/${shop}`, 'GET')).json()) as { inactive?: unknown }).inactive).toBeDefined();
  });

  it('validates the body and is off under CEZ_MANAGERS=0', async () => {
    expect((await request(ROUTE, 'POST', { text: 'x', extra: 1 })).status).toBe(400);
    process.env.CEZ_MANAGERS = '0';
    expect((await request(ROUTE, 'POST', { text: 'x' })).status).toBe(409);
  });

  it('takes Options as task defaults on both send routes, beside the text, and refuses an unknown key', async () => {
    const shop = await workspace('Storefront');
    const checkout = await goal(shop, 'Ship checkout redesign');
    const taskDefaults = { runner: 'codex', model: 'gpt-5', workflow: 'bugfix' };
    expect((await request(`${MANAGERS}/${shop}/messages`, 'POST', { text: 'Tidy the header', taskDefaults })).status).toBe(200);
    expect((await request(`${MANAGERS}/${shop}/goals/${checkout}/messages`, 'POST', { text: 'Add a coupon field', taskDefaults: { workflow: 'bugfix' } })).status).toBe(201);
    const users = async (path: string) => ((await (await request(path, 'GET')).json()) as { messages: Array<{ kind: string; text: string; taskDefaults?: unknown }> })
      .messages.filter((message) => message.kind === 'user');
    expect(await users(`${MANAGERS}/${shop}/messages`)).toEqual([expect.objectContaining({ text: 'Tidy the header', taskDefaults })]);
    expect(await users(`${MANAGERS}/${shop}/goals/${checkout}/messages`)).toEqual([expect.objectContaining({ text: 'Add a coupon field', taskDefaults: { workflow: 'bugfix' } })]);
    expect((await request(`${MANAGERS}/${shop}/messages`, 'POST', { text: 'x', taskDefaults: { effort: 'high' } })).status).toBe(400);
    expect((await request(`${MANAGERS}/${shop}/goals/${checkout}/messages`, 'POST', { text: 'x', taskDefaults: { runner: 'nope' } })).status).toBe(400);
  });
});
