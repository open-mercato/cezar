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
  pausegoal: 'The goal’s controls sit in its top bar: ✓ marks it as done, and ⋯ holds its kind, memory and goal settings.',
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
  'ar-auto': 'Your review of #817 was requested: the job starts a review task that drafts while you watch. Then open Tasks and the job “Find reviews requested from you” under Recurring.',
  'nt-capture': 'In the workspace chat, type “Pixel weighs 12.4 kg today”. It lands on main in personal/pixel.md.',
  'nt-calc': 'In the workspace chat, ask “How much do I save if I overpay 2,000 now?”. Say “save it” to write it into finance/mortgage.md.',
};
function ptop(back, title, sub, right, need, uc) {
  return `<div class="ptop">${back ? `<button class="pback ${need ? 'is-need' : ''}" data-act="p-back" data-uc="${uc || 'p-back'}" aria-label="Back to ${esc(back)}">${I('back', 's18')}<span>${esc(back)}</span></button>` : ''}<div class="ptitle-c"><b>${esc(title)}</b>${sub ? `<span>${sub}</span>` : ''}</div><div class="pright">${right || ''}</div></div>`;
}
function phoneList() {
  const goalRow = (m, gid) => { const g = m.goals[gid]; const nd = goalNeeds(m, gid); return `<button class="pgoal sub ${nd ? 'is-need' : g.unread ? 'is-new' : ''} ${g.done ? 'done' : ''}" data-act="goal" data-id="${gid}" data-uc="row-${gid}"><span class="soft" aria-label="${g.kind === 'ongoing' ? 'Recurring' : 'One-off'}">${I(g.kind === 'ongoing' ? 'repeat' : 'target', 's14')}</span><span class="grow"><span class="pg-t">${esc(g.title)}</span>${nd ? `<span class="pg-n you">Next: ${esc(lc(g.next || 'your answer'))}</span>` : ''}</span><span class="soft tm">${esc(g.lastAt || '')}</span></button>`; };
  const rows = W.morder.map((id) => {
    const m = W.mgrs[id]; const cur = id === S.mgr; const cls = needsMgr(m) ? 'is-need' : unreadMgr(m) ? 'is-new' : '';
    const row = `<button class="mrow prow-w ${cls}" data-act="mgr" data-id="${id}" data-uc="nav-mgr-${id}" aria-current="${cur}">${avatar(36, m.color)}<span class="grow"><span class="nm">${esc(m.name)}</span><span class="ln">${esc(mgrLine(m))}</span></span>${I('msg', 's14 soft')}</button>`;
    if (!cur) return row;
    const dn = doneGoals(m);
    return row + `<div class="pgoals">${activeGoals(m).map((gid) => goalRow(m, gid)).join('')}${dn.length ? `<button class="fold" data-act="side-done" data-uc="nav-done">${I(S.sideDone ? 'down' : 'chev', 's12')}${word(dn.length)} done</button>${S.sideDone ? dn.map((gid) => goalRow(m, gid)).join('') : ''}` : ''}<button class="pgoal add sub" data-act="new-goal" data-uc="nav-new-goal"><span class="soft">${I('plus', 's14')}</span><span class="grow">New goal</span></button></div>`;
  }).join('');
  const right = `<button class="iconbtn" data-act="palette" data-uc="search" aria-label="Search everything">${I('search')}</button>`;
  return `<div class="ptop"><span class="ptitle-c">${lockup()}</span><button class="pvtag" data-act="gsettings" data-v="view" data-uc="preview-tag" title="The manager view is a preview. You can go back to Classic at any time.">Preview</button><div class="pright">${right}</div></div><div class="scroll pbody"><div class="plist">${rows}</div><button class="mrow prow-w" data-act="new-ws" data-uc="new-ws"><span class="plusav">${I('plus', 's14')}</span><span class="nm">New workspace</span></button></div>`;
}
/* Round 3: a workspace opens on its chat; its goals live in the list, as in the desktop sidebar. */
function phoneWorkspace(m) {
  const calm = !loudDecs(m).length; const n = m.handled.length;
  const others = W.morder.some((id) => id !== m.id && needsMgr(W.mgrs[id])) || activeGoals(m).some((g) => goalNeeds(m, g));
  const info = m.onBackup ? `<span class="anchor"><button class="ibtn" data-act="acct-menu" data-uc="acct-info" aria-label="Answering with the backup account">${I('info')}</button>${S.menu === 'acct' ? acctPop(m) : ''}</span>` : '';
  const right = `<button class="pvtag" data-act="gsettings" data-v="view" data-uc="preview-tag" title="The manager view is a preview. You can go back to Classic at any time.">Preview</button>${info}<button class="iconbtn" data-act="settings" data-uc="settings" aria-label="Settings for ${esc(m.name)}">${I('set')}</button>`;
  const held = (W.held[m.id] || []).length;
  const status = m.starting ? `<p class="starting"><span class="spin"></span>Getting to know ${esc(m.projects.map((p) => p[0]).join(', '))}…</p>` : `<p class="pstatus">${m.sleeping ? `<b>Out of tokens:</b> sleeps ${esc(m.sleeping)}. ` : ''}${calm ? '<b class="calm">Nothing needs you.</b> ' : ''}${m.paused ? `Paused ${esc(m.paused)}. ` : ''}Last check ${esc(m.checked)}.${held ? ` ${word(held)} ${held === 1 ? 'update waits' : 'updates wait'} for you.` : ''} ${m.paused ? '<button class="linkbtn" data-act="resume" data-uc="resume">Resume</button>' : `<span class="anchor"><button class="linkbtn" data-act="pause-menu" data-uc="pause-btn">Pause</button>${S.menu === 'pause' ? pauseMenu() : ''}</span>`}${n ? ` · <button class="linkbtn" data-act="drawer" data-v="handled" data-uc="handled">${word(n)} handled</button>` : ''}</p>`;
  const first = !m.gorder.length ? firstGoalCard(m) : '';
  return { html: `${ptop('Workspaces', m.name, esc(m.role), right, others)}${m.starting ? `<div class="pghead">${status}</div>` : ''}<div class="conv" data-keep="conv-ws-${m.id}">${m.ws.chat.map((c) => msgHTML(m, c)).join('')}${first}</div>`, foot: responseArea(m, '__ws', 'ws') };
}
function phoneGoal(m) {
  const g = m.goals[S.goal]; const ts = goalTasks(m, g.id); const recs = goalRecs(m, g.id);
  const t = !['chat', 'all', 'tasks'].includes(S.tab) ? m.tasks[S.tab] : null;
  const others = activeGoals(m).some((x) => x !== g.id && goalNeeds(m, x)) || W.morder.some((id) => id !== m.id && needsMgr(W.mgrs[id]));
  if (t) {
    const back = S.prevTab === 'all' ? 'All tasks' : S.prevTab === 'tasks' ? 'Tasks' : g.title;
    return { html: `${ptop(back, t.t, esc(g.title), '', false, 'tab-close')}${taskView(m, g, t)}`, foot: responseArea(m, g.id, 'task', t) };
  }
  if (S.tab === 'all') return { html: `${ptop('Tasks', 'All tasks', esc(g.title), '')}${allTasksView(m, g, ts)}`, foot: responseArea(m, g.id, 'all') };
  if (S.tab === 'tasks') return { html: `${ptop(g.title, 'Tasks', esc(`${ts.length} ${ts.length === 1 ? 'task' : 'tasks'}${recs.length ? ` · ${recs.length} ${recs.length === 1 ? 'job' : 'jobs'}` : ''}`), '')}<div class="scroll ptasks" data-keep="p-tasks-${g.id}">${rail(m, g, ts, recs)}</div>`, foot: responseArea(m, g.id, 'all') };
  const menu = S.menu === 'goal' ? goalMenu(m, g, true) : '';
  const live = ts.filter((x) => LIVE.includes(x.st)).length;
  const tasksBtn = ts.length || recs.length || g.kind === 'ongoing' ? `<button class="iconbtn ptasks-btn ${g.tabNew ? 'is-new' : ''}" data-act="p-tasks" data-uc="ptab-tasks" aria-label="Tasks: ${ts.length}${live ? `, ${live} running` : ''}" title="Tasks">${I('list')}<span>${ts.length}</span></button>` : '';
  const right = `${tasksBtn}${g.done ? '' : `<button class="iconbtn" data-act="goal-close" data-uc="goal-done" aria-label="Mark goal as done" title="Mark goal as done">${I('check')}</button>`}<span class="anchor"><button class="iconbtn" data-act="goal-menu" data-uc="goal-menu" aria-label="More for this goal">${I('more')}</button>${menu}</span>`;
  const nd = goalNeeds(m, g.id);
  const kind = I(g.kind === 'ongoing' ? 'repeat' : 'target', 's14');
  return { html: `${ptop('Goals', g.title, `${kind} ${g.kind === 'ongoing' ? 'Recurring' : 'One-off'}`, right, others)}<div class="conv" data-keep="conv-${g.id}">${g.chat.map((c) => msgHTML(m, c)).join('')}</div>`, foot: responseArea(m, g.id, 'goal') };
}
/* The app's bottom bar (PhoneBottomBar): Now · Tasks · Manager · More, Manager the default here. */
function phoneBar() {
  const n = W.morder.reduce((a, id) => a + loudDecs(W.mgrs[id]).length, 0);
  const tab = (k, label, icon, extra) => `<button class="pbar-i ${S.ptab === k ? 'on' : ''}" data-act="p-tab" data-v="${k}" data-uc="pbar-${k}" ${S.ptab === k ? 'aria-current="page"' : ''}${extra || ''}>${I(icon, 's20')}<span>${label}</span>${k === 'now' && n ? `<b class="pbar-n" aria-hidden="true">${n > 99 ? '99+' : n}</b>` : ''}${k === 'manager' && n && S.ptab !== 'manager' ? '<i class="pbar-dot" aria-hidden="true"></i>' : ''}${k === 'more' && hasUpdate() ? '<i class="udot pbar-u" aria-hidden="true"></i>' : ''}</button>`;
  return `<nav class="pbar" aria-label="App">${tab('now', 'Now', 'cdot', n ? ` aria-label="Now, ${n} ${n === 1 ? 'thing needs' : 'things need'} you"` : '')}${tab('tasks', 'Tasks', 'lchecks')}${tab('manager', 'Manager', 'bot')}${tab('more', 'More', 'more')}</nav>`;
}
function phoneNow() {
  const rows = W.morder.flatMap((id) => { const m = W.mgrs[id]; return loudDecs(m).map((d) => ({ m, d })); });
  const row = ({ m, d }) => { const g = G(m, d.goal); return `<button class="pnow" data-act="p-open-dec" data-id="${m.id}:${d.id}" data-uc="now-${d.id}">${avatar(28, m.color)}<span class="grow"><span class="pn-k"><b>${esc(g ? (g.id === '__ws' ? 'Workspace chat' : g.title) : '')}</b> asks · ${esc(m.name)}</span><span class="pn-q">${esc(d.kind === 'send' ? chatQ(m, d) : d.q)}</span><span class="pn-s">${esc(KLABEL[d.kind] || 'Needs you')} · ${esc(d.at)}</span></span>${I('chev', 's14 soft')}</button>`; };
  return `${ptop('', 'Now', 'What needs you, across your workspaces', '')}<div class="scroll pbody" data-keep="p-now">${rows.length ? rows.map(row).join('') : '<p class="pempty"><b class="calm">Nothing needs you.</b><br>Your workspaces keep working; anything that needs you lands here.</p>'}</div>`;
}
function phoneTasks() {
  const all = W.morder.flatMap((id) => Object.values(W.mgrs[id].tasks).map((t) => ({ m: W.mgrs[id], t })));
  const liveT = all.filter(({ t }) => t.st === 'running' || t.st === 'queued');
  const wait = all.filter(({ t }) => t.st === 'waiting' || t.st === 'failed');
  const recent = all.filter(({ t }) => !LIVE.includes(t.st) && t.st !== 'failed' && !t.day).sort((a, b) => b.t.ord - a.t.ord).slice(0, 12);
  const row = ({ m, t }) => { const p = t.pr && m.prs[t.pr]; return `<div class="ritem" role="button" tabindex="0" data-act="p-open-task" data-id="${m.id}:${t.id}" data-uc="ptask-${t.id}"><span class="dot ${tdot(t)}"></span><span class="grow"><span class="rt">${esc(t.t)}</span><span class="sub">${p ? prChip(p) : ''}${isReview(t) ? vdPill(t) : ''}<span>${esc(m.name)} · ${tlabel(t)} ${esc(t.at)}</span></span></span></div>`; };
  const sec = (h, list) => (list.length ? `<div class="rsec"><h4>${h} <span class="cnt">${list.length}</span></h4>${list.map(row).join('')}</div>` : '');
  return `${ptop('', 'Tasks', 'Across your workspaces', '')}<div class="scroll pbody rail ptasks-all" data-keep="p-tasks-all">${sec('Running', liveT)}${sec('Waiting for you', wait)}${sec('Finished today', recent)}</div>`;
}
function phoneMore() {
  const m = M() || { name: 'this workspace' };
  const real = (act, label, icon, uc) => `<button class="pmore" data-act="${act}" data-uc="${uc}">${I(icon, 's18')}<span class="grow">${label}</span>${I('chev', 's14 soft')}</button>`;
  const ph = (label, icon) => `<div class="pmore ph">${I(icon, 's18')}<span class="grow">${label}</span><span class="soft small">Not in this prototype</span></div>`;
  const u = UPD(); const th = S.theme || 'dark';
  const ver = `<button class="pmore" data-act="version" data-uc="more-version">${I('refresh', 's18')}<span class="grow">cezar <span class="mono">v${u.cur}</span></span>${u.latest ? `<span class="upd"><i class="udot static"></i>v${u.latest} available</span>` : '<span class="soft small">Up to date</span>'}</button>`;
  const theme = `<div class="plab">Theme</div><div class="mp-theme" role="radiogroup" aria-label="Theme">${[['system', 'System', 'monitor'], ['dark', 'Dark', 'moon'], ['light', 'Light', 'sun']].map(([v, l, ic]) => `<button role="radio" aria-checked="${th === v}" data-act="theme" data-v="${v}" data-uc="theme-${v}">${I(ic, 's18')}<span>${l}</span></button>`).join('')}</div>`;
  return `${ptop('', 'More', '', '')}<div class="scroll pbody"><div class="plab">This machine</div>${meters()}${real('gsettings', `Agents and accounts${anySignedIn() ? '' : ' <span class="upd"><i class="udot static warn"></i>none signed in</span>'}`, 'bot', 'more-agents').replace('data-act="gsettings"', 'data-act="gsettings" data-v="agents"')}${real('gsettings', `View: ${VIEW === 'classic' ? 'Classic' : 'Manager · Preview'} <span class="soft small">· Classic is one switch away</span>`, 'list', 'more-view').replace('data-act="gsettings"', 'data-act="gsettings" data-v="view"')}${real('palette', 'Search everything', 'search', 'more-search')}${M() ? real('p-settings', `Settings for ${esc(m.name)}`, 'set', 'more-settings') : ''}${real('gsettings', 'Global settings', 'gear', 'more-gsettings')}${real('new-ws', 'New workspace', 'plus', 'more-new-ws')}${real('gsettings', 'Your phone', 'phone', 'more-phone').replace('data-act="gsettings"', 'data-act="gsettings" data-v="phone"')}${real('toast', 'Tools', 'wrench', 'more-tools').replace('data-act="toast"', 'data-act="toast" data-v="In cezar this opens Tools: terminal, logs and diagnostics."')}${ver}${theme}<div class="plab">In the app</div>${ph('Projects', 'file')}${ph('Inbox', 'msg')}</div>`;
}
function phoneView() {
  const m = M(); let html, foot = '';
  const bar = S.view === 'settings' && S.ptab === 'manager' ? '' : phoneBar();
  if (S.ptab === 'now') return `<div class="pscreen">${phoneNow()}</div>${bar}`;
  if (S.ptab === 'tasks') return `<div class="pscreen">${phoneTasks()}</div>${bar}`;
  if (S.ptab === 'more') return `<div class="pscreen">${phoneMore()}</div>${bar}`;
  if (S.view === 'gsettings') return `<div class="pscreen">${ptop('Back', 'Global settings', '', '')}<div class="scroll pbody">${gsettingsPage(true)}</div></div>`;
  if (S.pList) html = phoneList();
  else if (S.view === 'settings') html = `${ptop(m.name, 'Settings', '', '')}${settingsPage()}`;
  else if (S.view === 'goal') { const r = phoneGoal(m); html = r.html; foot = r.foot; }
  else { const r = phoneWorkspace(m); html = r.html; foot = r.foot; }
  return `<div class="pscreen">${html}${foot ? `<div class="gcompose pfoot">${foot}</div>` : ''}</div>${bar}`;
}
function phoneTab(v) {
  if (v === 'manager' && S.ptab === 'manager') { if (S.view === 'goal' && S.tab !== 'chat') S.tab = 'chat'; else S.pList = true; }
  S.ptab = v; S.drawer = []; S.menu = null;
}
function phoneBack() {
  if (S.view === 'gsettings') { gsBack(); return; }
  if (S.pList) return;
  if (S.view === 'goal') {
    if (S.tab === 'all') { S.tab = 'tasks'; return; }
    if (S.tab === 'tasks') { S.tab = 'chat'; S.forceBottom = true; return; }
    if (S.tab !== 'chat') { S.tab = S.prevTab || 'chat'; S.prevTab = S.tab === 'all' ? 'tasks' : null; S.forceBottom = S.tab === 'chat'; return; }
    go('home'); S.pList = true; return;
  }
  if (S.view === 'settings') { go('home'); return; }
  S.pList = true; S.drawer = []; S.menu = null;
}
/* Test helper: makes a desktop control reachable on the phone the way a person would, by tapping back or Tasks. */
function reveal(uc) {
  const vis = () => [...document.querySelectorAll(`#proto [data-uc="${uc}"]`)].some((e) => e.getClientRects().length > 0);
  if (!isPhone() || vis()) return true;
  if (S.ptab !== 'manager') { S.ptab = 'manager'; render(); if (vis()) return true; }
  const m = M();
  if (S.view === 'goal') {
    const tid = uc.replace(/^(tab-|rail-task-)/, '');
    if (/^(rail-|toggle-|at-|tab-)/.test(uc) && uc !== 'tab-chat' && uc !== 'tab-close') {
      if (uc === 'tab-all') { act({ dataset: { act: 'p-tasks' } }); return vis(); }
      if (S.tab !== 'tasks' && !(uc.startsWith('at-') && S.tab === 'all')) { phoneToTasks(); if (vis()) return true; }
      if (uc.startsWith('tab-') && m.tasks[tid]) { act({ dataset: { act: 'tab', v: tid } }); return 'done'; }
    }
    if (uc === 'tab-close') { phoneBack(); render(); return true; }
    if (uc === 'tab-chat') { for (let i = 0; i < 3 && S.tab !== 'chat'; i++) phoneBack(); render(); return 'done'; }
  }
  if (uc === 'nav-home' || uc === 'settings' || uc === 'ws-projects') { if (S.view !== 'home' || S.pList) go('home'); render(); return vis() || true; }
  for (let i = 0; i < 4 && !vis(); i++) { if (S.pList) break; phoneBack(); render(); }
  return vis();
}
function phoneToTasks() { S.tab = 'tasks'; S.prevTab = null; render(); }
