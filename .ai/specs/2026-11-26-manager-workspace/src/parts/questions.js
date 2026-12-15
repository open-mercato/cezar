/* Open questions panel (3 Dec): the defaults being built, with the user's answers kept in this browser. */
(function () {
  var Q = window.__QUESTIONS || [], KEY = 'cezar-proto-answers';
  var box = document.getElementById('questions'), open = document.getElementById('q-open');
  if (!box) return;
  var A = {};
  try { A = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { A = {}; }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(A)); } catch (e) { /* sandboxed */ } }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function label(id) {
    var l = ((window.__proto && window.__proto.UCL) || window.__DEVBAR_UC || []).find(function (u) { return u[0] === id; });
    return l ? l[2] : id;
  }
  var isOpen = function (q) { return q.status !== 'decided'; };
  var answered = function (q) { return A[q.id] && (A[q.id].pick || A[q.id].note); };
  function counts() {
    var n = Q.filter(isOpen).length, a = Q.filter(function (q) { return isOpen(q) && answered(q); }).length;
    var s = document.getElementById('q-sum'); if (s) s.textContent = n + ' open · ' + a + ' answered';
    ['q-n', 'db-qn'].forEach(function (id) { var e = document.getElementById(id); if (e) e.textContent = String(n); });
  }
  var isDesign = function (q) { return q.type === 'design'; };
  function draw() {
    counts();
    var open = Q.filter(isOpen), done = Q.filter(function (q) { return !isOpen(q); });
    var qhtml = open.map(function (q) {
      var a = A[q.id] || {};
      var opts = q.options.map(function (o) { return '<button type="button" role="radio" aria-checked="' + (a.pick === o) + '" data-pick="' + esc(o) + '">' + esc(o) + (o === q['default'] ? ' <span class="soft">(recommended)</span>' : '') + '</button>'; }).join('');
      var links = (q.scenarios || (q.scenario ? [q.scenario] : [])).map(function (sc) { return '<a href="#uc=' + esc(sc) + '" data-qgo="1">' + esc(label(sc)) + '</a>'; }).join(' · ');
      return '<section class="qq design" data-q="' + esc(q.id) + '"><h3>' + esc(q.q) + '</h3>' + (q.ctx ? '<p class="qc">' + esc(q.ctx) + '</p>' : '') + (links ? '<p class="qm"><span class="qlinks">See it: ' + links + '</span></p>' : '') +
        '<div class="qo" role="radiogroup" aria-label="Your answer">' + opts + '</div><textarea rows="2" placeholder="A note (optional)…" data-note="1" aria-label="A note">' + esc(a.note || '') + '</textarea></section>';
    }).join('');
    var dhtml = done.map(function (q) { return '<li><b>' + esc(q.q) + '</b> ' + esc(q.decision || q['default']) + (q.answered ? ' <span class="soft">· ' + esc(q.answered) + '</span>' : '') + '</li>'; }).join('');
    document.getElementById('q-list').innerHTML = (open.length ? qhtml : '<p class="soft">Nothing to answer right now.</p>') +
      '<details class="qdec" data-uc="q-decided"' + (S_dec ? ' open' : '') + '><summary>Decided · ' + done.length + '</summary><p class="soft small">Chosen from your answers and the recommendations; nothing to answer. Disagree with one? Leave a Design comment.</p><ul>' + dhtml + '</ul></details>';
  }
  var S_dec = false;
  /* One line per answered question, for the Design comments export (3 Dec). */
  function decisions() {
    return Q.filter(function (q) { return isOpen(q) && answered(q); }).map(function (q) { var a = A[q.id]; return q.q + ': ' + (a.pick || 'no choice') + (a.note ? ' (' + a.note.replace(/\n+/g, ' ') + ')' : ''); });
  }
  window.__questionsDecisions = decisions;
  function text() {
    var d = decisions();
    return d.length ? ['## Decisions', ''].concat(d.map(function (l) { return '- ' + l; })).join('\n') : 'No answers yet.';
  }
  function set(v) { box.hidden = !v; if (open) open.setAttribute('aria-expanded', String(v)); if (v) { draw(); box.scrollTop = 0; } }
  window.__questions = function (v) { set(v == null ? box.hidden : v); };
  window.__questionsText = text;
  if (open) open.addEventListener('click', function () { set(box.hidden); });
  document.getElementById('q-close').addEventListener('click', function () { set(false); });
  box.addEventListener('toggle', function (e) { if (e.target.classList && e.target.classList.contains('qdec')) S_dec = e.target.open; }, true);
  box.addEventListener('click', function (e) {
    var p = e.target.closest('[data-pick]');
    if (p) {
      var id = p.closest('[data-q]').dataset.q; A[id] = A[id] || {};
      A[id].pick = A[id].pick === p.dataset.pick ? '' : p.dataset.pick; A[id].at = new Date().toISOString();
      save(); draw(); return;
    }
    if (e.target.closest('[data-qgo]')) set(false);
  });
  box.addEventListener('input', function (e) {
    if (!e.target.dataset.note) return;
    var id = e.target.closest('[data-q]').dataset.q; A[id] = A[id] || {};
    A[id].note = e.target.value; A[id].at = new Date().toISOString(); save(); counts();
  });
  document.getElementById('q-copy').addEventListener('click', function () {
    var t = text(), out = document.getElementById('q-out'); out.value = t;
    function show() { out.hidden = false; out.focus(); out.select(); }
    var btn = document.getElementById('q-copy');
    try {
      if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(t).then(function () { btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = 'Copy answers as text'; }, 1600); show(); }, show);
      else show();
    } catch (err) { show(); }
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !box.hidden) { set(false); e.stopPropagation(); } }, true);
  counts();
  if (/(^|[#&])questions\b/.test(location.hash)) setTimeout(function () { set(true); }, 50);
})();
