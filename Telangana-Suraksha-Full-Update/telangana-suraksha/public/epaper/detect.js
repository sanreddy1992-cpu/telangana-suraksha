// తెలంగాణ సురక్ష e-paper: పేజీలో వార్తల ప్రాంతాలను దానంతటదే గుర్తించడం
// e-paper (index.html), Admin వార్తల map (mapper.html) రెండూ దీన్ని వాడతాయి.

/* PDF లోని అక్షరాల సమాచారంతో వార్తల ప్రాంతాలు: శీర్షిక (పెద్ద అక్షరాలు) నుండి కింది శీర్షిక వరకు */
export async function textRegions(page, pdfjsLib){
  if (!page) return [];
  const vp = page.getViewport({ scale: 1 }), PW = vp.width, PH = vp.height;
  const tc = await page.getTextContent();
  const items = [];
  for (const it of tc.items){
    if (!it.str || !it.str.trim()) continue;
    const t = pdfjsLib.Util.transform(vp.transform, it.transform);
    const size = Math.hypot(t[2], t[3]); if (size < 3) continue;
    const w = it.width * vp.scale; if (w <= 0) continue;
    items.push({ x0: t[4], x1: t[4] + w, base: t[5], size, top: t[5] - size * 1.15, bot: t[5] + size * 0.45, n: it.str.length });
  }
  if (!items.length) return [];
  // సాధారణ వార్త అక్షరాల size (ఎక్కువగా వాడినది)
  const hist = {}; items.forEach(i => { const k = Math.round(i.size * 2) / 2; hist[k] = (hist[k] || 0) + i.n; });
  const body = +Object.entries(hist).sort((a, b) => b[1] - a[1])[0][0];
  // అక్షరాలను వరుసలుగా కలపడం
  items.sort((a, b) => a.base - b.base || a.x0 - b.x0);
  const lines = [];
  for (const it of items){
    const L = lines.find(l => Math.abs(l.base - it.base) < it.size * 0.35 && Math.abs(l.size - it.size) < it.size * 0.25 && it.x0 - l.x1 < it.size * 1.6 && l.x0 - it.x1 < it.size * 1.6);
    if (L){ L.x0 = Math.min(L.x0, it.x0); L.x1 = Math.max(L.x1, it.x1); L.top = Math.min(L.top, it.top); L.bot = Math.max(L.bot, it.bot); }
    else lines.push({ ...it });
  }
  const isHead = l => l.size >= body * 1.7 && (l.x1 - l.x0) > PW * 0.06;
  const isKick = l => l.size >= body * 1.2;
  const ov = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  // శీర్షిక వరుసలను blocks గా
  const heads = [];
  lines.filter(isHead).sort((a, b) => a.top - b.top).forEach(l => {
    const h = heads.find(h =>
      (ov(h.x0, h.x1, l.x0, l.x1) > 0.3 * Math.min(h.x1 - h.x0, l.x1 - l.x0) && l.top - h.bot < l.size * 0.8 && l.top >= h.top) ||      // కింది వరుస
      (ov(h.top, h.bot, l.top, l.bot) > 0.4 * (l.bot - l.top) && (l.x0 - h.x1) < l.size * 1.5 && (h.x0 - l.x1) < l.size * 1.5));     // అదే వరుసలో వేరే రంగు / size పదాలు
    if (h){ h.x0 = Math.min(h.x0, l.x0); h.x1 = Math.max(h.x1, l.x1); h.top = Math.min(h.top, l.top); h.bot = Math.max(h.bot, l.bot); }
    else heads.push({ x0: l.x0, x1: l.x1, top: l.top, bot: l.bot });
  });
  // పైన ఉండే చిన్న శీర్షిక (kicker) కలపడం
  const kickTop = h => {
    let top = h.top, again = true;
    while (again){ again = false;
      for (const l of lines) if (isKick(l) && (l.x1 - l.x0) < PW * 0.7 && l.bot <= top + 2 && top - l.bot < l.size * 1.3 && ov(l.x0, l.x1, h.x0, h.x1) > 0.4 * (l.x1 - l.x0) && l.top < top){ top = l.top; again = true; }
    }
    return top;
  };
  heads.forEach(h => { h.kt = kickTop(h); });
  const pageBot = Math.max(...items.map(i => i.bot));
  const regs = heads.map(h => {
    const below = heads.filter(o => o !== h && o.top > h.bot && ov(o.x0, o.x1, h.x0, h.x1) > 0.3 * Math.min(o.x1 - o.x0, h.x1 - h.x0));
    let yb = below.length ? Math.min(...below.map(o => o.kt)) - body * 0.8 : Math.min(PH - 4, pageBot + PH * 0.12);
    let x0 = h.x0, x1 = h.x1;
    for (const l of lines) if (l.top >= h.bot - 2 && l.bot <= yb + 2 && ov(l.x0, l.x1, h.x0, h.x1) > 0.5 * (l.x1 - l.x0)) { x0 = Math.min(x0, l.x0); x1 = Math.max(x1, l.x1); }
    // వార్త చివరి అక్షరం వరకు (చివర ఖాళీ లేకుండా) - కానీ ఫోటోలు ఉండొచ్చు కాబట్టి కింది శీర్షిక వరకే
    const pad = body * 0.6;
    return { l: Math.max(0, (x0 - pad) / PW), r: Math.min(1, (x1 + pad) / PW), t: Math.max(0, (h.kt - body * 0.2) / PH), b: Math.min(1, (yb) / PH) };
  });
  return regs;
}

// అక్షరాల కొలతలు కొంచెం తక్కువగా రావొచ్చు - పేజీ బొమ్మ చూసి ఎడమ / కుడి / కింది అంచులు సరిచేయడం
export function refineEdges(b, src){
  if (!src) return b;
  const W = 800, H = Math.round(src.height * W / src.width);
  const t = document.createElement("canvas"); t.width = W; t.height = H;
  const g = t.getContext("2d", { willReadFrequently: true }); g.drawImage(src, 0, 0, W, H);
  const px = g.getImageData(0, 0, W, H).data;
  const ink = (x, y) => { const j = (y * W + x) * 4, r = px[j], gg = px[j + 1], bb = px[j + 2], mx = Math.max(r, gg, bb), mn = Math.min(r, gg, bb), lum = 0.3 * r + 0.59 * gg + 0.11 * bb; return lum < 200 || (mx - mn > 60 && lum < 240); };
  const y0 = Math.round(b.t * H), y1 = Math.min(H - 1, Math.round(b.b * H));
  const colInk = x => { let c = 0; for (let y = y0; y <= y1; y += 2) if (ink(x, y)) c++; return c; };
  const need = Math.max(2, (y1 - y0) / 2 * 0.01), maxMove = Math.round(W * 0.03);
  let r = Math.round(b.r * W), empty = 0;
  for (let x = r, k = 0; x < W && k < maxMove; x++, k++){ if (colInk(x) > need){ r = x + 1; empty = 0; } else if (++empty >= 3) break; }
  let l = Math.round(b.l * W); empty = 0;
  for (let x = l, k = 0; x >= 0 && k < maxMove; x--, k++){ if (colInk(x) > need){ l = x; empty = 0; } else if (++empty >= 3) break; }
  // కింద ఖాళీ వరుసలు తీసేయడం
  const x0 = l, x1 = Math.min(W - 1, r);
  const rowInk = y => { let c = 0; for (let x = x0; x <= x1; x += 2) if (ink(x, y)) c++; return c; };
  let bot = y1; while (bot > y0 + 10 && rowInk(bot) === 0) bot--;
  return { l: Math.max(0, (l - 3) / W), r: Math.min(1, (r + 3) / W), t: b.t, b: Math.min(1, (bot + 4) / H) };
}
