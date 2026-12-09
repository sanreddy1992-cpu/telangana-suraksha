/* Menu shown the same on every dashboard page.
   Admin: E-Paper, Monthly Magazine, Statement, TA Register, Addresses, Book App, Units, Settings.
   A unit: only what the Admin ticked for it (plus its own Dashboard). */
(function () {
  var ITEMS = [
    ['epaper', '📰 E-Paper', '/admin.html#epaper', 'epaper'],
    ['monthly', '📘 Monthly Magazine', '/admin.html#monthly', 'monthly'],
    ['statement', '🗒 Statement', '/rollcall/', 'statement'],
    ['ta', '📋 TA Register', '/ta/', 'ta'],
    ['subs', '🏠 Addresses', '/admin.html#subs', 'subs'],
    ['book', '📚 Book App', '/book/', 'book'],
    ['users', '👥 Units', '/admin.html#users', ''],
    ['settings', '⚙ Settings', '/admin.html#settings', '']
  ];
  var css = '.anav{display:flex;gap:6px;background:#f4f5f8;border:1px solid rgba(0,0,0,.08);border-radius:999px;padding:4px;width:max-content;max-width:100%;overflow-x:auto;margin:0 auto 14px;box-sizing:border-box;scrollbar-width:thin}' +
    '.anav a{display:inline-flex;align-items:center;height:38px;padding:0 16px;border-radius:999px;font-weight:700;font-size:15px;white-space:nowrap;text-decoration:none;color:#1c1d22;transition:transform .12s ease,box-shadow .12s ease,background .15s,color .15s}' +
    '.anav a:hover{transform:translateY(-2px);box-shadow:0 6px 14px rgba(15,30,70,.18);background:#fff}' +
    '.anav a.on{background:var(--navy,var(--acc,var(--accent,#2f3a8f)));color:#fff}' +
    'html[data-theme="dark"] .anav,html[data-theme="night"] .anav,html[data-theme="galaxy"] .anav{background:#141b25;border-color:#2a3443}' +
    'html[data-theme="dark"] .anav a,html[data-theme="night"] .anav a,html[data-theme="galaxy"] .anav a{color:#e6ebf3}' +
    'html[data-theme="dark"] .anav a:hover,html[data-theme="night"] .anav a:hover,html[data-theme="galaxy"] .anav a:hover{background:#202a38}' +
    '@media print{.anav{display:none!important}}';
  // user: the /api/me user. Without it (old callers) the full Admin menu is drawn.
  function itemsFor(user) {
    if (!user || user.role === 'admin') return ITEMS.map(function (it) { return it.slice(0, 3); });
    var p = user.perms || [];
    var out = [['home', '🏠 Dashboard', '/unit.html']];
    ITEMS.forEach(function (it) {
      if (!it[3] || p.indexOf(it[3]) < 0) return;
      out.push([it[0], it[1], it[0] === 'subs' ? '/district.html' : it[2]]);
    });
    return out;
  }
  function build(el, cur, user) {
    if (!document.getElementById('anavCss')) { var s = document.createElement('style'); s.id = 'anavCss'; s.textContent = css; document.head.appendChild(s); }
    el.innerHTML = '<nav class="anav" aria-label="Menu">' + itemsFor(user).map(function (it) {
      return '<a href="' + it[2] + '" data-k="' + it[0] + '"' + (it[0] === cur ? ' class="on" aria-current="page"' : '') + '>' + it[1] + '</a>';
    }).join('') + '</nav>';
    el.hidden = false;
  }
  // where "Dashboard" goes for this login
  function dashFor(user) { return user && user.role === 'admin' ? '/admin.html' : '/unit.html'; }
  window.SurakshaAdminNav = { build: build, items: ITEMS, dashFor: dashFor };
  var el = document.getElementById('adminNav');
  if (!el || el.dataset.manual) return;
  fetch('/api/me', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
    if (!d || !d.user) return;
    build(el, el.dataset.current || '', d.user);
    document.querySelectorAll('[data-dash]').forEach(function (a) { a.href = dashFor(d.user); });
  }).catch(function () {});
})();
