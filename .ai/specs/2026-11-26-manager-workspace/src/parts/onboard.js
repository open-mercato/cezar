/* ============================== onboarding an existing user (round 3b) ============================== */
/* First visit to the manager view with tasks, projects, automations and maybe managers already there. */
const OB_TASKS = { storefront: 31, 'orders-api': 18, 'mobile-app': 9, 'docs-site': 4, 'billing-api': 3, 'admin-web': 1 };
const OB_OPEN = [['Fix the cart badge count', 'storefront', 'failed'], ['Profile the search endpoint', 'storefront', 'running'], ['Review #2331', 'storefront', 'running'], ['Upgrade the payment SDK', 'orders-api', 'waiting'], ['Build 0.13 (iOS and Android)', 'mobile-app', 'running']];
function legacyWorld(variant) {
  emptyWorld(); W.kind = 'onboard';
  const autos = variant === 'tasks' ? [] : [
    { id: 'a1', t: 'Nightly tests', how: 'Every day at 02:00', proj: 'storefront', goal: 'Keep main green', on: true },
    { id: 'a2', t: 'Smoke test', how: 'Every hour', proj: 'storefront', goal: 'Keep main green', on: true },
    { id: 'a3', t: 'Review new pull requests', how: 'When a review is requested', proj: 'storefront, orders-api', goal: 'Keep pull requests reviewed', on: true },
    { id: 'a4', t: 'Weekly dependency updates', how: 'Every Monday at 07:00', proj: 'all projects', goal: 'Keep dependencies current', on: true }];
  const mgrs = variant === 'managers' ? [
    { id: 'm1', t: 'Release manager', projects: ['storefront', 'orders-api'], memory: ['Release notes group changes by area.', 'Releases go out on Thursdays.'], does: 'Cuts releases and writes their notes', into: 'goal', goal: 'Ship each release with notes', on: true },
    { id: 'm2', t: 'Mobile builds', projects: ['mobile-app'], memory: ['Testers get builds on Tuesdays and Thursdays.'], does: 'Builds and sends tester builds', into: 'goal', goal: 'Send tester builds twice a week', on: true }] : [];
  W.ob = { variant, done: '', projects: ALLKNOWN.map((p) => ({ p, n: OB_TASKS[p], on: true })), autos, mgrs };
  S.obOpen = null; S.mgr = null; S.view = 'home';
}
const obTotal = () => Object.values(OB_TASKS).reduce((a, b) => a + b, 0) + OB_OPEN.length;
function obRow(key, icon, title, sub, adjustable) {
  const open = S.obOpen === key;
  return `<div class="ob-row ${open ? 'open' : ''}"><span class="ob-ic">${I(icon, 's14')}</span><span class="grow"><span class="ob-t">${title}</span><span class="ob-s">${sub}</span></span><button class="tbtn" data-act="ob-open" data-v="${key}" data-uc="ob-adjust-${key}" aria-expanded="${open}">${open ? 'Done' : adjustable ? 'Adjust' : 'See where'}</button></div>`;
}
function obCheck(kind, id, on, label, sub, off) { return `<label class="ob-chk ${off ? 'off' : ''}"><input type="checkbox" ${on ? 'checked' : ''} ${off ? 'disabled' : ''} data-act="ob-toggle" data-v="${kind}:${id}" data-uc="ob-${kind}-${id}"><span class="grow"><span>${label}</span>${sub ? `<span class="ob-s">${sub}</span>` : ''}</span></label>`; }
function onboarding() {
  const o = W.ob; const ps = o.projects.filter((x) => x.on); const can = (x) => x.projects.every((p) => ps.some((y) => y.p === p)); const ms = o.mgrs.filter((x) => x.on && can(x)); const as = o.autos.filter((x) => x.on);
  const found = [`${o.projects.length} projects`, `${obTotal()} tasks`, o.autos.length ? `${o.autos.length} automations` : '', o.mgrs.length ? `${o.mgrs.length} managers` : ''].filter(Boolean);
  const foundList = S.obOpen === 'found' ? `<div class="ob-more"><p><b>Projects</b> ${o.projects.map((x) => `${esc(x.p)} <span class="soft">(${x.n} tasks)</span>`).join(', ')}</p><p><b>Open tasks</b> ${OB_OPEN.map(([t, , st]) => `${esc(t)} <span class="soft">· ${st}</span>`).join(', ')}</p>${o.autos.length ? `<p><b>Automations</b> ${o.autos.map((a) => `${esc(a.t)} <span class="soft">· ${esc(lc(a.how))}</span>`).join(', ')}</p>` : ''}${o.mgrs.length ? `<p><b>Managers</b> ${o.mgrs.map((x) => `${esc(x.t)} <span class="soft">· ${esc(x.projects.join(', '))}</span>`).join(', ')}</p>` : ''}</div>` : '';
  const rows = [];
  rows.push(obRow('projects', 'home', 'One workspace, <b>All projects</b>', `${ps.length === o.projects.length ? `All ${ps.length} projects` : `${ps.length} of ${o.projects.length} projects`}, write access. Its goals share them, with its rules and agent`, true));
  if (S.obOpen === 'projects') rows.push(`<div class="ob-more">${o.projects.map((x) => obCheck('p', x.p, x.on, `<span class="mono">${esc(x.p)}</span>`, `${x.n} tasks`)).join('')}</div>`);
  if (o.mgrs.length) {
    rows.push(obRow('mgrs', 'bot', `${ms.length ? `${word(ms.length)} ${ms.length === 1 ? 'manager becomes a goal' : 'managers become goals'}` : 'No managers carried over'}`, ms.length ? `${ms.map((x) => esc(x.t)).join(', ')}: recurring goals in the smallest workspace that sees their projects (All projects here). Each keeps its own memory.` : 'You can start goals later', true));
    if (S.obOpen === 'mgrs') rows.push(`<div class="ob-more">${o.mgrs.map((x) => obCheck('m', x.id, x.on && can(x), esc(x.t), can(x) ? `${esc(x.does)}. Becomes the recurring goal “${esc(x.goal)}” in All projects, working in ${esc(x.projects.join(', '))}, with its memory as the goal’s own.` : `Needs ${esc(x.projects.filter((p) => !ps.some((y) => y.p === p)).join(', '))}, which you left out. Tick ${x.projects.length === 1 ? 'it' : 'them'} under the workspace to bring this manager over.`, !can(x))).join('')}</div>`);
  }
  if (o.autos.length) {
    const gs = [...new Set(as.map((a) => a.goal))];
    rows.push(obRow('autos', 'repeat', `${as.length ? `${word(as.length)} ${as.length === 1 ? 'automation becomes a job' : 'automations become jobs'}` : 'No automations moved'}`, gs.length ? `Each job belongs to a recurring goal: ${gs.map(esc).join(', ')}` : 'They keep running as they are', true));
    if (S.obOpen === 'autos') rows.push(`<div class="ob-more">${o.autos.map((a) => obCheck('a', a.id, a.on, esc(a.t), `${esc(a.how)} · job in “${esc(a.goal)}”`)).join('')}</div>`);
  }
  rows.push(obRow('tasks', 'list', `Your ${obTotal()} tasks keep their history`, `${OB_OPEN.length} open ones land in “Finish open work”; the rest in “Earlier work”, for the record`, false));
  if (S.obOpen === 'tasks') rows.push(`<div class="ob-more">${OB_OPEN.map(([t, p, st]) => `<p class="ob-map"><span class="dot ${({ running: 'd-run', waiting: 'd-wait', failed: 'd-fail' })[st]}"></span>${esc(t)} <span class="soft">· ${esc(p)} → Finish open work</span></p>`).join('')}<p class="soft small">${obTotal() - OB_OPEN.length} finished tasks → Earlier work. Nothing is re-run or deleted.</p></div>`);
  return `<div class="scroll firstrun onboard" data-keep="onboard"><div class="fr-in"><p class="kick">Manager view · your first visit</p><h2>Set up cezar around your work?</h2><p class="lead">You already use cezar. I can arrange what is here so this view becomes your default. Nothing is deleted, moved off your disk or re-run.</p><p class="ob-found">Found ${found.map((x) => `<b>${esc(x)}</b>`).join(' · ')} <button class="linkbtn" data-act="ob-open" data-v="found" data-uc="ob-found">${S.obOpen === 'found' ? 'Hide' : 'See them'}</button></p>${foundList}<div class="ob-card" data-uc="ob-card"><p class="ob-h">I would create</p>${rows.join('')}</div><div class="ob-acts"><button class="btn btn-primary" data-act="ob-accept" data-uc="ob-accept" ${ps.length ? '' : 'disabled'}>Set it up</button><button class="btn btn-ghost" data-act="ob-manual" data-uc="ob-manual">Set it up myself</button></div><p class="soft small">You can change any of it later, from each workspace’s settings and chat.</p></div></div>`;
}
function obAccept() {
  const o = W.ob; const ps = o.projects.filter((x) => x.on).map((x) => x.p); if (!ps.length) return;
  o.done = 'accepted'; S.obOpen = null;
  const m = mgr('all', { name: 'All projects', role: 'Every project you picked', all: true, color: '#2d2443', projects: ps.map((p) => [p, 'write']), agents: { main: 'Claude Code · Opus 5.5', mainAcct: 'Work', backup: 'Codex · gpt-5.5', backupAcct: 'Backup' }, checked: now(), rules: [['Never merge, turn on a job or write through a connector without me.', 'lock']] });
  const made = []; const wss = [];
  const open = goal(m, 'open', { title: 'Finish open work', purpose: 'The tasks that were still open when you switched to the manager view.', projects: ps.slice(0, 2), state: `${OB_OPEN.length} tasks carried over: three running, one waiting, one failed.`, next: 'Your call on the failed one', lastAt: now() });
  OB_OPEN.forEach(([t, p, st], i) => task(m, 'ob' + i, { goal: 'open', t, st, at: '11:' + String(10 + i * 9).padStart(2, '0'), proj: p, summary: st === 'failed' ? 'Failed before the move; waiting for your call.' : st === 'waiting' ? 'Waiting on CI.' : 'Still running.' }));
  say(open, { who: 'day', text: 'Today' });
  say(open, { who: 'quiet', at: now(), text: `Carried over ${OB_OPEN.length} open tasks from before the manager view.` });
  OB_OPEN.forEach(([t], i) => say(open, { who: 'task', at: now(), task: 'ob' + i, text: m.tasks['ob' + i].summary }));
  dec(m, 'obfail', { goal: 'open', kind: 'failure', at: now(), q: 'The cart badge fix failed before the move. Retry it?', why: 'It could not reproduce the failure locally. A retry on the CI image runs it 20 times with the nightly job’s browser and data.', yes: 'Retry on the CI image', alt: 'Close it', h: 'generic', after: 'Retrying it on the CI image. The result will be here.', afterState: 'Retrying the cart badge fix.' });
  say(open, { who: 'dec', at: now(), dec: 'obfail' });
  made.push('Finish open work');
  const gs = {};
  o.autos.filter((a) => a.on).forEach((a) => {
    let g = Object.values(m.goals).find((x) => x.title === a.goal);
    if (!g) { const id = 'g' + (++W.seq); g = goal(m, id, { title: a.goal, purpose: 'Recurring work. Its jobs ran as automations before.', kind: 'ongoing', cadence: 'On its jobs', short: 'Recurring', projects: ps.slice(0, 1), state: 'Its jobs came from your automations; they run exactly as before.', next: 'The next run', lastAt: now() }); say(g, { who: 'day', text: 'Today' }); say(g, { who: 'quiet', at: now(), text: 'Each automation became a job of this goal. Their earlier runs stay in All tasks.' }); made.push(a.goal); }
    rec(m, 'r' + a.id, { goal: g.id, t: a.t, how: a.how, last: 'Before the move', next: 'As before' });
    gs[a.goal] = true;
  });
  /* Smallest match: the workspace with the fewest projects that still covers the manager's, else All projects. */
  const home = (x) => W.morder.map((id) => W.mgrs[id]).filter((w) => x.projects.every((p) => w.projects.some((q) => q[0] === p))).sort((a, b) => a.projects.length - b.projects.length)[0] || m;
  o.mgrs.filter((x) => x.on && x.projects.every((p) => ps.includes(p))).forEach((x) => {
    if (x.into === 'workspace') {
      const w = mgr('m' + x.id, { name: x.t, role: x.does, color: x.id === 'm1' ? '#1f2a3a' : '#3a2a1f', projects: x.projects.map((p) => [p, 'write']), agents: { main: 'Claude Code · Sonnet 5.5', mainAcct: 'Work', backup: '', backupAcct: '' }, checked: now(), rules: [['Never merge, turn on a job or write through a connector without me.', 'lock']] });
      say(w.ws, { who: 'day', text: 'Today' }); say(w.ws, { who: 'mgr', at: now(), text: `I was the “${x.t}” manager. I now run this workspace, with the same projects, rules and memory; what I did is the goal “${x.goal}”.` });
      const g = goal(w, 'g' + (++W.seq), { title: x.goal, purpose: x.does + '.', kind: 'ongoing', cadence: x.id === 'm1' ? 'When main is ready' : 'Tuesdays and Thursdays', short: x.id === 'm1' ? 'Each release' : 'Twice a week', projects: x.projects, state: 'Carried over from the manager.', next: x.id === 'm1' ? 'The next release' : 'Thursday', lastAt: now() });
      say(g, { who: 'day', text: 'Today' }); say(g, { who: 'quiet', at: now(), text: `Carried over from the “${x.t}” manager.` });
      wss.push(x.t);
    } else {
      const w = home(x); const g = goal(w, 'g' + (++W.seq), { memory: x.memory || [], title: x.goal, purpose: x.does + '.', kind: 'ongoing', cadence: x.id === 'm1' ? 'When main is ready' : 'Tuesdays and Thursdays', short: x.id === 'm1' ? 'Each release' : 'Twice a week', projects: x.projects, state: `Carried over from the “${x.t}” manager, with its rules and memory.`, next: x.id === 'm1' ? 'The next release' : 'Thursday', lastAt: now() });
      say(g, { who: 'day', text: 'Today' }); say(g, { who: 'mgr', at: now(), text: `I was the “${x.t}” manager. I carry on as this goal, working in ${x.projects.join(' and ')}. What I remembered is this goal’s own memory now.` });
      made.push(x.goal);
    }
  });
  const early = goal(m, 'earlier', { title: 'Earlier work', purpose: 'Everything cezar did before the manager view, kept for the record.', projects: ps, state: `${obTotal() - OB_OPEN.length} finished tasks from before.`, next: '', done: 'Before today', lastAt: 'Yesterday' });
  const days = pastDays(14, true); let k = 0;
  ps.forEach((p) => { for (let i = 0; i < (OB_TASKS[p] || 0); i++, k++) task(m, 'e' + k, { goal: 'earlier', t: ['Fix a flaky test', 'Review a pull request', 'Update a dependency', 'Write release notes', 'Investigate a bug report'][k % 5] + ` · ${p}`, st: 'done', at: hm(9 * 60 + ((k * 37) % 540)), day: days[k % days.length], proj: p, summary: 'Finished before the manager view.' }); });
  say(early, { who: 'quiet', at: 'Earlier', all: true, text: `${k} tasks from before the manager view. They are kept for the record; nothing re-runs.` });
  say(m.ws, { who: 'day', text: 'Today' });
  say(m.ws, { who: 'mgr', at: now(), text: `Set up from what was here: this workspace with ${ps.length} projects and ${made.length + 1} goals (${made.join(', ')}, and Earlier work for the record)${wss.length ? `, plus ${wss.length === 1 ? 'a workspace' : `${word(wss.length, true)} workspaces`} of ${wss.length === 1 ? 'its' : 'their'} own from your managers: ${wss.join(', ')}` : ''}.${o.autos.some((a) => a.on) ? ' Each automation is now a job in a recurring goal and runs exactly as before.' : ''} This is now your default view. Tell me here what to work on next.` });
  S.mgr = 'all'; go('home', 'all'); S.flags.obAccepted = true;
}
function obManual() { W.ob.done = 'manual'; S.obOpen = null; S.first = { text: '', projects: [], note: `Your ${obTotal()} tasks${W.ob.autos.length ? `, ${W.ob.autos.length} automations` : ''}${W.ob.mgrs.length ? ` and ${W.ob.mgrs.length} managers` : ''} stay as they are.` }; S.flags.obManual = true; }
/* Smallest match, visible: a manager from before moves in where a narrower workspace already fits it. */
function smallestHome(projects) { return W.morder.map((id) => W.mgrs[id]).filter((w) => projects.every((p) => w.projects.some((q) => q[0] === p))).sort((a, b) => a.projects.length - b.projects.length); }
function narrowWorld() {
  emptyWorld(); W.kind = 'narrow';
  const lock = [['Never merge, turn on a job or write through a connector without me.', 'lock']];
  const all = mgr('all', { name: 'All projects', role: 'Every project on this computer', all: true, color: '#2d2443', projects: ALLKNOWN.map((p) => [p, 'write']), agents: { main: 'Claude Code · Opus 5.5', mainAcct: 'Work', backup: 'Codex · gpt-5.5', backupAcct: 'Backup' }, checked: now(), rules: lock.slice(), memory: ['Squash-merge on storefront.'] });
  say(all.ws, { who: 'day', text: 'Today' }); say(all.ws, { who: 'mgr', at: '09:00', text: 'Good morning. Nothing new here; the mobile work lives in its own workspace.' });
  const g1 = goal(all, 'search', { title: 'Make search faster', purpose: 'Search answers in under 300 ms.', projects: ['storefront'], state: 'Measuring where the time goes.', next: 'A proposal this afternoon', lastAt: '11:58' }); say(g1, { who: 'day', text: 'Today' }); say(g1, { who: 'mgr', at: '11:58', text: 'Measuring first; a proposal this afternoon.' });
  const mob = mgr('mob', { name: 'Mobile', role: 'The phone apps only', color: '#3a2a1f', projects: [['mobile-app', 'write']], agents: { main: 'Claude Code · Sonnet 5.5', mainAcct: 'Mobile CI', backup: '', backupAcct: '' }, checked: now(), rules: [['Send builds to testers only after all checks pass.', true]].concat(lock), memory: ['Crash symbols need the mobile-ci account.'] });
  const g2 = goal(mob, 'crash', { title: 'Fix the cold-start crash', purpose: 'The app never crashes on first launch.', projects: ['mobile-app'], state: 'Fixed in #91; waiting for testers.', next: 'Tomorrow', lastAt: '11:30' }); say(g2, { who: 'day', text: 'Today' }); say(g2, { who: 'mgr', at: '11:30', text: 'Fixed in #91. Watching testers’ phones for a day.' });
  say(mob.ws, { who: 'day', text: 'Today' });
  const fits = smallestHome(['mobile-app']);
  ask(mob, '__ws', { id: 'movemgr', kind: 'question', at: '12:05', q: 'A manager from before, “Mobile builds”, is still running. Bring it in as a goal here?', why: `It works only in mobile-app. ${fits.length} workspaces can see mobile-app: ${fits.map((w) => `${w.name} (${w.projects.length} ${w.projects.length === 1 ? 'project' : 'projects'})`).join(' and ')}. The smallest match wins, so it lands in ${fits[0].name}. What it remembered becomes the goal’s own memory.`, opts: [`Bring it into ${fits[0].name}`, 'Leave it as it is'], h: 'moveMgr', noDelegate: true });
  S.mgr = 'mob'; S.view = 'home'; S.pList = false; S.pws = true;
}
H.moveMgr = function (m, d, label) {
  if (/^leave/i.test(label || '')) { later(600, () => post(m, '__ws', { who: 'mgr', text: 'Left it as it is. It keeps running outside the manager view; ask me here when you want to bring it in.' })); return; }
  const fits = smallestHome(['mobile-app']); const w = fits[0]; const wider = fits.slice(1);
  const g = goal(w, 'builds', { title: 'Send tester builds twice a week', purpose: 'Builds and sends tester builds, as the “Mobile builds” manager did.', kind: 'ongoing', cadence: 'Tuesdays and Thursdays', short: 'Twice a week', projects: ['mobile-app'], state: 'Carried over from the “Mobile builds” manager.', next: 'Thursday', lastAt: now(), memory: ['Testers get builds on Tuesdays and Thursdays.', 'Bump the build number on every build.'] });
  rec(w, 'testerbuilds', { goal: g.id, t: 'Tester builds', how: 'Every Tuesday and Thursday at 12:00', last: 'Tuesday 12:00 · sent to 214 testers', next: 'Thursday 12:00' });
  say(g, { who: 'day', text: 'Today' });
  say(g, { who: 'quiet', at: now(), place: true, text: `Placed in ${w.name}: the smallest workspace whose projects cover this goal’s (mobile-app). ${wider.map((x) => `${x.name} covers them too, with ${x.projects.length} projects`).join('; ')}.` });
  say(g, { who: 'mgr', at: now(), text: 'I was the “Mobile builds” manager. I carry on as this goal; what I remembered is this goal’s own memory now (⋯ › Memory). Next build: Thursday.' });
  later(600, () => post(w, '__ws', { who: 'mgr', text: `Brought “Mobile builds” in as a goal here: ${w.name} is the smallest workspace that sees mobile-app.`, link: g.id }));
  go('goal', w.id, g.id); S.flags.movedNarrow = w.id;
};
