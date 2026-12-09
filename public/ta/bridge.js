/* TA register ను site database (D1) తో కలిపే చిన్న బ్రిడ్జ్.
   TA register file లోని లెక్కలు / పనులు ఏవీ మార్చలేదు. ఆ file ఇప్పటికే "db" అనే నిల్వ వాడగలదు;
   ఇక్కడ అదే db ని site server కి కలుపుతున్నాం. Admin login లేకపోతే హోమ్ పేజీకి పంపుతుంది. */
(function () {
  'use strict';
  var cache = {};            // "coll/id" -> data
  var docSubs = {};          // "coll/id" -> [cb]
  var collSubs = {};         // coll -> [cb]
  var writeSeq = 0, inflight = 0, loaded = null;

  function goLogin() { location.href = '/?next=/ta/'; }
  function req(method, url, body) {
    var o = { method: method, credentials: 'same-origin', headers: {} };
    if (body !== undefined) { o.headers['content-type'] = 'application/json'; o.body = JSON.stringify(body); }
    return fetch(url, o).then(function (r) {
      if (r.status === 401) { goLogin(); throw { code: 'unauthenticated' }; }
      if (r.status === 403) { alert('You do not have TA Register access. Ask the Admin.'); location.href = '/unit.html'; throw { code: 'invalid_argument' }; }
      if (r.status === 413) throw { code: 'quota_exceeded' };
      if (!r.ok) throw { code: 'error' };
      return r.json();
    });
  }
  function copy(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
  function snap(id, data) { return { id: id, exists: data !== undefined, data: function () { return copy(data); } }; }
  function collSnap(coll) {
    var docs = [];
    Object.keys(cache).forEach(function (k) {
      var i = k.indexOf('/');
      if (k.slice(0, i) === coll) docs.push(snap(k.slice(i + 1), cache[k]));
    });
    return { docs: docs };
  }
  function fire(key) {
    var coll = key.slice(0, key.indexOf('/')), id = key.slice(key.indexOf('/') + 1);
    (docSubs[key] || []).slice().forEach(function (cb) { try { cb(snap(id, cache[key])); } catch (e) {} });
    (collSubs[coll] || []).slice().forEach(function (cb) { try { cb(collSnap(coll)); } catch (e) {} });
  }
  function fetchAll() {
    return req('GET', '/api/ta/all').then(function (r) {
      var o = {};
      (r.docs || []).forEach(function (d) { o[d.coll + '/' + d.id] = d.data; });
      return o;
    });
  }
  function load() {
    if (!loaded) loaded = fetchAll().then(function (o) { cache = o; });
    return loaded;
  }
  function split(path) { var i = path.indexOf('/'); return { coll: path.slice(0, i), id: path.slice(i + 1) }; }
  function write(method, path, data) {
    writeSeq++; inflight++;
    var p = split(path);
    if (method === 'PUT') cache[path] = copy(data); else delete cache[path];
    return req(method, '/api/ta/doc/' + encodeURIComponent(p.coll) + '/' + encodeURIComponent(p.id), method === 'PUT' ? data : undefined)
      .then(function () { inflight--; }, function (e) { inflight--; throw e; });
  }

  /* వేరే ఫోన్ / కంప్యూటర్‌లో మార్చినవి ఇక్కడా కనిపించేలా: ప్రతి 20 సెకన్లకు ఒకసారి చూస్తుంది. */
  function poll() {
    if (document.hidden || inflight || !loaded) return;
    var seq = writeSeq;
    fetchAll().then(function (o) {
      if (seq !== writeSeq || inflight) return;
      var keys = {};
      Object.keys(o).forEach(function (k) { keys[k] = 1; });
      Object.keys(cache).forEach(function (k) { keys[k] = 1; });
      Object.keys(keys).forEach(function (k) {
        if (JSON.stringify(o[k]) !== JSON.stringify(cache[k])) {
          if (o[k] === undefined) delete cache[k]; else cache[k] = o[k];
          fire(k);
        }
      });
    }, function () {});
  }
  setInterval(poll, 20000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });

  var db = {
    doc: function (path) {
      return {
        set: function (data) { return write('PUT', path, data); },
        delete: function () { return write('DELETE', path); },
        get: function () { return load().then(function () { return snap(split(path).id, cache[path]); }); },
        onSnapshot: function (cb, onErr) {
          (docSubs[path] = docSubs[path] || []).push(cb);
          load().then(function () { cb(snap(split(path).id, cache[path])); }, function (e) { if (onErr) onErr(e); });
          return function () { docSubs[path] = (docSubs[path] || []).filter(function (x) { return x !== cb; }); };
        }
      };
    },
    collection: function (coll) {
      var q = {
        limit: function () { return q; },
        get: function () { return load().then(function () { return collSnap(coll); }); },
        onSnapshot: function (cb, onErr) {
          (collSubs[coll] = collSubs[coll] || []).push(cb);
          load().then(function () { cb(collSnap(coll)); }, function (e) { if (onErr) onErr(e); });
          return function () { collSubs[coll] = (collSubs[coll] || []).filter(function (x) { return x !== cb; }); };
        }
      };
      return q;
    }
  };

  var downloads = {
    save: function (o) {
      var blob = o.data instanceof Blob ? o.data : new Blob([String(o.data)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = o.filename || 'download';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
      return Promise.resolve();
    }
  };

  window.claude = {
    use: function (name) {
      if (name === 'db') return load().then(function () { return db; }, function (e) {
        if (!e || e.code !== 'unauthenticated') {
          loaded = null;
          var el = document.getElementById('loading');
          if (el) el.textContent = 'Could not connect to the site. Check the internet and reload the page.';
        }
        return new Promise(function () {});   /* browser లో పాత data తో తెరవకుండా ఆపుతుంది */
      });
      if (name === 'downloads') return Promise.resolve(downloads);
      return Promise.resolve(null);
    }
  };
})();
