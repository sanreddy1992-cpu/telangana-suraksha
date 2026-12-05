/* Suraksha PDF shrinker (runs in the admin's browser before upload).
   Only photos (JPEG images) are made smaller - to MAX_PPI at the size they are printed on the page.
   Text, fonts and lines are not touched, so the letters stay just as sharp. */
(function () {
  "use strict";
  var MAX_PPI = 150, QUALITY = 0.82;

  function loadLib() {
    if (window.PDFLib) return Promise.resolve(window.PDFLib);
    return new Promise(function (res, rej) {
      var s = document.createElement("script"); s.src = "/epaper/lib/pdf-lib.min.js";
      s.onload = function () { res(window.PDFLib); }; s.onerror = function () { rej(new Error("pdf-lib did not load")); };
      document.head.appendChild(s);
    });
  }

  // ---- tiny content-stream reader: only q / Q / cm / Do matter ----
  function isWs(c) { return c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0; }
  function isDelim(c) { return c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37; }
  function walk(bytes, onOp) {
    var i = 0, n = bytes.length, stack = [];
    while (i < n) {
      var c = bytes[i];
      if (isWs(c)) { i++; continue; }
      if (c === 37) { while (i < n && bytes[i] !== 10 && bytes[i] !== 13) i++; continue; }          // % comment
      if (c === 40) {                                                                                  // ( string )
        var depth = 1; i++;
        while (i < n && depth) { var d = bytes[i]; if (d === 92) i += 2; else { if (d === 40) depth++; else if (d === 41) depth--; i++; } }
        stack.push(null); continue;
      }
      if (c === 60 && bytes[i + 1] === 60) { i += 2; stack.push(null); continue; }                    // <<
      if (c === 62 && bytes[i + 1] === 62) { i += 2; continue; }                                       // >>
      if (c === 60) { while (i < n && bytes[i] !== 62) i++; i++; stack.push(null); continue; }         // <hex>
      if (c === 91 || c === 93 || c === 123 || c === 125) { i++; continue; }
      if (c === 47) {                                                                                  // /Name
        var s = i + 1; i++;
        while (i < n && !isWs(bytes[i]) && !isDelim(bytes[i])) i++;
        stack.push({ name: String.fromCharCode.apply(null, bytes.subarray(s, i)) }); continue;
      }
      var st = i;
      while (i < n && !isWs(bytes[i]) && !isDelim(bytes[i])) i++;
      if (i === st) { i++; continue; }
      var tok = String.fromCharCode.apply(null, bytes.subarray(st, i));
      var num = Number(tok);
      if (tok !== "" && !isNaN(num) && /^[+\-.\d]/.test(tok)) { stack.push(num); continue; }
      if (tok === "BI") {                                                                              // inline image: skip to EI
        while (i < n - 2) { if (isWs(bytes[i]) && bytes[i + 1] === 69 && bytes[i + 2] === 73 && (i + 3 >= n || isWs(bytes[i + 3]))) { i += 3; break; } i++; }
        stack = []; continue;
      }
      onOp(tok, stack); stack = [];
    }
  }
  function mul(m, a) { return [m[0]*a[0]+m[1]*a[2], m[0]*a[1]+m[1]*a[3], m[2]*a[0]+m[3]*a[2], m[2]*a[1]+m[3]*a[3], m[4]*a[0]+m[5]*a[2]+a[4], m[4]*a[1]+m[5]*a[3]+a[5]]; }

  async function shrink(file, onProgress) {
    var L = await loadLib();
    var PDFName = L.PDFName, PDFDict = L.PDFDict, PDFArray = L.PDFArray, PDFRef = L.PDFRef, PDFRawStream = L.PDFRawStream, PDFNumber = L.PDFNumber;
    var orig = new Uint8Array(await file.arrayBuffer());
    var doc = await L.PDFDocument.load(orig, { updateMetadata: false, ignoreEncryption: false });
    var ctx = doc.context, disp = new Map();   // ref tag -> {ref, w, h} biggest printed size in points

    function streamBytes(obj) {
      if (obj instanceof PDFRawStream) return L.decodePDFRawStream(obj).decode();
      if (obj && obj.getContents) return obj.getContents();
      return new Uint8Array(0);
    }
    function scan(bytes, resources, ctm0, depth) {
      var xo = resources && resources.lookupMaybe(PDFName.of("XObject"), PDFDict);
      var ctm = ctm0.slice(), saved = [];
      walk(bytes, function (op, a) {
        if (op === "q") saved.push(ctm.slice());
        else if (op === "Q") ctm = saved.pop() || ctm0.slice();
        else if (op === "cm" && a.length >= 6) ctm = mul(a.slice(-6), ctm);
        else if (op === "Do" && xo && a.length && a[a.length - 1] && a[a.length - 1].name) {
          var ref = xo.get(PDFName.of(a[a.length - 1].name)); if (!(ref instanceof PDFRef)) return;
          var x = ctx.lookup(ref); if (!x || !x.dict) return;
          var sub = x.dict.get(PDFName.of("Subtype"));
          if (sub === PDFName.of("Image")) {
            var w = Math.hypot(ctm[0], ctm[1]), h = Math.hypot(ctm[2], ctm[3]), k = ref.tag, cur = disp.get(k);
            if (!cur) disp.set(k, { ref: ref, w: w, h: h }); else { cur.w = Math.max(cur.w, w); cur.h = Math.max(cur.h, h); }
          } else if (sub === PDFName.of("Form") && depth < 6) {
            var mt = x.dict.lookupMaybe(PDFName.of("Matrix"), PDFArray), m = [1,0,0,1,0,0];
            if (mt && mt.size() === 6) m = mt.asArray().map(function (v) { return v.asNumber ? v.asNumber() : 0; });
            try { scan(streamBytes(x), x.dict.lookupMaybe(PDFName.of("Resources"), PDFDict) || resources, mul(m, ctm), depth + 1); } catch (e) {}
          }
        }
      });
    }

    var pages = doc.getPages();
    pages.forEach(function (p) {
      var node = p.node, res = node.Resources(), c = node.Contents(), parts = [];
      if (c instanceof PDFArray) c.asArray().forEach(function (r) { parts.push(ctx.lookup(r)); }); else if (c) parts.push(c);
      var chunks = parts.map(function (s) { try { return streamBytes(s); } catch (e) { return new Uint8Array(0); } });
      var len = chunks.reduce(function (t, b) { return t + b.length + 1; }, 0), all = new Uint8Array(len), o = 0;
      chunks.forEach(function (b) { all.set(b, o); o += b.length; all[o++] = 10; });
      scan(all, res, [1,0,0,1,0,0], 0);
    });

    var items = Array.from(disp.values()), done = 0, changed = 0;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (onProgress) onProgress(i + 1, items.length);
      try {
        var s = ctx.lookup(it.ref); if (!(s instanceof PDFRawStream)) continue;
        var d = s.dict, get = function (k) { return d.get(PDFName.of(k)); };
        var filt = get("Filter"); if (filt instanceof PDFArray) filt = filt.size() === 1 ? filt.get(0) : null;
        if (filt !== PDFName.of("DCTDecode")) continue;                         // JPEG photos only
        if (get("SMask") || get("Mask") || get("Decode") || get("ImageMask")) continue;
        var cs = d.lookup(PDFName.of("ColorSpace")), ok = false;
        if (cs === PDFName.of("DeviceRGB") || cs === PDFName.of("DeviceGray")) ok = true;
        else if (cs instanceof PDFArray && cs.get(0) === PDFName.of("ICCBased")) {
          var icc = ctx.lookup(cs.get(1)), nn = icc && icc.dict && icc.dict.get(PDFName.of("N"));
          ok = nn && (nn.asNumber() === 3 || nn.asNumber() === 1);
        }
        if (!ok) continue;                                                       // CMYK etc. left as they are
        var W = d.get(PDFName.of("Width")).asNumber(), H = d.get(PDFName.of("Height")).asNumber();
        var ppi = W / (it.w / 72); if (!(ppi > MAX_PPI * 1.15) || it.w < 1) continue;
        var nw = Math.max(1, Math.round(W * MAX_PPI / ppi)), nh = Math.max(1, Math.round(H * nw / W));
        var bmp = await createImageBitmap(new Blob([s.getContents()], { type: "image/jpeg" }));
        var cv = document.createElement("canvas"); cv.width = nw; cv.height = nh;
        var g = cv.getContext("2d"); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
        g.fillStyle = "#fff"; g.fillRect(0, 0, nw, nh); g.drawImage(bmp, 0, 0, nw, nh); bmp.close && bmp.close();
        var blob = await new Promise(function (r) { cv.toBlob(r, "image/jpeg", QUALITY); });
        if (!blob) continue;
        var nb = new Uint8Array(await blob.arrayBuffer());
        if (nb.length >= s.getContents().length) continue;
        var nd = ctx.obj({ Type: "XObject", Subtype: "Image", Width: nw, Height: nh, ColorSpace: "DeviceRGB", BitsPerComponent: 8, Filter: "DCTDecode" });
        ["Interpolate", "Intent", "Name", "Metadata"].forEach(function (k) { var v = d.get(PDFName.of(k)); if (v) nd.set(PDFName.of(k), v); });
        ctx.assign(it.ref, PDFRawStream.of(nd, nb));
        changed++;
      } catch (e) { console.warn("image skipped", e); }
      done++;
    }
    if (!changed) return null;
    var out = await doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false });
    if (out.length > orig.length * 0.9) return null;                             // not worth it
    return { bytes: out, images: changed };
  }

  window.SurakshaShrink = { shrink: shrink, MAX_PPI: MAX_PPI };
})();
