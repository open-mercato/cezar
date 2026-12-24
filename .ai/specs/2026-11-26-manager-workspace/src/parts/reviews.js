/* ============================== Reviews: assisted review (round 2) ============================== */
/* Inlined into goals.js by build_goals.py at the REVIEWS marker, so it shares the same closure. */
const SEV = { imp: 'Important', sug: 'Suggestion', q: 'Question', test: 'Test', nit: 'Nit', mine: 'Yours' };
const VERB = { changes: 'Request changes', approve: 'Approve', comment: 'Comment' };
const SENT_PILL = { changes: ['bad', 'Changes requested'], approve: ['ok', 'Approved'], comment: ['nit', 'Commented'] };
let cSeq = 0;
function cmt(o) { return Object.assign({ id: 'k' + (++cSeq), st: 'proposed', edited: false, mine: false, isNew: false, sugg: null, why: '', rule: '' }, o); }
function draft(o) { return Object.assign({ verdict: o.suggest, comments: [], threads: [], files: [], ran: [], sent: null, kept: null, updated: '', sentList: [] }, o); }

function buildReviews() {
  const rv = mgr('rv', { name: 'Reviews', role: 'Drafts the reviews waiting on you', color: '#2a1f3a', readOnly: true, projects: [['billing-api', 'read'], ['admin-web', 'read']], agents: { main: 'Claude Code · Sonnet 5.5', mainAcct: 'Work', backup: '', backupAcct: '' }, usage: { h5: 26, week: 19 }, checked: '12:08',
    memory: ['Money is integer cents; round once, at the end.', 'Tables need keyboard access and labels.', 'You write short comments: one point each, no greetings.'],
    rules: [['Run the changed tests locally before drafting.', true], ['Draft nits only when they are cheap to fix.', true], ['Post on GitHub only after I accept the draft, unless its project sends automatically.', 'lock']], sendMode: { 'billing-api': 'review', 'admin-web': 'review' },
    handled: ['Skipped #811: the review request was withdrawn at 10:40.', 'Ran the changed tests for #812 and #815 on a clean checkout.', 'Left #806 to “Watch changes to payments code”: you were not asked to review it.'] });
  say(rv.ws, { who: 'day', text: 'Monday' });
  say(rv.ws, { who: 'you', at: '09:30', text: 'When someone asks me for a review, check it out, run the tests and draft my comments. Never post anything yourself.' });
  say(rv.ws, { who: 'mgr', at: '09:31', text: 'Set up as a job in a recurring goal of its own. Each request starts a review task that drafts; you read, decide and send. Posting is locked to your send.', link: 'waiting' });
  say(rv.ws, { who: 'you', at: '09:40', text: 'Also tell me about anything that touches payments, even when I am not asked.' });
  say(rv.ws, { who: 'mgr', at: '09:40', text: 'A second, lighter goal: it looks and reports, and drafts nothing.', link: 'payments' });

  const wt = goal(rv, 'waiting', { title: 'Review what is waiting on me', purpose: 'Every review requested from you has a draft ready within the hour. Nothing is posted until you send it.', kind: 'ongoing', cadence: 'When your review is requested', short: 'Each request', projects: ['billing-api', 'admin-web'], state: 'Three drafts ready for you; drafting #817.', next: 'Your sends', keys: /\breviews?\b|\bdrafts?\b|\b8[01]\d\b|\bcomments?\b/ });
  const pay = goal(rv, 'payments', { title: 'Watch changes to payments code', purpose: 'You hear about every pull request that touches payments. It only reports.', kind: 'ongoing', cadence: 'When a pull request touches payments', short: 'Each payments change', projects: ['billing-api'], state: 'Two changes today, nothing worrying.', next: 'On the next change', keys: /\bpayments?\b|\bcharges?\b|\bdeclin/ });

  /* history: 40 sent reviews */
  const hist = genSentReviews(rv, 40);
  const kept = { asIs: 96, edited: 31, dismissed: 23 };
  rec(rv, 'find', { goal: 'waiting', t: 'Find reviews requested from you', how: 'When your review is requested', report: 'Every draft', since: 'October', match: /^(re-)?review #/i, find: 'Review #', hist, kept, posts: 'Posts nothing. Each draft waits for your send.', last: '12:02 · drafting #817', next: 'On the next request', runs: ['12:02 · #817 · drafting', '11:58 · #809 · re-review drafted', '11:52 · #812 · drafted, 5 comments', '11:40 · #815 · drafted, 2 comments'] });

  /* #815 admin-web */
  pr(rv, 815, { goal: 'waiting', t: 'Users: bulk actions', proj: 'admin-web', st: 'open', checks: '9 of 9 checks pass', by: 'jun-h', size: '2 files · +64 −6' });
  task(rv, 'd815', { goal: 'waiting', t: 'Review #815', st: 'waiting', at: '11:40', proj: 'admin-web', pr: 815, branch: 'jun-h:users-bulk', summary: 'Drafted: two suggestions. Suggests Comment.', log: ['git fetch && git checkout jun-h:users-bulk', 'npm test -- users  ✓ 18 passed', 'read 2 changed files', 'drafted 2 comments'],
    gh: [{ who: 'jun-h', at: '11:12', text: 'Select rows and delete or deactivate them in one go. Keyboard works with space and shift.' }, { who: 'ci-bot', at: '11:20', text: '9 of 9 checks passed.' }],
    draft: draft({ suggest: 'comment', summary: 'Bulk actions read well. Two suggestions: label the row checkbox, and confirm before a bulk delete.', ran: ['Checked out jun-h:users-bulk at 7d2e0c4', 'npm test -- users  ✓ 18 passed'],
      files: [
        { f: 'src/users/UsersTable.tsx', s: '+38 −4', start: [52, 52], h: [[' ', '  {users.map((u) => ('], ['-', '    <tr key={u.id}>'], ['+', '    <tr key={u.id} aria-selected={sel.has(u.id)}>'], ['+', '      <td><input type="checkbox" checked={sel.has(u.id)} onChange={() => toggle(u.id)} /></td>'], [' ', '      <td>{u.name}</td>'], [' ', '      <td>{u.role}</td>']] },
        { f: 'src/users/BulkBar.tsx', s: '+26 −2', start: [1, 1], h: [[' ', 'export function BulkBar({ sel }: Props) {'], ['+', '  return <div role="toolbar" aria-label="Bulk actions">'], ['+', '    <button onClick={() => deleteUsers([...sel])}>Delete {sel.size}</button>'], ['+', '    <button onClick={() => deactivate([...sel])}>Deactivate</button>'], ['+', '  </div>']] }],
      comments: [
        cmt({ f: 0, at: 3, sev: 'sug', text: 'The row checkbox has no label, so a screen reader says “checkbox, not checked” on every row. Label it with the user’s name.', sugg: [['-', '      <td><input type="checkbox" checked={sel.has(u.id)} onChange={() => toggle(u.id)} /></td>'], ['+', '      <td><input type="checkbox" aria-label={`Select ${u.name}`} checked={sel.has(u.id)} onChange={() => toggle(u.id)} /></td>']], why: 'From your memory: tables need keyboard access and labels. Ran axe on the users page locally: 25 unlabeled form controls, one per row.', rule: 'labels on table checkboxes' }),
        cmt({ f: 1, at: 2, sev: 'sug', text: 'One click deletes every selected user. The single-user delete asks first; ask here too.', sugg: [['-', '    <button onClick={() => deleteUsers([...sel])}>Delete {sel.size}</button>'], ['+', '    <button onClick={() => confirmDelete(sel.size).then((ok) => ok && deleteUsers([...sel]))}>Delete {sel.size}</button>']], why: 'src/users/UserRow.tsx:88 confirms a single delete. The bulk bar can hold up to 200 users and has no undo.', rule: 'confirm dialogs for destructive actions' })] }) });

  /* #812 billing-api */
  pr(rv, 812, { goal: 'waiting', t: 'Invoices: prorate plan changes', proj: 'billing-api', st: 'open', checks: '23 of 24 checks pass, invoices failed', by: 'mara-k', size: '5 files · +97 −19' });
  task(rv, 'd812', { goal: 'waiting', t: 'Review #812', st: 'waiting', at: '11:52', proj: 'billing-api', pr: 812, branch: 'mara-k:invoices-prorate', summary: 'Drafted: five comments, one important. Suggests Request changes.', log: ['git fetch && git checkout mara-k:invoices-prorate', 'npm test -- invoices  ✗ 1 failed, 23 passed', 'npm run typecheck  ✓', 'read 5 changed files', 'drafted 5 comments'],
    gh: [{ who: 'mara-k', at: '11:20', text: 'Prorates plan changes per day and per seat. The migration adds seats to invoice lines.' }, { who: 'ci-bot', at: '11:31', text: '23 of 24 checks passed. invoices / prorate failed.' }],
    draft: draft({ suggest: 'changes', summary: 'Prorating per day is the right idea, but the local test fails: the new + 1 bills one extra day. Rounding per seat also drifts by a few cents. One question about two changes in one month, a test to add, and a nit.', ran: ['Checked out mara-k:invoices-prorate at 4c1e9a2', 'npm test -- invoices  ✗ 1 failed, 23 passed', 'npm run typecheck  ✓'],
      files: [
        { f: 'src/invoices/prorate.ts', s: '+38 −12', start: [40, 40], h: [[' ', 'export function prorate(plan: Plan, change: PlanChange, seats: number): Cents {'], [' ', '  const days = daysInMonth(change.at)'], ['-', '  const used = differenceInDays(change.at, startOfMonth(change.at))'], ['+', '  const used = differenceInDays(change.at, startOfMonth(change.at)) + 1'], ['+', '  const remaining = days - used'], ['+', '  const perSeat = Math.round((plan.priceCents * remaining) / days)'], ['+', '  return perSeat * seats'], [' ', '}']] },
        { f: 'src/invoices/lines.ts', s: '+22 −4', start: [12, 12], h: [[' ', 'export function invoiceLines(changes: PlanChange[]): Line[] {'], ['-', '  return changes.map(toLine)'], ['+', '  const byMonth = groupBy(changes, (c) => monthKey(c.at))'], ['+', '  return Object.values(byMonth).map((cs) => toLine(cs[cs.length - 1]))'], [' ', '}']] },
        { f: 'tests/invoices/prorate.test.ts', s: '+31', isNew: true, start: [0, 1], h: [['+', "describe('prorate', () => {"], ['+', "  it('bills the remaining days of the month', () => {"], ['+', "    expect(prorate(pro, changeOn('2026-11-15'), 1)).toBe(1033)"], ['+', '  })'], ['+', '})']] },
        { f: 'src/invoices/format.ts', s: '+3 −3', start: [8, 8], h: [[' ', 'export function invoiceTotal(lines: Line[]): string {'], ['-', '  let total = 0'], ['+', '  let total = sum(lines.map((l) => l.cents))'], [' ', '  return formatCents(total)'], [' ', '}']] },
        { f: 'db/migrations/0087_invoice_seats.sql', s: '+3', isNew: true, start: [0, 1], h: [['+', '-- seats per invoice line, for proration'], ['+', 'ALTER TABLE invoice_lines ADD COLUMN seats integer NOT NULL;'], ['+', 'CREATE INDEX invoice_lines_seats_idx ON invoice_lines (seats);']] }],
      comments: [
        cmt({ f: 0, at: 3, sev: 'imp', text: 'This + 1 counts the change day as used, so the customer pays for one extra day. The test in this pull request fails on it locally.', sugg: [['-', '  const used = differenceInDays(change.at, startOfMonth(change.at)) + 1'], ['+', '  const used = differenceInDays(change.at, startOfMonth(change.at))']], why: 'Ran npm test -- invoices on the branch: “bills the remaining days of the month” expected 1033, got 1100. Without the + 1 it passes, and CI fails on the same test.', rule: 'off-by-one checks' }),
        cmt({ f: 0, at: 6, sev: 'sug', text: 'Round once, after multiplying by seats. Rounding per seat drifts by up to a cent a seat.', sugg: [['-', '  const perSeat = Math.round((plan.priceCents * remaining) / days)'], ['-', '  return perSeat * seats'], ['+', '  return Math.round((plan.priceCents * remaining * seats) / days)']], why: 'From your memory: money is integer cents, round once. With 7 seats at 1,999 cents on the 15th, per-seat rounding bills 7,231 instead of 7,229.', rule: 'rounding suggestions' }),
        cmt({ f: 1, at: 3, sev: 'q', text: 'Two plan changes in one month keep only the last line. Is the first change meant to drop off the invoice?', why: 'A customer who upgrades on the 3rd and again on the 20th would see one line; the days between are billed but not shown. Checked with the fixture “two-upgrades”: one line out of two.', rule: 'questions about invoice lines' }),
        cmt({ f: 2, at: 3, sev: 'test', text: 'Add a case for a change on the 31st, where the remaining days are easy to get wrong.', sugg: [['+', "  it('handles a change on the 31st', () => {"], ['+', "    expect(prorate(pro, changeOn('2026-12-31'), 1)).toBe(64)"], ['+', '  })']], why: 'December has 31 days and the change day is the last one: 1 remaining day, 64 cents for a 1,999-cent plan. No test covers a month’s last day.', rule: 'suggested tests' }),
        cmt({ f: 3, at: 2, sev: 'nit', text: 'Nit: total is never reassigned, so this can be const.', sugg: [['-', '  let total = sum(lines.map((l) => l.cents))'], ['+', '  const total = sum(lines.map((l) => l.cents))']], why: 'The linter allows let here, so nothing fails. Cheap to fix, which is why it is in the draft.', rule: 'let-versus-const nits' })] }) });

  /* #809 billing-api, a re-review */
  pr(rv, 809, { goal: 'waiting', t: 'Credit notes', proj: 'billing-api', st: 'open', checks: '24 of 24 checks pass', by: 'oli-b', size: '4 files · +142 −30' });
  task(rv, 'd809', { goal: 'waiting', t: 'Re-review #809', st: 'waiting', at: '11:58', proj: 'billing-api', pr: 809, branch: 'oli-b:credit-notes', summary: 'Re-review drafted: your three comments are handled. Suggests Approve.', log: ['git fetch && git checkout oli-b:credit-notes', 'npm test -- credit  ✓ 31 passed', 'render the largest credit note: 41 ms', 'matched your 3 earlier comments'],
    gh: [{ who: 'oli-b', at: 'Yesterday', text: 'Credit notes for refunds and goodwill credits, with a PDF.' }, { who: 'you', at: 'Yesterday', text: 'Your review: changes requested, 3 comments.' }, { who: 'oli-b', at: '11:30', text: 'Addressed the first two, answered the third. Ready for another look.' }, { who: 'ci-bot', at: '11:36', text: '24 of 24 checks passed.' }],
    draft: draft({ suggest: 'approve', summary: 'All three earlier comments are handled: two fixed, one answered with a reason that holds (the largest note renders in 41 ms locally). Tests pass.', ran: ['Checked out oli-b:credit-notes at 9be1f20', 'npm test -- credit  ✓ 31 passed', 'Rendered the largest fixture note: 41 ms'],
      files: [
        { f: 'src/credit/notes.ts', s: '+64 −22', start: [18, 18], h: [[' ', 'export function creditNote(invoice: Invoice, amount: Cents): CreditNote {'], ['-', '  return { invoiceId: invoice.id, amount, isCredit: true }'], ['+', '  if (amount > invoice.totalCents) throw new CreditTooLarge(invoice.id)'], ['+', '  return { invoiceId: invoice.id, amount: -amount }'], [' ', '}']] },
        { f: 'tests/credit/notes.test.ts', s: '+40', isNew: true, start: [0, 1], h: [['+', "it('refuses a credit larger than the invoice', () => {"], ['+', '  expect(() => creditNote(inv(1000), 1200)).toThrow(CreditTooLarge)'], ['+', '})']] },
        { f: 'src/credit/pdf.ts', s: '+38 −8', start: [5, 5], h: [[' ', 'export function renderCreditNote(note: CreditNote): Buffer {'], [' ', '  return renderSync(template, note)'], [' ', '}']] }],
      threads: [
        { id: 'th1', f: 0, at: 3, at0: 'Yesterday', text: 'Credit notes should be negative cents, not a separate flag.', reply: ['oli-b', 'Switched to negative amounts in 9be1f20.'], st: 'Addressed', resolve: true },
        { id: 'th2', f: 0, at: 2, at0: 'Yesterday', text: 'What happens with a credit larger than the invoice? Needs a test.', reply: ['oli-b', 'It throws now, with a test.'], st: 'Addressed', resolve: true },
        { id: 'th3', f: 2, at: 1, at0: 'Yesterday', text: 'Why render the PDF synchronously?', reply: ['oli-b', 'It takes under 50 ms for our largest note. I would rather keep it simple for now.'], st: 'Answered', resolve: true }] }) });

  /* #817 billing-api, drafting at the start */
  pr(rv, 817, { goal: 'waiting', t: 'Webhooks: retry with jitter', proj: 'billing-api', st: 'open', checks: 'Checks running', by: 'ines-v', size: '2 files · +29 −6' });
  task(rv, 'd817', { goal: 'waiting', t: 'Review #817', st: 'running', at: '12:02', proj: 'billing-api', pr: 817, branch: 'ines-v:webhook-jitter', summary: 'Drafting: checked out the branch, running the changed tests.', log: ['git fetch && git checkout ines-v:webhook-jitter', 'npm test -- webhooks  …'],
    gh: [{ who: 'ines-v', at: '11:55', text: 'Adds jitter to webhook retries so they do not all fire at once after an outage.' }],
    draft: draft({ suggest: 'approve', drafting: true, summary: '', ran: ['Checked out ines-v:webhook-jitter at b81f3d0'],
      files: [{ f: 'src/webhooks/retry.ts', s: '+12 −3', start: [20, 20], h: [[' ', 'export function nextDelay(attempt: number): number {'], ['-', '  return 1000 * 2 ** attempt'], ['+', '  const base = 1000 * 2 ** attempt'], ['+', '  return base / 2 + Math.random() * base'], [' ', '}']] },
        { f: 'tests/webhooks/retry.test.ts', s: '+17 −3', start: [4, 4], h: [['+', "it('spreads retries between half and one and a half times the base', () => {"], ['+', '  for (let i = 0; i < 100; i++) expect(nextDelay(3)).toBeLessThan(12000)'], ['+', '})']] }] }) });

  dec(rv, 'send815', { goal: 'waiting', kind: 'send', at: '11:40', task: 'd815', pr: 815, q: '', h: 'send' });
  dec(rv, 'send812', { goal: 'waiting', kind: 'send', at: '11:52', task: 'd812', pr: 812, q: '', h: 'send' });
  dec(rv, 'send809', { goal: 'waiting', kind: 'send', at: '11:58', task: 'd809', pr: 809, q: '', h: 'send' });

  say(wt, { who: 'quiet', at: 'Earlier', all: true, text: `${hist.length} reviews sent before today, since October. You kept ${Math.round(((kept.asIs + kept.edited) / (kept.asIs + kept.edited + kept.dismissed)) * 100)}% of the drafted comments.` });
  say(wt, { who: 'day', text: 'Today' });
  say(wt, { who: 'task', at: '11:40', task: 'd815', text: '#815 (bulk actions, admin-web): two suggestions. Tests pass. Suggests Comment.' });
  say(wt, { who: 'dec', at: '11:40', dec: 'send815' });
  say(wt, { who: 'task', at: '11:52', task: 'd812', text: '#812 (prorating, billing-api): five comments, one important. A local test fails. Suggests Request changes.' });
  say(wt, { who: 'dec', at: '11:52', dec: 'send812' });
  say(wt, { who: 'task', at: '11:58', task: 'd809', text: '#809 (credit notes): your three comments are handled. Suggests Approve.' });
  say(wt, { who: 'dec', at: '11:58', dec: 'send809' });
  say(wt, { who: 'task', at: '12:02', task: 'd817', text: '#817 (webhook jitter): drafting.' });

  /* payments watch */
  pr(rv, 806, { goal: 'payments', t: 'Payments: retry declined cards once', proj: 'billing-api', st: 'merged', checks: 'Merged at 10:20', by: 'kai-r', size: '2 files · +31 −4' });
  pr(rv, 810, { goal: 'payments', t: 'Payments: webhook secret from the vault', proj: 'billing-api', st: 'open', checks: '24 of 24 checks pass', by: 'ren-t', size: '3 files · +18 −9' });
  task(rv, 'pw806', { goal: 'payments', t: 'Look at #806', st: 'done', at: '10:05', proj: 'billing-api', pr: 806, summary: 'A declined card now retries once after 2 s. No problems spotted. Reported only.', log: ['read src/payments/charge.ts', 'no findings'], files: [{ f: 'src/payments/charge.ts', s: '+31 −4', h: [['+', '  if (res.code === "card_declined" && !retried) return later(2000, () => charge(card, amount, true))']] }] });
  task(rv, 'pw810', { goal: 'payments', t: 'Look at #810', st: 'done', at: '11:15', proj: 'billing-api', pr: 810, summary: 'Reads the webhook secret from the vault instead of an env var. Looks right. Reported only.', log: ['read src/payments/webhook.ts, config/vault.ts', 'no findings'], files: [{ f: 'src/payments/webhook.ts', s: '+12 −6', h: [['-', '  const secret = process.env.WEBHOOK_SECRET'], ['+', "  const secret = await vault.read('payments/webhook-secret')"]] }] });
  rec(rv, 'payw', { goal: 'payments', t: 'Watch payments code', how: 'When a pull request touches src/payments/', report: 'Every change', posts: 'Reports only. Drafts nothing and posts nothing.', last: '11:15 · #810 · looks right', next: 'On the next change', runs: ['11:15 · #810 · looks right', '10:05 · #806 · looks right'] });
  say(pay, { who: 'day', text: 'Today' });
  say(pay, { who: 'task', at: '10:05', task: 'pw806', text: '#806: a declined card retries once after 2 s. Looks right.' });
  say(pay, { who: 'task', at: '11:15', task: 'pw810', text: '#810: the webhook secret comes from the vault now. Looks right.' });

  return [
    { id: 'rv815push', at: T0 + 5, mgr: 'rv', fn: () => rv815push(rv) },
    { id: 'rv817', at: T0 + 9, mgr: 'rv', fn: () => rv817ready(rv) },
  ];
}
function genSentReviews(m, n) {
  const titles = [['billing-api', 'Invoices: PDF footer'], ['admin-web', 'Users: search by email'], ['billing-api', 'Taxes: reverse charge'], ['admin-web', 'Roles: read-only admin'], ['billing-api', 'Refunds: partial amounts'], ['admin-web', 'Audit log: export'], ['billing-api', 'Plans: annual discount'], ['admin-web', 'Settings: keyboard shortcuts'], ['billing-api', 'Coupons: expiry dates'], ['admin-web', 'Dashboard: empty states'], ['billing-api', 'Dunning: third reminder'], ['admin-web', 'Users: deactivate'], ['billing-api', 'Invoices: credit balance'], ['admin-web', 'Tables: sticky header']];
  const who = ['mara-k', 'oli-b', 'jun-h', 'ines-v', 'ren-t', 'kai-r'];
  const lines = ['Round once, at the end.', 'Label this control.', 'Add a test for an empty list.', 'This query runs per row; batch it.', 'Return early instead of nesting.', 'Confirm before deleting.'];
  const days = pastDays(Math.ceil(n / 3) + 1, true);
  const hist = []; const taken = new Set([806, 809, 810, 811, 812, 815, 817]); const nums = []; let x = 808;
  while (nums.length < n) { if (!taken.has(x)) nums.push(x); x--; }
  for (let i = n - 1; i >= 0; i--) {
    const num = nums[i];
    const [proj, t] = titles[i % titles.length];
    const v = i % 5 === 0 ? 'changes' : i % 3 === 0 ? 'comment' : 'approve';
    const k = v === 'approve' ? i % 2 : 1 + (i % 3);
    const day = days[Math.floor(i / 3)]; const at = hm(16 * 60 + 30 - (i % 3) * 140 - ((i * 7) % 40));
    pr(m, num, { goal: 'waiting', t, proj, st: 'merged', checks: `Merged ${day === 'Yesterday' ? 'yesterday' : day}`, by: who[i % who.length], size: `${2 + (i % 5)} files · +${20 + ((i * 11) % 140)} −${2 + ((i * 3) % 30)}` });
    const sl = Array.from({ length: k }, (_, j) => [`src/${t.split(':')[0].toLowerCase().replace(/\s+/g, '-')}/${j ? 'view' : 'index'}.ts`, 12 + j * 17 + (i % 9), lines[(i + j) % lines.length]]);
    task(m, 'h' + num, { goal: 'waiting', t: `Review #${num}`, st: 'done', at, day, proj, pr: num, branch: `${who[i % who.length]}:${t.split(': ')[1].toLowerCase().replace(/[^a-z]+/g, '-')}`, summary: `Sent: ${VERB[v].toLowerCase()}${k ? `, ${k} ${k === 1 ? 'comment' : 'comments'}` : ''}.`, log: [`$ review #${num}`, `drafted ${k + (i % 2)} comments`, `you sent ${k}`], gh: [], findings: v === 'approve' ? [] : [['imp', lines[i % lines.length], '']],
      draft: draft({ suggest: v, summary: v === 'approve' ? 'Reads well. Tests pass.' : 'A few things to look at before this merges.', sent: { at, day, verdict: v, n: k }, sentList: sl }) });
    hist.unshift(v === 'changes' ? 'n' : 'p');
  }
  return hist;
}
function rv815push(m) {
  const t = m.tasks.d815; const d = t.draft; if (d.sent) return;
  const f = d.files[0]; f.h[3] = ['+', '      <td><input type="checkbox" aria-label={`Select ${u.name}`} checked={sel.has(u.id)} onChange={() => toggle(u.id)} /></td>'];
  const c = d.comments[0]; if (c.st === 'proposed' || c.st === 'accepted') { c.st = 'resolved'; c.resolvedBy = `Fixed by jun-h’s push at ${now()}. Dropped from the draft.`; }
  d.updated = `Updated at ${now()} after a new push: the checkbox is labeled now, so that suggestion is dropped.`;
  d.summary = 'Bulk actions read well. One suggestion: confirm before a bulk delete.';
  d.ran.push(`New push at ${now()}: 3a90b17 “Label row checkboxes”`, 'npm test -- users  ✓ 18 passed');
  t.summary = 'Drafted: one suggestion left after a new push. Suggests Comment.';
  t.log.push(`new push 3a90b17 at ${now()}`, 'checkbox labeled: dropped that suggestion');
  t.gh.push({ who: 'jun-h', at: now(), text: 'Pushed 3a90b17: label row checkboxes.' });
  m.handled.unshift('Refreshed the #815 draft after a new push and dropped the suggestion it fixed.');
  post(m, 'waiting', { who: 'task', task: 'd815', text: '#815 got a new push: the checkbox is labeled now. One suggestion left.' });
}
function rv817ready(m) {
  const t = m.tasks.d817; if (!t || t.st !== 'running') return;
  t.log.push('npm test -- webhooks  ✓ 12 passed', 'read 2 changed files');
  t.summary = 'Drafting: tests pass, reading the changes.';
  post(m, 'waiting', { who: 'task', task: 'd817', text: '#817: tests pass, reading the changes.' });
  later(2500, () => {
    const d = t.draft; d.drafting = false;
    d.summary = 'Jitter spreads the retries out, and tests pass. One suggestion: cap the delay, which grows past an hour by attempt 12.';
    d.ran.push('npm test -- webhooks  ✓ 12 passed');
    d.comments = [cmt({ f: 0, at: 3, sev: 'sug', text: 'Cap the delay. By attempt 12 it waits over an hour, and the receiver gives up after 30 minutes.', sugg: [['-', '  const base = 1000 * 2 ** attempt'], ['+', '  const base = Math.min(1000 * 2 ** attempt, 15 * 60_000)']], why: 'nextDelay(12) is 4,096 s at its middle. docs/webhooks.md says receivers drop events older than 30 minutes.', rule: 'retry caps' })];
    Object.assign(t, { st: 'waiting', at: now(), summary: 'Drafted: one suggestion. Suggests Approve.' }); t.log.push('drafted 1 comment');
    const r = m.recs.find; r.last = `${now()} · #817 · drafted, 1 comment`; r.runs[0] = `${now()} · #817 · drafted, 1 comment`;
    m.goals.waiting.state = 'Four drafts ready for you.';
    post(m, 'waiting', { who: 'task', task: 'd817', text: '#817 (webhook jitter): one suggestion, cap the delay. Suggests Approve.' });
    ask(m, 'waiting', { id: 'send817', kind: 'send', task: 'd817', pr: 817, q: '', h: 'send' });
    S.flags.rv817 = true;
  });
}

/* ---------- derived ---------- */
const live = (d) => d.comments.filter((c) => c.st !== 'resolved');
const drafted = (d) => live(d).filter((c) => !c.mine);
const toDecide = (d) => drafted(d).filter((c) => c.st === 'proposed');
const outgoing = (d) => live(d).filter((c) => c.st === 'accepted');
function sendQ(m, dc) {
  const t = m.tasks[dc.task]; const d = t.draft; const n = outgoing(d).length; const th = d.threads.filter((x) => x.resolve).length;
  const cs = n ? `${word(n, true)} ${n === 1 ? 'comment' : 'comments'}` : '';
  let q;
  if (d.verdict === 'changes') q = n ? `Send ${cs} and request changes?` : 'Request changes with only the summary?';
  else if (d.verdict === 'approve') q = n ? `Approve with ${cs}?` : th ? `Approve and resolve ${word(th, true)} ${th === 1 ? 'thread' : 'threads'}?` : `Approve #${dc.pr}?`;
  else q = n ? `Send ${cs}?` : 'Send the summary as a comment?';
  dc.q = q; return q;
}
function draftVerdict(t) {
  const d = t.draft;
  if (d.sent) { const [tone, short] = SENT_PILL[d.sent.verdict]; return { tone, short, long: `Sent: ${short.toLowerCase()}.` }; }
  if (d.drafting || t.st === 'running') return { tone: 'run', short: 'Drafting', long: 'Drafting.' };
  const k = toDecide(d).length;
  return { tone: 'draft', short: k ? `Draft · ${k} to decide` : 'Draft · ready', long: 'Draft ready.' };
}
const sendDecFor = (m, t) => Object.values(m.decs).find((x) => x.kind === 'send' && x.task === t.id && x.state === 'open');

/* ---------- the draft tab ---------- */
function lineNos(f) { let o = f.start[0], n = f.start[1]; return f.h.map(([s]) => { const r = [s === '+' ? '' : o, s === '-' ? '' : n]; if (s !== '+') o++; if (s !== '-') n++; return r; }); }
function draftTab(m, t) {
  const d = t.draft; const ro = !!d.sent || d.drafting;
  if (d.drafting) return `<div class="rvd"><div class="rv-verdict v-run">${I('refresh', 's14')}<span class="grow"><b>Drafting.</b><span class="soft"> Checked out ${esc(t.branch)}; the comments will appear under their lines.</span></span>${prChip(m.prs[t.pr])}</div><div class="log">${t.log.map(esc).join('\n')}</div></div>`;
  if (d.sent && !d.files.length) {
    const [tone, label] = SENT_PILL[d.sent.verdict];
    return `<div class="rvd"><div class="rv-verdict v-${tone === 'nit' ? 'nit' : tone}">${I(tone === 'ok' ? 'check-c' : 'send', 's14')}<span class="grow"><b>You sent: ${esc(label.toLowerCase())}.</b><span class="soft"> · ${esc(d.sent.day || 'Today')} ${esc(d.sent.at)}</span></span>${prChip(m.prs[t.pr])}</div><p class="lead">${esc(d.summary)}</p>${d.sentList.length ? `<p class="kick">Comments you sent</p>${d.sentList.map(([f, l, x]) => `<div class="rvc sent flat"><span class="rv-path mono soft small" title="${esc(f)}:${l}">${pathHtml(f, l)}</span><p>${esc(x)}</p></div>`).join('')}` : '<p class="rempty">No line comments: the summary said it all.</p>'}</div>`;
  }
  const dd = drafted(d); const acc = outgoing(d).filter((c) => !c.mine).length; const dis = dd.filter((c) => c.st === 'dismissed').length; const k = toDecide(d).length; const mine = live(d).filter((c) => c.mine).length;
  const v1 = !ro && d.prevSummary != null && S.rvV1[t.id + ':sum'];
  const sumMark = !ro && d.prevSummary != null ? revMark(t.id + ':sum', v1) : '';
  const sumBox = ro ? `<div class="rv-summary"><p class="kick">Summary · posted as the review’s body</p><p class="rv-sumtext">${esc(d.summary)}</p></div>`
    : `<div class="rv-summary${d.revising ? ' revising' : ''}"><p class="rv-sumhead"><label class="kick" for="rv-sum-${t.id}">Summary · posted as the review’s body</label>${sumMark}</p>${v1 ? `<p class="rv-sumtext rv-earlier">${esc(d.prevSummary)}</p>` : `<textarea id="rv-sum-${t.id}" data-bind="rv-sum" data-id="${t.id}" data-uc="rv-sum" rows="3">${esc(d.summary)}</textarea>`}<div class="rv-ran">${d.ran.map((x) => `<div>${esc(x)}</div>`).join('')}</div></div>`;
  const sentHead = d.sent ? `<div class="rv-verdict v-${SENT_PILL[d.sent.verdict][0]}">${I('send', 's14')}<span class="grow"><b>${d.sent.auto ? 'Sent automatically' : 'Sent under your name'}: ${esc(SENT_PILL[d.sent.verdict][1].toLowerCase())}, ${word(d.sent.n, true)} ${d.sent.n === 1 ? 'comment' : 'comments'}.</b><span class="soft"> · ${esc(d.sent.at)}</span></span>${prChip(m.prs[t.pr])}</div>` : '';
  const upd = d.updated && !d.sent ? `<p class="rv-upd">${I('refresh', 's12')}${esc(d.updated)}</p>` : '';
  const thN = d.threads.length, thR = d.threads.filter((x) => x.resolve).length;
  const bar = ro ? '' : `<div class="rv-bar" data-uc="rv-bar">${thN ? `<span><b>${thN}</b> earlier ${thN === 1 ? 'thread' : 'threads'} · ${thR} to resolve</span>` : ''}${dd.length ? `<span><b>${dd.length}</b> proposed · <b class="${k ? 'todo' : ''}">${k}</b> to decide · ${acc} accepted · ${dis} dismissed${mine ? ` · ${mine} yours` : ''}</span>` : thN ? '' : '<span>No comments drafted.</span>'}<span class="grow"></span>${k ? `<button class="btn btn-quiet btn-sm" data-act="rv-accept-rest" data-id="${t.id}" data-uc="rv-accept-rest">Accept the rest</button>` : ''}</div>`;
  const cnt = (fi) => live(d).filter((c) => c.f === fi && (!ro || c.st === 'accepted')).length + d.threads.filter((x) => x.f === fi).length;
  const flist = `<div class="rv-files">${d.files.map((f, fi) => `<button data-act="rv-jump" data-id="${t.id}" data-v="${fi}" data-uc="rv-file-${fi}"><span class="grow">${esc(f.f)}</span>${cnt(fi) ? `<span class="rv-n">${I('msg', 's12')}${cnt(fi)}</span>` : ''}<span class="soft">${f.isNew ? 'new · ' : ''}${esc(f.s)}</span></button>`).join('')}</div>`;
  const files = d.files.map((f, fi) => fileBlock(m, t, f, fi, ro)).join('');
  return `<div class="rvd">${sentHead}${upd}${sumBox}${bar}${flist}${files}</div>`;
}
function fileBlock(m, t, f, fi, ro) {
  const d = t.draft; const key = t.id + ':' + fi;
  const has = live(d).some((c) => c.f === fi && (!ro || c.st === 'accepted')) || d.threads.some((x) => x.f === fi) || (S.rvOwn && S.rvOwn.t === t.id && S.rvOwn.f === fi);
  const open = S.rvOpen[key] != null ? S.rvOpen[key] : has;
  const head = `<div class="fh"><span>${esc(f.f)}</span><span class="fhr"><span>${f.isNew ? 'new · ' : ''}${esc(f.s)}</span><button class="tbtn" data-act="rv-fold" data-id="${t.id}" data-v="${fi}" data-uc="rv-fold-${fi}">${open ? 'Fold' : `Show ${f.h.length} lines`}</button></span></div>`;
  if (!open) return `<div class="diff rvdiff folded" id="rvf-${t.id}-${fi}">${head}</div>`;
  const nos = lineNos(f);
  const body = f.h.map(([s, l], li) => {
    const cs = live(d).filter((c) => c.f === fi && c.at === li && (!ro || c.st === 'accepted'));
    const ths = d.threads.filter((x) => x.f === fi && x.at === li);
    const own = !ro && S.rvOwn && S.rvOwn.t === t.id && S.rvOwn.f === fi && S.rvOwn.at === li;
    const gut = ro ? `<span class="lnum ro"><span>${nos[li][0]}</span><span>${nos[li][1]}</span></span>` : `<button class="lnum" data-act="rv-line" data-id="${t.id}" data-v="${fi}:${li}" data-uc="rv-ln-${fi}-${li}" title="Add a comment on this line" aria-label="Comment on line ${nos[li][1] || nos[li][0]}"><span>${nos[li][0]}</span><span>${nos[li][1]}</span></button>`;
    return `<div class="ln ${s === '+' ? 'a' : s === '-' ? 'd' : ''}">${gut}<span class="s">${s === ' ' ? '' : s}</span><span class="code">${esc(l)}</span></div>${ths.map((x) => threadCard(t, x, ro)).join('')}${cs.map((c) => commentCard(t, c, ro)).join('')}${own ? ownEditor(t) : ''}`;
  }).join('');
  return `<div class="diff rvdiff" id="rvf-${t.id}-${fi}">${head}${body}</div>`;
}
function suggBlock(c) { return c.sugg ? `<div class="rv-sugg"><p class="kick">Suggested change</p>${c.sugg.map(([s, l]) => `<div class="ln ${s === '+' ? 'a' : 'd'}"><span class="s">${s}</span>${esc(l)}</div>`).join('')}</div>` : ''; }
function commentCard(t, c, ro) {
  const id = `rvc-${c.id}`; const sev = c.mine ? 'mine' : c.sev;
  const tag = `<span class="sev ${sev}">${SEV[sev]}</span>${c.isNew ? '<span class="newtag">New</span>' : ''}`;
  if (c.st === 'dismissed') {
    const ruled = c.ruled ? `<span class="soft">Rule added: “Don’t suggest ${esc(c.rule)}.”</span>` : `<button class="tbtn" data-act="rv-teach" data-id="${t.id}" data-v="${c.id}" data-uc="rv-teach-${c.id}">Don’t suggest this again</button>`;
    return `<div class="rvc dismissed" id="${id}" data-uc="rvc-${c.id}"><span class="grow"><span class="soft">Dismissed · </span>${esc(cut(c.text, 70))}</span><button class="tbtn" data-act="rv-undo" data-id="${t.id}" data-v="${c.id}" data-uc="rv-undo-${c.id}">Undo</button>${c.rule ? ruled : ''}</div>`;
  }
  if (S.rvEdit && S.rvEdit.c === c.id) return `<div class="rvc editing" id="${id}"><p class="rvc-h">${tag}<span class="soft">Editing what will be posted</span></p><textarea id="rv-edit-input" data-bind="rv-edit" rows="3" data-uc="rv-edit-input">${esc(S.rvEdit.text)}</textarea><div class="acts"><button class="btn btn-primary btn-sm" data-act="rv-edit-save" data-id="${t.id}" data-v="${c.id}" data-uc="rv-edit-save">Save and accept</button><button class="tbtn" data-act="rv-edit-cancel" data-uc="rv-edit-cancel">Cancel</button></div></div>`;
  const why = S.rvWhy[c.id] ? `<div class="rv-why"><p class="kick">Why</p><p>${esc(c.why)}</p></div>` : '';
  const state = c.st === 'accepted' ? `<span class="rvst ok">${I('check', 's12')}${c.mine ? 'Yours' : c.edited ? 'Edited · accepted' : 'Accepted'}</span>` : '';
  const acts = ro ? '' : c.st === 'proposed'
    ? `<div class="acts"><button class="btn btn-quiet btn-sm" data-act="rv-accept" data-id="${t.id}" data-v="${c.id}" data-uc="rv-accept-${c.id}">${I('check', 's12')}Accept</button><button class="tbtn" data-act="rv-edit" data-id="${t.id}" data-v="${c.id}" data-uc="rv-edit-${c.id}">Edit</button><button class="tbtn" data-act="rv-dismiss" data-id="${t.id}" data-v="${c.id}" data-uc="rv-dismiss-${c.id}">Dismiss</button>${c.why ? `<span class="grow"></span><button class="tbtn" data-act="rv-why" data-v="${c.id}" data-uc="rv-why-${c.id}">${S.rvWhy[c.id] ? 'Hide why' : 'Why?'}</button>` : ''}</div>`
    : `<div class="acts"><button class="tbtn" data-act="rv-edit" data-id="${t.id}" data-v="${c.id}" data-uc="rv-edit-${c.id}">Edit</button><button class="tbtn" data-act="${c.mine ? 'rv-remove' : 'rv-undo'}" data-id="${t.id}" data-v="${c.id}" data-uc="rv-undo-${c.id}">${c.mine ? 'Remove' : 'Undo'}</button>${c.why ? `<span class="grow"></span><button class="tbtn" data-act="rv-why" data-v="${c.id}" data-uc="rv-why-${c.id}">${S.rvWhy[c.id] ? 'Hide why' : 'Why?'}</button>` : ''}</div>`;
  return `<div class="rvc ${c.st} ${ro ? 'sent' : ''}" id="${id}" data-uc="rvc-${c.id}"><p class="rvc-h">${tag}${state}${ro ? '<span class="soft">Posted</span>' : ''}</p><p class="rvc-t">${esc(c.text)}</p>${suggBlock(c)}${why}${acts}</div>`;
}
function threadCard(t, x, ro) {
  const res = ro ? `<span class="rvst ok">${x.resolve ? 'Resolved' : 'Left open'}</span>` : `<label class="rv-res"><input type="checkbox" ${x.resolve ? 'checked' : ''} data-act="rv-resolve" data-id="${t.id}" data-v="${x.id}" data-uc="rv-res-${x.id}">Resolve thread</label>`;
  return `<div class="rvc thread" id="rvt-${x.id}"><p class="rvc-h"><span class="sev mine">You · ${esc(x.at0)}</span><span class="rvst ${x.st === 'Addressed' ? 'ok' : ''}">${esc(x.st)}</span><span class="grow"></span>${res}</p><p class="rvc-t">${esc(x.text)}</p><p class="rv-reply"><b>${esc(x.reply[0])}</b> ${esc(x.reply[1])}</p></div>`;
}
function ownEditor(t) { return `<div class="rvc editing own"><p class="rvc-h"><span class="sev mine">Yours</span><span class="soft">A comment of your own on this line</span></p><textarea id="rv-own-input" data-bind="rv-own" rows="2" placeholder="Write a short comment" data-uc="rv-own-input">${esc(S.rvOwn.text || '')}</textarea><div class="acts"><button class="btn btn-primary btn-sm" data-act="rv-own-save" data-id="${t.id}" data-uc="rv-own-save">Add comment</button><button class="tbtn" data-act="rv-own-cancel" data-uc="rv-own-cancel">Cancel</button></div></div>`; }
function githubTab(m, t) {
  const p = m.prs[t.pr]; const d = t.draft;
  const conv = (t.gh || []).filter((c) => !c.after).map(ghRow).join('') || '<p class="rempty">No conversation yet.</p>';
  const mine = d.sent ? `<div class="ghc mine"><span class="ghc-who">you</span><span class="soft"> · ${esc(d.sent.at)} · </span>${(() => { const [tone, l] = SENT_PILL[d.sent.verdict]; return `<span class="vd v-${tone}">${l}</span>`; })()}<p>${esc(d.summary)}</p>${(d.files.length ? outgoing(d).map((c) => [d.files[c.f].f, lineNos(d.files[c.f])[c.at][1] || lineNos(d.files[c.f])[c.at][0], c.text]) : d.sentList).map(([f, l, x]) => `<div class="ghl"><span class="mono soft small">${esc(f)}:${l}</span><span>${esc(x)}</span></div>`).join('')}${d.threads.filter((x) => x.resolve).length ? `<p class="soft small">Resolved ${d.threads.filter((x) => x.resolve).length} threads.</p>` : ''}</div>` : '<p class="rempty">Your review is not posted. It goes out only when you send it.</p>';
  const after = (t.gh || []).filter((c) => c.after).map(ghRow).join('');
  return `<p class="soft small">${p ? `${prChip(p)} ${esc(p.t)} · by ${esc(p.by)} · ${esc(p.checks)}` : ''}</p><p class="kick">The pull request’s conversation</p>${conv}<p class="kick">Your review</p>${mine}${after}`;
}
const ghRow = (c) => `<div class="ghc"><span class="ghc-who">${esc(c.who)}</span><span class="soft"> · ${esc(c.at)}</span><p>${esc(c.text)}</p></div>`;

/* file:line truncated in the middle: the directories give way, the file name and line stay (the cockpit's ReviewDraftLocation). */
function pathHtml(f, l) { const i = f.lastIndexOf('/'); return `${i > 0 ? `<span class="rv-dir">${esc(f.slice(0, i + 1))}</span>` : ''}<span class="rv-base">${esc(f.slice(i + 1))}:${l}</span>`; }

/* ---------- the reply box for a draft ---------- */
function sendBox(m, dc, where, pos, total) {
  const t = m.tasks[dc.task]; const d = t.draft; const p = m.prs[dc.pr];
  const q = sendQ(m, dc); const k = toDecide(d).length;
  const label = `Ready to send${total > 1 ? ` · ${pos} of ${total}` : ''}`;
  const input = `<div class="compose in"><input id="resp-input" placeholder="Or ask the draft to check something…" data-enter="resp-send" data-id="${dc.id}" data-uc="resp-input" autocomplete="off"><button class="iconbtn" data-act="resp-send" data-id="${dc.id}" aria-label="Send" data-uc="resp-send">${I('send', 's14')}</button></div>`;
  const cls = dc.anim ? 'resp enter' : 'resp'; dc.anim = false;
  const rs = revStatus(d);
  if (where === 'tab') {
    const armed = S.armed === dc.id;
    const note = k ? `<span class="rw">${word(k)} undecided, not sent</span>` : '';
    // A segmented review state, never a native select (design rules); the primary comes first, nothing squeezes.
    const seg = `<span class="seg rv-state" role="radiogroup" aria-label="Review state" data-uc="rv-verdict">${['comment', 'approve', 'changes'].map((v) => `<button role="radio" aria-checked="${d.verdict === v}" aria-pressed="${d.verdict === v}" data-act="rv-verdict-set" data-id="${t.id}" data-v="${v}" data-uc="rv-verdict-${v}" title="${v === d.suggest ? 'Suggested' : ''}">${VERB[v]}${v === d.suggest ? '<i class="rv-sugdot" aria-label="suggested"></i>' : ''}</button>`).join('')}</span>`;
    return `<div class="${cls} compact rvsend" data-dec="${dc.id}"><p class="rrow"><span class="rk">${label}</span><span class="rq" title="${esc(q)}">${esc(q)}</span>${note}</p>${rs}<div class="rrow2"><div class="acts"><button class="btn btn-primary btn-sm ${armed ? 'armed' : ''}" data-act="rv-send" data-id="${dc.id}" data-uc="resp-yes">${armed ? 'Press again to post it under your name' : 'Send review'}</button>${seg}</div>${input}</div></div>`;
  }
  const armed = S.armed === dc.id + ':all';
  const n = outgoing(d).length + k;
  const allLabel = armed ? 'Press again to post it under your name' : k ? `Accept all and send` : 'Send as drafted';
  return `<div class="${cls}" data-dec="${dc.id}"><p class="rk">${label}</p>${rs}<p class="rsub">${prChip(p)}<span class="rpt">${esc(p.t)}</span><span class="soft">· ${esc(p.by)} · ${esc(p.proj)}</span></p><p class="rq">${esc(chatQ(m, dc))}</p><p class="rw">${esc(d.summary)}</p><div class="acts"><button class="btn btn-primary btn-sm" data-act="tab" data-v="${t.id}" data-uc="resp-open">Open the draft</button><button class="btn btn-quiet btn-sm ${armed ? 'armed' : ''}" data-act="rv-send-all" data-id="${dc.id}" data-uc="resp-all">${allLabel}</button></div>${input}</div>`;
}

/* The revision's one calm line, in the reply box that stays in sight (item-69c7b5). */
function revStatus(d) {
  if (d.revising) return `<p class="rv-revstat" role="status" data-uc="rv-revstat"><span class="spin" aria-hidden="true"></span><b>Revising…</b><span class="soft">you can still send meanwhile.</span></p>`;
  if (d.revised) return `<p class="rv-revstat done" role="status" data-uc="rv-revstat">${I('check', 's12')}<b>Revised</b><span class="soft">${d.revised.n ? `· ${d.revised.n} drafts updated` : '· nothing to change'}</span></p>`;
  return '';
}
/* A revised draft's chip and its own v1 · v2. */
function revMark(key, v1) {
  return `<span class="revtag">Revised</span><span class="vtog" role="group" aria-label="Draft version">${['v1', 'v2'].map((v, i) => `<button aria-pressed="${i === 0 ? !!v1 : !v1}" data-act="rv-ver" data-v="${key}:${i}" data-uc="rv-ver-${key}-${v}">${v}</button>`).join('<span aria-hidden="true">·</span>')}</span>`;
}

/* In the chat the question is about sending the draft as it stands, every undecided comment included. */
function chatQ(m, dc) {
  const d = m.tasks[dc.task].draft; const k = toDecide(d).length; if (!k) return sendQ(m, dc);
  const n = outgoing(d).length + k; const cs = `${word(n, true)} ${n === 1 ? 'comment' : 'comments'}`;
  return d.verdict === 'changes' ? `Send ${cs} and request changes?` : d.verdict === 'approve' ? `Approve with ${cs}?` : `Send ${cs}?`;
}

/* ---------- actions ---------- */
function findC(m, tid, cid) { const t = m.tasks[tid]; return t && t.draft.comments.find((c) => c.id === cid); }
function sendDraft(m, dc) {
  if (!dc || dc.state !== 'open') return;
  const t = m.tasks[dc.task]; const d = t.draft;
  const out = outgoing(d); const q = sendQ(m, dc);
  dc.state = 'done'; dc.answer = VERB[d.verdict]; dc.how = 'you'; S.armed = null;
  post(m, dc.goal, { who: 'you', text: `Send it: ${lc(q.replace(/\?$/, ''))}.` });
  bumpQ(m, dc.goal); W.flags['done-' + dc.id] = true;
  d.sent = { at: now(), verdict: d.verdict, n: out.length };
  const r = m.recs.find;
  if (r && r.kept) drafted(d).forEach((c) => { if (c.st === 'dismissed') r.kept.dismissed++; else if (c.edited) r.kept.edited++; else if (c.st === 'accepted') r.kept.asIs++; });
  Object.assign(t, { st: 'done', at: now(), summary: `Sent: ${VERB[d.verdict].toLowerCase()}, ${out.length} ${out.length === 1 ? 'comment' : 'comments'}.` });
  t.log.push(`posted the review under your name: ${VERB[d.verdict].toLowerCase()}, ${out.length} comments`);
  const g = m.goals[dc.goal]; const left = Object.values(m.decs).filter((x) => x.kind === 'send' && x.state === 'open').length;
  g.state = left ? `${word(left)} ${left === 1 ? 'draft' : 'drafts'} ready for you.` : 'Nothing waiting on you.'; g.next = left ? 'Your sends' : 'On the next request';
  later(700, () => post(m, dc.goal, { who: 'task', task: t.id, text: `Posted on #${dc.pr} under your name: ${SENT_PILL[d.verdict][1].toLowerCase()}, ${out.length} ${out.length === 1 ? 'comment' : 'comments'}.` }));
  S.flags.rvSent = t.id;
  if (t.id === 'd812') after812(m, t);
}
function after812(m, t) {
  const p = m.prs[812];
  later(6000, () => { t.gh.push({ who: 'mara-k', at: now(), after: true, text: 'Thanks. Fixed the off-by-one and the rounding; added the 31st test. On two changes in one month: good catch, both lines show now.' }); p.checks = '24 of 24 checks pass'; post(m, 'waiting', { who: 'quiet', text: `mara-k replied on #812 and pushed two commits at ${now()}.` }); });
  later(12000, () => {
    if (m.tasks.rr812) return;
    const prev = t.draft; const out = outgoing(prev);
    const nt = task(m, 'rr812', { goal: 'waiting', t: 'Re-review #812', st: 'waiting', at: now(), proj: 'billing-api', pr: 812, branch: 'mara-k:invoices-prorate', summary: 'Re-review drafted: your comments are handled. Suggests Approve.', log: ['git fetch && git checkout mara-k:invoices-prorate', 'npm test -- invoices  ✓ 25 passed', `matched your ${out.length} comments`],
      gh: t.gh.map((c) => Object.assign({}, c, { after: false })).concat([{ who: 'you', at: prev.sent.at, text: `Your review: ${SENT_PILL[prev.sent.verdict][1].toLowerCase()}, ${out.length} comments.` }, { who: 'mara-k', at: now(), text: 'Asked you to review again.' }]),
      draft: draft({ suggest: 'approve', summary: `Every comment is handled and the invoices tests pass now (25 of 25). Ready to approve.`, ran: ['Checked out mara-k:invoices-prorate at e07a5c1', 'npm test -- invoices  ✓ 25 passed'],
        files: [{ f: 'src/invoices/prorate.ts', s: '+3 −4', start: [42, 42], h: [['-', '  const used = differenceInDays(change.at, startOfMonth(change.at)) + 1'], ['+', '  const used = differenceInDays(change.at, startOfMonth(change.at))'], [' ', '  const remaining = days - used'], ['-', '  const perSeat = Math.round((plan.priceCents * remaining) / days)'], ['-', '  return perSeat * seats'], ['+', '  return Math.round((plan.priceCents * remaining * seats) / days)']] }],
        threads: out.map((c, i) => ({ id: 'rt' + i, f: 0, at: Math.min(5, i * 2), at0: prev.sent.at, text: c.text, reply: ['mara-k', c.sev === 'q' ? 'Both lines show now.' : 'Fixed.'], st: 'Addressed', resolve: true })) }) });
    post(m, 'waiting', { who: 'task', task: nt.id, text: `mara-k asked again: #812 re-review drafted. All ${out.length} comments are handled. Suggests Approve.` });
    ask(m, 'waiting', { id: 'send812b', kind: 'send', task: 'rr812', pr: 812, q: '', h: 'send' });
    m.goals.waiting.state = 'A re-review of #812 is ready.'; m.goals.waiting.next = 'Your send';
  });
}
function askDraft(m, dc, text) {
  const t = m.tasks[dc.task]; const d = t.draft;
  post(m, dc.goal, { who: 'you', text, to: t.t, toTask: t.id });
  t.log.push('you asked: ' + cut(text, 50));
  d.revising = true; d.revised = null;
  later(1600, () => {
    d.revising = false;
    const mi = d.files.findIndex((f) => /migrations?\//.test(f.f));
    if (/migrat|schema|sql/i.test(text) && mi >= 0 && !d.comments.some((c) => c.isNew)) {
      const c = cmt({ f: mi, at: 1, sev: 'imp', isNew: true, text: 'Adding seats as NOT NULL without a default fails on a table that already has rows. Add a default, or backfill first.', sugg: [['-', 'ALTER TABLE invoice_lines ADD COLUMN seats integer NOT NULL;'], ['+', 'ALTER TABLE invoice_lines ADD COLUMN seats integer NOT NULL DEFAULT 1;']], why: 'Ran the migration on a copy of the test database with 1,204 invoice lines: “column seats contains null values”. With DEFAULT 1 it runs in 0.3 s.', rule: 'migration checks' });
      // No jump: the revision lands where the user is; the sticky status and the chips say what changed (item-cefad9).
      d.comments.push(c); S.rvOpen[t.id + ':' + mi] = true;
      d.prevSummary = d.summary; d.summary += ' The migration also fails on existing rows.';
      d.revised = { n: 2, at: now() };
      t.log.push('ran 0087_invoice_seats.sql on a copy of the test db: fails on existing rows', 'drafted 1 new comment');
      post(m, dc.goal, { who: 'task', task: t.id, text: 'Checked the migration: it fails on existing rows. Added one comment, marked New.' });
      S.flags.rvAsked = true;
    } else {
      d.revised = { n: 0, at: now() };
      post(m, dc.goal, { who: 'task', task: t.id, text: `Checked “${cut(text, 50)}”: nothing to add to the draft.` });
      S.flags.rvAsked = true;
    }
  });
}
function rvAct(a, el, m) {
  const tid = el.dataset.id, v = el.dataset.v; const t = m.tasks[tid];
  switch (a) {
    case 'rv-verdict-set': { if (t && VERB[v]) { t.draft.verdict = v; S.armed = null; } return true; }
    case 'rv-accept': { const c = findC(m, tid, v); if (c) c.st = 'accepted'; S.flags.rvDecided = true; return true; }
    case 'rv-dismiss': { const c = findC(m, tid, v); if (c) c.st = 'dismissed'; S.flags.rvDecided = true; return true; }
    case 'rv-undo': { const c = findC(m, tid, v); if (c) { c.st = 'proposed'; c.edited = false; } return true; }
    case 'rv-remove': { if (t) t.draft.comments = t.draft.comments.filter((c) => c.id !== v); return true; }
    case 'rv-ver': { const i = v.lastIndexOf(':'); S.rvV1[v.slice(0, i)] = v.slice(i + 1) === '0'; return true; }
    case 'rv-why': S.rvWhy[v] = !S.rvWhy[v]; if (S.rvWhy[v]) S.flags.rvWhy = true; return true;
    case 'rv-edit': { const c = findC(m, tid, v); if (c) { S.rvEdit = { c: v, text: c.text }; setTimeout(() => { const i = $('#rv-edit-input'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }, 20); } return true; }
    case 'rv-edit-save': { const c = findC(m, tid, v); const txt = (S.rvEdit && S.rvEdit.text || '').trim(); if (c && txt) { if (txt !== c.text) c.edited = true; c.text = txt; c.st = 'accepted'; S.flags.rvEdited = true; } S.rvEdit = null; return true; }
    case 'rv-edit-cancel': S.rvEdit = null; return true;
    case 'rv-accept-rest': { if (t) toDecide(t.draft).forEach((c) => { c.st = 'accepted'; }); S.flags.rvDecided = true; return true; }
    case 'rv-teach': { const c = findC(m, tid, v); if (!c || c.ruled) return true; c.ruled = true; m.rules.splice(Math.max(0, m.rules.length - 1), 0, [`Don’t suggest ${c.rule}.`, true]); post(m, t.goal, { who: 'quiet', text: `Added a rule: “Don’t suggest ${c.rule}.” It is in settings.` }); S.flags.rvRule = true; return true; }
    case 'rv-fold': { const key = tid + ':' + v; const f = +v; const d = t.draft; const has = live(d).some((c) => c.f === f) || d.threads.some((x) => x.f === f); const cur = S.rvOpen[key] != null ? S.rvOpen[key] : has; S.rvOpen[key] = !cur; return true; }
    case 'rv-jump': S.rvOpen[tid + ':' + v] = true; S.rvJump = `rvf-${tid}-${v}`; return true;
    case 'rv-line': { const [f, at] = v.split(':').map(Number); S.rvOwn = { t: tid, f, at, text: '' }; S.rvOpen[tid + ':' + f] = true; setTimeout(() => { const i = $('#rv-own-input'); if (i) i.focus(); }, 20); return true; }
    case 'rv-own-save': { const txt = (S.rvOwn && S.rvOwn.text || '').trim(); if (!txt || !t) return true; t.draft.comments.push(cmt({ f: S.rvOwn.f, at: S.rvOwn.at, sev: 'mine', mine: true, st: 'accepted', text: txt })); S.rvOwn = null; S.flags.rvOwn = true; return true; }
    case 'rv-own-cancel': S.rvOwn = null; return true;
    case 'rv-resolve': { const x = t && t.draft.threads.find((y) => y.id === v); if (x) x.resolve = !x.resolve; return true; }
    case 'rv-send': { const dc = m.decs[tid]; if (!dc || dc.state !== 'open') return true; if (S.armed !== dc.id) { armFor(dc.id); return true; } sendDraft(m, dc); return true; }
    case 'rv-send-all': { const dc = m.decs[tid]; if (!dc || dc.state !== 'open') return true; const k = dc.id + ':all'; if (S.armed !== k) { armFor(k); return true; } toDecide(m.tasks[dc.task].draft).forEach((c) => { c.st = 'accepted'; }); sendDraft(m, dc); return true; }
    default: return false;
  }
}
function armFor(key) { S.armed = key; clearTimeout(armTimer); armTimer = setTimeout(() => { if (S.armed === key) { S.armed = null; render(); } }, 6000); }
function keptBlock(k) {
  const tot = k.asIs + k.edited + k.dismissed; const pc = (x) => Math.round((x / tot) * 100);
  return `<div class="kept" data-uc="rv-kept"><p class="kick">What you kept of its drafts · ${tot} comments since October</p><div class="keptbar" aria-hidden="true"><i class="k1" style="width:${pc(k.asIs)}%"></i><i class="k2" style="width:${pc(k.edited)}%"></i><i class="k3" style="width:${pc(k.dismissed)}%"></i></div><dl class="facts"><dt><i class="sw k1"></i>As drafted</dt><dd>${k.asIs} · ${pc(k.asIs)}%</dd><dt><i class="sw k2"></i>Edited</dt><dd>${k.edited} · ${pc(k.edited)}%</dd><dt><i class="sw k3"></i>Dismissed</dt><dd>${k.dismissed} · ${pc(k.dismissed)}%</dd></dl></div>`;
}

/* Round 3: a project set to "Send automatically" posts its drafts as they are, with no question. */
function autoReview(m, proj) {
  if (m.sendMode[proj] !== 'auto' || m.tasks.d819 || proj !== 'admin-web') return;
  pr(m, 819, { goal: 'waiting', t: 'Roles: filter the audit log', proj: 'admin-web', st: 'open', checks: '9 of 9 checks pass', by: 'jun-h', size: '2 files · +41 −5' });
  const c = cmt({ f: 0, at: 2, sev: 'sug', st: 'accepted', text: 'Give the filter a visible label, not only a placeholder.', sugg: [['-', '  <input placeholder="Filter by role" value={q} onChange={setQ} />'], ['+', '  <label>Role <input value={q} onChange={setQ} /></label>']], why: 'From your memory: tables need keyboard access and labels.' });
  task(m, 'd819', { goal: 'waiting', t: 'Review #819', st: 'done', at: now(), proj: 'admin-web', pr: 819, branch: 'jun-h:audit-filter', summary: 'Sent automatically: approved, one comment.', log: ['git fetch && git checkout jun-h:audit-filter', 'npm test -- audit  ✓ 9 passed', 'drafted 1 comment', 'admin-web sends automatically: posted'],
    gh: [{ who: 'jun-h', at: now(), text: 'A role filter for the audit log.' }],
    draft: draft({ suggest: 'approve', summary: 'Reads well and tests pass. One suggestion about the filter’s label.', ran: ['npm test -- audit  ✓ 9 passed'], sent: { at: now(), verdict: 'approve', n: 1, auto: true },
      files: [{ f: 'src/audit/AuditFilter.tsx', s: '+41 −5', start: [10, 10], h: [[' ', 'export function AuditFilter({ q, setQ }: Props) {'], [' ', '  return <div className="filters">'], ['+', '  <input placeholder="Filter by role" value={q} onChange={setQ} />'], [' ', '  </div>']] }], comments: [c] }) });
  post(m, 'waiting', { who: 'task', task: 'd819', text: '#819 (audit filter, admin-web): reviewed and sent automatically. Approved, one comment.' });
  const r = m.recs.find; if (r) { r.last = `${now()} · #819 · sent automatically`; r.runs.unshift(r.last); }
}
