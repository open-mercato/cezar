/* ============================== phone layout (round 2) ============================== */
/* Inlined into goals.js at the PHONE marker: the same world, state, actions and scenarios, drawn as stacked screens. */
const PHONE_MQ = typeof matchMedia === 'function' ? matchMedia('(max-width: 720px)') : null;
const isPhone = () => window.PROTO_LAYOUT === 'phone' || !!(PHONE_MQ && PHONE_MQ.matches);
const PHINT = {
  taskview: 'Open Tasks under the goal’s title and pick “Fix review findings on #2318”. It opens on its changes; the back arrow returns to the list.',
  single: 'This goal has one task. Open Tasks and pick it to see the changes.',
  evidence: 'In the reply box, open “See the changes”. The diff opens with the question still below it; the back arrow returns to the chat.',
  recurring: '“Keep main green” turned white: the smoke test reported. Open the goal, then Tasks, then the smoke test under Recurring.',
  limit: 'Work hit its limit, so a quiet (i) sits by Delivery’s name. Open it: switch back now, or close it and let the backup carry on.',
  notify: 'Keep reading this goal. In a moment Docs site turns bold in the workspace list: go back twice to see it. Nothing pops up.',
  pause: 'Tap Pause under the status line and pick “For an hour”. Updates wait until you resume.',
  pausegoal: 'The goal’s controls sit in its top bar: the pause button, and ⋯ for its settings and Close.',
  taskchat: 'Open Tasks, pick the running task and write to it. It answers in its Activity.',
  addproject: 'In the workspace chat, type “Add the storefront-admin repo” and answer in the reply box.',
  setup: 'In the workspace chat, type “Every morning, summarize open pull requests” and confirm with two taps.',
  sentence: 'In the workspace chat, type “Make product pages load faster” and choose Start the goal. Its own chat opens; stay to see it plan, work, ask and bring a merge.',
  route: 'In the workspace chat, type “What did the search profile show?” and choose Post it there.',
  tour: 'Go back to the workspace list and open Reviews, Notes, Mobile app, Triage and Docs site, then Delivery again.',
  newws: 'On the workspace list, tap New workspace, pick what it is for and create it. When its first question arrives, its goal turns bold.',
  settings: 'Tap the settings icon at the top right of the workspace and pick another level.',
  palette: 'On the workspace list, tap the search icon and type 2318. It opens the task with the changes.',
  manytasks: '“Keep pull requests reviewed” has run 382 reviews. Tasks keeps to what is running and the latest three; All tasks holds the rest, with filters and search.',
  reviewtab: 'Open Tasks and pick “Review #424”. Its Review tab shows the result and findings first.',
  'ar-draft': 'Open Tasks and pick “Review #812”: the summary, then the diff with each comment under its line. Tap “Why?” on the first comment.',
  'ar-auto': 'Your review of #817 was requested: it drafts while you watch. Then open Tasks and “Find reviews requested from you” under Recurring.',
  'nt-capture': 'In the workspace chat, type “Pixel weighs 12.4 kg today”. It lands on main in personal/pixel.md.',
  'nt-calc': 'In the workspace chat, ask “How much do I save if I overpay 2,000 now?”. Say “save it” to write it into finance/mortgage.md.',
};
function ptop(back, title, sub, right, need, uc) {
  return `<div class="ptop">${back ? `<button class="pback ${need ? 'is-need' : ''}" data-act="p-back" data-uc="${uc || 'p-back'}" aria-label="Back to ${esc(back)}">${I('back', 's18')}<span>${esc(back)}</span></button>` : ''}<div class="ptitle-c"><b>${esc(title)}</b>${sub ? `<span>${sub}</span>` : ''}</div><div class="pright">${right || ''}</div></div>`;
}
function phoneList() {
  const rows = W.morder.map((id) => { const m = W.mgrs[id]; const cls = needsMgr(m) ? 'is-need' : unreadMgr(m) ? 'is-new' : ''; return `<button class="mrow prow-w ${cls}" data-act="mgr" data-id="${id}" data-uc="nav-mgr-${id}">${avatar(36, m.color)}<span class="grow"><span class="nm">${esc(m.name)}</span><span class="ln">${esc(mgrLine(m))}</span></span>${I('chev', 's14 soft')}</button>`; }).join('');
  const right = `<button class="iconbtn" data-act="palette" data-uc="search" aria-label="Search everything">${I('search')}</button>`;
  return `${ptop('', 'cezar', esc(now()), right)}<div class="scroll pbody"><div class="plist">${rows}</div><button class="mrow prow-w" data-act="new-ws" data-uc="new-ws"><span class="plusav">${I('plus', 's14')}</span><span class="nm">New workspace</span></button></div>`;
}
function phoneWorkspace(m) {
  const act = activeGoals(m).slice().sort((a, b) => (goalNeeds(m, b) ? 1 : 0) - (goalNeeds(m, a) ? 1 : 0));
  const dn = doneGoals(m); const calm = !loudDecs(m).length;
  const others = W.morder.some((id) => id !== m.id && needsMgr(W.mgrs[id]));
  const info = m.onBackup ? `<span class="anchor"><button class="ibtn" data-act="acct-menu" data-uc="acct-info" aria-label="Answering with the backup account">${I('info')}</button>${S.menu === 'acct' ? acctPop(m) : ''}</span>` : '';
  const right = `${info}<button class="iconbtn" data-act="settings" data-uc="settings" aria-label="Settings for ${esc(m.name)}">${I('set')}</button>`;
  const held = (W.held[m.id] || []).length;
  const status = m.starting ? `<p class="starting"><span class="spin"></span>Getting to know ${esc(m.projects.map((p) => p[0]).join(', '))}…</p>` : `<p class="pstatus">${calm ? '<b class="calm">Nothing needs you.</b> ' : ''}${m.paused ? `Paused ${esc(m.paused)}. ` : ''}Last check ${esc(m.checked)}.${held ? ` ${word(held)} ${held === 1 ? 'update waits' : 'updates wait'} for you.` : ''} ${m.paused ? '<button class="linkbtn" data-act="resume" data-uc="resume">Resume</button>' : `<span class="anchor"><button class="linkbtn" data-act="pause-menu" data-uc="pause-btn">Pause</button>${S.menu === 'pause' ? pauseMenu() : ''}</span>`}</p>`;
  const lastWs = m.ws.chat.filter((c) => c.text && c.who !== 'day').slice(-1)[0];
  const wsCls = loudDecs(m, '__ws').length ? 'is-need' : m.ws.unread ? 'is-new' : '';
  const ws = `<button class="pcard ${wsCls}" data-act="p-wschat" data-uc="p-wschat"><span class="soft">${I('msg', 's14')}</span><span class="grow"><span class="pc-t">Workspace chat</span><span class="pc-s">${esc(lastWs ? cut(lastWs.text, 80) : 'Projects, rules and recurring work')}</span></span>${I('chev', 's14 soft')}</button>`;
  const row = (gid) => { const g = m.goals[gid]; const nd = goalNeeds(m, gid); return `<button class="pgoal ${nd ? 'is-need' : g.unread ? 'is-new' : ''} ${g.done ? 'done' : ''}" data-act="goal" data-id="${gid}" data-uc="row-${gid}"><span class="soft">${I(g.kind === 'ongoing' ? 'repeat' : 'target', 's14')}</span><span class="grow"><span class="pg-t">${esc(g.title)}</span><span class="pg-s">${esc(g.state)}</span>${g.next && !g.done ? `<span class="pg-n ${nd ? 'you' : ''}">Next: ${esc(lc(g.next))}</span>` : ''}</span><span class="soft tm">${esc(g.lastAt || '')}</span></button>`; };
  const n = m.handled.length;
  const body = `<div class="scroll pbody" data-keep="p-home-${m.id}">${status}${ws}<div class="plab">Goals</div>${act.map(row).join('')}${dn.length ? `<button class="fold" data-act="fold-done" data-uc="fold-done">${I(S.doneFold ? 'chev' : 'down', 's12')}${word(dn.length)} done</button>${S.doneFold ? '' : dn.map(row).join('')}` : ''}<button class="pgoal add" data-act="new-goal" data-uc="nav-new-goal"><span class="soft">${I('plus', 's14')}</span><span class="grow">New goal</span></button>${n ? `<p class="pfootnote">Took care of ${word(n, true)} ${n === 1 ? 'thing' : 'things'} today without asking. <button class="linkbtn" data-act="drawer" data-v="handled" data-uc="handled">See them</button></p>` : ''}</div>`;
  return `${ptop('Workspaces', m.name, esc(m.role), right, others)}${body}`;
}
function phoneGoal(m) {
  const g = m.goals[S.goal]; const ts = goalTasks(m, g.id); const recs = goalRecs(m, g.id);
  const t = !['chat', 'all', 'tasks'].includes(S.tab) ? m.tasks[S.tab] : null;
  const others = activeGoals(m).some((x) => x !== g.id && goalNeeds(m, x)) || W.morder.some((id) => id !== m.id && needsMgr(W.mgrs[id]));
  if (t) {
    const back = S.prevTab === 'all' ? 'All tasks' : S.prevTab === 'tasks' ? 'Tasks' : 'Chat';
    return { html: `${ptop(back, t.t, esc(g.title), '', false, 'tab-close')}${taskView(m, g, t)}`, foot: responseArea(m, g.id, 'task', t) };
  }
  if (S.tab === 'all') return { html: `${ptop('Tasks', 'All tasks', esc(g.title), '')}${allTasksView(m, g, ts)}`, foot: responseArea(m, g.id, 'all') };
  const menu = S.menu === 'goal' ? goalMenu(m, g) : '';
  const right = `${g.done ? '' : `<button class="iconbtn" data-act="goal-pause" data-uc="goal-pause" aria-label="${g.paused ? 'Resume goal' : 'Pause goal'}" title="${g.paused ? 'Resume goal' : 'Pause goal'}">${I(g.paused ? 'play' : 'pause')}</button>`}<span class="anchor"><button class="iconbtn" data-act="goal-menu" data-uc="goal-menu" aria-label="More for this goal">${I('more')}</button>${menu}</span>`;
  const nd = goalNeeds(m, g.id);
  const head = `<div class="pghead"><p class="pg-st">${esc(g.state)}${g.paused ? ' <span class="pz">Paused</span>' : ''}${g.done ? ` <span class="pz">Done ${esc(lc(g.done))}</span>` : ''}</p>${g.next && !g.done ? `<p class="pg-n ${nd ? 'you' : ''}">Next: ${esc(lc(g.next))}</p>` : ''}</div>`;
  const hasTasks = ts.length || recs.length;
  const live = ts.filter((x) => LIVE.includes(x.st)).length;
  const seg = hasTasks ? `<div class="pseg" role="tablist"><button role="tab" aria-selected="${S.tab === 'chat'}" data-act="tab" data-v="chat" data-uc="tab-chat" class="${g.tabNew && S.tab !== 'chat' ? 'is-new' : ''}">Chat</button><button role="tab" aria-selected="${S.tab === 'tasks'}" data-act="p-tasks" data-uc="ptab-tasks">Tasks <span class="cnt">${ts.length}${live ? ` · ${live} live` : ''}</span></button></div>` : '';
  const body = S.tab === 'tasks' ? `<div class="scroll ptasks" data-keep="p-tasks-${g.id}">${rail(m, g, ts, recs)}</div>` : `<div class="conv" data-keep="conv-${g.id}">${g.chat.map((c) => msgHTML(m, c)).join('')}</div>`;
  return { html: `${ptop(m.name, g.title, '', right, others)}${head}${seg}${body}`, foot: responseArea(m, g.id, S.tab === 'tasks' ? 'all' : 'goal') };
}
function phoneView() {
  const m = M(); let html, foot = '';
  if (S.pList) html = phoneList();
  else if (S.view === 'settings') html = `${ptop(m.name, 'Settings', '', '')}${settingsPage()}`;
  else if (S.view === 'goal') { const r = phoneGoal(m); html = r.html; foot = r.foot; }
  else if (S.pws) { html = `${ptop(m.name, 'Workspace chat', esc(m.trunk ? 'Rules, records and recurring work' : 'Projects, rules and recurring work'), '')}<div class="conv" data-keep="conv-ws-${m.id}">${m.ws.chat.map((c) => msgHTML(m, c)).join('')}</div>`; foot = responseArea(m, '__ws', 'ws'); }
  else html = phoneWorkspace(m);
  return `<div class="pscreen">${html}${foot ? `<div class="gcompose pfoot">${foot}</div>` : ''}</div>`;
}
function phoneBack() {
  if (S.pList) return;
  if (S.view === 'goal') {
    if (S.tab === 'all') { S.tab = 'tasks'; return; }
    if (!['chat', 'tasks'].includes(S.tab)) { S.tab = S.prevTab || 'chat'; S.prevTab = S.tab === 'all' ? 'tasks' : null; S.forceBottom = S.tab === 'chat'; return; }
    go('home'); return;
  }
  if (S.view === 'settings' || S.pws) { go('home'); return; }
  S.pList = true; S.drawer = []; S.menu = null;
}
/* Test helper: makes a desktop control reachable on the phone the way a person would, by tapping back or Tasks. */
function reveal(uc) {
  const vis = () => [...document.querySelectorAll(`#proto [data-uc="${uc}"]`)].some((e) => e.getClientRects().length > 0);
  if (!isPhone() || vis()) return true;
  const m = M();
  if (S.view === 'goal') {
    const tid = uc.replace(/^(tab-|rail-task-)/, '');
    if (/^(rail-|toggle-|at-|tab-)/.test(uc) && uc !== 'tab-chat' && uc !== 'tab-close') {
      if (uc === 'tab-all') { act({ dataset: { act: 'p-tasks' } }); return vis(); }
      if (S.tab !== 'tasks' && !(uc.startsWith('at-') && S.tab === 'all')) { phoneToTasks(); if (vis()) return true; }
      if (uc.startsWith('tab-') && m.tasks[tid]) { act({ dataset: { act: 'tab', v: tid } }); return 'done'; }
    }
    if (uc === 'tab-close') { phoneBack(); render(); return true; }
  }
  if (uc === 'nav-home') { go('home'); render(); return true; }
  for (let i = 0; i < 4 && !vis(); i++) { if (S.pList) break; phoneBack(); render(); }
  return vis();
}
function phoneToTasks() { S.tab = 'tasks'; S.prevTab = null; render(); }
