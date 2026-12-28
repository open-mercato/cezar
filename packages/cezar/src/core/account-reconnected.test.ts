import { describe, expect, it } from 'vitest';
import { accountWorkedGate } from './account-reconnected.ts';

describe('accountWorkedGate', () => {
  const claude = { provider: 'claude' as const, profileId: 'default' };
  const work = { provider: 'claude' as const, profileId: 'work' };

  it('checks an account at most once per interval while nothing waits on it', () => {
    let now = 0;
    const gate = accountWorkedGate(60_000, 600_000, () => now);
    expect(gate.take(claude)).toBe(true);
    expect(gate.take(claude)).toBe(false);
    expect(gate.take(work)).toBe(true);
    now = 59_999;
    expect(gate.take(claude)).toBe(false);
    now = 60_000;
    expect(gate.take(claude)).toBe(true);
  });

  it('waits the full cooldown after a resume', () => {
    let now = 0;
    const gate = accountWorkedGate(60_000, 600_000, () => now);
    expect(gate.take(claude)).toBe(true);
    gate.resumed(claude);
    now = 60_000;
    expect(gate.take(claude)).toBe(false);
    now = 600_000;
    expect(gate.take(claude)).toBe(true);
  });
});
