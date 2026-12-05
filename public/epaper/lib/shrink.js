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

  var PDFJS = null;
  async function loadPdfjs() {
    if (PDFJS) return PDFJS;
    PDFJS = window.pdfjsLib || await import("/epaper/lib/pdf.min.js");
    if (!PDFJS.GlobalWorkerOptions.workerSrc) PDFJS.GlobalWorkerOptions.workerSrc = "/epaper/lib/pdf.worker.min.js";
    return PDFJS;
  }
  // CMYK photos: let pdf.js (the same reader the website uses) decode them, so colours stay exactly as readers see them
  async function decodeWithPdfjs(bytes, want) {
    var out = new Map(); if (!want.size) return out;
    var P = await loadPdfjs();
    if (!P.GlobalWorkerOptions.workerSrc) P.GlobalWorkerOptions.workerSrc = "/epaper/lib/pdf.worker.min.js";
    var doc = await P.getDocument({ data: bytes.slice(0) }).promise;
    try {
      for (var pn = 1; pn <= doc.numPages && out.size < want.size; pn++) {
        var page = await doc.getPage(pn), ol = await page.getOperatorList();
        for (var j = 0; j < ol.fnArray.length; j++) {
          if (ol.fnArray[j] !== P.OPS.paintImageXObject) continue;
          var id = ol.argsArray[j][0];
          var obj = await new Promise(function (r) { var store = String(id).indexOf("g_") === 0 ? page.commonObjs : page.objs; try { store.get(id, r); } catch (e) { r(null); } });
          if (!obj || !obj.width) continue;
          var key = obj.width + "x" + obj.height; if (!want.has(key) || out.has(key)) continue;
          var cv = document.createElement("canvas"); cv.width = obj.width; cv.height = obj.height;
          var g = cv.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, cv.width, cv.height);
          if (obj.bitmap) g.drawImage(obj.bitmap, 0, 0);
          else if (obj.data) {
            var n = obj.width * obj.height, src = obj.data, id2 = g.createImageData(obj.width, obj.height), dst = id2.data;
            var per = src.length / n;
            if (per === 4) dst.set(src.subarray(0, n * 4));
            else if (per === 3) for (var q = 0; q < n; q++) { dst[q*4] = src[q*3]; dst[q*4+1] = src[q*3+1]; dst[q*4+2] = src[q*3+2]; dst[q*4+3] = 255; }
            else continue;
            g.putImageData(id2, 0, 0);
          } else continue;
          out.set(key, cv);
        }
        page.cleanup();
      }
    } finally { try { doc.destroy(); } catch (e) {} }
    return out;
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

  async function shrink(file, onProgress, ppiOverride) {
    var maxPpi = ppiOverride || MAX_PPI;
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

    function pngUnpredict(data, colors, cols) {
      var bpp = colors, row = cols * colors, out = new Uint8Array(row * Math.floor(data.length / (row + 1))), prev = new Uint8Array(row), o = 0;
      for (var p = 0; p + row < data.length + 1 && o < out.length; p += row + 1) {
        var ft = data[p], cur = out.subarray(o, o + row);
        for (var x = 0; x < row; x++) {
          var raw = data[p + 1 + x], left = x >= bpp ? cur[x - bpp] : 0, up = prev[x], ul = x >= bpp ? prev[x - bpp] : 0, v;
          if (ft === 0) v = raw; else if (ft === 1) v = raw + left; else if (ft === 2) v = raw + up; else if (ft === 3) v = raw + ((left + up) >> 1);
          else { var pp = left + up - ul, pa = Math.abs(pp - left), pb = Math.abs(pp - up), pc = Math.abs(pp - ul); v = raw + (pa <= pb && pa <= pc ? left : pb <= pc ? up : ul); }
          cur[x] = v & 255;
        }
        prev = cur; o += row;
      }
      return out;
    }
    function nComp(cs) {
      if (cs === PDFName.of("DeviceRGB")) return 3;
      if (cs === PDFName.of("DeviceGray")) return 1;
      if (cs === PDFName.of("DeviceCMYK")) return 4;
      if (cs instanceof PDFArray && cs.get(0) === PDFName.of("ICCBased")) {
        var icc = ctx.lookup(cs.get(1)), nn = icc && icc.dict && icc.dict.get(PDFName.of("N"));
        return nn ? nn.asNumber() : 0;
      }
      return 0;
    }
    var items = Array.from(disp.values()), done = 0, changed = 0;
    // which photos are CMYK JPEGs (need pdf.js to decode correctly)? dims must be unique
    var dimCount = new Map(), cmykWant = new Set();
    ctx.enumerateIndirectObjects().forEach(function (pair) { var o = pair[1]; if (o instanceof PDFRawStream && o.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")) { var w0 = o.dict.get(PDFName.of("Width")), h0 = o.dict.get(PDFName.of("Height")); if (w0 && h0) { var kk = w0.asNumber() + "x" + h0.asNumber(); dimCount.set(kk, (dimCount.get(kk) || 0) + 1); } } });
    items.forEach(function (it) {
      try {
        var o = ctx.lookup(it.ref), dd = o.dict, f0 = dd.get(PDFName.of("Filter")); if (f0 instanceof PDFArray) f0 = f0.size() === 1 ? f0.get(0) : null;
        if ((f0 !== PDFName.of("DCTDecode") && f0 !== PDFName.of("FlateDecode")) || nComp(dd.lookup(PDFName.of("ColorSpace"))) !== 4) return;
        var Wd = dd.get(PDFName.of("Width")).asNumber(), Hd = dd.get(PDFName.of("Height")).asNumber(), kk = Wd + "x" + Hd;
        if (dimCount.get(kk) === 1 && Wd / (it.w / 72) > maxPpi * 1.15) cmykWant.add(kk);
      } catch (e) {}
    });
    var cmykPix = new Map();
    if (cmykWant.size) { try { if (onProgress) onProgress(0, items.length); cmykPix = await decodeWithPdfjs(orig, cmykWant); } catch (e) { console.warn("pdf.js decode failed", e); } }
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (onProgress) onProgress(i + 1, items.length);
      try {
        var s = ctx.lookup(it.ref); if (!(s instanceof PDFRawStream)) continue;
        var d = s.dict, get = function (k) { return d.get(PDFName.of(k)); };
        var filt = get("Filter"); if (filt instanceof PDFArray) filt = filt.size() === 1 ? filt.get(0) : null;
        var jpeg = filt === PDFName.of("DCTDecode"), flate = filt === PDFName.of("FlateDecode");
        if (!jpeg && !flate) continue;
        if (get("Mask") || get("ImageMask")) continue;
        var bpc = get("BitsPerComponent"); if (!bpc || bpc.asNumber() !== 8) continue;
        var nc = nComp(d.lookup(PDFName.of("ColorSpace"))); if (nc !== 1 && nc !== 3 && nc !== 4) continue;
        var W = d.get(PDFName.of("Width")).asNumber(), H = d.get(PDFName.of("Height")).asNumber();
        var ppi = W / (it.w / 72); if (!(ppi > maxPpi * 1.15) || it.w < 1) continue;
        var nw = Math.max(1, Math.round(W * maxPpi / ppi)), nh = Math.max(1, Math.round(H * nw / W));
        var src, cmykKey = W + "x" + H;
        if (nc === 4) { src = cmykPix.get(cmykKey); if (!src) continue; }
        else if (get("Decode")) continue;
        else if (jpeg) src = new Blob([s.getContents()], { type: "image/jpeg" });
        else {
          var dp = d.lookup(PDFName.of("DecodeParms")), pred = dp && dp.get && dp.get(PDFName.of("Predictor")), raw = L.decodePDFRawStream(s).decode();
          if (pred && pred.asNumber() >= 10) raw = pngUnpredict(raw, nc, W); else if (pred && pred.asNumber() > 1) continue;
          if (raw.length < W * H * nc) continue;
          if (W * H > 60e6) continue;
          var rgba = new Uint8ClampedArray(W * H * 4);
          for (var q = 0, r = 0; q < W * H; q++, r += nc) {
            var o4 = q * 4;
            if (nc === 3) { rgba[o4] = raw[r]; rgba[o4 + 1] = raw[r + 1]; rgba[o4 + 2] = raw[r + 2]; }
            else if (nc === 1) { rgba[o4] = rgba[o4 + 1] = rgba[o4 + 2] = raw[r]; }
            else { var k = 255 - raw[r + 3]; rgba[o4] = (255 - raw[r]) * k / 255; rgba[o4 + 1] = (255 - raw[r + 1]) * k / 255; rgba[o4 + 2] = (255 - raw[r + 2]) * k / 255; }
            rgba[o4 + 3] = 255;
          }
          src = new ImageData(rgba, W, H); raw = null;
        }
        var bmp = await createImageBitmap(src, { resizeWidth: nw, resizeHeight: nh, resizeQuality: "high" });
        var cv = document.createElement("canvas"); cv.width = nw; cv.height = nh;
        var g = cv.getContext("2d");
        g.fillStyle = "#fff"; g.fillRect(0, 0, nw, nh); g.drawImage(bmp, 0, 0, nw, nh); bmp.close && bmp.close();
        var blob = await new Promise(function (r) { cv.toBlob(r, "image/jpeg", QUALITY); });
        cv.width = cv.height = 1;
        if (!blob) continue;
        var nb = new Uint8Array(await blob.arrayBuffer());
        if (nb.length >= s.getContents().length) continue;
        var nd = ctx.obj({ Type: "XObject", Subtype: "Image", Width: nw, Height: nh, ColorSpace: "DeviceRGB", BitsPerComponent: 8, Filter: "DCTDecode" });
        ["SMask", "Interpolate", "Intent", "Name", "Metadata"].forEach(function (k) { var v = d.get(PDFName.of(k)); if (v) nd.set(PDFName.of(k), v); });
        ctx.assign(it.ref, PDFRawStream.of(nd, nb));
        changed++;
      } catch (e) { console.warn("image skipped", e); }
      done++;
    }
    if (!changed) return null;
    var out = await doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false });
    if (out.length > orig.length * 0.95) return null;                             // not worth it
    return { bytes: out, images: changed };
  }

  window.SurakshaShrink = { shrink: shrink, MAX_PPI: MAX_PPI };
})();
