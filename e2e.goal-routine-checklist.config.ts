import type { E2EConfig } from 'e2e'
import { web } from '@e2e-dev/web'

const origin = process.env.CEZ_ROUTINE_FRONTEND_ORIGIN
if (origin && !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(origin).hostname)) {
  throw new Error('Use a loopback frontend origin for the routine fixture')
}

const app = origin ? { url: origin } : {
  url: 'http://127.0.0.1:0',
  command: {
    executable: process.execPath,
    args: ['node_modules/vite/bin/vite.js', '--config', 'packages/web/vite.config.ts', '--host', '127.0.0.1', '--port', '{port}', '--strictPort'],
    env: { CEZ_API_PORT: '9' },
  },
}

export default {
  workers: 1,
  timeout: 35_000,
  tests: ['tests/goal-routine-checklist.e2e.ts'],
  targets: [
    { name: 'desktop', engine: web({ viewport: { width: 1440, height: 900 } }), app },
    { name: 'phone', engine: web({ viewport: { width: 390, height: 844 } }), app },
  ],
} satisfies E2EConfig
