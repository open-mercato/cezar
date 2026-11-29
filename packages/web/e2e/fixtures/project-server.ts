import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'

import { cezarCli, fixtureServeEnv } from '../agent-browser'

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer()
    probe.once('error', fail)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address ? address.port : 0
      probe.close(() => done(port))
    })
  })
}

async function waitForHealth(url: string): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      if ((await fetch(`${url}/api/v1/health`)).ok) return
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`cezar e2e: the fixture server never answered at ${url}`)
}

export async function startProjectServer(root: string, extraEnv: Record<string, string> = {}): Promise<{ server: ChildProcess; baseUrl: string }> {
  const port = await freePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const server = spawn(process.execPath, [cezarCli, 'serve', '--repo', root, '--port', String(port), '--no-open'], {
    cwd: root,
    env: fixtureServeEnv(root, extraEnv),
    stdio: 'ignore',
  })
  try {
    await waitForHealth(baseUrl)
    return { server, baseUrl }
  } catch (error) {
    server.kill()
    throw error
  }
}
