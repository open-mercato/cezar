import { mergeConfig } from 'vite'
import cockpit from '../../vite.config'

export default mergeConfig(cockpit, {
  plugins: [{
    name: 'goal-done-fixture',
    configureServer(server: import('vite').ViteDevServer) {
      server.middlewares.use((request, _response, next) => {
        if (request.url?.startsWith('/ws/fixture/goals/checkout')) request.url = '/e2e/goal-done/index.html'
        next()
      })
    },
  }],
})
