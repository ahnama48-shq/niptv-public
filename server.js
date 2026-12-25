const express = require("express");
const Database = process.env.TURSO_DATABASE_URL
  ? require("libsql")
  : require("better-sqlite3");
const crypto = require("crypto");
const zlib = require("zlib");
const path = require("path");
const fs = require("fs");
const multer = require("multer");

const app = express();
app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ limit: '100mb', extended: true }));

app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ limit: '100mb', extended: true }));
const PORT = Number(process.env.PORT || 3000);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "nuhi2026";
const TRIAL_DAYS = 7;

const IS_RAILWAY = Boolean(
  process.env.RAILWAY_ENVIRONMENT ||
  process.env.RAILWAY_PROJECT_ID
);

const DATA_DIR = process.env.DATA_DIR ||
  (IS_RAILWAY ? "/data" : path.join(__dirname, "data"));

const PLAYLIST_DIR = path.join(DATA_DIR, "playlists");
const DB_PATH = process.env.DB_PATH ||
  path.join(DATA_DIR, "nuhi-iptv.sqlite");

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(PLAYLIST_DIR, { recursive: true });
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const KEY = Buffer.from(
  process.env.APP_ENCRYPTION_KEY || "",
  "base64"
);

if (KEY.length !== 32) {
  console.error("APP_ENCRYPTION_KEY must contain 32 base64-encoded bytes.");
  process.exit(1);
}

const tursoUrl = (process.env.TURSO_DATABASE_URL || "").replace(/^[^a-zA-Z]+/, "").trim();
const tursoToken = (process.env.TURSO_AUTH_TOKEN || "").trim();
if (tursoUrl) {
  console.log("Connecting to Turso DB:", tursoUrl);
}
const db = tursoUrl
  ? new Database(tursoUrl, { authToken: tursoToken })
  : new Database(DB_PATH);
if (!tursoUrl) db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

app.use((req,res,next)=>{res.setHeader("Access-Control-Allow-Origin","*");res.setHeader("Access-Control-Allow-Methods","GET,POST,DELETE,OPTIONS");res.setHeader("Access-Control-Allow-Headers","Content-Type,x-admin-password");if(req.method==="OPTIONS")return res.sendStatus(204);next();});
app.use(express.json({ limit: "100mb" }));
app.use('/libs/hls', express.static(path.join(__dirname, 'node_modules/hls.js/dist')));
app.use('/libs/mpegts', express.static(path.join(__dirname, 'node_modules/mpegts.js/dist')));
app.use(express.static(path.join(__dirname, "public")));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024, files: 1 }
});

db.exec(`
CREATE TABLE IF NOT EXISTS mac_devices (
  mac TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'trial',
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mac_playlists (
  mac TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  label TEXT NOT NULL,
  secret TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY(mac) REFERENCES mac_devices(mac) ON DELETE CASCADE
);
`);

function normalizeMac(raw) {
  const clean = String(raw || "").trim().toUpperCase().replace(/[^0-9A-F]/g, "");
  return clean.length === 12 ? clean.match(/.{1,2}/g).join(":") : "";
}

function getDeviceStatus(d) {
  if (!d) return { active: false, status: "unregistered" };
  if (d.status === "blocked") return { active: false, status: "blocked", expiresAt: d.expires_at };
  if (d.status === "lifetime") return { active: true, status: "lifetime", expiresAt: null };
  return (d.expires_at && d.expires_at > Date.now())
    ? { active: true, status: d.status, expiresAt: d.expires_at }
    : { active: false, status: "expired", expiresAt: d.expires_at };
}

function encrypt(val) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", KEY, iv);
  const data = Buffer.concat([c.update(JSON.stringify(val), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString("base64");
}

function decrypt(val) {
  const b = Buffer.from(val, "base64");
  const d = crypto.createDecipheriv("aes-256-gcm", KEY, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8"));
}

function validHttpUrl(v) {
  try { return ["http:", "https:"].includes(new URL(v).protocol); } catch { return false; }
}

function requireAdmin(req, res, next) {
  return (req.headers["x-admin-password"] || "") === ADMIN_PASSWORD
    ? next()
    : res.status(401).json({ error: "Invalid password" });
}

app.get("/", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
app.get("/admin", (req, res) => res.sendFile(path.join(__dirname, "public", "admin.html")));

app.post("/api/portal/playlist", (req, res) => {
  const b = req.body || {}, mac = normalizeMac(b.mac);
  if (!mac) return res.status(400).json({ error: "Invalid MAC Address" });
  const now = Date.now();
  if (!db.prepare("SELECT mac FROM mac_devices WHERE mac=?").get(mac)) {
    db.prepare("INSERT INTO mac_devices(mac,status,expires_at,created_at,last_seen) VALUES(?,'trial',?,?,?)")
      .run(mac, now + TRIAL_DAYS * 86400000, now, now);
  }
  let secret;
  if (b.mode === "m3u") {
    if (!validHttpUrl(b.url)) return res.status(400).json({ error: "Invalid M3U URL" });
    secret = { url: String(b.url).trim() };
  } else if (b.mode === "xtream") {
    if (!validHttpUrl(b.server) || !b.username || !b.password) {
      return res.status(400).json({ error: "All Xtream fields required" });
    }
    secret = {
      server: String(b.server).trim().replace(/\/+$/, ""),
      username: String(b.username).trim(),
      password: String(b.password).trim()
    };
  } else {
    return res.status(400).json({ error: "Unsupported mode" });
  }

  db.prepare(`
    INSERT INTO mac_playlists(mac,mode,label,secret,updated_at) VALUES(?,?,?,?,?)
    ON CONFLICT(mac) DO UPDATE SET mode=excluded.mode,label=excluded.label,secret=excluded.secret,updated_at=excluded.updated_at
  `).run(mac, b.mode, String(b.label || "My Playlist").slice(0, 80), encrypt(secret), now);

  res.json({ saved: true, mac });
});

app.post("/api/portal/playlist/upload", upload.single("playlist"), async (req, res) => {
  try {
    const mac = normalizeMac(req.body.mac);
    if (!mac || !req.file) return res.status(400).json({ error: "MAC and file required" });
    const now = Date.now();
    if (!db.prepare("SELECT mac FROM mac_devices WHERE mac=?").get(mac)) {
      db.prepare("INSERT INTO mac_devices(mac,status,expires_at,created_at,last_seen) VALUES(?,'trial',?,?,?)")
        .run(mac, now + TRIAL_DAYS * 86400000, now, now);
    }
    const ext = path.extname(req.file.originalname).toLowerCase();
    if (![".m3u", ".m3u8", ".txt"].includes(ext)) return res.status(400).json({ error: "Only M3U/M3U8/TXT" });
    const fileName = crypto.randomBytes(24).toString("hex") + ext;
    const fileData = zlib.gzipSync(req.file.buffer).toString("base64");
    db.prepare(`
      INSERT INTO mac_playlists(mac,mode,label,secret,updated_at) VALUES(?,?,?,?,?)
      ON CONFLICT(mac) DO UPDATE SET mode=excluded.mode,label=excluded.label,secret=excluded.secret,updated_at=excluded.updated_at
    `).run(mac, "file", String(req.body.label || req.file.originalname).slice(0, 80), encrypt({ fileName, fileData }), now);
    res.json({ saved: true, mac });
  } catch {
    res.status(500).json({ error: "Upload failed" });
  }
});

app.post("/api/portal/playlist/delete", (req, res) => {
  const mac = normalizeMac(req.body?.mac);
  if (!mac) return res.status(400).json({ error: "Invalid MAC" });
  db.prepare("DELETE FROM mac_playlists WHERE mac=?").run(mac);
  res.json({ deleted: true, mac });
});

app.get("/api/device/:mac/config", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const mac = normalizeMac(req.params.mac);
  if (!mac) return res.status(400).json({ error: "Invalid MAC" });
  const now = Date.now();
  let dev = db.prepare("SELECT * FROM mac_devices WHERE mac=?").get(mac);
  if (!dev) {
    db.prepare("INSERT INTO mac_devices(mac,status,expires_at,created_at,last_seen) VALUES(?,'trial',?,?,?)")
      .run(mac, now + TRIAL_DAYS * 86400000, now, now);
    dev = db.prepare("SELECT * FROM mac_devices WHERE mac=?").get(mac);
  } else {
    db.prepare("UPDATE mac_devices SET last_seen=? WHERE mac=?").run(now, mac);
  }

  const st = getDeviceStatus(dev);
  if (!st.active) return res.json({ mac, active: false, status: st.status, config: null });
  const p = db.prepare("SELECT mode,label,secret,updated_at FROM mac_playlists WHERE mac=?").get(mac);
  if (!p) return res.json({ mac, active: true, status: st.status, config: null });

  const secret = decrypt(p.secret);
  const config = { mode: p.mode, label: p.label, updatedAt: p.updated_at };
  config.playlistUrl = `/api/device/${encodeURIComponent(mac)}/playlist`;
  
  res.json({ mac, active: true, status: st.status, config });
});

app.get("/api/device/:mac/playlist", async (req, res) => {
  const mac = normalizeMac(req.params.mac);
  const dev = db.prepare("SELECT * FROM mac_devices WHERE mac=?").get(mac);
  if (!getDeviceStatus(dev).active) return res.status(403).json({ error: "Expired" });
  const p = db.prepare("SELECT mode,secret FROM mac_playlists WHERE mac=?").get(mac);
  if (!p) return res.status(404).json({ error: "Not found" });

  res.setHeader("Cache-Control", "no-store");
  res.type("text/plain");

  try {
    const secret = decrypt(p.secret);
    if (p.mode === "file") {
      if (secret.fileData) { try { return res.send(zlib.gunzipSync(Buffer.from(secret.fileData, "base64")).toString("utf8")); } catch { return res.send(secret.fileData); } }
      const fp = path.join(PLAYLIST_DIR, path.basename(secret.fileName));
      if (fs.existsSync(fp)) return res.sendFile(fp);
      return res.status(404).send("Playlist file expired, please re-upload once");
    }
    if (p.mode === "m3u") {
      let r = await fetch(secret.url, { headers: { "User-Agent": "IPTVSmartersPro" }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) {
        r = await fetch(secret.url, { signal: AbortSignal.timeout(30000) });
      }
      if (!r.ok) return res.status(502).send("Upstream M3U error: " + r.status);
      return res.send(await r.text());
    }
    if (p.mode === "xtream") {
      const srv = secret.server.replace(/\/+$/, "");
      const u = `${srv}/get.php?username=${encodeURIComponent(secret.username)}&password=${encodeURIComponent(secret.password)}&type=m3u_plus&output=ts`;
      const r = await fetch(u, { headers: { "User-Agent": "VLC/3.0.18 LibVLC/3.0.18" } });
      if (!r.ok) return res.status(502).send("Upstream Xtream error: " + r.status);
      return res.send(await r.text());
    }
  } catch (e) {
    res.status(500).send("Proxy error: " + e.message);
  }
});


app.get("/api/admin/devices", requireAdmin, (req, res) => {
  const rows = db.prepare("SELECT d.*, p.label AS playlist_label FROM mac_devices d LEFT JOIN mac_playlists p ON d.mac = p.mac ORDER BY d.last_seen DESC").all();
  res.json({ devices: rows.map(r => ({ ...r, computed: getDeviceStatus(r) })) });
});

app.post("/api/admin/activate", requireAdmin, (req, res) => {
  const mac = normalizeMac(req.body?.mac), plan = req.body?.plan, now = Date.now();
  if (!mac) return res.status(400).json({ error: "Invalid MAC" });
  if (!db.prepare("SELECT mac FROM mac_devices WHERE mac=?").get(mac)) {
    db.prepare("INSERT INTO mac_devices(mac,status,expires_at,created_at,last_seen) VALUES(?,'trial',?,?,?)").run(mac, now, now, now);
  }
  if (plan === "lifetime") db.prepare("UPDATE mac_devices SET status='lifetime', expires_at=NULL WHERE mac=?").run(mac);
  else if (plan === "1year") db.prepare("UPDATE mac_devices SET status='active', expires_at=? WHERE mac=?").run(now + 365 * 86400000, mac);
  else if (plan === "block") db.prepare("UPDATE mac_devices SET status='blocked' WHERE mac=?").run(mac);
  else if (plan === "reset") db.prepare("UPDATE mac_devices SET status='trial', expires_at=? WHERE mac=?").run(now, mac);
  res.json({ ok: true });
});

app.post("/api/admin/delete", requireAdmin, async (req, res) => {
  const mac = normalizeMac(req.body?.mac);
  if (!mac) return res.status(400).json({ error: "Invalid MAC" });
  try {
    const playlist = db.prepare("SELECT mode, secret FROM mac_playlists WHERE mac=?").get(mac);
    if (playlist && playlist.mode === "file") {
      try {
        const secret = decrypt(playlist.secret);
        if (secret && secret.fileName) {
          const fp = path.join(PLAYLIST_DIR, path.basename(secret.fileName));
          if (fs.existsSync(fp)) await fs.promises.unlink(fp);
        }
      } catch {}
    }
    db.prepare("DELETE FROM mac_devices WHERE mac=?").run(mac);
    res.json({ ok: true, mac });
  } catch (e) {
    res.status(500).json({ error: "Delete failed" });
  }
});

app.post("/api/admin/delete", requireAdmin, async (req, res) => {
  const mac = normalizeMac(req.body?.mac);
  if (!mac) return res.status(400).json({ error: "Invalid MAC" });
  try {
    const playlist = db.prepare("SELECT mode, secret FROM mac_playlists WHERE mac=?").get(mac);
    if (playlist && playlist.mode === "file") {
      try {
        const secret = decrypt(playlist.secret);
        if (secret && secret.fileName) {
          const fp = path.join(PLAYLIST_DIR, path.basename(secret.fileName));
          if (fs.existsSync(fp)) await fs.promises.unlink(fp);
        }
      } catch {}
    }
    db.prepare("DELETE FROM mac_devices WHERE mac=?").run(mac);
    res.json({ ok: true, mac });
  } catch (e) {
    res.status(500).json({ error: "Delete failed" });
  }
});

app.get("/api/admin/backup-db", requireAdmin, async (req, res) => {
  try {
    const tmpBackup = path.join(DATA_DIR, "backup-export-" + Date.now() + ".sqlite");
    await db.backup(tmpBackup);
    res.download(tmpBackup, "NIPTV-Clients-" + new Date().toISOString().slice(0, 10) + ".sqlite", () => {
      try { if (fs.existsSync(tmpBackup)) fs.unlinkSync(tmpBackup); } catch {}
    });
  } catch (e) {
    res.status(500).json({ error: "Backup failed: " + e.message });
  }
});

app.get("/health", (req, res) => res.json({ ok: true }));

// === UNIVERSAL REMUX STREAM FOR ANDROID / LDPLAYER (/api/remux) ===
const { spawn } = require("child_process");
let ffmpegPath = null;
try { ffmpegPath = require("ffmpeg-static"); } catch (e) {}

app.get("/api/remux", (req, res) => {
  const targetUrl = req.query.url;
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    return res.status(400).send("Invalid URL");
  }
  if (!ffmpegPath) {
    return res.redirect("/api/stream?url=" + encodeURIComponent(targetUrl));
  }

  res.setHeader("Content-Type", "video/mp4");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store");

  const ff = spawn(ffmpegPath, [
    "-user_agent", "VLC/3.0.18 LibVLC/3.0.18",
    "-reconnect", "1",
    "-reconnect_streamed", "1",
    "-reconnect_delay_max", "2",
    "-i", targetUrl,
    "-c:v", "copy",
    "-c:a", "aac",
    "-b:a", "128k",
    "-ac", "2",
    "-movflags", "frag_keyframe+empty_moov+default_base_moof",
    "-f", "mp4",
    "pipe:1"
  ], { stdio: ["ignore", "pipe", "ignore"] });

  ff.stdout.pipe(res);
  req.on("close", () => { try { ff.kill("SIGKILL"); } catch {} });
  ff.on("error", () => { if (!res.headersSent) res.status(502).end(); });
});
// ==========================================
// 1. rruga e re e fshirjes (delete) pËr portalin tuaj
// ==========================================
app.post("/api/portal/playlist/delete", async (req, res) => {
  const mac = normalizeMac(req.body?.mac);
  if (!mac) return res.status(400).json({ error: "Invalid MAC" });

  try {
    // Kontrollojmë nëse kjo pajisje ka një skedar të ruajtur në disk
    const playlist = db.prepare("SELECT mode, secret FROM mac_playlists WHERE mac=?").get(mac);
    
    if (playlist && playlist.mode === "file") {
      try {
        const secret = decrypt(playlist.secret);
        if (secret && secret.fileName) {
          const shteguSkedarit = path.join(PLAYLIST_DIR, secret.fileName);
          
          // Fshijmë skedarin fizik nga disku i Railway nëse ekziston
          if (fs.existsSync(shteguSkedarit)) {
            await fs.promises.unlink(shteguSkedarit);
            console.log(`U fshi skedari fizik për MAC: ${mac}`);
          }
        }
      } catch (encryptErr) {
        console.error("Gabim gjatë dekriptimit ose fshirjes së skedarit:", encryptErr);
      }
    }

    // Fshijmë rreshtin nga baza e të dhënave SQLite
    db.prepare("DELETE FROM mac_playlists WHERE mac=?").run(mac);
    res.json({ deleted: true, mac });
  } catch (globalErr) {
    console.error(globalErr);
    res.status(500).json({ error: "Fshirja dështoi në server." });
  }
});

// ==========================================
// 2. rruga e konfigurimit tË pajisjes (e plotËsuar)
// ==========================================
app.get("/api/device/:mac/config", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const mac = normalizeMac(req.params.mac);
  if (!mac) return res.status(400).json({ error: "Invalid MAC" });
  const now = Date.now();
  let dev = db.prepare("SELECT * FROM mac_devices WHERE mac=?").get(mac);
  if (!dev) {
    db.prepare("INSERT INTO mac_devices(mac,status,expires_at,created_at,last_seen) VALUES(?,'trial',?,?,?)")
      .run(mac, now + TRIAL_DAYS * 86400000, now, now);
    dev = db.prepare("SELECT * FROM mac_devices WHERE mac=?").get(mac);
  } else {
    db.prepare("UPDATE mac_devices SET last_seen=? WHERE mac=?").run(now, mac);
  }

  const st = getDeviceStatus(dev);
  if (!st.active) return res.json({ mac, active: false, status: st.status, config: null });
  const p = db.prepare("SELECT mode,label,secret,updated_at FROM mac_playlists WHERE mac=?").get(mac);
  if (!p) return res.json({ mac, active: true, status: st.status, config: null });

  const secret = decrypt(p.secret);
  const config = { mode: p.mode, label: p.label, updatedAt: p.updated_at };
  config.playlistUrl = `/api/device/${encodeURIComponent(mac)}/playlist`;
  
  res.json({ mac, active: true, status: st.status, config: config });
});

// ==========================================
// 3. rruga e playlistËs PËR TV (e plotËsuar)
// ==========================================
app.get("/api/device/:mac/playlist", async (req, res) => {
  const mac = normalizeMac(req.params.mac);
  const dev = db.prepare("SELECT * FROM mac_devices WHERE mac=?").get(mac);
  if (!getDeviceStatus(dev).active) return res.status(403).json({ error: "Expired" });
  const p = db.prepare("SELECT mode,secret FROM mac_playlists WHERE mac=?").get(mac);
  if (!p) return res.status(404).json({ error: "Not found" });

  res.setHeader("Cache-Control", "no-store");

  try {
    const secret = decrypt(p.secret);

    if (p.mode === "m3u") {
      return res.redirect(secret.url);
    } 
    
    if (p.mode === "file") {
      if (secret.fileData) { res.type("text/plain"); try { return res.send(zlib.gunzipSync(Buffer.from(secret.fileData, "base64")).toString("utf8")); } catch { return res.send(secret.fileData); } }
      const shteguSkedarit = path.join(PLAYLIST_DIR, secret.fileName);
      if (fs.existsSync(shteguSkedarit)) {
        res.type("text/plain");
        return res.sendFile(shteguSkedarit);
      }
      return res.status(404).json({ error: "Playlist file not found" });
    }

    if (p.mode === "xtream") {
      const xtreamUrl = `${secret.server}/get.php?username=${secret.username}&password=${secret.password}&output=ts`;
      return res.redirect(xtreamUrl);
    }

    return res.status(400).json({ error: "Unsupported mode" });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Internal Server Error" });
  }
});

// Ndezja e serverit në fund fare

// === Lightweight HTTP -> HTTPS Pass-Through Pipe (No FFmpeg / No Transcoding) ===
app.get('/api/stream-pipe', async (req, res) => {
  const targetUrl = req.query.url;
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    return res.status(400).send('Invalid URL');
  }

  try {
    const urlObj = new URL(targetUrl);
    const macParam = urlObj.searchParams.get('mac');
    const headers = {
      'User-Agent': macParam
        ? 'Mozilla/5.0 (QtEmbedded; U; Linux; C) MAG200 stbapp ver: 2 rev: 250 Safari/533.3'
        : 'VLC/3.0.18 LibVLC/3.0.18',
      'Accept': '*/*'
    };
    if (macParam) {
      headers['Cookie'] = `mac=${encodeURIComponent(macParam)}; stb_lang=en; timezone=Europe/Tirane`;
    }

    const controller = new AbortController();
    req.on('close', () => controller.abort());

    const upstream = await fetch(targetUrl, { headers, redirect: 'follow', signal: controller.signal });
    if (!upstream.ok) {
      return res.status(upstream.status).send('Upstream error');
    }

    const finalUrl = upstream.url || targetUrl;
    const contentType = upstream.headers.get('content-type') || '';

    if (contentType.includes('mpegurl') || finalUrl.includes('.m3u8')) {
      const text = await upstream.text();
      if (text.trimStart().startsWith('#EXTM3U')) {
        const baseUrl = new URL(finalUrl);
        const rewritten = text.split(/\r?\n/).map(line => {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) {
            return line.replace(/URI="([^"]+)"/gi, (_, uri) => {
              const abs = new URL(uri, baseUrl).href;
              return `URI="/api/stream-pipe?url=${encodeURIComponent(abs)}"`;
            });
          }
          const abs = new URL(trimmed, baseUrl).href;
          return `/api/stream-pipe?url=${encodeURIComponent(abs)}`;
        }).join('\n');

        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.setHeader('Cache-Control', 'no-cache');
        return res.send(rewritten);
      }
    }

    res.setHeader('Content-Type', contentType || 'video/mp2t');
    res.setHeader('Cache-Control', 'no-cache');

    const { Readable } = require('stream');
    if (upstream.body) {
      const nodeStream = Readable.fromWeb(upstream.body);
      nodeStream.on('error', () => { if (!res.headersSent) res.end(); });
      nodeStream.pipe(res);
    } else {
      res.end();
    }
  } catch (err) {
    if (err.name !== 'AbortError' && !res.headersSent) {
      res.status(502).send('Stream unreachable');
    }
  }
});

app.get('/api/check-mac/:mac', (req, res) => {
  const mac = normalizeMac(req.params.mac);
  if (!mac) return res.json({ paid: false, status: 'invalid' });
  const dev = db.prepare("SELECT * FROM mac_devices WHERE mac=?").get(mac);
  const st = getDeviceStatus(dev);
  const isPaid = (st.status === 'lifetime') || (st.status === 'active' && st.active);
  res.json({ paid: isPaid, status: st.status });
});

const NP_API_KEY = process.env.NP_API_KEY || '';
const NP_IPN_SECRET = process.env.NP_IPN_SECRET || '';

app.post('/api/nowpayments/create', async (req, res) => {
  try {
    const mac = normalizeMac(req.body && req.body.mac);
    if (!mac) return res.status(400).json({ error: 'Invalid MAC Address format.' });

    const dev = db.prepare("SELECT * FROM mac_devices WHERE mac=?").get(mac);
    const st = getDeviceStatus(dev);
    if (st.status === 'lifetime' || (st.status === 'active' && st.active)) {
      return res.status(400).json({ error: 'This device is already paid and active!' });
    }
    if (st.status === 'blocked') {
      return res.status(403).json({ error: 'This device is blocked.' });
    }

    const host = req.get('host');
    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    const baseUrl = proto + '://' + host;

    const response = await fetch('https://api.nowpayments.io/v1/invoice', {
      method: 'POST',
      headers: {
        'x-api-key': NP_API_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        price_amount: 9.90,
        price_currency: 'eur',
        order_id: mac,
        order_description: 'NIPTV Lifetime License - MAC: ' + mac,
        ipn_callback_url: baseUrl + '/api/nowpayments/ipn',
        success_url: baseUrl + '/?paid=1',
        cancel_url: baseUrl + '/'
      })
    });

    const data = await response.json();
    if (!response.ok || !data.invoice_url) {
      console.error('NOWPayments create error:', data);
      return res.status(500).json({ error: 'Could not create crypto invoice.' });
    }

    res.json({ invoice_url: data.invoice_url });
  } catch (err) {
    console.error('NOWPayments exception:', err);
    res.status(500).json({ error: 'Server error creating payment.' });
  }
});

app.post('/api/nowpayments/ipn', (req, res) => {
  try {
    const sig = req.headers['x-nowpayments-sig'];
    if (!sig || !req.body) return res.status(400).send('Missing signature');

    const sortedKeys = Object.keys(req.body).sort();
    const sortedObj = {};
    for (const k of sortedKeys) sortedObj[k] = req.body[k];

    const hmac = crypto.createHmac('sha512', NP_IPN_SECRET);
    hmac.update(JSON.stringify(sortedObj));
    const expectedSig = hmac.digest('hex');

    if (sig !== expectedSig) {
      console.warn('Invalid NOWPayments IPN signature');
      return res.status(401).send('Invalid signature');
    }

    const { payment_status, order_id } = req.body;
    if (payment_status === 'finished' || payment_status === 'confirmed') {
      const mac = normalizeMac(order_id);
      if (mac) {
        const existing = db.prepare("SELECT * FROM mac_devices WHERE mac=?").get(mac);
        if (existing) {
          db.prepare("UPDATE mac_devices SET status='lifetime', expires_at=NULL WHERE mac=?").run(mac);
        } else {
          db.prepare("INSERT INTO mac_devices (mac, status, created_at) VALUES (?, 'lifetime', datetime('now'))").run(mac);
        }
        console.log('AUTO-ACTIVATED LIFETIME VIA CRYPTO FOR MAC:', mac);
      }
    }
    res.status(200).send('OK');
  } catch (err) {
    console.error('NOWPayments IPN error:', err);
    res.status(500).send('Error');
  }
});

app.listen(PORT, () => {
  console.log(`NIPTV SIPTV running on port ${PORT}`);
});











