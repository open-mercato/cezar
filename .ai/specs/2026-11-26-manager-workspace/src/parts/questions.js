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
    var n = Q.filter(isOpen).length, a = Q.filter(answered).length;
    var s = document.getElementById('q-sum'); if (s) s.textContent = n + ' open · ' + a + ' answered';
    ['q-n', 'db-qn'].forEach(function (id) { var e = document.getElementById(id); if (e) e.textContent = String(n); });
  }
  function draw() {
    counts();
    document.getElementById('q-list').innerHTML = Q.map(function (q) {
      var a = A[q.id] || {};
      var opts = q.options.map(function (o) {
        return '<button type="button" role="radio" aria-checked="' + (a.pick === o) + '" data-pick="' + esc(o) + '">' + esc(o) + (o === q['default'] ? ' <span class="soft">(default)</span>' : '') + '</button>';
      }).join('');
      return '<section class="qq ' + (isOpen(q) ? '' : 'decided') + '" data-q="' + esc(q.id) + '">' +
        '<h3>' + esc(q.q) + '</h3>' +
        '<p class="qm"><span class="qb">Building: ' + esc(q['default']) + '</span>' + (isOpen(q) ? '' : '<span class="qd">Decided by default</span>') +
        (q.scenario ? '<a href="#uc=' + esc(q.scenario) + '" data-qgo="1">See it: ' + esc(label(q.scenario)) + '</a>' : '') +
        '<span class="soft">' + esc(q.from || '') + '</span></p>' +
        (q.ctx ? '<p class="qc">' + esc(q.ctx) + '</p>' : '') +
        '<div class="qo" role="radiogroup" aria-label="Your answer">' + opts + '</div>' +
        '<textarea rows="2" placeholder="Or write your own answer…" data-note="1" aria-label="Your own answer">' + esc(a.note || '') + '</textarea></section>';
    }).join('');
  }
  function text() {
    var lines = ['Answers to open questions: manager workspace prototype', ''];
    Q.forEach(function (q) {
      var a = A[q.id]; if (!a || (!a.pick && !a.note)) return;
      lines.push('## ' + q.id + ' · ' + q.q, 'Building: ' + q['default']);
      if (a.pick) lines.push('Answer: ' + a.pick);
      if (a.note) lines.push('Note: ' + a.note);
      lines.push('');
    });
    return lines.length > 2 ? lines.join('\n') : 'No answers yet.';
  }
  function set(v) { box.hidden = !v; if (open) open.setAttribute('aria-expanded', String(v)); if (v) { draw(); box.scrollTop = 0; } }
  window.__questions = function (v) { set(v == null ? box.hidden : v); };
  window.__questionsText = text;
  if (open) open.addEventListener('click', function () { set(box.hidden); });
  document.getElementById('q-close').addEventListener('click', function () { set(false); });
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
})();
