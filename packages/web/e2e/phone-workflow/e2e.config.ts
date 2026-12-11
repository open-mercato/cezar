import { fileURLToPath } from 'node:url'

import { web } from '@e2e-dev/web'
import type { E2EConfig } from 'e2e'

const app = {
  url: 'http://127.0.0.1:0',
  command: {
    executable: process.execPath,
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    args: ['../../node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '{port}', '--strictPort'],
    env: { CEZ_API_PORT: '1', CEZ_TELEMETRY: '0', CEZ_NO_BANNER: '1' },
    startupTimeout: 25000,
  },
}

export default {
  tests: ['workflow.e2e.ts', 'landing.e2e.ts'],
  timeout: 60000,
  actionTimeout: 9000,
  workers: 1,
  targets: [
    { name: 'phone', engine: web({ viewport: { width: 390, height: 844 } }), app },
    { name: 'desktop', engine: web({ viewport: { width: 1440, height: 900 } }), app },
  ],
} satisfies E2EConfig
