import { describe, expect, it } from 'vitest';
import { DESKTOP_NOTIFY_MARKER, desktopNotifyLine, managerNotifyTarget, systemNotificationsAvailable, systemNotifyCommand } from './system-notify.ts';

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
