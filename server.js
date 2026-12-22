// סטטוסים של דוד — שרת Node בלי תלויות חיצוניות.
// אחסון: קובץ JSON + קבצי תמונות בתיקיית DATA_DIR (שכבת Store ניתנת להחלפה במסד אמיתי).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');

const PORT = parseInt(process.env.PORT || '8080', 10);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SECRET = process.env.TOKEN_SECRET || '';
const SMS_PROVIDER = (process.env.SMS_PROVIDER || 'dev').toLowerCase(); // dev | twilio | webhook
const IS_PROD = process.env.NODE_ENV === 'production';
const STATUS_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_BODY = 3 * 1024 * 1024; // כולל תמונה base64
const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024;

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
    fs.mkdirSync(this.imagesDir, { recursive: true });
    this.data = { users: [], statuses: [], otps: [], reports: [], blocks: [], views: [] };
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
function pruneExpired() {
  const t = now();
  const before = store.data.statuses.length;
  store.data.statuses = store.data.statuses.filter(s => s.expiresAt > t);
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
  return store.data.statuses
    .filter(s => !blocked.has(s.userId))
    .sort((a, b) => b.createdAt - a.createdAt) // מי שהעלה אחרון — בראש
    .map(s => {
      const u = store.data.users.find(x => x.id === s.userId) || {};
      const mine = s.userId === userId;
      return {
        id: s.id, userId: s.userId, name: u.name || '', phone: u.phone || '',
        text: s.text || '', imageId: s.imageId || null,
        createdAt: s.createdAt, expiresAt: s.expiresAt, mine,
        // מספר צופים רק לבעל הסטטוס; אחרים לא רואים צפיות בכלל
        viewCount: mine ? viewsFor(s.id).length : null
      };
    });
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
    if (req.method === 'GET' && p === '/health') return sendJson(res, 200, { ok: true, smsProvider: SMS_PROVIDER });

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
      const sent = await sendSms(phone, 'קוד האימות שלך לסטטוסים של דוד: ' + code);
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
      return sendJson(res, 200, { ok: true, token: signToken(user), user: { id: user.id, name: user.name, phone: user.phone } });
    }

    // מכאן — דורש התחברות
    const user = authUser(req);
    if (!user) return sendJson(res, 401, { error: 'צריך להתחבר' });

    if (req.method === 'GET' && p === '/statuses') {
      return sendJson(res, 200, { statuses: feedFor(user.id) });
    }

    if (req.method === 'POST' && p === '/statuses') {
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
      if (!text && !imageId) return sendJson(res, 400, { error: 'סטטוס ריק' });
      const t = now();
      const status = { id: uid(), userId: user.id, text, imageId, createdAt: t, expiresAt: t + STATUS_TTL_MS };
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

    const delMatch = p.match(/^\/statuses\/([A-Za-z0-9\-]+)$/);
    if (req.method === 'DELETE' && delMatch) {
      const s = store.data.statuses.find(x => x.id === delMatch[1]);
      if (!s) return sendJson(res, 404, { error: 'לא נמצא' });
      if (s.userId !== user.id) return sendJson(res, 403, { error: 'אפשר למחוק רק סטטוס שלך' });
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
  server.listen(PORT, () => console.log('סטטוסים של דוד — שרת מאזין על פורט ' + PORT + ' (SMS: ' + SMS_PROVIDER + ')'));
}
module.exports = { server, store, normalizePhone, validPhone, feedFor, viewsFor, STATUS_TTL_MS };
