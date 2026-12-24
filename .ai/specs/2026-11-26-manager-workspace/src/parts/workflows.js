/* ============================== workflows (2 Dec): see, open, edit, create ============================== */
/* A workflow lives in its project, as a file next to the code (.ai/cezar/workflows/<name>.yaml), so it is reviewed and
 * versioned like code; built-ins ship with cezar. The workspace lists the workflows of all its projects in settings,
 * and every routine and task opens the one it runs in one click. */
const CAPS = [['readonly', 'Read only', 'Looks and reports; changes nothing.'], ['push', 'Pushes a branch', 'Commits to its own branch, never to main.'], ['pr', 'Opens pull requests', 'Opens a pull request for you to review and merge.'], ['github', 'Posts on GitHub', 'Comments, reviews or labels, as allowed.']];
const wfStep = (k, t, body, o) => Object.assign({ k, t, body }, o || {});
const WF_SEED = [
  { id: 'quick-task', proj: '', desc: 'One agent does the task, then the tests run.', caps: { push: 1, pr: 1 }, steps: [wfStep('agent', 'Do the task', '{{task}}'), wfStep('check', 'Run the tests', 'npm test', { retry: 'Do the task' })] },
  { id: 'review-pr', proj: '', desc: 'Reviews one pull request and drafts comments. Posts nothing until you send.', caps: { readonly: 1, github: 1 }, steps: [wfStep('agent', 'Review the pull request', 'Review {{pr}} for correctness and security; check out the branch and run the changed tests.', { skill: 'om-code-review' }), wfStep('agent', 'Draft the review', 'Write a summary, line comments and a verdict. Do not post.')] },
  { id: 'fix-ci', proj: '', desc: 'Finds why CI fails and fixes it.', caps: { push: 1, pr: 1 }, steps: [wfStep('agent', 'Find why CI fails', 'Read the failing run and reproduce it locally.'), wfStep('agent', 'Fix it', 'Make the smallest change that fixes it.'), wfStep('check', 'Run the tests', 'npm test', { retry: 'Fix it' })] },
  { id: 'release-notes', proj: 'docs-site', desc: 'Drafts release notes from merged work.', caps: { push: 1, pr: 1 }, steps: [wfStep('agent', 'Collect merged work', 'List pull requests merged since the last release.'), wfStep('agent', 'Write the notes', 'Group them for customers, in plain words.')] },
  { id: 'nightly-tests', proj: 'storefront', desc: 'Runs the end-to-end suite on main.', caps: { readonly: 1 }, steps: [wfStep('check', 'End-to-end suite', 'npm run test:e2e')] },
  { id: 'smoke-check', proj: 'storefront', desc: 'Quick checks with no agent.', caps: { readonly: 1 }, steps: [wfStep('check', 'Smoke checks', 'npm run smoke')] },
  { id: 'dependency-check', proj: 'storefront', desc: 'Lists outdated and vulnerable packages; changes nothing.', caps: { readonly: 1 }, steps: [wfStep('check', 'Outdated packages', 'npm outdated --json'), wfStep('check', 'Audit', 'npm audit --omit=dev')] },
  { id: 'dependency-updates', proj: 'storefront', desc: 'Opens one tested update per project.', caps: { push: 1, pr: 1 }, steps: [wfStep('agent', 'Update', 'Update minor and patch versions; list majors, never apply them.'), wfStep('check', 'Run the tests', 'npm test', { retry: 'Update' })] },
  { id: 'fix-security', proj: 'orders-api', desc: 'Fixes open security alerts, one pull request each.', caps: { push: 1, pr: 1 }, steps: [wfStep('agent', 'Pick an alert', 'Take one open alert nobody else is on.'), wfStep('agent', 'Fix it', 'Upgrade or patch, with a test.'), wfStep('check', 'Run the tests', 'npm test', { retry: 'Fix it' })] },
  { id: 'fix-issues', proj: 'orders-api', desc: 'Fixes issues labelled for it, one pull request each.', caps: { push: 1, pr: 1 }, steps: [wfStep('agent', 'Fix the issue', 'Fix the issue {{issue}} with a test.'), wfStep('check', 'Run the tests', 'npm test', { retry: 'Fix the issue' })] },
  { id: 'qa-pr', proj: 'storefront', desc: 'Checks a pull request in a browser and reports problems.', caps: { readonly: 1, github: 1 }, steps: [wfStep('agent', 'Check it in a browser', 'Walk the changed screens; take screenshots.', { skill: 'om-auto-qa-pr' })] },
  { id: 'automerge', proj: 'storefront', desc: 'Merges pull requests that are approved and green.', caps: { github: 1 }, steps: [wfStep('check', 'Find mergeable pull requests', 'gh pr list --search "review:approved status:success"'), wfStep('check', 'Merge them', 'gh pr merge --squash')] },
  { id: 'triage-pr', proj: 'storefront', desc: 'Labels a new pull request and picks its reviewer.', caps: { readonly: 1, github: 1 }, steps: [wfStep('agent', 'Triage', 'Label it by area and size; ask the right reviewer.')] },
  { id: 'dismiss-stale', proj: 'storefront', desc: 'Dismisses change requests the author already addressed.', caps: { github: 1 }, steps: [wfStep('agent', 'Find stale change requests', 'Compare each change request with the commits since.')] },
  { id: 'cleanup', proj: 'storefront', desc: 'Removes unused worktrees and temp files.', caps: {}, steps: [wfStep('check', 'Clean up', 'git worktree prune && rm -rf tmp/*')] },
];
WF_SEED.push(
  { id: 'pr-pipeline', proj: 'storefront', graph: true, desc: 'Review, fix, re-review, checks, then a merge gate. Drawn on the workflow canvas.', caps: { github: 1, push: 1, pr: 1 }, nodes: [['Review', 'agent'], ['Fix findings', 'agent'], ['Re-review', 'agent'], ['Checks', 'check'], ['Merge gate', 'gate']], steps: [] },
  { id: 'my-review-checklist', proj: '', personal: true, desc: 'Your own review checklist, for every project.', caps: { readonly: 1, github: 1 }, steps: [wfStep('agent', 'Review against my checklist', 'Check naming, tests for every fix, and no TODOs left behind.')] });
/* Where workflows live and what Save does (3 Dec): four variants to compare, one bar flips them in place. */
/* Workflows live in workspace settings for now (decided 3 Dec); the reach-everywhere, personal and save-as-PR variants were removed. */
const WHV = 'settings';
function setWhv() { /* one direction left */ }
const wfReach = () => WHV !== 'settings';
const wfMine = () => WHV === 'personal';
const wfBar = () => '';
const wfVisible = () => wfStore().filter((w) => !w.personal || wfMine());
function wfStore() { return W.wfs || (W.wfs = JSON.parse(JSON.stringify(WF_SEED))); }
function wfGet(id) { return wfStore().find((w) => w.id === id); }
const wfOfTask = (t) => { const w = t.wf || (typeof wfOf === 'function' ? wfOf(t) : 'quick-task'); return w === 'review' ? 'review-pr' : w; };
const wfWhere = (w) => (w.personal ? 'yours, in every project' : w.proj ? `in ${w.proj}` : 'built into cezar') + (w.graph ? ' · a graph workflow' : '');
const wfFile = (w) => (w.personal || w.proj === '__me' ? `~/.cezar/workflows/${w.id}.yaml` : `${w.proj || 'cezar'}/.ai/cezar/workflows/${w.id}.yaml`);
const wfStoreNote = (w) => (w.personal ? 'New in this option: stored in your cezar home, never in a repo; only you have it, in every project.' : w.proj ? 'Unchanged: the same file cezar reads today. Committed, everyone using the repo has it; uncommitted, only this machine.' : 'Built into cezar; copy it into a project to change it.');
function wfCaps(w) { const c = CAPS.filter(([k]) => w.caps[k]); return c.length ? c.map(([, l]) => `<span class="cap">${esc(l)}</span>`).join('') : '<span class="cap">Local only</span>'; }
function wfUsedBy(m, id) {
  const rts = Object.values(m.recs).filter((r) => !r.merged && r.what && r.what.wf === id);
  const tasks = Object.values(m.tasks).filter((t) => wfOfTask(t) === id);
  return { rts, tasks };
}
function wfLine(m, id) {
  const w = wfGet(id); if (!w) return '';
  return `<div class="wfline">${wfCaps(w)}<span class="grow"></span><button class="linkbtn" data-act="wf-open" data-v="${id}" data-uc="wf-open-${id}">Open workflow</button><button class="linkbtn" data-act="wf-new" data-uc="wf-new-from-routine">New workflow</button></div>`;
}
function wfStepView(s, i) {
  return `<li class="wfstep"><span class="wfn">${i + 1}</span><span class="grow"><span class="wft">${I(s.k === 'agent' ? 'bot' : 'check', 's12')}${esc(s.t)} <span class="soft small">· ${s.k === 'agent' ? 'agent step' : 'check, no agent'}</span></span><span class="${s.k === 'check' ? 'mono' : ''} wfb">${esc(s.body)}</span>${s.skill ? `<span class="cap">skill ${esc(s.skill)}</span>` : ''}${s.retry ? `<span class="soft small">If it fails: back to “${esc(s.retry)}”, once.</span>` : ''}</span></li>`;
}
function wfStepEdit(s, i, n) {
  const f = (k) => `data-bind="wf-field" data-k="step:${i}:${k}"`;
  return `<li class="wfstep edit"><span class="wfn">${i + 1}</span><span class="grow"><span class="wfe-r"><span class="seg"><button aria-pressed="${s.k === 'agent'}" data-act="wf-kind" data-v="${i}:agent" data-uc="wf-kind-${i}-agent">Agent</button><button aria-pressed="${s.k === 'check'}" data-act="wf-kind" data-v="${i}:check" data-uc="wf-kind-${i}-check">Check</button></span><input class="inp" value="${esc(s.t)}" ${f('t')} data-uc="wf-step-${i}-t" aria-label="Step name"></span><textarea class="inp wfe-b ${s.k === 'check' ? 'mono' : ''}" rows="2" ${f('body')} data-uc="wf-step-${i}-body" aria-label="${s.k === 'agent' ? 'Prompt' : 'Command'}">${esc(s.body)}</textarea>${s.k === 'agent' ? `<label class="wfe-r soft small">Skill ${jsel('wf-skill', JSKILL.map(([k, l]) => [k, k || 'none']), s.skill || '', 'Skill').replace('data-act-change="wf-skill"', `data-act-change="wf-skill" data-i="${i}"`)}</label>` : ''}</span><span class="wfe-a">${i ? `<button class="iconbtn" data-act="wf-up" data-v="${i}" aria-label="Move up" data-uc="wf-up-${i}">${I('up', 's12')}</button>` : ''}${n > 1 ? `<button class="iconbtn" data-act="wf-del" data-v="${i}" aria-label="Remove step" data-uc="wf-del-${i}">${I('x', 's12')}</button>` : ''}</span></li>`;
}
function wfPage(m, id) {
  const ed = S.wfEdit && (S.wfEdit.id === id || (id === 'new' && S.wfEdit.isNew)) ? S.wfEdit : null;
  if (ed) {
    const d = ed.d; const ps = m.projects.filter((p) => p[1] === 'write').map((p) => p[0]);
    const caps = `<div class="wfcaps">${CAPS.map(([k, l, h]) => `<button class="jopt ${d.caps[k] ? 'on' : ''}" aria-pressed="${!!d.caps[k]}" data-act="wf-cap" data-v="${k}" data-uc="wf-cap-${k}"><span class="jo-t">${esc(l)}</span><span class="jo-h">${esc(h)}</span></button>`).join('')}</div>`;
    return `<p class="kick">${ed.isNew ? 'New workflow' : 'Editing'} · ${esc(d.proj ? 'in ' + d.proj : 'pick a project')}</p>${ed.isNew ? `<label class="fl" for="wf-name">Name</label><input class="inp" id="wf-name" value="${esc(d.id)}" placeholder="e.g. visual-check" data-bind="wf-field" data-k="id" data-uc="wf-name" autocomplete="off"><label class="fl">Where it lives</label>${jsel('wf-proj', [...ps.map((p) => [p, `${p} (a file in the repo)`]), ...(wfMine() ? [['__me', 'Just me, every project (cezar home)']] : [])], d.proj, 'Where it lives')}` : `<h3>${esc(d.id)}</h3>`}<label class="fl" for="wf-desc">What it is for</label><input class="inp" id="wf-desc" value="${esc(d.desc)}" data-bind="wf-field" data-k="desc" data-uc="wf-desc" autocomplete="off"><span class="fl">What it may do</span>${caps}<span class="fl">Steps</span><ol class="wfsteps">${d.steps.map((s, i) => wfStepEdit(s, i, d.steps.length)).join('')}</ol><div class="acts"><button class="tbtn" data-act="wf-add" data-v="agent" data-uc="wf-add-agent">${I('plus', 's12')}Agent step</button><button class="tbtn" data-act="wf-add" data-v="check" data-uc="wf-add-check">${I('plus', 's12')}Check step</button></div>${S.wfErr ? `<p class="ferr">${esc(S.wfErr)}</p>` : ''}<p class="soft small wfsave" data-uc="wf-save-note">${WHV === 'pr' && d.proj !== '__me' ? `Saving starts a task that commits <span class="mono">${esc(wfFile(d))}</span> on a branch and opens a pull request: everyone using the repo has it once it merges.` : d.proj === '__me' ? `Saves to <span class="mono">${esc(wfFile(d))}</span>: yours, in every project, never in a repo.` : `Saves to <span class="mono">${esc(wfFile(d))}</span> in the project’s main checkout: only on this machine until you commit it; committed, everyone using the repo has it.`}</p><div class="acts gap"><button class="btn btn-primary btn-sm" data-act="wf-save" data-uc="wf-save">Save</button><button class="tbtn" data-act="wf-cancel" data-uc="wf-cancel">Cancel</button></div>`;
  }
  const w = wfGet(id); if (!w) return '<p class="soft">Not found.</p>';
  const u = wfUsedBy(m, id);
  const used = `${u.rts.map((r) => `<button class="linkbtn" data-act="drawer" data-v="rec:${r.id}" data-uc="wf-used-${r.id}">${esc(r.t)}</button>`).join(', ')}${u.rts.length && u.tasks.length ? ' · ' : ''}${u.tasks.length ? `${u.tasks.length} ${u.tasks.length === 1 ? 'task' : 'tasks'}` : ''}` || '<span class="soft">Nothing yet.</span>';
  const canvas = w.graph ? `<span class="fl">On its canvas</span><div class="wfgraph" data-uc="wf-canvas">${w.nodes.map(([n, k]) => `<span class="gn gn-${k}">${I(k === 'agent' ? 'bot' : k === 'gate' ? 'lock' : 'check', 's12')}${esc(n)}</span>`).join('<span class="ga">→</span>')}</div><p><button class="btn btn-quiet btn-sm" data-act="toast" data-v="In cezar this opens the graph editor for ${esc(w.id)}, in ${esc(w.proj)}." data-uc="wf-open-canvas">Open on the canvas</button></p>` : '';
  return `${wfBar()}<p class="kick">Workflow · ${esc(wfWhere(w))}</p><h3>${esc(w.id)}</h3><p class="sub">${esc(w.desc)}</p><div class="wfcap-row">${wfCaps(w)}</div>${w.graph ? canvas : `<span class="fl">Steps</span><ol class="wfsteps">${w.steps.map(wfStepView).join('')}</ol>`}<dl class="facts"><dt>Used by</dt><dd>${used}</dd><dt>File</dt><dd><span class="mono small">${esc(wfFile(w))}</span><span class="soft small wfnote">${esc(wfStoreNote(w))}</span></dd></dl><div class="acts gap">${w.graph ? `<button class="btn btn-quiet btn-sm" data-act="toast" data-v="In cezar this opens the graph editor." data-uc="wf-edit">Edit on the canvas</button>` : `<button class="btn btn-quiet btn-sm" data-act="wf-edit" data-v="${id}" data-uc="wf-edit">${w.proj || w.personal ? 'Edit' : 'Copy into a project to edit'}</button>`}<button class="tbtn" data-act="wf-new" data-uc="wf-new">${I('plus', 's12')}New workflow</button></div>`;
}
function wfSettings(m) {
  const projs = m.projects.map((p) => p[0]);
  const groups = [...(wfMine() ? [['Yours, every project', wfVisible().filter((w) => w.personal)]] : []), ['Built into cezar', wfVisible().filter((w) => !w.proj && !w.personal)], ...projs.map((p) => [p, wfVisible().filter((w) => w.proj === p)])].filter(([, l]) => l.length);
  return `<div class="sblock" id="set-workflows"><div><h4>Workflows</h4><p class="d">How a routine or task runs: its steps, and what it may do. Each lives in its project as a file, reviewed like code; built-ins come with cezar.</p></div><div>${groups.map(([g, l]) => `<p class="wfg soft small">${esc(g)}</p>${l.map((w) => { const n = wfUsedBy(m, w.id); return `<button class="wfrow" data-act="wf-open" data-v="${w.id}" data-uc="wf-row-${w.id}"><span class="mono grow">${esc(w.id)}</span><span class="wfrow-c">${wfCaps(w)}</span><span class="soft small">${n.rts.length ? `${n.rts.length} ${n.rts.length === 1 ? 'routine' : 'routines'}` : ''}</span></button>`; }).join('')}`).join('')}<button class="tbtn" data-act="wf-new" data-uc="wf-new-settings">${I('plus', 's12')}New workflow</button>${wfBar()}</div></div>`;
}
function wfAct(a, el, m) {
  const v = el.dataset.v; const ed = S.wfEdit;
  switch (a) {
    case 'wf-open': openDrawer('wf:' + v, S.drawer.length > 0); S.wfEdit = null; S.flags.wfOpened = true; return true;
    case 'wf-new': { const p = (m.projects.find((x) => x[1] === 'write') || m.projects[0])[0]; S.wfEdit = { isNew: true, d: { id: '', proj: p, desc: '', caps: { push: 1, pr: 1 }, steps: [wfStep('agent', 'Do the work', ''), wfStep('check', 'Run the tests', 'npm test')] } }; S.wfErr = ''; openDrawer('wf:new', S.drawer.length > 0); return true; }
    case 'wf-edit': { const w = wfGet(v); const d = JSON.parse(JSON.stringify(w)); if (!w.proj) { d.proj = (m.projects.find((x) => x[1] === 'write') || m.projects[0])[0]; d.id = w.id + '-' + d.proj.split('-')[0]; S.wfEdit = { isNew: true, d }; S.drawer[S.drawer.length - 1] = 'wf:new'; } else S.wfEdit = { id: v, d }; S.wfErr = ''; return true; }
    case 'wf-cancel': S.wfEdit = null; S.wfErr = ''; if (S.drawer[S.drawer.length - 1] === 'wf:new') S.drawer.pop(); return true;
    case 'wf-cap': { const c = ed.d.caps; c[v] = c[v] ? 0 : 1; if (v === 'readonly' && c.readonly) { c.push = 0; c.pr = 0; } if ((v === 'push' || v === 'pr') && c[v]) c.readonly = 0; if (v === 'pr' && c.pr) c.push = 1; return true; }
    case 'wf-kind': { const [i, k] = v.split(':'); const s = ed.d.steps[+i]; s.k = k; if (k === 'check') delete s.skill; return true; }
    case 'wf-add': ed.d.steps.push(wfStep(v, v === 'agent' ? 'New agent step' : 'New check', v === 'agent' ? '' : 'npm test')); return true;
    case 'wf-del': ed.d.steps.splice(+v, 1); return true;
    case 'wf-up': { const i = +v; const s = ed.d.steps; [s[i - 1], s[i]] = [s[i], s[i - 1]]; return true; }
    case 'wf-save': {
      const d = ed.d; d.id = (d.id || '').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
      if (!d.id) { S.wfErr = 'Give it a name, like visual-check.'; return true; }
      if (ed.isNew && wfGet(d.id)) { S.wfErr = `${d.id} already exists. Pick another name.`; return true; }
      if (d.steps.some((s) => !s.body.trim())) { S.wfErr = 'Every step needs a prompt or a command.'; return true; }
      if (ed.isNew) { wfStore().push(d); if (!JWF.some((x) => x[0] === d.id)) JWF.push([d.id, d.desc || 'Your workflow.']); S.drawer[S.drawer.length - 1] = 'wf:' + d.id; } else Object.assign(wfGet(ed.id), d);
      if (d.proj === '__me') { d.personal = true; d.proj = ''; }
      S.wfEdit = null; S.wfErr = ''; S.flags.wfSaved = true;
      if (WHV === 'pr' && !d.personal) { const g = quickGoal(m); const tid = 'wfc' + (++W.seq); task(m, tid, { goal: g.id, t: `Commit the workflow ${d.id}`, st: 'running', at: now(), proj: d.proj || m.projects[0][0], summary: 'Committing it on a branch and opening a pull request.', log: [`git add ${wfFile(d)}`, 'git commit -m "chore: update workflow ' + d.id + '"'] }); later(3000, () => { const t = m.tasks[tid]; if (t) { t.st = 'done'; t.at = now(); t.summary = 'Opened a pull request with the workflow change.'; } }); S.flags.wfPr = true; toast(`A task commits ${d.id} on a branch and opens a pull request.`); }
      else toast(d.personal ? `Saved to your workflows: ${wfFile(d)}.` : `Saved to ${wfFile(d)}: on this machine until you commit it.`);
      return true;
    }
    case 'wf-page': go('workflows'); S.flags.wfPage = true; return true;
    default: return false;
  }
}
/* A Workflows page in the workspace (reachable-everywhere variants). */
function wfListPage(phone) {
  const m = M(); const q = (S.wfQ || '').trim().toLowerCase();
  const projs = m.projects.map((p) => p[0]);
  const vis = wfVisible().filter((w) => !q || (w.id + ' ' + w.desc).toLowerCase().includes(q));
  const groups = [...(wfMine() ? [['Yours, every project', vis.filter((w) => w.personal)]] : []), ...projs.map((p) => [p, vis.filter((w) => w.proj === p)]), ['Built into cezar', vis.filter((w) => !w.proj && !w.personal)]].filter(([, l]) => l.length);
  const row = (w) => { const n = wfUsedBy(m, w.id); return `<button class="wfrow" data-act="wf-open" data-v="${w.id}" data-uc="wf-row-${w.id}"><span class="mono grow">${esc(w.id)}${w.graph ? ' <span class="cap">graph</span>' : ''}</span><span class="wfrow-c">${wfCaps(w)}</span><span class="soft small">${n.rts.length ? `${n.rts.length} ${n.rts.length === 1 ? 'routine' : 'routines'}` : ''}</span></button>`; };
  return `<div class="scroll rtp" data-keep="wf-${m.id}"><div class="rt-in">${wfBar()}${phone ? '' : '<h2>Workflows</h2>'}<p class="soft">How a routine or task runs. Each is a file in its project’s <span class="mono">.ai/cezar/workflows/</span>, shown here as it is${wfMine() ? '; yours live in your cezar home' : ''}.</p><div class="compose wfq"><span class="soft">${I('search', 's14')}</span><input id="wf-q" placeholder="Find a workflow" value="${esc(S.wfQ || '')}" data-bind="wf-q" data-uc="wf-q" autocomplete="off"></div>${groups.map(([gname, l]) => `<p class="wfg soft small">${esc(gname)}</p>${l.map(row).join('')}`).join('')}<div class="acts rt-acts"><button class="tbtn" data-act="wf-new" data-uc="wf-new-page">${I('plus', 's12')}New workflow</button></div></div></div>`;
}
function wfInput(el) {
  const ed = S.wfEdit; if (!ed) return; const k = el.dataset.k;
  if (k === 'id' || k === 'desc') { ed.d[k] = el.value; return; }
  const [, i, f] = k.split(':'); ed.d.steps[+i][f] = el.value;
}
function wfChange(a, el) {
  const ed = S.wfEdit; if (!ed) return false;
  if (a === 'wf-proj') { ed.d.proj = el.value; return true; }
  if (a === 'wf-skill') { ed.d.steps[+el.dataset.i].skill = el.value; return true; }
  return false;
}
