/* ============================== sorting work into goals (2 Dec) ============================== */
/* 1. Migration: AI proposes goals from existing tasks, pull requests and manager history; you review, then apply.
 * 2. Hints on the workspace page: a quiet line when loose work clusters or a goal grows a second topic.
 * 3. A goal's manager suggests a split when something said or landed in its chat belongs elsewhere.
 * Data and AI calls: ../AI-SORTING.md. */
/* Hints sit under the say line (decided 3 Dec); the other styles were removed. */
/* A split is a question in the reply line, like every other (restored 3 Dec). */
let HV = 'say'; const SPV = 'card';
function setPref(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* sandboxed */ } }
/* One small bar per design that flips its variants in place, on the same data (3 Dec). */
function vbar(k, label, opts, cur, extra) {
  return `<div class="protosw vbar" data-uc="vbar-${k}"><span class="pt">Variants</span><span class="soft">${esc(label)}</span><span class="seg">${opts.map(([v, l, r]) => `<button aria-pressed="${cur === v}" data-act="vb" data-k="${k}" data-v="${v}" data-uc="vb-${k}-${v}">${esc(l)}${r ? ' ★' : ''}</button>`).join('')}</span>${extra || ''}</div>`;
}
const urlN = () => { const n = +new URLSearchParams(location.hash.replace(/^#/, '')).get('n'); return n > 0 ? n : 0; };

/* ---------- 1. migration ---------- */
const SORT_ITEMS = [
  ['c1', 'Checkout: one-page flow', 'pr', 'storefront', 'open'], ['c2', 'Fix review findings on the one-page flow', 'task', 'storefront', 'done'], ['c3', 'Remove the legacy checkout steps', 'task', 'storefront', 'done'], ['c4', 'Idempotency key for payment retries', 'pr', 'storefront', 'merged'], ['c5', 'Address autofill on the checkout form', 'task', 'storefront', 'running'], ['c6', 'Checkout copy review', 'task', 'storefront', 'done'],
  ['s1', 'Profile the search endpoint', 'task', 'storefront', 'running'], ['s2', 'Add an index for product search', 'pr', 'orders-api', 'merged'], ['s3', 'Cache search suggestions', 'task', 'storefront', 'done'], ['s4', 'Search p95 dashboard', 'task', 'orders-api', 'done'],
  ['d1', 'Bump undici to 6.21.1', 'pr', 'storefront', 'merged'], ['d2', 'Bump vite to 6.0.3', 'pr', 'storefront', 'open'], ['d3', 'Update React Native to 0.76', 'task', 'mobile-app', 'failed'], ['d4', 'Weekly dependency updates', 'task', 'orders-api', 'done'], ['d5', 'Replace the deprecated request library', 'task', 'orders-api', 'done'],
  ['f1', 'Quarantine the checkout e2e test', 'task', 'storefront', 'done'], ['f2', 'Find why checkout.e2e times out', 'task', 'storefront', 'done'], ['f3', 'Raise the payment sandbox timeout', 'pr', 'storefront', 'open'],
  ['n1', 'Release notes for 2.15', 'task', 'docs-site', 'running'], ['n2', 'Document the new payments SDK', 'task', 'docs-site', 'done'], ['n3', 'Fix broken links in the API guide', 'task', 'docs-site', 'done'],
  ['p1', 'Rich notifications on Android', 'task', 'mobile-app', 'done'], ['p2', 'Rich notifications on iOS', 'task', 'mobile-app', 'running'], ['p3', 'Notification settings screen', 'pr', 'mobile-app', 'open'],
  ['u1', 'Investigate memory use on Mondays', 'task', 'orders-api', 'done'], ['u2', 'Profile memory in the export worker', 'task', 'orders-api', 'done'], ['u3', 'Cap the export worker heap', 'task', 'orders-api', 'waiting'],
  ['u4', 'Update the README badges', 'task', 'storefront', 'done'], ['u5', 'Try a new linter config', 'task', 'storefront', 'closed'],
];
/* More of the same work, so the sort reads in batches as it would on a real workspace (sample data). */
const SORT_MORE = {
  checkout: ['storefront', ['Address step: autofill from saved addresses', 'Payment step: show saved cards first', 'Review step: editable cart lines', 'Checkout: one-page flow on mobile', 'Remove the old shipping picker', 'Coupon field rejects lowercase codes', 'Checkout analytics events for the new flow', 'Order summary shows the wrong tax line', 'Guest checkout: keep the email after a failed payment', 'Checkout: keyboard order on the payment step', 'Apple Pay button on the review step', 'Copy for the new checkout errors', 'Checkout: retry with an idempotency key', 'Pay button sits under the footer on Safari']],
  search: ['storefront', ['Search: typo tolerance for product names', 'Facet counts are slow on large categories', 'Profile the suggestions endpoint', 'Search results skeleton while loading', 'Cache facet counts per category', 'Search: debounce the search box', 'Search index rebuild takes 40 minutes', 'Search p99 alert threshold', 'Highlight matched words in results', 'Search ranking for sold-out products']],
  deps: ['storefront', ['Bump react to 19.0.1', 'Bump typescript to 5.7.2', 'Bump eslint to 9.16.0', 'Bump zod to 3.24.0', 'Bump hono to 4.6.12', 'Bump vitest to 2.1.8', 'Bump tailwindcss to 4.0.1', 'Bump undici to 6.21.0', 'Weekly dependency updates (Nov 18)', 'Weekly dependency updates (Nov 25)', 'Weekly dependency updates (Nov 11)', 'Audit fix: cross-spawn advisory', 'Bump @types/node to 22.10.1', 'Bump prettier to 3.4.1', 'Bump playwright to 1.49.0', 'Pin esbuild to 0.24.0']],
  flaky: ['storefront', ['checkout.e2e: log the sandbox response time', 'Retry the payment sandbox once in CI', 'checkout.e2e failed on main (Nov 28)', 'checkout.e2e failed on main (Nov 30)']],
  notes: ['docs-site', ['Release notes: new checkout flow', 'Release notes: search speed', 'Screenshot the new checkout for the notes', 'Docs: payments SDK v5 migration guide', 'Docs: webhook retries', 'Changelog for 2.15']],
  push: ['mobile-app', ['Android: notification channels per type', 'Android: images in notifications', 'iOS: notification service extension', 'iOS: actions on order notifications', 'iOS: images in notifications', 'Android: notification permission prompt on 13+', 'Notification copy for order updates', 'iOS: test notifications on a real device']],
  other: ['orders-api', ['Export worker: stream rows instead of loading all', 'Investigate the Monday memory spike again', 'Remove an unused env var from the README', 'Try a faster test runner on orders-api']],
};
Object.entries(SORT_MORE).forEach(([gid, [proj, titles]]) => titles.forEach((t, i) => { const id = gid[0] + 'm' + (i + 1); const k = /^Bump |^Pin |^Audit fix|^Release notes|^Remove the old/.test(t) ? 'pr' : 'task'; SORT_ITEMS.push([id, t, k, gid === 'notes' || gid === 'push' ? proj : /mobile|iOS|Android/.test(t) ? 'mobile-app' : gid === 'other' || /orders-api/.test(t) ? 'orders-api' : proj, i % 5 === 0 ? 'running' : i % 7 === 3 ? 'open' : 'done']); }));
const SORT_GOALS = [
  ['checkout', 'Ship the checkout redesign', 'sure', ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'], 'All touch src/checkout, and the Shop manager tracked the redesign for two weeks.'],
  ['search', 'Make search faster', 'sure', ['s1', 's2', 's3', 's4'], 'Search latency in titles and in the profiling the Shop manager started.'],
  ['deps', 'Keep dependencies current', 'sure', ['d1', 'd2', 'd3', 'd4', 'd5'], 'Dependency bumps, most opened by deps-bot.'],
  ['flaky', 'Fix the flaky checkout test', 'check', ['f1', 'f2', 'f3'], 'About one flaky test. Could also sit under the checkout redesign.'],
  ['notes', 'Docs for 2.15', 'sure', ['n1', 'n2', 'n3'], 'All in docs-site, about the 2.15 release.'],
  ['push', 'Push notifications', 'check', ['p1', 'p2', 'p3'], 'Notification work in mobile-app; one pull request is only settings.'],
];
/* Finished work (3 Dec): a goal whose pull requests all merged or closed, with nothing running, waiting or failed, is
 * filed as done; a workspace whose work is all finished and quiet for months starts closed. */
SORT_ITEMS.push(['k1', 'Upgrade to payments SDK v5', 'pr', 'orders-api', 'merged'], ['k2', 'Migrate refunds to the v5 client', 'task', 'orders-api', 'done'], ['k3', 'Remove the v4 shims', 'pr', 'orders-api', 'merged'], ['k4', 'Payments SDK v5: load test', 'task', 'orders-api', 'done'],
  ['a1', 'Admin: roles screen', 'pr', 'admin-web', 'merged'], ['a2', 'Admin: audit log filter', 'pr', 'admin-web', 'merged'], ['a3', 'Admin: invite flow', 'task', 'admin-web', 'done'], ['a4', 'Admin: dark mode trial', 'task', 'admin-web', 'closed']);
SORT_GOALS.push(['sdk', 'Upgrade the payment SDK', 'sure', ['k1', 'k2', 'k3', 'k4'], 'All about payments SDK v5 in orders-api.'], ['admin', 'Polish the admin console', 'sure', ['a1', 'a2', 'a3', 'a4'], 'All in admin-web; nothing since August.']);
const SORT_STALE = { 'admin-web': { name: 'Admin console', last: 'August', why: 'No tasks since August, and everything in it finished.' } };
const FINISHED = ['done', 'merged', 'closed'];
const goalAchieved = (s, g) => g.id !== 'other' && g.ids.length > 0 && g.ids.every((id) => FINISHED.includes(s.items[id].st));
SORT_GOALS.push(['other', 'Other work', 'check', ['u1', 'u2', 'u3', 'u4', 'u5'], 'Did not fit a topic: mostly memory in the export worker, a README update and a linter trial.']);
SORT_GOALS.forEach((g) => { const mo = SORT_MORE[g[0]]; if (mo) mo[1].forEach((t, i) => g[3].push(g[0][0] + 'm' + (i + 1))); });
/* Everything lands in a goal (3 Dec); what the AI is unsure of is marked “not sure” for you to check. */
/* ---------- 1. moving an existing user to the new view: a background preparation (3 Dec) ----------
 * From Classic, “Try new view” opens a small panel: pick the agent and account, Start, then the sort's real progress.
 * It runs as a persisted background job (batches in parallel, about a minute), so the panel can close and the page
 * can reload. When it is ready, a quiet banner in Classic offers Switch: the grouping is applied as is, tasks made
 * since are placed too, and you land on your goals. Rename, merge and move live in the new view afterwards. */
const PREP_KEY = 'cezar-proto-prep';
function sortWorld(o) {
  o = o || {}; emptyWorld(); W.kind = 'sort';
  W.agents = { claude: { st: 'signed-in', ver: '2.1.4', accts: [{ n: 'Work', use: 0, def: true }, { n: 'Personal', use: 0 }] }, codex: { st: 'signed-in', ver: '0.98', accts: [{ n: 'Work', use: 0 }] }, opencode: { st: 'missing', accts: [] } };
  const items = {}; SORT_ITEMS.forEach(([id, t, k, proj, st]) => { items[id] = { id, t, k, proj, st }; });
  const goals = SORT_GOALS.map(([id, title, conf, ids, why]) => ({ id, title, ids: ids.slice(), why }));
  W.sort = { phase: 'classic', items, earlier: 34, goals, prep: { st: 'idle', agent: 'claude:Work', fail: !!o.fail, after: [] } };
  if (o.resume) { try { const p = JSON.parse(localStorage.getItem(PREP_KEY) || 'null'); if (p && p.st) Object.assign(W.sort.prep, p, { after: p.after || [] }); } catch (e) { /* sandboxed */ } }
  setView('classic'); S.csec = 'tasks';
}
function prepSave(s) { try { const p = s.prep; localStorage.setItem(PREP_KEY, JSON.stringify({ st: p.st, agent: p.agent, started: p.started, i: p.run ? p.run.i : 0, err: p.err || null })); } catch (e) { /* sandboxed */ } }
/* The sort as the engine reports it (AI-SORTING.md § 1): one event per batch read and per goal it places items in,
 * then one per merge of goals that turned out to be the same. The screen only shows these events. */
const SORT_BATCH = 25;
const SORT_SPLIT = { deps: (x) => (x.k === 'pr' ? ['deps-a', 'Dependency bumps'] : ['deps-b', 'Weekly dependency updates']), push: (x) => (/iOS/.test(x.t) ? ['push-b', 'iOS notifications'] : ['push-a', 'Android notifications']) };
function sortEvents(s) {
  /* Goals join the reading order one after another, so they emerge over the batches as they would in a real run. */
  const lists = s.goals.map((g) => g.ids.slice()); const order = []; let on = 1;
  while (lists.some((l) => l.length)) { lists.slice(0, on).forEach((l) => { if (l.length) order.push(l.shift()); }); if (order.length >= on * 9) on = Math.min(lists.length, on + 1); if (!lists.slice(0, on).some((l) => l.length)) on = Math.min(lists.length, on + 1); }
  const cand = (id) => { const g = s.goals.find((x) => x.ids.includes(id)); const sp = SORT_SPLIT[g.id]; return sp ? sp(s.items[id]) : [g.id, g.title]; };
  const ev = [];
  for (let i = 0; i < order.length; i += SORT_BATCH) {
    const batch = order.slice(i, i + SORT_BATCH); ev.push({ t: 'batch', from: i + 1, upto: i + batch.length, of: order.length });
    const by = {}; batch.forEach((id) => { const [k, title] = cand(id); (by[k] = by[k] || { k, title, ids: [] }).ids.push(id); });
    Object.values(by).forEach((x) => ev.push({ t: 'place', k: x.k, title: x.title, ids: x.ids }));
  }
  Object.keys(SORT_SPLIT).forEach((gid) => { const g = s.goals.find((x) => x.id === gid); if (g) ev.push({ t: 'merge', from: [gid + '-a', gid + '-b'], into: gid, title: g.title }); });
  s.goals.filter((g) => goalAchieved(s, g)).forEach((g) => ev.push({ t: 'achieved', title: g.title, n: g.ids.length }));
  Object.values(SORT_STALE).forEach((w) => ev.push({ t: 'closed', title: w.name, last: w.last }));
  ev.push({ t: 'done' });
  return ev;
}
function sortApplyEvent(s, e) {
  const r = s.run;
  if (e.t === 'batch') { r.read = e; return; }
  if (e.t === 'place') { r.born = r.cands[e.k] ? '' : e.k; const c = r.cands[e.k] || (r.cands[e.k] = { k: e.k, title: e.title, n: 0, at: ++r.seq }); c.n += e.ids.length; c.at = ++r.seq; r.newest = e.k; r.recent = e.ids.slice(-3).map((id) => s.items[id].t); r.rk = (r.rk || 0) + 1; return; }
  if (e.t === 'merge') { const parts = e.from.map((k) => r.cands[k]).filter(Boolean); const n = parts.reduce((a, c) => a + c.n, 0); e.from.forEach((k) => delete r.cands[k]); r.cands[e.into] = { k: e.into, title: e.title, n, at: ++r.seq, merged: true }; r.newest = e.into; r.born = e.into; r.recent = []; r.merges.push(`Merged ${word(parts.length, true)} goals into ${e.title}`); return; }
  if (e.t === 'done') { s.phase = 'proposal'; S.flags.sortProposed = true; }
}
const PREP_PAR = 4;
function prepTick(s) {
  const p = s.prep; if (W.sort !== s || p.st !== 'running') { S.sortTicking = false; return; }
  const e = p.run.ev[p.run.i++]; if (!e) { p.st = 'ready'; prepSave(s); render(); return; }
  if (p.fail && e.t === 'batch' && e.from > SORT_BATCH * 2) { p.st = 'failed'; p.fail = false; p.err = { acct: prepAcctName(p.agent), why: 'hit its usage limit; it resets at 15:00' }; S.sortTicking = false; prepSave(s); S.flags.prepFailed = true; render(); return; }
  prepApplyEvent(s, e); prepSave(s); render();
  if (p.st === 'running') setTimeout(() => prepTick(s), S.sortMs || (e.t === 'batch' ? 900 : e.t === 'merge' ? 1300 : 600));
  else S.sortTicking = false;
}
function prepApplyEvent(s, e) {
  const r = s.prep.run;
  if (e.t === 'batch') { r.read = e; return; }
  if (e.t === 'place') { r.born = r.cands[e.k] ? '' : e.k; const c = r.cands[e.k] || (r.cands[e.k] = { k: e.k, title: e.title, n: 0, at: ++r.seq }); c.n += e.ids.length; r.newest = e.k; r.recent = e.ids.slice(-3).map((id) => s.items[id].t); r.rk = (r.rk || 0) + 1; return; }
  if (e.t === 'merge') { const parts = e.from.map((k) => r.cands[k]).filter(Boolean); const n = parts.reduce((a, c) => a + c.n, 0); e.from.forEach((k) => delete r.cands[k]); r.cands[e.into] = { k: e.into, title: e.title, n, at: ++r.seq, merged: true }; r.newest = e.into; r.born = e.into; r.recent = []; r.merges.push(`Merged ${word(parts.length, true)} goals into ${e.title}`); return; }
  if (e.t === 'achieved') { r.merges.push(`Filed ${e.title} as done: all ${e.n} finished`); r.newest = ''; r.born = ''; return; }
  if (e.t === 'closed') { r.merges.push(`Closed the ${e.title} workspace: no work since ${e.last}`); r.newest = ''; r.born = ''; return; }
  if (e.t === 'done') { s.prep.st = 'ready'; s.prep.finished = Date.now(); S.flags.prepReady = true; }
}
function prepAcctName(v) { const [k, n] = (v || 'claude:Work').split(':'); const a = AGX.find((x) => x[0] === k); return `${a ? a[1] : k} · ${n}`; }
function prepStart(s, skipTo) {
  const p = s.prep; p.st = 'running'; p.err = null; p.started = Date.now();
  p.run = { ev: sortEvents(s), i: 0, read: null, cands: {}, newest: '', recent: [], merges: [], seq: 0 };
  for (let k = 0; k < (skipTo || 0); k++) prepApplyEvent(s, p.run.ev[p.run.i++]);
  S.flags.prepStarted = true; prepSave(s);
  if (!S.sortTicking) { S.sortTicking = true; setTimeout(() => prepTick(s), S.sortMs || 500); }
}
function prepElapsed(s) { const sec = Math.floor((Date.now() - s.prep.started) / 1000); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; }
function prepClock() { if (S.prepClock) return; S.prepClock = setInterval(() => { const s = W.sort; const e = document.querySelector('[data-uc="srp-time"]'); if (!s || !s.prep || s.prep.st !== 'running') { clearInterval(S.prepClock); S.prepClock = null; return; } if (e) e.textContent = prepElapsed(s); }, 1000); }
function prepAgentRow(s) {
  const opts = acctOptions();
  return `<label class="fr-using prep-using" data-uc="prep-using">${I('bot', 's14')}<select class="fr-agent" data-act-change="prep-agent" data-uc="prep-agent" aria-label="Agent and account">${opts.map(([v, l]) => `<option value="${esc(v)}" ${v === s.prep.agent ? 'selected' : ''}>${esc(l)}</option>`).join('')}<optgroup label="──────────"><option value="add">Add an account…</option><option value="manage">Manage agents…</option></optgroup></select></label>`;
}
function prepProgress(s) {
  prepClock(); const r = s.prep.run;
  const read = r.read ? `Reading ${r.read.upto} of ${r.read.of} tasks and pull requests · ${PREP_PAR} batches at once` : 'Starting: reading your tasks and pull requests';
  const pct = r.read ? Math.round((r.read.upto / r.read.of) * 100) : 2;
  const cs = Object.values(r.cands).sort((a, b) => a.at - b.at);
  const rows = cs.map((c) => `<div class="srp-g ${c.k === r.newest ? 'new' : ''} ${c.k === r.born ? 'born' : ''}" data-uc="srp-g-${c.k}"><span class="soft">${I('target', 's14')}</span><span class="grow"><b>${esc(c.title)}</b></span><span class="soft small">${c.n} ${c.n === 1 ? 'item' : 'items'}</span></div>${c.k === r.newest && r.recent.length ? `<div class="srp-recent" data-k="${r.rk}">${r.recent.map((t) => `<span>${esc(t)}</span>`).join('')}</div>` : ''}`).join('');
  const merges = r.merges.map((x, i) => `<p class="srp-m ${i === r.merges.length - 1 && r.newest === r.born ? 'born' : ''}">${I('merge', 's12')}${esc(x)}</p>`).join('');
  return `<p class="srp-read" data-uc="srp-read">${esc(read)}</p><div class="srp-bar"><i style="width:${pct}%"></i></div><div class="srp-list" data-uc="srp-list">${rows || '<p class="soft small">Goals show here as they form.</p>'}${merges}</div>`;
}
function prepModal() {
  const s = W.sort; if (!s) return ''; const p = s.prep; const n = Object.keys(s.items).length;
  let b = '', foot = '';
  if (p.st === 'idle') { b = `<p>cezar reads your ${n} tasks and pull requests and groups them into goals. It takes about a minute and runs in the background; Classic stays as it is.</p><div class="prep-line">${prepAgentRow(s)}<button class="btn btn-primary btn-sm" data-act="prep-start" data-uc="prep-start">Start</button></div>`; }
  else if (p.st === 'running') { b = prepProgress(s); foot = `<p class="prep-foot soft small"><span data-uc="srp-time">${prepElapsed(s)}</span> · on ${esc(prepAcctName(p.agent))} · You can close this and keep working; it keeps going in the background.</p>`; }
  else if (p.st === 'ready') { const gN = s.goals.filter((g) => g.ids.length).length; b = `<p class="prep-ok">${I('check-c', 's16')}<span><b>Ready.</b> ${word(n)} tasks and pull requests in ${word(gN, true)} goals.${p.after.length ? ` ${word(p.after.length)} ${p.after.length === 1 ? 'task' : 'tasks'} you made since will be placed when you switch.` : ''}</span></p><div class="acts"><button class="btn btn-primary btn-sm" data-act="prep-switch" data-uc="prep-switch-panel">Switch to the new view</button><button class="btn btn-ghost btn-sm" data-act="modal-close" data-uc="prep-later">Later</button></div><p class="soft small">You can rename, merge or move anything later, in the new view. Classic stays one click away.</p>`; }
  else { b = `<p class="prep-err" data-uc="prep-err">${I('alert', 's16')}<span><b>It stopped.</b> ${esc(p.err.acct)} ${esc(p.err.why)}. Nothing was changed.</span></p><div class="prep-line">${prepAgentRow(s)}<button class="btn btn-primary btn-sm" data-act="prep-start" data-uc="prep-retry">Try again</button></div>`; }
  return `<div class="scrim" data-act="modal-close"><div class="modal prepm" role="dialog" aria-label="Preparing your new view" data-stop="1" data-uc="prep-panel"><div class="modal-h"><h3>Preparing your new view</h3><span class="grow"></span><button class="iconbtn" data-act="modal-close" data-uc="prep-close" aria-label="Close">${I('x', 's14')}</button></div><div class="modal-b">${b}${foot}</div></div></div>`;
}
/* The quiet line at the top of Classic once there is something to say. */
function prepBanner() {
  const s = W.sort; if (!s || !s.prep || VIEW !== 'classic') return '';
  const p = s.prep;
  if (p.st === 'ready') return `<div class="cbanner prepb" data-uc="prep-banner">${I('zap', 's14')}<span class="grow"><b>Your new view is ready.</b> <span class="soft">Your work, grouped into goals.</span></span><button class="btn btn-primary btn-sm" data-act="prep-switch" data-uc="prep-switch">Switch</button></div>`;
  if (p.st === 'failed') return `<div class="cbanner prepb warn" data-uc="prep-banner-fail">${I('alert', 's14')}<span class="grow">Preparing your new view stopped: ${esc(p.err.acct)} ${esc(p.err.why)}.</span><button class="btn btn-quiet btn-sm" data-act="prep-open" data-uc="prep-banner-retry">Try again</button></div>`;
  return '';
}
function sortApply(placed) {
  const s = W.sort; s.phase = 'done';
  const m = mgr('all', { name: 'All projects', role: 'Every project on this computer', all: true, color: '#2d2443', projects: [['storefront', 'write'], ['orders-api', 'write'], ['mobile-app', 'write'], ['docs-site', 'write']], agents: { main: 'Claude Code · Opus 5.5', mainAcct: 'Work', backup: '', backupAcct: '' }, checked: now(), rules: [['Never merge without me.', 'lock']], seenAt: now() });
  const ST = { open: 'waiting', merged: 'done' };
  const mk = (gid, id) => { const x = s.items[id]; task(m, 'm' + id, { goal: gid, t: x.t, st: ST[x.st] || x.st, closedBy: x.st === 'closed' ? 'idle' : undefined, at: '11:' + String(10 + (id.charCodeAt(1) % 40)).padStart(2, '0'), proj: x.proj, summary: x.k === 'pr' ? 'A pull request from before the move.' : 'A task from before the move.' }); };
  const staleOf = (g) => { const ps = [...new Set(g.ids.map((id) => s.items[id].proj))]; return ps.length === 1 && SORT_STALE[ps[0]] ? ps[0] : null; };
  const stale = {}; let filed = 0;
  s.goals.filter((g) => g.ids.length && !staleOf(g)).forEach((g) => { const gg = goal(m, g.id, { title: g.title, purpose: g.why, kind: 'once', projects: [...new Set(g.ids.map((id) => s.items[id].proj))], state: `${g.ids.length} items carried over.`, next: '' }); say(gg, { who: 'day', text: 'Today' }); say(gg, { who: 'quiet', at: now(), text: `Made from ${g.ids.length} tasks and pull requests from before the move.` }); g.ids.forEach((id) => mk(g.id, id)); });
  s.goals.filter((g) => g.ids.length && !staleOf(g) && goalAchieved(s, g)).forEach((g) => { const gg = m.goals[g.id]; gg.done = 'before the move'; gg.autoDone = true; gg.state = `Done: all ${g.ids.length} finished before the move. Filed as done by the sort.`; filed++; });
  s.goals.filter((g) => g.ids.length && staleOf(g)).forEach((g) => { const p = staleOf(g); const w = SORT_STALE[p]; const wm = stale[p] || (stale[p] = mgr('w-' + p, { name: w.name, role: 'Works on ' + p, color: '#2a2f3a', projects: [[p, 'write']], agents: { main: 'Claude Code · Opus 5.5', mainAcct: 'Work', backup: '', backupAcct: '' }, checked: now(), rules: [], seenAt: now(), closed: { why: w.why, last: w.last } })); say(wm.ws, { who: 'day', text: 'Today' }); say(wm.ws, { who: 'quiet', at: now(), text: `Closed by the sort: ${w.why.toLowerCase()} Reopen it any time.` }); const gg = goal(wm, g.id, { title: g.title, purpose: g.why, kind: 'once', projects: [p], state: `Done: all ${g.ids.length} finished.`, next: '', done: 'before the move', autoDone: true }); say(gg, { who: 'day', text: w.last }); g.ids.forEach((id) => { const x = s.items[id]; task(wm, 'm' + id, { goal: g.id, t: x.t, st: x.st === 'merged' ? 'done' : x.st, closedBy: x.st === 'closed' ? 'idle' : undefined, at: '10:00', day: w.last, proj: p, summary: 'From before the move.' }); }); });
  W.morder = W.morder.filter((id) => id === m.id).concat(W.morder.filter((id) => id !== m.id));
  const earlier = goal(m, 'earlier', { title: 'Earlier work', purpose: 'Everything finished before the move.', kind: 'once', projects: [], state: `${s.earlier} finished tasks.`, next: '', done: 'before the move' }); say(earlier, { who: 'day', text: 'Earlier' });
  say(m.ws, { who: 'day', text: 'Today' });
  say(m.ws, { who: 'mgr', at: now(), text: `Your work is in ${word(activeGoals(m).filter((x) => x !== 'earlier').length, true)} goals${placed ? `, including ${word(placed, true)} ${placed === 1 ? 'task' : 'tasks'} you made while I was sorting` : ''}. Older work is in Earlier work. To rename or merge a goal, use the ⋯ next to its name; to move a task, open it and pick another goal.` });
  const nClosed = Object.keys(stale).length;
  if (filed || nClosed) say(m.ws, { who: 'quiet', at: now(), text: `${filed ? `Filed ${word(filed, true)} finished ${filed === 1 ? 'goal' : 'goals'} as done` : ''}${filed && nClosed ? ' and closed ' : nClosed ? 'Closed ' : ''}${nClosed ? `${word(nClosed, true)} quiet ${nClosed === 1 ? 'workspace' : 'workspaces'}` : ''}. Reopen any with one click.`, doneLink: !!filed, closedLink: nClosed > 0 });
  m.tidy = filed || nClosed ? { filed, closed: nClosed } : null;
  const og = s.goals.find((g) => g.id === 'other'); const mem = og ? og.ids.filter((id) => /^u[123]$/.test(id)) : [];
  m.hints = mem.length >= 3 ? [{ id: 'hmem', kind: 'split', title: 'Fix memory use in the export worker', ids: mem.map((id) => 'm' + id), from: 'other', text: '“Other work” has three tasks about memory in the export worker.', why: ['All three are in orders-api and mention memory or the heap.', 'The sort put them in “Other work” because no goal fit; together they look like one.'] }] : [];
  S.mgr = m.id; S.view = 'home'; S.flags.sortApplied = true;
}
/* Tasks made after the sort finished go to their best goal at switch time; nothing is left out. */
function prepPlace(s, id) {
  const words = s.items[id].t.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
  let best = null, bs = 0;
  s.goals.forEach((g) => { const hay = (g.title + ' ' + g.ids.map((x) => s.items[x].t).join(' ')).toLowerCase(); const sc = words.filter((w) => hay.includes(w)).length; if (sc > bs) { bs = sc; best = g; } });
  (best || s.goals.find((g) => g.id === 'other') || s.goals[s.goals.length - 1]).ids.push(id);
}
function prepSwitch(s) {
  s.prep.after.forEach((id) => prepPlace(s, id)); const placed = s.prep.after.length;
  sortApply(placed); s.prep.st = 'done'; try { localStorage.removeItem(PREP_KEY); } catch (e) { /* sandboxed */ }
  S.modal = null; setView('manager'); S.view = 'home'; S.flags.prepSwitched = true;
}
function prepAct(a, el) {
  const s = W.sort; if (!s || !s.prep) return false;
  switch (a) {
    case 'prep-open': S.modal = 'prep'; S.menu = null; S.ptab = 'tasks'; S.flags.prepOpened = true; return true;
    case 'prep-start': prepStart(s); return true;
    case 'prep-switch': prepSwitch(s); return true;
    default: return false;
  }
}
function prepChange(a, el) {
  const s = W.sort; if (!s || a !== 'prep-agent') return false;
  if (el.value === 'add') { openSignin(el.value === 'add' ? s.prep.agent.split(':')[0] : 'claude', { add: true }); return true; }
  if (el.value === 'manage') { act({ dataset: { act: 'gsettings', v: 'agents' } }); return true; }
  s.prep.agent = el.value; S.flags.prepAgent = el.value; return true;
}
/* Classic's task list before the switch: the user's own tasks, and any they add meanwhile. */
function prepClassicTasks(s) {
  const ids = Object.keys(s.items).reverse().slice(0, 40);
  return ids.map((id) => { const x = s.items[id]; const ts = { open: 'you', merged: 'done', running: 'running', waiting: 'running', closed: 'closed' }[x.st] || x.st; const st = TSTATES[ts] || TSTATES.done; return `<div class="crow"><span class="dot ${st[0]}" title="${st[1]}"></span><span class="grow"><b>${refText(x.t)}</b><span class="soft"> · ${esc(x.proj)}</span></span><span class="soft ctm">${st[1]}</span></div>`; }).join('');
}
function prepNewTask(s, title, proj) {
  const id = 'x' + (++W.seq); s.items[id] = { id, t: tidyTitle(title), k: 'task', proj: proj || 'storefront', st: 'running' };
  const reorder = {}; reorder[id] = s.items[id]; Object.keys(s.items).forEach((k) => { if (k !== id) reorder[k] = s.items[k]; });
  if (s.prep.st !== 'idle') s.prep.after.push(id); else s.goals.find((g) => g.id === 'other').ids.push(id);
  S.flags.prepNewTask = id;
}
/* ---------- 2. hints on the workspace page ---------- */
function seedHints(m) {
  if (m.hintsSeeded) return; m.hintsSeeded = true;
  const q = quickGoal(m); m.gorder = m.gorder.filter((x) => x !== q.id).concat(q.id);
  [['hs1', 'Boost exact matches in product search', 'done', '09:40'], ['hs2', 'Rank in-stock products first in search', 'running', '11:20'], ['hs3', 'Search: synonyms for sizes', 'done', '10:05'], ['hs4', 'Rename the order export job', 'done', '08:50']].forEach(([id, t, st, at]) => task(m, id, { goal: q.id, t, st, at, proj: 'storefront', summary: st === 'running' ? 'Working on it.' : 'Done.' }));
  [['hd1', 'Docs build fails on Node 22', 'failed', '10:40'], ['hd2', 'Pin the docs build to Node 20', 'done', '11:02'], ['hd3', 'Cache the docs build', 'running', '11:48']].forEach(([id, t, st, at]) => task(m, id, { goal: q.id, t, st, at, proj: 'docs-site', summary: st === 'running' ? 'Working on it.' : st === 'failed' ? 'The build fails before the tests.' : 'Done.' }));
  [['ci1', 'Cache node_modules in CI', 'done', '09:10'], ['ci2', 'Split the e2e suite into four shards', 'running', '11:35'], ['ci3', 'Measure CI time per job', 'done', '08:20']].forEach(([id, t, st, at]) => task(m, id, { goal: 'green', t, st, at, proj: 'storefront', summary: st === 'running' ? 'Splitting the suite.' : 'Done.' }));
  m.hints = [
    { id: 'hsearch', kind: 'loose', title: 'Improve search ranking', ids: ['hs1', 'hs2', 'hs3'], from: q.id, text: 'Three quick tasks are about search ranking.', why: ['All three change src/search/rank.ts.', 'You asked for them on three different days this week.', '“Make search faster” is about speed, not ranking, so they don’t fit there.'] },
    { id: 'hdocs', kind: 'loose', title: 'Fix the docs build', ids: ['hd1', 'hd2', 'hd3'], from: q.id, text: 'Three quick tasks are about the docs build.', why: ['All three are in docs-site and touch the build config.', 'One failed and one is still running: they will keep coming back.'] },
    { id: 'hci', kind: 'split', title: 'Make CI faster', ids: ['ci1', 'ci2', 'ci3'], from: 'green', text: '“Keep main green” has grown a second topic: CI speed.', why: ['Three of its tasks are about how long CI takes, not whether main passes.', 'They touch .github/workflows only.'] },
  ];
}
const liveHints = (m) => { const l = (m.hints || []).filter((h) => !h.state && h.ids.some((id) => m.tasks[id])); return S.hintN ? l.slice(0, S.hintN) : l; };
function hintAction(h) { return h.kind === 'split' ? `Move them to “${h.title}”` : `Make “${h.title}” a goal`; }
function hintHTML(m, where) {
  const hs = liveHints(m); if (!hs.length) return '';
  const i = Math.min(S.hintAt || 0, hs.length - 1); const h = hs[i];
  const more = hs.length > 1 ? `<button class="tbtn" data-act="hint-next" data-uc="hint-next">${i + 1} of ${hs.length}</button>` : '';
  const btns = `<button class="btn btn-quiet btn-sm" data-act="hint-do" data-id="${h.id}" data-uc="hint-do" title="${esc(hintAction(h))}">${h.kind === 'split' ? 'Split it out' : 'Make it a goal'}</button><button class="linkbtn" data-act="drawer" data-v="hint:${h.id}" data-uc="hint-why">Why?</button><button class="iconbtn" data-act="hint-dismiss" data-id="${h.id}" data-uc="hint-dismiss" aria-label="Dismiss this hint" title="Dismiss">${I('x', 's12')}</button>${more}`;
  if (where === 'say') return `<div class="sayhint" data-uc="ws-hint">${I('zap', 's12')}<span class="grow">${esc(h.text)}</span>${btns}</div>`;
  if (where === 'boxes') return `<div class="hboxes">${hs.map((x) => `<div class="hbox" data-uc="ws-hint">${I('zap', 's14')}<span class="grow">${esc(x.text)}</span><button class="btn btn-quiet btn-sm" data-act="hint-do" data-id="${x.id}" data-uc="hint-do-${x.id}">${x.kind === 'split' ? 'Split it out' : 'Make it a goal'}</button><button class="linkbtn" data-act="drawer" data-v="hint:${x.id}" data-uc="hint-why-${x.id}">Why?</button><button class="iconbtn" data-act="hint-dismiss" data-id="${x.id}" data-uc="hint-dismiss-${x.id}" aria-label="Dismiss this hint">${I('x', 's12')}</button></div>`).join('')}</div>`;
  if (where === 'chips') { const open = hs.find((x) => x.id === S.hintOpen); return `<div class="hchips" data-uc="ws-hint"><span class="soft small">${I('zap', 's12')} Hints</span>${hs.map((x) => `<button class="hchip ${open === x ? 'on' : ''}" data-act="hint-open" data-v="${x.id}" data-uc="hint-chip-${x.id}" aria-expanded="${open === x}">${esc(x.title)}</button>`).join('')}</div>${open ? `<div class="hbox open">${esc(open.text)}<span class="grow"></span><button class="btn btn-quiet btn-sm" data-act="hint-do" data-id="${open.id}" data-uc="hint-do-${open.id}">${open.kind === 'split' ? 'Split it out' : 'Make it a goal'}</button><button class="linkbtn" data-act="drawer" data-v="hint:${open.id}" data-uc="hint-why-${open.id}">Why?</button><button class="iconbtn" data-act="hint-dismiss" data-id="${open.id}" data-uc="hint-dismiss-${open.id}" aria-label="Dismiss this hint">${I('x', 's12')}</button></div>` : ''}`; }
  return `<p class="bline bhint" data-uc="ws-hint"><span class="bl-k">${I('zap', 's12')} Hint</span><span>${esc(h.text)}</span>${btns}</p>`;
}
function hintWhy(m, id) {
  const h = (m.hints || []).find((x) => x.id === id); if (!h) return '';
  return `<p class="kick">Hint · ${esc(h.kind === 'split' ? 'a goal with two topics' : 'loose work with one topic')}</p><h3>${esc(h.text)}</h3><p class="sub">${esc(hintAction(h))}: a new goal “${esc(h.title)}”, with these ${h.ids.length} tasks moved into it.</p><span class="fl">What it is based on</span><ul class="hwhy">${h.why.map((x) => `<li>${esc(x)}</li>`).join('')}</ul><span class="fl">The tasks</span>${h.ids.map((tid) => m.tasks[tid]).filter(Boolean).map((t) => `<div class="wc-row">${tdotH(t)}<span class="grow"><span class="wc-t">${esc(t.t)}</span><span class="wc-s">${esc(G(m, t.goal) ? G(m, t.goal).title : '')} · ${esc(t.at)}</span></span></div>`).join('')}<div class="acts gap"><button class="btn btn-primary btn-sm" data-act="hint-do" data-id="${h.id}" data-uc="hint-do-dr">${esc(hintAction(h))}</button><button class="btn btn-ghost btn-sm" data-act="hint-dismiss" data-id="${h.id}" data-uc="hint-dismiss-dr">Dismiss</button></div><p class="soft small">Checked when tasks land, at most once an hour; a dismissed hint does not come back for the same tasks.</p>`;
}
function hintAct(a, el, m) {
  const h = (m.hints || []).find((x) => x.id === el.dataset.id);
  if (a === 'hint-open') { S.hintOpen = S.hintOpen === el.dataset.v ? null : el.dataset.v; return true; }
  if (a === 'hint-next') { S.hintAt = ((S.hintAt || 0) + 1) % Math.max(1, liveHints(m).length); return true; }
  if (a === 'hint-dismiss') { if (h) h.state = 'dismissed'; S.drawer = []; S.hintAt = 0; S.flags.hintDismissed = true; return true; }
  if (a === 'hint-do') {
    if (!h) return true;
    const g = newGoal(m, h.title, { kind: 'once', purpose: h.kind === 'split' ? `Split out of “${m.goals[h.from].title}”.` : 'Made from loose tasks with one topic.', state: `${h.ids.length} tasks moved here.`, next: '', steps: null, projects: ['storefront'] });
    h.ids.forEach((tid) => { if (m.tasks[tid]) m.tasks[tid].goal = g.id; });
    say(g, { who: 'quiet', at: now(), text: `Moved ${word(h.ids.length, true)} tasks here from “${G(m, h.from).title}”, from a hint.` });
    if (m.goals[h.from]) post(m, h.from, { who: 'quiet', text: `${word(h.ids.length)} tasks moved to a new goal, “${h.title}”.` });
    h.state = 'done'; S.drawer = []; S.hintAt = 0; S.flags.hintDone = true; toast(`Made “${h.title}” a goal with ${word(h.ids.length, true)} tasks.`); return true;
  }
  return false;
}

/* ---------- 3. the goal manager suggests a split ---------- */
function splitCheck(m, gid, text, tid) {
  const low = text.toLowerCase(); const g = m.goals[gid];
  const other = activeGoals(m).filter((x) => x !== gid).map((x) => m.goals[x]).find((x) => x.keys && x.keys.test(low));
  const mine = g.keys && g.keys.test(low);
  const sep = /^(also|separately|and also|btw|another thing|unrelated)\b/i.test(text);
  if (!(other && !mine) && !sep) return false;
  const title = tidyTitle(text.replace(/^(also|separately|and also|btw|another thing|unrelated)[,:]?\s*/i, ''));
  const opts = ['Make it its own goal', ...(other ? [`Move to “${other.title}”`] : []), 'Keep it here'];
  const why = other ? `It reads like “${other.title}”, not ${lc(g.title)}.` : `It looks like separate work from ${lc(g.title)}.`;
  later(800, () => {
    post(m, gid, { who: 'mgr', text: other ? `That sounds like part of “${other.title}”, not this goal.` : 'That sounds like its own piece of work.' });
    ask(m, gid, { id: 'sp' + (++W.seq), kind: 'split', q: tid ? `Move “${m.tasks[tid].t}” out of this goal?` : 'Where should this go?', why, opts, h: 'split', text, title, target: other ? other.id : '', task: tid || '', noDelegate: true });
  });
  return true;
}
H.split = (m, d, label) => {
  const gid = d.goal; S.flags.splitAnswered = label;
  const moveTask = (to) => { const t = d.task && m.tasks[d.task]; if (t) { t.goal = to; post(m, to, { who: 'task', task: t.id, text: `Moved here from “${m.goals[gid].title}”.` }); } };
  if (/^Make it/.test(label)) {
    const g = newGoal(m, d.title, { kind: 'once', purpose: `Split out of “${m.goals[gid].title}”.`, state: 'Planning the first step.', next: 'A plan', projects: m.goals[gid].projects.slice() });
    if (d.task) moveTask(g.id); else { post(m, g.id, { who: 'you', text: d.text }); later(900, () => post(m, g.id, { who: 'mgr', text: 'Started this as its own goal. I will plan it here and ask you when I need to.' })); }
    later(500, () => post(m, gid, { who: 'quiet', text: `Made it its own goal: “${g.title}”.`, link: g.id }));
  } else if (/^Move to/.test(label)) {
    if (d.task) moveTask(d.target); else { post(m, d.target, { who: 'you', text: d.text }); reply(m, d.target, d.text); }
    later(500, () => post(m, gid, { who: 'quiet', text: `Moved it to “${m.goals[d.target].title}”.`, link: d.target }));
  } else { later(600, () => post(m, gid, { who: 'mgr', text: 'Keeping it here. I will treat it as part of this goal.' })); if (!d.task) reply(m, gid, d.text); }
};
/* A task that landed in the wrong goal (scenario seed). */
function seedSplitTask(m) {
  if (m.tasks.mislanded) return;
  task(m, 'mislanded', { goal: 'reviews', t: 'Speed up the search filters', st: 'done', at: now(), proj: 'storefront', summary: 'Filters now answer in 120 ms instead of 400.' });
  post(m, 'reviews', { who: 'task', task: 'mislanded', text: 'Filters now answer in 120 ms instead of 400.' });
  later(700, () => {
    post(m, 'reviews', { who: 'mgr', text: 'This task is about search speed, not reviews. It landed here because it was started from this chat.' });
    ask(m, 'reviews', { id: 'spt', kind: 'split', q: 'Move “Speed up the search filters” out of this goal?', why: 'It reads like “Make search faster”.', opts: ['Make it its own goal', 'Move to “Make search faster”', 'Keep it here'], h: 'split', title: 'Speed up the search filters', target: 'search', task: 'mislanded', noDelegate: true });
  });
}

function hintsVbar() { return ''; }
function vbAct(el, m) {
  const k = el.dataset.k, v = el.dataset.v;
  if (k === 'wc') { setWcv(v); return true; }
  return false;
}

/* ---------- editing goals in the new view (3 Dec): rename, merge, move, one step away ---------- */
function taskMoveSel(m, t) {
  const others = activeGoals(m).filter((x) => x !== t.goal && x !== '__ws'); if (!others.length) return '';
  return `<select class="sel tv-move" data-act-change="gedit-move" data-id="${t.id}" data-uc="task-move" aria-label="Move to another goal"><option value="">Move to…</option>${others.map((x) => `<option value="${x}">${esc(m.goals[x].title)}</option>`).join('')}</select>`;
}
function geditModal() {
  const m = M(); const e = S.gedit || {}; const g = m && m.goals[e.id]; if (!g) return '';
  const body = S.modal === 'gren'
    ? `<label class="fl" for="gedit-name">Name</label><input class="inp" id="gedit-name" value="${esc(e.name != null ? e.name : g.title)}" data-bind="gedit-name" data-enter="gedit-save" data-uc="gedit-name" autocomplete="off"><div class="acts"><button class="btn btn-primary btn-sm" data-act="gedit-save" data-uc="gedit-save">Save</button><button class="btn btn-ghost btn-sm" data-act="modal-close" data-uc="gedit-cancel">Cancel</button></div>`
    : (() => { const to = m.goals[e.to]; const n = goalTasks(m, g.id).length; return `<p>Its ${word(n, true)} ${n === 1 ? 'task moves' : 'tasks move'} to “${esc(to.title)}”, with its routines. Its chat stays readable under Done.</p><div class="acts"><button class="btn btn-primary btn-sm" data-act="gedit-merge-ok" data-uc="gedit-merge-ok">Merge</button><button class="btn btn-ghost btn-sm" data-act="modal-close" data-uc="gedit-cancel">Cancel</button></div>`; })();
  const title = S.modal === 'gren' ? 'Rename goal' : `Merge “${cut(g.title, 40)}” into another goal?`;
  return `<div class="scrim" data-act="modal-close"><div class="modal gedm" role="dialog" aria-label="${esc(title)}" data-stop="1"><div class="modal-h"><h3>${esc(title)}</h3><span class="grow"></span><button class="iconbtn" data-act="modal-close" aria-label="Close">${I('x', 's14')}</button></div><div class="modal-b">${body}</div></div></div>`;
}
function geditAct(a, el) {
  const m = M(); if (!m) return false; const id = el.dataset.id;
  if (a === 'gedit-rename') { S.gedit = { id, name: null }; S.modal = 'gren'; S.menu = null; setTimeout(() => { const i = $('#gedit-name'); if (i) { i.focus(); i.select(); } }, 30); return true; }
  if (a === 'gedit-save') { const g = m.goals[S.gedit.id]; const t = (S.gedit.name != null ? S.gedit.name : g.title).trim(); if (t) { g.title = t; post(m, g.id, { who: 'quiet', text: `Renamed to “${t}”.` }); S.flags.goalRenamed = true; } S.modal = null; return true; }
  if (a === 'gedit-merge-ok') {
    const g = m.goals[S.gedit.id], to = m.goals[S.gedit.to]; if (!g || !to) return true;
    const ts = goalTasks(m, g.id); ts.forEach((t) => { t.goal = to.id; });
    goalRecs(m, g.id).forEach((r) => { r.goal = to.id; });
    openDecs(m, g.id).forEach((d) => { d.goal = to.id; });
    g.done = `Today ${now()}`; g.state = `Merged into “${to.title}”.`; g.next = '';
    post(m, g.id, { who: 'quiet', text: `Merged into “${to.title}”.`, link: to.id });
    post(m, to.id, { who: 'quiet', text: `“${g.title}” merged in: ${word(ts.length, true)} ${ts.length === 1 ? 'task' : 'tasks'} moved here.` });
    S.modal = null; go('goal', null, to.id); S.flags.goalMerged = true; return true;
  }
  return false;
}
function geditChange(a, el) {
  const m = M(); if (!m || !el.value) return false;
  if (a === 'gedit-merge') { S.gedit = { id: el.dataset.id, to: el.value }; S.modal = 'gmerge'; S.menu = null; return true; }
  if (a === 'gedit-move') {
    const t = m.tasks[el.dataset.id]; if (!t) return true; const from = t.goal; t.goal = el.value;
    post(m, from, { who: 'quiet', text: `Moved “${t.t}” to “${m.goals[el.value].title}”.`, link: el.value });
    post(m, el.value, { who: 'task', task: t.id, text: `Moved here from “${G(m, from).title}”.` });
    go('goal', null, el.value); S.tab = t.id; S.flags.taskMoved = true; toast(`Moved to “${m.goals[el.value].title}”.`); return true;
  }
  return false;
}

/* ---------- What's left before a goal is complete (3 Dec) ----------
 * Derived from the goal's pull requests and tasks, plus pieces the goal implies that no task covers yet (from its
 * outcome; seeded per goal here), plus your own items. Opens from “Mark goal as done”; never an always-on section. */
function leftItems(m, g) {
  const ts = goalTasks(m, g.id); const out = []; const tick = g.leftTicked || {}; const gone = g.leftDismissed || {};
  prGroups(m, ts).forEach((x) => {
    if (x.kind !== 'pr') return;
    const unfixed = x.tasks.some((t) => isReview(t) && t.st === 'done' && (t.findings || []).length) && !x.tasks.some((t) => /^fix review/i.test(t.t) && t.st === 'done') && !x.tasks.some((t) => /^re-?review/i.test(t.t) && t.st === 'done');
    if (unfixed) out.push({ id: 'fix-' + x.p.n, t: `Fix the review findings on #${x.p.n}`, done: false, go: x.main.id });
    out.push({ id: 'pr-' + x.p.n, t: x.p.st === 'merged' ? `#${x.p.n} merged` : `Merge #${x.p.n}: ${x.p.t}`, done: x.p.st === 'merged', go: x.main.id, sub: x.p.st === 'merged' ? '' : prStateLabel(m, x) });
  });
  ts.filter((t) => !t.pr && !isReview(t)).forEach((t) => {
    if (t.st === 'failed') out.push({ id: 't-' + t.id, t: `Failed: ${t.t}`, done: false, go: t.id, sub: 'Retry it or drop it' });
    else if (LIVE.includes(t.st)) out.push({ id: 't-' + t.id, t: t.t, done: false, go: t.id, sub: 'Running' });
  });
  (g.gaps || []).forEach((p) => { const cov = ts.find((t) => t.gap === p.id); out.push(cov ? { id: p.id, t: p.t, done: !LIVE.includes(cov.st) && cov.st !== 'failed', go: cov.id, sub: LIVE.includes(cov.st) ? 'Task running' : '' } : { id: p.id, t: p.t, done: false, gap: true, sub: 'No task covers this yet' }); });
  (g.leftMine || []).forEach((x) => out.push({ id: x.id, t: x.t, done: !!x.done, mine: true }));
  return out.filter((x) => !gone[x.id]).map((x) => (tick[x.id] ? Object.assign({}, x, { done: true, ticked: true }) : x));
}
/* A recurring goal names what still needs you, from its open cards: the same rows For you and the sidebar count (item-226b11).
 * Answered, skipped or replaced cards and reviews posted, approved, merged or closed are not here. */
function needsYouLine(m, g) {
  const ds = openDecs(m, g.id);
  const label = (d) => `${d.kind === 'review' || /^post\b/i.test(d.q || '') ? 'post' : d.kind === 'merge' ? 'merge' : 'answer'}${d.pr ? ` #${d.pr}` : `: ${cut(lc(d.q || ''), 28)}`}`;
  if (!ds.length) return `<span class="needsyou ok" data-uc="needs-you-none">Nothing needs you</span>`;
  return `<span class="needsyou" data-uc="needs-you"><b>${word(ds.length)} ${ds.length === 1 ? 'thing needs' : 'things need'} you:</b> ${ds.map((d) => `<button class="linkbtn" data-act="open-dec" data-id="${d.id}" data-uc="needs-you-${d.id}">${esc(label(d))}</button>`).join(', ')}</span>`;
}
function leftButtons(m, g) {
  if (g.kind === 'ongoing') return `${needsYouLine(m, g)}<button class="btn btn-ghost btn-sm" data-act="goal-close" data-uc="goal-done">${I('check', 's14')}Mark goal as done</button>`;
  const items = leftItems(m, g); const n = items.filter((x) => !x.done).length;
  return `<span class="anchor leftgrp"><button class="btn ${n ? 'btn-ghost' : 'btn-primary'} btn-sm" data-act="goal-close" data-uc="goal-done">${I('check', 's14')}Mark goal as done</button><button class="btn btn-ghost btn-sm leftbtn" data-act="left-open" data-uc="left-open" aria-expanded="${S.menu === 'left'}" title="What’s left before this goal is complete">${n ? `${n} left` : 'Nothing left'}${I('down', 's12')}</button>${S.menu === 'left' ? leftPop(m, g, items) : ''}</span>`;
}
function leftPop(m, g, items) {
  const open = items.filter((x) => !x.done), done = items.filter((x) => x.done);
  const row = (x) => `<div class="lf-i ${x.done ? 'done' : ''}" data-uc="left-${x.id}"><button class="lf-cb" role="checkbox" aria-checked="${x.done}" data-act="left-tick" data-v="${x.id}" data-uc="left-tick-${x.id}" aria-label="${x.done ? 'Mark as not done' : 'Tick off'}">${x.done ? I('check', 's12') : ''}</button><span class="grow">${x.go ? `<button class="linkbtn lf-t" data-act="left-go" data-v="${x.go}" data-uc="left-go-${x.id}">${refText(x.t)}</button>` : `<span class="lf-t">${refText(x.t)}</span>`}${x.sub ? `<span class="lf-s">${esc(x.sub)}</span>` : ''}</span>${x.gap && !x.done ? `<button class="btn btn-quiet btn-sm" data-act="left-start" data-v="${x.id}" data-uc="left-start-${x.id}">Start task</button>` : ''}<button class="iconbtn lf-x" data-act="left-dismiss" data-v="${x.id}" data-uc="left-dismiss-${x.id}" aria-label="Dismiss" title="Not needed">${I('x', 's12')}</button></div>`;
  const head = open.length ? `<p class="lf-h"><b>${word(open.length)} ${open.length === 1 ? 'thing' : 'things'} left</b> before “${esc(cut(g.title, 40))}” is complete.</p>` : `<p class="lf-h ok">${I('check-c', 's14')}<b>Nothing left.</b> Everything this goal needs is done.</p><button class="btn btn-primary btn-sm lf-done" data-act="goal-close" data-uc="left-mark-done">Mark goal as done</button>`;
  const add = `<div class="lf-add"><input class="inp" id="left-new" placeholder="Add your own item" value="${esc(S.leftNew || '')}" data-bind="left-new" data-enter="left-add" data-uc="left-new" autocomplete="off"><button class="tbtn" data-act="left-add" data-uc="left-add">Add</button></div>`;
  const note = open.length ? `<p class="soft small lf-note">You can still mark it done; these stay listed in the goal. <button class="linkbtn" data-act="goal-close" data-uc="left-done-anyway">Mark done anyway</button></p>` : '';
  return `<div class="pop wide leftpop" role="dialog" aria-label="What’s left" data-uc="left-pop">${head}${open.map(row).join('')}${done.length ? `<div class="lf-sep">Done</div>${done.map(row).join('')}` : ''}${add}${note}</div>`;
}
function leftAct(a, el, m) {
  const g = m && m.goals[S.goal]; if (!g) return false; const v = el.dataset.v;
  switch (a) {
    case 'left-open': S.menu = S.menu === 'left' ? null : 'left'; S.flags.leftOpened = true; return true;
    case 'left-tick': { g.leftTicked = g.leftTicked || {}; const mine = (g.leftMine || []).find((x) => x.id === v); if (mine) mine.done = !mine.done; else g.leftTicked[v] = !g.leftTicked[v]; S.menu = 'left'; S.flags.leftTicked = true; return true; }
    case 'left-dismiss': g.leftDismissed = g.leftDismissed || {}; g.leftDismissed[v] = true; S.menu = 'left'; S.flags.leftDismissed = true; return true;
    case 'left-go': S.menu = null; if (m.tasks[v]) { S.tab = v; S.sub = ''; } return true;
    case 'left-start': { const p = (g.gaps || []).find((x) => x.id === v); if (!p) return true; const tid = 'lt' + (++W.seq); task(m, tid, { goal: g.id, gap: p.id, t: p.t, st: 'running', at: now(), proj: (g.projects || ['storefront'])[0], summary: 'Started from What’s left.', log: ['started from What’s left'] }); post(m, g.id, { who: 'task', task: tid, text: 'Started from What’s left.' }); later(6000, () => { const t = m.tasks[tid]; if (t && t.st === 'running') { t.st = 'done'; t.at = now(); t.summary = 'Done.'; post(m, g.id, { who: 'task', task: tid, text: 'Done.' }); } }); S.menu = 'left'; S.flags.leftStarted = tid; return true; }
    case 'left-add': { const t = (S.leftNew || '').trim(); if (!t) return true; g.leftMine = g.leftMine || []; g.leftMine.push({ id: 'mine' + (++W.seq), t: tidyTitle(t), done: false }); S.leftNew = ''; S.menu = 'left'; S.flags.leftAdded = true; return true; }
    default: return false;
  }
}

/* ---------- reorganising workspaces (3 Dec): move a goal, merge a workspace, both undoable ---------- */
const GOAL_PARTS = ['tasks', 'recs', 'decs', 'prs', 'commits', 'assets'];
function moveGoal(from, to, gid, wantId) {
  const g = from.goals[gid]; if (!g) return null;
  const nid = wantId && !to.goals[wantId] ? wantId : to.goals[gid] ? gid + '-' + from.id : gid;
  delete from.goals[gid]; from.gorder = from.gorder.filter((x) => x !== gid);
  g.id = nid; g.mgr = to.id; to.goals[nid] = g; to.gorder.unshift(nid);
  GOAL_PARTS.forEach((k) => { Object.keys(from[k] || {}).forEach((id) => { const x = from[k][id]; if (x && x.goal === gid) { delete from[k][id]; x.goal = nid; (to[k] = to[k] || {})[id] = x; } }); });
  if (from.quickGoal === gid) delete from.quickGoal;
  return nid;
}
const missingProjects = (g, to) => (to.all ? [] : (g.projects || []).filter((p) => !to.projects.some((x) => x[0] === p)));
function undoBar() { const u = S.undo; if (!u || Date.now() > u.until) return ''; return `<div class="toast info undo" role="status" data-uc="undo-bar"><span class="tb">${esc(u.text)}</span><button class="linkbtn" data-act="undo" data-uc="undo">Undo</button></div>`; }
function setUndo(text, fn) { S.undo = { text, fn, until: Date.now() + 10000 }; const u = S.undo; later(10200, () => { if (S.undo === u) S.undo = null; }); }
function doMoveGoal(from, to, gid) {
  const add = missingProjects(from.goals[gid], to); const title = from.goals[gid].title;
  add.forEach((p) => to.projects.push([p, to.readOnly ? 'read' : 'write']));
  const nid = moveGoal(from, to, gid);
  post(to, nid, { who: 'quiet', text: `Moved here from ${from.name}.` });
  say(from.ws, { who: 'quiet', at: now(), text: `Moved “${title}” to ${to.name}.` });
  if (S.mgr === from.id && S.goal === gid) { S.mgr = to.id; S.goal = nid; }
  S.flags.goalMovedWs = to.id;
  setUndo(`Moved “${cut(title, 40)}” to ${to.name}${add.length ? `, and added ${add.join(', ')} there` : ''}.`, () => {
    moveGoal(to, from, nid, gid); to.projects = to.projects.filter((x) => !add.includes(x[0]));
    if (S.mgr === to.id && S.goal === nid) { S.mgr = from.id; S.goal = gid; } S.flags.undone = true;
  });
}
function doMergeWs(src, dst) {
  const at = W.morder.indexOf(src.id); const gids = src.gorder.slice(); const moved = [];
  gids.forEach((gid) => { const nid = moveGoal(src, dst, gid); if (nid) moved.push([gid, nid]); });
  const loose = Object.keys(src.recs || {}); loose.forEach((id) => { dst.recs[id] = src.recs[id]; delete src.recs[id]; });
  const addP = src.projects.filter((x) => !dst.projects.some((y) => y[0] === x[0])).map((x) => x[0]);
  addP.forEach((p) => dst.projects.push([p, dst.readOnly ? 'read' : 'write']));
  const addR = (src.rules || []).filter((r) => !dst.rules.some((x) => x[0] === r[0]));
  dst.rules.splice(Math.max(0, dst.rules.length - 1), 0, ...addR);
  const addM = (src.memory || []).filter((x) => !(dst.memory || []).includes(x)); dst.memory = (dst.memory || []).concat(addM);
  const chatN = src.ws.chat.length ? src.ws.chat.length + 1 : 0;
  if (chatN) dst.ws.chat.push({ id: 'c' + (++W.seq), who: 'day', text: `From ${src.name}` }, ...src.ws.chat);
  const act = moved.filter(([, n]) => !dst.goals[n].done).length;
  say(dst.ws, { who: 'quiet', at: now(), text: `Merged ${src.name} in: ${word(moved.length, true)} ${moved.length === 1 ? 'goal' : 'goals'} (${act} active)${loose.length ? `, ${word(loose.length, true)} routines` : ''}${addP.length ? `, projects ${addP.join(', ')}` : ''}. ${dst.name}’s own settings stay as they were.` });
  W.morder = W.morder.filter((id) => id !== src.id); delete W.mgrs[src.id];
  S.mgr = dst.id; S.view = 'home'; S.drawer = []; S.flags.wsMerged = dst.id;
  setUndo(`Merged ${src.name} into ${dst.name}.`, () => {
    W.mgrs[src.id] = src; W.morder.splice(Math.min(at, W.morder.length), 0, src.id);
    moved.slice().reverse().forEach(([gid, nid]) => moveGoal(dst, src, nid, gid)); src.gorder = gids.filter((x) => src.goals[x]);
    loose.forEach((id) => { src.recs[id] = dst.recs[id]; delete dst.recs[id]; });
    dst.projects = dst.projects.filter((x) => !addP.includes(x[0])); dst.rules = dst.rules.filter((r) => !addR.includes(r)); dst.memory = dst.memory.filter((x) => !addM.includes(x));
    dst.ws.chat = dst.ws.chat.filter((c) => !src.ws.chat.includes(c) && !(c.who === 'day' && c.text === `From ${src.name}`)); dst.ws.chat.pop();
    S.mgr = src.id; S.view = 'home'; S.flags.undone = true;
  });
}
function wsMenu(m) {
  return `<div class="pop wsmenu" role="menu" data-uc="ws-menu-pop"><div class="ph">${esc(m.name)}</div><button data-act="ws-merge-open" data-v="${m.id}" data-uc="ws-merge-open">${I('merge', 's14')}<span class="grow">Merge into another workspace…</span></button><button data-act="ws-menu-settings" data-v="${m.id}" data-uc="ws-menu-settings">${I('set', 's14')}<span class="grow">Workspace settings</span></button></div>`;
}
const wsMenuBtn = (m, uc) => `<span class="anchor"><button class="iconbtn" data-act="ws-menu" data-v="${m.id}" data-uc="${uc}" aria-label="More for ${esc(m.name)}" title="More for this workspace">${I('more')}</button>${S.menu === 'wsm:' + m.id ? wsMenu(m) : ''}</span>`;
function reorgModal() {
  if (S.modal === 'wsmerge') {
    const src = W.mgrs[S.wsm.src]; if (!src) return ''; const dst = W.mgrs[S.wsm.to];
    const targets = W.morder.filter((id) => id !== src.id);
    const all = src.gorder.filter((x) => src.goals[x]); const act = all.filter((x) => !src.goals[x].done).length; const rts = Object.keys(src.recs || {}).length;
    const line = dst ? `<p class="rg-line" data-uc="ws-merge-line">Its ${word(all.length, true)} ${all.length === 1 ? 'goal' : 'goals'}${act && all.length - act ? ` (${act} active, ${all.length - act} done)` : !act && all.length ? ' (all done)' : ''}${rts ? `, ${word(rts, true)} ${rts === 1 ? 'routine' : 'routines'}` : ''}, chat, rules and projects move to ${esc(dst.name)}, and ${esc(src.name)} goes away; ${esc(dst.name)}’s agent and accounts stay as they are.</p>` : '<p class="soft">Pick where it goes.</p>';
    return `<div class="scrim" data-act="modal-close"><div class="modal rgm" role="dialog" aria-label="Merge ${esc(src.name)}" data-stop="1"><div class="modal-h"><h3>Merge ${esc(src.name)} into</h3><span class="grow"></span><button class="iconbtn" data-act="modal-close" aria-label="Close">${I('x', 's14')}</button></div><div class="modal-b"><select class="sel wide" data-act-change="ws-merge-to" data-uc="ws-merge-to" aria-label="Target workspace"><option value="">Another workspace…</option>${targets.map((id) => `<option value="${id}" ${S.wsm.to === id ? 'selected' : ''}>${esc(W.mgrs[id].name)}${W.mgrs[id].closed ? ' (closed)' : ''}</option>`).join('')}</select>${line}<div class="acts"><button class="btn btn-primary btn-sm" data-act="ws-merge-ok" data-uc="ws-merge-ok" ${dst ? '' : 'disabled'}>Merge</button><button class="btn btn-ghost btn-sm" data-act="modal-close" data-uc="ws-merge-cancel">Cancel</button></div></div></div></div>`;
  }
  if (S.modal === 'gmove') {
    const from = W.mgrs[S.gmv.from], to = W.mgrs[S.gmv.to]; const g = from && from.goals[S.gmv.gid]; if (!g || !to) return '';
    const add = missingProjects(g, to);
    return `<div class="scrim" data-act="modal-close"><div class="modal rgm" role="dialog" aria-label="Move to ${esc(to.name)}" data-stop="1"><div class="modal-h"><h3>Move to ${esc(to.name)}?</h3><span class="grow"></span><button class="iconbtn" data-act="modal-close" aria-label="Close">${I('x', 's14')}</button></div><div class="modal-b"><p class="rg-line" data-uc="goal-move-line">${esc(add.join(' and '))} ${add.length === 1 ? 'isn’t' : 'aren’t'} in ${esc(to.name)} yet; moving “${esc(cut(g.title, 50))}” adds ${add.length === 1 ? 'it' : 'them'} there, so its tasks keep working.</p><div class="acts"><button class="btn btn-primary btn-sm" data-act="goal-move-ok" data-uc="goal-move-ok">Move and add ${esc(add.join(', '))}</button><button class="btn btn-ghost btn-sm" data-act="modal-close" data-uc="goal-move-cancel">Cancel</button></div></div></div></div>`;
  }
  return '';
}
function reorgAct(a, el) {
  const v = el.dataset.v;
  switch (a) {
    case 'ws-menu': S.menu = S.menu === 'wsm:' + v ? null : 'wsm:' + v; return true;
    case 'ws-menu-settings': S.menu = null; S.mgr = v; go('settings', v); return true;
    case 'ws-merge-open': S.menu = null; S.hold = null; S.wsm = { src: v, to: '' }; S.modal = 'wsmerge'; S.flags.wsMergeOpened = true; return true;
    case 'ws-merge-ok': { const src = W.mgrs[S.wsm.src], dst = W.mgrs[S.wsm.to]; if (src && dst) { S.modal = null; doMergeWs(src, dst); } return true; }
    case 'goal-move-ok': { const from = W.mgrs[S.gmv.from], to = W.mgrs[S.gmv.to]; S.modal = null; if (from && to) doMoveGoal(from, to, S.gmv.gid); return true; }
    case 'undo': if (S.undo) { const u = S.undo; S.undo = null; u.fn(); toast('Undone.'); } return true;
    default: return false;
  }
}
function reorgChange(a, el) {
  if (a === 'ws-merge-to') { S.wsm.to = el.value; return true; }
  if (a === 'goal-move-ws') { const m = M(); const to = W.mgrs[el.value]; if (!m || !to) return true; const gid = el.dataset.id; S.menu = null; if (missingProjects(m.goals[gid], to).length) { S.gmv = { from: m.id, to: to.id, gid }; S.modal = 'gmove'; } else doMoveGoal(m, to, gid); return true; }
  return false;
}

/* ---------- the phone connection link (3 Dec): Classic's ConnectPhoneLink, same states, in the new view's footer ----------
 * Not paired: a quiet phone icon that opens pairing (QR). Paired: a dot for its state and, on click, the status. */
const PAIR = () => W.pair || (W.pair = { paired: true, name: 'Pixel 8', st: 'connected', seen: 'now' });
function phoneLink(more) {
  const p = PAIR(); const label = p.paired ? `Phone: ${p.name}, ${p.st === 'connected' ? 'connected' : 'not reachable'}` : 'Connect a phone';
  if (more) return `<button class="pmore" data-act="pair-link" data-uc="more-phone">${I('phone', 's18')}<span class="grow">${p.paired ? 'Your phone' : 'Connect a phone'}</span><span class="soft small">${p.paired ? `${esc(p.name)} · ${p.st === 'connected' ? 'connected' : 'not reachable'}` : 'Not paired'}</span>${I('chev', 's14 soft')}</button>`;
  return `<span class="anchor"><button class="iconbtn phlink ${p.paired ? (p.st === 'connected' ? 'ok' : 'warn') : 'off'}" data-act="pair-link" data-uc="phone" aria-label="${esc(label)}" title="${esc(label)}" aria-expanded="${S.menu === 'phonepop'}">${I('phone')}${p.paired ? '<i class="phdot" aria-hidden="true"></i>' : ''}</button>${S.menu === 'phonepop' ? phonePop() : ''}</span>`;
}
function phonePop() {
  const p = PAIR();
  return `<div class="pop phpop" role="dialog" aria-label="Your phone" data-uc="phone-pop"><p class="pt">${I('phone', 's14')} ${esc(p.name)}</p><p class="soft small">${p.st === 'connected' ? `Connected · seen ${esc(p.seen)} · notifications on` : 'Not reachable right now. It reconnects when the app opens.'}</p><div class="acts"><button class="btn btn-quiet btn-sm" data-act="gsettings" data-v="phone" data-uc="phone-settings">Phone settings</button><button class="tbtn" data-act="pair-open" data-uc="phone-pair-another">Pair another</button></div></div>`;
}
function pairModal() {
  const cells = Array.from({ length: 21 * 21 }, (_, i) => { const x = i % 21, y = (i / 21) | 0; const fin = (a, b) => x >= a && x < a + 7 && y >= b && y < b + 7 && (x === a || x === a + 6 || y === b || y === b + 6 || (x >= a + 2 && x <= a + 4 && y >= b + 2 && y <= b + 4)); const f = fin(0, 0) || fin(14, 0) || fin(0, 14); const inF = (x < 8 && y < 8) || (x > 12 && y < 8) || (x < 8 && y > 12); return f || (!inF && ((x * 7 + y * 13 + x * y) % 5 < 2)) ? `<rect x="${x}" y="${y}" width="1" height="1"/>` : ''; }).join('');
  return `<div class="scrim" data-act="modal-close"><div class="modal pairm" role="dialog" aria-label="Connect a phone" data-stop="1" data-uc="pair-modal"><div class="modal-h"><h3>Connect a phone</h3><span class="grow"></span><button class="iconbtn" data-act="modal-close" aria-label="Close">${I('x', 's14')}</button></div><div class="modal-b"><div class="pairqr"><svg viewBox="-1 -1 23 23" width="168" height="168" aria-label="Pairing code"><rect x="-1" y="-1" width="23" height="23" fill="#fff"/><g fill="#111">${cells}</g></svg></div><p>Open the cezar app on your phone and scan this code.</p><p class="soft small">Waiting for your phone… The code changes every few minutes.</p><div class="acts"><button class="tbtn" data-act="pair-sim" data-uc="pair-sim">(Prototype) The phone scanned it</button></div></div></div></div>`;
}
function pairAct(a) {
  const p = PAIR();
  switch (a) {
    case 'pair-link': if (p.paired) { S.menu = S.menu === 'phonepop' ? null : 'phonepop'; if (isPhone()) { S.menu = null; act({ dataset: { act: 'gsettings', v: 'phone' } }); } } else { S.menu = null; S.modal = 'pair'; } S.flags.phoneLink = p.paired ? 'status' : 'pair'; return true;
    case 'pair-open': S.menu = null; S.modal = 'pair'; return true;
    case 'pair-sim': p.paired = true; p.st = 'connected'; p.seen = 'now'; S.modal = null; S.flags.phonePaired = true; toast(`Paired: ${p.name}.`); return true;
    case 'pair-forget': p.paired = false; toast('Unpaired. Pair again any time.'); return true;
    default: return false;
  }
}
