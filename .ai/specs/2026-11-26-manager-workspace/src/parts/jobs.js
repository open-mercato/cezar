/* ============================== jobs: when → what runs → how it reports → until ============================== */
/* A job belongs to its goal. One job, one target: ask the goal's manager, or run one task. */
const JWF = [
  ['quick-task', 'One agent does it, then a check.'],
  ['review-pr', 'Reviews one pull request and drafts comments.'],
  ['nightly-tests', 'Runs the end-to-end suite on main.'],
  ['smoke-check', 'Quick checks with no agent: a light check.', true],
  ['fix-ci', 'Finds why CI fails and fixes it.'],
  ['dependency-updates', 'Opens one tested update per project.'],
  ['release-notes', 'Drafts release notes from merged work.'],
];
const JSKILL = [['', 'No extra skill'], ['om-code-review', 'Correctness and security review'], ['om-auto-qa-pr', 'Browser checks with screenshots'], ['om-auto-fix-pr', 'Drives a pull request to merge-ready']];
const JEVERY = [[15, '15 minutes'], [30, '30 minutes'], [60, 'hour'], [120, '2 hours'], [180, '3 hours'], [240, '4 hours'], [360, '6 hours'], [480, '8 hours'], [720, '12 hours']];
const JDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const JDATES = ['Fri 28 Nov', 'Mon 1 Dec', 'Fri 5 Dec', 'Fri 12 Dec', 'Wed 31 Dec', 'Fri 30 Jan'];
const JRUNS = [1, 3, 5, 10, 20, 50];
const JEVENTS = [['review', 'someone asks me for a review', ''], ['pr', 'a pull request opens', ''], ['pr-by', 'a pull request is opened by someone', ''], ['ci', 'CI fails on main', 'Coming later']];
const JUSERS = ['deps-bot', 'kai-r', 'ana-m', 'li-w'];
const RAWEV = { review: 'pull_request.review_requested, pull_request.rereview_requested', pr: 'pull_request.opened', 'pr-by': 'pull_request.opened', ci: 'check_suite.completed' };
const rgid = (r) => r.goal || '__ws';
const JREP = { every: ['after every run', 'After every run'], fail: ['only on failure', 'Only on failure'], silent: ['stay silent', 'Silent'] };
const JAGENTS = ['Claude Code · Opus 5.5', 'Claude Code · Sonnet 5.5', 'Codex · gpt-5.5'];
const JEFFORT = ['low', 'medium', 'high'];

function parseWhen(how) {
  const h = how || '';
  let x = /^Every (\d+) (minutes|hours)$/i.exec(h); if (x) return { k: 'every', n: +x[1] * (/hour/i.test(x[2]) ? 60 : 1) };
  if (/^Every hour$/i.test(h)) return { k: 'every', n: 60 };
  x = /^Every day at (\d\d:\d\d)$/i.exec(h); if (x) return { k: 'daily', at: x[1] };
  x = /^Every weekday at (\d\d:\d\d)$/i.exec(h); if (x) return { k: 'weekdays', at: x[1] };
  x = /^Every (\w+day) at (\d\d:\d\d)$/i.exec(h); if (x) return { k: 'weekly', day: x[1], at: x[2] };
  if (/review is requested/i.test(h)) return { k: 'event', ev: 'review' };
  if (/^When /i.test(h)) return { k: 'event', ev: 'raw', text: h.replace(/^When /i, '') };
  return { k: 'weekdays', at: '09:00' };
}
const everyLabel = (n) => (JEVERY.find((e) => e[0] === n) || [n, `${n} minutes`])[1];
function whenText(w) {
  if (w.k === 'every') return `Every ${everyLabel(w.n)}`;
  if (w.k === 'daily') return `Every day at ${w.at}`;
  if (w.k === 'weekdays') return `Every weekday at ${w.at}`;
  if (w.k === 'weekly') return `Every ${w.day} at ${w.at}`;
  if (w.k === 'once') return `Once, ${w.date} at ${w.at}`;
  if (w.ev === 'pr-by') return `When ${w.user || 'someone'} opens a pull request`;
  const e = JEVENTS.find((x) => x[0] === w.ev);
  return `When ${e ? e[1] : w.text}`;
}
function whenParts(w) {
  if (w.k === 'every') return ['Every', everyLabel(w.n)];
  if (w.k === 'daily') return ['Every', `day at ${w.at}`];
  if (w.k === 'weekdays') return ['Every', `weekday at ${w.at}`];
  if (w.k === 'weekly') return ['Every', `${w.day} at ${w.at}`];
  if (w.k === 'once') return ['Once,', `${w.date} at ${w.at}`];
  return ['When', whenText(w).replace(/^When /, '')];
}
function nextText(r) {
  const w = r.when;
  if (r.ended) return 'Stopped';
  if (r.pending) return `${whenText(w).replace(/^Every /, '')}, once on`;
  if (!r.on) return 'Paused';
  const clock = W.clock || T0;
  if (w.k === 'every') { const n = Math.ceil((clock + 1) / w.n) * w.n; return w.n < 60 ? `In ${n - clock} minutes` : hm(n % 1440); }
  if (w.k === 'daily') { const [hh, mm] = w.at.split(':').map(Number); return hh * 60 + mm > clock ? `Today at ${w.at}` : hh < 6 ? `Tonight at ${w.at}` : `Tomorrow at ${w.at}`; }
  if (w.k === 'weekdays') return `Tomorrow at ${w.at}`;
  if (w.k === 'weekly') return `${w.day} at ${w.at}`;
  if (w.k === 'once') return `${w.date} at ${w.at}`;
  return w.ev === 'review' ? 'On the next request' : w.ev === 'pr' || w.ev === 'pr-by' ? 'On the next pull request' : 'When it happens';
}
function jobName(r) {
  const w = r.what;
  if (w.k === 'ask') return w.prompt ? tidyTitle(cut(w.prompt.replace(/[.:].*$/, '').replace(/,? and (tell|let) me\b.*$/i, ''), 44)) : 'New job';
  return ({ 'review-pr': 'Review pull requests', 'nightly-tests': 'Nightly tests', 'smoke-check': 'Smoke test', 'fix-ci': 'Fix CI', 'dependency-updates': 'Dependency updates', 'release-notes': 'Release notes' })[w.wf] || `${w.wf} in ${projLabel(w.proj)}`;
}
const jobProjects = (m, r) => (r.goal === '__new' ? (S.ng ? S.ng.projects : []) : ((m.goals[r.goal] || {}).projects || []));
const projLabel = (p) => (p === '*' ? 'the pull request’s project' : p);
const wfLight = (w) => w.k === 'task' && !!(JWF.find((x) => x[0] === w.wf) || [])[2];
function syncJob(r) { r.how = whenText(r.when); r.report = JREP[r.rep][1]; r.next = nextText(r); }
function ensureJob(m, r) {
  if (!r.when) r.when = parseWhen(r.how);
  if (!r.what) r.what = r.when.k === 'event' && r.when.ev === 'review' ? { k: 'task', proj: '*', wf: 'review-pr', skill: 'om-code-review' } : { k: 'ask', prompt: r.prompt || r.t };
  if (!r.rep) r.rep = /only|problem/i.test(r.report || '') ? 'fail' : 'every';
  if (!r.until) r.until = { k: 'goal' };
  if (r.count == null) r.count = 0;
  if (r.what.k === 'task' && !r.what.proj) { r.what.proj = jobProjects(m, r)[0] || m.projects[0][0]; }
  syncJob(r);
  return r;
}
function runOf(x) {
  if (typeof x !== 'string') return x;
  const i = x.indexOf(' · '); const at = i < 0 ? '' : x.slice(0, i); const text = i < 0 ? x : x.slice(i + 3);
  const st = /running|drafting/i.test(text) ? 'running' : /fail|problem|finding/i.test(text) && !/\b0 failed/i.test(text) ? 'failed' : 'done';
  return { at, text: text.charAt(0).toUpperCase() + text.slice(1), st };
}
const NST = { ok: 'done', fail: 'failed', run: 'running' };
const nst = (s) => NST[s] || s;
function runState(m, run) { const t = run.task && m.tasks[run.task]; if (!t) return nst(run.st); return t.st === 'failed' ? 'failed' : LIVE.includes(t.st) ? 'running' : 'done'; }
const RUNDOT = { done: 'd-done', nothing: 'd-nothing', cancelled: 'd-cancelled', failed: 'd-fail', running: 'd-run', queued: 'd-off' };
function jobStatus(m, g, r) {
  if (g && g.done) return 'paused with the goal';
  if (r.pending) return 'waiting for your yes';
  if (r.ended) return esc(lc(r.ended));
  if (!r.on) return 'paused';
  const last = r.runs[0] ? runOf(r.runs[0]) : null;
  if (last && runState(m, last) === 'failed') return `<span class="jfail">last run failed${last.at ? ' · ' + esc(lc(last.at)) : ''}</span>`;
  return last ? `last ${esc(lc(last.at || ''))}${last.at ? ' · ' : ''}${esc(lc(last.text))}` : 'not run yet';
}

/* the sentence */
const jchip = (part, text, cls = '') => `<button class="jchip ${cls} ${S.jbEdit === part ? 'on' : ''}" data-act="jb-edit" data-v="${part}" data-uc="jb-chip-${part}" aria-expanded="${S.jbEdit === part}">${esc(text)}</button>`;
function jobSentence(m, r) {
  const [lead, when] = whenParts(r.when); const w = r.what;
  const arrow = '<span class="jarr" aria-hidden="true">→</span>';
  const what = w.k === 'ask'
    ? `${jchip('what', 'ask the manager')} ${jchip('prompt', w.prompt ? `“${cut(w.prompt, 70)}”` : 'what should it do?', w.prompt ? 'q' : 'empty')}`
    : `${jchip('what', `run workflow ${w.wf}`)} <span class="jw">in</span> ${jchip('proj', projLabel(w.proj))} ${w.skill ? `<span class="jw">with skill</span> ${jchip('skill', w.skill)}` : jchip('skill', '+ skill', 'empty')}`;
  const rep = r.rep === 'silent' ? jchip('report', JREP.silent[0]) : `<span class="jw">tell me</span> ${jchip('report', JREP[r.rep][0])}`;
  const u = r.until; const until = u.k === 'goal' ? (r.goal ? 'the goal is done' : 'you stop it') : u.k === 'date' ? u.date : `${u.n} ${u.n === 1 ? 'run' : 'runs'}`;
  return `<p class="jsent" data-uc="jb-sentence"><span class="jw">${lead}</span> ${jchip('when', when)} ${arrow} ${what} ${arrow} ${rep} ${arrow} <span class="jw">until</span> ${jchip('until', until)}</p>`;
}
const jopt = (act, v, on, title, hint, dis) => `<button class="jopt ${on ? 'on' : ''}" data-act="${act}" data-v="${v}" data-uc="${act}-${v}" aria-pressed="${on}" ${dis ? 'disabled' : ''}><span class="jo-t">${esc(title)}${dis ? ` <span class="jsoon">${esc(dis)}</span>` : ''}</span>${hint ? `<span class="jo-h">${esc(hint)}</span>` : ''}</button>`;
const jsel = (id, opts, val, label) => `<select class="sel" data-act-change="${id}" data-uc="${id}" aria-label="${esc(label)}">${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(val) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
const jtime = (at) => `<input type="time" class="sel jtime" value="${esc(at)}" data-act-change="jb-at" data-uc="jb-at" aria-label="Time">`;
function jobEditor(m, r) {
  const p = S.jbEdit; if (!p) return '';
  const w = r.when, x = r.what; let b = '';
  if (p === 'when') {
    const ks = [['every', 'Every few'], ['daily', 'Daily'], ['weekdays', 'Weekdays'], ['weekly', 'Weekly'], ['once', 'Once'], ['event', 'On an event']];
    const seg = `<div class="seg jseg" role="group" aria-label="When">${ks.map(([k, l]) => `<button data-act="jb-when" data-v="${k}" data-uc="jb-when-${k}" aria-pressed="${w.k === k}">${l}</button>`).join('')}</div>`;
    let row = '';
    if (w.k === 'every') row = `<span class="jw">Every</span>${jsel('jb-every', JEVERY.map(([n, l]) => [n, l]), w.n, 'How often')}`;
    if (w.k === 'daily' || w.k === 'weekdays') row = `<span class="jw">${w.k === 'daily' ? 'Every day' : 'Monday to Friday'} at</span>${jtime(w.at)}`;
    if (w.k === 'weekly') row = `<span class="jw">Every</span>${jsel('jb-day', JDAYS.map((d) => [d, d]), w.day, 'Day')}<span class="jw">at</span>${jtime(w.at)}`;
    if (w.k === 'once') row = `<span class="jw">On</span>${jsel('jb-date', JDATES.map((d) => [d, d]), w.date, 'Date')}<span class="jw">at</span>${jtime(w.at)}`;
    if (w.k === 'event') row = `<div class="jopts">${JEVENTS.map(([k, l, soon]) => jopt('jb-ev', k, w.ev === k, 'When ' + l, k === 'review' ? 'Once per pull request that asks for you.' : k === 'pr-by' ? 'Pick whose pull requests, e.g. a bot or a new teammate.' : '', soon)).join('')}</div>${w.ev === 'pr-by' ? `<div class="jrow"><span class="jw">Opened by</span>${jsel('jb-user', JUSERS.map((x) => [x, x]), w.user, 'Author')}</div>` : ''}<p class="soft small">cezar checks GitHub for it every ${w.poll || 5} minutes.</p>`;
    b = `${seg}<div class="jrow">${row}</div>`;
  } else if (p === 'what') {
    b = `<div class="jopts two">${jopt('jb-what', 'ask', x.k === 'ask', 'Ask the manager', 'A prompt, answered in this goal’s chat. No task and no worktree: the cheapest.')}${jopt('jb-what', 'task', x.k === 'task', 'Run a task', 'A workflow in one project, in its own worktree. It shows in the task panel.')}</div>`;
  } else if (p === 'prompt') {
    b = `<label class="fl" for="jb-prompt">What should the manager do each time?</label><textarea class="inp jprompt" id="jb-prompt" rows="3" data-bind="jb-prompt" data-uc="jb-prompt" placeholder="e.g. Check #2318 and tell me if its checks or reviews changed">${esc(x.prompt || '')}</textarea>${S.jbErr ? `<p class="ferr" role="alert">${esc(S.jbErr)}</p>` : ''}`;
  } else if (p === 'proj') {
    const ps = [...new Set([...jobProjects(m, r), ...m.projects.map((q) => q[0])])];
    b = `<div class="jrow"><span class="jw">In</span>${jsel('jb-proj', [...(r.when.k === 'event' ? [['*', 'the pull request’s project']] : []), ...ps.map((q) => [q, q])], x.proj, 'Project')}</div><p class="soft small">One job runs in one project. For another project, add another job.</p>`;
  } else if (p === 'skill') {
    b = `<div class="jopts">${JSKILL.map(([k, l]) => jopt('jb-skill', k || 'none', (x.skill || '') === k, k || 'None', l)).join('')}</div>`;
  } else if (p === 'report') {
    b = `<div class="jopts">${jopt('jb-rep', 'every', r.rep === 'every', 'After every run', 'One short result in this goal’s chat.')}${jopt('jb-rep', 'fail', r.rep === 'fail', 'Only on failure', 'A failed run, or one that found a problem.')}${jopt('jb-rep', 'silent', r.rep === 'silent', 'Stay silent', 'Nothing in the chat. Runs still show in the history below.')}</div>`;
  } else if (p === 'until') {
    const u = r.until;
    b = `<div class="jopts">${jopt('jb-until', 'goal', u.k === 'goal', 'Until the goal is done', 'It pauses with the goal, and reopening the goal offers to resume it.')}${jopt('jb-until', 'date', u.k === 'date', 'Until a date', '')}${jopt('jb-until', 'runs', u.k === 'runs', 'For a number of runs', '')}</div>${u.k === 'date' ? `<div class="jrow"><span class="jw">Last run on</span>${jsel('jb-udate', JDATES.map((d) => [d, d]), u.date, 'Date')}</div>` : ''}${u.k === 'runs' ? `<div class="jrow"><span class="jw">Stop after</span>${jsel('jb-uruns', JRUNS.map((n) => [n, `${n} ${n === 1 ? 'run' : 'runs'}`]), u.n, 'Runs')}</div>` : ''}${u.k !== 'goal' ? '<p class="soft small">Whichever comes first, it also pauses when the goal is done.</p>' : ''}`;
  } else if (p === 'wfsel') b = '';
  if (p === 'what' && x.k === 'task') b += `<div class="jrow"><span class="jw">Workflow</span>${jsel('jb-wf', JWF.map(([k, h]) => [k, `${k} · ${h}`]), x.wf, 'Workflow')}</div>` + wfLine(m, x.wf);
  return `<div class="jedit" data-uc="jb-editor">${b}<div class="acts"><span class="grow"></span><button class="btn btn-quiet btn-sm" data-act="jb-edit-done" data-uc="jb-edit-done">Done</button></div></div>`;
}
function jobMore(m, r) {
  if (!S.jbMore) return `<button class="linkbtn jmore-t" data-act="jb-more" data-uc="jb-more">More settings</button>`;
  const x = r.what;
  const agent = x.k === 'task'
    ? `<label class="prow2"><span>Agent</span>${jsel('jb-agent', [['', `Like the workspace · ${m.agents.main}`], ...JAGENTS.map((a) => [a, a])], x.agent || '', 'Agent')}</label><label class="prow2"><span>Effort</span>${jsel('jb-effort', [['', 'Like the workspace · medium'], ...JEFFORT.map((e) => [e, e])], x.effort || '', 'Effort')}</label>`
    : `<p class="soft small">Answered by this goal’s manager, on ${esc(m.agents.main)}.</p>`;
  return `<div class="jmore"><label class="fl" for="jb-name">Name</label><input class="inp" id="jb-name" value="${esc(r.t)}" data-bind="jb-name" data-uc="jb-name" autocomplete="off">${agent}<p class="soft small jobmap">${x.k === 'task' ? `In cezar: an automation in ${esc(x.proj === '*' ? 'each project it watches' : x.proj)}${r.goal ? ', linked to this goal' : ''}. Its runs are tasks${wfLight(x) ? ' with no agent, so they show only here' : ' in the task panel'}.` : 'In cezar: a saved prompt of the manager (a manager job), run as its own turn.'} Reports land in ${r.goal && r.goal !== '__new' ? 'this goal’s chat' : 'the workspace chat'}.</p>${rtRaw(r)}<button class="linkbtn" data-act="jb-more" data-uc="jb-less">Fewer settings</button></div>`;
}
/* Where a run's result went, and a way to open it (2 Dec). */
function runDest(m, r, x, st) {
  const t = x.task && m.tasks[x.task];
  if (t) return { label: `Task · ${t.t}`, html: '' };
  const g = G(m, rgid(r)); const where = r.goal ? `“${g ? g.title : ''}”` : 'the workspace chat';
  const prs = ((x.why || x.text || x.result || '').match(/#(\d{3,5})/g) || []).map((s) => s.slice(1));
  const prHtml = prs.map((n) => (m.prs[n] ? prChip(m.prs[n]) : `<button class="chip-ref t-neutral" data-act="toast" data-v="In cezar this opens #${n} on GitHub." data-uc="run-pr-${n}">#${n} ${I('ext', 's12')}</button>`)).join(' ');
  if (['cancelled', 'queued', 'running'].includes(st)) return { label: st === 'cancelled' ? 'Nothing posted' : '', html: prHtml };
  const msg = x.msg && g && g.chat.find((c) => c.id === x.msg) ? x.msg : (g && (g.chat.slice().reverse().find((c) => c.rec === r.id && x.at && x.at.endsWith(c.at)) || {}).id);
  const posted = r.rep === 'every' || (r.rep === 'fail' && st === 'failed');
  if (!posted) return { label: prs.length ? `Opened ${prs.map((n) => '#' + n).join(', ')}` : r.rep === 'silent' ? 'Not posted · silent' : 'Not posted · reports only failures', html: `${prHtml}${prHtml ? ' ' : ''}<span class="soft small">${r.rep === 'silent' ? 'This routine stays silent; the result is only here.' : 'It reports only failures; the result is only here.'}</span>` };
  return { label: `Posted in ${where}${prs.length ? ' · ' + prs.map((n) => '#' + n).join(', ') : ''}`, html: `${prHtml}${prHtml ? ' ' : ''}${msg ? `<button class="btn btn-quiet btn-sm" data-act="run-msg" data-v="${rgid(r)}|${msg}" data-uc="run-msg">Open it in ${esc(where)} ${I('chev', 's12')}</button>` : `<span class="soft small">Posted in ${esc(where)}, earlier than its chat shows.</span>`}` };
}
function jobHistory(m, r) {
  const runs = r.runs.slice(0, 8).map(runOf);
  const rows = runs.map((x, i) => {
    const st = runState(m, x); const open = S.jbRun === i;
    const t = x.task && m.tasks[x.task];
    const d = runDest(m, r, x, st);
    return `<div class="jrun ${open ? 'open' : ''}"><button class="jrun-h" data-act="jb-runopen" data-v="${i}" data-uc="jb-run-${i}"><span class="dot ${RUNDOT[st]}" title="${esc(OST[st] || '')}"></span><span class="soft tm">${esc(x.at || '')}</span><span class="grow"><span class="jr-t">${esc(t && st === 'running' ? t.summary : x.text)}</span><span class="jr-d soft">${esc(d.label)}</span></span>${x.by ? '<span class="soft small">by you</span>' : ''}${I(t ? 'chev' : open ? 'up' : 'down', 's14 soft')}</button>${open && !t ? `<div class="jrun-b">${x.why ? `<p>${esc(x.why)}</p>` : `<p class="jr-res">${esc(x.result || x.text)}</p>`}<p class="jr-dest">${d.html}</p></div>` : ''}</div>`;
  }).join('');
  const strip = r.hist ? `<p class="kick">The last ${Math.min(30, r.hist.length)} runs · ${recCount(m, r).toLocaleString('en')} since ${esc(r.since)}</p>${streak(r.hist)}` : r.week ? `<p class="kick">${esc(rtWeekLine(r))}</p>${rtStrip(r, 30)}` : '';
  const all = r.match && goalTasks(m, r.goal).length > 8 ? `<button class="linkbtn" data-act="rec-all" data-id="${r.id}" data-uc="dr-all">See every run</button>` : '';
  return `<div class="jhist"><h4>Runs ${legendBtn('runs')}</h4>${strip}${rows || '<p class="soft small">Not run yet.</p>'}${all}</div>`;
}
function jobPage(m, r, isNew) {
  ensureJob(m, r);
  const g = m.goals[r.goal];
  const head = `<p class="kick">${isNew ? 'New routine' : 'Routine'}</p><h3>${esc(r.t)}</h3>${rtFacts(m, r, isNew)}`;
  const sentence = jobSentence(m, r) + jobEditor(m, r);
  if (isNew) return `${head}${sentence}${jobMore(m, r)}<div class="acts gap"><button class="btn btn-primary btn-sm" data-act="jb-create" data-uc="jb-create">Add the routine</button><button class="tbtn" data-act="jb-cancel" data-uc="jb-cancel">Cancel</button></div>`;
  const off = g && g.done;
  const en = S.armed === 'jben:' + r.id;
  const status = `<p class="sub jstat">${off ? 'Paused with the goal. Reopening the goal offers to resume it.' : r.pending ? `Off until you say yes. <button class="btn btn-primary btn-sm ${en ? 'armed' : ''}" data-act="jb-enable" data-uc="jb-enable">${en ? 'Press again to turn it on' : 'Turn on'}</button>` : r.ended ? esc(r.ended) : r.on ? `Next run: ${esc(lc(nextText(r)))}` : 'Paused'}</p>`;
  const del = S.armed === 'jbdel:' + r.id;
  const ctl = off || r.pending ? '' : `<div class="acts gap jctl"><button class="switch" role="switch" aria-checked="${r.on}" aria-label="On or paused" data-act="rec-toggle" data-id="${r.id}" data-uc="jb-toggle"><span class="track"></span></button><span class="muted">${r.on ? 'On' : 'Paused'}</span><span class="grow"></span><button class="btn btn-quiet btn-sm" data-act="jb-run" data-uc="jb-run">${I('play', 's14')}Run now</button><button class="btn btn-quiet btn-sm ${del ? 'armed danger' : ''}" data-act="jb-delete" data-uc="jb-delete">${del ? 'Press again to delete' : 'Delete'}</button></div>`;
  return `<div class="${off ? 'joff' : ''}">${head}${status}${rtAttnBox(m, r)}${sentence}${ctl}${r.posts ? `<p class="lead">${esc(r.posts)}</p>` : ''}${r.kept ? keptBlock(r.kept) : ''}${jobHistory(m, r)}${jobMore(m, r)}</div>`;
}
function newJobDraft(m, g) {
  return { id: 'draft', goal: g ? g.id : '__mk', t: 'New routine', runs: [], on: true, count: 0, when: { k: 'weekdays', at: '09:00' }, what: { k: 'ask', prompt: '' }, rep: 'fail', until: { k: 'goal' } };
}
function jbCur(m) {
  const ref = S.drawer[S.drawer.length - 1] || ''; const [k, id] = ref.split(':');
  if (S.view === 'newgoal' && S.ng && S.ng.jf != null) return S.ng.jobs[S.ng.jf];
  if (k === 'jobnew') return S.jbDraft;
  return k === 'rec' ? m.recs[id] : null;
}

/* runs */
const ASK_RESULT = { watch2318: 'Checked #2318: 14 of 14 checks pass and the approval stands. Nothing changed since the last run.', brief: 'Two meetings today, five open action items. Nothing is overdue.' };
const WF_RESULT = { 'review-pr': 'Reviewed the newest request: clean.', 'nightly-tests': 'All 212 tests passed.', 'smoke-check': '38 checks passed.', 'fix-ci': 'CI is green; nothing to fix.', 'dependency-updates': 'Opened 3 small updates.', 'release-notes': 'Drafted the notes from 6 merged pull requests.', 'quick-task': 'Done. Nothing needed changing.' };
function jobRun(m, r, byYou) {
  ensureJob(m, r);
  const x = r.what; const run = { at: `Today ${now()}`, st: 'running', text: 'Running', by: !!byYou, ago: 0 };
  r.runs.unshift(run); r.count++; r.last = `${now()} · running`;
  let tid = null;
  if (x.k === 'task' && !wfLight(x) && r.goal) {
    tid = 'jt' + (++W.seq); run.task = tid;
    task(m, tid, { goal: r.goal, t: `${r.t} · ${now()}`, st: 'running', at: now(), proj: x.proj === '*' ? (m.goals[r.goal].projects[0] || m.projects[0][0]) : x.proj, summary: `Started by the job “${r.t}”.`, wf: x.wf, log: [`$ ${x.wf}${x.skill ? ' --skill ' + x.skill : ''}`, `agent: ${x.agent || m.agents.main} · ${x.effort || 'medium'}`] });
  }
  later(x.k === 'ask' ? 2200 : 4200, () => {
    const res = x.k === 'ask' ? ASK_RESULT[r.id] || `Done: ${cut(x.prompt, 80)}` : WF_RESULT[x.wf] || 'Done.';
    run.st = 'done'; run.text = res; run.result = res; r.last = `${now()} · ${lc(res)}`;
    if (tid && m.tasks[tid]) { const t = m.tasks[tid]; t.st = 'done'; t.at = now(); t.summary = res; t.log.push(res); }
    if (r.hist) r.hist.unshift('p'); if (r.total) r.total++; if (r.week) { r.week.runs++; r.week.done++; }
    if (r.rep === 'every') post(m, rgid(r), tid ? { who: 'task', task: tid, text: res } : { who: 'rec', rec: r.id, text: res });
    if (r.rep === 'every') { const gg = G(m, rgid(r)); if (gg) run.msg = gg.chat[gg.chat.length - 1].id; }
    else if (byYou) toast(r.rep === 'silent' ? 'The run passed. This job stays silent; the result is in its runs.' : 'The run passed. This job reports only failures; the result is in its runs.');
    if (r.until.k === 'runs' && r.count >= r.until.n && r.on) { r.on = false; r.ended = `Stopped after ${r.until.n} ${r.until.n === 1 ? 'run' : 'runs'}, as set.`; post(m, rgid(r), { who: 'quiet', text: `“${r.t}” ran ${r.until.n === 1 ? 'once' : r.until.n + ' times'}, as set, and stopped.` }); }
    syncJob(r);
  });
}

/* reopening a goal asks before its jobs run again */
function jobsOnReopen(m, g) {
  const js = goalRecs(m, g.id).filter((r) => r.pausedWithGoal);
  if (!js.length) return;
  later(500, () => ask(m, g.id, { id: 'rj' + (++W.seq), kind: 'go', q: js.length === 1 ? `Turn “${js[0].t}” back on?` : `Turn its ${js.length} jobs back on?`, why: `${js.length === 1 ? 'It' : 'They'} paused when the goal closed. ${js.map((r) => `${r.t}: ${lc(whenText(r.when))}.`).join(' ')}`, yes: js.length === 1 ? 'Turn it back on' : 'Turn them back on', alt: 'Keep paused', h: 'resumeJobs', jobs: js.map((r) => r.id) }));
}
H.resumeJobs = (m, d) => { d.jobs.forEach((id) => { const r = m.recs[id]; if (r) { r.on = true; r.pausedWithGoal = false; syncJob(r); } }); later(500, () => post(m, d.goal, { who: 'mgr', text: d.jobs.length === 1 ? 'Back on. It runs at its usual time.' : 'Back on. They run at their usual times.' })); S.flags.jobsResumed = true; };
H.resumeJobsAlt = (m, d) => { d.jobs.forEach((id) => { const r = m.recs[id]; if (r) r.pausedWithGoal = false; }); later(500, () => post(m, d.goal, { who: 'mgr', text: 'They stay paused. Turn one on from its page when you need it.' })); };

function jbAct(a, el, m) {
  const r = jbCur(m); const v = el.dataset && el.dataset.v;
  if (a === 'jb-new') { const g = S.view === 'goal' ? m.goals[S.goal] : (el.dataset && el.dataset.v && m.goals[el.dataset.v]) || null; S.jbDraft = newJobDraft(m, g); openDrawer('jobnew:' + (g ? g.id : '__ws')); S.jbEdit = 'prompt'; setTimeout(() => { const i = $('#jb-prompt'); if (i) i.focus(); }, 30); return true; }
  if (!r) return false;
  const isNew = r === S.jbDraft || !!r.ngDraft;
  const touch = () => { if (isNew) { if (!r.named) r.t = jobName(r); } else { S.flags.jobEdited = true; } syncJob(r); };
  switch (a) {
    case 'jb-edit': S.jbEdit = S.jbEdit === v ? null : v; S.jbErr = ''; if (v === 'prompt') setTimeout(() => { const i = $('#jb-prompt'); if (i) i.focus(); }, 30); break;
    case 'jb-edit-done': S.jbEdit = null; S.jbErr = ''; touch(); if (!isNew) post(m, rgid(r), { who: 'quiet', text: `You changed “${r.t}”: ${lc(r.how)}, ${r.rep === 'silent' ? 'silent' : 'reports ' + JREP[r.rep][0]}.` }); break;
    case 'jb-when': {
      const at = r.when.at || '09:00';
      r.when = { every: { k: 'every', n: 60 }, daily: { k: 'daily', at }, weekdays: { k: 'weekdays', at }, weekly: { k: 'weekly', day: 'Monday', at }, once: { k: 'once', date: JDATES[0], at }, event: { k: 'event', ev: 'review' } }[v];
      touch(); break;
    }
    case 'jb-ev': r.when = { k: 'event', ev: v, poll: 5, user: v === 'pr-by' ? JUSERS[0] : undefined }; touch(); break;
    case 'jb-what': if (v === r.what.k) break; r.what = v === 'ask' ? { k: 'ask', prompt: '' } : { k: 'task', proj: (jobProjects(m, r)[0] || m.projects[0][0]), wf: 'quick-task', skill: '' }; if (v === 'ask') S.jbEdit = 'prompt'; touch(); break;
    case 'jb-skill': r.what.skill = v === 'none' ? '' : v; touch(); break;
    case 'jb-rep': r.rep = v; touch(); break;
    case 'jb-until': r.until = v === 'goal' ? { k: 'goal' } : v === 'date' ? { k: 'date', date: JDATES[4] } : { k: 'runs', n: 10 }; if (!isNew && r.ended) { r.ended = ''; } touch(); break;
    case 'jb-more': S.jbMore = !S.jbMore; break;
    case 'jb-runopen': { const run = runOf(r.runs[+v]); const t = run.task && m.tasks[run.task]; if (t && r.goal) { S.drawer = []; go('goal', m.id, r.goal); S.tab = t.id; S.flags.jobRunOpened = true; } else S.jbRun = S.jbRun === +v ? null : +v; break; }
    case 'jb-run': if (!r.on && !r.ended) toast('Paused jobs can still run by hand.'); jobRun(m, r, true); S.flags.jobRanNow = true; break;
    case 'jb-enable':
      if (S.armed !== 'jben:' + r.id) { armFor('jben:' + r.id); break; }
      S.armed = null; if (m.decs[r.id] && m.decs[r.id].state === 'open') decide(m, m.decs[r.id]);
      r.pending = false; r.on = true; syncJob(r); post(m, rgid(r), { who: 'quiet', text: `You turned on “${r.t}”. ${r.how}.` }); S.flags.routineEnabled = true; break;
    case 'jb-delete':
      if (S.armed !== 'jbdel:' + r.id) { armFor('jbdel:' + r.id); break; }
      S.armed = null; delete m.recs[r.id]; S.drawer = [];
      if (m.decs[r.id] && m.decs[r.id].state === 'open') { m.decs[r.id].state = 'done'; m.decs[r.id].answer = 'Job deleted'; }
      post(m, rgid(r), { who: 'quiet', text: `You deleted the routine “${r.t}”. Its past runs stay in All tasks.` }); S.flags.jobDeleted = true; break;
    case 'jb-cancel': S.drawer = []; S.jbDraft = null; S.jbEdit = null; break;
    case 'jb-create': {
      if (r.what.k === 'ask' && !(r.what.prompt || '').trim()) { S.jbEdit = 'prompt'; S.jbErr = 'Write what the manager should do each time.'; break; }
      if (!r.goal || r.goal === '__mk') r.goal = goalForRoutine(m, Object.assign({}, r, { what: r.what }));
      const g = m.goals[r.goal]; const id = 'j' + (++W.seq);
      const nr = rec(m, id, Object.assign({}, r, { id, last: 'Not run yet', runs: [], pending: true, on: false })); delete nr.named; ensureJob(m, nr); syncJob(nr);
      S.jbDraft = null; S.jbEdit = null; S.jbMore = false; openDrawer('rec:' + id);
      post(m, rgid(nr), { who: 'quiet', text: `Added a routine: ${nr.t}. ${nr.how}, ${nr.what.k === 'ask' ? 'the manager answers it' : `it runs ${nr.what.wf} in ${projLabel(nr.what.proj)}`}, and ${nr.rep === 'silent' ? 'it stays silent' : 'tells you ' + JREP[nr.rep][0]}. It waits for your yes on its page.` });
      S.flags.jobAdded2 = true; break;
    }
    default: return false;
  }
  return true;
}
function jbChange(a, el, m) {
  const r = jbCur(m); if (!r) return;
  const isNew = r === S.jbDraft || !!r.ngDraft; const val = el.value;
  if (a === 'jb-every') r.when.n = +val;
  if (a === 'jb-user') r.when.user = val;
  if (a === 'jb-goal') { const was = r.goal; r.goal = val || '__mk'; if (r.goal === '__mk' && r.id !== 'draft') { r.goal = goalForRoutine(m, r); } if (!isNew && was !== r.goal) { post(m, rgid(r), { who: 'quiet', text: `“${r.t}” now serves ${r.goal ? '“' + m.goals[r.goal].title + '”' : 'the workspace itself'}.` }); S.flags.routineMoved = true; } }
  if (a === 'jb-at') r.when.at = val || r.when.at;
  if (a === 'jb-day') r.when.day = val;
  if (a === 'jb-date') r.when.date = val;
  if (a === 'jb-proj') r.what.proj = val;
  if (a === 'jb-wf') r.what.wf = val;
  if (a === 'jb-udate') r.until.date = val;
  if (a === 'jb-uruns') r.until.n = +val;
  if (a === 'jb-agent') r.what.agent = val;
  if (a === 'jb-effort') r.what.effort = val;
  if (isNew && !r.named) r.t = jobName(r);
  if (!isNew) S.flags.jobEdited = true;
  syncJob(r);
}
function jbInput(b, el, m) {
  const r = jbCur(m); if (!r) return;
  if (b === 'jb-prompt') { r.what.prompt = el.value; if (S.jbErr) { S.jbErr = ''; const e = el.parentNode.querySelector('.ferr'); if (e) e.remove(); } if ((r === S.jbDraft || r.ngDraft) && !r.named) r.t = jobName(r); }
  if (b === 'jb-name') { r.t = el.value || r.t; r.named = true; }
}
