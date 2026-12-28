import { capabilitiesSchema } from '@open-mercato/cezar-contract';
import { describe, expect, it } from 'vitest';
import { extensionsUnavailableReason } from './extensions.js';
import {
  agentAccountsEnabled,
  isLoopbackHost,
  isLoopbackHostHeader,
  normalizeHostname,
  designPicker,
  resolveCapabilities,
  extensionsRuntimeAllowed,
} from './capabilities.ts';

/**
 * `resolveCapabilities` takes its env as a parameter, so these drive it
 * directly rather than mutating `process.env`.
 *
 * The two loopback predicates sit at different trust seams and must not be
 * collapsed into one (#426 / #467 review):
 *   - `isLoopbackHost(bindHost)`   — our own config. Undefined = "we defaulted
 *                                     to the loopback bind" ⇒ trusted.
 *   - `isLoopbackHostHeader(host)` — an attacker-controlled request header.
 *                                     Absent or unparseable ⇒ untrusted.
 * Both share an *anchored* address match: a `127.` string prefix also matches
 * registrable hostnames like `127.0.0.1.evil.com`, which was the DNS-rebinding
 * bypass this pair replaced.
 */

const REAL_LOOPBACK = [
  'localhost',
  'LOCALHOST',
  '127.0.0.1',
  '127.1.2.3',
  '127.255.255.255',
  '::1',
  '[::1]',
  '0:0:0:0:0:0:0:1',
  '::ffff:127.0.0.1',
  '[::ffff:127.1.2.3]:4321',
  '0:0:0:0:0:ffff:7f00:1',
];

// Every one of these is registrable by an attacker and resolvable to 127.0.0.1.
const NOT_LOOPBACK = [
  '127.0.0.1.evil.com',
  '127.evil.com',
  '127.0.0.1.nip.io',
  '1270.0.0.1',
  '127.0.0.1x',
  '127.0.0.256',
  '127.0.0',
  'localhost.evil.com',
  // Malformed authorities: a lax parser normalizes each of these down to a
  // loopback name. They must fail closed instead.
  '[::1]@evil.com',
  '[::1]evil.com',
  '[::1]x',
  '127.0.0.1%2eevil.com',
  'localhost%.evil.com',
  '127.0.0.1:evil.com',
  'evil.com:80:127.0.0.1',
  '0.0.0.0',
  '192.168.1.10',
  'example.com',
  '::2',
  '::1:1',
  '::ffff:192.168.1.1',
  '::ffff:127.0.0.256',
  '::ffff:127.0.0',
  '::ffff:127.0.0.1.evil.com',
  '::ffff:127.0.0.1:80',
  '[::ffff:127.0.0.1]evil.com',
  '::ffff:127.00.0.1',
  '::ffff:127.0.0.01',
  '[::ffff:127.00.0.1]',
  '[::ffff:127.0.0.01]',
];

/** Depends on the machine's notifier; pinned by its own test below. */
const MANAGER_NOTIFY = expect.any(Boolean);

describe('managerSystemNotifications', () => {
  it('never fires from a hosted cockpit, a dry run, or with managers off', () => {
    expect(resolveCapabilities({ CEZ_REMOTE: '1' }, '0.0.0.0').managerSystemNotifications).toBe(false);
    expect(resolveCapabilities({ CEZ_DRY_RUN: '1' }).managerSystemNotifications).toBe(false);
    expect(resolveCapabilities({ CEZ_MANAGERS: '0' }).managerSystemNotifications).toBe(false);
  });
});

describe('normalizeHostname', () => {
  it.each([
    ['127.0.0.1:4321', '127.0.0.1'],
    // IPv6 is canonicalized to all 8 groups, so every spelling of ::1 — and the
    // compressed form `new URL().hostname` emits — compares equal.
    ['[::1]:4321', '0:0:0:0:0:0:0:1'],
    ['[0:0:0:0:0:0:0:1]:4321', '0:0:0:0:0:0:0:1'],
    ['[0000:0000:0000:0000:0000:0000:0000:0001]', '0:0:0:0:0:0:0:1'],
    ['::1', '0:0:0:0:0:0:0:1'], // bare IPv6 literal: >1 colon, so never `name:port`
    ['[::ffff:127.0.0.1]:4321', '0:0:0:0:0:ffff:7f00:1'],
    ['::ffff:127.1.2.3', '0:0:0:0:0:ffff:7f01:203'],
    ['::ffff:7f00:1', '0:0:0:0:0:ffff:7f00:1'],
    ['LocalHost.:4321', 'localhost'], // lowercased, trailing FQDN dot dropped
    ['fe80::1%eth0', 'fe80:0:0:0:0:0:0:1'], // IPv6 zone id stripped
    ['[::1%25eth0]:4321', '0:0:0:0:0:0:0:1'], // bracketed, zone id + port
  ])('normalizes %s → %s', (input, expected) => {
    expect(normalizeHostname(input)).toBe(expected);
  });

  it.each([
    '[::1]@evil.com', // trailing junk after the bracket
    '[::1]evil.com',
    '127.0.0.1:evil.com', // port that is not digits
    'evil.com:80:127.0.0.1',
    '::ffff:127.0.0.1:80',
    '[::ffff:127.0.0.1]evil.com',
    '[::ffff:127.0.0.256]',
    '::ffff:127.00.0.1',
    '::ffff:127.0.0.01',
    '[::ffff:127.00.0.1]',
    '[::ffff:127.0.0.01]',
  ])('returns "" for the unparseable authority %s', (input) => {
    expect(normalizeHostname(input)).toBe('');
  });

  it('only strips a % zone id at the end, never mid-hostname', () => {
    // `.replace(/%.*$/, '')` would truncate these to a loopback name.
    expect(normalizeHostname('127.0.0.1%2eevil.com')).toBe('127.0.0.1%2eevil.com');
    expect(normalizeHostname('localhost%.evil.com')).toBe('localhost%.evil.com');
  });
});

describe('isLoopbackHostHeader (untrusted request header)', () => {
  it.each(REAL_LOOPBACK)('accepts the real loopback host %s', (host) => {
    expect(isLoopbackHostHeader(host)).toBe(true);
  });

  it.each(NOT_LOOPBACK)('rejects the non-loopback host %s', (host) => {
    expect(isLoopbackHostHeader(host)).toBe(false);
  });

  it('rejects a missing Host header — absent is untrusted, not "defaulted"', () => {
    expect(isLoopbackHostHeader(undefined)).toBe(false);
    expect(isLoopbackHostHeader('')).toBe(false);
  });

  it('accepts loopback hosts that carry a port or brackets', () => {
    expect(isLoopbackHostHeader('127.0.0.1:4321')).toBe(true);
    expect(isLoopbackHostHeader('[::1]:4321')).toBe(true);
    expect(isLoopbackHostHeader('localhost.:4321')).toBe(true);
  });
});

describe('isLoopbackHost (our own bind host)', () => {
  it('treats the default bind (undefined) as loopback', () => {
    expect(isLoopbackHost(undefined)).toBe(true);
  });

  it.each(REAL_LOOPBACK)('accepts %s', (host) => {
    expect(isLoopbackHost(host)).toBe(true);
  });

  it.each(NOT_LOOPBACK)('rejects %s', (host) => {
    expect(isLoopbackHost(host)).toBe(false);
  });
});

describe('resolveCapabilities — terminal (CEZ_TERMINAL)', () => {
  it('follows localHandoff when unset: on locally, off when hosted', () => {
    expect(resolveCapabilities({}, '127.0.0.1').terminal).toBe(true);
    expect(resolveCapabilities({ CEZ_REMOTE: '1' }, undefined).terminal).toBe(false);
    expect(resolveCapabilities({}, '0.0.0.0').terminal).toBe(false);
  });

  it('=1 opts a hosted cockpit in; =0 turns it off everywhere', () => {
    expect(resolveCapabilities({ CEZ_REMOTE: '1', CEZ_TERMINAL: '1' }, '0.0.0.0').terminal).toBe(true);
    expect(resolveCapabilities({ CEZ_TERMINAL: '0' }, '127.0.0.1').terminal).toBe(false);
  });
});

describe('resolveCapabilities — localHandoff', () => {
  it('is on for a default local bind', () => {
    expect(resolveCapabilities({}, undefined).localHandoff).toBe(true);
  });

  it('is on for an explicit loopback bind', () => {
    expect(resolveCapabilities({}, '127.0.0.1').localHandoff).toBe(true);
  });

  it('is off when CEZ_REMOTE=1', () => {
    expect(resolveCapabilities({ CEZ_REMOTE: '1' }, undefined).localHandoff).toBe(false);
  });

  it('is off for a non-loopback bind host', () => {
    expect(resolveCapabilities({}, '0.0.0.0').localHandoff).toBe(false);
  });
});

describe('agentAccountsEnabled', () => {
  it('is available locally without configuration', () => {
    expect(agentAccountsEnabled({})).toBe(true);
  });

  it('is off remotely unless the operator opts in with exact 1', () => {
    expect(agentAccountsEnabled({ CEZ_REMOTE: '1' })).toBe(false);
    expect(agentAccountsEnabled({}, '0.0.0.0')).toBe(false);
    expect(agentAccountsEnabled({ CEZ_REMOTE: '1', CEZ_REMOTE_AGENT_ACCOUNTS: 'true' })).toBe(false);
    expect(agentAccountsEnabled({ CEZ_REMOTE: '1', CEZ_REMOTE_AGENT_ACCOUNTS: '1' })).toBe(true);
    expect(agentAccountsEnabled({ CEZ_REMOTE_AGENT_ACCOUNTS: '1' }, '0.0.0.0')).toBe(true);
  });
});

describe('resolveCapabilities — designMode (spec 2026-10-09-design-mode)', () => {
  it('is on for a local cockpit by default', () => {
    expect(resolveCapabilities({}, undefined).designMode).toBe(true);
    expect(resolveCapabilities({}, '127.0.0.1').designMode).toBe(true);
  });

  it('is off with CEZ_DESIGN_MODE=0', () => {
    expect(resolveCapabilities({ CEZ_DESIGN_MODE: '0' }, undefined).designMode).toBe(false);
  });

  it('is off on a hosted cockpit, even with CEZ_DESIGN_MODE=1 — a loopback mirror reaches nobody', () => {
    expect(resolveCapabilities({ CEZ_REMOTE: '1', CEZ_DESIGN_MODE: '1' }, undefined).designMode).toBe(false);
    expect(resolveCapabilities({ CEZ_DESIGN_MODE: '1' }, '0.0.0.0').designMode).toBe(false);
    expect(resolveCapabilities({ CEZ_REMOTE: '1' }, undefined)).not.toHaveProperty('designPicker');
  });

  it('names the picker: mirror locally, host only for CEZ_REMOTE=1 + CEZ_DESIGN_MODE=hosted (spec 2026-11-28)', () => {
    expect(designPicker({}, undefined)).toBe('mirror');
    expect(designPicker({ CEZ_DESIGN_MODE: 'hosted' }, undefined)).toBe('mirror');
    expect(designPicker({ CEZ_REMOTE: '1', CEZ_DESIGN_MODE: 'hosted' }, undefined)).toBe('host');
    expect(designPicker({ CEZ_DESIGN_MODE: 'hosted' }, '0.0.0.0')).toBeNull();
    expect(designPicker({ CEZ_REMOTE: '1', CEZ_DESIGN_MODE: '0' }, undefined)).toBeNull();
    const hosted = resolveCapabilities({ CEZ_REMOTE: '1', CEZ_DESIGN_MODE: 'hosted' }, undefined);
    expect(hosted.designMode).toBe(true);
    expect(hosted.designPicker).toBe('host');
  });
});

describe('resolveCapabilities — followups (#471)', () => {
  it('is OFF by default — the global inbox is opt-in', () => {
    expect(resolveCapabilities({}, undefined).followups).toBe(false);
  });

  it('is on with CEZ_FOLLOWUPS=1', () => {
    expect(resolveCapabilities({ CEZ_FOLLOWUPS: '1' }, undefined).followups).toBe(true);
  });

  it.each(['0', 'true', 'yes', '', 'on'])(
    'stays off for CEZ_FOLLOWUPS=%j — only an exact "1" opts in',
    (value) => {
      expect(resolveCapabilities({ CEZ_FOLLOWUPS: value }, undefined).followups).toBe(false);
    },
  );

  it('is independent of the deployment mode', () => {
    expect(resolveCapabilities({ CEZ_FOLLOWUPS: '1', CEZ_REMOTE: '1' }, '0.0.0.0')).toEqual({
      localHandoff: false,
      terminal: false,
      designMode: false,
      followups: true,
      projectWorkspace: true,
      phonePairing: true,
      singleProject: false,
      automations: true, managers: true, managerSystemNotifications: MANAGER_NOTIFY,
      webhooks: false,
      extensions: false,
      extensionsUnavailableReason: 'hosted',
      dispatch: true,
      tokenMetrics: true,
      tokenUsageMetrics: true,
      costMetrics: true,
    });
  });
});

describe('resolveCapabilities — extensions', () => {
  it('agrees with the gate the extension routes enforce', () => {
    for (const env of [{}, { CEZ_EXTENSIONS: '0' }, { CEZ_EXTENSIONS: '1' }, { CEZ_REMOTE: '1' }, { CEZ_REMOTE: '1', CEZ_EXTENSIONS: '0' }, { CEZ_REMOTE: '1', CEZ_REMOTE_EXTENSIONS: '1' }] as NodeJS.ProcessEnv[]) {
      const capabilities = resolveCapabilities(env);
      expect(capabilities.extensions).toBe(!extensionsUnavailableReason(env, capabilities.localHandoff));
    }
  });
  it('names why extensions are off, CEZ_EXTENSIONS=0 first', () => {
    expect(resolveCapabilities({})).not.toHaveProperty('extensionsUnavailableReason');
    expect(resolveCapabilities({ CEZ_EXTENSIONS: '0' }).extensionsUnavailableReason).toBe('flag_off');
    expect(resolveCapabilities({ CEZ_REMOTE: '1' }).extensionsUnavailableReason).toBe('hosted');
    expect(resolveCapabilities({ CEZ_REMOTE: '1', CEZ_EXTENSIONS: '0' }).extensionsUnavailableReason).toBe('flag_off');
    expect(resolveCapabilities({ CEZ_REMOTE: '1', CEZ_REMOTE_EXTENSIONS: '1' }).extensions).toBe(true);
    expect(resolveCapabilities({ CEZ_REMOTE: '1', CEZ_REMOTE_EXTENSIONS: '1', CEZ_EXTENSIONS: '0' }).extensionsUnavailableReason).toBe('flag_off');
  });
  it('allows hosted runtime only with the exact opt-in value', () => {
    expect(extensionsRuntimeAllowed({ CEZ_REMOTE: '1' }, false)).toBe(false);
    expect(extensionsRuntimeAllowed({ CEZ_REMOTE: '1', CEZ_REMOTE_EXTENSIONS: '0' }, false)).toBe(false);
    expect(extensionsRuntimeAllowed({ CEZ_REMOTE: '1', CEZ_REMOTE_EXTENSIONS: '1' }, false)).toBe(true);
    expect(extensionsRuntimeAllowed({ CEZ_REMOTE_EXTENSIONS: '0' }, true)).toBe(true);
  });
});

it('keeps tracker readiness out of global health even with environment credentials or demo mode', () => {
  for (const env of [{ LINEAR_API_KEY: 'dummy' }, { CEZ_DRY_RUN: '1' }]) {
    expect(resolveCapabilities(env)).not.toHaveProperty('trackerJira');
    expect(resolveCapabilities(env)).not.toHaveProperty('trackerLinear');
  }
});

describe('resolveCapabilities — singleProject', () => {
  it('is off by default', () => {
    expect(resolveCapabilities({}).singleProject).toBe(false);
  });

  it('is on with CEZ_SINGLE_PROJECT=1', () => {
    expect(resolveCapabilities({ CEZ_SINGLE_PROJECT: '1' }).singleProject).toBe(true);
  });

  it.each(['0', 'true', 'yes', '', 'on'])(
    'stays off for CEZ_SINGLE_PROJECT=%j — only an exact "1" opts in',
    (value) => {
      expect(resolveCapabilities({ CEZ_SINGLE_PROJECT: value }).singleProject).toBe(false);
    },
  );
});

describe('resolveCapabilities — automations (spec 2026-09-14, default-on)', () => {
  it('is ON by default — the redesign flipped the #801 opt-in', () => {
    expect(resolveCapabilities({}).automations).toBe(true);
  });

  it('is off only for an exact CEZ_AUTOMATIONS=0', () => {
    expect(resolveCapabilities({ CEZ_AUTOMATIONS: '0' }).automations).toBe(false);
  });

  it.each(['1', 'true', 'yes', '', 'on', 'off', 'false'])(
    'stays on for CEZ_AUTOMATIONS=%j — only an exact "0" opts out',
    (value) => {
      expect(resolveCapabilities({ CEZ_AUTOMATIONS: value }).automations).toBe(true);
    },
  );

  // The opt-in capabilities are independent switches; automations being on must never
  // imply another, or a default cockpit would silently get the inbox too.
  it('does not turn on any other opt-in capability', () => {
    expect(resolveCapabilities({})).toMatchObject({
      automations: true, managers: true, managerSystemNotifications: MANAGER_NOTIFY,
      followups: false,
      projectWorkspace: true,
      phonePairing: true,
      singleProject: false,
      dispatch: true,
    });
  });
});

describe('resolveCapabilities — dispatch (spec 2026-09-10-dispatch)', () => {
  // The owner-approved default-on exception (AGENTS.md § Zero config, spec A2): the brakes are
  // in the engine, and a default-off dispatch sent the agent through its own sub-agents instead.
  it('is ON by default', () => {
    expect(resolveCapabilities({}).dispatch).toBe(true);
  });

  it('is off with CEZ_DISPATCH=0', () => {
    expect(resolveCapabilities({ CEZ_DISPATCH: '0' }).dispatch).toBe(false);
  });

  it.each(['1', 'true', 'yes', '', 'on', 'off', 'false'])(
    'stays on for CEZ_DISPATCH=%j — only an exact "0" turns it off',
    (value) => {
      expect(resolveCapabilities({ CEZ_DISPATCH: value }).dispatch).toBe(true);
    },
  );

  // Dispatch is the widest cost-widening capability in the app (one task can create four more
  // runs), so it matters most here that it implies nothing else.
  it('does not turn on any other opt-in capability', () => {
    expect(resolveCapabilities({})).toMatchObject({
      dispatch: true,
      automations: true, managers: true, managerSystemNotifications: MANAGER_NOTIFY,
      followups: false,
      projectWorkspace: true,
      phonePairing: true,
      singleProject: false,
    });
  });
});

describe('resolveCapabilities — usage presentation', () => {
  it('shows token usage and cost by default', () => {
    expect(resolveCapabilities({})).toMatchObject({
      tokenMetrics: true,
      tokenUsageMetrics: true,
      costMetrics: true,
    });
  });

  it.each([
    [{ CEZ_HIDE_TOKEN_METRICS: '1' }, false, false, false],
    [{ CEZ_HIDE_TOKEN_USAGE: '1' }, false, false, true],
    [{ CEZ_HIDE_COST: '1' }, false, true, false],
    [{ CEZ_HIDE_TOKEN_USAGE: '1', CEZ_HIDE_COST: '1' }, false, false, false],
    [{ CEZ_HIDE_TOKEN_METRICS: '1', CEZ_HIDE_TOKEN_USAGE: '0', CEZ_HIDE_COST: '0' }, false, false, false],
  ] as const)(
    'resolves strict visibility for %o',
    (env, tokenMetrics, tokenUsageMetrics, costMetrics) => {
      expect(resolveCapabilities(env)).toMatchObject({ tokenMetrics, tokenUsageMetrics, costMetrics });
    },
  );

  it.each(['0', 'true', 'yes', '', 'on'])(
    'stays visible for CEZ_HIDE_TOKEN_METRICS=%j — only an exact "1" opts out',
    (value) => {
      expect(resolveCapabilities({
        CEZ_HIDE_TOKEN_METRICS: value,
        CEZ_HIDE_TOKEN_USAGE: value,
        CEZ_HIDE_COST: value,
      })).toMatchObject({ tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true });
    },
  );

  it('does not change telemetry visibility when another deployment capability is enabled', () => {
    expect(resolveCapabilities({ CEZ_REMOTE: '1', CEZ_FOLLOWUPS: '1' })).toMatchObject({
      tokenMetrics: true,
      tokenUsageMetrics: true,
      costMetrics: true,
    });
  });
});

describe('resolveCapabilities — lifecycle webhooks', () => {
  it.each([undefined, '', '0', 'true', 'yes'])('is off unless explicitly opted in (%s)', value => {
    expect(resolveCapabilities({ CEZ_WEBHOOKS: value, CEZ_WORKFLOW_WEBHOOKS: '1' }).webhooks).toBe(false);
  });
  it('enables lifecycle delivery independently of workflow graph webhooks', () => {
    expect(resolveCapabilities({ CEZ_WEBHOOKS: '1', CEZ_WORKFLOW_WEBHOOKS: '0' }).webhooks).toBe(true);
  });
});

describe('resolveCapabilities — trial mode', () => {
  it('omits trial by default and sets trial: true only for CEZ_TRIAL=1', () => {
    const off = resolveCapabilities({});
    expect(off).not.toHaveProperty('trial');
    expect(capabilitiesSchema.strict().parse(off)).toEqual(off);

    const on = resolveCapabilities({ CEZ_TRIAL: '1' });
    expect(on.trial).toBe(true);
    expect(capabilitiesSchema.strict().parse(on)).toEqual(on);
  });
});

describe('webhook platform availability', () => {
  it.each(['linux', 'darwin', 'win32', 'freebsd'])('reports platform support independently of opt-in on %s', platform => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: platform });
    try {
      const supported = ['linux', 'darwin', 'win32'].includes(platform);
      for (const flag of [undefined, '0', 'true', '1']) {
        const capabilities = resolveCapabilities({ CEZ_WEBHOOKS: flag });
        expect(capabilitiesSchema.strict().parse(capabilities)).toEqual(capabilities);
        expect(capabilities.webhooks).toBe(supported && flag === '1');
        expect(capabilities).toEqual({
          localHandoff: true, terminal: true, designMode: true, designPicker: 'mirror',
          followups: false, projectWorkspace: true, phonePairing: true, singleProject: false,
          automations: true, managers: true, managerSystemNotifications: MANAGER_NOTIFY,
          dispatch: true, tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true,
          webhooks: supported && flag === '1', extensions: true,
          ...(supported ? {} : { webhooksUnavailableReason: 'unsupported_platform' }),
        });
        if (supported) expect(capabilities).not.toHaveProperty('webhooksUnavailableReason');
      }
    } finally { Object.defineProperty(process, 'platform', original); }
  });
});
