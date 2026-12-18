// The goal branch-list spec's app: a throwaway `full` new-view fixture home (synthetic data), the
// real server in dry run on it, and the cockpit's dev server in front, on the port e2e hands in.
// Usage: node serve.mjs <port>. Both children and the home go when this process is stopped.
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const port = process.argv[2]
if (!port) throw new Error('serve.mjs: pass the cockpit port')
const repo = fileURLToPath(new URL('../../../..', import.meta.url))
const tsx = join(repo, 'node_modules/.bin/tsx')
const home = mkdtempSync(join(tmpdir(), 'cez-e2e-branches-'))
const quiet = {
  CEZ_DRY_RUN: '1', CEZ_TELEMETRY: '0', CEZ_NO_BANNER: '1', CEZ_SKILLS_AUTO_UPDATE: '0', CEZ_AGENT_VERSION_CHECK: '0',
  CEZ_TASK_PROCESS_REAP: '0', CEZ_RELAY: '0', CEZ_PUSH: '0',
}
// Never an inherited cezar setting: this cockpit is the fixture's alone.
const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CEZ_')))
const env = { ...base, ...quiet, CEZ_HOME: home }

const seeded = execFileSync(tsx, ['packages/cezar/scripts/new-view-fixtures.ts', '--home', home, '--scenario', 'full'], { cwd: repo, env, encoding: 'utf8' })
const bootRepo = /^boot repo: (.+)$/m.exec(seeded)?.[1]
if (!bootRepo) throw new Error(`serve.mjs: no boot repo in\n${seeded}`)
execFileSync(tsx, ['packages/web/e2e/goal-branches/seed.mts'], { cwd: repo, env, stdio: 'inherit' })

const apiPort = await new Promise((resolve) => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const { port: free } = probe.address()
    probe.close(() => resolve(free))
  })
})
const children = []
const stop = () => {
  for (const child of children) child.kill('SIGTERM')
  rmSync(home, { recursive: true, force: true })
  process.exit(0)
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)

children.push(spawn(tsx, ['packages/cezar/src/index.ts', 'serve', '--port', String(apiPort), '--no-open', '--repo', bootRepo], { cwd: repo, env, stdio: 'inherit' }))
for (let tries = 0; ; tries += 1) {
  try {
    if ((await fetch(`http://127.0.0.1:${apiPort}/api/v1/health`)).ok) break
  } catch {}
  if (tries > 120) throw new Error('serve.mjs: the server never answered')
  await new Promise((resolve) => setTimeout(resolve, 250))
}
// The new view, as a user who switched to it.
await fetch(`http://127.0.0.1:${apiPort}/api/v1/workspace/ui-state`, {
  method: 'PUT', headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${apiPort}` }, body: JSON.stringify({ view: 'new' }),
})
children.push(spawn(process.execPath, [join(repo, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', port, '--strictPort'], {
  cwd: join(repo, 'packages/web'), env: { ...env, CEZ_API_PORT: String(apiPort) }, stdio: 'inherit',
}))
