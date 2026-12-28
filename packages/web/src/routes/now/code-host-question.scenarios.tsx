import { defineScenarios } from '../../../design/types'
import { CodeHostQuestion } from './code-host-question'

export default defineScenarios({
  component: 'CodeHostQuestion',
  tags: ['card', 'button'],
  scenarios: [{ id: 'unknown-host', label: 'An unknown project remote', render: () => <CodeHostQuestion projectId="widget" /> }],
  api: ({ path }) => path === '/code-host' || path === '/code-host/detect' ? {
    remote: { host: 'git.example.test', path: 'acme/platform/widget' },
    detected: null, setting: null, question: 'ask',
  } : undefined,
})
