#!/usr/bin/env node
// `npm run dev:fixtures [full|existing|first]`: the new view's dry-run fixtures
// (.ai/specs/2026-11-26-manager-workspace/FIXTURES.md). Reseeds a throwaway CEZ_HOME under
// ~/.cache/cez/new-view-fixtures/<scenario>, then boots the same server + Vite pair as
// scripts/dev.mjs with CEZ_DRY_RUN=1, on the fixture's boot repo rather than this checkout: booting
// here would register this repo in the fixture home and recover its live tasks in a second process.

import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const asked = process.argv[2] ?? 'full';
// `first` starts with the agent and GitHub signed out (the whole first run); `first-ready` skips to the goal.
const SCENARIOS = { full: 'full', existing: 'existing', first: 'first', 'first-ready': 'first' };
const scenario = SCENARIOS[asked];
if (!scenario) {
  console.error(`dev:fixtures: unknown scenario "${asked}" (full, existing, first or first-ready)`);
  process.exit(1);
}
const home = path.join(homedir(), '.cache', 'cez', 'new-view-fixtures', asked);

const seeded = spawnSync(
  process.execPath,
  ['--import', 'tsx', path.join('packages', 'cezar', 'scripts', 'new-view-fixtures.ts'), '--home', home, '--scenario', scenario, '--force'],
  { cwd: repoRoot, stdio: 'inherit' },
);
if (seeded.status !== 0) process.exit(seeded.status ?? 1);
const { bootRepo } = JSON.parse(readFileSync(path.join(home, '.new-view-fixtures'), 'utf8'));

const canListenOn = (port, host) =>
  new Promise((done) => {
    const probe = createServer();
    // No IPv6 on this machine: that address cannot be taken either.
    probe.once('error', (error) => done(error.code === 'EADDRNOTAVAIL' || error.code === 'EAFNOSUPPORT'));
    probe.once('listening', () => probe.close(() => done(true)));
    probe.listen(port, host);
  });
// Vite binds `localhost`, which may be ::1: a sibling there must count as taken too.
const canListen = async (port) => (await canListenOn(port, '127.0.0.1')) && (await canListenOn(port, '::1'));
const freePort = async (from) => {
  let port = from;
  while (!(await canListen(port))) port++;
  return port;
};
const apiPort = await freePort(4321);
const webPort = await freePort(5173);

const npmExecpath = process.env.npm_execpath;
const npmCli = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const env = {
  ...process.env,
  CEZ_HOME: home,
  CEZ_DRY_RUN: '1',
  CEZ_API_PORT: String(apiPort),
  // Offline and quiet: no skill updates, no telemetry prompt traffic, no promo banner.
  CEZ_SKILLS_AUTO_UPDATE: '0',
  CEZ_TELEMETRY: '0',
  CEZ_NO_BANNER: '1',
  ...(asked === 'first' ? { CEZ_MOCK_PROVIDERS_SIGNED_OUT: '*', CEZ_MOCK_GITHUB_SIGNED_OUT: '1' } : {}),
};
const run = (script, extraArgs) => {
  const args = ['run', script, '--', ...extraArgs];
  return npmExecpath
    ? spawn(process.execPath, [npmExecpath, ...args], { cwd: repoRoot, stdio: 'inherit', env })
    : spawn(npmCli, args, { cwd: repoRoot, stdio: 'inherit', env, shell: process.platform === 'win32' });
};

const server = run('dev:server', ['--port', String(apiPort), '--no-open', '--repo', bootRepo]);
const deadline = Date.now() + 20_000;
while (Date.now() < deadline) {
  if (server.exitCode !== null) break;
  try {
    if ((await fetch(`http://127.0.0.1:${apiPort}/api/v1/health`)).ok) break;
  } catch {
    // not listening yet
  }
  await new Promise((r) => setTimeout(r, 250));
}

const web = server.exitCode === null ? run('dev:web', ['--port', String(webPort), '--strictPort', '--open', '/w']) : null;
console.log(`\ndev:fixtures: "${scenario}" fixtures (CEZ_HOME=${home}, dry run)`);
console.log(`dev:fixtures: new view → http://localhost:${webPort}/w   (API on ${apiPort})\n`);

const children = [server, web].filter(Boolean);
let shuttingDown = false;
const shutdown = (code) => {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  process.exitCode = code;
};
for (const child of children) child.on('exit', (code) => shutdown(code ?? 0));
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
