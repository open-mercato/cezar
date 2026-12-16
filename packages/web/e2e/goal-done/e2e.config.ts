import { fileURLToPath } from 'node:url'
import { web } from '@e2e-dev/web'
import type { E2EConfig } from 'e2e'

const app = {
  url: 'http://127.0.0.1:0',
  command: {
    executable: process.execPath,
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    args: ['../../node_modules/vite/bin/vite.js', '--config', 'e2e/goal-done/vite.config.ts', '--host', '127.0.0.1', '--port', '{port}', '--strictPort'],
    env: { CEZ_TELEMETRY: '0', CEZ_SKILLS_AUTO_UPDATE: '0', CEZ_UPDATE_CHANNEL: 'development', CEZ_AGENT_VERSION_CHECK: '0', CEZ_NO_BANNER: '1' },
    startupTimeout: 25000,
  },
}

export default {
  tests: ['done.e2e.ts', 'reorder.e2e.ts', 'removal.e2e.ts', 'add-controls.e2e.ts', 'checklist-titles.e2e.ts'],
  timeout: 30000,
  targets: [
    { name: 'desktop', engine: web({ viewport: { width: 1440, height: 900 } }), app },
    { name: 'phone', engine: web({ viewport: { width: 390, height: 844 } }), app },
  ],
} satisfies E2EConfig
