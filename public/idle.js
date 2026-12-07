/* Auto logout: a logged-in user with no activity (mouse, keys, touch, scroll) for 1 minute is logged out.
   Activity in any open tab of the site keeps all tabs alive. A warning with "Stay logged in" shows 15 s before. */
(function () {
  if (window.SurakshaIdle) return; window.SurakshaIdle = true;
  var LIMIT = 60 * 1000, WARN = 15 * 1000, KEY = 'suraksha-last-active', OUT = 'suraksha-idle-out';
  var on = false, box = null, tick = null, busy = false;
  function now() { return Date.now(); }
  function last() { var v = 0; try { v = +localStorage.getItem(KEY) || 0; } catch (e) {} return v; }
  function mark() { try { localStorage.setItem(KEY, String(now())); } catch (e) {} if (box) box.hidden = true; }
  function logout() {
    if (busy) return; busy = true;
    try { localStorage.setItem(OUT, String(now())); localStorage.removeItem(KEY); } catch (e) {}
    var pre = window.SurakshaIdleSave ? Promise.resolve().then(window.SurakshaIdleSave).catch(function () {}) : Promise.resolve();
    pre.then(function () {
      window.onbeforeunload = null;
      return fetch('/api/logout', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(function () {});
    }).then(function () { location.replace('/?timeout=1'); });
  }
  function showWarn(sec) {
    if (!box) {
      box = document.createElement('div');
      box.setAttribute('style', 'position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:99999;background:#1b2a4e;color:#fff;border-radius:14px;padding:12px 16px;box-shadow:0 10px 30px rgba(0,0,0,.35);font:600 15px system-ui,sans-serif;display:flex;gap:12px;align-items:center;max-width:94vw');
      box.innerHTML = '<span id="idleTxt"></span><button type="button" style="background:#22a559;color:#fff;border:0;border-radius:10px;padding:8px 14px;font:700 14px system-ui,sans-serif;cursor:pointer">Stay logged in</button>';
      box.querySelector('button').onclick = mark;
      document.body.appendChild(box);
    }
    box.hidden = false;
    box.querySelector('#idleTxt').textContent = '⏱ No activity. Logging out in ' + sec + ' s';
  }
  function check() {
    var idle = now() - last();
    if (idle >= LIMIT) { logout(); return; }
    if (idle >= LIMIT - WARN) showWarn(Math.ceil((LIMIT - idle) / 1000));
    else if (box) box.hidden = true;
  }
  function start() {
    if (on) return; on = true;
    // came back after a long gap (browser was closed / phone locked) → log out at once
    if (last() && now() - last() >= LIMIT) { logout(); return; }
    mark();
    var t = 0;
    ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'wheel', 'input'].forEach(function (ev) {
      window.addEventListener(ev, function () { if (now() - t > 2000) { t = now(); mark(); } }, { passive: true, capture: true });
    });
    window.addEventListener('storage', function (e) { if (e.key === OUT && !busy) { busy = true; location.replace('/?timeout=1'); } });
    tick = setInterval(check, 1000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) check(); });
  }
  fetch('/api/me', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
    var u = d && d.user;
    if (u && (u.role || u.username)) start();
    else { try { localStorage.removeItem(KEY); } catch (e) {} }   // not logged in: a new login starts fresh
  }).catch(function () {});
  // home page: say why
  if (/[?&]timeout=1/.test(location.search)) {
    try { history.replaceState(null, '', location.pathname); } catch (e) {}
    window.addEventListener('load', function () {
      var n = document.createElement('div');
      n.setAttribute('style', 'position:fixed;left:50%;top:18px;transform:translateX(-50%);z-index:99999;background:#b3261e;color:#fff;border-radius:12px;padding:10px 16px;font:600 14px system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.3)');
      n.textContent = 'Logged out: no activity for 1 minute.';
      document.body.appendChild(n); setTimeout(function () { n.remove(); }, 6000);
    });
  }
})();
