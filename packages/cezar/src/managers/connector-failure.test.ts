import { describe, expect, it } from 'vitest';

import { blockedBeforeRetry, connectorFailureCause, mentionsExpiredSignIn } from './connector-failure.ts';

const CAL = 'claude_ai_Example_Calendar';
const observed = (status: string, tools = ['list_events', 'create_event'], key = CAL) => ({ observedAt: '2026-12-01T00:00:00.000Z', servers: [{ key, name: 'claude.ai Example Calendar', status, tools }] });

describe('connectorFailureCause', () => {
  it('names each cause from what the init last reported', () => {
    expect(connectorFailureCause(observed('pending'), CAL, 'create_event')).toBe('loading');
    expect(connectorFailureCause(observed('failed'), CAL, 'create_event')).toBe('disconnected');
    expect(connectorFailureCause(observed('needs-auth'), CAL, 'create_event')).toBe('auth');
    expect(connectorFailureCause(observed('connected', ['list_events']), CAL, 'create_event')).toBe('tool');
    // Listed and connected, yet unusable in that session: its tools had not loaded yet.
    expect(connectorFailureCause(observed('connected'), CAL, 'create_event')).toBe('loading');
  });

  it('reads an unseen claude.ai connector as still loading, any other as disconnected', () => {
    expect(connectorFailureCause(undefined, CAL, 'create_event')).toBe('loading');
    expect(connectorFailureCause(observed('connected', [], 'local_server'), CAL, 'create_event')).toBe('loading');
    expect(connectorFailureCause(undefined, 'local_server', 'write')).toBe('disconnected');
  });

  it('reads an absent claude.ai connector as removed once the claude.ai list loaded', () => {
    const loaded = observed('connected', ['search_threads'], 'claude_ai_Example_Mail');
    expect(connectorFailureCause(loaded, CAL, 'create_event')).toBe('disconnected');
    expect(connectorFailureCause(observed('pending', [], 'claude_ai_Example_Mail'), CAL, 'create_event')).toBe('loading');
  });

  it('reads an expired sign-in from the error text', () => {
    expect(connectorFailureCause(observed('connected'), CAL, 'create_event', 'HTTP 401 Unauthorized')).toBe('auth');
    expect(connectorFailureCause(observed('connected'), CAL, 'create_event', 'The access token expired')).toBe('auth');
    expect(connectorFailureCause(observed('failed'), CAL, 'create_event', 'connection reset')).toBe('disconnected');
  });

  it('does not read a tool reply that merely mentions a login or 401 as an expired sign-in', () => {
    expect(mentionsExpiredSignIn('Please sign in again to continue')).toBe(true);
    expect(mentionsExpiredSignIn('The session has expired')).toBe(true);
    expect(mentionsExpiredSignIn('recipient login@example.com rejected')).toBe(false);
    expect(mentionsExpiredSignIn('issue #401 not found')).toBe(false);
    expect(mentionsExpiredSignIn('the sign in page could not be created')).toBe(false);
    expect(mentionsExpiredSignIn('Invalid token in the date field')).toBe(false);
  });

  it('does not read an ordinary error as a sign-in', () => {
    for (const text of ['Error while signing the request', 'Not shared with login-team', 'Quota 4010 reached', 'Invalid start date']) {
      expect(connectorFailureCause(observed('connected'), CAL, 'create_event', text)).toBe('loading');
    }
    expect(connectorFailureCause(observed('connected'), CAL, 'create_event', 'Please sign in again')).toBe('auth');
  });
});

describe('blockedBeforeRetry', () => {
  it('goes ahead unless the probe already rules the call out', () => {
    expect(blockedBeforeRetry(observed('connected'), CAL, 'create_event')).toBeUndefined();
    expect(blockedBeforeRetry(observed('pending'), CAL, 'create_event')).toBeUndefined();
    expect(blockedBeforeRetry(undefined, CAL, 'create_event')).toBeUndefined();
    expect(blockedBeforeRetry(observed('needs-auth'), CAL, 'create_event')).toBe('auth');
    expect(blockedBeforeRetry(observed('failed'), CAL, 'create_event')).toBe('disconnected');
    expect(blockedBeforeRetry(observed('connected', ['list_events']), CAL, 'create_event')).toBe('tool');
    // The claude.ai list loaded without it: removed, so the retry is blocked up front.
    expect(blockedBeforeRetry(observed('connected', ['search_threads'], 'claude_ai_Example_Mail'), CAL, 'create_event')).toBe('disconnected');
    expect(blockedBeforeRetry(observed('pending', [], 'claude_ai_Example_Mail'), CAL, 'create_event')).toBeUndefined();
  });
});
