/* ============================== the workspace chat page (journeys, 3 Dec) ============================== */
/* What you say here is read for what it means to the workspace's goals: add it to a goal, start and track a new goal,
 * close or finish a goal, move work, find a goal. Each move is proposed in the reply line (recommended first); nothing
 * happens silently, and each thing you said shows what became of it. Journeys: ../WORKSPACE-CHAT.md.
 *   chat     – the conversation; each of your messages carries its outcome line (recommended)
 *   requests – what you asked, as a list of rows with outcomes; a row opens to its conversation */
/* Decided 3 Dec: the conversation, each message with its outcome line; the Requests variant was dropped. */
const WCV = 'chat';
function setWcv() { /* one design left */ }
function wcSwitch() { return ''; }
function openWsChat(m, from) {
  S.wcBack = { view: S.view, mgr: S.mgr, goal: S.goal, tab: S.tab, drawer: S.drawer.slice(), gsec: S.gsec, pList: S.pList, ptab: S.ptab, from: from || '' };
  go('wschat', m.id); S.wcQ = ''; S.wcSearch = false; S.toBottom = true; S.forceBottom = true; m.ws.unread = false; S.flags.wsChatPage = from || 'page';
}
function wcBack() {
  const b = S.wcBack; S.wcBack = null;
  if (!b || b.view === 'wschat') { go('home'); return; }
  if (b.view === 'gsettings') { S.view = 'gsettings'; S.gsec = b.gsec; return; }
  go(b.view, b.mgr, b.goal); if (b.tab) S.tab = b.tab; S.drawer = b.drawer || []; S.pList = !!b.pList; if (b.ptab) S.ptab = b.ptab;
}
function wcMsgs(m) {
  const q = (S.wcQ || '').trim().toLowerCase();
  if (!q) return { list: m.ws.chat, n: null };
  const hay = (c) => `${c.text || ''} ${c.task && m.tasks[c.task] ? m.tasks[c.task].t : ''} ${c.dec && m.decs[c.dec] ? m.decs[c.dec].q : ''}`.toLowerCase();
  const list = m.ws.chat.filter((c) => c.who !== 'day' && hay(c).includes(q));
  return { list, n: list.length };
}

/* ---------- reading a message ---------- */
const WC_STOP = new Set(['where', 'which', 'what', 'find', 'show', 'goal', 'goals', 'work', 'about', 'the', 'that', 'this', 'with', 'from', 'into', 'move', 'tasks', 'task', 'them', 'give', 'hand', 'send', 'pass', 'reassign', 'there', 'everything', 'stuff', 'open', 'make', 'should', 'need', 'needs', 'want', 'feel', 'please', 'could', 'would', 'thing', 'going', 'done', 'also', 'some', 'more', 'team', 'today', 'yesterday']);
const wcWords = (t) => t.toLowerCase().replace(/[^\w\s.-]/g, ' ').split(/\s+/).filter((w) => w.length > 3 && !WC_STOP.has(w));
function goalScore(m, g, text) {
  const low = text.toLowerCase(); let s = g.keys && g.keys.test(low) ? 3 : 0;
  const hay = `${g.title} ${g.purpose || ''} ${goalTasks(m, g.id).map((t) => t.t).join(' ')}`.toLowerCase();
  wcWords(text).forEach((w) => { if (g.title.toLowerCase().includes(w)) s += 2; else if (hay.includes(w.replace(/s$/, ''))) s += 1; });
  return s;
}
function wcFindGoals(m, text, withDone, min) {
  return m.gorder.map((x) => m.goals[x]).filter((g) => (withDone || !g.done) && g.id !== m.quickGoal).map((g) => [g, goalScore(m, g, text)]).filter(([, s]) => s >= (min || 1)).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([g]) => g.id);
}
const WC_FIND = /^(where|find|show me|which goal|what goal|look for)\b/i;
const WC_MOVE = /^(move|reassign|shift)\b/i;
const WC_LOG = /\n.*\n|\b(FAIL|Error:|Exception|Traceback|AssertionError)\b|✕|\bat .+\(.+:\d+/;
const WC_STATUS = /^(what['’]?s|what is) (going on|happening|up|new) with\b|^(how is|how['’]s|status of|any news on|where are we with)\b/i;
const WC_CLOSE = /\b(drop|cancel|abandon|forget about|no longer|not needed|postponed?|shelve|kill)\b/i;
const WC_DONE = /\b(shipped|is done|are done|we['’]re done|we are done|done with|finished|completed|wrapped up)\b/i;
const WC_FOLLOW = /^(for|on|about)\s|\b(also|try|instead)\b/i;
/* "The pay button sits under the footer. Give it to the checkout goal." stays one request. */
function wcSegments(t) {
  if (WC_LOG.test(t)) return [t.trim()];
  const raw = t.split(/(?:\.\s+|;\s+|\n+|,?\s+and\s+(?=(?:also\s+)?(?:the|bump|fix|add|update|write|release|make|move|drop|close)\b))/i).map((s) => s.trim().replace(/\.$/, '')).filter(Boolean);
  const out = [];
  raw.forEach((s) => { if (out.length && (/^(give|hand|send|pass|put|add) (it|this|that)\b/i.test(s) || s.split(/\s+/).length < 3)) out[out.length - 1] += '. ' + s; else out.push(s); });
  return out.length ? out : [t.trim()];
}
function wcTitle(s) { return tidyTitle(s.replace(/[.,]?\s*(give|hand|pass|send|put|add) (it|this|that) to\b.*$/i, '').replace(/^(please|we should|we need to|i want to|can you|could you)\s+/i, '').replace(/\.$/, '')); }
function wcOtherGoal(m, s) {
  let best = null;
  W.morder.forEach((id) => { if (id === m.id) return; const mm = W.mgrs[id]; mm.gorder.forEach((gid) => { const g = mm.goals[gid]; if (g.done) return; const sc = goalScore(mm, g, s); if (sc >= 3 && (!best || sc > best.sc)) best = { mid: id, gid, sc }; }); });
  return best;
}
function wcPlanOne(m, s) {
  const hit = wcFindGoals(m, s, false, 3)[0]; const near = wcFindGoals(m, s, false, 1)[0];
  if (m.trunk && sayRoute(m, s) !== 'routine') return { k: 'ask' };
  if (WC_FIND.test(s)) return { k: 'find' };
  if (WC_STATUS.test(s)) return { k: 'status', gid: near };
  if (/^(always|never|don['’]?t|do not)\b/i.test(s) || (/\b(add|connect|watch|include)\b/i.test(s) && /\b(repo|repository|project)\b/i.test(s))) return { k: 'ask' };
  if (/\?\s*$/.test(s)) return near ? { k: 'status', gid: near } : { k: 'ask' };
  if (WC_MOVE.test(s)) return { k: 'move' };
  if (WC_LOG.test(s)) return { k: 'log', gid: wcFindGoals(m, s, false, 3)[0] };
  if (hit && WC_CLOSE.test(s)) return { k: 'close', gid: hit };
  if (hit && WC_DONE.test(s)) return { k: 'done', gid: hit };
  if (sayRoute(m, s) === 'routine') return { k: 'routine' };
  if (hit && WC_FOLLOW.test(s)) return { k: 'follow', gid: hit };
  if (hit) return { k: 'add', gid: hit };
  const other = wcOtherGoal(m, s); if (other) return { k: 'other', mid: other.mid, gid: other.gid };
  return sayKind(s) === 'task' ? { k: 'quick', near } : { k: 'new', near };
}
const sh = (t) => cut(t, 34);
/* A proposal: the question in the reply line, with an action per choice. */
function wcProposal(m, p, s) {
  const g = p.gid && m.goals[p.gid]; const nr = p.near && m.goals[p.near]; const title = wcTitle(s);
  switch (p.k) {
    case 'add': return { rk: 'Where this goes', q: `Add this to “${g.title}”?`, why: `It’s about ${g.keys && g.keys.test(s.toLowerCase()) ? (s.toLowerCase().match(g.keys) || [''])[0].trim() : lc(g.title)}, which that goal works on. A task starts there and you follow it in that goal.`, opts: [`Add to “${sh(g.title)}”`, 'Make it a quick task', 'Start a new goal'], acts: [{ k: 'add', gid: g.id, title }, { k: 'quick', title }, { k: 'newgoal', title }] };
    case 'new': return { rk: 'New goal', q: `Start a goal: “${title}”?`, why: `Bigger than one task: a goal plans the steps, runs the tasks and tracks it until it’s done.${nr ? ` The closest goal now is “${nr.title}”.` : ''}`, opts: ['Start the goal and track it', ...(nr ? [`Add to “${sh(nr.title)}”`] : []), 'Just a quick task'], acts: [{ k: 'newgoal', title }, ...(nr ? [{ k: 'add', gid: nr.id, title }] : []), { k: 'quick', title }] };
    case 'quick': return { rk: 'Where this goes', q: `Start “${title}” as a quick task?`, why: 'Small and on its own: it lands in Quick tasks and ends at review, as usual.', opts: ['Start the quick task', ...(nr ? [`Add to “${sh(nr.title)}”`] : []), 'Make it a goal'], acts: [{ k: 'quick', title }, ...(nr ? [{ k: 'add', gid: nr.id, title }] : []), { k: 'newgoal', title }] };
    case 'close': { const live = goalTasks(m, g.id).filter((t) => LIVE.includes(t.st)).length; return { rk: 'Close a goal', q: `Close “${g.title}”?`, why: `You said it’s no longer wanted. It stops${live ? `, its ${word(live, true)} running ${live === 1 ? 'task is' : 'tasks are'} cancelled` : ''}, and it moves to Done with what it made.`, opts: ['Close it', 'Pause it instead', 'Keep it going'], acts: [{ k: 'close', gid: g.id }, { k: 'pause', gid: g.id }, { k: 'keep', gid: g.id }] }; }
    case 'done': return { rk: 'Finish a goal', q: `Mark “${g.title}” as done?`, why: `You said it’s finished. Last state: ${lc(g.state)}`, opts: ['Mark it done', 'Keep it open'], acts: [{ k: 'done', gid: g.id }, { k: 'keep', gid: g.id }] };
    case 'follow': return { rk: 'Where this goes', q: `Pass this to “${g.title}”?`, why: 'It’s a note for work that goal is already doing; its manager picks it up in its chat.', opts: ['Pass it on', 'Make it a separate task', 'Start a new goal'], acts: [{ k: 'follow', gid: g.id, text: s }, { k: 'add', gid: g.id, title }, { k: 'newgoal', title }] };
    case 'log': { const lt = (s.match(/›\s*([^\n]+)/) || s.match(/FAIL\s+([^\n]+)/) || [, 'the failure'])[1].trim(); const t2 = `Investigate: ${cut(lt, 50)}`; return g ? { rk: 'A failure', q: `Add this failure to “${g.title}”?`, why: `“${cut(lt, 60)}” is the test last night’s run failed on, and that goal is on it.`, opts: [`Add it to “${sh(g.title)}”`, 'Investigate as a quick task', 'Ignore it'], acts: [{ k: 'add', gid: g.id, title: t2 }, { k: 'quick', title: t2 }, { k: 'none' }] } : { rk: 'A failure', q: 'Investigate this failure as a quick task?', why: 'No goal here covers it yet.', opts: ['Investigate it', 'Start a goal for it', 'Ignore it'], acts: [{ k: 'quick', title: t2 }, { k: 'newgoal', title: t2 }, { k: 'none' }] }; }
    case 'routine': { const spec = saySpec(m, s, 'routine'); const hit2 = wcFindGoals(m, s, false, 3)[0]; const hg = hit2 && m.goals[hit2]; return { rk: 'A routine', q: hg ? `Add a routine to “${hg.title}”: ${spec.t}?` : `Start a recurring goal: “${spec.t}”?`, why: `${plainLine(spec)}. Routines always live inside a goal${hg ? '; this one fits that goal' : ', so it gets one of its own'}. It starts after your yes.`, opts: [hg ? `Add it to “${sh(hg.title)}”` : 'Start it', ...(hg ? ['Make it its own recurring goal'] : []), 'Not now'], acts: [{ k: 'routine', spec, gid: hg ? hg.id : '__mk' }, ...(hg ? [{ k: 'routine', spec, gid: '__mk' }] : []), { k: 'none' }] }; }
    case 'other': { const mm = W.mgrs[p.mid]; const og = mm.goals[p.gid]; return { rk: 'Where this goes', q: `Pass this to “${og.title}” in ${mm.name}?`, why: `${mm.name} already tracks that work.`, opts: [`Pass it to ${mm.name}`, 'Start a goal here', 'Not now'], acts: [{ k: 'other', mid: p.mid, gid: p.gid, text: s }, { k: 'newgoal', title }, { k: 'none' }] }; }
    default: return null;
  }
}
function wcOut(m, mid, i, st, text, link) {
  const c = m.ws.chat.find((x) => x.id === mid); if (!c) return;
  c.outs = c.outs || []; c.outs[i] = { st, text, link: link || '' };
}
/* Say-go on the workspace page and on the chat page land here. */
function wcSend(m, t) {
  post(m, '__ws', { who: 'you', text: t });
  const c = m.ws.chat[m.ws.chat.length - 1]; c.outs = [];
  const segs = wcSegments(t); S.flags.wcSaid = true;
  segs.forEach((s, i) => {
    const p = wcPlanOne(m, s);
    if (p.k === 'find') { wcOut(m, c.id, i, 'done', 'Answered'); wcFindReply(m, s); return; }
    if (p.k === 'status') { const g = p.gid && m.goals[p.gid]; wcOut(m, c.id, i, 'done', 'Answered', g ? g.id : ''); later(600, () => post(m, '__ws', g ? { who: 'mgr', text: `${g.title}: ${g.state}${g.next && !g.done ? ` Next: ${lc(g.next)}.` : ''}`, link: g.id } : { who: 'mgr', text: summaryAnswer(m) })); S.flags.wcStatus = true; return; }
    if (p.k === 'ask') { wcOut(m, c.id, i, 'done', 'Answered'); wsHandle(m, s); return; }
    if (p.k === 'move') { wcOut(m, c.id, i, 'ask', ''); wcAskMove(m, s, c.id, i); return; }
    const pr = wcProposal(m, p, s); if (!pr) return;
    wcOut(m, c.id, i, 'ask', '');
    later(500 + i * 150, () => ask(m, '__ws', Object.assign({ id: 'wp' + (++W.seq), kind: 'route', h: 'wcProp', msg: c.id, seg: i, text: s, noDelegate: true }, pr)));
  });
}
H.wcProp = (m, d, label) => {
  const last = m.ws.chat[m.ws.chat.length - 1]; if (last && last.who === 'you') last.ans = true;
  const i = Math.max(0, d.opts.indexOf(label)); wcDo(m, d.acts[i] || d.acts[0], d);
};
function wcTask(m, gid, title, text) {
  const g = G(m, gid); const tid = 'wt' + (++W.seq);
  post(m, gid, { who: 'you', text, to: g.title }); post(m, gid, { who: 'quiet', text: 'From the workspace chat.' });
  task(m, tid, { goal: gid, t: title, st: 'running', at: now(), proj: (g.projects || [m.projects[0][0]])[0], summary: 'Looking into it.', log: ['started from the workspace chat'] });
  post(m, gid, { who: 'task', task: tid, text: 'Looking into it.' });
  return tid;
}
function wcDo(m, a, d) {
  const set = (text, link) => wcOut(m, d.msg, d.seg, 'done', text, link);
  const g = a.gid && m.goals[a.gid];
  switch (a.k) {
    case 'add': wcTask(m, a.gid, a.title, d.text); set(`Added to “${g.title}”, a task started`, a.gid); S.flags.wcAdded = a.gid; break;
    case 'quick': { const q = quickGoal(m); wcTask(m, q.id, a.title, d.text); set('Started as a quick task', q.id); S.flags.wcQuick = true; S.flags.sayTask = true; break; }
    case 'newgoal': {
      const ng = newGoal(m, a.title, Object.assign({ purpose: 'From the workspace chat.', projects: m.projects.slice(0, 1).map((x) => x[0]) }, /^(keep|always)\b/i.test(a.title) ? { kind: 'ongoing', steps: null, short: 'Weekdays', cadence: 'Every weekday at 09:00' } : {}));
      ng.chat.push({ id: 'c' + (++W.seq), who: 'you', at: now(), text: d.text });
      later(900, () => { post(m, ng.id, { who: 'mgr', text: 'Here is how I will go about it: look at what is there, propose the steps, then ask you before anything big.' }); const tid = 'tk' + ng.id; task(m, tid, { goal: ng.id, t: 'Look into: ' + lc(ng.title), st: 'running', at: now(), proj: ng.projects[0], summary: 'Reading the code and the open issues.', log: ['read the code'] }); post(m, ng.id, { who: 'task', task: tid, text: 'Reading the code and the open issues.' }); ng.state = 'Looking at what is there.'; ng.next = 'A plan'; });
      set(`New goal “${ng.title}”, tracking it`, ng.id); S.flags.wcNewGoal = ng.id; S.flags.sayGoal = true; S.flags.firstGoal = true; break;
    }
    case 'close': {
      g.done = `Today ${now()}`; g.closedWhy = 'not wanted'; g.state = 'Closed: no longer wanted. What it made stays here.'; g.next = '';
      goalTasks(m, g.id).filter((t) => LIVE.includes(t.st)).forEach((t) => { t.st = 'cancelled'; t.at = now(); });
      openDecs(m, g.id).forEach((x) => { x.state = 'done'; x.answer = 'Closed with the goal'; });
      goalRecs(m, g.id).forEach((r) => { r.on = false; });
      post(m, g.id, { who: 'quiet', text: 'Closed from the workspace chat: no longer wanted.' });
      set(`Closed “${g.title}”`, g.id); S.flags.wcClosed = g.id; break;
    }
    case 'pause': g.paused = true; post(m, g.id, { who: 'quiet', text: 'Paused from the workspace chat.' }); set(`Paused “${g.title}”`, g.id); S.flags.wcClosed = g.id; break;
    case 'done': g.done = `Today ${now()}`; g.state = 'Done: you said it shipped.'; g.next = ''; if (g.steps) g.steps = g.steps.map(([l]) => [l, 'done']); openDecs(m, g.id).forEach((x) => { x.state = 'done'; x.answer = 'Done with the goal'; }); post(m, g.id, { who: 'quiet', text: 'Marked done from the workspace chat.' }); set(`Marked “${g.title}” done`, g.id); S.flags.wcDone = g.id; break;
    case 'follow': post(m, a.gid, { who: 'you', text: a.text, to: g.title }); reply(m, a.gid, a.text); set(`Passed to “${g.title}”`, a.gid); S.flags.wcFollow = a.gid; break;
    case 'routine': { const nid = 'j' + (++W.seq); const r = rec(m, nid, Object.assign(JSON.parse(JSON.stringify(a.spec)), { id: nid, on: true, pending: false, last: 'Not run yet', runs: [] })); r.goal = a.gid && a.gid !== '__mk' ? a.gid : goalForRoutine(m, r); ensureJob(m, r); set(`Added the routine “${r.t}” to “${m.goals[r.goal].title}”`, r.goal); S.flags.wcRoutine = true; S.flags.sayRoutine = true; break; }
    case 'other': { const mm = W.mgrs[a.mid]; post(mm, a.gid, { who: 'you', text: a.text, to: mm.goals[a.gid].title }); reply(mm, a.gid, a.text); set(`Passed to “${mm.goals[a.gid].title}” in ${mm.name}`); S.flags.wcOther = true; break; }
    case 'keep': set(g ? `Kept “${g.title}” as it is` : 'Kept as it is', a.gid); break;
    default: set('Left it');
  }
}
/* "Move the cart tasks to the checkout goal": the goal after "to", the tasks before it; loose tasks first. */
function wcMoveSpec(m, text) {
  const k = text.search(/\s(to|into)\s/i); const before = k > 0 ? text.slice(0, k) : text; const after = k > 0 ? text.slice(k) : '';
  const gid = after ? wcFindGoals(m, after)[0] : null;
  const words = wcWords(before);
  const tids = Object.values(m.tasks).filter((t) => t.goal !== gid && m.goals[t.goal] && !m.goals[t.goal].done && words.some((w) => t.t.toLowerCase().includes(w.replace(/s$/, '')))).map((t) => t.id);
  const loose = tids.filter((x) => m.tasks[x].goal === m.quickGoal);
  return { gid, tids: loose.length ? loose : tids };
}
function wcAskMove(m, text, mid, seg) {
  const sp = wcMoveSpec(m, text);
  if (!sp.tids.length || !sp.gid) { wcOut(m, mid, seg, 'done', 'Answered'); later(600, () => { const hits = sp.gid ? [sp.gid] : wcFindGoals(m, text); post(m, '__ws', { who: 'find', q: text, hits, text: !sp.tids.length ? 'I could not tell which tasks you mean. Name a word from their titles.' : 'Which goal should they go to? These look closest.' }); }); return; }
  const g = m.goals[sp.gid]; const names = sp.tids.map((x) => m.tasks[x].t);
  later(600, () => ask(m, '__ws', { id: 'wmv' + (++W.seq), kind: 'route', rk: 'Move work', q: `Move ${word(sp.tids.length, true)} ${sp.tids.length === 1 ? 'task' : 'tasks'} to “${g.title}”?`, why: names.map((n, i) => `${n} (from ${G(m, m.tasks[sp.tids[i]].goal).title})`).join(' · '), opts: ['Move them', 'Not now'], h: 'wcMove', tids: sp.tids, target: sp.gid, msg: mid, seg, noDelegate: true }));
}
H.wcMove = (m, d, label) => {
  const last = m.ws.chat[m.ws.chat.length - 1]; if (last && last.who === 'you') last.ans = true;
  if (/^not/i.test(label || '')) { wcOut(m, d.msg, d.seg, 'done', 'Left them where they are'); return; }
  const from = {}; d.tids.forEach((x) => { const t = m.tasks[x]; if (!t) return; from[t.goal] = (from[t.goal] || 0) + 1; t.goal = d.target; post(m, d.target, { who: 'task', task: x, text: 'Moved here from the workspace chat.' }); });
  Object.keys(from).forEach((gid) => { if (m.goals[gid]) post(m, gid, { who: 'quiet', text: `${word(from[gid])} ${from[gid] === 1 ? 'task' : 'tasks'} moved to “${m.goals[d.target].title}”.`, link: d.target }); });
  wcOut(m, d.msg, d.seg, 'done', `Moved ${word(d.tids.length, true)} ${d.tids.length === 1 ? 'task' : 'tasks'} to “${m.goals[d.target].title}”`, d.target);
  S.flags.wcMoved = true;
};
function wcFindReply(m, text) {
  const hits = wcFindGoals(m, text, true);
  later(550, () => post(m, '__ws', { who: 'find', q: text, hits, text: hits.length ? '' : `No goal matches “${cut(text, 40)}”. Say it as work, and I will propose one.` }));
  S.flags.wcFound = true;
}
/* Free words while a proposal is open: that proposal is left, and the new words are read the same way. */
function wcRespondFree(m, d, text) {
  d.state = 'done'; d.answer = 'Something else'; d.how = 'you'; S.armed = null; S.respNote = null; bumpQ(m, '__ws');
  if (d.msg) wcOut(m, d.msg, d.seg, 'done', 'Left it: you said something else');
  wcSend(m, text);
}

/* ---------- drawing ---------- */
function wcFindRow(m, gid) {
  const g = m.goals[gid]; const nd = goalNeeds(m, gid);
  return `<button class="wcf-open" data-act="goal" data-id="${gid}" data-uc="wcf-open-${gid}"><span class="soft">${I(g.kind === 'ongoing' ? 'repeat' : 'target', 's14')}</span><span class="grow"><span class="wcf-t">${esc(g.title)}${g.done ? ' <span class="soft">· done</span>' : ''}</span><span class="wcf-s">${nd ? '<b class="you">Needs you.</b> ' : ''}${esc(g.state || '')}</span></span>${I('chev', 's14 soft')}</button>`;
}
function wcFindMsg(m, c) {
  return `<div class="mm wcfind" id="m-${c.id}"><span class="meta">Manager · ${esc(c.at || '')}</span>${c.text ? esc(c.text) : c.hits.length === 1 ? 'This one:' : `${word(c.hits.length)} goals match:`}${c.hits.length ? `<div class="wcf-list">${c.hits.map((gid) => wcFindRow(m, gid)).join('')}</div>` : ''}</div>`;
}
/* The outcome line under something you said: what became of it. */
function wcOutsHTML(m, c) {
  if (!c.outs || !c.outs.length) return '';
  return `<div class="mu-outs" data-uc="mu-outs-${c.id}">${c.outs.filter(Boolean).map((o) => { const lg = o.link && m.goals[o.link]; return o.st === 'ask' ? `<span class="mu-o ask">${I('msg', 's12')}Waiting for your answer below</span>` : `<span class="mu-o">${I('check', 's12')}${lg ? `<button class="linkbtn" data-act="goal" data-id="${o.link}">${esc(o.text)}</button>` : esc(o.text)}</span>`; }).join('')}</div>`;
}
/* Requests: each thing you asked opens a row; what followed it is its conversation. */
function wcRequests(m, list) {
  const rows = []; let cur = null;
  list.forEach((c) => {
    if (c.who === 'day') { cur = null; rows.push({ day: c.text }); return; }
    if (c.who === 'you' && !c.ans) { cur = { id: c.id, head: c, msgs: [] }; rows.push(cur); return; }
    if (!cur) { cur = { id: c.id, head: null, msgs: [] }; rows.push(cur); }
    cur.msgs.push(c);
  });
  return rows;
}
function wcRequestsHTML(m, list) {
  const rows = wcRequests(m, list); const real = rows.filter((r) => !r.day); const lastId = (real[real.length - 1] || {}).id;
  S.wcOpen = S.wcOpen || {};
  return rows.map((r) => {
    if (r.day) return `<div class="day">${esc(r.day)}</div>`;
    const h = r.head; const outs = (h && h.outs || []).filter(Boolean); const asking = outs.some((o) => o.st === 'ask') || r.msgs.some((c) => c.who === 'dec' && m.decs[c.dec] && m.decs[c.dec].state === 'open');
    const open = S.wcOpen[r.id] != null ? S.wcOpen[r.id] : asking || r.id === lastId;
    const title = h ? h.text : (r.msgs[0].text || (r.msgs[0].task && m.tasks[r.msgs[0].task] ? m.tasks[r.msgs[0].task].t : 'From the manager'));
    const sum = outs.length ? outs.map((o) => (o.st === 'ask' ? 'Waiting for your answer below' : o.text)).join(' · ') : h ? 'Answered' : 'From the manager';
    return `<div class="wrq ${open ? 'open' : ''}"><button class="wrq-h" data-act="wc-req" data-v="${r.id}" data-uc="wrq-${r.id}" aria-expanded="${open}"><span class="dot ${asking ? 'd-wait' : 'd-done'}"></span><span class="grow"><span class="wrq-t">${refText(cut(title, 110))}</span><span class="wrq-o ${asking ? 'ask' : ''}">${esc(sum)}</span></span><span class="soft tm">${esc((h || r.msgs[0]).at || '')}</span>${I(open ? 'up' : 'down', 's14 soft')}</button>${open ? `<div class="conv wrq-b">${r.msgs.map((c) => msgHTML(m, c)).join('') || '<p class="soft small">Nothing else yet.</p>'}</div>` : ''}</div>`;
  }).join('');
}
function wcCompose(m) {
  if (openDecs(m, '__ws').length) return responseArea(m, '__ws', 'ws');
  const sv = S.say || (S.say = { text: '' });
  return `<div class="decl say-in wcin"><textarea id="ws-input" rows="2" placeholder="Tell me what you need: new work, a bug, a follow-up, or that something is finished or no longer wanted" data-bind="say-text" data-enter="say-go" data-uc="ws-input">${esc(sv.text)}</textarea><div class="decl-f"><span class="soft small grow">${I('bot', 's12')} I propose where it goes; nothing happens until you pick.</span><button class="btn btn-primary btn-sm" data-act="say-go" data-uc="say-go" aria-label="Send">${I('send', 's14')}</button></div></div>`;
}
function wcHeader(m) {
  const from = S.wcBack && S.wcBack.view ? ({ home: 'Workspace', goal: 'Goal', gsettings: 'Settings', routines: 'Routines' }[S.wcBack.view] || 'Back') : 'Workspace';
  return `<div class="mhead wch"><button class="btn btn-ghost btn-sm wc-backb" data-act="wc-back" data-uc="wc-back" aria-label="Back to ${esc(from)}">${I('back', 's14')}${esc(from)}</button><span class="who"><b>Workspace chat</b><span class="soft wc-lede">Say what you need; I file it under a goal, start or close one, after you agree.</span></span><div class="hright"><button class="iconbtn ${S.wcSearch ? 'on' : ''}" data-act="wc-search" data-uc="wc-search" aria-label="Search this chat" title="Search this chat">${I('search')}</button></div></div>`;
}
function wcSearchBar(m) {
  if (!S.wcSearch) return '';
  const { n } = wcMsgs(m);
  return `<div class="wcq"><span class="soft">${I('search', 's14')}</span><input id="wc-q" placeholder="Search this chat" value="${esc(S.wcQ || '')}" data-bind="wc-q" data-uc="wc-q" autocomplete="off">${n != null ? `<span class="soft small">${n} ${n === 1 ? 'match' : 'matches'}</span>` : ''}<button class="tbtn" data-act="wc-search" data-uc="wc-q-close">Close</button></div>`;
}
function wcStream(m) {
  const { list } = wcMsgs(m);
  if (WCV === 'requests' && !S.wcQ) return `<div class="wrqs" data-keep="conv-wc-${m.id}" data-uc="wc-requests">${wcRequestsHTML(m, list)}</div>`;
  return `<div class="conv" data-keep="conv-wc-${m.id}">${list.map((c) => msgHTML(m, c)).join('')}</div>`;
}
function wsChatPage() {
  const m = M();
  return `<div class="gpage norail wcp" data-uc="ws-chat-page"><div class="gmain">${wcSwitch()}${wcSearchBar(m)}${wcStream(m)}<div class="gcompose">${wcCompose(m)}</div></div></div>`;
}
function wcTyped() { /* the reply line has nothing to update while typing */ }
function wcAct(a, el, m) {
  const v = el.dataset.v, id = el.dataset.id;
  switch (a) {
    case 'wc-open': { const mm = W.mgrs[id] || m; S.mgr = mm.id; openWsChat(mm, v); return true; }
    case 'wc-back': wcBack(); return true;
    case 'wc-search': S.wcSearch = !S.wcSearch; if (!S.wcSearch) S.wcQ = ''; else setTimeout(() => { const i = $('#wc-q'); if (i) i.focus(); }, 30); S.flags.wcSearched = true; return true;
    case 'wc-req': { S.wcOpen = S.wcOpen || {}; const cur = document.querySelector(`[data-uc="wrq-${v}"]`); S.wcOpen[v] = !(cur && cur.getAttribute('aria-expanded') === 'true'); S.flags.wcReq = true; return true; }
    default: return false;
  }
}
/* A workspace conversation where each thing you said shows what became of it (used by its scenarios). */
function seedWsChat(m) {
  if (m.wsChatSeeded) return; m.wsChatSeeded = true;
  const g = quickGoal(m); m.gorder = m.gorder.filter((x) => x !== g.id).concat(g.id);
  task(m, 'qundici', { goal: g.id, t: 'Bump undici in storefront', st: 'done', at: '16:40', day: 'Yesterday', proj: 'storefront', pr: 2339, summary: 'Bumped undici to 6.21.1; all tests pass. Merged as #2339.', log: ['npm i undici@6.21.1', 'npm test  ✓'] });
  pr(m, 2339, { goal: g.id, t: 'Bump undici to 6.21.1', proj: 'storefront', st: 'merged', checks: 'Merged', by: m.name, size: '2 files · +3 −3' });
  task(m, 'qsafari', { goal: 'checkout', t: 'Safari: the pay button sits under the footer', st: 'running', at: '17:05', day: 'Yesterday', proj: 'storefront', summary: 'Reproduced on Safari 18; fixing the sticky footer.', log: ['reproduced on Safari 18'] });
  task(m, 'qcache', { goal: 'search', t: 'Cache search suggestions', st: 'done', at: '09:30', proj: 'storefront', summary: 'Suggestions cached for 60 s; p95 down 80 ms.' });
  task(m, 'qdebounce', { goal: 'search', t: 'Debounce the search box', st: 'done', at: '09:35', proj: 'storefront', summary: 'One request per 150 ms of typing.' });
  task(m, 'qbadge', { goal: g.id, t: 'Rename CartBadge to CartCount', st: 'running', at: '11:52', proj: 'storefront', summary: 'Renaming in 14 files; tests next.', log: ['rg -l CartBadge', 'rename in 14 files'] });
  task(m, 'qcartsp', { goal: g.id, t: 'Fix the cart drawer spacing on small screens', st: 'done', at: '10:20', proj: 'storefront', summary: 'Padding fixed below 380 px; screenshot attached.' });
  if (!m.projects.some((p) => p[0] === 'billing-api')) m.projects.push(['billing-api', 'write']);
  const mk = (c) => Object.assign({ id: 'c' + (++W.seq) }, c);
  const yi = m.ws.chat.findIndex((c) => c.who === 'day' && c.text === 'Today');
  const hasY = m.ws.chat.some((c) => c.who === 'day' && c.text === 'Yesterday');
  const yest = [
    ...(hasY ? [] : [{ who: 'day', text: 'Yesterday' }]),
    { who: 'you', at: '16:38', text: 'Bump undici in storefront.', outs: [{ st: 'done', text: 'Started as a quick task', link: g.id }] },
    { who: 'task', at: '16:40', task: 'qundici', text: 'Bumped undici to 6.21.1 and merged it as #2339.' },
    { who: 'you', at: '17:02', text: 'The pay button sits under the footer on Safari.', outs: [{ st: 'done', text: 'Added to “Ship the checkout redesign”, a task started', link: 'checkout' }] },
    { who: 'mgr', at: '17:02', text: 'That is checkout work, so I proposed adding it there.' },
    { who: 'you', at: '17:03', text: 'Add to “Ship the checkout redesign”', ans: true },
    { who: 'task', at: '17:05', task: 'qsafari', text: 'Reproduced on Safari 18; fixing the sticky footer.' },
  ];
  m.ws.chat.splice(yi < 0 ? 0 : yi, 0, ...yest.map(mk));
  say(m.ws, { who: 'you', at: '10:40', text: 'Move the two search tasks from Quick tasks to Make search faster.', outs: [{ st: 'done', text: 'Moved two tasks to “Make search faster”', link: 'search' }] });
  say(m.ws, { who: 'you', at: '10:41', text: 'Move them', ans: true });
  say(m.ws, { who: 'you', at: '11:05', text: 'Where is the offline work?', outs: [{ st: 'done', text: 'Answered' }] });
  say(m.ws, { who: 'find', at: '11:05', q: 'offline', hits: ['offline'] });
  say(m.ws, { who: 'you', at: '11:58', text: 'Add billing-api to this workspace.', outs: [{ st: 'done', text: 'Added billing-api' }] });
  say(m.ws, { who: 'mgr', at: '11:58', text: 'Added billing-api. Its goals can start work there now.' });
}
H.mergeWs = (m, d) => { const p = m.prs[d.pr]; if (p) { p.st = 'merged'; p.checks = 'Merged'; } later(600, () => post(m, '__ws', { who: 'mgr', text: `Merged #${d.pr} into main, squashed as your rule says.` })); S.flags.wcMerged = true; };
