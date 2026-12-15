import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { workspaceUiStatePath } from '../paths.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp } from './server.ts';
import { apiRequest } from './loopback-request.testkit.ts';

/**
 * `GET/PUT /api/v1/ui-state` (#408 — the `skillUsage` addition). The contract under test: the
 * schema is `.passthrough()` so unrelated keys survive a PUT untouched (BACKWARD_COMPATIBILITY.md
 * §3 — additive only); `skillUsage` is a plain `name -> count` map with no shape surprises; and
 * because the top-level merge is SHALLOW, a PUT of `skillUsage` replaces the whole map rather
 * than merging entry-by-entry — exactly what the client's `bumpSkillUsage` (packages/web/src/lib/
 * skills.ts) is written to expect (it always sends the full updated map back).
 */
describe('the ui-state API — skillUsage (#408)', () => {
  let repoRoot: string;
  let store: RunStore;
  let app: Hono;
  const legacyWorkspaceStatePath = workspaceUiStatePath();

  beforeEach(() => {
    rmSync(legacyWorkspaceStatePath, { force: true });
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-uistateapi-'));
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    // The ui-state routes never touch the manager — an empty stub is honest.
    app = createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test' });
  });

  afterEach(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
    rmSync(legacyWorkspaceStatePath, { force: true });
  });

  const uiStatePath = () => join(repoRoot, '.ai/cezar', 'ui-state.json');
  const rawFile = () => JSON.parse(readFileSync(uiStatePath(), 'utf8')) as Record<string, unknown>;

  const get = () => apiRequest(app, '/api/v1/ui-state');
  const put = (body: unknown) =>
    apiRequest(app, '/api/v1/ui-state', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('GET answers {} when no file exists yet', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({});
  });

  it('keeps a legacy workspace skill selection until this project saves its own', async () => {
    mkdirSync(dirname(legacyWorkspaceStatePath), { recursive: true });
    writeFileSync(legacyWorkspaceStatePath, JSON.stringify({ importedSkills: ['om-fix'] }));

    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ importedSkills: ['om-fix'] });
    expect(() => readFileSync(uiStatePath(), 'utf8')).toThrow();
  });

  it('uses this project selection, including an empty one, over the legacy workspace value', async () => {
    mkdirSync(dirname(legacyWorkspaceStatePath), { recursive: true });
    writeFileSync(legacyWorkspaceStatePath, JSON.stringify({ importedSkills: ['om-fix'] }));
    await put({ importedSkills: [] });

    expect(await (await get()).json()).toMatchObject({ importedSkills: [] });
    expect(rawFile().importedSkills).toEqual([]);
  });

  it('PUT skillUsage persists and round-trips through GET', async () => {
    const res = await put({ skillUsage: { 'om-fix': 1, 'om-review': 3 } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ skillUsage: { 'om-fix': 1, 'om-review': 3 } });
    expect(rawFile().skillUsage).toEqual({ 'om-fix': 1, 'om-review': 3 });
  });

  it('persists team-skill selection in this project ui-state', async () => {
    const res = await put({ importedSkills: ['om-fix'] });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ importedSkills: ['om-fix'] });
    expect(rawFile().importedSkills).toEqual(['om-fix']);
  });

  it('a later PUT replaces the whole map (shallow merge) — clients must send the FULL map', async () => {
    await put({ skillUsage: { 'om-fix': 1, 'om-review': 3 } });
    // Sending only the bumped entry would silently drop om-review — the client-side
    // `bumpSkillUsage` always spreads the previous map, exactly to avoid this.
    await put({ skillUsage: { 'om-fix': 2 } });
    expect(rawFile().skillUsage).toEqual({ 'om-fix': 2 });
  });

  it('a skillUsage PUT never disturbs unrelated existing keys (additive, #3 BACKWARD_COMPATIBILITY)', async () => {
    await put({ lastTask: { source: 'skill', ref: 'om-fix' }, lastAutonomous: true });
    await put({ skillUsage: { 'om-fix': 1 } });
    const raw = rawFile();
    expect(raw.lastTask).toEqual({ source: 'skill', ref: 'om-fix' });
    expect(raw.lastAutonomous).toBe(true);
    expect(raw.skillUsage).toEqual({ 'om-fix': 1 });
  });

  it('rejects a malformed skillUsage value instead of writing garbage', async () => {
    const res = await put({ skillUsage: { 'om-fix': 'a lot' } });
    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toHaveProperty('error');
  });

  // ---- lastTask: the "no skill" value ---------------------------------------------------------
  // The composer can run a task with NO skill and no workflow (the plain built-in quick-task).
  // `null` is how that choice is recorded, and it has to be a real value rather than an omitted
  // key: omitting it leaves whatever the previous run stored, because the merge is shallow.
  describe('lastTask records "nothing picked" as null', () => {
    it('accepts null, writes it, and round-trips it through GET', async () => {
      const res = await put({ lastTask: null });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ lastTask: null });
      expect(rawFile()).toHaveProperty('lastTask', null);
      expect(await (await get()).json()).toMatchObject({ lastTask: null });
    });

    it('null REPLACES a stored source — an omitted key would have kept it', async () => {
      await put({ lastTask: { source: 'skill', ref: 'om-fix' } });
      await put({ lastTask: null });
      expect(rawFile().lastTask).toBeNull();
      // The omitted-key case, for contrast: the shallow merge keeps what is already there.
      await put({ lastTask: { source: 'skill', ref: 'om-fix' } });
      await put({ lastAutonomous: true });
      expect(rawFile().lastTask).toEqual({ source: 'skill', ref: 'om-fix' });
    });

    it('still refuses a malformed source', async () => {
      expect((await put({ lastTask: { source: 'nonsense', ref: 'x' } })).status).toBe(400);
      expect((await put({ lastTask: { source: 'skill' } })).status).toBe(400);
    });
  });

  // ---- githubSort: the GitHub tab's list order -----------------------------------------------
  // Additive presentation pref, the twin of `githubView`. The whole point is that an OLD file
  // (and an old cockpit) has no opinion here and must keep behaving as "newest first" — the key
  // may never become something a user has to author or migrate.
  describe('githubSort remembers the GitHub tab list order', () => {
    it('round-trips both directions through GET and the file', async () => {
      expect((await put({ githubSort: 'oldest' })).status).toBe(200);
      expect(rawFile().githubSort).toBe('oldest');
      expect(await (await get()).json()).toMatchObject({ githubSort: 'oldest' });
      await put({ githubSort: 'newest' });
      expect(rawFile().githubSort).toBe('newest');
    });

    it('is absent from a file written before it existed — and GET stays silent about it', async () => {
      await put({ githubView: 'prs' });
      expect(rawFile()).not.toHaveProperty('githubSort');
      expect(await (await get()).json()).not.toHaveProperty('githubSort');
    });

    it('does not disturb githubView, and githubView does not disturb it', async () => {
      await put({ githubView: 'prs' });
      await put({ githubSort: 'oldest' });
      expect(rawFile()).toMatchObject({ githubView: 'prs', githubSort: 'oldest' });
      await put({ githubView: 'issues' });
      expect(rawFile()).toMatchObject({ githubView: 'issues', githubSort: 'oldest' });
    });

    it('refuses an unknown order instead of writing it', async () => {
      const res = await put({ githubSort: 'alphabetical' });
      expect(res.status).toBe(400);
      expect(() => readFileSync(uiStatePath(), 'utf8')).toThrow();
    });
  });

  // ---- bounds ------------------------------------------------------------------------------
  // The body is written straight to ui-state.json, which every cockpit load GETs back and every
  // later PUT re-reads — so an unbounded map is an unbounded file. Every other field in this
  // schema carries a limit; skillUsage now does too, on all three axes.
  describe('skillUsage bounds — unbounded input must never reach the file', () => {
    const usageOf = (entries: number) =>
      Object.fromEntries(Array.from({ length: entries }, (_, i) => [`skill-${i}`, 1]));

    it('a 200-char key is accepted; a 201-char key is refused', async () => {
      expect((await put({ skillUsage: { ['a'.repeat(200)]: 1 } })).status).toBe(200);
      const over = await put({ skillUsage: { ['a'.repeat(201)]: 1 } });
      expect(over.status).toBe(400);
      expect(rawFile().skillUsage).toEqual({ ['a'.repeat(200)]: 1 });
    });

    it('a huge key cannot balloon the file (the 50 MB PUT)', async () => {
      const res = await put({ skillUsage: { ['A'.repeat(50 * 1024 * 1024)]: 1 } });
      // A body this size never reaches the handler's 400 validators — the request-body size
      // guard (#429) refuses it first with 413 Payload Too Large. Either way the point holds:
      // it is refused before any write.
      expect(res.status).toBe(413);
      // Refused before any write — the file must not exist at all.
      expect(() => readFileSync(uiStatePath(), 'utf8')).toThrow();
    });

    it('a count at the cap is accepted; one over it is refused', async () => {
      expect((await put({ skillUsage: { 'om-fix': 1_000_000 } })).status).toBe(200);
      expect((await put({ skillUsage: { 'om-fix': 1_000_001 } })).status).toBe(400);
      expect(rawFile().skillUsage).toEqual({ 'om-fix': 1_000_000 });
    });

    it('200 entries are accepted; 201 are refused', async () => {
      expect((await put({ skillUsage: usageOf(200) })).status).toBe(200);
      const over = await put({ skillUsage: usageOf(201) });
      expect(over.status).toBe(400);
      expect((await over.json()) as { error: string }).toHaveProperty('error');
      // The at-cap map from the previous PUT still stands — the refusal wrote nothing.
      expect(Object.keys(rawFile().skillUsage as object)).toHaveLength(200);
    });
  });
});

describe('PATCH /api/v1/ui-state/prompt-templates (#2749)', () => {
  let repoRoot: string;
  let store: RunStore;
  let app: Hono;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-uistate-patch-'));
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    app = createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test' });
  });
  afterEach(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const send = (method: string, body: unknown) =>
    apiRequest(app, '/api/v1/ui-state/prompt-templates', {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const stored = async () =>
    ((await (await apiRequest(app, '/api/v1/ui-state')).json()) as { promptTemplates?: Array<{ id: string }> })
      .promptTemplates?.map((t) => t.id);
  const tpl = (id: string) => ({ id, label: id, text: `text ${id}` });

  it('two stale writers both keep their templates (last write no longer wins)', async () => {
    const seed = [tpl('a')];
    // Both sessions loaded [a]; each adds its own template.
    expect((await send('PATCH', { upsert: [tpl('b')], seed })).status).toBe(200);
    expect((await send('PATCH', { upsert: [tpl('c')], seed })).status).toBe(200);
    expect(await stored()).toEqual(['a', 'b', 'c']);
  });

  it('applies removals and in-place edits against the current list', async () => {
    await send('PATCH', { upsert: [tpl('b')], seed: [tpl('a')] });
    const res = await send('PATCH', { upsert: [{ ...tpl('a'), label: 'Renamed' }], remove: ['b', 'gone'] });
    const body = (await res.json()) as { promptTemplates: Array<{ id: string; label: string }> };
    expect(body.promptTemplates).toEqual([{ id: 'a', label: 'Renamed', text: 'text a' }]);
  });

  it('serializes concurrent patches', async () => {
    await Promise.all(['x', 'y', 'z'].map((id) => send('PATCH', { upsert: [tpl(id)], seed: [] })));
    expect((await stored())?.slice().sort()).toEqual(['x', 'y', 'z']);
  });

  it('rejects an invalid template without writing', async () => {
    expect((await send('PATCH', { upsert: [{ id: 'a', label: '', text: 't' }] })).status).toBe(400);
    expect(await stored()).toBeUndefined();
  });
});
