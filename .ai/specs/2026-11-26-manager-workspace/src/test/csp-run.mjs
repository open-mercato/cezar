// Serves <dir> with the artifact viewer's CSP (sandboxed, opaque origin) and runs smoke.mjs against it.
// usage: node csp-run.mjs <dir> <shots-dir> [ids]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const [dir, shots, ids] = process.argv.slice(2);
if (!dir || !shots) { console.error('usage: node csp-run.mjs <dir> <shots-dir> [ids]'); process.exit(2); }
// Mirrors artifactCsp(cdnEnabled) in packages/cezar/src/server/artifacts.ts, CDN sources left out.
const CSP = ['sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox', "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", 'font-src data:', 'img-src data: blob:', 'media-src data: blob:', "connect-src 'none'", "form-action 'none'", "base-uri 'none'"].join('; ');
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '');
  if (path.includes('..')) { res.writeHead(400).end(); return; }
  try {
    const body = await readFile(join(dir, path || 'index.html'));
    res.writeHead(200, { 'content-type': extname(path) === '.html' || !path ? 'text/html; charset=utf-8' : 'application/octet-stream', 'content-security-policy': CSP });
    res.end(body);
  } catch { res.writeHead(404).end('not found'); }
});
server.listen(0, '127.0.0.1', () => {
  const { port } = server.address();
  console.log(`serving ${dir} on 127.0.0.1:${port} with the artifact CSP (sandboxed)`);
  const here = fileURLToPath(new URL('.', import.meta.url));
  const child = spawn(process.execPath, [join(here, 'smoke.mjs'), `http://127.0.0.1:${port}`, shots, ...(ids ? [ids] : [])], { stdio: 'inherit' });
  child.on('exit', (code) => { server.close(); process.exit(code ?? 1); });
});
