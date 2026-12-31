// Stands in for cezar so the notch can be driven without a real manager:
//
//   CEZ_DESKTOP_ENTRY=$PWD/packages/desktop/scripts/notch-fixture-sidecar.mjs \
//   NOTCH_FIXTURE=/tmp/managers.json CEZ_HOME=/tmp/notch-home packages/desktop/src-tauri/target/debug/cezar-desktop
//
// Every GET of the managers route answers with that file, so editing it changes the notch within
// a poll. Timestamped request categories show the polling cadence up to the session's log limit.
import { appendFileSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'

const port = Number(process.argv[process.argv.indexOf('--port') + 1])
const fixture = process.env.NOTCH_FIXTURE
const logPath = `${fixture}.log`
const healthPath = '/api/v1/health'
const managersPath = '/api/v1/workspace/managers'
let remainingLogBytes = 64 * 1024

function logRequest(method, path) {
  if (remainingLogBytes === 0) return
  const category = method === 'GET' && path !== undefined ? `GET ${path}` : 'unknown'
  const line = `${new Date().toISOString()} ${category}\n`
  const bytes = Buffer.byteLength(line)
  if (bytes > remainingLogBytes) {
    remainingLogBytes = 0
    return
  }
  try {
    appendFileSync(logPath, line)
    remainingLogBytes -= bytes
  } catch {
    // Diagnostics are optional. Keep serving requests if the log becomes unwritable.
    remainingLogBytes = 0
  }
}

export const server = createServer((request, response) => {
  const json = (status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(body)
  if (request.url === healthPath) {
    logRequest(request.method, healthPath)
    return json(200, '{"version":"0.0.0-notch-fixture"}')
  }
  if (request.url === managersPath) {
    logRequest(request.method, managersPath)
    try {
      return json(200, readFileSync(fixture, 'utf8'))
    } catch {
      return json(200, '{"managers":[]}')
    }
  }
  logRequest(request.method, request.url === '/' ? '/' : undefined)
  response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>fixture cockpit</title>')
}).listen(port, '127.0.0.1')
