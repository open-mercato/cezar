// Tiny headless-Chrome driver over the DevTools protocol (no dependencies).
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch({ width = 1440, height = 900 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cdp-goals-'));
  const port = 9300 + Math.floor(Math.random() * 600);
  const proc = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', `--window-size=${width},${height}`, 'about:blank'], { stdio: 'ignore' });
  let target;
  for (let i = 0; i < 150 && !target; i++) {
    try { const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); target = list.find((t) => t.type === 'page'); } catch { /* not up yet */ }
    if (!target) await sleep(100);
  }
  if (!target) { proc.kill('SIGTERM'); throw new Error('Chrome did not start'); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pending = new Map(); const listeners = new Set();
  const errors = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { const { res, rej } = pending.get(msg.id); pending.delete(msg.id); if (msg.error) rej(new Error(msg.error.message)); else res(msg.result); return; }
    if (msg.method === 'Runtime.exceptionThrown') { const d = msg.params.exceptionDetails; errors.push('exception: ' + ((d.exception && d.exception.description) || d.text)); }
    if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'warning')) errors.push(`console.${msg.params.type}: ` + msg.params.args.map((a) => a.value ?? a.description).join(' '));
    if (msg.method === 'Log.entryAdded' && ['error', 'warning'].includes(msg.params.entry.level)) errors.push(`log.${msg.params.entry.level}: ${msg.params.entry.text}`);
    for (const f of listeners) f(msg);
  };
  const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const h = {
    errors, send,
    async go(url) {
      const loaded = new Promise((r) => { const f = (m) => { if (m.method === 'Page.loadEventFired') { listeners.delete(f); r(); } }; listeners.add(f); });
      await send('Page.navigate', { url }); await loaded; await sleep(200);
    },
    async ev(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error('evaluate failed: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text) + ' in ' + expr.slice(0, 120));
      return r.result.value;
    },
    async waitFor(expr, ms = 5000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await h.ev(expr)) return true; await sleep(150); } return false; },
    async shot(path, sel = '#proto .frame') {
      const rect = await h.ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()`);
      const params = { format: 'png', captureBeyondViewport: true };
      if (rect) params.clip = { ...rect, scale: 1 };
      const r = await send('Page.captureScreenshot', params);
      writeFileSync(path, Buffer.from(r.data, 'base64'));
    },
    close() { try { ws.close(); } catch { /* closed */ } proc.kill('SIGTERM'); setTimeout(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* busy */ } }, 800); },
    pid: proc.pid,
  };
  return h;
}

// Page-side helpers, evaluated in the prototype.
export const P = {
  vis: (uc) => `[...document.querySelectorAll('#proto [data-uc=${JSON.stringify(uc)}]')].find((e) => e.getClientRects().length > 0)`,
  click: (uc) => `(() => { const e = ${P.vis(uc)}; if (!e) return false; e.click(); return true; })()`,
  clickPrefix: (pre) => `(() => { const e = [...document.querySelectorAll('#proto [data-uc^=${JSON.stringify(pre)}]')].find((x) => x.getClientRects().length > 0); if (!e) return false; e.click(); return true; })()`,
  type: (uc, text) => `(() => { const e = ${P.vis(uc)}; if (!e) return false; e.focus(); e.value = ${JSON.stringify(text)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`,
  fill: (uc, text) => `(() => { const e = ${P.vis(uc)}; if (!e) return false; e.focus(); e.value = ${JSON.stringify(text)}; e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`,
  key: (k) => `(() => { document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true })); return true; })()`,
  done: (id) => `window.__proto.done(${JSON.stringify(id)})`,
  resp: (id) => `!!document.querySelector('#proto .resp[data-dec=${JSON.stringify(id)}]')`,
};
