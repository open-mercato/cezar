/* ============================== For you (10 Dec) ============================== */
/* One place across workspaces with three short sections: Decide (only what just you can answer), Try it (work to check
 * in the preview) and Since you looked (a read-only digest). The badge counts Decide + Try it rows. Design page:
 * ../../2026-12-10-for-you/index.html. State persists in localStorage (FY_KEY). */
const FY_KEY = 'cezar-proto-foryou';
const FY_DEF = () => ({ ans: {}, tries: {}, mark: '10:30', since: '10:30', inside: false, seen: '10:30', fold: true, layout: 'stack', dmode: 'open', chip: 'all', handled: false });
let FY = FY_DEF();
try { FY = Object.assign(FY_DEF(), JSON.parse(localStorage.getItem(FY_KEY) || '{}')); } catch (e) { FY = FY_DEF(); }
function fySave() { try { localStorage.setItem(FY_KEY, JSON.stringify(FY)); } catch (e) { /* sandboxed */ } }
/* A scenario starts the afternoon over: answers and checks go, the chosen variants stay. */
function fyClear() { const keep = { layout: FY.layout, dmode: FY.dmode }; FY = Object.assign(FY_DEF(), keep); fySave(); }

/* Work ready for you to check. `dec`: a Decide card that already covers it, so it stays out while that card is open. */
const FY_TRIES = [
  { id: 'search', mgr: 'dl', goal: 'search', t: 'Faster search results', why: 'p95 is 205 ms in staging. Check it still feels right with a real query.', open: 'Open the preview', url: 'storefront · preview/search?q=winter+boots', page: 'search' },
  { id: 'docsnav', mgr: 'dk', goal: null, t: 'The new docs sidebar', why: 'Sections fold, and the page you are on stays in view. Check it on a long guide.', open: 'Open the preview', url: 'docs-site · preview/guides/payments', page: 'docs' },
  { id: 'android', mgr: 'ma', goal: 'push', t: 'Rich notifications on Android', why: 'Beta build 214 shows images and a reply action. Check one on your phone.', open: 'Open beta build 214', url: 'mobile-app · beta 214 · install link', page: 'phone' },
  { id: 'checkout', mgr: 'dl', goal: 'checkout', dec: 'merge2318', t: 'The one-page checkout', why: 'Not merged yet. Check the whole flow once before it goes out.', open: 'Open the preview', url: 'storefront · preview/checkout', page: 'checkout' },
];
/* What finished or merged today, newest first (sample data). */
const FY_DIGEST = [
  { at: '12:02', mgr: 'dl', k: 'merged', t: 'Merged #2336 · Cache facet counts per category', ref: 'Make search faster' },
  { at: '11:50', mgr: 'dk', k: 'done', t: 'Release notes for 2.15 are drafted', ref: 'Docs site' },
  { at: '11:31', mgr: 'rv', k: 'done', t: 'Reviewed #424 · two findings, sent', ref: 'Reviews' },
  { at: '11:05', mgr: 'nt', k: 'done', t: 'This week’s review is in notes/2026-w48.md', ref: 'Notes' },
  { at: '10:52', mgr: 'dl', k: 'routine', t: 'Smoke test passed · 38 checks', ref: 'Keep main green' },
  { at: '10:41', mgr: 'ma', k: 'merged', t: 'Merged #318 · Notification settings screen', ref: 'Mobile app' },
  { at: '10:12', mgr: 'dl', k: 'merged', t: 'Merged #2329 · Rebase the cart totals', ref: 'Keep pull requests reviewed' },
  { at: '09:40', mgr: 'tb', k: 'done', t: 'Labelled 14 new issues', ref: 'Triage' },
  { at: '08:55', mgr: 'dl', k: 'merged', t: 'Merged #2301 · Product page images', ref: 'Delivery' },
];
const FY_SHOW = 4;
const FY_LAYOUTS = [['stack', 'Stacked sections', true], ['chips', 'One list, section chips'], ['cols', 'Two columns + digest rail']];
const FY_DMODES = [['open', 'Since last open', true], ['today', 'Since today'], ['seen', 'Until marked seen'], ['line', 'One folded line']];

/* The world bits For you reads: a failure the manager retries itself, so it must never show. */
function fySeed() {
  if (!W || W.kind !== 'full') return;
  const ma = W.mgrs.ma; if (ma && !ma.tasks.beta214) task(ma, 'beta214', { goal: 'push', t: 'Build beta 215', st: 'failed', at: '11:58', proj: 'mobile-app', retrying: true, summary: 'The build runner timed out. The manager retries it on its own (2 of 3).' });
}
/* Answers given on For you survive a reload: applied once at boot, silently. */
function fyRestore() {
  Object.entries(FY.ans).forEach(([k, label]) => { const [mid, did] = k.split(':'); const m = W.mgrs[mid]; const d = m && m.decs[did]; if (d && d.state === 'open') { d.state = 'done'; d.answer = label; d.how = 'you'; } });
  if (FY.inside) { if (isPhone()) { S.ptab = 'now'; S.pList = false; } else S.view = 'foryou'; }
}
const fyScoped = (id) => !S.nowScope || S.nowScope === id || !isPhone();
/* Decide: every open ask is its own row (answer in place); past three per goal, the third row carries "+N more in <goal>". */
const FY_PER_GOAL = 3;
function fyDecide() {
  return W.morder.filter((id) => !W.mgrs[id].closed && fyScoped(id)).flatMap((id) => {
    const m = W.mgrs[id];
    return [...new Set(loudDecs(m).map((d) => d.goal))].flatMap((gid) => {
      const all = loudDecs(m, gid); const shown = all.slice(0, FY_PER_GOAL);
      return shown.map((d, i) => ({ m, d, more: i === shown.length - 1 ? all.length - shown.length : 0 }));
    });
  }).sort((a, b) => ((RANK[a.d.kind] ?? 3) - (RANK[b.d.kind] ?? 3)) || byAt(a.d, b.d));
}
function fyCovered(tr) { const m = W.mgrs[tr.mgr]; const d = tr.dec && m && m.decs[tr.dec]; return !!(d && d.state === 'open') || !!(tr.goal && m && m.goals[tr.goal] && m.goals[tr.goal].done); }
function fyTry() { return FY_TRIES.filter((tr) => W.mgrs[tr.mgr] && !FY.tries[tr.id] && !fyCovered(tr) && fyScoped(tr.mgr)); }
function fySince() { return FY.dmode === 'today' ? '00:00' : FY.dmode === 'seen' ? FY.seen : FY.since; }
function fyDigest() { const s = fySince(); return FY_DIGEST.filter((x) => W.mgrs[x.mgr] && x.at > s); }
/* Not here on purpose, one step away: failures the manager retries itself and work still running. */
function fyHandled() {
  return W.morder.flatMap((id) => Object.values(W.mgrs[id].tasks).filter((t) => (t.st === 'failed' && t.retrying) || ['running', 'queued'].includes(taskState(t))).map((t) => ({ m: W.mgrs[id], t })));
}
const fyCount = () => (W && W.morder.length ? fyDecide().length + fyTry().length : 0);
/* The digest's mark advances when you LEAVE For you, not when you arrive, so a reload while reading keeps it. */
function fyTrack() {
  if (!W || !W.morder.length) return;
  const on = isPhone() ? S.ptab === 'now' : S.view === 'foryou';
  if (on && !FY.inside) { FY.inside = true; FY.since = FY.mark; fySave(); }
  else if (!on && FY.inside) { FY.inside = false; FY.mark = now(); fySave(); }
}

const FY_KIND = { merge: 'Approve a merge', enable: 'Turn on', approve: 'Approve', job: 'Approve a job', connector: 'Approve', question: 'Answer', review: 'Read and accept', failure: 'A failure needs you', signin: 'Sign in', handoff: 'Your call', go: 'Your go-ahead', close: 'Looks done', split: 'Where it belongs', route: 'Where it goes', send: 'Publish a review' };
function fyActs(m, d) {
  const k = `${m.id}:${d.id}`; const armed = S.armed === k;
  const open = `<button class="linkbtn fy-open" data-act="fy-open-dec" data-id="${k}" data-uc="fy-open-${d.id}">Open${I('chev', 's12')}</button>`;
  if (d.kind === 'question' || d.kind === 'split' || d.kind === 'route') return `${(d.opts || []).slice(0, 2).map((o, i) => `<button class="btn ${i ? 'btn-quiet' : 'btn-primary'} btn-sm" data-act="fy-ans" data-id="${k}" data-v="${i}" data-uc="fy-ans-${d.id}-${i}">${esc(o)}</button>`).join('')}${open}`;
  if (d.kind === 'send') return `<button class="btn btn-primary btn-sm" data-act="fy-open-dec" data-id="${k}" data-uc="fy-publish-${d.id}">Open the review</button>`;
  if (d.kind === 'review') return `<button class="btn btn-primary btn-sm" data-act="fy-open-dec" data-id="${k}" data-uc="fy-read-${d.id}">${esc((d.ev && d.ev[0] && d.ev[0][0]) || 'Open it')}</button>`;
  const yes = d.kind === 'merge' ? 'Merge' : d.yes;
  const two = ARM.includes(d.kind) || d.kind === 'merge';
  return `<button class="btn btn-primary btn-sm ${armed ? 'armed' : ''}" data-act="fy-yes" data-id="${k}" data-uc="fy-yes-${d.id}">${esc(armed ? d.confirm || 'Press again' : yes)}</button>${two && armed ? '' : ''}${open}`;
}
function fyDecRow({ m, d, more }, phone) {
  const g = G(m, d.goal); const where = d.goal === '__ws' ? 'Workspace chat' : g ? g.title : '';
  const p = d.pr && m.prs[d.pr];
  const q = d.kind === 'send' ? chatQ(m, d) : d.q;
  return `<div class="fy-row pnow" data-fy="dec" data-uc="fy-dec-${d.id}"${holdAttr(`now:${m.id}:${d.id}`)}>${avatar(phone ? 28 : 26, m.color)}<div class="grow"><p class="fy-k"><b>${esc(where)}</b> · ${esc(m.name)}<span class="fy-tag">${esc(FY_KIND[d.kind] || KLABEL[d.kind] || 'Needs you')}</span>${more > 0 ? `<button class="linkbtn soft" data-act="fy-open-dec" data-id="${m.id}:${d.id}" data-uc="fy-more-${d.id}"> · +${more} more in ${esc(where)}</button>` : ''}<span class="fy-at">${esc(d.at || '')}</span></p><p class="fy-q">${p ? prChip(p) + ' ' : ''}${esc(q)}</p>${d.why && !phone ? `<p class="fy-w">${esc(d.why)}</p>` : ''}<div class="acts fy-acts">${fyActs(m, d)}</div></div></div>`;
}
function fyTryRow(tr, phone) {
  const m = W.mgrs[tr.mgr]; const g = tr.goal && m.goals[tr.goal];
  const nn = S.fyNot === tr.id;
  const note = nn ? `<div class="compose in fy-note"><input id="fy-note-${tr.id}" placeholder="What is not right yet? (optional)" data-enter="fy-not-send" data-id="${tr.id}" data-uc="fy-note-input" autocomplete="off"><button class="btn btn-quiet btn-sm" data-act="fy-not-send" data-id="${tr.id}" data-uc="fy-note-send">Send back</button></div>` : '';
  return `<div class="fy-row fy-tryrow" data-fy="try" data-uc="fy-try-${tr.id}">${avatar(phone ? 28 : 26, m.color)}<div class="grow"><p class="fy-k"><b>${esc(g ? g.title : m.name)}</b>${g ? ` · ${esc(m.name)}` : ''}<span class="fy-tag try">Ready to try</span></p><p class="fy-q">${esc(tr.t)}</p><p class="fy-w">${esc(tr.why)}</p><div class="acts fy-acts"><button class="btn btn-primary btn-sm" data-act="fy-preview" data-id="${tr.id}" data-uc="fy-preview-${tr.id}">${I('ext', 's12')}${esc(tr.open)}</button><button class="btn btn-quiet btn-sm" data-act="fy-good" data-id="${tr.id}" data-uc="fy-good-${tr.id}">Looks good</button><button class="tbtn" data-act="fy-not" data-id="${tr.id}" data-uc="fy-not-${tr.id}" aria-expanded="${nn}">Not yet</button></div>${note}</div></div>`;
}
const FY_DK = { merged: ['merge', 'Merged'], done: ['check', 'Finished'], routine: ['repeat', 'Routine'] };
function fyDigestBlock(phone, rail) {
  const all = fyDigest(); if (!all.length) return '';
  const s = fySince(); const label = FY.dmode === 'today' ? 'Today' : `Since ${s}`;
  if (FY.dmode === 'line' && FY.fold) return `<section class="fy-sec fy-dig" data-uc="fy-digest"><button class="fy-line" data-act="fy-fold" data-uc="fy-digest-line">${I('check', 's12')}<span class="grow">${word(all.length)} ${all.length === 1 ? 'thing' : 'things'} finished or merged since ${esc(s)}</span><span class="soft">Show</span></button></section>`;
  const fold = FY.fold && FY.dmode !== 'line'; const shown = fold ? all.slice(0, FY_SHOW) : all; const rest = all.length - shown.length;
  const head = `<div class="fy-h"><h4>Since you looked <span class="cnt">${all.length}</span></h4><span class="soft small" data-uc="fy-since">${esc(label)}</span>${FY.dmode === 'seen' ? `<button class="linkbtn" data-act="fy-seen" data-uc="fy-seen">Mark as seen</button>` : ''}</div>`;
  const rows = shown.map((x) => { const m = W.mgrs[x.mgr]; const [ic, kl] = FY_DK[x.k]; return `<div class="fy-d" data-uc="fy-d-${x.at.replace(':', '')}"><span class="fy-dic ${x.k}" title="${kl}">${I(ic, 's12')}</span><span class="grow"><span class="fy-dt">${esc(x.t)}</span><span class="fy-ds">${esc(m.name)}${x.ref && x.ref !== m.name ? ` · ${esc(x.ref)}` : ''}</span></span><span class="fy-at">${x.at}</span></div>`; }).join('');
  const more = rest > 0 ? `<button class="linkbtn fy-more" data-act="fy-fold" data-uc="fy-digest-more">Show ${word(rest, true)} more</button>` : (!FY.fold && all.length > FY_SHOW) || (FY.dmode === 'line' && !FY.fold) ? `<button class="linkbtn fy-more" data-act="fy-fold" data-uc="fy-digest-less">Show less</button>` : '';
  return `<section class="fy-sec fy-dig ${rail ? 'rail' : ''}" data-uc="fy-digest">${head}<div class="fy-dl">${rows}</div>${more}</section>`;
}
function fyHandledLine() {
  const h = fyHandled(); if (!h.length) return '';
  const retry = h.filter((x) => x.t.retrying).length; const run = h.length - retry;
  const parts = [retry ? `${word(retry, true)} ${retry === 1 ? 'failure' : 'failures'} the manager is retrying` : '', run ? `${word(run, !!retry)} ${run === 1 ? 'task' : 'tasks'} running or queued` : ''].filter(Boolean).join(' · ');
  const list = FY.handled ? `<div class="fy-hl">${h.slice(0, 12).map(({ m, t }) => `<button class="fy-h-row" data-act="fy-task" data-id="${m.id}:${t.id}" data-uc="fy-h-${t.id}">${tdotH(t)}<span class="grow">${esc(t.t)}</span><span class="soft small">${esc(m.name)} · ${t.retrying ? 'Retrying on its own' : tlabel(t)}</span></button>`).join('')}${h.length > 12 ? `<p class="soft small">and ${h.length - 12} more in Tasks</p>` : ''}</div>` : '';
  return `<div class="fy-handled" data-uc="fy-handled"><button class="linkbtn" data-act="fy-handled" data-uc="fy-handled-toggle" aria-expanded="${!!FY.handled}">${I(FY.handled ? 'up' : 'down', 's12')}Not here, handled without you: ${esc(parts)}</button>${list}</div>`;
}
function fyEmpty(digest) {
  return `<div class="fy-empty" data-uc="fy-empty"><p class="calm">Nothing needs you.</p><p class="soft">Your workspaces keep working. Questions and things to check show up here${digest ? '; below is what finished meanwhile' : ''}.</p></div>`;
}
function fyBody(phone) {
  const dec = fyDecide(), tr = fyTry(); const dig = fyDigestBlock(phone, false);
  const decSec = dec.length ? `<section class="fy-sec" data-uc="fy-decide"><div class="fy-h"><h4>Decide <span class="cnt">${dec.length}</span></h4><span class="soft small">Only you can answer these</span></div>${dec.map((x) => fyDecRow(x, phone)).join('')}</section>` : '';
  const trySec = tr.length ? `<section class="fy-sec" data-uc="fy-tryit"><div class="fy-h"><h4>Try it <span class="cnt">${tr.length}</span></h4><span class="soft small">Ready for you to check</span></div>${tr.map((x) => fyTryRow(x, phone)).join('')}</section>` : '';
  const empty = !dec.length && !tr.length ? fyEmpty(!!dig) : '';
  const layout = phone && FY.layout === 'cols' ? 'stack' : FY.layout;
  if (layout === 'chips' && !empty) {
    const n = { decide: dec.length, try: tr.length, since: fyDigest().length };
    const chip = (k, l) => (k === 'all' || n[k] ? `<button class="fy-chip" aria-pressed="${FY.chip === k}" data-act="fy-chip" data-v="${k}" data-uc="fy-chip-${k}">${l}${k === 'all' ? '' : ` <span class="cnt">${n[k]}</span>`}</button>` : '');
    const c = FY.chip;
    return `<div class="fy-chips" role="group" aria-label="Show">${chip('all', 'All')}${chip('decide', 'Decide')}${chip('try', 'Try it')}${chip('since', 'Since you looked')}</div>${c === 'all' || c === 'decide' ? decSec : ''}${c === 'all' || c === 'try' ? trySec : ''}${c === 'all' || c === 'since' ? dig : ''}${fyHandledLine()}`;
  }
  if (layout === 'cols' && !empty) return `<div class="fy-cols"><div class="fy-col">${decSec || '<p class="soft fy-none">No decisions waiting.</p>'}</div><div class="fy-col">${trySec || '<p class="soft fy-none">Nothing to try.</p>'}</div><aside class="fy-rail">${dig || '<p class="soft fy-none">Nothing new since you looked.</p>'}</aside></div>${fyHandledLine()}`;
  return `${empty}${decSec}${trySec}${dig}${fyHandledLine()}`;
}
function fyBars() {
  return `${vbar('fy-layout', 'For you layout', FY_LAYOUTS, FY.layout)}${vbar('fy-since', 'Since you looked', FY_DMODES, FY.dmode)}`;
}
function fyPage() {
  const n = fyCount();
  return `<div class="gpage norail fypage ${FY.layout === 'cols' ? 'wide' : ''}"><div class="scroll ovw" data-keep="fy"><div class="ov-in fy-in"><div class="fy-top"><h1>For you</h1><p class="soft">${n ? `${word(n)} ${n === 1 ? 'thing needs' : 'things need'} you, across your workspaces.` : 'Across your workspaces.'}</p></div>${fyBody(false)}${fyBars()}</div></div></div>`;
}
function phoneForYou() {
  const n = fyCount();
  const sub = S.nowScope && W.mgrs[S.nowScope] ? `Only ${esc(W.mgrs[S.nowScope].name)} · <button class="linkbtn" data-act="h-scope" data-v="" data-uc="now-all">all</button>` : n ? `${word(n)} ${n === 1 ? 'thing needs' : 'things need'} you` : 'Across your workspaces';
  return `${ptop('', 'For you', sub, '')}<div class="scroll pbody fy-p" data-keep="p-now">${fyBody(true)}${fyBars()}</div>`;
}
function fyNav() {
  const n = fyCount();
  return `<button class="mrow fy-nav ${S.view === 'foryou' ? 'is-here' : ''}" aria-current="${S.view === 'foryou'}" data-act="fy-go" data-uc="nav-foryou">${I('cdot', 's14')}<span class="grow"><span class="nm">For you</span></span>${n ? `<span class="wsn" aria-label="${n} for you">${n}</span>` : ''}</button>`;
}
/* The one button opens the exact place to check: here a stand-in for the task's Preview, with the two answers kept below. */
const FY_PAGES = {
  search: '<div class="pv-bar"><b>storefront</b><span class="pv-in">winter boots</span></div><div class="pv-grid">' + Array.from({ length: 6 }, (_, i) => `<div class="pv-card"><i></i><span>Boot ${i + 1}</span></div>`).join('') + '</div><p class="pv-note">48 results · 0.21 s</p>',
  docs: '<div class="pv-docs"><nav><b>Guides</b><span class="on">Payments</span><span>Refunds</span><span>Webhooks</span><b>API</b><span>Orders</span></nav><article><h3>Take a payment</h3><p></p><p></p><p class="short"></p></article></div>',
  phone: '<div class="pv-ph"><div class="pv-noti"><b>Order shipped</b><span>Your boots are on the way.</span><i></i><em>Reply</em></div></div>',
  checkout: '<div class="pv-co"><div><b>Address</b><p></p><p></p></div><div><b>Payment</b><p></p></div><div><b>Review</b><p class="short"></p></div><span class="pv-btn">Pay 129.00</span></div>',
};
function fyPreview() {
  const tr = S.fyPrev && FY_TRIES.find((x) => x.id === S.fyPrev); if (!tr) return '';
  return `<div class="scrim" data-act="fy-prev-close"><div class="modal fy-pv" role="dialog" aria-label="Preview: ${esc(tr.t)}" data-stop data-uc="fy-preview"><div class="pv-chrome"><span class="pv-dots"><i></i><i></i><i></i></span><span class="pv-url">${esc(tr.url)}</span><button class="iconbtn" data-act="fy-prev-close" data-uc="fy-prev-close" aria-label="Close the preview">${I('x', 's14')}</button></div><div class="pv-body">${FY_PAGES[tr.page] || ''}</div><div class="pv-foot"><span class="grow soft small">${esc(tr.t)} · ${esc(tr.why)}</span><button class="btn btn-primary btn-sm" data-act="fy-good" data-id="${tr.id}" data-uc="fy-pv-good">Looks good</button><button class="btn btn-quiet btn-sm" data-act="fy-not" data-id="${tr.id}" data-uc="fy-pv-not">Not yet</button></div></div></div>`;
}
function fyAct(a, el) {
  const id = el.dataset.id, v = el.dataset.v;
  if (a === 'fy-go') { go('foryou'); S.flags.fyOpened = true; return true; }
  if (a === 'vb' && (el.dataset.k === 'fy-layout' || el.dataset.k === 'fy-since')) { if (el.dataset.k === 'fy-layout') FY.layout = v; else FY.dmode = v; FY.chip = 'all'; fySave(); S.flags['fyv-' + v] = true; return true; }
  if (!a.startsWith('fy-')) return false;
  const md = (k) => { const [mid, did] = (k || '').split(':'); const m = W.mgrs[mid]; return [m, m && m.decs[did]]; };
  if (a === 'fy-ans' || a === 'fy-yes') {
    const [m, d] = md(id); if (!d || d.state !== 'open') return true;
    if (a === 'fy-yes' && (ARM.includes(d.kind) || d.kind === 'merge') && S.armed !== id) { S.armed = id; return true; }
    const label = a === 'fy-ans' ? d.opts[+v] : d.kind === 'merge' ? 'Merge' : d.yes;
    decide(m, d, label); S.armed = null; FY.ans[id] = label; fySave();
    S.flags.fyAnswered = true; S.flags['fy-' + d.kind] = true; toast(`Answered “${cut(d.kind === 'send' ? chatQ(m, d) : d.q, 48)}”. It left For you.`); return true;
  }
  if (a === 'fy-open-dec') { const [m, d] = md(id); if (!d) return true; S.flags.fyOpenedDec = true; if (d.kind === 'send') S.flags.fyPublishOpened = true; act({ dataset: { act: 'p-open-dec', id } }); return true; }
  if (a === 'fy-preview') { S.fyPrev = id; S.flags.fyPreview = true; return true; }
  if (a === 'fy-prev-close') { S.fyPrev = null; return true; }
  const tr = FY_TRIES.find((x) => x.id === id);
  if (a === 'fy-good' && tr) { FY.tries[id] = { st: 'ok' }; fySave(); S.fyPrev = null; S.fyNot = null; const m = W.mgrs[tr.mgr]; post(m, tr.goal || '__ws', { who: 'you', text: `Looks good: ${tr.t.toLowerCase()}.` }); S.flags.fyGood = true; toast(`Thanks. ${m.name} carries on with it.`); return true; }
  if (a === 'fy-not' && tr) { S.fyPrev = null; S.fyNot = S.fyNot === id ? null : id; setTimeout(() => { const e = document.getElementById('fy-note-' + id); if (e) e.focus(); }, 30); return true; }
  if (a === 'fy-not-send') {
    const t2 = FY_TRIES.find((x) => x.id === id); if (!t2) return true; const e = document.getElementById('fy-note-' + id); const note = e ? e.value.trim() : '';
    FY.tries[id] = { st: 'not', note }; fySave(); S.fyNot = null; const m = W.mgrs[t2.mgr];
    post(m, t2.goal || '__ws', { who: 'you', text: note ? `Not yet: ${note}` : `Not yet: ${t2.t.toLowerCase()} needs another pass.` }); post(m, t2.goal || '__ws', { who: 'quiet', text: 'Back to work on it. It comes back to For you when it is ready to try again.' });
    S.flags.fyNot = true; toast('Sent back. It comes back here when it is ready again.'); return true;
  }
  if (a === 'fy-fold') { FY.fold = !FY.fold; fySave(); S.flags.fyFold = true; return true; }
  if (a === 'fy-seen') { FY.seen = now(); fySave(); S.flags.fySeen = true; toast('Marked as seen. New things show here as they finish.'); return true; }
  if (a === 'fy-chip') { FY.chip = v; fySave(); S.flags.fyChip = true; return true; }
  if (a === 'fy-handled') { FY.handled = !FY.handled; fySave(); S.flags.fyHandled = true; return true; }
  if (a === 'fy-task') { const [mid, tid] = id.split(':'); const m = W.mgrs[mid]; if (m) { S.mgr = mid; openTask(m, tid); S.ptab = 'manager'; S.pList = false; } return true; }
  return false;
}
/* Scenario setups. */
function fyStart(o) {
  fyClear(); o = o || {};
  FY.layout = o.layout || 'stack'; FY.dmode = o.dmode || 'open';
  if (o.empty) { W.morder.forEach((id) => Object.values(W.mgrs[id].decs).forEach((d) => { if (d.state === 'open') { d.state = 'done'; d.answer = 'Answered earlier'; d.how = 'you'; } })); W.events = []; FY_TRIES.forEach((t) => { FY.tries[t.id] = { st: 'ok' }; }); }
  if (o.quiet) { FY.mark = FY.since = FY.seen = '12:10'; }
  fySave();
  if (isPhone()) { S.ptab = 'now'; S.pList = false; } else go('foryou');
}
