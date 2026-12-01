/* ============================== round 5 (30 Nov): first run, new goal, workspace overview ============================== */
/* Made-up repositories: owner and HEAD branch, for the first run's project list and the workspace's name. */
const REPO = { storefront: ['northwind', 'main'], 'orders-api': ['northwind', 'main'], 'mobile-app': ['northwind', 'develop'], 'docs-site': ['northwind', 'main'], 'billing-api': ['ledgerly', 'trunk'], 'admin-web': ['ledgerly', 'main'], 'payments-ui': ['', 'main'], 'design-tokens': ['tokenworks', 'main'], 'new-project': ['', 'main'] };
const repoOf = (p) => REPO[p] || ['', 'main'];
const branchesOf = (p) => [...new Set([repoOf(p)[1], 'main', 'develop', 'release/2.4'])];
/* One repository names the workspace after itself; several from one owner name it after the owner (comment 5). */
function wsNameFor(projects) {
  if (!projects.length) return 'My work';
  if (projects.length === 1) return projects[0];
  const n = {}; projects.forEach((p) => { const o = repoOf(p)[0]; if (o) n[o] = (n[o] || 0) + 1; });
  const top = Object.keys(n).sort((a, b) => n[b] - n[a])[0];
  return top && n[top] >= 2 ? top : projects[0];
}
function wsNameWhy(projects) {
  if (projects.length === 1) return 'from the repository';
  const nm = wsNameFor(projects);
  return projects.every((p) => repoOf(p)[0] === nm) ? 'from the repositories’ owner' : nm === projects[0] ? 'from the first repository' : `from the owner of most of them`;
}

/* ---------- first run ---------- */
function firstState() {
  const f = S.first || (S.first = { text: '', projects: ['storefront'], extra: [] });
  f.extra = f.extra || []; f.access = f.access || {}; f.branch = f.branch || {};
  return f;
}
function acctOptions() {
  const out = [];
  AGX.forEach(([k, n]) => { const a = agentsOf()[k]; if (a.st === 'signed-in') a.accts.forEach((x) => out.push([`${k}:${x.n}`, `${n} · ${x.n}`, x.def])); });
  return out;
}
function agentSelect(f) {
  const opts = acctOptions(); if (!opts.length) return '';
  const def = (opts.find((o) => o[2]) || opts[0])[0];
  if (!f.agentPicked || !opts.some((o) => o[0] === f.agent)) f.agent = def;
  return `<label class="fr-using" data-uc="fr-using">${I('bot', 's14')}<select class="fr-agent" data-act-change="fr-agent" data-uc="fr-agent" aria-label="Agent and account">${opts.map(([v, l]) => `<option value="${esc(v)}" ${v === f.agent ? 'selected' : ''}>${esc(l)}</option>`).join('')}<optgroup label="──────────"><option value="add">Add an account…</option><option value="manage">Manage agents…</option></optgroup></select></label>`;
}
function projRow(f, p) {
  const on = f.projects.includes(p); const [own, head] = repoOf(p);
  const acc = f.access[p] || 'write'; const br = f.branch[p] || head;
  const ctl = on ? `<span class="seg" role="group" aria-label="Access to ${esc(p)}"><button aria-pressed="${acc === 'read'}" data-act="first-acc" data-id="${p}" data-v="read" data-uc="first-read-${p}">Read</button><button aria-pressed="${acc === 'write'}" data-act="first-acc" data-id="${p}" data-v="write" data-uc="first-write-${p}">Write</button></span><select class="sel fr-br" data-act-change="first-branch" data-id="${p}" data-uc="first-branch-${p}" aria-label="Branch of ${esc(p)}">${branchesOf(p).map((b) => `<option value="${esc(b)}" ${b === br ? 'selected' : ''}>${esc(b)}${b === head ? ' · HEAD' : ''}</option>`).join('')}</select>` : '';
  return `<div class="frp ${on ? 'on' : ''}"><button class="frp-pick" role="checkbox" aria-checked="${on}" data-act="first-proj" data-v="${p}" data-uc="first-proj-${p}"><span class="cbx">${on ? I('check', 's12') : ''}</span><span class="mono"><span class="soft">${own ? esc(own) + '/' : ''}</span>${esc(p)}</span></button><span class="frp-c">${ctl}</span></div>`;
}
function firstRun(phone) {
  const f = firstState();
  if (f.needAgent && !f.agentDone) return agentStep(phone);
  const all = ALLKNOWN.concat(f.extra);
  const steps = f.needAgent ? `<ol class="fr-steps"><li class="done"><span>${I('check', 's12')}</span>Agent</li><li aria-current="step"><span>2</span>Goal</li></ol>` : '';
  const nm = f.name || wsNameFor(f.projects);
  const naming = f.projects.length ? (S.frRename ? `<p class="fr-name"><span class="soft">Workspace</span><input class="inp" id="first-name" value="${esc(nm)}" data-bind="first-name" data-enter="first-rename" data-uc="first-name" autocomplete="off" aria-label="Workspace name"><button class="tbtn" data-act="first-rename" data-uc="first-rename-ok">Done</button></p>` : `<p class="fr-name"><span class="soft">Workspace</span><b data-uc="first-ws-name">${esc(nm)}</b><span class="soft">· ${f.name ? 'your name' : esc(wsNameWhy(f.projects))}</span><button class="linkbtn" data-act="first-rename" data-uc="first-rename">Rename</button></p>`) : '';
  const box = `<div class="frc" data-uc="first-box"><textarea id="first-input" rows="${phone ? 4 : 5}" placeholder="Describe one outcome. For example: Ship the checkout redesign, reviewed and merged" data-bind="first-text" data-enter="first-go" data-uc="first-input">${esc(f.text)}</textarea><div class="frc-f">${agentSelect(f)}<span class="grow"></span><span class="soft small frc-k">Enter to start · Shift+Enter for a new line</span><button class="btn btn-primary btn-sm frc-go" data-act="first-go" data-uc="first-go" aria-label="Start">Start ${I('send', 's14')}</button></div></div>`;
  const list = `<div class="frps" role="group" aria-label="Projects">${all.map((p) => projRow(f, p)).join('')}<div class="frp add"><span class="anchor"><button class="tbtn" data-act="addproj-menu" data-uc="first-add-project" aria-haspopup="menu" aria-expanded="${S.menu === 'addproj'}">${I('plus', 's12')}Add project</button>${S.menu === 'addproj' ? addProjMenu() : ''}</span><span class="grow"></span><span class="soft small">Write lets goals change code; read only lets them look and propose.</span></div></div>`;
  return `<div class="scroll firstrun" data-keep="first"><div class="fr-in">${steps}<h2>What should cezar work on first?</h2><p class="lead">It becomes your first goal, with a chat of its own.</p>${f.note ? `<p class="fr-note">${esc(f.note)}</p>` : ''}${box}<p class="fr-l">Projects <span class="cnt">${f.projects.length} picked</span></p>${list}${naming}${S.firstErr ? `<p class="err">${esc(S.firstErr)}</p>` : ''}</div></div>`;
}
function usingLine() { return agentSelect(firstState()); }
function startFirst(text) {
  const f = firstState(); const t = (text || f.text || '').trim();
  if (!t) { S.firstErr = 'Describe the goal in a few words first.'; return; }
  if (!f.projects.length) { S.firstErr = 'Pick at least one project.'; return; }
  const [ak, an] = (f.agent || 'claude:Work').split(':'); const agent = (AGX.find((x) => x[0] === ak) || AGX[0])[1];
  const name = f.name || wsNameFor(f.projects);
  const m = mgr('w' + (++W.seq), { name, role: `Works on ${f.projects.join(', ')}`, color: '#2d2443', projects: f.projects.map((p) => [p, f.access[p] || 'write']), branches: Object.fromEntries(f.projects.map((p) => [p, f.branch[p] || repoOf(p)[1]])), agents: { main: agent === 'Codex' ? 'Codex · gpt-5.5' : 'Claude Code · Opus 5.5', mainAcct: an || 'Work', backup: '', backupAcct: '' }, checked: now(), rules: [['Never merge, turn on a job or write through a connector without me.', 'lock']] });
  say(m.ws, { who: 'day', text: 'Today' });
  say(m.ws, { who: 'mgr', at: now(), text: `Made this workspace for ${f.projects.map((p) => `${p} (${m.branches[p]}, ${(f.access[p] || 'write') === 'read' ? 'read only' : 'write'})`).join(', ')}. Your first goal has its own chat; I am starting on it now.` });
  S.mgr = m.id; S.firstErr = ''; S.flags.firstGoal = true; S.frRename = false;
  startGoal(m, t);
}
function firstAct(a, el) {
  const f = firstState(); const v = el.dataset.v, id = el.dataset.id;
  if (a === 'first-acc') { f.access[id] = v; S.flags.firstAccess = true; return true; }
  if (a === 'first-rename') { S.frRename = !S.frRename; if (S.frRename) setTimeout(() => { const i = $('#first-name'); if (i) { i.focus(); i.select(); } }, 30); return true; }
  return false;
}
function firstChange(a, el) {
  const f = firstState();
  if (a === 'first-branch') { f.branch[el.dataset.id] = el.value; S.flags.firstBranch = true; return true; }
  if (a === 'fr-agent') {
    if (el.value === 'add') { const k = (f.agent || 'claude').split(':')[0]; openSignin(k, { add: true }); return true; }
    if (el.value === 'manage') { act({ dataset: { act: 'gsettings', v: 'agents' } }); return true; }
    f.agent = el.value; f.agentPicked = true; S.flags.firstAgentPicked = true; return true;
  }
  return false;
}

/* ---------- new goal (comment 1): its own definition flow, not the workspace chat ---------- */
function ngState(m) { return S.ng || (S.ng = { title: '', outcome: '', kind: 'once', projects: m.projects.filter((p) => p[1] === 'write').slice(0, 3).map((p) => p[0]), jobs: [], jf: null, err: {} }); }
function ngJobLine(r) { return `${whenText(r.when)} → ${r.what.k === 'ask' ? `ask the manager${r.what.prompt ? ` “${cut(r.what.prompt, 40)}”` : ''}` : `run ${r.what.wf} in ${projLabel(r.what.proj)}`} → ${r.rep === 'silent' ? 'silent' : 'tell me ' + JREP[r.rep][0]} → until ${r.until.k === 'goal' ? 'the goal is done' : r.until.k === 'date' ? r.until.date : r.until.n + ' runs'}`; }
function newGoalPage(phone) {
  const m = M(); const s = ngState(m); const e = s.err || {};
  const jobs = s.jobs.map((r, i) => s.jf === i
    ? `<div class="ngj on">${jobSentence(m, r)}${jobEditor(m, r)}<div class="acts"><button class="tbtn" data-act="ng-job-done" data-uc="ng-job-done">Done with this job</button><span class="grow"></span><button class="tbtn" data-act="ng-job-del" data-v="${i}" data-uc="ng-job-del-${i}">Remove</button></div></div>`
    : `<div class="ngj"><span class="soft">${I('repeat', 's14')}</span><button class="linkbtn grow ngj-l" data-act="ng-job-edit" data-v="${i}" data-uc="ng-job-${i}">${esc(ngJobLine(r))}</button><button class="iconbtn" data-act="ng-job-del" data-v="${i}" aria-label="Remove this job" data-uc="ng-job-del-${i}">${I('x', 's12')}</button></div>`).join('');
  const kinds = `<span class="seg" role="radiogroup" aria-label="Kind"><button role="radio" aria-checked="${s.kind === 'once'}" aria-pressed="${s.kind === 'once'}" data-act="ng-kind" data-v="once" data-uc="ng-kind-once">${I('target', 's12')}One-off</button><button role="radio" aria-checked="${s.kind === 'ongoing'}" aria-pressed="${s.kind === 'ongoing'}" data-act="ng-kind" data-v="ongoing" data-uc="ng-kind-ongoing">${I('repeat', 's12')}Recurring</button></span>`;
  const projs = m.projects.map(([p, a]) => `<button class="chipbtn ${s.projects.includes(p) ? 'on' : ''}" aria-pressed="${s.projects.includes(p)}" data-act="ng-proj" data-v="${p}" data-uc="ng-proj-${p}"><span class="mono">${esc(p)}</span>${a === 'read' ? '<span class="soft">· read</span>' : ''}</button>`).join('');
  return `<div class="scroll ngp" data-keep="ng-${m.id}"><div class="ng-in"><p class="kick">New goal · in ${esc(m.name)}</p><h2>What do you want done?</h2><p class="lead">A goal gets its own chat, tasks and jobs. Its manager plans the work and asks you when it needs to.</p>
  <label class="fl" for="ng-title">Goal</label><input class="inp ${e.title ? 'bad' : ''}" id="ng-title" value="${esc(s.title)}" placeholder="e.g. Make search faster" data-bind="ng-title" data-uc="ng-title" autocomplete="off" ${e.title ? 'aria-invalid="true"' : ''}>${e.title ? `<p class="ferr" id="ng-err-title">${esc(e.title)}</p>` : ''}
  <label class="fl" for="ng-outcome">Done when <span class="soft">· optional</span></label><textarea class="inp ng-out" id="ng-outcome" rows="2" placeholder="e.g. Search answers in under 300 ms at p95 for a whole day" data-bind="ng-outcome" data-uc="ng-outcome">${esc(s.outcome)}</textarea>
  <div class="ng-two"><div><span class="fl">Kind</span>${kinds}</div></div>
  <span class="fl">Projects</span><div class="fc-sug">${projs}</div>${e.projects ? `<p class="ferr">${esc(e.projects)}</p>` : ''}
  <span class="fl ng-jl">Jobs <span class="soft">· optional${s.kind === 'ongoing' && !s.jobs.length ? ', but a recurring goal usually has one' : ''}</span></span>${jobs}<button class="tbtn addjob" data-act="ng-job-add" data-uc="ng-job-add">${I('plus', 's12')}Add a job</button>
  <div class="acts ng-acts"><button class="btn btn-primary" data-act="ng-create" data-uc="ng-create">Create goal</button><button class="btn btn-ghost" data-act="ng-cancel" data-uc="ng-cancel">Cancel</button></div></div></div>`;
}
function ngAct(a, el, m) {
  const s = ngState(m); const v = el.dataset.v;
  switch (a) {
    case 'ng-kind': s.kind = v; if (v === 'ongoing' && !s.jobs.length) { ngAddJob(m, s); } break;
    case 'ng-proj': { const i = s.projects.indexOf(v); if (i >= 0) s.projects.splice(i, 1); else s.projects.push(v); delete s.err.projects; break; }
    case 'ng-job-add': ngAddJob(m, s); break;
    case 'ng-job-edit': s.jf = +v; S.jbEdit = null; break;
    case 'ng-job-done': { const r = s.jobs[s.jf]; if (r && r.what.k === 'ask' && !(r.what.prompt || '').trim()) { S.jbEdit = 'prompt'; S.jbErr = 'Write what the manager should do each time.'; break; } s.jf = null; S.jbEdit = null; break; }
    case 'ng-job-del': s.jobs.splice(+v, 1); s.jf = null; S.jbEdit = null; break;
    case 'ng-cancel': S.ng = null; go('home'); break;
    case 'ng-create': ngCreate(m, s); break;
    default: return false;
  }
  return true;
}
function ngAddJob(m, s) {
  const r = { id: 'draft', ngDraft: true, goal: '__new', t: 'New job', runs: [], on: true, count: 0, when: { k: 'weekdays', at: '09:00' }, what: { k: 'ask', prompt: '' }, rep: 'fail', until: { k: 'goal' } };
  syncJob(r); s.jobs.push(r); s.jf = s.jobs.length - 1; S.jbEdit = 'prompt'; S.jbErr = '';
  setTimeout(() => { const i = $('#jb-prompt'); if (i) i.focus(); }, 30);
}
function ngCreate(m, s) {
  s.err = {};
  if (!s.title.trim()) s.err.title = 'Say what you want done, in a few words.';
  if (!s.projects.length) s.err.projects = 'Pick at least one project.';
  const bad = s.jobs.findIndex((r) => r.what.k === 'ask' && !(r.what.prompt || '').trim());
  if (bad >= 0) { s.jf = bad; S.jbEdit = 'prompt'; S.jbErr = 'Write what the manager should do each time.'; }
  if (Object.keys(s.err).length || bad >= 0) { setTimeout(() => { const i = $('#proto .ngp .bad, #proto .ngp .ferr'); if (i && i.scrollIntoView) i.scrollIntoView({ block: 'center' }); }, 30); return; }
  const g = startGoal(m, s.title.trim(), { kind: s.kind, purpose: s.outcome.trim(), projects: s.projects.slice() });
  s.jobs.forEach((d) => { const id = 'j' + (++W.seq); const r = rec(m, id, Object.assign({}, d, { id, goal: g.id, last: 'Not run yet', runs: [] })); delete r.ngDraft; delete r.named; ensureJob(m, r); });
  if (s.jobs.length) { g.cadence = whenText(s.jobs[0].when); post(m, g.id, { who: 'quiet', text: `Set up with ${s.jobs.length === 1 ? 'one job' : word(s.jobs.length, true) + ' jobs'}: ${s.jobs.map((r) => r.t).join(', ')}. They are in the task panel.` }); }
  S.ng = null; S.flags.goalDefined = true;
}

function whenFromText(t) {
  const s = t.toLowerCase(); let x;
  if ((x = /every (\d+) hours?/.exec(s))) return { k: 'every', n: Math.min(720, +x[1] * 60) };
  if (/hourly|every hour/.test(s)) return { k: 'every', n: 60 };
  if (/night|nightly/.test(s)) return { k: 'daily', at: '02:00' };
  if (/weekday/.test(s)) return { k: 'weekdays', at: '09:00' };
  if (/morning/.test(s)) return { k: 'weekdays', at: '08:30' };
  if ((x = /every (monday|tuesday|wednesday|thursday|friday|saturday|sunday)/.exec(s)) || /weekly/.test(s)) return { k: 'weekly', day: x ? x[1].charAt(0).toUpperCase() + x[1].slice(1) : 'Monday', at: '09:00' };
  if (/review/.test(s) && /^when/.test(s)) return { k: 'event', ev: 'review', poll: 5 };
  if (/pull request|\bpr\b/.test(s) && /^when/.test(s)) return { k: 'event', ev: 'pr', poll: 5 };
  return { k: 'daily', at: '09:00' };
}
/* ---------- Say it (2 Dec): chat and creation in one line ----------
 * You say what you want; the workspace reads it as a goal, a routine, a one-off task or a question, and shows a
 * short preview to confirm or adjust before anything starts. Questions get their answer right there. */
const IKINDS = [['goal', 'Goal', 'target'], ['routine', 'Routine', 'repeat'], ['task', 'One-off task', 'play'], ['ask', 'Just ask', 'msg']];
const SAY_EX = ['Keep dependencies up to date every night', 'Ship the share relay', 'Review kai-r’s pull requests', 'Bump the date library in storefront', 'What is blocking checkout?'];
function sayKind(text) {
  const t = text.trim(); const s = t.toLowerCase();
  if (/\?$/.test(t) || /^(what|why|how|is|are|did|does|do|can|who|where|which|any)\b/.test(s)) return 'ask';
  if (/\b(every|each|nightly|daily|weekly|hourly|weekdays?)\b/.test(s) || /^(when|whenever)\b/.test(s) || /^review [\w-]+[’']s (prs|pull requests)/.test(s)) return 'routine';
  if (/^(fix|bump|rename|update|upgrade|remove|delete|add|revert|backport|rebase)\b/.test(s) && t.split(/\s+/).length <= 9) return 'task';
  return 'goal';
}
function projIn(m, text) { const s = text.toLowerCase(); const p = m.projects.find(([x]) => s.includes(x)); return (p || m.projects.find((q) => q[1] === 'write') || m.projects[0])[0]; }
function saySpec(m, text, kind) {
  const t = text.trim();
  if (kind === 'goal') return { title: tidyTitle(t), kind: /^(keep|always)\b/i.test(t) ? 'ongoing' : 'once', projects: m.projects.filter((p) => p[1] === 'write').slice(0, 2).map((p) => p[0]) };
  if (kind === 'task') return { title: tidyTitle(t), proj: projIn(m, t), wf: 'quick-task' };
  if (kind === 'routine') {
    const r = newJobDraft(m, null); const by = /^review ([\w-]+)[’']s (?:prs|pull requests)/i.exec(t);
    if (by) { r.when = { k: 'event', ev: 'pr-by', user: by[1], poll: 5 }; r.what = { k: 'task', proj: '*', wf: 'review-pr', skill: 'om-code-review' }; r.rep = 'fail'; }
    else if (/depend|packages?/i.test(t)) { r.when = whenFromText(t); r.what = { k: 'task', proj: projIn(m, t), wf: 'dependency-updates', skill: '' }; r.rep = 'every'; }
    else { r.when = whenFromText(t); r.what = { k: 'ask', prompt: tidyTitle(t.replace(/\b(every (night|day|morning|hour|weekday)|nightly|daily|hourly|weekly)\b/ig, '').replace(/\s+/g, ' ').trim()) }; }
    r.t = by ? `Review ${by[1]}’s pull requests` : /depend/i.test(t) ? 'Nightly dependency updates' : jobName(r); syncJob(r);
    return r;
  }
  return {};
}
function sayAnswer(m, text) {
  const s = text.toLowerCase();
  const g = m.gorder.map((x) => m.goals[x]).find((x) => !x.done && ((x.keys && x.keys.test(s)) || s.split(/\W+/).some((w) => w.length > 4 && x.title.toLowerCase().includes(w))));
  if (g) return { text: `${g.title}: ${g.state}${g.next && !g.done ? ` Next: ${lc(g.next)}.` : ''}`, link: g.id };
  if (/routine|job|automation|schedule/.test(s)) { const n = liveRoutines(m).length; return { text: n ? `${word(n)} routines run here; ${needCount(m) ? needCount(m) + ' need a look' : 'all fine'}. They are on the Routines page.` : 'No routines yet. Say one, like “every night, check dependencies”.' }; }
  return { text: 'Nothing here covers that yet. Say it as something to do, and I will propose a goal or a routine.' };
}
function intentCard(m, c) {
  const k = c.kind; const sp = c.spec || {};
  if (c.state === 'done') return `<div class="icard done" id="m-${c.id}">${I('check-c', 's14')}<span class="grow">${esc(c.result)}</span>${c.link ? `<button class="tbtn" data-act="${c.link[0]}" ${c.link[0] === 'drawer' ? `data-v="${c.link[1]}"` : `data-id="${c.link[1]}"`} data-uc="say-open-${c.id}">Open ${I('chev', 's12')}</button>` : ''}</div>`;
  if (c.state === 'dropped') return `<div class="icard done soft" id="m-${c.id}">Left it. Say it again any time.</div>`;
  const seg = `<span class="seg ikinds" role="radiogroup" aria-label="Make it a">${IKINDS.map(([x, l, ic]) => `<button role="radio" aria-checked="${k === x}" aria-pressed="${k === x}" data-act="say-kind" data-id="${c.id}" data-v="${x}" data-uc="say-kind-${x}">${I(ic, 's12')}${l}</button>`).join('')}</span>`;
  let body = '', yes = '';
  if (k === 'goal') { body = `<p class="ip"><b>${esc(sp.title)}</b></p><p class="soft small">${sp.kind === 'ongoing' ? 'Recurring' : 'One-off'} goal in ${esc(sp.projects.join(', '))}, with its own chat, tasks and routines. Its manager plans the first step and asks you when it needs to.</p>`; yes = 'Start goal'; }
  if (k === 'routine') { body = `<p class="ip"><b>${esc(sp.t)}</b></p><p class="soft small">${esc(plainLine(sp))}. Serves the workspace until you pick a goal.</p>`; yes = S.armed === 'say:' + c.id ? 'Press again to turn it on' : 'Add and turn on'; }
  if (k === 'task') { body = `<p class="ip"><b>${esc(sp.title)}</b></p><p class="soft small">One task, <span class="mono">${esc(sp.wf)}</span> in <span class="mono">${esc(sp.proj)}</span>, filed under Quick tasks. It ends at review, as usual.</p>`; yes = 'Start task'; }
  const adjust = k === 'ask' ? '' : `<button class="btn btn-quiet btn-sm" data-act="say-adjust" data-id="${c.id}" data-uc="say-adjust">Adjust</button>`;
  return `<div class="icard" id="m-${c.id}" data-uc="say-card"><p class="ik">I’d make this a</p>${seg}${body}<div class="acts">${k === 'ask' ? '' : `<button class="btn btn-primary btn-sm ${S.armed === 'say:' + c.id ? 'armed' : ''}" data-act="say-yes" data-id="${c.id}" data-uc="say-yes">${yes}</button>`}${adjust}<button class="tbtn" data-act="say-drop" data-id="${c.id}" data-uc="say-drop">Not now</button></div></div>`;
}
function quickGoal(m) {
  if (m.quickGoal && m.goals[m.quickGoal]) return m.goals[m.quickGoal];
  const g = newGoal(m, 'Quick tasks', { kind: 'ongoing', steps: null, purpose: 'Small one-off tasks you asked for.', state: 'Holds one-off tasks.', next: '', projects: m.projects.map((p) => p[0]) });
  m.quickGoal = g.id; return g;
}
function sayAct(a, el, m) {
  const sv = S.say || (S.say = { text: '' }); const id = el.dataset.id, v = el.dataset.v;
  const c = id ? m.ws.chat.find((x) => x.id === id) : null;
  switch (a) {
    case 'say-ex': sv.text = SAY_EX[+v]; setTimeout(() => { const i = $('#ws-input'); if (i) i.focus(); }, 30); return true;
    case 'say-go': {
      const t = sv.text.trim(); if (!t) return true;
      sv.text = ''; S.flags.saySaid = true;
      post(m, '__ws', { who: 'you', text: t });
      const k = sayRoute(m, t);
      if (k === 'chat') { S.flags.sayAsked = true; wsHandle(m, t); return true; }
      later(450, () => post(m, '__ws', { who: 'intent', kind: k, text: t, spec: saySpec(m, t, k), state: 'open' }));
      return true;
    }
    case 'say-kind': if (!c || c.state !== 'open') return true; if (v === 'ask') { c.state = 'dropped'; wsHandle(m, c.text); S.flags.sayAsked = true; return true; } c.kind = v; c.spec = saySpec(m, c.text, v); S.armed = null; return true;
    case 'say-drop': if (c) c.state = 'dropped'; return true;
    case 'say-adjust': {
      if (!c) return true;
      if (c.kind === 'goal') { S.ng = null; const s = ngState(m); s.title = c.spec.title; s.kind = c.spec.kind; s.projects = c.spec.projects.slice(); c.state = 'dropped'; go('newgoal'); return true; }
      if (c.kind === 'routine') { S.jbDraft = JSON.parse(JSON.stringify(c.spec)); syncJob(S.jbDraft); c.state = 'dropped'; openDrawer('jobnew:__ws'); return true; }
      if (c.kind === 'task') { const ps = m.projects.filter((p) => p[1] === 'write').map((p) => p[0]); c.spec.proj = ps[(ps.indexOf(c.spec.proj) + 1) % ps.length]; toast(`It would run in ${c.spec.proj}. Adjust again to pick another project.`); return true; }
      return true;
    }
    case 'say-yes': {
      if (!c || c.state !== 'open') return true;
      if (c.kind === 'goal') { const g = startGoal(m, c.spec.title, { kind: c.spec.kind, projects: c.spec.projects }); go('home'); c.state = 'done'; c.result = `Started the goal “${g.title}”. It has its own chat now.`; c.link = ['goal', g.id]; S.flags.sayGoal = true; return true; }
      if (c.kind === 'routine') {
        if (S.armed !== 'say:' + c.id) { armFor('say:' + c.id); return true; }
        S.armed = null; const nid = 'j' + (++W.seq); const r = rec(m, nid, Object.assign(JSON.parse(JSON.stringify(c.spec)), { id: nid, on: true, pending: false, last: 'Not run yet', runs: [] })); ensureJob(m, r);
        c.state = 'done'; c.result = `Added the routine “${r.t}”, on. ${r.how}.`; c.link = ['drawer', 'rec:' + nid]; S.flags.sayRoutine = true; return true;
      }
      if (c.kind === 'task') {
        const g = quickGoal(m); const tid = 'qt' + (++W.seq);
        task(m, tid, { goal: g.id, t: c.spec.title, st: 'running', at: now(), proj: c.spec.proj, wf: c.spec.wf, summary: 'Started from the workspace.', log: [`$ ${c.spec.wf} in ${c.spec.proj}`] });
        later(5000, () => { const t = m.tasks[tid]; if (t && t.st === 'running') { t.st = 'done'; t.at = now(); t.summary = 'Done: one small change, ready for your review.'; post(m, '__ws', { who: 'mgr', text: `“${t.t}” is done and ready for your review.`, link: g.id }); } });
        c.state = 'done'; c.result = `Started the task “${c.spec.title}” in ${c.spec.proj}.`; c.link = ['goal', g.id]; S.flags.sayTask = true; return true;
      }
      return true;
    }
    default: return false;
  }
}
function wsThread(m) {
  const chat = m.ws.chat.filter((c) => c.who !== 'day');
  let i = -1; chat.forEach((c, k) => { if (c.who === 'you') i = k; });
  const recent = i >= 0 ? chat.slice(i) : chat.slice(-1);
  const earlier = m.ws.chat.length - recent.length;
  return { recent, earlier };
}
/* ---------- the workspace page (2 Dec, round 2): only what the workspace level adds ----------
 * Goals live in the sidebar and keep their own state; the workspace page does not repeat them. It says what changed
 * since you last looked and what needs you (a line each), takes the next thing you want, and reaches settings.
 * Two directions, switchable on the strip: Brief (recommended) and Launcher. */
let WSV = 'brief';
try { WSV = localStorage.getItem('cezar-proto-wsv2') || 'brief'; } catch (e) { WSV = 'brief'; }
if (!['brief', 'launch'].includes(WSV)) WSV = 'brief';
function setWsv(v) { WSV = v; try { localStorage.setItem('cezar-proto-wsv2', v); } catch (e) { /* sandboxed */ } }
const WSVS = [['brief', 'Brief', true], ['launch', 'Launcher', false]];
const wsChatShown = () => S.view === 'home';
function wsvSwitch() {
  return `<div class="protosw" data-uc="wsv-switch"><span class="pt">Prototype</span><span class="soft">The workspace page as</span><span class="seg">${WSVS.map(([k, l, r]) => `<button aria-pressed="${WSV === k}" data-act="wsv" data-v="${k}" data-uc="wsv-${k}">${l}${r ? ' ★' : ''}</button>`).join('')}</span><span class="soft small">★ recommended</span></div>`;
}
function sayRoute(m, t) {
  const s = t.toLowerCase();
  const routine = /\b(every|each|nightly|daily|weekly|hourly|weekdays?)\b/.test(s) || /^(when|whenever)\b/.test(s) || /^review [\w-]+[’']s (prs|pull requests)/.test(s);
  if (m.trunk && !routine) return 'chat';
  if (/\b(add|connect|watch|include)\b/.test(s) && /\b(repo|repository|project)\b/.test(s)) return 'chat';
  if (/^(always|never|don['’]?t|do not)\b/i.test(t)) return 'chat';
  if (routine) return 'routine';
  const k = sayKind(t);
  if (k === 'ask') return 'chat';
  if (k === 'task') return 'task';
  if (activeGoals(m).some((gid) => m.goals[gid].keys && m.goals[gid].keys.test(s))) return 'chat';
  return 'goal';
}
const HHMM = /^\d\d:\d\d$/;
function changesSince(m) {
  const since = m.seenAt || ''; const seen = {}; const out = [];
  m.gorder.forEach((gid) => { const g = m.goals[gid]; let today = !g.chat.some((c) => c.who === 'day'); g.chat.forEach((c) => {
    if (c.who === 'day') { today = c.text === 'Today'; return; }
    if (!today || !c.at || !HHMM.test(c.at) || (since && c.at <= since)) return;
    if (c.who === 'task') { const t = m.tasks[c.task]; if (t) seen[t.id] = { gid, at: c.at, k: taskState(t), text: `${t.t}: ${c.text}`, tid: t.id }; }
    else if (c.who === 'change') { const k = m.commits[c.commit]; if (k) out.push({ gid, at: c.at, k: 'landed', text: k.revertOf ? `Reverted ${k.revertOf}` : `Landed on main: ${k.msg}` }); }
    else if (c.who === 'rec') { const r = m.recs[c.rec]; if (r) out.push({ gid, at: c.at, k: 'routine', text: `${r.t}: ${c.text}` }); }
  }); });
  return [...Object.values(seen), ...out].sort((a, b) => (a.at < b.at ? 1 : -1));
}
function changesLine(m) {
  const ch = changesSince(m); const n = (k) => ch.filter((x) => x.k === k).length;
  const parts = [];
  if (n('done')) parts.push(`${word(n('done'), true)} ${n('done') === 1 ? 'task' : 'tasks'} finished`);
  if (n('you')) parts.push(`${word(n('you'), true)} ready for you`);
  if (n('failed')) parts.push(`${word(n('failed'), true)} failed`);
  if (n('running')) parts.push(`${word(n('running'), true)} in progress`);
  if (n('landed')) parts.push(`${word(n('landed'), true)} ${n('landed') === 1 ? 'change' : 'changes'} landed`);
  if (n('routine')) parts.push(`routines reported ${n('routine') === 1 ? 'once' : n('routine') + ' times'}`);
  return { ch, text: parts.join(', ') };
}
function briefLines(m, phone) {
  const { ch, text } = changesLine(m); const heads = needHeads(m); const rn = needCount(m);
  const since = m.seenAt ? `Since you looked at ${esc(m.seenAt)}` : 'Today';
  const changed = `<p class="bline" data-uc="ws-changed"><span class="bl-k">${since}</span>${ch.length ? `<button class="linkbtn" data-act="drawer" data-v="changes:${m.id}" data-uc="ws-changes">${esc(text.charAt(0).toUpperCase() + text.slice(1))}</button><button class="tbtn bl-seen" data-act="ws-seen" data-uc="ws-seen">Mark as seen</button>` : '<span class="soft">nothing new.</span>'}</p>`;
  const needs = heads.length || rn ? `<p class="bline need" data-uc="ws-needs"><span class="bl-k">Needs you</span>${heads.slice(0, 2).map((d) => d.goal === '__ws' ? `<span class="soft">a question below</span>` : `<button class="linkbtn" data-act="goal" data-id="${d.goal}" data-uc="ov-need-${d.id}">${esc(G(m, d.goal).title)}</button>`).join(', ')}${heads.length > 2 ? ` <span class="soft">and ${word(heads.length - 2, true)} more</span>` : ''}${rn ? `${heads.length ? ' · ' : ''}<button class="linkbtn" data-act="routines" data-uc="ov-routines">${word(rn, !!heads.length)} routine ${rn === 1 ? 'thing' : 'things'}</button>` : ''}</p>` : '<p class="bline hstatus"><b class="calm">Nothing needs you.</b></p>';
  const status = m.paused ? `<p class="bline"><span class="bl-k">Paused</span>${esc(m.paused)}: running tasks finish, nothing new starts. <button class="linkbtn" data-act="resume" data-uc="resume">Resume</button></p>` : m.sleeping ? `<p class="bline"><span class="bl-k">Asleep</span>out of tokens, ${esc(m.sleeping)}.</p>` : '';
  return `${m.starting ? `<p class="starting"><span class="spin"></span>Getting to know ${esc(m.projects.map((p) => p[0]).join(', '))}…</p>` : ''}${status}${changed}${needs}`;
}
function wsSettingsRow(m) {
  const rts = liveRoutines(m).length; const ms = (MSTY.find((x) => x[0] === (m.mergeStyle || 'card')) || MSTY[0])[1];
  const chip = (uc, label, val, act, v) => `<button class="wschip" data-act="${act}" data-v="${v || ''}" data-uc="${uc}"><span class="soft">${label}</span>${val}</button>`;
  const backup = m.onBackup ? `<span class="anchor"><button class="wschip warn" data-act="acct-menu" data-uc="acct-info" aria-label="Answering with the backup account"><span class="soft">Agent</span>on backup ${I('info', 's12')}</button>${S.menu === 'acct' ? acctPop(m) : ''}</span>` : chip('ws-set-agent', 'Agent', esc(`${m.agents.main.split(' · ')[0]} · ${m.agents.mainAcct}`), 'ws-set', 'agents');
  return `<div class="wsset" data-uc="ws-settings-row">${chip('ws-set-projects', 'Projects', esc(m.all ? 'all' : m.projects.length), 'ws-set', 'set-projects')}${backup}${chip('ws-set-merges', 'Merges', esc(lc(ms)), 'ws-set', 'set-merges')}${chip('ws-set-rules', 'Rules', m.rules.length, 'ws-set', 'set-rules')}${chip('ws-set-workflows', 'Workflows', wfStore().filter((w) => !w.proj || m.projects.some((p) => p[0] === w.proj)).length, 'ws-set', 'set-workflows')}${rts ? chip('ws-set-routines', 'Routines', rts, 'routines', '') : ''}${chip('ws-set-all', '', `${I('set', 's12')}All settings`, 'settings', '')}</div>`;
}
function sayThread(m) {
  const { recent, earlier } = wsThread(m);
  const show = !!S.flags.saySaid || !!S.flags.sayAsked || !m.seenAt || openDecs(m, '__ws').length > 0;
  if (!show && !S.pws) return '';
  const msgs = S.pws ? m.ws.chat : recent;
  const dec = openDecs(m, '__ws').length ? `<div class="gcompose">${responseArea(m, '__ws', 'ws')}</div>` : '';
  return `<div class="saythread" data-uc="say-thread">${earlier > 0 ? `<button class="linkbtn dock-more" data-act="ws-chat" data-uc="say-history">${S.pws ? 'Show only the latest' : `Earlier in this conversation (${earlier})`}</button>` : ''}<div class="conv" data-keep="conv-ws-${m.id}">${msgs.map((c) => msgHTML(m, c)).join('')}</div>${dec}</div>`;
}
function sayInput(m, launch) {
  const sv = S.say || (S.say = { text: '' });
  const ph = launch ? 'Say what you want, or search goals and settings' : 'Say what you want: something to get done, something to do regularly, or a question';
  return `<div class="decl say-in ${launch ? 'lch-in' : ''}"><textarea id="ws-input" rows="${launch ? 1 : 2}" placeholder="${ph}" data-bind="say-text" data-enter="${launch ? 'lch-go' : 'say-go'}" data-uc="ws-input">${esc(sv.text)}</textarea>${launch ? '' : `<div class="decl-f"><span class="soft small">${I('bot', 's12')} A goal, a routine or a task comes back as a preview you confirm.</span><span class="grow"></span><button class="tbtn" data-act="new-goal" data-uc="decl-more">New goal page</button><button class="btn btn-primary btn-sm" data-act="say-go" data-uc="say-go" aria-label="Send">${I('send', 's14')}</button></div>`}</div>`;
}
/* Brief: two lines of news, one line to say what you want, one row of settings. */
function briefPage(m, phone) {
  const sv = S.say || (S.say = { text: '' });
  const ex = !sv.text && !m.ws.chat.some((c) => c.who === 'you') ? `<p class="say-ex">${SAY_EX.slice(0, 4).map((x, i) => `<button class="chipbtn" data-act="say-ex" data-v="${i}" data-uc="say-ex-${i}">${esc(x)}</button>`).join('')}</p>` : '';
  return `<div class="brief" data-uc="ws-brief">${briefLines(m, phone)}${sayInput(m)}${ex}${sayThread(m)}${wsSettingsRow(m)}</div>`;
}
/* Launcher: one line; everything the workspace offers is an item under it, filtered as you type. */
function launchItems(m) {
  const t = ((S.say || {}).text || '').trim(); const s = t.toLowerCase(); const items = [];
  const SET = [['Projects', 'set-projects', 'projects repos repositories access'], ['Merge proposals', 'set-merges', 'merge merges proposals chip card'], ['Rules', 'set-rules', 'rules never always'], ['Agents and accounts', 'agents', 'agent account backup claude codex'], ['Notifications', 'set-notify', 'notify notifications'], ['Pause the workspace', 'pause', 'pause stop quiet']];
  if (!t) {
    const { ch, text } = changesLine(m);
    needHeads(m).slice(0, 3).forEach((d) => items.push({ ic: 'alert', t: d.q, s: d.goal === '__ws' ? 'Needs you · here' : `Needs you · ${G(m, d.goal).title}`, act: d.goal === '__ws' ? ['ws-chat', ''] : ['goal', d.goal] }));
    if (ch.length) items.push({ ic: 'refresh', t: text.charAt(0).toUpperCase() + text.slice(1), s: `Since you looked at ${m.seenAt || 'the start'}`, act: ['drawer', 'changes:' + m.id] });
    if (needCount(m)) items.push({ ic: 'repeat', t: `${word(needCount(m))} routine ${needCount(m) === 1 ? 'thing' : 'things'} to look at`, s: 'Routines', act: ['routines', ''] });
    items.push({ ic: 'target', t: 'New goal…', s: 'Type it here, or open the full goal page', act: ['new-goal', ''] });
    items.push({ ic: 'set', t: 'Workspace settings', s: 'Projects, agents, merges, rules', act: ['settings', ''] });
    return items.slice(0, 7);
  }
  const k = sayRoute(m, t);
  const lab = { goal: ['target', `Start a goal: “${tidyTitle(t)}”`], routine: ['repeat', `Add a routine: “${tidyTitle(t)}”`], task: ['play', `Start a task: “${tidyTitle(t)}”`], chat: ['msg', `Ask ${m.name}: “${cut(t, 60)}”`] };
  const order = [k, ...['goal', 'routine', 'task', 'chat'].filter((x) => x !== k)];
  order.forEach((x, i) => items.push({ ic: lab[x][0], t: lab[x][1], s: i ? 'Or make it this' : 'Best fit · shows a preview first', act: ['lch-say', x] }));
  activeGoals(m).filter((gid) => m.goals[gid].title.toLowerCase().includes(s)).slice(0, 2).forEach((gid) => items.splice(1, 0, { ic: 'chev', t: `Open “${m.goals[gid].title}”`, s: 'Goal', act: ['goal', gid] }));
  SET.filter(([l, , kw]) => s.split(/\s+/).some((w) => w.length > 2 && (l.toLowerCase().includes(w) || kw.includes(w)))).slice(0, 2).forEach(([l, v]) => items.splice(1, 0, { ic: 'set', t: l, s: 'Workspace settings', act: ['ws-set', v] }));
  return items.slice(0, 7);
}
function launchPage(m, phone) {
  const items = launchItems(m); const sel = Math.min(S.lsel || 0, items.length - 1);
  return `<div class="launch" data-uc="ws-launch">${sayInput(m, true)}<div class="lch" role="listbox" aria-label="What you can do">${items.map((it, i) => `<button class="lch-i ${i === sel ? 'on' : ''}" role="option" aria-selected="${i === sel}" data-act="lch-pick" data-v="${i}" data-uc="lch-${i}">${I(it.ic, 's14')}<span class="grow"><span class="lch-t">${esc(it.t)}</span><span class="lch-s">${esc(it.s)}</span></span>${i === sel ? '<kbd>↵</kbd>' : ''}</button>`).join('')}</div>${sayThread(m)}</div>`;
}
function wsOverview(m, phone) { return WSV === 'launch' ? launchPage(m, phone) : briefPage(m, phone); }
function wsPage() {
  const m = M();
  return `<div class="gpage norail wspage ov"><div class="scroll ovw" data-keep="ov-${m.id}"><div class="ov-in">${wsOverview(m)}${wsvSwitch()}</div></div></div>`;
}
function wsAct(a, el, m) {
  const v = el.dataset && el.dataset.v;
  if (a === 'ws-chat') { S.pws = !S.pws; m.ws.unread = false; S.flags.wsChatOpened = true; return true; }
  if (a === 'ws-chat-open') { S.pws = true; m.ws.unread = false; return true; }
  if (a === 'ws-chat-close') { S.pws = false; return true; }
  if (a === 'wsv') { setWsv(v); S.pws = false; S.lsel = 0; S.flags['wsv-' + WSV] = true; return true; }
  if (a === 'ws-seen') { const ats = changesSince(m).map((x) => x.at).sort(); m.seenAt = ats.length ? ats[ats.length - 1] : now(); S.flags.wsSeen = true; toast('Marked as seen. New changes show here as they come.'); return true; }
  if (a === 'ws-set') { if (v === 'agents') { act({ dataset: { act: 'gsettings', v: 'agents' } }); return true; } if (v === 'pause') { go('settings'); return true; } go('settings'); S.flags.wsSetChip = v; setTimeout(() => { const e = document.getElementById(v); if (e && e.scrollIntoView) e.scrollIntoView({ block: 'start' }); }, 40); return true; }
  if (a === 'lch-pick' || a === 'lch-go') {
    const items = launchItems(m); const it = items[a === 'lch-go' ? Math.min(S.lsel || 0, items.length - 1) : +v]; if (!it) return true;
    S.lsel = 0; S.flags.lchUsed = true;
    const [k, x] = it.act;
    if (k === 'lch-say') { const sv = S.say || (S.say = { text: '' }); const t = sv.text.trim(); sv.text = ''; S.flags.saySaid = true; post(m, '__ws', { who: 'you', text: t }); if (x === 'chat') { S.flags.sayAsked = true; wsHandle(m, t); } else later(300, () => post(m, '__ws', { who: 'intent', kind: x, text: t, spec: saySpec(m, t, x), state: 'open' })); return true; }
    act({ dataset: k === 'goal' ? { act: 'goal', id: x } : { act: k, v: x } }); return true;
  }
  return false;
}
function phoneWsOverview(m) {
  const others = W.morder.some((id) => id !== m.id && needsMgr(W.mgrs[id])) || activeGoals(m).some((g) => goalNeeds(m, g));
  const right = `<button class="iconbtn" data-act="settings" data-uc="settings" aria-label="Settings for ${esc(m.name)}">${I('set')}</button>`;
  return { html: `${ptop('Workspaces', m.name, esc(m.role), right, others)}<div class="scroll pbody ovw"><div class="ov-in">${wsOverview(m, true)}${wsvSwitch()}</div></div>`, foot: '' };
}
