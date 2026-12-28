import { fileURLToPath } from 'node:url'
import { web } from '@e2e-dev/web'
import type { E2EConfig } from 'e2e'

// Run: node_modules/.bin/e2e run --config packages/web/e2e/goal-branches/e2e.config.ts (headless).
const app = {
  url: 'http://127.0.0.1:0',
  command: {
    executable: process.execPath,
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    args: ['serve.mjs', '{port}'],
    startupTimeout: 120000,
  },
}

export default {
  tests: ['branches.e2e.ts'],
  timeout: 90000,
  targets: [
    { name: 'desktop', engine: web({ viewport: { width: 1440, height: 900 } }), app },
    { name: 'phone', engine: web({ viewport: { width: 390, height: 844 } }), app },
  ],
} satisfies E2EConfig
