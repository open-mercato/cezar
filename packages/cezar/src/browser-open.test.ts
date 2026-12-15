import { describe, expect, it } from 'vitest';
import { shouldOpenBrowser } from './browser-open.ts';

describe('shouldOpenBrowser', () => {
  it('opens for a human at a terminal', () => {
    expect(shouldOpenBrowser({ noOpenFlag: false, env: {}, interactive: true })).toBe(true);
  });

  it('never opens without a TTY', () => {
    expect(shouldOpenBrowser({ noOpenFlag: false, env: {}, interactive: false })).toBe(false);
  });

  it('honors --no-open and CEZAR_NO_OPEN', () => {
    expect(shouldOpenBrowser({ noOpenFlag: true, env: {}, interactive: true })).toBe(false);
    expect(shouldOpenBrowser({ noOpenFlag: false, env: { CEZAR_NO_OPEN: '1' }, interactive: true })).toBe(false);
  });

  it('never opens inside a cezar task, even on a TTY', () => {
    for (const key of ['CEZ_TASK_ID', 'CEZ_TREE_DIR', 'CEZ_HANDOFF_FILE']) {
      expect(shouldOpenBrowser({ noOpenFlag: false, env: { [key]: 'x' }, interactive: true })).toBe(false);
    }
  });
});
