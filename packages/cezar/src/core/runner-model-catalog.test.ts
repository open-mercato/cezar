import { describe, expect, it, vi } from 'vitest';
import { RunnerModelCatalog, type ModelOption } from './runner-model-catalog.ts';

const models: ModelOption[] = [
  { id: 'gpt-latest', label: 'GPT Latest', description: 'Latest model' },
];

describe('RunnerModelCatalog', () => {
<<<<<<< HEAD
=======
  it('rechecks models immediately after login, bypassing cached failure and old-account models', async () => {
    const discover = vi.fn().mockRejectedValueOnce(new Error('signed out')).mockResolvedValueOnce(models)
      .mockResolvedValueOnce([{ id: 'composer', label: 'Composer', description: '' }]);
    const catalog = new RunnerModelCatalog({ adapters: { cursor: { discover } } });
    await expect(catalog.get('cursor')).resolves.toMatchObject({ source: 'unavailable' });
    await expect(catalog.refresh('cursor')).resolves.toMatchObject({ source: 'live', models });
    await expect(catalog.refresh('cursor')).resolves.toMatchObject({ models: [{ id: 'composer' }] });
    expect(discover).toHaveBeenCalledTimes(3);
  });

  // #2801: a page load must not pop a Gatekeeper dialog; the user's refresh may.
  it('does not launch a blocked CLI unasked, and resumes once unblocked', async () => {
    let blocked: string | null = 'quarantined';
    const discover = vi.fn().mockResolvedValue(models);
    const catalog = new RunnerModelCatalog({ adapters: { codex: { discover, blocked: () => blocked } } });
    await expect(catalog.get('codex')).resolves.toMatchObject({ source: 'unavailable', models: [], reason: 'quarantined' });
    await expect(catalog.refresh('codex')).resolves.toMatchObject({ source: 'unavailable' });
    expect(discover).not.toHaveBeenCalled();
    blocked = null;
    await expect(catalog.get('codex')).resolves.toMatchObject({ source: 'live', models });
  });

  it('keeps a stale list instead of refreshing a newly blocked CLI, but reprobe still runs it', async () => {
    let now = 0;
    let blocked: string | null = null;
    const discover = vi.fn().mockResolvedValue(models);
    const catalog = new RunnerModelCatalog({ adapters: { codex: { discover, blocked: () => blocked } }, now: () => now });
    await catalog.get('codex');
    blocked = 'quarantined';
    now = 6 * 60 * 1_000;
    await expect(catalog.get('codex')).resolves.toMatchObject({ source: 'cache', stale: true, models });
    expect(discover).toHaveBeenCalledTimes(1);
    await expect(catalog.reprobe('codex')).resolves.toMatchObject({ source: 'live' });
    expect(discover).toHaveBeenCalledTimes(2);
  });

  it('reprobe re-discovers now but keeps the last good list when the probe fails', async () => {
    const discover = vi.fn().mockResolvedValueOnce(models).mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([{ id: 'composer', label: 'Composer', description: '' }]);
    const catalog = new RunnerModelCatalog({ adapters: { cursor: { discover } } });
    await expect(catalog.get('cursor')).resolves.toMatchObject({ source: 'live', models });
    await expect(catalog.reprobe('cursor')).resolves.toMatchObject({ source: 'cache', stale: true, models });
    await expect(catalog.get('cursor')).resolves.toMatchObject({ models });
    await expect(catalog.reprobe('cursor')).resolves.toMatchObject({ source: 'live', models: [{ id: 'composer' }] });
    expect(discover).toHaveBeenCalledTimes(3);
  });

  it('reprobe after an unavailable discovery stays unavailable when it fails again', async () => {
    const discover = vi.fn().mockRejectedValue(new Error('offline'));
    const catalog = new RunnerModelCatalog({ adapters: { cursor: { discover } } });
    await expect(catalog.get('cursor')).resolves.toMatchObject({ source: 'unavailable' });
    await expect(catalog.reprobe('cursor')).resolves.toMatchObject({ source: 'unavailable', stale: false, models: [] });
  });

  it('coalesces a reprobe into a discovery already in flight', async () => {
    let finish!: (value: ModelOption[]) => void;
    const discover = vi.fn().mockImplementationOnce(() => new Promise<ModelOption[]>((resolve) => { finish = resolve; }));
    const catalog = new RunnerModelCatalog({ adapters: { cursor: { discover } } });
    const first = catalog.reprobe('cursor');
    const second = catalog.reprobe('cursor');
    finish(models);
    await expect(first).resolves.toMatchObject({ models });
    await expect(second).resolves.toMatchObject({ models });
    expect(discover).toHaveBeenCalledTimes(1);
  });

  it('waits out a pre-login discovery before refreshing the signed-in account', async () => {
    let finish!: (value: ModelOption[]) => void;
    const discover = vi.fn().mockImplementationOnce(() => new Promise<ModelOption[]>((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce(models);
    const catalog = new RunnerModelCatalog({ adapters: { cursor: { discover } } });
    const beforeLogin = catalog.get('cursor');
    const afterLogin = catalog.refresh('cursor');
    finish([{ id: 'old', label: 'Old', description: '' }]);
    await beforeLogin;
    await expect(afterLogin).resolves.toMatchObject({ models });
    await expect(catalog.get('cursor')).resolves.toMatchObject({ models });
    expect(discover).toHaveBeenCalledTimes(2);
  });

>>>>>>> f310eba (fix(provider-auth): skip macOS-quarantined agent CLIs in background probes (#2801) (#2802))
  it('returns a live discovery, then a cached value for five minutes', async () => {
    let now = 1_000;
    const discover = vi.fn(async () => models);
    const catalog = new RunnerModelCatalog({ adapters: { codex: { discover } }, now: () => now });

    await expect(catalog.get('codex')).resolves.toEqual({
      runner: 'codex', models, source: 'live', stale: false,
    });
    now += 299_999;
    await expect(catalog.get('codex')).resolves.toEqual({
      runner: 'codex', models, source: 'cache', stale: false,
    });
    expect(discover).toHaveBeenCalledTimes(1);

    now += 1;
    await catalog.get('codex');
    expect(discover).toHaveBeenCalledTimes(2);
  });

  it('coalesces concurrent refreshes into the same discovery', async () => {
    let resolveDiscovery!: (value: ModelOption[]) => void;
    const discover = vi.fn(() => new Promise<ModelOption[]>((resolve) => { resolveDiscovery = resolve; }));
    const catalog = new RunnerModelCatalog({ adapters: { codex: { discover } } });

    const first = catalog.get('codex');
    const second = catalog.get('codex');
    expect(discover).toHaveBeenCalledTimes(1);
    resolveDiscovery(models);
    await expect(Promise.all([first, second])).resolves.toEqual([
      { runner: 'codex', models, source: 'live', stale: false },
      { runner: 'codex', models, source: 'live', stale: false },
    ]);
  });

  it('serves a soft-expired healthy catalog and single-flights its background refresh', async () => {
    let now = 0;
    let resolveDiscovery!: (value: ModelOption[]) => void;
    const discover = vi.fn()
      .mockResolvedValueOnce(models)
      .mockImplementationOnce(() => new Promise<ModelOption[]>((resolve) => { resolveDiscovery = resolve; }));
    const catalog = new RunnerModelCatalog({
      adapters: { codex: { discover } }, now: () => now, ttlMs: 10, usableTtlMs: 100,
    });

    await catalog.get('codex');
    now = 10;
    await expect(Promise.all([catalog.get('codex'), catalog.get('codex'), catalog.get('codex')])).resolves.toEqual([
      { runner: 'codex', models, source: 'cache', stale: false },
      { runner: 'codex', models, source: 'cache', stale: false },
      { runner: 'codex', models, source: 'cache', stale: false },
    ]);
    expect(discover).toHaveBeenCalledTimes(2);
    resolveDiscovery(models);
    await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(2));
  });

  it('waits at the usable boundary and preserves the last-success age after failure', async () => {
    let now = 0;
    let rejectDiscovery!: (error: Error) => void;
    const discover = vi.fn()
      .mockResolvedValueOnce(models)
      .mockImplementationOnce(() => new Promise<ModelOption[]>((_, reject) => { rejectDiscovery = reject; }));
    const catalog = new RunnerModelCatalog({
      adapters: { codex: { discover } }, now: () => now, ttlMs: 10, usableTtlMs: 100,
    });

    await catalog.get('codex');
    now = 10;
    await expect(catalog.get('codex')).resolves.toEqual({
      runner: 'codex', models, source: 'cache', stale: false,
    });
    now = 100;
    const refresh = catalog.get('codex');
    expect(discover).toHaveBeenCalledTimes(2);
    rejectDiscovery(new Error('token=/secret/path account@example.test'));
    await expect(refresh).resolves.toEqual({
      runner: 'codex', models, source: 'cache', stale: true,
      reason: 'Codex model discovery is temporarily unavailable',
    });
    now = 109;
    await expect(catalog.get('codex')).resolves.toMatchObject({ stale: true, models });
    expect(discover).toHaveBeenCalledTimes(2);
    now = 110;
    const retry = catalog.get('codex');
    expect(discover).toHaveBeenCalledTimes(3);
    await expect(retry).resolves.toMatchObject({ stale: true, models });
  });

  it('returns a sanitized unavailable result when no good value exists', async () => {
    const discover = vi.fn().mockRejectedValue(new Error('spawn /private/bin ENOENT: API_KEY=secret'));
    const catalog = new RunnerModelCatalog({ adapters: { codex: { discover } } });

    const result = await catalog.get('codex');
    expect(result).toEqual({
      runner: 'codex',
      models: [],
      source: 'unavailable',
      stale: false,
      reason: 'Codex model discovery is temporarily unavailable',
    });
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(JSON.stringify(result)).not.toContain('/private');
    await catalog.get('codex');
    expect(discover).toHaveBeenCalledOnce();
  });

  it('keeps an unavailable result on the short retry cooldown, not the usable window', async () => {
    let now = 0;
    const discover = vi.fn().mockRejectedValue(new Error('spawn /private/bin ENOENT'));
    const catalog = new RunnerModelCatalog({
      adapters: { codex: { discover } }, now: () => now, ttlMs: 10, usableTtlMs: 100,
    });

    await catalog.get('codex');
    now = 9;
    await catalog.get('codex');
    expect(discover).toHaveBeenCalledOnce();
    now = 10;
    await catalog.get('codex');
    expect(discover).toHaveBeenCalledTimes(2);
  });

  it('does not let one runner cache or in-flight request affect another', async () => {
    const codex = vi.fn(async () => models);
    const claude = vi.fn(async () => [{ id: 'opus', label: 'Opus', description: '' }]);
    const catalog = new RunnerModelCatalog({ adapters: { codex: { discover: codex }, claude: { discover: claude } } });

    await Promise.all([catalog.get('codex'), catalog.get('claude')]);
    expect(codex).toHaveBeenCalledOnce();
    expect(claude).toHaveBeenCalledOnce();
  });
});
