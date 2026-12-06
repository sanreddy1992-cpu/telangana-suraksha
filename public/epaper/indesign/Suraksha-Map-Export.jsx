/*  Suraksha e-paper : InDesign → crop-box map
    For InDesign 2019 (and newer).  File → Scripts → Scripts panel → double-click this script.

    What becomes one news box on a page:
      0) AUTOMATIC – no grouping needed: every big headline + the photos, captions and text below it
         (inside the headline's width, until the next headline) become one news box
      1) every GROUP on the page (group the headline + text + photo of one news item: select them, Ctrl+G)
      2) every story put in the ARTICLES panel (Window → Articles) – one article = one news item
      3) any frame with a Script Label (Window → Utilities → Script Label), e.g. news-12
    "Continued on page …" is linked automatically when
      - the text frames of one story are threaded from one group to a group on another page, or
      - both parts have the same Script Label (e.g. news-12 on page 1 and news-12 on page 3), or
      - both parts are in the same Article.
    Not counted: items on master pages, very small items, and anything with the Script Label  skip  or  ad.

    The script writes  <document name>-map.json  next to the .indd file.
    In the website: Admin → E-Paper → Map → 📥 Import InDesign map → choose that file → done.
    Export the PDF with ALL pages, as single pages (not spreads), without bleed / crop marks.
*/
#target indesign
(function () {
  if (app.documents.length === 0) { alert("Open the newspaper document first."); return; }
  var doc = app.activeDocument;

  // measure everything in points from the spread origin, so page and item bounds match
  var vp = doc.viewPreferences, oldOrigin = vp.rulerOrigin, oldH = vp.horizontalMeasurementUnits, oldV = vp.verticalMeasurementUnits, oldZero = doc.zeroPoint;
  vp.rulerOrigin = RulerOrigin.SPREAD_ORIGIN;
  vp.horizontalMeasurementUnits = MeasurementUnits.POINTS;
  vp.verticalMeasurementUnits = MeasurementUnits.POINTS;
  doc.zeroPoint = [0, 0];

  var pages = doc.pages, nPages = pages.length;
  var out = {};            // page number (1…) -> [ {l,t,r,b,id,key} ]
  var used = {};           // item ids already in a box
  var usedIds = {};
  var summary = [];

  function newId() {
    var c = "abcdefghijklmnopqrstuvwxyz0123456789", s;
    do { s = ""; for (var i = 0; i < 7; i++) s += c.charAt(Math.floor(Math.random() * c.length)); } while (usedIds[s]);
    usedIds[s] = 1; return s;
  }
  // page.pageItems gives plain "PageItem"s – getElements() turns them into the real TextFrame / Rectangle / Group
  function real(it) { try { var e = it.getElements(); return e && e.length ? e[0] : it; } catch (x) { return it; } }
  function lbl(it) { try { return String(it.label || "").replace(/^\s+|\s+$/g, ""); } catch (e) { return ""; } }
  function skipLabel(s) { s = s.toLowerCase(); return s === "skip" || s === "ad" || s === "ads"; }
  function pageNo(it) { try { var p = it.parentPage; return p ? p.documentOffset + 1 : 0; } catch (e) { return 0; } }
  var PAD = 2 * 2.83465;   // 2 mm white margin all around every box, so the last line is never cut
  function frac(b0, pg) {   // b = [y1, x1, y2, x2] ; page bounds the same
    var b = [b0[0] - PAD, b0[1] - PAD, b0[2] + PAD, b0[3] + PAD];
    var pb = pg.bounds, w = pb[3] - pb[1], h = pb[2] - pb[0];
    function cl(v) { return Math.max(0, Math.min(1, Math.round(v * 10000) / 10000)); }
    return { l: cl((b[1] - pb[1]) / w), t: cl((b[0] - pb[0]) / h), r: cl((b[3] - pb[1]) / w), b: cl((b[2] - pb[0]) / h) };
  }
  function union(a, b) { return a ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : b.slice(0); }
  function bigEnough(f) { return (f.r - f.l) > 0.03 && (f.b - f.t) > 0.02; }
  function addBox(pn, bounds, key) {
    var f = frac(bounds, pages[pn - 1]);
    if (!bigEnough(f)) return null;
    f.id = newId(); f.key = key || "";
    (out[pn] = out[pn] || []).push(f);
    return f;
  }
  function storiesIn(it) {   // stories of text frames inside an item (for automatic "continued")
    var r = [], list = [];
    try { if (real(it).constructor.name === "TextFrame") list = [it]; else list = it.allPageItems; } catch (e) {}
    for (var i = 0; i < list.length; i++) {
      try { var li = real(list[i]); if (li.constructor.name === "TextFrame" && li.parentStory) r.push("s" + li.parentStory.id); } catch (e) {}
    }
    return r;
  }
  function markUsed(it) {
    try { used[it.id] = 1; var a = it.allPageItems; for (var i = 0; i < a.length; i++) used[a[i].id] = 1; } catch (e) {}
  }

  // 1) Articles panel
  try {
    for (var ai = 0; ai < doc.articles.length; ai++) {
      var art = doc.articles[ai], per = {};
      for (var mi = 0; mi < art.articleMembers.length; mi++) {
        var item = real(art.articleMembers[mi].itemRef), pn = pageNo(item);
        if (!pn || skipLabel(lbl(item))) continue;
        per[pn] = union(per[pn], item.visibleBounds); markUsed(item);
      }
      for (var p in per) addBox(+p, per[p], "art:" + art.id);
    }
  } catch (e) {}

  // text frames of every page (also those inside groups), and where each threaded story starts
  function tlen(tf) { try { return tf.contents.length; } catch (e) { return 0; } }
  function skey(tf) { try { return "s" + tf.parentStory.id; } catch (e) { return ""; } }
  var firstPageOf = {}, framesOf = {};   // story → first page ; story → {page: bounds}
  for (var i1 = 0; i1 < nPages; i1++) {
    var all1 = []; try { all1 = pages[i1].allPageItems || []; } catch (e) {}
    for (var k1 = 0; k1 < all1.length; k1++) {
      var f1 = real(all1[k1]); if (f1.constructor.name !== "TextFrame") continue;
      var sk1 = skey(f1); if (!sk1) continue;
      if (!(sk1 in firstPageOf)) firstPageOf[sk1] = i1 + 1;
      framesOf[sk1] = framesOf[sk1] || {};
      framesOf[sk1][i1 + 1] = union(framesOf[sk1][i1 + 1], f1.visibleBounds);
    }
  }
  var storyBoxes = [];   // {pn, box, stories[]}

  // 2a) "continued" part of a story on a later page: only its own text frames (no repeated headline)
  for (var i3 = 0; i3 < nPages; i3++) {
    var pn3 = i3 + 1, all3 = [], cu3 = {};
    try { all3 = pages[i3].allPageItems || []; } catch (e) {}
    for (var k3 = 0; k3 < all3.length; k3++) {
      var f3 = real(all3[k3]); if (f3.constructor.name !== "TextFrame") continue;
      var sk3 = skey(f3);
      if (sk3 && firstPageOf[sk3] < pn3) { cu3[sk3] = union(cu3[sk3], f3.visibleBounds); used[f3.id] = 1; }
    }
    for (var c3 in cu3) { var cb3 = addBox(pn3, cu3[c3], "story:" + c3); if (cb3) storyBoxes.push({ pn: pn3, box: cb3, stories: [c3] }); }
  }

  // 2) groups (and labelled frames) on each page = one news box each, with the 2 mm margin
  var pageHasGroups = {};
  for (var i = 0; i < nPages; i++) {
    var pg = pages[i], items = pg.pageItems, pn = i + 1;
    for (var k = 0; k < items.length; k++) {
      var it = real(items[k]);
      if (used[it.id]) continue;
      var L = lbl(it); if (skipLabel(L)) continue;
      var isGroup = it.constructor.name === "Group";
      if (!isGroup && !L) continue;
      try { if (it.itemLayer && !it.itemLayer.visible) continue; } catch (e) {}
      if (isGroup) {
        pageHasGroups[pn] = 1;
        // a group holding only a "continued" part (already boxed above) → skip
        var inner = [], news = 0, contOnly = 0; try { inner = it.allPageItems || []; } catch (e) {}
        for (var g = 0; g < inner.length; g++) { var gi = real(inner[g]); if (gi.constructor.name !== "TextFrame" || tlen(gi) <= 40) continue; if (used[gi.id]) contOnly++; else news++; }
        if (!news && contOnly) { markUsed(it); continue; }
      }
      var box = addBox(pn, it.visibleBounds, L ? "lbl:" + L : "");
      markUsed(it);
      if (box) storyBoxes.push({ pn: pn, box: box, stories: storiesIn(it) });
    }
  }
  // 2b) AUTOMATIC: the rest (not grouped / labelled): headline + what is below it inside its width
  function firstSize(tf) {   // biggest letter size in the first line(s), with frame / text scaling
    var mx = 0;
    try {
      var c = tf.characters, n = Math.min(c.length, 40);
      for (var q = 0; q < n; q++) {
        var ch = c[q], v = ch.pointSize, vs = 100;
        try { vs = ch.verticalScale; } catch (e) {}
        if (typeof v === "number" && typeof vs === "number") v = v * vs / 100;
        if (typeof v === "number" && v > mx) mx = v;
      }
    } catch (e) {}
    var fs = 100; try { fs = tf.absoluteVerticalScale; } catch (e) {}
    if (typeof fs === "number" && fs > 0) mx = mx * fs / 100;
    return mx;
  }
  var diag = [];
  function textLen(tf) { try { return tf.contents.length; } catch (e) { return 0; } }
  function kindOf(it) { try { return real(it).constructor.name; } catch (e) { return ""; } }
  var autoCount = 0, storyFirstPage = {};
  function storyKey(tf) { try { return "s" + tf.parentStory.id; } catch (e) { return ""; } }
  for (var i0 = 0; i0 < nPages; i0++) {       // on which page does each story start?
    var its0 = pages[i0].pageItems;
    for (var k0 = 0; k0 < its0.length; k0++) {
      var t0 = real(its0[k0]);
      if (kindOf(t0) !== "TextFrame") continue;
      var sk0 = storyKey(t0); if (sk0 && !(sk0 in storyFirstPage)) storyFirstPage[sk0] = i0 + 1;
    }
  }
  for (var i2 = 0; i2 < nPages; i2++) {
    if (pageHasGroups[i2 + 1]) continue;     // you grouped this page yourself – use only your groups
    var pg2 = pages[i2], pn2 = i2 + 1, pb2 = pg2.bounds, PW = pb2[3] - pb2[1], PH = pb2[2] - pb2[0];
    var free = [], sizes = [];
    for (var k2 = 0; k2 < pg2.pageItems.length; k2++) {
      var it2 = real(pg2.pageItems[k2]), kn = kindOf(it2);
      if (used[it2.id] || skipLabel(lbl(it2))) continue;
      if (kn !== "TextFrame" && kn !== "Rectangle" && kn !== "Oval" && kn !== "Polygon") continue;
      try { if (it2.itemLayer && !it2.itemLayer.visible) continue; } catch (e) {}
      var vb = it2.visibleBounds;
      if ((vb[3] - vb[1]) < PW * 0.02 || (vb[2] - vb[0]) < PH * 0.008) continue;     // lines, dots
      var rec = { it: it2, b: vb, text: kn === "TextFrame", size: 0, len: 0 };
      if (rec.text) { rec.size = firstSize(it2); rec.len = textLen(it2); if (rec.len > 40 && rec.size) sizes.push(rec.size); }
      free.push(rec);
    }
    if (!free.length) continue;
    sizes.sort(function (a, b) { return a - b; });
    var body = sizes.length ? sizes[Math.floor(sizes.length / 2)] : 9;
    if (i2 < 2) {   // for the "nothing found" message
      var nT = 0, nR = 0, big = [];
      for (var dq = 0; dq < free.length; dq++) { if (free[dq].text) { nT++; big.push(free[dq]); } else nR++; }
      big.sort(function (a, b) { return b.size - a.size; });
      var tops = []; for (var dt = 0; dt < Math.min(5, big.length); dt++) tops.push(Math.round(big[dt].size * 10) / 10 + "pt/" + big[dt].len + "ch/" + Math.round((big[dt].b[3] - big[dt].b[1]) / PW * 100) + "%w");
      diag.push("Page " + pn2 + ": all items " + pg2.pageItems.length + ", text frames " + nT + ", pictures " + nR + ", body " + Math.round(body * 10) / 10 + "pt; biggest: " + tops.join(", "));
    }
    var heads = [];
    for (var h = 0; h < free.length; h++) {
      var r0 = free[h];
      if (r0.text && r0.size >= Math.max(12, body * 1.45) && r0.len > 3 && r0.len < 260 && (r0.b[3] - r0.b[1]) >= PW * 0.12) { r0.head = true; r0.members = [r0]; heads.push(r0); }
    }
    var tol = PW * 0.02, contParts = {};
    for (var m2 = 0; m2 < free.length; m2++) {
      var r1 = free[m2]; if (r1.head) continue;
      if (r1.text) {    // rest of a story that started on an earlier page = its own box ("continued from page …")
        var skc = storyKey(r1.it);
        if (skc && storyFirstPage[skc] && storyFirstPage[skc] < pn2) { (contParts[skc] = contParts[skc] || []).push(r1); continue; }
      }
      var cx = (r1.b[1] + r1.b[3]) / 2, best = null;
      for (var hh = 0; hh < heads.length; hh++) {
        var H2 = heads[hh];
        if (cx < H2.b[1] - tol || cx > H2.b[3] + tol) continue;          // not under this headline's width
        if (r1.b[0] < H2.b[0] - PH * 0.01) continue;                     // above the headline
        if (!best || H2.b[0] > best.b[0]) best = H2;                     // nearest headline above
      }
      if (best) best.members.push(r1);
    }
    for (var ck in contParts) {
      var cu = null; for (var ci = 0; ci < contParts[ck].length; ci++) { cu = union(cu, contParts[ck][ci].b); markUsed(contParts[ck][ci].it); }
      var cbx = addBox(pn2, cu, "");
      if (cbx) { storyBoxes.push({ pn: pn2, box: cbx, stories: [ck] }); autoCount++; }
    }
    for (var hz = 0; hz < heads.length; hz++) {
      var H3 = heads[hz], ub = null, st2 = [], hasBody = false;
      for (var hb = 0; hb < H3.members.length; hb++) if (H3.members[hb] !== H3 && H3.members[hb].text && H3.members[hb].len > 40) hasBody = true;
      if (!hasBody) continue;      // page header, date strip … (no news text under it)
      for (var mm = 0; mm < H3.members.length; mm++) {
        ub = union(ub, H3.members[mm].b); markUsed(H3.members[mm].it);
        st2 = st2.concat(storiesIn(H3.members[mm].it));
      }
      var bx2 = addBox(pn2, ub, "");
      if (bx2) { storyBoxes.push({ pn: pn2, box: bx2, stories: st2 }); autoCount++; }
    }
  }

  // first part of a threaded story that is in no box yet → its own text frames
  for (var fs1 in firstPageOf) {
    var fr = framesOf[fs1], np = 0; for (var pq in fr) np++;
    if (np < 2) continue;
    var fp = firstPageOf[fs1], has = false;
    for (var sb0 = 0; sb0 < storyBoxes.length; sb0++) if (storyBoxes[sb0].pn === fp) { var stl = storyBoxes[sb0].stories; for (var y0 = 0; y0 < stl.length; y0++) if (stl[y0] === fs1) has = true; }
    if (has) continue;
    var fb = addBox(fp, fr[fp], "story:" + fs1);
    if (fb) storyBoxes.push({ pn: fp, box: fb, stories: [fs1] });
  }

  // threaded stories that run from a box on one page to a box on another page
  var byStory = {};
  for (var s = 0; s < storyBoxes.length; s++) {
    var sb = storyBoxes[s];
    for (var q = 0; q < sb.stories.length; q++) (byStory[sb.stories[q]] = byStory[sb.stories[q]] || []).push(sb);
  }
  for (var st in byStory) {
    var list = byStory[st], pagesSeen = {};
    for (var z = 0; z < list.length; z++) pagesSeen[list[z].pn] = 1;
    var cnt = 0; for (var x in pagesSeen) cnt++;
    if (cnt < 2) continue;
    for (var z2 = 0; z2 < list.length; z2++) if (!list[z2].box.key) list[z2].box.key = "story:" + st;
  }

  // 3) link parts with the same key, page by page:  part on page 1 → part on page 3 …
  var byKey = {};
  for (var pnum in out) for (var b = 0; b < out[pnum].length; b++) {
    var bx = out[pnum][b];
    if (bx.key) (byKey[bx.key] = byKey[bx.key] || []).push({ p: +pnum, box: bx });
  }
  var links = 0;
  for (var key in byKey) {
    var parts = byKey[key].sort(function (a, b) { return a.p - b.p; });
    for (var j = 0; j + 1 < parts.length; j++) {
      if (parts[j].p === parts[j + 1].p) continue;
      if (!parts[j].box.cont) { parts[j].box.cont = { p: parts[j + 1].p, id: parts[j + 1].box.id }; links++; }
    }
  }

  // restore the user's rulers
  vp.rulerOrigin = oldOrigin; vp.horizontalMeasurementUnits = oldH; vp.verticalMeasurementUnits = oldV; doc.zeroPoint = oldZero;

  // write JSON (ExtendScript has no JSON object)
  var total = 0, js = '{"kind":"suraksha-map","version":1,"source":' + q2(doc.name) + ',"pageCount":' + nPages + ',"pages":{';
  var firstP = true;
  for (var pi = 1; pi <= nPages; pi++) {
    var arr = out[pi] || [];
    summary.push("Page " + pi + ": " + arr.length);
    if (!arr.length) continue;
    js += (firstP ? "" : ",") + '"' + pi + '":['; firstP = false;
    for (var a2 = 0; a2 < arr.length; a2++) {
      var o = arr[a2]; total++;
      js += (a2 ? "," : "") + '{"l":' + o.l + ',"t":' + o.t + ',"r":' + o.r + ',"b":' + o.b + ',"id":"' + o.id + '"' +
        (o.cont ? ',"cont":{"p":' + o.cont.p + ',"id":"' + o.cont.id + '"}' : "") + "}";
    }
    js += "]";
  }
  js += "}}";
  function q2(s) { return '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"'; }

  if (!total) {
    var kinds = {}; try { var a0 = pages[0].pageItems; for (var z0 = 0; z0 < a0.length; z0++) { var kk = kindOf(a0[z0]); kinds[kk] = (kinds[kk] || 0) + 1; } } catch (e) {}
    var ks = []; for (var kx in kinds) ks.push(kx + " " + kinds[kx]);
    alert("No news boxes found.\n\nPlease send a screenshot of this message to Claude.\n\n" + diag.join("\n") + "\nPage 1 item types: " + ks.join(", ") + "\nPages: " + nPages);
    return;
  }
  var base = doc.name.replace(/\.indd$/i, ""), folder;
  try { folder = doc.filePath; } catch (e) { folder = Folder.desktop; }
  var f = new File(folder + "/" + base + "-map.json");
  var pick = f.saveDlg("Save the e-paper map", "JSON:*.json");
  if (!pick) return;
  pick.encoding = "UTF-8"; pick.lineFeed = "Unix";
  if (!pick.open("w")) { alert("Could not write the file."); return; }
  pick.write(js); pick.close();
  alert("Done ✓\n\n" + total + " news boxes on " + nPages + " pages (" + autoCount + " found automatically), " + links + " \"continued\" links.\n\n" + summary.join("\n") +
    "\n\nSaved: " + pick.fsName + "\n\nWebsite: Admin → E-Paper → Map → 📥 Import InDesign map.");
})();
