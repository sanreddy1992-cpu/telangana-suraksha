/* Roll Call on the site: data in the site database (Admin only), and its leave / duty
   entries written into the TA register's "Duty & leave entries" automatically. */
(function () {
  'use strict';
  var docs = {};            // "coll/id" -> data, as on the server
  var writeT = null, chain = Promise.resolve();

  function goLogin() { location.href = '/?next=/rollcall/'; }
  function req(method, url, body) {
    var o = { method: method, credentials: 'same-origin', headers: {} };
    if (body !== undefined) { o.headers['content-type'] = 'application/json'; o.body = JSON.stringify(body); }
    return fetch(url, o).then(function (r) {
      if (r.status === 401) { goLogin(); throw new Error('login'); }
      if (r.status === 403) { alert('You do not have Statement access. Ask the Admin.'); location.href = '/unit.html'; throw new Error('access'); }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }
  var taMem = [];
  function fetchAll() {
    return req('GET', '/api/rc').then(function (r) {
      var o = {};
      if (r.state) o['rollcall/state'] = r.state;
      Object.keys(r.ta || {}).forEach(function (id) { o['entries/' + id] = r.ta[id]; });
      taMem = r.members || []; docs = o; return o;
    });
  }
  function put(coll, id, data) {
    docs[coll + '/' + id] = data;
    return coll === 'rollcall' ? req('PUT', '/api/rc/state', data) : req('PUT', '/api/rc/ta/' + id, data);
  }
  function del(coll, id) { delete docs[coll + '/' + id]; return req('DELETE', '/api/rc/ta/' + id); }

  /* ---- roll call entries -> TA entries ---- */
  function pad(n) { return String(n).padStart(2, '0'); }
  function iso(dayN) { var d = new Date(dayN * 864e5); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
  function dayNum(s) { var p = s.split('-'); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 864e5); }
  function openEnd() { var t = new Date(); return iso(Math.round(Date.UTC(t.getFullYear(), t.getMonth() + 2, 0) / 864e5)); }   // end of next month, moves on by itself
  function taWanted(S, typeOf) {
    var want = {};
    (S.entries || []).forEach(function (e) {
      var t = typeOf(e.type), map = t.out ? (e.scope === 'OS' ? 'OS' : 'OD') : (t.ta || (t.code === 'ATT' ? 'AT' : 'bn')), base = 'rc_' + e.id;
      if (!e.gnos || !e.gnos.length) return;
      if (map !== 'bn') {
        var out = map === 'OD' || map === 'OS';
        want[base] = { type: out || map === 'AT' ? map : (t.kind === 'osl' ? 'OSL' : t.code), from: e.from, to: e.to || openEnd(),
          place: out ? (e.halt || e.remark || t.label) : (map === 'AT' ? (e.remark || '') : ''), nature: out ? (e.nature || t.label) : '', gnos: e.gnos.slice(), createdAt: e.createdAt || 0, source: 'rollcall' };
      }
      // days in OSL (did not report after the leave) = no TA
      if (!e.to) return;
      var start = dayNum(e.to) + 1;
      e.gnos.forEach(function (k) {
        var rep = (e.reported || {})[k], no = Object.keys((e.noReport || {})[k] || {}).map(Number), end = null;
        if (!no.length) return;
        if (rep != null) end = rep % 2 ? Math.floor(rep / 2) : Math.floor(rep / 2) - 1;     // reported in the evening: that day still absent
        else end = Math.floor(Math.max.apply(null, no) / 2);
        if (end >= start) want[base + '_o' + k] = { type: 'OSL', from: iso(start), to: iso(end), place: '', nature: '', gnos: [k], createdAt: (e.createdAt || 0) + 1, source: 'rollcall' };
      });
    });
    return want;
  }
  function syncTa(S, typeOf) {
    var want = taWanted(S, typeOf), jobs = [];
    Object.keys(want).forEach(function (id) {
      var cur = docs['entries/' + id];
      if (!cur || JSON.stringify(cur) !== JSON.stringify(want[id])) jobs.push(function () { return put('entries', id, want[id]); });
    });
    Object.keys(docs).forEach(function (k) {
      if (k.indexOf('entries/rc_') !== 0) return;
      var id = k.slice(8); if (!want[id]) jobs.push(function () { return del('entries', id); });
    });
    return jobs.reduce(function (p, j) { return p.then(j); }, Promise.resolve());
  }

  var api = {
    data: null,
    taMembers: function () { return taMem; },
    me: null,
    unlock: function (pw) {
      return fetch('/api/rc/unlock', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw }) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status)); if (api.me) api.me.settingsUnlocked = true; return true; }); });
    },
    lock: function () { return req('POST', '/api/rc/lock', {}).then(function () { if (api.me) api.me.settingsUnlocked = false; }); },
    refreshTa: function () { return fetchAll().then(function () { return api.taMembers(); }); },
    save: function (S, typeOf, now) {
      var snap = JSON.parse(JSON.stringify(S));
      clearTimeout(writeT);
      writeT = setTimeout(function () {
        chain = chain.then(function () { return put('rollcall', 'state', snap); })
          .then(function () { return syncTa(snap, typeOf); })
          .catch(function (e) { if (e && e.message !== 'login') console.error(e); var b = document.getElementById('topStat'); if (b) b.textContent = '⚠ Not saved — check the internet'; });
      }, now ? 0 : 900);
    }
  };
  api.ready = Promise.all([fetchAll(), req('GET', '/api/me')]).then(function (r) {
    api.data = docs['rollcall/state'] || null; api.me = r[1].user;
    // header buttons: Home, Admin (admin only), Logout
    var nav = document.getElementById('topNav');
    if (nav && api.me){
      nav.hidden = false;
      document.getElementById('topWho').textContent = api.me.role === 'admin' ? 'Admin · ' + api.me.username : api.me.username;
      document.getElementById('rcAdmin').href = api.me.role === 'admin' ? '/admin.html' : '/unit.html';
      document.getElementById('rcLogout').onclick = function () { fetch('/api/logout', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }).finally(function () { location.href = '/'; }); };
    }
  });
  window.RC_SITE = api;
})();
