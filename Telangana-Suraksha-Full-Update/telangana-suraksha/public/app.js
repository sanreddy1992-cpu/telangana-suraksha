// అన్ని పేజీలు వాడే సహాయకాలు
const $ = id => document.getElementById(id);
const esc = v => String(v == null ? "" : v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function api(path, opts = {}) {
  const o = { method: opts.method || "GET", headers: {}, credentials: "same-origin" };
  if (opts.body !== undefined) { o.headers["content-type"] = "application/json"; o.body = JSON.stringify(opts.body); }
  let r;
  try { r = await fetch(path, o); } catch (e) { throw new Error("Internet సమస్య. మళ్ళీ ప్రయత్నించండి."); }
  let data = {};
  try { data = await r.json(); } catch (e) {}
  if (r.status === 401 && !opts.noRedirect) { location.href = "/"; throw new Error("Login అవ్వండి"); }
  if (!r.ok) throw new Error(data.error || ("సమస్య (" + r.status + ")"));
  return data;
}

function showMsg(el, text, good) {
  el.textContent = text; el.className = "msg show " + (good ? "good" : "bad");
  if (good) setTimeout(() => { if (el.textContent === text) el.className = "msg"; }, 3000);
}

const FIELDS = [
  { k: "name", l: "పేరు", req: true },
  { k: "designation", l: "హోదా / కార్యాలయం" },
  { k: "address", l: "ఇంటి నం. / వీధి", full: true },
  { k: "village", l: "గ్రామం / పట్టణం", req: true },
  { k: "mandal", l: "మండలం" },
  { k: "district", l: "జిల్లా", adminOnly: true, req: true },
  { k: "pin", l: "PIN కోడ్", type: "tel", ph: "6 అంకెలు", max: 6 },
  { k: "phone", l: "ఫోన్", type: "tel", ph: "10 అంకెలు", max: 15 },
  { k: "copies", l: "కాపీలు", type: "number", def: 1 },
  { k: "start_date", l: "చందా మొదలు", type: "date" },
  { k: "end_date", l: "చందా ముగింపు", type: "date" },
  { k: "amount", l: "చెల్లించిన మొత్తం (₹)", type: "number" },
  { k: "notes", l: "గమనికలు", full: true, area: true },
];

function renderForm(box, isAdmin, districts) {
  box.innerHTML = FIELDS.filter(f => isAdmin || !f.adminOnly).map(f => {
    const lab = `<span>${esc(f.l)}${f.req ? ' <span class="req">*</span>' : ""}</span>`;
    let input;
    if (f.k === "district") {
      input = `<input class="in" name="district" list="distList" autocomplete="off"><datalist id="distList">${(districts || []).map(d => `<option value="${esc(d)}">`).join("")}</datalist>`;
    } else if (f.area) input = `<textarea class="in" name="${f.k}"></textarea>`;
    else input = `<input class="in" name="${f.k}" type="${f.type || "text"}"${f.max ? ` maxlength="${f.max}"` : ""}${f.ph ? ` placeholder="${esc(f.ph)}"` : ""}${f.type === "number" ? ' min="0" inputmode="numeric"' : ""}${f.type === "tel" ? ' inputmode="numeric"' : ""}>`;
    return `<label class="f${f.full ? " full" : ""}">${lab}${input}</label>`;
  }).join("");
}
function fillForm(box, item) {
  for (const f of FIELDS) { const el = box.querySelector(`[name="${f.k}"]`); if (el) el.value = item && item[f.k] != null ? item[f.k] : (f.def != null && !item ? f.def : ""); }
}
function readForm(box) {
  const o = {}; for (const f of FIELDS) { const el = box.querySelector(`[name="${f.k}"]`); if (el) o[f.k] = el.value.trim(); }
  return o;
}

function addrLines(s) {
  return [s.designation, s.address, [s.village, s.mandal ? s.mandal + " మం." : ""].filter(Boolean).join(", "),
    [s.district ? s.district + " జిల్లా" : "", s.pin].filter(Boolean).join(" - ")].filter(Boolean);
}
function subStatus(s) {
  if (!s.end_date) return null;
  const d = (new Date(s.end_date + "T00:00:00") - new Date(new Date().toDateString())) / 864e5;
  if (d < 0) return { cls: "bad", t: "గడువు ముగిసింది" };
  if (d <= 30) return { cls: "warn", t: Math.round(d) + " రోజుల్లో ముగుస్తుంది" };
  return { cls: "good", t: "చందా ఉంది" };
}
const fmtDate = v => { if (!v) return ""; const p = v.split("-"); return p.length === 3 ? p[2] + "-" + p[1] + "-" + p[0] : v; };

function printLabels(items) {
  const w = window.open("", "_blank");
  if (!w) { alert("Pop-up అనుమతించండి"); return; }
  const labels = items.map(s => `<div class="lb"><b>${esc(s.name)}</b>${addrLines(s).map(l => `<div>${esc(l)}</div>`).join("")}${s.phone ? `<div>ఫోన్: ${esc(s.phone)}</div>` : ""}</div>`).join("");
  w.document.write(`<!DOCTYPE html><html lang="te"><head><meta charset="utf-8"><title>Labels</title>
<link href="https://fonts.googleapis.com/css2?family=Mandali&display=swap" rel="stylesheet">
<style>@page{size:A4;margin:8mm}body{font-family:Mandali,"Noto Sans Telugu",sans-serif;margin:0}
.g{display:grid;grid-template-columns:repeat(3,1fr);gap:3mm}
.lb{border:1px dashed #999;padding:3mm 4mm;min-height:36mm;font-size:12.5pt;line-height:1.35;break-inside:avoid}
.lb b{display:block;font-size:13.5pt;margin-bottom:1mm}
.top{font:14px sans-serif;padding:10px;background:#ffe;border-bottom:1px solid #ccc}@media print{.top{display:none}}</style></head>
<body><div class="top">మొత్తం ${items.length} labels · Print చేయడానికి Ctrl + P</div><div class="g">${labels}</div>
<script>setTimeout(()=>print(),800)<\/script></body></html>`);
  w.document.close();
}

function downloadCSV(items, filename) {
  const cols = [["district", "జిల్లా"], ["name", "పేరు"], ["designation", "హోదా / కార్యాలయం"], ["address", "ఇంటి నం. / వీధి"], ["village", "గ్రామం / పట్టణం"], ["mandal", "మండలం"], ["pin", "PIN"], ["phone", "ఫోన్"], ["copies", "కాపీలు"], ["start_date", "చందా మొదలు"], ["end_date", "చందా ముగింపు"], ["amount", "మొత్తం"], ["notes", "గమనికలు"]];
  const q = v => { v = v == null ? "" : String(v); if (/^[=+\-@]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
  const csv = "﻿" + [cols.map(c => q(c[1])).join(","), ...items.map(s => cols.map(c => q(s[c[0]])).join(","))].join("\r\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = filename; document.body.appendChild(a); a.click(); a.remove();
}

async function logout() { try { await api("/api/logout", { method: "POST", noRedirect: true }); } catch (e) {} location.href = "/"; }
