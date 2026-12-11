/* ============================== Classic view (round 3h) ============================== */
/* The manager view is a preview: a presentation and connection layer over the same tasks, workflows and
 * automations. Classic is a stand-in for today's cockpit over that same data; switching moves nothing. */
let VIEW = 'manager';
try { VIEW = localStorage.getItem('cezar-proto-view') === 'classic' ? 'classic' : 'manager'; } catch (e) { VIEW = 'manager'; }
function setView(v) {
  VIEW = v; try { localStorage.setItem('cezar-proto-view', v); } catch (e) { /* sandboxed */ }
  S.menu = null; S.modal = null; S.drawer = [];
  if (S.view === 'gsettings') gsBack();
  if (v === 'classic') { S.flags.viewClassic = true; S.csec = S.csec || 'tasks'; } else S.flags.viewBack = true;
}
const WORKFLOWS = [['quick-task', 'Quick task', 'One agent does the task, then a check.'], ['review', 'Review a pull request', 'Reads the pull request and drafts comments.'], ['fix-ci', 'Fix a failing check', 'Reproduces, fixes, runs the check again.'], ['release-notes', 'Release notes', 'Collects merged work and drafts the notes.']];
const wfOf = (t) => t.wf || (isReview(t) || t.draft ? 'review' : /nightly|smoke|check|green|flaky/i.test(t.t) ? 'fix-ci' : /release notes|collect changes/i.test(t.t) ? 'release-notes' : 'quick-task');
function allTasks() { return W.morder.flatMap((id) => Object.values(W.mgrs[id].tasks).map((t) => ({ m: W.mgrs[id], t, g: W.mgrs[id].goals[t.goal] }))); }
function allJobs() { return W.morder.flatMap((id) => Object.values(W.mgrs[id].recs).map((r) => ({ m: W.mgrs[id], r, g: W.mgrs[id].goals[r.goal] }))); }
const viewSwitch = (uc) => `<div class="vsw" role="radiogroup" aria-label="View"><button role="radio" aria-checked="${VIEW === 'manager'}" data-act="set-view" data-v="manager" data-uc="${uc}-manager">Manager <span class="pv">Preview</span></button><button role="radio" aria-checked="${VIEW === 'classic'}" data-act="set-view" data-v="classic" data-uc="${uc}-classic">Classic</button></div>`;
function viewSection() {
  return `<div class="gs-row"><div class="grow"><b>View</b><span>Manager is a preview. You can go back to Classic at any time: both show the same tasks, workflows and automations.</span></div>${viewSwitch('gs-view')}</div><p class="soft small">The manager view only adds its own settings (workspaces, goals, managers) on top. Nothing is moved away or deleted when you switch.</p>`;
}
function classicHome(projects) {
  const hits = projects.map((p) => W.morder.map((id) => W.mgrs[id]).filter((w) => w.projects.some((x) => x[0] === p && x[1] === 'write')).sort((x, y) => x.projects.length - y.projects.length)[0]).filter(Boolean);
  if (hits[0]) return hits[0];
  if (W.mgrs.all) return W.mgrs.all;
  if (W.morder.length) return W.mgrs[W.morder[0]];
  const m = mgr('all', { name: 'All projects', role: 'Every project on this computer', all: true, color: '#2d2443', projects: ALLKNOWN.map((p) => [p, 'write']), checked: now(), rules: [['Never merge, turn on a job or write through a connector without me.', 'lock']] });
  say(m.ws, { who: 'day', text: 'Today' }); return m;
}
function classicGoal(w, id, o) {
  if (w.goals[id]) return w.goals[id];
  const g = goal(w, id, Object.assign({ projects: w.projects.map((p) => p[0]).slice(0, 1), lastAt: now() }, o));
  say(g, { who: 'day', text: 'Today' }); say(g, { who: 'quiet', at: now(), text: o.intro });
  return g;
}
function classicNewTask() {
  const f = S.cnew || {}; const title = (f.t || '').trim(); if (!title) { S.cErr = 'Say what the task should do.'; return; }
  const proj = f.p || 'storefront'; const w = classicHome([proj]);
  classicGoal(w, 'classic', { title: 'Started in the classic view', purpose: 'Tasks you start in the classic view. They live here so this workspace’s chats, Now and All tasks see them.', state: 'Holds tasks started in Classic.', next: '', intro: 'Tasks started in the classic view land in this goal. Nothing about them changes.' });
  const id = 'c' + (++W.seq); const t = task(w, id, { goal: 'classic', t: tidyTitle(title), st: 'running', at: now(), proj, wf: f.wf || 'quick-task', origin: 'classic', summary: 'Running, started in the classic view.', log: [`workflow ${f.wf || 'quick-task'}`, 'started in a fresh worktree'] });
  post(w, 'classic', { who: 'task', task: id, text: `Started in the classic view: ${t.t}.` });
  later(6000, () => { if (t.st !== 'running') return; Object.assign(t, { st: 'done', at: now(), summary: 'Done. Started in the classic view.' }); post(w, 'classic', { who: 'task', task: id, text: 'Done.' }); });
  S.cnew = { t: '', p: proj, wf: f.wf || 'quick-task' }; S.cErr = ''; S.flags.classicTask = { mid: w.id, tid: id };
}
function classicNewAuto() {
  const f = S.cauto || {}; const name = (f.t || '').trim(); if (!name) { S.cErr = 'Name the automation.'; return; }
  const proj = f.p || 'storefront'; const w = classicHome([proj]); const [, how, next] = JOB_EVERY[f.e || 0];
  classicGoal(w, 'classic-auto', { title: 'Automations from the classic view', purpose: 'Automations you create in Classic. Here each one is a job of this recurring goal.', kind: 'ongoing', cadence: 'On its jobs', short: 'Recurring', state: 'Runs your Classic automations.', next: 'The next run', intro: 'Automations made in the classic view run here as jobs. Pausing one in either view pauses it in both.' });
  const id = 'ca' + (++W.seq); rec(w, id, { goal: 'classic-auto', t: tidyTitle(name), how, last: 'Not run yet', next, origin: 'classic' });
  S.cauto = { t: '', p: proj, e: 0 }; S.cErr = ''; S.flags.classicAuto = { mid: w.id, rid: id };
}
function classicView(phone) {
  const sec = S.csec || 'tasks';
  const nav = [['now', 'Now', 'cdot'], ['tasks', 'Tasks', 'lchecks'], ['workflows', 'Workflows', 'repeat'], ['automations', 'Automations', 'zap'], ['projects', 'Projects', 'folder']];
  const needs = W.morder.reduce((a, id) => a + loudDecs(W.mgrs[id]).length, 0);
  const tag = (m, g, t) => (t && t.origin === 'classic') || (g && /^classic/.test(g.id)) ? '<span class="ctag c">Classic</span>' : g ? `<span class="ctag" title="Started by a goal in the manager view">${I(g.kind === 'ongoing' ? 'repeat' : 'target', 's12')}${esc(cut(g.title, 28))} · ${esc(m.name)}</span>` : '';
  let body = '';
  if (sec === 'now') {
    const rows = W.morder.flatMap((id) => loudDecs(W.mgrs[id]).map((d) => ({ m: W.mgrs[id], d })));
    body = `<h2>Now</h2><p class="soft">What needs you, from every goal.</p>${rows.map(({ m, d }) => { const g = G(m, d.goal); return `<div class="crow"><span class="grow"><b>${esc(d.kind === 'send' ? chatQ(m, d) : d.q)}</b><span class="soft"> · ${esc(g ? (g.id === '__ws' ? 'Workspace chat' : g.title) : '')} · ${esc(m.name)}</span></span><button class="linkbtn" data-act="c-open-dec" data-id="${m.id}:${d.id}" data-uc="c-now-${d.id}">Open in Manager</button></div>`; }).join('') || '<p class="soft">Nothing needs you.</p>'}`;
  } else if (sec === 'tasks') {
    const f = S.cnew || (S.cnew = { t: '', p: 'storefront', wf: 'quick-task' });
    const list = allTasks().filter(({ t }) => !t.day).sort((a, b) => (LIVE.includes(b.t.st) - LIVE.includes(a.t.st)) || b.t.ord - a.t.ord).slice(0, 40);
    const form = `<div class="cnew"><input class="inp" id="c-new-t" placeholder="New task: what should it do?" value="${esc(f.t)}" data-bind="c-new-t" data-enter="c-new-task" data-uc="c-new-t" autocomplete="off"><select class="sel" data-act-change="c-new-p" aria-label="Project" data-uc="c-new-p">${ALLKNOWN.map((p) => `<option ${f.p === p ? 'selected' : ''}>${p}</option>`).join('')}</select><select class="sel" data-act-change="c-new-wf" aria-label="Workflow" data-uc="c-new-wf">${WORKFLOWS.map(([k, l]) => `<option value="${k}" ${f.wf === k ? 'selected' : ''}>${l}</option>`).join('')}</select><button class="btn btn-primary btn-sm" data-act="c-new-task" data-uc="c-new-task">Start task</button></div>${S.cErr ? `<p class="err">${esc(S.cErr)}</p>` : ''}`;
    body = W.sort && W.sort.prep && W.sort.prep.st !== 'done' ? `<h2>Tasks</h2><p class="soft">Every task you started.</p>${form}<div class="ctable">${prepClassicTasks(W.sort)}</div>` : `<h2>Tasks</h2><p class="soft">Every task, whether you started it here or a goal started it in the manager view.</p>${form}<div class="ctable">${list.map(({ m, t, g }) => `<div class="crow ${S.cOpen === t.id ? 'open' : ''}" role="button" tabindex="0" data-act="c-task" data-v="${t.id}" data-uc="c-task-${t.id}">${tdotH(t)}<span class="grow"><b>${esc(t.t)}</b><span class="soft"> · ${esc(t.proj || '')} · ${esc(wfOf(t))}</span></span>${tag(m, g, t)}<span class="soft ctm">${tlabel(t)} ${esc(t.at)}</span></div>${S.cOpen === t.id ? `<div class="cdet"><p>${esc(t.summary || '')}</p><button class="linkbtn" data-act="c-open-task" data-id="${m.id}:${t.id}" data-uc="c-open-${t.id}">Open in the manager view</button></div>` : ''}`).join('')}</div>`;
  } else if (sec === 'workflows') {
    const tasks = allTasks();
    body = `<h2>Workflows</h2><p class="soft">The same workflows run tasks in both views; goals pick one for each task they start.</p>${WORKFLOWS.map(([k, l, d]) => `<div class="crow"><span class="grow"><b>${l}</b><span class="soft"> · ${d}</span></span><span class="mono soft">${k}</span><span class="soft ctm">${tasks.filter(({ t }) => wfOf(t) === k).length} tasks</span></div>`).join('')}`;
  } else if (sec === 'automations') {
    const f = S.cauto || (S.cauto = { t: '', p: 'storefront', e: 0 });
    const form = `<div class="cnew"><input class="inp" id="c-auto-t" placeholder="New automation, e.g. Nightly tests" value="${esc(f.t)}" data-bind="c-auto-t" data-enter="c-new-auto" data-uc="c-auto-t" autocomplete="off"><select class="sel" data-act-change="c-auto-e" aria-label="When" data-uc="c-auto-e">${JOB_EVERY.map((x, i) => `<option value="${i}" ${(+f.e || 0) === i ? 'selected' : ''}>${x[0]}</option>`).join('')}</select><select class="sel" data-act-change="c-auto-p" aria-label="Project" data-uc="c-auto-p">${ALLKNOWN.map((p) => `<option ${f.p === p ? 'selected' : ''}>${p}</option>`).join('')}</select><button class="btn btn-primary btn-sm" data-act="c-new-auto" data-uc="c-new-auto">Create</button></div>${S.cErr ? `<p class="err">${esc(S.cErr)}</p>` : ''}`;
    body = `<h2>Automations</h2><p class="soft">In the manager view each automation is a job of a goal. Pause it here or there: it is the same automation.</p>${form}${allJobs().map(({ m, r, g }) => `<div class="crow"><span class="grow"><b>${esc(r.t)}</b><span class="soft"> · ${esc(r.how)}${r.pending ? ' · waiting for a yes' : ''}</span></span>${tag(m, g, r)}<button class="switch" role="switch" aria-checked="${r.on && !r.ended}" aria-label="${esc(r.t)} on or paused" data-act="c-rec-toggle" data-id="${m.id}:${r.id}" data-uc="c-toggle-${r.id}"><span class="track"></span></button></div>`).join('')}`;
  } else {
    body = `<h2>Projects</h2><p class="soft">The projects cezar knows on this computer, and the manager-view workspaces that use them.</p>${ALLKNOWN.map((p) => { const ws = W.morder.filter((id) => W.mgrs[id].projects.some((x) => x[0] === p)).map((id) => W.mgrs[id].name); return `<div class="crow"><span class="grow"><b class="mono">${p}</b></span><span class="soft">${ws.length ? `In ${esc(ws.join(', '))}` : 'In no workspace yet'}</span></div>`; }).join('')}`;
  }
  const prepB = prepBanner();
  const banner = W.sort && W.sort.prep && W.sort.prep.st !== 'done' ? prepB : `<div class="cbanner">${I('info', 's14')}<span class="grow">Classic view. Goals and workspaces from the manager preview show up here as tags; nothing is missing or moved.</span><button class="btn btn-quiet btn-sm" data-act="set-view" data-v="manager" data-uc="c-to-manager">Manager <span class="pv">Preview</span></button></div>`;
  if (phone) {
    const seg = `<div class="cseg">${nav.slice(1).map(([k, l]) => `<button aria-pressed="${sec === k}" data-act="c-sec" data-v="${k}" data-uc="c-sec-${k}">${l}</button>`).join('')}</div>`;
    return `<div class="pscreen classic"><div class="ptop"><span class="ptitle-c">${lockup()}</span><span class="ctag c">Classic</span></div>${banner}${sec === 'now' ? '' : seg}<div class="scroll pbody cbody">${body}</div></div>${phoneBar()}`;
  }
  const side = `<aside class="side csd"><div class="side-top">${lockup()}<span class="ctag c">Classic</span></div><button class="trynew" data-act="set-view" data-v="manager" data-uc="try-new-view">${I('zap', 's16')}<span class="grow"><b>Try the new view</b><span>Workspaces and goals over the same data · in preview</span></span>${I('chev', 's14')}</button><nav class="cnav">${nav.map(([k, l, ic]) => `<button aria-current="${sec === k}" data-act="c-sec" data-v="${k}" data-uc="c-sec-${k}">${I(ic, 's14')}<span class="grow">${l}</span>${k === 'now' && needs ? `<b class="cnt-b">${needs}</b>` : ''}</button>`).join('')}</nav><div class="grow"></div><div class="side-foot">${footStatus()}</div></aside>`;
  return `<div class="frame"><div class="app">${side}<div class="main">${banner}<div class="scroll cbody">${body}</div>${toasts()}</div></div>${S.menu ? '<div class="scrim clear" data-act="menu-close"></div>' : ''}${modals()}${S.palette ? palette() : ''}</div>`;
}
