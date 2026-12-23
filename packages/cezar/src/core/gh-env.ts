import { resolve } from 'node:path';
import { spawnableCommand } from './windows-shim.ts';

/**
 * The environment every `gh` call of this program runs with.
 *
 * On Linux, `gh` keeps its token in the system keyring when it can and reads it through D-Bus.
 * With no session bus address in the environment, its D-Bus library (go-keyring, cli/cli#7582)
 * has `dbus-launch` start a bus for the call — a `dbus-daemon` that nothing ever stops. The
 * cockpit runs `gh auth token` every five minutes in the backend probe, so a container that ran
 * for two days held 532 of them. Each holds one of the user's inotify instances, the kernel caps
 * those at 128 per uid, and from then on no file watcher of that user could start: the app
 * preview's `vite` logged "EMFILE: too many open files" for every file it tried to watch.
 *
 * A cockpit with no session bus of its own cannot reach a keyring through a bus started on the
 * spot either, so nothing is lost by refusing the start: the bus address is set to a socket
 * nobody listens on, `gh` fails to connect at once and falls back to its config file, as it does
 * on a server. A shell that has a real session bus keeps it — the variable is only filled in when
 * it is absent — and it is read at each call, so a bus that appears later is used.
 */
export function ghEnv(base: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  if (platform !== 'linux' || base.DBUS_SESSION_BUS_ADDRESS) return base;
  return { ...base, DBUS_SESSION_BUS_ADDRESS: GH_NO_SESSION_BUS };
}

/** A bus address nothing listens on: connecting fails at once, and nothing is launched. */
export const GH_NO_SESSION_BUS = 'unix:path=/nonexistent';

/** The `gh` this program runs: `CEZ_GH_BIN`, else `gh` from PATH (#2842). */
export function ghBin(env: NodeJS.ProcessEnv = process.env): string {
  const bin = env.CEZ_GH_BIN?.trim();
  if (!bin) return 'gh';
  // Calls run with a repository as their cwd: a relative path must never resolve inside it.
  return /[\\/]/.test(bin) ? resolve(bin) : bin;
}

const REFUSED_SHIM = 'process.stderr.write(process.argv[1] + "\\n"); process.exit(1);';

/**
 * `[file, args]` for one `gh` call. An npm shim or a `.js` is unwrapped on Windows; any other
 * batch or PowerShell file is refused rather than run through a shell (BatBadBut, #459). The
 * refusal is a command that fails, so each caller reports it like any other `gh` failure.
 */
export function ghCommand(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): [string, string[]] {
  const bin = ghBin(env);
  if (bin === 'gh') return [bin, [...args]];
  const [file, argv] = spawnableCommand(bin, args, { env, platform });
  if (platform === 'win32' && /\.(?:cmd|bat|ps1)$/i.test(file)) {
    return [process.execPath, ['-e', REFUSED_SHIM, '--',
      `CEZ_GH_BIN=${bin} is a batch or PowerShell script cezar will not run; point it at a .exe or a .js file`]];
  }
  return [file, argv];
}
