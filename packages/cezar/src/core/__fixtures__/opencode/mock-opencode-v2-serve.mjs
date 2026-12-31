#!/usr/bin/env node
// Strict, offline OpenCode 2.0.19 API fixture. No provider or model is contacted.
import { createServer } from 'node:http';
import { realpathSync } from 'node:fs';
import { createFixtureLogger } from './fixture-log.mjs';

const args = process.argv.slice(2);
const port = Number(args[args.indexOf('--port') + 1]);
const sessionID = 'ses_v2_mock';
const password = process.env.OPENCODE_PASSWORD || process.env.OPENCODE_SERVER_PASSWORD;
const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
let stream;
let turn = 0;
let busy = false;
let dropWait = false;
const waiters = [];
const emit = (type, data) => stream?.write(`event: ${type}\ndata: ${JSON.stringify({
  id: `evt_${Date.now()}`, created: Date.now(), type, data: { sessionID, ...data },
})}\n\n`);
const json = (res, data, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(data));
};
const idle = (sendIdle = true) => {
  busy = false;
  if (sendIdle) emit('session.idle', {});
  for (const res of waiters.splice(0)) { res.writeHead(204); res.end(); }
};
const children = { [sessionID]: ['ses_child_1'], ses_child_1: ['ses_grandchild'] };
const foreign = [
  { id: 'ses_old_same_dir', title: 'cezar task', location: { directory: process.cwd() } },
  { id: 'ses_user_same_dir', title: 'my own work', location: { directory: process.cwd() } },
  { id: 'ses_other_dir', title: 'cezar task', location: { directory: '/somewhere/else' } },
];
// Sessions a resume can reopen (GET /api/session/:id), shaped like 2.2.6 answers; any other id is a 404.
const stored = {
  [sessionID]: { id: sessionID, title: 'cezar task', location: { directory: process.cwd() } },
  ses_moved_away: { id: 'ses_moved_away', title: 'cezar task', location: { directory: '/somewhere/else' } },
};
const log = createFixtureLogger();
const requestsFile = process.env.MOCK_REQUESTS_FILE;
const treeFile = process.env.MOCK_TREE_LOG;
const interruptIds = [...new Set([
  ...Object.keys(stored),
  ...Object.values(children).flat(),
  ...foreign.map(({ id }) => id),
])];
const requestLines = [
  'GET /api/info',
  'GET /api/event',
  'GET /api/session',
  'POST /api/session',
  `POST /api/experimental/session/${sessionID}/wait`,
  ...Object.keys(stored).map((id) => `GET /api/session/${id}`),
  ...interruptIds.map((id) => `POST /api/session/${id}/interrupt`),
];
const server = createServer((req, res) => {
  if (!password || req.headers.authorization !== authorization) return json(res, { error: 'Unauthorized' }, 401);
  const path = req.url;
  if (requestsFile) {
    const requestPath = path.split('?', 1)[0];
    const target = `${req.method} ${requestPath}`;
    // Resume tests must see prompt attempts even when the session is missing.
    const isPrompt = req.method === 'POST' && /^\/api\/session\/[^/]+\/prompt$/.test(requestPath);
    log(requestsFile, isPrompt ? 'POST /api/session/:id/prompt' : requestLines.find((line) => line === target));
  }
  if (req.method === 'GET' && /^\/api\/session\/[^/?]+$/.test(path)) {
    const id = decodeURIComponent(path.split('/')[3]);
    if (stored[id]) return json(res, { data: stored[id] });
    return json(res, { _tag: 'SessionNotFoundError', sessionID: id, message: `Session not found: ${id}` }, 404);
  }
  if (req.method === 'GET' && path === '/api/info') {
    if (process.env.MOCK_V2_PROBE_UNAUTHORIZED === '1') return json(res, { error: 'Unauthorized' }, 401);
    return json(res, { version: '2.0.19', pid: process.pid, urls: [] });
  }
  if (req.method === 'GET' && path === '/api/event') {
    if (process.env.MOCK_NO_EVENT_BUS === '1') return json(res, {}, 404);
    // MOCK_EVENT_DELAY_MS: connect the bus late, so an interrupt lands before it is up (#2765).
    const connect = () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders();
      stream = res;
      emit('server.connected', {});
    };
    const lag = Number(process.env.MOCK_EVENT_DELAY_MS ?? 0);
    if (lag > 0) setTimeout(connect, lag); else connect();
    return;
  }
  if (req.method === 'GET' && path.startsWith('/api/session?') && process.env.MOCK_NO_TREE !== '1') {
    const q = new URL(path, 'http://x').searchParams;
    const parent = q.get('parentID');
    if (parent === 'null') return json(res, { data: foreign.map((s) => ({ ...s, parentID: null })) });
    const reply = () => json(res, { data: (children[parent] ?? []).map((id) => ({ id, parentID: parent })) });
    // MOCK_LIST_DELAY_MS: a slow descendant listing (#2765).
    const delay = Number(process.env.MOCK_LIST_DELAY_MS ?? 0);
    if (delay > 0) setTimeout(reply, delay); else reply();
    return;
  }
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    let data;
    try { data = body ? JSON.parse(body) : undefined; } catch { return json(res, {}, 400); }
    if (req.method === 'POST' && path === '/api/session') {
      if (!data?.location?.directory || realpathSync(data.location.directory) !== process.cwd()
        || data.title !== 'cezar task'
        || JSON.stringify(data.permissions) !== JSON.stringify([{ action: '*', resource: '*', effect: 'allow' }])
        || (data.model && (data.model.id !== 'mock-model' || data.model.providerID !== 'mock' || data.model.variant !== 'high'))) {
        return json(res, { error: 'invalid V2 session shape' }, 400);
      }
      return json(res, { data: { id: sessionID, location: data.location } });
    }
    if (req.method === 'POST' && path === `/api/experimental/session/${sessionID}/wait`) {
      if (dropWait) { req.socket.destroy(); return; }
      if (busy) waiters.push(res);
      else { res.writeHead(204); res.end(); }
      return;
    }
    if (req.method === 'POST' && /^\/api\/session\/[^/]+\/interrupt$/.test(path)) {
      const id = path.split('/')[3];
      if (treeFile) log(treeFile, interruptIds.find((knownId) => knownId === id));
      if (id === sessionID) idle();
      return json(res, { interrupted: true });
    }
    if (req.method === 'POST' && path === `/api/session/${sessionID}/prompt`) {
      if (typeof data?.text !== 'string' || Object.keys(data).some((key) => key !== 'text')) {
        return json(res, { error: 'invalid V2 prompt shape' }, 400);
      }
      if (!stream) return json(res, { error: 'event stream must connect first' }, 409);
      turn++;
      busy = true;
      dropWait = data.text.includes('#wait-drop');
      const assistantMessageID = `msg_v2_${turn}`;
      const common = { assistantMessageID };
      json(res, { data: { id: `inb_${turn}`, sessionID, type: 'user' } }); // acknowledgement, NOT completion
      emit('session.execution.started', {});
      emit('session.step.started', { ...common, agent: 'build', model: { id: 'mock-model', providerID: 'mock' }, started: Date.now() });
      if (data.text.includes('#stream-loss')) {
        setTimeout(() => { stream.end(); stream = undefined; }, 20);
        return; // wait hangs unless the runner handles the lost event bus
      }
      if (data.text.includes('#error')) {
        // Real 2.x reports a provider failure on the step AND on the execution.
        const error = { type: 'ProviderError', message: 'invalid API key', status: 401 };
        emit('session.step.failed', { ...common, error });
        emit('session.execution.failed', { error });
        idle();
        return;
      }
      const delay = data.text.includes('#quiet') ? 5300 : 30;
      setTimeout(() => {
        emit('session.text.started', { ...common, ordinal: 0 });
        emit('session.text.delta', { ...common, ordinal: 0, delta: `Turn ${turn}: ` });
        emit('session.text.delta', { ...common, ordinal: 0, delta: data.text });
        emit('session.text.ended', { ...common, ordinal: 0, text: `Turn ${turn}: ${data.text}` });
        emit('session.tool.input.started', { ...common, id: `call_${turn}`, name: 'shell' });
        emit('session.tool.called', { ...common, id: `call_${turn}`, input: { command: 'git status' }, executed: true });
        emit('session.tool.success', { ...common, id: `call_${turn}`, content: [{ type: 'text', text: 'clean' }], executed: true });
        emit('session.step.ended', { ...common, finish: 'stop', cost: 0.01, tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } } });
        emit('session.execution.succeeded', {});
        idle(!data.text.includes('#no-idle'));
      }, delay);
      return;
    }
    // A V1 path must never work accidentally against V2's web fallback.
    res.writeHead(404, { 'content-type': 'text/html' });
    res.end('<html>not an API route</html>');
  });
});
server.listen(port, '127.0.0.1', () => console.log(`OpenCode http://127.0.0.1:${server.address().port}`));
process.on('SIGTERM', () => process.exit(0));
