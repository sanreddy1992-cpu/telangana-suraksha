// తెలంగాణ సురక్ష - site server
// /api/* మాత్రమే ఇక్కడికి వస్తాయి; మిగతావి (pages, e-paper, PDF లు) నేరుగా public folder నుండి.

const enc = new TextEncoder();
const SESSION_DAYS = 30;
const MAX_LEN = 300;
const SUB_FIELDS = ["name", "designation", "address", "village", "mandal", "district", "pin", "phone", "copies", "start_date", "end_date", "amount", "notes"];

let schemaReady = false;
async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      display_name TEXT,
      district TEXT,
      role TEXT NOT NULL DEFAULT 'user',
      pass_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      expires INTEGER NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS subscribers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      district TEXT NOT NULL,
      name TEXT NOT NULL,
      designation TEXT, address TEXT, village TEXT, mandal TEXT,
      pin TEXT, phone TEXT, copies INTEGER DEFAULT 1,
      start_date TEXT, end_date TEXT, amount REAL, notes TEXT,
      created_by INTEGER, created_at TEXT NOT NULL, updated_at TEXT)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS login_fail (ip TEXT PRIMARY KEY, count INTEGER, until INTEGER)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_sub_district ON subscribers(district)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS clips (
      id TEXT PRIMARY KEY, img TEXT NOT NULL, date TEXT, page INTEGER, created_at TEXT, ip TEXT)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS clip_rate (ip TEXT NOT NULL, hour INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (ip, hour))`),
    db.prepare(`CREATE TABLE IF NOT EXISTS article_maps (
      date TEXT NOT NULL, page INTEGER NOT NULL, boxes TEXT NOT NULL, updated_at TEXT,
      PRIMARY KEY (date, page))`),
    db.prepare(`CREATE TABLE IF NOT EXISTS editions (
      kind TEXT NOT NULL, key TEXT NOT NULL, published INTEGER NOT NULL DEFAULT 0, published_at TEXT,
      PRIMARY KEY (kind, key))`),
    db.prepare(`CREATE TABLE IF NOT EXISTS backups (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, ts INTEGER NOT NULL, size INTEGER, data TEXT NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS ta_docs (
      coll TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, updated_at TEXT,
      PRIMARY KEY (coll, id))`),
  ]);
  try { await db.prepare("ALTER TABLE users ADD COLUMN rollcall INTEGER NOT NULL DEFAULT 0").run(); } catch (e) { /* already there */ }
  try { await db.prepare("ALTER TABLE users ADD COLUMN rc_lock INTEGER NOT NULL DEFAULT 0").run(); } catch (e) { /* already there */ }
  try { await db.prepare("ALTER TABLE sessions ADD COLUMN rc_unlocked INTEGER NOT NULL DEFAULT 0").run(); } catch (e) { /* already there */ }
  try { await db.prepare("ALTER TABLE users ADD COLUMN perms TEXT").run(); } catch (e) { /* already there */ }
  // Units: old users get the access they already had (Addresses if a district, Statement if Roll Call)
  await db.prepare(`UPDATE users SET perms = TRIM((CASE WHEN district IS NOT NULL AND district != '' THEN 'subs,' ELSE '' END) || (CASE WHEN rollcall = 1 THEN 'statement' ELSE '' END), ',') WHERE perms IS NULL AND role != 'admin'`).run();
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS book_members (
      id INTEGER PRIMARY KEY AUTOINCREMENT, unit_id INTEGER NOT NULL, code TEXT, name TEXT NOT NULL, phone TEXT, address TEXT DEFAULT '',
      rank TEXT NOT NULL, books INTEGER NOT NULL DEFAULT 1, sub_year INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active',
      unsub_reason TEXT DEFAULT '', renewed_year INTEGER, amount INTEGER NOT NULL, created_at TEXT, updated_at TEXT)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_book_unit ON book_members(unit_id)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS book_units (unit_id INTEGER PRIMARY KEY, delivery_status TEXT NOT NULL DEFAULT 'pending')`),
  ]);
  for (const c of ["hold_reason TEXT", "hold_from TEXT", "hold_to TEXT"]) { try { await db.prepare("ALTER TABLE book_members ADD COLUMN " + c).run(); } catch (e) { /* already there */ } }
  schemaReady = true;
}

/* ---------- చిన్న సహాయకాలు ---------- */
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
const err = (msg, status = 400) => json({ error: msg }, status);
const now = () => new Date().toISOString();
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const randToken = (n = 32) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return [...a].map(x => x.toString(16).padStart(2, "0")).join(""); };

async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 100000 }, key, 256);
  return b64(bits);
}
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function cleanStr(v) { if (v === undefined || v === null) return ""; return String(v).trim().slice(0, MAX_LEN); }
const USERNAME_RE = /^[a-z0-9_.-]{3,30}$/;

function getCookie(req, name) {
  const c = req.headers.get("cookie") || "";
  for (const part of c.split(";")) { const [k, ...v] = part.trim().split("="); if (k === name) return v.join("="); }
  return null;
}
const sessionCookie = (token, maxAge) => `sid=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;

async function currentUser(req, db) {
  const token = getCookie(req, "sid");
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const row = await db.prepare(`SELECT u.id, u.username, u.display_name, u.district, u.role, u.active, u.rollcall, u.rc_lock, u.perms, s.expires, s.rc_unlocked, s.token
      FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`).bind(token).first();
  if (!row || !row.active || row.expires < Date.now()) return null;
  return row;
}
/* Unit access: Admin ticks what each unit may open */
const ALL_PERMS = ["epaper", "monthly", "statement", "ta", "subs", "book"];
function permsOf(u) {
  if (u.role === "admin") return ALL_PERMS.slice();
  if (u.perms == null) return [u.district ? "subs" : "", u.rollcall ? "statement" : ""].filter(Boolean);
  return String(u.perms).split(",").map(x => x.trim()).filter(x => ALL_PERMS.includes(x));
}
const can = (u, p) => permsOf(u).includes(p);
const cleanPerms = a => ALL_PERMS.filter(p => Array.isArray(a) && a.includes(p));
const publicUser = u => ({ id: u.id, username: u.username, display_name: u.display_name, district: u.district, role: u.role, rollcall: can(u, "statement"), perms: permsOf(u),
  settingsLocked: u.role !== "admin" && !!u.rc_lock, settingsUnlocked: u.role === "admin" || !u.rc_lock || !!u.rc_unlocked });

async function readJson(req) {
  const ct = req.headers.get("content-type") || "";
  if (!ct.includes("application/json")) throw new Error("bad content type");
  return await req.json();
}

function cleanSubscriber(body) {
  const s = {};
  for (const f of SUB_FIELDS) s[f] = cleanStr(body[f]);
  if (!s.name) throw new Error("Name is required");
  if (!s.village) throw new Error("Village / town is required");
  if (s.pin && !/^\d{6}$/.test(s.pin)) throw new Error("PIN code must be 6 digits");
  if (s.phone && !/^[0-9+\- ]{10,15}$/.test(s.phone)) throw new Error("Phone number is not valid");
  for (const d of ["start_date", "end_date"]) if (s[d] && !/^\d{4}-\d{2}-\d{2}$/.test(s[d])) throw new Error("Date is not valid");
  s.copies = s.copies ? Math.max(1, Math.min(9999, parseInt(s.copies, 10) || 1)) : 1;
  s.amount = s.amount === "" ? null : Math.max(0, Math.min(1e7, parseFloat(s.amount) || 0));
  return s;
}

/* ---------- పత్రికల గుర్తులు: దినపత్రిక DD-MM-YYYY, మాసపత్రిక MM-YYYY ---------- */
const DAILY_RE = /^\d{2}-\d{2}-\d{4}$/, MONTHLY_RE = /^\d{2}-\d{4}$/;
const validKey = k => DAILY_RE.test(k) || MONTHLY_RE.test(k);
const kindOf = k => DAILY_RE.test(k) ? "daily" : MONTHLY_RE.test(k) ? "monthly" : null;
const sortKey = k => { const p = k.split("-"); return p.length === 3 ? p[2] + p[1] + p[0] : p[1] + p[0]; };

/* ---------- automatic backups ----------
   After every change: the whole data (TA register, Roll Call / statements, addresses, e-paper maps / publish)
   is copied into the backups table. A new copy at most every 10 seconds; within 10 seconds the latest copy
   is refreshed, so it always holds the newest data. Kept: last 180 copies, one per hour for 7 days, one per day for 120 days. */
const BK_TABLES = ["ta_docs", "subscribers", "editions", "article_maps", "book_members", "book_units"];
async function gz(text) {
  const cs = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  const buf = new Uint8Array(await new Response(cs).arrayBuffer());
  let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return btoa(bin);
}
async function gunzip(b64) {
  const bin = atob(b64), buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
}
async function snapshotJson(db) {
  const res = await db.batch(BK_TABLES.map(t => db.prepare("SELECT * FROM " + t)));
  const out = { app: "telangana-suraksha-backup", version: 1, at: now() };
  BK_TABLES.forEach((t, i) => { out[t] = res[i].results || []; });
  return JSON.stringify(out);
}
async function backupNow(db, forceNew) {
  const text = await snapshotJson(db), data = await gz(text), t = Date.now();
  const last = await db.prepare("SELECT id, ts FROM backups ORDER BY id DESC LIMIT 1").first();
  if (!forceNew && last && t - last.ts < 10000) {
    await db.prepare("UPDATE backups SET data = ?, size = ? WHERE id = ?").bind(data, text.length, last.id).run();
    return last.id;
  }
  const r = await db.prepare("INSERT INTO backups (at, ts, size, data) VALUES (?, ?, ?, ?)").bind(now(), t, text.length, data).run();
  await db.prepare(`DELETE FROM backups WHERE id NOT IN (SELECT id FROM backups ORDER BY id DESC LIMIT 180)
      AND id NOT IN (SELECT MAX(id) FROM backups WHERE ts > ? GROUP BY substr(at, 1, 13))
      AND id NOT IN (SELECT MAX(id) FROM backups WHERE ts > ? GROUP BY substr(at, 1, 10))`).bind(t - 7 * 864e5, t - 120 * 864e5).run();
  return r.meta && r.meta.last_row_id;
}
// Publish status: ఒకే isolate లో 60s cache (ప్రతి PDF chunk కి D1 అడగకుండా)
const PUB_CACHE = new Map();
async function isPublished(db, kind, key) {
  const k = kind + "/" + key, c = PUB_CACHE.get(k);
  if (c && Date.now() - c.t < 60000) return c.pub;
  const r = await db.prepare("SELECT 1 AS ok FROM editions WHERE kind = ? AND key = ? AND published = 1").bind(kind, key).first();
  PUB_CACHE.set(k, { pub: !!r, t: Date.now() });
  return !!r;
}
// Backup: ఒకటికి మించి writes వస్తే ఒక్క backup మాత్రమే (10s లో ఒకసారి)
let bkLast = 0, bkPending = null;
function scheduleBackup(db) {
  if (bkPending) return bkPending;
  const wait = Math.max(1500, 10000 - (Date.now() - bkLast));
  bkPending = new Promise(r => setTimeout(r, wait))
    .then(() => { bkPending = null; bkLast = Date.now(); return backupNow(db); })
    .catch(() => { bkPending = null; });
  return bkPending;
}
const BK_PATHS = /^\/api\/(subscribers|rc\/(state|ta)|maps|head|editions|ta\/doc|book)(\/|$)/;

/* ---------- API ---------- */
async function handleApi(req, env, url) {
  const db = env.DB;
  if (!db) return err("Database (DB) is not connected yet. See the setup steps.", 500);
  await ensureSchema(db);
  const path = url.pathname.replace(/\/+$/, "");
  const method = req.method;

  // మొదటిసారి: admin ఉందా?
  if (path === "/api/setup-status" && method === "GET") {
    const a = await db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").first();
    return json({ needsSetup: !a || a.n === 0 });
  }
  if (path === "/api/setup" && method === "POST") {
    const a = await db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").first();
    if (a && a.n > 0) return err("Admin already exists", 403);
    const b = await readJson(req);
    const username = cleanStr(b.username).toLowerCase(), password = String(b.password || "");
    if (!USERNAME_RE.test(username)) return err("User ID: 3-30 characters (a-z, 0-9, _ . -)");
    if (password.length < 8) return err("Password must be at least 8 characters");
    const salt = randToken(16);
    await db.prepare("INSERT INTO users (username, display_name, district, role, pass_hash, salt, active, created_at) VALUES (?, ?, NULL, 'admin', ?, ?, 1, ?)")
      .bind(username, "Admin", await hashPassword(password, salt), salt, now()).run();
    return json({ ok: true });
  }

  // crop చేసిన వార్త image ను దాచి, share కోసం link ఇవ్వడం (login అవసరం లేదు)
  if (path === "/api/clips" && method === "POST") {
    if ((req.headers.get("content-type") || "") !== "image/jpeg") return err("Bad request");
    const ip = req.headers.get("cf-connecting-ip") || "local", hour = Math.floor(Date.now() / 3600000);
    const rl = await db.prepare("SELECT n FROM clip_rate WHERE ip = ? AND hour = ?").bind(ip, hour).first();
    if (rl && rl.n >= 60) return err("Please try again in a little while", 429);
    const buf = new Uint8Array(await req.arrayBuffer());
    if (buf.length < 2000 || buf.length > 1400000 || buf[0] !== 0xFF || buf[1] !== 0xD8) return err("Image is not valid");
    const date = url.searchParams.get("date") || "", page = parseInt(url.searchParams.get("page"), 10) || 1;
    if (!validKey(date)) return err("Date is not valid");
    let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    const id = randToken(6);
    await db.batch([
      db.prepare("INSERT INTO clips (id, img, date, page, created_at, ip) VALUES (?, ?, ?, ?, ?, ?)").bind(id, btoa(bin), date, Math.max(1, Math.min(200, page)), now(), ip),
      db.prepare("INSERT INTO clip_rate (ip, hour, n) VALUES (?, ?, 1) ON CONFLICT(ip, hour) DO UPDATE SET n = n + 1").bind(ip, hour),
      db.prepare("DELETE FROM clip_rate WHERE hour < ?").bind(hour - 2),
    ]);
    return json({ ok: true, id });
  }

  // e-paper వార్తల map - అందరికీ (login లేకుండా) చదవడానికి
  if (path === "/api/maps" && method === "GET") {
    const date = url.searchParams.get("date") || "";
    if (!validKey(date)) return err("Date is not valid");
    const r = await db.prepare("SELECT page, boxes FROM article_maps WHERE date = ?").bind(date).all();
    const pages = {}; let head = null;
    for (const x of r.results || []) { try { const v = JSON.parse(x.boxes); if (+x.page === 0) head = v[0] ? { ...v[0], src: "date" } : null; else pages[x.page] = v; } catch (e) {} }
    if (!head) { const d = await db.prepare("SELECT value FROM settings WHERE key = 'head_box'").first(); if (d) { try { head = { ...JSON.parse(d.value), src: "default" }; } catch (e) {} } }
    return json({ date, pages, head });
  }

  // Publish చేసిన పత్రికల జాబితా - అందరికీ
  if (path === "/api/editions" && method === "GET") {
    const kind = url.searchParams.get("kind") === "monthly" ? "monthly" : "daily";
    const r = await db.prepare("SELECT key FROM editions WHERE kind = ? AND published = 1").bind(kind).all();
    const keys = (r.results || []).map(x => x.key).filter(k => kindOf(k) === kind).sort((a, b) => sortKey(b).localeCompare(sortKey(a)));
    return json({ kind, keys });
  }

  if (path === "/api/login" && method === "POST") {
    const ip = req.headers.get("cf-connecting-ip") || "local";
    const f = await db.prepare("SELECT count, until FROM login_fail WHERE ip = ?").bind(ip).first();
    if (f && f.until > Date.now()) return err("Too many wrong passwords. Try again after 10 minutes.", 429);
    const b = await readJson(req);
    const username = cleanStr(b.username).toLowerCase(), password = String(b.password || "");
    const u = await db.prepare("SELECT * FROM users WHERE username = ?").bind(username).first();
    let ok = false;
    if (u && u.active) ok = safeEqual(await hashPassword(password, u.salt), u.pass_hash);
    else await hashPassword(password, "dummy-salt-value"); // సమయం ఒకేలా ఉండటానికి
    if (b.role && u && b.role !== u.role) ok = false;
    if (!ok) {
      const cnt = (f ? f.count : 0) + 1;
      await db.prepare("INSERT INTO login_fail (ip, count, until) VALUES (?, ?, ?) ON CONFLICT(ip) DO UPDATE SET count = excluded.count, until = excluded.until")
        .bind(ip, cnt >= 8 ? 0 : cnt, cnt >= 8 ? Date.now() + 10 * 60 * 1000 : 0).run();
      return err("Wrong User ID or Password", 401);
    }
    await db.prepare("DELETE FROM login_fail WHERE ip = ?").bind(ip).run();
    const token = randToken(32);
    await db.batch([
      db.prepare("DELETE FROM sessions WHERE expires < ?").bind(Date.now()),
      db.prepare("INSERT INTO sessions (token, user_id, expires) VALUES (?, ?, ?)").bind(token, u.id, Date.now() + SESSION_DAYS * 864e5),
    ]);
    return json({ ok: true, user: publicUser(u) }, 200, { "set-cookie": sessionCookie(token, SESSION_DAYS * 86400) });
  }

  if (path === "/api/logout" && method === "POST") {
    const t = getCookie(req, "sid");
    if (t) await db.prepare("DELETE FROM sessions WHERE token = ?").bind(t).run();
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0) });
  }

  // ఇక్కడి నుండి login తప్పనిసరి
  const me = await currentUser(req, db);
  if (!me) return err("Please log in", 401);
  const isAdmin = me.role === "admin";

  if (path === "/api/me" && method === "GET") return json({ user: publicUser(me) });

  if (path === "/api/me/password" && method === "PUT") {
    const b = await readJson(req);
    const u = await db.prepare("SELECT * FROM users WHERE id = ?").bind(me.id).first();
    if (!safeEqual(await hashPassword(String(b.old || ""), u.salt), u.pass_hash)) return err("Old password is wrong");
    if (String(b.new || "").length < 8) return err("New password must be at least 8 characters");
    const salt = randToken(16);
    await db.prepare("UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?").bind(await hashPassword(String(b.new), salt), salt, me.id).run();
    return json({ ok: true });
  }

  /* --- చందాదారుల చిరునామాలు --- */
  if (path.startsWith("/api/subscribers") && !isAdmin && (!me.district || !can(me, "subs"))) return err("No Addresses access", 403);
  if (path === "/api/subscribers" && method === "GET") {
    let sql = "SELECT * FROM subscribers", args = [];
    const where = [];
    if (!isAdmin) { where.push("district = ?"); args.push(me.district); }
    else if (url.searchParams.get("district")) { where.push("district = ?"); args.push(url.searchParams.get("district")); }
    if (where.length) sql += " WHERE " + where.join(" AND ");
    sql += " ORDER BY district, village, name";
    const r = await db.prepare(sql).bind(...args).all();
    return json({ items: r.results || [] });
  }
  if (path === "/api/subscribers" && method === "POST") {
    let s; try { s = cleanSubscriber(await readJson(req)); } catch (e) { return err(e.message); }
    if (!isAdmin) s.district = me.district;
    if (!s.district) return err("District is required");
    const r = await db.prepare(`INSERT INTO subscribers (district, name, designation, address, village, mandal, pin, phone, copies, start_date, end_date, amount, notes, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(s.district, s.name, s.designation, s.address, s.village, s.mandal, s.pin, s.phone, s.copies, s.start_date, s.end_date, s.amount, s.notes, me.id, now()).run();
    return json({ ok: true, id: r.meta && r.meta.last_row_id });
  }
  let m = path.match(/^\/api\/subscribers\/(\d+)$/);
  if (m) {
    const id = +m[1];
    const cur = await db.prepare("SELECT * FROM subscribers WHERE id = ?").bind(id).first();
    if (!cur) return err("Not found", 404);
    if (!isAdmin && cur.district !== me.district) return err("Not allowed", 403);
    if (method === "PUT") {
      let s; try { s = cleanSubscriber(await readJson(req)); } catch (e) { return err(e.message); }
      if (!isAdmin) s.district = me.district;
      if (!s.district) return err("District is required");
      await db.prepare(`UPDATE subscribers SET district=?, name=?, designation=?, address=?, village=?, mandal=?, pin=?, phone=?, copies=?, start_date=?, end_date=?, amount=?, notes=?, updated_at=? WHERE id=?`)
        .bind(s.district, s.name, s.designation, s.address, s.village, s.mandal, s.pin, s.phone, s.copies, s.start_date, s.end_date, s.amount, s.notes, now(), id).run();
      return json({ ok: true });
    }
    if (method === "DELETE") {
      if (!isAdmin) return err("Only the admin can delete", 403);
      await db.prepare("DELETE FROM subscribers WHERE id = ?").bind(id).run();
      return json({ ok: true });
    }
  }

  /* --- admin మాత్రమే --- */
  /* ---- Roll Call: Admin + users given "Roll Call access". TA register itself stays Admin only. ---- */
  if (path === "/api/rc" || path.startsWith("/api/rc/")) {
    if (!can(me, "statement")) return err("No Statement access", 403);
    if (path === "/api/rc" && method === "GET") {
      const r = await db.prepare("SELECT coll, id, data FROM ta_docs WHERE (coll = 'rollcall' AND id = 'state') OR (coll = 'store' AND id = 'members') OR (coll = 'entries' AND id LIKE 'rc!_%' ESCAPE '!')").all();
      const out = { state: null, members: [], ta: {} };
      for (const x of r.results || []) {
        const d = JSON.parse(x.data);
        if (x.coll === "rollcall") out.state = d;
        else if (x.coll === "store") out.members = (Array.isArray(d.list) ? d.list : []).map(m => ({ gno: m.gno, rank: m.rank || "", name: m.name || "" }));
        else out.ta[x.id] = d;
      }
      return json(out);
    }
    // Settings lock: a locked user opens Statement → Settings only with the settings password (or an admin password)
    if (path === "/api/rc/unlock" && method === "POST") {
      const ip = "unlock:" + (req.headers.get("cf-connecting-ip") || "x");
      const f = await db.prepare("SELECT count, until FROM login_fail WHERE ip = ?").bind(ip).first();
      if (f && f.until > Date.now()) return err("Too many wrong passwords. Try again after 10 minutes.", 429);
      const b = await readJson(req), pw = String(b.password || "");
      let ok = false;
      const st = await db.prepare("SELECT value FROM settings WHERE key = 'rc_lock_pass'").first();
      if (st && st.value) { const [salt, hash] = st.value.split(":"); ok = safeEqual(await hashPassword(pw, salt), hash); }
      if (!ok) {
        const admins = await db.prepare("SELECT pass_hash, salt FROM users WHERE role = 'admin' AND active = 1").all();
        for (const a of admins.results || []) if (safeEqual(await hashPassword(pw, a.salt), a.pass_hash)) { ok = true; break; }
      }
      if (!ok) {
        const n = (f ? f.count : 0) + 1;
        await db.prepare("INSERT INTO login_fail (ip, count, until) VALUES (?, ?, ?) ON CONFLICT(ip) DO UPDATE SET count = excluded.count, until = excluded.until").bind(ip, n, n >= 5 ? Date.now() + 600000 : 0).run();
        return err("Wrong password", 403);
      }
      await db.prepare("DELETE FROM login_fail WHERE ip = ?").bind(ip).run();
      await db.prepare("UPDATE sessions SET rc_unlocked = 1 WHERE token = ?").bind(me.token).run();
      return json({ ok: true });
    }
    if (path === "/api/rc/lock" && method === "POST") {
      await db.prepare("UPDATE sessions SET rc_unlocked = 0 WHERE token = ?").bind(me.token).run();
      return json({ ok: true });
    }
    if (path === "/api/rc/state" && method === "PUT") {
      const ct = req.headers.get("content-type") || "";
      if (!ct.includes("application/json")) return err("bad content type");
      const text = await req.text();
      if (text.length > 900000) return err("Data is too large", 413);
      let obj; try { obj = JSON.parse(text); } catch (e) { return err("JSON is not valid"); }
      if (!obj || typeof obj !== "object" || !Array.isArray(obj.members)) return err("JSON is not valid");
      if (!isAdmin && me.rc_lock && !me.rc_unlocked) {
        // settings are locked for this user: keep the saved settings, leave/duty types and teams as they are
        const old = await db.prepare("SELECT data FROM ta_docs WHERE coll = 'rollcall' AND id = 'state'").first();
        if (old) { const o = JSON.parse(old.data); ["settings", "types", "teams"].forEach(k => { if (o[k] !== undefined) obj[k] = o[k]; }); }
      }
      await db.prepare("INSERT INTO ta_docs (coll, id, data, updated_at) VALUES ('rollcall', 'state', ?, ?) ON CONFLICT(coll, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at").bind(JSON.stringify(obj), now()).run();
      return json({ ok: true });
    }
    const rm = path.match(/^\/api\/rc\/ta\/(rc_[A-Za-z0-9_-]{1,56})$/);
    if (rm && method === "PUT") {
      const b = await readJson(req);
      const ISO = /^\d{4}-\d{2}-\d{2}$/;
      if (!b || !/^[A-Z0-9]{1,5}$/.test(b.type || "") || !ISO.test(b.from || "") || !ISO.test(b.to || "") || !Array.isArray(b.gnos) || b.gnos.length > 300) return err("Entry is not valid");
      const doc = { type: b.type, from: b.from, to: b.to, place: cleanStr(b.place).slice(0, 120), nature: cleanStr(b.nature).slice(0, 120),
        gnos: b.gnos.map(g => String(g).replace(/[^0-9A-Za-z]/g, "").slice(0, 12)).filter(Boolean), createdAt: Number(b.createdAt) || 0, source: "rollcall" };
      await db.prepare("INSERT INTO ta_docs (coll, id, data, updated_at) VALUES ('entries', ?, ?, ?) ON CONFLICT(coll, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at").bind(rm[1], JSON.stringify(doc), now()).run();
      return json({ ok: true });
    }
    if (rm && method === "DELETE") {
      await db.prepare("DELETE FROM ta_docs WHERE coll = 'entries' AND id = ?").bind(rm[1]).run();
      return json({ ok: true });
    }
    return err("Not found", 404);
  }

const kp = k => kindOf(k) === "monthly" ? "monthly" : "epaper";
  // Crop పైన వచ్చే పత్రిక head (Admin Map లో "Select Head"). page 0 = ఈ తేదీకి; all = అన్ని రోజులకు default
  if (path === "/api/head" && method === "PUT") {
    const b = await readJson(req);
    const date = cleanStr(b.date);
    if (!validKey(date)) return err("Date is not valid");
    if (!can(me, kp(date))) return err("No access for this paper", 403);
    const n = v => Math.max(0, Math.min(1, Math.round(Number(v) * 10000) / 10000));
    let box = null;
    if (b.box) {
      box = { l: n(b.box.l), t: n(b.box.t), r: n(b.box.r), b: n(b.box.b) };
      if ([box.l, box.t, box.r, box.b].some(v => Number.isNaN(v)) || box.r - box.l < 0.05 || box.b - box.t < 0.01) return err("Head box is too small");
    }
    if (box) await db.prepare("INSERT INTO article_maps (date, page, boxes, updated_at) VALUES (?, 0, ?, ?) ON CONFLICT(date, page) DO UPDATE SET boxes = excluded.boxes, updated_at = excluded.updated_at").bind(date, JSON.stringify([box]), now()).run();
    else await db.prepare("DELETE FROM article_maps WHERE date = ? AND page = 0").bind(date).run();
    if (b.all) {
      if (box) await db.prepare("INSERT INTO settings (key, value) VALUES ('head_box', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(JSON.stringify(box)).run();
      else await db.prepare("DELETE FROM settings WHERE key = 'head_box'").run();
    }
    return json({ ok: true, head: box });
  }

  if (path === "/api/maps" && method === "PUT") {
    const b = await readJson(req);
    const date = cleanStr(b.date), page = parseInt(b.page, 10);
    if (!validKey(date) || !(page >= 1 && page <= 200)) return err("Date / page is not valid");
    if (!can(me, kp(date))) return err("No access for this paper", 403);
    if (!Array.isArray(b.boxes) || b.boxes.length > 80) return err("Boxes are not valid");
    const n = v => Math.max(0, Math.min(1, Math.round(Number(v) * 10000) / 10000));
    const boxes = [];
    for (const x of b.boxes) {
      const o = { l: n(x.l), t: n(x.t), r: n(x.r), b: n(x.b) };
      if ([o.l, o.t, o.r, o.b].some(v => Number.isNaN(v)) || o.r - o.l < 0.01 || o.b - o.t < 0.01) continue;
      if (typeof x.id === "string" && /^[a-z0-9]{4,10}$/.test(x.id)) o.id = x.id;
      // కొనసాగింపు: ఈ వార్త మిగతా భాగం వేరే పేజీలో ఏ డబ్బాలో ఉందో
      if (o.id && x.cont && typeof x.cont.id === "string" && /^[a-z0-9]{4,10}$/.test(x.cont.id)) {
        const cp = parseInt(x.cont.p, 10);
        if (cp >= 1 && cp <= 200 && cp !== page) o.cont = { p: cp, id: x.cont.id };
      }
      boxes.push(o);
    }
    if (!boxes.length) await db.prepare("DELETE FROM article_maps WHERE date = ? AND page = ?").bind(date, page).run();
    else await db.prepare("INSERT INTO article_maps (date, page, boxes, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(date, page) DO UPDATE SET boxes = excluded.boxes, updated_at = excluded.updated_at")
      .bind(date, page, JSON.stringify(boxes), now()).run();
    return json({ ok: true, saved: boxes.length });
  }

  // Publish / Unpublish (admin)
  if (path === "/api/editions" && method === "PUT") {
    const b = await readJson(req);
    const key = cleanStr(b.key), kind = kindOf(key);
    if (!kind || (b.kind && b.kind !== kind)) return err("Date is not valid");
    if (!can(me, kp(key))) return err("No access for this paper", 403);
    PUB_CACHE.delete(kind + "/" + key);
    if (b.published) await db.prepare("INSERT INTO editions (kind, key, published, published_at) VALUES (?, ?, 1, ?) ON CONFLICT(kind, key) DO UPDATE SET published = 1, published_at = excluded.published_at").bind(kind, key, now()).run();
    else await db.prepare("DELETE FROM editions WHERE kind = ? AND key = ?").bind(kind, key).run();
    return json({ ok: true, kind, key, published: !!b.published });
  }

  /* ---- TA register: Admin + units given "TA Register". data అంతా D1 ta_docs లో ---- */
  if ((path === "/api/ta/all" || path.startsWith("/api/ta/doc/")) && !can(me, "ta")) return err("No TA Register access", 403);
  if (path === "/api/ta/all" && method === "GET") {
    const r = await db.prepare("SELECT coll, id, data FROM ta_docs").all();
    return json({ docs: (r.results || []).map(x => ({ coll: x.coll, id: x.id, data: JSON.parse(x.data) })) });
  }
  const tm = path.match(/^\/api\/ta\/doc\/(store|entries|overrides|programme|rollcall)\/([A-Za-z0-9_-]{1,60})$/);
  if (tm && method === "PUT") {
    const ct = req.headers.get("content-type") || "";
    if (!ct.includes("application/json")) return err("bad content type");
    const text = await req.text();
    if (text.length > 900000) return err("Data is too large", 413);
    let obj; try { obj = JSON.parse(text); } catch (e) { return err("JSON is not valid"); }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return err("JSON is not valid");
    await db.prepare("INSERT INTO ta_docs (coll, id, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(coll, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at")
      .bind(tm[1], tm[2], JSON.stringify(obj), now()).run();
    return json({ ok: true });
  }
  if (tm && method === "DELETE") {
    await db.prepare("DELETE FROM ta_docs WHERE coll = ? AND id = ?").bind(tm[1], tm[2]).run();
    return json({ ok: true });
  }

  /* ---- E-Paper / Monthly upload for units: the GitHub token stays on the server ---- */
  if (path === "/api/gh") {
    const gp = String(url.searchParams.get("path") || "");
    const gm = gp.match(/^public\/epaper\/(papers|monthly)(?:\/(\d{2}-\d{2}-\d{4}|\d{2}-\d{4})\.pdf)?$/);
    if (!gm || (gm[2] && kindOf(gm[2]) !== (gm[1] === "papers" ? "daily" : "monthly"))) return err("Path is not allowed", 403);
    if (!can(me, gm[1] === "papers" ? "epaper" : "monthly")) return err("No access for this paper", 403);
    if (!["GET", "PUT", "DELETE"].includes(method) || (method !== "GET" && !gm[2])) return err("Not allowed", 405);
    const rows = await db.prepare("SELECT key, value FROM settings WHERE key IN ('gh_repo', 'gh_token')").all();
    const st = {}; for (const x of rows.results || []) st[x.key] = x.value;
    if (!st.gh_repo || !st.gh_token) return err("The Admin has not saved the GitHub connection yet");
    let body;
    if (method !== "GET") {
      const b = await readJson(req);
      body = JSON.stringify({ message: cleanStr(b.message) || (method === "PUT" ? "Upload " : "Delete ") + gm[2], ...(b.content ? { content: String(b.content) } : {}), ...(b.sha ? { sha: cleanStr(b.sha) } : {}) });
    }
    const r = await fetch("https://api.github.com/repos/" + st.gh_repo + "/contents/" + gp, { method, body,
      headers: { "Authorization": "Bearer " + st.gh_token, "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "telangana-suraksha-site", ...(body ? { "Content-Type": "application/json" } : {}) } });
    const text = await r.text();
    return new Response(text, { status: r.status === 401 || r.status === 403 ? 502 : r.status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  }

  /* ---- Book App (పుస్తక చందా): Admin sees every unit; a unit given "Book App" sees only its own members ---- */
  if (path === "/api/book" || path.startsWith("/api/book/")) {
    if (!can(me, "book")) return err("No Book App access", 403);
    const yr = new Date(Date.now() + 5.5 * 3600e3).getUTCFullYear();
    const BOOK_RANKS = ["PC", "HC", "ASI", "SI", "Inspector", "DSP and above"];
    const price = r => (r === "PC" || r === "HC") ? 300 : 380;
    const STAGES = ["pending", "processing", "sent", "delivered"];
    const unitsSql = `SELECT u.id, u.username, u.display_name, u.district, u.active, COALESCE(b.delivery_status, 'pending') AS delivery_status
        FROM users u LEFT JOIN book_units b ON b.unit_id = u.id WHERE u.role != 'admin' AND (',' || COALESCE(u.perms, '') || ',') LIKE '%,book,%'`;
    const cleanMember = (b, old) => {
      const o = {
        name: b.name !== undefined ? cleanStr(b.name).slice(0, 120) : old.name,
        phone: b.phone !== undefined ? cleanStr(b.phone).slice(0, 20) : old.phone,
        address: b.address !== undefined ? cleanStr(b.address) : (old.address || ""),
        rank: b.rank !== undefined ? cleanStr(b.rank) : old.rank,
        books: b.books !== undefined ? parseInt(b.books, 10) : old.books,
        sub_year: b.sub_year !== undefined ? parseInt(b.sub_year, 10) : old.sub_year,
      };
      if (!o.name) throw new Error("Name is required");
      if (!/^[0-9+\- ]{10,15}$/.test(o.phone || "")) throw new Error("Phone number is not valid");
      if (!BOOK_RANKS.includes(o.rank)) throw new Error("Rank is not valid");
      if (!(o.books >= 1 && o.books <= 999)) throw new Error("Books: 1 to 999");
      if (!(o.sub_year >= 2000 && o.sub_year <= 2100)) throw new Error("Year is not valid");
      o.amount = o.books * price(o.rank);
      return o;
    };
    const unitOf = async uid => await db.prepare(unitsSql + " AND u.id = ?").bind(uid).first();
    const memberFor = async id => {
      const mm = await db.prepare("SELECT * FROM book_members WHERE id = ?").bind(id).first();
      if (!mm) return [null, err("Not found", 404)];
      if (!isAdmin && mm.unit_id !== me.id) return [null, err("Not allowed", 403)];
      return [mm, null];
    };

    if (path === "/api/book/info" && method === "GET") {
      const units = isAdmin ? (await db.prepare(unitsSql + " ORDER BY u.district, u.display_name").all()).results || [] : [await unitOf(me.id)].filter(Boolean);
      return json({ year: yr, ranks: BOOK_RANKS, admin: isAdmin, units });
    }
    if (path === "/api/book/members" && method === "GET") {
      let q = "SELECT m.*, u.display_name AS unit_name, u.district AS unit_district FROM book_members m LEFT JOIN users u ON u.id = m.unit_id", a = [];
      if (!isAdmin) { q += " WHERE m.unit_id = ?"; a.push(me.id); }
      else if (url.searchParams.get("unit")) { q += " WHERE m.unit_id = ?"; a.push(+url.searchParams.get("unit")); }
      q += " ORDER BY m.id DESC";
      return json({ year: yr, items: (await db.prepare(q).bind(...a).all()).results || [] });
    }
    if (path === "/api/book/members" && method === "POST") {
      const b = await readJson(req);
      const uid = isAdmin ? parseInt(b.unit_id, 10) : me.id;
      const un = await unitOf(uid);
      if (!un) return err(isAdmin ? "Choose a unit (a unit with Book App ticked)" : "Your unit is not set for the Book App", 400);
      let o; try { o = cleanMember(b, {}); } catch (e) { return err(e.message); }
      const mx = await db.prepare("SELECT COUNT(*) AS c FROM book_members WHERE unit_id = ?").bind(uid).first();
      const code = un.username.toUpperCase() + "-" + String((mx ? mx.c : 0) + 1).padStart(4, "0");
      const r = await db.prepare(`INSERT INTO book_members (unit_id, code, name, phone, address, rank, books, sub_year, status, renewed_year, amount, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`).bind(uid, code, o.name, o.phone, o.address, o.rank, o.books, o.sub_year, o.sub_year === yr ? yr : null, o.amount, now(), now()).run();
      return json({ ok: true, id: r.meta && r.meta.last_row_id, code, amount: o.amount });
    }
    /* Excel upload: many members at once. A phone number already in the Book App (or twice in the file) is skipped and reported. */
    if (path === "/api/book/import" && method === "POST") {
      const b = await readJson(req);
      const rows = Array.isArray(b.rows) ? b.rows.slice(0, 3000) : [];
      if (!rows.length) return err("No rows to add");
      const unitCache = {};
      const getUnit = async uid => (uid in unitCache) ? unitCache[uid] : (unitCache[uid] = await unitOf(uid));
      const all = (await db.prepare("SELECT m.phone, m.name, m.unit_id, u.display_name AS un FROM book_members m LEFT JOIN users u ON u.id = m.unit_id").all()).results || [];
      const p10 = v => String(v || "").replace(/\D/g, "").slice(-10);
      const seen = {}; for (const x of all) if (p10(x.phone)) seen[p10(x.phone)] = { name: x.name, unit: x.unit_id === me.id || isAdmin ? (x.un || "") : "another unit" };
      const counts = {}, added = [], skipped = [], stmts = [];
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i] || {}, rowNo = parseInt(r.row, 10) || i + 2;
        const uid = isAdmin ? parseInt(r.unit_id || b.unit_id, 10) : me.id;
        const un = await getUnit(uid);
        if (!un) { skipped.push({ row: rowNo, name: cleanStr(r.name), reason: isAdmin ? "Unit not chosen / not a Book App unit" : "Your unit is not set for the Book App" }); continue; }
        let o; try { o = cleanMember({ ...r, sub_year: r.sub_year || yr, books: r.books || 1 }, {}); } catch (e) { skipped.push({ row: rowNo, name: cleanStr(r.name), reason: e.message }); continue; }
        const k = p10(o.phone);
        if (seen[k]) { skipped.push({ row: rowNo, name: o.name, reason: "Duplicate: phone " + o.phone + " is already " + seen[k].name + (seen[k].unit ? " (" + seen[k].unit + ")" : "") }); continue; }
        seen[k] = { name: o.name, unit: un.display_name || un.username };
        if (!(uid in counts)) counts[uid] = ((await db.prepare("SELECT COUNT(*) AS c FROM book_members WHERE unit_id = ?").bind(uid).first()) || { c: 0 }).c;
        const code = un.username.toUpperCase() + "-" + String(++counts[uid]).padStart(4, "0");
        stmts.push(db.prepare(`INSERT INTO book_members (unit_id, code, name, phone, address, rank, books, sub_year, status, renewed_year, amount, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`).bind(uid, code, o.name, o.phone, o.address, o.rank, o.books, o.sub_year, o.sub_year === yr ? yr : null, o.amount, now(), now()));
        added.push({ row: rowNo, name: o.name, code });
      }
      for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
      return json({ ok: true, added: added.length, addedRows: added, skipped });
    }
    const bm = path.match(/^\/api\/book\/members\/(\d+)(?:\/(renew|unsubscribe|reactivate|hold|unhold))?$/);
    if (bm) {
      const [cur, bad] = await memberFor(+bm[1]); if (bad) return bad;
      if (!bm[2] && method === "PUT") {
        let o; try { o = cleanMember(await readJson(req), cur); } catch (e) { return err(e.message); }
        await db.prepare("UPDATE book_members SET name=?, phone=?, address=?, rank=?, books=?, sub_year=?, amount=?, updated_at=? WHERE id=?")
          .bind(o.name, o.phone, o.address, o.rank, o.books, o.sub_year, o.amount, now(), cur.id).run();
        return json({ ok: true, amount: o.amount });
      }
      if (!bm[2] && method === "DELETE") {
        if (!isAdmin) return err("Only the Admin can delete", 403);
        await db.prepare("DELETE FROM book_members WHERE id = ?").bind(cur.id).run();
        return json({ ok: true });
      }
      if (bm[2] === "renew" && method === "POST") {
        const b = await readJson(req);
        let o; try { o = cleanMember({ books: b.books, rank: b.rank, sub_year: yr }, cur); } catch (e) { return err(e.message); }
        await db.prepare("UPDATE book_members SET books=?, rank=?, amount=?, renewed_year=?, sub_year=?, status='active', unsub_reason='', updated_at=? WHERE id=?")
          .bind(o.books, o.rank, o.amount, yr, yr, now(), cur.id).run();
        return json({ ok: true, amount: o.amount, year: yr });
      }
      if (bm[2] === "unsubscribe" && method === "POST") {
        const reason = cleanStr((await readJson(req)).reason).slice(0, 120);
        if (!reason) return err("Give the reason");
        await db.prepare("UPDATE book_members SET status='unsubscribed', unsub_reason=?, updated_at=? WHERE id=?").bind(reason, now(), cur.id).run();
        return json({ ok: true });
      }
      if (bm[2] === "hold" && method === "POST") {
        const b = await readJson(req), reason = cleanStr(b.reason).slice(0, 160), from = cleanStr(b.from), to = cleanStr(b.to);
        const okD = v => /^\d{4}-\d{2}-\d{2}$/.test(v);
        if (!reason) return err("Give the reason for hold");
        if (!okD(from) || !okD(to)) return err("Give From and To dates");
        if (to < from) return err("To date is before From date");
        await db.prepare("UPDATE book_members SET hold_reason=?, hold_from=?, hold_to=?, updated_at=? WHERE id=?").bind(reason, from, to, now(), cur.id).run();
        return json({ ok: true });
      }
      if (bm[2] === "unhold" && method === "POST") {
        await db.prepare("UPDATE book_members SET hold_reason=NULL, hold_from=NULL, hold_to=NULL, updated_at=? WHERE id=?").bind(now(), cur.id).run();
        return json({ ok: true });
      }
      if (bm[2] === "reactivate" && method === "POST") {
        await db.prepare("UPDATE book_members SET status='active', unsub_reason='', updated_at=? WHERE id=?").bind(now(), cur.id).run();
        return json({ ok: true });
      }
      return err("Not found", 404);
    }
    if (path === "/api/book/delivery" && method === "PUT") {
      if (!isAdmin) return err("Only the Admin can change delivery", 403);
      const b = await readJson(req), uid = parseInt(b.unit_id, 10), stt = String(b.status || "");
      if (!STAGES.includes(stt)) return err("Status is not valid");
      if (!(await unitOf(uid))) return err("Unit not found", 404);
      await db.prepare("INSERT INTO book_units (unit_id, delivery_status) VALUES (?, ?) ON CONFLICT(unit_id) DO UPDATE SET delivery_status = excluded.delivery_status").bind(uid, stt).run();
      return json({ ok: true });
    }
    return err("Not found", 404);
  }

  if (!isAdmin) return err("Not allowed", 403);

  if (path === "/api/rc-lock-pass" && method === "GET") {
    const st = await db.prepare("SELECT value FROM settings WHERE key = 'rc_lock_pass'").first();
    return json({ set: !!(st && st.value) });
  }
  if (path === "/api/rc-lock-pass" && method === "PUT") {
    const b = await readJson(req), pw = String(b.password || "");
    if (!pw) { await db.prepare("DELETE FROM settings WHERE key = 'rc_lock_pass'").run(); return json({ ok: true, set: false }); }
    if (pw.length < 4) return err("Settings password: at least 4 characters");
    const salt = randToken(16);
    await db.prepare("INSERT INTO settings (key, value) VALUES ('rc_lock_pass', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(salt + ":" + await hashPassword(pw, salt)).run();
    return json({ ok: true, set: true });
  }
  if (path === "/api/users" && method === "GET") {
    const r = await db.prepare(`SELECT u.id, u.username, u.display_name, u.district, u.role, u.active, u.rollcall, u.rc_lock, u.perms, u.created_at,
        (SELECT COUNT(*) FROM subscribers s WHERE s.district = u.district) AS entries
        FROM users u ORDER BY u.role, u.district, u.username`).all();
    return json({ items: (r.results || []).map(u => ({ ...u, perms: permsOf(u) })) });
  }
  if (path === "/api/users" && method === "POST") {
    const b = await readJson(req);
    const username = cleanStr(b.username).toLowerCase(), password = String(b.password || ""), district = cleanStr(b.district), display = cleanStr(b.display_name);
    if (!USERNAME_RE.test(username)) return err("User ID: 3-30 characters (a-z, 0-9, _ . -), no spaces");
    const perms = Array.isArray(b.perms) ? cleanPerms(b.perms) : [district ? "subs" : "", b.rollcall ? "statement" : ""].filter(Boolean);
    const rc = perms.includes("statement") ? 1 : 0;
    if (!perms.length) return err("Tick at least one thing this unit can open");
    if (perms.includes("subs") && !district) return err("District name is required for Addresses");
    if (password.length < 6) return err("Password must be at least 6 characters");
    const ex = await db.prepare("SELECT id FROM users WHERE username = ?").bind(username).first();
    if (ex) return err("This User ID already exists");
    const salt = randToken(16);
    await db.prepare("INSERT INTO users (username, display_name, district, role, pass_hash, salt, active, created_at, rollcall, rc_lock, perms) VALUES (?, ?, ?, 'user', ?, ?, 1, ?, ?, ?, ?)")
      .bind(username, display || district || username, district, await hashPassword(password, salt), salt, now(), rc, rc && b.rc_lock ? 1 : 0, perms.join(",")).run();
    return json({ ok: true });
  }
  m = path.match(/^\/api\/users\/(\d+)$/);
  if (m) {
    const id = +m[1];
    const u = await db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first();
    if (!u) return err("Not found", 404);
    if (method === "PUT") {
      const b = await readJson(req);
      if (b.password !== undefined) {
        if (String(b.password).length < 6) return err("Password must be at least 6 characters");
        const salt = randToken(16);
        await db.batch([
          db.prepare("UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?").bind(await hashPassword(String(b.password), salt), salt, id),
          db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id),
        ]);
      }
      if (b.perms !== undefined && u.role !== "admin") {
        const perms = cleanPerms(b.perms), district = b.district !== undefined ? cleanStr(b.district) : (u.district || "");
        if (!perms.length) return err("Tick at least one thing this unit can open");
        if (perms.includes("subs") && !district) return err("District name is required for Addresses");
        await db.prepare("UPDATE users SET perms = ?, rollcall = ?, district = ?, display_name = COALESCE(NULLIF(?, ''), display_name) WHERE id = ?")
          .bind(perms.join(","), perms.includes("statement") ? 1 : 0, district, cleanStr(b.display_name), id).run();
      } else if (b.rollcall !== undefined && u.role !== "admin") {
        const perms = permsOf(u).filter(x => x !== "statement").concat(b.rollcall ? ["statement"] : []);
        await db.prepare("UPDATE users SET rollcall = ?, perms = ? WHERE id = ?").bind(b.rollcall ? 1 : 0, cleanPerms(perms).join(","), id).run();
      }
      if (b.rc_lock !== undefined && u.role !== "admin") {
        await db.batch([db.prepare("UPDATE users SET rc_lock = ? WHERE id = ?").bind(b.rc_lock ? 1 : 0, id),
          db.prepare("UPDATE sessions SET rc_unlocked = 0 WHERE user_id = ?").bind(id)]);
      }
      if (b.active !== undefined && u.role !== "admin") {
        await db.prepare("UPDATE users SET active = ? WHERE id = ?").bind(b.active ? 1 : 0, id).run();
        if (!b.active) await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id).run();
      }
      return json({ ok: true });
    }
    if (method === "DELETE") {
      if (u.role === "admin") return err("The admin cannot be deleted", 400);
      await db.batch([db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id), db.prepare("DELETE FROM users WHERE id = ?").bind(id)]);
      return json({ ok: true });
    }
  }

  /* ---- backups (Admin) ---- */
  if (path === "/api/backups" && method === "GET") {
    const r = await db.prepare("SELECT id, at, size FROM backups ORDER BY id DESC LIMIT 120").all();
    return json({ items: r.results || [] });
  }
  if (path === "/api/backups/now" && method === "GET") {
    return new Response(await snapshotJson(db), { headers: { "content-type": "application/json; charset=utf-8", "content-disposition": 'attachment; filename="Suraksha-Backup-' + now().slice(0, 19).replace(/[:T]/g, "-") + '.json"', "cache-control": "no-store" } });
  }
  m = path.match(/^\/api\/backups\/(\d+)$/);
  if (m && method === "GET") {
    const row = await db.prepare("SELECT at, data FROM backups WHERE id = ?").bind(+m[1]).first();
    if (!row) return err("Not found", 404);
    return new Response(await gunzip(row.data), { headers: { "content-type": "application/json; charset=utf-8", "content-disposition": 'attachment; filename="Suraksha-Backup-' + row.at.slice(0, 19).replace(/[:T]/g, "-") + '.json"', "cache-control": "no-store" } });
  }
  m = path.match(/^\/api\/backups\/(\d+)\/restore$/);
  if (m && method === "POST") {
    const row = await db.prepare("SELECT at, data FROM backups WHERE id = ?").bind(+m[1]).first();
    if (!row) return err("Not found", 404);
    const snap = JSON.parse(await gunzip(row.data));
    await backupNow(db, true);                       // keep today's data as a copy first
    const stmts = [];
    for (const t of BK_TABLES) {
      if (!snap[t]) continue;   // an older copy without this table: leave today's data in it
      stmts.push(db.prepare("DELETE FROM " + t));
      for (const r of snap[t] || []) {
        const cols = Object.keys(r).filter(c => /^[a-z_]+$/.test(c));
        stmts.push(db.prepare("INSERT INTO " + t + " (" + cols.join(", ") + ") VALUES (" + cols.map(() => "?").join(", ") + ")").bind(...cols.map(c => r[c])));
      }
    }
    for (let i = 0; i < stmts.length; i += 400) await db.batch(stmts.slice(i, i + 400));
    return json({ ok: true, at: row.at });
  }

  if (path === "/api/settings" && method === "GET") {
    const r = await db.prepare("SELECT key, value FROM settings").all();
    const o = {}; for (const x of r.results || []) o[x.key] = x.value;
    return json(o);
  }
  if (path === "/api/settings" && method === "PUT") {
    const b = await readJson(req);
    const allowed = ["epaper_upload_url", "gh_repo", "gh_token"];
    for (const k of allowed) if (b[k] !== undefined) {
      const v = cleanStr(b[k]);
      if (k === "epaper_upload_url" && v && !/^https:\/\//.test(v)) return err("Link must start with https://");
      if (k === "gh_repo" && v && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(v)) return err("Repository must look like owner/repository");
      if (k === "gh_token" && v && !/^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(v)) return err("Token is not valid (it starts with github_pat_)");
      await db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, v).run();
    }
    return json({ ok: true });
  }

  return err("Not found", 404);
}

/* ---------- share చేసిన వార్త పేజీ: /c/<id> (WhatsApp / Facebook preview లో image) ---------- */
const escHtml = v => String(v == null ? "" : v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
async function notFound(req, env, url) {
  const r = await env.ASSETS.fetch(new Request(new URL("/404.html", url), req));
  return new Response(r.body, { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
}
async function handleClip(req, env, url) {
  const m = url.pathname.match(/^\/c\/([0-9a-f]{12})(\.jpg)?$/);
  if (!m || !env.DB) return notFound(req, env, url);
  await ensureSchema(env.DB);
  const row = await env.DB.prepare("SELECT id, img, date, page FROM clips WHERE id = ?").bind(m[1]).first();
  if (!row) return notFound(req, env, url);
  if (m[2]) {
    const bin = atob(row.img), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return new Response(out, { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=31536000, immutable" } });
  }
  const img = url.origin + "/c/" + row.id + ".jpg";
  const monthly = MONTHLY_RE.test(row.date);
  const full = url.origin + (monthly ? "/masapatrika/" : "/epaper/") + "?date=" + encodeURIComponent(row.date) + "&page=" + row.page;
  const title = (monthly ? "Telangana Suraksha Monthly - " : "Telangana Suraksha E-Paper - ") + row.date;
  const html = `<!DOCTYPE html><html lang="te"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escHtml(title)}</title>
<meta property="og:type" content="article"><meta property="og:site_name" content="Telangana Suraksha">
<meta property="og:title" content="${escHtml(title)}"><meta property="og:description" content="Click to read the full paper">
<meta property="og:image" content="${escHtml(img)}"><meta property="og:url" content="${escHtml(url.origin + url.pathname)}">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${escHtml(img)}"><meta name="twitter:title" content="${escHtml(title)}">
<link rel="icon" href="/logo.jpg"><link href="https://fonts.googleapis.com/css2?family=Mandali&display=swap" rel="stylesheet">
<style>body{margin:0;background:#eef0f4;font-family:Mandali,"Noto Sans Telugu",sans-serif;text-align:center;color:#1c1d22}
.w{max-width:820px;margin:0 auto;padding:14px}img.c{width:100%;height:auto;border-radius:8px;box-shadow:0 4px 18px rgba(0,0,0,.15);background:#fff}
a.b{display:inline-block;margin:16px 6px 6px;padding:13px 24px;border-radius:999px;background:#c8102e;color:#fff;font-weight:bold;font-size:18px;text-decoration:none}
a.h{background:#2f3a8f}</style></head><body><div class="w">
<img class="c" src="${escHtml(img)}" alt="${escHtml(title)}">
<div><a class="b" href="${escHtml(full)}">Read the full paper</a><a class="b h" href="/">🏠 Home</a></div></div></body></html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=3600" } });
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/") && req.method !== "GET" && BK_PATHS.test(url.pathname)) {
      let res;
      try { res = await handleApi(req, env, url); }
      catch (e) { return err(e && e.message === "bad content type" ? "Bad request" : "Server problem: " + (e && e.message || e), e && e.message === "bad content type" ? 400 : 500); }
      if (res.ok && env.DB) {
        const job = scheduleBackup(env.DB);
        if (ctx && ctx.waitUntil) ctx.waitUntil(job); else await job;
      }
      return res;
    }
    if (url.pathname.startsWith("/c/")) {
      try { return await handleClip(req, env, url); } catch (e) { return new Response("Server error", { status: 500 }); }
    }
    if (url.pathname.startsWith("/api/")) {
      try { return await handleApi(req, env, url); }
      catch (e) { return err(e && e.message === "bad content type" ? "Bad request" : "Server problem: " + (e && e.message || e), e && e.message === "bad content type" ? 400 : 500); }
    }
    // PDF లు: Publish చేసినవి అందరికీ, Publish కానివి Admin కి మాత్రమే
    const pm = url.pathname.match(/^\/epaper\/(papers|monthly)\/(\d{2}-\d{2}-\d{4}|\d{2}-\d{4})\.pdf$/);
    if (pm) {
      try {
        const kind = pm[1] === "papers" ? "daily" : "monthly";
        if (kindOf(pm[2]) !== kind || !env.DB) return notFound(req, env, url);
        await ensureSchema(env.DB);
        const pub = await isPublished(env.DB, kind, pm[2]);
        if (!pub) {
          const me = await currentUser(req, env.DB);
          if (!me || me.role !== "admin") return notFound(req, env, url);
        }
        const r = await env.ASSETS.fetch(req);
        const h = new Headers(r.headers); h.set("cache-control", pub ? "public, max-age=900, stale-while-revalidate=86400" : "private, no-store");
        return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
      } catch (e) { return new Response("Server error", { status: 500 }); }
    }
    if (url.pathname.startsWith("/epaper/papers/") || url.pathname.startsWith("/epaper/monthly/")) return notFound(req, env, url);
    // మాసపత్రిక: అదే e-paper పేజీ, నెలల వారీగా
    if (url.pathname === "/masapatrika") return Response.redirect(url.origin + "/masapatrika/" + url.search, 301);
    if (url.pathname === "/masapatrika/" || url.pathname === "/masapatrika/index.html") {
      const r = await env.ASSETS.fetch(new Request(new URL("/epaper/", url), { headers: req.headers }));
      if (!r.ok) return r;
      let html = await r.text();
      html = html.replace("<head>", '<head>\n<base href="/epaper/"><script>window.EP_KIND="monthly";</script>');
      return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" } });
    }
    return env.ASSETS.fetch(req);
  },
};
