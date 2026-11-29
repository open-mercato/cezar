// Walks every scenario of the prototype in headless Chrome, then a free exploration pass and the index.
// usage: node smoke.mjs <base-url-of-dir> <shots-dir> [only-ids,comma,separated]
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launch, sleep, P } from './cdp.mjs';

const base = process.argv[2];
const shots = process.argv[3];
const only = process.argv[4] ? process.argv[4].split(',') : null;
mkdirSync(shots, { recursive: true });
// PHONE=1 runs the same flows on the phone page at a phone's viewport; C() taps back or Tasks first, as a person would.
const PHONE = process.env.PHONE === '1';
const PAGE = `${base}/manager-goals-${PHONE ? 'phone' : 'desktop'}.html`;
let reload = 0;
const results = [];

async function step(h, label, expr, ms = 4000) { if (!(await h.waitFor(expr, ms))) throw new Error(`step failed: ${label}`); }
const C = (uc) => (PHONE ? `(window.__proto.reveal(${JSON.stringify(uc)}) === 'done' || ${P.click(uc)})` : P.click(uc));
const GOAL = (gid) => (PHONE ? 'row-' : 'nav-goal-') + gid;
const PILL = (txt) => `[...document.querySelectorAll('${PHONE ? '#proto .vd' : '.rail .vd, .tabs .tstat'}')].some((e) => e.textContent === ${JSON.stringify(txt)})`;
const W = (expr) => `(() => { const W = window.__proto.W, S = window.__proto.S; return !!(${expr}); })()`;
const rq = (txt) => `(() => { const e = document.querySelector('#proto .resp .rq'); return !!e && e.textContent.includes(${JSON.stringify(txt)}); })()`;
async function shotIt(h, name) { await sleep(350); await h.shot(join(shots, `${name}.png`)); }

const FLOWS = {
  async merge(h) { await step(h, 'question in the reply box', P.resp('merge2318')); await step(h, 'names its PR with a chip', `!!document.querySelector('.resp .rsub .chip-ref') && document.querySelector('.resp .rsub').textContent.includes('#2318')`); await shotIt(h, 'merge-reply-box'); await step(h, 'arm', C('resp-yes')); await step(h, 'armed', `document.querySelector('[data-uc="resp-yes"]').textContent.includes('Press again')`); await step(h, 'confirm', C('resp-yes')); await step(h, 'goal done', P.done('merge'), 12000); },
  async reject(h) { await step(h, 'note', P.type('resp-input', 'Split the legacy removal out first.')); await step(h, 'comes back reviewed', P.resp('merge2318b'), 14000); },
  async onebyone(h) { await step(h, '1 of 2', `document.querySelector('.resp .rk').textContent.includes('1 of 2')`); await shotIt(h, 'onebyone-1'); await step(h, 'first answer', C('resp-opt-0')); await step(h, '2 of 2', `!!document.querySelector('.resp[data-dec="pushq2"]') && document.querySelector('.resp .rk').textContent.includes('2 of 2')`); await step(h, 'second answer', C('resp-opt-0')); await step(h, 'done', P.done('onebyone')); await step(h, 'iOS task starts', W('W.mgrs.ma.tasks.pushios'), 3000); },
  async delegate(h) { await step(h, 'delegate', C('resp-delegate')); await step(h, 'done', P.done('delegate')); },
  async enable(h) { await step(h, 'arm', C('resp-yes')); await step(h, 'confirm', C('resp-yes')); await step(h, 'done', P.done('enable')); await step(h, 'automation on', W('W.mgrs.dl.recs.deps.on')); },
  async design(h) { await step(h, 'open the design', C('resp-ev-0')); await step(h, 'file with the question below', `!!document.querySelector('.tv .doc') && !!document.querySelector('.resp[data-dec="offline"]')`); await shotIt(h, 'design-file'); await step(h, 'accept', C('resp-yes')); await step(h, 'done', P.done('design')); await step(h, 'planned', W('W.mgrs.dl.goals.offline.done'), 12000); },
  async retry(h) { await step(h, 'retry', C('resp-yes')); await step(h, 'done', P.done('retry'), 11000); },
  async signin(h) { await step(h, 'sign in', C('resp-yes')); await step(h, 'done', P.done('signin'), 4000); },
  async handoff(h) { await step(h, 'hand over', C('resp-yes')); await step(h, 'open Delivery', C('nav-mgr-dl')); await step(h, 'done', P.done('handoff')); await step(h, 'new goal', W(`Object.values(W.mgrs.dl.goals).some((g) => g.title === 'Fix the login email bug')`)); await step(h, 'its merge arrives', W(`Object.values(W.mgrs.dl.decs).some((d) => d.h === 'mergeGeneric' && d.state === 'open')`), 12000); },
  async taskview(h) { await step(h, 'rail task', C('rail-task-fx2318')); await step(h, 'diff shown', `!!document.querySelector('.tv .diff')`); await step(h, 'done', P.done('taskview')); await shotIt(h, 'taskview'); await step(h, 'activity', C('sub-activity')); await step(h, 'log', `!!document.querySelector('.tv .log')`); await step(h, 'back arrow', C('tab-close')); if (PHONE) await step(h, 'Chat', C('tab-chat')); await step(h, 'back to chat', `!!document.querySelector('.conv')`); if (!PHONE) { await step(h, 'click the task again closes it', `(${C('rail-task-fx2318')}) && window.__proto.S.tab === 'fx2318'`); await step(h, 'again', `(${C('rail-task-fx2318')}) && window.__proto.S.tab === 'chat'`); } await step(h, 'Enter on a task card opens it', `(() => { const c = document.querySelector('#proto [data-uc="mt-fx2318"]'); if (!c) return false; c.focus(); c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return window.__proto.S.tab === 'fx2318'; })()`); await step(h, 'a chip in a card opens GitHub, not the task', `(() => { document.querySelector('#proto [data-uc="tab-close"]').click(); const chip = document.querySelector('#proto .mt .chip-ref'); chip.click(); return window.__proto.S.tab === 'chat' && !!document.querySelector('.toast.info'); })()`); },
  async single(h) { await step(h, 'the task', C('rail-task-pushandroid')); await step(h, 'diff', `!!document.querySelector('.tv .diff')`); await step(h, 'done', P.done('single')); await shotIt(h, 'single'); },
  async evidence(h) { await step(h, 'see the changes', C('resp-ev-0')); await step(h, 'diff and question together', `!!document.querySelector('.tv .diff') && !!document.querySelector('.resp[data-dec="merge2318"]')`); await shotIt(h, 'evidence'); await step(h, 'back to chat', C('tab-close')); await step(h, 'done', P.done('evidence')); },
  async recurring(h) { await step(h, 'goal', C(GOAL('green'))); await step(h, 'recurring job', C('rail-rec-smoke')); await step(h, 'done', P.done('recurring')); },
  async limit(h) { await step(h, 'no loud chip', `!document.querySelector('.chip.warn')`); await step(h, 'quiet (i)', C('acct-info')); await step(h, 'popover', `!!document.querySelector('.popcard')`); await shotIt(h, 'limit-info'); await step(h, 'switch back', C('switch-back')); await step(h, 'done', P.done('limit')); await step(h, '(i) gone', `!document.querySelector('[data-uc="acct-info"]')`); },
  async ghmerge(h) { await step(h, 'merge on GitHub', C('resp-gh')); await step(h, 'closes by itself', P.done('ghmerge'), 5000); await step(h, 'reply box free', `!document.querySelector('.resp')`); await step(h, 'goal follows up', W(`W.mgrs.dl.goals.checkout.chat.some((c) => c.who === 'mgr' && /merged on GitHub/.test(c.text))`), 3000); await shotIt(h, 'ghmerge'); },
  async notify(h) { if (PHONE) { await step(h, 'Docs site needs you', W('W.mgrs.dk.decs.notesq && W.mgrs.dk.decs.notesq.state === "open"'), 5000); await h.ev(`window.__proto.reveal('nav-mgr-dk')`); } await step(h, 'Docs site turns bold', `!!document.querySelector('#proto .mrow.is-need[data-id="dk"]')`, 5000); await step(h, 'nothing pops up', `!document.querySelector('#proto .toast')`); await shotIt(h, 'notify-quiet'); await step(h, 'open Docs site', C('nav-mgr-dk')); await step(h, 'open the goal', C(GOAL('notes215'))); await step(h, 'question waits in the reply box', P.resp('notesq')); await step(h, 'done', P.done('notify')); },
  async manytasks(h) {
    const rows = `document.querySelectorAll('.tv .at-row')`;
    if (PHONE) await step(h, 'Tasks', C('ptab-tasks'));
    await step(h, 'the list keeps to a few', `document.querySelectorAll('.rail [data-uc^="rail-task-"]').length <= 6 && /\\d+ earlier/.test((${P.vis('rail-all')} || {}).textContent || '')`);
    await step(h, 'recurring shows its streak', `!!document.querySelector('.rail .streak i.s-f')`);
    await shotIt(h, 'manytasks-rail');
    await step(h, 'All tasks', C('rail-all'));
    await step(h, 'by day, 40 at a time', `${rows}.length === 40 && document.querySelectorAll('.tv .at-day').length >= 2 && !!${P.vis('at-more')}`);
    await shotIt(h, 'manytasks-all');
    await step(h, 'show more', C('at-more')); await step(h, '80 shown', `${rows}.length === 80`);
    await step(h, 'with findings', C('at-f-findings'));
    await step(h, 'only findings', `${rows}.length > 0 && [...document.querySelectorAll('.tv .at-row .vd')].every((v) => /v-(bad|nit)/.test(v.className))`);
    await step(h, 'search', P.fill('at-q', 'refunds'));
    await step(h, 'search narrows', `${rows}.length > 0 && [...${rows}].every((r) => /refunds/i.test(r.textContent)) && document.activeElement && document.activeElement.id === 'at-q'`);
    await shotIt(h, 'manytasks-filtered');
    await step(h, 'open one', `(() => { const e = document.querySelector('.tv .at-row'); if (!e) return false; e.click(); return true; })()`);
    await step(h, 'task with its day', `!!document.querySelector('.tv .tv-head') && /\\b(Yesterday|Mon|Tue|Wed|Thu|Fri|Today)\\b|\\d\\d:\\d\\d/.test(document.querySelector('.tv-st').textContent)`);
    await step(h, 'done', P.done('manytasks'));
    await step(h, 'close returns to the list', C('tab-close'));
    await step(h, 'back on All tasks, filter kept', `window.__proto.S.tab === 'all' && document.querySelector('#at-q').value === 'refunds'`);
    await step(h, 'job page', C('rail-rec-reviews'));
    await step(h, 'streak and count', `!!document.querySelector('.streakbox .streak') && /\\d{3} since/.test(document.querySelector('.streakbox').textContent)`);
    await shotIt(h, 'manytasks-job');
    await step(h, 'every run', C('dr-all'));
    await step(h, 'All tasks for that job', `window.__proto.S.tab === 'all' && document.querySelector('#at-q').value === 'Review #' && ${rows}.length === 40`);
    await step(h, 'reply returns to the chat', P.type('goal-input', 'How many reviews had findings this month?'));
    await step(h, 'on the chat', `window.__proto.S.tab === 'chat'`);
  },
  async pause(h) { await step(h, 'pause', C('pause-btn')); await step(h, 'for an hour', C('pause-hour')); await step(h, 'done', P.done('pause')); await h.ev(`document.querySelector('#next').click()`); await step(h, 'held', W(`(W.held.dl || []).length > 0 || !W.events.some((e) => e.mgr === 'dl')`)); await step(h, 'resume', C('resume')); await step(h, 'cleared', W('!(W.held.dl || []).length && !W.mgrs.dl.paused')); },
  async pausegoal(h) { await step(h, 'menu', C('goal-menu')); await shotIt(h, 'goal-menu'); await step(h, 'close menu', `(() => { const s = document.querySelector('#proto [data-act="menu-close"]'); if (!s) return false; s.click(); return true; })()`); await step(h, 'pause goal', C('goal-pause')); await step(h, 'done', P.done('pausegoal')); },
  async goalchat(h) { await step(h, 'ask', P.type('goal-input', 'How is it going?')); await step(h, 'done', P.done('goalchat'), 3000); },
  async taskchat(h) { await step(h, 'task', C('rail-task-profile')); await step(h, 'write', P.type('task-input', 'Also measure the autocomplete endpoint.')); await step(h, 'done', P.done('taskchat'), 3000); await step(h, 'answer in activity', `!!document.querySelector('.tv .tmsgs')`); },
  async addproject(h) { await step(h, 'type', P.type('ws-input', 'Add the storefront-admin repo')); await step(h, 'asked', rq('storefront-admin'), 3000); await shotIt(h, 'ws-addproject'); await step(h, 'answer', C('resp-opt-0')); await step(h, 'done', P.done('addproject')); await step(h, 'added', W(`W.mgrs.dl.projects.some((p) => p[0] === 'storefront-admin')`)); },
  async setup(h) { await step(h, 'type', P.type('ws-input', 'Every morning, summarize open pull requests')); await step(h, 'asked', rq('Summarize open pull requests'), 3000); await step(h, 'arm', C('resp-yes')); await step(h, 'confirm', C('resp-yes')); await step(h, 'done', P.done('setup')); await step(h, 'ongoing goal', W(`Object.values(W.mgrs.dl.goals).some((g) => g.title === 'Summarize open pull requests' && g.kind === 'ongoing')`)); },
  async sentence(h) { await step(h, 'type', P.type('ws-input', 'Make product pages load faster')); await step(h, 'asked', rq('Start a new goal'), 3000); await shotIt(h, 'ws-route-new'); await step(h, 'start', C('resp-opt-0')); await step(h, 'done', P.done('sentence'), 3000); await step(h, 'question', rq('biggest win'), 11000); await step(h, 'answer', C('resp-opt-0')); await step(h, 'merge asked', rq('Merge'), 12000); await shotIt(h, 'sentence-merge'); await step(h, 'arm', C('resp-yes')); await step(h, 'confirm', C('resp-yes')); await step(h, 'goal done', W('W.mgrs.dl.goals[S.goal] && W.mgrs.dl.goals[S.goal].done'), 3000); },
  async route(h) { await step(h, 'type', P.type('ws-input', 'What did the search profile show?')); await step(h, 'asked', rq('Make search faster'), 3000); await step(h, 'post it there', C('resp-opt-0')); await step(h, 'done', P.done('route')); await step(h, 'reply in the goal', W(`W.mgrs.dl.goals.search.chat.slice(-1)[0].who === 'mgr'`), 3000); },
  async tour(h) { for (const id of ['rv', 'nt', 'ma', 'tb', 'dk']) { await step(h, id, C('nav-mgr-' + id)); await shotIt(h, 'home-' + id); } await step(h, 'back', C('nav-mgr-dl')); await step(h, 'done', P.done('tour')); },
  async newws(h) { await step(h, 'open', C('new-ws')); await step(h, 'template', C('tpl-release')); await shotIt(h, 'newws-modal'); await step(h, 'create', C('nm-create')); await step(h, 'starting', W('Object.values(W.mgrs).some((m) => m.starting)'), 1500); await step(h, 'first question', P.done('newws'), 16000); await shotIt(h, 'newws-asks'); if (PHONE) await step(h, 'the list', C('p-back')); await step(h, 'its goal is bold', `!!document.querySelector(${JSON.stringify(PHONE ? '#proto .pgoal.is-need' : '#proto .grow-btn.is-need')})`); await step(h, 'open it', P.clickPrefix(PHONE ? 'row-' : 'nav-goal-')); await step(h, 'arm', C('resp-yes')); await step(h, 'confirm', C('resp-yes')); await step(h, 'goal finished', W('Object.values(W.mgrs[S.mgr].goals).some((g) => g.done)'), 9000); },
  async settings(h) { await step(h, 'open', C('settings')); await step(h, 'level', C('set-aut-ask')); await step(h, 'done', P.done('settings')); await shotIt(h, 'settings'); },
  async palette(h) { await step(h, 'open', C('search')); await step(h, 'type', P.fill('pal-input', '2318')); await step(h, 'enter', P.key('Enter')); await step(h, 'done', P.done('palette')); await step(h, 'task tab open', `!!document.querySelector('.tv')`); },
  async reviewtab(h) { await step(h, 'open the review', C('rail-task-rv424')); await step(h, 'result first', `!!document.querySelector('.tv .rv-verdict') && window.__proto.S.shownSub === 'review'`); await step(h, 'planned sections marked', `document.querySelectorAll('.tv .planned').length === 2 && !!document.querySelector('.tv .icm') && !!document.querySelector('.tv .ghc')`); if (PHONE) await step(h, 'back to Tasks', C('tab-close')); await step(h, 'verdict pills on rows', `document.querySelectorAll('.rail .vd').length >= 3`); if (PHONE) await step(h, 'reopen', C('rail-task-rv424')); await step(h, 'done', P.done('reviewtab')); await shotIt(h, 'reviewtab'); },
  async 'nt-landed'(h) { await step(h, 'change cards', `document.querySelectorAll('.conv .chg').length >= 3`); await shotIt(h, 'nt-landed'); await step(h, 'open a doc', P.clickPrefix('chg-')); await step(h, 'its diff on main', `!!document.querySelector('.tv .landed') && !!document.querySelector('.tv .diff')`); await step(h, 'done', P.done('nt-landed')); await step(h, 'no PR chips in Notes', `![...document.querySelectorAll('#proto .chip-ref')].some((c) => /#\d/.test(c.textContent))`); },
  async 'nt-owners'(h) { await step(h, '1 of 2', `!!document.querySelector('.resp[data-dec="own1"]') && document.querySelector('.resp .rk').textContent.includes('1 of 2')`); await step(h, 'first owner', C('resp-opt-1')); await step(h, '2 of 2', `!!document.querySelector('.resp[data-dec="own2"]') && document.querySelector('.resp .rk').textContent.includes('2 of 2')`); await step(h, 'second owner', C('resp-opt-1')); await step(h, 'todo.md on main', P.done('nt-owners'), 3000); await step(h, 'card names todo.md', W(`Object.values(W.mgrs.nt.commits).some((c) => c.msg.startsWith('Owners') && c.files[0].f === 'todo.md')`)); await shotIt(h, 'nt-owners'); },
  async 'nt-calendar'(h) { await step(h, 'arm', C('resp-yes')); await step(h, 'armed', `document.querySelector('[data-uc="resp-yes"]').textContent.includes('Press again')`); await step(h, 'confirm', C('resp-yes')); await step(h, 'done', P.done('nt-calendar')); await step(h, 'goal done', W('W.mgrs.nt.goals.holiday.done'), 3000); },
  async 'nt-calc'(h) { await step(h, 'ask', P.type('ws-input', 'How much do I save if I overpay 2,000 now?')); await step(h, 'answer stays in chat', W(`W.mgrs.nt.ws.chat.slice(-1)[0].who === 'mgr' && /save it/.test(W.mgrs.nt.ws.chat.slice(-1)[0].text)`), 3000); await step(h, 'nothing written yet', W(`!Object.values(W.mgrs.nt.commits).some((c) => /now saves/.test(c.msg))`)); await shotIt(h, 'nt-calc'); await step(h, 'save it', P.type('ws-input', 'save it')); await step(h, 'done', P.done('nt-calc'), 3000); await step(h, 'landed in finance/mortgage.md', W(`Object.values(W.mgrs.nt.commits).some((c) => /now saves/.test(c.msg) && c.files[0].f === 'finance/mortgage.md')`)); },
  async 'nt-capture'(h) { await step(h, 'type', P.type('ws-input', 'Pixel weighs 12.4 kg today')); await step(h, 'done', P.done('nt-capture'), 3000); await step(h, 'personal/pixel.md on main', W(`Object.values(W.mgrs.nt.commits).some((c) => c.files[0].f === 'personal/pixel.md' && c.goal === 'records')`)); await step(h, 'reply links the goal', `!!document.querySelector('.conv .golink')`); },
  async 'nt-revert'(h) { await step(h, 'revert', C('revert-3f1c2aa')); await step(h, 'done', P.done('nt-revert')); await step(h, 'revert landed', W(`W.mgrs.nt.commits['3f1c2aa'].reverted && Object.values(W.mgrs.nt.commits).some((c) => c.revertOf === '3f1c2aa')`)); await shotIt(h, 'nt-revert'); },
  async 'nt-prep'(h) { await step(h, 'question', P.resp('risks')); await step(h, 'add them', C('resp-opt-0')); await step(h, 'done', P.done('nt-prep'), 3000); await step(h, 'two changes on main', W(`Object.values(W.mgrs.nt.commits).filter((c) => c.goal === 'prep').length === 2`)); },
  async 'nt-pick'(h) { await step(h, 'pick', C('resp-opt-0')); await step(h, 'done', P.done('nt-pick')); await step(h, 'written into the doc', W(`Object.values(W.mgrs.nt.commits).some((c) => c.msg === 'Research: the pick')`), 3000); },
  async 'ar-draft'(h) { if (!PHONE) await step(h, 'Reviews second in the sidebar', `!!document.querySelector('#proto .mrow[data-id="rv"][aria-current="true"]')`); await step(h, 'chat offers the first draft', `!!document.querySelector('.resp[data-dec="send815"]') && !!${P.vis('resp-open')}`); await shotIt(h, 'ar-chat'); await step(h, 'open #812', C('rail-task-d812')); await step(h, 'draft tab first', `window.__proto.S.shownSub === 'draft' && !!document.querySelector('.tv .rv-summary textarea') && document.querySelectorAll('.tv .rvc.proposed').length === 5`); await step(h, 'files without comments folded', `document.querySelectorAll('.tv .rvdiff.folded').length === 1`); await step(h, 'line numbers', `!!document.querySelector('.tv .lnum')`); await step(h, 'its own question below', `!!document.querySelector('.resp[data-dec="send812"]') && ${rq('equest changes')}`); await step(h, 'why', P.clickPrefix('rv-why-')); await step(h, 'evidence shown', `!!document.querySelector('.tv .rv-why')`); await step(h, 'done', P.done('ar-draft')); await shotIt(h, 'ar-draft'); },
  async 'ar-decide'(h) { const ids = await h.ev(`window.__proto.W.mgrs.rv.tasks.d812.draft.comments.map((c) => c.id)`); await step(h, 'accept', C('rv-accept-' + ids[0])); await step(h, 'bar counts', `/5 proposed · 4 to decide · 1 accepted/.test(document.querySelector('.rv-bar').textContent)`); await step(h, 'edit', C('rv-edit-' + ids[1])); await step(h, 'type', P.fill('rv-edit-input', 'Round once, after multiplying by seats.')); await step(h, 'save', C('rv-edit-save')); await step(h, 'edited', W(`W.mgrs.rv.tasks.d812.draft.comments[1].edited && W.mgrs.rv.tasks.d812.draft.comments[1].st === 'accepted'`)); await step(h, 'dismiss', C('rv-dismiss-' + ids[4])); await step(h, 'undo offered', `!!${P.vis('rv-undo-' + ids[4])} && !!${P.vis('rv-teach-' + ids[4])}`); await shotIt(h, 'ar-decide'); await step(h, 'accept the rest', C('rv-accept-rest')); await step(h, 'done', P.done('ar-decide')); await step(h, 'question counts four', rq('Send four comments and request changes?')); },
  async 'ar-own'(h) { await step(h, 'line number', C('rv-ln-1-4')); await step(h, 'editor', `!!document.querySelector('#rv-own-input')`); await step(h, 'type', P.fill('rv-own-input', 'Name this helper lastChangePerMonth.')); await step(h, 'add', C('rv-own-save')); await step(h, 'done', P.done('ar-own')); await step(h, 'shown as yours', `[...document.querySelectorAll('.tv .rvc .sev.mine')].some((e) => e.textContent === 'Yours')`); await shotIt(h, 'ar-own'); },
  async 'ar-send'(h) { const ids = await h.ev(`window.__proto.W.mgrs.rv.tasks.d812.draft.comments.map((c) => c.id)`); for (const i of [0, 1, 2]) await step(h, 'accept ' + i, C('rv-accept-' + ids[i])); await step(h, 'asks', rq('Send three comments and request changes?')); await step(h, 'notes undecided', `/Two undecided, not sent/.test(document.querySelector('.resp .rw').textContent)`); await shotIt(h, 'ar-send-box'); await step(h, 'arm', C('resp-yes')); await step(h, 'armed', `document.querySelector('[data-uc="resp-yes"]').textContent.includes('under your name')`); await step(h, 'send', C('resp-yes')); await step(h, 'done', P.done('ar-send')); await step(h, 'sent pill', PILL('Changes requested')); await step(h, 'on GitHub', C('sub-github')); await step(h, 'your review there', `!!document.querySelector('.tv .ghc.mine')`); await step(h, 'author replies', W(`W.mgrs.rv.tasks.d812.gh.some((c) => c.after)`), 9000); await step(h, 're-review arrives', W(`!!W.mgrs.rv.tasks.rr812 && W.mgrs.rv.decs.send812b.state === 'open'`), 9000); await step(h, 'open it', C('rail-task-rr812')); await step(h, 'suggests approve', rq('Approve and resolve three threads?')); await shotIt(h, 'ar-rereview-812'); },
  async 'ar-all'(h) { await step(h, 'push updates the draft', W(`W.mgrs.rv.tasks.d815.draft.comments[0].st === 'resolved'`), 5000); await step(h, 'chat box', `!!document.querySelector('.resp[data-dec="send815"]')`); await shotIt(h, 'ar-all'); await step(h, 'arm', C('resp-all')); await step(h, 'armed', `document.querySelector('[data-uc="resp-all"]').textContent.includes('under your name')`); await step(h, 'send', C('resp-all')); await step(h, 'done', P.done('ar-all')); await step(h, 'one comment sent', W(`W.mgrs.rv.tasks.d815.draft.sent.n === 1 && W.mgrs.rv.tasks.d815.draft.sent.verdict === 'comment'`)); await step(h, 'next draft in the box', `!!document.querySelector('.resp[data-dec="send812"]')`); },
  async 'ar-rereview'(h) { await step(h, 'threads', `document.querySelectorAll('.tv .rvc.thread').length === 3`); await step(h, 'asks', rq('Approve and resolve three threads?')); await shotIt(h, 'ar-rereview'); await step(h, 'keep one open', `(() => { const e = document.querySelector('#proto [data-uc="rv-res-th3"]'); if (!e) return false; e.click(); return true; })()`); await step(h, 'two to resolve', rq('Approve and resolve two threads?')); await step(h, 'arm', C('resp-yes')); await step(h, 'send', C('resp-yes')); await step(h, 'done', P.done('ar-rereview')); await step(h, 'approved pill', PILL('Approved')); },
  async 'ar-ask'(h) { await step(h, 'ask', P.type('resp-input', 'Check the migration too')); await step(h, 'new comment', `!!document.querySelector('.tv .newtag')`, 4000); await step(h, 'done', P.done('ar-ask')); await step(h, 'migration unfolded', `document.querySelectorAll('.tv .rvdiff.folded').length === 0`); await shotIt(h, 'ar-ask'); },
  async 'ar-teach'(h) { const id = await h.ev(`window.__proto.W.mgrs.rv.tasks.d812.draft.comments.find((c) => c.sev === 'nit').id`); await step(h, 'dismiss', C('rv-dismiss-' + id)); await step(h, 'teach', C('rv-teach-' + id)); await step(h, 'done', P.done('ar-teach')); await step(h, 'rule in settings', W(`W.mgrs.rv.rules.some((r) => /let-versus-const/.test(r[0]))`)); await shotIt(h, 'ar-teach'); await step(h, 'settings', C('settings')); await step(h, 'listed', `/let-versus-const/.test(document.querySelector('.settings').textContent)`); },
  async 'ar-auto'(h) { if (PHONE) await step(h, 'Tasks', C('ptab-tasks')); await step(h, 'drafting', `[...document.querySelectorAll('.rail .vd')].some((e) => e.textContent === 'Drafting')`); await step(h, 'ready', W(`W.mgrs.rv.tasks.d817.st === 'waiting'`), 7000); await step(h, 'automation page', C('rail-rec-find')); await step(h, 'kept stats', `!!document.querySelector('.drawer .kept') && /posts nothing/i.test(document.querySelector('.drawer').textContent)`); await step(h, 'done', P.done('ar-auto')); await shotIt(h, 'ar-auto'); },
  async first(h) { await step(h, 'no workspace yet', `!!document.querySelector('.firstrun') && window.__proto.W.morder.length === 0`); await shotIt(h, 'first-empty'); await step(h, 'second project', C('first-proj-orders-api')); await step(h, 'describe', P.fill('first-input', 'Ship the checkout redesign')); await step(h, 'start', C('first-go')); await step(h, 'done', P.done('first')); await step(h, 'workspace for both projects', W(`W.morder.length === 1 && M0().projects.length === 2`.replace('M0()', 'W.mgrs[W.morder[0]]'))); await step(h, 'its chat', `!!document.querySelector('.conv')`); await step(h, 'manager starts', W(`Object.values(W.mgrs[W.morder[0]].tasks).length === 1`), 4000); await shotIt(h, 'first-goal'); },
  async 'ob-tasks'(h) { await step(h, 'proposal', `!!document.querySelector('.onboard .ob-card') && document.querySelectorAll('.ob-row').length === 2`); await shotIt(h, 'ob-tasks'); await step(h, 'set it up myself', C('ob-manual')); await step(h, 'the empty start, with a note', `!!document.querySelector('.firstrun .fr-note') && !document.querySelector('.onboard')`); await step(h, 'done', P.done('ob-tasks')); await step(h, 'replay', `(window.__proto.start('ob-tasks'), !!document.querySelector('.onboard'))`); await step(h, 'where tasks land', C('ob-adjust-tasks')); await step(h, 'set it up', C('ob-accept')); await step(h, 'lands in the workspace chat', W(`W.morder.join() === 'all' && S.view === 'home'`) + ` && !!document.querySelector('${PHONE ? '.pscreen .conv' : '.wspage .conv'}')`); await step(h, 'open work and the record', W(`goalTasks(W.mgrs.all, 'open').length === 5`.replace("goalTasks(W.mgrs.all, 'open')", "Object.values(W.mgrs.all.tasks).filter((t) => t.goal === 'open')") + ` && !!W.mgrs.all.goals.earlier.done && Object.values(W.mgrs.all.tasks).filter((t) => t.goal === 'earlier').length === 66`)); await shotIt(h, 'ob-tasks-done'); },
  async 'ob-auto'(h) { await step(h, 'adjust automations', C('ob-adjust-autos')); await step(h, 'untick weekly updates', `(() => { const e = document.querySelector('#proto [data-uc="ob-a-a4"]'); if (!e) return false; e.click(); return true; })()`); await step(h, 'summary follows', `/Three automations become jobs/.test(document.querySelector('.ob-card').textContent) && [...document.querySelectorAll('.ob-row')].some((r) => /automations become jobs/.test(r.textContent) && /Each job belongs to a recurring goal: Keep main green, Keep pull requests reviewed$/.test(r.querySelector(".ob-s").textContent) && !/Keep dependencies current/.test(r.textContent))`); await shotIt(h, 'ob-auto'); await step(h, 'set it up', C('ob-accept')); await step(h, 'done', P.done('ob-auto')); await step(h, 'two recurring goals with their jobs', W(`(() => { const gs = Object.values(W.mgrs.all.goals).filter((g) => g.kind === 'ongoing'); return gs.length === 2 && Object.values(W.mgrs.all.recs).length === 3 && !gs.some((g) => g.title === 'Keep dependencies current'); })()`)); },
  async 'ob-managers'(h) { await step(h, 'adjust projects', C('ob-adjust-projects')); await step(h, 'untick admin-web', `(() => { const e = document.querySelector('#proto [data-uc="ob-p-admin-web"]'); if (!e) return false; e.click(); return true; })()`); await step(h, '5 of 6', `/5 of 6 projects/.test(document.querySelector('.ob-card').textContent)`); await step(h, 'managers', C('ob-adjust-mgrs')); await shotIt(h, 'ob-managers'); await step(h, 'set it up', C('ob-accept')); await step(h, 'done', P.done('ob-managers')); await step(h, 'each manager a recurring goal in All projects', W(`W.morder.join() === 'all' && W.mgrs.all.projects.length === 5 && ['Ship each release with notes', 'Send tester builds twice a week'].every((x) => Object.values(W.mgrs.all.goals).some((g) => g.title === x && g.kind === 'ongoing'))`));
    await step(h, 'concepts open above the controls', `(() => { const b = document.querySelector('#concepts-open, #db-concepts'); if (!b) return false; if (window.__concepts) window.__concepts(true); else b.click(); const c = document.querySelector('#concepts'); return !!c && !c.hidden && c.querySelectorAll('.cx-t').length >= 12 && !!c.querySelector('.cx-tree'); })()`); await shotIt(h, 'concepts'); await step(h, 'concepts close', `(() => { document.querySelector('#concepts-close').click(); return document.querySelector('#concepts').hidden; })()`); },
  async existing(h) { await step(h, 'one default workspace, every project', W(`W.morder.length === 1 && W.mgrs.all.projects.length === 6`)); await step(h, 'opens on its chat', `!!document.querySelector('${PHONE ? '.pscreen .conv' : '.wspage .conv'}') && !!document.querySelector('.firstcard')`); await shotIt(h, 'existing'); await step(h, 'start from a suggestion', C('sug-0')); await step(h, 'done', P.done('existing')); await step(h, 'recurring goal', W(`Object.values(W.mgrs.all.goals)[0].kind === 'ongoing'`)); },
  async wsprojects(h) { await step(h, 'manage', C('ws-projects')); await step(h, 'popover', `!!document.querySelector('.projpop')`); await shotIt(h, 'wsprojects'); await step(h, 'read only', C('pj-read-orders-api')); await step(h, 'done', P.done('wsprojects')); await step(h, 'add', `(() => { const e = document.querySelector('[data-uc="pj-add"]'); e.value = 'docs-site'; e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); await step(h, 'added', W(`W.mgrs.dl.projects.some((p) => p[0] === 'docs-site') && W.mgrs.dl.projects.find((p) => p[0] === 'orders-api')[1] === 'read'`)); },
  async pinned(h) { if (PHONE) await step(h, 'tasks', C('ptab-tasks')); await step(h, 'code pinned, your stack on top, base before the stacked one', `(() => { const sec = document.querySelector('.rail .rsec.pinned'); if (!sec) return false; const ids = [...sec.querySelectorAll('[data-uc^="rail-task-"]')].map((e) => e.dataset.uc); return ids.length === 2 && ids[0] === 'rail-task-fx2318' && ids[1] === 'rail-task-legacy' && !ids.some((x) => /rv2318|rr2318/.test(x)) && !!sec.querySelector('.stk') && !!sec.querySelector('.yours'); })()`); await shotIt(h, 'pinned'); await step(h, 'open', C('rail-task-legacy')); await step(h, 'its changes', `!!document.querySelector('.tv .diff')`); await step(h, 'model only on hover', `getComputedStyle(document.querySelector('.tv-model')).opacity === '0' && !!document.querySelector('[data-uc="open-full"]')`); await step(h, 'close', C(PHONE ? 'tab-close' : 'rail-task-legacy')); if (PHONE) await step(h, 'chat', C('tab-chat')); await step(h, 'done', P.done('pinned')); if (!PHONE) { await step(h, 'search', P.fill('pnl-q', '2341')); await step(h, 'finds the stack', `document.querySelectorAll('.rail [data-uc^="rail-task-"]').length === 1`); } },
  async jobs(h) { await step(h, 'two jobs', W(`Object.values(W.mgrs.dl.recs).filter((r) => r.goal === 'green').length === 2`)); if (PHONE) await step(h, 'tasks', C('ptab-tasks')); await step(h, 'add a job', C('add-job')); await step(h, 'name', P.fill('job-name', 'Visual regression check')); await step(h, 'interval', `(() => { const e = document.querySelector('[data-uc="job-every"]'); e.value = '2'; e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); await step(h, 'add', C('job-add')); await step(h, 'done', P.done('jobs')); await step(h, 'three jobs, own interval', W(`Object.values(W.mgrs.dl.recs).filter((r) => r.goal === 'green').length === 3 && Object.values(W.mgrs.dl.recs).some((r) => r.how === 'Every weekday at 09:00' && r.goal === 'green')`)); await shotIt(h, 'jobs'); },
  async tokens(h) { await step(h, 'message with a link', `!!document.querySelector('[data-uc="cfg-link"]')`, 4000); await shotIt(h, 'tokens'); await step(h, 'agent settings', C('cfg-link')); await step(h, 'done', P.done('tokens')); await step(h, 'on the agent block', `!!document.querySelector('#set-agent [data-uc="set-onlimit-sleep"][aria-pressed="true"]')`); },
  async 'ar-mode'(h) { await step(h, 'auto for admin-web', C('set-send-admin-web-auto')); await step(h, 'billing-api still reviewed', W(`W.mgrs.rv.sendMode['billing-api'] === 'review'`)); await step(h, 'sent automatically', P.done('ar-mode'), 6000); await step(h, 'no question for it', W(`!Object.values(W.mgrs.rv.decs).some((d) => d.task === 'd819')`)); },
  async newproject(h) { await step(h, 'asked, not added', `!!document.querySelector('.resp[data-dec="np-payments-ui"]')` + ` && !window.__proto.W.mgrs.all.projects.some((p) => p[0] === 'payments-ui')`, 4000); await shotIt(h, 'newproject'); await step(h, 'read only', C('resp-opt-1')); await step(h, 'done', P.done('newproject')); await step(h, 'added read only', W(`W.mgrs.all.projects.some((p) => p[0] === 'payments-ui' && p[1] === 'read')`)); },
  async goalmemory(h) { await step(h, 'menu', C('goal-menu')); await step(h, 'memory', C('goal-memory')); await step(h, 'own above shared', `(() => { const d = document.querySelector('.drawer'); if (!d) return false; const own = d.querySelector('.gmem.own'), sh = d.querySelector('.gmem.shared'); return !!own && !!sh && own.querySelectorAll('.prow').length === 2 && sh.querySelectorAll('.prow').length === 4 && own.compareDocumentPosition(sh) & 4; })()`); await step(h, 'add', P.type('gmem-input', 'Ship behind the checkout flag first')); await step(h, 'done', P.done('goalmemory')); await step(h, 'kept on the goal only', W(`W.mgrs.dl.goals.checkout.memory.length === 3 && W.mgrs.dl.memory.length === 4`)); await shotIt(h, 'goalmemory'); },
  async tempjob(h) { await step(h, 'temporary job on a one-off goal', W(`W.mgrs.dl.goals.checkout.kind === 'once' && W.mgrs.dl.recs.watch2318.temp`) + ` && /until the goal ends/.test(document.querySelector('.gjobs, .pghead').textContent)`); if (PHONE) { await step(h, 'tasks', C('ptab-tasks')); await step(h, 'listed', `/until this goal ends/.test(document.querySelector('.rail').textContent)`); await step(h, 'back', C('tab-chat')); } await step(h, 'arm', C('resp-yes')); await step(h, 'merge', C('resp-yes')); await step(h, 'job ends with the goal', P.done('tempjob'), 12000); await step(h, 'said so', W(`W.mgrs.dl.goals.checkout.chat.some((c) => /ended with the goal/.test(c.text || ''))`)); },
  async empty(h) { await step(h, 'done', P.done('empty')); await step(h, 'calm state', `(document.querySelector('.hstatus .calm, .pstatus .calm') || {}).textContent === 'Nothing needs you.'`); await shotIt(h, 'empty'); },
};

async function runFlow(h, id) {
  h.errors.length = 0;
  await h.go(`${PAGE}?r=${++reload}#uc=${id}&auto=off`);
  const t0 = Date.now();
  try {
    await step(h, 'scenario started', `window.__proto.S.scn === ${JSON.stringify(id)} && !document.querySelector('#hint').hidden`, 3000);
    await FLOWS[id](h);
    results.push({ id, ok: h.errors.length === 0, ms: Date.now() - t0, err: h.errors.slice() });
  } catch (e) {
    await h.shot(join(shots, `FAIL-${id}.png`)).catch(() => {});
    results.push({ id, ok: false, ms: Date.now() - t0, err: [e.message, ...h.errors] });
  }
}

async function explore(h) {
  h.errors.length = 0;
  await h.go(`${PAGE}?r=${++reload}#auto=off`);
  const t0 = Date.now();
  try {
    await shotIt(h, 'home-dl');
    const mgrs = await h.ev('window.__proto.W.morder.slice()');
    let views = 0, chips = 0, badChips = 0;
    const chipCheck = async () => { const r = await h.ev(`(() => { const all = [...document.querySelectorAll('#proto .chip-ref')]; const bad = all.filter((c) => c.tagName !== 'BUTTON' || !c.dataset.act || (!c.classList.contains('t-neutral') && !c.querySelector('use[href="#i-ext"]'))); return [all.length, bad.length]; })()`); chips += r[0]; badChips += r[1]; };
    for (const mid of mgrs) {
      await step(h, 'workspace ' + mid, C('nav-mgr-' + mid));
      const goals = await h.ev(`window.__proto.W.mgrs[${JSON.stringify(mid)}].gorder.slice()`);
      for (const gid of goals) {
        await h.ev('window.__proto.S.sideDone = true');
        await step(h, 'chat', C('nav-home'));
        await step(h, `goal ${mid}/${gid}`, C('nav-goal-' + gid));
        const tasks = await h.ev(`[...new Set([...document.querySelectorAll('#proto [data-uc^="rail-task-"], #proto .tabs [data-uc^="tab-"]')].map((e) => e.dataset.uc.replace(/^(rail-task-|tab-)/, '')))].filter((x) => !['chat', 'all', 'close'].includes(x))`);
        for (const tid of tasks) {
          await h.ev(`(() => { const e = ${P.vis('rail-task-' + tid)} || ${P.vis('tab-' + tid)}; if (e) e.click(); return true; })()`);
          for (const sub of ['draft', 'github', 'changes', 'file', 'activity']) { await h.ev(C('sub-' + sub)); await chipCheck(); }
          views++;
        }
        if (await h.ev(C('rail-all'))) { await chipCheck(); await h.ev(`(() => { const e = document.querySelector('.tv .at-row'); if (e) e.click(); return true; })()`); await chipCheck(); views++; }
        if (await h.ev(`window.__proto.S.tab !== 'chat'`)) await h.ev(C('tab-close')); await chipCheck();
        const recs = await h.ev(`Object.values(window.__proto.W.mgrs[${JSON.stringify(mid)}].recs).filter((r) => r.goal === ${JSON.stringify(gid)}).map((r) => r.id)`);
        for (const rid of recs) { await h.ev(C('rail-rec-' + rid)); await h.ev(C('dr-close')); views++; }
        if (await h.ev(C('goal-menu'))) await h.ev(`(() => { const s = document.querySelector('#proto [data-act="menu-close"]'); if (s) s.click(); return true; })()`);
        if (mid === 'dl' && gid === 'checkout') await shotIt(h, 'goal-checkout');
        if (mid === 'dl' && gid === 'green') await shotIt(h, 'goal-green');
      }
      await step(h, 'workspace chat ' + mid, C('nav-home'));
      await step(h, 'the workspace opens on its chat', `!document.querySelector('.gt') && !!document.querySelector('.wspage #ws-input, .wspage .resp')`);
      if (mid === 'dl') await shotIt(h, 'ws-chat');
      await step(h, 'chat again', C('nav-home')); await chipCheck();
      await h.ev(C('handled')); await h.ev(C('dr-close'));
      await step(h, 'settings ' + mid, C('settings'));
    }
    await step(h, 'back to Delivery', C('nav-mgr-dl'));
    let n = 0;
    while (await h.ev('window.__proto.W.events.length')) { await h.ev(`document.querySelector('#next').click()`); n++; await sleep(60); if (n > 30) throw new Error('events never ran out'); }
    await shotIt(h, 'home-dl-after-events'); await chipCheck();
    if (await h.ev(`!!document.querySelector('#proto .toast')`)) throw new Error('something popped up while events ran');
    if (badChips) throw new Error(`${badChips} of ${chips} chips are not the one clickable chip`);
    await h.ev(`document.querySelector('[data-theme="light"]').click()`);
    await shotIt(h, 'home-dl-light');
    await h.ev(`document.querySelector('[data-theme="dark"]').click()`);
    await step(h, 'palette by key', `(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true })); return !!document.querySelector('.palette'); })()`);
    await step(h, 'palette closes', `(() => { document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return !document.querySelector('.palette'); })()`);
    const clock = await h.ev('(() => { window.__proto.S.auto = true; for (let i = 0; i < 3; i++) window.__proto.tick(); return window.__proto.W.clock; })()');
    results.push({ id: 'explore', ok: h.errors.length === 0, ms: Date.now() - t0, err: h.errors.slice(), note: `${views} task and job views opened, ${chips} chips checked (all the same chip), ${n} events fired, clock ${clock}` });
  } catch (e) {
    await h.shot(join(shots, 'FAIL-explore.png')).catch(() => {});
    results.push({ id: 'explore', ok: false, ms: Date.now() - t0, err: [e.message, ...h.errors] });
  }
}

async function indexCheck(h) {
  h.errors.length = 0;
  await h.go(`${base}/index.html?r=${++reload}`);
  const t0 = Date.now();
  try {
    await h.shot(join(shots, 'index.png'), 'body');
    const ids = await h.ev(`[...document.querySelectorAll('.ucl a')].map((a) => new URL(a.href).hash.replace('#uc=', ''))`);
    const hist = await h.ev(`[...document.querySelectorAll('.hist a')].map((a) => a.getAttribute('href'))`);
    await h.go(`${PAGE}?r=${++reload}#auto=off`);
    const known = await h.ev('window.__proto.UC');
    const missing = ids.filter((x) => !known.includes(x));
    const unlisted = known.filter((x) => !ids.includes(x));
    for (const href of hist) await h.go(`${base}/${href}?r=${++reload}`);
    const ok = !missing.length && !unlisted.length && h.errors.length === 0;
    results.push({ id: 'index', ok, ms: Date.now() - t0, err: [...(missing.length ? ['index links unknown ids: ' + missing] : []), ...(unlisted.length ? ['ids not linked from index: ' + unlisted] : []), ...h.errors], note: `${ids.length} scenario links, ${hist.length} history pages load` });
  } catch (e) { results.push({ id: 'index', ok: false, ms: Date.now() - t0, err: [e.message, ...h.errors] }); }
}

const h = await launch(PHONE ? { width: 390, height: 844 } : undefined);
try {
  for (const id of only || Object.keys(FLOWS)) if (FLOWS[id]) await runFlow(h, id);
  if (!PHONE && (!only || only.includes('explore'))) await explore(h);
  if (!PHONE && (!only || only.includes('index'))) await indexCheck(h);
} finally { h.close(); }
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.id.padEnd(10)} ${String(r.ms).padStart(6)} ms${r.note ? '  ' + r.note : ''}${r.err && r.err.length ? '\n      ' + r.err.join('\n      ') : ''}`);
const bad = results.filter((r) => !r.ok).length;
console.log(bad ? `${bad} of ${results.length} FAILED` : `ALL ${results.length} PASSED, NO ERRORS`);
process.exit(bad ? 1 : 0);
