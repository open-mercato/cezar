import { web } from '@e2e-dev/web'
import type { E2EConfig } from 'e2e'

const url = process.env.CEZ_MEMORY_QA_URL
const repo = process.env.CEZ_MEMORY_QA_REPO
if (!url || !repo || !repo.includes('/cez-memory-qa.')) {
  throw new Error('Set CEZ_MEMORY_QA_URL and CEZ_MEMORY_QA_REPO to the disposable memory QA server and repository.')
}

export default {
  tests: ['manager-memory.e2e.ts'],
  targets: [{ engine: web(), app: { url } }],
} satisfies E2EConfig
