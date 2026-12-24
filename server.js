// שרת משולב — StatusOne + תור לספר + מיקום משפחתי + קישורי AliExpress + שעון נוכחות, Node בלי תלויות חיצוניות.
// שירות אחד ב-Render: StatusOne בשורש (/auth/*, /statuses, /admin/*, /media/video),
// תור לספר תחת /api/*, מיקום משפחתי תחת /family/*, קישורי AliExpress תחת /links/*,
// שעון נוכחות תחת /attendance/* — בדיוק כמו בשרתים המקוריים, בלי לשנות את האפליקציות הקיימות.
// אחסון נפרד לכל אפליקציה בתוך DATA_DIR: status/ (data.json + images + videos), barber/ (data.json), family/ (data.json), links/ (data.json), attendance/ (data.json).
'use strict';
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');

const PORT = parseInt(process.env.PORT || '8080', 10);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SECRET = process.env.TOKEN_SECRET || '';
const SMS_PROVIDER = (process.env.SMS_PROVIDER || 'dev').toLowerCase(); // dev | twilio | webhook
const OWNER_PHONE_RAW = process.env.OWNER_PHONE || ''; // מספר בעל האפליקציה (StatusOne) — רק בשרת, לא באפליקציה
const IS_PROD = process.env.NODE_ENV === 'production';
const STATUS_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_BODY_STATUS = 3 * 1024 * 1024; // StatusOne: JSON, כולל תמונה base64
const MAX_BODY_BARBER = 256 * 1024;      // תור לספר
const MAX_BODY_FAMILY = 64 * 1024;       // מיקום משפחתי
const MAX_BODY_LINKS = 64 * 1024;        // קישורי AliExpress
const MAX_BODY_ATTENDANCE = 64 * 1024;   // שעון נוכחות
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

// ---------- Store נפרד לכל אפליקציה ----------
class JsonStore {
  constructor(dir, defaults, subdirs) {
    this.dir = dir;
    this.file = path.join(dir, 'data.json');
    fs.mkdirSync(dir, { recursive: true });
    for (const sub of subdirs || []) {
      this[sub + 'Dir'] = path.join(dir, sub);
      fs.mkdirSync(this[sub + 'Dir'], { recursive: true });
    }
    this.data = defaults;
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
const statusStore = new JsonStore(path.join(DATA_DIR, 'status'),
  { users: [], statuses: [], otps: [], reports: [], blocks: [], views: [], adminBlocks: [], videos: [] },
  ['images', 'videos']);
const barberStore = new JsonStore(path.join(DATA_DIR, 'barber'),
  { users: [], otps: [], barbers: [] }, []);
const familyStore = new JsonStore(path.join(DATA_DIR, 'family'),
  { members: [] }, []);
const linksStore = new JsonStore(path.join(DATA_DIR, 'links'),
  { members: [], links: [], raffles: [] }, []);
const attendanceStore = new JsonStore(path.join(DATA_DIR, 'attendance'),
  { employees: [], clocks: [] }, []);

// ---------- עזרים משותפים ----------
const now = () => Date.now();
const uid = () => crypto.randomUUID();
function normalizePhone(p) {
  let s = String(p || '').replace(/[\s\-()]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (/^0\d{8,9}$/.test(s)) s = '+972' + s.slice(1);
  return s;
}
function validPhone(p) { return /^\+[1-9]\d{7,14}$/.test(p); }
function todayIsrael() {
  // תאריך היום בישראל, כדי שהתור יתאפס בחצות מקומית גם כשהשרת ב-UTC
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
// הפרדת חתימה בין האפליקציות: scope בתוך ה-payload ובתוך גיבוב הקוד,
// כך שטוקן של אפליקציה אחת לא עובד בשנייה.
// טוקן ישן של StatusOne (בלי scope, מהשרת הקודם) עדיין מתקבל — אבל רק ב-StatusOne,
// כדי שהתחברות קיימת לא תישבר. בתור לספר נדרש טוקן חדש עם scope.
function hashCode(scope, phone, code) {
  return crypto.createHmac('sha256', EFFECTIVE_SECRET).update(scope + ':' + phone + ':' + code).digest('hex');
}
function signToken(user, scope) {
  const payload = Buffer.from(JSON.stringify({ sub: user.id, phone: user.phone, scope, exp: now() + 30 * 24 * 3600 * 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', EFFECTIVE_SECRET).update(payload).digest('base64url');
  return payload + '.' + sig;
}
function verifyToken(token, scope) {
  if (!token || token.indexOf('.') < 0) return null;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', EFFECTIVE_SECRET).update(payload).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const obj = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!obj.sub || obj.exp < now()) return null;
    if (obj.scope) { if (obj.scope !== scope) return null; }
    else if (scope !== 'status') return null; // טוקן ישן בלי scope — רק StatusOne
    return obj;
  } catch (e) { return null; }
}

// הגבלת קצב פשוטה בזיכרון: מפתח (עם קידומת אפליקציה) -> חלונות זמן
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
function readBody(req, maxBody) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > maxBody) { reject(new Error('too_large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(new Error('bad_json')); }
    });
    req.on('error', reject);
  });
}
function cleanText(s, max) { return String(s || '').trim().slice(0, max || 80); }
function cleanTime(s, fallback) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(s || '').trim());
  return m ? String(m[1]).padStart(2, '0') + ':' + m[2] : fallback;
}

// ---------- שליחת SMS (ספק מתחלף, משותף לשתי האפליקציות) ----------
// מחזיר { ok, dev }. ב-StatusOne כשל זורק שגיאה כמו במקור; בתור לספר מחזיר ok:false כמו במקור.
// גוף ה-webhook נשמר כמו בכל שרת מקורי: StatusOne שולח {to, text}, תור לספר {phone, text}.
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
async function sendSms(scope, phone, text) {
  const fail = (err) => { if (scope === 'status') throw new Error(err); return { ok: false, dev: false }; };
  if (SMS_PROVIDER === 'dev') {
    console.log('[DEV SMS][' + scope + '] אל ' + phone + ': ' + text);
    return { ok: true, dev: true };
  }
  if (SMS_PROVIDER === 'twilio') {
    const sid = process.env.TWILIO_ACCOUNT_SID, tok = process.env.TWILIO_AUTH_TOKEN, from = process.env.TWILIO_FROM;
    if (!sid || !tok || !from) return fail('twilio_not_configured');
    const body = new URLSearchParams({ To: phone, From: from, Body: text }).toString();
    const auth = Buffer.from(sid + ':' + tok).toString('base64');
    let r;
    try {
      r = await httpsPost('https://api.twilio.com/2010-04-01/Accounts/' + sid + '/Messages.json',
        { 'Authorization': 'Basic ' + auth, 'Content-Type': 'application/x-www-form-urlencoded' }, body);
    } catch (e) { return fail('sms_failed_network'); }
    if (r.status >= 300) return fail('sms_failed_' + r.status);
    return { ok: true, dev: false };
  }
  if (SMS_PROVIDER === 'webhook') {
    const url = process.env.SMS_WEBHOOK_URL;
    if (!url) return fail('webhook_not_configured');
    const payload = scope === 'status' ? { to: phone, text } : { phone, text };
    let r;
    try {
      r = await httpsPost(url, { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (process.env.SMS_WEBHOOK_TOKEN || '') },
        JSON.stringify(payload));
    } catch (e) { return fail('sms_failed_network'); }
    if (r.status >= 300) return fail('sms_failed_' + r.status);
    return { ok: true, dev: false };
  }
  return fail('unknown_sms_provider');
}

// ============================================================
// StatusOne (שורש) — מהשרת המקורי v1.7, בלי שינוי התנהגות
// ============================================================
const OWNER_PHONE = normalizePhone(OWNER_PHONE_RAW);
function isOwnerPhone(phone) { return !!OWNER_PHONE && validPhone(OWNER_PHONE) && normalizePhone(phone) === OWNER_PHONE; }
function isOwnerUser(user) { return !!user && isOwnerPhone(user.phone); }
function isAdminBlocked(userId) {
  if (!Array.isArray(statusStore.data.adminBlocks)) statusStore.data.adminBlocks = [];
  return statusStore.data.adminBlocks.some(b => b.userId === userId);
}

// ---------- לוגיקת פיד ----------
function deleteStatusFiles(s) {
  if (!s) return;
  if (s.imageId) { try { fs.unlinkSync(path.join(statusStore.imagesDir, path.basename(s.imageId))); } catch (e) {} }
  if (s.videoId) { try { fs.unlinkSync(path.join(statusStore.videosDir, path.basename(s.videoId))); } catch (e) {} }
}
function pruneExpired() {
  const t = now();
  const before = statusStore.data.statuses.length;
  for (const s of statusStore.data.statuses) if (s.expiresAt <= t) deleteStatusFiles(s);
  statusStore.data.statuses = statusStore.data.statuses.filter(s => s.expiresAt > t);
  // העלאות וידאו שלא חוברו לסטטוס תוך שעתיים נמחקות, שלא ימלאו את הדיסק
  if (!Array.isArray(statusStore.data.videos)) statusStore.data.videos = [];
  const liveVideoIds = new Set(statusStore.data.statuses.map(x => x.videoId).filter(Boolean));
  const videosBefore = statusStore.data.videos.length;
  statusStore.data.videos = statusStore.data.videos.filter(v => {
    if (liveVideoIds.has(v.id)) return true;
    if (v.createdAt > t - 2 * 3600 * 1000 && !v.usedByStatusId) return true;
    try { fs.unlinkSync(path.join(statusStore.videosDir, path.basename(v.id))); } catch (e) {}
    return false;
  });
  if (statusStore.data.videos.length !== videosBefore) statusStore.save();
  if (!Array.isArray(statusStore.data.views)) statusStore.data.views = [];
  const liveIds = new Set(statusStore.data.statuses.map(s => s.id));
  const viewsBefore = statusStore.data.views.length;
  statusStore.data.views = statusStore.data.views.filter(v => liveIds.has(v.statusId));
  if (statusStore.data.statuses.length !== before || statusStore.data.views.length !== viewsBefore) statusStore.save();
}
// צפיות לסטטוס, מהאחרונה לראשונה. רק בעל הסטטוס מקבל את הרשימה.
function viewsFor(statusId) {
  if (!Array.isArray(statusStore.data.views)) statusStore.data.views = [];
  return statusStore.data.views
    .filter(v => v.statusId === statusId)
    .sort((a, b) => b.viewedAt - a.viewedAt)
    .map(v => {
      const u = statusStore.data.users.find(x => x.id === v.viewerId) || {};
      return { userId: v.viewerId, name: u.name || '', phone: u.phone || '', viewedAt: v.viewedAt };
    });
}
function feedFor(userId) {
  pruneExpired();
  const blocked = new Set(statusStore.data.blocks.filter(b => b.byUserId === userId).map(b => b.blockedUserId));
  const authorOf = s => statusStore.data.users.find(x => x.id === s.userId) || {};
  return statusStore.data.statuses
    .filter(s => !blocked.has(s.userId) && !isAdminBlocked(s.userId))
    .sort((a, b) => {
      const ao = isOwnerUser(authorOf(a)), bo = isOwnerUser(authorOf(b));
      if (ao !== bo) return ao ? -1 : 1; // בעל האפליקציה תמיד בראש
      return b.createdAt - a.createdAt;
    })
    .map(s => {
      const u = statusStore.data.users.find(x => x.id === s.userId) || {};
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
  const payload = verifyToken(h.replace(/^Bearer\s+/i, ''), 'status');
  if (!payload) return null;
  return statusStore.data.users.find(u => u.id === payload.sub) || null;
}


async function handleStatus(req, res, url) {
  const p = url.pathname;
  try {

    if (req.method === 'POST' && p === '/auth/request') {
      const body = await readBody(req, MAX_BODY_STATUS);
      const name = String(body.name || '').trim().slice(0, 60);
      const phone = normalizePhone(body.phone);
      if (!name) return sendJson(res, 400, { error: 'חסר שם' });
      if (!validPhone(phone)) return sendJson(res, 400, { error: 'מספר טלפון לא תקין' });
      if (rateLimited('status:' + 'otp:' + phone, 5, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי בקשות קוד, נסה שוב מאוחר יותר' });
      const code = String(crypto.randomInt(100000, 1000000));
      statusStore.data.otps = statusStore.data.otps.filter(o => o.phone !== phone);
      statusStore.data.otps.push({ phone, name, codeHash: hashCode('status', phone, code), expiresAt: now() + 10 * 60 * 1000, attempts: 0 });
      statusStore.save();
      const sent = await sendSms('status', phone, 'קוד האימות שלך ל-StatusOne: ' + code);
      const out = { ok: true, message: 'נשלח קוד אימות ב-SMS' };
      if (sent.dev && !IS_PROD) out.devCode = code; // רק בפיתוח, לעולם לא בפרודקשן
      return sendJson(res, 200, out);
    }

    if (req.method === 'POST' && p === '/auth/verify') {
      const body = await readBody(req, MAX_BODY_STATUS);
      const phone = normalizePhone(body.phone);
      const code = String(body.code || '').trim();
      const otp = statusStore.data.otps.find(o => o.phone === phone);
      if (!otp || otp.expiresAt < now()) return sendJson(res, 400, { error: 'הקוד פג תוקף, בקש קוד חדש' });
      otp.attempts++;
      if (otp.attempts > 5) { statusStore.data.otps = statusStore.data.otps.filter(o => o !== otp); statusStore.save(); return sendJson(res, 429, { error: 'יותר מדי ניסיונות, בקש קוד חדש' }); }
      if (hashCode('status', phone, code) !== otp.codeHash) { statusStore.save(); return sendJson(res, 400, { error: 'קוד שגוי' }); }
      statusStore.data.otps = statusStore.data.otps.filter(o => o !== otp);
      let user = statusStore.data.users.find(u => u.phone === phone);
      if (!user) { user = { id: uid(), phone, name: otp.name, createdAt: now() }; statusStore.data.users.push(user); }
      else if (otp.name) user.name = otp.name;
      statusStore.save();
      return sendJson(res, 200, { ok: true, token: signToken(user, 'status'), user: { id: user.id, name: user.name, phone: user.phone, isOwner: isOwnerUser(user) } });
    }

    // מכאן — דורש התחברות
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'צריך להתחבר' });


    // ---------- מנהל: רק בעל האפליקציה (OWNER_PHONE) ----------
    if (p.startsWith('/admin/')) {
      if (!isOwnerUser(user)) return sendJson(res, 403, { error: 'רק בעל האפליקציה יכול לגשת לניהול' });
      pruneExpired();
      if (!Array.isArray(statusStore.data.adminBlocks)) statusStore.data.adminBlocks = [];
      if (req.method === 'GET' && p === '/admin/users') {
        const users = statusStore.data.users.map(u => ({
          id: u.id, name: u.name || '', phone: u.phone || '', createdAt: u.createdAt || 0,
          isOwner: isOwnerUser(u), adminBlocked: isAdminBlocked(u.id),
          statusCount: statusStore.data.statuses.filter(s => s.userId === u.id).length
        })).sort((a, b) => (b.isOwner - a.isOwner) || (b.createdAt - a.createdAt));
        return sendJson(res, 200, { ok: true, users });
      }
      if (req.method === 'GET' && p === '/admin/statuses') {
        const statuses = statusStore.data.statuses.map(s => {
          const u = statusStore.data.users.find(x => x.id === s.userId) || {};
          return { id: s.id, userId: s.userId, name: u.name || '', phone: u.phone || '',
            text: s.text || '', imageId: s.imageId || null, videoId: s.videoId || null,
            videoDurationMs: s.videoDurationMs || 0, linkUrl: s.linkUrl || null,
            linkTitle: s.linkTitle || '', linkDescription: s.linkDescription || '',
            linkImage: s.linkImage || null, linkSite: s.linkSite || '',
            createdAt: s.createdAt, expiresAt: s.expiresAt,
            isOwner: isOwnerUser(u), adminBlocked: isAdminBlocked(s.userId),
            viewCount: viewsFor(s.id).length,
            reportCount: statusStore.data.reports.filter(r => r.statusId === s.id).length };
        }).sort((a, b) => (b.isOwner - a.isOwner) || (b.createdAt - a.createdAt));
        return sendJson(res, 200, { ok: true, statuses });
      }
      if (req.method === 'GET' && p === '/admin/reports') {
        const reports = statusStore.data.reports.map(r => {
          const s = statusStore.data.statuses.find(x => x.id === r.statusId);
          const author = s ? (statusStore.data.users.find(x => x.id === s.userId) || {}) : {};
          const reporter = statusStore.data.users.find(x => x.id === r.byUserId) || {};
          return { id: r.id, statusId: r.statusId, reason: r.reason || '', createdAt: r.createdAt,
            statusText: s ? (s.text || '') : '(הסטטוס נמחק/פג)', statusExists: !!s,
            authorName: author.name || '', authorPhone: author.phone || '',
            reporterName: reporter.name || '', reporterPhone: reporter.phone || '' };
        }).sort((a, b) => b.createdAt - a.createdAt);
        return sendJson(res, 200, { ok: true, reports });
      }
      const adminDel = p.match(/^\/admin\/statuses\/([A-Za-z0-9\-]+)$/);
      if (req.method === 'DELETE' && adminDel) {
        const s = statusStore.data.statuses.find(x => x.id === adminDel[1]);
        if (!s) return sendJson(res, 404, { error: 'לא נמצא' });
        deleteStatusFiles(s);
        statusStore.data.statuses = statusStore.data.statuses.filter(x => x.id !== s.id);
        if (Array.isArray(statusStore.data.views)) statusStore.data.views = statusStore.data.views.filter(v => v.statusId !== s.id);
        statusStore.data.reports = statusStore.data.reports.filter(r => r.statusId !== s.id);
        statusStore.save();
        return sendJson(res, 200, { ok: true });
      }
      const adminBlock = p.match(/^\/admin\/users\/([A-Za-z0-9\-]+)\/(block|unblock)$/);
      if (req.method === 'POST' && adminBlock) {
        const target = statusStore.data.users.find(x => x.id === adminBlock[1]);
        if (!target) return sendJson(res, 404, { error: 'משתמש לא נמצא' });
        if (isOwnerUser(target)) return sendJson(res, 400, { error: 'אי אפשר לחסום את בעל האפליקציה' });
        if (adminBlock[2] === 'block') {
          if (!isAdminBlocked(target.id)) statusStore.data.adminBlocks.push({ userId: target.id, byUserId: user.id, createdAt: now() });
        } else {
          statusStore.data.adminBlocks = statusStore.data.adminBlocks.filter(b => b.userId !== target.id);
        }
        statusStore.save();
        return sendJson(res, 200, { ok: true, adminBlocked: isAdminBlocked(target.id) });
      }
      const adminReportDel = p.match(/^\/admin\/reports\/([A-Za-z0-9\-]+)$/);
      if (req.method === 'DELETE' && adminReportDel) {
        const before = statusStore.data.reports.length;
        statusStore.data.reports = statusStore.data.reports.filter(r => r.id !== adminReportDel[1]);
        if (statusStore.data.reports.length === before) return sendJson(res, 404, { error: 'דיווח לא נמצא' });
        statusStore.save();
        return sendJson(res, 200, { ok: true });
      }
      return sendJson(res, 404, { error: 'לא נמצא' });
    }

    if (req.method === 'POST' && p === '/link-preview') {
      if (rateLimited('status:' + 'preview:' + user.id, 60, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי בקשות תצוגה מקדימה, נסה שוב מאוחר יותר' });
      const body = await readBody(req, MAX_BODY_STATUS);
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
      if (rateLimited('status:' + 'video:' + user.id, 20, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי סרטונים, נסה שוב מאוחר יותר' });
      const claimedDuration = parseInt(req.headers['x-video-duration-ms'] || '0', 10) || 0;
      const earlyError = videoError(claimedDuration, 1);
      if (earlyError) return sendJson(res, 400, { error: earlyError });
      const tmpFile = path.join(statusStore.videosDir, 'tmp-' + uid());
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
      fs.renameSync(tmpFile, path.join(statusStore.videosDir, videoId));
      if (!Array.isArray(statusStore.data.videos)) statusStore.data.videos = [];
      statusStore.data.videos.push({ id: videoId, userId: user.id, durationMs, size,
        contentType: type.contentType, createdAt: now(), usedByStatusId: null });
      statusStore.save();
      return sendJson(res, 201, { ok: true, videoId, durationMs, size });
    }

    if (req.method === 'POST' && p === '/statuses') {
      if (isAdminBlocked(user.id) && !isOwnerUser(user)) return sendJson(res, 403, { error: 'המשתמש חסום על ידי מנהל האפליקציה' });
      if (rateLimited('status:' + 'post:' + user.id, 30, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי סטטוסים, נסה שוב מאוחר יותר' });
      const body = await readBody(req, MAX_BODY_STATUS);
      const text = String(body.text || '').trim().slice(0, 1000);
      let imageId = null;
      if (body.imageBase64) {
        const buf = Buffer.from(String(body.imageBase64), 'base64');
        if (buf.length > MAX_IMAGE_BYTES) return sendJson(res, 400, { error: 'התמונה גדולה מדי' });
        if (buf.length < 100) return sendJson(res, 400, { error: 'תמונה לא תקינה' });
        imageId = uid() + '.jpg';
        fs.writeFileSync(path.join(statusStore.imagesDir, imageId), buf);
      }
      let video = null;
      if (body.videoId) {
        if (!Array.isArray(statusStore.data.videos)) statusStore.data.videos = [];
        video = statusStore.data.videos.find(v => v.id === String(body.videoId));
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
      statusStore.data.statuses.push(status);
      statusStore.save();
      return sendJson(res, 201, { ok: true, status: feedFor(user.id).find(s => s.id === status.id) });
    }

    const imgMatch = p.match(/^\/images\/([A-Za-z0-9\-]+\.jpg)$/);
    if (req.method === 'GET' && imgMatch) {
      const file = path.join(statusStore.imagesDir, imgMatch[1]);
      if (!fs.existsSync(file)) return sendJson(res, 404, { error: 'לא נמצא' });
      const data = fs.readFileSync(file);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': data.length, 'Cache-Control': 'private, max-age=3600' });
      return res.end(data);
    }

    const vidMatch = p.match(/^\/videos\/([A-Za-z0-9\-]+\.(?:mp4|3gp|webm))$/);
    if (req.method === 'GET' && vidMatch) {
      pruneExpired();
      const st = statusStore.data.statuses.find(x => x.videoId === vidMatch[1]);
      if (!st) return sendJson(res, 404, { error: 'לא נמצא' });
      if (isAdminBlocked(st.userId)) return sendJson(res, 403, { error: 'אין גישה לסטטוס הזה' });
      if (statusStore.data.blocks.some(b => b.byUserId === user.id && b.blockedUserId === st.userId))
        return sendJson(res, 403, { error: 'אין גישה לסטטוס הזה' });
      const file = path.join(statusStore.videosDir, vidMatch[1]);
      if (!fs.existsSync(file)) return sendJson(res, 404, { error: 'לא נמצא' });
      const meta = (statusStore.data.videos || []).find(v => v.id === vidMatch[1]) || {};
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
      const s = statusStore.data.statuses.find(x => x.id === delMatch[1]);
      if (!s) return sendJson(res, 404, { error: 'לא נמצא' });
      if (s.userId !== user.id) return sendJson(res, 403, { error: 'אפשר למחוק רק סטטוס שלך' });
      deleteStatusFiles(s);
      statusStore.data.statuses = statusStore.data.statuses.filter(x => x.id !== s.id);
      if (Array.isArray(statusStore.data.views)) statusStore.data.views = statusStore.data.views.filter(v => v.statusId !== s.id);
      statusStore.save();
      return sendJson(res, 200, { ok: true });
    }

    // רישום צפייה: כל צופה נספר פעם אחת לסטטוס; צפייה עצמית לא נספרת
    const viewMatch = p.match(/^\/statuses\/([A-Za-z0-9\-]+)\/view$/);
    if (req.method === 'POST' && viewMatch) {
      pruneExpired();
      const s = statusStore.data.statuses.find(x => x.id === viewMatch[1]);
      if (!s) return sendJson(res, 404, { error: 'לא נמצא' });
      if (s.userId === user.id) return sendJson(res, 200, { ok: true, counted: false });
      if (statusStore.data.blocks.some(b => b.byUserId === s.userId && b.blockedUserId === user.id)) {
        return sendJson(res, 403, { error: 'אין גישה לסטטוס הזה' });
      }
      if (rateLimited('status:' + 'view:' + user.id, 300, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי צפיות, נסה שוב מאוחר יותר' });
      if (!Array.isArray(statusStore.data.views)) statusStore.data.views = [];
      const existing = statusStore.data.views.find(v => v.statusId === s.id && v.viewerId === user.id);
      if (existing) return sendJson(res, 200, { ok: true, counted: false, viewedAt: existing.viewedAt });
      const view = { id: uid(), statusId: s.id, viewerId: user.id, viewedAt: now() };
      statusStore.data.views.push(view);
      statusStore.save();
      return sendJson(res, 201, { ok: true, counted: true, viewedAt: view.viewedAt });
    }

    // רשימת צופים — לבעל הסטטוס בלבד
    const viewsMatch = p.match(/^\/statuses\/([A-Za-z0-9\-]+)\/views$/);
    if (req.method === 'GET' && viewsMatch) {
      pruneExpired();
      const s = statusStore.data.statuses.find(x => x.id === viewsMatch[1]);
      if (!s) return sendJson(res, 404, { error: 'לא נמצא' });
      if (s.userId !== user.id) return sendJson(res, 403, { error: 'רק בעל הסטטוס רואה מי צפה' });
      const viewers = viewsFor(s.id);
      return sendJson(res, 200, { ok: true, viewCount: viewers.length, viewers });
    }

    const repMatch = p.match(/^\/statuses\/([A-Za-z0-9\-]+)\/report$/);
    if (req.method === 'POST' && repMatch) {
      const body = await readBody(req, MAX_BODY_STATUS);
      statusStore.data.reports.push({ id: uid(), statusId: repMatch[1], byUserId: user.id, reason: String(body.reason || '').slice(0, 500), createdAt: now() });
      statusStore.save();
      return sendJson(res, 200, { ok: true, message: 'הדיווח התקבל' });
    }

    const blockMatch = p.match(/^\/users\/([A-Za-z0-9\-]+)\/block$/);
    if (req.method === 'POST' && blockMatch) {
      if (blockMatch[1] === user.id) return sendJson(res, 400, { error: 'אי אפשר לחסום את עצמך' });
      if (!statusStore.data.blocks.some(b => b.byUserId === user.id && b.blockedUserId === blockMatch[1])) {
        statusStore.data.blocks.push({ byUserId: user.id, blockedUserId: blockMatch[1], createdAt: now() });
        statusStore.save();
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
}

// ============================================================
// תור לספר (/api) — מהשרת המקורי v1.0, בלי שינוי התנהגות
// ============================================================
// ---------- תור ----------
function getBarber(phone) {
  return barberStore.data.barbers.find(b => b.phone === phone) || null;
}
function ensureToday(barber) {
  const today = todayIsrael();
  if (barber.date !== today) {
    barber.date = today;
    barber.entries = [];
    barber.current = 0;
    barber.nextNumber = 1;
    barber.paused = false;
    // התור לא נפתח לבד בבוקר — הספר פותח אותו
    barber.isOpen = false;
  }
  return barber;
}
function waitingEntries(barber) {
  return barber.entries.filter(e => e.status === 'waiting').sort((a, b) => a.number - b.number);
}
function publicState(barber, full) {
  ensureToday(barber);
  const waiting = waitingEntries(barber);
  return {
    barber: {
      name: barber.name, phone: barber.phone, shopName: barber.shopName,
      openTime: barber.openTime, closeTime: barber.closeTime,
      avgMinutes: barber.avgMinutes, isOpen: barber.isOpen, paused: barber.paused,
      date: barber.date
    },
    current: barber.current,
    nextNumber: barber.nextNumber,
    waitingCount: waiting.length,
    // לציבור: מספרים בלבד, בלי שמות וטלפונים של לקוחות. לספר עצמו: הכול.
    entries: barber.entries
      .filter(e => e.status === 'waiting' || e.status === 'serving')
      .sort((a, b) => a.number - b.number)
      .map(e => full
        ? { number: e.number, name: e.name, phone: e.phone, status: e.status, source: e.source }
        : { number: e.number, status: e.status })
  };
}
function callNext(barber) {
  // מסיים את הנוכחי וקורא לבא בתור. מחזיר את המספר שנקרא, או 0 אם אין ממתינים.
  const cur = barber.entries.find(e => e.number === barber.current && e.status === 'serving');
  if (cur) cur.status = 'done';
  barber.current = 0;
  const next = waitingEntries(barber)[0];
  if (next) {
    next.status = 'serving';
    barber.current = next.number;
    return next.number;
  }
  return 0;
}


async function handleBarber(req, res, url) {
  const p = url.pathname;
  try {

    if (req.method === 'POST' && p === '/api/auth/request-code') {
      const body = await readBody(req, MAX_BODY_BARBER);
      const phone = normalizePhone(body.phone);
      const name = cleanText(body.name, 60);
      if (!name) return sendJson(res, 400, { error: 'צריך שם' });
      if (!validPhone(phone)) return sendJson(res, 400, { error: 'מספר טלפון לא תקין' });
      if (rateLimited('barber:' + 'otp:' + phone, 5, 10 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי בקשות, נסה שוב בעוד כמה דקות' });
      const code = SMS_PROVIDER === 'dev' ? '123456' : String(crypto.randomInt(100000, 1000000));
      barberStore.data.otps = barberStore.data.otps.filter(o => o.phone !== phone);
      barberStore.data.otps.push({ phone, name, hash: hashCode('barber', phone, code), exp: now() + 10 * 60 * 1000, tries: 0 });
      barberStore.save();
      const sent = (await sendSms('barber', phone, 'קוד ההתחברות שלך לתור לספר: ' + code)).ok;
      if (!sent) return sendJson(res, 502, { error: 'שליחת הקוד נכשלה' });
      const out = { ok: true, smsProvider: SMS_PROVIDER };
      if (SMS_PROVIDER === 'dev') out.devCode = code; // מצב בדיקה בלבד
      return sendJson(res, 200, out);
    }

    if (req.method === 'POST' && p === '/api/auth/verify') {
      const body = await readBody(req, MAX_BODY_BARBER);
      const phone = normalizePhone(body.phone);
      const code = String(body.code || '').trim();
      const otp = barberStore.data.otps.find(o => o.phone === phone);
      if (!otp || otp.exp < now()) return sendJson(res, 400, { error: 'הקוד פג, בקש קוד חדש' });
      otp.tries++;
      if (otp.tries > 5) { barberStore.data.otps = barberStore.data.otps.filter(o => o.phone !== phone); barberStore.save(); return sendJson(res, 429, { error: 'יותר מדי ניסיונות, בקש קוד חדש' }); }
      if (hashCode('barber', phone, code) !== otp.hash) { barberStore.save(); return sendJson(res, 400, { error: 'קוד שגוי' }); }
      barberStore.data.otps = barberStore.data.otps.filter(o => o.phone !== phone);
      let user = barberStore.data.users.find(u => u.phone === phone);
      if (!user) { user = { id: uid(), phone, name: otp.name, createdAt: now() }; barberStore.data.users.push(user); }
      else if (otp.name) user.name = otp.name;
      barberStore.save();
      return sendJson(res, 200, { ok: true, token: signToken(user, 'barber'), user: { name: user.name, phone: user.phone } });
    }

    // חיפוש ספר לפי טלפון + מצב תור ציבורי (בלי התחברות, בלי פרטי לקוחות)
    if (req.method === 'GET' && p === '/api/barber/search') {
      const phone = normalizePhone(url.searchParams.get('phone'));
      if (!validPhone(phone)) return sendJson(res, 400, { error: 'מספר טלפון לא תקין' });
      const barber = getBarber(phone);
      if (!barber) return sendJson(res, 404, { error: 'לא נמצא ספר עם המספר הזה. אולי הוא עוד לא פתח תור באפליקציה' });
      const state = publicState(barber, false);
      barberStore.save();
      return sendJson(res, 200, state);
    }

    // מכאן צריך התחברות
    const auth = verifyToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''), 'barber');
    if (!auth) return sendJson(res, 401, { error: 'צריך להתחבר' });
    const user = barberStore.data.users.find(u => u.id === auth.sub);
    if (!user) return sendJson(res, 401, { error: 'צריך להתחבר מחדש' });

    if (req.method === 'POST' && p === '/api/queue/join') {
      const body = await readBody(req, MAX_BODY_BARBER);
      const barber = getBarber(normalizePhone(body.barberPhone));
      if (!barber) return sendJson(res, 404, { error: 'הספר לא נמצא' });
      ensureToday(barber);
      if (!barber.isOpen) return sendJson(res, 400, { error: 'התור סגור כרגע' });
      const existing = barber.entries.find(e => e.phone === user.phone && (e.status === 'waiting' || e.status === 'serving'));
      if (existing) return sendJson(res, 200, { ok: true, number: existing.number, already: true, state: publicState(barber, false) });
      const entry = { number: barber.nextNumber++, name: user.name, phone: user.phone, status: 'waiting', source: 'app', createdAt: now() };
      barber.entries.push(entry);
      barberStore.save();
      return sendJson(res, 200, { ok: true, number: entry.number, state: publicState(barber, false) });
    }

    if (req.method === 'POST' && p === '/api/queue/cancel') {
      const body = await readBody(req, MAX_BODY_BARBER);
      const barber = getBarber(normalizePhone(body.barberPhone));
      if (!barber) return sendJson(res, 404, { error: 'הספר לא נמצא' });
      ensureToday(barber);
      const entry = barber.entries.find(e => e.phone === user.phone && e.status === 'waiting');
      if (entry) entry.status = 'cancelled';
      barberStore.save();
      return sendJson(res, 200, { ok: true, state: publicState(barber, false) });
    }

    if (req.method === 'GET' && p === '/api/queue/my') {
      const mine = [];
      for (const barber of barberStore.data.barbers) {
        ensureToday(barber);
        const e = barber.entries.find(x => x.phone === user.phone && (x.status === 'waiting' || x.status === 'serving'));
        if (e) mine.push({ barberPhone: barber.phone, shopName: barber.shopName, number: e.number, status: e.status, state: publicState(barber, false) });
      }
      barberStore.save();
      return sendJson(res, 200, { tickets: mine });
    }

    // ----- פעולות ספר (רק על התור של עצמו, לפי הטלפון המחובר) -----
    if (p.startsWith('/api/barber/')) {
      let barber = getBarber(user.phone);

      if (req.method === 'POST' && p === '/api/barber/open') {
        const body = await readBody(req, MAX_BODY_BARBER);
        if (!barber) {
          barber = { phone: user.phone, name: user.name, shopName: '', openTime: '09:00', closeTime: '19:00',
            avgMinutes: 20, isOpen: false, paused: false, date: '', current: 0, nextNumber: 1, entries: [] };
          barberStore.data.barbers.push(barber);
        }
        ensureToday(barber);
        barber.name = user.name;
        if (body.shopName !== undefined) barber.shopName = cleanText(body.shopName, 60) || ('המספרה של ' + user.name);
        if (body.openTime !== undefined) barber.openTime = cleanTime(body.openTime, barber.openTime);
        if (body.closeTime !== undefined) barber.closeTime = cleanTime(body.closeTime, barber.closeTime);
        if (body.avgMinutes !== undefined) barber.avgMinutes = Math.max(5, Math.min(120, parseInt(body.avgMinutes, 10) || 20));
        barber.isOpen = true;
        barber.paused = false;
        barberStore.save();
        return sendJson(res, 200, { ok: true, state: publicState(barber, true) });
      }

      if (!barber) return sendJson(res, 404, { error: 'עוד לא פתחת תור. לחץ פתח תור היום' });
      ensureToday(barber);

      if (req.method === 'GET' && p === '/api/barber/state') {
        barberStore.save();
        return sendJson(res, 200, { state: publicState(barber, true) });
      }
      if (req.method === 'POST' && p === '/api/barber/settings') {
        const body = await readBody(req, MAX_BODY_BARBER);
        if (body.shopName !== undefined) barber.shopName = cleanText(body.shopName, 60);
        if (body.openTime !== undefined) barber.openTime = cleanTime(body.openTime, barber.openTime);
        if (body.closeTime !== undefined) barber.closeTime = cleanTime(body.closeTime, barber.closeTime);
        if (body.avgMinutes !== undefined) barber.avgMinutes = Math.max(5, Math.min(120, parseInt(body.avgMinutes, 10) || barber.avgMinutes));
        if (body.isOpen !== undefined) barber.isOpen = !!body.isOpen;
        if (body.paused !== undefined) barber.paused = !!body.paused;
        barberStore.save();
        return sendJson(res, 200, { ok: true, state: publicState(barber, true) });
      }
      if (req.method === 'POST' && p === '/api/barber/next') {
        if (barber.paused) return sendJson(res, 400, { error: 'התור בהפסקה. חזור מהפסקה קודם' });
        const called = callNext(barber);
        barberStore.save();
        return sendJson(res, 200, { ok: true, called, state: publicState(barber, true) });
      }
      if (req.method === 'POST' && p === '/api/barber/finish') {
        const cur = barber.entries.find(e => e.number === barber.current && e.status === 'serving');
        if (cur) cur.status = 'done';
        barber.current = 0;
        barberStore.save();
        return sendJson(res, 200, { ok: true, state: publicState(barber, true) });
      }
      if (req.method === 'POST' && p === '/api/barber/skip') {
        const body = await readBody(req, MAX_BODY_BARBER);
        const num = parseInt(body.number, 10) || barber.current;
        const entry = barber.entries.find(e => e.number === num && (e.status === 'waiting' || e.status === 'serving'));
        if (entry) {
          entry.status = 'skipped';
          if (barber.current === num) barber.current = 0;
        }
        barberStore.save();
        return sendJson(res, 200, { ok: true, state: publicState(barber, true) });
      }
      if (req.method === 'POST' && p === '/api/barber/cancel-entry') {
        const body = await readBody(req, MAX_BODY_BARBER);
        const num = parseInt(body.number, 10);
        const entry = barber.entries.find(e => e.number === num && (e.status === 'waiting' || e.status === 'serving'));
        if (entry) {
          entry.status = 'cancelled';
          if (barber.current === num) barber.current = 0;
        }
        barberStore.save();
        return sendJson(res, 200, { ok: true, state: publicState(barber, true) });
      }
      if (req.method === 'POST' && p === '/api/barber/add-walkin') {
        const body = await readBody(req, MAX_BODY_BARBER);
        const name = cleanText(body.name, 60);
        const phone = body.phone ? normalizePhone(body.phone) : '';
        if (!name) return sendJson(res, 400, { error: 'צריך שם לקוח' });
        if (phone && !validPhone(phone)) return sendJson(res, 400, { error: 'מספר טלפון לא תקין' });
        if (!barber.isOpen) return sendJson(res, 400, { error: 'התור סגור. פתח את התור קודם' });
        const entry = { number: barber.nextNumber++, name, phone, status: 'waiting', source: 'walkin', createdAt: now() };
        barber.entries.push(entry);
        barberStore.save();
        return sendJson(res, 200, { ok: true, number: entry.number, state: publicState(barber, true) });
      }
      if (req.method === 'POST' && p === '/api/barber/reset-day') {
        barber.entries = [];
        barber.current = 0;
        barber.nextNumber = 1;
        barber.paused = false;
        barber.date = todayIsrael();
        barberStore.save();
        return sendJson(res, 200, { ok: true, state: publicState(barber, true) });
      }
    }

    return sendJson(res, 404, { error: 'לא נמצא' });
  } catch (e) {
    if (e.message === 'bad_json') return sendJson(res, 400, { error: 'בקשה לא תקינה' });
    if (e.message === 'too_large') return sendJson(res, 413, { error: 'בקשה גדולה מדי' });
    console.error(e);
    return sendJson(res, 500, { error: 'שגיאת שרת' });
  }
}

// ============================================================
// מיקום משפחתי (/family) — שיתוף מיקום חי לפי קוד משפחה
// ============================================================
// מודל פשוט כמו Life360 בקטן: הורה בוחר קוד משפחה (4–10 ספרות), כל בני
// המשפחה נרשמים עם אותו קוד + שם + טלפון + תפקיד (parent/child).
// הילד שולח מיקום כל כמה דקות, ההורה קורא את רשימת החברים ורואה לכל ילד
// מיקום אחרון וזמן עדכון. בלי טוקנים: הקוד הוא הסוד המשפחתי המשותף —
// מתאים לשימוש בתוך משפחה, לא אבטחה חזקה מול זרים שיודעים את הקוד.
function normalizeFamilyCode(c) {
  return String(c == null ? '' : c).replace(/\D/g, '');
}
function validFamilyCode(c) { return /^\d{4,10}$/.test(c); }
function familyMember(code, phone) {
  if (!Array.isArray(familyStore.data.members)) familyStore.data.members = [];
  return familyStore.data.members.find(m => m.familyCode === code && m.phone === phone) || null;
}
function publicFamilyMember(m) {
  return {
    role: m.role, name: m.name || '', phone: m.phone,
    lat: (typeof m.lat === 'number') ? m.lat : null,
    lng: (typeof m.lng === 'number') ? m.lng : null,
    updatedAt: m.lastTs || 0,
    registeredAt: m.createdAt || 0
  };
}

async function handleFamily(req, res, url) {
  const p = url.pathname;
  try {
    if (req.method === 'GET' && p === '/family/health') {
      return sendJson(res, 200, { ok: true, family: 'ok' });
    }

    if (req.method === 'POST' && p === '/family/register') {
      const body = await readBody(req, MAX_BODY_FAMILY);
      const code = normalizeFamilyCode(body.familyCode);
      const role = (body.role === 'parent' || body.role === 'child') ? body.role : '';
      const name = cleanText(body.name, 60);
      const phone = normalizePhone(body.phone);
      if (!validFamilyCode(code)) return sendJson(res, 400, { error: 'קוד משפחה לא תקין (4 עד 10 ספרות)' });
      if (!role) return sendJson(res, 400, { error: 'צריך לבחור תפקיד: הורה או ילד' });
      if (!name) return sendJson(res, 400, { error: 'צריך שם' });
      if (!validPhone(phone)) return sendJson(res, 400, { error: 'מספר טלפון לא תקין' });
      if (rateLimited('family:register:' + code + ':' + phone, 20, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי בקשות, נסה שוב מאוחר יותר' });
      let m = familyMember(code, phone);
      if (!m) {
        m = { familyCode: code, role, name, phone, lat: null, lng: null, lastTs: 0, createdAt: now() };
        familyStore.data.members.push(m);
      } else {
        m.role = role; m.name = name; // רישום חוזר מעדכן שם/תפקיד, לא יוצר כפילות
      }
      familyStore.save();
      return sendJson(res, 200, { ok: true, member: publicFamilyMember(m) });
    }

    if (req.method === 'POST' && p === '/family/location') {
      const body = await readBody(req, MAX_BODY_FAMILY);
      const code = normalizeFamilyCode(body.familyCode);
      const phone = normalizePhone(body.phone);
      const lat = Number(body.lat), lng = Number(body.lng);
      if (!validFamilyCode(code)) return sendJson(res, 400, { error: 'קוד משפחה לא תקין' });
      if (!validPhone(phone)) return sendJson(res, 400, { error: 'מספר טלפון לא תקין' });
      if (!isFinite(lat) || !isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180)
        return sendJson(res, 400, { error: 'מיקום לא תקין' });
      const m = familyMember(code, phone);
      if (!m) return sendJson(res, 404, { error: 'החבר לא רשום במשפחה הזו. צריך להירשם קודם.' });
      if (rateLimited('family:loc:' + code + ':' + phone, 240, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי עדכוני מיקום, נסה שוב מאוחר יותר' });
      let ts = Number(body.ts);
      if (!isFinite(ts) || ts <= 0 || ts > now() + 5 * 60 * 1000) ts = now(); // חותמת עתידית/חסרה — זמן השרת
      m.lat = lat; m.lng = lng; m.lastTs = ts;
      familyStore.save();
      return sendJson(res, 200, { ok: true, updatedAt: ts });
    }

    if (req.method === 'GET' && p === '/family/members') {
      const code = normalizeFamilyCode(url.searchParams.get('code'));
      if (!validFamilyCode(code)) return sendJson(res, 400, { error: 'קוד משפחה לא תקין' });
      if (!Array.isArray(familyStore.data.members)) familyStore.data.members = [];
      const members = familyStore.data.members
        .filter(m => m.familyCode === code)
        .map(publicFamilyMember)
        .sort((a, b) => (a.role === b.role ? 0 : a.role === 'child' ? -1 : 1) || String(a.name).localeCompare(String(b.name)));
      return sendJson(res, 200, { ok: true, members });
    }

    return sendJson(res, 404, { error: 'לא נמצא' });
  } catch (e) {
    if (e.message === 'too_large') return sendJson(res, 413, { error: 'הבקשה גדולה מדי' });
    if (e.message === 'bad_json') return sendJson(res, 400, { error: 'בקשה לא תקינה' });
    console.error(e);
    return sendJson(res, 500, { error: 'שגיאת שרת' });
  }
}

// ============================================================
// קישורי AliExpress (/links) — שיתוף קישורים + הגרלה חודשית
// ============================================================
// מודל פשוט: נרשמים עם שם וטלפון (בלי SMS ובלי טוקן), משתפים קישורים,
// כולם רואים את הפיד ואת רשימת החברים, וההגרלה רצה על המכשיר מתוך רשימת
// הנרשמים — השרת רק שומר את הזוכה ואת היסטוריית הזוכים.
function linksMember(phone) {
  if (!Array.isArray(linksStore.data.members)) linksStore.data.members = [];
  return linksStore.data.members.find(m => m.phone === phone) || null;
}
function publicLinksMember(m) {
  return { name: m.name || '', phone: m.phone, joinedAt: m.joinedAt || 0 };
}
function publicSharedLink(l) {
  const m = linksMember(l.phone);
  return { id: l.id, url: l.url, title: l.title || '', phone: l.phone,
    previewImage: l.previewImage || '', previewTitle: l.previewTitle || '',
    sharedBy: l.name || (m ? m.name : ''), createdAt: l.createdAt || 0 };
}
function publicRaffle(r) {
  return { id: r.id, winnerPhone: r.winnerPhone, winnerName: r.winnerName || '',
    prize: r.prize || '', createdAt: r.createdAt || 0 };
}
function validHttpUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch (e) { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  if (!u.hostname) return null;
  if (String(raw).length > 2048) return null;
  return u.toString();
}

async function handleLinks(req, res, url) {
  const p = url.pathname;
  try {
    if (req.method === 'GET' && p === '/links/health') {
      return sendJson(res, 200, { ok: true, links: 'ok' });
    }

    if (req.method === 'POST' && p === '/links/register') {
      const body = await readBody(req, MAX_BODY_LINKS);
      const name = cleanText(body.name, 60);
      const phone = normalizePhone(body.phone);
      if (!name) return sendJson(res, 400, { error: 'צריך שם' });
      if (!validPhone(phone)) return sendJson(res, 400, { error: 'מספר טלפון לא תקין' });
      if (rateLimited('links:register:' + phone, 20, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי בקשות, נסה שוב מאוחר יותר' });
      let m = linksMember(phone);
      if (!m) {
        m = { name, phone, joinedAt: now() };
        linksStore.data.members.push(m);
      } else {
        m.name = name; // הרשמה חוזרת עם אותו טלפון מעדכנת את השם, לא יוצרת כפילות
      }
      linksStore.save();
      return sendJson(res, 200, { ok: true, member: publicLinksMember(m) });
    }

    if (req.method === 'POST' && p === '/links/share') {
      const body = await readBody(req, MAX_BODY_LINKS);
      const phone = normalizePhone(body.phone);
      if (!validPhone(phone)) return sendJson(res, 400, { error: 'מספר טלפון לא תקין' });
      const m = linksMember(phone);
      if (!m) return sendJson(res, 404, { error: 'צריך להירשם קודם כדי לשתף קישור' });
      const linkUrl = validHttpUrl(body.url);
      if (!linkUrl) return sendJson(res, 400, { error: 'קישור לא תקין. צריך קישור http או https.' });
      if (rateLimited('links:share:' + phone, 60, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי קישורים, נסה שוב מאוחר יותר' });
      // תצוגה מקדימה (og:image / og:title שהאפליקציה חילצה מהעמוד) — אופציונלי;
      // previewImage חייב להיות URL http/https תקין, אחרת פשוט לא נשמר.
      const previewImage = body.previewImage ? (validHttpUrl(body.previewImage) || '') : '';
      const link = { id: uid(), phone, name: m.name, url: linkUrl,
        title: cleanText(body.title, 120),
        previewImage, previewTitle: cleanText(body.previewTitle, 200),
        createdAt: now() };
      if (!Array.isArray(linksStore.data.links)) linksStore.data.links = [];
      linksStore.data.links.push(link);
      linksStore.save();
      return sendJson(res, 201, { ok: true, link: publicSharedLink(link) });
    }

    if (req.method === 'GET' && p === '/links/feed') {
      if (!Array.isArray(linksStore.data.links)) linksStore.data.links = [];
      const links = linksStore.data.links.map(publicSharedLink).sort((a, b) => b.createdAt - a.createdAt);
      return sendJson(res, 200, { ok: true, count: links.length, links });
    }

    if (req.method === 'GET' && p === '/links/members') {
      const members = linksStore.data.members.map(publicLinksMember).sort((a, b) => a.joinedAt - b.joinedAt);
      return sendJson(res, 200, { ok: true, count: members.length, members });
    }

    if (req.method === 'POST' && p === '/links/raffle') {
      const body = await readBody(req, MAX_BODY_LINKS);
      const winnerPhone = normalizePhone(body.winnerPhone);
      if (!validPhone(winnerPhone)) return sendJson(res, 400, { error: 'מספר טלפון לא תקין' });
      const winner = linksMember(winnerPhone);
      if (!winner) return sendJson(res, 404, { error: 'הזוכה לא נמצא ברשימת הנרשמים' });
      const raffle = { id: uid(), winnerPhone, winnerName: winner.name,
        prize: cleanText(body.prize, 120), createdAt: now() };
      if (!Array.isArray(linksStore.data.raffles)) linksStore.data.raffles = [];
      linksStore.data.raffles.push(raffle);
      linksStore.save();
      return sendJson(res, 201, { ok: true, raffle: publicRaffle(raffle) });
    }

    if (req.method === 'GET' && p === '/links/raffles') {
      if (!Array.isArray(linksStore.data.raffles)) linksStore.data.raffles = [];
      const raffles = linksStore.data.raffles.map(publicRaffle).sort((a, b) => b.createdAt - a.createdAt);
      return sendJson(res, 200, { ok: true, count: raffles.length, raffles });
    }

    return sendJson(res, 404, { error: 'לא נמצא' });
  } catch (e) {
    if (e.message === 'too_large') return sendJson(res, 413, { error: 'הבקשה גדולה מדי' });
    if (e.message === 'bad_json') return sendJson(res, 400, { error: 'בקשה לא תקינה' });
    console.error(e);
    return sendJson(res, 500, { error: 'שגיאת שרת' });
  }
}

// ============================================================
// שעון נוכחות (/attendance) — החתמות כניסה/יציאה לעסק לפי קוד עסק
// ============================================================
// מודל פשוט: המעסיק בוחר קוד עסק, כל עובד נרשם עם שם + טלפון + אותו קוד.
// הזמן נקבע תמיד בשרת (שעון ישראל) — האפליקציה לא שולחת זמן בכלל, כך שאי
// אפשר לזייף שעות מהטלפון. כניסה כפולה בלי יציאה ויציאה בלי כניסה נדחות.
// בלי טוקנים ובלי SMS: קוד העסק הוא הסוד המשותף (מצב בדיקה).
const IL_DTF = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
function israelParts(ts) {
  const parts = {};
  for (const p of IL_DTF.formatToParts(new Date(ts))) parts[p.type] = p.value;
  return {
    date: parts.year + '-' + parts.month + '-' + parts.day,
    time: parts.hour + ':' + parts.minute,
    month: parts.year + '-' + parts.month
  };
}
function normalizeBusinessCode(c) {
  return String(c == null ? '' : c).trim().replace(/\s+/g, ' ');
}
function validBusinessCode(c) { return c.length >= 2 && c.length <= 24; }
function attEmployees() {
  if (!Array.isArray(attendanceStore.data.employees)) attendanceStore.data.employees = [];
  return attendanceStore.data.employees;
}
function attClocksAll() {
  if (!Array.isArray(attendanceStore.data.clocks)) attendanceStore.data.clocks = [];
  return attendanceStore.data.clocks;
}
function attEmployee(code, phone) {
  return attEmployees().find(e => e.businessCode === code && e.phone === phone) || null;
}
function attClocksOf(code, phone) {
  return attClocksAll()
    .filter(c => c.businessCode === code && (phone == null || c.phone === phone))
    .slice()
    .sort((a, b) => a.ts - b.ts);
}
// ההחתמה האחרונה של העובד: אם היא כניסה — יש כניסה פתוחה.
function attOpenClock(code, phone) {
  const list = attClocksOf(code, phone);
  if (!list.length) return null;
  const last = list[list.length - 1];
  return last.type === 'in' ? last : null;
}
function publicClock(c) {
  const e = attEmployee(c.businessCode, c.phone);
  return { id: c.id, phone: c.phone, name: e ? e.name : '', type: c.type,
    ts: c.ts, date: c.date, time: c.time };
}
// זיווג כניסה→יציאה מתוך רשימת החתמות ממוינת. דקות של זוג נספרות ליום של
// הכניסה (כך משמרת לילה שחוצה חצות נספרת כולה ביום שהתחילה). מחזיר גם
// מפת דקות לפי תאריך ואת הכניסה הפתוחה האחרונה אם יש.
function attPair(clocks) {
  const byDate = new Map();
  let totalMinutes = 0;
  let open = null;
  for (const c of clocks) {
    if (c.type === 'in') {
      open = c; // כניסה על כניסה לא אמורה לקרות (השרת חוסם), הגנה בלבד
    } else if (c.type === 'out' && open) {
      const mins = Math.max(0, Math.floor((c.ts - open.ts) / 60000));
      totalMinutes += mins;
      byDate.set(open.date, (byDate.get(open.date) || 0) + mins);
      open = null;
    }
  }
  return { totalMinutes, byDate, open };
}
function hoursOf(minutes) { return Math.round((minutes / 60) * 100) / 100; }

function attReport(code, month) {
  const employees = attEmployees()
    .filter(e => e.businessCode === code)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)))
    .map(e => {
      const clocks = attClocksOf(code, e.phone);
      const pair = attPair(clocks);
      const dayMap = new Map();
      for (const c of clocks) {
        if (c.month !== month) continue;
        if (!dayMap.has(c.date)) dayMap.set(c.date, { date: c.date, entries: [], minutes: 0, open: false });
        dayMap.get(c.date).entries.push(publicClock(c));
      }
      let totalMinutes = 0;
      for (const [date, mins] of pair.byDate) {
        if (!date.startsWith(month)) continue;
        totalMinutes += mins;
        if (!dayMap.has(date)) dayMap.set(date, { date, entries: [], minutes: 0, open: false });
        dayMap.get(date).minutes = mins;
      }
      if (pair.open && pair.open.month === month && dayMap.has(pair.open.date)) {
        dayMap.get(pair.open.date).open = true;
      }
      const days = Array.from(dayMap.values()).sort((a, b) => a.date < b.date ? -1 : 1);
      for (const d of days) d.hours = hoursOf(d.minutes);
      return { name: e.name, phone: e.phone, days, totalMinutes, totalHours: hoursOf(totalMinutes) };
    });
  return { month, employees };
}

async function handleAttendance(req, res, url) {
  const p = url.pathname;
  try {
    if (req.method === 'GET' && p === '/attendance/health') {
      return sendJson(res, 200, { ok: true, attendance: 'ok' });
    }

    if (req.method === 'POST' && p === '/attendance/register') {
      const body = await readBody(req, MAX_BODY_ATTENDANCE);
      const name = cleanText(body.name, 60);
      const phone = normalizePhone(body.phone);
      const code = normalizeBusinessCode(body.businessCode);
      if (!name) return sendJson(res, 400, { error: 'צריך שם' });
      if (!validPhone(phone)) return sendJson(res, 400, { error: 'מספר טלפון לא תקין' });
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין (2 עד 24 תווים)' });
      if (rateLimited('attendance:register:' + code + ':' + phone, 20, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי בקשות, נסה שוב מאוחר יותר' });
      let e = attEmployee(code, phone);
      if (!e) {
        e = { businessCode: code, name, phone, createdAt: now(), updatedAt: now() };
        attEmployees().push(e);
      } else {
        e.name = name; e.updatedAt = now(); // רישום חוזר מעדכן שם, לא יוצר כפילות
      }
      attendanceStore.save();
      return sendJson(res, 200, { ok: true, employee: { name: e.name, phone: e.phone, businessCode: e.businessCode } });
    }

    if (req.method === 'POST' && p === '/attendance/clock') {
      const body = await readBody(req, MAX_BODY_ATTENDANCE);
      const phone = normalizePhone(body.phone);
      const code = normalizeBusinessCode(body.businessCode);
      const type = (body.type === 'in' || body.type === 'out') ? body.type : '';
      if (!validPhone(phone)) return sendJson(res, 400, { error: 'מספר טלפון לא תקין' });
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין' });
      if (!type) return sendJson(res, 400, { error: 'צריך לבחור כניסה או יציאה' });
      const emp = attEmployee(code, phone);
      if (!emp) return sendJson(res, 404, { error: 'העובד לא רשום בעסק הזה. צריך להירשם קודם.' });
      if (rateLimited('attendance:clock:' + code + ':' + phone, 120, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי החתמות, נסה שוב מאוחר יותר' });
      const open = attOpenClock(code, phone);
      if (type === 'in' && open) {
        return sendJson(res, 400, { error: 'כבר החתמת כניסה בשעה ' + open.time + ' (' + open.date + '). צריך להחתים יציאה קודם.' });
      }
      if (type === 'out' && !open) {
        return sendJson(res, 400, { error: 'אין כניסה פתוחה. צריך להחתים כניסה קודם.' });
      }
      // הזמן נקבע כאן, בשרת, בשעון ישראל — לא מגיע מהטלפון בכלל.
      const ts = now();
      const parts = israelParts(ts);
      const rec = { id: uid(), businessCode: code, phone, type, ts, date: parts.date, time: parts.time, month: parts.month };
      attClocksAll().push(rec);
      attendanceStore.save();
      return sendJson(res, 201, { ok: true, clock: publicClock(rec), state: type === 'in' ? 'in' : 'out' });
    }

    if (req.method === 'GET' && p === '/attendance/today') {
      const code = normalizeBusinessCode(url.searchParams.get('code'));
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין' });
      const today = todayIsrael();
      const present = [];
      for (const e of attEmployees().filter(x => x.businessCode === code)) {
        const open = attOpenClock(code, e.phone);
        if (open) present.push({ name: e.name, phone: e.phone, since: open.time, sinceDate: open.date, sinceTs: open.ts });
      }
      present.sort((a, b) => a.sinceTs - b.sinceTs);
      const clocks = attClocksOf(code, null).filter(c => c.date === today).map(publicClock);
      return sendJson(res, 200, { ok: true, date: today, present, clocks });
    }

    if (req.method === 'GET' && p === '/attendance/report') {
      const code = normalizeBusinessCode(url.searchParams.get('code'));
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין' });
      let month = String(url.searchParams.get('month') || '');
      if (!/^\d{4}-\d{2}$/.test(month)) month = israelParts(now()).month;
      return sendJson(res, 200, Object.assign({ ok: true }, attReport(code, month)));
    }

    return sendJson(res, 404, { error: 'לא נמצא' });
  } catch (e) {
    if (e.message === 'too_large') return sendJson(res, 413, { error: 'הבקשה גדולה מדי' });
    if (e.message === 'bad_json') return sendJson(res, 400, { error: 'בקשה לא תקינה' });
    console.error(e);
    return sendJson(res, 500, { error: 'שגיאת שרת' });
  }
}

// ---------- שרת אחד, ניתוב לפי נתיב ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  // /health אחד לשני השירותים, עם כל השדות שכל שרת מקורי החזיר:
  // StatusOne: ok, smsProvider, ownerConfigured, maxVideoDurationMs, maxVideoBytes
  // תור לספר: ok, app, version, smsProvider (app/version כעת מתארים את השרת המשולב,
  // והגרסאות של כל אפליקציה נמצאות תחת services)
  if (req.method === 'GET' && p === '/health') {
    return sendJson(res, 200, {
      ok: true,
      app: 'combined',
      version: '1.3.0',
      services: [
        { name: 'statusone', version: '1.7.0', basePath: '/' },
        { name: 'barber-queue', version: '1.0.0', basePath: '/api' },
        { name: 'family-locator', version: '3.0.0', basePath: '/family' },
        { name: 'links', version: '1.1.0', basePath: '/links' },
        { name: 'attendance', version: '1.0.0', basePath: '/attendance' }
      ],
      family: 'ok',
      links: 'ok',
      attendance: 'ok',
      smsProvider: SMS_PROVIDER,
      ownerConfigured: !!(OWNER_PHONE && validPhone(OWNER_PHONE)),
      maxVideoDurationMs: MAX_VIDEO_DURATION_MS,
      maxVideoBytes: MAX_VIDEO_BYTES
    });
  }
  if (p === '/api' || p.startsWith('/api/')) return handleBarber(req, res, url);
  if (p === '/family' || p.startsWith('/family/')) return handleFamily(req, res, url);
  if (p === '/links' || p.startsWith('/links/')) return handleLinks(req, res, url);
  if (p === '/attendance' || p.startsWith('/attendance/')) return handleAttendance(req, res, url);
  return handleStatus(req, res, url);
});

if (require.main === module) {
  server.listen(PORT, () => console.log('שרת משולב (StatusOne + תור לספר + מיקום משפחתי + קישורי AliExpress + שעון נוכחות) — מאזין על פורט ' + server.address().port + ' (SMS: ' + SMS_PROVIDER + ')'));
}
module.exports = { server, statusStore, barberStore, familyStore, linksStore, attendanceStore, normalizePhone, validPhone, feedFor, viewsFor, STATUS_TTL_MS, isOwnerPhone, isOwnerUser, isAdminBlocked,
  normalizeFamilyCode, validFamilyCode, handleFamily, handleLinks, handleAttendance, israelParts, attPair, attReport, validHttpUrl,
  isPrivateIp, validatePreviewUrl, parseLinkPreview, sanitizeLink, extractUrlFromText, fetchLinkPreview,
  detectVideoType, mp4DurationMs, videoError, MAX_VIDEO_DURATION_MS, MAX_VIDEO_BYTES };
