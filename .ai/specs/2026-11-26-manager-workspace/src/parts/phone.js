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
  const goalRow = (m, gid) => { const g = m.goals[gid]; const nd = goalNeeds(m, gid); return `<button class="pgoal sub ${nd ? 'is-need' : g.unread ? 'is-new' : ''} ${g.done ? 'done' : ''}" data-act="goal" data-id="${gid}" data-uc="row-${gid}"${holdAttr(`goal:${m.id}:${gid}`)}><span class="soft" aria-label="${g.kind === 'ongoing' ? 'Recurring' : 'One-off'}">${I(g.kind === 'ongoing' ? 'repeat' : 'target', 's14')}</span><span class="grow"><span class="pg-t">${esc(g.title)}</span>${nd ? `<span class="pg-n you">Next: ${esc(lc(g.next || 'your answer'))}</span>` : ''}</span><span class="soft tm">${esc(g.lastAt || '')}</span></button>`; };
  const rows = W.morder.map((id) => {
    const m = W.mgrs[id]; const cur = id === S.mgr; const cls = needsMgr(m) ? 'is-need' : unreadMgr(m) ? 'is-new' : '';
    const row = `<button class="mrow prow-w ${cls}" data-act="mgr" data-id="${id}" data-uc="nav-mgr-${id}" aria-current="${cur}"${holdAttr(`ws:${id}`)}>${avatar(36, m.color)}<span class="grow"><span class="nm">${esc(m.name)}</span><span class="ln">${esc(mgrLine(m))}</span></span>${I('msg', 's14 soft')}</button>`;
    if (!cur) return row;
    const dn = doneGoals(m);
    return row + `<div class="pgoals">${activeGoals(m).map((gid) => goalRow(m, gid)).join('')}${dn.length ? `<button class="fold" data-act="side-done" data-uc="nav-done">${I(S.sideDone ? 'down' : 'chev', 's12')}${word(dn.length)} done</button>${S.sideDone ? dn.map((gid) => goalRow(m, gid)).join('') : ''}` : ''}<button class="pgoal add sub" data-act="new-goal" data-uc="nav-new-goal"><span class="soft">${I('plus', 's14')}</span><span class="grow">New goal</span></button></div>`;
  }).join('');
  const right = `<button class="iconbtn" data-act="new-goal" data-uc="list-new-goal" aria-label="New goal" title="New goal">${I('plus')}</button><button class="iconbtn" data-act="palette" data-uc="search" aria-label="Search everything">${I('search')}</button>`;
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
  const tab = (k, label, icon, extra) => `<button class="pbar-i ${S.ptab === k ? 'on' : ''}" data-act="p-tab" data-v="${k}" data-uc="pbar-${k}"${holdAttr(`tab:${k}`)} ${S.ptab === k ? 'aria-current="page"' : ''}${extra || ''}>${I(icon, 's20')}<span>${label}</span>${k === 'now' && n ? `<b class="pbar-n" aria-hidden="true">${n > 99 ? '99+' : n}</b>` : ''}${k === 'manager' && n && S.ptab !== 'manager' ? '<i class="pbar-dot" aria-hidden="true"></i>' : ''}${k === 'more' && hasUpdate() ? '<i class="udot pbar-u" aria-hidden="true"></i>' : ''}</button>`;
  return `<nav class="pbar" aria-label="App">${tab('now', 'Now', 'cdot', n ? ` aria-label="Now, ${n} ${n === 1 ? 'thing needs' : 'things need'} you"` : '')}${tab('tasks', 'Tasks', 'lchecks')}${tab('manager', 'Manager', 'bot')}${tab('more', 'More', 'more')}</nav>`;
}
function phoneNow() {
  const rows = W.morder.filter((id) => !S.nowScope || id === S.nowScope).flatMap((id) => { const m = W.mgrs[id]; return loudDecs(m).map((d) => ({ m, d })); });
  const row = ({ m, d }) => { const g = G(m, d.goal); return `<button class="pnow" data-act="p-open-dec" data-id="${m.id}:${d.id}" data-uc="now-${d.id}"${holdAttr(`now:${m.id}:${d.id}`)}>${avatar(28, m.color)}<span class="grow"><span class="pn-k"><b>${esc(g ? (g.id === '__ws' ? 'Workspace chat' : g.title) : '')}</b> asks · ${esc(m.name)}</span><span class="pn-q">${esc(d.kind === 'send' ? chatQ(m, d) : d.q)}</span><span class="pn-s">${esc(KLABEL[d.kind] || 'Needs you')} · ${esc(d.at)}</span></span>${I('chev', 's14 soft')}</button>`; };
  return `${ptop('', 'Now', S.nowScope && W.mgrs[S.nowScope] ? `Only ${esc(W.mgrs[S.nowScope].name)} · <button class="linkbtn" data-act="h-scope" data-v="" data-uc="now-all">all</button>` : 'What needs you, across your workspaces', '')}<div class="scroll pbody" data-keep="p-now">${rows.length ? rows.map(row).join('') : '<p class="pempty"><b class="calm">Nothing needs you.</b><br>Your workspaces keep working; anything that needs you lands here.</p>'}</div>`;
}
function phoneTasks() {
  const all = W.morder.flatMap((id) => Object.values(W.mgrs[id].tasks).map((t) => ({ m: W.mgrs[id], t })));
  const liveT = all.filter(({ t }) => t.st === 'running' || t.st === 'queued');
  const wait = all.filter(({ t }) => t.st === 'waiting' || t.st === 'failed');
  const recent = all.filter(({ t }) => !LIVE.includes(t.st) && t.st !== 'failed' && !t.day).sort((a, b) => b.t.ord - a.t.ord).slice(0, 12);
  const row = ({ m, t }) => { const p = t.pr && m.prs[t.pr]; return `<div class="ritem" role="button" tabindex="0" data-act="p-open-task" data-id="${m.id}:${t.id}" data-uc="ptask-${t.id}"${holdAttr(`task:${m.id}:${t.id}`)}><span class="dot ${tdot(t)}"></span><span class="grow"><span class="rt">${esc(t.t)}</span><span class="sub">${p ? prChip(p) : ''}${isReview(t) ? vdPill(t) : ''}<span>${esc(m.name)} · ${tlabel(t)} ${esc(t.at)}</span></span></span></div>`; };
  const sec = (h, list) => (list.length ? `<div class="rsec"><h4>${h} <span class="cnt">${list.length}</span></h4>${list.map(row).join('')}</div>` : '');
  const tf = S.tfilter || '';
  return `${ptop('', 'Tasks', tf ? `${tf === 'running' ? 'Running' : 'Waiting for you'} · <button class="linkbtn" data-act="h-tfilter" data-v="" data-uc="tasks-all">all</button>` : 'Across your workspaces', '')}<div class="scroll pbody rail ptasks-all" data-keep="p-tasks-all">${!tf || tf === 'running' ? sec('Running', liveT) : ''}${!tf || tf === 'waiting' ? sec('Waiting for you', wait) : ''}${!tf ? sec('Finished today', recent) : ''}</div>`;
}
function phoneMore() {
  const m = M() || { name: 'this workspace' };
  const real = (act, label, icon, uc) => `<button class="pmore" data-act="${act}" data-uc="${uc}">${I(icon, 's18')}<span class="grow">${label}</span>${I('chev', 's14 soft')}</button>`;
  const ph = (label, icon) => `<div class="pmore ph">${I(icon, 's18')}<span class="grow">${label}</span><span class="soft small">Not in this prototype</span></div>`;
  const u = UPD(); const th = S.theme || 'dark';
  const ver = `<button class="pmore" data-act="version" data-uc="more-version">${I('refresh', 's18')}<span class="grow">cezar <span class="mono">v${u.cur}</span></span>${u.latest ? `<span class="upd"><i class="udot static"></i>v${u.latest} available</span>` : '<span class="soft small">Up to date</span>'}</button>`;
  const theme = `<div class="plab">Theme</div><div class="mp-theme" role="radiogroup" aria-label="Theme">${[['system', 'System', 'monitor'], ['dark', 'Dark', 'moon'], ['light', 'Light', 'sun']].map(([v, l, ic]) => `<button role="radio" aria-checked="${th === v}" data-act="theme" data-v="${v}" data-uc="theme-${v}">${I(ic, 's18')}<span>${l}</span></button>`).join('')}</div>`;
  return `${ptop('', 'More', '', '')}<div class="scroll pbody"><div class="plab">This machine</div>${meters()}${real('gsettings', `Agents and accounts${anySignedIn() ? '' : ' <span class="upd"><i class="udot static warn"></i>none signed in</span>'}`, 'bot', 'more-agents').replace('data-act="gsettings"', 'data-act="gsettings" data-v="agents"')}${real('gsettings', `View: ${VIEW === 'classic' ? 'Classic' : 'Manager · Preview'} <span class="soft small">· Classic is one switch away</span>`, 'list', 'more-view').replace('data-act="gsettings"', 'data-act="gsettings" data-v="view"')}${real('palette', 'Search everything', 'search', 'more-search')}${M() ? real('p-settings', `Settings for ${esc(m.name)}`, 'set', 'more-settings') : ''}${real('gsettings', 'Global settings', 'gear', 'more-gsettings')}${real('new-ws', 'New workspace', 'plus', 'more-new-ws')}${real('gsettings', 'Your phone', 'phone', 'more-phone').replace('data-act="gsettings"', 'data-act="gsettings" data-v="phone"')}${real('toast', 'Tools', 'wrench', 'more-tools').replace('data-act="toast"', 'data-act="toast" data-v="In cezar this opens Tools: terminal, logs and diagnostics."')}${ver}${theme}</div>`;
}
function phoneView() { return phoneView0() + holdSheet(); }
function phoneView0() {
  const m = M(); let html, foot = '';
  const home = PNAV === 'home';
  const back = (t) => ptop('Home', t, '', '', false, 'p-home');
  const bar = home || (S.view === 'settings' && S.ptab === 'manager') ? '' : holdHint() + phoneBar();
  if (home && S.ptab === 'now') return `<div class="pscreen">${back('Now')}${phoneNow().replace(/^<div class="ptop">[\s\S]*?<\/div><\/div>/, '')}</div>`;
  if (home && S.ptab === 'tasks') return `<div class="pscreen">${back('Tasks')}${phoneTasks().replace(/^<div class="ptop">[\s\S]*?<\/div><\/div>/, '')}</div>`;
  if (home && S.ptab === 'more') return `<div class="pscreen">${back('More')}${phoneMore().replace(/^<div class="ptop">[\s\S]*?<\/div><\/div>/, '')}</div>`;
  if (home && S.pList && S.view !== 'gsettings') return `<div class="pscreen">${phoneHomeB().replace('<div class="scroll pbody homeb">', `<div class="scroll pbody homeb">${holdHint()}`)}</div>`;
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
  if (PNAV === 'home' && S.ptab !== 'manager') { S.ptab = 'manager'; S.pList = true; return; }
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
/* ============================== phone navigation (round 3i) ============================== */
/* Tap opens, press and hold (450 ms, as the app's tab quick actions) shows that thing's actions, on tabs and rows
 * alike. PNAV picks the model: the app's tab bar (recommended) or one home screen with no bar. */
let PNAV = 'tabs';
try { PNAV = localStorage.getItem('cezar-proto-pnav') === 'home' ? 'home' : 'tabs'; } catch (e) { PNAV = 'tabs'; }
function setPnav(v) { PNAV = v; try { localStorage.setItem('cezar-proto-pnav', v); } catch (e) { /* sandboxed */ } }
let HOLD_SEEN = false;
try { HOLD_SEEN = localStorage.getItem('cezar-proto-hold-seen') === '1'; } catch (e) { HOLD_SEEN = false; }
function seenHold() { HOLD_SEEN = true; try { localStorage.setItem('cezar-proto-hold-seen', '1'); } catch (e) { /* sandboxed */ } }
function holdHint() {
  if (HOLD_SEEN) return '';
  return `<div class="hhint" role="note" data-uc="hold-hint">${I('info', 's14')}<span class="grow">Tip: press and hold a ${PNAV === 'tabs' ? 'tab, ' : ''}goal, workspace or task for its shortcuts.</span><button class="linkbtn" data-act="hold-hint-x" data-uc="hold-hint-x">Got it</button></div>`;
}
const holdAttr = (key) => ` data-hold="${key}"`;
function holdItems(key) {
  const [k, a, b] = key.split(':');
  const it = (act, icon, label, uc, extra) => `<button data-act="${act}" data-uc="${uc}"${extra || ''}>${I(icon, 's16')}<span class="grow">${label}</span></button>`;
  const ws = M(); const all = W.morder.map((id) => W.mgrs[id]);
  if (k === 'tab' && a === 'now') {
    const first = all.flatMap((m) => loudDecs(m).map((d) => [m, d]))[0];
    return { t: 'Now', b: `${first ? it('p-open-dec', 'cdot', 'Answer the next one', 'h-next', ` data-id="${first[0].id}:${first[1].id}"`) : ''}${all.filter((m) => loudDecs(m).length).map((m) => it('h-scope', 'home', `Only ${esc(m.name)} <span class="soft">${loudDecs(m).length}</span>`, `h-scope-${m.id}`, ` data-v="${m.id}"`)).join('')}${S.nowScope ? it('h-scope', 'list', 'Every workspace', 'h-scope-all', ' data-v=""') : ''}` };
  }
  if (k === 'tab' && a === 'tasks') {
    const ts = all.flatMap((m) => Object.values(m.tasks));
    return { t: 'Tasks', b: [['running', 'Running', ts.filter((t) => t.st === 'running').length], ['waiting', 'Waiting for you', ts.filter((t) => t.st === 'waiting' || t.st === 'failed').length], ['', 'Everything', 0]].map(([v, l, n]) => it('h-tfilter', v ? 'lchecks' : 'list', `${l}${n ? ` <span class="soft">${n}</span>` : ''}`, `h-tasks-${v || 'all'}`, ` data-v="${v}"`)).join('') };
  }
  if (k === 'tab' && a === 'manager') {
    const recent = ws ? activeGoals(ws).slice(0, 3) : [];
    return { t: ws ? ws.name : 'Manager', b: `${ws ? it('new-goal', 'plus', `New goal in ${esc(ws.name)}`, 'h-new-goal') : ''}${recent.map((gid) => it('h-goal', ws.goals[gid].kind === 'ongoing' ? 'repeat' : 'target', esc(ws.goals[gid].title), `h-goal-${gid}`, ` data-v="${ws.id}:${gid}"`)).join('')}<div class="ph">Switch workspace</div>${all.map((m) => it('h-ws', 'home', `${esc(m.name)}${needsMgr(m) ? ' <span class="nb">•</span>' : ''}`, `h-ws-${m.id}`, ` data-v="${m.id}"`)).join('')}${it('new-ws', 'plus', 'New workspace', 'h-new-ws')}` };
  }
  if (k === 'tab' && a === 'more') {
    return { t: 'More', b: `${it('gsettings', 'bot', 'Agents and accounts', 'h-agents', ' data-v="agents"')}${it('gsettings', 'gear', 'Global settings', 'h-gsettings')}${it('set-view', 'list', VIEW === 'classic' ? 'Back to Manager · Preview' : 'Switch to Classic', 'h-view', ` data-v="${VIEW === 'classic' ? 'manager' : 'classic'}"`)}` };
  }
  if (k === 'goal') {
    const m = W.mgrs[a]; const g = m && m.goals[b]; if (!g) return null;
    return { t: g.title, b: `${it('h-goal', 'chev', 'Open', 'h-open', ` data-v="${a}:${b}"`)}${it('h-goal-tasks', 'list', 'Its tasks', 'h-goal-tasks', ` data-v="${a}:${b}"`)}${g.done ? it('h-goal-reopen', 'refresh', 'Reopen', 'h-reopen', ` data-v="${a}:${b}"`) : it('h-goal-done', 'check', 'Mark goal as done', 'h-done', ` data-v="${a}:${b}"`)}${it('h-goal-mem', 'msg', 'Memory', 'h-memory', ` data-v="${a}:${b}"`)}${it('h-goal-set', 'set', 'Goal settings', 'h-goal-settings', ` data-v="${a}:${b}"`)}` };
  }
  if (k === 'ws') {
    const m = W.mgrs[a]; if (!m) return null;
    return { t: m.name, b: `${it('h-ws', 'msg', 'Open the workspace chat', 'h-ws-open', ` data-v="${a}"`)}${it('h-ws-new', 'plus', 'New goal here', 'h-ws-new', ` data-v="${a}"`)}${it('h-ws-set', 'set', 'Workspace settings', 'h-ws-settings', ` data-v="${a}"`)}${m.paused ? it('h-ws-resume', 'play', 'Resume', 'h-ws-resume', ` data-v="${a}"`) : it('h-ws-pause', 'pause', 'Pause for an hour', 'h-ws-pause', ` data-v="${a}"`)}` };
  }
  if (k === 'task') {
    const m = W.mgrs[a]; const t = m && m.tasks[b]; if (!t) return null;
    return { t: t.t, b: `${it('p-open-task', 'chev', 'Open', 'h-task-open', ` data-id="${a}:${b}"`)}${it('h-task-goal', 'target', 'Open its goal', 'h-task-goal', ` data-v="${a}:${b}"`)}${it('toast', 'ext', 'Open full task', 'h-task-full', ' data-v="In cezar this opens the full task: its whole thread, diff and files."')}${t.st === 'running' ? it('h-task-stop', 'x', 'Stop', 'h-task-stop', ` data-v="${a}:${b}"`) : ''}` };
  }
  if (k === 'now') {
    const m = W.mgrs[a]; const d = m && m.decs[b]; if (!d) return null; const g = G(m, d.goal);
    return { t: d.kind === 'send' ? chatQ(m, d) : d.q, b: `${it('p-open-dec', 'chev', 'Open', 'h-now-open', ` data-id="${a}:${b}"`)}${g && d.goal !== '__ws' ? it('h-goal', 'target', `Open “${esc(cut(g.title, 30))}”`, 'h-now-goal', ` data-v="${a}:${d.goal}"`) : ''}${d.kind === 'question' && !d.noDelegate ? it('h-delegate', 'zap', 'Let the manager decide', 'h-delegate', ` data-v="${a}:${b}"`) : ''}` };
  }
  return null;
}
function holdSheet() {
  if (!S.hold) return '';
  const h = holdItems(S.hold); if (!h) return '';
  return `<div class="hscrim" data-act="hold-close"></div><div class="hsheet" role="menu" aria-label="${esc(h.t)} shortcuts" data-uc="hold-sheet"><div class="hs-h">${esc(cut(h.t, 60))}</div>${h.b}</div>`;
}
function phoneHomeB() {
  const m = M(); const all = W.morder.map((id) => W.mgrs[id]);
  const needs = all.flatMap((x) => loudDecs(x).map((d) => ({ m: x, d })));
  const nrow = ({ m: x, d }) => { const g = G(x, d.goal); return `<button class="pnow" data-act="p-open-dec" data-id="${x.id}:${d.id}" data-uc="now-${d.id}"${holdAttr(`now:${x.id}:${d.id}`)}><span class="grow"><span class="pn-k"><b>${esc(g ? (g.id === '__ws' ? 'Workspace chat' : g.title) : '')}</b> asks · ${esc(x.name)}</span><span class="pn-q">${esc(d.kind === 'send' ? chatQ(x, d) : d.q)}</span></span>${I('chev', 's14 soft')}</button>`; };
  const right = `<button class="iconbtn agbtn" data-act="gsettings" data-v="agents" data-uc="agents-btn" aria-label="Agents and accounts">${I('bot')}${anySignedIn() ? '' : '<i class="udot warn"></i>'}</button><button class="iconbtn gearbtn" data-act="p-more" data-uc="home-more" aria-label="Settings and more">${I('gear')}${hasUpdate() ? '<i class="udot"></i>' : ''}</button>`;
  const goals = m ? activeGoals(m).map((gid) => { const g = m.goals[gid]; const nd = goalNeeds(m, gid); return `<button class="pgoal ${nd ? 'is-need' : g.unread ? 'is-new' : ''}" data-act="goal" data-id="${gid}" data-uc="row-${gid}"${holdAttr(`goal:${m.id}:${gid}`)}><span class="soft">${I(g.kind === 'ongoing' ? 'repeat' : 'target', 's14')}</span><span class="grow"><span class="pg-t">${esc(g.title)}</span></span><span class="soft tm">${esc(g.lastAt || '')}</span></button>`; }).join('') : '';
  return `<div class="ptop"><span class="ptitle-c">${lockup()}</span><button class="pvtag" data-act="gsettings" data-v="view" data-uc="preview-tag">Preview</button><div class="pright">${right}</div></div><div class="scroll pbody homeb">${needs.length ? `<div class="plab">Needs you <span class="soft">${needs.length}</span></div>${needs.slice(0, 3).map(nrow).join('')}${needs.length > 3 ? `<button class="linkbtn seeall" data-act="p-now" data-uc="home-see-all">See all ${needs.length}</button>` : ''}` : '<p class="pempty"><b class="calm">Nothing needs you.</b></p>'}${m ? `<button class="wsw" data-act="hold-open" data-v="tab:manager" data-uc="ws-switch"${holdAttr(`ws:${m.id}`)}>${avatar(24, m.color)}<b class="grow">${esc(m.name)}</b>${I('down', 's14 soft')}</button><button class="pgoal sub" data-act="mgr" data-id="${m.id}" data-uc="nav-mgr-${m.id}"><span class="soft">${I('msg', 's14')}</span><span class="grow">Workspace chat</span></button>${goals}` : ''}<button class="linkbtn seeall" data-act="p-alltasks" data-uc="home-tasks">All tasks</button></div><button class="fab" data-act="new-goal" data-uc="fab-new-goal">${I('plus', 's16')}New goal</button>`;
}
