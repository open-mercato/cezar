import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Manager } from '@open-mercato/cezar-contract';
import { clearSortAccountHolds, cleanSortError, resolveSortAccounts } from './migration-sort-model.ts';
import type { ManagerState } from './store.ts';

function manager(over: Partial<Manager> = {}): Manager {
  return {
    id: 'm1',
    name: 'Acme Manager',
    instructions: '',
    projects: ['p1', 'p2'],
    runner: 'claude',
    model: 'opus',
    agentProfile: 'second-account',
    cronMinutes: 0,
    jobs: [],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...over,
  } as Manager;
}

describe('resolveSortAccounts (Main → Backup account selection)', () => {
  let home: string;
  let profileDirA: string;
  let profileDirB: string;

  beforeEach(() => {
    clearSortAccountHolds();
    home = mkdtempSync(join(tmpdir(), 'cez-sort-acc-'));
    profileDirA = join(home, 'claude-work');
    profileDirB = join(home, 'claude-work2');
    mkdirSync(profileDirA, { recursive: true });
    mkdirSync(profileDirB, { recursive: true });
    vi.stubEnv('CEZ_HOME', home);
    vi.stubEnv('CEZ_DRY_RUN', '0');
    vi.stubEnv('CEZ_TRIAL', '0');
    writeFileSync(
      join(home, 'agent-accounts.json'),
      JSON.stringify({
        version: 1,
        accounts: [
          { id: 'second-account', provider: 'claude', configDir: profileDirA, label: 'Klaudiusz US', addedAt: '2026-11-01T00:00:00.000Z' },
          { id: 'second', provider: 'claude', configDir: profileDirB, label: 'Second Co', addedAt: '2026-11-01T00:00:00.000Z' },
        ],
        defaults: {},
        selections: {},
      }),
    );
  });

  afterEach(() => {
    clearSortAccountHolds();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it('skips a Main account held in manager state.chain.holds and preselects an open Main with its main model', async () => {
    const now = Date.parse('2026-12-02T13:00:00.000Z');
    const m = manager({
      taskAgents: [
        { runner: 'claude', agentProfile: 'second-account', role: 'main' },
        { runner: 'claude', agentProfile: 'second', role: 'main' },
      ],
    });
    const state = {
      chain: {
        holds: {
          'claude|second-account': {
            until: '2026-12-03T00:01:00.000Z',
            reason: 'usage-limit',
            accountKey: 'claude:second-account',
          },
        },
      },
    } as unknown as ManagerState;

    const res = await resolveSortAccounts([m], undefined, {
      managerState: () => state,
      now: () => now,
      env: process.env,
    });

    expect(res.selectedAccountId).toBe('claude:second');
    const held = res.accounts.find((a) => a.id === 'claude:second-account');
    expect(held).toMatchObject({
      available: false,
      label: 'Claude · Klaudiusz US',
      model: 'opus',
      role: 'main',
    });
    expect(held?.unavailableReason).toContain('Out of limits until');
    const picked = res.accounts.find((a) => a.id === 'claude:second');
    expect(picked).toMatchObject({ available: true, label: 'Claude · Second Co', model: 'opus', role: 'main' });
  });

  it('falls back to a Backup account only when every Main account is out of limits', async () => {
    const now = Date.parse('2026-12-02T13:00:00.000Z');
    const m = manager({
      agentProfile: 'second-account',
      taskAgents: [
        { runner: 'claude', agentProfile: 'second-account', role: 'main' },
        { runner: 'claude', agentProfile: 'second', role: 'backup' },
      ],
    });
    const res = await resolveSortAccounts([m], undefined, {
      accountHolds: () => ({
        deadlines: new Map([['claude:second-account', now + 3_600_000]]),
        deadline: new Set(['claude:second-account']),
        inFlight: new Set(),
      }),
      now: () => now,
      env: process.env,
    });
    expect(res.selectedAccountId).toBe('claude:second');
    expect(res.accounts.find((a) => a.id === 'claude:second')?.role).toBe('backup');
  });

  it('marks an account with a missing profile folder unavailable, and keeps non-Claude agents available in trial copy', async () => {
    writeFileSync(
      join(home, 'agent-accounts.json'),
      JSON.stringify({
        version: 1,
        accounts: [
          { id: 'automations', provider: 'claude', configDir: join(home, 'agent-homes/claude/automations'), label: 'Automations', addedAt: '2026-11-01T00:00:00.000Z' },
        ],
        defaults: {},
        selections: {},
      }),
    );
    const m1 = manager({
      agentProfile: 'automations',
      taskAgents: [
        { runner: 'claude', agentProfile: 'automations', role: 'main' },
        { runner: 'claude', agentProfile: 'default', role: 'main' },
      ],
    });
    const m2 = manager({
      id: 'm2',
      name: 'Codex & Agy',
      runner: 'codex',
      model: 'gpt-6.2-sol',
      agentProfile: undefined,
      taskAgents: [
        { runner: 'codex', role: 'main' },
        { runner: 'antigravity', role: 'backup' },
      ],
    });
    const res = await resolveSortAccounts([m1, m2], undefined, {
      env: { ...process.env, CEZ_DRY_RUN: '1', CEZ_TRIAL: '1' },
    });
    expect(res.selectedAccountId).toBe('claude:default');
    expect(res.accounts.find((a) => a.id === 'claude:automations')).toMatchObject({
      available: false,
      unavailableReason: 'Account folder is missing',
    });
    expect(res.accounts.find((a) => a.id === 'codex:default')).toMatchObject({
      available: true,
      label: 'Codex · Default',
      model: 'gpt-6.2-sol',
      role: 'main',
    });
    expect(res.accounts.find((a) => a.id === 'antigravity:default')).toMatchObject({
      available: true,
      label: 'Antigravity · Default',
      role: 'backup',
    });
  });
});

describe('cleanSortError', () => {
  it('strips leading warnings and keeps the credit/limit line verbatim', () => {
    const raw = [
      'Warning: this sign-in ends between 2026-12-07 and 2026-12-10.',
      "You're out of usage credits · resets Jan 1, 2027 at 1am (Europe/Warsaw)",
    ].join('\n');
    expect(cleanSortError(raw)).toBe("You're out of usage credits · resets Jan 1, 2027 at 1am (Europe/Warsaw)");
  });

  it('explains timeouts and empty output in plain words', () => {
    expect(cleanSortError('inactivity timeout after 180000ms')).toContain('Timed out waiting for the model');
    expect(cleanSortError('')).toContain('empty response');
  });
});
