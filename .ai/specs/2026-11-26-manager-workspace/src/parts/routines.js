/* ============================== routines (1 Dec): one concept for jobs and automations ============================== */
/* A routine is anything that runs on its own. "Ask the manager" is today's manager job; "run a workflow" is today's
 * project automation. Every routine serves a goal (or the workspace itself), and says what its runs achieved. */
JWF.push(['automerge', 'Merges pull requests that are approved and green.'], ['fix-issues', 'Fixes issues labelled for it, one pull request each.'], ['fix-security', 'Fixes open security alerts, one pull request each.'], ['qa-pr', 'Checks a pull request in a browser and reports problems.'], ['dependency-check', 'Lists outdated and vulnerable packages; changes nothing.', true], ['triage-pr', 'Labels a new pull request and picks its reviewer.'], ['dismiss-stale', 'Dismisses change requests the author already addressed.'], ['cleanup', 'Removes unused worktrees and temp files.']);

let RTV = 'digest';
try { RTV = localStorage.getItem('cezar-proto-rtv') || 'digest'; } catch (e) { RTV = 'digest'; }
if (!['digest', 'inside', 'lanes'].includes(RTV)) RTV = 'digest';
function setRtv(v) { RTV = v; try { localStorage.setItem('cezar-proto-rtv', v); } catch (e) { /* sandboxed */ } }
const RTVS = [['digest', 'Goal digest', true], ['inside', 'Inside each goal', false], ['lanes', 'Day lanes', false]];
const rtPlace = () => (RTV === 'lanes' ? 'Schedule' : 'Routines');
function rtvSwitch() {
  return `<div class="protosw" data-uc="rtv-switch"><span class="pt">Prototype</span><span class="soft">Routines shown as</span><span class="seg">${RTVS.map(([k, l, r]) => `<button aria-pressed="${RTV === k}" data-act="rtv" data-v="${k}" data-uc="rtv-${k}">${l}${r ? ' ★' : ''}</button>`).join('')}</span><span class="soft small">★ recommended</span></div>`;
}

/* ---------- what runs achieved ---------- */
const OUTK = { fixed: ['fixed', 'alert', 'alerts'], pr: ['opened', 'pull request', 'pull requests'], merged: ['merged', 'pull request', 'pull requests'], review: ['reviewed', 'pull request', 'pull requests'], qa: ['checked', 'pull request', 'pull requests'], problems: ['found', 'problem', 'problems'], dismissed: ['dismissed', 'stale change request', 'stale change requests'], triaged: ['triaged', 'pull request', 'pull requests'], cleaned: ['removed', 'unused worktree', 'unused worktrees'], stabilized: ['fixed', 'flaky test', 'flaky tests'], issues: ['fixed', 'issue', 'issues'], drafted: ['drafted', 'changelog', 'changelogs'], flagged: ['flagged', 'thing', 'things'], outdated: ['found', 'outdated package', 'outdated packages'] };
const outPhrase = (k, n) => `${OUTK[k][0]} ${n} ${n === 1 ? OUTK[k][1] : OUTK[k][2]}`;
function rtWeek(r) {
  if (r.week) return r.week;
  const w = { runs: 0, done: 0, nothing: 0, cancelled: 0, failed: 0, restart: 0, got: {} };
  r.runs.map(runOf).forEach((x) => { w.runs++; const s = nst(x.st); if (w[s] != null) w[s]++; });
  return w;
}
const OUTRANK = ['merged', 'fixed', 'issues', 'pr', 'stabilized', 'review', 'problems', 'qa', 'triaged', 'dismissed', 'cleaned', 'outdated', 'drafted', 'flagged'];
function gotLine(got, max = 2, byRank) { const ks = Object.keys(got).filter((k) => got[k]).sort((a, b) => (byRank ? OUTRANK.indexOf(a) - OUTRANK.indexOf(b) : got[b] - got[a])).slice(0, max); return ks.map((k) => outPhrase(k, got[k])).join(', '); }
function rtWeekLine(r) {
  const w = rtWeek(r); const parts = [];
  const g = gotLine(w.got, 3); if (g) parts.push(g.charAt(0).toUpperCase() + g.slice(1));
  if (w.nothing) parts.push(`${w.nothing} with nothing to do`);
  if (w.cancelled) parts.push(`${w.cancelled} cancelled${w.restart ? ` (${w.restart} by the restart)` : ''}`);
  if (w.failed) parts.push(`${w.failed} failed`);
  return `This week, ${w.runs} ${w.runs === 1 ? 'run' : 'runs'}${parts.length ? ': ' + parts.join(' · ') : ''}`;
}
const OST = { done: 'Did something', nothing: 'Nothing to do', cancelled: 'Cancelled', failed: 'Failed', running: 'Running', queued: 'Queued' };
function rtStrip(r, n = 14) {
  const runs = r.runs.slice(0, n).map(runOf).reverse();
  if (!runs.length) return '<span class="rstrip empty" aria-label="No runs yet"></span>';
  return `<span class="rstrip" aria-label="The last ${runs.length} runs, oldest first">${runs.map((x) => `<i class="o-${nst(x.st)}" title="${esc((x.at ? x.at + ' · ' : '') + (OST[nst(x.st)] || '') + ': ' + (x.why || x.text))}"></i>`).join('')}</span>`;
}
function goalStrip(list, n = 18) {
  const runs = list.flatMap((r) => r.runs.slice(0, 12).map(runOf).map((x) => ({ x, ago: x.ago == null ? 9999 : x.ago }))).sort((a, b) => a.ago - b.ago).slice(0, n).reverse();
  return `<span class="rstrip" aria-hidden="true">${runs.map(({ x }) => `<i class="o-${nst(x.st)}"></i>`).join('')}</span>`;
}

/* ---------- needs attention, in plain words ---------- */
const lastDone = (r) => r.runs.map(runOf).find((x) => !['queued', 'running'].includes(nst(x.st)));
const liveRoutines = (m) => Object.values(m.recs).filter((r) => !r.merged);
function overlapOf(m, r) { return (m.overlaps || []).find((o) => o.state === 'open' && o.ids.includes(r.id)); }
function rtAttn(m, r) {
  if (r.merged) return null;
  if (r.pending) return { tone: 'ask', short: 'Waiting for your yes', text: 'Off until you turn it on.', fix: null };
  if (!r.on) return null;
  if (r.stuck) return { tone: 'bad', short: 'Running for 6 hours', text: `This run started 6 hours ago; its runs usually take ${r.usual || 'under an hour'}. It may be stuck.`, fix: ['Stop this run', 'rt-stop'] };
  const ld = lastDone(r);
  if (ld && nst(ld.st) === 'failed') return { tone: 'bad', short: 'Last run failed', text: ld.why || 'The last run failed.', fix: ['Run it again', 'jb-run'] };
  const w = rtWeek(r); const ov = overlapOf(m, r);
  if (!r.fixed && w.runs >= 6 && (w.cancelled - (w.restart || 0)) / w.runs > 0.35) return { tone: 'warn', short: `${Math.round(100 * (w.cancelled - (w.restart || 0)) / w.runs)}% cancelled`, text: `${w.cancelled - (w.restart || 0)} of ${w.runs} runs this week were cancelled. ${r.cancelWhy || ''}`, fix: r.cancelFix ? [r.cancelFix.label, 'rt-fix'] : ov ? ['See the overlap', 'rt-overlap'] : null, ov: !r.cancelFix && !!ov };
  if (w.runs === 0 && r.when.k === 'event' && r.neverWhy) return { tone: 'warn', short: 'Never ran this week', text: r.neverWhy, fix: ov ? ['See the overlap', 'rt-overlap'] : null, ov: !!ov };
  if (ov) return { tone: 'warn', short: 'Overlaps', text: `Does the same as ${ov.ids.filter((x) => x !== r.id).map((x) => '“' + m.recs[x].t + '”').join(' and ')}.`, fix: ['See the overlap', 'rt-overlap'], ov: true };
  return null;
}
function rtAttnBox(m, r) {
  const a = rtAttn(m, r); if (!a || a.tone === 'ask') return '';
  return `<div class="rattn ${a.tone}" data-uc="rt-attn">${I('alert', 's14')}<span class="grow">${esc(a.text)}</span>${a.fix ? `<button class="btn btn-quiet btn-sm" data-act="${a.fix[1]}" data-id="${r.id}" data-uc="rt-fix-btn">${esc(a.fix[0])}</button>` : ''}</div>`;
}
function rtOwner(m, r) { return r.what.k === 'ask' ? `${m.name}’s manager` : `the ${projLabel(r.what.proj) === 'the pull request’s project' ? 'watched projects' : r.what.proj + ' project'}`; }
function rtFacts(m, r, isNew) {
  const goals = activeGoals(m).map((gid) => [gid, m.goals[gid].title]);
  const serve = `<label class="rfact"><span class="soft">Serves</span>${jsel('jb-goal', [['', 'the workspace itself'], ...goals], r.goal || '', 'The goal it serves')}</label>`;
  return `<div class="rfacts">${r.goal === '__new' ? '' : serve}<span class="rfact"><span class="soft">Owned by</span><span>${esc(rtOwner(m, r))}</span><span class="soft small">· ${r.what.k === 'ask' ? 'a manager job' : 'an automation'}</span></span></div>`;
}
function cronOf(w) {
  if (w.k === 'every') return w.n < 60 ? `*/${w.n} * * * *` : `0 */${w.n / 60} * * *`;
  const [h, mm] = (w.at || '09:00').split(':').map(Number);
  if (w.k === 'daily') return `${mm} ${h} * * *`;
  if (w.k === 'weekdays') return `${mm} ${h} * * 1-5`;
  if (w.k === 'weekly') return `${mm} ${h} * * ${(JDAYS.indexOf(w.day) + 1) % 7}`;
  return `once ${w.date || ''} ${w.at || ''}`;
}
function rtRaw(r) {
  const w = r.when;
  if (w.k === 'event') return `<p class="soft small">What cezar listens to: <span class="mono" data-uc="jb-raw">${esc(RAWEV[w.ev] || w.text || '')}${w.user ? ' · author:' + esc(w.user) : ''} · polled every ${w.poll || 5} min</span></p>`;
  return `<p class="soft small">Schedule: <span class="mono" data-uc="jb-raw">${esc(cronOf(w))}</span></p>`;
}
const plainWhat = (r) => (r.what.k === 'ask' ? `the manager checks in${r.what.prompt ? ': “' + cut(r.what.prompt, 48) + '”' : ''}` : `${r.what.wf} in ${projLabel(r.what.proj)}`);
const plainRep = (r) => (r.rep === 'every' ? 'tells you every run' : r.rep === 'fail' ? 'tells you on failure' : 'silent');
const plainLine = (r) => `${whenText(r.when)} → ${plainWhat(r)} → ${plainRep(r)}`;
function rtStateDot(m, r) { const a = rtAttn(m, r); if (r.pending) return 'd-wait'; if (!r.on) return 'd-off'; if (a && a.tone === 'bad') return 'd-fail'; if (a) return 'd-wait'; return 'd-done'; }

/* ---------- rows ---------- */
function rtRow(m, r) {
  const a = rtAttn(m, r); const w = rtWeek(r); const got = gotLine(w.got, 1);
  return `<button class="rrow" data-act="drawer" data-v="rec:${r.id}" data-uc="rt-row-${r.id}"><span class="dot ${rtStateDot(m, r)}"></span><span class="grow"><span class="rr-t">${esc(r.t)}${!r.on && !r.pending ? ' <span class="soft">· paused</span>' : ''}</span><span class="rr-s">${esc(plainLine(r))}</span>${a ? `<span class="rr-a ${a.tone}">${esc(a.short)}</span>` : ''}</span><span class="rr-r">${rtStrip(r)}<span class="rr-o">${esc(got || (w.runs ? `${w.nothing} with nothing to do` : 'No runs yet'))}</span></span></button>`;
}
function overlapCard(m, ov) {
  const armed = S.armed === 'rtmerge:' + ov.id;
  return `<div class="rover" data-uc="rt-overlap-${ov.id}"><p class="rover-t">${I('copy', 's14')}<b>${ov.ids.length} routines do the same thing</b></p><p class="soft">${esc(ov.why)}</p><p class="rover-n">${ov.ids.map((x) => `<span class="pj">${esc(m.recs[x].t)}</span>`).join('')}</p><p class="small">Merge into one: <b>${esc(ov.into.t)}</b> <span class="soft">· ${esc(whenText(ov.into.when))} → ${esc(ov.into.what.wf || 'ask the manager')}</span></p><div class="acts"><button class="btn btn-primary btn-sm ${armed ? 'armed' : ''}" data-act="rt-merge" data-id="${ov.id}" data-uc="rt-merge-${ov.id}">${armed ? 'Press again to merge' : 'Merge into one'}</button><button class="btn btn-ghost btn-sm" data-act="rt-keep" data-id="${ov.id}" data-uc="rt-keep-${ov.id}">Keep them apart</button></div></div>`;
}
function goalRoutines(m, gid) { return liveRoutines(m).filter((r) => (r.goal || null) === gid); }
function goalSummary(m, list) {
  const got = {}; let runs = 0, nothing = 0;
  list.forEach((r) => { const w = rtWeek(r); runs += w.runs; nothing += w.nothing; Object.keys(w.got).forEach((k) => { got[k] = (got[k] || 0) + w.got[k]; }); });
  const g = gotLine(got, 2, true);
  return g ? g.charAt(0).toUpperCase() + g.slice(1) + ' this week' : runs ? `${runs} runs, nothing to do yet` : 'No runs yet';
}
/* An overlap is one thing to look at, however many routines it spans. */
function needItems(m, list, gid) {
  const own = list.map((r) => [r, rtAttn(m, r)]).filter(([, a]) => a && !a.ov);
  const ovs = (m.overlaps || []).filter((o) => o.state === 'open' && (gid === undefined || (o.goal || null) === gid));
  return [...own.map(([r, a]) => a.short), ...ovs.map(() => 'Overlap')];
}
const needCount = (m) => needItems(m, liveRoutines(m)).length;
function goalNeedsCount(m, gid, list) { return needItems(m, list, gid).length; }
function goalFlag(m, gid, list) {
  const items = needItems(m, list, gid); if (!items.length) return '';
  const bad = list.some((r) => { const a = rtAttn(m, r); return a && a.tone === 'bad'; });
  return `<span class="rflag ${bad ? 'bad' : 'warn'}">${esc(items[0])}${items.length > 1 ? ` · +${items.length - 1}` : ''}</span>`;
}
function goalBody(m, gid, list) {
  const g = gid && m.goals[gid];
  const ren = S.rtRename === (gid || '__ws');
  const head = gid ? (ren ? `<div class="rgl-ren"><input class="inp" id="rt-gname" value="${esc(g.title)}" data-bind="rt-gname" data-enter="rt-rename-done" data-uc="rt-gname" autocomplete="off" aria-label="Goal name"><button class="btn btn-quiet btn-sm" data-act="rt-rename-done" data-uc="rt-rename-done">Save</button></div>` : `<div class="rgl-tools"><span class="soft small grow">${esc(g.purpose || '')}</span><button class="tbtn" data-act="rt-rename" data-v="${gid}" data-uc="rt-rename-${gid}">Rename</button>${RTV !== 'inside' ? `<button class="tbtn" data-act="goal" data-id="${gid}" data-uc="rt-gochat-${gid}">Open its chat</button>` : ''}</div>`) : '';
  const ovs = (m.overlaps || []).filter((o) => o.state === 'open' && (o.goal || null) === gid).map((o) => overlapCard(m, o)).join('');
  return `<div class="rgl-b">${head}${ovs}${list.map((r) => rtRow(m, r)).join('')}<button class="tbtn addjob" data-act="jb-new" data-v="${gid || ''}" data-uc="rt-add-${gid || 'ws'}">${I('plus', 's12')}Add a routine${gid ? '' : ' to the workspace'}</button></div>`;
}
function goalLine(m, gid, list, opts) {
  const o = opts || {}; const open = !!(S.rtOpen || {})[gid || '__ws'];
  const g = gid && m.goals[gid];
  const title = g ? g.title : 'The workspace itself';
  const act = o.go ? `data-act="goal" data-id="${gid}"` : `data-act="rt-open" data-v="${gid || '__ws'}"`;
  return `<div class="rgl ${open && !o.go ? 'open' : ''}"><button class="rgl-h" ${act} data-uc="rt-goal-${gid || 'ws'}" aria-expanded="${open}"><span class="soft">${I(g ? (g.kind === 'ongoing' ? 'repeat' : 'target') : 'home', 's14')}</span><span class="rgl-t">${esc(title)}</span><span class="rgl-s">${esc(goalSummary(m, list))}</span>${goalStrip(list)}${goalFlag(m, gid, list)}<span class="soft rgl-n">${list.length}</span>${I(o.go ? 'chev' : open ? 'up' : 'down', 's14 soft')}</button>${open && !o.go ? goalBody(m, gid, list) : ''}</div>`;
}
function rtVerdict(m, noNeed) {
  const all = liveRoutines(m); const got = {}; let runs = 0;
  all.forEach((r) => { const w = rtWeek(r); runs += w.runs; Object.keys(w.got).forEach((k) => { got[k] = (got[k] || 0) + w.got[k]; }); });
  const need = needCount(m);
  const goals = new Set(all.map((r) => r.goal || '__ws')).size;
  const g = gotLine(got, 3, true);
  return `<p class="rverdict" data-uc="rt-verdict">${noNeed ? '' : need ? `<b>${word(need)} ${need === 1 ? 'thing needs' : 'things need'} a look</b>, flagged below. ` : '<b class="calm">All routines are fine.</b> '}This week ${runs} runs kept ${word(goals, true)} ${goals === 1 ? 'goal' : 'goals'} going${g ? ': they ' + g : ''}.</p>`;
}
function rtGroups(m) {
  const gids = [...new Set(liveRoutines(m).map((r) => r.goal || null))];
  const order = m.gorder.filter((x) => gids.includes(x) && !m.goals[x].done);
  return [...order, ...(gids.includes(null) ? [null] : [])];
}

/* ---------- variant A: goal digest (one line per goal, routines one step away) ---------- */
function digestPage(m, phone) {
  const lines = rtGroups(m).map((gid) => goalLine(m, gid, goalRoutines(m, gid))).join('');
  return `${rtVerdict(m)}<div class="rgls">${lines}</div><div class="acts rt-acts"><button class="tbtn" data-act="jb-new" data-uc="rt-new">${I('plus', 's12')}New routine</button><button class="tbtn" data-act="rt-goal-add" data-uc="rt-goal-add">${I('plus', 's12')}New goal for routines</button></div>`;
}
/* ---------- variant C: day lanes (one lane per goal, yesterday to tonight) ---------- */
const LANE_PAST = 24 * 60, LANE_NEXT = 12 * 60;
function nextRuns(r) {
  if (!r.on || r.pending || r.when.k === 'event') return [];
  const w = r.when; const out = []; const c = W.clock || T0;
  if (w.k === 'every') { for (let t = Math.ceil((c + 1) / w.n) * w.n; t - c <= LANE_NEXT; t += w.n) out.push(t - c); return out; }
  if (w.at) { const [h, mm] = w.at.split(':').map(Number); let t = h * 60 + mm - c; if (t <= 0) t += 1440; if (t <= LANE_NEXT && (w.k !== 'weekly' || w.day === 'Thursday')) out.push(t); }
  return out;
}
function lanesPage(m, phone) {
  const span = LANE_PAST + LANE_NEXT; const pos = (mins) => (100 * (LANE_PAST + mins) / span).toFixed(2);
  const upcoming = liveRoutines(m).flatMap((r) => nextRuns(r).slice(0, 1).map((t) => ({ r, t }))).sort((a, b) => a.t - b.t).slice(0, 3);
  const axis = `<div class="lane-axis"><span style="left:0">Yesterday ${hm(W.clock || T0)}</span><span style="left:${pos(-720)}%">${hm(((W.clock || T0) + 720) % 1440)}</span><span class="now" style="left:${pos(0)}%">Now</span><span style="left:${pos(LANE_NEXT)}%;transform:translateX(-100%)">${hm(((W.clock || T0) + LANE_NEXT) % 1440)}</span></div>`;
  const lanes = rtGroups(m).map((gid) => {
    const list = goalRoutines(m, gid); const open = !!(S.rtOpen || {})[gid || '__ws']; const g = gid && m.goals[gid];
    const past = list.flatMap((r) => r.runs.slice(0, 40).map(runOf).filter((x) => x.ago != null && x.ago <= LANE_PAST).map((x) => `<i class="o-${nst(x.st)}" style="left:${pos(-x.ago)}%" title="${esc(r.t + ' · ' + x.at + ': ' + (x.why || x.text))}"></i>`)).join('');
    const next = list.flatMap((r) => nextRuns(r).map((t) => `<i class="o-next" style="left:${pos(t)}%" title="${esc(r.t + ' · ' + hm(((W.clock || T0) + t) % 1440))}"></i>`)).join('');
    const ev = list.filter((r) => r.when.k === 'event' && r.on).length;
    return `<div class="lane ${open ? 'open' : ''}"><button class="lane-h" data-act="rt-open" data-v="${gid || '__ws'}" data-uc="rt-goal-${gid || 'ws'}" aria-expanded="${open}"><span class="lane-l"><span class="rgl-t">${esc(g ? g.title : 'The workspace itself')}</span><span class="rgl-s">${esc(goalSummary(m, list))}</span>${goalFlag(m, gid, list)}</span><span class="lane-t"><span class="lane-now" style="left:${pos(0)}%"></span>${past}${next}${ev ? `<span class="lane-ev" title="Also runs when something happens on GitHub">${I('github', 's12')}${ev}</span>` : ''}</span></button>${open ? goalBody(m, gid, list) : ''}</div>`;
  }).join('');
  return `${rtVerdict(m)}<p class="soft small lane-next">${upcoming.length ? 'Next: ' + upcoming.map(({ r, t }) => `${hm(((W.clock || T0) + t) % 1440)} ${esc(r.t)}`).join(' · ') : 'Nothing scheduled in the next 12 hours.'}</p><div class="lanes">${axis}${lanes}</div><div class="lane-key soft small"><i class="o-done"></i>did something <i class="o-nothing"></i>nothing to do <i class="o-cancelled"></i>cancelled <i class="o-failed"></i>failed <i class="o-next"></i>next</div><div class="acts rt-acts"><button class="tbtn" data-act="jb-new" data-uc="rt-new">${I('plus', 's12')}New routine</button><button class="tbtn" data-act="rt-goal-add" data-uc="rt-goal-add">${I('plus', 's12')}New goal for routines</button></div>`;
}
function routinesPage(phone) {
  const m = M();
  const body = RTV === 'lanes' ? lanesPage(m, phone) : digestPage(m, phone);
  return `<div class="scroll rtp" data-keep="rt-${m.id}-${RTV}"><div class="rt-in">${phone ? '' : `<h2>${rtPlace()}</h2>`}${body}${rtvSwitch()}</div></div>`;
}
/* ---------- variant B: inside each goal (overview lines + the goal's own panel) ---------- */
function insideOverview(m) {
  return `<div class="ovsec rt-inside"><h4>Goals, and what keeps them going</h4>${rtVerdict(m, true)}<div class="rgls">${rtGroups(m).map((gid) => goalLine(m, gid, goalRoutines(m, gid))).join('')}</div>${rtvSwitch()}</div>`;
}
function rtRailSection(m, g) {
  const list = goalRoutines(m, g.id);
  const ovs = (m.overlaps || []).filter((o) => o.state === 'open' && o.goal === g.id).map((o) => overlapCard(m, o)).join('');
  const rows = list.map((r) => `<div class="ritem static ${g.done ? 'off' : ''}"><span class="dot ${rtStateDot(m, r)}"></span><span class="grow"><button class="linkbtn rlink" data-act="drawer" data-v="rec:${r.id}" data-uc="rail-rec-${r.id}">${esc(r.t)}</button><span class="sub">${esc(r.how)} · ${jobStatus(m, g, r)}</span>${r.hist ? streak(r.hist) : r.week || r.runs.length ? rtStrip(r, 12) : ''}${(() => { const a = rtAttn(m, r); return a && !g.done ? `<span class="rr-a ${a.tone}">${esc(a.short)}</span>` : ''; })()}</span>${r.pending || g.done || r.ended ? '' : `<button class="switch" role="switch" aria-checked="${r.on}" aria-label="${esc(r.t)} on or paused" data-act="rec-toggle" data-id="${r.id}" data-uc="toggle-${r.id}"><span class="track"></span></button>`}</div>`).join('');
  return { ovs, rows, n: list.length };
}

/* ---------- actions ---------- */
function rtGo(m, gid) {
  S.drawer = [];
  go(RTV === 'inside' ? 'home' : 'routines'); S.rtOpen = S.rtOpen || {}; S.rtOpen[gid || '__ws'] = true;
}
function rtAct(a, el, m) {
  const id = el.dataset.id, v = el.dataset.v;
  const r = id && m.recs[id] ? m.recs[id] : jbCur(m);
  switch (a) {
    case 'rtv': setRtv(v); S.flags['rtv-' + v] = true; if (RTV === 'inside' && S.view === 'routines') go('home'); else if (RTV !== 'inside' && S.view === 'home' && S.flags.rtFromPlace) go('routines'); break;
    case 'routines': if (RTV === 'inside') go('home'); else { go('routines'); S.flags.rtFromPlace = true; } S.flags.rtPlace = true; break;
    case 'rt-open': S.rtOpen = S.rtOpen || {}; S.rtOpen[v] = !S.rtOpen[v]; S.flags.rtGoalOpened = true; break;
    case 'rt-rename': S.rtRename = v; S.rtName = m.goals[v].title; setTimeout(() => { const i = $('#rt-gname'); if (i) { i.focus(); i.select(); } }, 30); break;
    case 'rt-rename-done': { const g = m.goals[S.rtRename]; if (g && (S.rtName || '').trim()) { const was = g.title; g.title = S.rtName.trim(); if (was !== g.title) post(m, g.id, { who: 'quiet', text: `You renamed this goal from “${was}”.` }); S.flags.goalRenamed = true; } S.rtRename = null; break; }
    case 'rt-goal-add': { const g = newGoal(m, 'New goal', { kind: 'ongoing', steps: null, purpose: 'Kept going by its routines.', state: 'Kept going by its routines.', next: '', projects: [m.projects[0][0]] }); S.rtOpen = S.rtOpen || {}; S.rtOpen[g.id] = true; S.rtRename = g.id; S.rtName = g.title; setTimeout(() => { const i = $('#rt-gname'); if (i) { i.focus(); i.select(); } }, 30); break; }
    case 'rt-stop': { if (!r) break; const x = r.runs[0]; if (x && typeof x === 'object') { x.st = 'cancelled'; x.why = 'Stopped by you after 6 hours.'; x.text = 'Stopped by you'; } r.stuck = false; post(m, rgid(r), { who: 'quiet', text: `You stopped the 6-hour run of “${r.t}”. Its next run is at its usual time.` }); S.flags.rtStopped = true; break; }
    case 'rt-fix': { if (!r || !r.cancelFix) break; r.when = Object.assign({}, r.cancelFix.when); r.fixed = true; syncJob(r); post(m, rgid(r), { who: 'quiet', text: `“${r.t}” now runs ${lc(r.how)}. ${r.cancelFix.after}` }); S.flags.rtFixed = true; break; }
    case 'rt-overlap': { if (!r) break; const ov = overlapOf(m, r); rtGo(m, ov ? ov.goal : r.goal); S.flags.rtOverlapSeen = true; break; }
    case 'rt-merge': {
      const ov = (m.overlaps || []).find((o) => o.id === id); if (!ov || ov.state !== 'open') break;
      if (S.armed !== 'rtmerge:' + ov.id) { armFor('rtmerge:' + ov.id); break; }
      S.armed = null; const nid = 'm' + (++W.seq);
      const week = { runs: 0, done: 0, nothing: 0, cancelled: 0, failed: 0, restart: 0, got: {} };
      ov.ids.forEach((x) => { const w = rtWeek(m.recs[x]); ['runs', 'done', 'nothing', 'failed'].forEach((k) => { week[k] += w[k] || 0; }); Object.keys(w.got).forEach((k) => { week.got[k] = (week.got[k] || 0) + w.got[k]; }); });
      const nr = rec(m, nid, Object.assign({ goal: ov.goal, runs: ov.ids.flatMap((x) => m.recs[x].runs.map(runOf).filter((y) => nst(y.st) !== 'cancelled')).sort((p, q) => (p.ago || 0) - (q.ago || 0)).slice(0, 24), week, on: true, last: 'Merged today' }, JSON.parse(JSON.stringify(ov.into))));
      ensureJob(m, nr);
      ov.ids.forEach((x) => { const o = m.recs[x]; o.merged = nid; o.on = false; });
      ov.state = 'merged';
      post(m, rgid(nr), { who: 'quiet', text: `You merged ${ov.ids.length} routines into “${nr.t}”. The old ones are off and kept for their history.` });
      S.flags.rtMerged = true; break;
    }
    case 'rt-keep': { const ov = (m.overlaps || []).find((o) => o.id === id); if (ov) { ov.state = 'kept'; post(m, ov.goal || '__ws', { who: 'quiet', text: 'You kept those routines apart. I will not suggest merging them again.' }); } break; }
    default: return false;
  }
  return true;
}

/* ---------- the maintenance instance: 15 automations and a few manager jobs (stress case, 1 Dec) ---------- */
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function agoLabel(ago) { const t = (W.clock || T0) - ago; const d = Math.floor(t / 1440); const mins = ((t % 1440) + 1440) % 1440; return `${d >= 0 ? 'Today' : d === -1 ? 'Yesterday' : DAYN[((4 + d) % 7 + 7) % 7]} ${hm(mins)}`; }
const RESTART_WHY = 'Cancelled with 8 other runs at 10:10, when cezar restarted for the update to 0.15.0. Nothing was lost; it runs again at its next time.';
const DONE_TXT = {
  fixed: (k, p) => `Fixed ${k % 2 + 1} ${k % 2 ? 'alerts' : 'alert'} and opened #${p}`,
  merged: (k, p) => `Merged #${p} (approved, all checks green)`,
  review: (k, p) => (k % 3 ? `Reviewed #${p}: clean` : `Reviewed #${p}: 2 comments`),
  qa: (k, p) => (k % 3 ? `Checked #${p} in the browser: no problems` : `Checked #${p}: the cart total is wrong on a phone`),
  dismissed: (k, p) => `Dismissed a stale change request on #${p}`,
  triaged: (k, p) => `Labelled #${p} and asked ${JUSERS[k % 4]} to review`,
  cleaned: (k) => `Removed ${3 + (k % 5)} unused worktrees, freed ${1 + (k % 4)}.${k % 9} GB`,
  stabilized: (k, p) => `Fixed a flaky checkout test in #${p}`,
  issues: (k, p) => `Fixed issue #${p - 400} in #${p}`,
  drafted: () => 'Drafted the changelog: 14 changes, 3 breaking',
  flagged: (k) => (k % 2 ? 'Flagged 2 things: #2431 waits for a review for 2 days; Auto QA keeps being cancelled' : 'Flagged 1 thing: main has been red for 40 minutes'),
  outdated: (k) => `Found ${4 + (k % 3)} outdated packages, none vulnerable`,
};
const NOTHING_TXT = { fixed: 'Nothing to do: no open alerts it could take', merged: 'Nothing to merge: no approved, green pull requests', review: 'No new review requests', qa: 'No new pull requests to check', dismissed: 'No stale change requests', triaged: 'No new pull requests', cleaned: 'Nothing to clean up', stabilized: 'Main is green; nothing to fix', issues: 'No issues labelled autofix', drafted: 'Nothing merged since the last draft', flagged: 'Nothing new since the last check', outdated: 'Everything is current' };
function genRuns(r, sp) {
  const rand = rng(id8(r.id).split('').reduce((a, c) => a * 31 + c.charCodeAt(0), 7));
  const n7 = sp.n7; const gap = n7 ? (7 * 1440) / n7 : 1440;
  const [pd, pn, pc] = sp.mix; const out = []; let pr = 2400 + Math.floor(rand() * 60);
  const head = (sp.head || []).map((x) => Object.assign({}, x, { at: agoLabel(x.ago) }));
  let ago = (head.length ? head[head.length - 1].ago : 0) + gap * (0.6 + rand() * 0.4);
  for (let k = 0; k < Math.min(36, n7) - head.length && ago < 7 * 1440; k++) {
    const x = rand(); let st, text, why;
    if (x < pd) { st = 'done'; text = DONE_TXT[sp.kind](k, pr++); }
    else if (x < pd + pn) { st = 'nothing'; text = NOTHING_TXT[sp.kind]; }
    else if (x < pd + pn + pc) { st = 'cancelled'; why = sp.cancelWhy; text = why; }
    else { st = 'failed'; why = sp.failWhy; text = why; }
    out.push({ ago: Math.round(ago), at: agoLabel(Math.round(ago)), st, text, why });
    ago += gap * (0.8 + rand() * 0.4);
  }
  r.runs = [...head, ...out];
  const restart = head.filter((x) => x.why === RESTART_WHY).length;
  const done = Math.round(n7 * pd), nothing = Math.round(n7 * pn), cancelled = Math.round(n7 * pc) + restart;
  const got = {}; Object.keys(sp.got || {}).forEach((k) => { got[k] = sp.got[k]; });
  r.week = { runs: n7, done, nothing, cancelled, failed: Math.max(0, n7 - done - nothing - cancelled + restart), restart, got };
}
function maintWorld() {
  emptyWorld(); W.kind = 'maint';
  W.agents = { claude: { st: 'signed-in', ver: '2.1.4', accts: [{ n: 'Work', use: 30, def: true }] }, codex: { st: 'signed-in', ver: '0.63.0', accts: [{ n: 'Work', use: 55, def: true }] }, opencode: { st: 'missing', accts: [] } };
  const m = mgr('mt', { name: 'Maintenance', role: 'Keeps northwind healthy around the clock', color: '#26303f', projects: [['storefront', 'write'], ['orders-api', 'write'], ['docs-site', 'write']], agents: { main: 'Codex · gpt-5.5', mainAcct: 'Work', backup: 'Claude Code · Opus 5.5', backupAcct: 'Work' }, checked: '12:05', rules: [['Never merge without green checks and one approval.', 'lock'], ['Security fixes go in their own pull request.', 'on']] });
  const G = (id, title, purpose) => { const g = goal(m, id, { title, purpose, kind: 'ongoing', cadence: 'Its routines', short: 'Routines', projects: ['storefront', 'orders-api'], state: purpose, next: '' }); say(g, { who: 'day', text: 'Today' }); return g; };
  G('green', 'Keep main green', 'Main always builds and its tests pass.');
  G('sec', 'Security', 'No security alert stays open more than a day.');
  G('rev', 'Reviews', 'Every pull request gets a first review within an hour.');
  G('qa', 'QA', 'Every pull request is checked in a browser before it merges.');
  G('house', 'Housekeeping', 'The machine stays clean and dependencies stay current.');
  say(m.ws, { who: 'day', text: 'Today' });
  say(m.ws, { who: 'mgr', at: '08:30', text: 'Morning. Overnight the routines merged 4 pull requests and fixed 3 alerts. Two things want a look; they are flagged on the Routines page.' });
  const A = (id, o, sp) => { const r = rec(m, id, Object.assign({ last: '', next: '', report: 'Only problems' }, o)); ensureJob(m, r); genRuns(r, sp); syncJob(r); return r; };
  const T = (proj, wf, skill) => ({ k: 'task', proj, wf, skill: skill || '', agent: 'Codex · gpt-5.5' });
  const restart = [{ ago: 120, st: 'cancelled', text: 'Cancelled by the restart', why: RESTART_WHY }];
  const queued = (ago) => [{ ago, st: 'queued', text: `Queued ${ago < 60 ? ago + ' minutes' : Math.round(ago / 60) + ' hours'} ago`, why: 'Waiting for a free slot: all 4 task slots are in use. It starts as soon as one frees up.' }];
  const SEC_OVER = 'Cancelled: another security routine had already taken the same alert.';
  A('stab', { goal: 'green', t: 'Stabilize main', when: { k: 'every', n: 480 }, what: T('storefront', 'fix-ci'), rep: 'fail', stuck: true, usual: 'about 50 minutes' }, { n7: 23, mix: [0.4, 0.35, 0.05], kind: 'stabilized', got: { stabilized: 4, merged: 3 }, head: [{ ago: 360, st: 'running', text: 'Running for 6 hours', why: 'Started at 06:10. Still reproducing the checkout flake.' }], cancelWhy: 'Cancelled: main went green on its own before it finished.', failWhy: 'Failed: could not reproduce the failure in 20 runs.' });
  A('automerge', { goal: 'green', t: 'Run automerge continuously', when: { k: 'every', n: 120 }, what: T('storefront', 'automerge'), rep: 'fail' }, { n7: 84, mix: [0.12, 0.85, 0.02], kind: 'merged', got: { merged: 11 }, head: queued(25), cancelWhy: 'Cancelled: the pull request got a new commit while it was merging.' });
  A('autofix', { goal: 'green', t: 'Fix autofix-marked issues', when: { k: 'every', n: 360 }, what: T('orders-api', 'fix-issues'), rep: 'fail' }, { n7: 28, mix: [0.3, 0.4, 0.1], kind: 'issues', got: { issues: 6, pr: 6 }, head: [{ ago: 30, st: 'failed', text: 'Failed: main is already red', why: 'Failed: the tests already fail on main, so it could not tell whether its fix worked. It stopped instead of guessing. “Stabilize main” is on it.' }, { ago: 390, st: 'failed', text: 'Failed: main is already red', why: 'Failed: the tests already fail on main. It stopped instead of guessing.' }], cancelWhy: SEC_OVER, failWhy: 'Failed: the tests already fail on main.' });
  A('sec2', { goal: 'sec', t: 'Fix two security issues', when: { k: 'every', n: 180 }, what: T('storefront', 'fix-security'), rep: 'fail', cancelWhy: 'Three security routines keep taking the same alerts, so most runs stop when they find one already taken.' }, { n7: 56, mix: [0.18, 0.15, 0.66], kind: 'fixed', got: { fixed: 6, pr: 4 }, head: restart, cancelWhy: SEC_OVER });
  A('secadv', { goal: 'sec', t: 'Fix repository security advisories', when: { k: 'every', n: 360 }, what: T('orders-api', 'fix-security'), rep: 'fail', cancelWhy: 'Three security routines keep taking the same alerts.' }, { n7: 28, mix: [0.2, 0.3, 0.5], kind: 'fixed', got: { fixed: 3, pr: 3 }, head: restart, cancelWhy: SEC_OVER });
  A('secalerts', { goal: 'sec', t: 'Fix Dependabot and CodeQL alerts', when: { k: 'every', n: 360 }, what: T('storefront', 'fix-security'), rep: 'fail' }, { n7: 28, mix: [0.35, 0.4, 0.2], kind: 'fixed', got: { fixed: 5, pr: 5 }, head: restart, cancelWhy: SEC_OVER });
  A('depcheck', { goal: 'sec', t: 'Nightly dependency check', when: { k: 'daily', at: '02:30' }, what: T('storefront', 'dependency-check'), rep: 'fail' }, { n7: 7, mix: [0.7, 0.3, 0], kind: 'outdated', got: { outdated: 23 } });
  A('mkrev', { goal: 'rev', t: 'Make requested reviews', when: { k: 'event', ev: 'review', poll: 5 }, what: T('*', 'review-pr', 'om-code-review'), rep: 'fail', neverWhy: 'It has not run this week. “Review PR requesting my review” listens for the same request and always takes it first.' }, { n7: 0, mix: [0, 0, 0], kind: 'review' });
  A('myrev', { goal: 'rev', t: 'Review PR requesting my review', when: { k: 'event', ev: 'review', poll: 5 }, what: T('*', 'review-pr', 'om-code-review'), rep: 'fail' }, { n7: 25, mix: [0.84, 0.04, 0.08], kind: 'review', got: { review: 21 }, head: queued(2), cancelWhy: 'Cancelled: the pull request merged before the review finished.' });
  A('partner', { goal: 'rev', t: 'Partner + Core Team requests reviews', when: { k: 'every', n: 120 }, what: T('*', 'review-pr', 'om-code-review'), rep: 'fail' }, { n7: 84, mix: [0.17, 0.78, 0.04], kind: 'review', got: { review: 14 }, head: queued(25), cancelWhy: 'Cancelled: “Review PR requesting my review” already had it.' });
  A('dismiss', { goal: 'rev', t: 'Dismiss stale PR change requests', when: { k: 'every', n: 60 }, what: T('storefront', 'dismiss-stale'), rep: 'silent' }, { n7: 99, mix: [0.07, 0.92, 0.01], kind: 'dismissed', got: { dismissed: 7 }, head: queued(25), cancelWhy: RESTART_WHY });
  A('triage', { goal: 'rev', t: 'Triage new PRs', when: { k: 'event', ev: 'pr', poll: 30 }, what: T('*', 'triage-pr'), rep: 'silent' }, { n7: 51, mix: [0.96, 0.02, 0.02], kind: 'triaged', got: { triaged: 49 }, head: queued(19), cancelWhy: 'Cancelled: the pull request was closed first.' });
  A('botrev', { goal: 'rev', t: 'Review pull requests from deps-bot', when: { k: 'event', ev: 'pr-by', user: 'deps-bot', poll: 5 }, what: T('*', 'review-pr', 'om-code-review'), rep: 'fail' }, { n7: 9, mix: [0.9, 0.1, 0], kind: 'review', got: { review: 8, merged: 6 } });
  A('autoqa', { goal: 'qa', t: 'Auto QA on new PRs', when: { k: 'every', n: 240 }, what: T('storefront', 'qa-pr', 'om-auto-qa-pr'), rep: 'fail', cancelWhy: 'It runs every 4 hours, but a run takes about 5, so each new run cancels the one still working.', cancelFix: { label: 'Run every 6 hours instead', when: { k: 'every', n: 360 }, after: 'A run takes about 5 hours, so runs stop cancelling each other.' } }, { n7: 42, mix: [0.29, 0.1, 0.59], kind: 'qa', got: { qa: 12, problems: 4 }, head: restart, cancelWhy: 'Cancelled: the next run started before this one finished. It runs every 4 hours; a run takes about 5.' });
  A('qafix', { goal: 'qa', t: 'Fix two QA-reported issues', when: { k: 'every', n: 180 }, what: T('storefront', 'fix-issues'), rep: 'fail' }, { n7: 56, mix: [0.16, 0.7, 0.1], kind: 'issues', got: { issues: 8, pr: 8 }, head: restart, cancelWhy: 'Cancelled: the issue was closed while it worked.' });
  A('cleanup', { goal: 'house', t: 'Four-hour worktree and tmp cleanup', when: { k: 'every', n: 240 }, what: T('storefront', 'cleanup'), rep: 'silent' }, { n7: 42, mix: [0.55, 0.43, 0], kind: 'cleaned', got: { cleaned: 31 }, head: restart });
  A('depup', { goal: 'house', t: 'Weekly dependency updates', when: { k: 'weekly', day: 'Monday', at: '07:00' }, what: T('storefront', 'dependency-updates'), rep: 'every', pending: true, on: false }, { n7: 0, mix: [0, 0, 0], kind: 'pr' });
  A('changelog', { goal: null, t: 'Weekly changelog draft', when: { k: 'weekly', day: 'Friday', at: '16:00' }, what: T('docs-site', 'release-notes'), rep: 'every' }, { n7: 1, mix: [1, 0, 0], kind: 'drafted', got: { drafted: 1 } });
  A('check4h', { goal: null, t: 'Check in every 4 hours', when: { k: 'every', n: 240 }, what: { k: 'ask', prompt: 'Look across open pull requests, failing checks and these routines. Tell me only what changed since the last check.' }, rep: 'every' }, { n7: 42, mix: [0.3, 0.7, 0], kind: 'flagged', got: { flagged: 17 } });
  A('morning', { goal: null, t: 'Morning summary', when: { k: 'weekdays', at: '08:30' }, what: { k: 'ask', prompt: 'Summarize what the routines achieved overnight and what needs me today.' }, rep: 'every' }, { n7: 5, mix: [1, 0, 0], kind: 'flagged', got: { flagged: 9 } });
  m.overlaps = [
    { id: 'ovsec', goal: 'sec', state: 'open', ids: ['sec2', 'secadv', 'secalerts'], why: 'All three look for open security alerts in storefront and orders-api and fix them. They keep picking the same alerts: most of their cancelled runs stopped because another one was already on it.', into: { t: 'Fix security alerts', when: { k: 'every', n: 360 }, what: { k: 'task', proj: 'storefront', wf: 'fix-security', skill: '' }, rep: 'fail' } },
    { id: 'ovrev', goal: 'rev', state: 'open', ids: ['mkrev', 'myrev', 'partner'], why: 'Two listen for the same review request, and the third looks for the same requests every 2 hours. “Make requested reviews” has not run once: the other always takes the request first.', into: { t: 'Review pull requests that ask for me', when: { k: 'event', ev: 'review', poll: 5 }, what: { k: 'task', proj: '*', wf: 'review-pr', skill: 'om-code-review' }, rep: 'fail' } },
  ];
  S.mgr = 'mt'; S.view = 'home'; S.pws = false;
}

function rtShow(gid, rid) { const m = W.mgrs.mt || M(); S.mgr = m.id; rtGo(m, gid); if (!gid && !rid) S.rtOpen = {}; if (rid) openDrawer('rec:' + rid); }
