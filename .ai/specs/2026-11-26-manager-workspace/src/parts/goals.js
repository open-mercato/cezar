(function () {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const I = (n, c = '') => `<svg class="i ${c}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const word = (n, low) => { const w = WORDS[n] || String(n); return low ? w.toLowerCase() : w; };
const lc = (s) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : '');
const cut = (t, n = 60) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
const T0 = 12 * 60 + 10;
const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const avatar = (size, bg) => `<span class="av" style="width:${size}px;height:${size}px" aria-hidden="true"><svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="20" fill="${bg || '#2d2443'}"/><path d="M8.6 18.2c1.6-5.6 6-8.7 11.4-8.7s9.8 3.1 11.4 8.7" fill="none" stroke="#d9a640" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="2.6 1.7"/><circle cx="20" cy="24" r="10" fill="#f3cf9c"/><circle cx="16.6" cy="23" r="1.35" fill="#3b2416"/><circle cx="23.4" cy="23" r="1.35" fill="#3b2416"/><path d="M17.3 27.4q2.7 1.8 5.4 0" stroke="#3b2416" stroke-width="1.2" fill="none" stroke-linecap="round"/></svg></span>`;
const STOP = new Set(['faster', 'better', 'should', 'always', 'before', 'after', 'within', 'without', 'please', 'change', 'improve', 'making', 'really', 'every', 'thursday', 'monday', 'friday', 'tuesday', 'wednesday', 'release', 'summarize']);
function keysFrom(text) { const w = (text.toLowerCase().match(/[a-z0-9]+/g) || []).filter((x) => x.length >= 6 && !STOP.has(x)).slice(0, 2); return w.length ? new RegExp(w.map((x) => '\\b' + x).join('|')) : null; }
function tidyTitle(t) { const s = t.trim().replace(/[.!?]+$/, ''); return cut(s.charAt(0).toUpperCase() + s.slice(1), 70); }
function id8(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16).padStart(8, '0'); }

let W, S, epoch = 0, toastSeq = 0, armTimer = null, lastVkey = '';
const now = () => hm(W.clock);
const M = (id) => W.mgrs[id || S.mgr];
const G = (m, gid) => (gid === '__ws' ? m.ws : m.goals[gid]);
const gh = (d) => !!d && d.how === 'github';

/* ============================== world helpers ============================== */
function mgr(id, o) {
  const m = Object.assign({ id, goals: {}, gorder: [], tasks: {}, prs: {}, assets: {}, recs: {}, decs: {}, handled: [], paused: null, onBackup: false, autonomy: 'routine', notify: 'decisions', checked: '12:05', usage: { h5: 40, week: 30 }, starting: false, memory: [], rules: [], commits: {}, trunk: false, connectors: [], sleeping: '', all: false }, o);
  if (!m.onLimit) m.onLimit = m.agents && m.agents.backup ? 'backup' : 'sleep';
  m.ws = { id: '__ws', title: 'Workspace chat', chat: [], unread: false, lastAt: '', qDone: 0 };
  W.mgrs[id] = m; W.morder.push(id); return m;
}
function goal(m, id, o) { const g = Object.assign({ id, mgr: m.id, chat: [], unread: false, tabNew: false, lastAt: '', autonomy: '', notify: '', paused: false, done: '', steps: null, kind: 'once', projects: [], keys: null, qDone: 0 }, o); m.goals[id] = g; m.gorder.push(id); return g; }
function task(m, id, o) {
  const t = Object.assign({ id, log: [], agent: m.onBackup ? 'Codex · gpt-5.5' : 'Claude Code · Sonnet 5.5', account: m.onBackup ? 'Backup' : (m.agents && m.agents.mainAcct) || 'Work', findings: null, ord: ++W.seq, branch: 'cez/' + id8(m.id + ':' + id) }, o);
  m.tasks[id] = t;
  if (t.pr && m.prs[t.pr] && !m.prs[t.pr].tasks.includes(id)) m.prs[t.pr].tasks.push(id);
  return t;
}
function pr(m, n, o) { m.prs[n] = Object.assign({ n, files: [], tasks: [] }, o); if (o.by === m.name) m.prs[n].mine = true; return m.prs[n]; }
function dec(m, id, o) { m.decs[id] = Object.assign({ id, state: 'open', ev: [] }, o); return m.decs[id]; }
function rec(m, id, o) { m.recs[id] = Object.assign({ id, runs: [], report: 'Every result', on: true }, o); return m.recs[id]; }
function say(g, o) { g.chat.push(Object.assign({ id: 'c' + (++W.seq) }, o)); if (o.at) g.lastAt = o.at; }

/* ============================== the world ============================== */
function build() {
  epoch++;
  W = { clock: T0, seq: 0, prSeq: 2349, mgrs: {}, morder: [], events: [], held: {}, created: 0, flags: {}, notes: {}, kind: 'full' };

  /* ---------- Delivery ---------- */
  const dl = mgr('dl', { seenAt: '10:30', ruleSugs: [{ id: 'squash', t: 'Squash when you merge.', why: 'Nine of your last ten merges were squashed.' }, { id: 'e2e', t: 'Run checkout.e2e before merging in storefront.', why: 'It failed twice this week right after a merge.' }, { id: 'major', t: 'Ask me before bumping a major version.', why: 'Two major bumps were rolled back in November.' }], name: 'Delivery', role: 'Lands work on storefront, orders-api and mobile-app', color: '#2d2443', projects: [['storefront', 'write'], ['orders-api', 'write'], ['mobile-app', 'write']], agents: { main: 'Claude Code · Opus 5.5', mainAcct: 'Work', backup: 'Codex · gpt-5.5', backupAcct: 'Backup' }, usage: { h5: 78, week: 41 },
    memory: ['Squash-merge on storefront.', 'The payment sandbox times out under load.', 'Offline edits: last write wins, per field.', 'Never restart a task more than twice without asking.'],
    rules: [['Fix important review findings without asking me.', true], ['Ask me before starting anything in orders-api.', true], ['Retry a flaky check once before asking me.', true], ['Never merge, turn on a job or write through a connector without me.', 'lock']],
    handled: ['Answered “Squash or merge commit for #2318?”: squash, your rule for storefront.', 'Answered the second design task’s “How should offline edits merge?” with your earlier answer.', 'Answered “Which Node version for CI?”: 22. You decided this last week.', 'Closed “Rebase #2290 before merging?”: #2290 merged at 10:12.', 'Closed two questions from the stopped cart badge fix.', 'Re-ran a flaky lint step on #2329 (your rule).', 'Combined two sandbox questions into the flaky-test question.', 'Combined a third into the same question.', 'Skipped a nitpick on #2318: nits only when you ask.'] });
  say(dl.ws, { who: 'day', text: 'Yesterday' });
  say(dl.ws, { who: 'you', at: '16:02', text: 'Watch mobile-app too, with write access.' });
  say(dl.ws, { who: 'mgr', at: '16:03', text: 'Added mobile-app with write access. Its goals can start work there now.' });
  say(dl.ws, { who: 'you', at: '16:10', text: 'Ask me before starting anything in orders-api.' });
  say(dl.ws, { who: 'mgr', at: '16:10', text: 'Added that as a rule. You can see and switch rules in settings.' });
  say(dl.ws, { who: 'day', text: 'Today' });
  say(dl.ws, { who: 'mgr', at: '10:20', text: 'The checkout test failed twice in a row on #424, so I opened a goal to find out why.', link: 'flaky' });

  const checkout = goal(dl, 'checkout', { gaps: [{ id: 'gap-flag', t: 'Remove the old checkout feature flag after the merge' }], memory: ['ana-m wants one squash commit for the whole flow.', 'The legacy steps go in a separate pull request, stacked on #2318.'], title: 'Ship the checkout redesign', purpose: 'Customers check out on one page instead of three.', projects: ['storefront'], state: 'Reviewed twice and all checks pass. One step left: your merge.', next: 'Your merge', steps: [['Review', 'done'], ['Fix', 'done'], ['Re-review', 'done'], ['Merge', 'you']], keys: /\bcheckout|\b2318\b/ });
  pr(dl, 2318, { goal: 'checkout', t: 'Checkout: one-page flow', proj: 'storefront', st: 'open', checks: '14 of 14 checks pass', by: 'ana-m', size: '12 files · +412 −120', tasks: [], files: [
    { f: 'src/checkout/OnePage.tsx', s: '+188 −0', h: [['+', 'export function OnePage({ cart }: Props) {'], ['+', '  const step = useCheckoutStep(cart)'], ['+', '  return <Form steps={[Address, Payment, Review]} step={step} />'], ['+', '}']] },
    { f: 'src/checkout/useRetry.ts', s: '+46 −12', h: [['-', "  return fetch(url, { method: 'POST', body })"], ['+', '  const key = idempotencyKey(cart.id, attempt)'], ['+', "  return fetch(url, { method: 'POST', body, headers: { 'Idempotency-Key': key } })"]] },
    { f: 'src/checkout/legacy/ (3 files)', s: '+0 −98', h: [['-', 'export function CheckoutStepOne() {'], ['-', 'export function CheckoutStepTwo() {']] },
    { f: 'tests/retry.idempotency.test.ts', s: '+64 −0', h: [['+', "it('never charges twice when a retry races the first call', async () => {"], ['+', '  expect(charges).toHaveLength(1)']] }] });
  task(dl, 'rv2318', { inline: [{ f: 'src/checkout/useRetry.ts', l: 42, code: "return fetch(url, { method: 'POST', body })", text: 'A retry here can charge the card twice. Send an Idempotency-Key with every attempt.', st: 'posted on GitHub' }, { f: 'src/checkout/CartSummary.tsx', l: 17, code: 'const tmpTotal = sum(lines)', text: 'Nit: name this subtotal.', st: 'dropped: nits only when you ask' }], gh: [{ who: 'ana-m', at: '10:02', text: 'Good catch on the retry. Fixing it now.' }, { who: 'ci-bot', at: '10:40', text: '14 of 14 checks passed.' }], goal: 'checkout', t: 'Review #2318', st: 'done', at: '09:41', proj: 'storefront', pr: 2318, diffOf: 2318, summary: 'Reviewed 23 files. One real problem: a retry could charge a card twice. One nitpick, skipped.', log: ['$ review #2318 (23 files)', 'important: retry without an idempotency key', 'nit: rename tmpTotal in CartSummary', 'done in 38 min'], findings: [['imp', 'A retry without an idempotency key can charge a card twice.', 'Fixed by “Fix review findings on #2318”.'], ['nit', 'Rename tmpTotal in CartSummary.', 'Skipped: nits only when you ask.']] });
  task(dl, 'fx2318', { goal: 'checkout', t: 'Fix review findings on #2318', st: 'done', at: '10:48', proj: 'storefront', pr: 2318, diff: '+38 −9', summary: 'Added an idempotency key to both retry paths, with a test that fails without it. Two commits.', log: ['edit src/checkout/useRetry.ts', 'add tests/retry.idempotency.test.ts', 'npm test -- retry  ✓ 14 passed', 'git push  2 commits'], files: [{ f: 'src/checkout/useRetry.ts', s: '+14 −9', h: [['-', "  return fetch(url, { method: 'POST', body })"], ['+', '  const key = idempotencyKey(cart.id, attempt)'], ['+', "  return fetch(url, { method: 'POST', body, headers: { 'Idempotency-Key': key } })"]] }, { f: 'tests/retry.idempotency.test.ts', s: '+24 −0', h: [['+', "it('never charges twice when a retry races the first call', async () => {"], ['+', '  await Promise.all([pay(cart), retry(cart)])'], ['+', '  expect(charges).toHaveLength(1)'], ['+', '})']] }] });
  pr(dl, 2341, { goal: 'checkout', t: 'Checkout: remove the legacy steps', proj: 'storefront', st: 'open', checks: 'Waits for #2318', by: 'you', mine: true, base: 2318, size: '4 files · +6 −98', files: [{ f: 'src/checkout/legacy/ (3 files)', s: '+0 −98', h: [['-', 'export function CheckoutStepOne() {'], ['-', 'export function CheckoutStepTwo() {']] }, { f: 'src/checkout/index.ts', s: '+6 −0', h: [['+', "export { OnePage as Checkout } from './OnePage'"]] }] });
  task(dl, 'legacy', { goal: 'checkout', t: 'Remove the legacy checkout steps', st: 'done', at: '11:30', proj: 'storefront', pr: 2341, diff: '+6 −98', summary: 'Removed the three old steps in a pull request stacked on #2318, so each can be reviewed alone.', files: dl.prs[2341].files, log: ['git checkout -b cez/legacy-steps cez/checkout-onepage', 'remove src/checkout/legacy/*', 'npm test -- checkout  ✓', 'opened #2341 on top of #2318'] });
  task(dl, 'rr2318', { inline: [], gh: [{ who: 'ana-m', at: '11:55', text: 'Thanks. Ready when you are.' }], goal: 'checkout', t: 'Re-review #2318', st: 'done', at: '11:52', proj: 'storefront', pr: 2318, diffOf: 2318, summary: 'Clean. The idempotency fix covers both retry paths.', findings: [], log: ['$ review #2318 (changes since 09:41)', 'no findings', 'checks: 14 of 14 pass'] });
  rec(dl, 'watch2318', { goal: 'checkout', t: 'Check #2318 until it merges', how: 'Every hour', what: { k: 'ask', prompt: 'Check #2318: its checks, reviews and merge state. Tell me only if something changed.' }, rep: 'fail', last: '12:00 · 14 of 14 checks pass', next: '13:00', report: 'Only problems', runs: ['12:00 · checks pass', '11:00 · checks pass'] });
  dec(dl, 'merge2318', { goal: 'checkout', kind: 'merge', at: '11:52', q: 'Merge the checkout redesign?', why: 'Two reviews, the second one clean, and all 14 checks pass. Merging finishes this goal.', yes: 'Merge', confirm: 'Press again to merge into main', ev: [['See the changes', 'diff:2318'], ['The first review', 'task:rv2318']], h: 'merge2318', pr: 2318 });
  say(checkout, { who: 'day', text: 'Today' });
  say(checkout, { who: 'you', at: '09:02', text: 'Land the checkout redesign this week. Review it properly first.' });
  say(checkout, { who: 'mgr', at: '09:03', text: 'On it. I will review it first and come back when it is ready to merge.' });
  say(checkout, { who: 'task', at: '09:41', task: 'rv2318', text: 'One real problem: a retry could charge a card twice. Fixing it, as your rule says.' });
  say(checkout, { who: 'quiet', at: '09:42', text: 'Answered “Squash or merge commit?” with squash, from your rule for storefront.' });
  say(checkout, { who: 'task', at: '10:48', task: 'fx2318', text: 'Fixed in two commits. Reviewing again.' });
  say(checkout, { who: 'task', at: '11:52', task: 'rr2318', text: 'Clean, and all 14 checks pass.' });
  say(checkout, { who: 'dec', at: '11:52', dec: 'merge2318' });

  const flaky = goal(dl, 'flaky', { title: 'Fix the flaky checkout test', purpose: 'Merges stop failing at random.', projects: ['orders-api'], state: 'Found the cause: the payment sandbox times out in 3 of 14 runs.', next: 'Your call', steps: [['Investigate', 'done'], ['Decide', 'you'], ['Fix', 'todo']], keys: /\bflak|\bquarantin|\bsandbox/ });
  task(dl, 'inv', { goal: 'flaky', t: 'Investigate the flaky checkout test', st: 'done', at: '11:05', proj: 'orders-api', summary: 'Ran the test 14 times with logs. Three failures, each a 504 from the payment sandbox after 30 seconds. The retry code is fine.', log: ['run checkout.e2e ×14 --log sandbox', 'passed 11, failed 3', 'failed: 504 Gateway Timeout from sandbox.pay after 30.0 s', 'retry path: ok'] });
  dec(dl, 'flaky', { goal: 'flaky', kind: 'question', at: '11:20', q: 'Quarantine the checkout test for a week?', why: 'It fails when the payment sandbox times out, not because of our code. Until then it also blocks the refund fix (#424).', opts: ['Yes, for a week', 'No, keep it blocking', 'Try longer timeouts first'], ev: [['See the 14 runs', 'task:inv']], h: 'flaky' });
  say(flaky, { who: 'day', text: 'Today' });
  say(flaky, { who: 'mgr', at: '10:20', text: 'The checkout test failed twice in a row on #424. I opened this goal to find out why.' });
  say(flaky, { who: 'quiet', at: '10:21', text: 'You said yes to the investigation: orders-api asks first.' });
  say(flaky, { who: 'task', at: '11:05', task: 'inv', text: 'Three of 14 runs failed, each a sandbox timeout. Our code is fine.' });
  say(flaky, { who: 'quiet', at: '11:06', text: 'Combined two similar questions from other tasks into one.' });
  say(flaky, { who: 'dec', at: '11:20', dec: 'flaky' });

  const reviews = goal(dl, 'reviews', { title: 'Keep pull requests reviewed', purpose: 'Every pull request gets a review within an hour of the request.', kind: 'ongoing', cadence: 'On every review request', short: 'Each request', projects: ['storefront', 'orders-api'], state: 'Four reviewed today. Reviewing #2331 now.', next: 'Reviewing #2331', keys: /\breviews?\b|\bpull requests?\b|\bprs?\b/ });
  const revHist = genReviews(dl, 380);
  pr(dl, 424, { goal: 'reviews', t: 'Refunds: webhook retries', proj: 'orders-api', st: 'open', checks: 'Checks blocked by the flaky test', by: 'kai-r', size: '4 files · +140 −36', files: [{ f: 'src/refunds/webhook.ts', s: '+96 −30', h: [['-', '  await retry(send, { times: 5 })'], ['+', '  await retry(send, { times: 5, backoff: exponential(250) })']] }, { f: 'src/refunds/events.ts', s: '+44 −6', h: [['+', "export const REFUND_SENT = 'refund.sent'"]] }] });
  pr(dl, 2329, { goal: 'reviews', t: 'Cart: show saved items', proj: 'storefront', st: 'open', checks: '13 of 14 checks, one running', by: 'li-w', size: '6 files · +88 −12', files: [{ f: 'src/cart/SavedItems.tsx', s: '+71 −0', h: [['+', 'export function SavedItems({ items }: Props) {'], ['+', '  return <List items={items} empty="Nothing saved yet" />']] }] });
  pr(dl, 2331, { goal: 'reviews', t: 'Search: debounce suggestions', proj: 'storefront', st: 'open', checks: 'Checks running', by: 'sam-o', size: '9 files · +54 −20', files: [{ f: 'src/search/Suggest.tsx', s: '+18 −6', h: [['-', '  onChange={(e) => fetchSuggestions(e.target.value)}'], ['+', '  onChange={debounce((e) => fetchSuggestions(e.target.value), 150)}']] }] });
  task(dl, 'rv424', { inline: [{ f: 'src/refunds/webhook.ts', l: 88, code: 'await retry(send, { times: 5 })', text: 'Five instant retries hammer the provider during an outage. Back off between attempts.', st: 'posted on GitHub' }], gh: [{ who: 'kai-r', at: '09:30', text: 'Makes sense. Happy for the fix task to take it.' }, { who: 'ci-bot', at: '09:52', text: 'checkout.e2e failed: 504 from the payment sandbox.' }], goal: 'reviews', t: 'Review #424', st: 'done', at: '09:15', proj: 'orders-api', pr: 424, diffOf: 424, summary: 'One real problem: the refund webhook retries without backoff.', findings: [['imp', 'Refund webhook retries without backoff.', 'Fixed by “Fix review findings on #424”.']] });
  task(dl, 'fx424', { goal: 'reviews', t: 'Fix review findings on #424', st: 'waiting', at: '09:20', proj: 'orders-api', pr: 424, diff: '+22 −4', summary: 'Added exponential backoff. Waiting on CI, which the flaky checkout test blocks.', agent: 'Codex · gpt-5.5', account: 'Backup', files: [{ f: 'src/refunds/webhook.ts', s: '+22 −4', h: [['-', '  await retry(send, { times: 5 })'], ['+', '  await retry(send, { times: 5, backoff: exponential(250) })']] }] });
  task(dl, 'rv2329', { inline: [], gh: [{ who: 'li-w', at: '10:20', text: 'Saved items are behind a flag for now.' }], goal: 'reviews', t: 'Review #2329', st: 'done', at: '10:52', proj: 'storefront', pr: 2329, diffOf: 2329, summary: 'Clean.', findings: [] });
  task(dl, 'rv2331', { inline: [], gh: [{ who: 'sam-o', at: '11:40', text: '150 ms felt right in testing; open to other values.' }], goal: 'reviews', t: 'Review #2331', st: 'running', at: '11:58', proj: 'storefront', pr: 2331, diffOf: 2331, summary: 'Reviewing nine changed files.', log: ['$ review #2331 (9 files)', 'reading src/search/Suggest.tsx'] });
  rec(dl, 'reviews', { what: { k: 'task', proj: '*', wf: 'review-pr', skill: 'om-code-review' }, rep: 'fail', hist: ['p', 'f', 'p', 'p', ...revHist], match: /^review #/i, find: 'Review #', since: 'August', goal: 'reviews', t: 'Review new pull requests', how: 'When a review is requested', last: '11:58 · reviewing #2331', next: 'On the next request', report: 'Only problems', runs: ['11:58 · #2331 · running', '10:52 · #2329 · clean', '09:15 · #424 · one real problem', '08:40 · #2327 · clean', '08:05 · #2326 · clean'] });
  say(reviews, { who: 'quiet', at: 'Earlier', all: true, text: `380 reviews before today, since August. ${revHist.filter((x) => x !== 'p').length} had findings; only those were posted here.` });
  say(reviews, { who: 'day', text: 'Today' });
  say(reviews, { who: 'task', at: '09:15', task: 'rv424', text: '#424 (refunds): one real problem, webhook retries without backoff. Fixing it, as your rule says.' });
  say(reviews, { who: 'task', at: '10:52', task: 'rv2329', text: '#2329 (saved items): clean.' });
  say(reviews, { who: 'quiet', at: '10:53', text: 'Two more clean reviews were not posted: this goal reports only problems.' });
  say(reviews, { who: 'task', at: '11:58', task: 'rv2331', text: 'Reviewing #2331 (search suggestions).' });

  const green = goal(dl, 'green', { memory: ['“cart badge shows 0 after reload” is flaky on fast machines.'], title: 'Keep main green', purpose: 'The main branch always passes its tests.', kind: 'ongoing', cadence: 'Nightly at 02:00, smoke test hourly', short: 'Nightly + hourly', projects: ['storefront'], state: 'Last night one test failed, and my fix attempt failed too.', next: 'Your call on a retry', keys: /\bmain\b|\bnightly|\bsmoke|\bcart badge/ });
  const nightHist = genNightly(dl, 117);
  task(dl, 'qa26', { goal: 'green', t: 'Nightly tests · 26 Nov', st: 'failed', at: '02:14', proj: 'storefront', summary: '211 of 212 tests passed. Failed: “cart badge shows 0 after reload”.', log: ['run e2e (212 specs)', '✗ cart badge shows 0 after reload', '211 passed, 1 failed'] });
  task(dl, 'slowci', { goal: 'green', t: 'Look into slow CI on Mondays', st: 'closed', closedBy: 'idle', at: '09:12', proj: 'storefront', summary: 'Closed after 7 days with no activity. Write to it to reopen it.', log: ['started: compare Monday and Friday CI times', 'no activity for 7 days', 'closed'] });
  task(dl, 'fxcart', { goal: 'green', t: 'Fix the cart badge count', st: 'failed', at: '11:40', proj: 'storefront', summary: 'Could not reproduce the failure in 5 local runs. Stopped instead of guessing.', log: ['run “cart badge shows 0 after reload” ×5', '5 passed', 'cannot reproduce: stopping'] });
  rec(dl, 'nightly', { hist: ['f', ...nightHist], match: /^nightly tests/i, find: 'Nightly tests', since: '1 August', goal: 'green', t: 'Nightly tests', how: 'Every day at 02:00', what: { k: 'task', proj: 'storefront', wf: 'nightly-tests', skill: '' }, rep: 'fail', last: '02:14 · 1 of 212 failed', next: 'Tonight at 02:00', runs: [{ at: 'Today 02:14', st: 'fail', task: 'qa26', text: '1 of 212 failed: “cart badge shows 0 after reload”' }, 'Yesterday 02:10 · all passed', 'Tue 02:11 · all passed', 'Mon 02:12 · all passed'] });
  rec(dl, 'smoke', { what: { k: 'task', proj: 'storefront', wf: 'smoke-check', skill: '' }, rep: 'fail', hist: [...Array(29).fill('p'), 'f'], total: 2814, since: '1 August', goal: 'green', t: 'Smoke test', how: 'Every hour', last: '12:00 · 38 checks passed', next: '13:00', report: 'Only problems', runs: ['12:00 · passed', '11:00 · passed', '10:00 · passed'] });
  dec(dl, 'retrycart', { goal: 'green', kind: 'failure', at: '11:40', q: 'The cart badge fix failed. Retry it on the CI image?', why: 'It could not reproduce last night’s failure in 5 local runs. On the CI image it runs 20 times with the same browser and data as the nightly job.', yes: 'Retry on the CI image', alt: 'Close it', ev: [['See the failed task', 'task:fxcart'], ['Last night’s run', 'task:qa26']], h: 'retrycart' });
  say(green, { who: 'quiet', at: 'Earlier', all: true, text: `117 nightly runs before today, since 1 August. ${nightHist.filter((x) => x === 'f').length} failed, each fixed or passed on a retry.` });
  say(green, { who: 'day', text: 'Today' });
  say(green, { who: 'rec', at: '02:14', rec: 'nightly', text: 'Nightly tests failed: 211 of 212 passed. Failed: “cart badge shows 0 after reload”. This job tells you only on failure.' });
  say(green, { who: 'mgr', at: '08:30', text: 'Starting a fix for the cart badge test. Your rule: fix what breaks on main.' });
  say(green, { who: 'task', at: '11:40', task: 'fxcart', text: 'Stopped: could not reproduce the failure in 5 runs.' });
  say(green, { who: 'dec', at: '11:40', dec: 'retrycart' });

  const search = goal(dl, 'search', { title: 'Make search faster', purpose: 'Search answers in under 300 ms. The slowest searches take 640 ms today.', projects: ['storefront'], state: 'Measuring where the time goes.', next: 'A proposal this afternoon', steps: [['Measure', 'run'], ['Propose', 'todo'], ['Fix', 'todo'], ['Verify', 'todo']], keys: /\bsearch/ });
  task(dl, 'profile', { goal: 'search', t: 'Profile the search endpoint', st: 'running', at: '11:58', proj: 'storefront', summary: 'Load-profiling /search at 200 requests per second.', log: ['k6 run search.js --rps 200', 'p50 180 ms, p95 640 ms', '61% of the time in products_fulltext (a sequential scan)'] });
  say(search, { who: 'day', text: 'Today' });
  say(search, { who: 'you', at: '11:57', text: 'Search feels slow on storefront. Get p95 under 300 ms.' });
  say(search, { who: 'mgr', at: '11:58', text: 'I will measure first and bring you a proposal this afternoon.' });
  say(search, { who: 'task', at: '11:58', task: 'profile', text: 'Started profiling the search endpoint.' });

  const offlineGaps = [{ id: 'gap-conflicts', t: 'Write the conflict-resolution section' }, { id: 'gap-signoff', t: 'Get the mobile team’s sign-off on the design' }];
  const offline = goal(dl, 'offline', { gaps: offlineGaps, title: 'Design offline mode', purpose: 'A design the mobile team can build from.', projects: ['mobile-app'], state: 'The draft is ready for you to read.', next: 'Your decision', steps: [['Draft', 'done'], ['Your review', 'you'], ['Plan', 'todo']], keys: /\boffline/ });
  task(dl, 'design', { goal: 'offline', t: 'Draft the offline-mode design', st: 'done', at: '11:44', proj: 'mobile-app', summary: 'Three approaches compared, with a recommendation.', asset: 'offline', agent: 'Claude Code · Opus 5.5', log: ['read src/sync/*, docs/mobile/*', 'compare 3 approaches', 'write offline-mode-design.html'] });
  dl.assets.offline = { id: 'offline', goal: 'offline', t: 'Offline mode: design v1', file: 'offline-mode-design.html', st: 'review', task: 'design', body: [['Problem', 'People edit orders on the train and lose their changes when the connection drops.'], ['Option 1: read-only offline', 'Cheap. Nobody can edit offline, so nothing is lost, and nothing gets done either.'], ['Option 2: queued writes, merged field by field (recommended)', 'Edits wait on the phone and go out when the connection returns. Two edits to the same order merge per field; the last write wins, as you decided.'], ['Option 3: a full sync engine', 'The strongest option, and months of work.'], ['Recommendation', 'Option 2, behind a flag, in three milestones: queue, merge, conflict screen.']] };
  dec(dl, 'offline', { goal: 'offline', kind: 'review', at: '11:44', q: 'Accept the offline-mode design?', why: 'Three approaches compared; it recommends queued writes merged field by field. About six minutes to read.', yes: 'Accept it', ev: [['Open the design', 'asset:offline']], h: 'review', asset: 'offline' });
  say(offline, { who: 'day', text: 'Monday' });
  say(offline, { who: 'you', at: '16:40', text: 'Design offline mode for the app. Give me options and a recommendation.' });
  say(offline, { who: 'task', at: '16:41', task: 'design', text: 'Started the design.' });
  say(offline, { who: 'day', text: 'Today' });
  say(offline, { who: 'quiet', at: '10:15', text: 'You answered “How should offline edits merge?”: last write wins, per field.' });
  say(offline, { who: 'task', at: '11:44', task: 'design', text: 'The draft is ready: offline-mode-design.html.' });
  say(offline, { who: 'dec', at: '11:44', dec: 'offline' });

  const deps = goal(dl, 'deps', { title: 'Keep dependencies current', purpose: 'No package falls more than a month behind.', kind: 'ongoing', cadence: 'Mondays at 07:00, once on', short: 'Mondays', projects: ['storefront', 'orders-api', 'mobile-app'], state: 'Proposed. 41 packages are behind across the three projects.', next: 'Your yes', keys: /\bbump\b|\bdepend|\bpackages?\b|\bupgrades?\b/ });
  rec(dl, 'deps', { goal: 'deps', t: 'Weekly dependency updates', how: 'Every Monday at 07:00', what: { k: 'task', proj: 'storefront', wf: 'dependency-updates', skill: '' }, rep: 'every', on: false, pending: true, last: 'Never ran', next: 'Monday 07:00, once on' });
  dec(dl, 'deps', { goal: 'deps', kind: 'enable', at: '08:10', q: 'Turn on weekly dependency updates?', why: 'Every Monday at 7:00 I would open one small, tested update per project. You merge them; major versions are listed, never applied.', yes: 'Turn on', confirm: 'Press again to turn it on', ev: [['See the 41 packages', 'note:deps']], h: 'deps' });
  say(deps, { who: 'day', text: 'Today' });
  say(deps, { who: 'mgr', at: '08:10', text: '41 packages are behind across your three projects. I drafted a weekly update; it stays off until you turn it on.' });
  say(deps, { who: 'dec', at: '08:10', dec: 'deps' });

  const sdk = goal(dl, 'sdk', { title: 'Upgrade the payment SDK', purpose: 'Payments run on SDK v5 before v4 is retired.', projects: ['orders-api'], state: 'Done. Merged yesterday at 17:20.', next: '', done: 'Yesterday', steps: [['Upgrade', 'done'], ['Review', 'done'], ['Merge', 'done']] });
  pr(dl, 421, { goal: 'sdk', t: 'Payments: SDK v5', proj: 'orders-api', st: 'merged', checks: 'Merged yesterday at 17:20', by: 'Delivery', size: '9 files · +230 −198', files: [{ f: 'src/payments/client.ts', s: '+120 −96', h: [['-', "import { Client } from 'pay-sdk/v4'"], ['+', "import { Client } from 'pay-sdk/v5'"]] }] });
  task(dl, 'sdk', { goal: 'sdk', t: 'Upgrade the payment SDK to v5', st: 'done', at: 'Yesterday', proj: 'orders-api', pr: 421, diffOf: 421, summary: 'Upgraded and migrated 14 call sites.' });
  say(sdk, { who: 'day', text: 'Yesterday' });
  say(sdk, { who: 'you', at: '14:55', text: 'Move payments to SDK v5 before v4 is retired.' });
  say(sdk, { who: 'task', at: '16:30', task: 'sdk', text: 'Upgraded and reviewed. Ready to merge.' });
  say(sdk, { who: 'quiet', at: '17:20', text: 'You merged #421. Goal done.' });
  sdk.lastAt = 'Yesterday'; sdk.doneIdx = 0;
  genDoneGoals(dl, 28);
  W.notes.deps = { t: '41 packages behind', lines: ['storefront: 19 (react 18.3.1 → 18.3.4, vite 5.4.2 → 5.4.11, and 17 more)', 'orders-api: 14 (stripe 16.2 → 16.12, zod 3.23.4 → 3.23.8, and 12 more)', 'mobile-app: 8 (expo-router 3.5.1 → 3.5.24, and 7 more)', 'Listed for you, never applied: react-router 6 → 7, eslint 8 → 9 (major versions).'] };
  W.notes.build013 = { t: 'What changed in 0.13', lines: ['New onboarding: two screens instead of four.', 'Cold start 1.9 s → 1.2 s.', 'Fixes the two crashes testers reported on 0.12.'] };

  const rvEvents = buildReviews();

  /* ---------- Notes: trunk-based, changes go straight to main ---------- */
  const nt = mgr('nt', { name: 'Notes', desc: 'Personal notes, records and plans', role: 'Keeps my notes in sync', color: '#2b2f45', trunk: true, projects: [['notes', 'write']], agents: { main: 'Claude Code · Opus 5.5', mainAcct: 'Personal', backup: 'Claude Code · Sonnet 5.5', backupAcct: 'Spare' }, usage: { h5: 22, week: 18 }, every: 240, checked: '12:00',
    connectors: [['Google Calendar', 'write', 'always asks first']],
    memory: ['Meeting notes go to meetings/<date>-<name>.md.', 'Action items go to todo.md with an owner and a date.', 'People pages live in people/; link every meeting to them.', 'Money goes to finance/, never into daily notes.'],
    rules: [['Push to main as soon as a task is done.', true], ['Answer quick questions and sums in the chat; write them into the notes only when I ask.', true], ['Calendar, mail and Drive changes always ask first.', 'lock']],
    handled: ['Filed the 08:00 daily brief in today’s note.', 'Linked the platform weekly to Mara’s and Tomas’s pages.', 'Fixed three broken links in projects/checkout.md.'] });
  say(nt.ws, { who: 'day', text: 'Monday' });
  say(nt.ws, { who: 'you', at: '09:12', text: 'Keep my meeting notes in sync from the transcripts folder.' });
  say(nt.ws, { who: 'mgr', at: '09:13', text: 'That is ongoing work, so it is a goal of its own. Each meeting lands on main within the hour.', link: 'meet' });
  say(nt.ws, { who: 'day', text: 'Yesterday' });
  say(nt.ws, { who: 'you', at: '18:40', text: 'Answer sums in the chat. Only write them down when I ask.' });
  say(nt.ws, { who: 'mgr', at: '18:40', text: 'Added that as a rule.' });
  const meet = goal(nt, 'meet', { title: 'Keep meeting notes current', purpose: 'Every meeting has notes, decisions and action items with owners within the hour.', kind: 'ongoing', cadence: 'When a transcript arrives', short: 'Each meeting', projects: ['notes'], state: 'Filed four meetings today. Filing the design sync now.', next: 'The design sync', keys: /\bmeeting|\btranscript|\bdesign sync|\bweekly|\b1:1\b|\baction items?/ });
  task(nt, 'ing1', { goal: 'meet', t: 'File the platform weekly', st: 'done', at: '09:40', proj: 'notes', summary: 'Notes, three decisions and three action items, linked to Mara’s and Tomas’s pages.', log: ['read transcripts/2026-11-26-platform-weekly.txt', 'write meetings/2026-11-26-platform-weekly.md', 'add 3 action items to todo.md', 'git commit && git push origin main'] });
  cm(nt, '3f1c2aa', { goal: 'meet', task: 'ing1', at: '09:41', msg: 'Platform weekly, 26 Nov', files: [{ f: 'meetings/2026-11-26-platform-weekly.md', s: '+64', isNew: true, h: [['+', '# Platform weekly · 26 Nov'], ['+', '## Decisions'], ['+', '- Ship the new checkout behind a flag on 2 Dec.'], ['+', '- Freeze the payments SDK until January.'], ['+', '## Action items'], ['+', '- [ ] Mara: share the empty-cart copy by Friday']] }, { f: 'todo.md', s: '+3', h: [['+', '- [ ] Mara: share the empty-cart copy by Friday · platform weekly'], ['+', '- [ ] Me: book the load-test window · platform weekly'], ['+', '- [ ] Tomas: draft the SDK freeze note · platform weekly']] }, { f: 'people/mara-lind.md', s: '+2', h: [['+', '- 26 Nov, platform weekly: owns the empty-cart copy.']] }] });
  task(nt, 'ing2', { goal: 'meet', t: 'File the 1:1 with Tomas', st: 'done', at: '11:05', proj: 'notes', summary: 'Notes and two follow-ups; Tomas’s page updated.', log: ['read transcripts/2026-11-26-1on1-tomas.txt', 'write meetings/2026-11-26-1on1-tomas.md', 'git commit && git push origin main'] });
  cm(nt, '8d04e19', { goal: 'meet', task: 'ing2', at: '11:06', msg: '1:1 with Tomas, 26 Nov', files: [{ f: 'meetings/2026-11-26-1on1-tomas.md', s: '+22', isNew: true, h: [['+', '# 1:1 with Tomas · 26 Nov'], ['+', '- Wants to lead the SDK freeze.'], ['+', '- Asked for a second reviewer on payments.']] }, { f: 'people/tomas-weber.md', s: '+4 −1', h: [['-', 'Focus: checkout'], ['+', 'Focus: payments SDK, checkout'], ['+', '- 26 Nov: wants to lead the SDK freeze.']] }] });
  task(nt, 'ing3', { goal: 'meet', t: 'File the design sync', st: 'running', at: '12:02', proj: 'notes', summary: 'Reading the transcript of the design sync with Mara.', log: ['read transcripts/2026-11-26-design-sync.txt'] });
  rec(nt, 'brief', { goal: 'meet', t: 'Daily notes brief', how: 'Every weekday at 08:00', what: { k: 'ask', prompt: 'Summarize today’s meetings, open action items and bills due this week.' }, rep: 'every', last: '08:00 · posted', next: 'Tomorrow at 08:00', runs: ['Today 08:00 · posted', 'Wed 08:00 · posted', 'Tue 08:00 · posted'] });
  say(meet, { who: 'day', text: 'Tuesday' }); say(meet, { who: 'rec', at: '08:00', rec: 'brief', text: 'Daily brief: two meetings, the dentist moved to 15:00, five open action items.' }); const tueB = meet.chat[meet.chat.length - 1].id;
  say(meet, { who: 'day', text: 'Wednesday' }); say(meet, { who: 'rec', at: '08:00', rec: 'brief', text: 'Daily brief: one meeting, three action items closed, the car service is due next week.' }); const wedB = meet.chat[meet.chat.length - 1].id;
  say(meet, { who: 'day', text: 'Today' });
  say(meet, { who: 'rec', at: '08:00', rec: 'brief', text: 'Daily brief: four meetings today, six open action items, the insurance bill is due Friday.' });
  nt.recs.brief.runs = [{ at: 'Today 08:00', st: 'done', text: 'Posted the brief', result: 'Daily brief: four meetings today, six open action items, the insurance bill is due Friday.', msg: meet.chat[meet.chat.length - 1].id }, { at: 'Wed 08:00', st: 'done', text: 'Posted the brief', result: 'Daily brief: one meeting, three action items closed, the car service is due next week.', msg: wedB }, { at: 'Tue 08:00', st: 'done', text: 'Posted the brief', result: 'Daily brief: two meetings, the dentist moved to 15:00, five open action items.', msg: tueB }];
  say(meet, { who: 'task', at: '09:40', task: 'ing1', text: 'Filed the platform weekly: three decisions, three action items.' });
  say(meet, { who: 'change', at: '09:41', commit: '3f1c2aa' });
  say(meet, { who: 'task', at: '11:05', task: 'ing2', text: 'Filed the 1:1 with Tomas: two follow-ups.' });
  say(meet, { who: 'change', at: '11:06', commit: '8d04e19' });
  say(meet, { who: 'task', at: '12:02', task: 'ing3', text: 'Filing the design sync.' });
  const prep = goal(nt, 'prep', { title: 'Prepare for next week’s release sync', purpose: 'A one-page summary I can read in two minutes before the call.', projects: ['notes'], state: 'Drafting the summary from the last two weeks of notes.', next: 'A summary this afternoon', keys: /\brelease sync|\bthursday|\bsummary|\bprepare/ });
  task(nt, 'sum1', { goal: 'prep', t: 'Draft the release sync summary', st: 'running', at: '11:50', proj: 'notes', summary: 'Reading 9 meeting notes since 13 Nov.', log: ['grep -l release meetings/2026-11-1*.md meetings/2026-11-2*.md', '9 notes'] });
  say(prep, { who: 'day', text: 'Today' });
  say(prep, { who: 'you', at: '11:48', text: 'Prepare me for next week’s release sync. One page.' });
  say(prep, { who: 'mgr', at: '11:49', text: 'I will read the last two weeks of notes and put one page on main.' });
  say(prep, { who: 'task', at: '11:50', task: 'sum1', text: 'Reading 9 meeting notes since 13 Nov.' });
  const loan = goal(nt, 'loan', { title: 'Plan the mortgage overpayment', purpose: 'Know whether to overpay now or monthly, and what each saves.', projects: ['notes'], state: 'Read the bank’s new schedule. Two ways to overpay, worked out.', next: 'Your call', keys: /\bmortgage|\bloan\b|\binterest|\bbank\b/ });
  task(nt, 'loan1', { goal: 'loan', t: 'Read the new loan schedule', st: 'done', at: '10:30', proj: 'notes', summary: 'Read the bank’s schedule from the attachment and updated the balance, rate and end date.', log: ['read attachments/loan-schedule-2026-11.pdf', 'update finance/mortgage.md', 'git commit && git push origin main'] });
  cm(nt, '2b9f6d3', { goal: 'loan', task: 'loan1', at: '10:31', msg: 'Mortgage: new schedule', files: [{ f: 'finance/mortgage.md', s: '+18 −6', h: [['-', 'Balance: 151,300 € · rate 6.4 %'], ['+', 'Balance: 148,200 € · rate 6.1 % from 1 Dec'], ['+', 'Ends: March 2043 (was July 2043)']] }] });
  dec(nt, 'loanq', { goal: 'loan', kind: 'question', at: '10:32', q: 'Overpay 5,000 now, or 500 a month?', why: '5,000 now saves about 6,900 in interest and ends the loan 11 months early. 500 a month saves about 9,800 but ties up cash every month.', opts: ['5,000 now', '500 a month', 'Not yet'], h: 'loanq', ev: [['Read the updated page', 'task:loan1']] });
  say(loan, { who: 'day', text: 'Today' });
  say(loan, { who: 'you', at: '10:20', text: 'The bank sent a new schedule. Work out what overpaying would do.' });
  say(loan, { who: 'task', at: '10:30', task: 'loan1', text: 'Read the new schedule: the rate drops to 6.1 % from 1 Dec.' });
  say(loan, { who: 'change', at: '10:31', commit: '2b9f6d3' });
  say(loan, { who: 'dec', at: '10:32', dec: 'loanq' });
  const hol = goal(nt, 'holiday', { title: 'Holiday request for the accountant', purpose: 'The accountant gets the request with the right dates by Monday.', projects: ['notes'], state: 'Drafted the request. One step left: a reminder on your calendar.', next: 'Your approval', keys: /\bholiday|\baccountant|\bvacation/ });
  task(nt, 'hol1', { goal: 'holiday', t: 'Draft the holiday request', st: 'done', at: '11:20', proj: 'notes', summary: 'Drafted the request with the dates from your calendar: 22 Dec to 2 Jan.', log: ['read calendar: 22 Dec – 2 Jan marked Off', 'write admin/holiday-request.md', 'git commit && git push origin main'] });
  cm(nt, '9a0e4b6', { goal: 'holiday', task: 'hol1', at: '11:21', msg: 'Holiday request draft', files: [{ f: 'admin/holiday-request.md', s: '+14', isNew: true, h: [['+', '# Holiday request'], ['+', 'Dates: 22 Dec 2026 – 2 Jan 2027 (8 working days)'], ['+', 'Send to: the accountant, by Monday']] }] });
  dec(nt, 'holcal', { goal: 'holiday', kind: 'connector', at: '11:22', q: 'Add “Send the holiday request” to your calendar, Monday 09:00?', why: 'A 15-minute reminder on your main calendar. Calendar changes always ask first.', yes: 'Add to calendar', confirm: 'Press again to add it', h: 'holcal', ev: [['Read the draft', 'task:hol1']] });
  say(hol, { who: 'day', text: 'Today' });
  say(hol, { who: 'you', at: '11:15', text: 'Draft my holiday request for the accountant and remind me to send it Monday.' });
  say(hol, { who: 'task', at: '11:20', task: 'hol1', text: 'Drafted it with the dates from your calendar.' });
  say(hol, { who: 'change', at: '11:21', commit: '9a0e4b6' });
  say(hol, { who: 'dec', at: '11:22', dec: 'holcal' });
  const rcd = goal(nt, 'recorder', { title: 'Pick a voice recorder', purpose: 'One clear pick before the Black Friday prices end on Monday.', projects: ['notes'], state: 'Compared Talkpad Mini and Notely 2 on battery, transcripts and price.', next: 'Your pick', keys: /\brecorder|\btalkpad|\bnotely|\bblack friday/ });
  task(nt, 'res1', { goal: 'recorder', t: 'Compare two voice recorders', st: 'done', at: '09:10', proj: 'notes', summary: 'Notely 2 wins on transcripts and battery; Talkpad Mini is 40 € cheaper.', log: ['read 6 reviews and both spec sheets', 'write research/voice-recorders.md', 'git commit && git push origin main'] });
  cm(nt, '4e6c8b1', { goal: 'recorder', task: 'res1', at: '09:11', msg: 'Research: voice recorders', files: [{ f: 'research/voice-recorders.md', s: '+40', isNew: true, h: [['+', '# Voice recorders · Black Friday'], ['+', '| | Notely 2 | Talkpad Mini |'], ['+', '| Battery | 30 h | 18 h |'], ['+', '| Price now | 149 € | 109 € |'], ['+', 'Pick: (yours)']] }] });
  dec(nt, 'recpick', { goal: 'recorder', kind: 'question', at: '09:12', q: 'Which one goes in the notes as the pick?', why: 'Notely 2 has better transcripts and almost twice the battery. Talkpad Mini is 40 € cheaper and smaller.', opts: ['Notely 2', 'Talkpad Mini', 'Neither, keep looking'], h: 'recpick', ev: [['Read the comparison', 'task:res1']] });
  say(rcd, { who: 'day', text: 'Today' });
  say(rcd, { who: 'you', at: '08:55', text: 'Compare the two voice recorders on sale and tell me which to get.' });
  say(rcd, { who: 'task', at: '09:10', task: 'res1', text: 'Compared them: battery, transcripts, price.' });
  say(rcd, { who: 'change', at: '09:11', commit: '4e6c8b1' });
  say(rcd, { who: 'dec', at: '09:12', dec: 'recpick' });
  const recs = goal(nt, 'records', { title: 'Keep personal records', purpose: 'Sizes, weights, warranties and other facts in one place, always current.', kind: 'ongoing', cadence: 'When you tell me', short: 'On request', projects: ['notes'], state: '12 records. Last: the office inventory, yesterday.', next: 'Whenever you tell me', keys: /\bwarrant|\binventory|\brecords?\b/ });
  task(nt, 'inv1', { goal: 'records', t: 'Update the office inventory', st: 'done', at: 'Yesterday', proj: 'notes', summary: 'Added the new desk lamp and the second monitor, with warranty dates.', log: ['update home/inventory/office.md', 'git commit && git push origin main'] });
  cm(nt, 'c45e2d8', { goal: 'records', task: 'inv1', at: '17:05', msg: 'Office inventory', files: [{ f: 'home/inventory/office.md', s: '+9 −1', h: [['+', '- Desk lamp, LX-2 · bought 25 Nov · warranty until Nov 2028'], ['+', '- Monitor, 27 inch (second) · bought 25 Nov · warranty until Nov 2029']] }] });
  say(recs, { who: 'day', text: 'Yesterday' });
  say(recs, { who: 'you', at: '17:01', text: 'Add the new desk lamp and the second monitor to the office inventory.' });
  say(recs, { who: 'task', at: '17:04', task: 'inv1', text: 'Added both, with warranty dates.' });
  say(recs, { who: 'change', at: '17:05', commit: 'c45e2d8' });
  recs.lastAt = 'Yesterday';

  /* ---------- Mobile app ---------- */
  const ma = mgr('ma', { name: 'Mobile app', role: 'Ships the phone apps', color: '#3a2a1f', projects: [['mobile-app', 'write']], agents: { main: 'Claude Code · Sonnet 5.5', mainAcct: 'Mobile CI', backup: '', backupAcct: '' }, usage: { h5: 34, week: 22 }, checked: '12:02',
    memory: ['Testers get builds on Tuesdays and Thursdays.', 'Crash symbols need the mobile-ci account.'], rules: [['Send builds to testers only after all checks pass.', true], ['Never submit to the App Store without me.', 'lock']],
    handled: ['Answered “Bump the build number?”: yes, always.', 'Closed “Retry the flaky snapshot test?”: it passed on its own.'] });
  say(ma.ws, { who: 'day', text: 'Today' });
  say(ma.ws, { who: 'mgr', at: '09:00', text: 'Thursday is a tester day. I will build 0.13 around noon and ask before sending it.', link: 'beta' });
  const beta = goal(ma, 'beta', { title: 'Ship 0.13 to testers', purpose: 'Testers get the new onboarding this week.', projects: ['mobile-app'], state: 'Building 0.13.', next: 'Checks, then your yes', steps: [['Build', 'run'], ['Checks', 'todo'], ['Send', 'todo']], keys: /\bbuild|\btesters?\b|0\.13/ });
  task(ma, 'build013', { goal: 'beta', t: 'Build 0.13 (iOS and Android)', st: 'running', at: '12:02', proj: 'mobile-app', summary: 'Building both apps and running the device checks.', log: ['eas build --platform all --profile beta', 'ios: compiling (4/7)', 'android: bundling'] });
  say(beta, { who: 'day', text: 'Today' });
  say(beta, { who: 'mgr', at: '12:01', text: 'Thursday is a tester day. Building 0.13 now; I will ask before sending it.' });
  say(beta, { who: 'task', at: '12:02', task: 'build013', text: 'Building iOS and Android.' });
  const push = goal(ma, 'push', { title: 'Notifications v2', purpose: 'Rich notifications on both platforms.', projects: ['mobile-app'], state: 'Shipped on Android. Two questions about iOS.', next: 'Your answers', steps: [['Android', 'done'], ['iOS choices', 'you'], ['Ship iOS', 'todo']], keys: /\bnotif|\bpush\b|\bios\b|\bapple/ });
  pr(ma, 88, { goal: 'push', t: 'Notifications: rich Android', proj: 'mobile-app', st: 'merged', checks: 'Merged at 11:20', by: 'Mobile app', size: '7 files · +214 −31', files: [{ f: 'android/app/src/main/java/push/RichNotification.kt', s: '+142 −18', h: [['-', '    builder.setContentText(body)'], ['+', '    builder.setStyle(NotificationCompat.BigPictureStyle().bigPicture(image))'], ['+', '    actions.forEach { builder.addAction(it.icon, it.title, it.intent) }']] }, { f: 'src/push/handlers.ts', s: '+72 −13', h: [['+', 'export function toRichPayload(n: Notification): RichPayload {'], ['+', '  return { image: n.imageUrl, actions: n.actions?.slice(0, 3) ?? [] }']] }] });
  task(ma, 'pushandroid', { goal: 'push', t: 'Rich notifications on Android', st: 'done', at: '11:30', proj: 'mobile-app', pr: 88, diff: '+214 −31', summary: 'Images and actions work on Android 12 to 15. Merged as #88.', log: ['edit RichNotification.kt, handlers.ts', 'run device tests on Android 12, 13, 14, 15  ✓', 'merged #88'], files: ma.prs[88].files });
  dec(ma, 'pushq', { goal: 'push', kind: 'question', at: '11:31', q: 'Send iOS notifications through our relay, or straight to Apple?', why: 'The relay is one path for both platforms and nothing new to run. Going straight to Apple is about 80 ms faster, but it is a second system to look after.', opts: ['Through our relay', 'Straight to Apple'], ev: [['See the Android work', 'task:pushandroid']], h: 'pushq' });
  dec(ma, 'pushq2', { goal: 'push', kind: 'question', at: '11:31', q: 'Show images on the lock screen?', why: 'Images make notifications easier to scan, but they show order photos to anyone holding the phone.', opts: ['Only after unlocking', 'Yes, always'], h: 'generic', replies: { 'Only after unlocking': 'Images will show after unlocking only.', 'Yes, always': 'Images will show on the lock screen too.' } });
  say(push, { who: 'day', text: 'Today' });
  say(push, { who: 'task', at: '11:30', task: 'pushandroid', text: 'Android is done: images and actions work on Android 12 to 15. Merged as #88.' });
  say(push, { who: 'dec', at: '11:31', dec: 'pushq' });
  say(push, { who: 'dec', at: '11:31', dec: 'pushq2' });
  const crash = goal(ma, 'crash', { title: 'Fix the cold-start crash', purpose: 'The app never crashes on first launch.', projects: ['mobile-app'], state: 'Fixed. Uploading crash symbols needs a fresh sign-in.', next: 'Your sign-in', steps: [['Reproduce', 'done'], ['Fix', 'done'], ['Symbols', 'you'], ['Verify', 'todo']], keys: /\bcrash|\bsymbols?\b/ });
  pr(ma, 91, { goal: 'crash', t: 'Fix cold-start crash', proj: 'mobile-app', st: 'open', checks: 'All checks pass', by: 'Mobile app', size: '1 file · +12 −3', files: [{ f: 'src/app/Splash.tsx', s: '+12 −3', h: [['-', "  const token = Keychain.get('session')"], ['+', "  const token = await Keychain.ready().then(() => Keychain.get('session'))"]] }] });
  task(ma, 'crashfix', { goal: 'crash', t: 'Fix the cold-start crash', st: 'done', at: '11:10', proj: 'mobile-app', pr: 91, diff: '+12 −3', summary: 'A race between the splash screen and the keychain read. Fixed and tested on 6 devices.', files: ma.prs[91].files });
  task(ma, 'symbols', { goal: 'crash', t: 'Upload crash symbols', st: 'waiting', at: '11:30', proj: 'mobile-app', summary: 'Waiting for a sign-in: the mobile-ci session expired.' });
  dec(ma, 'signin', { goal: 'crash', kind: 'signin', at: '11:30', q: 'Sign in to App Store Connect again?', why: 'The mobile-ci session expired at 11:30. Uploading the crash symbols needs it; nothing else is blocked.', yes: 'Sign in', h: 'signin' });
  say(crash, { who: 'day', text: 'Today' });
  say(crash, { who: 'task', at: '11:10', task: 'crashfix', text: 'Found it: a race between the splash screen and the keychain read. Fixed in #91.' });
  say(crash, { who: 'task', at: '11:30', task: 'symbols', text: 'Waiting: the mobile-ci session expired.' });
  say(crash, { who: 'dec', at: '11:30', dec: 'signin' });
  const store = goal(ma, 'store', { title: 'Answer app store reviews', purpose: 'Every review gets a reply within a day.', kind: 'ongoing', cadence: 'Every weekday at 10:00', short: 'Weekdays', projects: ['mobile-app'], state: 'Answered 5 reviews today with your saved replies.', next: 'Tomorrow at 10:00', keys: /\bapp store|\bratings?\b|\bstore reviews?/ });
  rec(ma, 'store', { goal: 'store', t: 'Review replies', how: 'Every weekday at 10:00', what: { k: 'ask', prompt: 'Answer new app-store reviews with my saved replies. Flag anything angry for me.' }, last: '10:00 · 5 replies', next: 'Tomorrow at 10:00', runs: ['Today 10:00 · 5 replies', 'Tue 10:00 · 3 replies'] });
  say(store, { who: 'day', text: 'Today' });
  say(store, { who: 'rec', at: '10:00', rec: 'store', text: 'Answered 5 new reviews with your saved replies. None was angry.' });

  /* ---------- Triage ---------- */
  const tb = mgr('tb', { name: 'Triage', role: 'Keeps the issue trackers tidy', color: '#1f2a3a', readOnly: true, projects: [['storefront', 'read'], ['orders-api', 'read']], agents: { main: 'Claude Code · Haiku 5.5', mainAcct: 'Work', backup: '', backupAcct: '' }, usage: { h5: 12, week: 9 }, checked: '12:00',
    memory: ['Label “needs-repro” when a bug has no steps.'], rules: [['Close duplicates without asking.', true], ['Never close a bug that has a linked pull request.', 'lock']],
    handled: ['Closed two duplicates of “Login email never arrives”.', 'Labeled 9 new issues.'] });
  say(tb.ws, { who: 'day', text: 'Yesterday' });
  say(tb.ws, { who: 'you', at: '15:30', text: 'Also look at orders-api.' });
  say(tb.ws, { who: 'mgr', at: '15:31', text: 'Added orders-api. This workspace is read only, so I label and comment there and change no code.' });
  const tidy = goal(tb, 'tidy', { title: 'Keep the issue tracker tidy', purpose: 'Every new issue is labeled and routed within a day.', kind: 'ongoing', cadence: 'Every day at 09:00', short: 'Daily', projects: ['storefront', 'orders-api'], state: 'Labeled 9 new issues and closed 2 duplicates this morning.', next: 'Tomorrow at 09:00', keys: /\blabel|\btriage|\btidy/ });
  rec(tb, 'triage', { goal: 'tidy', t: 'Daily triage', how: 'Every day at 09:00', what: { k: 'ask', prompt: 'Label new issues and close exact duplicates, with a note on each.' }, last: '09:00 · 9 labeled, 2 closed', next: 'Tomorrow at 09:00', runs: ['Today 09:00 · 9 labeled, 2 closed', 'Tue 09:00 · 6 labeled'] });
  say(tidy, { who: 'day', text: 'Today' });
  say(tidy, { who: 'rec', at: '09:00', rec: 'triage', text: 'Labeled 9 new issues and closed 2 duplicates.' });
  const stale = goal(tb, 'stale', { title: 'Clear out stale issues', purpose: 'The backlog only holds issues someone still cares about.', projects: ['storefront', 'orders-api'], state: 'Found 12 issues nobody has touched in 90 days.', next: 'Your call', steps: [['Find', 'done'], ['Decide', 'you'], ['Close', 'todo']], keys: /\bstale|\bold issues|\bbacklog/ });
  dec(tb, 'staleq', { goal: 'stale', kind: 'question', at: '09:20', q: 'Close the 12 issues nobody has touched in 90 days?', why: 'None has linked work or a reply. I would close them with a polite note; anyone can reopen.', opts: ['Yes, with a note', 'Only the 8 without labels', 'No, leave them'], h: 'staleq' });
  say(stale, { who: 'day', text: 'Today' });
  say(stale, { who: 'mgr', at: '09:20', text: 'The backlog has 12 issues nobody has touched in 90 days. I will not close anything without you.' });
  say(stale, { who: 'dec', at: '09:20', dec: 'staleq' });
  const login = goal(tb, 'login', { title: 'Find the login email bug', purpose: 'Password-reset emails arrive every time.', projects: ['storefront'], state: 'Reproducing it with three mail providers.', next: 'The cause', steps: [['Reproduce', 'run'], ['Find the cause', 'todo'], ['Hand over', 'todo']], keys: /\blogin|\bemails?\b|\breset/ });
  task(tb, 'repro', { goal: 'login', t: 'Reproduce the missing reset email', st: 'running', at: '11:50', proj: 'storefront', summary: 'Sending reset emails through three providers and comparing the logs.', agent: 'Claude Code · Haiku 5.5', log: ['send reset email via provider A, B, C', 'A: delivered · B: delivered · C: waiting'] });
  say(login, { who: 'day', text: 'Today' });
  say(login, { who: 'mgr', at: '11:45', text: 'Four people reported the reset email never arrives. Reproducing it first.' });
  say(login, { who: 'task', at: '11:50', task: 'repro', text: 'Sending reset emails through three providers.' });

  /* ---------- Docs ---------- */
  const dk = mgr('dk', { name: 'Docs site', role: 'Keeps the docs in step with the code', color: '#1f3a33', projects: [['docs-site', 'write']], agents: { main: 'Claude Code · Sonnet 5.5', mainAcct: 'Work', backup: 'Codex · gpt-5.5', backupAcct: 'Backup' }, usage: { h5: 20, week: 15 }, checked: '12:00',
    memory: ['Release notes group changes by area.'], rules: [['Update the API guide when an API pull request merges.', true], ['Never publish without me.', 'lock']], handled: ['Answered “Link the SDK migration guide?”: yes.'] });
  say(dk.ws, { who: 'day', text: 'Monday' });
  say(dk.ws, { who: 'you', at: '10:12', text: 'Keep the API guide in step with every API change.' });
  say(dk.ws, { who: 'mgr', at: '10:13', text: 'That is ongoing work, so I made it a goal of its own.', link: 'apiguide' });
  const api = goal(dk, 'apiguide', { title: 'Keep the API guide current', purpose: 'The API guide matches what the API does.', kind: 'ongoing', cadence: 'When an API pull request merges', short: 'Each API merge', projects: ['docs-site'], state: 'Updated two pages after #421 merged.', next: 'On the next API merge', keys: /\bapi\b|\bguide/ });
  pr(dk, 57, { goal: 'apiguide', t: 'Docs: payments on SDK v5', proj: 'docs-site', st: 'merged', checks: 'Merged yesterday at 18:02', by: 'Docs', size: '2 files · +40 −12', files: [{ f: 'docs/payments/charges.mdx', s: '+28 −9', h: [['-', "import { Client } from 'pay-sdk/v4'"], ['+', "import { Client } from 'pay-sdk/v5'"], ['+', 'Charges now return `status: "requires_action"` for 3-D Secure.']] }, { f: 'docs/payments/refunds.mdx', s: '+12 −3', h: [['+', 'Refunds are idempotent: send the same key to retry safely.']] }] });
  task(dk, 'apidocs', { goal: 'apiguide', t: 'Update the payments pages for SDK v5', st: 'done', at: 'Yesterday', proj: 'docs-site', pr: 57, diff: '+40 −12', summary: 'Two pages updated, examples tested.', files: dk.prs[57].files });
  say(api, { who: 'day', text: 'Yesterday' });
  say(api, { who: 'task', at: '17:40', task: 'apidocs', text: 'Updated the payments pages for SDK v5. Examples tested. Merged as #57.' });
  api.lastAt = 'Yesterday';
  const notes = goal(dk, 'notes215', { title: 'Release notes for 2.15', purpose: 'Customers learn what changed, in plain words.', projects: ['docs-site'], state: 'Collecting merged pull requests since 2.14.', next: 'A draft this afternoon', steps: [['Collect', 'run'], ['Draft', 'todo'], ['Your review', 'todo']], keys: /\brelease|\bnotes\b|2\.15/ });
  task(dk, 'collect', { goal: 'notes215', t: 'Collect changes since 2.14', st: 'running', at: '12:00', proj: 'docs-site', summary: 'Reading 38 merged pull requests.', log: ['gh pr list --state merged --search "merged:>2026-11-12"', '38 pull requests'] });
  say(notes, { who: 'day', text: 'Today' });
  say(notes, { who: 'mgr', at: '12:00', text: 'Collecting what changed since 2.14. I will bring you a draft.' });
  say(notes, { who: 'task', at: '12:00', task: 'collect', text: 'Reading 38 merged pull requests.' });

  /* ---------- the afternoon, as it happens ---------- */
  W.events = [
    { id: 'rv2331', at: T0 + 2, mgr: 'dl', fn: () => { const t = dl.tasks.rv2331; t.st = 'done'; t.at = now(); t.findings = []; t.summary = 'Clean.'; dl.goals.reviews.state = 'Six reviewed today, all clean but #424, whose fix waits on the flaky test.'; dl.goals.reviews.next = 'On the next request'; dl.recs.reviews.last = `${now()} · #2331 · clean`; dl.recs.reviews.runs[0] = `${now()} · #2331 · clean`; post(dl, 'reviews', { who: 'task', task: 'rv2331', text: '#2331 (search suggestions): clean.' }); } },
    { id: 'beta', at: T0 + 4, mgr: 'ma', fn: () => { const t = ma.tasks.build013; t.st = 'done'; t.at = now(); t.summary = 'Built and checked on 6 devices. All checks pass.'; ma.goals.beta.steps = [['Build', 'done'], ['Checks', 'done'], ['Send', 'you']]; ma.goals.beta.state = 'Built and checked. Ready to send to testers.'; ma.goals.beta.next = 'Your yes'; post(ma, 'beta', { who: 'task', task: 'build013', text: 'Built and checked on 6 devices. All checks pass.' }); ask(ma, 'beta', { id: 'send013', kind: 'approve', q: 'Send build 0.13 to testers?', why: 'All checks pass on 6 devices, and 0.12 had no crashes in a week. 214 testers would get it.', yes: 'Send', confirm: 'Press again to send it', ev: [['What changed in 0.13', 'note:build013'], ['The build', 'task:build013']], h: 'send013' }); } },
    { id: 'limit', at: T0 + 6, mgr: 'dl', fn: () => { dl.onBackup = true; dl.usage.h5 = 100; const t = dl.tasks.profile; if (t.st === 'running') { t.agent = 'Codex · gpt-5.5'; t.account = 'Backup'; } post(dl, 'search', { who: 'quiet', cfg: true, text: `The Work account ran out of tokens at ${now()}. Profiling carries on with the Backup account (Codex) until Work resets at 15:00, as set in the agent settings.` }); } },
    { id: 'handoff', at: T0 + 8, mgr: 'tb', fn: () => { const t = tb.tasks.repro; t.st = 'done'; t.at = now(); t.summary = 'Found it: when a mail provider answers 451 (try again later), the reset email is dropped instead of retried.'; t.log.push('C: 451 try again later → dropped, never retried'); tb.goals.login.steps = [['Reproduce', 'done'], ['Find the cause', 'done'], ['Hand over', 'you']]; tb.goals.login.state = 'Found the cause: a 451 from the mail provider drops the email.'; tb.goals.login.next = 'Your call on who fixes it'; post(tb, 'login', { who: 'task', task: 'repro', text: 'Found it: a 451 (try again later) from the mail provider drops the email instead of retrying.' }); ask(tb, 'login', { id: 'handoff', kind: 'handoff', q: 'Hand the fix to Delivery?', why: 'The fix is a retry in storefront’s mailer. Triage can only read storefront; Delivery can write there and already watches it.', yes: 'Hand it over', alt: 'Keep it here', ev: [['See what I found', 'task:repro']], h: 'handoff' }); } },
    { id: 'smoke', at: T0 + 10, mgr: 'dl', fn: () => smokeReport(dl) },
    { id: 'searchq', at: T0 + 12, mgr: 'dl', fn: () => { const t = dl.tasks.profile; t.st = 'done'; t.at = now(); t.summary = 'p95 is 640 ms; 61% of it is a sequential scan in products_fulltext.'; dl.goals.search.steps = [['Measure', 'done'], ['Propose', 'you'], ['Fix', 'todo'], ['Verify', 'todo']]; dl.goals.search.state = 'Measured: 61% of the time is one slow query. Two ways to fix it.'; dl.goals.search.next = 'Your call'; post(dl, 'search', { who: 'task', task: 'profile', text: 'p95 is 640 ms. 61% of it is a sequential scan in products_fulltext.' }); ask(dl, 'search', { id: 'searchq', kind: 'question', q: 'Add a search index, or cache the results?', why: 'An index brings p95 to about 210 ms and needs a migration. Caching gets to about 290 ms with no schema change, but slow searches stay slow when the cache is cold.', opts: ['Add the index', 'Cache the results'], ev: [['See the profile', 'task:profile']], h: 'searchq' }); } },
    { id: 'notes', at: T0 + 14, mgr: 'dk', fn: () => { const t = dk.tasks.collect; t.st = 'done'; t.at = now(); t.summary = 'Drafted release notes from 38 pull requests.'; t.asset = 'notes'; dk.assets.notes = { id: 'notes', goal: 'notes215', t: 'Release notes 2.15 (draft)', file: 'release-notes-2.15.md', st: 'review', task: 'collect', body: [['Checkout', 'Checkout now fits on one page. Retries can never charge a card twice.'], ['Search', 'Suggestions wait until you stop typing, so they no longer flicker.'], ['Payments', 'Payments run on the new SDK. Nothing changes for customers.'], ['Fixes', 'Saved items stay in the cart after you sign in again.']] }; dk.goals.notes215.steps = [['Collect', 'done'], ['Draft', 'done'], ['Your review', 'you']]; dk.goals.notes215.state = 'The draft is ready for you to read.'; dk.goals.notes215.next = 'Your decision'; post(dk, 'notes215', { who: 'task', task: 'collect', text: 'The draft is ready: release-notes-2.15.md, grouped by area.' }); ask(dk, 'notes215', { id: 'notesq', kind: 'review', asset: 'notes', q: 'Accept the 2.15 release notes?', why: 'Four short sections, grouped by area, in plain words. About two minutes.', yes: 'Accept them', ev: [['Open the notes', 'asset:notes']], h: 'review' }); } },
    { id: 'autoclose', at: T0 + 16, mgr: 'dl', fn: () => { dl.prs[2329].st = 'merged'; dl.prs[2329].checks = `Merged at ${now()}`; dl.handled.push(`Closed “Rebase #2329 first?” on its own: #2329 merged at ${now()}.`); post(dl, 'reviews', { who: 'quiet', text: `A question about rebasing #2329 closed itself: #2329 merged at ${now()}.` }); } },
    { id: 'store', at: T0 + 18, mgr: 'ma', fn: () => { ma.recs.store.last = `${now()} · 3 replies`; ma.recs.store.runs.unshift(`Today ${now()} · 3 replies`); ma.goals.store.state = 'Answered 8 reviews today with your saved replies.'; post(ma, 'store', { who: 'rec', rec: 'store', text: 'Three more reviews came in; answered them with your saved replies.' }); } },
    { id: 'rv2340', at: T0 + 20, mgr: 'dl', fn: () => { pr(dl, 2340, { goal: 'reviews', t: 'Cart: gift notes', proj: 'storefront', st: 'open', checks: 'Checks running', by: 'li-w', size: '5 files · +61 −8', files: [{ f: 'src/cart/GiftNote.tsx', s: '+44 −0', h: [['+', 'export function GiftNote({ value, onChange }: Props) {']] }, { f: 'src/email/OrderEmail.tsx', s: '+17 −8', h: [['+', '  <p>{order.giftNote}</p>']] }] }); task(dl, 'rv2340', { inline: [], gh: [{ who: 'li-w', at: '12:29', text: 'Gift notes are capped at 200 characters.' }], goal: 'reviews', t: 'Review #2340', st: 'running', at: now(), proj: 'storefront', pr: 2340, diffOf: 2340, summary: 'Reviewing 5 changed files.' }); dl.goals.reviews.next = 'Reviewing #2340'; post(dl, 'reviews', { who: 'task', task: 'rv2340', text: 'A review was requested on #2340 (gift notes). Reviewing.' }); } },
    { id: 'rv2340done', at: T0 + 23, mgr: 'dl', fn: () => { const t = dl.tasks.rv2340; if (!t) return; t.st = 'done'; t.at = now(); t.findings = [['imp', 'The gift note is not escaped in the order email.', 'Fixing it on the branch, as your rule says.']]; t.inline = [{ f: 'src/email/OrderEmail.tsx', l: 31, code: '<p>{order.giftNote}</p>', text: 'The gift note is customer input. Escape it before it goes into the email.', st: 'proposed' }]; t.summary = 'One real problem: the gift note is not escaped in the order email.'; task(dl, 'fx2340', { goal: 'reviews', t: 'Fix review findings on #2340', st: 'running', at: now(), proj: 'storefront', pr: 2340, summary: 'Escaping the gift note in the order email.', diff: '+3 −1', files: [{ f: 'src/email/OrderEmail.tsx', s: '+3 −1', h: [['-', '  <p>{order.giftNote}</p>'], ['+', '  <p>{escapeHtml(order.giftNote)}</p>']] }] }); post(dl, 'reviews', { who: 'task', task: 'rv2340', text: '#2340: one real problem, the gift note is not escaped in the order email.' }); post(dl, 'reviews', { who: 'quiet', text: 'Started a fix without asking: your rule says to fix important findings.' }); dl.goals.reviews.next = 'Fixing #2340'; } },
    { id: 'nt-ingest', at: T0 + 3, mgr: 'nt', fn: () => { const t = nt.tasks.ing3; Object.assign(t, { st: 'done', at: now(), summary: 'Notes and two decisions. Two action items have no owner yet.' }); t.log.push('write meetings/2026-11-26-design-sync.md', 'update projects/checkout.md and todo.md', 'git commit && git push origin main'); post(nt, 'meet', { who: 'task', task: 'ing3', text: 'Filed the design sync. Two action items have no owner yet.' }); landCommit(nt, 'meet', { task: 'ing3', msg: 'Design sync, 26 Nov', files: [{ f: 'meetings/2026-11-26-design-sync.md', s: '+48', isNew: true, h: [['+', '# Design sync with Mara · 26 Nov'], ['+', '## Decisions'], ['+', '- The empty cart shows two suggestions, not four.'], ['+', '- Keep the badge count; QA checks it after reload.'], ['+', '## Action items'], ['+', '- [ ] ?: update the empty-cart copy'], ['+', '- [ ] ?: check the cart badge with QA']] }, { f: 'projects/checkout.md', s: '+5 −2', h: [['-', 'Empty cart: four suggestions'], ['+', 'Empty cart: two suggestions (design sync, 26 Nov)']] }, { f: 'todo.md', s: '+2', h: [['+', '- [ ] ?: update the empty-cart copy · design sync'], ['+', '- [ ] ?: check the cart badge with QA · design sync']] }] }); const g = nt.goals.meet; g.state = 'Filed five meetings today. Two action items need an owner.'; g.next = 'Your answers'; ask(nt, 'meet', { id: 'own1', kind: 'question', q: 'Who takes “Update the empty-cart copy”?', why: 'Nobody took it in the design sync. Mara wrote the copy it replaces.', opts: ['Me', 'Mara', 'Leave it open'], h: 'owner', item: 'update the empty-cart copy' }); ask(nt, 'meet', { id: 'own2', kind: 'question', q: 'Who takes “Check the cart badge with QA”?', why: 'It came up at the end with no name on it. Ines runs QA this week.', opts: ['Me', 'Ines', 'Leave it open'], h: 'owner', item: 'check the cart badge with QA' }); } },
    { id: 'nt-prep', at: T0 + 13, mgr: 'nt', fn: () => { const t = nt.tasks.sum1; Object.assign(t, { st: 'done', at: now(), summary: 'One page from 9 meeting notes: what ships, what slipped, who to ask.' }); t.log.push('write meetings/2026-12-03-release-sync-prep.md', 'git commit && git push origin main'); post(nt, 'prep', { who: 'task', task: 'sum1', text: 'The page is on main.' }); landCommit(nt, 'prep', { task: 'sum1', msg: 'Prep for the release sync', files: [{ f: 'meetings/2026-12-03-release-sync-prep.md', s: '+31', isNew: true, h: [['+', '# Release sync · Thu 3 Dec · prep'], ['+', '- Ships: one-page checkout behind a flag on 2 Dec.'], ['+', '- Slipped: refund webhooks, waiting on the flaky test.'], ['+', '- Ask Tomas: the SDK freeze note.']] }] }); post(nt, 'prep', { who: 'mgr', text: 'In short: checkout ships behind a flag on 2 Dec; refund webhooks slipped a week; ask Tomas about the SDK freeze.' }); const g = nt.goals.prep; g.state = 'The page is on main. One question about the risks.'; g.next = 'Your call'; ask(nt, 'prep', { id: 'risks', kind: 'question', q: 'Add the two open risks from the platform weekly?', why: 'The load-test window is not booked, and the SDK freeze has no owner yet. It makes the page a little longer.', opts: ['Yes, add them', 'No, keep it short'], h: 'risks' }); } },
  ];
  W.events.push(...rvEvents);
  W.events.sort((a, b) => a.at - b.at);
  return W;
}
const DAYN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function pastDays(n, weekdaysOnly) { const out = []; const d = new Date(2026, 10, 26); let k = 0; while (out.length < n) { d.setDate(d.getDate() - 1); k++; if (weekdaysOnly && (d.getDay() === 0 || d.getDay() === 6)) continue; out.push(k === 1 ? 'Yesterday' : `${DAYN[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}`); } return out; }
function genReviews(m, n) {
  const store = ['Cart: coupon field', 'Search: typo tolerance', 'Checkout: address autocomplete', 'Catalog: lazy-load images', 'Account: delete my data', 'Wishlist: share link', 'Product page: size guide', 'Header: sticky on scroll', 'Search: recent searches', 'Checkout: gift wrap option', 'Catalog: sort by rating', 'Account: order history filters', 'Product page: zoom on hover', 'Cart: undo remove', 'Footer: newsletter signup', 'Search: no-results suggestions', 'Checkout: save card for later', 'Catalog: filter chips', 'Account: two-step sign-in', 'Product page: delivery estimate', 'Cart: quantity stepper', 'Search: keyboard navigation', 'Checkout: postcode lookup', 'Catalog: compare products', 'Account: address book', 'Product page: video gallery', 'Cart: mini cart preview', 'Search: highlight matches', 'Checkout: order notes', 'Catalog: infinite scroll', 'Account: email preferences', 'Product page: back-in-stock alert', 'Cart: tax breakdown', 'Search: voice input', 'Checkout: express pay buttons', 'Catalog: breadcrumbs', 'Account: download invoices', 'Product page: reviews summary', 'Cart: keep across devices', 'Checkout: guest sign-up'];
  const api = ['Orders: export to CSV', 'Refunds: partial amounts', 'Shipping: weight rounding', 'Admin: audit log filter', 'Emails: unsubscribe footer', 'Payments: idempotent capture', 'Orders: pagination cursor', 'Webhooks: signature check', 'Inventory: reserve on checkout', 'Invoices: VAT rounding', 'Orders: cancel window', 'Refunds: notify the warehouse', 'Payments: 3-D Secure fallback', 'Shipping: carrier timeouts', 'Admin: bulk status update', 'Orders: idempotent create', 'Inventory: nightly reconcile', 'Emails: template versions', 'Webhooks: dead-letter queue', 'Invoices: credit notes', 'Payments: currency rounding', 'Orders: search by email', 'Shipping: label reprint', 'Admin: rate limits'];
  const imps = ['An unchecked null on a payment path.', 'A missing index makes the query scan every order.', 'Customer input reaches an email unescaped.', 'A retry without backoff can flood the provider.', 'The migration drops a column that is still read.', 'A race lets two requests reserve the same item.'];
  const nits = ['A stray console.log.', 'A variable name that misleads.', 'A test name that does not say what it checks.', 'A comment that repeats the code.'];
  const who = ['ana-m', 'kai-r', 'li-w', 'sam-o', 'joa-p', 'ren-t'];
  const days = pastDays(Math.ceil(n / 6) + 1, true);
  const taken = new Set(['2318', '2326', '2327', '2329', '2331', '2340', '2345', '421', '424']);
  const nums = []; let sf = 2325, oa = 420, si = 0, ai = 0;
  for (let i = 0; i < n; i++) { const st = i % 3 !== 0; let num; do { num = st ? sf-- : oa--; } while (taken.has(String(num))); nums.push([num, st, st ? store[si++ % store.length] : api[ai++ % api.length]]); }
  const hist = [];
  for (let i = n - 1; i >= 0; i--) {
    const [num, st, title] = nums[i]; const r = (i * 37 + 11) % 100;
    const sev = r < 4 ? 'imp' : r < 15 ? 'nit' : 'ok';
    const day = days[Math.floor(i / 6)]; const at = hm(17 * 60 + 40 - (i % 6) * 82 - ((i * 13) % 37));
    const area = title.split(':')[0].toLowerCase().replace(/\s+/g, '-'); const a = 20 + ((i * 7) % 180), dd = 3 + ((i * 3) % 60);
    const imp = imps[i % imps.length], nit = nits[i % nits.length];
    pr(m, num, { goal: 'reviews', t: title, proj: st ? 'storefront' : 'orders-api', st: 'merged', checks: `Merged ${day === 'Yesterday' ? 'yesterday' : day}`, by: who[i % who.length], size: `${2 + (i % 7)} files · +${a} −${dd}`, files: [{ f: `src/${area}/${st ? 'index.ts' : 'handler.ts'}`, s: `+${a} −${dd}`, h: [['+', `// ${title.split(': ')[1]}`]] }] });
    task(m, 'h' + num, { goal: 'reviews', t: `Review #${num}`, st: 'done', at, day, proj: st ? 'storefront' : 'orders-api', pr: num, diffOf: num, summary: sev === 'ok' ? 'Clean.' : sev === 'nit' ? `One nit, skipped: nits only when you ask. ${nit}` : `One real problem, fixed on the branch: ${lc(imp)}`, findings: sev === 'ok' ? [] : sev === 'nit' ? [['nit', nit, 'Skipped: nits only when you ask.']] : [['imp', imp, 'Fixed on the branch, as your rule says.']], inline: [], gh: [], log: [`$ review #${num}`, sev === 'ok' ? 'no findings' : sev === 'nit' ? 'nit: ' + lc(nit) : 'important: ' + lc(imp)] });
    hist.unshift(sev === 'ok' ? 'p' : sev === 'nit' ? 'n' : 'f');
  }
  [[2326, '08:05', 'Search: empty state copy'], [2327, '08:40', 'Product page: stock badge']].forEach(([num, at, title]) => {
    pr(m, num, { goal: 'reviews', t: title, proj: 'storefront', st: 'merged', checks: 'Merged today', by: num === 2326 ? 'sam-o' : 'ana-m', size: '3 files · +41 −7', files: [{ f: `src/${title.split(':')[0].toLowerCase().replace(/\s+/g, '-')}/index.ts`, s: '+41 −7', h: [['+', `// ${title.split(': ')[1]}`]] }] });
    task(m, 'h' + num, { goal: 'reviews', t: `Review #${num}`, st: 'done', at, proj: 'storefront', pr: num, diffOf: num, summary: 'Clean.', findings: [], inline: [], gh: [], log: [`$ review #${num}`, 'no findings'] });
  });
  return hist;
}
function genDoneGoals(m, n) {
  const titles = ['Ship saved carts', 'Fix the coupon rounding', 'Move images to the CDN', 'Speed up the product page', 'Add Apple Pay', 'Clean up feature flags', 'Upgrade to Node 22', 'Fix the cart badge on Safari', 'Translate checkout to German', 'Add order export to CSV', 'Retry failed webhooks', 'Cut 2.14', 'Make the header sticky', 'Fix the search typo tolerance', 'Add wishlist sharing', 'Remove the old payment form', 'Lazy-load the catalog', 'Fix address autocomplete', 'Add gift wrap', 'Reduce the bundle size', 'Fix flaky login test', 'Add delivery estimates', 'Ship the size guide', 'Audit accessibility on checkout', 'Upgrade React', 'Add back-in-stock alerts', 'Fix tax rounding', 'Cut 2.13', 'Add guest checkout', 'Fix the 404 page'];
  const days = pastDays(60, true);
  for (let i = 0; i < n; i++) {
    const day = days[Math.min(days.length - 1, 1 + Math.floor(i * 1.9))]; const t = titles[i % titles.length];
    const g = goal(m, 'dn' + i, { title: t, purpose: 'Finished earlier.', projects: [i % 3 ? 'storefront' : 'orders-api'], state: i % 4 === 0 ? 'Done: merged and watched for an hour.' : i % 4 === 1 ? 'Done: you marked it as done.' : 'Done: merged, checks green.', next: '', done: day, doneIdx: 1 + Math.floor(i * 1.9), kind: i % 7 === 3 ? 'ongoing' : 'once', lastAt: day });
    say(g, { who: 'day', text: day }); say(g, { who: 'mgr', at: hm(10 * 60 + (i * 37) % 420), text: `${g.state.replace('Done: ', 'Done. ')}` });
  }
}
function genNightly(m, n) {
  const days = pastDays(n, false); const hist = []; const bad = new Set([3, 11, 19, 34, 52, 77, 90]);
  for (let i = n - 1; i >= 0; i--) {
    const fail = bad.has(i); const day = days[i]; const dd = day === 'Yesterday' ? '25 Nov' : day.split(' ').slice(1).join(' ');
    task(m, 'n' + i, { goal: 'green', t: `Nightly tests · ${dd}`, st: fail ? 'failed' : 'done', at: hm(2 * 60 + 10 + (i % 6)), day, proj: 'storefront', summary: fail ? '211 of 212 tests passed. A flaky test failed, then passed on the retry.' : 'All 212 tests passed.', log: ['run e2e (212 specs)', fail ? '1 failed, passed on retry' : '212 passed'] });
    hist.unshift(fail ? 'f' : 'p');
  }
  return hist;
}
const recCount = (m, r) => (r.match ? goalTasks(m, r.goal).filter((t) => r.match.test(t.t)).length : r.total || 0);
const streak = (h) => `<span class="streak" title="The last ${Math.min(30, h.length)} runs, newest on the right">${h.slice(0, 30).reverse().map((x) => `<i class="s-${x}"></i>`).join('')}</span>`;
function smokeReport(m) { const r = m.recs.smoke; r.last = `${now()} · 38 checks passed`; r.runs.unshift(`${now()} · passed`); if (r.hist) r.hist.unshift('p'); if (r.total) r.total++; post(m, 'green', { who: 'rec', rec: 'smoke', text: 'Smoke test passed: 38 checks in 41 seconds.' }); }

/* ============================== state ============================== */
function freshState() { return { mgr: 'dl', view: 'home', goal: null, tab: 'chat', sub: '', drawer: [], modal: null, menu: null, palette: false, pq: '', psel: 0, toasts: [], auto: true, armed: null, respNote: null, toBottom: false, forceBottom: false, scn: null, scnDone: false, scnFresh: false, nm: null, nmError: '', doneFold: true, moreNeeds: false, composeHint: '', scrollDone: false, flags: {}, pList: false, pws: false, ptab: 'manager', panel: true, sideDone: false, pnlQ: '', addJob: null, jobName: '', jobEvery: 0, first: null, firstErr: '', rvOpen: {}, rvWhy: {}, rvV1: {}, rvEdit: null, rvOwn: null, rvJump: null }; }

/* ============================== derived ============================== */
const RANK = { close: 4, connector: 0, merge: 0, approve: 0, job: 0, signin: 1, failure: 2, handoff: 3, question: 3, split: 3, go: 3, review: 4, enable: 5 };
const byAt = (a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
/* How merges are proposed (2 Dec): a full card, a chip, or not at all; set per workspace, overridden per goal. */
const openDecs = (m, gid) => Object.values(m.decs).filter((d) => d.state === 'open' && (gid === undefined || d.goal === gid) && !(d.kind === 'merge' && m.proposeMerges === false)).sort(byAt);
const loudDecs = (m, gid) => openDecs(m, gid).filter((d) => !d.quiet);
const needsMgr = (m) => loudDecs(m).length > 0;
const goalNeeds = (m, gid) => loudDecs(m, gid).length > 0;
const unreadMgr = (m) => m.ws.unread || m.gorder.some((g) => m.goals[g].unread);
const LIVE = ['running', 'waiting', 'queued'];
const running = (m, gid) => Object.values(m.tasks).filter((t) => t.goal === gid && LIVE.includes(t.st));
const goalTasks = (m, gid) => Object.values(m.tasks).filter((t) => t.goal === gid);
const goalRecs = (m, gid) => Object.values(m.recs).filter((r) => r.goal === gid && !r.merged);
const activeGoals = (m) => m.gorder.filter((g) => !m.goals[g].done);
const doneGoals = (m) => m.gorder.filter((g) => m.goals[g].done);
const taskFiles = (m, t) => t.files || (t.diffOf && m.prs[t.diffOf] ? m.prs[t.diffOf].files : []);
const taskStat = (m, t) => t.diff || (t.diffOf && m.prs[t.diffOf] ? ((m.prs[t.diffOf].size || '').split(' · ')[1] || '') : '');
function taskForPr(m, n) { const ts = Object.values(m.tasks).filter((t) => String(t.pr) === String(n) || String(t.diffOf) === String(n)); const rev = ts.filter((t) => String(t.diffOf) === String(n)); return (rev.length ? rev : ts.filter((t) => taskFiles(m, t).length)).slice(-1)[0] || ts.slice(-1)[0]; }
function needHeads(m) { const gids = [...new Set(loudDecs(m).map((d) => d.goal))]; return gids.map((gid) => loudDecs(m, gid)[0]).sort((a, b) => ((RANK[a.kind] ?? 3) - (RANK[b.kind] ?? 3)) || byAt(a, b)); }
/* Round 3e: what needs you is always named by the goal that asks (the workspace chat counts as one). */
function askingGoals(m) { return needHeads(m).map((d) => G(m, d.goal)).filter(Boolean); }
function mgrLine(m) {
  if (m.starting) return 'Getting started…';
  if (m.sleeping) return `Out of tokens · sleeps ${m.sleeping}`;
  if (m.paused) return `Paused ${m.paused}`;
  const asking = askingGoals(m);
  if (asking.length) return asking.length === 1 ? `“${cut(asking[0].title, 30)}” asks you` : `“${cut(asking[0].title, 24)}” and ${word(asking.length - 1, true)} more ask you`;
  const rn = m.overlaps || Object.values(m.recs).some((r) => r.week) ? needCount(m) : 0;
  if (rn) return `${word(rn)} ${rn === 1 ? 'routine thing' : 'routine things'} to look at`;
  return Object.values(m.tasks).some((t) => t.st === 'running') ? 'Working' : 'All quiet';
}
const CHIP = { ready: ['success', 'check-c', 'Ready to merge'], 'checks-pending': ['pending', '', 'Checks running'], 'checks-failing': ['danger', 'x-c', 'Checks failing'], 'review-required': ['info', 'pr', 'Waiting for review'], merged: ['merged', 'merge', 'Merged'] };
function prStatus(p) { if (p.st === 'merged') return 'merged'; const c = (p.checks || '').toLowerCase(); if (/fail|blocked/.test(c)) return 'checks-failing'; if (/running/.test(c)) return 'checks-pending'; if (/pass/.test(c)) return 'ready'; return 'review-required'; }
function prChip(p) {
  const [tone, icon, label] = CHIP[prStatus(p)];
  return `<button class="chip-ref t-${tone}" data-act="toast" data-v="In cezar this opens #${p.n} on GitHub." title="Pull request #${p.n} · ${label} · ${esc(p.checks)}" aria-label="Open pull request #${p.n}, ${esc(label)}">${icon ? I(icon) : '<span class="pdot"></span>'}#${p.n}${I('ext')}</button>`;
}
/* Bare pull request numbers in text become cezar's PR chip (3 Dec: "212 should be our chip"). */
function prByN(n) { for (const id of W.morder) { const p = W.mgrs[id].prs[n]; if (p) return p; } return null; }
function refText(text) {
  return esc(text || '').replace(/(^|[\s(“"'])#(\d{3,5})\b/g, (s, pre, n) => { const p = prByN(n); return pre + (p ? prChip(p) : `<button class="chip-ref t-neutral" data-act="toast" data-v="In cezar this opens #${n} on GitHub." title="Pull request #${n}" aria-label="Open pull request #${n}">${I('pr')}#${n}${I('ext')}</button>`); });
}
const assetChip = (a) => `<button class="chip-ref t-neutral" data-act="ev" data-v="asset:${a.id}" title="${esc(a.t)}" aria-label="Open ${esc(a.file)}">${I('file')}${esc(a.file)}</button>`;
function sumStat(files) { let a = 0, r = 0; files.forEach((f) => { const pa = /\+(\d+)/.exec(f.s), pr2 = /[−-](\d+)/.exec(f.s); if (pa) a += +pa[1]; if (pr2) r += +pr2[1]; }); return r ? `+${a} −${r}` : `+${a}`; }
function invStat(s) { const pa = /\+(\d+)/.exec(s), pr2 = /[−-](\d+)/.exec(s); const a = pa ? +pa[1] : 0, r = pr2 ? +pr2[1] : 0; return r ? `+${r} −${a}` : `−${a}`; }
function commitChip(c) { return `<button class="chip-ref ${c.reverted ? 't-closed' : 't-neutral'}" data-act="toast" data-v="In cezar this opens commit ${c.sha} on GitHub." title="Commit ${c.sha} on main · ${esc(c.msg)}${c.reverted ? ' · reverted' : ''}" aria-label="Open commit ${c.sha}">${I('commit')}${c.sha}${I('ext')}</button>`; }
const diffBlock = (f) => `<div class="diff"><div class="fh"><span>${esc(f.f)}</span><span>${f.isNew ? 'new · ' : ''}${esc(f.s)}</span></div>${f.h.map(([s, l]) => `<div class="ln ${s === '+' ? 'a' : s === '-' ? 'd' : ''}"><span class="s">${s}</span>${esc(l)}</div>`).join('')}</div>`;
const isReview = (t) => /^(re-)?review #/i.test(t.t);
/* Pinned at the top of the panel: tasks that change code. A review changes none (round 3). */
const isCode = (m, t) => !isReview(t) && !t.draft && !!(t.pr || t.commit || t.diff || (t.files && t.files.length));
const ALLKNOWN = ['storefront', 'orders-api', 'mobile-app', 'docs-site', 'billing-api', 'admin-web'];
function verdict(t) {
  if (t.draft) return draftVerdict(t);
  if (LIVE.includes(t.st)) return { tone: 'run', short: 'Reviewing', long: 'Reviewing now. The result will be here.' };
  const f = t.findings || []; const imp = f.filter((x) => x[0] === 'imp').length, nit = f.filter((x) => x[0] === 'nit').length;
  if (!imp && !nit) return { tone: 'ok', short: 'Clean', long: 'Clean: no findings.' };
  const parts = []; if (imp) parts.push(`${word(imp)} important ${imp === 1 ? 'finding' : 'findings'}`); if (nit) parts.push(`${word(nit, !!imp)} ${nit === 1 ? 'nit' : 'nits'}`);
  return { tone: imp ? 'bad' : 'nit', short: imp ? `${imp} important` : `${nit} ${nit === 1 ? 'nit' : 'nits'}`, long: parts.join(', ') + '.' };
}
const vdPill = (t) => { const v = verdict(t); return `<span class="vd v-${v.tone}">${esc(v.short)}</span>`; };
function cm(m, sha, o) { m.commits[sha] = Object.assign({ sha, reverted: false, revertOf: null, task: null }, o); if (o.task && m.tasks[o.task]) Object.assign(m.tasks[o.task], { commit: sha, files: o.files, diff: sumStat(o.files) }); return m.commits[sha]; }
function landCommit(m, gid, o) {
  const sha = id8(m.id + ':' + (++W.seq) + ':' + o.msg).slice(0, 7);
  const c = cm(m, sha, { goal: gid, task: o.task || null, msg: o.msg, at: now(), files: o.files, revertOf: o.revertOf || null });
  post(m, gid, { who: 'change', commit: sha });
  return c;
}

/* ============================== world mutations ============================== */
function post(m, gid, msg) {
  const g = G(m, gid);
  if (!g) return;
  const at = msg.at || now();
  const last = g.chat[g.chat.length - 1];
  if (msg.who === 'task' && last && last.who === 'task' && last.task === msg.task) Object.assign(last, msg, { at });
  else g.chat.push(Object.assign({ id: 'c' + (++W.seq) }, msg, { at }));
  g.lastAt = at;
  const here = S && S.mgr === m.id && (gid === '__ws' ? wsChatShown() : S.view === 'goal' && S.goal === gid);
  const loud = !['you', 'quiet', 'day'].includes(msg.who);
  if (here) { if (gid === '__ws' || S.tab === 'chat') S.toBottom = true; else if (loud) g.tabNew = true; }
  else if (loud) g.unread = true;
}
/* Propose merges off (F5): open merge proposals are withdrawn at once and none are asked; switching it back on
 * resurrects nothing, the manager may propose again on its next turn. */
function withdrawMerges(m) {
  const hit = new Set();
  Object.values(m.decs).forEach((d) => { if (d.state === 'open' && d.kind === 'merge') { d.state = 'withdrawn'; d.answer = 'Withdrawn: merge proposals are off'; hit.add(d.goal); } });
  hit.forEach((gid) => { const g = G(m, gid); if (g && !openDecs(m, gid).length) g.qDone = 0; });
  if (S.armed && m.decs[S.armed] && m.decs[S.armed].state === 'withdrawn') S.armed = null;
  return hit.size;
}
function ask(m, gid, d) {
  const dd = Object.assign({ state: 'open', goal: gid, at: now(), ev: [] }, d, { anim: true });
  if (dd.kind === 'merge' && m.proposeMerges === false) { dd.state = 'withdrawn'; dd.answer = 'Not proposed: merge proposals are off'; m.decs[dd.id] = dd; return dd; }
  m.decs[dd.id] = dd;
  post(m, gid, { who: 'dec', dec: dd.id });
  return dd;
}
function toast(text) { const id = ++toastSeq; S.toasts.unshift({ id, mgr: S.mgr, goal: S.goal, text, kind: 'info' }); S.toasts = S.toasts.slice(0, 2); const ep = epoch; setTimeout(() => { if (ep !== epoch) return; S.toasts = S.toasts.filter((t) => t.id !== id); render(); }, 5000); }
function later(ms, fn) { const ep = epoch; setTimeout(() => { if (ep !== epoch) return; fn(); render(); }, ms); }
function newGoal(m, title, o) {
  const id = 'g' + (++W.seq);
  const g = Object.assign({ id, mgr: m.id, title, purpose: 'From your message.', kind: 'once', chat: [{ id: 'c' + (++W.seq), who: 'day', text: 'Today' }], unread: false, tabNew: false, lastAt: now(), autonomy: '', notify: '', paused: false, done: '', steps: [['Plan', 'run'], ['Do', 'todo'], ['Check', 'todo']], projects: [m.projects[0][0]], state: 'Planning the first step.', next: 'A plan, in a minute', keys: keysFrom(title), qDone: 0 }, o);
  m.goals[id] = g;
  m.gorder.unshift(id);
  return g;
}
function stepTo(g, from, to) { if (!g || !g.steps) return; const i = g.steps.findIndex(([, s]) => s === from); if (i >= 0) g.steps[i][1] = to; }
function bumpQ(m, gid) { const g = G(m, gid); if (g) g.qDone = loudOrAll(m, gid).length ? (g.qDone || 0) + 1 : 0; }
const loudOrAll = (m, gid) => openDecs(m, gid);
function workThenMerge(m, gid, spec) {
  const g = m.goals[gid];
  if (g.steps && !g.steps.some(([, s]) => s === 'run')) { const i = g.steps.findIndex(([, s]) => s !== 'done'); if (i >= 0) g.steps[i][1] = 'run'; }
  later(800, () => { task(m, spec.tid, { goal: gid, t: spec.t, st: 'running', at: now(), proj: g.projects[0], summary: spec.run, log: ['started in a fresh worktree'] }); post(m, gid, { who: 'task', task: spec.tid, text: spec.run }); g.state = spec.run; g.next = 'A pull request'; });
  later(9500, () => {
    const t = m.tasks[spec.tid]; if (!t || t.st !== 'running') return;
    pr(m, spec.prn, { goal: gid, t: spec.prt, proj: g.projects[0], st: 'open', checks: 'All checks pass', by: m.name, size: `${spec.files.length} files · ${spec.diff}`, tasks: [spec.tid], files: spec.files });
    Object.assign(t, { st: 'done', at: now(), summary: spec.done, pr: spec.prn, diff: spec.diff, files: spec.files });
    t.log.push('tests pass', `opened #${spec.prn}`);
    post(m, gid, { who: 'task', task: spec.tid, text: spec.done });
    if (g.steps) g.steps = g.steps.map(([l], i, a) => [l, i < a.length - 1 ? 'done' : 'you']);
    g.state = spec.done; g.next = 'Your merge';
    ask(m, gid, { id: 'mg' + spec.prn, kind: 'merge', q: `Merge “${spec.prt}” (#${spec.prn})?`, why: 'Reviewed by a second task: clean. All checks pass.', yes: 'Merge', confirm: 'Press again to merge into main', ev: [['See the changes', 'diff:' + spec.prn]], h: 'mergeGeneric', pr: spec.prn });
  });
}

/* ============================== decision handlers ============================== */
const H = {
  /* Goal tracking (comment 3): the manager proposes closing once the goal's outcome is met. */
  closeGoal(m, d) { const g = m.goals[d.goal]; g.done = `Today ${now()}`; g.state = d.doneState || 'Done: the outcome is reached.'; g.next = ''; later(500, () => post(m, d.goal, { who: 'mgr', text: 'Marked as done. Reopen it here any time.' })); S.flags.closedOnProposal = true; },
  merge2318(m, d) {
    const g = m.goals.checkout;
    later(900, () => { m.prs[2318].st = 'merged'; m.prs[2318].checks = `Merged at ${now()}`; g.steps = g.steps.map(([l]) => [l, 'done']); g.state = 'Merged. Watching checkout in production for an hour.'; g.next = 'Watch production'; post(m, 'checkout', { who: 'mgr', text: `${gh(d) ? 'Saw #2318 merged on GitHub.' : 'Merged #2318 into main.'} I will watch checkout in production for an hour, then close this goal.` }); });
    later(9000, () => { g.done = `Today ${now()}`; g.state = 'Done. Merged, with no errors in production.'; g.next = ''; post(m, 'checkout', { who: 'mgr', text: 'No errors and no double charges in production. This goal is done.' }); });
  },
  merge2318reject(m) {
    const g = m.goals.checkout;
    g.steps = [['Review', 'done'], ['Fix', 'done'], ['Your notes', 'run'], ['Merge', 'todo']]; g.state = 'Working on your notes before the merge.'; g.next = 'Another review';
    later(1000, () => { task(m, 'notes2318', { goal: 'checkout', t: 'Address your notes on #2318', st: 'running', at: now(), proj: 'storefront', pr: 2318, summary: 'Working through your notes.', log: ['read your note'] }); post(m, 'checkout', { who: 'mgr', text: 'Understood. Working on it now; I will ask again once it is reviewed.' }); post(m, 'checkout', { who: 'task', task: 'notes2318', text: 'Working through your notes on #2318.' }); });
    later(11000, () => { const t = m.tasks.notes2318; Object.assign(t, { st: 'done', at: now(), summary: 'Addressed your notes in one commit and reviewed it again: clean.', diff: '+6 −98', files: [{ f: 'src/checkout/legacy/ (3 files)', s: '+0 −98', h: [['-', 'export function CheckoutStepOne() {']] }, { f: 'src/checkout/legacy/README.md', s: '+6 −0', h: [['+', 'The legacy steps are removed in #2341, after this one merges.']] }] }); post(m, 'checkout', { who: 'task', task: 'notes2318', text: 'Addressed in one commit and reviewed again: clean.' }); g.steps = [['Review', 'done'], ['Fix', 'done'], ['Your notes', 'done'], ['Merge', 'you']]; g.state = 'Your notes are addressed and reviewed. Ready to merge.'; g.next = 'Your merge'; ask(m, 'checkout', { id: 'merge2318b', kind: 'merge', q: 'Merge the checkout redesign now?', why: 'Your notes are addressed in one commit, and the new review is clean. All 14 checks pass.', yes: 'Merge', confirm: 'Press again to merge into main', ev: [['See the changes', 'diff:2318'], ['What changed for your notes', 'task:notes2318']], h: 'merge2318', pr: 2318 }); });
  },
  sendBack(m, d) {
    const g = G(m, d.goal); const n = d.pr; const tid = 'sb' + (++W.seq);
    later(900, () => { task(m, tid, { goal: d.goal, t: `Address your notes on #${n}`, st: 'running', at: now(), proj: (m.prs[n] || {}).proj || g.projects[0], pr: n, summary: 'Working through your notes.' }); post(m, d.goal, { who: 'mgr', text: 'Understood. Working on your note; I will ask again once it is reviewed.' }); post(m, d.goal, { who: 'task', task: tid, text: 'Working through your notes.' }); });
    later(9000, () => { const t = m.tasks[tid]; if (!t) return; Object.assign(t, { st: 'done', at: now(), summary: 'Addressed your notes and reviewed again: clean.', diff: '+9 −3', files: [{ f: 'review-notes.patch', s: '+9 −3', h: [['+', '// your note, addressed']] }] }); post(m, d.goal, { who: 'task', task: tid, text: t.summary }); ask(m, d.goal, { id: d.id + 'b', kind: 'merge', q: d.q, why: 'Your notes are addressed and the new review is clean.', yes: 'Merge', confirm: d.confirm, ev: d.ev, h: d.h, pr: d.pr }); });
  },
  decline(m, d) { const g = G(m, d.goal); later(800, () => { post(m, d.goal, { who: 'mgr', text: 'Understood. I will hold off and keep your note in mind.' }); if (d.h === 'deps') { const r = m.recs.deps; r.pending = false; r.on = false; } if (g && g.state !== undefined && d.goal !== '__ws') { g.state = 'On hold: you said not yet.'; g.next = ''; stepTo(g, 'you', 'todo'); } }); },
  flaky(m, d, label) {
    const g = m.goals.flaky;
    if (/^no\b/i.test(label)) { g.done = `Today ${now()}`; g.steps = [['Investigate', 'done'], ['Decide', 'done'], ['Report', 'done']]; g.state = 'Kept it blocking, as you asked, and reported the sandbox problem to the payments team.'; g.next = ''; later(800, () => post(m, 'flaky', { who: 'mgr', text: 'Keeping it blocking. I reported the sandbox timeouts to the payments team and closed this goal.' })); return; }
    const longer = /timeout|longer|try/i.test(label);
    const spec = longer ? { id: 'timeouts', t: 'Re-run with 60 s timeouts', text: 'Running the test 14 times with 60 s timeouts.', files: [{ f: 'playwright.config.ts', s: '+1 −1', h: [['-', '  timeout: 30_000,'], ['+', '  timeout: 60_000,']] }], diff: '+1 −1' } : { id: 'quarantine', t: 'Quarantine the checkout test for a week', text: 'Quarantining the test until next Wednesday.', files: [{ f: 'tests/checkout.e2e.ts', s: '+2 −1', h: [['-', "test('checkout completes', async () => {"], ['+', "test.fixme('checkout completes (quarantined until 3 Dec)', async () => {"]] }], diff: '+2 −1' };
    g.steps = [['Investigate', 'done'], ['Decide', 'done'], ['Fix', 'run']]; g.state = longer ? 'Trying longer timeouts first.' : 'Quarantining the test for a week.'; g.next = 'A few minutes';
    later(800, () => { task(m, spec.id, { goal: 'flaky', t: spec.t, st: 'running', at: now(), proj: 'orders-api', summary: spec.text }); post(m, 'flaky', { who: 'task', task: spec.id, text: spec.text }); });
    later(8000, () => {
      const t = m.tasks[spec.id]; const pn = ++W.prSeq; pr(m, pn, { goal: 'flaky', t: spec.t, proj: 'orders-api', st: 'merged', checks: 'Merged: a test-only change, as your rule allows', by: m.name, size: '1 file · ' + spec.diff, files: spec.files }); Object.assign(t, { pr: pn, st: 'done', at: now(), files: spec.files, diff: spec.diff, summary: longer ? 'With 60 s timeouts all 14 runs passed. Raised the timeout instead of quarantining.' : 'Quarantined until next Wednesday. A task will switch it back on.' });
      post(m, 'flaky', { who: 'task', task: spec.id, text: t.summary });
      g.steps = [['Investigate', 'done'], ['Decide', 'done'], ['Fix', 'done']]; g.done = `Today ${now()}`; g.state = 'Done. ' + t.summary; g.next = '';
      const fx = m.tasks.fx424; fx.st = 'done'; fx.at = now(); fx.summary = 'Backoff added; all checks pass now.'; m.prs[424].checks = 'All checks pass';
      post(m, 'reviews', { who: 'task', task: 'fx424', text: '#424’s checks pass now that the flaky test is out of the way.' });
      m.goals.reviews.state = '#424 is fixed and its checks pass.'; m.goals.reviews.next = 'Your merge of #424';
      ask(m, 'reviews', { id: 'merge424', kind: 'merge', q: 'Merge the refund webhook fix (#424)?', why: 'The review found one real problem, it is fixed, and all checks pass now.', yes: 'Merge', confirm: 'Press again to merge into main', ev: [['See the changes', 'diff:424']], h: 'merge424', pr: 424 });
    });
  },
  merge424(m, d) { later(700, () => { m.prs[424].st = 'merged'; m.prs[424].checks = `Merged at ${now()}`; m.goals.reviews.state = '#424 merged. Reviews are up to date.'; m.goals.reviews.next = 'On the next request'; post(m, 'reviews', { who: 'mgr', text: `${gh(d) ? 'Saw #424 merged on GitHub.' : 'Merged #424.'} Refund webhooks now back off between retries.` }); }); },
  retrycart(m) {
    const t = m.tasks.fxcart; Object.assign(t, { st: 'running', at: now(), summary: 'Running the cart badge test 20 times on the CI image.', log: ['run on ci-image:2026.11 ×20', 'run 1… 2… 3…'] });
    const g = m.goals.green; g.state = 'Retrying the cart badge fix on the CI image.'; g.next = 'A few minutes';
    post(m, 'green', { who: 'task', task: 'fxcart', text: 'Retrying on the CI image, 20 runs.' });
    later(9000, () => { Object.assign(t, { st: 'done', at: now(), diff: '+6 −2', log: ['run on ci-image:2026.11 ×20', 'failed 2 of 20: badge reads 0 before the cart loads', 'fix: wait for the cart before counting', 'run ×20: 20 passed'], summary: 'Reproduced on the CI image (2 of 20 runs): a race in the badge counter after reload. Fixed; 20 of 20 pass now.', files: [{ f: 'src/cart/CartBadge.tsx', s: '+6 −2', h: [['-', '  const count = items.length'], ['+', '  const { items, ready } = useCart()'], ['+', '  const count = ready ? items.length : null']] }] }); post(m, 'green', { who: 'task', task: 'fxcart', text: 'Reproduced on the CI image and fixed a race in the badge counter. 20 of 20 pass.' }); g.state = 'Fixed the cart badge race. Tonight’s run will confirm it.'; g.next = 'Tonight at 02:00'; });
  },
  retrycartClose(m) { m.tasks.fxcart.st = 'cancelled'; const g = m.goals.green; g.state = 'Closed the cart badge fix. If the test fails again tonight, I will tell you.'; g.next = 'Tonight at 02:00'; later(700, () => post(m, 'green', { who: 'mgr', text: 'Closed it. If the test fails again tonight, I will bring it back to you.' })); },
  deps(m) { const r = m.recs.deps; r.on = true; r.pending = false; r.last = 'Not run yet'; r.next = 'Monday at 07:00'; const g = m.goals.deps; g.state = 'On. The first updates come on Monday at 7:00.'; g.next = 'Monday at 07:00'; g.cadence = 'Mondays at 07:00'; later(700, () => post(m, 'deps', { who: 'mgr', text: 'Turned on. Each Monday’s updates will show up here, one pull request per project.' })); },
  send013(m) { const g = m.goals.beta; g.steps = [['Build', 'done'], ['Checks', 'done'], ['Send', 'done']]; later(900, () => { g.done = `Today ${now()}`; g.state = 'Sent 0.13 to 214 testers.'; g.next = ''; post(m, 'beta', { who: 'mgr', text: 'Sent 0.13 to 214 testers. I will tell you if crash reports come in.' }); }); },
  pushq(m, d, label) { const relay = /relay/i.test(label) || !/apple/i.test(label); m.goals.push.iosRoute = relay ? 'relay' : 'apple'; later(700, () => post(m, 'push', { who: 'mgr', text: relay ? 'Through the relay, then. One path for both platforms.' : 'Straight to Apple, then. I will set that up.' })); pushNext(m); },
  signin(m) {
    const g = m.goals.crash;
    post(m, 'crash', { who: 'quiet', text: 'Opening the sign-in for mobile-ci…' });
    later(1600, () => { post(m, 'crash', { who: 'mgr', text: 'Signed in as mobile-ci. Uploading the crash symbols now.' }); const t = m.tasks.symbols; t.st = 'running'; t.summary = 'Uploading crash symbols.'; g.state = 'Uploading crash symbols.'; g.next = 'Verify on testers’ phones'; g.steps = [['Reproduce', 'done'], ['Fix', 'done'], ['Symbols', 'run'], ['Verify', 'todo']]; });
    later(7000, () => { const t = m.tasks.symbols; t.st = 'done'; t.at = now(); t.summary = 'Uploaded.'; post(m, 'crash', { who: 'task', task: 'symbols', text: 'Crash symbols uploaded. Watching testers’ phones for a day.' }); g.steps = [['Reproduce', 'done'], ['Fix', 'done'], ['Symbols', 'done'], ['Verify', 'run']]; g.state = 'Fixed and uploaded. Watching testers’ phones for a day.'; g.next = 'Tomorrow'; });
  },
  handoff(m) {
    const dl = W.mgrs.dl;
    const g = m.goals.login; g.done = `Today ${now()}`; g.steps = [['Reproduce', 'done'], ['Find the cause', 'done'], ['Hand over', 'done']]; g.state = 'Handed to Delivery.'; g.next = '';
    later(500, () => post(m, 'login', { who: 'mgr', text: 'Handed the fix to Delivery, with what I found.' }));
    const ng = newGoal(dl, 'Fix the login email bug', { purpose: 'Password-reset emails arrive every time.', state: 'Adding a retry for 451 answers in the mailer.', next: 'A fix and a review', steps: [['Fix', 'run'], ['Review', 'todo'], ['Merge', 'todo']], projects: ['storefront'], keys: /\blogin|\bemails?\b|\breset|\b451\b/ });
    ng.chat.push({ id: 'c' + (++W.seq), who: 'quiet', at: now(), text: 'Handed over by Triage: a 451 (try again later) from the mail provider drops the reset email.' });
    ng.unread = true;
    const n = ++W.prSeq;
    later(500, () => post(dl, ng.id, { who: 'mgr', text: 'Taking it from here, starting with a retry for 451 answers in the mailer.' }));
    workThenMerge(dl, ng.id, { tid: 'mailfix', t: 'Retry 451 answers in the mailer', run: 'Adding a retry with backoff for 451 answers.', done: `Reset emails now retry on a 451, with a test that fails without the fix. Opened #${n}.`, prn: n, prt: 'Mailer: retry 451 answers', diff: '+31 −4', files: [{ f: 'src/mail/send.ts', s: '+19 −4', h: [['-', '  if (res.status >= 400) throw new MailError(res)'], ['+', '  if (res.status === 451) return retryLater(msg, { backoff: exponential(30_000) })'], ['+', '  if (res.status >= 400) throw new MailError(res)']] }, { f: 'tests/mail.retry.test.ts', s: '+12 −0', h: [['+', "it('retries a 451 instead of dropping the email', async () => {"]] }] });
  },
  handoffKeep(m) { later(700, () => post(m, 'login', { who: 'mgr', text: 'Keeping it here. I will write the fix up as an issue for whoever picks it up.' })); m.goals.login.state = 'Writing the fix up as an issue.'; m.goals.login.next = 'An issue'; },
  staleq(m, d, label) { const g = m.goals.stale; g.steps = [['Find', 'done'], ['Decide', 'done'], ['Close', 'done']]; g.done = `Today ${now()}`; const no = /^no\b|leave/i.test(label); g.state = no ? 'Left them open, as you asked.' : /only|8|eight/i.test(label) ? 'Closed the 8 unlabeled issues with a note.' : 'Closed all 12 with a polite note.'; g.next = ''; later(700, () => post(m, 'stale', { who: 'mgr', text: g.state + (no ? '' : ' Anyone can reopen them.') })); },
  searchq(m, d, label) {
    const g = m.goals.search; const idx = /index/i.test(label) || !/cache/i.test(label);
    g.steps = [['Measure', 'done'], ['Propose', 'done'], ['Fix', 'run'], ['Verify', 'todo']]; g.state = idx ? 'Adding a products search index.' : 'Caching search results.'; g.next = 'A pull request';
    later(900, () => { task(m, 'idx', { goal: 'search', t: idx ? 'Add a products search index' : 'Cache search results', st: 'running', at: now(), proj: 'storefront', summary: g.state }); post(m, 'search', { who: 'task', task: 'idx', text: g.state }); });
    later(11000, () => { const files = [{ f: idx ? 'db/migrations/0142_products_search_index.sql' : 'src/search/cache.ts', s: idx ? '+18 −0' : '+40 −0', h: idx ? [['+', 'CREATE INDEX CONCURRENTLY products_search_idx'], ['+', "  ON products USING gin (to_tsvector('simple', name || ' ' || description));"]] : [['+', 'export const searchCache = new LRU({ max: 5000, ttl: 60_000 })']] }]; pr(m, 2345, { goal: 'search', t: idx ? 'Search: products index' : 'Search: result cache', proj: 'storefront', st: 'open', checks: '14 of 14 checks pass', by: 'Delivery', size: idx ? '3 files · +64 −3' : '2 files · +48 −2', tasks: ['idx'], files }); const t = m.tasks.idx; Object.assign(t, { st: 'done', at: now(), diff: idx ? '+64 −3' : '+48 −2', pr: 2345, files, summary: idx ? 'Index added with a safe migration. p95 is now 205 ms.' : 'Cache added. p95 is 285 ms with a warm cache.' }); post(m, 'search', { who: 'task', task: 'idx', text: t.summary + ' Opened #2345.' }); g.steps = [['Measure', 'done'], ['Propose', 'done'], ['Fix', 'done'], ['Verify', 'you']]; g.state = t.summary; g.next = 'Your merge'; ask(m, 'search', { id: 'merge2345', kind: 'merge', q: 'Merge the search speed-up (#2345)?', why: t.summary + ' The review is clean.', yes: 'Merge', confirm: 'Press again to merge into main', ev: [['See the changes', 'diff:2345']], h: 'merge2345', pr: 2345 }); });
  },
  merge2345(m, d) { const g = m.goals.search; m.prs[2345].st = 'merged'; m.prs[2345].checks = `Merged at ${now()}`; g.steps = g.steps.map(([l]) => [l, 'done']); later(900, () => { g.done = `Today ${now()}`; g.state = 'Done. Search p95 is under 300 ms.'; g.next = ''; post(m, 'search', { who: 'mgr', text: `${gh(d) ? 'Saw #2345 merged on GitHub.' : 'Merged #2345.'} Search p95 is under 300 ms in production. This goal is done.` }); }); },
  mergeGeneric(m, d) {
    const p = m.prs[d.pr]; if (p) { p.st = 'merged'; p.checks = `Merged at ${now()}`; }
    const g = m.goals[d.goal];
    later(900, () => { if (!g) return; if (g.steps) g.steps = g.steps.map(([l]) => [l, 'done']); if (g.kind === 'ongoing') { g.state = `Merged #${d.pr}.`; g.next = g.short || 'The next run'; } else { g.done = `Today ${now()}`; g.state = `Done. Merged #${d.pr}.`; g.next = ''; } post(m, d.goal, { who: 'mgr', text: `${gh(d) ? `Saw #${d.pr} merged on GitHub.` : `Merged #${d.pr}.`}${g.kind === 'ongoing' ? '' : ' This goal is done.'}` }); });
  },
  sentenceGo(m, d, label) {
    const g = m.goals[d.goal]; if (!g) return;
    const l = label || '';
    if (/^show|plan/i.test(l)) { later(700, () => { post(m, d.goal, { who: 'mgr', text: 'The plan: 1. change the code in the places I found, 2. add a test that fails without the change, 3. open a pull request for your merge. Nothing merges without you.' }); ask(m, d.goal, { id: 'go' + d.goal, kind: 'go', q: 'Go ahead with this plan?', why: 'Three small steps; the last one is your merge.', yes: 'Go ahead', h: 'sentenceGo' }); }); return; }
    const n = ++W.prSeq;
    const all = /all|three/i.test(l);
    workThenMerge(m, d.goal, d.perf ? { tid: 'w' + n, t: all ? 'Resize images, lazy-load and cache product pages' : 'Resize product images for phones', run: 'Making the change and measuring it.', done: all ? `Product pages load in 0.9 s on phones instead of 2.9 s. All three changes are in #${n}.` : `Product pages load in 1.1 s on phones instead of 2.9 s. Opened #${n}.`, prn: n, prt: 'Product pages: smaller images', diff: all ? '+142 −31' : '+84 −12', files: [{ f: 'src/product/Gallery.tsx', s: '+38 −9', h: [['-', '  <img src={image.url} />'], ['+', '  <img src={image.url} srcSet={sizes(image, [480, 960, 1440])} loading="lazy" />']] }, { f: 'src/images/sizes.ts', s: '+46 −3', h: [['+', 'export function sizes(image: Image, widths: number[]) {'], ['+', '  return widths.map((w) => `${image.cdn}?w=${w} ${w}w`).join(", ")']] }] } : { tid: 'w' + n, t: 'Do it: ' + lc(g.title), run: 'Making the change and testing it.', done: `Done in two files, with a test. Opened #${n}.`, prn: n, prt: g.title, diff: '+56 −9', files: [{ f: `src/${g.projects[0]}/change.ts`, s: '+41 −9', h: [['+', '// the change you asked for']] }, { f: 'tests/change.test.ts', s: '+15 −0', h: [['+', "it('does what the goal asks', () => {"]] }] });
  },
  generic(m, d, label) {
    const g = G(m, d.goal);
    const text = (label && d.replies && d.replies[label]) || d.after || (label ? `Got it: ${lc(label)}.` : 'On it.');
    later(700, () => post(m, d.goal, { who: 'mgr', text }));
    if (g && d.goal !== '__ws') { stepTo(g, 'you', 'done'); stepTo(g, 'todo', 'run'); g.state = d.afterState || 'Working on the next step.'; g.next = 'The next step'; }
    if (d.goal === 'push' && m.id === 'ma') pushNext(m);
    if (d.finish && (!d.finishIf || d.finishIf(label))) later(d.finish.ms || 7000, () => { if (!g) return; post(m, d.goal, { who: 'mgr', text: d.finish.text }); if (d.finish.done && g.kind !== 'ongoing') { if (g.steps) g.steps = g.steps.map(([l]) => [l, 'done']); g.done = `Today ${now()}`; g.next = ''; } else { g.next = g.short || 'The next run'; } g.state = d.finish.state || d.finish.text; });
  },
  /* Notes */
  owner(m, d, label) {
    const g = m.goals.meet; g.owners = g.owners || {}; g.owners[d.item] = label;
    if (loudDecs(m, 'meet').some((x) => x.h === 'owner')) return;
    const who = (l) => (/^leave/i.test(l) ? '?' : /^me$/i.test(l) ? 'Me' : l);
    const items = Object.keys(g.owners);
    later(800, () => { landCommit(m, 'meet', { msg: 'Owners for the design sync items', files: [{ f: 'todo.md', s: `+${items.length} −${items.length}`, h: [...items.map((it) => ['-', `- [ ] ?: ${it} · design sync`]), ...items.map((it) => ['+', `- [ ] ${who(g.owners[it])}: ${it} · design sync`])] }] }); post(m, 'meet', { who: 'mgr', text: 'Updated todo.md on main.' }); g.state = 'Filed five meetings today. Every action item has an owner.'; g.next = 'The next transcript'; S.flags.ownersLanded = true; });
  },
  risks(m, d, label) {
    const g = m.goals.prep; const yes = !/^no\b|short/i.test(label || '');
    later(800, () => { if (yes) landCommit(m, 'prep', { msg: 'Prep: open risks', files: [{ f: 'meetings/2026-12-03-release-sync-prep.md', s: '+6', h: [['+', '## Open risks'], ['+', '- The load-test window is not booked.'], ['+', '- The SDK freeze has no owner yet.']] }] }); post(m, 'prep', { who: 'mgr', text: yes ? 'Added them. The page is ready for next Thursday.' : 'Kept it to one page. It is ready for next Thursday.' }); g.done = `Today ${now()}`; g.state = 'Done. The page is on main, ready for next Thursday.'; g.next = ''; });
  },
  loanq(m, d, label) {
    const g = m.goals.loan;
    if (/not yet|later|wait/i.test(label || '')) { later(700, () => post(m, 'loan', { who: 'mgr', text: 'Noted. I will bring it back when the next schedule arrives.' })); g.state = 'Waiting. Nothing decided yet.'; g.next = 'The next schedule'; return; }
    later(800, () => { landCommit(m, 'loan', { msg: 'Mortgage: overpayment plan', files: [{ f: 'finance/mortgage.md', s: '+2', h: [['+', '## Plan (decided 26 Nov)'], ['+', `- ${label}.`]] }] }); post(m, 'loan', { who: 'mgr', text: 'Written into finance/mortgage.md on main.' }); g.done = `Today ${now()}`; g.state = `Decided: ${lc(label)}.`; g.next = ''; });
  },
  holcal(m) {
    const g = m.goals.holiday;
    later(900, () => { post(m, 'holiday', { who: 'quiet', text: 'Added to your Google Calendar: “Send the holiday request”, Monday 09:00, 15 minutes.' }); post(m, 'holiday', { who: 'mgr', text: 'The reminder is on your calendar, and the draft is in admin/holiday-request.md.' }); g.done = `Today ${now()}`; g.state = 'Done. Drafted, with a reminder on your calendar.'; g.next = ''; });
  },
  recpick(m, d, label) {
    const g = m.goals.recorder;
    if (/neither|keep looking/i.test(label || '')) { later(700, () => post(m, 'recorder', { who: 'mgr', text: 'I will keep looking and come back before the prices change on Monday.' })); g.state = 'Looking for a third option.'; g.next = 'Before Monday'; return; }
    later(800, () => { landCommit(m, 'recorder', { msg: 'Research: the pick', files: [{ f: 'research/voice-recorders.md', s: '+1 −1', h: [['-', 'Pick: (yours)'], ['+', `Pick: ${label} (26 Nov)`]] }] }); post(m, 'recorder', { who: 'mgr', text: `Noted ${label} as the pick on main.` }); g.done = `Today ${now()}`; g.state = `Done. The pick is ${label}.`; g.next = ''; });
  },
  /* workspace chat */
  addProject(m, d, label) { if (/^not/i.test(label || '')) { later(600, () => post(m, '__ws', { who: 'mgr', text: `Left ${d.proj} out for now.` })); return; } m.projects.push([d.proj, m.readOnly ? 'read' : 'write']); later(700, () => post(m, '__ws', { who: 'mgr', text: `Added ${d.proj}. Its goals can start work there now.` })); S.flags.projectAdded = true; },
  addJob(m, d) {
    const g = newGoal(m, d.title, { kind: 'ongoing', cadence: 'Every weekday at 09:00', short: 'Weekdays', steps: null, purpose: 'One short summary each weekday morning, and nothing else.', state: 'Set up. The first run is tomorrow at 9:00.', next: 'Tomorrow at 09:00', projects: m.projects.map((p) => p[0]).slice(0, 2) });
    rec(m, 'r' + g.id, { goal: g.id, t: d.title, how: 'Every weekday at 09:00', last: 'Not run yet', next: 'Tomorrow at 09:00' });
    g.chat.push({ id: 'c' + (++W.seq), who: 'quiet', at: now(), text: 'Set up from the workspace chat.' }); g.unread = true;
    later(700, () => post(m, '__ws', { who: 'mgr', text: 'Set up. It runs as an ongoing goal of its own, so its summaries stay out of this chat.', link: g.id }));
    S.flags.jobAdded = true;
  },
  addRule(m, d, label) { if (/^no\b/i.test(label || '')) { later(600, () => post(m, '__ws', { who: 'mgr', text: 'Left the rules as they are.' })); return; } m.rules.splice(Math.max(0, m.rules.length - 1), 0, [d.rule, true]); later(600, () => post(m, '__ws', { who: 'mgr', text: 'Added the rule. It is in settings, where you can switch it off.' })); S.flags.ruleAdded = true; },
  routeExisting(m, d, label) { if (/^answer/i.test(label || '')) { const g = m.goals[d.target]; later(800, () => post(m, '__ws', { who: 'mgr', text: `${g.state}${g.next && !g.done ? ` Next: ${lc(g.next)}.` : ''}`, link: g.id })); return; } routeTo(m, d.target, d.text); },
  routeNew(m, d, label) { if (/^just/i.test(label || '')) { later(700, () => post(m, '__ws', { who: 'mgr', text: 'Sure. Tell me more whenever you like; I will suggest a goal if it turns into work.' })); return; } const g = startGoal(m, d.text); post(m, '__ws', { who: 'quiet', text: `Started a goal: ${g.title}.`, link: g.id }); },
};
function pushNext(m) { const g = m.goals.push; if (loudDecs(m, 'push').length || g.iosStarted) return; g.iosStarted = true; g.steps = [['Android', 'done'], ['iOS choices', 'done'], ['Ship iOS', 'run']]; g.state = g.iosRoute === 'apple' ? 'Setting up direct delivery to Apple.' : 'Building iOS notifications through the relay.'; g.next = 'The iOS build'; later(1200, () => { task(m, 'pushios', { goal: 'push', t: 'Rich notifications on iOS', st: 'running', at: now(), proj: 'mobile-app', summary: g.state, log: ['add NotificationServiceExtension', 'wire images and actions'] }); post(m, 'push', { who: 'task', task: 'pushios', text: g.state }); }); }
function routeTo(m, gid, text) { go('goal', null, gid); S.forceBottom = true; post(m, gid, { who: 'you', text }); reply(m, gid, text); post(m, '__ws', { who: 'quiet', text: `Moved to “${m.goals[gid].title}”.`, link: gid }); S.flags.routed = true; }
function decide(m, d, label, how, opt) {
  if (!d || d.state !== 'open') return;
  d.state = 'done'; d.answer = label || d.yes; d.how = how || 'you';
  S.armed = null; S.respNote = null;
  if (!(opt && opt.silent)) post(m, d.goal, { who: 'you', text: how === 'delegated' ? 'You decide.' : (label || d.yes) });
  if (how === 'delegated') { m.handled.unshift(`You let me decide “${d.q}”: ${label}.`); post(m, d.goal, { who: 'quiet', text: `The manager picked “${label}”, its own recommendation, and logged why.` }); }
  bumpQ(m, d.goal);
  (H[d.h] || H.generic)(m, d, label);
  W.flags['done-' + d.id] = true;
}
function mergedElsewhere(m, n) {
  const p = m.prs[n]; if (!p || p.st === 'merged') return;
  const d = Object.values(m.decs).find((x) => x.state === 'open' && x.kind === 'merge' && String(x.pr) === String(n));
  post(m, d ? d.goal : p.goal, { who: 'quiet', text: `#${n} was merged on GitHub at ${now()}.${d ? ' The question closed by itself.' : ''}` });
  if (!d) { p.st = 'merged'; p.checks = `Merged on GitHub at ${now()}`; return; }
  d.state = 'done'; d.answer = 'Merged on GitHub'; d.how = 'github'; S.armed = null; S.respNote = null;
  bumpQ(m, d.goal); W.flags['done-' + d.id] = true;
  (H[d.h] || H.generic)(m, d);
}
function closeAs(m, d, answer, text) { d.state = 'done'; d.answer = answer; d.how = 'you'; S.armed = null; S.respNote = null; post(m, d.goal, { who: 'you', text }); bumpQ(m, d.goal); W.flags['done-' + d.id] = true; }
function reviewAnswer(m, d, accepted, note) {
  if (!d || d.state !== 'open') return;
  closeAs(m, d, accepted ? 'Accepted' : 'Asked for changes', accepted ? 'Accepted.' : note);
  const as = m.assets[d.asset]; if (!as) return;
  as.st = accepted ? 'accepted' : 'changes';
  W.flags['asset-' + as.id] = true;
  afterAsset(m, as, accepted ? 'accepted' : 'changes', note);
}
function respondFree(m, d, text) {
  if (!d || d.state !== 'open' || !text) return;
  S.forceBottom = true;
  switch (d.kind) {
    case 'question': decide(m, d, text); return;
    case 'send': askDraft(m, d, text); return;
    case 'route': if (d.h === 'wcProp' || d.h === 'wcMove') { wcRespondFree(m, d, text); return; } closeAs(m, d, 'Something else', text); wsHandle(m, text); return;
    case 'split': closeAs(m, d, 'Something else', text); reply(m, d.goal, text); return;
    case 'merge': closeAs(m, d, 'Sent back', text); (d.h === 'merge2318' ? H.merge2318reject : H.sendBack)(m, d, text); return;
    case 'review': reviewAnswer(m, d, false, text); return;
    case 'enable': case 'approve': case 'job': closeAs(m, d, 'Not now', text); H.decline(m, d, text); return;
    case 'failure': case 'go': post(m, d.goal, { who: 'you', text }); decide(m, d, undefined, 'you', { silent: true }); return;
    case 'close': closeAs(m, d, 'Still missing', text); later(800, () => post(m, d.goal, { who: 'mgr', text: 'Got it, keeping it open for that.' })); return;
    case 'handoff': closeAs(m, d, 'Keep it here', text); H.handoffKeep(m, d); return;
    default: post(m, d.goal, { who: 'you', text }); later(900, () => post(m, d.goal, { who: 'mgr', text: 'Noted. I still need the sign-in to carry on; the upload waits for it.' }));
  }
}
function afterAsset(m, as, how, note) {
  S.forceBottom = true;
  if (as.id === 'offline') {
    const g = m.goals.offline;
    if (how === 'accepted') {
      g.steps = [['Draft', 'done'], ['Your review', 'done'], ['Plan', 'run']]; g.state = 'Accepted. Planning the work.'; g.next = 'A plan';
      later(1000, () => { task(m, 'plan', { goal: 'offline', t: 'Plan the offline-mode work', st: 'running', at: now(), proj: 'mobile-app', summary: 'Breaking option 2 into milestones.' }); post(m, 'offline', { who: 'mgr', text: 'Thanks. Planning it in three milestones; the plan will be here.' }); post(m, 'offline', { who: 'task', task: 'plan', text: 'Breaking option 2 into milestones.' }); });
      later(10000, () => { const t = m.tasks.plan; t.st = 'done'; t.at = now(); t.summary = 'Three milestones: queued writes, merging per field, a conflict screen. About three weeks.'; post(m, 'offline', { who: 'task', task: 'plan', text: t.summary }); g.steps = [['Draft', 'done'], ['Your review', 'done'], ['Plan', 'done']]; g.done = `Today ${now()}`; g.state = 'Done. Design accepted and planned.'; g.next = ''; });
    } else {
      g.steps = [['Draft', 'done'], ['Your review', 'done'], ['Revise', 'run']]; g.state = 'Revising the draft with your note.'; g.next = 'Version 2';
      later(1000, () => { task(m, 'rev', { goal: 'offline', t: 'Revise the offline-mode design', st: 'running', at: now(), proj: 'mobile-app', summary: 'Working your note into version 2.', asset: 'offline' }); post(m, 'offline', { who: 'mgr', text: 'Good point. Revising it now.' }); post(m, 'offline', { who: 'task', task: 'rev', text: 'Working your note into version 2.' }); });
      later(11000, () => { const t = m.tasks.rev; t.st = 'done'; t.at = now(); t.summary = 'Version 2 covers two phones editing the same order.'; as.st = 'review'; as.task = 'rev'; as.t = 'Offline mode: design v2'; as.body.push(['Two phones, one order (new in v2)', 'Each field keeps the last write; the conflict screen shows what the other phone changed.']); post(m, 'offline', { who: 'task', task: 'rev', text: t.summary }); g.steps = [['Draft', 'done'], ['Revise', 'done'], ['Your review', 'you']]; g.state = 'Version 2 is ready for you to read.'; g.next = 'Your decision'; ask(m, 'offline', { id: 'offline2', kind: 'review', asset: 'offline', q: 'Accept version 2 of the design?', why: 'It adds what happens when two phones edit the same order. One new section.', yes: 'Accept it', ev: [['Open the design', 'asset:offline']], h: 'review' }); });
    }
  } else if (as.id === 'notes') {
    const g = m.goals.notes215;
    if (how === 'accepted') { g.steps = [['Collect', 'done'], ['Draft', 'done'], ['Your review', 'done']]; g.done = `Today ${now()}`; g.state = 'Done. The notes go out with 2.15.'; g.next = ''; later(900, () => post(m, 'notes215', { who: 'mgr', text: 'Thanks. They will be published with 2.15.' })); }
    else { g.state = 'Revising the notes.'; g.next = 'A new draft'; g.steps = [['Collect', 'done'], ['Draft', 'run'], ['Your review', 'todo']]; later(900, () => post(m, 'notes215', { who: 'mgr', text: 'Revising them now. The new draft will be here.' })); later(9000, () => { as.st = 'review'; as.t = 'Release notes 2.15 (draft 2)'; g.steps = [['Collect', 'done'], ['Draft', 'done'], ['Your review', 'you']]; g.state = 'The second draft is ready.'; g.next = 'Your decision'; ask(m, 'notes215', { id: 'notesq2', kind: 'review', asset: 'notes', q: 'Accept the second draft of the 2.15 notes?', why: 'Your note is worked in. Same four sections.', yes: 'Accept them', ev: [['Open the notes', 'asset:notes']], h: 'review' }); }); }
  }
}

/* ============================== talking ============================== */
function summaryAnswer(m) {
  const n = loudDecs(m).length, a = activeGoals(m).length;
  const r = Object.values(m.tasks).filter((t) => t.st === 'running').length;
  const failed = loudDecs(m).some((d) => d.kind === 'failure');
  return `${n ? `${word(n)} ${n === 1 ? 'thing needs' : 'things need'} you` : 'Nothing needs you'}. ${word(a)} ${a === 1 ? 'goal is' : 'goals are'} open and ${word(r, true)} ${r === 1 ? 'task is' : 'tasks are'} running.${failed ? ' One task failed and waits for your call.' : ' Nothing is at risk.'}`;
}
function wsHandle(m, text) {
  const low = text.toLowerCase();
  const id = 'w' + (++W.seq);
  if (m.trunk) {
    if (m.ws.pendingSave && /^(please )?(save|write|add|put) (it|that|this)\b|\bwrite (it|that) down\b|^save\b/i.test(text)) { const ps = m.ws.pendingSave; m.ws.pendingSave = null; later(700, () => { landCommit(m, ps.goal, { msg: ps.msg, files: ps.files }); post(m, '__ws', Object.assign({ who: 'mgr', text: `Saved to ${ps.files[0].f} on main.` }, ps.goal !== '__ws' ? { link: ps.goal } : {})); S.flags.calcSaved = true; }); return; }
    if (/\b(how much|what if|calculate|overpay)/i.test(low) && /\d/.test(low)) { const amt = (text.match(/\d[\d,.]*/) || ['2,000'])[0]; later(800, () => { post(m, '__ws', { who: 'mgr', text: `Overpaying ${amt} now saves about 2,700 in interest and ends the loan 4 months early. The monthly payment stays at 1,190. I have not written this down; say “save it” to put it in finance/mortgage.md.` }); m.ws.pendingSave = { goal: m.goals.loan ? 'loan' : '__ws', msg: `Mortgage: what ${amt} now saves`, files: [{ f: 'finance/mortgage.md', s: '+2', h: [['+', `## If I overpay ${amt} now (worked out 26 Nov)`], ['+', '- Saves about 2,700 in interest; ends 4 months early; monthly payment unchanged.']] }] }; }); return; }
    if (/\b(weighs?|weight|size|kg|cm|warranty|serial)\b/i.test(low) && !/\?\s*$/.test(text)) {
      const nm = (text.match(/^([A-Z][a-z]+) weighs/) || [])[1];
      const file = nm ? `personal/${nm.toLowerCase()}.md` : /size/i.test(low) ? 'personal/sizes.md' : 'personal/records.md';
      later(700, () => { const gid = m.goals.records ? 'records' : '__ws'; landCommit(m, gid, { msg: `Record: ${cut(tidyTitle(text), 40)}`, files: [{ f: file, s: '+1', h: [['+', `- 26 Nov: ${tidyTitle(text)}.`]] }] }); post(m, '__ws', Object.assign({ who: 'mgr', text: `Saved to ${file} on main.` }, gid !== '__ws' ? { link: gid } : {})); if (m.goals.records) m.goals.records.state = `13 records. Last: ${lc(tidyTitle(text))}.`; S.flags.captured = true; });
      return;
    }
  }
  if (/\b(add|connect|watch|include)\b/.test(low) && /\b(repo|repository|project)\b/.test(low)) {
    const nm = (low.match(/\b([a-z0-9]+(?:-[a-z0-9]+)+)\b/) || [])[1] || 'new-project';
    later(700, () => ask(m, '__ws', { id, kind: 'question', q: `Add ${nm} to ${m.name}?`, why: 'Its goals can start work there, like in your other projects.', opts: ['Add it', 'Not now'], h: 'addProject', proj: nm, noDelegate: true }));
    return;
  }
  if (/\b(every|each|daily|weekly|nightly)\b/.test(low)) {
    const title = tidyTitle(text.replace(/^(every|each)\s+(morning|day|weekday|week|night)\s*,?\s*/i, '').replace(/^(daily|weekly|nightly)\s*,?\s*/i, ''));
    later(700, () => ask(m, '__ws', { id, kind: 'job', q: `Set up “${title}” every weekday at 9:00?`, why: 'It would run as an ongoing goal of its own, with one short result each morning. You can pause it there.', yes: 'Set it up', confirm: 'Press again to set it up', h: 'addJob', title }));
    return;
  }
  if (/^(always|never|don['’]?t|do not)\b/i.test(text)) {
    later(700, () => ask(m, '__ws', { id, kind: 'question', q: `Add a rule: “${tidyTitle(text)}”?`, why: 'Rules apply to every goal in this workspace. You can switch them off in settings.', opts: ['Add the rule', 'No'], h: 'addRule', rule: tidyTitle(text) + '.', noDelegate: true }));
    return;
  }
  const hit = activeGoals(m).find((gid) => m.goals[gid].keys && m.goals[gid].keys.test(low));
  if (hit) { later(700, () => ask(m, '__ws', { id, kind: 'route', quiet: true, q: `This is about “${m.goals[hit].title}”. Post it there?`, why: 'Each goal keeps its own chat, so the answer stays with the work.', opts: ['Post it there', 'Answer here'], h: 'routeExisting', target: hit, text })); return; }
  if (/\?\s*$/.test(text) || /^(how|what|why|when|where|is|are|any|anything|status)\b/i.test(text)) { later(800, () => post(m, '__ws', { who: 'mgr', text: summaryAnswer(m) })); return; }
  later(700, () => ask(m, '__ws', { id, kind: 'route', quiet: true, q: `Start a new goal: “${tidyTitle(text)}”?`, why: 'Work with an outcome gets its own goal and chat, so you can follow it there.', opts: ['Start the goal', 'Just talk about it'], pick: true, h: 'routeNew', text }));
}
function startGoal(m, text, o) {
  S.flags.firstGoal = true; o = o || {};
  const ongoing = o.kind ? o.kind === 'ongoing' : /^(keep|always|each)\b/i.test(text);
  const perf = /\b(fast|faster|slow|speed|load|perf)/i.test(text);
  const purpose = ongoing ? 'Runs every weekday at 9:00 and reports only what needs you.' : perf ? 'Product pages load in under 1.5 s on a phone.' : 'Done when the change is merged and checked.';
  const g = newGoal(m, tidyTitle(text), ongoing ? { kind: 'ongoing', short: 'Weekdays', cadence: 'Every weekday at 09:00', steps: null, state: 'Setting it up.', next: 'Its first run', purpose } : { purpose });
  if (o.purpose) g.purpose = o.purpose;
  if (o.projects && o.projects.length) g.projects = o.projects;
  g.chat.push({ id: 'c' + (++W.seq), who: 'you', at: now(), text: o.purpose ? `${text}. Done when: ${o.purpose}` : text });
  W.created++;
  go('goal', null, g.id);
  S.forceBottom = true;
  const tid = 'tk' + g.id;
  later(1100, () => { post(m, g.id, { who: 'mgr', text: ongoing ? 'I will do this every weekday at 9:00 and tell you only when something needs you. Starting the first run now.' : 'Here is how I will go about it: look at what is there, make the change, then check it with you. Starting with a look around.' }); task(m, tid, { goal: g.id, t: ongoing ? 'First run: ' + lc(g.title) : 'Look into: ' + lc(g.title), st: 'running', at: now(), proj: g.projects[0], summary: 'Reading the code and the open issues.', log: ['read the code and open issues'] }); post(m, g.id, { who: 'task', task: tid, text: 'Reading the code and the open issues.' }); g.state = 'Looking at what is there.'; g.next = 'What it finds'; S.flags.goalPlanned = true; });
  later(9000, () => {
    const t = m.tasks[tid]; if (!t || t.st !== 'running') return;
    t.st = 'done'; t.at = now();
    if (ongoing) { t.summary = 'First run done: nothing urgent, two small things worth fixing.'; post(m, g.id, { who: 'task', task: tid, text: t.summary }); g.state = 'Set up. The first run found two small things.'; g.next = 'Your call'; ask(m, g.id, { id: 'q' + g.id, kind: 'question', q: 'Open a pull request when a run finds something, or only report it?', why: 'Pull requests save you a step; reports keep this goal quieter.', opts: ['Only report it', 'Open pull requests'], h: 'generic', replies: { 'Only report it': 'Reports only, then. You will see them here.', 'Open pull requests': 'Pull requests it is. You still merge each one.' } }); return; }
    t.summary = perf ? 'Found three places to change. The biggest win: product images are sent at full size to phones.' : 'Found where to make the change: two files in ' + g.projects[0] + '. It is small and easy to undo.';
    post(m, g.id, { who: 'task', task: tid, text: t.summary });
    if (g.steps) g.steps = [['Plan', 'done'], ['Do', 'you'], ['Check', 'todo']];
    g.state = t.summary; g.next = 'Your call';
    ask(m, g.id, perf ? { id: 'q' + g.id, kind: 'question', q: 'Start with the biggest win?', why: 'Resizing images for phones is most of the gain. Lazy-loading and caching are small extras.', opts: ['Yes, start there', 'Do all three'], h: 'sentenceGo', perf: true } : { id: 'q' + g.id, kind: 'question', q: 'Go ahead with the change?', why: 'Two files and a test. You will see a pull request before anything merges.', opts: ['Yes, go ahead', 'Show me the plan first'], h: 'sentenceGo' });
  });
  return g;
}
function reply(m, gid, text, re) {
  const g = m.goals[gid]; if (!g) return;
  const low = text.toLowerCase();
  const live = running(m, gid);
  let msg;
  if (/\b(status|how|going|where|progress|update|show|shows|showed|find|found|news)\b/.test(low)) { const lg = live.find((t) => t.log && t.log.length); msg = `${g.state}${lg ? ` So far: ${lc(lg.log[lg.log.length - 1])}.` : ''}${g.next && !g.done ? ` Next: ${lc(g.next)}.` : ''}`; }
  else if (/\bwhy\b/.test(low)) msg = `The point of this goal: ${lc(g.purpose)} Each step, and why I took it, is in this chat.`;
  else if (/\b(pause|stop|hold|wait)\b/.test(low)) msg = 'I can hold just this goal: “Pause goal” at the top. Its tasks finish, and nothing new starts.';
  else if (/\bthank/.test(low)) msg = 'Anytime.';
  else msg = live.length ? `Noted. I passed it on to “${live[0].t}” too.` : 'Noted. I will keep it in mind for this goal.';
  later(900, () => { post(m, gid, Object.assign({ who: 'mgr', text: msg }, re ? { re } : {})); S.flags.goalReply = true; });
}
function goalSay() {
  const m = M(); const inp = $('#goal-input'); const text = inp && inp.value.trim(); if (!text) return;
  inp.value = ''; S.forceBottom = true; if (S.tab === 'all') S.tab = 'chat';
  const od = chatDecs(m, S.goal)[0]; if (od) { respondFree(m, od, text); if (od.kind === 'merge') S.flags.mergeSentBack = true; return; }
  post(m, S.goal, { who: 'you', text }); if (splitCheck(m, S.goal, text)) return; reply(m, S.goal, text);
}
function taskSay() {
  const m = M(); const inp = $('#task-input'); const text = inp && inp.value.trim(); if (!text) return;
  inp.value = '';
  const t = m.tasks[S.tab]; if (!t) return;
  post(m, t.goal, { who: 'you', text, to: t.t, toTask: t.id });
  if (t.st === 'closed') { t.st = 'running'; delete t.closedBy; t.at = now(); t.summary = 'Reopened by your message.'; t.log.push('reopened: ' + cut(text, 50)); S.sub = 'activity'; later(900, () => post(m, t.goal, { who: 'task', task: t.id, text: `Reopened, picking up from where it stopped: “${cut(text)}”.` })); S.flags.taskReopened = true; return; }
  S.sub = 'activity';
  if (LIVE.includes(t.st)) later(1000, () => { post(m, t.goal, { who: 'task', task: t.id, text: `Got it: “${cut(text)}”. Adjusting what I do next.` }); t.log.push('note from you: ' + cut(text, 50)); S.flags.taskReply = true; });
  else later(900, () => { post(m, t.goal, { who: 'mgr', text: `About “${t.t}”: ${lc(t.summary)}`, re: t.id }); S.flags.taskReply = true; });
}
function wsSay() {
  const m = M(); const inp = $('#ws-input'); const text = inp && inp.value.trim(); if (!text) return;
  inp.value = ''; S.composeHint = ''; S.forceBottom = true;
  post(m, '__ws', { who: 'you', text });
  wsHandle(m, text);
}
function createWorkspace() {
  const f = S.nm;
  const n = f.name.trim(), gtext = f.goal.trim();
  const errs = {}; if (!n) errs.name = 'Give it a name.'; if (!gtext) errs.goal = 'Say what its first goal is.'; if (f.projects !== 'all' && !f.projects.length) errs.projects = 'Pick at least one project.';
  S.nmErr = errs; if (Object.keys(errs).length) { setTimeout(() => { const el = $(errs.name ? '#nm-name' : errs.goal ? '#nm-goal' : '[data-uc="nm-projects"]'); if (el) el.focus(); }, 20); return; }
  const projs = f.projects === 'all' ? ALLKNOWN.slice() : f.projects; f.access = Object.assign({}, f.access); projs.forEach((p) => { if (!f.access[p]) f.access[p] = nmAllAccess(f); });
  const id = 'm' + (++W.seq);
  const colors = ['#3a1f2f', '#2f3a1f', '#1f2f3a', '#3a321f'];
  const ag = { opus: ['Claude Code · Opus 5.5', 'Work', 'Codex · gpt-5.5', 'Backup'], sonnet: ['Claude Code · Sonnet 5.5', 'Work', '', ''], codex: ['Codex · gpt-5.5', 'Backup', '', ''] }[f.agent];
  const tplName = f.tpl; const T = TEMPLATES[tplName];
  const m = mgr(id, { name: n, desc: f.role.trim(), role: f.role.trim() || (f.projects === 'all' ? 'Every project on this computer' : 'Works on ' + projs.join(', ')), all: f.projects === 'all', color: colors[W.morder.length % 4], projects: projs.map((p) => [p, f.access[p] || 'write']), autonomy: f.autonomy, notify: f.notify, checked: now(), usage: { h5: 2, week: 1 }, starting: true, rules: [['Never merge, turn on a job or write through a connector without me.', 'lock']], agents: { main: ag[0], mainAcct: ag[1], backup: ag[2], backupAcct: ag[3] } });
  say(m.ws, { who: 'day', text: 'Today' });
  say(m.ws, { who: 'mgr', at: now(), text: `Hello. This is ${n}’s workspace chat. Its goals can work in ${f.projects === 'all' ? 'every project on this computer' : projs.join(' and ')}; your first goal starts now. Ask me here to add projects, rules or recurring work.` });
  S.modal = null; go('home', id);
  S.flags.newWs = id;
  later(1800, () => {
    m.starting = false;
    const ongoing = T.kind === 'ongoing';
    const g = newGoal(m, tidyTitle(gtext), ongoing ? { kind: 'ongoing', cadence: T.cadence, short: T.short, steps: null, state: 'Getting started.', next: 'First results' } : { steps: tplName === 'release' ? [['Collect', 'run'], ['Notes', 'todo'], ['Cut', 'todo'], ['Publish', 'todo']] : [['Plan', 'run'], ['Do', 'todo'], ['Check', 'todo']] });
    g.projects = projs.slice(0, 2); g.purpose = `The first goal you gave ${n}.`;
    g.chat.push({ id: 'c' + (++W.seq), who: 'you', at: now(), text: gtext });
    const first = { reviewer: [['rv1', 'Review #2344'], ['rv2', 'Review #2346'], ['rv3', 'Review #2347']], release: [['col', 'Collect merged pull requests since 2.14']], triage: [['lab', 'Label the open bugs']], custom: [['exp', 'Look around ' + (f.projects === 'all' ? 'your projects' : projs.join(', '))]] }[tplName];
    post(m, g.id, { who: 'mgr', text: { reviewer: `Looking at ${projs[0]}: three pull requests are waiting for a review. Starting on all three.`, release: 'The plan: collect what merged since 2.14, draft the notes, cut the release, publish it. Starting with the first step.', triage: 'Starting with the open bugs that have no label.', custom: 'Starting with a look around; then I will bring you a plan.' }[tplName] });
    first.forEach(([tid, tt]) => { task(m, tid, { goal: g.id, t: tt, st: 'running', at: now(), proj: projs[0], summary: 'Working.', log: ['started'] }); post(m, g.id, { who: 'task', task: tid, text: 'Started.' }); });
    g.state = tplName === 'reviewer' ? 'Reviewing three pull requests.' : 'Working on the first step.'; g.next = 'First results';
  });
  later(8000, () => {
    const g = m.goals[m.gorder[0]]; if (!g) return;
    if (tplName === 'reviewer') { const t = m.tasks.rv1; t.st = 'done'; t.at = now(); t.summary = 'Clean.'; t.findings = []; post(m, g.id, { who: 'task', task: 'rv1', text: '#2344: clean.' }); g.state = 'One of three reviewed: clean.'; }
    else { const t = Object.values(m.tasks)[0]; t.st = 'done'; t.at = now(); t.summary = tplName === 'release' ? '38 pull requests since 2.14; 3 need a line in the changelog.' : tplName === 'triage' ? 'Labeled 14 bugs; 2 look like duplicates.' : 'Read the code and the open issues; I have a plan.'; post(m, g.id, { who: 'task', task: t.id, text: t.summary }); g.state = t.summary; if (g.steps) { g.steps[0][1] = 'done'; g.steps[1][1] = 'run'; } }
  });
  later(13000, () => {
    const g = m.goals[m.gorder[0]]; if (!g) return;
    const Q = {
      reviewer: { kind: 'question', q: 'Fix the problem in #2346, or leave a review comment?', why: 'The review found one real problem: a missing null check on the cart total. Its author is away until Monday.', opts: ['Leave a comment', 'Fix it on the branch'], replies: { 'Leave a comment': 'Left a review comment on #2346 with the fix suggested.', 'Fix it on the branch': 'Pushing the fix to #2346, then reviewing it again.' }, finish: { ms: 6000, text: 'All three reviewed: two clean, one waiting for its author. Watching for new requests.', state: 'All three reviewed. Watching for new requests.' } },
      release: { kind: 'approve', q: 'Cut release 2.15 from main now?', why: 'Everything planned for 2.15 is merged and main is green. I would tag it and build the release.', yes: 'Cut it', confirm: 'Press again to cut 2.15', after: 'Cutting 2.15 now. The release and its notes will be here when it is out.', afterState: 'Cutting 2.15.', finish: { ms: 7000, text: '2.15 is out, and its release notes are published.', state: 'Done. 2.15 is out.', done: true } },
      triage: { kind: 'question', q: 'Close the 2 duplicate bugs?', why: 'Both repeat “Login email never arrives”, which is already being fixed.', opts: ['Yes, close them', 'Leave them'], replies: { 'Yes, close them': 'Closed both, with a link to the original.', 'Leave them': 'Left them open.' }, finish: { ms: 6000, text: 'Every open bug is labeled. I will do this every morning at 9:00.', state: 'Every open bug is labeled.' } },
      custom: { kind: 'question', q: 'Start on the plan?', why: 'I know where to begin. The first step is small and easy to undo.', opts: ['Yes, start', 'Let me adjust the plan'], replies: { 'Yes, start': 'Starting the first step.', 'Let me adjust the plan': 'Sure. Tell me what to change, here in this goal.' }, finish: { ms: 7000, text: 'The first step is done. The next decision will be here.', state: 'First step done.' }, finishIf: (l) => l === 'Yes, start' },
    }[tplName];
    if (tplName === 'reviewer') { const t = m.tasks.rv2; t.st = 'done'; t.at = now(); t.summary = 'One real problem: a missing null check on the cart total.'; t.findings = [['imp', 'A missing null check on the cart total.', 'Waiting for your call.']]; post(m, g.id, { who: 'task', task: 'rv2', text: '#2346: one real problem, a missing null check.' }); const t3 = m.tasks.rv3; t3.st = 'done'; t3.at = now(); t3.summary = 'Clean.'; t3.findings = []; post(m, g.id, { who: 'task', task: 'rv3', text: '#2347: clean.' }); g.state = 'Three reviewed: two clean, one with a real problem.'; }
    if (g.steps) { if (tplName === 'release') { g.steps[1][1] = 'done'; g.steps[2][1] = 'you'; g.state = 'Notes drafted, and everything for 2.15 is merged.'; } else { stepTo(g, 'run', 'you'); g.state = 'I have a plan.'; } }
    g.next = Q.kind === 'approve' ? 'Your yes' : 'Your call';
    ask(m, g.id, Object.assign({ id: 'nq' + g.id, h: 'generic' }, Q));
    S.flags.newAsked = true;
  });
}

/*@REVIEWS@*/
/*@PHONE@*/
/*@ONBOARD@*/
/*@CLASSIC@*/
/*@JOBS@*/
/*@START@*/
/*@ROUTINES@*/
/*@WORKFLOWS@*/
/*@WSCHAT@*/
/*@SORTING@*/
/*@FORYOU@*/

/* ============================== rendering: sidebar & header ============================== */
const wsCls = (m) => (loudDecs(m, '__ws').length ? 'is-need' : m.ws.unread ? 'is-new' : '');
function closedFold(phone) {
  const cl = W.morder.filter((id) => W.mgrs[id].closed); if (!cl.length) return '';
  const open = !!S.showClosed || !!(W.mgrs[S.mgr] && W.mgrs[S.mgr].closed);
  return `<button class="${phone ? 'pgoal sub' : 'grow-btn'} wsclosed-b" data-act="closed-ws" data-uc="closed-ws" aria-expanded="${open}"><span class="soft">${I('check', 's12')}</span><span class="${phone ? 'grow' : 't'}">Closed workspaces</span><span class="cnt">${cl.length}</span></button>${open ? cl.map((id) => { const m = W.mgrs[id]; return `<div class="mrow-w"><button class="mrow wsclosed ${S.mgr === id ? 'is-here' : ''}" data-act="mgr" data-id="${id}" data-uc="nav-mgr-${id}" title="Closed · ${esc(m.closed.last ? 'no work since ' + m.closed.last : 'finished')}">${avatar(phone ? 30 : 22, m.color)}<span class="grow nm">${esc(m.name)}</span></button></div>`; }).join('') : ''}`;
}
/* Sidebar density (3 Dec): roomy rows by default; compact past these counts, per list. */
const SIDE_DENSE = { ws: 8, rows: 10 };
function sidebar() {
  const wsIds = W.morder.filter((id) => !W.mgrs[id].closed); const wsDense = wsIds.length > SIDE_DENSE.ws;
  const rows = wsIds.map((id) => {
    const m = W.mgrs[id]; const cur = S.mgr === id;
    const cls = needsMgr(m) ? 'is-need' : unreadMgr(m) ? 'is-new' : '';
    const nd = loudDecs(m).length;
    const row = `<button class="mrow ${m.desc ? 'wdesc' : 'one'} ${wsDense ? 'dense' : ''} ${cur ? (S.view === 'home' ? 'is-here' : wsCls(m)) : cls}" aria-current="${cur}" data-act="mgr" data-id="${id}" data-uc="nav-mgr-${id}" title="${esc(mgrLine(m))}">${avatar(22, m.color)}<span class="grow">${m.desc ? `<span class="nm">${esc(m.name)}</span><span class="ln">${esc(m.desc)}</span>` : `<span class="nm">${esc(m.name)}</span>`}</span>${nd ? `<span class="wsn" aria-label="${nd} waiting on you">${nd}</span>` : ''}</button>`;
    if (!cur) return row;
    const dn = doneGoals(m);
    const nRows = activeGoals(m).length + (doneGoals(m).length ? 1 : 0) + 2;
    return row + `<div class="gnav ${nRows > SIDE_DENSE.rows ? 'dense' : ''}">${activeGoals(m).map((gid) => navGoal(m, gid)).join('')}${dn.length ? `<button class="grow-btn done ${S.view === 'done' ? '' : ''}" aria-current="${S.view === 'done'}" data-act="done-list" data-uc="nav-done"><span class="soft">${I('check', 's12')}</span><span class="t">Done</span><span class="cnt">${dn.length}</span></button>` : ''}${wfReach() ? `<button class="grow-btn" aria-current="${S.view === 'workflows'}" data-act="wf-page" data-uc="nav-workflows"><span class="soft">${I('wrench', 's12')}</span><span class="t">Workflows</span><span class="cnt">${wfVisible().filter((w) => !w.proj || m.projects.some((p) => p[0] === w.proj)).length}</span></button>` : ''}${liveRoutines(m).length ? (() => { const n = needCount(m); return `<button class="grow-btn ${S.view === 'routines' ? '' : n ? 'is-need' : ''}" aria-current="${S.view === 'routines'}" data-act="routines" data-uc="nav-routines"><span class="soft">${I('repeat', 's12')}</span><span class="t">Routines</span><span class="cnt">${n ? `${n} to look at` : liveRoutines(m).length}</span></button>`; })() : ''}</div>`;
  }).join('');
  return `<aside class="side"><div class="side-top">${lockup()}<span class="anchor vp-a"><button class="vpill" data-act="view-pill" data-uc="view-pill" aria-expanded="${S.menu === 'vpill'}" title="You are trying the new view">New view · preview</button>${S.menu === 'vpill' ? `<div class="pop wide vpop" role="dialog" aria-label="The new view"><p class="pt">You are trying the new view</p><p class="soft small">Workspaces and goals over the same tasks, workflows and automations. Classic shows the same data; nothing moves when you switch.</p><div class="acts"><button class="btn btn-quiet btn-sm" data-act="set-view" data-v="classic" data-uc="vpill-classic">Back to Classic</button></div></div>` : ''}</span></div><button class="search" data-act="palette" data-uc="search">${I('search', 's14')}<span class="grow" style="text-align:left">Search everything</span><span class="kbd">⌘K</span></button>${fyNav()}<div class="side-scroll" data-keep="side"><div class="lab"><span class="grow">Workspaces</span><button class="iconbtn lab-add" data-act="new-ws" data-uc="new-ws" aria-label="New workspace" title="New workspace">${I('plus', 's12')}</button></div>${rows || '<p class="side-empty">No workspaces yet.</p>'}${closedFold(false)}</div><div class="side-foot">${footStatus()}</div></aside>`;
}
/* Round 3f: the real cockpit's brand lockup and sidebar footer (brand-mark.tsx, sidebar-status-line.tsx). */
const MARK = (h) => `<svg class="mark" viewBox="177.9 78.7 348.2 546.6" height="${h}" width="${(h * 348.2 / 546.6).toFixed(1)}" fill="currentColor" aria-hidden="true"><polygon points="354.6,217.3 511.0,307.6 421.0,359.6 354.6,321.2 267.9,371.2 267.9,471.3 444.6,573.3 354.6,625.3 177.9,523.3 177.9,319.3"/><polygon points="177.9,284.6 354.6,182.6 354.6,78.7 177.9,180.7"/><polygon points="354.6,372.3 397.0,396.8 397.0,445.8 354.6,470.3 312.1,445.8 312.1,396.8"/><polygon points="483.7,372.3 526.1,396.8 526.1,445.8 483.7,470.3 441.2,445.8 441.2,396.8"/></svg>`;
const lockup = () => `<span class="lockup" role="img" aria-label="cezar">${MARK(26)}<span class="lk-name">cezar</span></span>`;
/* Round 3g: version and updates live in the ⚙ menu; health shows only when something is wrong. */
const UPD = () => W.update || (W.update = { cur: '0.14.2', latest: '0.15.0', channel: 'stable', notes: ['Goals name themselves when they ask you.', 'Faster worktree start on large repositories.', 'Fixes a reply box that lost its draft after a reload.'] });
const hasUpdate = () => !!UPD().latest;
/* Agents and their accounts (feedback 30 Nov): one state for the whole prototype, reachable from the footer any time. */
const AGX = [['claude', 'Claude Code', 'npm i -g @anthropic-ai/claude-code', 'claude login'], ['codex', 'Codex', 'npm i -g @openai/codex', 'codex login'], ['opencode', 'OpenCode', 'npm i -g opencode-ai', 'opencode auth login']];
const ACCT_NAMES = ['Personal', 'Client', 'Spare', 'Weekend'];
function agentsOf() {
  if (!W.agents) W.agents = { claude: { st: 'signed-in', ver: '2.1.4', accts: [{ n: 'Work', use: 41, def: true }, { n: 'Mobile CI', use: 12 }] }, codex: { st: 'signed-in', ver: '0.63.0', accts: [{ n: 'Backup', use: 3, def: true }] }, opencode: { st: 'missing', accts: [] } };
  return W.agents;
}
const anySignedIn = () => Object.values(agentsOf()).some((a) => a.accts.some((x) => x.st !== 'signing'));
function agentCard(k, name, install, login, opts) {
  const a = agentsOf()[k]; const o = opts || {};
  const status = a.st === 'signed-in' ? `<span class="agx-st ok">${I('check-c', 's12')}Signed in${a.ver ? ` · v${a.ver}` : ''}</span>` : a.st === 'signing' ? '<span class="agx-st"><span class="spin"></span>Signing in… finish it in the terminal</span>' : a.st === 'installing' ? '<span class="agx-st"><span class="spin"></span>Installing… sign-in comes next</span>' : a.st === 'signed-out' ? '<span class="agx-st">Installed, not signed in</span>' : '<span class="agx-st">Not installed</span>';
  const btn = W.signin && W.signin.k === k && W.signin.phase !== 'done' ? '' : a.st === 'signed-out' ? `<button class="btn btn-primary btn-sm" data-act="agx-signin" data-v="${k}" data-uc="agx-signin-${k}">${o.big ? `Sign in to ${name}` : 'Sign in'}</button>` : a.st === 'missing' ? `<button class="btn btn-quiet btn-sm" data-act="agx-install" data-v="${k}" data-uc="agx-install-${k}">Install</button>` : '';
  const accts = a.accts.length ? `<div class="agx-accts">${a.accts.map((x, i) => `<div class="agx-acct"><span class="grow"><b>${esc(x.n)}</b>${x.st === 'signing' ? '<span class="soft"> · signing in…</span>' : `<span class="soft"> · ${x.use || 0}% of this week</span>`}</span>${x.st === 'signing' ? '' : x.def ? '<span class="agx-def">Default</span>' : `<button class="linkbtn" data-act="agx-default" data-v="${k}:${i}" data-uc="agx-default-${k}-${i}">Make default</button>`}${o.compact || x.st === 'signing' ? '' : `<button class="linkbtn" data-act="agx-signout" data-v="${k}:${i}" data-uc="agx-signout-${k}-${i}">Sign out</button>`}</div>`).join('')}</div>` : '';
  const add = a.st === 'signed-in' ? `<button class="tbtn agx-add" data-act="agx-add" data-v="${k}" data-uc="agx-add-${k}">${I('plus', 's12')}Add an account</button>` : '';
  const live = W.signin && W.signin.k === k && !['done'].includes(W.signin.phase);
  const how = live ? `<p class="agx-how"><span class="spin"></span>${W.signin.phase === 'installing' ? 'cezar is installing it…' : W.signin.phase === 'failed' ? 'The sign-in did not finish.' : 'Signing in through your browser…'} <button class="linkbtn" data-act="si-show" data-uc="si-show-${k}">Show</button></p>` : a.st === 'missing' ? '<p class="agx-how">cezar installs it for you, then signs you in.</p>' : a.st === 'signed-out' ? '<p class="agx-how">Signs in through your browser, from here.</p>' : '';
  return `<div class="agx ${a.st === 'signed-in' ? 'ok' : ''} ${o.big ? 'big' : ''}" data-uc="agx-${k}"><div class="agx-h"><div class="grow"><b>${name}</b>${status}</div>${btn}</div>${how}${accts}${add}</div>`;
}
function agentsSection(phone) {
  return `<p class="soft gs-note">The coding agents cezar runs, and the accounts each one signs in with. A goal uses its workspace’s pick; the default account comes first, the others take over at a limit.</p><div class="agx-list">${AGX.map(([k, n, i, l]) => agentCard(k, n, i, l)).join('')}</div>`;
}
function footStatus() {
  const noAgent = !anySignedIn();
  return `<div class="foot-status"><button class="iconbtn agbtn" data-act="gsettings" data-v="agents" data-uc="agents-btn" aria-label="Agents and accounts${noAgent ? ', none signed in' : ''}" title="Agents and accounts">${I('bot')}${noAgent ? '<i class="udot warn" aria-hidden="true"></i>' : ''}</button><span class="grow"></span>${phoneLink(false)}<span class="anchor"><button class="iconbtn gearbtn" data-act="more-menu" data-uc="global-settings" aria-label="Settings and more${hasUpdate() ? ', an update is available' : ''}" title="Settings and more" aria-expanded="${S.menu === 'more'}">${I('gear')}${hasUpdate() ? '<i class="udot" aria-hidden="true"></i>' : ''}</button>${S.menu === 'more' ? moreMenu() : ''}</span></div>`;
}
/* Comment 1 (30 Nov): the view switch heads the menu, on two lines. */
function viewItem() {
  const toNew = VIEW === 'classic'; const p = W.sort && W.sort.prep && W.sort.prep.st !== 'done' ? W.sort.prep : null;
  const sub = p ? { idle: 'Prepares your goals in the background', running: 'Preparing… open to see progress', ready: 'Ready to switch', failed: 'Stopped: open to try again' }[p.st] : toNew ? 'Currently in preview' : 'You can come back any time';
  return `<button class="mp-view" data-act="set-view" data-v="${toNew ? 'manager' : 'classic'}" data-uc="menu-classic">${I(toNew ? 'zap' : 'list', 's16')}<span class="grow"><span class="mv-t">${toNew ? 'Try new view' : 'Switch to Classic view'}</span><span class="mv-s">${sub}</span></span></button>`;
}
function meters() { const bar = (l, v) => `<span class="mtr ${v >= 80 ? 'hot' : ''}"><span class="mtr-l">${l}</span><span class="mtr-b"><i style="width:${v}%"></i></span><span class="mtr-v">${v}%</span></span>`; return `<div class="mp-meters">${bar('CPU', 14)}${bar('RAM', 82)}</div>`; }
function moreMenu() {
  const th = S.theme || 'dark'; const u = UPD();
  const item = (act, icon, label, uc, extra, tail) => `<button data-act="${act}" data-uc="${uc}"${extra || ''}>${I(icon, 's16')}<span class="grow">${label}</span>${tail || ''}</button>`;
  return `<div class="pop morepop" role="menu" aria-label="Settings and more">${viewItem()}<div class="psep"></div><div class="ph mp-h">This machine</div>${meters()}<div class="psep"></div>${item('gsettings', 'gear', 'Global Settings', 'menu-gsettings')}${item('toast', 'gift', 'What’s new', 'menu-new', ' data-v="In cezar this opens What’s new."')}${item('toast', 'star', 'Star cezar on GitHub', 'menu-star', ' data-v="In cezar this opens cezar on GitHub."', '<span class="soft">1.1k</span>')}${item('version', 'refresh', `<span class="mono">v${u.cur}</span>`, 'menu-version', '', u.latest ? `<span class="upd"><i class="udot static"></i>v${u.latest} available</span>` : '<span class="soft">Up to date</span>')}<div class="psep"></div><div class="ph mp-h">Theme</div><div class="mp-theme" role="radiogroup" aria-label="Theme">${[['system', 'System', 'monitor'], ['dark', 'Dark', 'moon'], ['light', 'Light', 'sun']].map(([v, l, ic]) => `<button role="radio" aria-checked="${th === v}" data-act="theme" data-v="${v}" data-uc="theme-${v}">${I(ic, 's18')}<span>${l}</span></button>`).join('')}</div></div>`;
}
/* The cockpit's own self-update dialog (self-update-dialog.tsx), mirrored as it is today, not redesigned. */
const CH_HINT = { stable: 'Tagged releases.', nightly: 'A fresh build of main every night.', development: 'A cezar worktree or an open pull request. Never updates on its own.' };
const CH_LATEST = { stable: '0.15.0', nightly: '0.15.1-nightly.20261128' };
function versionModal() {
  const u = UPD(); const ch = u.channel || 'stable';
  const run = W.morder.reduce((a, id) => a + Object.values(W.mgrs[id].tasks).filter((t) => t.st === 'running').length, 0);
  const blockers = run ? `${run} running ${run === 1 ? 'task' : 'tasks'}` : '';
  const target = ch === 'development' ? null : (u.latest && ch === 'stable' ? u.latest : ch === 'nightly' && CH_LATEST.nightly !== u.cur ? CH_LATEST.nightly : null);
  const toggle = `<div class="su-row"><div class="grow"><div class="su-h">Release channel</div><div class="su-hint">${CH_HINT[ch]}</div></div><div class="su-seg" role="radiogroup" aria-label="Release channel">${['stable', 'nightly', 'development'].map((c) => `<button role="radio" aria-checked="${ch === c}" data-act="ver-channel" data-v="${c}" data-uc="su-${c}">${c[0].toUpperCase() + c.slice(1)}</button>`).join('')}</div></div>`;
  const card = ch === 'development' ? `<div class="su-card"><div>Running <b>v${u.cur}</b>. Pick a worktree or a pull request below.</div><p class="soft small">Worktrees and pull requests are not in this prototype.</p></div>`
    : `<div class="su-card ${target ? 'avail' : ''}"><div class="grow">${target ? `<b>v${target}</b> is available on ${ch}.` : `You are on the newest ${ch} version.`}<div class="su-meta">checked ${esc(u.checked || now())}</div></div><div class="su-acts"><button class="btn btn-ghost btn-sm" data-act="ver-check" data-uc="su-check">${u.checking ? 'Checking…' : 'Check again'}</button>${target && blockers && !u.scheduled ? `<button class="btn btn-quiet btn-sm" data-act="ver-when-idle" data-uc="su-when-idle" title="Waits until no task or manager is working, then installs v${target} and restarts">Update when idle</button>` : ''}${target ? `<button class="btn btn-primary btn-sm" data-act="ver-update" data-v="${target}" data-uc="ver-update">Update &amp; restart</button>` : ''}</div></div>`;
  const opts = [[CH_LATEST[ch] || u.cur, '2026-11-27'], [u.cur, 'current'], ['0.14.1', 'installed'], ['0.14.0', '2026-11-10'], ['0.13.2', '2026-10-31']].filter((x, k, a) => a.findIndex((y) => y[0] === x[0]) === k);
  const picker = ch === 'development' ? '' : `<div class="su-pick"><div class="su-h">Pick a version <span class="soft">· ${ch}</span></div><div class="su-pickrow"><select class="sel" data-act-change="ver-pick" aria-label="Version" data-uc="su-pick"><option value="">Choose a version to install</option>${opts.map(([v, d]) => `<option value="${v}" ${u.picked === v ? 'selected' : ''}>v${v}${d === 'current' ? ' · current' : d === 'installed' ? ' · installed' : ` · ${d}`}</option>`).join('')}</select><button class="btn btn-quiet btn-sm su-contrast" data-act="ver-update" data-v="${u.picked || ''}" ${u.picked && u.picked !== u.cur ? '' : 'disabled'} data-uc="su-install">${u.picked === '0.14.1' ? 'Switch &amp; restart' : 'Install &amp; restart'}</button></div><p class="su-meta">Any version, older ones included. Installed versions stay on disk, so switching back is instant.</p></div>`;
  const sched = u.scheduled ? `<div class="su-sched"><p>cezar switches to <b>v${u.scheduled}</b> as soon as nothing is working.${blockers ? ` Waiting for ${blockers}; new tasks wait until then.` : ''} You can close this window and keep working.</p><div class="su-acts"><button class="btn btn-quiet btn-sm" data-act="ver-update" data-v="${u.scheduled}" data-uc="su-restart-now">Restart now</button><button class="btn btn-ghost btn-sm" data-act="ver-cancel" data-uc="su-cancel">Cancel</button></div></div>` : blockers && target ? `<p class="su-warn">Still working: ${blockers}. A restart interrupts them; cezar re-queues or resumes tasks on the way back up. The “when idle” buttons wait for them to finish instead.</p>` : '';
  const busy = u.updating ? `<p class="su-warn">Installing v${u.updating} and restarting…</p>` : '';
  return `<div class="scrim" data-act="modal-close"><div class="modal vmodal" role="dialog" aria-label="cezar v${u.cur}" data-stop="1"><div class="modal-h"><h3>cezar v${u.cur}</h3><span class="grow"></span><button class="iconbtn" data-act="modal-close" aria-label="Close">${I('x', 's14')}</button></div><div class="modal-b su">${toggle}${card}${picker}${sched}${busy}</div></div></div>`;
}
function healthBanner() {
  const h = W.health; if (!h || (S.healthDismissed || {})[h.id]) return '';
  return `<div class="hbanner" role="status" data-uc="health-banner">${I('alert', 's16')}<span class="grow"><b>${esc(h.t)}</b> ${esc(h.d)}</span><button class="btn btn-quiet btn-sm" data-act="health-fix" data-uc="health-fix">${esc(h.fix)}</button><button class="iconbtn" data-act="health-dismiss" data-uc="health-dismiss" aria-label="Dismiss" title="Dismiss">${I('x', 's14')}</button></div>`;
}
const modals = () => `${S.modal === 'pair' ? pairModal() : ''}${S.modal === 'wsmerge' || S.modal === 'gmove' ? reorgModal() : ''}${S.modal === 'prep' ? prepModal() : ''}${S.modal === 'gren' || S.modal === 'gmerge' ? geditModal() : ''}${S.modal === 'new-ws' ? newWsModal() : ''}${S.modal === 'version' ? versionModal() : ''}${S.modal === 'signin' ? signinModal() : ''}${fyPreview()}`;
function gsBack() { const b = S.gsBack || { view: 'home' }; S.view = b.view === 'gsettings' ? 'home' : b.view; S.goal = b.goal; S.tab = b.tab || 'chat'; if (b.mgr && W.mgrs[b.mgr]) S.mgr = b.mgr; if (b.ptab) S.ptab = b.ptab; if (S.view === 'goal' && (!M() || !M().goals[S.goal])) S.view = 'home'; }
function applyTheme(v) {
  S.theme = v;
  const light = v === 'light' || (v === 'system' && typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches);
  document.documentElement.classList.toggle('light', light);
  document.querySelectorAll('[data-theme]').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.theme === 'light') === light)));
}
const GS = [['view', 'View'], ['workspaces', 'Workspaces'], ['appearance', 'Appearance'], ['agents', 'Agents and accounts'], ['phone', 'Connect a phone'], ['notifications', 'Notifications'], ['projects', 'Projects on this computer'], ['privacy', 'Privacy'], ['about', 'About']];
function gsettingsPage(phone) {
  const cur = S.gsec || 'view'; const th = S.theme || 'dark';
  const nav = `<nav class="gs-nav" aria-label="Global settings">${GS.map(([k, l]) => `<button aria-current="${cur === k}" data-act="gs-sec" data-v="${k}" data-uc="gs-${k}">${l}</button>`).join('')}</nav>`;
  const row = (t, d, ctl) => `<div class="gs-row"><div class="grow"><b>${t}</b>${d ? `<span>${d}</span>` : ''}</div>${ctl || ''}</div>`;
  const later = (what) => `<p class="soft">${what} Not in this prototype.</p>`;
  const body = {
    view: viewSection(),
    appearance: row('Theme', 'Applies to every workspace.', `<span class="seg">${[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<button aria-pressed="${th === v}" data-act="theme" data-v="${v}" data-uc="gs-theme-${v}">${l}</button>`).join('')}</span>`) + row('Reading width', 'How wide chats and task views get.', '<span class="seg"><button aria-pressed="true">Full</button><button aria-pressed="false" data-act="toast" data-v="In cezar this pins chats to a reading column.">Column</button></span>'),
    workspaces: W.morder.map((id) => { const w = W.mgrs[id]; return `<div class="gs-ws" data-uc="gs-ws-${id}">${avatar(30, w.color)}<div class="grow"><b>${esc(w.name)}</b><span class="soft small">${esc(w.role)} · ${w.projects.length} ${w.projects.length === 1 ? 'project' : 'projects'} · ${esc(w.agents.main)}</span></div><button class="btn btn-quiet btn-sm" data-act="wc-open" data-id="${id}" data-v="settings" data-uc="gs-ws-chat-${id}">${I('msg', 's14')}Open chat</button><button class="btn btn-ghost btn-sm" data-act="mgr" data-id="${id}" data-uc="gs-ws-open-${id}">Open</button></div>`; }).join(''),
    agents: agentsSection(phone),
    phone: (() => { const pp = PAIR(); return row('Your phone', pp.paired ? `${esc(pp.name)} · ${pp.st === 'connected' ? 'connected' : 'not reachable'} · notifications on, each named by the goal that asks` : 'Not paired. Pair a phone to answer questions and see progress on the go.', `<button class="btn btn-quiet btn-sm" data-act="pair-open" data-uc="gs-pair">${pp.paired ? 'Pair another' : 'Pair a phone'}</button>${pp.paired ? '<button class="tbtn" data-act="pair-forget" data-uc="gs-unpair">Unpair</button>' : ''}`); })(),
    notifications: row('Outside cezar', 'Each workspace sets what reaches you: decisions only, everything, or off.', '') + later('Quiet hours.'),
    projects: ALLKNOWN.map((p) => row(`<span class="mono">${p}</span>`, `In ${W.morder.filter((id) => W.mgrs[id].projects.some((x) => x[0] === p)).map((id) => W.mgrs[id].name).join(', ') || 'no workspace'}`, '')).join(''),
    privacy: row('Anonymous usage data', 'Off until you say yes.', '<span class="seg"><button aria-pressed="false" data-act="toast" data-v="In cezar this asks before sending anything.">On</button><button aria-pressed="true">Off</button></span>'),
    about: row('cezar', `v${UPD().cur} · ${UPD().latest ? `v${UPD().latest} available` : 'up to date'}`, ''),
  }[cur];
  const title = (GS.find((x) => x[0] === cur) || GS[0])[1];
  return `<div class="gs ${phone ? 'gs-phone' : ''}" data-uc="gsettings">${phone ? '' : `<div class="gs-top"><button class="btn btn-ghost btn-sm" data-act="gs-back" data-uc="gs-back">${I('back', 's14')}Back</button><span class="grow"></span>${lockup()}</div>`}<div class="gs-cols">${nav}<div class="gs-body"><h2>${title}</h2><p class="soft gs-note">Global: for every workspace on this computer. A workspace’s own settings are behind ⚙ at its top right.</p>${body}</div></div></div>`;
}
/* Comment 1 (30 Nov): tens of done goals live behind one "Done" line, in a list you can search, grouped by when. */
function doneGroups(m) {
  const q = (S.doneQ || '').trim().toLowerCase();
  const list = doneGoals(m).map((gid) => m.goals[gid]).filter((g) => !q || g.title.toLowerCase().includes(q));
  const idx = (g) => (g.doneIdx != null ? g.doneIdx : /^today/i.test(g.done) ? -1 : 0);
  const bucket = (g) => { const d = idx(g); return d <= 4 ? 'This week' : d <= 9 ? 'Last week' : d <= 21 ? 'Two to four weeks ago' : 'Older'; };
  const groups = []; list.sort((a, b) => idx(a) - idx(b)).forEach((g) => { const k = bucket(g); let gr = groups.find((x) => x[0] === k); if (!gr) groups.push(gr = [k, []]); gr[1].push(g); });
  return { groups, total: doneGoals(m).length, shown: list.length };
}
function doneList(m, phone) {
  const { groups, total, shown } = doneGroups(m);
  const row = (g) => `<button class="dn-row" data-act="goal" data-id="${g.id}" data-uc="done-${g.id}"${phone ? holdAttr(`goal:${m.id}:${g.id}`) : ''}><span class="soft">${I(g.kind === 'ongoing' ? 'repeat' : 'target', 's14')}</span><span class="grow"><b>${esc(g.title)}</b><span class="soft"> · ${esc(g.state.replace(/^Done[:.]?\s*/, ''))}</span></span><span class="soft dn-at">${esc(g.done)}</span></button>`;
  return `<div class="scroll dn" data-keep="done-${m.id}"><div class="dn-in"><div class="dn-head"><h2>Done <span class="soft">${total}</span></h2><div class="compose dn-q"><span class="soft">${I('search', 's14')}</span><input id="done-q" placeholder="Find a done goal" value="${esc(S.doneQ || '')}" data-bind="doneq" data-uc="done-q" autocomplete="off"></div></div>${groups.map(([k, gs]) => `<div class="dn-grp"><h4>${k} <span class="cnt">${gs.length}</span></h4>${gs.map(row).join('')}</div>`).join('') || '<p class="soft">No done goal matches.</p>'}${shown < total && !groups.length ? '' : ''}</div></div>`;
}
function navGoal(m, gid) {
  const g = m.goals[gid];
  const cur = S.view === 'goal' && S.goal === gid;
  const cls = cur ? '' : goalNeeds(m, gid) ? 'is-need' : g.unread ? 'is-new' : '';
  return `<button class="grow-btn ${cls} ${g.done ? 'gdone' : ''}" aria-current="${cur}" data-act="goal" data-id="${gid}" data-uc="nav-goal-${gid}" title="${esc(g.title)} · ${g.kind === 'ongoing' ? 'recurring' : 'one-off'}"><span class="soft kindic" aria-label="${g.kind === 'ongoing' ? 'Recurring' : 'One-off'}">${I(g.kind === 'ongoing' ? 'repeat' : 'target', 's12')}</span><span class="t">${esc(g.title)}</span></button>`;
}
function header() {
  const m = M();
  const chips = [];
  if (m.paused) chips.push(`<button class="chip" data-act="resume" data-uc="resume">Paused ${esc(m.paused)} · Resume</button>`);
  const info = '';
  const back = `<span class="bk">${I('back', 's12')}Overview</span>`;
  const sub = S.view === 'done' ? `${back} · Done goals` : S.view === 'settings' ? `${back} · Settings` : S.view === 'newgoal' ? `${back} · New goal` : S.view === 'routines' ? `${back} · Routines` : S.view === 'workflows' ? `${back} · Workflows` : S.view === 'goal' || S.view === 'ws' ? back : esc(m.role);
  const tools = S.view === 'home' ? `<button class="btn btn-quiet btn-sm chatbtn" data-act="wc-open" data-id="${m.id}" data-v="page" data-uc="ws-chat-open" title="The workspace chat">${I('msg', 's14')}Chat${m.ws.unread ? '<i class="udot" aria-label="new messages"></i>' : ''}</button>` : '';
  if (S.view === 'wschat') return wcHeader(m);
  if (S.view === 'goal' && m.goals[S.goal]) return goalHeader(m, m.goals[S.goal], info, chips);
  return `<div class="mhead"><button class="whobtn" data-act="home" data-uc="who">${avatar(30, m.color)}<span class="who"><b>${esc(m.name)}</b><span>${sub}</span></span></button>${info}<div class="hright">${chips.join('')}${tools}${S.view === 'home' ? wsMenuBtn(m, 'ws-menu') : ''}<button class="iconbtn" data-act="settings" aria-label="Settings for ${esc(m.name)}" title="Workspace settings" data-uc="settings">${I('set')}</button></div></div>`;
}
/* Goal view header (feedback 29 Nov): the goal's title, its controls up here, no Pause; ⚙ is the goal's own settings. */
function goalHeader(m, g, info, chips) {
  const has = goalTasks(m, g.id).length || goalRecs(m, g.id).length || g.kind === 'ongoing';
  const kind = `<span class="gkind" title="${g.kind === 'ongoing' ? 'Recurring goal' : 'One-off goal'}" aria-label="${g.kind === 'ongoing' ? 'Recurring goal' : 'One-off goal'}">${I(g.kind === 'ongoing' ? 'repeat' : 'target', 's16')}</span>`;
  const done = g.done ? `<span class="pz">Done ${esc(lc(g.done))}</span>` : leftButtons(m, g);
  const menu = `<span class="anchor"><button class="iconbtn" data-act="goal-menu" aria-label="More for this goal" title="More for this goal" data-uc="goal-menu">${I('more')}</button>${S.menu === 'goal' ? goalMenu(m, g) : ''}</span>`;
  const nTasks = goalTasks(m, g.id).length;
  const pnl = has ? `<button class="btn btn-quiet btn-sm pnl-tg ${S.panel === false ? '' : 'on'}" data-act="panel-toggle" data-uc="panel-toggle" aria-pressed="${S.panel !== false}" aria-controls="goal-panel" title="${S.panel === false ? 'Show' : 'Hide'} this goal’s tasks and jobs">${I('list', 's14')}Tasks${nTasks ? ` <span class="cnt">${nTasks}</span>` : ''}</button>` : '';
  const set = `<button class="iconbtn" data-act="goal-settings" aria-label="Goal settings" title="Goal settings" data-uc="goal-settings">${I('set')}</button>`;
  return `<div class="mhead ghd">${kind}<h2 class="gtitle" title="${esc(g.title)}">${esc(g.title)}</h2>${info}<span class="grow"></span><div class="hright">${chips.join('')}${done}${menu}${pnl}${set}</div></div>`;
}
function acctPop(m) { return `<div class="popcard" role="dialog" aria-label="Backup account"><p class="pt">Answering with the backup account</p><p class="soft small">${esc(m.agents.backup)} · ${esc(m.agents.backupAcct)}</p><p>${esc(m.agents.main)} · ${esc(m.agents.mainAcct)} hit its 5-hour limit until <b>15:00</b>. ${esc(m.name)} goes back to it then.</p><div class="acts"><button class="btn btn-quiet btn-sm" data-act="switch-back" data-uc="switch-back">Switch back now</button><button class="btn btn-ghost btn-sm" data-act="settings">Agent settings</button></div></div>`; }
function pauseMenu() { return `<div class="pop" role="menu"><div class="ph">Pause ${esc(M().name)}</div><button data-act="pause" data-v="until ${hm(W.clock + 60)}" data-uc="pause-hour">For an hour</button><button data-act="pause" data-v="until tomorrow at 9:00" data-uc="pause-tomorrow">Until tomorrow morning</button><button data-act="pause" data-v="until you resume" data-uc="pause-manual">Until I resume</button><div class="ph">Running tasks finish. Nothing new starts, and updates wait for you.</div></div>`; }

/* ============================== rendering: overview ============================== */
function workCell(m, g) {
  if (m.trunk) { const cs = Object.values(m.commits).filter((c) => c.goal === g.id && !c.revertOf && !c.reverted); if (cs.length) { const last = cs.sort((a, b) => (a.at < b.at ? -1 : 1))[cs.length - 1]; return `<span class="work">${commitChip(last)}<span class="soft">${cs.length} ${cs.length === 1 ? 'change' : 'changes'} on main</span></span>`; } }
  const prs = Object.values(m.prs).filter((p) => p.goal === g.id);
  const open = prs.filter((p) => p.st !== 'merged');
  const list = open.length ? open : prs;
  if (list.length) { const show = list.slice(-2); return `<span class="work">${show.map((p) => prChip(p)).join('')}${list.length > 2 ? `<span class="soft">+${list.length - 2}</span>` : ''}</span>`; }
  const ts = goalTasks(m, g.id);
  const r = ts.filter((t) => LIVE.includes(t.st)).length, f = ts.filter((t) => t.st === 'failed').length;
  if (r) return `<span class="work soft">${r} running</span>`;
  if (g.kind === 'ongoing') return `<span class="work soft">${I('repeat', 's12')}${esc(g.short || 'Ongoing')}</span>`;
  if (f) return `<span class="work soft">${f} failed</span>`;
  return `<span class="work soft">${ts.length ? `${ts.length} done` : '—'}</span>`;
}
const ARM = ['merge', 'enable', 'approve', 'job', 'connector'];
const DIRECT = ['failure', 'signin', 'handoff', 'go', 'close'];
function decAction(m, d, primary) {
  const uc = `data-uc="dec-${d.id}"`;
  const cls = primary ? 'btn-primary' : 'btn-quiet';
  if (d.kind === 'question' || d.kind === 'route') return `<button class="btn ${cls} btn-sm" data-act="open-dec" data-id="${d.id}" ${uc}>Answer</button>`;
  if (d.kind === 'review') return `<button class="btn ${cls} btn-sm" data-act="ev" data-v="${d.ev[0][1]}" ${uc}>${esc(d.ev[0][0])}</button>`;
  if (DIRECT.includes(d.kind)) return `<button class="btn ${cls} btn-sm" data-act="decide" data-id="${d.id}" ${uc}>${esc(d.yes)}</button>`;
  const armed = S.armed === d.id;
  return `<button class="btn ${cls} btn-sm ${armed ? 'armed' : ''}" data-act="decide" data-id="${d.id}" ${uc}>${esc(armed ? d.confirm : d.yes)}</button>`;
}

const KLABEL = { split: 'Belongs elsewhere?', close: 'Looks done', connector: 'Needs your approval', merge: 'Needs your approval', enable: 'Needs your approval', approve: 'Needs your approval', job: 'Needs your approval', question: 'Needs your answer', review: 'Ready for you to read', failure: 'A task failed', signin: 'Needs a sign-in', handoff: 'Needs your call', go: 'Needs your go-ahead', route: 'Where should this go?', send: 'Ready to send' };
const PH = { split: 'Or say where it goes…', close: 'Or say what is still missing…', connector: 'Or say what you want instead…', merge: 'Or say what should change before it merges…', review: 'Or say what should change…', enable: 'Or say what you want instead…', approve: 'Or say what you want instead…', job: 'Or say what you want instead…', failure: 'Or tell it what to try instead…', handoff: 'Or say what to do instead…', signin: 'Or write to the workspace…', go: 'Or add a note…', question: 'Or answer in your own words…', route: 'Or say something else…' };
/* A merge is always the same question, in the chat (3 Dec): Merge (two clicks) or Don’t merge. */
function mergeInline(m, d) {
  const p = d.pr && m.prs[d.pr];
  if (d.state !== 'open') return `<p class="mq dec-done" id="m-q${d.id}"><span class="soft">${I(d.answer === 'Not merged' ? 'x' : 'merge', 's12')} ${esc(d.answer === 'Not merged' ? 'You chose not to merge' : d.how === 'github' ? 'Merged on GitHub' : 'Merged')}${p ? ' ' + prChip(p) : ''}</span></p>`;
  const armed = S.armed === d.id;
  const ev = (d.ev || []).map(([l, r], i) => `<button class="linkbtn" data-act="ev" data-v="${r}" data-uc="resp-ev-${i}">${esc(l)}</button>`).join('');
  return `<div class="resp mergeq" data-dec="${d.id}" data-uc="merge-q-${d.id}"><p class="rk">Propose merge</p>${p ? `<p class="rsub">${prChip(p)}<span class="rpt">${esc(p.t)}</span><span class="soft">· ${esc(p.checks)}</span></p>` : ''}<p class="rq">${esc(d.q)}</p>${d.why ? `<p class="rw">${esc(d.why)}</p>` : ''}${ev ? `<p class="rev">${ev}</p>` : ''}<div class="acts"><button class="btn btn-primary btn-sm ${armed ? 'armed' : ''}" data-act="decide" data-id="${d.id}" data-uc="merge-yes">${esc(armed ? d.confirm : 'Merge')}</button><button class="btn btn-quiet btn-sm" data-act="merge-dismiss" data-id="${d.id}" data-uc="merge-no">Don’t merge</button>${p ? `<button class="tbtn" data-act="gh-merge" data-id="${d.id}" data-uc="resp-gh">${I('ext', 's12')}Merge on GitHub</button>` : ''}</div></div>`;
}
/* A pull request chip stays a plain chip; an open merge is only the Propose merge question in the chat (3 Dec). */
const openMergeFor = (m, p) => p && m.proposeMerges !== false && Object.values(m.decs).find((x) => x.state === 'open' && x.kind === 'merge' && String(x.pr) === String(p.n));
function mergeLink(m, p) { const d = openMergeFor(m, p); return d ? `<button class="linkbtn mlink" data-act="merge-goto" data-id="${d.id}" data-uc="merge-goto-${d.id}">Merge? In the chat</button>` : ''; }
/* Every question and approval is a card in the chat stream (3 Dec, as in the preview build); the reply box is
 * always the composer, and writing while a question is open answers it in your own words. */
const chatDecs = (m, gid) => openDecs(m, gid);
function decButtons(m, d) {
  const armed = S.armed === d.id; const p = d.pr && m.prs[d.pr];
  if (d.kind === 'question' || d.kind === 'route' || d.kind === 'split') {
    let btns = d.opts.map((o, i) => `<button class="btn ${i ? 'btn-quiet' : 'btn-primary'} btn-sm" data-act="answer" data-id="${d.id}" data-v="${i}" data-uc="resp-opt-${i}">${esc(o)}</button>`).join('');
    if (d.pick) btns += `<select class="sel" data-act-change="route-to" data-id="${d.id}" aria-label="Add it to a goal instead" data-uc="resp-pick"><option value="">Add it to a goal…</option>${activeGoals(m).map((x) => `<option value="${x}">${esc(m.goals[x].title)}</option>`).join('')}</select>`;
    if (d.kind === 'question' && !d.noDelegate) btns += `<button class="tbtn" data-act="delegate" data-id="${d.id}" data-uc="resp-delegate">You decide</button>`;
    return btns;
  }
  if (d.kind === 'merge') return `<button class="btn btn-primary btn-sm ${armed ? 'armed' : ''}" data-act="decide" data-id="${d.id}" data-uc="merge-yes">${esc(armed ? d.confirm : 'Merge')}</button><button class="btn btn-quiet btn-sm" data-act="merge-dismiss" data-id="${d.id}" data-uc="merge-no">Don’t merge</button>${p ? `<button class="tbtn" data-act="gh-merge" data-id="${d.id}" data-uc="resp-gh">${I('ext', 's12')}Merge on GitHub</button>` : ''}`;
  if (ARM.includes(d.kind)) return `<button class="btn btn-primary btn-sm ${armed ? 'armed' : ''}" data-act="decide" data-id="${d.id}" data-uc="resp-yes">${esc(armed ? d.confirm : d.yes)}</button>`;
  return `<button class="btn btn-primary btn-sm" data-act="decide" data-id="${d.id}" data-uc="resp-yes">${esc(d.yes)}</button>${d.alt ? `<button class="btn btn-quiet btn-sm" data-act="decide-alt" data-id="${d.id}" data-uc="resp-alt">${esc(d.alt)}</button>` : ''}${d.kind === 'review' ? `<button class="btn btn-quiet btn-sm" data-act="resp-focus" data-id="${d.id}" data-v="What should change?" data-uc="resp-note">Ask for changes</button>` : ''}`;
}
/* Every question and approval is merged into the reply line (approved 2 Dec, restored 3 Dec): the reply box carries the
 * question, its choices and your own words; the stream keeps a quiet "Asked you" marker where it was asked. */
function responseArea(m, gid, mode, t) {
  const off = mode === 'task' || mode === 'all'; const all = chatDecs(m, gid);
  const mq = off ? all.filter((d) => d.kind === 'merge') : [];
  const decs = all.filter((d) => !(off && d.kind === 'merge'));
  const g = G(m, gid);
  if (mode === 'task' && t && t.draft) { const dc = sendDecFor(m, t); return dc ? sendBox(m, dc, 'tab', (g.qDone || 0) + decs.indexOf(dc) + 1, (g.qDone || 0) + decs.length) : composer(m, gid, mode, t); }
  if (mode === 'task' && t && t.st === 'closed') return composer(m, gid, mode, t);
  if (!decs.length) { if (mq.length) return mergeNote(m, mq[0]) + composer(m, gid, mode, t); if (g && g.done && gid !== '__ws' && mode !== 'task') return doneBar(m, g); return composer(m, gid, mode, t); }
  const d = decs[0]; const pos = (g.qDone || 0) + 1, total = (g.qDone || 0) + decs.length;
  if (d.kind === 'send') return sendBox(m, d, 'chat', pos, total);
  const p = d.pr && m.prs[d.pr];
  const ev = (d.ev || []).map(([l, r], i) => `<button class="linkbtn" data-act="ev" data-v="${r}" data-uc="resp-ev-${i}">${esc(l)}</button>`).join('');
  const ph = S.respNote && S.respNote.id === d.id ? S.respNote.ph : PH[d.kind] || PH.question;
  const cls = d.anim ? 'resp enter' : 'resp'; d.anim = false;
  const uc = d.kind === 'merge' ? 'merge-q-' + d.id : 'q-' + d.id;
  const input = `<div class="compose in"><input id="resp-input" placeholder="${esc(ph)}" data-enter="resp-send" data-id="${d.id}" data-uc="resp-input" autocomplete="off"><button class="iconbtn" data-act="resp-send" data-id="${d.id}" aria-label="Send" data-uc="resp-send">${I('send', 's14')}</button></div>`;
  const label = `${esc(d.rk || (d.kind === 'merge' ? 'Propose merge' : KLABEL[d.kind] || 'Needs you'))}${total > 1 ? ` · ${pos} of ${total}` : ''}`;
  const stop = d.kind === 'merge' ? `<button class="linkbtn rk-set" data-act="merge-settings" data-uc="merge-settings" title="Stop proposing merges: workspace settings › Propose merges" aria-label="Stop proposing merges: open workspace settings">${I('set', 's12')}${isPhone() ? 'Stop proposing' : 'Stop proposing merges…'}</button>` : '';
  if (off) return `<div class="${cls} compact" data-dec="${d.id}" data-uc="${uc}"><p class="rrow"><span class="rk">${label}</span>${p ? prChip(p) : ''}<span class="rq" title="${esc(d.q)}">${refText(d.q)}</span></p><div class="rrow2"><div class="acts">${decButtons(m, d)}</div>${input}</div></div>`;
  const sub = p ? `<p class="rsub">${prChip(p)}<span class="rpt">${esc(p.t)}</span><span class="soft">· ${esc(p.checks)}</span></p>` : '';
  return `<div class="${cls} ${d.kind === 'merge' ? 'mergeq' : ''}" data-dec="${d.id}" data-uc="${uc}"><p class="rk ${stop ? 'rk-row' : ''}"><span>${label}</span>${stop}</p>${sub}<p class="rq">${refText(d.q)}</p>${d.why ? `<p class="rw">${refText(d.why)}</p>` : ''}${ev ? `<p class="rev">${ev}</p>` : ''}<div class="acts">${decButtons(m, d)}</div>${input}</div>`;
}
function doneBar(m, g) {
  const jobs = goalRecs(m, g.id).length;
  return `<div class="donebar" data-uc="done-bar">${I('check-c', 's16')}<span class="grow"><b>Done ${esc(lc(g.done))}.</b> <span class="soft">${esc((g.state || '').replace(/^Done[:.]?\s*/, ''))}${jobs ? ` ${jobs === 1 ? 'Its job is' : `Its ${jobs} jobs are`} paused.` : ''}</span></span><button class="btn btn-primary btn-sm" data-act="goal-reopen" data-uc="goal-reopen-bar">Reopen goal</button></div>`;
}
function mergeNote(m, d) { const p = d.pr && m.prs[d.pr]; return `<p class="mnote soft small" data-uc="merge-note">${I('merge', 's12')}<span>Propose merge${p ? ' ' + prChip(p) : ''} waits in the chat.</span><button class="linkbtn" data-act="merge-goto" data-id="${d.id}" data-uc="merge-note-go">Answer it there</button></p>`; }
function composer(m, gid, mode, t) {
  const box = (id, ph, enter) => `<div class="compose"><input id="${id}" placeholder="${esc(ph)}" data-enter="${enter}" data-uc="${id}" autocomplete="off"><button class="iconbtn" data-act="${enter}" aria-label="Send" data-uc="${id.replace('input', 'send')}">${I('send', 's14')}</button></div>`;
  if (mode === 'ws') return box('ws-input', S.composeHint || `Ask ${m.name}, or describe new work`, 'ws-say');
  if (mode === 'all') return box('goal-input', 'Ask about these tasks', 'goal-say');
  if (mode === 'task') return box('task-input', LIVE.includes(t.st) ? 'Tell this task something' : t.st === 'closed' ? 'Closed after 7 days · write to reopen it' : 'Ask about this task', 'task-say');
  const od = chatDecs(m, gid)[0];
  return box('goal-input', od ? (od.kind === 'merge' ? 'Or say what should change before it merges…' : PH[od.kind] || PH.question) : `Write about ${lc(G(m, gid).title)}`, 'goal-say');
}
/* One rule for the task dot, everywhere a task shows (2 Dec). Waiting on CI or another task is still in progress;
 * waiting on you means an open question, review or draft names this task. Closed after inactivity is not a failure. */
const TSTATES = { queued: ['d-off', 'Queued', 'Not started yet.'], running: ['d-run', 'In progress', 'An agent is working on it, or it waits on CI or another task.'], you: ['d-wait', 'Waiting on you', 'It needs your answer, review or merge.'], done: ['d-done', 'Done', 'Finished; nothing is left for you.'], failed: ['d-fail', 'Failed', 'It stopped on an error. The task says why.'], cancelled: ['d-cancelled', 'Cancelled', 'Stopped by you, or replaced by a newer run.'], closed: ['d-closed', 'Closed after 7 days', 'No activity for 7 days, so it was closed. Not a failure, and not final: write to it to reopen it, any time until it is deleted; archived tasks can be unarchived.'] };
function mgrOfTask(t) { return W.morder.map((id) => W.mgrs[id]).find((x) => x.tasks[t.id] === t) || M(); }
function taskState(t) {
  if (!t) return 'queued';
  if (['queued', 'running', 'failed', 'cancelled'].includes(t.st)) return t.st;
  if (t.st === 'closed') return t.closedBy === 'idle' ? 'closed' : 'cancelled';
  const m = mgrOfTask(t);
  const asks = Object.values(m.decs).some((d) => d.state === 'open' && (d.task === t.id || (d.ev || []).some(([, r]) => r === 'task:' + t.id)));
  if (t.st === 'waiting') return t.draft || asks ? 'you' : 'running';
  if (t.st === 'done') return asks ? 'you' : 'done';
  return 'queued';
}
const tdot = (t) => TSTATES[taskState(t)][0];
const tdotH = (t) => { const s = TSTATES[taskState(t)]; return `<span class="dot ${s[0]}" title="${s[1]}" aria-label="${s[1]}"></span>`; };
function legendBody() { return `<p class="kick">What the dots mean</p><h3>Task states</h3><div class="legend">${Object.keys(TSTATES).map((k) => `<div class="lg-r"><span class="dot ${TSTATES[k][0]}"></span><span class="grow"><b>${TSTATES[k][1]}</b><span class="soft small"> ${esc(TSTATES[k][2])}</span></span></div>`).join('')}<div class="psep"></div><div class="lg-r"><span class="rstrip"><i class="o-nothing"></i></span><span class="grow soft small">In a routine’s runs, a short gray mark means it ran and had nothing to do.</span></div></div>`; }
function legendBtn(w) { w = w || 'rail'; return `<button class="iconbtn lg-b" data-act="legend" data-v="${w}" data-uc="dot-legend${w === 'rail' ? '' : '-' + w}" aria-label="What the dots mean" title="What the dots mean: queued, in progress, waiting on you, done, failed, cancelled, closed after 7 days (write to reopen)">${I('info', 's12')}</button>`; }
const tlabel = (t) => (t.draft ? { running: 'Drafting', waiting: 'Draft ready', done: 'Sent' }[t.st] : null) || TSTATES[taskState(t)][1];
function msgHTML(m, c, inTask) {
  if (c.who === 'day') return `<div class="day">${esc(c.text)}</div>`;
  if (c.who === 'intent') return intentCard(m, c);
  if (c.who === 'find') return wcFindMsg(m, c);
  if (c.who === 'you') return `<div class="mu" id="m-${c.id}">${c.to && !inTask ? `<span class="to">To ${esc(c.to)}</span>` : ''}${refText(c.text)}</div>${c.outs ? wcOutsHTML(m, c) : ''}`;
  if (c.who === 'mgr') { const lg = c.link && m.goals[c.link]; return `<div class="mm" id="m-${c.id}"><span class="meta">Manager · ${esc(c.at || '')}</span>${refText(c.text)}${lg ? `<button class="golink" data-act="goal" data-id="${c.link}">${I(lg.kind === 'ongoing' ? 'repeat' : 'target', 's12')}${esc(lg.title)}${I('chev', 's12')}</button>` : ''}</div>`; }
  if (c.who === 'quiet') { const lg = c.link && m.goals[c.link]; return `<div class="mq ${c.place ? 'place' : ''}" id="m-${c.id}"><span>${esc(c.at || '')}</span><span>${refText(c.text)}${lg ? ` <button class="linkbtn" data-act="goal" data-id="${c.link}">Open it</button>` : ''}${c.all ? ` <button class="linkbtn" data-act="tab" data-v="all" data-uc="mq-all">All tasks</button>` : ''}${c.cfg ? ` <button class="linkbtn" data-act="cfg-link" data-uc="cfg-link">Agent settings</button>` : ''}${c.doneLink ? ` <button class="linkbtn" data-act="done-list" data-uc="filed-done">See the done goals</button>` : ''}${c.closedLink ? ` <button class="linkbtn" data-act="closed-ws" data-uc="filed-closed">Closed workspaces</button>` : ''}</span></div>`; }
  if (c.who === 'dec' && m.decs[c.dec] && m.decs[c.dec].state === 'withdrawn') return '';
  if (c.who === 'dec' && m.decs[c.dec] && m.decs[c.dec].kind === 'merge') { const d = m.decs[c.dec]; if (d.state === 'open' && m.proposeMerges === false) { const p = d.pr && m.prs[d.pr]; return `<p class="mq" id="m-${d.id}"><span>${esc(c.at || '')}</span><span>${p ? prChip(p) + ' ' : ''}Ready to merge <span class="soft">· proposals are off in settings</span></span></p>`; } if (d.state !== 'open') return mergeInline(m, d); }
  if (c.who === 'dec') { const d = m.decs[c.dec]; if (!d || (d.state === 'open' && openDecs(m, d.goal)[0] !== d)) return ''; const p = d.pr && m.prs[d.pr]; const chip = p ? ' ' + prChip(p) : ''; return `<div class="mq ${d.state === 'open' ? 'askq' : ''}" id="m-${d.id}"><span>${esc(c.at || '')}</span><span>${d.state === 'open' ? `Asked you: <b>${refText(d.kind === 'send' ? chatQ(m, d) : d.q)}</b>${p && !(d.q || '').includes('#' + p.n) ? chip : ''} <span class="soft">· in the reply box</span>` : `Asked: ${refText(d.q)}${p && !(d.q || '').includes('#' + p.n) ? chip : ''}${gh(d) ? ' <span class="soft">· merged on GitHub</span>' : ''}`}</span></div>`; }
  if (c.who === 'change') {
    const k = m.commits[c.commit]; if (!k) return '';
    return `<div class="chg" id="m-${c.id}"><div class="chg-h">${I('commit', 's14')}<span class="grow">${k.revertOf ? `Reverted ${esc(k.revertOf)} on main` : `Landed on main · ${esc(k.msg)}`}${k.reverted ? ' <span class="soft">· reverted</span>' : ''}</span>${commitChip(k)}<span class="soft tm">${esc(c.at || '')}</span></div><div class="chg-b">${k.files.map((f, i) => `<button class="chg-f" data-act="open-doc" data-id="${k.sha}" data-v="${i}" data-uc="chg-${k.sha}-${i}"><span class="mono grow">${esc(f.f)}</span><span class="mono soft">${f.isNew ? 'new · ' : ''}${esc(f.s)}</span></button>`).join('')}</div>${!inTask && !k.revertOf && !k.reverted ? `<div class="chg-a"><span class="soft small">${k.files.length} ${k.files.length === 1 ? 'doc' : 'docs'} · ${esc(sumStat(k.files))} · no pull request</span><span class="grow"></span><button class="tbtn" data-act="revert" data-id="${k.sha}" data-uc="revert-${k.sha}">Revert</button></div>` : ''}</div>`;
  }
  if (c.who === 'task' || c.who === 'rec') {
    const isT = c.who === 'task'; const t = isT ? m.tasks[c.task] : m.recs[c.rec]; if (!t) return '';
    const p = isT && t.pr && m.prs[t.pr]; const cmt = isT && t.commit && m.commits[t.commit];
    const act = isT ? (S.view === 'goal' && S.goal === t.goal ? `data-act="tab" data-v="${c.task}" data-uc="mt-${c.task}"` : `data-act="at-open-g" data-id="${t.goal}:${t.id}" data-uc="mt-${c.task}"`) : `data-act="drawer" data-v="rec:${c.rec}" data-uc="mr-${c.rec}"`;
    return `<div class="mt" role="button" tabindex="0" id="m-${c.id}" ${act}>${isT ? `${tdotH(t)}` : `<span class="soft">${I('repeat', 's14')}</span>`}<span class="grow"><span class="tt">${esc(t.t)}${p ? ' ' + prChip(p) : ''}${cmt ? ' ' + commitChip(cmt) : ''}${isT && isReview(t) ? ' ' + vdPill(t) : ''}</span><span class="ts">${refText(c.text)}</span></span><span class="soft tm">${esc(c.at || '')}</span>${I('chev', 's14 soft')}</div>`;
  }
  return '';
}
function goalMenu(m, g, phoneMenu) {
  const aut = { '': 'Like the workspace', ask: 'Asks first', routine: 'Handles the routine', all: 'Handles all it may' };
  const nt = { '': 'Like the workspace', decisions: 'Decisions only', everything: 'Everything', off: 'Off' };
  const others = activeGoals(m).filter((x) => x !== g.id && x !== '__ws');
  const wsT = W.morder.filter((id) => id !== m.id);
  const moveWs = wsT.length && g.id !== '__ws' ? `<label class="prow2"><span>Move to workspace</span><select class="sel" data-act-change="goal-move-ws" data-id="${g.id}" data-uc="goal-move-ws"><option value="">Another workspace…</option>${wsT.map((id) => `<option value="${id}">${esc(W.mgrs[id].name)}</option>`).join('')}</select></label>` : '';
  const edit = `<button data-act="gedit-rename" data-id="${g.id}" data-uc="goal-rename">${I('wrench', 's14')}<span class="grow">Rename</span></button>${others.length ? `<label class="prow2"><span>Merge into</span><select class="sel" data-act-change="gedit-merge" data-id="${g.id}" data-uc="goal-merge"><option value="">Another goal…</option>${others.map((x) => `<option value="${x}">${esc(m.goals[x].title)}</option>`).join('')}</select></label>` : ''}${moveWs}<div class="psep"></div>`;
  return `<div class="pop wide" role="menu"><div class="ph">This goal</div>${edit}<label class="prow2"><span>Kind</span><select class="sel" data-act-change="goal-kind" data-uc="goal-kind"><option value="once" ${g.kind !== 'ongoing' ? 'selected' : ''}>One-off</option><option value="ongoing" ${g.kind === 'ongoing' ? 'selected' : ''}>Recurring</option></select></label><label class="prow2"><span>Does alone</span><select class="sel" data-act-change="goal-autonomy">${Object.keys(aut).map((k) => `<option value="${k}" ${g.autonomy === k ? 'selected' : ''}>${aut[k]}</option>`).join('')}</select></label><label class="prow2"><span>Notify me</span><select class="sel" data-act-change="goal-notify">${Object.keys(nt).map((k) => `<option value="${k}" ${g.notify === k ? 'selected' : ''}>${nt[k]}</option>`).join('')}</select></label><div class="psep"></div>${g.done ? '<button data-act="goal-reopen" data-uc="goal-reopen">Reopen this goal</button>' : ''}${phoneMenu ? `<button data-act="goal-settings" data-uc="goal-settings">${I('set', 's14')}<span class="grow">Goal settings</span></button>` : ''}${wfReach() ? (() => { const ws = [...new Set(goalTasks(m, g.id).map(wfOfTask).concat(goalRecs(m, g.id).map((r) => r.what && r.what.wf).filter(Boolean)))].filter((x) => wfGet(x)).slice(0, 4); return ws.length ? `<div class="ph">Workflows it uses</div>${ws.map((x) => `<button data-act="wf-open" data-v="${x}" data-uc="goal-wf-${x}">${I('wrench', 's14')}<span class="grow mono">${esc(x)}</span></button>`).join('')}<div class="psep"></div>` : ''; })() : ''}<button data-act="drawer" data-v="gmem:${g.id}" data-uc="goal-memory">Memory <span class="soft">· ${(g.memory || []).length} of its own, ${m.memory.length} shared</span></button></div>`;
}
function goalHead(m, g, slim) {
  const nd = goalNeeds(m, g.id);
  const menu = S.menu === 'goal' ? goalMenu(m, g) : '';
  const has = goalTasks(m, g.id).length || goalRecs(m, g.id).length || g.kind === 'ongoing';
  const pnl = has ? `<button class="iconbtn ${S.panel === false ? '' : 'on'}" data-act="panel-toggle" data-uc="panel-toggle" aria-pressed="${S.panel !== false}" aria-label="${S.panel === false ? 'Show' : 'Hide'} the task panel" title="${S.panel === false ? 'Show' : 'Hide'} tasks">${I('list')}</button>` : '';
  const ctl = `<div class="gctl">${g.done ? '' : `<button class="btn btn-ghost btn-sm" data-act="goal-pause" data-uc="goal-pause">${I(g.paused ? 'play' : 'pause', 's14')}${g.paused ? 'Resume goal' : 'Pause goal'}</button>`}<span class="anchor"><button class="iconbtn" data-act="goal-menu" aria-label="More for this goal" title="Goal settings, close" data-uc="goal-menu">${I('more')}</button>${menu}</span>${pnl}</div>`;
  const kind = `<span class="gkind" title="${g.kind === 'ongoing' ? 'Recurring goal' : 'One-off goal'}" aria-label="${g.kind === 'ongoing' ? 'Recurring goal' : 'One-off goal'}">${I(g.kind === 'ongoing' ? 'repeat' : 'target', 's14')}</span>`;
  const title = `<div class="ghr"><h2>${kind}${esc(g.title)}${g.paused ? '<span class="pz">Paused</span>' : ''}${g.done ? `<span class="pz">Done ${esc(lc(g.done))}</span>` : ''}</h2>${ctl}</div>`;
  if (slim) return `<div class="ghead slim">${title}</div>`;
  const jobs = goalRecs(m, g.id);
  const tj = jobs.filter((r) => r.temp && !r.ended);
  const jl = g.kind === 'ongoing' ? `<p class="gjobs">${I('repeat', 's12')}Recurring${jobs.length ? ` · ${jobs.map((r) => `${esc(r.t)} <span class="soft">${esc(lc(r.how))}</span>`).join(' · ')}` : ` · ${esc(lc(g.cadence || 'on a schedule'))}`}</p>` : tj.length ? `<p class="gjobs">${I('refresh', 's12')}${tj.length === 1 ? 'Temporary job' : 'Temporary jobs'} · ${tj.map((r) => `${esc(r.t)} <span class="soft">${esc(lc(r.how))}, until the goal ends</span>`).join(' · ')}</p>` : '';
  return `<div class="ghead">${title}${jl}<div class="now"><span class="st">${refText(g.state)}</span>${g.next && !g.done ? `<span class="nx ${nd ? 'you' : ''}">Next: ${esc(lc(g.next))}</span>` : ''}</div></div>`;
}


function taskView(m, g, t) {
  const files = taskFiles(m, t); const st = taskStat(m, t);
  const asset = t.asset && m.assets[t.asset];
  const cmt = t.commit && m.commits[t.commit];
  const rv = isReview(t);
  const subs = [];
  if (t.draft) subs.push(['draft', t.draft.sent ? 'Your review' : 'Draft review'], ['github', 'On GitHub']);
  else {
    if (rv) subs.push(['review', `Review <span class="cnt">${esc(verdict(t).short)}</span>`]);
    if (files.length) subs.push(['changes', `Changes <span class="cnt">${files.length}</span>`]);
    if (asset) subs.push(['file', 'File']);
  }
  subs.push(['activity', 'Activity']);
  const sub = subs.some(([k]) => k === S.sub) ? S.sub : subs[0][0];
  S.shownSub = sub;
  const p = t.pr && m.prs[t.pr];
  const acts = `${t.st === 'failed' ? `<button class="btn btn-quiet btn-sm" data-act="task-retry" data-id="${t.id}" data-uc="task-retry">Retry</button>` : ''}${t.st === 'running' ? `<button class="btn btn-quiet btn-sm" data-act="task-stop" data-id="${t.id}" data-uc="task-stop">Stop</button>` : ''}<button class="btn btn-ghost btn-sm" data-act="toast" data-v="In cezar this opens the full task: its whole thread, diff and files." data-uc="open-full">${I('ext', 's14')}Open full task</button>${taskMoveSel(m, t)}`;
  const back = `<button class="iconbtn tv-back" data-act="tab-close" data-uc="tab-close" aria-label="Back to the chat" title="Back to the chat">${I('back')}</button>`;
  const head = `<div class="tv-head">${back}<div class="grow"><p class="tv-t">${esc(t.t)}</p><p class="tv-st">${tdotH(t)}${tlabel(t)} ${LIVE.includes(t.st) ? 'since' : '·'} ${t.day ? esc(t.day) + ' ' : ''}${esc(t.at)}<span class="tv-model">· ran on ${esc(t.agent)} · ${esc(t.account)} account</span></p><p class="tv-meta"><button class="chip-ref t-neutral" data-act="wf-open" data-v="${wfOfTask(t)}" data-uc="tv-wf" title="The workflow it runs">${I('wrench', 's12')}${esc(wfOfTask(t))}</button>${p ? prChip(p) : ''}${cmt ? commitChip(cmt) : ''}${asset ? assetChip(asset) : ''}${rv ? vdPill(t) : ''}${st && !rv ? `<span class="mono">${esc(st)}</span>` : ''}<span class="mono soft">${I('branch', 's12')} ${m.trunk ? 'main' : esc(t.branch)}</span></p></div><div class="acts">${acts}</div></div>`;
  const subbar = `<div class="subtabs" role="tablist">${subs.map(([k, l]) => `<button role="tab" aria-selected="${sub === k}" data-act="sub" data-v="${k}" data-uc="sub-${k}">${l}</button>`).join('')}</div>`;
  let body = '';
  if (sub === 'draft') {
    body = draftTab(m, t);
  } else if (sub === 'github') {
    body = githubTab(m, t);
  } else if (sub === 'review') {
    body = reviewBody(m, t);
  } else if (sub === 'changes') {
    body = `${cmt ? `<p class="landed">${I('commit', 's14')}<span>Landed on main as</span>${commitChip(cmt)}<span class="soft">· ${files.length} ${files.length === 1 ? 'doc' : 'docs'} changed · ${esc(sumStat(files))} · no pull request, no merge</span></p>` : `<p class="soft small">${files.length} ${files.length === 1 ? 'file' : 'files'} changed${st ? ` · ${esc(st)}` : ''}${t.diffOf ? ' · the pull request this task reviewed' : ''}</p>`}${files.map(diffBlock).join('')}<p class="soft small">The parts worth reading. The full diff is in cezar.</p>`;
  } else if (sub === 'file') {
    body = `<div class="doc"><p class="kick">${esc(asset.file)} · ${asset.st === 'review' ? 'waiting for your review' : asset.st === 'changes' ? 'you asked for changes' : 'accepted'}</p><h3 class="dt">${esc(asset.t)}</h3>${asset.body.map(([h, x]) => `<h4>${esc(h)}</h4><p>${esc(x)}</p>`).join('')}</div>`;
  } else {
    const msgs = g.chat.filter((c) => c.task === t.id || c.re === t.id || c.toTask === t.id);
    body = `<p class="lead">${esc(t.summary || '')}</p>${m.trunk && LIVE.includes(t.st) ? `<p class="landed soft">${I('commit', 's14')}<span>Pushes to main when it is done. No pull request.</span></p>` : ''}${t.log && t.log.length ? `<div class="log">${t.log.map(esc).join('\n')}</div>` : ''}${msgs.length ? `<p class="kick">In the goal’s chat</p><div class="tmsgs">${msgs.map((c) => msgHTML(m, c, true)).join('')}</div>` : ''}`;
  }
  return `<div class="tv" data-keep="tv-${t.id}-${sub}">${head}${subbar}<div class="tv-b">${body}</div></div>`;
}
function reviewBody(m, t) {
  const v = verdict(t); const p = t.diffOf && m.prs[t.diffOf]; const live = LIVE.includes(t.st);
  const head = `<div class="rv-verdict v-${v.tone}">${I(v.tone === 'ok' ? 'check-c' : v.tone === 'run' ? 'refresh' : 'x-c', 's14')}<span class="grow"><b>${esc(v.long)}</b>${live ? '' : `<span class="soft"> · reviewed ${esc(t.at)}${p ? ` · ${esc((p.size || '').split(' · ')[0])}` : ''}</span>`}</span>${p ? prChip(p) : ''}</div>`;
  const findings = t.findings && t.findings.length ? `<p class="kick">Findings</p><div class="findings">${t.findings.map(([s, x, fx]) => `<div class="finding"><span class="sev ${s}">${s === 'imp' ? 'Important' : 'Nit'}</span><span>${esc(x)}</span><span class="fx">${esc(fx)}</span></div>`).join('')}</div>` : '';
  const planned = (title, note, body) => `<div class="planned-sec"><p class="kick">${title}<span class="planned" title="Not in cezar yet: shown here with sample content">Planned</span></p><p class="soft small">${note}</p>${body}</div>`;
  const inl = (t.inline || []).length ? t.inline.map((c) => `<div class="icm"><div class="icm-h"><span class="mono">${esc(c.f)}:${c.l}</span><span class="soft">· ${esc(c.st)}</span></div><div class="icm-code mono">${esc(c.code)}</div><p>${esc(c.text)}</p>${c.st === 'proposed' ? `<div class="acts"><button class="btn btn-quiet btn-sm" data-act="toast" data-v="Planned: posts this comment on the pull request.">Post on GitHub</button><button class="tbtn" data-act="toast" data-v="Planned: edit the comment before it is posted.">Edit</button><button class="tbtn" data-act="toast" data-v="Planned: drops this comment.">Drop</button></div>` : ''}</div>`).join('') : `<p class="rempty">${live ? 'Comments appear here as the review finds them.' : 'No inline comments: nothing to point at.'}</p>`;
  const ghc = (t.gh || []).length ? t.gh.map((c) => `<div class="ghc"><span class="ghc-who">${esc(c.who)}</span><span class="soft"> · ${esc(c.at)}</span><p>${esc(c.text)}</p></div>`).join('') : '<p class="rempty">No comments on the pull request yet.</p>';
  return head + findings + planned('Proposed inline comments', 'The comments this review wants on specific lines. You post, edit or drop each one.', inl) + planned('Comments on GitHub', 'The pull request’s own conversation, people and bots, next to the review.', ghc);
}
function goalPage() {
  const m = M(); const g = m.goals[S.goal];
  const ts = goalTasks(m, g.id); const recs = goalRecs(m, g.id);
  const showPanel = (ts.length || recs.length || g.kind === 'ongoing') && S.panel !== false;
  const t = !['chat', 'all', 'tasks'].includes(S.tab) ? m.tasks[S.tab] : null;
  const body = S.tab === 'all' ? allTasksView(m, g, ts) : t ? taskView(m, g, t) : `<div class="conv" data-keep="conv-${g.id}">${g.chat.map((c) => msgHTML(m, c)).join('')}</div>`;
  return `<div class="gpage ${showPanel ? '' : 'norail'}"><div class="gmain">${body}<div class="gcompose">${responseArea(m, g.id, S.tab === 'all' ? 'all' : t ? 'task' : 'goal', t)}</div></div>${showPanel ? rail(m, g, ts, recs) : ''}</div>`;
}

/* One row per pull request (3 Dec): its implementing, review and fix tasks fold into it; the row shows what matters
 * most (waiting on you, running, failed, then the PR's own state) and the latest time. Code without a PR keeps its row. */
const PR_RANK = { you: 0, running: 1, failed: 2, queued: 3 };
function prGroups(m, ts) {
  const by = {}, rows = [];
  ts.forEach((t) => { const p = t.pr && m.prs[t.pr]; if (p) { if (!by[p.n]) { by[p.n] = { kind: 'pr', p, tasks: [] }; rows.push(by[p.n]); } by[p.n].tasks.push(t); } else if (isCode(m, t)) rows.push({ kind: 'task', t, tasks: [t] }); });
  rows.forEach((r) => {
    r.tasks.sort((a, b) => b.ord - a.ord); r.ord = r.tasks[0].ord; r.at = r.tasks[0].at; r.day = r.tasks[0].day;
    const sts = r.tasks.map(taskState); const asks = r.kind === 'pr' && !!openMergeFor(m, r.p);
    r.st = asks || sts.includes('you') ? 'you' : sts.includes('running') ? 'running' : sts.includes('failed') ? 'failed' : sts.includes('queued') ? 'queued' : 'done';
    r.main = r.tasks.find((t) => !isReview(t) && !/^re-?review|^fix review/i.test(t.t)) || r.tasks.find((t) => !isReview(t)) || r.tasks.find((t) => taskState(t) === 'you') || r.tasks[0];
    r.title = r.kind === 'pr' ? (r.main && !isReview(r.main) && !/^re-?review|^fix review/i.test(r.main.t) ? r.main.t : r.p.t) : r.t.t;
  });
  return rows.sort((a, b) => ((b.st === 'you') - (a.st === 'you')) || b.ord - a.ord);
}
function prStateLabel(m, r) { if (r.st !== 'done') return TSTATES[r.st][1]; return r.kind === 'pr' ? (r.p.st === 'merged' ? 'Merged' : 'Open') : 'Done'; }
function prGroupRow(m, r, cls) {
  const sel = r.tasks.some((t) => S.tab === t.id); const open = !!(S.prOpen || {})[r.kind === 'pr' ? r.p.n : r.t.id];
  const key = r.kind === 'pr' ? r.p.n : r.t.id; const n = r.tasks.length; const st = TSTATES[r.st];
  const fold = n > 1 ? `<button class="linkbtn prg-n" data-act="pr-fold" data-v="${key}" data-uc="pr-fold-${key}" aria-expanded="${open}">${n} tasks</button>` : '';
  const nested = open ? `<div class="prg-in">${r.tasks.map((t) => `<div class="ritem nested ${S.tab === t.id ? 'on sel' : ''}" role="button" tabindex="0" data-act="tab" data-v="${t.id}" data-uc="rail-task-${t.id}">${tdotH(t)}<span class="grow"><span class="rt">${esc(t.t)}</span><span class="sub"><span>${tlabel(t)} ${t.day ? esc(t.day) + ' ' : ''}${esc(t.at)}</span></span></span></div>`).join('')}</div>` : '';
  return `<div class="ritem prg ${cls || ''} ${sel ? 'on sel' : ''}" role="button" tabindex="0" data-act="tab" data-v="${r.main.id}" data-uc="${n > 1 ? 'rail-pr-' + key : 'rail-task-' + r.main.id}" aria-pressed="${sel}"><span class="dot ${st[0]}" title="${st[1]}"></span><span class="grow"><span class="rt">${esc(r.title)}</span><span class="sub">${r.kind === 'pr' ? prChip(r.p) + mergeLink(m, r.p) + (r.p.base ? `<span class="stk" title="Stacked on #${r.p.base}">↳ on #${r.p.base}</span>` : '') + (r.p.mine || r.p.by === 'you' ? '<span class="yours">Yours</span>' : '') : ''}${(() => { const rv = r.tasks.find(isReview); return rv ? vdPill(rv) : ''; })()}<span class="${r.st === 'you' ? 'you' : ''}">${esc(prStateLabel(m, r))} ${r.day ? esc(r.day) + ' ' : ''}${esc(r.at)}</span>${fold}</span></span></div>${nested}`;
}
function rail(m, g, ts, recs) {
  const q = (S.pnlQ || '').trim().toLowerCase();
  const hay = (t) => { const p = t.pr && m.prs[t.pr]; return `${t.t} ${p ? `#${p.n} ${p.t} ${p.by}` : ''}`.toLowerCase(); };
  const match = (t) => !q || hay(t).includes(q);
  const mine = (p) => !!p && (p.mine || p.by === 'you');
  const code = ts.filter((t) => isCode(m, t));
  const rootOf = (p) => p.base || p.n;
  const myRoots = new Set(code.map((t) => t.pr && m.prs[t.pr]).filter((p) => mine(p)).map(rootOf));
  const prKey = (t) => { const p = t.pr && m.prs[t.pr]; if (!p) return [2, 0, -t.ord]; return [myRoots.has(rootOf(p)) ? 0 : 1, rootOf(p), p.base ? 1 : 0, -t.ord]; };
  const cmp = (a, b) => { const x = prKey(a), y = prKey(b); for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1; } return 0; };
  const codeShown = code.filter(match).sort(cmp);
  const other = ts.filter((t) => !isCode(m, t));
  const live = other.filter((t) => LIVE.includes(t.st));
  const fin = other.filter((t) => !LIVE.includes(t.st)).sort((a, b) => b.ord - a.ord);
  const many = other.length > 8 && !q;
  const otherShown = q ? other.filter(match).sort((a, b) => b.ord - a.ord) : [...live, ...(many ? fin.slice(0, 3) : fin)];
  const miniShown = new Set();
  const row = (t) => { const p = t.pr && m.prs[t.pr]; const cmt = t.commit && m.commits[t.commit]; const rv = isReview(t); const st = rv ? '' : taskStat(m, t); const stack = p && p.base ? `<span class="stk" title="Stacked on #${p.base}">↳ on #${p.base}</span>` : ''; return `<div class="ritem ${S.tab === t.id ? 'on sel' : ''} ${p && p.base ? 'stacked' : ''}" role="button" tabindex="0" data-act="tab" data-v="${t.id}" data-uc="rail-task-${t.id}" aria-pressed="${S.tab === t.id}" title="${S.tab === t.id ? 'Open · click again to go back to the goal chat' : 'Open this task'}">${tdotH(t)}<span class="grow"><span class="rt">${esc(t.t)}${t.origin === 'classic' ? ' <span class="ctag c">Classic</span>' : ''}</span><span class="sub">${p ? prChip(p) + (isCode(m, t) && !miniShown.has(p.n) ? (miniShown.add(p.n), mergeLink(m, p)) : '') : ''}${stack}${mine(p) ? '<span class="yours">Yours</span>' : ''}${cmt ? commitChip(cmt) : ''}${rv ? vdPill(t) : ''}${t.asset && m.assets[t.asset] ? assetChip(m.assets[t.asset]) : ''}${st ? `<span class="mono">${esc(st)}</span>` : ''}<span>${tlabel(t)} ${t.day ? esc(t.day) + ' ' : ''}${esc(t.at)}</span></span></span></div>`; };
  const sec = (cls, title, body) => `<div class="rsec ${cls}"><h4>${title}</h4>${body}</div>`;
  const rs = rtRailSection(m, g);
  const jobs = sec(g.done ? 'jobs-off' : '', `Routines${rs.n ? ` <span class="cnt">${rs.n}</span>` : ''}`, rs.ovs + rs.rows + (g.done ? '' : `<button class="tbtn addjob" data-act="add-job" data-uc="add-job">${I('plus', 's12')}Add a routine</button>`));
  const search = ts.length > 3 ? `<div class="compose pnl-q"><span class="soft">${I('search', 's14')}</span><input id="pnl-q" placeholder="Find a task or pull request" value="${esc(S.pnlQ || '')}" data-bind="pnlq" data-uc="pnl-q" autocomplete="off"></div>` : '';
  const head = `<div class="pnl-h"><b>Tasks</b><span class="cnt">${ts.length}</span>${legendBtn()}<span class="grow"></span><button class="iconbtn pnl-x" data-act="panel-toggle" data-uc="panel-hide" aria-label="Hide the task panel" title="Hide tasks">${I('x', 's14')}</button></div>`;
  const all = ts.length ? `<button class="rall ${S.tab === 'all' ? 'on' : ''}" data-act="tab" data-v="all" data-uc="rail-all" aria-pressed="${S.tab === 'all'}" title="${S.tab === 'all' ? 'Back to the chat' : 'Open the full list'}"><span>See all tasks</span><span class="grow"></span>${I(S.tab === 'all' ? 'x' : 'chev', 's12')}</button>` : '';
  const groups = prGroups(m, ts.filter(match)); const inGroup = new Set(groups.flatMap((x) => x.tasks.map((t) => t.id)));
  const allGroups = q ? groups : prGroups(m, ts); const shownG = q ? groups : groups.slice(0, 5);
  const more = !q && allGroups.length > 5 ? `<button class="tbtn rmore" data-act="at-code" data-uc="rail-code-all">Show all ${allGroups.length}</button>` : '';
  const codeSec = shownG.length ? sec('pinned', `Code changes <span class="cnt">${allGroups.length}</span>`, shownG.map((x) => prGroupRow(m, x)).join('') + more) : '';
  const other2 = other.filter((t) => !inGroup.has(t.id) && !(t.pr && m.prs[t.pr]));
  const live2 = other2.filter((t) => LIVE.includes(t.st)); const fin2 = other2.filter((t) => !LIVE.includes(t.st)).sort((a, b) => b.ord - a.ord);
  const otherShown2 = q ? other2.filter(match).sort((a, b) => b.ord - a.ord) : [...live2, ...(other2.length > 8 ? fin2.slice(0, 3) : fin2)];
  const otherSec = otherShown2.length ? sec('', `${allGroups.length ? 'Other tasks' : 'Tasks'} <span class="cnt">${other2.length}</span>`, otherShown2.map(row).join('')) : q && !shownG.length ? '<p class="rempty">No task matches.</p>' : '';
  return `<aside class="rail" id="goal-panel" data-keep="rail-${g.id}" aria-label="Tasks of this goal">${head}${search}${codeSec}${otherSec}${all}${jobs}</aside>`;
}

function allTasksView(m, g, ts) {
  const all = ts.slice().sort((a, b) => b.ord - a.ord);
  const found = (t) => isReview(t) && t.st === 'done' && (t.findings || []).length > 0;
  const clean = (t) => isReview(t) && t.st === 'done' && !(t.findings || []).length;
  const groupsAll = prGroups(m, all);
  const filters = [['all', 'All', all.length], ['code', 'Code changes', groupsAll.length], ['live', 'Running', all.filter((t) => LIVE.includes(t.st)).length], ['failed', 'Failed', all.filter((t) => t.st === 'failed').length]];
  const sentAs = (t, v) => !!(t.draft && t.draft.sent && t.draft.sent.verdict === v);
  const tosend = (t) => !!(t.draft && !t.draft.sent && t.st === 'waiting');
  if (all.some((t) => t.draft)) filters.push(['tosend', 'To send', all.filter(tosend).length], ['changes', 'Changes requested', all.filter((t) => sentAs(t, 'changes')).length], ['approved', 'Approved', all.filter((t) => sentAs(t, 'approve')).length]);
  else if (all.some(isReview)) filters.push(['findings', 'With findings', all.filter(found).length], ['clean', 'Clean', all.filter(clean).length]);
  const f = S.atFilter || 'all'; const q = (S.atQ || '').trim().toLowerCase();
  const title = (t) => { const p = t.pr && m.prs[t.pr]; return t.t + (p && isReview(t) ? ` · ${p.t}` : ''); };
  let list = all.filter((t) => f === 'all' || (f === 'live' && LIVE.includes(t.st)) || (f === 'failed' && t.st === 'failed') || (f === 'findings' && found(t)) || (f === 'clean' && clean(t)) || (f === 'tosend' && tosend(t)) || (f === 'changes' && sentAs(t, 'changes')) || (f === 'approved' && sentAs(t, 'approve')) || f === 'code');
  if (q) list = list.filter((t) => title(t).toLowerCase().includes(q));
  const lim = S.atLimit || 40; let lastDay = null;
  const seenPr = new Set();
  const grow = (x) => { const key = x.kind === 'pr' ? x.p.n : x.t.id; const open = !!(S.prOpen || {})[key]; const st = TSTATES[x.st]; return `<div class="at-row prg" role="button" tabindex="0" data-act="at-open" data-id="${x.main.id}" data-uc="at-pr-${key}"><span class="dot ${st[0]}" title="${st[1]}"></span><span class="grow at-t">${esc(x.title)}</span>${x.kind === 'pr' ? prChip(x.p) : ''}${(() => { const rv = x.tasks.find(isReview); return rv ? vdPill(rv) : ''; })()}${x.tasks.length > 1 ? `<button class="linkbtn prg-n" data-act="pr-fold" data-v="${key}" data-uc="at-fold-${key}" aria-expanded="${open}">${x.tasks.length} tasks</button>` : ''}<span class="soft at-at">${esc(prStateLabel(m, x))} ${esc(x.at)}</span></div>${open ? `<div class="prg-in">${x.tasks.map((t) => `<div class="at-row nested" role="button" tabindex="0" data-act="at-open" data-id="${t.id}" data-uc="at-${t.id}">${tdotH(t)}<span class="grow at-t">${esc(t.t)}</span>${isReview(t) ? vdPill(t) : ''}<span class="soft at-at">${esc(t.at)}</span></div>`).join('')}</div>` : ''}`; };
  if (f === 'code') list = prGroups(m, list).map((x) => x.main);
  const rows = list.slice(0, lim).map((t) => {
    const p0 = t.pr && m.prs[t.pr];
    if (p0 || (f === 'code' && isCode(m, t))) { const x = (f === 'code' ? prGroups(m, all) : prGroups(m, list)).find((y) => y.tasks.includes(t)); if (!x) return ''; const key = x.kind === 'pr' ? x.p.n : x.t.id; if (seenPr.has(key)) return ''; seenPr.add(key); const day = t.day || 'Today'; const head = day !== lastDay ? `<div class="at-day">${esc(day)}</div>` : ''; lastDay = day; return head + grow(x); } const day = t.day || 'Today'; const head = day !== lastDay ? `<div class="at-day">${esc(day)}</div>` : ''; lastDay = day; const p = t.pr && m.prs[t.pr]; const c = t.commit && m.commits[t.commit]; return `${head}<div class="at-row" role="button" tabindex="0" data-act="at-open" data-id="${t.id}" data-uc="at-${t.id}">${tdotH(t)}<span class="grow at-t">${esc(title(t))}</span>${p ? prChip(p) : ''}${c ? commitChip(c) : ''}${isReview(t) ? vdPill(t) : ''}<span class="soft at-at">${esc(t.at)}</span></div>`; }).join('');
  const oldest = all.length ? all[all.length - 1].day || 'Today' : '';
  return `<div class="tv" data-keep="all-${g.id}-${f}"><div class="at-head"><button class="iconbtn tv-back" data-act="tab-close" data-uc="tab-close" aria-label="Back to the chat" title="Back to the chat">${I('back')}</button><div class="grow"><b>${all.length} tasks</b> ${legendBtn('all')}<span class="soft"> · everything this goal ran, for the record</span><br><span class="soft small">Since ${esc(oldest)}</span></div><div class="compose at-q"><span class="soft">${I('search', 's14')}</span><input id="at-q" placeholder="Find a task or pull request" value="${esc(S.atQ || '')}" data-bind="atq" data-uc="at-q" autocomplete="off"></div></div><div class="subtabs">${filters.filter(([k, , n]) => n || k === 'all' || k === f).map(([k, l, n]) => `<button aria-selected="${f === k}" data-act="at-filter" data-v="${k}" data-uc="at-f-${k}">${l} <span class="cnt">${n}</span></button>`).join('')}</div>${rows || '<p class="rempty">No task matches.</p>'}${list.length > lim ? `<button class="fold" data-act="at-more" data-uc="at-more">${I('down', 's12')}Show ${Math.min(40, list.length - lim)} more of ${list.length - lim}</button>` : ''}</div>`;
}
function projLine(m) {
  return `<div class="wsproj"><span class="soft">${m.all ? 'Every project' : 'Projects'}</span>${m.projects.map(([p, a]) => `<span class="pj mono">${esc(p)}</span>`).join('')}<span class="anchor"><button class="tbtn" data-act="proj-menu" data-uc="ws-projects">Manage</button>${S.menu === 'projects' ? projMenu(m) : ''}</span></div>`;
}
function projMenu(m) {
  const left = ALLKNOWN.filter((p) => !m.projects.some((x) => x[0] === p));
  return `<div class="pop wide projpop" role="dialog" aria-label="Projects of ${esc(m.name)}"><div class="ph">${m.all ? 'This workspace sees every project on this computer.' : `Projects ${esc(m.name)} can see`}</div>${m.projects.map(([p, a], i) => `<div class="prow"><span class="mono grow">${esc(p)}</span>${m.projects.length > 1 ? `<button class="iconbtn" data-act="proj-remove" data-i="${i}" aria-label="Remove ${esc(p)}" data-uc="pj-remove-${p}">${I('x', 's12')}</button>` : ''}</div>`).join('')}${left.length ? `<div class="prow"><select class="sel wide" data-act-change="proj-add" aria-label="Add a project" data-uc="pj-add"><option value="">Add a project…</option>${left.map((p) => `<option value="${p}">${p}</option>`).join('')}</select></div>` : ''}</div>`;
}
const SUGGEST = ['Keep main green', 'Review every pull request within an hour', 'Fix the flaky checkout test', 'Make search faster'];
function firstGoalCard(m) {
  return `<div class="firstcard" data-uc="first-card"><p class="fc-t">Start with one goal</p><p class="soft">Say what should be true when it is done, in the box below.</p></div>`;
}
/* First run (design comments, 29 Nov): no examples; projects get the cockpit's "Add project" popover;
 * a brand-new user then signs in to an agent, as in the cockpit's own first run. */
const AP_ITEMS = [['local', 'folder', 'Open local folder…', 'payments-ui'], ['clone', 'github', 'Clone from GitHub…', 'design-tokens'], ['new', 'folderplus', 'New project…', 'new-project']];
function addProjMenu() { return `<div class="pop approp" role="menu" aria-label="Add project"><div class="ph">Add project</div>${AP_ITEMS.map(([k, ic, l]) => `<button data-act="ap-add" data-v="${k}" data-uc="ap-${k}">${I(ic, 's16')}<span class="grow">${l}</span></button>`).join('')}</div>`; }
/* Add repo (item-5b4756): the same three ways as Add project, but the repo joins the workspace on screen. */
const wantsRepo = (m, text) => !!m && (m.projects.length === 0 || /\b(add|connect|clone|open|new)\b[^.?!]*\b(repo|repository|project)\b/i.test(text || ''));
function addRepoBtn(uc, label) { return `<span class="anchor"><button class="tbtn" data-act="addrepo-menu" data-v="${uc}" data-uc="${uc}" aria-haspopup="menu" aria-expanded="${S.menu === 'addrepo:' + uc}">${I('plus', 's12')}${label}</button>${S.menu === 'addrepo:' + uc ? addRepoMenu() : ''}</span>`; }
function addRepoMenu() { return `<div class="pop approp" role="menu" aria-label="Add repo"><div class="ph">Add a repo to ${esc(M().name)}</div>${AP_ITEMS.map(([k, ic, l]) => `<button data-act="ar-add" data-v="${k}" data-uc="ar-${k}">${I(ic, 's16')}<span class="grow">${l}</span></button>`).join('')}</div>`; }
function addRepo(m, k) {
  const it = AP_ITEMS.find((x) => x[0] === k); S.menu = null; if (!it) return;
  const name = it[3];
  if (!m.all && !m.projects.some((p) => p[0] === name)) m.projects.push([name, m.readOnly ? 'read' : 'write']);
  if (!ALLKNOWN.includes(name)) ALLKNOWN.push(name);
  toast(`Added ${name} to ${m.name}.`); S.flags.repoAdded = name;
}
const AG_ROWS = [['claude', 'Claude Code', 'npm i -g @anthropic-ai/claude-code', 'claude login'], ['codex', 'Codex', 'npm i -g @openai/codex', 'codex login']];
/* The agent cezar will use, said once and quietly; changing it is one click away (feedback 30 Nov). */
/* Signing in happens in cezar (feedback 30 Nov, "they need to sign with us"): cezar runs the agent's own
 * login, installs the agent first when needed, and the browser window is where the account is chosen. */
function openSignin(k, o) {
  const a = agentsOf()[k];
  W.signin = { k, add: !!o.add, phase: o.install || a.st === 'missing' ? 'installing' : 'starting', pick: '', prevSt: a.st, why: '' };
  const si = W.signin; S.modal = 'signin'; S.menu = null;
  if (si.phase === 'installing') later(1500, () => { if (W.signin !== si || si.phase !== 'installing') return; a.st = 'signed-out'; a.ver = k === 'codex' ? '0.63.0' : k === 'opencode' ? '1.0.12' : '2.1.4'; si.prevSt = 'signed-out'; si.phase = 'starting'; later(700, () => { if (W.signin === si && si.phase === 'starting') si.phase = 'browser'; }); });
  else later(700, () => { if (W.signin === si && si.phase === 'starting') si.phase = 'browser'; });
}
function signinChoices(k) {
  const a = agentsOf()[k]; const used = a.accts.map((x) => x.n);
  return ['Work', 'Personal', 'Client', 'Spare'].filter((x) => !used.includes(x)).slice(0, 2);
}
function finishSignin(si) {
  if (W.signin !== si) return;
  const a = agentsOf()[si.k]; const n = si.pick || signinChoices(si.k)[0] || 'Work';
  a.st = 'signed-in'; a.accts.push({ n, use: 0, def: !a.accts.length }); si.phase = 'done'; si.acct = n;
  S.flags.agentSignedIn = true; if (si.add) S.flags.accountAdded = true;
}
function signinModal() {
  const si = W.signin; if (!si) return '';
  const [k, name] = AGX.find((x) => x[0] === si.k);
  const site = { claude: 'claude.ai', codex: 'chatgpt.com', opencode: 'opencode.ai' }[k];
  const steps = [...(si.prevSt === 'missing' || si.phase === 'installing' ? [['installing', `Install ${name}`]] : []), ['starting', 'Start the sign-in'], ['browser', 'Approve in your browser'], ['done', si.add ? 'Account added' : 'Signed in']];
  const order = ['installing', 'starting', 'browser', 'finishing', 'done'];
  const at = order.indexOf(si.phase === 'failed' ? 'browser' : si.phase);
  const stepper = `<ol class="si-steps">${steps.map(([ph, l]) => { const idx = order.indexOf(ph); const st = si.phase === 'failed' && ph === 'browser' ? 'fail' : idx < at || (si.phase === 'done' && ph === 'done') ? 'done' : idx === at || (si.phase === 'finishing' && ph === 'browser') ? 'now' : ''; return `<li class="${st}"><span>${st === 'done' ? I('check', 's12') : st === 'fail' ? I('x', 's12') : ''}</span>${l}</li>`; }).join('')}</ol>`;
  const picks = signinChoices(k); const pick = si.pick || picks[0];
  let body;
  if (si.phase === 'installing') body = `<p class="si-now"><span class="spin"></span>Installing ${name}. cezar does it for you; it takes about a minute.</p>`;
  else if (si.phase === 'starting') body = `<p class="si-now"><span class="spin"></span>Starting ${name}’s sign-in…</p>`;
  else if (si.phase === 'browser' || si.phase === 'finishing') body = `<p class="si-now"><span class="spin"></span>${si.phase === 'finishing' ? 'Finishing the sign-in…' : `Waiting for your browser. We opened ${site} in a new window${si.reopened ? ' again' : ''}; approve cezar there and come back.`}</p>${si.phase === 'browser' ? `<div class="si-acts"><button class="btn btn-ghost btn-sm" data-act="si-reopen" data-uc="si-reopen">Open the window again</button></div><div class="si-browser" aria-label="Browser window (simulated)"><div class="si-bar"><span class="dots"><i></i><i></i><i></i></span><span class="mono">${site}/oauth/authorize</span><span class="soft">prototype: the browser window</span></div><div class="si-page"><b>cezar wants to use ${name}</b><p class="soft">Sign in as</p>${picks.map((x) => `<label class="si-acct"><input type="radio" name="si-acct" ${pick === x ? 'checked' : ''} data-act="si-pick" data-v="${x}" data-uc="si-pick-${x}"><span>${x} account</span></label>`).join('')}<div class="si-acts"><button class="btn btn-primary btn-sm" data-act="si-authorize" data-uc="si-authorize">Authorize</button><button class="btn btn-ghost btn-sm" data-act="si-deny" data-uc="si-deny">Deny</button><button class="linkbtn" data-act="si-timeout" data-uc="si-close-window">Close the window</button></div></div></div>` : ''}`;
  else if (si.phase === 'failed') body = `<p class="si-fail">${I('alert', 's14')}${esc(si.why)} Nothing changed.</p><div class="si-acts"><button class="btn btn-primary btn-sm" data-act="si-retry" data-uc="si-retry">Try again</button><button class="btn btn-ghost btn-sm" data-act="si-cancel" data-uc="si-cancel">Cancel</button></div>`;
  else body = `<p class="si-ok">${I('check-c', 's16')}<span>${si.add ? 'Added' : 'Signed in to'} ${name} as <b>${esc(si.acct)}</b>.</span></p><div class="si-acts"><button class="btn btn-primary btn-sm" data-act="si-close" data-uc="si-done">Done</button></div>`;
  const cancel = ['done', 'failed'].includes(si.phase) ? '' : `<button class="btn btn-ghost btn-sm" data-act="si-cancel" data-uc="si-cancel">Cancel</button>`;
  return `<div class="scrim" data-act="si-close"><div class="modal simodal" role="dialog" aria-label="${si.add ? 'Add an account' : 'Sign in'} to ${name}" data-stop="1"><div class="modal-h"><h3>${si.add ? `Add a ${name} account` : `Sign in to ${name}`}</h3><span class="grow"></span><button class="iconbtn" data-act="si-close" aria-label="Close">${I('x', 's14')}</button></div><div class="modal-b">${stepper}${body}</div>${cancel ? `<div class="modal-f"><span class="soft small grow">cezar runs ${name}’s own sign-in; no Terminal, no API key.</span>${cancel}</div>` : ''}</div></div>`;
}
function agentStep(phone) {
  const f = S.first; const ready = anySignedIn();
  const det = AGX.find(([k]) => agentsOf()[k].st !== 'missing') || AGX[0];
  const others = AGX.filter((x) => x !== det);
  return `<div class="scroll firstrun" data-keep="first-ag"><div class="fr-in"><ol class="fr-steps"><li aria-current="step"><span>1</span>Agent</li><li><span>2</span>Goal</li></ol><h2>${ready ? 'You’re signed in' : 'First, sign in to an agent'}</h2><p class="lead">${ready ? `cezar can start work now. Add another account any time, from ${phone ? 'More › Agents and accounts' : 'Agents at the bottom left'}.` : 'cezar runs the coding agent you already use and signs you in from here. No API key, no Terminal.'}</p><div class="agx-list">${agentCard(det[0], det[1], det[2], det[3], { big: true, compact: true })}</div>${ready ? '' : `<button class="tbtn agx-moreb" data-act="ag-more" data-uc="ag-other" aria-expanded="${!!f.moreAgents}">${I(f.moreAgents ? 'down' : 'chev', 's12')}Use another agent</button>${f.moreAgents ? `<div class="agx-list">${others.map(([k, n, i, l]) => agentCard(k, n, i, l, { compact: true })).join('')}</div>` : ''}`}<div class="ag-acts"><button class="btn btn-primary" data-act="ag-next" data-uc="ag-next" ${ready ? '' : 'disabled'}>Next: your first goal</button></div><p class="ag-links"><button class="linkbtn" data-act="ag-check" data-uc="ag-check">Check again</button><button class="linkbtn" data-act="ag-next" data-v="skip" data-uc="ag-skip">Skip for now</button></p></div></div>`;
}

function emptyWorld(newUser, agentReady) { epoch++; W = { clock: T0, seq: 0, prSeq: 2349, mgrs: {}, morder: [], events: [], held: {}, created: 0, flags: {}, notes: {}, kind: 'empty' }; S.mgr = null; S.view = 'home'; S.goal = null; S.pList = false; S.ptab = 'manager'; S.first = { text: '', projects: ['storefront'], extra: [], newUser: !!newUser, step: 1 }; S.firstErr = ''; W.agents = newUser && !agentReady ? { claude: { st: 'signed-out', ver: '2.1.4', accts: [] }, codex: { st: 'missing', accts: [] }, opencode: { st: 'missing', accts: [] } } : newUser ? { claude: { st: 'signed-in', ver: '2.1.4', accts: [{ n: 'Work', use: 0, def: true }] }, codex: { st: 'missing', accts: [] }, opencode: { st: 'missing', accts: [] } } : null; S.first.needAgent = !!newUser && !agentReady; }
function existingWorld() {
  emptyWorld();
  const m = mgr('all', { name: 'All projects', role: 'Every project on this computer', all: true, color: '#2d2443', projects: ALLKNOWN.map((p) => [p, 'write']), agents: { main: 'Claude Code · Opus 5.5', mainAcct: 'Work', backup: 'Codex · gpt-5.5', backupAcct: 'Backup' }, checked: now(), rules: [['Never merge, turn on a job or write through a connector without me.', 'lock']] });
  say(m.ws, { who: 'day', text: 'Today' });
  say(m.ws, { who: 'mgr', at: now(), text: `Welcome back. Your ${ALLKNOWN.length} projects are in this workspace, so its goals can work on any of them. What should we start with? Say what should be true when it is done.` });
  S.mgr = 'all'; S.view = 'home'; S.pws = true;
}
function proposeClose(m) {
  const g = m.goals.search; if (!g || g.done || Object.values(m.decs).some((d) => d.id === 'closesearch' && d.state === 'open')) return;
  pr(m, 2345, { goal: 'search', t: 'Search: products index', proj: 'storefront', st: 'merged', checks: 'Merged yesterday', by: 'Delivery', size: '3 files · +64 −3', files: [{ f: 'db/migrations/0142_products_search_index.sql', s: '+18 −0', h: [['+', 'CREATE INDEX CONCURRENTLY products_search_idx']] }] });
  const t = m.tasks.profile; if (t) Object.assign(t, { st: 'done', at: '11:58', summary: 'p95 640 ms; 61% in one sequential scan.' });
  task(m, 'verify', { goal: 'search', t: 'Measure search for 24 hours', st: 'done', at: now(), proj: 'storefront', summary: 'p95 205 ms over the last 24 hours (goal: under 300 ms). No slow outliers.', log: ['k6 run search.js --rps 200, every hour for 24 h', 'p95 205 ms, p99 280 ms'] });
  g.state = 'Merged #2345 yesterday; p95 has held at 205 ms for 24 hours.'; g.next = 'Your call on closing it';
  post(m, 'search', { who: 'task', task: 'verify', text: 'p95 205 ms for 24 hours, under the 300 ms target.' });
  ask(m, 'search', { id: 'closesearch', kind: 'close', q: 'Make search faster looks reached. Mark it as done?', why: 'The goal asked for p95 under 300 ms. Since #2345 merged it has held at 205 ms for 24 hours, with no slow outliers.', yes: 'Mark as done', alt: 'Keep it open', h: 'closeGoal', doneState: 'Done: p95 under 300 ms for 24 hours.', ev: [['See the measurements', 'task:verify']] });
}
function outOfTokens(m) {
  if (m.sleeping) return; m.sleeping = 'until 15:00'; m.usage.h5 = 100;
  const gid = m.goals.beta ? 'beta' : m.gorder[0];
  const t = Object.values(m.tasks).find((x) => x.st === 'running'); if (t) { t.st = 'waiting'; t.summary = 'Paused: out of tokens until 15:00.'; }
  post(m, gid, { who: 'quiet', cfg: true, text: `${m.name} ran out of tokens on the ${m.agents.mainAcct} account at ${now()}. It sleeps until the limit resets at 15:00, as set in its agent settings; nothing new starts until then. To keep going, add a backup agent there.` });
}

function openDrawer(ref, push) { if (push) S.drawer.push(ref); else S.drawer = [ref]; S.jbEdit = null; S.jbRun = null; S.jbMore = false; S.jbErr = ''; S.flags['saw-' + ref.split(':')[0]] = true; }
function refOk(m, ref) { const [k, id] = ref.split(':'); return !!({ hint: () => (m.hints || []).some((h) => h.id === id), legend: () => true, changes: () => !!W.mgrs[id], wf: () => !!wfGet(id) || id === 'new', rec: () => m.recs[id], jobnew: () => !!S.jbDraft, commit: () => m.commits[id], note: () => W.notes[id], account: () => true, handled: () => true, gmem: () => m.goals[id] }[k] || (() => false))(); }
function drawer() {
  const m = M();
  S.drawer = S.drawer.filter((r) => refOk(m, r));
  if (!S.drawer.length) return '';
  const ref = S.drawer[S.drawer.length - 1];
  const [k, id] = ref.split(':');
  let title = '', b = '';
  if (k === 'hint') { title = 'Hint'; b = hintWhy(m, id); } else if (k === 'legend') { title = 'Task states'; b = legendBody(); } else if (k === 'changes') {
    const ch = changesSince(m); title = 'What changed';
    b = `<p class="kick">${esc(m.name)}</p><h3>Since you looked at ${esc(m.seenAt || 'the start')}</h3><div class="chlist">${ch.map((x) => `<button class="chrow" data-act="${x.tid ? 'at-open-g' : 'goal'}" data-id="${x.tid ? x.gid + ':' + x.tid : x.gid}" data-uc="ch-${x.tid || x.gid + x.at}"><span class="soft tm">${esc(x.at)}</span>${x.tid ? tdotH(m.tasks[x.tid]) : `<span class="soft">${I(x.k === 'landed' ? 'commit' : 'repeat', 's12')}</span>`}<span class="grow"><span class="ch-t">${esc(x.text)}</span><span class="ch-g soft">${esc(m.goals[x.gid].title)}</span></span></button>`).join('') || '<p class="soft">Nothing new.</p>'}</div><div class="acts"><button class="btn btn-quiet btn-sm" data-act="ws-seen" data-uc="dr-seen">Mark as seen</button></div>`;
  } else if (k === 'wf') {
    title = 'Workflow'; b = wfPage(m, id);
  } else if (k === 'rec' || k === 'jobnew') {
    const isNew = k === 'jobnew'; const r = isNew ? S.jbDraft : m.recs[id]; title = isNew ? 'New job' : r.t;
    b = jobPage(m, r, isNew);
  } else if (k === 'commit') {
    const c = m.commits[id]; title = `Commit ${c.sha}`;
    b = `<p class="kick">On main · ${esc(c.at)}</p><h3>${esc(c.msg)}</h3><p class="sub landed">${commitChip(c)}<span>${c.files.length} ${c.files.length === 1 ? 'doc' : 'docs'} · ${esc(sumStat(c.files))} · no pull request</span></p>${c.files.map(diffBlock).join('')}${!c.revertOf && !c.reverted ? `<div class="acts"><button class="btn btn-quiet btn-sm" data-act="revert" data-id="${c.sha}">Revert this change</button></div>` : ''}`;
  } else if (k === 'note') {
    const n = W.notes[id]; title = n.t;
    b = `<h3>${esc(n.t)}</h3><div class="files plain">${n.lines.map((l) => `<div class="file">${esc(l)}</div>`).join('')}</div>`;
  } else if (k === 'account') {
    title = 'Accounts';
    b = `<h3>Accounts</h3><p class="sub">What ${esc(m.name)}’s manager runs on, and how much is left.</p><div class="doc acct"><b>${esc(m.agents.main)} · ${esc(m.agents.mainAcct)}</b>${m.onBackup ? ' <span class="soft">· resting until 15:00</span>' : ''}<div class="meter ${m.usage.h5 >= 100 ? 'full' : ''}"><i style="width:${Math.min(100, m.usage.h5)}%"></i></div><span class="soft small">5-hour window ${m.usage.h5}% · this week ${m.usage.week}%</span></div>${m.agents.backup ? `<div class="doc acct"><b>${esc(m.agents.backup)} · ${esc(m.agents.backupAcct)}</b>${m.onBackup ? ' <span class="warn">· in use now</span>' : ' <span class="soft">· backup</span>'}<div class="meter"><i style="width:${m.onBackup ? 18 : 3}%"></i></div><span class="soft small">Takes over when the main account hits a limit or loses its sign-in.</span></div>` : '<p class="muted">No backup account. Add one in settings so work carries on past a limit.</p>'}${m.onBackup ? `<div class="acts"><button class="btn btn-primary btn-sm" data-act="switch-back" data-uc="switch-back">Switch back to ${esc(m.agents.mainAcct)}</button><span class="soft small">New work would wait for 15:00.</span></div>` : ''}`;
  } else if (k === 'gmem') {
    const g = m.goals[id]; g.memory = g.memory || []; title = 'Memory';
    b = `<p class="kick">Goal · ${esc(g.title)}</p><h3>What this goal remembers</h3><p class="sub">Its own facts, used only here.</p><div class="gmem own">${g.memory.map((x, i) => `<div class="prow"><span class="gm-tag">This goal</span><span class="grow">${esc(x)}</span><button class="linkbtn" data-act="gmem-forget" data-id="${g.id}" data-i="${i}" data-uc="gmem-forget-${i}">Forget</button></div>`).join('') || '<p class="soft">Nothing of its own yet.</p>'}<div class="compose gm-add"><input id="gmem-input" placeholder="Add a fact for this goal only" data-enter="gmem-add" data-id="${g.id}" data-uc="gmem-input" autocomplete="off"><button class="btn btn-quiet btn-sm" data-act="gmem-add" data-id="${g.id}" data-uc="gmem-add">Add</button></div></div><h3 class="gm-h2">Shared with ${esc(m.name)}</h3><p class="sub">Every goal in this workspace keeps these. Change them in the workspace’s settings.</p><div class="gmem shared">${m.memory.map((x) => `<div class="prow"><span class="gm-tag shared">Workspace</span><span class="grow">${esc(x)}</span></div>`).join('') || '<p class="soft">Nothing shared yet.</p>'}</div><button class="linkbtn" data-act="settings">Workspace settings</button>`;
  } else if (k === 'handled') {
    title = 'Taken care of';
    b = `<h3>What ${esc(m.name)} took care of today</h3><p class="sub">None of these reached you. Change any it got wrong.</p>${m.handled.map((h) => `<div class="hrow"><span>${esc(h)}</span><button class="linkbtn" data-act="toast" data-v="In cezar this reopens the question so you can answer it yourself.">Change</button></div>`).join('')}`;
  }
  return `<div class="drawer" role="dialog" aria-label="${esc(title)}"><div class="dr-h">${S.drawer.length > 1 ? `<button class="iconbtn" data-act="dr-back" aria-label="Back" data-uc="dr-back">${I('back', 's14')}</button>` : ''}<span class="crumb"><b>${esc(title)}</b></span><button class="iconbtn" data-act="drawer-close" aria-label="Close" data-uc="dr-close">${I('x', 's14')}</button></div><div class="dr-b" data-keep="drawer-${ref}">${b}</div></div>`;
}
const JOB_EVERY = [['Every hour', 'Every hour', 'At the top of the hour'], ['Every night at 02:00', 'Every day at 02:00', 'Tonight at 02:00'], ['Every weekday at 09:00', 'Every weekday at 09:00', 'Tomorrow at 09:00'], ['Every Monday at 07:00', 'Every Monday at 07:00', 'Monday at 07:00']];
const AUT = [['ask', 'Asks me first', 'Proposes every task; you start it.'], ['routine', 'Handles the routine, asks about the rest', 'Starts, follows and steers tasks. Asks about anything new.'], ['all', 'Handles everything it is allowed to', 'Also retries and stops work, and tells you after.']];
/* Rules fit the workspace (3 Dec): suggested from what it works on and its history; removable; capped. */
const RULE_CAP = 7;
function rulesBlock(m) {
  const n = m.rules.length; const sugs = (m.ruleSugs || []).filter((x) => !x.state);
  const rows = m.rules.map(([t, on], i) => `<div class="prow">${on === 'lock' ? `<span class="soft">${I('lock', 's14')}</span><span class="grow">${esc(t)}</span><span class="soft small">always on</span>` : `<span class="grow">${esc(t)}</span><button class="switch" role="switch" aria-checked="${on}" aria-label="${esc(t)}" data-act="set-rule" data-i="${i}"><span class="track"></span></button><button class="iconbtn" data-act="rule-del" data-i="${i}" data-uc="rule-del-${i}" aria-label="Remove this rule" title="Remove this rule">${I('x', 's12')}</button>`}</div>`).join('');
  const warn = n >= RULE_CAP ? `<p class="rwarn">${I('alert', 's12')} ${n} of ${RULE_CAP} rules: remove one before adding another. Long lists get ignored.</p>` : n >= RULE_CAP - 2 ? `<p class="rwarn soft">${I('alert', 's12')} ${n} rules. Keep the ones that still matter; long lists get ignored.</p>` : '';
  const sug = sugs.length ? `<p class="fl rsug-h">Suggested for ${esc(m.name)}</p>${sugs.map((x) => `<div class="prow rsug" data-uc="rule-sug-${x.id}"><span class="grow">${esc(x.t)}<span class="soft small rsug-w">${esc(x.why)}</span></span><button class="btn btn-quiet btn-sm" data-act="rule-sug-add" data-v="${x.id}" data-uc="rule-sug-add-${x.id}" ${n >= RULE_CAP ? 'disabled' : ''}>Add</button><button class="tbtn" data-act="rule-sug-no" data-v="${x.id}" data-uc="rule-sug-no-${x.id}">Dismiss</button></div>`).join('')}` : '';
  return `<div class="rules" data-uc="rules">${rows}</div>${warn}${sug}`;
}
function settingsPage() {
  const m = M();
  return `<div class="scroll" data-keep="settings-${m.id}" style="flex:1"><div class="settings"><h2>${esc(m.name)}</h2><p class="soft">Workspace settings</p>
  <div class="sblock"><div><h4>Name and purpose</h4><p class="d">How the workspace introduces itself.</p></div><div class="col"><input class="inp" id="set-name" value="${esc(m.name)}" aria-label="Name"><input class="inp" id="set-role" value="${esc(m.role)}" aria-label="Purpose"><div><button class="btn btn-quiet btn-sm" data-act="set-save">Save</button></div></div></div>
  <div class="sblock" id="set-projects"><div><h4>Projects</h4><p class="d">${m.trunk ? 'Trunk-based: changes go straight to main, with no pull requests.' : 'Shared by every goal here.'}</p></div><div>${m.projects.map(([p, a], i) => `<div class="prow"><span class="mono grow">${esc(p)}</span>${m.projects.length > 1 ? `<button class="iconbtn" data-act="proj-remove" data-i="${i}" aria-label="Remove ${esc(p)}" data-uc="pj-remove-${p}">${I('x', 's12')}</button>` : ''}</div>`).join('')}${(() => { const left = ALLKNOWN.filter((p) => !m.projects.some((x) => x[0] === p)); return left.length ? `<div class="prow"><select class="sel" data-act-change="proj-add" aria-label="Add a project" data-uc="pj-add"><option value="">Add a project…</option>${left.map((p) => `<option value="${p}">${p}</option>`).join('')}</select></div>` : ''; })()}<div class="prow">${addRepoBtn('set-add-repo', 'Add repo')}<span class="soft small">A folder, a GitHub clone or a new repo; it joins this workspace.</span></div></div></div>
  <div class="sblock" id="set-readonly"><div><h4>Read only</h4><p class="d">Off by default: goals start work, push branches and open pull requests. Turn it on only when this workspace should just look and propose, like on a repository you don’t own.</p></div><div><label class="sw-row"><button class="switch ${m.readOnly ? 'on' : ''}" role="switch" aria-checked="${!!m.readOnly}" data-act="set-readonly" data-uc="set-readonly" aria-label="Read only"></button><span>${m.readOnly ? 'On: looks and proposes, changes nothing.' : 'Off'}</span></label></div></div>
  ${m.connectors.length ? `<div class="sblock"><div><h4>Connectors</h4><p class="d">Actions outside the notes always ask first.</p></div><div>${m.connectors.map(([n, a, x]) => `<div class="prow"><span class="grow">${esc(n)}</span><span class="soft">${esc(a)} · ${esc(x)}</span></div>`).join('')}</div></div>` : ''}
  <div class="sblock" id="set-rules"><div><h4>How much it does alone</h4><p class="d">A goal can override this.</p></div><div><div class="radio" role="radiogroup">${AUT.map(([v, l, d]) => `<button role="radio" aria-checked="${m.autonomy === v}" data-act="set-autonomy" data-v="${v}" data-uc="set-aut-${v}"><span class="dotr"></span><span>${l}<span class="rd">${d}</span></span></button>`).join('')}</div>${rulesBlock(m)}</div></div>
  <div class="sblock" id="set-notify"><div><h4>Notifications</h4><p class="d">On your phone or desktop, outside cezar, each one named by the goal that asks: “Ship the checkout redesign asks: Merge #2318?”. Inside cezar nothing pops up; the sidebar names the goals that ask. Each goal can differ.</p></div><div><span class="seg"><button aria-pressed="${m.notify === 'decisions'}" data-act="set-notify" data-v="decisions">Decisions only</button><button aria-pressed="${m.notify === 'everything'}" data-act="set-notify" data-v="everything">Everything</button><button aria-pressed="${m.notify === 'off'}" data-act="set-notify" data-v="off">Off</button></span></div></div>
  ${wfSettings(m)}
  <div class="sblock" id="set-merges"><div><h4>Propose merges</h4><p class="d">When on, a goal asks in its chat before a ready pull request merges. When off, it doesn’t ask: the pull request just shows as ready.</p></div><div class="prow"><span class="grow">${m.proposeMerges === false ? 'Off' : 'On'}</span><button class="switch" role="switch" aria-checked="${m.proposeMerges !== false}" aria-label="Propose merges" data-act="set-propose" data-uc="set-propose"><span class="track"></span></button></div></div>
  ${m.sendMode ? `<div class="sblock" id="set-send"><div><h4>Sending reviews</h4><p class="d">Per project: send each draft only after you accept it, or send the reviews as drafted.</p></div><div>${Object.keys(m.sendMode).map((p) => `<div class="prow"><span class="mono grow">${esc(p)}</span><span class="seg"><button aria-pressed="${m.sendMode[p] === 'review'}" data-act="set-send" data-i="${p}" data-v="review" data-uc="set-send-${p}-review">Ask before sending</button><button aria-pressed="${m.sendMode[p] === 'auto'}" data-act="set-send" data-i="${p}" data-v="auto" data-uc="set-send-${p}-auto">Send automatically</button></span></div>`).join('')}</div></div>` : ''}
  <div class="sblock" id="set-agent"><div><h4>Manager agent</h4><p class="d">What every goal’s manager here runs on, and what happens when it runs out of tokens.</p></div><div><div class="prow"><span class="grow">When it runs out of tokens</span><span class="seg"><button aria-pressed="${m.onLimit === 'sleep'}" data-act="set-onlimit" data-v="sleep" data-uc="set-onlimit-sleep">Sleep until it resets</button><button aria-pressed="${m.onLimit === 'backup'}" data-act="set-onlimit" data-v="backup" data-uc="set-onlimit-backup">Switch to the backup</button></span></div><div class="prow"><span class="grow">${esc(m.agents.main)} · ${esc(m.agents.mainAcct)}</span><span class="soft">${m.usage.h5}% of 5 h</span></div>${m.agents.backup ? `<div class="prow"><span class="grow">${esc(m.agents.backup)} · ${esc(m.agents.backupAcct)}</span><span class="soft">${m.onBackup ? 'in use now' : 'backup'}</span></div>` : '<div class="prow soft">No backup account.</div>'}<button class="linkbtn" data-act="drawer" data-v="account">See usage</button></div></div>
  <div class="sblock"><div><h4>Shared memory</h4><p class="d">Facts every goal here keeps in mind. Each goal also keeps facts of its own (⋯ › Memory, in the goal).</p></div><div>${m.memory.map((x, i) => `<div class="prow"><span class="grow">${esc(x)}</span><button class="linkbtn" data-act="forget" data-i="${i}">Forget</button></div>`).join('') || '<p class="soft">Nothing yet.</p>'}</div></div>
  ${m.handled.length ? `<div class="sblock"><div><h4>Taken care of</h4><p class="d">What it did today without asking you.</p></div><div><button class="linkbtn" data-act="drawer" data-v="handled" data-uc="handled">${word(m.handled.length)} ${m.handled.length === 1 ? 'thing' : 'things'} today</button></div></div>` : ''}
  <div class="sblock" id="set-pause"><div><h4>Pause or delete</h4><p class="d">Running tasks finish; nothing new starts, and updates wait for you.</p></div><div class="acts">${m.paused ? `<span class="soft">Paused ${esc(m.paused)}</span><button class="btn btn-quiet btn-sm" data-act="resume" data-uc="resume">Resume</button>` : `<button class="btn btn-quiet btn-sm" data-act="pause" data-v="until ${hm(W.clock + 60)}" data-uc="pause-hour">Pause for an hour</button><button class="btn btn-ghost btn-sm" data-act="pause" data-v="until tomorrow at 9:00" data-uc="pause-tomorrow">Until tomorrow</button><button class="btn btn-ghost btn-sm" data-act="pause" data-v="until you resume" data-uc="pause-manual">Until I resume</button>`}<button class="btn btn-ghost btn-sm" data-act="toast" data-v="Delete asks first. The tasks it started stay where they are.">Delete…</button></div></div></div></div>`;
}
const TEMPLATES = {
  reviewer: { name: 'Reviews', role: 'Reviews every pull request', goal: 'Review every pull request within an hour of the request', projects: ['storefront'], access: {}, kind: 'ongoing', short: 'Each request', cadence: 'On every review request' },
  release: { name: 'Releases', role: 'Gets releases out the door', goal: 'Ship 2.15 on Thursday, with release notes', projects: ['storefront', 'orders-api'], access: {}, kind: 'once' },
  triage: { name: 'Bug triage', role: 'Labels and routes new bugs', goal: 'Label and route every new bug within a day', projects: ['storefront'], access: {}, kind: 'ongoing', short: 'Daily', cadence: 'Every day at 09:00' },
  custom: { name: '', role: '', goal: '', projects: ['storefront'], access: {}, kind: 'once' },
};
const ALLP = ['storefront', 'orders-api', 'mobile-app', 'docs-site'];
/* New workspace (design comments, 30 Nov): no templates, placeholders only, the cockpit's projects picker
 * (manager-pickers.tsx: searchable, All projects by default, no access choice: write by default, read only is a workspace setting), errors at their fields. */
const nmAllAccess = (f) => (f.access.all || 'write');
function nmProjectsLabel(f) {
  if (f.projects === 'all') return 'All projects';
  const ps = f.projects; const reads = ps.filter((p) => (f.access[p] || 'write') === 'read').length;
  return ps.length === 1 ? ps[0] : `${ps[0]} +${ps.length - 1}`;
}
function nmPicker(f) {
  const q = (S.nmQ || '').toLowerCase();
  const acc = (key, a, label) => `<button type="button" class="acc ${a === 'read' ? 'ro' : ''}" data-act="nm-acc" data-v="${key}" data-uc="nm-acc-${key}" aria-label="${label}: ${a === 'read' ? 'read-only' : 'write access'}. Switch.">${a === 'read' ? 'Read-only' : 'Write'}</button>`;
  const item = (key, label, on, a) => `<div class="pk-row" role="option" aria-selected="${on}"><button type="button" class="pk-pick" data-act="nm-pick" data-v="${key}" data-uc="nm-pick-${key}"><span class="pk-check">${on ? I('check', 's12') : ''}</span><span class="grow ${key === 'all' ? '' : 'mono'}">${label}</span></button></div>`;
  const list = ALLKNOWN.filter((p) => !q || p.includes(q));
  return `<div class="pop pkpop" role="dialog" aria-label="Connected projects"><div class="pk-q">${I('search', 's14')}<input id="nm-q" placeholder="search projects…" value="${esc(S.nmQ || '')}" data-bind="nm-q" data-uc="nm-q" autocomplete="off"></div><div class="pk-list" role="listbox">${!q || 'all projects'.includes(q) ? item('all', 'All projects', f.projects === 'all', nmAllAccess(f)) : ''}${list.map((p) => item(p, p, f.projects !== 'all' && f.projects.includes(p), f.access[p] || 'write')).join('')}${!list.length && q && !'all projects'.includes(q) ? '<p class="pk-empty">Nothing matches.</p>' : ''}</div></div>`;
}
function newWsModal() {
  const f = S.nm; const e = S.nmErr || {};
  const err = (k) => (e[k] ? `<p class="ferr" id="nm-err-${k}" data-uc="nm-err-${k}">${esc(e[k])}</p>` : '');
  const seg = (k, opts) => `<span class="seg">${opts.map(([v, l]) => `<button aria-pressed="${f[k] === v}" data-act="nm-${k}" data-v="${v}" data-uc="nm-${k}-${v}">${l}</button>`).join('')}</span>`;
  return `<div class="scrim" data-act="modal-close"><div class="modal nwmodal" role="dialog" aria-label="New workspace" data-stop="1"><div class="modal-h"><h3>New workspace</h3><span class="grow"></span><button class="iconbtn" data-act="modal-close" aria-label="Close">${I('x', 's14')}</button></div><div class="modal-b">
  <div class="two"><div><label class="fl" for="nm-name">Name</label><input class="inp ${e.name ? 'bad' : ''}" id="nm-name" value="${esc(f.name)}" placeholder="e.g. Releases" data-bind="nm-name" data-uc="nm-name" autocomplete="off" ${e.name ? 'aria-invalid="true" aria-describedby="nm-err-name"' : ''}>${err('name')}</div><div><label class="fl" for="nm-role">Purpose <span class="soft">· optional</span></label><input class="inp" id="nm-role" value="${esc(f.role)}" placeholder="e.g. Gets releases out the door" data-bind="nm-role" autocomplete="off"></div></div>
  <div><label class="fl" for="nm-goal">Its first goal</label><textarea class="inp nm-goal ${e.goal ? 'bad' : ''}" id="nm-goal" rows="3" placeholder="e.g. Ship 2.15 on Thursday, with release notes" data-bind="nm-goal" data-uc="nm-goal" ${e.goal ? 'aria-invalid="true" aria-describedby="nm-err-goal"' : ''}>${esc(f.goal)}</textarea>${err('goal')}</div>
  <div><span class="fl">Projects</span><span class="anchor"><button type="button" class="pk-trigger" data-act="nm-pk" data-uc="nm-projects" aria-label="Connected projects" aria-expanded="${S.menu === 'nmproj'}">${esc(nmProjectsLabel(f))}${I('down', 's12')}</button>${S.menu === 'nmproj' ? nmPicker(f) : ''}</span>${err('projects')}</div>
  <div><span class="fl">How much its goals do alone</span>${seg('autonomy', [['ask', 'Asks me first'], ['routine', 'Handles the routine, asks the rest'], ['all', 'Handles all it may']])}</div>
  <div class="two"><div><span class="fl">Notify me</span>${seg('notify', [['decisions', 'Decisions only'], ['everything', 'Everything'], ['off', 'Off']])}</div><div><label class="fl" for="nm-agent">Its goals run on</label><select class="sel wide" id="nm-agent" data-act-change="nm-agent"><option value="opus" ${f.agent === 'opus' ? 'selected' : ''}>Claude Code · Opus 5.5 · Work, backup Codex</option><option value="sonnet" ${f.agent === 'sonnet' ? 'selected' : ''}>Claude Code · Sonnet 5.5 · Work</option><option value="codex" ${f.agent === 'codex' ? 'selected' : ''}>Codex · gpt-5.5 · Backup</option></select></div></div>
  </div><div class="modal-f"><span class="grow"></span><button class="btn btn-ghost" data-act="modal-close">Cancel</button><button class="btn btn-primary" data-act="nm-create" data-uc="nm-create">Create workspace</button></div></div></div>`;
}
function palItems() {
  const it = [];
  W.morder.forEach((mid) => { const m = W.mgrs[mid]; it.push({ g: 'Workspaces', l: m.name, h: mgrLine(m), a: 'mgr', id: mid }); m.gorder.forEach((gid) => it.push({ g: 'Goals', l: m.goals[gid].title, h: m.name + (m.goals[gid].done ? ' · done' : ''), a: 'pal-goal', id: mid + ':' + gid })); Object.values(m.tasks).sort((a, b) => b.ord - a.ord).forEach((t) => it.push({ g: 'Tasks', l: t.t, h: `${m.name} · ${tlabel(t)}`, a: 'pal-task', id: `${mid}:${t.id}` })); Object.values(m.prs).sort((a, b) => b.n - a.n).forEach((p) => it.push({ g: 'Pull requests', l: `#${p.n} ${p.t}`, h: `${m.name} · ${CHIP[prStatus(p)][2]}`, a: 'pal-pr', id: `${mid}:${p.n}` })); Object.values(m.recs).forEach((r) => it.push({ g: 'Jobs', l: r.t, h: m.name, a: 'pal-rec', id: `${mid}:${r.id}` })); });
  it.push({ g: 'Do', l: 'New workspace', a: 'new-ws' });
  if (M()) it.push({ g: 'Do', l: 'New goal in ' + M().name, a: 'new-goal' }, { g: 'Do', l: 'Workspace chat for ' + M().name, a: 'wschat' }, { g: 'Do', l: 'Settings for ' + M().name, a: 'settings' });
  const q = S.pq.trim().toLowerCase();
  if (wfReach() && M()) wfVisible().forEach((w) => it.push({ g: 'Workflows', l: w.id, h: wfWhere(w) + ' · ' + w.desc, a: 'pal-wf', id: w.id }));
  const order = ['Workspaces', 'Goals', 'Tasks', 'Pull requests', 'Jobs', 'Workflows', 'Do'];
  const list = q ? it.filter((x) => (x.l + ' ' + (x.h || '')).toLowerCase().includes(q)) : it.filter((x) => x.g === 'Workspaces' || x.g === 'Do');
  return list.sort((a, b) => order.indexOf(a.g) - order.indexOf(b.g)).slice(0, 40);
}
function palette() {
  const items = palItems(); let last = '';
  return `<div class="scrim" data-act="pal-close"><div class="palette" data-stop="1"><div class="pin">${I('search', 'soft')}<input id="pal-input" placeholder="Search every workspace’s goals, tasks and pull requests" value="${esc(S.pq)}" data-bind="pq" data-uc="pal-input" autocomplete="off"><span class="kbd">esc</span></div><div class="res">${items.map((x, i) => { const gh = x.g !== last ? `<div class="grp">${x.g}</div>` : ''; last = x.g; return `${gh}<button class="it" aria-selected="${i === S.psel}" data-act="pal" data-i="${i}">${esc(x.l)}${x.h ? `<span class="d">${esc(x.h)}</span>` : ''}</button>`; }).join('') || '<div class="grp">Nothing matches.</div>'}</div></div></div>`;
}
function toasts() {
  const ub = undoBar(); if (!S.toasts.length && !ub) return '';
  return `<div class="toasts">${ub}${S.toasts.map((t) => `<div class="toast info" role="status"><span class="tb">${esc(t.text)}</span><button class="iconbtn" data-act="toast-x" data-id="${t.id}" aria-label="Dismiss">${I('x', 's12')}</button></div>`).join('')}</div>`;
}

/* ============================== render ============================== */
function render() {
  const root = $('#proto'); if (!root) return;
  const phone = isPhone();
  if (VIEW === 'classic' && S.view !== 'gsettings') {
    const scrim = S.menu ? '<div class="scrim clear" data-act="menu-close"></div>' : '';
    root.innerHTML = phone ? `<div class="frame pframe"><div class="main pmain">${S.ptab === 'more' ? `<div class="pscreen">${phoneMore()}</div>${phoneBar()}` : classicView(true)}${toasts()}</div>${scrim}${modals()}</div>` : classicView(false);
    lastVkey = ''; chrome(); return;
  }
  if (!W.morder.length) {
    const first = W.ob && !W.ob.done ? onboarding() : firstRun(phone);
    const scrim = S.menu ? '<div class="scrim clear" data-act="menu-close"></div>' : '';
    /* No sidebar yet, but ⚙ and the phone stay where the sidebar's footer puts them (design comment, 29 Nov). */
    const inner = phone ? (S.view === 'gsettings' || S.ptab !== 'manager' ? phoneView() : `<div class="pscreen"><div class="ptop"><span class="ptitle-c">${lockup()}</span></div>${first}</div>${phoneBar()}`)
      : S.view === 'gsettings' ? gsettingsPage() : `<div class="bare-top">${lockup()}</div>${first}<div class="bare-foot">${footStatus()}</div>`;
    root.innerHTML = phone ? `<div class="frame pframe"><div class="main pmain">${inner}${toasts()}</div>${scrim}${modals()}${S.palette ? palette() : ''}</div>` : `<div class="frame"><div class="app nosidebar"><div class="main">${inner}${toasts()}</div></div>${scrim}${modals()}${S.palette ? palette() : ''}</div>`;
    lastVkey = ''; chrome(); return;
  }
  if (!W.mgrs[S.mgr]) S.mgr = W.morder[0];
  W.morder.forEach((id) => { const mm = W.mgrs[id]; Object.values(mm.recs).forEach((r) => { ensureJob(mm, r); const g = mm.goals[r.goal]; if (g && g.done && r.on && !r.pausedWithGoal) { r.on = false; r.pausedWithGoal = true; syncJob(r); post(mm, g.id, { who: 'quiet', text: `“${r.t}” is paused with the goal. Reopening the goal asks whether to resume it.` }); } }); });
  if (S.view === 'goal' && !M().goals[S.goal]) { S.view = 'home'; S.goal = null; }
  fyTrack();
  if (S.view === 'goal' && !['chat', 'all', 'tasks'].includes(S.tab)) { const t = M().tasks[S.tab]; if (!t || t.goal !== S.goal) S.tab = 'chat'; }
  const keep = {};
  root.querySelectorAll('[data-keep]').forEach((e) => { keep[e.dataset.keep] = e.scrollTop; });
  const oldConv = root.querySelector('.conv');
  const nearBottom = !oldConv || oldConv.scrollHeight - oldConv.scrollTop - oldConv.clientHeight < 160;
  const vkey = `${S.mgr}|${S.view}|${S.goal}|${S.tab}`;
  const vals = {};
  if (vkey === lastVkey) root.querySelectorAll('input[id]:not([data-bind])').forEach((e) => { if (e.type === 'text') vals[e.id] = e.value; });
  const ae = document.activeElement;
  const fid = ae && root.contains(ae) && ae.id ? ae.id : null;
  let caret = null; try { caret = fid ? ae.selectionStart : null; } catch (e) { caret = null; }
  const view = phone ? '' : S.view === 'foryou' ? fyPage() : S.view === 'goal' ? goalPage() : S.view === 'settings' ? settingsPage() : S.view === 'done' ? doneList(M()) : S.view === 'newgoal' ? newGoalPage() : S.view === 'routines' ? routinesPage() : S.view === 'wschat' ? wsChatPage() : S.view === 'workflows' ? wfListPage() : wsPage();
  if (!phone && S.view === 'gsettings') root.innerHTML = `<div class="frame"><div class="app nosidebar"><div class="main">${gsettingsPage()}${toasts()}</div></div>${modals()}</div>`;
  else if (phone) root.innerHTML = `<div class="frame pframe"><div class="main pmain">${healthBanner()}${phoneView()}${drawer()}${toasts()}</div>${S.menu ? '<div class="scrim clear" data-act="menu-close"></div>' : ''}${modals()}${S.palette ? palette() : ''}</div>`;
  else root.innerHTML = `<div class="frame"><div class="app">${sidebar()}<div class="main">${healthBanner()}${S.view === 'foryou' ? '' : header()}${view}${drawer()}${toasts()}</div></div>${S.menu ? '<div class="scrim clear" data-act="menu-close"></div>' : ''}${modals()}${S.palette ? palette() : ''}</div>`;
  for (const id in vals) { const e = document.getElementById(id); if (e) e.value = vals[id]; }
  root.querySelectorAll('[data-keep]').forEach((e) => { if (keep[e.dataset.keep] != null) e.scrollTop = keep[e.dataset.keep]; });
  const conv = root.querySelector('.conv');
  if (conv && (keep[conv.dataset.keep] == null || S.forceBottom || (S.toBottom && nearBottom))) conv.scrollTop = conv.scrollHeight;
  S.toBottom = false; S.forceBottom = false;
  if (S.rvJump) { const e = document.getElementById(S.rvJump); const sc = e && (e.closest('.tv') || e.closest('.scroll')); if (sc) sc.scrollTop += e.getBoundingClientRect().top - sc.getBoundingClientRect().top - 90; S.rvJump = null; }
  if (S.scrollDone) { const sc = root.querySelector('.main > .scroll'); const tr = root.querySelector('tr.done'); if (sc && tr) sc.scrollTop = Math.max(0, tr.offsetTop - sc.offsetTop - 160); S.scrollDone = false; }
  if (fid) { const f = document.getElementById(fid); if (f && f.focus) { f.focus({ preventScroll: true }); try { if (caret != null) f.setSelectionRange(caret, caret); } catch (e) { /* not a text field */ } } }
  lastVkey = vkey;
  chrome();
}
function chrome() {
  document.querySelectorAll('#clock,.side-top .clk').forEach((e) => { e.textContent = now(); });
  const a = $('#auto'); if (a) { a.setAttribute('aria-pressed', String(S.auto)); a.textContent = S.auto ? 'Stop the clock' : 'Run the clock'; }
  const l = $('#left'); if (l) { const n = W.events.length; l.textContent = n ? `${word(n)} more ${n === 1 ? 'event' : 'events'} this afternoon` : 'Nothing more is scripted; everything now follows what you do'; }
  hintBar();
}

/* ============================== actions ============================== */
function go(view, mgr, goal) {
  S.pws = view === 'ws'; S.pList = false; S.ptab = 'manager';
  if (view === 'ws') view = 'home';
  if (mgr) S.mgr = mgr;
  S.view = view; S.goal = goal || null; S.tab = 'chat'; S.sub = '';
  S.drawer = []; S.armed = null; S.respNote = null; S.menu = null; S.palette = false; S.moreNeeds = false; S.composeHint = ''; S.atFilter = 'all'; S.atQ = ''; S.atLimit = 40; S.prevTab = null; S.rvEdit = null; S.rvOwn = null; S.pnlQ = ''; S.addJob = null;
  if (view === 'goal') { const g = M().goals[S.goal]; if (g) { g.unread = false; g.tabNew = false; } }
  if (view === 'home') M().ws.unread = false;
  S.flags['visit_' + S.mgr] = true;
}
function openTask(m, tid, sub) {
  const t = m.tasks[tid]; if (!t) return;
  if (S.view !== 'goal' || S.goal !== t.goal || S.mgr !== m.id) go('goal', m.id, t.goal);
  S.tab = tid; S.sub = sub || ''; S.drawer = []; S.menu = null;
  S.flags['tab_' + tid] = true;
}
function openRef(m, ref) {
  const [k, id] = ref.split(':');
  if (k === 'diff' || k === 'pr') { const t = taskForPr(m, id); if (t) { openTask(m, t.id, 'changes'); S.flags.ev = true; } return; }
  if (k === 'task') { openTask(m, id); S.flags.ev = true; return; }
  if (k === 'asset') { const a = m.assets[id]; if (a) { openTask(m, a.task, 'file'); S.flags.ev = true; } return; }
  openDrawer(ref);
}
function act(el) {
  const a = el.dataset.act, id = el.dataset.id, v = el.dataset.v;
  const m = M();
  if (!['decide', 'fy-yes', 'rv-send', 'rv-send-all', 'jb-delete', 'jb-enable', 'rt-merge', 'say-yes'].includes(a)) S.armed = null;
  if (a !== 'hold-open') S.hold = null;
  if (a.startsWith('rv-') && rvAct(a, el, m)) { render(); return; }
  if (a.startsWith('jb-') && jbAct(a, el, m)) { render(); return; }
  if (a.startsWith('ng-') && ngAct(a, el, m)) { render(); return; }
  if (a.startsWith('say-') && sayAct(a, el, m)) { render(); return; }
  if ((a.startsWith('rt-') || a === 'rtv' || a === 'routines') && rtAct(a, el, m)) { render(); return; }
  if ((a.startsWith('ws-chat') || ['ws-seen', 'ws-set'].includes(a)) && wsAct(a, el, m)) { render(); return; }
  if (a.startsWith('wf-') && wfAct(a, el, m)) { render(); return; }
  if (a.startsWith('wc-') && wcAct(a, el, m)) { render(); return; }
  if (a.startsWith('prep-') && prepAct(a, el)) { render(); return; }
  if (a.startsWith('gedit-') && geditAct(a, el)) { render(); return; }
  if (a.startsWith('left-') && leftAct(a, el, M())) { render(); return; }
  if (a.startsWith('pair-') && pairAct(a, el)) { render(); return; }
  if (['ws-menu', 'ws-menu-settings', 'ws-merge-open', 'ws-merge-ok', 'goal-move-ok', 'undo'].includes(a) && reorgAct(a, el)) { render(); return; }
  if ((a.startsWith('hint-') || a === 'hv') && hintAct(a, el, m)) { render(); return; }
  if ((a.startsWith('fy-') || a === 'vb') && fyAct(a, el)) { render(); return; }
  if (a === 'vb' && vbAct(el, m)) { render(); return; }
  if (a === 'dr-back') { S.drawer.pop(); S.wfEdit = null; render(); return; }
  if (a === 'run-msg') { const [gid, mid] = (el.dataset.v || '').split('|'); S.drawer = []; if (gid === '__ws') go('home'); else go('goal', m.id, gid); render(); setTimeout(() => { const e = document.getElementById('m-' + mid); if (e) { e.scrollIntoView({ block: 'center' }); e.classList.add('flash'); } }, 60); S.flags.runMsgOpened = true; return; }
  if (a === 'view-pill') { S.menu = S.menu === 'vpill' ? null : 'vpill'; render(); return; }
  if (a === 'legend') { openDrawer('legend:x', S.drawer.length > 0); S.flags.legendSeen = true; render(); return; }
  if (a.startsWith('first-') && firstAct(a, el)) { render(); return; }
  switch (a) {
    case 'mgr': go('home', id); break;
    case 'home': go('home'); break;
    case 'wschat': go('home'); setTimeout(() => { const i = $('#ws-input'); if (i) i.focus(); }, 30); break;
    case 'goal': { const fromDone = S.view === 'done'; go('goal', null, id); if (fromDone) { S.flags.doneOpened = true; S.fromDone = true; } break; }
    case 'merge-settings': { go('settings', m.id); S.flags.mergeSettings = true; setTimeout(() => { const e = document.getElementById('set-merges'); if (e) { e.scrollIntoView({ block: 'center' }); e.classList.add('flash'); } }, 60); break; }
    case 'merge-goto': { const d = m.decs[id]; if (!d) break; if (d.goal === '__ws') go('home'); else { go('goal', null, d.goal); S.tab = 'chat'; } S.flags.mergeGoto = true; setTimeout(() => { const e = document.querySelector(`[data-dec="${id}"]`); if (e) { e.scrollIntoView({ block: 'center' }); e.classList.add('flash'); } }, 60); break; }
    case 'open-dec': { const d = m.decs[id]; if (!d) break; if (d.goal === '__ws') go('ws'); else go('goal', null, d.goal); break; }
    case 'ev': openRef(m, v); break;
    case 'p-back': phoneBack(); break;
    case 'hold-open': S.hold = v; seenHold(); break;
    case 'hold-close': break;
    case 'hold-hint-x': seenHold(); break;
    case 'h-scope': S.nowScope = v || ''; S.ptab = 'now'; S.flags.holdUsed = true; break;
    case 'h-tfilter': S.tfilter = v || ''; S.ptab = 'tasks'; S.flags.holdUsed = true; break;
    case 'h-goal': { const [mid, gid] = v.split(':'); go('goal', mid, gid); S.flags.holdUsed = true; break; }
    case 'h-goal-tasks': { const [mid, gid] = v.split(':'); go('goal', mid, gid); S.tab = 'tasks'; S.flags.holdUsed = true; break; }
    case 'h-goal-done': case 'h-goal-reopen': { const [mid, gid] = v.split(':'); const mm = W.mgrs[mid]; const gg = mm.goals[gid]; if (a === 'h-goal-done') { gg.done = `Today ${now()}`; gg.state = 'Done: you marked it as done.'; gg.next = ''; Object.values(mm.decs).forEach((d) => { if (d.goal === gid && d.state === 'open') { d.state = 'done'; d.answer = 'Closed with the goal'; } }); post(mm, gid, { who: 'quiet', text: 'You marked this goal as done.' }); S.flags.goalClosed = true; } else { gg.done = ''; gg.state = 'Reopened.'; post(mm, gid, { who: 'quiet', text: 'You reopened this goal.' }); } S.flags.holdUsed = true; break; }
    case 'h-goal-mem': { const [mid, gid] = v.split(':'); go('goal', mid, gid); openDrawer('gmem:' + gid); S.flags.holdUsed = true; break; }
    case 'h-goal-set': { const [mid, gid] = v.split(':'); go('goal', mid, gid); S.flags.holdUsed = true; toast(`Goal settings: what “${W.mgrs[mid].goals[gid].title}” inherits from ${W.mgrs[mid].name}, and what it overrides. Not designed yet.`); break; }
    case 'h-ws': go('home', v); S.flags.holdUsed = true; break;
    case 'h-ws-new': go('home', v); act({ dataset: { act: 'new-goal' } }); S.flags.holdUsed = true; return;
    case 'h-ws-set': go('settings', v); S.flags.holdUsed = true; break;
    case 'h-ws-pause': W.mgrs[v].paused = `until ${hm(W.clock + 60)}`; S.flags.holdUsed = true; toast(`${W.mgrs[v].name} is paused for an hour.`); break;
    case 'h-ws-resume': W.mgrs[v].paused = null; S.flags.holdUsed = true; break;
    case 'h-task-goal': { const [mid, tid] = v.split(':'); go('goal', mid, W.mgrs[mid].tasks[tid].goal); S.flags.holdUsed = true; break; }
    case 'h-task-stop': { const [mid, tid] = v.split(':'); const t = W.mgrs[mid].tasks[tid]; t.st = 'cancelled'; t.summary = 'Stopped by you.'; post(W.mgrs[mid], t.goal, { who: 'quiet', text: `You stopped “${t.t}”.` }); S.flags.holdUsed = true; break; }
    case 'h-delegate': { const [mid, did] = v.split(':'); const mm = W.mgrs[mid]; const d = mm.decs[did]; if (d && d.state === 'open') decide(mm, d, d.opts[0], 'delegated'); S.flags.holdUsed = true; break; }
    case 'set-view': if (v === 'manager' && W.sort && W.sort.prep && W.sort.prep.st !== 'done') { if (W.sort.prep.st === 'ready') prepSwitch(W.sort); else { S.modal = 'prep'; S.menu = null; S.ptab = 'tasks'; S.flags.prepOpened = true; } break; } setView(v); if (v === 'classic') S.ptab = 'tasks'; else S.ptab = 'manager'; break;
    case 'c-sec': S.csec = v; S.cErr = ''; if (isPhone()) S.ptab = v === 'now' ? 'now' : 'tasks'; break;
    case 'c-task': S.cOpen = S.cOpen === v ? null : v; break;
    case 'c-new-task': if (W.sort && W.sort.prep && W.sort.prep.st !== 'done') { const f = S.cnew || {}; if ((f.t || '').trim()) { prepNewTask(W.sort, f.t, f.p); S.cnew = { t: '', p: f.p || 'storefront', wf: f.wf || 'quick-task' }; toast('Started. It shows in the new view too.'); } else S.cErr = 'Say what the task should do.'; break; } classicNewTask(); break;
    case 'c-new-auto': classicNewAuto(); break;
    case 'c-rec-toggle': { const [mid, rid] = id.split(':'); const mm = W.mgrs[mid]; const r = mm && mm.recs[rid]; if (!r || r.ended) break; r.on = !r.on; post(mm, r.goal, { who: 'quiet', text: `You ${r.on ? 'turned on' : 'paused'} “${r.t}” in the classic view.` }); S.flags.classicToggled = true; break; }
    case 'c-open-task': { const [mid, tid] = id.split(':'); setView('manager'); S.ptab = 'manager'; openTask(W.mgrs[mid], tid); S.flags.classicOpened = true; break; }
    case 'c-open-dec': { const [mid, did] = id.split(':'); const d = W.mgrs[mid].decs[did]; setView('manager'); S.ptab = 'manager'; if (d.goal === '__ws') go('ws', mid); else go('goal', mid, d.goal); if (d.kind === 'send' && d.task) openTask(W.mgrs[mid], d.task, 'draft'); break; }
    case 'version': S.menu = null; S.modal = 'version'; S.flags.versionOpened = true; break;
    case 'ver-channel': { const u = UPD(); u.channel = v; u.picked = ''; break; }
    case 'ver-update': { const u = UPD(); const to = v || u.latest; if (!to || u.updating) break; u.updating = to; u.scheduled = null; S.flags.updating = true; later(1600, () => { u.cur = u.updating; if (u.latest === u.updating || u.channel !== 'stable') u.latest = null; u.updating = null; u.picked = ''; u.checked = now(); S.flags.updated = true; }); break; }
    case 'ver-when-idle': { const u = UPD(); u.scheduled = u.channel === 'stable' ? u.latest : CH_LATEST.nightly; S.flags.scheduled = true; break; }
    case 'ver-cancel': UPD().scheduled = null; break;
    case 'ver-check': { const u = UPD(); u.checking = true; later(900, () => { u.checking = false; u.checked = now(); }); break; }
    case 'health-dismiss': S.healthDismissed = Object.assign({}, S.healthDismissed, { [W.health.id]: true }); S.flags.healthDismissed = true; break;
    case 'health-fix': { const h = W.health; if (!h) break; W.health = null; toast(h.done); S.flags.healthFixed = true; break; }
    case 'more-menu': S.menu = S.menu === 'more' ? null : 'more'; S.flags.moreMenu = true; break;
    case 'theme': applyTheme(v); S.flags.theme = v; break;
    case 'gsettings': S.gsBack = { view: S.view, goal: S.goal, tab: S.tab, mgr: S.mgr, ptab: S.ptab }; S.menu = null; S.gsec = v || 'view'; S.view = 'gsettings'; S.ptab = 'manager'; S.flags.gsettings = true; break;
    case 'gs-sec': S.gsec = v; break;
    case 'gs-back': gsBack(); break;
    case 'panel-toggle': S.panel = S.panel === false; S.flags.panelToggled = true; break;
    case 'side-done': S.sideDone = !S.sideDone; break;
    case 'done-list': go('done'); S.doneQ = ''; break;
    case 'pr-fold': S.prOpen = S.prOpen || {}; S.prOpen[v] = !S.prOpen[v]; S.flags.prFold = true; break;
    case 'at-code': S.prevTab = S.tab; S.tab = 'all'; S.atFilter = 'code'; S.flags.atCode = true; break;
    case 'closed-ws': S.showClosed = !S.showClosed; S.flags.closedWs = true; break;
    case 'ws-reopen': { const mm = W.mgrs[el.dataset.id || S.mgr]; if (mm) { delete mm.closed; post(mm, '__ws', { who: 'quiet', text: 'Reopened.' }); S.flags.wsReopened = true; toast(`Reopened ${mm.name}.`); } break; }
    case 'add-job': jbAct('jb-new', el, m); break;
    case 'proj-menu': S.menu = S.menu === 'projects' ? null : 'projects'; break;
    case 'proj-remove': { const [p] = m.projects[+el.dataset.i]; m.projects.splice(+el.dataset.i, 1); post(m, '__ws', { who: 'quiet', text: `You removed ${p} from ${m.name}. Goals that used it keep their history.` }); S.flags.projRemoved = true; break; }
    case 'ob-open': S.obOpen = S.obOpen === v ? null : v; break;
    case 'ob-toggle': { const [k, x] = v.split(':'); const list = k === 'p' ? W.ob.projects.filter((y) => y.p === x) : (k === 'm' ? W.ob.mgrs : W.ob.autos).filter((y) => y.id === x); list.forEach((y) => { y.on = !y.on; }); S.flags.obAdjusted = true; break; }
    case 'ob-accept': obAccept(); break;
    case 'ob-manual': obManual(); break;
    case 'gmem-add': { const inp = $('#gmem-input'); const t = inp && inp.value.trim(); const g = m.goals[id]; if (!t || !g) break; (g.memory = g.memory || []).push(tidyTitle(t) + '.'); post(m, g.id, { who: 'quiet', text: `This goal will remember: ${tidyTitle(t)}.` }); S.flags.goalMemory = true; break; }
    case 'gmem-forget': { const g = m.goals[id]; if (g && g.memory) { g.memory.splice(+el.dataset.i, 1); S.flags.goalForgot = true; } break; }
    case 'first-go': startFirst(); if (S.first && S.first.skipped && W.mgrs[S.mgr] && !anySignedIn()) { const mm = M(); later(300, () => post(mm, S.goal, { who: 'quiet', cfg: true, text: 'No agent is signed in yet, so nothing can start. Sign in from Agents at the bottom left and this goal carries on.' })); } break;
    case 'ag-more': S.first.moreAgents = !S.first.moreAgents; break;
    case 'ag-next': S.first.agentDone = true; S.first.skipped = v === 'skip'; S.flags.agentStep = true; break;
    case 'addrepo-menu': S.menu = S.menu === 'addrepo:' + v ? null : 'addrepo:' + v; break;
    case 'ar-add': addRepo(M(), v); break;
    case 'addproj-menu': S.menu = S.menu === 'addproj' ? null : 'addproj'; break;
    case 'ap-add': { const it = AP_ITEMS.find((x) => x[0] === v); const f = S.first; S.menu = null; if (!it) break; if (!f.extra.includes(it[3])) f.extra.push(it[3]); if (!f.projects.includes(it[3])) f.projects.push(it[3]); S.flags.projectPicked = it[3]; break; }
    case 'ag-check': break;
    case 'agx-signin': openSignin(v, {}); break;
    case 'agx-install': openSignin(v, { install: true }); break;
    case 'agx-add': openSignin(v, { add: true }); break;
    case 'si-show': S.modal = 'signin'; break;
    case 'si-pick': if (W.signin) W.signin.pick = v; break;
    case 'si-authorize': { const si = W.signin; if (!si || si.phase !== 'browser') break; si.phase = 'finishing'; later(900, () => finishSignin(si)); break; }
    case 'si-deny': { const si = W.signin; if (!si) break; si.phase = 'failed'; si.why = 'You cancelled the sign-in in the browser.'; S.flags.signinFailed = true; break; }
    case 'si-timeout': { const si = W.signin; if (!si) break; si.phase = 'failed'; si.why = 'The browser window was closed before the sign-in finished.'; S.flags.signinFailed = true; break; }
    case 'si-retry': { const si = W.signin; if (!si) break; si.phase = 'starting'; si.why = ''; later(700, () => { if (si.phase === 'starting') si.phase = 'browser'; }); break; }
    case 'si-reopen': { const si = W.signin; if (si) si.reopened = (si.reopened || 0) + 1; break; }
    case 'si-cancel': { const si = W.signin; W.signin = null; S.modal = null; if (si && si.prevSt) agentsOf()[si.k].st = si.prevSt; break; }
    case 'si-close': S.modal = null; if (W.signin && W.signin.phase === 'done') W.signin = null; break;
    case 'agx-default': { const [k2, i2] = v.split(':'); agentsOf()[k2].accts.forEach((x, n) => { x.def = n === +i2; }); break; }
    case 'agx-signout': { const [k2, i2] = v.split(':'); const a = agentsOf()[k2]; const was = a.accts.splice(+i2, 1)[0]; if (was && was.def && a.accts[0]) a.accts[0].def = true; if (!a.accts.length) a.st = 'signed-out'; break; }
    case 'first-proj': { const f = S.first; const i = f.projects.indexOf(v); if (i >= 0) f.projects.splice(i, 1); else f.projects.push(v); S.firstErr = ''; break; }
    case 'ws-suggest': { post(m, '__ws', { who: 'you', text: v }); const g = startGoal(m, v); post(m, '__ws', { who: 'quiet', text: `Started a goal: ${g.title}.`, link: g.id }); S.flags.firstGoal = true; break; }
    case 'cfg-link': go('settings'); S.rvJump = 'set-agent'; S.flags.agentCfg = true; break;
    case 'set-onlimit': m.onLimit = v; toast(v === 'sleep' ? 'Saved: it sleeps until the limit resets.' : m.agents.backup ? 'Saved: it switches to the backup.' : 'Saved. Add a backup agent so it has one to switch to.'); break;
    case 'set-send': { const p = el.dataset.i; m.sendMode[p] = v; const gid = m.goals.waiting ? 'waiting' : '__ws'; post(m, gid, { who: 'quiet', text: v === 'auto' ? `${p} now sends reviews as drafted, without asking. Drafts already waiting stay for you.` : `${p} sends reviews only after you accept them.` }); S.flags.sendMode = true; if (v === 'auto' && m.id === 'rv') later(2500, () => autoReview(m, p)); break; }
    case 'p-wschat': go('ws'); break;
    case 'p-tasks': S.tab = 'tasks'; S.prevTab = null; break;
    case 'p-tab': if (VIEW === 'classic') { if (v === 'manager') { setView('manager'); S.ptab = 'manager'; break; } S.ptab = v; if (v !== 'more') S.csec = v === 'now' ? 'now' : 'tasks'; break; } phoneTab(v); S.flags['ptab_' + v] = true; break;
    case 'p-settings': go('settings'); break;
    case 'p-open-dec': { const [mid, did] = id.split(':'); const d = W.mgrs[mid].decs[did]; if (!d) break; if (d.goal === '__ws') go('ws', mid); else go('goal', mid, d.goal); if (d.kind === 'send' && d.task) openTask(W.mgrs[mid], d.task, 'draft'); S.flags.nowOpened = true; break; }
    case 'p-open-task': { const [mid, tid] = id.split(':'); const mm = W.mgrs[mid]; openTask(mm, tid); S.ptab = 'manager'; S.prevTab = null; S.flags.ptaskOpened = true; break; }
    case 'at-open-g': { const [gid, tid] = id.split(':'); S.drawer = []; go('goal', m.id, gid); S.tab = tid; break; }
    case 'tab': { const from = S.tab; S.prevTab = null; if (v === from && v !== 'chat' && v !== 'tasks') { S.tab = from === 'all' ? 'chat' : 'chat'; S.forceBottom = true; break; } if (v === 'chat') { S.tab = 'chat'; S.forceBottom = true; const g = m.goals[S.goal]; if (g) g.tabNew = false; } else if (v === 'all') { S.tab = 'all'; S.flags.atList = true; } else { openTask(m, v); if (from === 'tasks') S.prevTab = 'tasks'; } break; }
    case 'tab-close': S.tab = S.prevTab || 'chat'; S.prevTab = null; S.forceBottom = S.tab === 'chat'; break;
    case 'at-open': openTask(m, id); S.prevTab = 'all'; S.flags.atOpened = true; break;
    case 'at-filter': S.atFilter = v; S.atLimit = 40; S.flags.atFiltered = true; break;
    case 'at-more': S.atLimit = (S.atLimit || 40) + 40; break;
    case 'rec-all': { const r = m.recs[id]; go('goal', m.id, r.goal); S.tab = 'all'; S.atQ = r.find || ''; S.flags.atList = true; break; }
    case 'sub': S.sub = v; S.flags['sub_' + v] = true; break;
    case 'settings': go('settings'); break;
    case 'show-done': go('home'); S.doneFold = false; S.scrollDone = true; break;
    case 'new-goal': S.ng = null; { const t0 = ((S.say || {}).text || '').trim(); if (t0) { ngState(m).title = tidyTitle(t0); S.say.text = ''; } } go('newgoal'); setTimeout(() => { const t = $('#ng-title'); if (t) t.focus(); }, 40); break;
    case 'ws-hint': go('ws'); S.composeHint = v; setTimeout(() => { const i = $('#ws-input'); if (i) i.focus(); }, 30); break;
    case 'more-needs': S.moreNeeds = !S.moreNeeds; break;
    case 'fold-done': S.doneFold = !S.doneFold; break;
    case 'merge-dismiss': { const d = m.decs[id]; if (!d || d.state !== 'open') break; d.state = 'done'; d.answer = 'Not merged'; d.how = 'you'; S.armed = null; const p = d.pr && m.prs[d.pr]; post(m, d.goal, { who: 'you', text: 'Don’t merge.' }); later(600, () => post(m, d.goal, { who: 'mgr', text: `Not merging${p ? ` #${p.n}` : ''}. It stays open: say what should change and I will start a task, or ask me to propose it again.` })); S.flags.mergeDismissed = true; break; }
    case 'decide': {
      const d = m.decs[id]; if (!d || d.state !== 'open') break;
      if (ARM.includes(d.kind) && S.armed !== id) { S.armed = id; clearTimeout(armTimer); armTimer = setTimeout(() => { if (S.armed === id) { S.armed = null; render(); } }, 6000); break; }
      if (d.kind === 'review') { reviewAnswer(m, d, true); break; }
      decide(m, d);
      break;
    }
    case 'decide-alt': { const d = m.decs[id]; if (!d || d.state !== 'open') break; closeAs(m, d, d.alt, d.alt); if (d.h === 'closeGoal') { later(500, () => post(m, d.goal, { who: 'mgr', text: 'Keeping it open. I will check again after the next change.' })); S.flags.keptOpen = true; } else if (d.h === 'retrycart') H.retrycartClose(m); else if (d.h === 'handoff') H.handoffKeep(m); else if (H[d.h + 'Alt']) H[d.h + 'Alt'](m, d); else H.generic(m, d, d.alt); break; }
    case 'answer': { const d = m.decs[id]; if (d) decide(m, d, d.opts[+v]); break; }
    case 'delegate': { const d = m.decs[id]; if (d && d.state === 'open') decide(m, d, d.opts[0], 'delegated'); break; }
    case 'resp-focus': S.respNote = { id, ph: v }; setTimeout(() => { const i = $('#resp-input'); if (i) i.focus(); }, 30); break;
    case 'resp-send': { const inp = $('#resp-input'); const text = inp && inp.value.trim(); if (!text) break; inp.value = ''; respondFree(m, m.decs[id], text); break; }
    case 'drawer': openDrawer(v); break;
    case 'drawer-close': S.drawer = []; break;
    case 'task-retry': { const t = m.tasks[id]; const d = Object.values(m.decs).find((x) => x.state === 'open' && x.h === 'retrycart'); if (id === 'fxcart' && d) { decide(m, d); break; } t.st = 'running'; t.at = now(); t.summary = 'Running again.'; post(m, t.goal, { who: 'task', task: t.id, text: 'Running again, as you asked.' }); later(7000, () => { t.st = 'done'; t.at = now(); t.summary = 'Passed this time.'; post(m, t.goal, { who: 'task', task: t.id, text: 'Passed this time.' }); }); break; }
    case 'task-stop': { const t = m.tasks[id]; t.st = 'cancelled'; t.summary = 'Stopped by you.'; post(m, t.goal, { who: 'quiet', text: `You stopped “${t.t}”.` }); break; }
    case 'open-doc': { const c = m.commits[id]; if (!c) break; S.flags.docOpened = true; if (c.task && m.tasks[c.task] && !c.revertOf) openTask(m, c.task, 'changes'); else openDrawer('commit:' + id); break; }
    case 'revert': { const c = m.commits[id]; if (!c || c.reverted || c.revertOf) break; c.reverted = true; S.drawer = []; landCommit(m, c.goal, { msg: `Revert “${c.msg}”`, revertOf: c.sha, files: c.files.map((f) => ({ f: f.f, s: invStat(f.s), h: f.h.map(([s, l]) => [s === '+' ? '-' : s === '-' ? '+' : s, l]) })) }); S.flags.reverted = true; break; }
    case 'goal-say': goalSay(); break;
    case 'task-say': taskSay(); break;
    case 'ws-say': wsSay(); break;
    case 'rec-toggle': { const r = m.recs[id]; r.on = !r.on; if (r.on) r.ended = ''; syncJob(r); post(m, r.goal, { who: 'quiet', text: `You ${r.on ? 'turned on' : 'paused'} “${r.t}”.` }); break; }
    case 'rec-run': jobRun(m, m.recs[id], true); break;
    case 'acct-menu': S.menu = S.menu === 'acct' ? null : 'acct'; S.flags['saw-acct'] = true; break;
    case 'gh-merge': { const d = m.decs[id]; if (!d || d.state !== 'open') break; toast(`In cezar this opens #${d.pr} on GitHub. Here, the merge lands there a moment later.`); later(2500, () => mergedElsewhere(m, d.pr)); break; }
    case 'switch-back': S.menu = null; m.onBackup = false; if (m.goals.search) post(m, 'search', { who: 'quiet', text: `You switched back to the ${m.agents.mainAcct} account. New work waits for its limit to reset at 15:00.` }); S.drawer = []; toast(`Back on ${m.agents.mainAcct}. New work waits until 15:00.`); break;
    case 'pause-menu': S.menu = S.menu === 'pause' ? null : 'pause'; break;
    case 'goal-menu': S.menu = S.menu === 'goal' ? null : 'goal'; break;
    case 'menu-close': S.menu = null; break;
    case 'pause': m.paused = v; S.menu = null; toast(`${m.name} is paused ${v}. Running tasks finish; nothing new starts.`); break;
    case 'resume': { m.paused = null; const held = W.held[m.id] || []; W.held[m.id] = []; held.forEach((e) => e.fn()); S.flags.resumed = true; toast(held.length ? `Resumed. ${word(held.length)} held ${held.length === 1 ? 'update' : 'updates'} came in.` : 'Resumed.'); break; }
    case 'goal-pause': { const g = m.goals[S.goal]; g.paused = !g.paused; S.flags.goalPaused = true; post(m, g.id, { who: 'quiet', text: g.paused ? 'You paused this goal. Its tasks finish; nothing new starts here.' : 'You resumed this goal.' }); break; }
    case 'goal-settings': S.menu = null; toast(`Goal settings: what “${(m.goals[S.goal] || {}).title}” inherits from ${m.name}, what it overrides, and a way to ${m.name}’s settings. Not designed yet.`); S.flags.goalSettings = true; break;
    case 'goal-close': { const g = m.goals[S.goal]; S.menu = null; const openLeft = g.kind !== 'ongoing' ? leftItems(m, g).filter((x) => !x.done) : []; if (openLeft.length) { g.leftAtDone = openLeft.map((x) => x.t); later(400, () => post(m, g.id, { who: 'quiet', text: `Marked done with ${word(openLeft.length, true)} ${openLeft.length === 1 ? 'item' : 'items'} still open: ${openLeft.map((x) => x.t).join('; ')}.` })); } g.done = `Today ${now()}`; g.state = 'Done: you marked it as done.'; g.next = ''; S.flags.goalClosed = true; Object.values(m.decs).forEach((d) => { if (d.goal === g.id && d.state === 'open') { d.state = 'done'; d.answer = 'Closed with the goal'; } }); post(m, g.id, { who: 'quiet', text: 'You marked this goal as done.' }); break; }
    case 'goal-reopen': { const g = m.goals[S.goal]; S.menu = null; g.done = ''; g.state = 'Reopened. Tell it what is still missing.'; g.next = 'Your message'; S.flags.goalReopened = true; if (!g.steps && g.kind !== 'ongoing') g.steps = [['Plan', 'todo']]; post(m, g.id, { who: 'quiet', text: 'You reopened this goal.' }); jobsOnReopen(m, g); break; }
    case 'nm-pk': S.menu = S.menu === 'nmproj' ? null : 'nmproj'; S.nmQ = ''; if (S.menu) setTimeout(() => { const i = $('#nm-q'); if (i) i.focus(); }, 20); break;
    case 'nm-pick': { const f = S.nm; S.menu = 'nmproj'; if (v === 'all') { f.projects = 'all'; S.menu = null; } else { let ps = f.projects === 'all' ? [] : f.projects.slice(); ps = ps.includes(v) ? ps.filter((x) => x !== v) : ps.concat(v); f.projects = ps.length ? ps : 'all'; } if (S.nmErr) delete S.nmErr.projects; break; }
    case 'nm-acc': { const f = S.nm; S.menu = 'nmproj'; const cur = v === 'all' ? nmAllAccess(f) : f.access[v] || 'write'; f.access[v] = cur === 'read' ? 'write' : 'read'; break; }
    case 'new-ws': { S.modal = 'new-ws'; S.palette = false; S.menu = null; S.nm = { tpl: 'custom', name: '', role: '', goal: '', projects: 'all', access: {}, autonomy: 'routine', notify: 'decisions', agent: 'opus' }; S.nmErr = {}; S.nmError = ''; break; }
    case 'modal-close': S.modal = null; break;
    case 'nm-tpl': { const t = TEMPLATES[v]; Object.assign(S.nm, { tpl: v, name: t.name, role: t.role, goal: t.goal, projects: t.projects.slice(), access: Object.assign({}, t.access) }); S.nmError = ''; break; }
    case 'nm-proj': { const i = S.nm.projects.indexOf(v); if (i >= 0) S.nm.projects.splice(i, 1); else S.nm.projects.push(v); break; }
    case 'nm-access': S.nm.access[v] = el.dataset.a; break;
    case 'nm-autonomy': S.nm.autonomy = v; break;
    case 'nm-notify': S.nm.notify = v; break;
    case 'nm-create': createWorkspace(); break;
    case 'set-save': { const n = $('#set-name'), r = $('#set-role'); if (n && n.value.trim()) m.name = n.value.trim(); if (r) m.role = r.value.trim(); toast('Saved.'); break; }
    case 'set-readonly': m.readOnly = !m.readOnly; m.projects.forEach((x) => { x[1] = m.readOnly ? 'read' : 'write'; }); S.flags.projAccess = true; toast(m.readOnly ? 'Read only: it looks and proposes, and starts no work.' : 'Read only is off: goals can start work again.'); break;
    case 'set-access': m.projects[+el.dataset.i][1] = v; S.flags.projAccess = true; if (S.menu === 'projects') break; toast(v === 'read' ? 'Read only: it can look and propose, not start work there.' : 'Write: it can start work there.'); break;
    case 'set-autonomy': m.autonomy = v; S.flags.autonomy = true; toast('Saved. Goals with their own setting keep it.'); break;
    case 'set-propose': m.proposeMerges = m.proposeMerges === false;
      if (!m.proposeMerges) { m.withdrawnMerges = Object.values(m.decs).filter((d) => d.state === 'open' && d.kind === 'merge').map((d) => d.id); withdrawMerges(m); S.flags.mergesWithdrawn = true; }
      else { const old = (m.withdrawnMerges || []).map((id) => m.decs[id]).filter((d) => d && (!d.pr || !m.prs[d.pr] || m.prs[d.pr].st !== 'merged')); m.withdrawnMerges = []; later(2500, () => { if (m.proposeMerges === false) return; old.forEach((d) => { const nid = d.id + 'r' + (++W.seq); const nd = JSON.parse(JSON.stringify(Object.assign({}, d, { id: nid, state: 'open', answer: undefined, at: now() }))); delete nd.anim; post(m, d.goal, { who: 'mgr', text: 'Merge proposals are on again, so here is the one that was waiting.' }); ask(m, d.goal, nd); }); }); } toast(m.proposeMerges ? 'Goals will ask before merging.' : 'Goals won’t ask to merge; ready pull requests just show as ready.'); S.flags.proposeSet = m.proposeMerges ? 'on' : 'off'; break;
    case 'set-rule': { const r = m.rules[+el.dataset.i]; r[1] = !r[1]; break; }
    case 'rule-del': { const r = m.rules[+el.dataset.i]; if (!r || r[1] === 'lock') break; m.rules.splice(+el.dataset.i, 1); toast(`Removed the rule “${cut(r[0], 50)}”.`); S.flags.ruleRemoved = true; break; }
    case 'rule-sug-add': { const sg = (m.ruleSugs || []).find((x) => x.id === v); if (!sg || m.rules.length >= RULE_CAP) break; m.rules.splice(Math.max(0, m.rules.length - 1), 0, [sg.t, true]); sg.state = 'added'; S.flags.ruleSugAdded = true; break; }
    case 'rule-sug-no': { const sg = (m.ruleSugs || []).find((x) => x.id === v); if (sg) sg.state = 'dismissed'; S.flags.ruleSugDismissed = true; break; }
    case 'set-notify': m.notify = v; toast(v === 'off' ? 'No notifications. Its goals still show what needs you.' : 'Saved.'); break;
    case 'forget': m.memory.splice(+el.dataset.i, 1); toast('Forgotten.'); break;
    case 'palette': S.palette = true; S.pq = ''; S.psel = 0; setTimeout(() => { const i = $('#pal-input'); if (i) i.focus(); }, 20); break;
    case 'pal-close': S.palette = false; break;
    case 'pal': {
      const x = palItems()[+el.dataset.i]; S.palette = false; if (!x) break;
      S.flags.palNav = true;
      const [mid, rid] = (x.id || '').split(':');
      if (x.a === 'mgr') go('home', x.id);
      else if (x.a === 'pal-wf') { openDrawer('wf:' + x.id); S.flags.wfFromPalette = true; }
      else if (x.a === 'pal-goal') go('goal', mid, rid);
      else if (x.a === 'pal-task') openTask(W.mgrs[mid], rid);
      else if (x.a === 'pal-pr') { const t = taskForPr(W.mgrs[mid], rid); if (t) openTask(W.mgrs[mid], t.id, 'changes'); }
      else if (x.a === 'pal-rec') { const r = W.mgrs[mid].recs[rid]; go('goal', mid, r.goal); openDrawer('rec:' + rid); }
      else { act({ dataset: { act: x.a } }); return; }
      break;
    }
    case 'toast-x': S.toasts = S.toasts.filter((x) => x.id !== +id); break;
    case 'toast': toast(v); break;
    default: return;
  }
  render();
}

/* ============================== the clock ============================== */
function fire(e) { const m = W.mgrs[e.mgr]; if (m.paused) { (W.held[m.id] = W.held[m.id] || []).push(e); return; } m.checked = now(); e.fn(); }
function nextEvent(onlyMgr) {
  const i = onlyMgr ? W.events.findIndex((e) => e.mgr === onlyMgr) : 0;
  if (i < 0 || !W.events.length) return false;
  const e = W.events.splice(i, 1)[0];
  if (!onlyMgr) W.clock = Math.max(W.clock, e.at);
  fire(e);
  return true;
}
function runEvent(id) { const i = W.events.findIndex((e) => e.id === id); if (i < 0) return false; fire(W.events.splice(i, 1)[0]); return true; }
function tick() {
  if (!S.auto) return;
  W.clock += 1;
  let fired = false;
  while (W.events.length && W.events[0].at <= W.clock) { fire(W.events.shift()); fired = true; }
  if (fired) render(); else chrome();
}

/* ============================== scenarios ============================== */
const isOpen = (mid, did) => { const m = W.mgrs[mid]; const d = m && m.decs[did]; return !!d && d.state === 'open'; };
const pending = (eid) => W.events.some((e) => e.id === eid);
const UC = [
  { id: 'reply-line', grp: 'Decide', label: 'A question in the reply line', hint: '“Fix the flaky checkout test” asks whether to quarantine the test. The question is part of the reply line: pick a choice or write your own; the chat only marks where it was asked.', need: () => isOpen('dl', 'flaky'), setup: () => go('goal', 'dl', 'flaky'), done: () => W.mgrs.dl.decs.flaky.state !== 'open' },
  { id: 'merge', grp: 'Decide', label: 'Approve a merge', hint: 'The question waits in the reply box at the bottom. Click Merge, then click it again to confirm, and watch the goal finish.', need: () => isOpen('dl', 'merge2318'), setup: () => go('goal', 'dl', 'checkout'), done: () => !!W.mgrs.dl.goals.checkout.done },
  { id: 'merge-stop', grp: 'Decide', label: 'Stop proposing merges, from the question', hint: 'The Propose merge question has a quiet “Stop proposing merges…” next to its label. It opens workspace settings at the Propose merges switch; it does not turn it off by itself.', need: () => isOpen('dl', 'merge2318'), setup: () => go('goal', 'dl', 'checkout'), done: () => !!S.flags.mergeSettings },
  { id: 'left-prs', grp: 'Follow the work', label: 'What’s left: open pull requests', hint: 'Next to Mark goal as done, “3 left” opens the checklist: #2318 and #2341 still to merge, and the old feature flag no task covers yet. Each item opens what it refers to; Start task covers the flag. Tick or dismiss items, or add your own.', need: () => !W.mgrs.dl.goals.checkout.done, setup: () => go('goal', 'dl', 'checkout'), done: () => !!(S.flags.leftStarted || S.flags.leftAdded || S.flags.leftTicked) },
  { id: 'left-none', grp: 'Follow the work', label: 'What’s left: nothing', hint: 'Every task of “Make search faster” finished and its pull request merged: the checklist says nothing is left, and Mark goal as done is the obvious next step.', need: () => !W.mgrs.dl.goals.search.done, setup: () => { const m = W.mgrs.dl; Object.values(m.tasks).filter((t) => t.goal === 'search').forEach((t) => { t.st = 'done'; t.summary = t.summary || 'Done.'; }); m.goals.search.state = 'p95 is 280 ms: under the target.'; m.goals.search.next = ''; go('goal', 'dl', 'search'); S.menu = 'left'; }, done: () => !!W.mgrs.dl.goals.search.done },
  { id: 'left-gap', grp: 'Follow the work', label: 'What’s left: a piece no task covers', hint: '“Design offline mode” has its draft, but the conflict-resolution section and the mobile team’s sign-off are not covered by any task. Start task covers one in a click; the checklist updates as it finishes.', need: () => !W.mgrs.dl.goals.offline.done, setup: () => { go('goal', 'dl', 'offline'); S.menu = 'left'; }, done: () => !!S.flags.leftStarted },
  { id: 'pr-group', grp: 'Follow the work', label: 'Code changes, one row per pull request', hint: '#2318 had a review, a fix and a re-review: in the Tasks panel they fold into one row with its most important state; “3 tasks” opens them. The panel shows the five newest changes (needing you first), then Show all; the full list groups the same way.', need: () => true, setup: () => go('goal', 'dl', 'checkout'), done: () => !!S.flags.prFold },
  { id: 'merge-link', grp: 'Decide', label: 'A pull request is a plain chip; the merge is in the chat', hint: 'In a task’s view, #2318 is a plain chip. The merge waits as the Propose merge question in the goal chat; Answer it there takes you to it.', need: () => isOpen('dl', 'merge2318'), setup: () => { go('goal', 'dl', 'checkout'); S.tab = 'fx2318'; }, done: () => !!S.flags.mergeGoto },
  { id: 'merge-off', grp: 'Decide', label: 'Merges not proposed', hint: 'Workspace settings › Propose merges is off: the goal does not ask, and #2318 just shows as ready. Turn it back on in settings; the manager may propose again on its next turn.', need: () => isOpen('dl', 'merge2318'), setup: () => { W.mgrs.dl.proposeMerges = false; withdrawMerges(W.mgrs.dl); go('goal', 'dl', 'checkout'); }, done: () => W.mgrs.dl.proposeMerges !== false },
  { id: 'merge-withdraw', grp: 'Decide', label: 'Turning merge proposals off withdraws the open one', hint: '“Merge the checkout redesign?” waits in the reply line. Open workspace settings and switch Propose merges off: the question, its marker and the panel link go at once; other questions stay. Switch it back on: nothing comes back by itself, and the manager proposes again on its next turn.', need: () => isOpen('dl', 'merge2318'), setup: () => go('goal', 'dl', 'checkout'), done: () => !!S.flags.mergesWithdrawn },
  { id: 'reject', grp: 'Decide', label: 'Send a merge back with a note', hint: 'Type what should change into the reply box and press Enter. A task works on it, and the merge question comes back once it is reviewed again.', need: () => isOpen('dl', 'merge2318'), setup: () => go('goal', 'dl', 'checkout'), done: () => isOpen('dl', 'merge2318b') },
  { id: 'ghmerge', grp: 'Decide', label: 'Merge on GitHub instead', hint: 'The reply box names the pull request, #2318, with its chip. Click Merge on GitHub; when the merge lands there, the question closes by itself.', need: () => isOpen('dl', 'merge2318'), setup: () => go('goal', 'dl', 'checkout'), done: () => gh(W.mgrs.dl.decs.merge2318) },
  { id: 'onebyone', grp: 'Decide', label: 'Answer two questions, one by one', hint: 'Mobile app has two questions about iOS. Answer the first; the second takes its place in the reply box.', need: () => isOpen('ma', 'pushq') && isOpen('ma', 'pushq2'), setup: () => go('goal', 'ma', 'push'), done: () => !!(W.flags['done-pushq'] && W.flags['done-pushq2']) },
  { id: 'delegate', grp: 'Decide', label: 'Let the workspace decide', hint: 'Click “You decide” in the reply box. It picks its own recommendation and says so in the chat.', need: () => isOpen('tb', 'staleq'), setup: () => go('goal', 'tb', 'stale'), done: () => !!W.flags['done-staleq'] },
  { id: 'enable', grp: 'Decide', label: 'Turn on a job', hint: 'Weekly dependency updates is a job waiting for your yes. Click Turn on, then click again to confirm. Its switch then lives under Recurring in the task panel.', need: () => isOpen('dl', 'deps'), setup: () => go('goal', 'dl', 'deps'), done: () => !!W.flags['done-deps'] },
  { id: 'design', grp: 'Decide', label: 'Review a finished design', hint: 'Open the design from the reply box. It opens in the task’s tab with the question still below it: accept it, or write what should change.', need: () => isOpen('dl', 'offline'), setup: () => go('goal', 'dl', 'offline'), done: () => !!W.flags['asset-offline'] },
  { id: 'retry', grp: 'Decide', label: 'Retry a failed task', hint: 'Retry it on the CI image and watch the task report back in this goal’s chat.', need: () => isOpen('dl', 'retrycart'), setup: () => go('goal', 'dl', 'green'), done: () => W.mgrs.dl.tasks.fxcart.st === 'done' },
  { id: 'signin', grp: 'Decide', label: 'Sign in again', hint: 'Click Sign in. The upload that was waiting for it picks up again.', need: () => isOpen('ma', 'signin'), setup: () => go('goal', 'ma', 'crash'), done: () => ['running', 'done'].includes(W.mgrs.ma.tasks.symbols.st) },
  { id: 'handoff', grp: 'Decide', label: 'Hand work to another workspace', hint: 'Triage cannot write to storefront. Hand the fix over, then open Delivery in the sidebar: it is a new goal there, already working.', need: () => pending('handoff') || isOpen('tb', 'handoff'), setup: () => { if (pending('handoff')) runEvent('handoff'); go('goal', 'tb', 'login'); }, done: () => !!W.flags['done-handoff'] && S.mgr === 'dl' },
  { id: 'taskview', grp: 'Follow the work', label: 'Open a task and see its code changes', hint: 'Pick “Fix review findings on #2318” in the task panel on the right. Its changes open in place of the chat; the back arrow returns to the chat.', need: () => true, setup: () => go('goal', 'dl', 'checkout'), done: () => S.tab === 'fx2318' && S.shownSub === 'changes' },
  { id: 'rail-select', grp: 'Follow the work', label: 'Open a task from the panel, click again to go back', hint: 'Open “Draft the offline-mode design” in the task panel: it stays marked while it is open. Click it again to go back to the goal chat.', need: () => true, setup: () => go('goal', 'dl', 'offline'), done: () => S.view === 'goal' && S.tab === 'design' },
  { id: 'task-states', grp: 'Follow the work', label: 'Task states', hint: 'One rule for every dot: queued, in progress (also while it waits on CI), waiting on you, done, failed, cancelled, and closed after 7 days without activity (not a failure, and not final: write to it to reopen it). Hover a dot for its name; the ⓘ by Tasks explains them all. See all tasks is a toggle now: click it again to go back.', need: () => true, setup: () => { go('goal', 'dl', 'green'); S.tab = 'all'; }, done: () => !!S.flags.legendSeen },
  { id: 'task-reopen', grp: 'Follow the work', label: 'Reopen a task closed after 7 days', hint: '“Look into slow CI on Mondays” closed after 7 days without activity. Not a failure, and not final: write to it and it reopens.', need: () => !!W.mgrs.dl.tasks.slowci, setup: () => { go('goal', 'dl', 'green'); S.tab = 'slowci'; }, done: () => !!S.flags.taskReopened },
  { id: 'workflows', grp: 'Routines', label: 'Workflows: see, edit, create', hint: 'A routine runs a workflow. In its sentence, click “run workflow nightly-tests”: the editor shows what the workflow may do and Open workflow. Edit a step and save; or start a new one. Every workflow of the workspace is in settings › Workflows.', need: () => !!W.mgrs.dl.recs.nightly, setup: () => { go('goal', 'dl', 'green'); openDrawer('rec:nightly'); S.jbEdit = 'what'; }, done: () => !!S.flags.wfSaved },
  { id: 'ws-brief-routine', grp: 'Routines', label: 'A failed routine on the workspace page', hint: 'Nightly tests failed last night. Its row sits under Needs you on the workspace page: Open failed run or Rerun right there; the row itself opens its card.', need: () => !!W.mgrs.dl.recs.nightly, setup: () => go('home', 'dl'), done: () => !!(S.flags.rtOpenRun || S.flags.rtRerun) },
  { id: 'rt-row-acts', grp: 'Routines', label: 'Open a failed run or rerun from the row', hint: 'Nightly tests failed last night: its row offers Open failed run and Rerun; clicking the row still opens its card.', need: () => !!W.mgrs.dl.recs.nightly, setup: () => { go('routines', 'dl'); S.rtOpen = { green: true }; }, done: () => !!(S.flags.rtOpenRun || S.flags.rtRerun) },
  { id: 'run-dest', grp: 'Routines', label: 'Where a routine’s results went', hint: 'Each run says where its result went and opens it: the daily notes brief was posted in its goal’s chat. Open a run, then “Open it in …”. A run that opened a pull request links to it.', need: () => !!W.mgrs.nt.recs.brief, setup: () => { go('goal', 'nt', 'meet'); openDrawer('rec:brief'); }, done: () => !!S.flags.runMsgOpened },
  { id: 'single', grp: 'Follow the work', label: 'A goal with one task', hint: 'This goal has one task. Open it from the task panel to see the changes.', need: () => goalTasks(W.mgrs.ma, 'push').length === 1, setup: () => go('goal', 'ma', 'push'), done: () => S.tab === 'pushandroid' && S.shownSub === 'changes' },
  { id: 'evidence', grp: 'Follow the work', label: 'From a question to its evidence and back', hint: 'In the reply box, open “See the changes”. The diff opens with the question still below it; the back arrow returns to the chat.', need: () => isOpen('dl', 'merge2318'), setup: () => go('goal', 'dl', 'checkout'), done: () => !!S.flags.ev && S.tab === 'chat' && S.view === 'goal' },
  { id: 'recurring', grp: 'Follow the work', label: 'A recurring job reports in', hint: '“Keep main green” turned white in the sidebar: the smoke test reported. Open the goal, then the smoke test under Recurring in the task panel.', need: () => true, setup: () => { if (!runEvent('smoke')) smokeReport(W.mgrs.dl); go('home', 'dl'); }, done: () => !!S.flags['saw-rec'] },
  { id: 'limit', grp: 'Follow the work', label: 'Hit a usage limit and keep going', hint: 'Work hit its limit, so Delivery answers with the backup account. Nothing shows in the header: on the workspace dashboard, the agent line says “on backup”. Click it: switch back now, or close it and let the backup carry on.', need: () => pending('limit') || W.mgrs.dl.onBackup, setup: () => { if (pending('limit')) runEvent('limit'); go('home', 'dl'); }, done: () => !!S.flags['saw-acct'] && S.menu !== 'acct' },
  { id: 'notify', grp: 'Follow the work', label: 'Something new needs you while you work', hint: 'Keep reading this goal. In a moment Docs site turns bold in the sidebar: its release notes are ready. Nothing pops up; open it when you are ready.', need: () => pending('notes') || isOpen('dk', 'notesq'), setup: () => { go('goal', 'dl', 'search'); later(1500, () => { if (pending('notes')) runEvent('notes'); }); }, done: () => S.mgr === 'dk' && S.view === 'goal' && S.goal === 'notes215' },
  { id: 'pause', grp: 'Follow the work', label: 'Pause a workspace', hint: 'Open the workspace settings (the icon at the top right) and pick “Pause for an hour”. A Paused · Resume chip then sits in the header; updates wait until you resume.', need: () => !W.mgrs.dl.paused, setup: () => go('home', 'dl'), done: () => !!W.mgrs.dl.paused || !!S.flags.resumed },
  { id: 'pausegoal', grp: 'Follow the work', label: 'Mark a goal as done', hint: 'The goal’s controls sit in its title row: Mark goal as done, ⋯ for kind, memory and notifications, the task panel, and ⚙ for the goal’s own settings.', need: () => !W.mgrs.dl.goals.search.done, setup: () => go('goal', 'dl', 'search'), done: () => !!(S.flags.goalPaused || S.flags.goalClosed) },
  { id: 'goalchat', grp: 'Talk', label: 'Ask a goal how it is going', hint: 'Type “How is it going?” and press Enter. The answer stays in this goal’s chat.', need: () => !W.mgrs.dl.goals.search.done, setup: () => go('goal', 'dl', 'search'), done: () => !!S.flags.goalReply },
  { id: 'taskchat', grp: 'Talk', label: 'Talk to a running task', hint: 'Open the running task in the task panel and write to it. It answers in its Activity.', need: () => running(W.mgrs.dl, 'search').length > 0, setup: () => go('goal', 'dl', 'search'), done: () => !!S.flags.taskReply },
  { id: 'addproject', grp: 'Talk', label: 'Ask the workspace to add a project', hint: 'In the workspace chat, type “Add the storefront-admin repo” and answer in the reply box.', need: () => !W.mgrs.dl.projects.some((p) => p[0] === 'storefront-admin'), setup: () => go('ws', 'dl'), done: () => !!S.flags.projectAdded },
  { id: 'route', grp: 'Talk', label: 'A loose message finds its goal', hint: 'In the workspace chat, type “What did the search profile show?”: the answer names the goal it is about, linked.', need: () => !W.mgrs.dl.goals.search.done, setup: () => go('ws', 'dl'), done: () => !!S.flags.wcStatus },
  { id: 'tour', grp: 'Workspaces', label: 'Visit all six workspaces', hint: 'Open Reviews, Notes, Mobile app, Triage and Docs site in the sidebar, then come back to Delivery. Each keeps its own goals and chats.', need: () => true, setup: () => go('home', 'dl'), done: () => !!(S.flags.visit_rv && S.flags.visit_nt && S.flags.visit_ma && S.flags.visit_tb && S.flags.visit_dk && S.mgr === 'dl') },
  { id: 'newws', grp: 'Workspaces', label: 'Create a new workspace', hint: 'Click New workspace at the bottom left, pick what it is for and create it. Watch its first goal start; when its first question arrives, its goal turns bold in the sidebar.', need: () => true, setup: () => go('home', 'dl'), done: () => !!S.flags.newAsked },
  { id: 'wc-entry', grp: 'Workspaces', label: 'Where the workspace chat is', hint: 'Chat in the workspace page header (a dot when there is something new). Under the say line, one quiet line shows what the chat last asked or said, with Open chat; after you say something here, Continue in chat.', need: () => true, setup: () => { const m = W.mgrs.dl; m.ws.unread = true; post(m, '__ws', { who: 'mgr', text: 'The weekly dependency updates are ready: #2346 bumps six packages in storefront.' }); S.flags.saySaid = false; S.flags.sayAsked = false; go('home', 'dl'); m.ws.unread = true; }, done: () => S.view === 'wschat' },
  { id: 'wc-chat', grp: 'Workspaces', label: 'Workspace chat: say it, the manager proposes the move', hint: 'Say what you need. The manager reads it against the goals and proposes the move in the reply line: add it to a goal, start a goal, close or finish one, move work. Under each thing you said, one line says what became of it. Try the journeys, or type your own.', need: () => true, setup: () => { setWcv('chat'); seedWsChat(W.mgrs.dl); W.kind = 'wsc'; go('home', 'dl'); openWsChat(W.mgrs.dl, 'page'); }, done: () => !!(S.flags.wcAdded || S.flags.wcNewGoal || S.flags.wcClosed || S.flags.wcDone || S.flags.wcMoved || S.flags.wcFollow) },
  { id: 'wcj-bug', grp: 'Workspaces', label: 'Chat journey: A bug for an existing goal', hint: 'The message is typed in the workspace chat: send it, then answer the proposal in the reply line (WORKSPACE-CHAT.md says what it should understand).', need: () => true, setup: () => { seedWsChat(W.mgrs.dl); W.kind = 'wsc'; go('home', 'dl'); openWsChat(W.mgrs.dl, 'page'); S.say = { text: 'The coupon field on checkout rejects lowercase codes.' }; }, done: () => !!S.flags.wcAdded },
  { id: 'wcj-idea', grp: 'Workspaces', label: 'Chat journey: A vague idea becomes a goal', hint: 'The message is typed in the workspace chat: send it, then answer the proposal in the reply line (WORKSPACE-CHAT.md says what it should understand).', need: () => true, setup: () => { seedWsChat(W.mgrs.dl); W.kind = 'wsc'; go('home', 'dl'); openWsChat(W.mgrs.dl, 'page'); S.say = { text: 'We should make the product pages feel faster on phones.' }; }, done: () => !!S.flags.wcNewGoal },
  { id: 'wcj-drop', grp: 'Workspaces', label: 'Chat journey: Drop a goal', hint: 'The message is typed in the workspace chat: send it, then answer the proposal in the reply line (WORKSPACE-CHAT.md says what it should understand).', need: () => true, setup: () => { seedWsChat(W.mgrs.dl); W.kind = 'wsc'; go('home', 'dl'); openWsChat(W.mgrs.dl, 'page'); S.say = { text: 'Drop the offline thing, the mobile team postponed it.' }; }, done: () => !!S.flags.wcClosed },
  { id: 'wcj-shipped', grp: 'Workspaces', label: 'Chat journey: A goal is finished', hint: 'The message is typed in the workspace chat: send it, then answer the proposal in the reply line (WORKSPACE-CHAT.md says what it should understand).', need: () => true, setup: () => { seedWsChat(W.mgrs.dl); W.kind = 'wsc'; go('home', 'dl'); openWsChat(W.mgrs.dl, 'page'); S.say = { text: 'The checkout redesign shipped yesterday, we\u2019re done with it.' }; }, done: () => !!S.flags.wcDone },
  { id: 'wcj-follow', grp: 'Workspaces', label: 'Chat journey: A follow-up for a goal', hint: 'The message is typed in the workspace chat: send it, then answer the proposal in the reply line (WORKSPACE-CHAT.md says what it should understand).', need: () => true, setup: () => { seedWsChat(W.mgrs.dl); W.kind = 'wsc'; go('home', 'dl'); openWsChat(W.mgrs.dl, 'page'); S.say = { text: 'For search, try caching the facet counts too.' }; }, done: () => !!S.flags.wcFollow },
  { id: 'wcj-status', grp: 'Workspaces', label: 'Chat journey: A status question', hint: 'The message is typed in the workspace chat: send it, then answer the proposal in the reply line (WORKSPACE-CHAT.md says what it should understand).', need: () => true, setup: () => { seedWsChat(W.mgrs.dl); W.kind = 'wsc'; go('home', 'dl'); openWsChat(W.mgrs.dl, 'page'); S.say = { text: 'What\u2019s going on with checkout?' }; }, done: () => !!S.flags.wcStatus },
  { id: 'wcj-log', grp: 'Workspaces', label: 'Chat journey: A pasted failure', hint: 'The message is typed in the workspace chat: send it, then answer the proposal in the reply line (WORKSPACE-CHAT.md says what it should understand).', need: () => true, setup: () => { seedWsChat(W.mgrs.dl); W.kind = 'wsc'; go('home', 'dl'); openWsChat(W.mgrs.dl, 'page'); S.say = { text: 'FAIL tests/cart.spec.ts \u203a cart badge shows 0 after reload\n  Expected: 1\n  Received: 0\n    at tests/cart.spec.ts:42:18' }; }, done: () => !!S.flags.wcAdded },
  { id: 'wcj-multi', grp: 'Workspaces', label: 'Chat journey: Two requests in one message', hint: 'The message is typed in the workspace chat: send it, then answer the proposal in the reply line (WORKSPACE-CHAT.md says what it should understand).', need: () => true, setup: () => { seedWsChat(W.mgrs.dl); W.kind = 'wsc'; go('home', 'dl'); openWsChat(W.mgrs.dl, 'page'); S.say = { text: 'Bump vite in storefront, and the release notes for 2.15 need the new payment SDK.' }; }, done: () => !!S.flags.wcOther },
  { id: 'wcj-move', grp: 'Workspaces', label: 'Chat journey: Move work between goals', hint: 'The message is typed in the workspace chat: send it, then answer the proposal in the reply line (WORKSPACE-CHAT.md says what it should understand).', need: () => true, setup: () => { seedWsChat(W.mgrs.dl); W.kind = 'wsc'; go('home', 'dl'); openWsChat(W.mgrs.dl, 'page'); S.say = { text: 'Move the cart tasks to the checkout goal.' }; }, done: () => !!S.flags.wcMoved },
  { id: 'wc-from-routine', grp: 'Workspaces', label: 'From a routine to the manager’s chat', hint: 'The daily notes brief is a manager job. Open the manager’s chat from it; Back returns to the routine.', need: () => !!W.mgrs.nt.recs.brief, setup: () => { go('goal', 'nt', 'meet'); openDrawer('rec:brief'); }, done: () => S.flags.wsChatPage === 'routine' },
  { id: 'wc-from-settings', grp: 'Workspaces', label: 'From settings to a workspace chat', hint: 'Global settings › Workspaces lists every workspace with Open chat. Back returns to settings.', need: () => true, setup: () => { S.gsBack = { view: 'home' }; S.view = 'gsettings'; S.gsec = 'workspaces'; }, done: () => S.flags.wsChatPage === 'settings' },
  { id: 'settings', grp: 'Workspaces', label: 'Change how much a workspace does alone', hint: 'Open settings (top right) and pick another level. Projects, pause, rules, notifications and memory are on the same page.', need: () => true, setup: () => go('home', 'dl'), done: () => !!S.flags.autonomy },
  { id: 'rule-sugs', grp: 'Workspaces', label: 'Rules that fit the workspace', hint: 'Workspace settings › rules: remove a rule that does not apply, add a suggested one (each says why it is suggested) or dismiss it. Near the cap a warning asks you to keep the list short.', need: () => true, setup: () => { go('settings', 'dl'); setTimeout(() => { const e = document.getElementById('set-rules'); if (e) e.scrollIntoView({ block: 'start' }); }, 60); }, done: () => !!(S.flags.ruleSugAdded || S.flags.ruleRemoved) },
  { id: 'agents', grp: 'Workspaces', label: 'Agents and their accounts', hint: 'The agent icon at the bottom left (on the phone: More › Agents and accounts) opens your agents any time. Add a second account to Claude Code, make it the default, or install another agent.', need: () => true, setup: () => go('home', 'dl'), done: () => !!S.flags.accountAdded },
  { id: 'phone-link', grp: 'Workspaces', label: 'Connect a phone from the sidebar', hint: 'The phone icon at the bottom of the sidebar (on the phone: More › Connect a phone) is the same as in Classic. Not paired: it opens the pairing code. Paired: a small dot shows its state, and a click shows it.', need: () => true, setup: () => { PAIR().paired = false; go('home', 'dl'); }, done: () => !!S.flags.phonePaired },
  { id: 'classic', grp: 'Workspaces', label: 'Switch to Classic and back', hint: 'Manager is a preview. Global Settings › View (or ⚙ › Switch to Classic view) shows today’s layout: Tasks, Workflows, Automations and Projects over the same data. Goals show up there as tags. Switch back with “Manager · Preview”.', need: () => true, setup: () => go('home', 'dl'), done: () => !!(S.flags.viewClassic && S.flags.viewBack) },
  { id: 'classic-same', grp: 'Workspaces', label: 'Start a task in Classic, see it in Manager', hint: 'In Classic, start a task (or create an automation, or pause one). Then switch to the manager preview: the task sits in “Started in the classic view” in the workspace that sees its project, still running.', need: () => true, setup: () => { go('home', 'dl'); setView('classic'); S.flags = {}; S.ptab = 'tasks'; }, done: () => !!S.flags.classicTask && VIEW === 'manager' && S.view === 'goal' && S.goal === 'classic' },
  { id: 'fy', grp: 'For you', label: 'For you: decide, try it, since you looked', hint: 'One place across workspaces: Decide (only what you can answer), Try it (work to check) and Since you looked (read only). Answer “Quarantine the checkout test?” right on its row; the badge counts Decide and Try it rows only.', need: () => true, setup: () => fyStart(), done: () => !!S.flags.fyAnswered },
  { id: 'fy-merge', grp: 'For you', label: 'For you: approve a merge', hint: '“Merge the checkout redesign?” is the first Decide row. Press Merge, then press again to confirm. The row leaves For you and the goal finishes.', need: () => true, setup: () => fyStart(), done: () => !!S.flags['fy-merge'] },
  { id: 'fy-enable', grp: 'For you', label: 'For you: turn on an automation', hint: 'Weekly dependency updates waits for your yes. Turn on, then press again.', need: () => true, setup: () => fyStart(), done: () => !!S.flags['fy-enable'] },
  { id: 'fy-publish', grp: 'For you', label: 'For you: publish a review', hint: 'Reviews has three drafted reviews to send: three rows, one per review. Open the review: it opens the draft, where you send it.', need: () => true, setup: () => fyStart(), done: () => !!S.flags.fyPublishOpened },
  { id: 'fy-escalated', grp: 'For you', label: 'For you: a failure the manager escalates', hint: 'The cart badge fix failed and the manager says it needs you: retry it on the CI image right from its row. The beta build that failed is NOT here: the manager retries that one itself.', need: () => true, setup: () => fyStart(), done: () => !!S.flags['fy-failure'] },
  { id: 'fy-excluded', grp: 'For you', label: 'For you: what is left out, one step away', hint: 'Failures the manager retries itself and tasks still running never show as rows. One quiet line at the bottom says how many; open it to see them, and open one.', need: () => true, setup: () => fyStart(), done: () => !!S.flags.fyHandled },
  { id: 'fy-try', grp: 'For you', label: 'For you: try it, looks good or not yet', hint: 'Faster search results is ready to try. Open the preview: it opens the exact page to check, with Looks good and Not yet below it. Then send another one back with Not yet and a note. Both survive a reload.', need: () => true, setup: () => fyStart(), done: () => !!(S.flags.fyGood || S.flags.fyNot) },
  { id: 'fy-covered', grp: 'For you', label: 'For you: never twice', hint: 'The one-page checkout is also ready to try, but the Merge card already covers it, so it is not under Try it. Choose Don’t merge in the goal: then it shows up under Try it.', need: () => true, setup: () => fyStart(), done: () => fyTry().some((t) => t.id === 'checkout') },
  { id: 'fy-digest', grp: 'For you', label: 'For you: since you looked', hint: 'Six things finished or merged since 10:30, when you last looked. Four show; Show two more unfolds the rest. Leave For you and come back: the mark moves to when you left, so it starts empty. Folding and the mark survive a reload.', need: () => true, setup: () => fyStart(), done: () => !!S.flags.fyFold },
  { id: 'fy-seen', grp: 'For you', label: 'For you: since you looked, until marked seen', hint: 'The variant where the digest stays until you clear it: Mark as seen empties it.', need: () => true, setup: () => fyStart({ dmode: 'seen' }), done: () => !!S.flags.fySeen },
  { id: 'fy-chips', grp: 'For you', label: 'For you layout: one list, section chips', hint: 'Layout variant: one list, the sections as chips on top. Pick a chip to show only that section.', need: () => true, setup: () => fyStart({ layout: 'chips' }), done: () => !!S.flags.fyChip },
  { id: 'fy-cols', grp: 'For you', label: 'For you layout: two columns and a rail', hint: 'Layout variant (desktop): Decide and Try it side by side, the digest as a rail on the right. On the phone it falls back to stacked sections.', need: () => true, setup: () => fyStart({ layout: 'cols' }), done: () => !!S.flags.fyAnswered },
  { id: 'fy-empty', grp: 'For you', label: 'For you: nothing needs you', hint: 'Everything is answered and checked: a calm line, and the digest below it, because some things finished since you looked.', need: () => true, setup: () => fyStart({ empty: true }), done: () => !!S.flags.fyFold || !!S.flags.fyOpened },
  { id: 'fy-empty-quiet', grp: 'For you', label: 'For you: nothing at all', hint: 'Nothing needs you and nothing finished since you looked: only the calm line.', need: () => true, setup: () => fyStart({ empty: true, quiet: true }), done: () => true },
  { id: 'pnav-tabs', grp: 'Phone', label: 'Phone: tab bar, hold for shortcuts', hint: 'The phone’s navigation. The app’s tabs: For you, Tasks, Manager, More. Tap opens; press and hold a tab, a goal, a workspace or a task for its shortcuts (hold Manager to switch workspace or start a goal; hold a goal to mark it done). Tap Manager again to go up a level. Best in the phone prototype.', need: () => true, setup: () => { go('home', 'dl'); S.pList = true; S.ptab = 'manager'; HOLD_SEEN = false; }, done: () => !!S.flags.holdUsed },
  { id: 'update', grp: 'Workspaces', label: 'A new version is out', hint: 'A subtle dot blinks on ⚙ at the bottom of the sidebar (on the phone, on More). Open it: the version row says v0.15.0 is available. Open it, read what changed and update.', need: () => hasUpdate(), setup: () => go('home', 'dl'), done: () => !!S.flags.updated },
  { id: 'diskwarn', grp: 'Workspaces', label: 'Something is wrong on this computer', hint: 'cezar shows no “Healthy” line; only a problem appears, as a banner at the top. Free up the space, or dismiss it.', need: () => true, setup: () => { go('home', 'dl'); W.health = { id: 'disk', t: 'Low disk space.', d: '3.1 GB left on this computer; new tasks may fail to start their worktrees.', fix: 'Remove old worktrees', done: 'Removed 14 old worktrees and freed 6.2 GB. Their branches stay.' }; }, done: () => !!(S.flags.healthDismissed || S.flags.healthFixed) },
  { id: 'gsmenu', grp: 'Workspaces', label: 'Settings and more', hint: 'The ⚙ at the bottom of the sidebar opens what the cockpit’s footer has today: this machine at a glance, Global Settings, Tools, What’s new, Star, the version, and the theme. Your phone sits beside it. Global Settings opens its own page; Back returns here. On the phone it is under More.', need: () => true, setup: () => go('home', 'dl'), done: () => !!S.flags.gsettings && S.view !== 'gsettings' },
  { id: 'palette', grp: 'Workspaces', label: 'Find anything with ⌘K', hint: 'Press ⌘K (or click Search) and type 2318, then Enter. It opens the task with the changes.', need: () => true, setup: () => go('home', 'dl'), done: () => !!S.flags.palNav },
  { id: 'empty', grp: 'Workspaces', label: 'Nothing needs you', hint: 'Docs site on a calm afternoon: nothing waits for you, and its goals keep moving.', need: () => W.morder.some((x) => !loudDecs(W.mgrs[x]).length && !W.mgrs[x].starting), setup: () => { const x = !loudDecs(W.mgrs.dk).length ? 'dk' : W.morder.find((y) => !loudDecs(W.mgrs[y]).length && !W.mgrs[y].starting); go('home', x); }, done: () => true },
];
UC.push(
  { id: 'manytasks', grp: 'Follow the work', label: 'A goal with hundreds of tasks', hint: '“Keep pull requests reviewed” has run 382 reviews. The panel keeps to what is running and the latest three; “All 383 tasks” holds the full record, with filters, search and paging. Open one from there.', need: () => true, setup: () => go('goal', 'dl', 'reviews'), done: () => !!S.flags.atOpened },
  { id: 'reviewtab', grp: 'Follow the work', label: 'See a review’s result and comments', hint: 'Open “Review #424” under Tasks. Its Review tab shows the result and findings first, then the inline comments it proposes and the comments on GitHub, both marked Planned.', need: () => true, setup: () => go('goal', 'dl', 'reviews'), done: () => S.tab === 'rv424' && S.shownSub === 'review' },
  { id: 'nt-landed', grp: 'Notes', label: 'See what changed on main', hint: 'Notes pushes straight to main. Each card says which docs changed; click a doc to read its diff. No pull request, no merge.', need: () => true, setup: () => { if (pending('nt-ingest')) runEvent('nt-ingest'); go('goal', 'nt', 'meet'); }, done: () => !!S.flags.docOpened },
  { id: 'nt-owners', grp: 'Notes', label: 'Give action items an owner, one by one', hint: 'The design sync left two action items without an owner. Answer both in the reply box; todo.md updates on main.', need: () => pending('nt-ingest') || isOpen('nt', 'own1') || isOpen('nt', 'own2'), setup: () => { if (pending('nt-ingest')) runEvent('nt-ingest'); go('goal', 'nt', 'meet'); }, done: () => !!S.flags.ownersLanded },
  { id: 'nt-calendar', grp: 'Notes', label: 'Approve a calendar reminder', hint: 'Calendar changes always ask first. Click Add to calendar, then again to confirm.', need: () => isOpen('nt', 'holcal'), setup: () => go('goal', 'nt', 'holiday'), done: () => !!W.flags['done-holcal'] },
  { id: 'nt-calc', grp: 'Notes', label: 'A quick sum stays in the chat', hint: 'In the workspace chat, ask “How much do I save if I overpay 2,000 now?”. The answer stays in the chat; say “save it” and it goes into finance/mortgage.md on main.', need: () => true, setup: () => go('ws', 'nt'), done: () => !!S.flags.calcSaved },
  { id: 'nt-capture', grp: 'Notes', label: 'Save a fact in one sentence', hint: 'In the workspace chat, type “Pixel weighs 12.4 kg today”. It lands on main in personal/pixel.md, filed under Keep personal records.', need: () => true, setup: () => go('ws', 'nt'), done: () => !!S.flags.captured },
  { id: 'nt-revert', grp: 'Notes', label: 'Undo a change on main', hint: 'With no merge gate, every change can be undone. Click Revert on the platform weekly card; a revert lands on main.', need: () => !W.mgrs.nt.commits['3f1c2aa'].reverted, setup: () => go('goal', 'nt', 'meet'), done: () => !!S.flags.reverted },
  { id: 'nt-prep', grp: 'Notes', label: 'Get a one-page meeting prep', hint: 'The prep for next week’s release sync is on main and summed up in the chat. Answer whether to add the open risks; the page updates and the goal finishes.', need: () => pending('nt-prep') || isOpen('nt', 'risks'), setup: () => { if (pending('nt-prep')) runEvent('nt-prep'); go('goal', 'nt', 'prep'); }, done: () => !!W.mgrs.nt.goals.prep.done },
  { id: 'nt-pick', grp: 'Notes', label: 'Choose from a comparison', hint: 'The comparison of two voice recorders is on main. Pick one in the reply box; the pick is written into the doc.', need: () => isOpen('nt', 'recpick'), setup: () => go('goal', 'nt', 'recorder'), done: () => !!W.flags['done-recpick'] },
);
const d812 = () => W.mgrs.rv.tasks.d812.draft;
UC.push(
  { id: 'ar-draft', grp: 'Assisted review', label: 'Read a drafted review', hint: 'Reviews drafts every review requested from you. Open “Review #812” under Tasks on the right: the summary, then the diff with each comment under its line. Open “Why?” on the first comment for its evidence.', need: () => isOpen('rv', 'send812'), setup: () => go('goal', 'rv', 'waiting'), done: () => S.tab === 'd812' && !!S.flags.rvWhy },
  { id: 'ar-decide', grp: 'Assisted review', label: 'Accept, edit or dismiss each comment', hint: 'Accept the important one, edit the rounding suggestion, dismiss what you disagree with, or “Accept the rest”. The bar above the files counts what is left to decide.', need: () => isOpen('rv', 'send812') && toDecide(d812()).length === 5, setup: () => openTask(W.mgrs.rv, 'd812', 'draft'), done: () => toDecide(d812()).length === 0 },
  { id: 'ar-own', grp: 'Assisted review', label: 'Add a comment of your own', hint: 'Click a line number in the diff and write a short comment. It goes out with the others when you send.', need: () => isOpen('rv', 'send812'), setup: () => openTask(W.mgrs.rv, 'd812', 'draft'), done: () => d812().comments.some((c) => c.mine) },
  { id: 'ar-send', grp: 'Assisted review', label: 'Send the review under your name', hint: 'The reply box asks “Send N comments and request changes?”; undecided comments are not sent. Click Send review, then again to post it. Stay a minute: the author replies, then asks you again.', need: () => isOpen('rv', 'send812'), setup: () => openTask(W.mgrs.rv, 'd812', 'draft'), done: () => !!d812().sent },
  { id: 'ar-all', grp: 'Assisted review', label: 'Send a small draft from the chat', hint: '#815 waits first in the reply box. A new push arrives and its draft updates: one suggestion is fixed and dropped. Then “Accept all and send”, and click again to post it.', need: () => isOpen('rv', 'send815'), setup: () => { go('goal', 'rv', 'waiting'); later(1500, () => { if (pending('rv815push')) runEvent('rv815push'); }); }, done: () => !!W.mgrs.rv.tasks.d815.draft.sent },
  { id: 'ar-rereview', grp: 'Assisted review', label: 'Re-review: resolve what was handled', hint: '#809 comes back with your three earlier comments handled. Each thread shows the author’s answer; keep the ones to resolve ticked, then approve.', need: () => isOpen('rv', 'send809'), setup: () => openTask(W.mgrs.rv, 'd809', 'draft'), done: () => !!W.mgrs.rv.tasks.d809.draft.sent },
  { id: 'ar-ask', grp: 'Assisted review', label: 'Ask the draft to check something', hint: 'Type “Check the migration too” in the reply box and press Enter. The draft checks it and adds a comment marked New under the migration’s line.', need: () => isOpen('rv', 'send812') && !d812().comments.some((c) => c.isNew), setup: () => openTask(W.mgrs.rv, 'd812', 'draft'), done: () => d812().comments.some((c) => c.isNew) },
  { id: 'ar-teach', grp: 'Assisted review', label: 'Teach it what not to suggest', hint: 'Dismiss the let-versus-const nit at the bottom of #812, then choose “Don’t suggest this again”. It becomes a rule in this workspace’s settings.', need: () => isOpen('rv', 'send812') && d812().comments.some((c) => c.sev === 'nit' && !c.ruled), setup: () => { openTask(W.mgrs.rv, 'd812', 'draft'); const c = d812().comments.find((x) => x.sev === 'nit'); S.rvJump = 'rvc-' + c.id; }, done: () => !!S.flags.rvRule },
  { id: 'ar-auto', grp: 'Assisted review', label: 'A job drafts a new review', hint: 'Your review of #817 was requested: it is checked out, tested and drafted while you watch. Then open “Find reviews requested from you” under Recurring to see how much of its drafts you kept.', need: () => W.mgrs.rv.tasks.d817.st === 'running', setup: () => { go('goal', 'rv', 'waiting'); later(1500, () => { if (pending('rv817')) runEvent('rv817'); }); }, done: () => W.mgrs.rv.tasks.d817.st === 'waiting' && !!S.flags['saw-rec'] },
);
UC.push(
  { id: 'declare-goal', grp: 'Start', label: 'Declare a goal from the workspace page', hint: 'Say what you want done in the line on the workspace page, e.g. “Make checkout errors rarer”. It comes back as a goal preview: Start goal, Adjust, or switch it to a routine or a task.', need: () => true, setup: () => { S.say = null; go('home', 'dl'); }, done: () => !!S.flags.sayGoal },
  { id: 'ws-brief', grp: 'Start', label: 'The workspace page', hint: 'Only what the workspace adds: what changed since you last looked and what needs you, a line each; one line to say what you want next; one row of settings. Goals stay in the sidebar. Open what changed, mark it as seen, or say something.', need: () => true, setup: () => { setWsv('brief'); S.say = null; go('home', 'dl'); }, done: () => !!(S.flags.wsSeen || S.flags.sayGoal || S.flags.sayRoutine || S.flags.sayTask || S.flags.wsSetChip) },
  { id: 'declare-routine', grp: 'Start', label: 'Declare a routine from the workspace page', hint: 'Type “Every night, check dependencies for security advisories” into the line on the workspace page. It comes back as a routine preview; Add and turn on (two clicks), or Adjust to shape its sentence.', need: () => true, setup: () => { S.say = null; go('home', 'dl'); }, done: () => !!S.flags.sayRoutine },
  { id: 'newgoal', grp: 'Start', label: 'Define a new goal', hint: 'On the workspace page, “New goal page” under the line opens the full goal page: the goal, when it is done, one-off or recurring, its projects and, if you like, its routines.', need: () => true, setup: () => go('home', 'dl'), done: () => !!S.flags.goalDefined },
  { id: 'first-ready', grp: 'Start', label: 'Start from nothing, agent signed in', hint: 'cezar’s very first start, with Claude Code already signed in. It starts like a chat: describe the outcome in the big box; the agent and account sit in a select inside it. Below, every project in one list: tick it, pick Read or Write and its branch (HEAD by default). Tick orders-api too and the workspace is named after their owner, northwind.', need: () => false, setup: () => emptyWorld(true, true), done: () => !!S.flags.firstGoal && S.view === 'goal' },
  { id: 'first', grp: 'Start', label: 'Start from nothing, sign in first', hint: 'cezar’s very first start, with no agent signed in: sign in first (one button), then describe the first outcome and pick its projects (Add project opens the cockpit’s picker). The goal opens on its own chat.', need: () => false, setup: () => emptyWorld(true), done: () => !!S.flags.firstGoal && S.view === 'goal' },
  { id: 'prep', grp: 'Start', label: 'Existing user: prepare the new view in the background', hint: 'You use cezar in Classic. ⚙ › Try new view (or Try the new view in the sidebar) opens a small panel: pick the agent and account, Start. Goals form as it reads; close the panel and keep working (start a task, too). When it is ready, the banner says so: Switch lands you on your goals.', need: () => true, setup: () => { sortWorld({ resume: true }); }, done: () => !!S.flags.prepSwitched },
  { id: 'prep-fail', grp: 'Start', label: 'Existing user: the preparation stops', hint: 'The sort stops halfway: the account hit its usage limit. The panel and the banner say so in plain words; pick another account and Try again.', need: () => true, setup: () => { sortWorld({ fail: true }); S.sortMs = 60; prepStart(W.sort); S.modal = 'prep'; }, done: () => !!S.flags.prepSwitched || (S.flags.prepFailed && S.flags.prepStarted && W.sort && W.sort.prep.st === 'running') },
  { id: 'prep-tidy', grp: 'Start', label: 'After the switch: finished work filed away', hint: 'Right after the switch. “Upgrade the payment SDK” had all its work merged, so it was filed under Done; the Admin console workspace had no work since August, so it starts closed. “Fix the flaky checkout test” still has an open pull request and stays active. The quiet note links to both; Reopen is one click.', need: () => true, setup: () => { sortWorld(); sortApply(); setView('manager'); S.view = 'home'; }, done: () => !!(S.flags.wsReopened || S.flags.closedWs) },
  { id: 'goal-edit', grp: 'Follow the work', label: 'Rename, merge and move after the switch', hint: 'In the new view, a goal’s ⋯ (next to its name) has Rename and Merge into another goal; a task’s view has Move to another goal. One step away, nothing to review up front.', need: () => true, setup: () => go('goal', 'dl', 'flaky'), done: () => !!(S.flags.goalRenamed || S.flags.goalMerged || S.flags.taskMoved) },
  { id: 'ws-move-goal', grp: 'Workspaces', label: 'Move a goal to another workspace', hint: 'A goal’s ⋯ › Move to workspace. “Design offline mode” to Mobile app moves at once (it already has mobile-app), with Undo. Moving “Make search faster” to Reviews first says storefront will be added there.', need: () => !!W.mgrs.ma, setup: () => go('goal', 'dl', 'offline'), done: () => !!S.flags.goalMovedWs },
  { id: 'sidebar-rows', grp: 'Workspaces', label: 'Workspace names in the sidebar', hint: 'Each workspace is one line: its name, and a small count when something waits on you. Its actions are in the ⋯ on its page.', need: () => true, setup: () => go('home', 'dl'), done: () => true },
  { id: 'many-ws', grp: 'Workspaces', label: 'Many workspaces: compact rows', hint: 'With more than eight workspaces the list switches to compact rows, so it still fits; with fewer, rows stay roomy and easy to click. A second line shows only when you gave the workspace a description (Notes has one).', need: () => true, setup: () => { [['Billing', '#3a2a1f'], ['Admin console', '#1f3a2a'], ['Search', '#2a1f3a'], ['Data platform', '#1f2a3a'], ['Design system', '#3a1f2a'], ['Support tools', '#2a3a1f']].forEach(([n, c], i) => { if (!W.mgrs['x' + i]) { const mm = mgr('x' + i, { name: n, role: 'Works on ' + n.toLowerCase(), color: c, projects: [['storefront', 'write']], agents: { main: 'Claude Code · Opus 5.5', mainAcct: 'Work', backup: '', backupAcct: '' }, checked: now(), rules: [] }); say(mm.ws, { who: 'day', text: 'Today' }); } }); go('home', 'dl'); }, done: () => true },
  { id: 'ws-merge', grp: 'Workspaces', label: 'Merge a small workspace into a big one', hint: 'The workspace’s ⋯ (its page header, or the sidebar row on hover; on the phone, press and hold it) › Merge into another workspace. Docs site into Delivery: one sentence says what moves and that Delivery’s agent and accounts stay. Undo for a few seconds.', need: () => !!W.mgrs.dk, setup: () => go('home', 'dk'), done: () => !!S.flags.wsMerged },
  { id: 'ws-merge-closed', grp: 'Workspaces', label: 'Merge a closed workspace into an active one', hint: 'After the move to the new view, Admin console started closed. Its ⋯ › Merge into All projects: its finished goal lands under Done there.', need: () => true, setup: () => { sortWorld(); sortApply(); setView('manager'); S.view = 'home'; S.showClosed = true; }, done: () => !!S.flags.wsMerged },
  { id: 'ob-tasks', grp: 'Start', label: 'Existing user, first visit: tasks and projects', hint: 'You have used cezar before. It proposes arranging your 6 projects and 71 tasks into one workspace. Look at what it would create; “Set it up” lands you in that workspace, “Set it up myself” in the empty start. Pick this scenario again to replay it.', need: () => false, setup: () => legacyWorld('tasks'), done: () => !!(W.ob && W.ob.done) },
  { id: 'ob-auto', grp: 'Start', label: 'Existing user, first visit: with automations', hint: 'Each of your four automations becomes a job, and every job belongs to a recurring goal: three goals here. Adjust to leave one out, then Set it up.', need: () => false, setup: () => legacyWorld('auto'), done: () => !!(W.ob && W.ob.done) },
  { id: 'ob-managers', grp: 'Start', label: 'Existing user, first visit: with managers', hint: 'Each manager you already had becomes a recurring goal in the smallest workspace that sees its projects (All projects here), and what it remembered becomes the goal’s own memory. Adjust any line before you accept.', need: () => false, setup: () => legacyWorld('managers'), done: () => !!(W.ob && W.ob.done) },
  { id: 'narrow', grp: 'Start', label: 'A manager lands in the smallest workspace', hint: 'You already have Mobile (mobile-app only) besides All projects. A manager from before, working only in mobile-app, is still running: bring it in. It lands in Mobile, the smallest match, and the goal says why; its memory becomes the goal’s own (⋯ › Memory).', need: () => false, setup: () => narrowWorld(), done: () => S.flags.movedNarrow === 'mob' },
  { id: 'existing', grp: 'Start', label: 'An existing user’s default workspace', hint: 'You already use cezar: every project lands in one default workspace, which opens on its chat. Start the first goal from a suggestion, or type it.', need: () => false, setup: () => existingWorld(), done: () => !!S.flags.firstGoal },
  { id: 'goalmemory', grp: 'Follow the work', label: 'A goal’s own memory', hint: 'Open ⋯ › Memory at the top of the goal. Its own facts sit above the facts it shares with the workspace. Add one for this goal only.', need: () => true, setup: () => go('goal', 'dl', 'checkout'), done: () => !!S.flags.goalMemory },
  { id: 'hint-say', grp: 'Follow the work', label: 'A hint on the workspace page', hint: 'Under the line where you say what you want: three quick tasks are about search ranking. Make it a goal (one click), Why? shows what it is based on, × dismisses. A second hint waits behind “1 of 2”.', need: () => true, setup: () => { seedHints(W.mgrs.dl); W.kind = 'hint'; S.hintAt = 0; S.hintN = urlN(); go('home', 'dl'); }, done: () => !!(S.flags.hintDone || S.flags.hintDismissed) },
  { id: 'hint-after-sort', grp: 'Follow the work', label: 'A hint after the migration', hint: 'After the migration, three tasks without a goal are about memory in the export worker: the hint offers a goal for them.', need: () => false, setup: () => { sortWorld(); sortApply(); setView('manager'); S.view = 'home'; S.hintAt = 0; }, done: () => !!S.flags.hintDone },
  { id: 'split-card', grp: 'Follow the work', label: 'The goal manager suggests a split', hint: 'In “Keep pull requests reviewed”, type “Also fix the search ranking for shoes”. The manager says it belongs elsewhere, in the reply box: Make it its own goal, Move to “Make search faster”, or Keep it here.', need: () => true, setup: () => { go('goal', 'dl', 'reviews'); }, done: () => !!S.flags.splitAnswered },
  { id: 'split-task', grp: 'Follow the work', label: 'A task landed in the wrong goal', hint: '“Speed up the search filters” landed in “Keep pull requests reviewed”. The manager suggests moving it to “Make search faster”.', need: () => true, setup: () => { go('goal', 'dl', 'reviews'); seedSplitTask(W.mgrs.dl); }, done: () => !!S.flags.splitAnswered },
  { id: 'goalreached', grp: 'Follow the work', label: 'A goal looks reached', hint: 'Goals are tracked against what they asked for. “Make search faster” wanted p95 under 300 ms, and it has held at 205 ms for 24 hours, so the manager proposes closing it. Mark it as done, or say what is still missing; once done, Reopen goal sits where the reply box was.', need: () => !W.mgrs.dl.goals.search.done, setup: () => { go('goal', 'dl', 'search'); proposeClose(W.mgrs.dl); }, done: () => !!(S.flags.closedOnProposal || S.flags.keptOpen) },
  { id: 'donegoals', grp: 'Follow the work', label: 'Many done goals', hint: 'Delivery has finished tens of goals. The sidebar keeps one “Done” line; it opens a list you can search, grouped by when each goal was done. Open one: Reopen goal sits where the reply box was.', need: () => true, setup: () => go('home', 'dl'), done: () => !!S.flags.doneOpened },
  { id: 'tempjob', grp: 'Follow the work', label: 'A done goal’s jobs pause with it', hint: '“Ship the checkout redesign” checks #2318 every hour, until the goal is done. Merge #2318 (two clicks): the goal is done and its job turns gray. Reopen the goal: it asks whether to turn the job back on.', need: () => isOpen('dl', 'merge2318'), setup: () => go('goal', 'dl', 'checkout'), done: () => !!S.flags.jobsResumed },
  { id: 'maint-routines', grp: 'Routines', label: 'A maintenance instance with 20 routines', hint: 'The stress case: 15 automations and a few manager jobs. One line per goal says what its routines achieved this week, with a strip of recent runs and a flag when something needs a look. Open a goal for its routines; open one for its runs, in plain words.', need: () => false, setup: () => { maintWorld(); rtShow(null); }, done: () => !!S.flags.rtGoalOpened },
  { id: 'rt-depcheck', grp: 'Routines', label: 'A nightly dependency check', hint: 'It runs every night at 02:30 and changes nothing: it lists outdated and vulnerable packages. Click “day at 02:30” to move it.', need: () => false, setup: () => { maintWorld(); rtShow('sec', 'depcheck'); }, done: () => !!S.flags.jobEdited },
  { id: 'rt-prby', grp: 'Routines', label: 'Auto-review pull requests from one author', hint: 'It reviews every pull request that deps-bot opens. Change whose pull requests it reviews: click its trigger, then pick kai-r. The raw GitHub event is under More settings.', need: () => false, setup: () => { maintWorld(); rtShow('rev', 'botrev'); }, done: () => W.mgrs.mt.recs.botrev.when.user !== 'deps-bot' },
  { id: 'rt-changelog', grp: 'Routines', label: 'Workspace routines moved into goals', hint: 'Every routine belongs to a goal. The weekly changelog draft, the 4-hourly check-in and the morning summary used to serve the workspace itself; each now sits in its best-fitting goal or a recurring goal of its own. Move one to another goal under Serves.', need: () => false, setup: () => { maintWorld(); rtShow(W.mgrs.mt.recs.changelog.goal, 'changelog'); }, done: () => !!S.flags.routineMoved },
  { id: 'rt-check4h', grp: 'Routines', label: 'The manager checks in every 4 hours', hint: 'A manager job: no task, just the manager looking across pull requests, checks and routines. Run it now.', need: () => false, setup: () => { maintWorld(); rtShow(null, 'check4h'); }, done: () => !!S.flags.jobRanNow },
  { id: 'rt-failing', grp: 'Routines', label: 'A failing routine', hint: 'Fix autofix-marked issues failed twice: main was already red, so it stopped instead of guessing. Read why, then run it again.', need: () => false, setup: () => { maintWorld(); rtShow('green', 'autofix'); }, done: () => !!S.flags.jobRanNow },
  { id: 'rt-approval', grp: 'Routines', label: 'A routine waiting for your yes', hint: 'Weekly dependency updates is set up but off. Turn it on: press Turn on, then press again.', need: () => false, setup: () => { maintWorld(); rtShow('house', 'depup'); }, done: () => !!S.flags.routineEnabled },
  { id: 'rt-overlap', grp: 'Routines', label: 'Merge routines that do the same thing', hint: 'Security has three routines that keep picking the same alerts. Merge them into one (two clicks).', need: () => false, setup: () => { maintWorld(); rtShow('sec'); }, done: () => !!S.flags.rtMerged },
  { id: 'rt-cancelled', grp: 'Routines', label: 'Mostly cancelled runs, explained', hint: 'Auto QA runs every 4 hours but needs about 5, so each run cancels the last. Fix it with one click.', need: () => false, setup: () => { maintWorld(); rtShow('qa', 'autoqa'); }, done: () => !!S.flags.rtFixed },
  { id: 'rt-goals', grp: 'Routines', label: 'Name and edit the goals routines serve', hint: 'Open a goal line and rename it, or start a new goal for routines.', need: () => false, setup: () => { maintWorld(); rtShow('house'); }, done: () => !!S.flags.goalRenamed },
  { id: 'rt-new', grp: 'Routines', label: 'Create a routine and turn it on', hint: 'New routine: write what it does, pick the goal it serves, add it, then turn it on with two clicks.', need: () => false, setup: () => { maintWorld(); rtShow(null); }, done: () => !!S.flags.routineEnabled && !!S.flags.jobAdded2 },
  { id: 'add-repo', grp: 'Workspaces', label: 'Add a repo to this workspace', hint: 'Open the workspace settings: under Projects, Add repo offers a local folder, a GitHub clone or a new repo, and the new repo joins this workspace with a short confirmation. On the workspace page, typing “add the payments repo” shows the same Add a repo shortcut under the say line. On the phone it is in More.', need: () => true, setup: () => { S.say = { text: '' }; go('settings', 'dl'); }, done: () => !!S.flags.repoAdded && W.mgrs.dl.projects.some((p) => p[0] === S.flags.repoAdded) },
  { id: 'wsprojects', grp: 'Start', label: 'Manage a workspace’s projects', hint: 'A regular workspace sees only its own projects, managed in its settings (the icon at the top right): add one or remove one. Read only is one switch for the whole workspace, off by default.', need: () => true, setup: () => go('settings', 'dl'), done: () => !!(S.flags.projAccess || S.flags.projectAdded || S.flags.projRemoved) },
  { id: 'pinned', grp: 'Follow the work', label: 'Find your pull request stack', hint: 'Code changes are pinned at the top of the task panel, your own pull requests first, with #2341 stacked on #2318. Open one; close the preview with the back arrow or by clicking the task again.', need: () => true, setup: () => go('goal', 'dl', 'checkout'), done: () => !!S.flags.tab_legacy && S.tab === 'chat' },
  { id: 'jobs', grp: 'Follow the work', label: 'Add a job to a goal', hint: 'In “Keep main green”, click Add a job in the task panel. A job is one sentence: when, what runs, how it reports, until when. Write what the manager should do, click “weekday at 09:00” to pick every 2 hours, then Add the job.', need: () => true, setup: () => go('goal', 'dl', 'green'), done: () => !!S.flags.jobAdded2 },
  { id: 'jobedit', grp: 'Follow the work', label: 'Edit a job by its sentence', hint: 'The nightly tests job reads as one sentence. Click any underlined part to change it in place: tell me after every run, add the om-auto-qa-pr skill, stop after 10 runs. Then Run now, pause it, or delete it.', need: () => !!W.mgrs.dl.recs.nightly, setup: () => { go('goal', 'dl', 'green'); openDrawer('rec:nightly'); }, done: () => !!S.flags.jobEdited },
  { id: 'jobfail', grp: 'Follow the work', label: 'A failing job reports in its goal', hint: 'Nightly tests failed at 02:14. The job tells you only on failure, so this one reported in the goal’s chat. Open its card, then the failed run: it opens the task with the log.', need: () => !!W.mgrs.dl.recs.nightly, setup: () => go('goal', 'dl', 'green'), done: () => !!S.flags.jobRunOpened },
  { id: 'tokens', grp: 'Follow the work', label: 'Run out of tokens', hint: 'Mobile app has no backup agent, so when it runs out of tokens it sleeps. The message links to its agent settings, where you choose what happens next time.', need: () => !W.mgrs.ma.sleeping, setup: () => { go('goal', 'ma', 'beta'); later(1200, () => outOfTokens(W.mgrs.ma)); }, done: () => !!S.flags.agentCfg },
  { id: 'ar-mode', grp: 'Assisted review', label: 'Send one project’s reviews automatically', hint: 'In Reviews’ settings, switch admin-web to “Send automatically”. billing-api still waits for you. The next admin-web request is reviewed and sent without asking.', need: () => !W.mgrs.rv.tasks.d819, setup: () => go('settings', 'rv'), done: () => !!(W.mgrs.rv.tasks.d819 && W.mgrs.rv.tasks.d819.draft.sent) },
);
/*@SCN@*/
/* One chip per distinct screen or state (2 Dec): the other actions stay inside it; their ids still open by deep link. */
const GROUPS = SCN.groups;
SCN.chips.forEach((c) => {
  const u = UC.find((x) => x.id === c.id); if (!u) return;
  u.grp = c.grp; u.label = c.label; if (c.hint) u.hint = c.hint;
  const kids = c.of.map((k) => UC.find((x) => x.id === k)).filter(Boolean);
  kids.forEach((k) => { k.hide = true; k.parent = c.id; });
  const d0 = u.done; const safe = (f) => { try { return !!f(); } catch (e) { return false; } };
  u.done = () => safe(d0) || kids.some((k) => safe(k.done));
});
const visibleUC = () => UC.filter((u) => !u.hide);
function hintBar() {
  document.querySelectorAll('[data-uc-btn]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.ucBtn === S.scn || (UC.find((x) => x.id === S.scn) || {}).parent === b.dataset.ucBtn)));
  const h = $('#hint'); if (!h) return;
  if (!S.scn) { h.hidden = true; return; }
  const u = UC.find((x) => x.id === S.scn);
  if (!S.scnDone && u.done()) S.scnDone = true;
  h.hidden = false;
  h.innerHTML = `<span class="hl">${esc(u.label)}</span><span class="grow">${esc((isPhone() && PHINT[u.id]) || u.hint)}${S.scnFresh ? ' <span class="soft">(The afternoon started over for this one.)</span>' : ''}</span>${S.scnDone ? '<span class="ok">✓ Done</span>' : ''}<button class="iconbtn" data-scn-end aria-label="Close the hint">${I('x', 's12')}</button>`;
}
function resetWorld() { build(); fySeed(); const a = S ? S.auto : true; S = freshState(); S.auto = a; S.pList = isPhone(); lastVkey = ''; }
function startUC(id) {
  const u = UC.find((x) => x.id === id); if (!u) return;
  let fresh = false;
  if (W.kind !== 'full' || !u.need()) { resetWorld(); fresh = W.kind === 'full' && !['first', 'existing'].includes(id); }
  S.flags = {}; S.modal = null; S.menu = null; S.palette = false; VIEW = 'manager'; S.fyPrev = null; S.fyNot = null; if (!/^fy/.test(id)) fyClear();
  S.scn = id; S.scnDone = false; S.scnFresh = fresh;
  u.setup();
  S.toasts = S.toasts.filter((t) => !(t.mgr === S.mgr && (t.goal === S.goal || S.view === 'home')));
  render();
  const f = $('#hint'); if (f) f.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* ============================== boot ============================== */
function boot() {
  resetWorld(); fyRestore();
  const ucBox = $('#uc');
  if (ucBox) ucBox.innerHTML = GROUPS.map((gname) => `<div class="ucg"><span class="ul">${gname}</span>${visibleUC().filter((u) => u.grp === gname).map((u) => `<button data-uc-btn="${u.id}" aria-pressed="false">${esc(u.label)}</button>`).join('')}</div>`).join('');
  const root = $('#proto');
  root.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-act]');
    if (!el || !root.contains(el)) return;
    if (['pal-close', 'modal-close', 'si-close', 'fy-prev-close'].includes(el.dataset.act) && el.classList.contains('scrim') && ev.target.closest('[data-stop]')) return;
    if (el.tagName === 'INPUT') { act(el); return; }
    ev.preventDefault();
    act(el);
  });
  let holdT = null, holdXY = null, holdFired = false;
  const holdEl = (t) => (isPhone() && t && t.closest ? t.closest('[data-hold]') : null);
  root.addEventListener('pointerdown', (ev) => { const el = holdEl(ev.target); if (!el) return; holdFired = false; holdXY = [ev.clientX, ev.clientY]; clearTimeout(holdT); holdT = setTimeout(() => { holdFired = true; S.hold = el.dataset.hold; seenHold(); render(); }, 450); });
  const holdStop = () => { clearTimeout(holdT); holdT = null; if (holdFired) setTimeout(() => { holdFired = false; }, 80); };
  root.addEventListener('pointerup', holdStop); root.addEventListener('pointercancel', holdStop);
  root.addEventListener('pointermove', (ev) => { if (holdT && holdXY && Math.hypot(ev.clientX - holdXY[0], ev.clientY - holdXY[1]) > 10) holdStop(); });
  root.addEventListener('click', (ev) => { if (holdFired) { holdFired = false; ev.preventDefault(); ev.stopImmediatePropagation(); } }, true);
  root.addEventListener('contextmenu', (ev) => { const el = holdEl(ev.target); if (!el) return; ev.preventDefault(); holdStop(); S.hold = el.dataset.hold; seenHold(); render(); });
  root.addEventListener('keydown', (ev) => { const el = holdEl(ev.target); if (el && (ev.key === 'ContextMenu' || (ev.key === 'F10' && ev.shiftKey))) { ev.preventDefault(); S.hold = el.dataset.hold; seenHold(); render(); } });
  root.addEventListener('change', (ev) => {
    const el = ev.target; const a = el.dataset && el.dataset.actChange; if (!a) return;
    const m = M();
    if (a.startsWith('jb-')) { jbChange(a, el, m); render(); return; }
    if (a.startsWith('wf-') && wfChange(a, el)) { render(); return; }
    if (((a === 'ws-merge-to' || a === 'goal-move-ws') && reorgChange(a, el)) || (a === 'prep-agent' && prepChange(a, el)) || (a.startsWith('gedit-') && geditChange(a, el))) { render(); return; }
    if ((a === 'first-branch' || a === 'fr-agent') && firstChange(a, el)) { render(); return; }
    if (a === 'goal-autonomy') { m.goals[S.goal].autonomy = el.value; toast('Saved for this goal.'); }
    if (a === 'goal-notify') { m.goals[S.goal].notify = el.value; toast('Saved for this goal.'); }
    if (a === 'nm-agent') S.nm.agent = el.value;
    if (a === 'goal-kind') { const g = m.goals[S.goal]; g.kind = el.value; if (g.kind === 'ongoing') { g.short = g.short || 'Recurring'; g.cadence = g.cadence || 'On the jobs below'; } S.menu = null; post(m, g.id, { who: 'quiet', text: g.kind === 'ongoing' ? 'You made this goal recurring: it stays open, and its jobs keep running.' : 'You made this goal one-off: when it is done, its jobs pause with it.' }); S.flags.goalKind = true; }
    if (a === 'job-every') S.jobEvery = +el.value;
    if (a === 'c-new-p') S.cnew.p = el.value;
    if (a === 'c-new-wf') S.cnew.wf = el.value;
    if (a === 'c-auto-e') S.cauto.e = +el.value;
    if (a === 'c-auto-p') S.cauto.p = el.value;
    if (a === 'ver-pick') UPD().picked = el.value;
    if (a === 'proj-add' && el.value) { m.projects.push([el.value, 'write']); post(m, '__ws', { who: 'quiet', text: `You added ${el.value} to ${m.name}, with write access.` }); S.flags.projectAdded = true; }
    if (a === 'rv-verdict') { const t = m.tasks[el.dataset.id]; if (t) t.draft.verdict = el.value; S.armed = null; }
    if (a === 'route-to' && el.value) { const d = m.decs[el.dataset.id]; if (d && d.state === 'open') { closeAs(m, d, 'Added to a goal', `Add it to “${m.goals[el.value].title}”.`); routeTo(m, el.value, d.text); } }
    render();
  });
  root.addEventListener('input', (ev) => {
    const b = ev.target.dataset && ev.target.dataset.bind; if (!b) return;
    if (b === 'pq') { S.pq = ev.target.value; S.psel = 0; render(); }
    if (b === 'nm-name') S.nm.name = ev.target.value;
    if (b === 'nm-role') S.nm.role = ev.target.value;
    if (b === 'nm-goal') S.nm.goal = ev.target.value;
    if ((b === 'nm-name' || b === 'nm-goal') && S.nmErr && S.nmErr[b.slice(3)]) { delete S.nmErr[b.slice(3)]; ev.target.classList.remove('bad'); ev.target.removeAttribute('aria-invalid'); const er = document.getElementById('nm-err-' + b.slice(3)); if (er) er.remove(); }
    if (b === 'nm-q') { S.nmQ = ev.target.value; render(); }
    if (b === 'rv-sum') { const t = M().tasks[ev.target.dataset.id]; if (t) t.draft.summary = ev.target.value; }
    if (b === 'rv-edit' && S.rvEdit) S.rvEdit.text = ev.target.value;
    if (b === 'rv-own' && S.rvOwn) S.rvOwn.text = ev.target.value;
    if (b === 'c-new-t') { S.cnew.t = ev.target.value; S.cErr = ''; }
    if (b === 'c-auto-t') { S.cauto.t = ev.target.value; S.cErr = ''; }
    if (b === 'doneq') { S.doneQ = ev.target.value; render(); }
    if (b === 'pnlq') { S.pnlQ = ev.target.value; render(); }
    if (b.startsWith('jb-')) jbInput(b, ev.target, M());
    if (b === 'first-name') S.first.name = ev.target.value.trim();
    if (b === 'rt-gname') S.rtName = ev.target.value;
    if (b === 'wf-field') wfInput(ev.target);
    if (b === 'wf-q') { S.wfQ = ev.target.value; setTimeout(render, 0); }
    if (b === 'sort-name') S.sortName = ev.target.value;
    if (b === 'sort-new') S.sortNew = ev.target.value;
    if (b === 'wc-q') { S.wcQ = ev.target.value; setTimeout(render, 0); }
    if (b === 'left-new') S.leftNew = ev.target.value;
    if (b === 'gedit-name') { S.gedit = S.gedit || {}; S.gedit.name = ev.target.value; }
    if (b === 'say-text') { const sv = S.say || (S.say = { text: '' }); sv.text = ev.target.value; wcTyped(); const ar = document.querySelector('#proto [data-slot="say-add-repo"]'); if (ar) ar.hidden = !wantsRepo(M(), sv.text); }
    if (b === 'wc-find') { S.wcFind = ev.target.value; setTimeout(render, 0); }
    if (b === 'wc-pq') { S.wcPq = ev.target.value; setTimeout(render, 0); }
    if ((b === 'ng-title' || b === 'ng-outcome') && S.ng) { S.ng[b.slice(3)] = ev.target.value; if (b === 'ng-title' && S.ng.err && S.ng.err.title) { delete S.ng.err.title; ev.target.classList.remove('bad'); const er = document.getElementById('ng-err-title'); if (er) er.remove(); } }
    if (b === 'first-text') { S.first.text = ev.target.value; S.firstErr = ''; }
    if (b === 'atq') { S.atQ = ev.target.value; S.atLimit = 40; render(); }
  });
  document.addEventListener('keydown', (ev) => {
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') { ev.preventDefault(); act({ dataset: { act: S.palette ? 'pal-close' : 'palette' } }); return; }
    if (S.palette) {
      const n = palItems().length;
      if (ev.key === 'ArrowDown') { ev.preventDefault(); S.psel = Math.min(S.psel + 1, n - 1); render(); return; }
      if (ev.key === 'ArrowUp') { ev.preventDefault(); S.psel = Math.max(S.psel - 1, 0); render(); return; }
      if (ev.key === 'Enter') { ev.preventDefault(); act({ dataset: { act: 'pal', i: String(S.psel) } }); return; }
      if (ev.key === 'Escape') { S.palette = false; render(); }
      return;
    }
    const t = ev.target;
    if ((ev.key === 'Enter' || ev.key === ' ') && t && t.matches && t.matches('[role="button"][data-act]')) { ev.preventDefault(); act(t); return; }
    if (ev.key === 'Enter' && !ev.shiftKey && t && t.dataset && t.dataset.enter) { ev.preventDefault(); act({ dataset: { act: t.dataset.enter, id: t.dataset.id } }); return; }
    if (ev.key === 'Escape' && S.hold) { S.hold = null; render(); return; }
    if (ev.key === 'Escape') { if (S.fyPrev) S.fyPrev = null; else if (S.modal) S.modal = null; else if (S.menu) S.menu = null; else if (S.drawer.length) S.drawer = []; else if (S.armed) S.armed = null; else if (S.view === 'goal' && S.tab !== 'chat') S.tab = 'chat'; else return; render(); }
  });
  document.addEventListener('click', (ev) => {
    const th = ev.target.closest('[data-theme]');
    if (th) { if (S) S.theme = th.dataset.theme; document.documentElement.classList.toggle('light', th.dataset.theme === 'light'); document.querySelectorAll('[data-theme]').forEach((b) => b.setAttribute('aria-pressed', String(b === th))); return; }
    const tg = ev.target.closest('#uc-toggle'); if (tg) { const open = $('#uc').classList.toggle('open'); tg.setAttribute('aria-expanded', String(open)); return; }
    const u = ev.target.closest('[data-uc-btn]'); if (u) { const ub = $('#uc'); if (ub) ub.classList.remove('open'); const tb = $('#uc-toggle'); if (tb) tb.setAttribute('aria-expanded', 'false'); startUC(u.dataset.ucBtn); return; }
    if (ev.target.closest('[data-scn-end]')) { S.scn = null; chrome(); return; }
    if (ev.target.closest('#next')) { if (!nextEvent()) toast('Nothing more is scripted. What happens now follows what you do.'); render(); return; }
    if (ev.target.closest('#auto')) { S.auto = !S.auto; chrome(); return; }
    if (ev.target.closest('#reset')) { const g = S.scn; resetWorld(); render(); if (g) startUC(g); return; }
  });
  setInterval(tick, 10000);
  if (PHONE_MQ && PHONE_MQ.addEventListener) PHONE_MQ.addEventListener('change', () => render());
  const h = new URLSearchParams(location.hash.replace(/^#/, ''));
  if (h.get('theme') === 'light') { document.documentElement.classList.add('light'); document.querySelectorAll('[data-theme]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.theme === 'light'))); }
  if (h.get('auto') === 'off') S.auto = false;
  render();
  if (h.get('uc')) startUC(h.get('uc'));
  window.addEventListener('hashchange', () => { const q = new URLSearchParams(location.hash.replace(/^#/, '')); if (q.get('uc')) startUC(q.get('uc')); });
  window.__proto = { get W() { return W; }, get S() { return S; }, tick, reveal, isPhone, start: (id) => startUC(id), UC: UC.map((u) => u.id), UCV: visibleUC().map((u) => u.id), UCL: GROUPS.flatMap((gr) => visibleUC().filter((u) => u.grp === gr).map((u) => [u.id, gr, u.label])), done: (id) => { const u = UC.find((x) => x.id === id); return !!(u && u.done()); } };
}
document.addEventListener('DOMContentLoaded', boot);
})();
