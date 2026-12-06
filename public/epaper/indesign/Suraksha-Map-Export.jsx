/*  Suraksha e-paper : InDesign → crop-box map
    For InDesign 2019 (and newer).  File → Scripts → Scripts panel → double-click this script.

    What becomes one news box on a page:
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
  function lbl(it) { try { return String(it.label || "").replace(/^\s+|\s+$/g, ""); } catch (e) { return ""; } }
  function skipLabel(s) { s = s.toLowerCase(); return s === "skip" || s === "ad" || s === "ads"; }
  function pageNo(it) { try { var p = it.parentPage; return p ? p.documentOffset + 1 : 0; } catch (e) { return 0; } }
  function frac(b, pg) {   // b = [y1, x1, y2, x2] ; page bounds the same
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
    try { if (it.constructor.name === "TextFrame") list = [it]; else list = it.allPageItems; } catch (e) {}
    for (var i = 0; i < list.length; i++) {
      try { if (list[i].constructor.name === "TextFrame" && list[i].parentStory) r.push("s" + list[i].parentStory.id); } catch (e) {}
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
        var item = art.articleMembers[mi].itemRef, pn = pageNo(item);
        if (!pn || skipLabel(lbl(item))) continue;
        per[pn] = union(per[pn], item.visibleBounds); markUsed(item);
      }
      for (var p in per) addBox(+p, per[p], "art:" + art.id);
    }
  } catch (e) {}

  // 2) groups and labelled frames on each page
  var storyBoxes = [];   // {pn, box, stories[]}
  for (var i = 0; i < nPages; i++) {
    var pg = pages[i], items = pg.pageItems, pn = i + 1;
    for (var k = 0; k < items.length; k++) {
      var it = items[k];
      if (used[it.id]) continue;
      var L = lbl(it); if (skipLabel(L)) continue;
      var isGroup = it.constructor.name === "Group";
      if (!isGroup && !L) continue;
      try { if (it.itemLayer && !it.itemLayer.visible) continue; } catch (e) {}
      var box = addBox(pn, it.visibleBounds, L ? "lbl:" + L : "");
      markUsed(it);
      if (box) storyBoxes.push({ pn: pn, box: box, stories: storiesIn(it) });
    }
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
    alert("No news boxes found.\n\nGroup each news item (headline + text + photo → Ctrl+G), or put them in the Articles panel, then run the script again.");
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
  alert("Done ✓\n\n" + total + " news boxes on " + nPages + " pages, " + links + " \"continued\" links.\n\n" + summary.join("\n") +
    "\n\nSaved: " + pick.fsName + "\n\nWebsite: Admin → E-Paper → Map → 📥 Import InDesign map.");
})();
