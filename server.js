// StatusOne — שרת Node בלי תלויות חיצוניות.
// אחסון: קובץ JSON + קבצי תמונות בתיקיית DATA_DIR (שכבת Store ניתנת להחלפה במסד אמיתי).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const dns = require('dns').promises;
const net = require('net');

const PORT = parseInt(process.env.PORT || '8080', 10);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SECRET = process.env.TOKEN_SECRET || '';
const SMS_PROVIDER = (process.env.SMS_PROVIDER || 'dev').toLowerCase(); // dev | twilio | webhook
const OWNER_PHONE_RAW = process.env.OWNER_PHONE || ''; // מספר בעל האפליקציה — רק בשרת, לא באפליקציה
const IS_PROD = process.env.NODE_ENV === 'production';
const STATUS_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_BODY = 3 * 1024 * 1024; // JSON, כולל תמונה base64
const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024;
const MAX_VIDEO_DURATION_MS = 2 * 60 * 1000; // סרטון עד שתי דקות
const MAX_VIDEO_BYTES = (parseInt(process.env.MAX_VIDEO_MB || '30', 10) || 30) * 1024 * 1024;

if (IS_PROD && SMS_PROVIDER === 'dev') {
  console.error('סירוב לעלות: SMS_PROVIDER=dev אסור בפרודקשן. חבר ספק SMS אמיתי (twilio/webhook).');
  process.exit(1);
}
if (IS_PROD && (!SECRET || SECRET.length < 32)) {
  console.error('סירוב לעלות: TOKEN_SECRET חסר או קצר מדי בפרודקשן (לפחות 32 תווים).');
  process.exit(1);
}
const EFFECTIVE_SECRET = SECRET || 'dev-only-secret-not-for-production-0123456789';

// ---------- Store (ניתן להחלפה ב-Postgres/Firestore) ----------
class JsonStore {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'data.json');
    this.imagesDir = path.join(dir, 'images');
    this.videosDir = path.join(dir, 'videos');
    fs.mkdirSync(this.imagesDir, { recursive: true });
    fs.mkdirSync(this.videosDir, { recursive: true });
    this.data = { users: [], statuses: [], otps: [], reports: [], blocks: [], views: [], adminBlocks: [], videos: [] };
    if (fs.existsSync(this.file)) {
      try { this.data = Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch (e) { /* מתחילים נקי */ }
    }
  }
  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
  }
}
const store = new JsonStore(DATA_DIR);

// ---------- עזרים ----------
const now = () => Date.now();
const uid = () => crypto.randomUUID();
function normalizePhone(p) {
  let s = String(p || '').replace(/[\s\-()]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (/^0\d{8,9}$/.test(s)) s = '+972' + s.slice(1);
  return s;
}
function validPhone(p) { return /^\+[1-9]\d{7,14}$/.test(p); }
const OWNER_PHONE = normalizePhone(OWNER_PHONE_RAW);
function isOwnerPhone(phone) { return !!OWNER_PHONE && validPhone(OWNER_PHONE) && normalizePhone(phone) === OWNER_PHONE; }
function isOwnerUser(user) { return !!user && isOwnerPhone(user.phone); }
function isAdminBlocked(userId) {
  if (!Array.isArray(store.data.adminBlocks)) store.data.adminBlocks = [];
  return store.data.adminBlocks.some(b => b.userId === userId);
}
function hashCode(phone, code) {
  return crypto.createHmac('sha256', EFFECTIVE_SECRET).update(phone + ':' + code).digest('hex');
}
function signToken(user) {
  const payload = Buffer.from(JSON.stringify({ sub: user.id, phone: user.phone, exp: now() + 30 * 24 * 3600 * 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', EFFECTIVE_SECRET).update(payload).digest('base64url');
  return payload + '.' + sig;
}
function verifyToken(token) {
  if (!token || token.indexOf('.') < 0) return null;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', EFFECTIVE_SECRET).update(payload).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const obj = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!obj.sub || obj.exp < now()) return null;
    return obj;
  } catch (e) { return null; }
}

// הגבלת קצב פשוטה בזיכרון: מפתח -> חלונות זמן
const rate = new Map();
function rateLimited(key, limit, windowMs) {
  const t = now();
  const arr = (rate.get(key) || []).filter(x => t - x < windowMs);
  arr.push(t);
  rate.set(key, arr);
  return arr.length > limit;
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > MAX_BODY) { reject(new Error('too_large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(new Error('bad_json')); }
    });
    req.on('error', reject);
  });
}

// ---------- שליחת SMS (ספק מתחלף) ----------
function httpsPost(urlStr, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request({ hostname: u.hostname, path: u.pathname + u.search, method: 'POST', headers }, res => {
      let d = ''; res.on('data', c => d += c); res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
async function sendSms(phone, text) {
  if (SMS_PROVIDER === 'dev') {
    console.log('[DEV SMS] אל ' + phone + ': ' + text);
    return { dev: true };
  }
  if (SMS_PROVIDER === 'twilio') {
    const sid = process.env.TWILIO_ACCOUNT_SID, tok = process.env.TWILIO_AUTH_TOKEN, from = process.env.TWILIO_FROM;
    if (!sid || !tok || !from) throw new Error('twilio_not_configured');
    const body = new URLSearchParams({ To: phone, From: from, Body: text }).toString();
    const auth = Buffer.from(sid + ':' + tok).toString('base64');
    const r = await httpsPost('https://api.twilio.com/2010-04-01/Accounts/' + sid + '/Messages.json',
      { 'Authorization': 'Basic ' + auth, 'Content-Type': 'application/x-www-form-urlencoded' }, body);
    if (r.status >= 300) throw new Error('sms_failed_' + r.status);
    return { dev: false };
  }
  if (SMS_PROVIDER === 'webhook') {
    const url = process.env.SMS_WEBHOOK_URL;
    if (!url) throw new Error('webhook_not_configured');
    const r = await httpsPost(url, { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (process.env.SMS_WEBHOOK_TOKEN || '') },
      JSON.stringify({ to: phone, text }));
    if (r.status >= 300) throw new Error('sms_failed_' + r.status);
    return { dev: false };
  }
  throw new Error('unknown_sms_provider');
}

// ---------- לוגיקת פיד ----------
function deleteStatusFiles(s) {
  if (!s) return;
  if (s.imageId) { try { fs.unlinkSync(path.join(store.imagesDir, path.basename(s.imageId))); } catch (e) {} }
  if (s.videoId) { try { fs.unlinkSync(path.join(store.videosDir, path.basename(s.videoId))); } catch (e) {} }
}
function pruneExpired() {
  const t = now();
  const before = store.data.statuses.length;
  for (const s of store.data.statuses) if (s.expiresAt <= t) deleteStatusFiles(s);
  store.data.statuses = store.data.statuses.filter(s => s.expiresAt > t);
  // העלאות וידאו שלא חוברו לסטטוס תוך שעתיים נמחקות, שלא ימלאו את הדיסק
  if (!Array.isArray(store.data.videos)) store.data.videos = [];
  const liveVideoIds = new Set(store.data.statuses.map(x => x.videoId).filter(Boolean));
  const videosBefore = store.data.videos.length;
  store.data.videos = store.data.videos.filter(v => {
    if (liveVideoIds.has(v.id)) return true;
    if (v.createdAt > t - 2 * 3600 * 1000 && !v.usedByStatusId) return true;
    try { fs.unlinkSync(path.join(store.videosDir, path.basename(v.id))); } catch (e) {}
    return false;
  });
  if (store.data.videos.length !== videosBefore) store.save();
  if (!Array.isArray(store.data.views)) store.data.views = [];
  const liveIds = new Set(store.data.statuses.map(s => s.id));
  const viewsBefore = store.data.views.length;
  store.data.views = store.data.views.filter(v => liveIds.has(v.statusId));
  if (store.data.statuses.length !== before || store.data.views.length !== viewsBefore) store.save();
}
// צפיות לסטטוס, מהאחרונה לראשונה. רק בעל הסטטוס מקבל את הרשימה.
function viewsFor(statusId) {
  if (!Array.isArray(store.data.views)) store.data.views = [];
  return store.data.views
    .filter(v => v.statusId === statusId)
    .sort((a, b) => b.viewedAt - a.viewedAt)
    .map(v => {
      const u = store.data.users.find(x => x.id === v.viewerId) || {};
      return { userId: v.viewerId, name: u.name || '', phone: u.phone || '', viewedAt: v.viewedAt };
    });
}
function feedFor(userId) {
  pruneExpired();
  const blocked = new Set(store.data.blocks.filter(b => b.byUserId === userId).map(b => b.blockedUserId));
  const authorOf = s => store.data.users.find(x => x.id === s.userId) || {};
  return store.data.statuses
    .filter(s => !blocked.has(s.userId) && !isAdminBlocked(s.userId))
    .sort((a, b) => {
      const ao = isOwnerUser(authorOf(a)), bo = isOwnerUser(authorOf(b));
      if (ao !== bo) return ao ? -1 : 1; // בעל האפליקציה תמיד בראש
      return b.createdAt - a.createdAt;
    })
    .map(s => {
      const u = store.data.users.find(x => x.id === s.userId) || {};
      const mine = s.userId === userId;
      return {
        id: s.id, userId: s.userId, name: u.name || '', phone: u.phone || '',
        text: s.text || '', imageId: s.imageId || null,
        videoId: s.videoId || null, videoDurationMs: s.videoDurationMs || 0,
        linkUrl: s.linkUrl || null, linkTitle: s.linkTitle || '',
        linkDescription: s.linkDescription || '', linkImage: s.linkImage || null,
        linkSite: s.linkSite || '',
        createdAt: s.createdAt, expiresAt: s.expiresAt, mine, isOwner: isOwnerUser(u),
        // מספר צופים רק לבעל הסטטוס; אחרים לא רואים צפיות בכלל
        viewCount: mine ? viewsFor(s.id).length : null
      };
    });
}


// ---------- תצוגה מקדימה של קישור (Open Graph) עם הגנות SSRF ----------
const PREVIEW_TIMEOUT_MS = 6000;
const PREVIEW_MAX_BYTES = 512 * 1024;
const PREVIEW_MAX_REDIRECTS = 3;

function isPrivateIp(ip) {
  if (!ip) return true;
  let addr = String(ip).toLowerCase();
  if (addr.startsWith('::ffff:')) addr = addr.slice(7); // IPv4 ממופה
  if (net.isIPv4(addr)) {
    const [a, b] = addr.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;               // this-host, private, loopback
    if (a === 169 && b === 254) return true;                          // link-local + מטא־דאטה של ענן
    if (a === 172 && b >= 16 && b <= 31) return true;                 // private
    if (a === 192 && b === 168) return true;                          // private
    if (a === 192 && b === 0) return true;                            // 192.0.0.0/24 + TEST-NET-1
    if (a === 198 && (b === 18 || b === 19 || b === 51)) return true; // benchmarking + TEST-NET-2
    if (a === 203 && b === 0) return true;                            // TEST-NET-3
    if (a >= 224) return true;                                        // multicast + שמור + broadcast
    return false;
  }
  if (net.isIPv6(addr)) {
    if (addr === '::1' || addr === '::') return true;                 // loopback / unspecified
    if (/^fe[89ab]/.test(addr)) return true;                          // link-local fe80::/10
    if (/^f[cd]/.test(addr)) return true;                             // unique-local fc00::/7
    if (addr.startsWith('ff')) return true;                           // multicast
    if (addr.startsWith('2001:db8')) return true;                     // תיעוד
    return false;
  }
  return true; // לא IP תקין — חסום
}

// בדיקה סינכרונית: רק http/https, בלי פרטי התחברות, בלי מארח מקומי, רק פורט 80/443
function validatePreviewUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch (e) { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') ||
      host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) return null;
  if (u.port && u.port !== '80' && u.port !== '443') return null;
  if (String(raw).length > 2048) return null;
  u.hash = '';
  return u;
}

// פותר DNS ובודק שכל הכתובות ציבוריות; מחזיר כתובת אחת להצמדה (נגד DNS rebinding)
async function resolvePublicHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('blocked_host');
    return { address: host, family: net.isIPv6(host) ? 6 : 4 };
  }
  let records;
  try { records = await dns.lookup(host, { all: true, verbatim: true }); }
  catch (e) { throw new Error('dns_failed'); }
  if (!records.length) throw new Error('dns_failed');
  for (const r of records) if (isPrivateIp(r.address)) throw new Error('blocked_host');
  return records[0];
}

function fetchPreviewOnce(u, pinned) {
  return new Promise((resolve, reject) => {
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request({
      protocol: u.protocol, hostname: u.hostname,
      port: u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search, method: 'GET',
      servername: net.isIP(u.hostname.replace(/^\[|\]$/g, '')) ? undefined : u.hostname,
      lookup: (hostname, opts, cb) => {
        if (typeof opts === 'function') { cb = opts; opts = {}; }
        if (opts && opts.all) cb(null, [pinned]);
        else cb(null, pinned.address, pinned.family);
      },
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; StatusOne-LinkPreview/1.6)',
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'he,en;q=0.8'
      },
      timeout: PREVIEW_TIMEOUT_MS
    }, res => {
      const status = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.resume();
        return resolve({ redirect: res.headers.location });
      }
      if (status !== 200) { res.resume(); return reject(new Error('fetch_failed_' + status)); }
      const ctype = String(res.headers['content-type'] || '').toLowerCase();
      if (ctype && !ctype.includes('text/html') && !ctype.includes('application/xhtml')) {
        res.resume(); return reject(new Error('not_html'));
      }
      const chunks = []; let size = 0;
      res.on('data', c => {
        size += c.length;
        if (size > PREVIEW_MAX_BYTES) { chunks.push(c.slice(0, c.length - (size - PREVIEW_MAX_BYTES))); res.destroy(); finish(); }
        else chunks.push(c);
      });
      let done = false;
      function finish() { if (!done) { done = true; resolve({ html: Buffer.concat(chunks).toString('utf8') }); } }
      res.on('end', finish);
      res.on('error', () => finish());
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', reject);
    req.end();
  });
}

async function fetchLinkPreview(rawUrl) {
  let u = validatePreviewUrl(rawUrl);
  if (!u) throw new Error('bad_url');
  for (let hop = 0; hop <= PREVIEW_MAX_REDIRECTS; hop++) {
    const pinned = await resolvePublicHost(u.hostname);
    const r = await fetchPreviewOnce(u, pinned);
    if (r.redirect) {
      if (hop === PREVIEW_MAX_REDIRECTS) throw new Error('too_many_redirects');
      const next = validatePreviewUrl(new URL(r.redirect, u).toString()); // כל הפניה נבדקת מחדש
      if (!next) throw new Error('blocked_host');
      u = next;
      continue;
    }
    return parseLinkPreview(r.html, u.toString());
  }
  throw new Error('too_many_redirects');
}

function decodeEntities(t) {
  return String(t || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&').trim();
}
function metaContent(html, keys) {
  const tagRe = /<meta\b[^>]*>/gi;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const tag = m[0];
    const prop = (tag.match(/(?:property|name)\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (!prop || !keys.includes(prop.toLowerCase())) continue;
    const content = (tag.match(/content\s*=\s*["']([^"']*)["']/i) || [])[1];
    if (content) return decodeEntities(content);
  }
  return '';
}
function parseLinkPreview(html, finalUrl) {
  const head = String(html || '').slice(0, PREVIEW_MAX_BYTES);
  let title = metaContent(head, ['og:title', 'twitter:title']);
  if (!title) {
    const t = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (t) title = decodeEntities(t[1].replace(/\s+/g, ' '));
  }
  const description = metaContent(head, ['og:description', 'twitter:description', 'description']);
  let image = metaContent(head, ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image']);
  if (image) {
    try {
      const abs = new URL(image, finalUrl);
      image = (abs.protocol === 'http:' || abs.protocol === 'https:') && !abs.username ? abs.toString() : '';
    } catch (e) { image = ''; }
  }
  let siteName = metaContent(head, ['og:site_name']);
  if (!siteName) { try { siteName = new URL(finalUrl).hostname.replace(/^www\./, ''); } catch (e) {} }
  return {
    url: finalUrl,
    title: title.slice(0, 200),
    description: description.slice(0, 500),
    image: image || null,
    siteName: String(siteName || '').slice(0, 100)
  };
}

// ניקוי מטא־דאטה של קישור שמגיע מהלקוח לפני שמירה עם הסטטוס
function sanitizeLink(body) {
  const raw = (body && body.link && typeof body.link === 'object') ? body.link : body;
  if (!raw) return null;
  const urlRaw = raw.linkUrl || raw.url || '';
  if (!urlRaw) return null;
  const u = validatePreviewUrl(urlRaw);
  if (!u) return { invalid: true };
  let image = raw.linkImage || raw.image || null;
  if (image) {
    const iu = validatePreviewUrl(image);
    image = iu ? iu.toString() : null;
  }
  return {
    linkUrl: u.toString(),
    linkTitle: String(raw.linkTitle || raw.title || '').trim().slice(0, 200),
    linkDescription: String(raw.linkDescription || raw.description || '').trim().slice(0, 500),
    linkImage: image,
    linkSite: String(raw.linkSite || raw.siteName || u.hostname.replace(/^www\./, '')).trim().slice(0, 100)
  };
}
function extractUrlFromText(text) {
  const m = String(text || '').match(/\b(?:https?:\/\/|www\.)[^\s<>"']+/i);
  if (!m) return null;
  let url = m[0].replace(/[.,;:!?)\]}]+$/, '');
  if (/^www\./i.test(url)) url = 'https://' + url;
  const u = validatePreviewUrl(url);
  return u ? u.toString() : null;
}

// ---------- סרטונים עד שתי דקות ----------
// זיהוי פורמט לפי חתימת הקובץ, לא לפי מה שהלקוח טוען
function detectVideoType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3)
    return { ext: 'webm', contentType: 'video/webm' }; // EBML: webm/mkv
  if (buf.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buf.toString('ascii', 8, 12);
    if (/^3gp|^3g2/.test(brand)) return { ext: '3gp', contentType: 'video/3gpp' };
    return { ext: 'mp4', contentType: 'video/mp4' }; // mp4/mov/m4v
  }
  return null;
}
// אורך אמיתי מקופסת mvhd של MP4/MOV, בלי להאמין ללקוח. מחזיר ms או 0 אם לא נמצא.
function mp4DurationMs(buf) {
  if (!buf) return 0;
  const idx = buf.indexOf(Buffer.from('mvhd'));
  if (idx < 0 || idx + 32 > buf.length) return 0;
  const version = buf[idx + 4];
  let timescale, duration;
  if (version === 1) {
    if (idx + 36 > buf.length) return 0;
    timescale = buf.readUInt32BE(idx + 24);
    duration = Number(buf.readBigUInt64BE(idx + 28));
  } else {
    timescale = buf.readUInt32BE(idx + 16);
    duration = buf.readUInt32BE(idx + 20);
  }
  if (!timescale || !duration) return 0;
  return Math.round(duration * 1000 / timescale);
}
function videoError(durationMs, sizeBytes) {
  if (!durationMs || durationMs <= 0) return 'לא הצלחתי לקרוא את אורך הסרטון';
  if (durationMs > MAX_VIDEO_DURATION_MS) return 'הסרטון ארוך מדי. אפשר להעלות סרטון עד שתי דקות.';
  if (!sizeBytes || sizeBytes <= 0) return 'סרטון לא תקין';
  if (sizeBytes > MAX_VIDEO_BYTES) return 'הסרטון כבד מדי. אפשר עד ' + Math.round(MAX_VIDEO_BYTES / 1024 / 1024) + 'MB.';
  return null;
}

function authUser(req) {
  const h = req.headers['authorization'] || '';
  const payload = verifyToken(h.replace(/^Bearer\s+/i, ''));
  if (!payload) return null;
  return store.data.users.find(u => u.id === payload.sub) || null;
}

// ---------- שרת ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (req.method === 'GET' && p === '/health') return sendJson(res, 200, { ok: true, smsProvider: SMS_PROVIDER, ownerConfigured: !!(OWNER_PHONE && validPhone(OWNER_PHONE)), maxVideoDurationMs: MAX_VIDEO_DURATION_MS, maxVideoBytes: MAX_VIDEO_BYTES });

    if (req.method === 'POST' && p === '/auth/request') {
      const body = await readBody(req);
      const name = String(body.name || '').trim().slice(0, 60);
      const phone = normalizePhone(body.phone);
      if (!name) return sendJson(res, 400, { error: 'חסר שם' });
      if (!validPhone(phone)) return sendJson(res, 400, { error: 'מספר טלפון לא תקין' });
      if (rateLimited('otp:' + phone, 5, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי בקשות קוד, נסה שוב מאוחר יותר' });
      const code = String(crypto.randomInt(100000, 1000000));
      store.data.otps = store.data.otps.filter(o => o.phone !== phone);
      store.data.otps.push({ phone, name, codeHash: hashCode(phone, code), expiresAt: now() + 10 * 60 * 1000, attempts: 0 });
      store.save();
      const sent = await sendSms(phone, 'קוד האימות שלך ל-StatusOne: ' + code);
      const out = { ok: true, message: 'נשלח קוד אימות ב-SMS' };
      if (sent.dev && !IS_PROD) out.devCode = code; // רק בפיתוח, לעולם לא בפרודקשן
      return sendJson(res, 200, out);
    }

    if (req.method === 'POST' && p === '/auth/verify') {
      const body = await readBody(req);
      const phone = normalizePhone(body.phone);
      const code = String(body.code || '').trim();
      const otp = store.data.otps.find(o => o.phone === phone);
      if (!otp || otp.expiresAt < now()) return sendJson(res, 400, { error: 'הקוד פג תוקף, בקש קוד חדש' });
      otp.attempts++;
      if (otp.attempts > 5) { store.data.otps = store.data.otps.filter(o => o !== otp); store.save(); return sendJson(res, 429, { error: 'יותר מדי ניסיונות, בקש קוד חדש' }); }
      if (hashCode(phone, code) !== otp.codeHash) { store.save(); return sendJson(res, 400, { error: 'קוד שגוי' }); }
      store.data.otps = store.data.otps.filter(o => o !== otp);
      let user = store.data.users.find(u => u.phone === phone);
      if (!user) { user = { id: uid(), phone, name: otp.name, createdAt: now() }; store.data.users.push(user); }
      else if (otp.name) user.name = otp.name;
      store.save();
      return sendJson(res, 200, { ok: true, token: signToken(user), user: { id: user.id, name: user.name, phone: user.phone, isOwner: isOwnerUser(user) } });
    }

    // מכאן — דורש התחברות
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'צריך להתחבר' });


    // ---------- מנהל: רק בעל האפליקציה (OWNER_PHONE) ----------
    if (p.startsWith('/admin/')) {
      if (!isOwnerUser(user)) return sendJson(res, 403, { error: 'רק בעל האפליקציה יכול לגשת לניהול' });
      pruneExpired();
      if (!Array.isArray(store.data.adminBlocks)) store.data.adminBlocks = [];
      if (req.method === 'GET' && p === '/admin/users') {
        const users = store.data.users.map(u => ({
          id: u.id, name: u.name || '', phone: u.phone || '', createdAt: u.createdAt || 0,
          isOwner: isOwnerUser(u), adminBlocked: isAdminBlocked(u.id),
          statusCount: store.data.statuses.filter(s => s.userId === u.id).length
        })).sort((a, b) => (b.isOwner - a.isOwner) || (b.createdAt - a.createdAt));
        return sendJson(res, 200, { ok: true, users });
      }
      if (req.method === 'GET' && p === '/admin/statuses') {
        const statuses = store.data.statuses.map(s => {
          const u = store.data.users.find(x => x.id === s.userId) || {};
          return { id: s.id, userId: s.userId, name: u.name || '', phone: u.phone || '',
            text: s.text || '', imageId: s.imageId || null, videoId: s.videoId || null,
            videoDurationMs: s.videoDurationMs || 0, linkUrl: s.linkUrl || null,
            linkTitle: s.linkTitle || '', linkDescription: s.linkDescription || '',
            linkImage: s.linkImage || null, linkSite: s.linkSite || '',
            createdAt: s.createdAt, expiresAt: s.expiresAt,
            isOwner: isOwnerUser(u), adminBlocked: isAdminBlocked(s.userId),
            viewCount: viewsFor(s.id).length,
            reportCount: store.data.reports.filter(r => r.statusId === s.id).length };
        }).sort((a, b) => (b.isOwner - a.isOwner) || (b.createdAt - a.createdAt));
        return sendJson(res, 200, { ok: true, statuses });
      }
      if (req.method === 'GET' && p === '/admin/reports') {
        const reports = store.data.reports.map(r => {
          const s = store.data.statuses.find(x => x.id === r.statusId);
          const author = s ? (store.data.users.find(x => x.id === s.userId) || {}) : {};
          const reporter = store.data.users.find(x => x.id === r.byUserId) || {};
          return { id: r.id, statusId: r.statusId, reason: r.reason || '', createdAt: r.createdAt,
            statusText: s ? (s.text || '') : '(הסטטוס נמחק/פג)', statusExists: !!s,
            authorName: author.name || '', authorPhone: author.phone || '',
            reporterName: reporter.name || '', reporterPhone: reporter.phone || '' };
        }).sort((a, b) => b.createdAt - a.createdAt);
        return sendJson(res, 200, { ok: true, reports });
      }
      const adminDel = p.match(/^\/admin\/statuses\/([A-Za-z0-9\-]+)$/);
      if (req.method === 'DELETE' && adminDel) {
        const s = store.data.statuses.find(x => x.id === adminDel[1]);
        if (!s) return sendJson(res, 404, { error: 'לא נמצא' });
        deleteStatusFiles(s);
        store.data.statuses = store.data.statuses.filter(x => x.id !== s.id);
        if (Array.isArray(store.data.views)) store.data.views = store.data.views.filter(v => v.statusId !== s.id);
        store.data.reports = store.data.reports.filter(r => r.statusId !== s.id);
        store.save();
        return sendJson(res, 200, { ok: true });
      }
      const adminBlock = p.match(/^\/admin\/users\/([A-Za-z0-9\-]+)\/(block|unblock)$/);
      if (req.method === 'POST' && adminBlock) {
        const target = store.data.users.find(x => x.id === adminBlock[1]);
        if (!target) return sendJson(res, 404, { error: 'משתמש לא נמצא' });
        if (isOwnerUser(target)) return sendJson(res, 400, { error: 'אי אפשר לחסום את בעל האפליקציה' });
        if (adminBlock[2] === 'block') {
          if (!isAdminBlocked(target.id)) store.data.adminBlocks.push({ userId: target.id, byUserId: user.id, createdAt: now() });
        } else {
          store.data.adminBlocks = store.data.adminBlocks.filter(b => b.userId !== target.id);
        }
        store.save();
        return sendJson(res, 200, { ok: true, adminBlocked: isAdminBlocked(target.id) });
      }
      const adminReportDel = p.match(/^\/admin\/reports\/([A-Za-z0-9\-]+)$/);
      if (req.method === 'DELETE' && adminReportDel) {
        const before = store.data.reports.length;
        store.data.reports = store.data.reports.filter(r => r.id !== adminReportDel[1]);
        if (store.data.reports.length === before) return sendJson(res, 404, { error: 'דיווח לא נמצא' });
        store.save();
        return sendJson(res, 200, { ok: true });
      }
      return sendJson(res, 404, { error: 'לא נמצא' });
    }

    if (req.method === 'POST' && p === '/link-preview') {
      if (rateLimited('preview:' + user.id, 60, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי בקשות תצוגה מקדימה, נסה שוב מאוחר יותר' });
      const body = await readBody(req);
      try {
        const preview = await fetchLinkPreview(body.url);
        return sendJson(res, 200, { ok: true, preview });
      } catch (e) {
        const msg = e.message === 'blocked_host' ? 'הקישור הזה חסום מטעמי אבטחה'
          : e.message === 'bad_url' ? 'קישור לא תקין'
          : e.message === 'timeout' ? 'האתר לא הגיב בזמן'
          : 'לא הצלחתי להביא תצוגה מקדימה מהקישור';
        return sendJson(res, 400, { error: msg });
      }
    }

    if (req.method === 'GET' && p === '/statuses') {
      return sendJson(res, 200, { statuses: feedFor(user.id) });
    }

    // העלאת סרטון גולמית (לא base64): עד שתי דקות ועד מגבלת הגודל.
    // מחזיר videoId, ואז יוצרים סטטוס עם ה-videoId הזה.
    if (req.method === 'POST' && p === '/media/video') {
      if (isAdminBlocked(user.id) && !isOwnerUser(user)) return sendJson(res, 403, { error: 'המשתמש חסום על ידי מנהל האפליקציה' });
      if (rateLimited('video:' + user.id, 20, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי סרטונים, נסה שוב מאוחר יותר' });
      const claimedDuration = parseInt(req.headers['x-video-duration-ms'] || '0', 10) || 0;
      const earlyError = videoError(claimedDuration, 1);
      if (earlyError) return sendJson(res, 400, { error: earlyError });
      const tmpFile = path.join(store.videosDir, 'tmp-' + uid());
      const out = fs.createWriteStream(tmpFile);
      let size = 0; let tooBig = false; const headChunks = []; let headSize = 0;
      await new Promise((resolve, reject) => {
        req.on('data', c => {
          size += c.length;
          if (headSize < 64 * 1024) { headChunks.push(c); headSize += c.length; }
          if (size > MAX_VIDEO_BYTES) { tooBig = true; req.destroy(); out.destroy(); resolve(); return; }
          if (!out.write(c)) { req.pause(); out.once('drain', () => req.resume()); }
        });
        req.on('end', () => out.end(resolve));
        req.on('error', () => { out.destroy(); resolve(); });
        out.on('error', reject);
      });
      const cleanup = () => { try { fs.unlinkSync(tmpFile); } catch (e) {} };
      if (tooBig) { cleanup(); return sendJson(res, 413, { error: videoError(claimedDuration, MAX_VIDEO_BYTES + 1) }); }
      if (size < 1000) { cleanup(); return sendJson(res, 400, { error: 'סרטון לא תקין' }); }
      // בודקים חתימת קובץ ואורך אמיתי מהקובץ (mvhd), לא רק את טענת הלקוח
      let head = Buffer.concat(headChunks);
      const type = detectVideoType(head);
      if (!type) { cleanup(); return sendJson(res, 400, { error: 'פורמט סרטון לא נתמך. העלה MP4, MOV, 3GP או WebM.' }); }
      let realDuration = type.ext === 'mp4' || type.ext === '3gp' ? mp4DurationMs(head) : 0;
      if (!realDuration) { // mvhd יכול להיות בסוף הקובץ — קוראים גם את הזנב
        try {
          const fd = fs.openSync(tmpFile, 'r');
          const tailLen = Math.min(size, 2 * 1024 * 1024);
          const tail = Buffer.alloc(tailLen);
          fs.readSync(fd, tail, 0, tailLen, size - tailLen);
          fs.closeSync(fd);
          realDuration = mp4DurationMs(tail);
        } catch (e) {}
      }
      const durationMs = realDuration || claimedDuration;
      const err = videoError(durationMs, size);
      if (err) { cleanup(); return sendJson(res, 400, { error: err }); }
      const videoId = uid() + '.' + type.ext;
      fs.renameSync(tmpFile, path.join(store.videosDir, videoId));
      if (!Array.isArray(store.data.videos)) store.data.videos = [];
      store.data.videos.push({ id: videoId, userId: user.id, durationMs, size,
        contentType: type.contentType, createdAt: now(), usedByStatusId: null });
      store.save();
      return sendJson(res, 201, { ok: true, videoId, durationMs, size });
    }

    if (req.method === 'POST' && p === '/statuses') {
      if (isAdminBlocked(user.id) && !isOwnerUser(user)) return sendJson(res, 403, { error: 'המשתמש חסום על ידי מנהל האפליקציה' });
      if (rateLimited('post:' + user.id, 30, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי סטטוסים, נסה שוב מאוחר יותר' });
      const body = await readBody(req);
      const text = String(body.text || '').trim().slice(0, 1000);
      let imageId = null;
      if (body.imageBase64) {
        const buf = Buffer.from(String(body.imageBase64), 'base64');
        if (buf.length > MAX_IMAGE_BYTES) return sendJson(res, 400, { error: 'התמונה גדולה מדי' });
        if (buf.length < 100) return sendJson(res, 400, { error: 'תמונה לא תקינה' });
        imageId = uid() + '.jpg';
        fs.writeFileSync(path.join(store.imagesDir, imageId), buf);
      }
      let video = null;
      if (body.videoId) {
        if (!Array.isArray(store.data.videos)) store.data.videos = [];
        video = store.data.videos.find(v => v.id === String(body.videoId));
        if (!video || video.userId !== user.id || video.usedByStatusId)
          return sendJson(res, 400, { error: 'הסרטון לא נמצא. העלה אותו שוב.' });
        const verr = videoError(video.durationMs, video.size);
        if (verr) return sendJson(res, 400, { error: verr });
      }
      let link = sanitizeLink(body);
      if (link && link.invalid) return sendJson(res, 400, { error: 'קישור לא תקין' });
      if (!link) {
        const fromText = extractUrlFromText(text);
        if (fromText) link = sanitizeLink({ url: fromText });
      }
      if (!text && !imageId && !link && !video) return sendJson(res, 400, { error: 'סטטוס ריק' });
      const t = now();
      const status = Object.assign(
        { id: uid(), userId: user.id, text, imageId,
          videoId: video ? video.id : null, videoDurationMs: video ? video.durationMs : 0,
          createdAt: t, expiresAt: t + STATUS_TTL_MS },
        link || { linkUrl: null, linkTitle: '', linkDescription: '', linkImage: null, linkSite: '' });
      if (video) video.usedByStatusId = status.id;
      store.data.statuses.push(status);
      store.save();
      return sendJson(res, 201, { ok: true, status: feedFor(user.id).find(s => s.id === status.id) });
    }

    const imgMatch = p.match(/^\/images\/([A-Za-z0-9\-]+\.jpg)$/);
    if (req.method === 'GET' && imgMatch) {
      const file = path.join(store.imagesDir, imgMatch[1]);
      if (!fs.existsSync(file)) return sendJson(res, 404, { error: 'לא נמצא' });
      const data = fs.readFileSync(file);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': data.length, 'Cache-Control': 'private, max-age=3600' });
      return res.end(data);
    }

    const vidMatch = p.match(/^\/videos\/([A-Za-z0-9\-]+\.(?:mp4|3gp|webm))$/);
    if (req.method === 'GET' && vidMatch) {
      pruneExpired();
      const st = store.data.statuses.find(x => x.videoId === vidMatch[1]);
      if (!st) return sendJson(res, 404, { error: 'לא נמצא' });
      if (isAdminBlocked(st.userId)) return sendJson(res, 403, { error: 'אין גישה לסטטוס הזה' });
      if (store.data.blocks.some(b => b.byUserId === user.id && b.blockedUserId === st.userId))
        return sendJson(res, 403, { error: 'אין גישה לסטטוס הזה' });
      const file = path.join(store.videosDir, vidMatch[1]);
      if (!fs.existsSync(file)) return sendJson(res, 404, { error: 'לא נמצא' });
      const meta = (store.data.videos || []).find(v => v.id === vidMatch[1]) || {};
      const contentType = meta.contentType || (vidMatch[1].endsWith('.webm') ? 'video/webm'
        : vidMatch[1].endsWith('.3gp') ? 'video/3gpp' : 'video/mp4');
      const total = fs.statSync(file).size;
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      if (range && (range[1] || range[2])) {
        let start = range[1] ? parseInt(range[1], 10) : 0;
        let end = range[2] ? parseInt(range[2], 10) : total - 1;
        if (!range[1] && range[2]) { start = Math.max(0, total - parseInt(range[2], 10)); end = total - 1; }
        if (start > end || start >= total) {
          res.writeHead(416, { 'Content-Range': 'bytes */' + total }); return res.end();
        }
        end = Math.min(end, total - 1);
        res.writeHead(206, { 'Content-Type': contentType, 'Content-Length': end - start + 1,
          'Content-Range': 'bytes ' + start + '-' + end + '/' + total,
          'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600' });
        return fs.createReadStream(file, { start, end }).pipe(res);
      }
      res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': total,
        'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600' });
      return fs.createReadStream(file).pipe(res);
    }

    const delMatch = p.match(/^\/statuses\/([A-Za-z0-9\-]+)$/);
    if (req.method === 'DELETE' && delMatch) {
      const s = store.data.statuses.find(x => x.id === delMatch[1]);
      if (!s) return sendJson(res, 404, { error: 'לא נמצא' });
      if (s.userId !== user.id) return sendJson(res, 403, { error: 'אפשר למחוק רק סטטוס שלך' });
      deleteStatusFiles(s);
      store.data.statuses = store.data.statuses.filter(x => x.id !== s.id);
      if (Array.isArray(store.data.views)) store.data.views = store.data.views.filter(v => v.statusId !== s.id);
      store.save();
      return sendJson(res, 200, { ok: true });
    }

    // רישום צפייה: כל צופה נספר פעם אחת לסטטוס; צפייה עצמית לא נספרת
    const viewMatch = p.match(/^\/statuses\/([A-Za-z0-9\-]+)\/view$/);
    if (req.method === 'POST' && viewMatch) {
      pruneExpired();
      const s = store.data.statuses.find(x => x.id === viewMatch[1]);
      if (!s) return sendJson(res, 404, { error: 'לא נמצא' });
      if (s.userId === user.id) return sendJson(res, 200, { ok: true, counted: false });
      if (store.data.blocks.some(b => b.byUserId === s.userId && b.blockedUserId === user.id)) {
        return sendJson(res, 403, { error: 'אין גישה לסטטוס הזה' });
      }
      if (rateLimited('view:' + user.id, 300, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי צפיות, נסה שוב מאוחר יותר' });
      if (!Array.isArray(store.data.views)) store.data.views = [];
      const existing = store.data.views.find(v => v.statusId === s.id && v.viewerId === user.id);
      if (existing) return sendJson(res, 200, { ok: true, counted: false, viewedAt: existing.viewedAt });
      const view = { id: uid(), statusId: s.id, viewerId: user.id, viewedAt: now() };
      store.data.views.push(view);
      store.save();
      return sendJson(res, 201, { ok: true, counted: true, viewedAt: view.viewedAt });
    }

    // רשימת צופים — לבעל הסטטוס בלבד
    const viewsMatch = p.match(/^\/statuses\/([A-Za-z0-9\-]+)\/views$/);
    if (req.method === 'GET' && viewsMatch) {
      pruneExpired();
      const s = store.data.statuses.find(x => x.id === viewsMatch[1]);
      if (!s) return sendJson(res, 404, { error: 'לא נמצא' });
      if (s.userId !== user.id) return sendJson(res, 403, { error: 'רק בעל הסטטוס רואה מי צפה' });
      const viewers = viewsFor(s.id);
      return sendJson(res, 200, { ok: true, viewCount: viewers.length, viewers });
    }

    const repMatch = p.match(/^\/statuses\/([A-Za-z0-9\-]+)\/report$/);
    if (req.method === 'POST' && repMatch) {
      const body = await readBody(req);
      store.data.reports.push({ id: uid(), statusId: repMatch[1], byUserId: user.id, reason: String(body.reason || '').slice(0, 500), createdAt: now() });
      store.save();
      return sendJson(res, 200, { ok: true, message: 'הדיווח התקבל' });
    }

    const blockMatch = p.match(/^\/users\/([A-Za-z0-9\-]+)\/block$/);
    if (req.method === 'POST' && blockMatch) {
      if (blockMatch[1] === user.id) return sendJson(res, 400, { error: 'אי אפשר לחסום את עצמך' });
      if (!store.data.blocks.some(b => b.byUserId === user.id && b.blockedUserId === blockMatch[1])) {
        store.data.blocks.push({ byUserId: user.id, blockedUserId: blockMatch[1], createdAt: now() });
        store.save();
      }
      return sendJson(res, 200, { ok: true });
    }

    return sendJson(res, 404, { error: 'לא נמצא' });
  } catch (e) {
    if (e.message === 'too_large') return sendJson(res, 413, { error: 'הבקשה גדולה מדי' });
    if (e.message === 'bad_json') return sendJson(res, 400, { error: 'בקשה לא תקינה' });
    console.error(e);
    return sendJson(res, 500, { error: 'שגיאת שרת' });
  }
});

if (require.main === module) {
  server.listen(PORT, () => console.log('StatusOne — שרת מאזין על פורט ' + PORT + ' (SMS: ' + SMS_PROVIDER + ')'));
}
module.exports = { server, store, normalizePhone, validPhone, feedFor, viewsFor, STATUS_TTL_MS, isOwnerPhone, isOwnerUser, isAdminBlocked,
  isPrivateIp, validatePreviewUrl, parseLinkPreview, sanitizeLink, extractUrlFromText, fetchLinkPreview,
  detectVideoType, mp4DurationMs, videoError, MAX_VIDEO_DURATION_MS, MAX_VIDEO_BYTES };
