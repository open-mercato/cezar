import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFile } from '../core/process-launch.ts';
import {
  DESKTOP_NOTIFY_MARKER, desktopNotifyLine, managerNotifyTarget, sendSystemNotification, systemNotificationsAvailable, systemNotifyCommand, type NotifyTarget,
} from './system-notify.ts';

vi.mock('../core/process-launch.ts', () => ({ execFile: vi.fn(() => ({ unref: () => undefined })) }));

// The desktop shell's own tests (src-tauri/src/notify.rs) read the same file.
const contract = JSON.parse(readFileSync(new URL('../../../desktop/src-tauri/fixtures/notify-contract.json', import.meta.url), 'utf8')) as {
  lines: Array<{ title: string; body: string; path?: NotifyTarget; line: string }>;
  managerIds: { valid: string[]; invalid: string[] };
};

const hostile = `"; rm -rf ~ #' $(touch x)`;

describe('systemNotifyCommand', () => {
  it('keeps text out of the macOS script', () => {
    const command = systemNotifyCommand('Manager', hostile, 'darwin')!;
    expect(command.args.at(-1)).toBe(hostile);
    expect(command.args.slice(0, -2).join(' ')).not.toContain('rm -rf');
  });

  it('ends osascript options before the text: a dash-leading name is no script line', () => {
    const title = '-eproperty a:(do shell script "x")';
    expect(systemNotifyCommand(title, 'b', 'darwin')!.args.slice(-3)).toEqual(['--', title, 'b']);
  });

  it('keeps text out of the PowerShell command line', () => {
    const command = systemNotifyCommand('Manager', hostile, 'win32')!;
    expect(command.args.join(' ')).not.toContain('rm -rf');
    expect(command.env?.CEZ_NOTIFY_BODY).toBe(hostile);
  });

  it('ends notify-send options before the text', () => {
    expect(systemNotifyCommand('--help', 'b', 'linux')!.args).toEqual(['--app-name=cezar', '--', '--help', 'b']);
  });

  it('has nothing to run elsewhere', () => {
    expect(systemNotifyCommand('t', 'b', 'aix')).toBeUndefined();
  });
});

describe('systemNotificationsAvailable', () => {
  it('needs notify-send on Linux, and nothing on macOS or Windows', () => {
    expect(systemNotificationsAvailable('darwin', {})).toBe(true);
    expect(systemNotificationsAvailable('win32', {})).toBe(true);
    expect(systemNotificationsAvailable('linux', { PATH: '/nowhere-at-all' })).toBe(false);
  });
});

describe('desktopNotifyLine', () => {
  const desktop = { CEZ_DESKTOP_NOTIFY: '1' };

  it('hands the notification to the desktop shell as one JSON line, never osascript', () => {
    const line = desktopNotifyLine('Synthetic manager', `two\nlines ${hostile}`, '/manager/abc-123', desktop)!;
    expect(line.startsWith(DESKTOP_NOTIFY_MARKER)).toBe(true);
    expect(line.endsWith('\n')).toBe(true);
    expect(line.slice(0, -1)).not.toContain('\n');
    expect(JSON.parse(line.slice(DESKTOP_NOTIFY_MARKER.length))).toEqual({
      title: 'Synthetic manager',
      body: `two\nlines ${hostile}`,
      path: '/manager/abc-123',
    });
  });

  it('omits the path when there is no page to open', () => {
    const line = desktopNotifyLine('t', 'b', undefined, desktop)!;
    expect(JSON.parse(line.slice(DESKTOP_NOTIFY_MARKER.length))).toEqual({ title: 't', body: 'b' });
  });

  it('keeps the OS notifier without a shell that asked for it', () => {
    expect(desktopNotifyLine('t', 'b', undefined, {})).toBeUndefined();
    expect(desktopNotifyLine('t', 'b', undefined, { CEZ_DESKTOP: '1' })).toBeUndefined();
  });
});

describe('managerNotifyTarget', () => {
  it('points at the manager chat, and at nothing for an id that is not one', () => {
    expect(managerNotifyTarget('3bf8c8db-fc01-4422-9c92-be0b3778ff6a')).toBe('/manager/3bf8c8db-fc01-4422-9c92-be0b3778ff6a');
    expect(managerNotifyTarget('../settings')).toBeUndefined();
    expect(managerNotifyTarget('')).toBeUndefined();
  });
});

describe('the desktop shell contract (fixtures/notify-contract.json)', () => {
  it('prints exactly the lines the shell parses', () => {
    for (const { title, body, path, line } of contract.lines) {
      expect(desktopNotifyLine(title, body, path, { CEZ_DESKTOP_NOTIFY: '1' })).toBe(`${line}\n`);
    }
  });

  it('accepts the same manager ids the shell opens', () => {
    for (const id of contract.managerIds.valid) expect(managerNotifyTarget(id)).toBe(`/manager/${id}`);
    for (const id of contract.managerIds.invalid) expect(managerNotifyTarget(id)).toBeUndefined();
  });
});

describe('sendSystemNotification', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.mocked(execFile).mockClear();
  });

  it('under the desktop shell writes the marker line to stdout and never runs a notifier', () => {
    vi.stubEnv('CEZ_DESKTOP_NOTIFY', '1');
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    sendSystemNotification('Synthetic manager', 'Synthetic body', '/manager/abc-123');
    expect(write).toHaveBeenCalledWith(desktopNotifyLine('Synthetic manager', 'Synthetic body', '/manager/abc-123', { CEZ_DESKTOP_NOTIFY: '1' }));
    expect(execFile).not.toHaveBeenCalled();
  });

  it('without it runs the OS notifier and prints nothing', () => {
    vi.stubEnv('CEZ_DESKTOP_NOTIFY', '');
    // Pinned to macOS, so the notifier branch runs on every CI machine.
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
    try {
      const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      sendSystemNotification('Synthetic manager', 'Synthetic body');
      expect(write).not.toHaveBeenCalled();
      expect(execFile).toHaveBeenCalledTimes(1);
      expect(vi.mocked(execFile).mock.calls[0]!.slice(0, 2)).toEqual(['osascript', systemNotifyCommand('Synthetic manager', 'Synthetic body', 'darwin')!.args]);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });
});
