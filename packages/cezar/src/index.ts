#!/usr/bin/env node
import { shouldOpenBrowser } from './browser-open.ts';
import { initCommand } from './init.ts';
import { installCrashLogging } from './crash-logging.ts';
import { guardChildProcessKill } from './core/child-kill-guard.ts';
import { sweepOrphanedServers } from './core/opencode-server-registry.ts';
import { describeReaped, primeInstanceTag, reapOrphanTaskProcesses, setRestartHandoff, takeRestartPredecessor, type RestartPredecessor } from './core/task-processes.ts';
import { WebhookCoordinator } from './webhooks/coordinator.ts';
import { webhooksEnabled } from './webhooks/service.ts';
import { allocateProjectSlug, listProjects, shouldRegisterProject } from './workspace/projects.ts';
import { listServerInstances as webhookServerInstances } from './server-install/state.ts';
import { parseArgs } from 'node:util';
import { readLoginShellPath, spawn, windowsStartCommand } from './core/process-launch.ts';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runnableCezBin } from './paths.ts';
import { detectEnvironment } from './core/backend-detect.ts';
import {
  ProviderAuthService,
  providerAuthChecksDisabled,
} from './core/provider-auth.ts';
import { applyProviderEnablement } from './core/provider-availability.ts';
import { ensureDataGitignore } from './data-gitignore.ts';
import { pruneOrphans, WORKTREES_DIR } from './git-worktree.ts';
import { getRepoInfo } from './server/git.ts';
import { loadConfig } from './config.ts';
import { enforceWorktreeRetention, markWorktreesNeverIndex } from './runs/retention.ts';
import { setDefaultCanRecloneNodeModules } from './runs/worktree-slim.ts';
import { enableDepsCacheInstalls, hasCachedDeps, sweepStaleDepsStaging } from './worktree-deps.ts';
import { armRepoHandle } from './runs/arm-repo-handle.ts';
import { isIdleParked, RunStore } from './runs/store.ts';
import { RunManager } from './workflows/run.ts';
import { loadWorkflows } from './workflows/load.ts';
import { resolveCapabilities } from './server/capabilities.ts';
import { narrowForRelay } from './relay/scope.ts';
import { startServer, WorkspaceEventBus } from './server/server.ts';
import { registerRunningInstance } from './worktree-in-use.ts';
import {
  ProviderRuntimeAuthObserver,
  recoverWithProviderRuntimeAuthObservation,
} from './server/provider-auth-runtime.ts';
import {
  providersRequiredByWorkflow,
  unavailableProviderMessage,
  withSelectedAccounts,
} from './server/provider-action-gate.ts';
import { printSkillsBanner, printStarBanner } from './skills-banner.ts';
import { SelfUpdateService } from './self-update/service.ts';
import { runsFromCheckout } from './self-update/layout.ts';
import { devVersion } from './self-update/semver.ts';
import { isSupervised, restartProcess } from './self-update/restart.ts';
import { runSelfUpdateCommand, runVersionsPruneCommand } from './self-update/cli.ts';
import { writeLaunchers } from './self-update/launcher.ts';
import { initServeWorkspace, initWorkspace } from './workspace/boot.ts';
import { loadWorkspaceConfig } from './workspace/config.ts';
import { runProjectsCommand } from './workspace/projects-cli.ts';
import { WorkspaceSemaphore } from './workspace/semaphore.ts';
import { flushTelemetry, initTelemetry, installCrashReporter, registerDailyInventory, registerTelemetryContext, reportError, startDailyPing, telemetryEnvelope, telemetryRuntime, track } from './telemetry.ts';
import { reportUncleanExits, startLiveMarker, supervisorGoneError } from './unclean-exit.ts';
import { collectFeatureInventory } from './feature-telemetry.ts';
import { runTaskCommand } from './dispatch/task-cli.ts';
import { runAutomationCommand } from './automations/automation-cli.ts';
import { runGoalCommand } from './managers/goal-cli.ts';
import { runManagerCommand } from './managers/manager-cli.ts';
import { killLiveChecks } from './workflows/check-process.ts';
import { installRunSignalHandlers } from './run-signals.ts';
import { runHandoffCommand } from './handoff-cli.ts';
import { runHeavyCommand } from './heavy-cli.ts';
import { apiOrigin } from './api-origin.ts';
import { handleListenError, pickStartupPort } from './startup-port.ts';
import { runTelemetryCommand } from './telemetry-cli.ts';
import { reportInconclusiveProbe } from './server/provider-telemetry.ts';
import { runRunsCommand } from './runs/runs-cli.ts';
import { runWorktreesCommand } from './worktrees-cli.ts';
import { runImpactCommand } from './impact/impact-cli.ts';
import { runUsageCommand } from './usage-ledger/cli.ts';

import { runTrackerConnectionsCommand } from './server/tracker/connections-cli.ts';
import { runTrackerCommand } from './server/tracker/task-cli.ts';
import { runSecretsCommand } from './workspace/secrets-cli.ts';
import { launchPageUrl } from './cockpit-address.ts';
import { parsePreviewUrl, projectWorkspacePath } from './preview-launch.ts';
import {
  claimCockpitSlot,
  inspectCockpitRuntime,
  instanceCockpitSlot,
  newRuntimeId,
  publishCockpitRuntime,
  releaseCockpitRuntime,
  resolveCockpitSlot,
  waitForCockpitRuntime,
  type CockpitLease,
  type CockpitRuntimeRecord,
} from './runtime/cockpit-runtime.ts';
import { claimDataDirLock, dataDirInUseMessage } from './runtime/data-dir-lock.ts';
import { handoffMarkerLine, handoffProject } from './runtime/cockpit-handoff.ts';
import { bootMark, bootTimingLine } from './boot-timing.ts';
import { inheritedEndpointEnvFilter } from './core/agent-env.ts';

const HELP = `cezar — local cockpit for AI agent tasks in your repo

Usage:
  cezar                     start the cockpit (server + GUI) for the current repo
  cezar run "<task>"        run a task headless in the terminal
  cezar task <create|report|list>  dispatch or report from inside a running task (CEZ_DISPATCH=0 turns it off)
  cezar automation <add|create|check|run|list|…>  create and manage automations (GitHub polls, schedules) on a running cockpit
  cezar manager <status|tasks|merge|…>  the tools a manager's agent calls on a running cockpit (needs CEZ_MANAGER_ID)
  cezar handoff <log|resume>  update a running task's handoff file (CEZ_HANDOFF_FILE)
  cezar heavy <test|typecheck> -- <cmd>  run a full test suite or type check one at a time per repository
  cezar runs list           list a running cockpit's tasks from a shell (CEZ_API_URL=http://127.0.0.1:4321)
  cezar worktrees <list|reclaim|prune|remove>  task worktrees on disk: sizes, reclaim idle ones
                            (reclaim [--older-than 7d] [--all-inactive] [--dry-run] · remove <runId> ·
                            prune [--archived-older-than 90d] [--dry-run]);
                            uses the running cockpit when one serves the project, else the repo directly
  cezar usage [--json]      which tasks and managers used your Claude/Codex plan limits (\`cezar usage --help\`)
  cezar impact <evidence|render>  collect evidence for, and render, an impact report
                            (local, no cockpit; paths default to $CEZ_ARTIFACTS_DIR)
  cezar mcp                 MCP server (stdio) for agents outside cezar to list, start and follow
                            a running cockpit's tasks (cezar mcp --help)
  cezar init                scaffold .ai/cezar/ (example workflow + skill)
  cezar projects            list the projects this cockpit serves
                            (also: projects add [<dir>] · projects remove <id>)
  cezar tracker-connections <list|remove ID>  inspect or delete local tracker credentials (project and shared)
  cezar secrets <list|set NAME|unset NAME>  this project's secrets (--workspace: the user's)
                            (set reads the value from stdin; agents never receive them)
  cezar telemetry [status|enable|disable|inspect]  opt-in usage data (off until you enable it)
  cezar server-install      interactive wizard to host cezar on a server
  cezar server-deploy       redeploy a new version (reload the service) + verify
  cezar server-uninstall    reverse a server-install
  cezar install             install THIS cezar permanently under ~/.cezar (a \`cezar\`
                            command on PATH that updates itself from the cockpit)
  cezar update              update the managed install to the channel's newest version
                            (--channel stable|nightly, --version <x> to pin or downgrade)
  cezar versions            list installed versions and cezar worktrees (\`cezar use <id>\` switches)
  cezar versions prune      remove old versions, keeping the running one + 2 previous
                            (--keep <n>, --dry-run, --backups for ~/.cezar/versions.backup-*)
  cezar link [<dir>]        install a built cezar checkout/worktree (default: cwd) as a version —
                            a copy, so the worktree can go (--use to switch to it now);
                            the desktop app runs it after a restart or from Cezar ▸ Versions
  cezar unlink <id>         forget a linked checkout (the checkout itself is untouched)

Options:
  -p, --port <n>              cockpit port (default 4321; server-install: this
                              instance's loopback port — auto-picked per domain)
      --repo <dir>            repo to operate on (default: cwd)
      --workflow <name>       workflow for \`run\` (default: quick-task)
      --model <model>         model override for \`run\`
      --effort <value>        Codex/Claude reasoning-effort override for \`run\`
      --no-open               don't open the browser (also off without a TTY,
                              inside a cezar task, or with CEZAR_NO_OPEN=1)
      --preview-url <url>     serve: open the project's workspace — this app in the Preview and
                              a terminal in the project checkout — before any task exists
                              (http/https only; no task, worktree or agent is started)
      --platform <id>         server-install target (ubuntu-vps | macosx-ngrok)
      --domain <host>         server-install (ubuntu-vps): host a SECOND, independent
                              cockpit for this domain (own nginx site + service + port).
                              A new domain never resumes/clobbers the first install.
      --external-proxy        server-install (ubuntu-vps): the box ALREADY has a
                              reverse proxy owning :80/:443 (Dokploy/Traefik, Coolify,
                              Caddy, your own nginx). Installs the service only — no
                              nginx, no certbot. That proxy must provide TLS + auth.
      --bind-host <host>      host the cockpit binds (default 127.0.0.1). Use with
                              --external-proxy when the proxy runs in a container and
                              cannot reach loopback (e.g. docker bridge 172.17.0.1).
                              cezar has NO built-in auth — never expose this publicly.
      --yes                   server-install: accept safe defaults (never auto-sudo)
      --reconfigure <ids>     server-install: force re-run of step id(s), comma-separated
      --reinstall             server-install: force re-run of every step (full reinstall)
  -h, --help                  show this help

Zero config: uses your logged-in \`claude\` CLI (and \`gh\` for GitHub bits).
Skills live in .ai/skills/, .ai/cezar/skills/ and your team skills repo
(default open-mercato/skills; override via .ai/cezar/config.json);
workflows in .ai/cezar/workflows/.`;

async function main(): Promise<void> {
  const devReviewSecret = process.env.CEZ_DEV_REVIEW_SECRET;
  const devMergeEnabled = process.env.CEZ_DEV_MERGE === '1';
  delete process.env.CEZ_REVIEW_INGRESS_SECRET;
  delete process.env.CEZ_DEV_REVIEW_SECRET;
  delete process.env.CEZ_DEV_MERGE;
  // A cezar started from an agent process is a new cockpit or CLI client.
  // Provider runners receive their own selected account through the launch spec.
  const inheritedEndpointVar = inheritedEndpointEnvFilter(process.env);
  for (const name of Object.keys(process.env)) {
    if (inheritedEndpointVar(name)) delete process.env[name];
  }
  const restartPredecessor = takeRestartPredecessor();
  setRestartHandoff(restartPredecessor);
  if (process.argv[2] === 'tracker') {
    process.exitCode = await runTrackerCommand(process.argv.slice(3));
    return;
  }
  if (process.argv[2] === 'tracker-connections') {
    process.exitCode = await runTrackerConnectionsCommand(process.argv.slice(3));
    return;
  }
  // Local-only, like tracker-connections: `set` reads its value from stdin, never argv.
  if (process.argv[2] === 'secrets') {
    process.exitCode = await runSecretsCommand(process.argv.slice(3));
    return;
  }
  // `cez task …` (spec 2026-09-10-dispatch) has its own flags, so it is routed before the
  // cockpit's parser can refuse them. It only talks to an already-running cockpit.
  if (process.argv[2] === 'task') {
    process.exitCode = await runTaskCommand(process.argv.slice(3));
    return;
  }
  // `cez automation …` (spec 2026-09-13-automations-from-prompt): same shape, same reason.
  if (process.argv[2] === 'automation') {
    process.exitCode = await runAutomationCommand(process.argv.slice(3));
    return;
  }
  // `cez manager …` (spec 2026-10-31-managers): the tools of a manager's agent, same shape again.
  if (process.argv[2] === 'manager') {
    process.exitCode = await runManagerCommand(process.argv.slice(3));
    return;
  }
  // `cez goal …`: read-only goal queries for prepare scripts (needs no CEZ_TASK_ID).
  if (process.argv[2] === 'goal') {
    process.exitCode = await runGoalCommand(process.argv.slice(3));
    return;
  }
  // `cez handoff …`: an agent's own handoff file (CEZ_HANDOFF_FILE), no server involved.
  if (process.argv[2] === 'handoff') {
    process.exitCode = await runHandoffCommand(process.argv.slice(3));
    return;
  }
  // `cez heavy …`: one full test run / type check per repository at a time, machine-wide. No server.
  if (process.argv[2] === 'heavy') {
    process.exitCode = await runHeavyCommand(process.argv.slice(3));
    return;
  }
  // `cez versions prune` has its own flags (--keep, --dry-run, --backups); no server, no repo.
  if (process.argv[2] === 'versions' && process.argv[3] === 'prune') {
    process.exitCode = await runVersionsPruneCommand(process.argv.slice(4), { entry: resolve(process.argv[1] ?? fileURLToPath(import.meta.url)) });
    return;
  }
  // Opt-in telemetry's terminal switch (docs/telemetry.md): no server, no repo needed.
  if (process.argv[2] === 'telemetry') {
    process.exitCode = await runTelemetryCommand(process.argv.slice(3));
    return;
  }
  // `cez mcp` (#1109): an MCP server on stdio over a running cockpit's API. Its stdout is the
  // JSON-RPC channel, so anything that would print there goes to stderr; the module loads only
  // for this command.
  if (process.argv[2] === 'mcp') {
    console.log = console.error;
    const { runMcpCommand } = await import('./mcp/mcp-cli.ts');
    process.exitCode = await runMcpCommand(process.argv.slice(3));
    return;
  }
  // `cez runs …` (#1080): the read-only twin for a person at a shell, same addressing.
  if (process.argv[2] === 'runs') {
    process.exitCode = await runRunsCommand(process.argv.slice(3));
    return;
  }
  // `cez worktrees …` (spec 2026-11-19-worktree-disk-usage): the cockpit's API when one serves the
  // project, else the project's store directly — for SSH-only installs.
  if (process.argv[2] === 'worktrees') {
    process.exitCode = await runWorktreesCommand(process.argv.slice(3), {
      fetch,
      log: (line) => console.log(line),
      error: (line) => console.error(line),
      cwd: process.cwd(),
      env: process.env,
    });
    return;
  }
  // `cez heavy [label] -- <cmd>` (spec 2026-12-04-machine-resource-caps): run under a machine-wide
  // heavy-run slot. The agents' npm/vitest/tsc shims land here; no server, no repo.
  if (process.argv[2] === 'heavy') {
    const { runHeavyCommand } = await import('./core/heavy-shims.ts');
    process.exitCode = await runHeavyCommand(process.argv.slice(3), { reraise: true });
    return;
  }
  // `cez usage` (plan-limit usage, design rev 3): reads the local ledger, no server, own flags.
  if (process.argv[2] === 'usage') {
    process.exitCode = await runUsageCommand(process.argv.slice(3));
    return;
  }
  // `cez impact …` (spec 2026-10-22-html-artifacts-and-impact): local, no server, own flags.
  if (process.argv[2] === 'impact') {
    process.exitCode = await runImpactCommand(process.argv.slice(3), {
      cwd: process.cwd(),
      env: process.env,
      log: (line) => console.log(line),
      error: (line) => console.error(line),
    });
    return;
  }
  const { values, positionals } = parseArgs({
    options: {
      port: { type: 'string', short: 'p', default: '4321' },
      repo: { type: 'string' },
      workflow: { type: 'string' },
      model: { type: 'string' },
      effort: { type: 'string' },
      'no-open': { type: 'boolean', default: false },
      'preview-url': { type: 'string' },
      platform: { type: 'string' },
      domain: { type: 'string' },
      'bind-host': { type: 'string' },
      'external-proxy': { type: 'boolean', default: false },
      yes: { type: 'boolean', default: false },
      reconfigure: { type: 'string' },
      reinstall: { type: 'boolean', default: false },
      channel: { type: 'string' },
      version: { type: 'string' },
      'no-modify-path': { type: 'boolean', default: false },
      use: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
  });

  // `port` carries a default, so its presence can't tell an explicit `--port`
  // from the fallback. server-install needs that distinction (explicit port
  // wins; otherwise a new named instance auto-picks a free one), so detect the
  // flag straight from argv.
  const portExplicit = process.argv
    .slice(2)
    .some((a) => a === '-p' || a === '--port' || a.startsWith('--port=') || a.startsWith('-p='));

  if (values.help) {
    console.log(HELP);
    return;
  }

  const command = positionals[0] ?? 'serve';
  const cwd = resolve(values.repo ?? process.cwd());
  const [repoInfo] = await Promise.all([
    getRepoInfo(cwd),
    command === 'serve' || command === 'run' ? primeInstanceTag() : undefined,
  ]);
  const repoRoot = repoInfo?.root ?? cwd;

  switch (command) {
    case 'serve': {
      let previewUrl: string | undefined;
      if (values['preview-url'] !== undefined) {
        const parsed = parsePreviewUrl(values['preview-url']);
        if ('error' in parsed) {
          console.error(`cezar: ${parsed.error}`);
          process.exitCode = 1;
          return;
        }
        previewUrl = parsed.url;
      }
      const openBrowser = shouldOpenBrowser({
        noOpenFlag: values['no-open'] === true,
        env: process.env,
        interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
      });
      await serveCommand(repoRoot, Number(values.port), openBrowser, values['bind-host'], previewUrl, await restartPredecessor,
        { devReviewSecret, devMergeEnabled });
      return;
    }
    case 'run':
      await runCommand(repoRoot, positionals.slice(1).join(' ').trim(), values.workflow, values.model, values.effort);
      return;
    case 'init':
      initCommand(repoRoot);
      return;
    case 'projects':
      // Registry-only (no server, no HTTP) — see workspace/projects-cli.ts.
      // In single-project mode a listing is a launch-context read: register
      // the boot repo through the normal self-healing path and pin the output
      // to that explicit identity. Mutations are left to their own guards.
      const projectArgs = positionals.slice(1);
      const isList = projectArgs.length === 0 || projectArgs[0] === 'list';
      const bootProjectId = process.env.CEZ_SINGLE_PROJECT === '1' && isList
        ? await initWorkspace(repoRoot)
        : undefined;
      await initTelemetry({ version: readOwnVersion() });
      process.exitCode = await runProjectsCommand(projectArgs, { defaultRoot: repoRoot, bootProjectId });
      await flushTelemetry(); // `projects add` reports a new project
      return;
    case 'server-install':
      await serverCommand('install', repoRoot, values.platform, {
        yes: Boolean(values.yes),
        reconfigure: values.reconfigure,
        reinstall: Boolean(values.reinstall),
        domain: values.domain,
        port: portExplicit ? Number(values.port) : undefined,
        externalProxy: Boolean(values['external-proxy']),
        bindHost: values['bind-host'],
      });
      return;
    case 'server-deploy':
      await serverCommand('deploy', repoRoot, values.platform, {
        yes: Boolean(values.yes),
        domain: values.domain,
      });
      return;
    case 'server-uninstall':
      await serverCommand('uninstall', repoRoot, values.platform, {
        yes: Boolean(values.yes),
        domain: values.domain,
      });
      return;
    case 'install':
    case 'update':
    case 'versions':
    case 'use':
    case 'link':
    case 'unlink':
      // Managed install (self-update PoC): no server, no repo — only ~/.cezar and the registry.
      process.exitCode = await runSelfUpdateCommand(command, positionals.slice(1), {
        service: buildSelfUpdateService({ restart: () => {} }),
        channel: values.channel,
        version: values.version,
        modifyPath: !values['no-modify-path'],
        use: Boolean(values.use),
      });
      return;
    default:
      console.error(`unknown command: ${command}\n`);
      console.log(HELP);
      process.exitCode = 1;
  }
}

// ---- serve -----------------------------------------------------------------

/** The shell closes its private stdin pipe after sending this one per-process secret.
 * Older shell versions send EOF. Leave stdin to CLI callers and headless workflows. */
function readDesktopReviewSecret(): string | undefined {
  if (process.env.CEZ_DESKTOP !== '1' || process.env.CEZ_SUPERVISED !== '1' || process.stdin.isTTY) return undefined;
  try {
    const secret = readFileSync(0, 'utf8');
    return /^[a-f0-9]{64}$/.test(secret) ? secret : undefined;
  } catch {
    return undefined;
  }
}

async function serveCommand(
  repoRoot: string,
  preferredPort: number,
  openBrowser: boolean,
  bindHost?: string,
  previewUrl?: string,
  restartPredecessor?: RestartPredecessor,
  { devReviewSecret, devMergeEnabled }: Pick<Parameters<typeof startServer>[0], 'devReviewSecret' | 'devMergeEnabled'> = {},
): Promise<void> {
  bootMark('modules');
  const desktopReviewSecret = readDesktopReviewSecret();
  // A failing request or task must not take the whole cockpit down, and must leave a trace.
  installCrashLogging({ report: (reason) => reportError(reason, { source: 'process', handler: 'unhandledRejection' }) });
  const runtimeId = newRuntimeId();
  let cockpitLease: CockpitLease | undefined;
  let runtimeReleased = false;
  let releaseDataLock = async (): Promise<void> => {};
  const releaseRuntime = async (): Promise<void> => {
    await releaseDataLock();
    if (!cockpitLease || runtimeReleased) return;
    runtimeReleased = true;
    await releaseCockpitRuntime(cockpitLease).catch((error: unknown) => {
      console.warn(`[cez] could not clean cockpit runtime state (${error instanceof Error ? error.message : String(error)})`);
    });
  };
  const joinRunningCockpit = async (runtime: CockpitRuntimeRecord): Promise<void> => {
    if (await shouldRegisterProject(repoRoot).catch(() => false)) {
      await handoffProject(runtime, repoRoot, { openBrowser, open: openUrl, previewUrl });
      return;
    }
    // Without a registered project there is no scope to put a workspace in.
    if (previewUrl) console.warn('  --preview-url ignored: this folder cannot be registered as a project');
    const url = launchPageUrl(runtime.origin);
    console.log(`  cockpit already running (pid ${runtime.owner.pid}) — launch root is not registrable`);
    console.log(`  cockpit → ${url}`);
    console.log(handoffMarkerLine(url));
    if (openBrowser) openUrl(url);
  };

  // A shell launch prefers the host's default installed service, when that exact service has
  // published a verifiable runtime lease. Named installs are deliberately never auto-selected.
  if (!process.env.CEZ_INSTANCE_ID && process.env.CEZ_REMOTE !== '1') {
    const installed = webhookServerInstances().find((entry) =>
      entry.instance === 'default' && entry.state.installed && entry.state.instanceId,
    );
    if (installed?.state.instanceId) {
      const discovered = await inspectCockpitRuntime(instanceCockpitSlot(installed.state.instanceId));
      if (discovered.kind === 'verified') {
        await joinRunningCockpit(discovered.runtime);
        return;
      }
      // A published record means this exact installed-service slot has an owner. If that owner is
      // live but its endpoint cannot be authenticated, silently falling through would start a
      // second cockpit with the same schedulers and registry. Only a missing record (older/stopped
      // service) or a provably dead exact process identity is safe to ignore here.
      if (discovered.kind === 'unavailable') {
        throw new Error(
          `the default installed cockpit is running, but it cannot be safely reached (${discovered.reason}). ` +
          'Stop or restart that service; cezar will not launch a duplicate.',
        );
      }
    }
  }

  const slot = resolveCockpitSlot({ bindHost, port: preferredPort });
  for (let attempt = 0; attempt < 2; attempt++) {
    const claim = await claimCockpitSlot(slot);
    if (claim.kind === 'primary') {
      cockpitLease = claim.lease;
      break;
    }
    if (claim.kind === 'degraded') {
      console.warn(`[cez] singleton reuse unavailable (${claim.reason}) — starting without a runtime lease`);
      break;
    }
    if (claim.kind === 'blocked') {
      throw new Error(`cannot verify the existing cockpit owner for ${slot}: ${claim.reason}`);
    }
    const incumbent = await waitForCockpitRuntime(slot);
    if (incumbent.kind === 'verified') {
      await joinRunningCockpit(incumbent.runtime);
      return;
    }
    if (incumbent.kind === 'dead' && attempt === 0) continue;
    const reason = incumbent.kind === 'unavailable' ? incumbent.reason : 'the live owner has not become ready';
    throw new Error(
      `a cockpit already owns ${slot}, but it cannot be safely reached (${reason}). ` +
      'Stop that process or wait for it to finish starting; cezar will not launch a duplicate.',
    );
  }

  // One server per project's task data (PR #2430): the slot above lives in CEZ_HOME, so a server
  // with another home (the dry-run test env) would otherwise adopt this project's live tasks.
  const bootDataDir = join(repoRoot, '.ai/cezar');
  const dataLock = await claimDataDirLock(bootDataDir);
  if (dataLock.kind === 'held') {
    await releaseRuntime();
    const next = dataLock.reason === undefined ? ' Stop that process, or open this project in its cockpit.' : '';
    throw new Error(`${dataDirInUseMessage(dataLock, bootDataDir)} — cezar will not start a second server on the same tasks.${next}`);
  }
  if (dataLock.kind === 'degraded') console.warn(`[cez] project lock unavailable (${dataLock.reason}) — starting without it`);
  else releaseDataLock = dataLock.release;

  bootMark('singleton');
  // Agent CLI `--version` probes run beside the rest of the boot, never in front of the listen:
  // health's pre-warm shares this same round, and the banner prints it when it lands.
  const checks = detectEnvironment();
  const bootProjectId = await initServeWorkspace(repoRoot);
  // Lets a second cezar on this machine see which worktree this one runs from (worktree-in-use.ts).
  await registerRunningInstance();
  // ONE workspace semaphore for the whole process (spec 2026-07-20, step 2.5):
  // the boot manager and every lazily-built project context count their runs
  // against the same `resources.maxParallel`. The boot refresh() below is the
  // cache hook's first call; PUT /api/workspace/config (step 2.7) re-fires it.
  const semaphore = new WorkspaceSemaphore();
  await semaphore.refresh();
  bootMark('workspace');
  // keepLive + recover() (#367): runs that were queued/running/waiting when
  // the previous process exited are re-queued or resumed instead of failed.
  const store = openStore(repoRoot, { keepLive: true });
  const manager = new RunManager(store, repoRoot, {
    semaphore,
    projectId: bootProjectId,
    hosted: () => !resolveCapabilities(process.env, bindHost).localHandoff,
  });
  bootMark('store');
  let httpServer: ReturnType<typeof startServer> | null = null;
  let stopping = false;
  // Owned lifecycle scripts drain first; then the store and telemetry flush as before.
  const shutdown = (reason: 'signal' | 'supervisor_gone') => {
    if (stopping) process.exit(0); // a second Ctrl-C never waits on scripts or telemetry
    stopping = true;
    killLiveChecks();
    // A quitting shell stops its cockpit first (SIGTERM); a vanished one was killed or crashed.
    if (reason === 'supervisor_gone') reportError(supervisorGoneError(), {}, { code: 'supervisor_gone' });
    store.flush({ pretty: true }); // before the drain too: a second Ctrl-C must not lose run state
    void (httpServer?.shutdownLifecycle() ?? manager.lifecycle.shutdown())
      .catch((error: unknown) => {
        console.error('cezar: lifecycle shutdown failed', error);
        process.exitCode = 1;
      })
      .then(() => {
        store.flush({ pretty: true });
        track('app_stop', { label: reason });
        return flushTelemetry(reason === 'signal' ? undefined : 1_000);
      })
      .finally(() => void releaseRuntime().finally(() => process.exit(process.exitCode ?? 0)));
  };
  process.on('SIGINT', () => shutdown('signal'));
  process.on('SIGTERM', () => shutdown('signal'));
  // A closed terminal (or, on Windows, console window): Node resets SIGHUP to its default at
  // startup, which ends the process with no exit event and would read as an unclean shutdown.
  process.on('SIGHUP', () => shutdown('signal'));
  const providerAuth = new ProviderAuthService({ cwd: repoRoot, onInconclusive: (probe) => void reportInconclusiveProbe(probe) });
  const workspaceEvents = new WorkspaceEventBus();
  const providerRuntimeAuth = new ProviderRuntimeAuthObserver(providerAuth, (status) => {
    workspaceEvents.emit('provider-status', status);
  });
  // Shown on health and the banner; update checks compare the raw version.
  const version = shownVersion();
  // Opt-in telemetry: every send below is a no-op until the user agreed (docs/telemetry.md).
  // It gets the raw version (`build.version_full`) and derives `-dev` itself.
  await initTelemetry({ version: readOwnVersion() });
  installCrashReporter();
  track('app_start');
  // A previous cockpit that never shut down (SIGKILL, OOM) can only be reported by the next one.
  reportUncleanExits();
  startLiveMarker({
    version: readOwnVersion(),
    reportVersion: telemetryEnvelope().version ?? 'unknown',
    runtime: telemetryRuntime(),
    runsRunning: () => store.listRuns().filter((r) => r.status === 'running').length,
    stopOnSignals: true, // shutdown() above handles these; a slow drain killed after the signal is no crash
  });
  registerDailyInventory(collectFeatureInventory);
  startDailyPing();
  bootMark('telemetry');

  const repo = await getRepoInfo(repoRoot);
  bootMark('repo-info');

  // Task files whose task is gone (spec 2026-11-19-worktree-disk-usage); never blocks boot.
  setImmediate(() => {
    store.sweepOrphanTaskFiles().then((swept) => {
      const count = swept.artifacts.length + swept.dispatch.length;
      if (count > 0) console.log(`  removed ${count} leftover task file set(s) of deleted tasks`);
    }).catch(() => { /* best effort */ });
  });

  let webhookPort = preferredPort;
  const webhooks = webhooksEnabled() ? new WebhookCoordinator({
    mode: () => resolveCapabilities(process.env, bindHost).localHandoff ? 'local' : 'hosted',
    ports: () => [webhookPort, ...webhookServerInstances().map(instance => instance.state.primaryPort)],
    projects: async () => listProjects(), dryRun: process.env.CEZ_DRY_RUN === '1',
    singleProject: resolveCapabilities(process.env, bindHost).singleProject,
  }) : undefined;
  if (webhooks) {
    const registry = (await loadWorkspaceConfig()).projects;
    const publicId = bootProjectId ?? allocateProjectSlug(repoRoot, registry.map(project => project.id));
    await webhooks.attach({ root: repoRoot, store, manager }, publicId, false, true);
  }
  const recovered = store
    .listRuns()
    .filter((r) => ['queued', 'waiting', 'running'].includes(r.status) && !isIdleParked(r)).length;
  await recoverWithProviderRuntimeAuthObservation(
    store,
    () => manager.recover(restartPredecessor),
    providerRuntimeAuth,
  );
  if (recovered > 0) console.log(`  recovered ${recovered} run(s) from the previous session`);
  bootMark('recover');
  // Leftovers of tasks no registered project still runs (deleted, settled, or in a project not
  // opened yet) — each project's recover only sees its own store. Background, never blocks boot.
  setImmediate(() => void (async () => {
    const projects = (await loadWorkspaceConfig()).projects;
    const reaped = await reapOrphanTaskProcesses({
      dataDirs: [join(repoRoot, '.ai/cezar'), ...projects.map((project) => join(project.root, '.ai/cezar'))],
      liveTaskIds: store.listRuns().filter((r) => ['queued', 'waiting', 'running'].includes(r.status) && !isIdleParked(r)).map((r) => r.id),
      ...(restartPredecessor ? { predecessor: restartPredecessor } : {}),
    });
    if (reaped.length > 0) console.log(`  stopped ${describeReaped(reaped)} — left running by tasks that are no longer running`);
  })().catch(() => undefined));

  webhooks?.ready(repoRoot);

  // Update discovery (#368) through the self-update service (PoC): the channel's newest
  // version lands on /api/v1/health as `latestVersion` for the chip, and the dialog behind the
  // chip can apply it when this cezar runs from the managed layout (`cezar install`).
  const pkgName = readOwnName();
  const update: { latest?: string } = {};
  const selfUpdate = buildSelfUpdateService({
    // Workspace-wide, every project's manager — not the boot repo's store (#1524).
    runs: semaphore,
    // What "when idle" waits for: tasks, manager turns and setup terminals, not just held slots.
    gate: semaphore.restartGate,
    // The server's own predicate, not a second spelling of it: the `/apply` guard decides hosted
    // mode through `resolveCapabilities`, and the two must never disagree (they did, on 127.0.0.2).
    trimPaths: () => !narrowForRelay(resolveCapabilities(process.env, bindHost)).localHandoff,
    restart: () => {
      killLiveChecks();
      void (httpServer?.shutdownLifecycle() ?? manager.lifecycle.shutdown()).then(() => {
        store.flush({ pretty: true });
        // The old process stops here, so it reports its own stop before handing over (bounded).
        track('app_stop', { label: 'restart' });
        void flushTelemetry(1_000).finally(() => void releaseRuntime().finally(() =>
          restartProcess({
            server: httpServer, args: process.argv.slice(2), port, supervised: isSupervised(),
            ...(devReviewSecret ? { env: {
              ...process.env,
              CEZ_DEV_REVIEW_SECRET: devReviewSecret,
              ...(devMergeEnabled ? { CEZ_DEV_MERGE: '1' } : {}),
            } } : {}),
          }),
        ));
      }).catch((error: unknown) => {
        console.error('cezar: lifecycle shutdown failed before restart', error);
        process.exit(1);
      });
    },
  });
  selfUpdate.startVersionPruning((line) => console.log(`  ${line}`));
  // Clean up legacy/stale/test-fixture clones in ~/.cache/cez/agent-exec off the boot path.
  const agentExecPruneTimer = setTimeout(() => {
    void import('./core/disclaim-spawn.ts').then(({ pruneAgentExecClones }) =>
      pruneAgentExecClones().then(({ removed }) => {
        if (removed.length > 0) console.log(`  pruned ${removed.length} stale agent-exec clone(s)`);
      }),
    ).catch(() => {});
  }, 30_000);
  agentExecPruneTimer.unref?.();
  void selfUpdate.updateAvailable().then((latest) => {
    if (!latest) return;
    update.latest = latest;
    const how = selfUpdate.installKind === 'managed' ? 'update from the cockpit or: cezar update' : `restart with: npx ${pkgName}@latest`;
    console.log(`\n  ⬆ cezar ${latest} is available (running ${version}) — ${how}\n`);
  });
  // What the process is doing, on every error report (a wide event, not a bare message).
  registerTelemetryContext(() => {
    const runs = store.listRuns();
    const count = (status: string) => runs.filter((r) => r.status === status).length;
    return {
      'app.install_kind': selfUpdate.installKind,
      'runs.running': count('running'),
      'runs.waiting': count('waiting'),
      'runs.queued': count('queued'),
      'runs.total': runs.length,
    };
  });
  bootMark('self-update');
  const port = await pickStartupPort(preferredPort, process.env.CEZ_REMOTE === '1', bindHost);
  bootMark('port');
  webhookPort = port;
  // SECURITY: cezar executes agents. A non-loopback bind exposes that box to
  // whatever can reach the interface, and cezar itself has NO auth — it is only
  // for a deliberate hosted setup where a reverse proxy in front provides TLS +
  // auth (see `server-install --external-proxy`). Say so, loudly, every start.
  if (bindHost && !['127.0.0.1', 'localhost', '::1'].includes(bindHost)) {
    console.log(
      `\n  ⚠ binding ${bindHost}:${port} — cezar has no built-in auth.\n` +
        `    Only do this behind a reverse proxy that enforces authentication,\n` +
        `    and make sure this interface is not reachable from the internet.\n`,
    );
  }
  // Where a dispatched agent's `cez task` CLI reaches this cockpit (spec 2026-09-10-dispatch).
  // Set before the first run can start, read by every manager's `agentEnv` while dispatch is on.
  process.env.CEZ_API_URL = apiOrigin(bindHost, port);
  process.env.CEZ_BIN = runnableCezBin(resolve(process.argv[1] ?? fileURLToPath(import.meta.url)));
  // #1498: reap `opencode serve` processes a dead cezar left behind (provable ones only).
  if (process.env.CEZ_DRY_RUN !== '1') {
    try {
      sweepOrphanedServers();
    } catch {
      // best effort
    }
  }
  httpServer = startServer({
    repoRoot,
    store,
    manager,
    version,
    runtimeId,
    runtimeHandoffToken: cockpitLease?.ownership.identity.token,
    ...(desktopReviewSecret ? { desktopReviewSecret } : {}),
    ...(devReviewSecret ? { devReviewSecret } : {}),
    ...(devMergeEnabled ? { devMergeEnabled } : {}),
    update,
    bootProjectId,
    semaphore,
    bindHost,
    providerAuth,
    providerRuntimeAuth,
    workspaceEvents,
    webhooks,
    selfUpdate,
  }, port);
  // A taken port (the probe above races the real bind, and installed/remote mode skips it) must
  // end as one clear line, never an uncaught exception.
  handleListenError(httpServer, port, (message) => {
    console.error(`cezar: ${message}`);
    process.exitCode = 1;
    store.flush({ pretty: true });
    void releaseRuntime().finally(() => process.exit(1));
  });
  bootMark('server-init');
  httpServer.once('listening', () => {
    bootMark('listening');
    console.log(`  ${bootTimingLine()}`);
    // Off the boot path: the cockpit answers first, the disk sweeps follow (they read git per worktree).
    if (repo) setImmediate(() => void reconcileWorktrees(repoRoot, store, manager));
    // Dependency cache (worktree-deps.ts): misses install in the background, kept trees drop
    // node_modules only when it re-clones, and a killed clone/install's staging goes.
    // Dry run stays offline: no background npm ci (AGENTS.md § Zero config).
    if (process.env.CEZ_DRY_RUN !== '1') enableDepsCacheInstalls({ heavyLimit: () => semaphore.maxHeavyRuns() });
    setDefaultCanRecloneNodeModules((path) => hasCachedDeps(path));
    setImmediate(() => void sweepStaleDepsStaging(repo ? { worktreesParent: join(repoRoot, WORKTREES_DIR) } : {}).catch(() => []));
    const publication = cockpitLease
      ? publishCockpitRuntime(cockpitLease, { runtimeId, port, bindHost, version })
      : Promise.resolve();
    void publication
      .catch((error: unknown) => {
        console.warn(`[cez] cockpit runtime state could not be published (${error instanceof Error ? error.message : String(error)})`);
      })
      .finally(() => manager.lifecycle.start());
  });
  const url = `http://localhost:${port}`;
  // `default` is the boot-project alias, so a workspace landing needs no registry id.
  const launchUrl = previewUrl
    ? `${url}${projectWorkspacePath(bootProjectId ?? 'default', previewUrl)}`
    : bootProjectId
      ? `${url}/p/${encodeURIComponent(bootProjectId)}/`
      : launchPageUrl(url);

  console.log(`\n  cezar v${version} — ${repoRoot}`);
  console.log(`  ${repo ? `branch ${repo.branch}` : 'not a git repository (tasks run in place, one at a time; repo view is empty)'}`);
  for (const check of await checks) {
    const mark = check.available ? '✓' : '✗';
    const detail = check.available ? (check.version ?? 'ok') : (check.hint ?? 'missing');
    console.log(`  ${mark} ${check.name.padEnd(6)} ${detail}`);
  }
  if (port !== preferredPort) console.log(`  (port ${preferredPort} was busy — using ${port})`);
  console.log(`\n  cockpit → ${launchUrl}\n`);
  // Silenced by CEZ_NO_BANNER=1 or by dismissing the cockpit's banner (#391).
  await printSkillsBanner(repoRoot);
  // The star ask's terminal line — same block, same two off switches.
  await printStarBanner(repoRoot);

  // Under the desktop shell a managed install may exist without launchers (the shell installs
  // cezar itself on first launch, spec 2026-09-25-desktop-distribution): write them so
  // `cezar` in a terminal works too. Idempotent; never touches the shell profile.
  if (process.env.CEZ_DESKTOP === '1' && selfUpdate.installKind === 'managed') {
    try {
      writeLaunchers();
    } catch {
      // A read-only home is not a reason to refuse to serve.
    }
  }
  // A supervisor that names itself (the desktop shell sets CEZ_SUPERVISOR_PID) may die without
  // a chance to kill us — a force-quit, a crash. Nobody would find a headless cockpit still
  // holding the port, so follow the parent down: `kill(pid, 0)` only probes for existence.
  const supervisorPid = Number(process.env.CEZ_SUPERVISOR_PID);
  if (Number.isInteger(supervisorPid) && supervisorPid > 0) {
    // Two independent signals, because either alone has a hole: `kill(pid, 0)` still succeeds
    // for an unreaped zombie or a reused pid, and the shell exec's us so our parent IS the
    // supervisor — when it dies we are re-parented to pid 1.
    //
    // Re-parenting only speaks when we HAD a parent to lose. A cockpit already at ppid 1 on
    // boot — a detached launchd/systemd supervisor that still sets CEZ_SUPERVISOR_PID — would
    // otherwise read its own starting state as "the supervisor is gone" on the first tick and
    // shut down two seconds after it came up. There, `kill(pid, 0)` is the only honest signal.
    const initialPpid = process.ppid;
    const watchesReparenting = initialPpid > 1;
    setInterval(() => {
      // `!== initialPpid` already covers re-parenting to 1, because `watchesReparenting` means
      // we did not start there.
      let gone = watchesReparenting && process.ppid !== initialPpid;
      if (!gone) {
        try {
          process.kill(supervisorPid, 0);
        } catch (error) {
          // Only "no such process" means gone. EPERM is a supervisor that EXISTS under another
          // uid — reading that as dead would shut a healthy cockpit down.
          gone = (error as NodeJS.ErrnoException).code === 'ESRCH';
        }
      }
      if (!gone) return;
      try {
        process.stderr.write('  supervisor is gone — shutting down\n');
      } catch {
        // A closed stderr must not prevent draining scripts.
      }
      shutdown('supervisor_gone');
    }, 2_000).unref();
  }

  // Open the browser only once the server actually answers, so the first
  // paint is the cockpit and never a connection error.
  if (openBrowser) {
    const healthy = await waitForHealth(`${url}/api/v1/health`, 5_000);
    if (healthy) openUrl(launchUrl);
  }
}

/**
 * Startup reconcile (spec 006, #483), run once the server listens: sweep worktrees whose run no
 * longer exists, then reclaim finished ones past retention. Best effort; a run created meanwhile
 * is in the store, so it is never an orphan.
 */
async function reconcileWorktrees(repoRoot: string, store: RunStore, manager: RunManager): Promise<void> {
  const orphans = await pruneOrphans(
    repoRoot,
    new Set(store.listRuns().map((r) => r.id)),
    async (id) => !store.getRun(id) && await manager.lifecycle.allowOrphanPrune(id),
  ).catch(() => [] as string[]);
  if (orphans.length > 0) {
    console.log(`  cleaned ${orphans.length} orphaned worktree(s): ${orphans.map((id) => id.slice(0, 8)).join(', ')}`);
  }
  // Directory only — the `cez/<id8>` branch is kept, so a reclaimed task is recoverable.
  const reclaimed = await enforceWorktreeRetention(repoRoot, store, { lifecycle: manager.lifecycle, isLive: (id) => manager.isActive(id) })
    .catch(() => [] as string[]);
  // Archived-task deletion may ask `gh` per task: queued off the boot path, with the rest of a pass.
  manager.scheduleRetention();
  // Other registered projects are swept once their context is built; their existing trees leave
  // Spotlight now (no run records needed for that).
  for (const project of await listProjects().catch(() => [])) {
    if (project.status === 'ok' && project.root !== repoRoot) await markWorktreesNeverIndex(project.root).catch(() => []);
  }
  if (reclaimed.length > 0) {
    console.log(`  reclaimed ${reclaimed.length} old worktree(s), branch kept: ${reclaimed.map((id) => id.slice(0, 8)).join(', ')}`);
  }
}

async function waitForHealth(healthUrl: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(healthUrl);
      if (res.ok) return true;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

// ---- run (headless) ----------------------------------------------------------

async function runCommand(
  repoRoot: string,
  task: string,
  workflowName: string | undefined,
  model: string | undefined,
  reasoningEffort: string | undefined,
): Promise<void> {
  if (!task) {
    console.error('usage: cezar run "<task>" [--workflow name] [--model model] [--effort value]');
    process.exitCode = 1;
    return;
  }
  // This entrypoint, so the agent can run `node "$CEZ_BIN" handoff …` here too (no cockpit needed).
  process.env.CEZ_BIN = runnableCezBin(resolve(process.argv[1] ?? fileURLToPath(import.meta.url)));
  await initWorkspace(repoRoot);
  const { workflows, issues } = await loadWorkflows(repoRoot);
  for (const issue of issues) console.error(`! skipped ${issue.path}: ${issue.message}`);
  const name = workflowName ?? 'quick-task';
  const workflow = workflows.find((w) => w.name === name);
  if (!workflow) {
    console.error(`unknown workflow: ${name} (available: ${workflows.map((w) => w.name).join(', ')})`);
    process.exitCode = 1;
    return;
  }

  const providerAuth = new ProviderAuthService({ cwd: repoRoot, onInconclusive: (probe) => void reportInconclusiveProbe(probe) });
  const requiredProviders = providersRequiredByWorkflow(
    workflow,
    (await loadConfig(repoRoot)).defaultRunner,
  );
  if (requiredProviders.length > 0 && !providerAuthChecksDisabled()) {
    const [discovered, workspace] = await Promise.all([
      providerAuth.status(),
      loadWorkspaceConfig(),
    ]);
    const blocked = unavailableProviderMessage(
      requiredProviders,
      await withSelectedAccounts(
        applyProviderEnablement(discovered, workspace.disabledProviders),
        requiredProviders,
        { repoRoot },
        providerAuth,
      ),
    );
    if (blocked) {
      console.error(blocked);
      process.exitCode = 1;
      return;
    }
  }

  const store = openStore(repoRoot);
  // Headless tasks still appear in the cockpit later, so persist the same
  // task-local recovery event when a credential expires after the preflight.
  const providerRuntimeAuth = new ProviderRuntimeAuthObserver(providerAuth, () => {});
  providerRuntimeAuth.watch(store);
  // Headless runs enforce the same workspace-level cap/memory limit (step
  // 2.5) — one refreshed semaphore, even with just one manager in play.
  const semaphore = new WorkspaceSemaphore();
  await semaphore.refresh();
  const manager = new RunManager(store, repoRoot, { semaphore, parkOnAuth: false });
  // Check steps run in their own process group, out of reach of the terminal's Ctrl-C.
  const uninstallSignalHandlers = installRunSignalHandlers(store, undefined, () => manager.lifecycle.shutdown());

  store.on('event', ({ event }) => {
    switch (event.type) {
      case 'text':
        console.log(String(event.text ?? ''));
        break;
      case 'tool-call':
        console.log(`  → ${String(event.tool)} ${previewJson(event.input)}`);
        break;
      case 'tool-result':
        console.log(`  ← ${firstLine(String(event.result ?? ''))}`);
        break;
      case 'check-output':
        console.log(String(event.text ?? ''));
        break;
      case 'step-start':
        console.log(`\n── step: ${String(event.name)} ${Number(event.iteration) > 1 ? `(attempt ${event.iteration})` : ''}`);
        break;
      case 'note':
      case 'lifecycle':
        console.log(`  · ${String(event.message ?? '')}`);
        break;
      case 'error':
        console.error(`  ✗ ${String(event.message ?? '')}`);
        break;
    }
  });

  await initTelemetry({ version: readOwnVersion() });
  const run = manager.startRun(workflow, { task, model, reasoningEffort, origin: 'cli' });
  // No cockpit device here: the CLI's message counts under the installation's own id.
  track('message_sent', { label: 'cli' });
  // `review` is terminal here too (spec 009) — headless runs must not hang on
  // the GUI's review gate; the diff waits on the task branch/cockpit instead.
  const final = await new Promise<string>((resolveStatus) => {
    store.on('run', (r) => {
      if (r.id !== run.id) return;
      if (r.worktreeLifecycle?.needsAttention) {
        console.error(`Worktree scripts need attention — operation ${r.worktreeLifecycle.activeOperationId ?? '?'}; open Worktrees settings in the cockpit to recover.`);
        resolveStatus('failed');
      } else if (['done', 'review', 'failed', 'cancelled'].includes(r.status)) resolveStatus(r.status);
    });
  });
  store.flush({ pretty: true });
  const record = store.getRun(run.id);
  if (final === 'review') {
    console.log(`\n  changes ready for review on branch ${record?.branch ?? '?'} — inspect them in the cockpit: npx cezar`);
  }
  console.log(`\nrun ${final} — ${record?.tokensUsed ?? 0} tokens — details in the cockpit: npx cezar`);
  await manager.lifecycle.shutdown();
  manager.dispose();
  uninstallSignalHandlers();
  process.exitCode = final === 'done' || final === 'review' ? 0 : 1;
  await flushTelemetry();
}

// ---- server-install / server-uninstall --------------------------------------
// The whole server-install module (and its @clack/prompts dependency) is loaded
// lazily here so it never enters the `serve`/`run`/`init` import graph — the
// runtime server stack stays tiny (AGENTS.md).

/**
 * Prepend the operator's login-shell PATH to this process's PATH so tool
 * detection and installs find things in ~/.local/bin, nvm, and other
 * profile-added dirs even when the installer was launched non-interactively.
 * Best-effort: a shell that errors or hangs leaves PATH untouched.
 */
function augmentPathFromLoginShell(): void {
  try {
    const out = readLoginShellPath();
    const loginPath = out.split('\n').map((s) => s.trim()).filter(Boolean).pop() ?? '';
    if (!loginPath) return;
    const seen = new Set<string>();
    process.env.PATH = [...loginPath.split(':'), ...(process.env.PATH ?? '').split(':')]
      .filter((d) => d && !seen.has(d) && seen.add(d))
      .join(':');
  } catch {
    // best effort — keep the existing PATH
  }
}

async function serverCommand(
  mode: 'install' | 'uninstall' | 'deploy',
  repoRoot: string,
  platform: string | undefined,
  flags: {
    yes: boolean;
    reconfigure?: string;
    reinstall?: boolean;
    domain?: string;
    port?: number;
    externalProxy?: boolean;
    bindHost?: string;
  },
): Promise<void> {
  // Detection (claude/gh/codex) and tool installs resolve executables off the
  // process PATH. When the installer is launched from a non-login shell (an
  // `ssh host cmd`, a script, a fresh service context), ~/.local/bin and nvm's
  // bin are absent, so tools the user actually has look "not installed". Merge
  // the login shell's PATH first so we see exactly what the operator sees.
  augmentPathFromLoginShell();

  const { getStrategy, availablePlatformIds } = await import('./server-install/strategies.ts');
  const { runInstall, runUninstall, runDeploy } = await import('./server-install/engine.ts');
  const { loadServerState, listServerInstances, nextFreeInstancePort } = await import('./server-install/state.ts');
  const { instanceSlug, DEFAULT_SERVER_INSTANCE } = await import('./paths.ts');

  const ids = availablePlatformIds();

  // Resolve the instance from --domain (domain-keyed multi-instance). An
  // interactive install with an existing cockpit and no --domain also offers to
  // stand up a second instance — the exact "it asks me to reinstall" case.
  let domain = (flags.domain ?? '').trim() || undefined;
  if (mode === 'install' && !domain && !flags.yes && process.stdin.isTTY && loadServerState(DEFAULT_SERVER_INSTANCE).installed) {
    try {
      const { createClackUi } = await import('./server-install/ui.ts');
      const answer = await createClackUi().text({
        message:
          'This host already runs a cezar cockpit. Enter a NEW domain to host a second, independent instance — ' +
          'or leave blank to manage/redeploy the existing one.',
        placeholder: 'shop.example.com',
      });
      if (typeof answer === 'string' && answer.trim()) domain = answer.trim();
    } catch {
      // any prompt failure → fall back to managing the default instance
    }
  }
  const instance = domain ? instanceSlug(domain) : DEFAULT_SERVER_INSTANCE;

  // Uninstall and deploy can read the platform from THIS instance's record when omitted.
  let chosen = platform;
  if ((mode === 'uninstall' || mode === 'deploy') && !chosen) {
    chosen = loadServerState(instance).platform;
  }
  if (!chosen) {
    console.error(`--platform is required. Valid platforms: ${ids.join(', ')}`);
    process.exitCode = 1;
    return;
  }
  const strategy = getStrategy(chosen);
  if (!strategy) {
    console.error(`unknown platform: ${chosen} (valid: ${ids.join(', ')})`);
    process.exitCode = 1;
    return;
  }
  // Domain-keyed multi-instance is an ubuntu-vps feature (shared nginx front).
  if (instance !== DEFAULT_SERVER_INSTANCE && chosen !== 'ubuntu-vps') {
    console.error(`--domain (multi-instance) is only supported on ubuntu-vps, not ${chosen}.`);
    process.exitCode = 1;
    return;
  }

  // Port: an explicit --port always wins; a brand-new named instance otherwise
  // auto-picks the next free loopback port so it can't collide with the first.
  // ALLOCATE, then announce: the number printed here is the number that reaches
  // `state.primaryPort`, the vhost's `proxy_pass` and the unit's `--port`.
  // Announcing a default the allocation could still invalidate is what made the
  // wizard say "loopback port 4321" while the service ran on 4322 (#913).
  let port = flags.port;
  if (mode === 'install' && instance !== DEFAULT_SERVER_INSTANCE && port === undefined) {
    const known = listServerInstances().some((i) => i.instance === instance);
    if (!known) {
      try {
        port = await nextFreeInstancePort();
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
        return;
      }
      console.log(`\n  New instance "${instance}" (${domain}) → loopback port ${port} (override with --port).`);
    }
  }

  const runOpts = {
    dryRun: process.env.CEZ_DRY_RUN === '1',
    assumeYes: flags.yes,
    reconfigure: new Set((flags.reconfigure ?? '').split(',').map((s) => s.trim()).filter(Boolean)),
    reinstall: Boolean(flags.reinstall),
    repoRoot,
    now: new Date().toISOString(),
    instance,
    domain,
    port,
    // Only an install decides proxy mode; deploy/uninstall read it back from
    // the recorded state. Preserve an omitted flag as `undefined`: a flag-less
    // resume must keep an external-proxy install external instead of flipping
    // it back to cezar-managed nginx/SSL.
    ...(mode === 'install'
      ? { externalProxy: flags.externalProxy || undefined, bindHost: flags.bindHost }
      : {}),
  };

  // e.g. "ubuntu-vps" or "ubuntu-vps, shop.example.com" for a named instance.
  const label = instance === DEFAULT_SERVER_INSTANCE ? chosen : `${chosen}, ${domain}`;
  const domainFlag = instance === DEFAULT_SERVER_INSTANCE ? '' : ` --domain ${domain}`;

  try {
    const result =
      mode === 'install'
        ? await runInstall(strategy, runOpts)
        : mode === 'deploy'
          ? await runDeploy(strategy, runOpts)
          : await runUninstall(strategy, runOpts);
    if (mode === 'install' && result.status === 'complete') {
      console.log(`\n  cezar server-install (${label}) complete.`);
      console.log(`  Redeploy a new version any time with: cezar server-deploy --platform ${chosen}${domainFlag}\n`);
    } else if (mode === 'deploy' && result.status === 'complete') {
      console.log(`\n  cezar server-deploy (${label}) complete — the service was reloaded and verified.\n`);
    } else if (mode === 'uninstall' && result.status === 'complete') {
      console.log(`\n  cezar server-uninstall (${label}) complete — the changes it made were reversed.\n`);
    }
    // complete + cancelled (resumable) exit 0; failed exits 1.
    process.exitCode = result.status === 'failed' ? 1 : 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

// ---- helpers -----------------------------------------------------------------

function openStore(repoRoot: string, opts?: { keepLive?: boolean }): RunStore {
  const dataDir = join(repoRoot, '.ai/cezar');
  const store = RunStore.open(dataDir, opts);
  // Repo-scope the referenced tier (#945) — see `armRepoHandle`. Background, never awaited: a
  // `gh`-less or offline machine keeps working exactly as it did, just unscoped.
  armRepoHandle(store, repoRoot);
  ensureDataGitignore(repoRoot);
  return store;
}

/** The self-update service over THIS process: its package, version and entry file. */
function buildSelfUpdateService(
  overrides: Partial<Pick<ConstructorParameters<typeof SelfUpdateService>[0], 'restart' | 'runs' | 'gate' | 'trimPaths'>> & {
    restart: () => void;
  },
): SelfUpdateService {
  return new SelfUpdateService({
    pkgName: readOwnName(),
    version: readOwnVersion(),
    displayVersion: shownVersion(),
    entry: resolve(process.argv[1] ?? fileURLToPath(import.meta.url)),
    supervised: isSupervised(),
    ...overrides,
  });
}

/** Own package name — for the npm-registry update check (#368). */
function readOwnName(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as { name?: string };
    return pkg.name ?? '@open-mercato/cezar';
  } catch {
    return '@open-mercato/cezar';
  }
}

/** The running version as shown: `-dev` when the code is a source checkout, linked or not. */
function shownVersion(): string {
  const version = readOwnVersion();
  return runsFromCheckout(resolve(process.argv[1] ?? fileURLToPath(import.meta.url))) ? devVersion(version) : version;
}

function readOwnVersion(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function openUrl(url: string): void {
  try {
    const [cmd, args, options] = process.platform === 'win32'
      ? windowsStartCommand(url)
      : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { stdio: 'ignore', detached: true }] as const;
    const child = spawn(cmd, args, options);
    // A missing opener (e.g. no `xdg-open` on a headless Linux VPS) surfaces
    // asynchronously as an 'error' event, NOT a synchronous throw — without a
    // listener Node promotes it to an unhandled error and hard-crashes the whole
    // process, even though the cockpit is already serving. Swallow it: the URL is
    // printed above, so a browser-less host just doesn't auto-open.
    child.on('error', () => {});
    child.unref();
  } catch {
    // the printed URL is enough
  }
}

function previewJson(input: unknown): string {
  try {
    const s = JSON.stringify(input);
    return s.length > 120 ? `${s.slice(0, 117)}…` : s;
  } catch {
    return '';
  }
}

function firstLine(s: string): string {
  const line = s.split('\n')[0] ?? '';
  return line.length > 120 ? `${line.slice(0, 117)}…` : line;
}

// Before anything spawns: a kill of a child that failed to start must never reach our group.
guardChildProcessKill();

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
