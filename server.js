// שרת משולב — StatusOne + תור לספר + מיקום משפחתי + קישורי AliExpress + שעון נוכחות + סוכן לקוחות + הזמנות שווארמה + מתכוני AI + הגבאי + השומר, Node בלי תלויות חיצוניות.
// שירות אחד ב-Render: StatusOne בשורש (/auth/*, /statuses, /admin/*, /media/video),
// תור לספר תחת /api/*, מיקום משפחתי תחת /family/*, קישורי AliExpress תחת /links/*,
// שעון נוכחות תחת /attendance/*, סוכן לקוחות תחת /agent/*, הזמנות שווארמה תחת /shawarma/*,
// מתכוני AI של "מתכונים של דוד" תחת /recipes/* (מפתח Gemini של דוד במשתנה סביבה בלבד),
// הגבאי תחת /gabai/* (סנכרון נתוני בית כנסת לאפליקציית "הגבאי"),
// השומר תחת /guard/* (התראות חירום קהילתיות לאפליקציית "השומר"),
// והקאשבק תחת /cashback/* (אפליקציית "קאשבק של דוד" — AliExpress בלבד בגרסה ראשונה),
// ובוט טלגרם לקאשבק תחת /telegram/webhook (חדש ב־1.9.4; מבצעים אוטומטיים
// מה־API — חדש ב־1.9.8; מנויי מבצעים בבוט + יעד מבצעים ניתן לשינוי — חדש ב־1.11.4; כפתורי המשך לטלגרם בדף תוצאת ההרשמה + חיבור אוטומטי ב־/start עם קוד — חדש ב־1.11.5) — בדיוק כמו בשרתים המקוריים, בלי לשנות את האפליקציות הקיימות.
// אחסון נפרד לכל אפליקציה בתוך DATA_DIR: status/ (data.json + images + videos), barber/ (data.json), family/ (data.json), links/ (data.json), attendance/ (data.json), agent/ (data.json), shawarma/ (data.json), recipes/ (data.json — ספירת מכסת AI יומית בלבד), gabai/ (data.json), guard/ (data.json), cashback/ (data.json).
'use strict';
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');

const PORT = parseInt(process.env.PORT || '8080', 10);
// ---------- תיקיית הנתונים: דיסק קבוע + הגירה חד־פעמית (חדש ב־1.11.3) ----------
// ב־Render הדיסק הקבוע מחובר ל־/var/data, אבל ה־Dockerfile הישן קבע
// DATA_DIR=/data — תיקייה זמנית של המכל, שנמחקת בכל פריסה. כך קרה
// שמשתמשי הקאשבק, קישור השותפים וחיבורי הבוט לטלגרם "נעלמו" אחרי כל
// עדכון, למרות שהשמירה עצמה עבדה (הנתונים חיו עד הפריסה הבאה).
// הכלל מעכשיו: בשרת חי (Render), אם הדיסק הקבוע קיים ב־/var/data
// ו־DATA_DIR לא מצביע לתוכו — משתמשים בדיסק. בפיתוח מקומי אין שינוי:
// DATA_DIR ממשתנה הסביבה, או תיקיית data ליד server.js, כמו תמיד.
// ובנוסף, הגירה חד־פעמית בעלייה: אם בתיקיית היעד חסר קובץ נתונים
// ובאחת התיקיות הישנות הוא קיים — מעתיקים אותו, כדי שנתונים ששרדו
// במכל הנוכחי לא יאבדו במעבר לדיסק.
const PERSISTENT_DISK_DIR = '/var/data';
function resolveDataDir() {
  const envDir = process.env.DATA_DIR || '';
  const onServer = !!process.env.RENDER || process.env.NODE_ENV === 'production';
  if (onServer && fs.existsSync(PERSISTENT_DISK_DIR) && envDir !== PERSISTENT_DISK_DIR && !envDir.startsWith(PERSISTENT_DISK_DIR + '/')) {
    if (envDir) console.log('[data] DATA_DIR=' + envDir + ' אינו על הדיסק הקבוע — עוברים ל־' + PERSISTENT_DISK_DIR);
    return PERSISTENT_DISK_DIR;
  }
  return envDir || path.join(__dirname, 'data');
}
const DATA_DIR = resolveDataDir();
function legacyDataDirs() {
  const out = [];
  const candidates = [process.env.DATA_DIR || '', '/data', path.join(__dirname, 'data'), path.join(process.cwd(), 'data')];
  for (const c of candidates) {
    if (c && path.resolve(c) !== path.resolve(DATA_DIR) && !out.includes(c)) out.push(c);
  }
  return out;
}
function migrateLegacyData() {
  const services = ['status', 'barber', 'family', 'links', 'attendance', 'agent', 'shawarma', 'recipes', 'gabai', 'guard', 'cashback'];
  for (const legacy of legacyDataDirs()) {
    for (const svc of services) {
      const files = svc === 'cashback' ? ['data.json', 'telegram.json'] : ['data.json'];
      for (const f of files) {
        const src = path.join(legacy, svc, f);
        const dst = path.join(DATA_DIR, svc, f);
        try {
          if (!fs.existsSync(dst) && fs.existsSync(src)) {
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            fs.copyFileSync(src, dst);
            console.log('[data] הועתק ' + src + ' → ' + dst);
          }
        } catch (e) { console.error('[data] הגירת ' + src + ' נכשלה:', e.message); }
      }
      if (svc === 'status') {
        for (const sub of ['images', 'videos']) {
          const srcDir = path.join(legacy, 'status', sub);
          const dstDir = path.join(DATA_DIR, 'status', sub);
          try {
            if (fs.existsSync(srcDir) && (!fs.existsSync(dstDir) || fs.readdirSync(dstDir).length === 0)) {
              fs.mkdirSync(dstDir, { recursive: true });
              for (const name of fs.readdirSync(srcDir)) {
                const s2 = path.join(srcDir, name);
                const d2 = path.join(dstDir, name);
                if (fs.statSync(s2).isFile() && !fs.existsSync(d2)) fs.copyFileSync(s2, d2);
              }
            }
          } catch (e) { console.error('[data] הגירת מדיה של status נכשלה:', e.message); }
        }
      }
    }
  }
}
migrateLegacyData();
console.log('[data] DATA_DIR = ' + DATA_DIR);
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
const MAX_BODY_AGENT = 64 * 1024;        // סוכן לקוחות
const MAX_BODY_SHAWARMA = 64 * 1024;     // הזמנות שווארמה
const MAX_BODY_RECIPES = 64 * 1024;      // מתכוני AI
const MAX_BODY_GABAI = 4 * 1024 * 1024;  // הגבאי: סנכרון מלא של כל נתוני בית הכנסת
const MAX_BODY_GUARD = 64 * 1024;        // השומר: הרשמה/מיקום/התראות
const MAX_BODY_CASHBACK = 4 * 1024 * 1024; // קאשבק: כולל העלאת דוח עמלות CSV בדף הניהול
// מפתח ה־Gemini של דוד למתכוני AI — רק ממשתנה סביבה בשרת. אף פעם לא בקוד ולא ב־git.
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
// ברירת מחדל Flash-Lite: במכסה החינמית (דצמבר 2026) מודלי Flash רגילים נותנים רק
// כ־20 בקשות ביום לפרויקט, ו־Flash-Lite כ־500 ביום — וזו מכסה אחת לכל המשתמשים יחד.
// דוד יכול להחליף מודל במשתנה הסביבה GEMINI_MODEL ב־Render, בלי לגעת בקוד.
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const RECIPES_DAILY_LIMIT = 5; // בקשות AI ביום לכל מכשיר במצב שרת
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
const agentStore = new JsonStore(path.join(DATA_DIR, 'agent'),
  { businesses: [], qas: [], leads: [], log: [] }, []);
const shawarmaStore = new JsonStore(path.join(DATA_DIR, 'shawarma'),
  { businesses: [], menu: [], orders: [] }, []);
const recipesStore = new JsonStore(path.join(DATA_DIR, 'recipes'),
  { usage: {} }, []);
const gabaiStore = new JsonStore(path.join(DATA_DIR, 'gabai'),
  { synagogues: [], data: {} }, []);
const guardStore = new JsonStore(path.join(DATA_DIR, 'guard'),
  { users: [], alerts: [] }, []);
const cashbackStore = new JsonStore(path.join(DATA_DIR, 'cashback'),
  { users: [], credits: [], withdrawals: [], bonuses: [], settings: { cashbackPercent: 50, affiliateLink: '', trackingParam: 'af', referralBonusIls: 5, minWithdrawIls: 50, usdIlsRate: 3.7 }, nextCode: 1001, aeOrders: [], aeUnmatched: [], aeSync: { lastSync: 0, lastResult: null } }, []);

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
      return { name: e.name, phone: e.phone, hourlyRate: e.hourlyRate || 0, days, totalMinutes, totalHours: hoursOf(totalMinutes) };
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
      // שכר שעתי אופציונלי (v1.7.1): מספר חיובי עד 10000. ערך לא תקין מתעלמים ממנו
      // (לא דוחים את הרישום); שדה חסר ברישום חוזר לא מוחק שכר שכבר נשמר.
      const rateRaw = body.hourlyRate;
      const rate = (typeof rateRaw === 'number' && isFinite(rateRaw) && rateRaw > 0 && rateRaw <= 10000)
        ? Math.round(rateRaw * 100) / 100 : null;
      let e = attEmployee(code, phone);
      if (!e) {
        e = { businessCode: code, name, phone, createdAt: now(), updatedAt: now() };
        attEmployees().push(e);
      } else {
        e.name = name; e.updatedAt = now(); // רישום חוזר מעדכן שם, לא יוצר כפילות
      }
      if (rate != null) e.hourlyRate = rate;
      attendanceStore.save();
      return sendJson(res, 200, { ok: true, employee: { name: e.name, phone: e.phone, businessCode: e.businessCode, hourlyRate: e.hourlyRate || 0 } });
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

// ============================================================
// סוכן לקוחות (/agent) — סוכן שעונה ללקוחות מתוך שאלות ותשובות שהבעלים מגדיר
// ============================================================
// מודל פשוט, בלי AI חיצוני: הבעלים מגדיר שם עסק, טקסט מידע חופשי, ושאלות
// ותשובות עם מילות מפתח. לקוח שואל בדף צ׳אט ציבורי (או בבדיקת השיחה
// באפליקציה); השרת מחפש התאמה לפי מילות המפתח ומילים מהשאלה, ועונה.
// אין התאמה — תשובת ברירת מחדל מנומסת עם המידע הכללי והצעה להשאיר פנייה.
// כל שאלה נרשמת ביומן, ופניות (שם/טלפון/הודעה) נשמרות לבעלים.
// בלי טוקנים ובלי SMS: קוד העסק הוא הסוד המשותף (מצב בדיקה).
function agentBusinesses() {
  if (!Array.isArray(agentStore.data.businesses)) agentStore.data.businesses = [];
  return agentStore.data.businesses;
}
function agentQas() {
  if (!Array.isArray(agentStore.data.qas)) agentStore.data.qas = [];
  return agentStore.data.qas;
}
function agentLeads() {
  if (!Array.isArray(agentStore.data.leads)) agentStore.data.leads = [];
  return agentStore.data.leads;
}
function agentLog() {
  if (!Array.isArray(agentStore.data.log)) agentStore.data.log = [];
  return agentStore.data.log;
}
function agentBusiness(code) {
  return agentBusinesses().find(b => b.businessCode === code) || null;
}
function agentQasOf(code) {
  return agentQas().filter(q => q.businessCode === code);
}
// נרמול טקסט להתאמה: אותיות קטנות, בלי ניקוד, בלי סימני פיסוק, רווחים מאוחדים.
function agentNorm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\u0591-\u05C7]/g, '')        // ניקוד וטעמים
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')     // סימני פיסוק -> רווח
    .replace(/\s+/g, ' ')
    .trim();
}
function agentKeywordsOf(qa) {
  const raw = Array.isArray(qa.keywords) ? qa.keywords.join(',') : String(qa.keywords || '');
  return raw.split(/[,\n;|]/).map(k => agentNorm(k)).filter(k => k.length >= 2);
}
// ניקוד התאמה בין הודעת לקוח לבין שאלה אחת שהוגדרה:
// מילת מפתח שמופיעה בהודעה שווה את אורך המילה (מינימום 3);
// מילה מהשאלה עצמה שמופיעה בהודעה שווה 2, ומילת מפתח שלמה ששווה להודעה בונוס.
function agentScore(qa, normMsg, msgWords) {
  let score = 0;
  for (const kw of agentKeywordsOf(qa)) {
    if (!kw) continue;
    if (normMsg === kw) score += 30;
    else if (normMsg.includes(kw)) score += Math.max(3, kw.length);
  }
  const qWords = new Set(agentNorm(qa.question).split(' ').filter(w => w.length >= 3));
  for (const w of qWords) {
    if (msgWords.has(w)) score += 2;
  }
  return score;
}
// מוצא את התשובה המתאימה ביותר להודעה, או null אם אין התאמה.
function agentMatch(code, message) {
  const normMsg = agentNorm(message);
  if (!normMsg) return null;
  const msgWords = new Set(normMsg.split(' ').filter(Boolean));
  let best = null;
  let bestScore = 0;
  for (const qa of agentQasOf(code)) {
    const s = agentScore(qa, normMsg, msgWords);
    if (s > bestScore) { bestScore = s; best = qa; }
  }
  return bestScore > 0 ? best : null;
}
// תשובת ברירת המחדל כשאין התאמה: מנומסת, עם המידע הכללי על העסק אם הוגדר.
function agentDefaultAnswer(biz) {
  let a = 'תודה על הפנייה! לא מצאתי תשובה מדויקת לשאלה הזו.';
  if (biz && biz.info) a += '\n\n' + biz.info;
  a += '\n\nאפשר להשאיר כאן פנייה עם שם וטלפון, ו' + ((biz && biz.businessName) ? biz.businessName : 'העסק') + ' יחזור אליך בהקדם.';
  return a;
}
function publicQa(q) {
  return { id: q.id, question: q.question, keywords: Array.isArray(q.keywords) ? q.keywords.join(', ') : String(q.keywords || ''), answer: q.answer, createdAt: q.createdAt };
}
function publicLead(l) {
  const parts = israelParts(l.ts);
  return { id: l.id, name: l.name, phone: l.phone, message: l.message, ts: l.ts, date: parts.date, time: parts.time };
}
function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
// דף צ׳אט ציבורי פשוט בעברית — הלקוח פותח מקישור ומדבר עם הסוכן בלי להתקין כלום.
function agentChatPage(biz, code) {
  const name = escapeHtml(biz.businessName || 'העסק');
  const info = escapeHtml(biz.info || '');
  const codeJson = JSON.stringify(code);
  const nameJson = JSON.stringify(biz.businessName || 'העסק');
  return `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name} — שיחה עם הסוכן</title>
<style>
  body { font-family: sans-serif; margin: 0; background: #f2f5f2; color: #222; }
  header { background: #1b7d3c; color: #fff; padding: 16px; text-align: center; }
  header h1 { margin: 0; font-size: 24px; }
  header p { margin: 6px 0 0; font-size: 15px; white-space: pre-wrap; }
  #chat { padding: 12px; max-width: 640px; margin: 0 auto; }
  .msg { max-width: 85%; padding: 10px 14px; border-radius: 14px; margin: 8px 0; font-size: 17px; white-space: pre-wrap; line-height: 1.45; }
  .me { background: #d9f2e2; margin-inline-start: auto; }
  .bot { background: #fff; border: 1px solid #ddd; margin-inline-end: auto; }
  #bar { position: sticky; bottom: 0; background: #fff; border-top: 1px solid #ddd; padding: 10px; }
  #bar .row { display: flex; gap: 8px; max-width: 640px; margin: 0 auto; }
  #text { flex: 1; font-size: 17px; padding: 12px; border: 1px solid #bbb; border-radius: 10px; }
  button { font-size: 17px; padding: 12px 16px; border: 0; border-radius: 10px; background: #1b7d3c; color: #fff; cursor: pointer; }
  #leadBtn { width: 100%; margin-top: 8px; background: #455a64; }
  #leadForm { display: none; max-width: 640px; margin: 8px auto 0; }
  #leadForm input, #leadForm textarea { width: 100%; box-sizing: border-box; font-size: 17px; padding: 10px; margin: 4px 0; border: 1px solid #bbb; border-radius: 10px; }
</style>
</head>
<body>
<header><h1>${name}</h1>${info ? '<p>' + info + '</p>' : ''}</header>
<div id="chat"></div>
<div id="bar">
  <div class="row">
    <input id="text" type="text" placeholder="כתבו שאלה…" autocomplete="off">
    <button id="send">שלח</button>
  </div>
  <div style="max-width:640px;margin:0 auto;">
    <button id="leadBtn">📩 השאר פנייה</button>
    <div id="leadForm">
      <input id="lName" type="text" placeholder="שם">
      <input id="lPhone" type="tel" placeholder="טלפון">
      <textarea id="lMsg" rows="2" placeholder="מה תרצו לבקש?"></textarea>
      <button id="leadSend" style="width:100%;">שלח פנייה</button>
    </div>
  </div>
</div>
<script>
var CODE = ${codeJson};
var BNAME = ${nameJson};
var chat = document.getElementById('chat');
function add(text, cls) {
  var d = document.createElement('div');
  d.className = 'msg ' + cls;
  d.textContent = text;
  chat.appendChild(d);
  window.scrollTo(0, document.body.scrollHeight);
}
add('שלום! אני הסוכן של ' + BNAME + '. אפשר לשאול אותי על העסק, או להשאיר פנייה ונחזור אליכם.', 'bot');
async function ask() {
  var input = document.getElementById('text');
  var msg = input.value.trim();
  if (!msg) return;
  input.value = '';
  add(msg, 'me');
  try {
    var r = await fetch('/agent/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ businessCode: CODE, message: msg }) });
    var j = await r.json();
    add(j.answer || j.error || 'אירעה שגיאה, נסו שוב.', 'bot');
  } catch (e) { add('אין חיבור לשרת, נסו שוב בעוד רגע.', 'bot'); }
}
document.getElementById('send').addEventListener('click', ask);
document.getElementById('text').addEventListener('keydown', function (e) { if (e.key === 'Enter') ask(); });
document.getElementById('leadBtn').addEventListener('click', function () {
  var f = document.getElementById('leadForm');
  f.style.display = f.style.display === 'block' ? 'none' : 'block';
});
document.getElementById('leadSend').addEventListener('click', async function () {
  var name = document.getElementById('lName').value.trim();
  var phone = document.getElementById('lPhone').value.trim();
  var message = document.getElementById('lMsg').value.trim();
  if (!name || !phone || !message) { alert('צריך למלא שם, טלפון והודעה'); return; }
  try {
    var r = await fetch('/agent/lead', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ businessCode: CODE, name: name, phone: phone, message: message }) });
    var j = await r.json();
    if (r.ok) { add('הפנייה נשלחה, תודה! נחזור אליכם בהקדם.', 'bot'); document.getElementById('leadForm').style.display = 'none'; }
    else add(j.error || 'השליחה נכשלה, נסו שוב.', 'bot');
  } catch (e) { add('אין חיבור לשרת, נסו שוב בעוד רגע.', 'bot'); }
});
</script>
</body>
</html>`;
}

async function handleAgent(req, res, url) {
  const p = url.pathname;
  try {
    if (req.method === 'GET' && p === '/agent/health') {
      return sendJson(res, 200, { ok: true, agent: 'ok' });
    }

    if (req.method === 'GET' && p === '/agent/chat') {
      const code = normalizeBusinessCode(url.searchParams.get('code'));
      const biz = validBusinessCode(code) ? agentBusiness(code) : null;
      if (!biz) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8"><title>לא נמצא</title></head><body style="font-family:sans-serif;text-align:center;padding:40px;"><h1>העסק לא נמצא</h1><p>בדקו שהקישור נכון ומלא.</p></body></html>');
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(agentChatPage(biz, code));
    }

    if (req.method === 'POST' && p === '/agent/config') {
      const body = await readBody(req, MAX_BODY_AGENT);
      const code = normalizeBusinessCode(body.businessCode);
      const businessName = cleanText(body.businessName, 80);
      const info = cleanText(body.info, 1500);
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין (2 עד 24 תווים)' });
      if (!businessName) return sendJson(res, 400, { error: 'צריך שם עסק' });
      if (rateLimited('agent:config:' + code, 30, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי בקשות, נסה שוב מאוחר יותר' });
      let biz = agentBusiness(code);
      if (!biz) {
        biz = { businessCode: code, businessName, info, createdAt: now(), updatedAt: now() };
        agentBusinesses().push(biz);
      } else {
        biz.businessName = businessName; biz.info = info; biz.updatedAt = now();
      }
      agentStore.save();
      return sendJson(res, 200, { ok: true, config: { businessCode: biz.businessCode, businessName: biz.businessName, info: biz.info } });
    }

    if (req.method === 'GET' && p === '/agent/config') {
      const code = normalizeBusinessCode(url.searchParams.get('code'));
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין' });
      const biz = agentBusiness(code);
      if (!biz) return sendJson(res, 404, { error: 'העסק לא נמצא' });
      return sendJson(res, 200, { ok: true, config: { businessCode: biz.businessCode, businessName: biz.businessName, info: biz.info } });
    }

    if (req.method === 'POST' && p === '/agent/qa') {
      const body = await readBody(req, MAX_BODY_AGENT);
      const code = normalizeBusinessCode(body.businessCode);
      const question = cleanText(body.question, 200);
      const keywords = cleanText(body.keywords, 300);
      const answer = cleanText(body.answer, 1500);
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין (2 עד 24 תווים)' });
      if (!agentBusiness(code)) return sendJson(res, 404, { error: 'העסק לא הוגדר עדיין. צריך לשמור קודם את הגדרות העסק.' });
      if (!question) return sendJson(res, 400, { error: 'צריך שאלה' });
      if (!answer) return sendJson(res, 400, { error: 'צריך תשובה' });
      if (rateLimited('agent:qa:' + code, 200, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי בקשות, נסה שוב מאוחר יותר' });
      const qa = { id: uid(), businessCode: code, question, keywords: keywords ? keywords.split(',').map(k => k.trim()).filter(Boolean) : [], answer, createdAt: now() };
      agentQas().push(qa);
      agentStore.save();
      return sendJson(res, 201, { ok: true, qa: publicQa(qa) });
    }

    if (req.method === 'GET' && p === '/agent/qa') {
      const code = normalizeBusinessCode(url.searchParams.get('code'));
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין' });
      return sendJson(res, 200, { ok: true, qas: agentQasOf(code).map(publicQa) });
    }

    if (req.method === 'POST' && p === '/agent/qa/delete') {
      const body = await readBody(req, MAX_BODY_AGENT);
      const code = normalizeBusinessCode(body.businessCode);
      const id = cleanText(body.id, 64);
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין' });
      const before = agentQas().length;
      agentStore.data.qas = agentQas().filter(q => !(q.businessCode === code && q.id === id));
      if (agentStore.data.qas.length === before) return sendJson(res, 404, { error: 'השאלה לא נמצאה' });
      agentStore.save();
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && p === '/agent/ask') {
      const body = await readBody(req, MAX_BODY_AGENT);
      const code = normalizeBusinessCode(body.businessCode);
      const message = cleanText(body.message, 500);
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין' });
      const biz = agentBusiness(code);
      if (!biz) return sendJson(res, 404, { error: 'העסק לא נמצא' });
      if (!message) return sendJson(res, 400, { error: 'צריך לכתוב שאלה' });
      if (rateLimited('agent:ask:' + code, 300, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי שאלות, נסו שוב מאוחר יותר' });
      const match = agentMatch(code, message);
      const answer = match ? match.answer : agentDefaultAnswer(biz);
      const log = agentLog();
      log.push({ id: uid(), businessCode: code, message, answer, matched: !!match, matchedQaId: match ? match.id : null, ts: now() });
      if (log.length > 2000) agentStore.data.log = log.slice(log.length - 2000);
      agentStore.save();
      return sendJson(res, 200, { ok: true, answer, matched: !!match });
    }

    if (req.method === 'POST' && p === '/agent/lead') {
      const body = await readBody(req, MAX_BODY_AGENT);
      const code = normalizeBusinessCode(body.businessCode);
      const name = cleanText(body.name, 60);
      const phone = normalizePhone(body.phone);
      const message = cleanText(body.message, 1000);
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין' });
      if (!agentBusiness(code)) return sendJson(res, 404, { error: 'העסק לא נמצא' });
      if (!name) return sendJson(res, 400, { error: 'צריך שם' });
      if (!validPhone(phone)) return sendJson(res, 400, { error: 'מספר טלפון לא תקין' });
      if (!message) return sendJson(res, 400, { error: 'צריך הודעה' });
      if (rateLimited('agent:lead:' + code + ':' + phone, 30, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי פניות, נסה שוב מאוחר יותר' });
      const lead = { id: uid(), businessCode: code, name, phone, message, ts: now() };
      agentLeads().push(lead);
      agentStore.save();
      return sendJson(res, 201, { ok: true, lead: publicLead(lead) });
    }

    if (req.method === 'GET' && p === '/agent/leads') {
      const code = normalizeBusinessCode(url.searchParams.get('code'));
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין' });
      const leads = agentLeads().filter(l => l.businessCode === code)
        .slice().sort((a, b) => b.ts - a.ts).map(publicLead);
      return sendJson(res, 200, { ok: true, leads, count: leads.length });
    }

    if (req.method === 'GET' && p === '/agent/log') {
      const code = normalizeBusinessCode(url.searchParams.get('code'));
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין' });
      const entries = agentLog().filter(l => l.businessCode === code)
        .slice().sort((a, b) => b.ts - a.ts).slice(0, 100)
        .map(l => { const parts = israelParts(l.ts); return { id: l.id, message: l.message, answer: l.answer, matched: !!l.matched, ts: l.ts, date: parts.date, time: parts.time }; });
      return sendJson(res, 200, { ok: true, log: entries, count: entries.length });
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
// הזמנות שווארמה (/shawarma) — חנות הזמנות קטנה לעסק שמוכר מהבית
// ============================================================
// הבעלים מגדיר עסק (שם, טלפון, מתג פתוח/סגור) ותפריט (שם, מחיר, תיאור,
// זמין). לקוח מזמין מדף הזמנה ציבורי או מהאפליקציה: בוחר פריטים וכמויות,
// שם וטלפון, איסוף עצמי או משלוח עם כתובת, והערה. הסכום מחושב תמיד בשרת
// מתוך התפריט — מחיר שמגיע מהלקוח מתעלמים ממנו. לכל הזמנה מספר רץ לכל
// עסק וסטטוס: חדש / בהכנה / מוכן / נמסר / בוטל. עסק סגור לא מקבל הזמנות.
// בלי טוקנים ובלי SMS: קוד העסק הוא הסוד המשותף (מצב בדיקה).
const SHAWARMA_STATUSES = ['חדש', 'בהכנה', 'מוכן', 'נמסר', 'בוטל'];
const SHAWARMA_DEFAULT_MENU = [
  { name: 'שווארמה בפיתה', price: 35, desc: 'שווארמה עסיסית בפיתה עם סלטים ורטבים' },
  { name: 'שווארמה בלאפה', price: 45, desc: 'שווארמה בלאפה גדולה עם סלטים ורטבים' },
  { name: 'תוספת צ׳יפס', price: 10, desc: 'צ׳יפס חם ופריך' },
  { name: 'שתייה', price: 8, desc: 'פחית שתייה קרה' }
];
function shBusinesses() {
  if (!Array.isArray(shawarmaStore.data.businesses)) shawarmaStore.data.businesses = [];
  return shawarmaStore.data.businesses;
}
function shMenuAll() {
  if (!Array.isArray(shawarmaStore.data.menu)) shawarmaStore.data.menu = [];
  return shawarmaStore.data.menu;
}
function shOrdersAll() {
  if (!Array.isArray(shawarmaStore.data.orders)) shawarmaStore.data.orders = [];
  return shawarmaStore.data.orders;
}
function shBusiness(code) {
  return shBusinesses().find(b => b.businessCode === code) || null;
}
function shMenuOf(code) {
  return shMenuAll().filter(m => m.businessCode === code);
}
function publicShConfig(b) {
  return { businessCode: b.businessCode, businessName: b.businessName, phone: b.phone, open: !!b.open };
}
function publicShMenuItem(m) {
  return { id: m.id, name: m.name, price: m.price, desc: m.desc || '', available: m.available !== false };
}
function publicShOrder(o) {
  const parts = israelParts(o.ts);
  return {
    id: o.id, number: o.number, businessCode: o.businessCode,
    customerName: o.customerName, customerPhone: o.customerPhone,
    items: o.items, total: o.total,
    delivery: o.delivery, address: o.address || '', note: o.note || '',
    status: o.status, ts: o.ts, date: parts.date, time: parts.time
  };
}
// זורע את תפריט ברירת המחדל פעם אחת לכל עסק (כשנוצר, או כשהתפריט ריק ועוד לא נזרע).
function shSeedMenu(biz) {
  if (biz.menuSeeded) return;
  if (shMenuOf(biz.businessCode).length === 0) {
    for (const d of SHAWARMA_DEFAULT_MENU) {
      shMenuAll().push({ id: uid(), businessCode: biz.businessCode, name: d.name, price: d.price, desc: d.desc, available: true, createdAt: now() });
    }
  }
  biz.menuSeeded = true;
}
// סכום הזמנה מחושב בשרת בלבד, מתוך התפריט של העסק. מחזיר {items,total} או {error}.
function shPriceOrder(code, rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) return { error: 'צריך לבחור לפחות פריט אחד' };
  const menu = shMenuOf(code);
  const items = [];
  let total = 0;
  for (const raw of rawItems) {
    const name = cleanText(raw && raw.name, 80);
    const qty = Math.floor(Number(raw && raw.qty));
    const item = menu.find(m => m.name === name);
    if (!item) return { error: 'פריט לא נמצא בתפריט: ' + name };
    if (item.available === false) return { error: 'הפריט לא זמין כרגע: ' + name };
    if (!qty || qty < 1 || qty > 50) return { error: 'כמות לא תקינה לפריט: ' + name };
    items.push({ name: item.name, qty, price: item.price });
    total += item.price * qty;
  }
  return { items, total };
}
// דף הזמנה ציבורי בעברית — הלקוח פותח מקישור ומזמין בלי להתקין כלום.
function shOrderPage(biz, code) {
  const name = escapeHtml(biz.businessName || 'שווארמה בפיתה');
  const codeJson = JSON.stringify(code);
  const nameJson = JSON.stringify(biz.businessName || 'שווארמה בפיתה');
  return `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name} — הזמנה</title>
<style>
  body { font-family: sans-serif; margin: 0; background: #fdf6ec; color: #222; }
  header { background: #b3541e; color: #fff; padding: 18px; text-align: center; }
  header h1 { margin: 0; font-size: 26px; }
  main { padding: 14px; max-width: 640px; margin: 0 auto; }
  .closed { background: #f8d7da; border: 1px solid #d33; color: #721c24; border-radius: 12px; padding: 16px; text-align: center; font-size: 19px; margin-bottom: 12px; }
  .item { background: #fff; border: 1px solid #e5d5c0; border-radius: 12px; padding: 12px; margin: 10px 0; display: flex; align-items: center; gap: 10px; }
  .item .info { flex: 1; }
  .item .nm { font-size: 19px; font-weight: bold; }
  .item .ds { font-size: 14px; color: #666; }
  .item .pr { font-size: 18px; color: #b3541e; font-weight: bold; white-space: nowrap; }
  .qty { display: flex; align-items: center; gap: 8px; }
  .qty button { width: 42px; height: 42px; font-size: 22px; border: 0; border-radius: 10px; background: #b3541e; color: #fff; cursor: pointer; }
  .qty .n { font-size: 20px; min-width: 26px; text-align: center; font-weight: bold; }
  .off { opacity: .45; }
  #total { font-size: 21px; font-weight: bold; text-align: center; margin: 14px 0; }
  label { display: block; font-size: 16px; margin: 10px 0 4px; }
  input, textarea, select { width: 100%; box-sizing: border-box; font-size: 17px; padding: 11px; border: 1px solid #bbb; border-radius: 10px; }
  #send { width: 100%; font-size: 20px; padding: 15px; border: 0; border-radius: 12px; background: #1b7d3c; color: #fff; cursor: pointer; margin-top: 14px; }
  #send:disabled { background: #999; }
  #done { display: none; background: #d9f2e2; border: 1px solid #1b7d3c; border-radius: 12px; padding: 16px; text-align: center; font-size: 19px; margin-top: 14px; }
  .err { color: #b3261e; text-align: center; font-size: 16px; min-height: 20px; }
</style>
</head>
<body>
<header><h1>🌯 ${name}</h1></header>
<main>
  <div id="closedBox" class="closed" style="display:none;">סגור כרגע — לא ניתן להזמין. נסו שוב מאוחר יותר 🙏</div>
  <div id="menu"></div>
  <div id="total">סכום: ₪0</div>
  <div id="form">
    <label>שם</label>
    <input id="cName" type="text" placeholder="השם שלכם">
    <label>טלפון</label>
    <input id="cPhone" type="tel" placeholder="05x-xxxxxxx">
    <label>איך מקבלים?</label>
    <select id="cDelivery">
      <option value="pickup">איסוף עצמי</option>
      <option value="delivery">משלוח</option>
    </select>
    <div id="addrBox" style="display:none;">
      <label>כתובת למשלוח</label>
      <input id="cAddr" type="text" placeholder="רחוב, מספר בית, עיר">
    </div>
    <label>הערה (לא חובה)</label>
    <textarea id="cNote" rows="2" placeholder="למשל: בלי חריף"></textarea>
    <button id="send">שלח הזמנה ✅</button>
    <div class="err" id="err"></div>
  </div>
  <div id="done"></div>
</main>
<script>
var CODE = ${codeJson};
var BNAME = ${nameJson};
var MENU = [];
var cart = {}; // id -> qty
function money(n) { return '₪' + n; }
function renderMenu() {
  var box = document.getElementById('menu');
  box.innerHTML = '';
  MENU.forEach(function (m) {
    var q = cart[m.id] || 0;
    var div = document.createElement('div');
    div.className = 'item' + (m.available ? '' : ' off');
    var html = '<div class="info"><div class="nm">' + esc(m.name) + '</div>'
      + (m.desc ? '<div class="ds">' + esc(m.desc) + '</div>' : '')
      + (m.available ? '' : '<div class="ds">לא זמין כרגע</div>') + '</div>'
      + '<div class="pr">' + money(m.price) + '</div>';
    if (m.available) {
      html += '<div class="qty"><button data-act="minus" data-id="' + m.id + '">−</button>'
        + '<span class="n">' + q + '</span>'
        + '<button data-act="plus" data-id="' + m.id + '">+</button></div>';
    }
    div.innerHTML = html;
    box.appendChild(div);
  });
  renderTotal();
}
function esc(s) { var d = document.createElement('div'); d.textContent = s || ''; return d.innerHTML; }
function renderTotal() {
  var t = 0;
  MENU.forEach(function (m) { t += (cart[m.id] || 0) * m.price; });
  document.getElementById('total').textContent = 'סכום: ' + money(t);
}
document.getElementById('menu').addEventListener('click', function (e) {
  var b = e.target.closest('button'); if (!b) return;
  var id = b.getAttribute('data-id');
  var q = cart[id] || 0;
  if (b.getAttribute('data-act') === 'plus') q = Math.min(50, q + 1);
  else q = Math.max(0, q - 1);
  if (q === 0) delete cart[id]; else cart[id] = q;
  renderMenu();
});
document.getElementById('cDelivery').addEventListener('change', function () {
  document.getElementById('addrBox').style.display = this.value === 'delivery' ? 'block' : 'none';
});
async function load() {
  try {
    var rc = await fetch('/shawarma/config?code=' + encodeURIComponent(CODE));
    var jc = await rc.json();
    if (!rc.ok) { document.getElementById('err').textContent = jc.error || 'העסק לא נמצא'; return; }
    var rm = await fetch('/shawarma/menu?code=' + encodeURIComponent(CODE));
    var jm = await rm.json();
    MENU = jm.menu || [];
    if (!jc.config.open) {
      document.getElementById('closedBox').style.display = 'block';
      document.getElementById('send').disabled = true;
    }
    renderMenu();
  } catch (e) { document.getElementById('err').textContent = 'אין חיבור לשרת, נסו שוב בעוד רגע.'; }
}
document.getElementById('send').addEventListener('click', async function () {
  var err = document.getElementById('err');
  err.textContent = '';
  var items = [];
  MENU.forEach(function (m) { var q = cart[m.id] || 0; if (q > 0) items.push({ name: m.name, qty: q }); });
  var name = document.getElementById('cName').value.trim();
  var phone = document.getElementById('cPhone').value.trim();
  var delivery = document.getElementById('cDelivery').value;
  var address = document.getElementById('cAddr').value.trim();
  var note = document.getElementById('cNote').value.trim();
  if (items.length === 0) { err.textContent = 'בחרו לפחות פריט אחד'; return; }
  if (!name) { err.textContent = 'צריך שם'; return; }
  if (!phone) { err.textContent = 'צריך טלפון'; return; }
  if (delivery === 'delivery' && !address) { err.textContent = 'צריך כתובת למשלוח'; return; }
  var btn = document.getElementById('send');
  btn.disabled = true;
  try {
    var r = await fetch('/shawarma/order', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ businessCode: CODE, customerName: name, customerPhone: phone, items: items, delivery: delivery, address: address, note: note }) });
    var j = await r.json();
    if (!r.ok) { err.textContent = j.error || 'ההזמנה נכשלה'; btn.disabled = false; return; }
    var done = document.getElementById('done');
    done.style.display = 'block';
    done.innerHTML = '✅ ההזמנה התקבלה אצל ' + esc(BNAME) + '!<br>מספר הזמנה: <b>' + j.order.number + '</b><br>סכום: ' + money(j.order.total) + '<br>נעדכן אתכם כשהיא מוכנה 🌯';
    document.getElementById('form').style.display = 'none';
    window.scrollTo(0, document.body.scrollHeight);
  } catch (e) { err.textContent = 'אין חיבור לשרת, נסו שוב.'; btn.disabled = false; }
});
load();
</script>
</body>
</html>`;
}

async function handleShawarma(req, res, url) {
  const p = url.pathname;
  try {
    if (req.method === 'GET' && p === '/shawarma/health') {
      return sendJson(res, 200, { ok: true, shawarma: 'ok' });
    }

    if (req.method === 'GET' && p === '/shawarma/order') {
      const code = normalizeBusinessCode(url.searchParams.get('code'));
      const biz = validBusinessCode(code) ? shBusiness(code) : null;
      if (!biz) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8"><title>לא נמצא</title></head><body style="font-family:sans-serif;text-align:center;padding:40px;"><h1>העסק לא נמצא</h1><p>בדקו שהקישור נכון ומלא.</p></body></html>');
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(shOrderPage(biz, code));
    }

    if (req.method === 'POST' && p === '/shawarma/config') {
      const body = await readBody(req, MAX_BODY_SHAWARMA);
      const code = normalizeBusinessCode(body.businessCode);
      const businessName = cleanText(body.businessName, 80);
      const phone = normalizePhone(body.phone);
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין (2 עד 24 תווים)' });
      if (!businessName) return sendJson(res, 400, { error: 'צריך שם עסק' });
      if (body.phone && !validPhone(phone)) return sendJson(res, 400, { error: 'מספר טלפון לא תקין' });
      if (rateLimited('shawarma:config:' + code, 30, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי בקשות, נסה שוב מאוחר יותר' });
      let biz = shBusiness(code);
      if (!biz) {
        biz = { businessCode: code, businessName, phone: validPhone(phone) ? phone : '', open: body.open !== false, orderSeq: 0, menuSeeded: false, createdAt: now(), updatedAt: now() };
        shBusinesses().push(biz);
      } else {
        biz.businessName = businessName;
        if (validPhone(phone)) biz.phone = phone;
        if (typeof body.open === 'boolean') biz.open = body.open;
        biz.updatedAt = now();
      }
      shSeedMenu(biz);
      shawarmaStore.save();
      return sendJson(res, 200, { ok: true, config: publicShConfig(biz) });
    }

    if (req.method === 'GET' && p === '/shawarma/config') {
      const code = normalizeBusinessCode(url.searchParams.get('code'));
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין' });
      const biz = shBusiness(code);
      if (!biz) return sendJson(res, 404, { error: 'העסק לא נמצא' });
      return sendJson(res, 200, { ok: true, config: publicShConfig(biz) });
    }

    if (req.method === 'POST' && p === '/shawarma/menu') {
      const body = await readBody(req, MAX_BODY_SHAWARMA);
      const code = normalizeBusinessCode(body.businessCode);
      const name = cleanText(body.name, 80);
      const price = Number(body.price);
      const desc = cleanText(body.desc, 300);
      const available = body.available !== false;
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין (2 עד 24 תווים)' });
      const biz = shBusiness(code);
      if (!biz) return sendJson(res, 404, { error: 'העסק לא הוגדר עדיין. צריך לשמור קודם את הגדרות העסק.' });
      if (!name) return sendJson(res, 400, { error: 'צריך שם פריט' });
      if (!Number.isFinite(price) || price < 0 || price > 100000) return sendJson(res, 400, { error: 'מחיר לא תקין' });
      if (rateLimited('shawarma:menu:' + code, 300, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי בקשות, נסה שוב מאוחר יותר' });
      const id = cleanText(body.id, 64);
      let item = id ? shMenuOf(code).find(m => m.id === id) : null;
      if (item) {
        item.name = name; item.price = price; item.desc = desc; item.available = available; item.updatedAt = now();
      } else {
        item = { id: uid(), businessCode: code, name, price, desc, available, createdAt: now() };
        shMenuAll().push(item);
      }
      biz.menuSeeded = true;
      shawarmaStore.save();
      return sendJson(res, 201, { ok: true, item: publicShMenuItem(item) });
    }

    if (req.method === 'GET' && p === '/shawarma/menu') {
      const code = normalizeBusinessCode(url.searchParams.get('code'));
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין' });
      const biz = shBusiness(code);
      if (!biz) return sendJson(res, 404, { error: 'העסק לא נמצא' });
      shSeedMenu(biz);
      shawarmaStore.save();
      return sendJson(res, 200, { ok: true, menu: shMenuOf(code).map(publicShMenuItem) });
    }

    if (req.method === 'POST' && p === '/shawarma/menu/delete') {
      const body = await readBody(req, MAX_BODY_SHAWARMA);
      const code = normalizeBusinessCode(body.businessCode);
      const id = cleanText(body.id, 64);
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין' });
      const before = shMenuAll().length;
      shawarmaStore.data.menu = shMenuAll().filter(m => !(m.businessCode === code && m.id === id));
      if (shawarmaStore.data.menu.length === before) return sendJson(res, 404, { error: 'הפריט לא נמצא' });
      const biz = shBusiness(code);
      if (biz) biz.menuSeeded = true;
      shawarmaStore.save();
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && p === '/shawarma/order') {
      const body = await readBody(req, MAX_BODY_SHAWARMA);
      const code = normalizeBusinessCode(body.businessCode);
      const customerName = cleanText(body.customerName, 60);
      const customerPhone = normalizePhone(body.customerPhone);
      const delivery = body.delivery === 'delivery' ? 'delivery' : 'pickup';
      const address = cleanText(body.address, 300);
      const note = cleanText(body.note, 500);
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין' });
      const biz = shBusiness(code);
      if (!biz) return sendJson(res, 404, { error: 'העסק לא נמצא' });
      if (!biz.open) return sendJson(res, 403, { error: 'העסק סגור כרגע ולא מקבל הזמנות' });
      if (!customerName) return sendJson(res, 400, { error: 'צריך שם' });
      if (!validPhone(customerPhone)) return sendJson(res, 400, { error: 'מספר טלפון לא תקין' });
      if (delivery === 'delivery' && !address) return sendJson(res, 400, { error: 'צריך כתובת למשלוח' });
      if (rateLimited('shawarma:order:' + code + ':' + customerPhone, 60, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי הזמנות, נסה שוב מאוחר יותר' });
      shSeedMenu(biz);
      const priced = shPriceOrder(code, body.items);
      if (priced.error) return sendJson(res, 400, { error: priced.error });
      biz.orderSeq = (biz.orderSeq || 0) + 1;
      const order = {
        id: uid(), number: biz.orderSeq, businessCode: code,
        customerName, customerPhone,
        items: priced.items, total: priced.total,
        delivery, address: delivery === 'delivery' ? address : '', note,
        status: 'חדש', ts: now()
      };
      shOrdersAll().push(order);
      shawarmaStore.save();
      return sendJson(res, 201, { ok: true, order: publicShOrder(order) });
    }

    if (req.method === 'GET' && p === '/shawarma/orders') {
      const code = normalizeBusinessCode(url.searchParams.get('code'));
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין' });
      if (!shBusiness(code)) return sendJson(res, 404, { error: 'העסק לא נמצא' });
      const date = cleanText(url.searchParams.get('date'), 10) || todayIsrael();
      const orders = shOrdersAll().filter(o => o.businessCode === code && israelParts(o.ts).date === date)
        .slice().sort((a, b) => b.ts - a.ts).map(publicShOrder);
      return sendJson(res, 200, { ok: true, orders, count: orders.length, date });
    }

    if (req.method === 'POST' && p === '/shawarma/status') {
      const body = await readBody(req, MAX_BODY_SHAWARMA);
      const code = normalizeBusinessCode(body.businessCode);
      const orderId = cleanText(body.orderId, 64);
      const status = cleanText(body.status, 20);
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין' });
      if (!SHAWARMA_STATUSES.includes(status)) return sendJson(res, 400, { error: 'סטטוס לא תקין' });
      const order = shOrdersAll().find(o => o.businessCode === code && o.id === orderId);
      if (!order) return sendJson(res, 404, { error: 'ההזמנה לא נמצאה' });
      order.status = status;
      order.statusTs = now();
      shawarmaStore.save();
      return sendJson(res, 200, { ok: true, order: publicShOrder(order) });
    }

    if (req.method === 'GET' && p === '/shawarma/myorders') {
      const code = normalizeBusinessCode(url.searchParams.get('code'));
      const phone = normalizePhone(url.searchParams.get('phone'));
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד עסק לא תקין' });
      if (!validPhone(phone)) return sendJson(res, 400, { error: 'מספר טלפון לא תקין' });
      const orders = shOrdersAll().filter(o => o.businessCode === code && o.customerPhone === phone)
        .slice().sort((a, b) => b.ts - a.ts).slice(0, 50).map(publicShOrder);
      return sendJson(res, 200, { ok: true, orders, count: orders.length });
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
// מתכוני AI דרך השרת (/recipes) — ל"מתכונים של דוד" v1.4+
// האפליקציה שולחת {deviceId, prompt}; השרת קורא ל־Gemini עם המפתח של דוד
// (GEMINI_API_KEY בסביבה בלבד) ומחזיר את תשובת Gemini כמות שהיא, עטופה במצב
// המכסה — בדיוק הפורמט שהאפליקציה כבר יודעת לקרוא במצב מפתח אישי.
// מכסה: עד RECIPES_DAILY_LIMIT בקשות ביום לכל deviceId, מתאפסת בחצות ישראל.
// ============================================================
function recipesUsageAll() {
  if (!recipesStore.data.usage || typeof recipesStore.data.usage !== 'object') recipesStore.data.usage = {};
  return recipesStore.data.usage;
}
function recipesUsedToday(deviceId) {
  const rec = recipesUsageAll()[deviceId];
  return rec && rec.date === todayIsrael() ? (rec.count | 0) : 0;
}
function recipesAdjustUsage(deviceId, delta) {
  const all = recipesUsageAll();
  const today = todayIsrael();
  let rec = all[deviceId];
  if (!rec || rec.date !== today) { rec = { date: today, count: 0 }; all[deviceId] = rec; }
  rec.count = Math.max(0, (rec.count | 0) + delta);
  recipesStore.save();
  return rec.count;
}
// אותו נוסח הנחיה ואותו גוף בקשה כמו באפליקציה (GeminiLogic), כדי שהתוצאה תהיה זהה.
function recipesPromptText(userRequest) {
  return 'צור מתכון אחד מלא בעברית לפי הבקשה הבאה: ' + userRequest + '\n'
    + 'המתכון חייב להיות מעשי ומדויק, עם כמויות ברורות בגרמים/כוסות/כפות. '
    + 'אם הבקשה כוללת מרכיבים שיש בבית, השתמש בעיקר בהם. '
    + 'אם הבקשה אינה קשורה לאוכל, החזר מתכון פשוט וטעים בכל זאת. '
    + 'החזר רק JSON לפי הסכמה: title (שם המתכון), time (זמן הכנה, למשל "כ־40 דקות"), '
    + 'servings (כמות, למשל "8 מנות"), ingredients (מערך, מרכיב אחד בכל פריט, עם כמות), '
    + 'steps (מערך, שלב אחד בכל פריט, לפי הסדר, בלי מספור).';
}
function recipesGeminiBody(userRequest) {
  const schema = {
    type: 'object',
    properties: {
      title: { type: 'string' },
      time: { type: 'string' },
      servings: { type: 'string' },
      ingredients: { type: 'array', items: { type: 'string' } },
      steps: { type: 'array', items: { type: 'string' } }
    },
    required: ['title', 'time', 'servings', 'ingredients', 'steps']
  };
  return {
    contents: [{ role: 'user', parts: [{ text: recipesPromptText(userRequest) }] }],
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema, maxOutputTokens: 4096 }
  };
}
let geminiTransport = null; // לבדיקות בלבד: מחליף את הקריאה האמיתית לגוגל במוק
// קריאת generateContent גנרית ל־Gemini (אותו מפתח שרת ואותו מודל) —
// משותפת למתכוני ה־AI ולתרגום כותרות המבצעים (1.10.6).
async function geminiGenerate(bodyObj) {
  if (geminiTransport) return geminiTransport(bodyObj);
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/'
    + encodeURIComponent(GEMINI_MODEL) + ':generateContent';
  return httpsPost(url,
    { 'Content-Type': 'application/json; charset=utf-8', 'x-goog-api-key': GEMINI_API_KEY },
    JSON.stringify(bodyObj));
}
async function callGemini(userRequest) {
  return geminiGenerate(recipesGeminiBody(userRequest));
}
function recipesGeminiError(status, body) {
  const b = String(body || '');
  if (status === 429 || b.includes('RESOURCE_EXHAUSTED') || b.includes('quota'))
    return [429, 'נגמרה המכסה של גוגל להיום. נסה שוב מחר.'];
  if (status === 400 && (b.includes('API key') || b.includes('API_KEY')))
    return [502, 'המפתח שהוגדר בשרת לא תקין.'];
  if (status === 401 || status === 403)
    return [502, 'המפתח שהוגדר בשרת נדחה על ידי גוגל.'];
  if (status === 404)
    return [502, 'המודל לא נמצא. ייתכן שצריך לעדכן את שם המודל בשרת.'];
  return [502, 'השירות של גוגל לא זמין כרגע. נסה שוב בעוד כמה דקות.'];
}

async function handleRecipesAi(req, res, url) {
  const p = url.pathname;
  try {
    if (req.method === 'GET' && p === '/recipes/health') {
      return sendJson(res, 200, { ok: true, recipesAi: GEMINI_API_KEY ? 'ok' : 'not-configured' });
    }

    if (req.method === 'POST' && p === '/recipes/ai') {
      const body = await readBody(req, MAX_BODY_RECIPES);
      const deviceId = String(body.deviceId || '').trim();
      const prompt = String(body.prompt || '').trim();
      if (!/^[A-Za-z0-9._\-:]{8,128}$/.test(deviceId))
        return sendJson(res, 400, { error: 'מזהה מכשיר לא תקין' });
      if (prompt.length < 2)
        return sendJson(res, 400, { error: 'צריך לכתוב מה להכין' });
      if (prompt.length > 2000)
        return sendJson(res, 400, { error: 'הבקשה ארוכה מדי, קצר אותה ונסה שוב' });
      if (!GEMINI_API_KEY)
        return sendJson(res, 503, { error: 'מצב AI בשרת לא הוגדר' });
      if (rateLimited('recipes:ai:' + deviceId, 30, 60 * 60 * 1000))
        return sendJson(res, 429, { error: 'יותר מדי בקשות, נסה שוב מאוחר יותר' });
      const used = recipesUsedToday(deviceId);
      if (used >= RECIPES_DAILY_LIMIT)
        return sendJson(res, 429, { error: 'הגעת למכסת ה־AI היומית', limit: RECIPES_DAILY_LIMIT, used, remaining: 0 });
      recipesAdjustUsage(deviceId, +1); // שריון מכסה לפני הקריאה; מוחזר אם הקריאה לגוגל נכשלת
      let r;
      try {
        r = await callGemini(prompt);
      } catch (e) {
        recipesAdjustUsage(deviceId, -1);
        return sendJson(res, 502, { error: 'אין חיבור לגוגל כרגע. נסה שוב בעוד כמה דקות.' });
      }
      if (r.status < 200 || r.status >= 300) {
        recipesAdjustUsage(deviceId, -1);
        const mapped = recipesGeminiError(r.status, r.body);
        return sendJson(res, mapped[0], { error: mapped[1] });
      }
      let geminiJson;
      try { geminiJson = JSON.parse(r.body); } catch (e) {
        recipesAdjustUsage(deviceId, -1);
        return sendJson(res, 502, { error: 'הבינה המלאכותית החזירה תשובה שלא הצלחתי לקרוא. נסה שוב.' });
      }
      const usedNow = recipesUsedToday(deviceId);
      return sendJson(res, 200, {
        ok: true, limit: RECIPES_DAILY_LIMIT, used: usedNow,
        remaining: Math.max(0, RECIPES_DAILY_LIMIT - usedNow), response: geminiJson
      });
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
// הגבאי (/gabai) — סנכרון נתוני בית כנסת לאפליקציית "הגבאי" v1.1+
// ============================================================
// מתפללים, עליות לתורה, תרומות ונדבות, זמני תפילות, מודעות ואזכרות.
// הזדהות: קוד בית כנסת (אותו normalizeBusinessCode/validBusinessCode כמו
// בשאר השירותים) + שם וטלפון הגבאי בהרשמה. שני תפקידים:
//  • מתפלל — עם קוד בית הכנסת בלבד: קריאה ציבורית בלבד (/gabai/public):
//    זמני תפילות, מודעות, אזכרות, ועליות השבת רק אם הגבאי פרסם אותן
//    (ובלי סכומי נדבה). רשימת המתפללים והתרומות/חובות אף פעם לא יוצאות למתפלל.
//  • גבאי — קוד בית הכנסת + קוד ניהול נפרד שהגבאי קובע בהרשמה (נשמר כגיבוב
//    HMAC, לא כטקסט): קריאת כל הנתונים וכל כתיבה (sync/CRUD/זמנים/הגדרות)
//    דורשות את קוד הניהול (גוף adminCode או כותרת x-gabai-admin).
// זה עדיין אותו מודל בדיקה חלש כמו שאר השירותים בשלב זה: בלי טוקנים ובלי
// SMS — מי שמשיג את קוד בית הכנסת רואה את המידע הציבורי, ומי שמשיג גם את
// קוד הניהול יכול לערוך הכול.
// פורמט הנתונים: האפליקציה שומרת כל רשומה כ"שורה" מסורלזת (אותו פורמט של
// Logic.serialize באפליקציה). השרת שומר את השורות כמו שהן ומחזיר אותן כמו
// שהן, ויודע לעשות עליהן CRUD נקודתי לפי מפתח הזהות של כל אוסף:
// מתפלל = שם+טלפון, תרומה = id, עלייה = פרשה+חותמת שבת, מודעה = כל השורה,
// אזכרה = שם+חודש+יום. זמני התפילות נשמרים כמחרוזת אחת (כמו באפליקציה).
const GABAI_COLLECTIONS = ['persons', 'donations', 'aliyot', 'notices', 'yahrzeits'];
const GABAI_LIMITS = { persons: 5000, donations: 50000, aliyot: 5000, notices: 5000, yahrzeits: 5000 };
const GABAI_MAX_LINE = 4000;

function gabaiSynagogues() {
  if (!Array.isArray(gabaiStore.data.synagogues)) gabaiStore.data.synagogues = [];
  return gabaiStore.data.synagogues;
}
function gabaiSynagogue(code) {
  return gabaiSynagogues().find(s => s.businessCode === code) || null;
}
function gabaiDataAll() {
  if (!gabaiStore.data.data || typeof gabaiStore.data.data !== 'object') gabaiStore.data.data = {};
  return gabaiStore.data.data;
}
function gabaiData(code) {
  const all = gabaiDataAll();
  let d = all[code];
  if (!d || typeof d !== 'object') {
    d = { persons: [], donations: [], aliyot: [], times: '', notices: [], yahrzeits: [], nextDonationId: 1, updatedAt: 0 };
    all[code] = d;
  }
  for (const c of GABAI_COLLECTIONS) if (!Array.isArray(d[c])) d[c] = [];
  if (typeof d.times !== 'string') d.times = '';
  if (!(d.nextDonationId >= 1)) d.nextDonationId = 1;
  return d;
}
function gabaiCleanLines(v, coll) {
  if (!Array.isArray(v) || v.length > GABAI_LIMITS[coll]) return null;
  const out = [];
  for (const x of v) {
    if (typeof x !== 'string' || x.length > GABAI_MAX_LINE) return null;
    out.push(x);
  }
  return out;
}
function gabaiLineKey(coll, line) {
  const p = String(line || '').split('|');
  if (coll === 'persons') return p[0] + '|' + (p[2] || '');
  if (coll === 'donations') return p[0];
  if (coll === 'aliyot') return p[0] + '|' + (p[1] || '');
  if (coll === 'yahrzeits') return p[0] + '|' + (p[1] || '') + '|' + (p[2] || '');
  return String(line || ''); // notices: כל השורה היא הזהות
}
function gabaiPublicData(code) {
  const d = gabaiData(code);
  return {
    persons: d.persons, donations: d.donations, aliyot: d.aliyot, times: d.times,
    notices: d.notices, yahrzeits: d.yahrzeits,
    nextDonationId: d.nextDonationId, updatedAt: d.updatedAt || 0
  };
}
function gabaiPublicSynagogue(s) {
  return { businessCode: s.businessCode, synagogueName: s.synagogueName || '', name: s.name, phone: s.phone || '', publishAliyot: !!s.publishAliyot };
}
// קוד הניהול נשמר רק כגיבוב HMAC (עם מלח של קוד בית הכנסת), אף פעם לא בטקסט.
function gabaiAdminHash(code, adminCode) {
  return crypto.createHmac('sha256', EFFECTIVE_SECRET).update('gabai-admin:' + code + ':' + String(adminCode || '')).digest('hex');
}
function gabaiAdminCodeOf(req, body, url) {
  if (body && typeof body.adminCode === 'string' && body.adminCode) return body.adminCode;
  const h = req.headers['x-gabai-admin'];
  if (typeof h === 'string' && h) return h;
  if (url) { const q = url.searchParams.get('admin'); if (q) return q; }
  return '';
}
function gabaiCheckAdmin(s, adminCode) {
  return !!s && !!s.adminHash && !!adminCode && s.adminHash === gabaiAdminHash(s.businessCode, adminCode);
}
function gabaiValidAdminCode(c) { return typeof c === 'string' && c.length >= 4 && c.length <= 32; }
// שורת עליות בלי כסף: בכל משבצת נשאר רק שם העולה (סכום 0, לא שולם).
function gabaiStripAliyahLine(line) {
  const p = String(line || '').split('|');
  if (p.length < 2) return String(line || '');
  const out = [p[0], p[1]];
  for (let i = 2; i < 2 + 9; i++) {
    const name = String(p[i] || '').split(',')[0];
    out.push(name + ',0,0');
  }
  return out.join('|');
}
// רשומת העליות של השבת הקרובה: המוקדמת ביותר מתוך אלה שעוד לא עברו.
function gabaiUpcomingAliyot(d) {
  const startToday = (() => {
    const parts = israelParts(now());
    return new Date(parts.date + 'T00:00:00+02:00').getTime();
  })();
  const parsed = d.aliyot.map(line => {
    const p = String(line).split('|');
    return { line, ts: Number(p[1]) || 0 };
  }).filter(x => x.ts >= startToday - 24 * 3600 * 1000);
  if (!parsed.length) return [];
  parsed.sort((a, b) => a.ts - b.ts);
  return [gabaiStripAliyahLine(parsed[0].line)];
}
// התצוגה הציבורית למתפלל: בלי מתפללים, בלי תרומות — אף פעם.
// גם בלי הטלפון של הגבאי (לא חלק מהמידע הציבורי).
function gabaiPublicView(s) {
  const d = gabaiData(s.businessCode);
  const syn = gabaiPublicSynagogue(s);
  delete syn.phone;
  return {
    synagogue: syn,
    data: {
      times: d.times,
      notices: d.notices,
      yahrzeits: d.yahrzeits,
      aliyot: s.publishAliyot ? gabaiUpcomingAliyot(d) : []
    }
  };
}

async function handleGabai(req, res, url) {
  const p = url.pathname;
  try {
    if (req.method === 'GET' && p === '/gabai/health') {
      return sendJson(res, 200, { ok: true, gabai: 'ok' });
    }

    if (req.method === 'POST' && p === '/gabai/register') {
      const body = await readBody(req, MAX_BODY_GABAI);
      const code = normalizeBusinessCode(body.businessCode);
      const name = cleanText(body.name, 60);
      const phone = normalizePhone(body.phone);
      const synagogueName = cleanText(body.synagogueName, 80);
      const adminCode = typeof body.adminCode === 'string' ? body.adminCode : '';
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד בית כנסת לא תקין (2 עד 24 תווים)' });
      if (!name) return sendJson(res, 400, { error: 'צריך שם גבאי' });
      if (body.phone && !validPhone(phone)) return sendJson(res, 400, { error: 'מספר טלפון לא תקין' });
      if (rateLimited('gabai:register:' + code + ':' + phone, 30, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי בקשות, נסה שוב מאוחר יותר' });
      let s = gabaiSynagogue(code);
      if (!s) {
        // הרשמה ראשונה: הגבאי קובע קוד ניהול — בלעדיו אי אפשר יהיה לערוך כלום.
        if (!gabaiValidAdminCode(adminCode)) return sendJson(res, 400, { error: 'צריך לקבוע קוד ניהול (4 עד 32 תווים) — רק איתו אפשר לערוך' });
        s = { businessCode: code, synagogueName, name, phone: validPhone(phone) ? phone : '', adminHash: gabaiAdminHash(code, adminCode), publishAliyot: false, createdAt: now(), updatedAt: now() };
        gabaiSynagogues().push(s);
        gabaiData(code); // יצירת מאגר ריק לבית הכנסת
      } else if (!s.adminHash) {
        // בית כנסת שנוצר לפני שהיה קוד ניהול: הרישום הזה קובע אותו.
        if (!gabaiValidAdminCode(adminCode)) return sendJson(res, 400, { error: 'צריך לקבוע קוד ניהול (4 עד 32 תווים) — רק איתו אפשר לערוך' });
        s.adminHash = gabaiAdminHash(code, adminCode);
        s.name = name;
        if (synagogueName) s.synagogueName = synagogueName;
        if (validPhone(phone)) s.phone = phone;
        s.updatedAt = now();
      } else {
        // רישום חוזר של בית כנסת קיים: רק עם קוד הניהול הנכון.
        if (!gabaiCheckAdmin(s, adminCode)) return sendJson(res, 403, { error: 'קוד ניהול שגוי — בית הכנסת כבר רשום. רק הגבאי עם קוד הניהול יכול לעדכן.' });
        s.name = name; // מעדכן פרטים, לא יוצר כפילות ולא מוחק נתונים
        if (synagogueName) s.synagogueName = synagogueName;
        if (validPhone(phone)) s.phone = phone;
        s.updatedAt = now();
      }
      gabaiStore.save();
      return sendJson(res, 200, { ok: true, synagogue: gabaiPublicSynagogue(s), data: gabaiPublicData(code) });
    }

    // קריאה ציבורית למתפלל (קוד בית כנסת בלבד): זמנים, מודעות, אזכרות,
    // ועליות השבת אם פורסמו — בלי סכומים. אין כאן מתפללים או תרומות.
    if (req.method === 'GET' && p === '/gabai/public') {
      const code = normalizeBusinessCode(url.searchParams.get('code'));
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד בית כנסת לא תקין' });
      const s = gabaiSynagogue(code);
      if (!s) return sendJson(res, 404, { error: 'בית הכנסת לא נמצא. בדקו את קוד בית הכנסת.' });
      return sendJson(res, 200, Object.assign({ ok: true }, gabaiPublicView(s)));
    }

    // הגדרות בית הכנסת (שם, מתג פרסום עליות) — רק גבאי עם קוד ניהול.
    if (req.method === 'POST' && p === '/gabai/settings') {
      const body = await readBody(req, MAX_BODY_GABAI);
      const code = normalizeBusinessCode(body.businessCode);
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד בית כנסת לא תקין' });
      const s = gabaiSynagogue(code);
      if (!s) return sendJson(res, 404, { error: 'בית הכנסת לא נמצא. צריך להירשם קודם.' });
      if (!gabaiCheckAdmin(s, gabaiAdminCodeOf(req, body, url))) return sendJson(res, 403, { error: 'קוד ניהול חסר או שגוי — רק הגבאי יכול לשנות הגדרות' });
      if (typeof body.synagogueName === 'string') s.synagogueName = cleanText(body.synagogueName, 80);
      if (typeof body.publishAliyot === 'boolean') s.publishAliyot = body.publishAliyot;
      if (gabaiValidAdminCode(body.newAdminCode)) s.adminHash = gabaiAdminHash(code, body.newAdminCode);
      s.updatedAt = now();
      gabaiStore.save();
      return sendJson(res, 200, { ok: true, synagogue: gabaiPublicSynagogue(s) });
    }

    if (req.method === 'GET' && p === '/gabai/data') {
      const code = normalizeBusinessCode(url.searchParams.get('code'));
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד בית כנסת לא תקין' });
      const s = gabaiSynagogue(code);
      if (!s) return sendJson(res, 404, { error: 'בית הכנסת לא נמצא. צריך להירשם קודם.' });
      // כל הנתונים (כולל תרומות ומתפללים) — רק לגבאי עם קוד ניהול.
      if (!gabaiCheckAdmin(s, gabaiAdminCodeOf(req, null, url))) return sendJson(res, 403, { error: 'קריאת כל הנתונים דורשת קוד ניהול של הגבאי. מתפללים רואים את התצוגה הציבורית.' });
      return sendJson(res, 200, { ok: true, synagogue: gabaiPublicSynagogue(s), data: gabaiPublicData(code) });
    }

    // סנכרון מלא: האפליקציה שולחת את כל מצב בית הכנסת, השרת מחליף את העותק שלו.
    if (req.method === 'POST' && p === '/gabai/sync') {
      const body = await readBody(req, MAX_BODY_GABAI);
      const code = normalizeBusinessCode(body.businessCode);
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד בית כנסת לא תקין' });
      const s = gabaiSynagogue(code);
      if (!s) return sendJson(res, 404, { error: 'בית הכנסת לא נמצא. צריך להירשם קודם.' });
      if (!gabaiCheckAdmin(s, gabaiAdminCodeOf(req, body, url))) return sendJson(res, 403, { error: 'קוד ניהול חסר או שגוי — רק הגבאי יכול לערוך' });
      if (rateLimited('gabai:sync:' + code, 600, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי בקשות, נסה שוב מאוחר יותר' });
      const src = body.data && typeof body.data === 'object' ? body.data : {};
      const cleaned = {};
      for (const c of GABAI_COLLECTIONS) {
        if (src[c] === undefined) continue;
        const lines = gabaiCleanLines(src[c], c);
        if (lines === null) return sendJson(res, 400, { error: 'נתונים לא תקינים באוסף ' + c });
        cleaned[c] = lines;
      }
      if (src.times !== undefined && (typeof src.times !== 'string' || src.times.length > GABAI_MAX_LINE)) {
        return sendJson(res, 400, { error: 'נתוני זמני תפילות לא תקינים' });
      }
      const d = gabaiData(code);
      for (const c of Object.keys(cleaned)) d[c] = cleaned[c];
      if (src.times !== undefined) d.times = src.times;
      if (src.nextDonationId !== undefined) {
        const n = Number(src.nextDonationId);
        // המונה רק עולה: הורדה שלו הייתה גורמת להתנגשות מזהי תרומות בין מכשירים
        if (Number.isFinite(n) && n >= 1) d.nextDonationId = Math.max(d.nextDonationId, Math.floor(n));
      }
      d.updatedAt = now();
      s.updatedAt = now();
      gabaiStore.save();
      const counts = {};
      for (const c of GABAI_COLLECTIONS) counts[c] = d[c].length;
      return sendJson(res, 200, { ok: true, updatedAt: d.updatedAt, counts });
    }

    // זמני תפילות בנפרד (מחרוזת אחת, כמו באפליקציה)
    if (req.method === 'POST' && p === '/gabai/times') {
      const body = await readBody(req, MAX_BODY_GABAI);
      const code = normalizeBusinessCode(body.businessCode);
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד בית כנסת לא תקין' });
      const ts = gabaiSynagogue(code);
      if (!ts) return sendJson(res, 404, { error: 'בית הכנסת לא נמצא. צריך להירשם קודם.' });
      if (!gabaiCheckAdmin(ts, gabaiAdminCodeOf(req, body, url))) return sendJson(res, 403, { error: 'קוד ניהול חסר או שגוי — רק הגבאי יכול לערוך' });
      if (typeof body.times !== 'string' || body.times.length > GABAI_MAX_LINE) return sendJson(res, 400, { error: 'זמני תפילות לא תקינים' });
      const d = gabaiData(code);
      d.times = body.times;
      d.updatedAt = now();
      gabaiStore.save();
      return sendJson(res, 200, { ok: true, updatedAt: d.updatedAt });
    }

    // CRUD נקודתי לכל אוסף: POST /gabai/<collection> = upsert של שורה אחת,
    // POST /gabai/<collection>/delete = מחיקת שורה אחת (לפי אותו מפתח זהות).
    const m = /^\/gabai\/(persons|donations|aliyot|notices|yahrzeits)(\/delete)?$/.exec(p);
    if (req.method === 'POST' && m) {
      const coll = m[1];
      const isDelete = !!m[2];
      const body = await readBody(req, MAX_BODY_GABAI);
      const code = normalizeBusinessCode(body.businessCode);
      if (!validBusinessCode(code)) return sendJson(res, 400, { error: 'קוד בית כנסת לא תקין' });
      const cs = gabaiSynagogue(code);
      if (!cs) return sendJson(res, 404, { error: 'בית הכנסת לא נמצא. צריך להירשם קודם.' });
      if (!gabaiCheckAdmin(cs, gabaiAdminCodeOf(req, body, url))) return sendJson(res, 403, { error: 'קוד ניהול חסר או שגוי — רק הגבאי יכול לערוך' });
      const line = body.line;
      if (typeof line !== 'string' || !line || line.length > GABAI_MAX_LINE) return sendJson(res, 400, { error: 'שורת נתונים לא תקינה' });
      if (rateLimited('gabai:crud:' + code, 2000, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי בקשות, נסה שוב מאוחר יותר' });
      const d = gabaiData(code);
      const key = gabaiLineKey(coll, line);
      const idx = d[coll].findIndex(l => gabaiLineKey(coll, l) === key);
      if (isDelete) {
        if (idx < 0) return sendJson(res, 404, { error: 'הרשומה לא נמצאה' });
        d[coll].splice(idx, 1);
      } else if (idx >= 0) {
        d[coll][idx] = line;
      } else {
        if (d[coll].length >= GABAI_LIMITS[coll]) return sendJson(res, 400, { error: 'האוסף מלא' });
        d[coll].push(line);
      }
      d.updatedAt = now();
      gabaiStore.save();
      return sendJson(res, 200, { ok: true, count: d[coll].length, updatedAt: d.updatedAt });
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
// השומר (/guard) — התראות חירום קהילתיות לאפליקציית "השומר"
// ============================================================
// מודל (חלש, כמו שאר השירותים בשלב זה — בלי אימות SMS): נרשמים עם שם וטלפון.
// בהרשמה השרת מנפיק טוקן אקראי למכשיר; פעולות רגישות (עדכון מיקום, יצירת
// התראה, "בדרך", ביטול, דיווח) דורשות טלפון + טוקן תואם. ביטול התראה אפשרי
// רק מהמכשיר של השולח (אותו טלפון ואותו טוקן). הרשמה חוזרת מאותו טלפון
// מנפיקה טוקן חדש ומבטלת את הישן — כלומר מי שיודע מספר טלפון של אחר יכול
// תיאורטית להתחזות אליו; זו מגבלה ידועה של מצב הבדיקה בלי SMS.
// התראה פעילה: עד GUARD_ALERT_TTL_MS מרגע היצירה, או עד ביטול השולח.
// אחרי ביטול: חסימת הפעלה חוזרת של GUARD_COOLDOWN_MS לאותו משתמש.
const GUARD_ALERT_TTL_MS = 60 * 60 * 1000;      // התראה פעילה עד שעה
const GUARD_COOLDOWN_MS = 10 * 60 * 1000;       // אחרי ביטול — 10 דקות בלי התראה חדשה
const GUARD_FRESH_LOC_MS = 15 * 60 * 1000;      // מיקום "טרי" לספירת מקבלים
const GUARD_DEFAULT_RADIUS_KM = 2;
const GUARD_MIN_RADIUS_KM = 0.5;
const GUARD_MAX_RADIUS_KM = 10;

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
function guardUsers() {
  if (!Array.isArray(guardStore.data.users)) guardStore.data.users = [];
  return guardStore.data.users;
}
function guardAlerts() {
  if (!Array.isArray(guardStore.data.alerts)) guardStore.data.alerts = [];
  return guardStore.data.alerts;
}
function guardUserByPhone(phone) {
  return guardUsers().find(u => u.phone === phone) || null;
}
function guardTokenHash(phone, token) {
  return crypto.createHmac('sha256', EFFECTIVE_SECRET).update('guard:' + phone + ':' + String(token || '')).digest('hex');
}
function guardAuth(phone, token) {
  const u = guardUserByPhone(phone);
  if (!u || !token) return null;
  const h = guardTokenHash(phone, token);
  if (h.length !== u.tokenHash.length) return null;
  return crypto.timingSafeEqual(Buffer.from(h), Buffer.from(u.tokenHash)) ? u : null;
}
function guardValidLatLng(lat, lng) {
  return isFinite(lat) && isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}
function guardRadius(v) {
  const r = Number(v);
  if (!isFinite(r)) return GUARD_DEFAULT_RADIUS_KM;
  return Math.min(GUARD_MAX_RADIUS_KM, Math.max(GUARD_MIN_RADIUS_KM, r));
}
function guardAlertActive(a) {
  return a && a.status === 'active' && (now() - a.createdAt) < GUARD_ALERT_TTL_MS;
}
function guardActiveAlertOf(phone) {
  return guardAlerts().find(a => a.phone === phone && guardAlertActive(a)) || null;
}
function publicGuardUser(u) {
  return { name: u.name || '', phone: u.phone, radiusKm: u.radiusKm || GUARD_DEFAULT_RADIUS_KM, createdAt: u.createdAt || 0 };
}
// כמה משתמשים אחרים יקבלו את ההתראה: מיקום טרי + המרחק בתוך הרדיוס שהם בחרו.
function guardNearbyCount(alert) {
  let n = 0;
  for (const u of guardUsers()) {
    if (u.phone === alert.phone) continue;
    if (u.lat == null || u.lng == null || !u.lastLocTs) continue;
    if (now() - u.lastLocTs > GUARD_FRESH_LOC_MS) continue;
    if (haversineKm(alert.lat, alert.lng, u.lat, u.lng) <= (u.radiusKm || GUARD_DEFAULT_RADIUS_KM)) n++;
  }
  return n;
}
function publicGuardAlert(a, forPhone, fromLat, fromLng) {
  const out = {
    id: a.id, name: a.name || '', phone: a.phone,
    lat: a.lat, lng: a.lng, createdAt: a.createdAt,
    comingCount: (a.coming || []).length,
    reportCount: (a.reports || []).length,
    iAmComing: (a.coming || []).includes(forPhone),
    reportedByMe: (a.reports || []).includes(forPhone)
  };
  if (fromLat != null && fromLng != null) out.distanceKm = Math.round(haversineKm(fromLat, fromLng, a.lat, a.lng) * 10) / 10;
  return out;
}

async function handleGuard(req, res, url) {
  const p = url.pathname;
  try {
    if (req.method === 'GET' && p === '/guard/health') {
      return sendJson(res, 200, { ok: true, guard: 'ok' });
    }

    if (req.method === 'POST' && p === '/guard/register') {
      const body = await readBody(req, MAX_BODY_GUARD);
      const name = cleanText(body.name, 60);
      const phone = normalizePhone(body.phone);
      if (!name) return sendJson(res, 400, { error: 'צריך שם' });
      if (!validPhone(phone)) return sendJson(res, 400, { error: 'מספר טלפון לא תקין' });
      if (rateLimited('guard:register:' + phone, 20, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי בקשות, נסה שוב מאוחר יותר' });
      const token = crypto.randomBytes(24).toString('hex');
      let u = guardUserByPhone(phone);
      if (!u) {
        u = { id: uid(), name, phone, tokenHash: guardTokenHash(phone, token), lat: null, lng: null, lastLocTs: 0, radiusKm: guardRadius(body.radiusKm), cooldownUntil: 0, createdAt: now() };
        guardUsers().push(u);
      } else {
        u.name = name; // רישום חוזר מעדכן שם ומנפיק טוקן חדש (מבטל את הישן)
        u.tokenHash = guardTokenHash(phone, token);
        if (body.radiusKm != null) u.radiusKm = guardRadius(body.radiusKm);
      }
      guardStore.save();
      return sendJson(res, 200, { ok: true, user: publicGuardUser(u), token });
    }

    if (req.method === 'POST' && p === '/guard/location') {
      const body = await readBody(req, MAX_BODY_GUARD);
      const phone = normalizePhone(body.phone);
      const u = guardAuth(phone, body.token);
      if (!u) return sendJson(res, 403, { error: 'התחברות לא תקינה — צריך להירשם מחדש' });
      const lat = Number(body.lat), lng = Number(body.lng);
      if (!guardValidLatLng(lat, lng)) return sendJson(res, 400, { error: 'מיקום לא תקין' });
      if (rateLimited('guard:loc:' + phone, 600, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי עדכוני מיקום, נסה שוב מאוחר יותר' });
      if (body.radiusKm != null) u.radiusKm = guardRadius(body.radiusKm);
      u.lat = lat; u.lng = lng; u.lastLocTs = now();
      guardStore.save();
      return sendJson(res, 200, { ok: true, updatedAt: u.lastLocTs });
    }

    if (req.method === 'POST' && p === '/guard/alert') {
      const body = await readBody(req, MAX_BODY_GUARD);
      const phone = normalizePhone(body.phone);
      const u = guardAuth(phone, body.token);
      if (!u) return sendJson(res, 403, { error: 'התחברות לא תקינה — צריך להירשם מחדש' });
      const lat = Number(body.lat), lng = Number(body.lng);
      if (!guardValidLatLng(lat, lng)) return sendJson(res, 400, { error: 'מיקום לא תקין — אי אפשר לשלוח התראה בלי מיקום' });
      if (rateLimited('guard:alert:' + phone, 10, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'יותר מדי התראות, נסה שוב מאוחר יותר' });
      const existing = guardActiveAlertOf(phone);
      if (existing) return sendJson(res, 409, { error: 'כבר יש לך התראה פעילה', alert: publicGuardAlert(existing, phone, lat, lng) });
      if (u.cooldownUntil && now() < u.cooldownUntil) {
        return sendJson(res, 429, { error: 'ההתראה בוטלה לא מזמן — אפשר לשלוח שוב בעוד כמה דקות', retryAfterSec: Math.ceil((u.cooldownUntil - now()) / 1000) });
      }
      const a = { id: uid(), phone, name: u.name, lat, lng, createdAt: now(), status: 'active', cancelledAt: 0, coming: [], reports: [] };
      guardAlerts().push(a);
      u.lat = lat; u.lng = lng; u.lastLocTs = now();
      guardStore.save();
      return sendJson(res, 200, { ok: true, alert: publicGuardAlert(a, phone, lat, lng), nearbyCount: guardNearbyCount(a) });
    }

    if (req.method === 'GET' && p === '/guard/alerts') {
      const phone = normalizePhone(url.searchParams.get('phone'));
      const u = guardAuth(phone, url.searchParams.get('token'));
      if (!u) return sendJson(res, 403, { error: 'התחברות לא תקינה — צריך להירשם מחדש' });
      const lat = Number(url.searchParams.get('lat')), lng = Number(url.searchParams.get('lng'));
      if (!guardValidLatLng(lat, lng)) return sendJson(res, 400, { error: 'מיקום לא תקין' });
      const radiusKm = guardRadius(url.searchParams.get('radiusKm') != null ? Number(url.searchParams.get('radiusKm')) : u.radiusKm);
      const alerts = guardAlerts()
        .filter(a => guardAlertActive(a) && a.phone !== phone)
        .map(a => publicGuardAlert(a, phone, lat, lng))
        .filter(a => a.distanceKm <= radiusKm)
        .sort((x, y) => x.distanceKm - y.distanceKm);
      return sendJson(res, 200, { ok: true, alerts });
    }

    if (req.method === 'GET' && p === '/guard/myalert') {
      const phone = normalizePhone(url.searchParams.get('phone'));
      const u = guardAuth(phone, url.searchParams.get('token'));
      if (!u) return sendJson(res, 403, { error: 'התחברות לא תקינה — צריך להירשם מחדש' });
      const a = guardActiveAlertOf(phone);
      const out = { ok: true, alert: null, cooldownUntil: u.cooldownUntil || 0 };
      if (a) {
        out.alert = publicGuardAlert(a, phone, a.lat, a.lng);
        out.alert.nearbyCount = guardNearbyCount(a);
        out.alert.coming = (a.coming || []).map(cp => {
          const cu = guardUserByPhone(cp);
          return { name: cu ? cu.name : '', phone: cp };
        });
      }
      return sendJson(res, 200, out);
    }

    if (req.method === 'POST' && p === '/guard/coming') {
      const body = await readBody(req, MAX_BODY_GUARD);
      const phone = normalizePhone(body.phone);
      const u = guardAuth(phone, body.token);
      if (!u) return sendJson(res, 403, { error: 'התחברות לא תקינה — צריך להירשם מחדש' });
      const a = guardAlerts().find(x => x.id === String(body.alertId || ''));
      if (!a || !guardAlertActive(a)) return sendJson(res, 404, { error: 'ההתראה לא נמצאה או כבר לא פעילה' });
      if (a.phone === phone) return sendJson(res, 400, { error: 'זו ההתראה שלך' });
      if (!a.coming.includes(phone)) { a.coming.push(phone); guardStore.save(); }
      return sendJson(res, 200, { ok: true, comingCount: a.coming.length });
    }

    if (req.method === 'POST' && p === '/guard/report') {
      const body = await readBody(req, MAX_BODY_GUARD);
      const phone = normalizePhone(body.phone);
      const u = guardAuth(phone, body.token);
      if (!u) return sendJson(res, 403, { error: 'התחברות לא תקינה — צריך להירשם מחדש' });
      const a = guardAlerts().find(x => x.id === String(body.alertId || ''));
      if (!a) return sendJson(res, 404, { error: 'ההתראה לא נמצאה' });
      if (a.phone === phone) return sendJson(res, 400, { error: 'זו ההתראה שלך' });
      if (!a.reports.includes(phone)) { a.reports.push(phone); guardStore.save(); }
      return sendJson(res, 200, { ok: true, reportCount: a.reports.length });
    }

    if (req.method === 'POST' && p === '/guard/cancel') {
      const body = await readBody(req, MAX_BODY_GUARD);
      const phone = normalizePhone(body.phone);
      const u = guardAuth(phone, body.token);
      if (!u) return sendJson(res, 403, { error: 'התחברות לא תקינה — צריך להירשם מחדש' });
      const a = guardAlerts().find(x => x.id === String(body.alertId || ''));
      if (!a) return sendJson(res, 404, { error: 'ההתראה לא נמצאה' });
      if (a.phone !== phone) return sendJson(res, 403, { error: 'רק מי ששלח את ההתראה יכול לבטל אותה, מהטלפון שלו' });
      if (a.status === 'active') {
        a.status = 'cancelled';
        a.cancelledAt = now();
        u.cooldownUntil = now() + GUARD_COOLDOWN_MS;
        guardStore.save();
      }
      return sendJson(res, 200, { ok: true, cancelled: true, cooldownUntil: u.cooldownUntil || 0 });
    }

    return sendJson(res, 404, { error: 'לא נמצא' });
  } catch (e) {
    if (e.message === 'too_large') return sendJson(res, 413, { error: 'הבקשה גדולה מדי' });
    if (e.message === 'bad_json') return sendJson(res, 400, { error: 'בקשה לא תקינה' });
    console.error(e);
    return sendJson(res, 500, { error: 'שגיאת שרת' });
  }
}


// ---------- קאשבק (/cashback) — אפליקציית "קאשבק של דוד", AliExpress בלבד בגרסה ראשונה ----------
// מודל: משתמש נרשם ומקבל קוד אישי (CB-1001...). הקישור ל־AliExpress נבנה באפליקציה
// מקישור השותפים של דוד + קוד המשתמש כפרמטר תת־מעקב (af — הפרמטר הרשמי של
// AliExpress Portals שמופיע בדוח Live Order Tracking המיוצא). דוד מעלה את דוח
// העמלות (CSV) בדף הניהול, המערכת מזכה כל משתמש באחוז מהעמלה (ברירת מחדל 50%)
// כ"ממתין", ואחרי אישור של דוד הזיכוי הופך ל"זמין". משיכה: בקשה מהאפליקציה,
// דוד משלם ידנית (Bit/העברה) ומסמן "שולם" בדף הניהול.
// ⚠️ שיוך קנייה למשתמש תלוי בכך ש־AliExpress מכבדת את פרמטר af ומציגה אותו
// בדוחות — מאומת רק בקניית בדיקה אמיתית. אין אימות SMS: מי שיודע קוד+טוקן
// של אחר רואה את יתרותיו (אותה מגבלת מצב־בדיקה כמו שאר השירותים).
// חדש ב־1.9.3: סוכן AliExpress Affiliate API — מושך הזמנות מה־API הרשמי
// (מפתחות AE_APP_KEY/AE_APP_SECRET במשתני סביבה בלבד, אף פעם לא בקוד),
// מזכה אוטומטית משתמש שהקוד שלו (CB-xxxx) מופיע בשדה תת־המעקב של ההזמנה,
// ושומר הזמנות בלי שיוך לרשימת "לא משויך" לזיכוי ידני. סנכרון ידני מדף
// ההגדרות (POST /cashback/setup/sync) או POST /cashback/admin/ae-sync.
// חדש ב־1.9.4: בוט טלגרם לקאשבק — פרסום מבצעי AliExpress בקבוצה של דוד
// (הוא שולח לבוט קישור מוצר בצ'אט פרטי, השרת ממיר לקישור שותפים ומפרסם
// בקבוצה) + התראות פרטיות לדוד בלבד על זיכויים מהסנכרון ועל בקשות משיכה.
// הטוקן ומזהי הצ'אט רק במשתני סביבה (TELEGRAM_BOT_TOKEN / TELEGRAM_GROUP_ID
// / TELEGRAM_OWNER_ID); מזהים שנלכדים מה־webhook נשמרים ב־cashback/telegram.json
// כגיבוי כשמשתנה הסביבה ריק.
// חדש ב־1.9.2: דף הגדרות פשוט בלי JavaScript (GET /cashback/setup +
// POST /cashback/setup/save) — כי בדפדפן של דוד כפתורי דף הניהול לא הגיבו.
// חדש ב־1.10.0: "חבר מביא חבר" — בהרשמה אפשר לצרף קוד מפנה (ref או
// referredBy בגוף הבקשה); כשהמופנה מקבל את זיכוי הקנייה הראשון שלו אי־פעם
// (מסנכרון ה־API או מייבוא CSV — שניהם עוברים דרך cbAddCredit), המפנה
// מקבל בונוס קבוע בשקלים (settings.referralBonusIls, ברירת מחדל ₪5,
// ניתן לשינוי מדף ההגדרות; 0 = התוכנית כבויה). הבונוס נרשם בפנקס נפרד
// (bonuses, מטבע ILS) וזמין מיד; נשמר על המופנה ששולם
// (referralBonusPaidFor) כדי שלא ישולם פעמיים.
// חדש ב־1.10.4: קישורי הזמנה אישיים חתומים — כל משתמש מקבל קישור
// (GET /cashback/invite-link, עם הזדהות) לדף הצטרפות ציבורי
// (GET /cashback/join). הקישור חתום ב־HMAC-SHA256 על "<ref>.<exp>"
// (מפתח: INVITE_SECRET אם הוגדר, אחרת קוד הניהול) ותקף ל־3 ימים בלבד:
// הרשמה דרכו בתוך 3 ימים שומרת את המפנה (והבונוס ישולם בקנייה
// הראשונה, כרגיל); אחרי 3 ימים או עם חתימה שגויה — ההרשמה רגילה,
// בלי מפנה ובלי בונוס, עם הודעה ברורה בדף. תנאי 3 הימים כתוב בדף
// ההצטרפות, בדף ההגדרות ובדף תוצאת הקישור. נתיב הקוד הרגיל
// (הרשמה עם ref בלי קישור) לא השתנה. הקישור הראשי של דוד נוצר
// מדף ההגדרות (POST /cashback/setup/my-invite-link, המשתמש הראשון).
// חדש ב־1.10.7: חיבור חשבון קאשבק לבוט הטלגרם — כל משתמש יכול לשלוח
// לבוט בצ'אט פרטי את הקוד האישי שלו (CB-xxxx או /link CB-xxxx)
// והשרת שומר מיפוי telegramLinks ב־cashbackStore.data. משתמש מחובר
// ששולח קישור מוצר מקבל אותו בחזרה בצ'אט הפרטי עם תת־המעקב האישי
// שלו (af=CB-xxxx) — אף פעם לא מתפרסם בקבוצה; /shop מחזיר לו קישור
// כניסה אישי ל־AliExpress; /unlink מבטל את החיבור. הבוט לא חושף
// למשתמש שום נתון חשבון (לא יתרה, לא שם, לא טלפון) — רק המרת
// קישורים וקישור הקנייה. התנהגות הבעלים לא השתנתה בכלום.
// חדש ב־1.9.1: קישור השותפים של דוד + שם פרמטר המעקב נשמרים בהגדרות השרת
// (דוד מגדיר אותם בדף הניהול), והאפליקציות מושכות אותם מ־GET /cashback/config —
// כך כל משתמש מקבל את הקישור, לא רק המכשיר שבו דוד הדביק אותו מקומית.
const CASHBACK_ADMIN_CODE = process.env.CASHBACK_ADMIN_CODE || 'dev'; // ברירת מחדל dev כמו שאר השירותים — חובה להגדיר ב־Render!
function cbUsers() { return cashbackStore.data.users; }
function cbCredits() { return cashbackStore.data.credits; }
function cbWithdrawals() { return cashbackStore.data.withdrawals; }
// הגדרות השירות, עם מילוי שדות חסרים מנתונים ישנים (לפני 1.9.1 לא היו
// affiliateLink/trackingParam בדיסק, וה־JsonStore מחליף את אובייקט ההגדרות כולו).
function cbSettings() {
  const s = cashbackStore.data.settings || (cashbackStore.data.settings = {});
  if (typeof s.cashbackPercent !== 'number') s.cashbackPercent = 50;
  if (typeof s.affiliateLink !== 'string') s.affiliateLink = '';
  if (typeof s.trackingParam !== 'string' || !s.trackingParam.trim()) s.trackingParam = 'af';
  if (typeof s.referralBonusIls !== 'number' || isNaN(s.referralBonusIls)) s.referralBonusIls = 5;
  if (typeof s.minWithdrawIls !== 'number' || isNaN(s.minWithdrawIls)) s.minWithdrawIls = 50;
  if (typeof s.usdIlsRate !== 'number' || isNaN(s.usdIlsRate) || s.usdIlsRate <= 0) s.usdIlsRate = 3.7;
  return s;
}
// ולידציה להגדרות המשיכה (חדש ב־1.10.5): מינימום משיכה בשקלים (0 = אין
// מינימום) ושער דולר־שקל — כי זיכויי הקניות נשמרים בדולרים, והמינימום
// (כמו בונוסי ההפניה) הוא בשקלים, אז בקשת משיכה נבדקת אחרי המרה בשער.
function cbParseMinWithdrawIls(v) {
  const n = Number(v);
  if (isNaN(n) || n < 0 || n > 10000) return null;
  return cbRound(n);
}
function cbParseUsdIlsRate(v) {
  const n = Number(v);
  if (isNaN(n) || n < 2 || n > 6) return null;
  return Math.round(n * 1000) / 1000;
}
// ---------- קישורי הזמנה אישיים חתומים (חדש ב־1.10.4) ----------
// כל משתמש מקבל קישור אישי לשיתוף: {BASE}/cashback/join?ref=<קוד>&exp=<שניות>&sig=<חתימה>.
// החתימה היא HMAC-SHA256 של "<ref>.<exp>" במפתח INVITE_SECRET (אם הוגדר
// במשתני הסביבה) ואחרת קוד הניהול של הקאשבק — הסוד אף פעם לא יוצא בתשובה.
// הקישור תקף ל־CB_INVITE_VALID_DAYS ימים בלבד: הרשמה בתוך החלון שומרת
// את המפנה; אחריו (או עם חתימה/קוד שגויים) ההרשמה רגילה בלי בונוס.
const CB_INVITE_VALID_DAYS = 3;
function cbInviteSecret() { return String(process.env.INVITE_SECRET || CASHBACK_ADMIN_CODE); }
function cbInviteSig(ref, exp) {
  return crypto.createHmac('sha256', cbInviteSecret()).update(cbNormCode(ref) + '.' + String(exp)).digest('hex');
}
// כתובת הבסיס הציבורית של השרת: ממשתנה הסביבה של Render אם קיים,
// אחרת מכותרות הבקשה (הפרוקסי של Render מעביר x-forwarded-*).
function cbBaseUrl(req) {
  const env = String(process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
  if (env) return env;
  const proto = String((req.headers && req.headers['x-forwarded-proto']) || 'http').split(',')[0].trim() || 'http';
  const host = String((req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || 'localhost').split(',')[0].trim() || 'localhost';
  return proto + '://' + host;
}
// בונה קישור הזמנה טרי למשתמש: { url, expiresAt } — expiresAt בשניות Unix.
function cbMakeInviteLink(req, userCode) {
  const code = cbNormCode(userCode);
  const exp = Math.floor(Date.now() / 1000) + CB_INVITE_VALID_DAYS * 24 * 3600;
  const sig = cbInviteSig(code, exp);
  const url = cbBaseUrl(req) + '/cashback/join?ref=' + encodeURIComponent(code) + '&exp=' + exp + '&sig=' + sig;
  return { url, expiresAt: exp };
}
// אימות קישור הזמנה: הקוד חייב להיות של משתמש קיים, החתימה חייבת
// להתאים, והתוקף לא עבר. כל קלט פגום מחזיר false — אף פעם לא זורק.
function cbInviteCheck(ref, exp, sig) {
  try {
    const code = cbNormCode(ref);
    if (!code || !cbUserByCode(code)) return false;
    const e = Number(exp);
    if (!Number.isFinite(e) || e <= Math.floor(Date.now() / 1000)) return false;
    const expected = cbInviteSig(code, e);
    const given = String(sig || '');
    if (given.length !== expected.length) return false;
    return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  } catch (err) { return false; }
}
function cbInviteExpiryHe(exp) {
  return new Date(Number(exp) * 1000).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' });
}
// מה שהאפליקציה רשאית לראות: קישור השותפים (או null אם דוד עוד לא הגדיר) + שם הפרמטר
// + בונוס "חבר מביא חבר" בשקלים והאם התוכנית פעילה (1.10.0)
// + תוקף קישור הזמנה בימים (1.10.4)
// + מינימום משיכה בשקלים ושער הדולר (1.10.5), כדי שהאפליקציה תציג אותם.
function cbPublicConfig() {
  const s = cbSettings();
  const link = String(s.affiliateLink || '').trim();
  return { affiliateLink: link ? link : null, trackingParam: s.trackingParam, referralBonusIls: s.referralBonusIls, referralEnabled: s.referralBonusIls > 0, inviteValidDays: CB_INVITE_VALID_DAYS, minWithdrawIls: s.minWithdrawIls, usdIlsRate: s.usdIlsRate };
}
function cbRound(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function cbUserByPhone(phone) { return cbUsers().find(u => u.phone === phone) || null; }
function cbNormCode(code) {
  let c = String(code || '').trim().toUpperCase();
  if (/^\d+$/.test(c)) c = 'CB-' + c;
  return c;
}
function cbUserByCode(code) { const c = cbNormCode(code); return cbUsers().find(u => u.code === c) || null; }
function cbTokenHash(phone, token) {
  return crypto.createHmac('sha256', EFFECTIVE_SECRET).update('cashback:' + phone + ':' + String(token || '')).digest('hex');
}
function cbAuth(code, token) {
  const u = cbUserByCode(code);
  if (!u || !token) return null;
  const h = cbTokenHash(u.phone, token);
  if (h.length !== u.tokenHash.length || !crypto.timingSafeEqual(Buffer.from(h), Buffer.from(u.tokenHash))) return null;
  return u;
}
function cbAdminOk(req, body, url) {
  const given = (req.headers['x-cashback-admin'] || (body && body.adminCode) || (url && url.searchParams.get('admin')) || '');
  return String(given) === String(CASHBACK_ADMIN_CODE);
}
function cbBalances(code) {
  let pending = 0, availCredits = 0;
  for (const c of cbCredits()) {
    if (c.userCode !== code) continue;
    if (c.status === 'pending') pending += c.creditAmount;
    else if (c.status === 'available') availCredits += c.creditAmount;
  }
  let reserved = 0, paid = 0;
  for (const w of cbWithdrawals()) {
    if (w.userCode !== code) continue;
    if (w.status === 'pending') reserved += w.amount;
    else if (w.status === 'paid') paid += w.amount;
  }
  return { pending: cbRound(pending), available: cbRound(availCredits - reserved - paid), paidTotal: cbRound(paid) };
}
// ---------- "חבר מביא חבר" (חדש ב־1.10.0) ----------
// פנקס הבונוסים: רשומה לכל בונוס ששולם למפנה, במטבע שקלים (ILS) — נפרד
// לגמרי מזיכויי הקניות בדולרים, כדי שהיתרות לא יתערבבו.
function cbBonuses() { if (!Array.isArray(cashbackStore.data.bonuses)) cashbackStore.data.bonuses = []; return cashbackStore.data.bonuses; }
// סיכום ההפניות של משתמש: כמה קיבל בבונוסים (₪), כמה חברים הביא שנרשמו,
// וכמה בונוסים כבר שולמו לו.
function cbReferralInfo(code) {
  let bonusIls = 0, referralPaidCount = 0;
  for (const b of cbBonuses()) {
    if (b.userCode === code) { bonusIls += Number(b.amount) || 0; referralPaidCount++; }
  }
  let referralCount = 0;
  for (const u of cbUsers()) if (u.referredBy === code) referralCount++;
  return { bonusIls: cbRound(bonusIls), referralCount, referralPaidCount };
}
// פותר קוד מפנה מהרשמה: הקוד חייב להיות של משתמש קיים, לא של הנרשם עצמו
// (לא אותו קוד ולא אותו טלפון). קוד לא תקין/עצמי → null, וההרשמה ממשיכה
// כרגיל בלי מפנה (אף פעם לא נכשלת בגלל קוד מפנה).
function cbResolveReferrer(rawRef, selfUser) {
  if (rawRef === undefined || rawRef === null || String(rawRef).trim() === '') return null;
  const referrer = cbUserByCode(rawRef);
  if (!referrer) return null;
  if (referrer.code === selfUser.code) return null;
  if (referrer.phone === selfUser.phone) return null;
  return referrer.code;
}
// טריגר הבונוס: נקרא בדיוק כשהמשתמש מקבל את זיכוי הקנייה הראשון שלו
// אי־פעם. אם יש לו מפנה והתוכנית פעילה (בונוס > 0) — המפנה מקבל את
// הבונוס פעם אחת; על המופנה נשמר referralBonusPaidFor כדי שלא ישולם
// שוב לעולם. אם התוכנית כבויה באותו רגע — לא משולם, והרגע עבר (ההערכה
// קורית רק בזיכוי הראשון).
function cbReferralOnFirstCredit(u) {
  if (!u || u.referralBonusPaidFor) return false;
  if (!u.referredBy) return false;
  const bonus = cbSettings().referralBonusIls;
  if (!(bonus > 0)) return false;
  const referrer = cbUserByCode(u.referredBy);
  if (!referrer || referrer.code === u.code) return false;
  u.referralBonusPaidFor = referrer.code;
  cbBonuses().push({ id: uid(), type: 'referral_bonus', userCode: referrer.code, referredCode: u.code, amount: bonus, currency: 'ILS', createdAt: now() });
  return true;
}
// נקודת היצירה המשותפת של זיכויי קנייה: גם סנכרון ה־API וגם ייבוא ה־CSV
// יוצרים זיכויים רק דרכה, כדי שטריגר הבונוס יחול על שניהם. שומרת אם
// הזיכוי הזה הוא הראשון אי־פעם של המשתמש, ואם כן — מפעילה את הטריגר.
function cbAddCredit(entry) {
  const isFirst = !cbCredits().some(c => c.userCode === entry.userCode);
  cbCredits().push(entry);
  if (isFirst) {
    const u = cbUserByCode(entry.userCode);
    if (u) cbReferralOnFirstCredit(u);
  }
  return entry;
}
function publicCbUser(u) {
  const ref = cbReferralInfo(u.code);
  return { code: u.code, name: u.name, phone: u.phone, createdAt: u.createdAt, referredBy: u.referredBy || null, bonusIls: ref.bonusIls, referralCount: ref.referralCount, referralPaidCount: ref.referralPaidCount };
}
// מפרק CSV פשוט (תומך במירכאות ובפסיקים בתוך שדות)
function cbParseCsv(text) {
  const rows = [];
  let row = [], field = '', inQ = false;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(x => String(x).trim() !== ''));
}
function cbMoney(cell) {
  const n = parseFloat(String(cell == null ? '' : cell).replace(/,/g, '').replace(/[^0-9.\-]/g, ''));
  return isNaN(n) ? NaN : n;
}
// מיפוי עמודות גמיש לפי כותרות נפוצות; אם אין כותרות מזוהות — סדר קבוע: קוד, סכום קנייה, עמלה
function cbMapColumns(header) {
  const norm = header.map(h => String(h || '').toLowerCase().replace(/[\s_\-"']/g, ''));
  const find = (preds) => { for (let i = 0; i < norm.length; i++) { if (preds.some(p => p(norm[i]))) return i; } return -1; };
  const code = find([h => h === 'af', h => h.includes('affsub'), h => h.includes('subid'), h => h.includes('sub'), h => h.includes('custom'), h => h.includes('trackingstring'), h => h.includes('code'), h => h.includes('קוד')]);
  const commission = find([h => h.includes('commission'), h => h.includes('payout'), h => h.includes('עמלה')]);
  const amount = find([h => h.includes('orderamount'), h => h.includes('purchaseamount'), h => h.includes('amount'), h => h.includes('total'), h => h.includes('סכום')]);
  return { code, amount, commission };
}
function cbImportCsv(text, percent) {
  const rows = cbParseCsv(text);
  const pct = Math.min(100, Math.max(0, Number(percent) || 0));
  let map = { code: 0, amount: 1, commission: 2 }, start = 0;
  if (rows.length) {
    const m = cbMapColumns(rows[0]);
    if (m.code >= 0 && m.commission >= 0) { map = m; start = 1; }
  }
  let credited = 0, skipped = 0, totalCommission = 0, totalCredit = 0;
  const details = [];
  for (let i = start; i < rows.length; i++) {
    const r = rows[i];
    const code = cbNormCode(r[map.code]);
    const commission = cbMoney(r[map.commission]);
    const amount = map.amount >= 0 ? cbMoney(r[map.amount]) : NaN;
    const u = code ? cbUserByCode(code) : null;
    if (!u || isNaN(commission) || commission <= 0) { skipped++; continue; }
    const creditAmount = cbRound(commission * pct / 100);
    cbAddCredit({ id: uid(), userCode: u.code, orderAmount: isNaN(amount) ? 0 : amount, commission, creditAmount, status: 'pending', source: 'csv', createdAt: now() });
    credited++; totalCommission += commission; totalCredit += creditAmount;
    details.push({ code: u.code, commission, creditAmount });
  }
  if (credited) cashbackStore.save();
  return { credited, skipped, totalCommission: cbRound(totalCommission), totalCredit: cbRound(totalCredit), details };
}
// ---------- סוכן AliExpress Affiliate API (חדש ב־1.9.3) ----------
// לקוח TOP סטנדרטי מול https://api-sg.aliexpress.com/sync עם חתימת
// HMAC-SHA256. המפתח והסוד מגיעים רק ממשתני הסביבה AE_APP_KEY /
// AE_APP_SECRET (דוד הדביק אותם בעצמו ב־Render) — הסוד אף פעם לא נרשם
// ללוג, לא נשמר בדיסק ולא מוחזר בשום תשובה.
// מטבע: כמו ייבוא ה־CSV הקיים — סכומי AliExpress (דולר) נשמרים כמו שהם,
// בלי המרה, כדי שזיכויי API וזיכויי CSV יחיו באותה יתרה.
const AE_APP_KEY = process.env.AE_APP_KEY || '';
const AE_APP_SECRET = process.env.AE_APP_SECRET || '';
const AE_API_URL = process.env.AE_API_URL || 'https://api-sg.aliexpress.com/sync';
let aeTransport = null; // לבדיקות בלבד: (url, bodyString) => Promise<string>
function aeConfigured() { return !!(AE_APP_KEY && AE_APP_SECRET); }
function cbAeOrders() { if (!Array.isArray(cashbackStore.data.aeOrders)) cashbackStore.data.aeOrders = []; return cashbackStore.data.aeOrders; }
function cbAeUnmatched() { if (!Array.isArray(cashbackStore.data.aeUnmatched)) cashbackStore.data.aeUnmatched = []; return cashbackStore.data.aeUnmatched; }
function cbAeSyncState() {
  const st = cashbackStore.data.aeSync;
  if (!st || typeof st !== 'object') cashbackStore.data.aeSync = { lastSync: 0, lastResult: null };
  return cashbackStore.data.aeSync;
}
function aeSign(params) {
  let base = '';
  for (const k of Object.keys(params).sort()) base += k + params[k];
  return crypto.createHmac('sha256', AE_APP_SECRET).update(base).digest('hex').toUpperCase();
}
function aePostForm(urlStr, bodyStr) {
  if (aeTransport) return aeTransport(urlStr, bodyStr);
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request({
      method: 'POST', hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8', 'Content-Length': Buffer.byteLength(bodyStr) },
      timeout: 20000
    }, (resp) => {
      const chunks = [];
      resp.on('data', c => chunks.push(c));
      resp.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    req.on('timeout', () => req.destroy(new Error('ae_timeout')));
    req.on('error', reject);
    req.write(bodyStr);
    req.end();
  });
}
async function aeCall(method, biz) {
  if (!aeConfigured()) { const e = new Error('ae_not_configured'); e.code = 'ae_not_configured'; throw e; }
  // 1.9.5: AliExpress TOP מצפה ל־'hmac-sha256' כשיטת חתימה ל־HMAC-SHA256
  // (הערך 'sha256' נדחה על ידי השרת האמיתי).
  const params = { method, app_key: AE_APP_KEY, timestamp: String(Date.now()), format: 'json', v: '2.0', sign_method: 'hmac-sha256' };
  for (const [k, v] of Object.entries(biz || {})) {
    if (v !== undefined && v !== null && v !== '') params[k] = String(v);
  }
  params.sign = aeSign(params);
  const text = await aePostForm(AE_API_URL, new URLSearchParams(params).toString());
  let json;
  try { json = JSON.parse(text); } catch (e) { const err = new Error('ae_bad_response'); err.code = 'ae_bad_response'; throw err; }
  if (json && json.error_response) {
    const er = json.error_response;
    // 1.9.5: שומרים את פירוט השגיאה המלא של AliExpress (code | msg | sub_msg)
    // בהודעת השגיאה, כדי שיגיע לדף התוצאה ול־api-status ודוד יוכל לצלם את
    // הסיבה המדויקת. הפירוט מורכב אך ורק משדות ה־error_response של
    // AliExpress — הוא לעולם לא כולל את הסוד, את מחרוזת בסיס החתימה או את
    // החתימה עצמה, כי אף אחד מאלה אינו חלק מהתשובה של AliExpress.
    const detail = [er.code, er.msg, er.sub_msg].filter(Boolean).join(' | ');
    const err = new Error('ae_api_error: ' + String(detail || 'unknown').slice(0, 280));
    err.code = 'ae_api_error';
    err.aeErrorResponse = er; // נשמר גולמי ב־ae-raw/last-error.json בנתיב התפיסה של הסנכרון
    throw err;
  }
  return json;
}
function aeFmtTime(d) {
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}
function aeExtractOrderArray(resp) {
  const top = resp && resp.aliexpress_affiliate_order_list_response;
  const rr = top && top.resp_result;
  const r = rr && rr.result;
  if (!r) return [];
  let o = r.orders || r.order_list || r.order || [];
  if (o && !Array.isArray(o)) o = o.order || o.orders || [];
  return Array.isArray(o) ? o : [];
}
// 1.9.6: ה־API של AliExpress מחייב פרמטר status בכל קריאת order.list
// (בלעדיו חוזרת שגיאת MissingParameter, כפי שנראה בסנכרון החי הראשון).
// שואלים בנפרד על כל אחד משלושת הסטטוסים, באותו חלון זמן ועם אותו
// דפדוף, ממזגים ומסירים כפילויות לפי מזהה הזמנה לפני לוגיקת הזיכוי.
const AE_ORDER_STATUSES = ['Payment Completed', 'Buyer confirmed receipt', 'Completed settlement'];
function aeStatusSlug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''); }
async function aeFetchOrders(daysBack) {
  const end = new Date();
  const start = new Date(Date.now() - daysBack * 24 * 3600 * 1000);
  const pageSize = 50;
  const byId = new Map();
  const stateRank = { invalid: 0, pending: 1, completed: 2 };
  let noIdSeq = 0;
  for (const status of AE_ORDER_STATUSES) {
    const rawForStatus = [];
    for (let page = 1; page <= 20; page++) {
      const resp = await aeCall('aliexpress.affiliate.order.list', {
        start_time: aeFmtTime(start), end_time: aeFmtTime(end), page_no: page, page_size: pageSize, status
      });
      const orders = aeExtractOrderArray(resp);
      for (const o of orders) rawForStatus.push(o);
      if (orders.length < pageSize) break;
    }
    // שמירת התשובה הגולמית של שאילתת הסטטוס הזו בנפרד (שם הקובץ כולל
    // את הסטטוס) — לבדיקה ידנית של שמות השדות, כמו בשמירה שהיתה עד
    // 1.9.5 על כל ההזמנות יחד.
    try {
      const dir = path.join(DATA_DIR, 'cashback', 'ae-raw');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'orders-' + aeStatusSlug(status) + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json'), JSON.stringify(rawForStatus, null, 1));
    } catch (e) { /* דיבוג בלבד — לא מפיל סנכרון */ }
    for (const o of rawForStatus) {
      const id = String((o && (o.order_id || o.orderId || o.order_number || o.id)) || '');
      const tagged = Object.assign({}, o, { __queryStatus: status });
      const key = id || ('__noid_' + (++noIdSeq));
      const existing = byId.get(key);
      if (!existing) { byId.set(key, tagged); continue; }
      // אותה הזמנה יכולה להופיע תחת יותר מסטטוס אחד — מעדיפים את העותק
      // שמצבו מתקדם יותר (הושלמה > ממתינה > לא תקינה), כדי שהזיכוי ייווצר
      // פעם אחת בלבד ובמצב הסופי הנכון.
      const curState = aeOrderState(existing, existing.__queryStatus);
      const newState = aeOrderState(tagged, status);
      if (stateRank[newState] > stateRank[curState]) byId.set(key, tagged);
    }
  }
  return Array.from(byId.values());
}
function aeNum(v) {
  const n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.\-]/g, ''));
  return isNaN(n) ? 0 : n;
}
// שם שדה תת־המעקב המדויק בתשובות order.list לא אומת מול מפתח אמיתי, לכן
// מחפשים את קוד המשתמש בכמה שדות מועמדים, ובסוף סורקים כל ערך מחרוזתי
// בהזמנה אחרי תבנית CB-xxxx של משתמש רשום. ה־JSON הגולמי נשמר לדיבוג.
const AE_SUB_FIELDS = ['sub_id', 'subId', 'sub', 'aff_sub', 'affSub', 'sub_tracking', 'subTracking', 'custom_parameters', 'customParameters', 'tracking_id', 'trackingId', 'outer_id', 'outerId'];
function aeRawSub(order) {
  if (!order || typeof order !== 'object') return '';
  for (const f of AE_SUB_FIELDS) {
    const v = order[f];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number') return String(v);
  }
  return '';
}
function aeFindSubCode(order) {
  if (!order || typeof order !== 'object') return '';
  for (const f of AE_SUB_FIELDS) {
    const v = order[f];
    if (typeof v !== 'string' || !v.trim()) continue;
    const direct = cbUserByCode(v);
    if (direct) return direct.code;
    const m = v.match(/CB-\d{3,}/i);
    if (m) { const u = cbUserByCode(m[0]); if (u) return u.code; }
  }
  for (const v of Object.values(order)) {
    if (typeof v !== 'string') continue;
    const m = v.match(/CB-\d{3,}/i);
    if (m) { const u = cbUserByCode(m[0]); if (u) return u.code; }
  }
  return '';
}
function aeOrderState(order, queryStatus) {
  const s = String((order && (order.order_status || order.status)) || '').toLowerCase();
  if (s) {
    // שדה הסטטוס של ההזמנה עצמה קודם — הלוגיקה הקיימת, עם חריג אחד
    // (1.9.6): 'Payment Completed' הוא ממתין, לא זמין, אף שהמילה
    // "completed" מופיעה בו (הביטוי הגנרי למטה היה תופס אותו בטעות).
    if (/invalid|refund|cancel|fail|closed|void/.test(s)) return 'invalid';
    if (s.trim() === 'payment completed') return 'pending';
    if (/confirm|complet|finish|deliver|receipt|success/.test(s)) return 'completed';
    return 'pending';
  }
  // אין שדה סטטוס בהזמנה — נופלים על סטטוס השאילתה שהביאה אותה (1.9.6):
  // 'Completed settlement' = זמין; 'Payment Completed' ו־'Buyer confirmed
  // receipt' = ממתין (אלא אם שדות ההזמנה עצמה אומרים שהושלמה — ואז יש
  // שדה סטטוס והענף שלמעלה כבר טיפל בו).
  if (String(queryStatus || '').toLowerCase() === 'completed settlement') return 'completed';
  return 'pending';
}
function aeParseOrder(o) {
  return {
    orderId: String(o.order_id || o.orderId || o.order_number || o.id || ''),
    paidAmount: aeNum(o.paid_amount != null ? o.paid_amount : (o.order_amount != null ? o.order_amount : o.total_amount)),
    commission: aeNum(o.paid_commission != null ? o.paid_commission : (o.commission != null ? o.commission : o.estimated_commission)),
    statusRaw: String(o.order_status || o.status || ''),
    state: aeOrderState(o, o.__queryStatus),
    sub: aeRawSub(o)
  };
}
let aeSyncRunning = false;
async function aeSyncOrders() {
  const summary = { configured: aeConfigured(), fetched: 0, credited: 0, updated: 0, removed: 0, unmatched: 0, creditedAmount: 0, updatedAmount: 0, error: null, at: now() };
  if (!aeConfigured()) { summary.error = 'not_configured'; return summary; }
  if (aeSyncRunning) { summary.error = 'already_running'; return summary; }
  aeSyncRunning = true;
  try {
    const rawOrders = await aeFetchOrders(30);
    summary.fetched = rawOrders.length;
    // ה־JSON הגולמי נשמר בתוך aeFetchOrders, קובץ נפרד לכל שאילתת
    // סטטוס (orders-<status>-*.json בתיקיית cashback/ae-raw) — 1.9.6.
    const pct = cbSettings().cashbackPercent;
    const records = cbAeOrders();
    const unmatched = cbAeUnmatched();
    for (const raw of rawOrders) {
      const o = aeParseOrder(raw);
      if (!o.orderId) continue;
      let rec = records.find(r => r.orderId === o.orderId);
      if (o.state === 'invalid') {
        if (rec && rec.creditId) {
          const cr = cbCredits().find(c => c.id === rec.creditId);
          if (cr && cr.status !== 'cancelled') { cr.status = 'cancelled'; summary.removed++; }
          rec.state = 'invalid'; rec.statusRaw = o.statusRaw; rec.updatedAt = now();
        }
        continue;
      }
      const code = aeFindSubCode(raw);
      if (!code) {
        const entry = { orderId: o.orderId, paidAmount: o.paidAmount, commission: o.commission, status: o.statusRaw, sub: o.sub, at: now() };
        const ex = unmatched.find(u => u.orderId === o.orderId);
        if (ex) Object.assign(ex, entry); else unmatched.push(entry);
        summary.unmatched++;
        continue;
      }
      if (!rec) {
        const cr = { id: uid(), userCode: code, orderAmount: o.paidAmount, commission: o.commission, creditAmount: cbRound(o.commission * pct / 100), status: o.state === 'completed' ? 'available' : 'pending', source: 'api', orderId: o.orderId, createdAt: now() };
        cbAddCredit(cr);
        records.push({ orderId: o.orderId, userCode: code, creditId: cr.id, commission: o.commission, state: o.state, statusRaw: o.statusRaw, updatedAt: now() });
        summary.credited++;
        summary.creditedAmount += cr.creditAmount;
      } else {
        rec.statusRaw = o.statusRaw; rec.updatedAt = now();
        if (o.state === 'completed' && rec.state !== 'completed') {
          const cr = cbCredits().find(c => c.id === rec.creditId);
          if (cr && cr.status === 'pending') { cr.status = 'available'; summary.updated++; summary.updatedAmount += cr.creditAmount; }
        }
        rec.state = o.state;
      }
    }
    if (unmatched.length > 20) unmatched.splice(0, unmatched.length - 20);
    const st = cbAeSyncState();
    st.lastSync = now();
    st.lastResult = { fetched: summary.fetched, credited: summary.credited, updated: summary.updated, removed: summary.removed, unmatched: summary.unmatched, error: null };
    cashbackStore.save();
    // התראת טלגרם פרטית לדוד על זיכויים שנוצרו/עודכנו (1.9.4) — fire-and-forget,
    // כשל בהתראה אף פעם לא מפיל את הסנכרון.
    if (summary.credited > 0 || summary.updated > 0 || summary.removed > 0) {
      let totalPending = 0;
      for (const u of cbUsers()) totalPending += cbBalances(u.code).pending;
      const lines = ['🔔 <b>סנכרון קאשבק הושלם</b>'];
      if (summary.credited) lines.push('זיכויים חדשים: ' + summary.credited + ' (סה"כ $' + cbRound(summary.creditedAmount) + ')');
      if (summary.updated) lines.push('זיכויים שעברו לזמין: ' + summary.updated + ' ($' + cbRound(summary.updatedAmount) + ')');
      if (summary.removed) lines.push('זיכויים שהוסרו (הזמנה בוטלה/הוחזרה): ' + summary.removed);
      lines.push('סך ממתין כעת: $' + cbRound(totalPending));
      tgNotifyOwnerAsync(lines.join('\n'));
    }
    return summary;
  } catch (e) {
    // 1.9.5: שומרים את הודעת השגיאה המלאה (שכוללת את פירוט AliExpress
    // מ־aeCall), לא רק את הקוד הגנרי 'ae_api_error' שבלע את הסיבה.
    // מוגבל ל־300 תווים. ההודעה לא יכולה להכיל את הסוד (ראה aeCall).
    summary.error = String(e.message || e.code || 'ae_error').slice(0, 300);
    // שמירת ה־error_response הגולמי של הקריאה הראשונה שנכשלה בסנכרון הזה
    // (aeFetchOrders נעצר בקריאה הכושלת הראשונה), לבדיקה מאוחרת.
    // הקובץ נדרס בכל סנכרון כושל.
    if (e.aeErrorResponse) {
      try {
        const dir = path.join(DATA_DIR, 'cashback', 'ae-raw');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'last-error.json'), JSON.stringify(e.aeErrorResponse, null, 1));
      } catch (_) { /* דיבוג בלבד — לא מפיל סנכרון */ }
    }
    const st = cbAeSyncState();
    st.lastSync = now();
    st.lastResult = { fetched: summary.fetched, credited: summary.credited, updated: summary.updated, removed: summary.removed, unmatched: summary.unmatched, error: summary.error };
    try { cashbackStore.save(); } catch (_) {}
    return summary;
  } finally {
    aeSyncRunning = false;
  }
}

// ---------- סנכרון אוטומטי של הזמנות AE על טיימר (חדש ב־1.9.7) ----------
// כשה־API מוגדר, השרת מריץ את aeSyncOrders() בעצמו: ריצה ראשונה כ־2
// דקות אחרי עליית השרת, ואחר כך כל AE_SYNC_INTERVAL_HOURS שעות (משתנה
// סביבה; ברירת מחדל 6; 0 / שלילי / לא־מספרי = כבוי — הסנכרון הידני
// ממשיך לעבוד). הטיימר קורא לאותה aeSyncOrders() בדיוק כמו הכפתור
// הידני — כולל התראת הטלגרם לבעלים כשיש זיכויים חדשים (ההתראה חיה
// בתוך aeSyncOrders, אז אין כפילות לוגיקה). שמירת החפיפה: דגל
// aeSyncRunning של aeSyncOrders עצמו — טיק שמגיע בזמן סנכרון רץ
// (ידני או אוטומטי) מדולג, אף פעם לא רצים שניים במקביל.
// ⚠️ במסלול החינמי של Render השרת נרדם כשאין תנועה, והטיימר רץ רק
// כשהשרת ער (כל ביקור מעיר אותו); במסלול בתשלום הוא רץ מסביב לשעון.
const AE_FIRST_SYNC_DELAY_MS = 2 * 60 * 1000;
const aeAutoSync = { started: false, timer: null, lastAutoRun: 0, nextRunAt: 0 };
function aeSyncIntervalHours() {
  const raw = process.env.AE_SYNC_INTERVAL_HOURS;
  if (raw === undefined || String(raw).trim() === '') return 6;
  const n = Number(raw);
  if (!isFinite(n) || n <= 0) return 0;
  return n;
}
function aeAutoSyncEnabled() { return aeSyncIntervalHours() > 0 && aeConfigured(); }
function aeAutoSyncState() {
  return {
    enabled: aeAutoSyncEnabled(),
    intervalHours: aeSyncIntervalHours(),
    lastAutoRun: aeAutoSync.lastAutoRun || 0,
    nextRunApprox: aeAutoSync.nextRunAt || 0
  };
}
function aeScheduleNext(delayMs) {
  if (aeAutoSync.timer) { clearTimeout(aeAutoSync.timer); aeAutoSync.timer = null; }
  if (!aeAutoSync.started || !aeAutoSyncEnabled()) { aeAutoSync.nextRunAt = 0; return; }
  aeAutoSync.nextRunAt = now() + delayMs;
  aeAutoSync.timer = setTimeout(() => { aeAutoSync.timer = null; aeAutoSyncTick().catch(() => {}); }, delayMs);
  if (aeAutoSync.timer.unref) aeAutoSync.timer.unref();
}
async function aeAutoSyncTick() {
  if (!aeAutoSyncEnabled()) return { skipped: 'disabled' };
  if (aeSyncRunning) return { skipped: 'already_running' };
  aeAutoSync.lastAutoRun = now();
  try {
    return await aeSyncOrders();
  } finally {
    aeScheduleNext(aeSyncIntervalHours() * 60 * 60 * 1000);
  }
}
function aeStartAutoSync() {
  if (aeAutoSync.started) return aeAutoSyncState();
  aeAutoSync.started = true;
  aeScheduleNext(AE_FIRST_SYNC_DELAY_MS);
  return aeAutoSyncState();
}
function aeStopAutoSync() {
  aeAutoSync.started = false;
  if (aeAutoSync.timer) { clearTimeout(aeAutoSync.timer); aeAutoSync.timer = null; }
  aeAutoSync.nextRunAt = 0;
  return aeAutoSyncState();
}

async function aeGenerateLink(url) {
  const resp = await aeCall('aliexpress.affiliate.link.generate', { app_signature: 'AvrahamCashback', urls: url });
  const found = [];
  (function walk(x) {
    if (!x) return;
    if (typeof x === 'string') { if (/^https?:\/\/\S*aliexpress\S*$/i.test(x.trim())) found.push(x.trim()); return; }
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (typeof x === 'object') Object.values(x).forEach(walk);
  })(resp);
  return found[0] || '';
}
function cbAeStatusJson() {
  const st = cbAeSyncState();
  const configured = aeConfigured();
  const lastError = st.lastResult && st.lastResult.error ? st.lastResult.error : null;
  return {
    ok: configured && !lastError,
    configured,
    error: configured ? (lastError || undefined) : 'not_configured',
    lastSync: st.lastSync || 0,
    lastResult: st.lastResult || null,
    autoSync: aeAutoSyncState()
  };
}

// ---------- בוט טלגרם לקאשבק (חדש ב־1.9.4) ----------
// שני תפקידים: (א) פרסום מבצעי AliExpress בקבוצת הטלגרם של דוד — דוד שולח
// לבוט קישור מוצר בצ'אט פרטי (או מדף ההגדרות), השרת ממיר אותו לקישור
// שותפים עם מעקב ומפרסם הודעת מבצע בעברית בקבוצה. (ב) התראות פרטיות לדוד
// בלבד (אף פעם לא לקבוצה): סיכום אחרי סנכרון API שיצר/עדכן זיכויים, והתראה
// על בקשת משיכה חדשה. (ג) חדש ב־1.10.7: כל משתמש קאשבק יכול לחבר את
// חשבונו לבוט בקוד האישי ולקבל המרות קישורים אישיות וקישור קנייה אישי
// בצ'אט הפרטי — ראו tgLinks/tgHandleUpdate למטה. (ד) חדש ב־1.11.0:
// מעקב הזמנות לקבוצה — /invite נותן למחובר קישור הזמנה אישי לקבוצה,
// ועדכוני chat_member מזכים אותו על כל מצטרף דרך הקישור — ראו את
// בלוק tgGroupJoins למטה. (ה) חדש ב־1.11.4: מנויי מבצעים — כל מי
// שפותח שיחה עם הבוט נרשם כמנוי, ויעד המבצעים (מנויים בפרטי /
// הקבוצה / שניהם) ניתן לשינוי בדף ההגדרות; ברירת המחדל נשארה
// הקבוצה, כי הבעלים הבהיר שהקניות צריכות לבוא ממבצעי הקבוצה —
// וגם התראת הצטרפות פרטית לבעלים על כל מצטרף חדש לקבוצה. ראו את
// בלוקי tgSubscribe, tgPublishDeal ו־tgJoinEvent למטה.
// הטוקן מגיע רק ממשתנה הסביבה TELEGRAM_BOT_TOKEN — אף פעם לא בקוד, לא
// בדיסק ולא בשום תשובה. מזהי קבוצה/בעלים: TELEGRAM_GROUP_ID /
// TELEGRAM_OWNER_ID במשתני סביבה; אם ריקים — משתמשים במזהים שנלכדו מה־
// webhook (קבוצה: הודעה בקבוצה או הוספת הבוט; בעלים: /start בצ'אט פרטי)
// ונשמרו ב־cashback/telegram.json.
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_GROUP_ID = String(process.env.TELEGRAM_GROUP_ID || '').trim();
const TELEGRAM_OWNER_ID = String(process.env.TELEGRAM_OWNER_ID || '').trim();
const TELEGRAM_API_BASE = process.env.TELEGRAM_API_BASE || 'https://api.telegram.org';
let tgTransport = null; // לבדיקות בלבד: (method, payload) => Promise<result>
const TG_STATE_FILE = path.join(DATA_DIR, 'cashback', 'telegram.json');
let tgStateCache = null;
function tgState() {
  if (tgStateCache) return tgStateCache;
  tgStateCache = { groupId: '', ownerId: '', subscribers: {} };
  try {
    if (fs.existsSync(TG_STATE_FILE)) {
      const j = JSON.parse(fs.readFileSync(TG_STATE_FILE, 'utf8'));
      if (j && typeof j === 'object') {
        if (j.groupId != null) tgStateCache.groupId = String(j.groupId);
        if (j.ownerId != null) tgStateCache.ownerId = String(j.ownerId);
        // מנויי מבצעים בבוט (1.11.4): { chatId: { since } } — נטענים כמו שהם.
        if (j.subscribers && typeof j.subscribers === 'object' && !Array.isArray(j.subscribers)) tgStateCache.subscribers = j.subscribers;
      }
    }
  } catch (e) { /* קובץ פגום — מתחילים נקי */ }
  return tgStateCache;
}
function tgSaveState() {
  try {
    fs.mkdirSync(path.dirname(TG_STATE_FILE), { recursive: true });
    const tmp = TG_STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(tgState()));
    fs.renameSync(tmp, TG_STATE_FILE);
  } catch (e) { console.error('telegram state save failed:', e.message); }
}
function tgTokenSet() { return !!TELEGRAM_BOT_TOKEN; }
function tgGroupId() { return TELEGRAM_GROUP_ID || tgState().groupId || ''; }
function tgGroupIdSource() { return TELEGRAM_GROUP_ID ? 'env' : (tgState().groupId ? 'stored' : null); }
// שם המשתמש של הבוט (חדש ב־1.11.5): נקרא ממשתנה הסביבה
// TELEGRAM_BOT_USERNAME בכל קריאה (בלי @ מוביל). ריק = לא הוגדר.
function tgBotUsername() {
  return String(process.env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@+/, '');
}
// קישור עומק לבוט עם הקוד האישי כפרמטר start (1.11.5): מי שמגיע
// מדף תוצאת ההרשמה לוחץ "התחל" בבוט והחשבון שלו מתחבר לבד
// (הטיפול ב־/start עם פרמטר — ב־tgHandleUpdate). בלי שם משתמש
// מוגדר — מחזיר '' והדף נופל לקישור הבוט הרגיל.
function tgBotStartLink(code) {
  const u = tgBotUsername();
  if (!u || !code) return '';
  return 'https://t.me/' + u + '?start=' + encodeURIComponent(String(code));
}
// הקישור הציבורי של קבוצת המבצעים (1.11.5): רק כשהמזהה המוגדר הוא
// שם משתמש (@name). למזהה מספרי אין קישור t.me ציבורי — ואז ''.
function tgGroupPublicLink() {
  const name = String(tgGroupId() || '').trim().replace(/^@+/, '');
  if (!name || /^-?\d+$/.test(name)) return '';
  return 'https://t.me/' + name;
}
function tgOwnerId() { return TELEGRAM_OWNER_ID || tgState().ownerId || ''; }
function tgOwnerIdSource() { return TELEGRAM_OWNER_ID ? 'env' : (tgState().ownerId ? 'stored' : null); }
// ---------- מנויי מבצעים בבוט (חדש ב־1.11.4) ----------
// היכולת שהבעלים ביקש: אנשים מתחברים לבוט ויכולים לקבל את מבצעי
// AliExpress אוטומטית בצ'אט הפרטי עם הבוט. (הבהרת הבעלים: ברירת
// המחדל של היעד נשארת הקבוצה — הקניות צריכות לבוא ממבצעי הקבוצה,
// שם הקישורים נושאים רק את מזהה השותפים שלו; היעד למנויים זמין
// מדף ההגדרות כשבוחרים בו.) כל מי שפותח צ'אט
// פרטי עם הבוט ושולח הודעה כלשהי (ובראש ובראשונה /start) נרשם
// כמנוי: { chatId: { since } } בתוך אותו קובץ מצב של הטלגרם
// (cashback/telegram.json, תחת DATA_DIR). /stop מבטל את המנוי,
// /start מחדש אותו. כשהיעד כולל מנויים, כל מבצע נשלח לכל מנוי
// בנפרד — למחובר עם הקישור האישי שלו (af=הקוד שלו), ולאחרים עם
// קישור השותפים הרגיל של הבעלים. מנוי שחסם את הבוט (403 מבלגרם)
// מוסר מהרשימה אוטומטית בשליחה הראשונה שנכשלת בגללו.
function tgSubscribersMap() {
  const st = tgState();
  if (!st.subscribers || typeof st.subscribers !== 'object' || Array.isArray(st.subscribers)) st.subscribers = {};
  return st.subscribers;
}
// רושם צ'אט כמנוי (אם עוד לא רשום) ושומר. מחזיר true אם נוסף עכשיו.
function tgSubscribe(chatId) {
  if (chatId == null || chatId === '') return false;
  const subs = tgSubscribersMap();
  const key = String(chatId);
  if (Object.prototype.hasOwnProperty.call(subs, key)) return false;
  subs[key] = { since: Date.now() };
  tgSaveState();
  return true;
}
// מסיר מנוי ושומר. מחזיר true אם היה מנוי.
function tgUnsubscribe(chatId) {
  if (chatId == null || chatId === '') return false;
  const subs = tgSubscribersMap();
  const key = String(chatId);
  if (!Object.prototype.hasOwnProperty.call(subs, key)) return false;
  delete subs[key];
  tgSaveState();
  return true;
}
function tgIsSubscriber(chatId) {
  if (chatId == null || chatId === '') return false;
  return Object.prototype.hasOwnProperty.call(tgSubscribersMap(), String(chatId));
}
function tgSubscriberIds() { return Object.keys(tgSubscribersMap()); }
function tgSubscriberCount() { return tgSubscriberIds().length; }
// ---------- חיבור חשבון קאשבק לבוט (חדש ב־1.10.7) ----------
// מיפוי מזהה־טלגרם → קוד משתמש קאשבק, נשמר ב־cashbackStore.data תחת
// telegramLinks. החיבור נעשה כשהמשתמש שולח לבוט בצ'אט פרטי את הקוד
// האישי שלו מהאפליקציה. הבוט משתמש בחיבור רק להמרת קישורים עם
// תת־המעקב האישי של המשתמש ולקישור הקנייה שלו — הוא לא חושף אף פעם
// יתרות, שמות, טלפונים או כל נתון חשבון אחר.
function tgLinks() {
  const d = cashbackStore.data;
  if (!d.telegramLinks || typeof d.telegramLinks !== 'object' || Array.isArray(d.telegramLinks)) d.telegramLinks = {};
  return d.telegramLinks;
}
// הקוד המחובר למזהה טלגרם, או '' אם אין חיבור (או שהמשתמש נמחק מאז).
function tgLinkedCode(telegramUserId) {
  if (telegramUserId == null || telegramUserId === '') return '';
  const code = tgLinks()[String(telegramUserId)];
  if (!code) return '';
  return cbUserByCode(code) ? String(code) : '';
}
// מחבר מזהה טלגרם לקוד משתמש קיים. מחזיר את המשתמש, או null כשהקוד
// לא קיים (ואז לא נשמר כלום). חיבור חדש מחליף חיבור קודם.
function tgLinkUser(telegramUserId, code) {
  const u = cbUserByCode(code);
  if (!u) return null;
  tgLinks()[String(telegramUserId)] = u.code;
  try { cashbackStore.save(); } catch (e) { /* החיבור נשמר בזיכרון בכל מקרה */ }
  return u;
}
// מבטל חיבור. מחזיר true אם היה חיבור.
function tgUnlinkUser(telegramUserId) {
  const links = tgLinks();
  const key = String(telegramUserId);
  if (!Object.prototype.hasOwnProperty.call(links, key)) return false;
  delete links[key];
  try { cashbackStore.save(); } catch (e) { /* כנ"ל */ }
  return true;
}
// קישור קנייה אישי: כניסה ל־AliExpress דרך אותו נתיב המרה של מבצע
// (tgTrackedDealLink) עם תת־המעקב של המשתמש — קניות מהביקור שמתחיל
// בו ייזקפו לו. אם הנתיב החזיר קישור בלי הקוד (למשל אין שום הגדרת
// שותפים בשרת) — מצרפים את הקוד ידנית, כדי שהקישור תמיד יהיה אישי.
async function tgPersonalShopLink(code) {
  let link = await tgTrackedDealLink('https://www.aliexpress.com', code);
  if (link && String(link).indexOf(String(code)) < 0) link = tgAppendSub(link, code);
  return link;
}
// ---------- הזמנות אישיות לקבוצה ומעקב הצטרפויות (חדש ב־1.11.0) ----------
// תוכנית "חבר מביא חבר" בתוך קבוצת הטלגרם עצמה: משתמש מחובר כותב
// לבוט /invite ומקבל קישור הזמנה אישי לקבוצה (createChatInviteLink
// עם name = הקוד שלו). כשמישהו מצטרף לקבוצה דרך הקישור, טלגרם שולח
// עדכון chat_member שכולל את ה־invite_link שדרכו הצטרף — ואנחנו
// רושמים את ההצטרפות על שם המזמין. כל מצטרף (לפי מזהה טלגרם) נספר
// פעם אחת בלבד לכל מזמין: יציאה וחזרה לא סופרות שוב.
// הנתונים נשמרים ב־cashbackStore.data.groupJoins:
//   links: { CB-code: { link, name, createdAt } } — קישור אישי פעיל אחד לכל משתמש
//   joins: [ { code, userId, firstName, at } ] — הצטרפויות שנזקפו
//   lastInviteError: { description, at } | null — כשל היצירה האחרון (1.11.2)
// כדי שטלגרם ישלח בכלל עדכוני chat_member, ה־webhook חייב להירשם עם
// allowed_updates שכולל 'chat_member' — ראו TG_ALLOWED_UPDATES:
// גם בטופס החיבור בדף ההגדרות וגם ברישום האוטומטי בעליית השרת.
const TG_ALLOWED_UPDATES = ['message', 'channel_post', 'my_chat_member', 'chat_member'];
function tgGroupJoins() {
  const d = cashbackStore.data;
  if (!d.groupJoins || typeof d.groupJoins !== 'object' || Array.isArray(d.groupJoins)) d.groupJoins = { links: {}, joins: [] };
  const g = d.groupJoins;
  if (!g.links || typeof g.links !== 'object' || Array.isArray(g.links)) g.links = {};
  if (!Array.isArray(g.joins)) g.joins = [];
  return g;
}
function tgGroupJoinCount(code) {
  return tgGroupJoins().joins.filter(j => j && j.code === code).length;
}
// איזה קוד עומד מאחורי invite_link מעדכון הצטרפות: קודם התאמה לפי
// כתובת הקישור המדויקת שנשמרה, אחר כך לפי שם הקישור (= הקוד) —
// ובשם מסתפקים רק אם בעדכון אין כתובת או שהיא זהה לשמורה, כדי
// שקישור זר עם שם מתחזה לא יזכה אף אחד.
function tgMatchInviteCode(inv, links) {
  if (!inv || typeof inv !== 'object' || !links || typeof links !== 'object') return '';
  const url = String(inv.invite_link || '').trim();
  const name = String(inv.name || '').trim();
  if (url) {
    for (const code of Object.keys(links)) {
      const rec = links[code];
      if (rec && rec.link && String(rec.link) === url) return code;
    }
  }
  if (name && links[name] && links[name].link) {
    if (!url || String(links[name].link) === url) return name;
  }
  return '';
}
// האם עדכון chat_member הוא הצטרפות חדשה של אדם לקבוצה (מעבר
// מלא־בפנים לבפנים)? אם כן — מחזיר { userId, firstName, code },
// כש־code הוא קוד המזמין אם ההצטרפות באה דרך קישור אישי מוכר, או
// '' אם הצטרף ישירות/דרך הקישור הכללי. מעבר שהוא יציאה, קידום
// למנהל, או בוט — לא אירוע הצטרפות. טהור (בלי I/O). משמש גם את
// הייחוס (tgJoinAttribution) וגם את התראת ההצטרפות לבעלים (1.11.4).
function tgJoinEvent(cm, links) {
  if (!cm || typeof cm !== 'object') return null;
  const chat = cm.chat || {};
  if (chat.type !== 'group' && chat.type !== 'supergroup') return null;
  const oldStatus = cm.old_chat_member && cm.old_chat_member.status;
  const newMember = cm.new_chat_member || {};
  const newStatus = newMember.status;
  const wasIn = oldStatus === 'member' || oldStatus === 'administrator' || oldStatus === 'creator' || oldStatus === 'restricted';
  const isIn = newStatus === 'member' || newStatus === 'administrator' || newStatus === 'creator';
  if (wasIn || !isIn) return null;
  const user = newMember.user || {};
  if (user.id == null || user.is_bot) return null;
  return { userId: String(user.id), firstName: String(user.first_name || ''), code: tgMatchInviteCode(cm.invite_link, links) };
}
// האם עדכון chat_member הוא הצטרפות חדשה לקבוצה דרך קישור אישי מוכר,
// ואם כן — מחזיר { code, userId, firstName }; אחרת null. מעבר שהוא
// יציאה, קידום למנהל, הצטרפות בלי קישור/עם קישור לא מוכר, או בוט —
// לא נספרים. טהור (בלי I/O) כדי שיהיה אפשר לבדוק אותו ישירות.
function tgJoinAttribution(cm, links) {
  const ev = tgJoinEvent(cm, links);
  if (!ev || !ev.code) return null;
  return { code: ev.code, userId: ev.userId, firstName: ev.firstName };
}
// טקסט התראת ההצטרפות לבעלים (1.11.4): שם המצטרף + דרך מי הצטרף —
// קוד המזמין (עם סך ההצטרפויות דרכו, אחרי הרישום) או הצטרפות
// ישירה/דרך הקישור הכללי כשאין ייחוס אישי.
function tgJoinNotifyText(ev) {
  const name = ev.firstName ? tgEsc(ev.firstName) : '(בלי שם)';
  let text = '👥 מצטרף חדש לקבוצת המבצעים!\nשם: ' + name;
  if (ev.code) {
    text += '\nהצטרף דרך קישור ההזמנה האישי של: ' + tgEsc(ev.code);
    text += '\nסך הכול הצטרפו דרך ' + tgEsc(ev.code) + ': ' + tgGroupJoinCount(ev.code);
  } else {
    text += '\nהצטרף ישירות או דרך הקישור הכללי של הקבוצה — לא דרך קישור אישי של מישהו.';
  }
  return text;
}
// רושם הצטרפות מהעדכון (עם מניעת כפילות לפי מזהה טלגרם לכל מזמין)
// ושומר. מחזיר את הרשומה שנוצרה, או null אם לא נזקף כלום.
function tgRecordGroupJoin(cm) {
  const g = tgGroupJoins();
  const attr = tgJoinAttribution(cm, g.links);
  if (!attr) return null;
  if (g.joins.some(j => j && j.code === attr.code && String(j.userId) === attr.userId)) return null;
  const rec = { code: attr.code, userId: attr.userId, firstName: attr.firstName, at: Date.now() };
  g.joins.push(rec);
  try { cashbackStore.save(); } catch (e) { /* הרישום נשמר בזיכרון בכל מקרה */ }
  return rec;
}
function tgHandleChatMember(cm) {
  if (!cm || !cm.chat) return;
  if (cm.chat.type === 'group' || cm.chat.type === 'supergroup') tgObserveGroup(cm.chat.id);
  tgRecordGroupJoin(cm);
  // התראת הצטרפות לבעלים (1.11.4): על כל הצטרפות חדשה של אדם
  // לקבוצה — הודעה פרטית לבעלים עם שם המצטרף ודרך מי הצטרף (קוד
  // המזמין, או הצטרפות ישירה/קישור כללי). נשלחת לאותו יעד פרטי של
  // שאר ההתראות לבעלים (tgNotifyOwner — המזהה מהסביבה או זה שנלכד
  // מה־/start הראשון שלו); אם הבעלים עוד לא פתח שיחה עם הבוט,
  // ההתראה פשוט לא תישלח עד שיעשה זאת. הרישום (מעל) רץ קודם, כדי
  // שסך ההצטרפויות דרך המזמין בטקסט יהיה עדכני.
  const ev = tgJoinEvent(cm, tgGroupJoins().links);
  if (ev) tgNotifyOwnerAsync(tgJoinNotifyText(ev));
}
// ---------- תיקון /invite (חדש ב־1.11.2): מזהה קבוצה מספרי + אבחון ----------
// בחי (1.11.1) יצירת הקישור נכשלה: TELEGRAM_GROUP_ID מוגדר כשם המשתמש
// "@smScanner", ו־createChatInviteLink כנראה דוחה שם משתמש כ־chat_id.
// לכן לפני היצירה פותרים את המזהה המספרי של הקבוצה דרך getChat (שכן
// מקבל @username), שומרים אותו במטמון בזיכרון, ויוצרים עם המספרי.
// אם המזהה המוגדר כבר מספרי — משתמשים בו כמו שהוא, בלי קריאה נוספת.
let tgGroupNumericIdCache = '';
async function tgResolveGroupNumericId() {
  if (tgGroupNumericIdCache) return tgGroupNumericIdCache;
  const gid = tgGroupId();
  if (!gid) { const e = new Error('tg_no_group'); e.code = 'tg_no_group'; throw e; }
  if (/^-?\d+$/.test(gid)) { tgGroupNumericIdCache = gid; return gid; }
  const chat = await tgCall('getChat', { chat_id: gid });
  if (chat && chat.id != null) { tgGroupNumericIdCache = String(chat.id); return tgGroupNumericIdCache; }
  const e = new Error('tg_no_group'); e.code = 'tg_no_group'; throw e;
}
// המזהה של הבוט עצמו (מה־getMe), למטמון — לבדיקת החברות שלו בקבוצה.
let tgBotIdCache = null;
async function tgBotId() {
  if (tgBotIdCache != null) return tgBotIdCache;
  const me = await tgCall('getMe', {});
  if (me && me.id != null) tgBotIdCache = me.id;
  return tgBotIdCache;
}
// תיאור השגיאה של טלגרם מתוך חריגת tgCall: קודם מהשדה שהוצמד ב־1.11.2,
// ואם אין (למשל transport מזויף בבדיקות) — פירוק מתוך הודעת השגיאה.
function tgErrorDescription(e) {
  if (!e) return '';
  if (e.tgDescription) return String(e.tgDescription);
  const m = String(e.message || '');
  const i = m.indexOf('tg_api_error: ');
  return (i >= 0 ? m.slice(i + 'tg_api_error: '.length) : m).slice(0, 300);
}
// האם תיאור השגיאה מצביע על הרשאת מנהל חסרה (ולא על תקלה זמנית)?
function tgInviteErrorIsPermission(desc) {
  return /not enough rights|insufficient rights|rights|permission/i.test(String(desc || ''));
}
// רושם את כשל יצירת הקישור האחרון ב־groupJoins.lastInviteError
// (תיאור + חותמת זמן) כדי שייראה ב־telegram-status, ושומר.
function tgRecordInviteError(e) {
  const g = tgGroupJoins();
  g.lastInviteError = { description: tgErrorDescription(e), at: Date.now() };
  try { cashbackStore.save(); } catch (err) { /* הרישום נשמר בזיכרון בכל מקרה */ }
}
// האם לבוט יש הרשאת הזמנת משתמשים בקבוצה (getChatMember על עצמו):
// true/false כשאפשר לדעת, null כשלא (אין טוקן/קבוצה, או קריאה נכשלה).
async function tgBotCanInvite() {
  try {
    if (!tgTokenSet() || !tgGroupId()) return null;
    const botId = await tgBotId();
    if (botId == null) return null;
    let chatId;
    try { chatId = await tgResolveGroupNumericId(); } catch (e) { chatId = tgGroupId(); }
    const member = await tgCall('getChatMember', { chat_id: chatId, user_id: botId });
    if (!member || !member.status) return null;
    if (member.status === 'creator') return true;
    if (member.status === 'administrator') return member.can_invite_users === true;
    return false;
  } catch (e) { return null; }
}
// קישור ההזמנה האישי של משתמש: אם כבר נוצר לו אחד — מחזירים את
// השמור (קישור פעיל אחד לכל משתמש); אחרת יוצרים דרך ה־API עם
// name = הקוד שלו, שומרים ומחזירים. דורש שהבוט יהיה מנהל בקבוצה
// עם הרשאת הזמנה (ברירת מחדל למנהלים). היצירה נעשית עם המזהה
// המספרי של הקבוצה (1.11.2); כל כשל נרשם ב־groupJoins.lastInviteError
// ומוצלח מנקה רישום קודם.
async function tgPersonalInviteLink(code) {
  const g = tgGroupJoins();
  const existing = g.links[code];
  if (existing && existing.link) return existing;
  if (!tgGroupId()) { const e = new Error('tg_no_group'); e.code = 'tg_no_group'; throw e; }
  try {
    const numericId = await tgResolveGroupNumericId();
    const res = await tgCall('createChatInviteLink', { chat_id: numericId, name: String(code) });
    const link = res && String(res.invite_link || '');
    if (!link) { const e = new Error('tg_no_invite_link'); e.code = 'tg_no_invite_link'; throw e; }
    g.links[code] = { link, name: String(code), createdAt: Date.now() };
    g.lastInviteError = null;
    try { cashbackStore.save(); } catch (e) { /* כנ"ל */ }
    return g.links[code];
  } catch (e) {
    tgRecordInviteError(e);
    throw e;
  }
}
// סיכום הצטרפויות ל־/cashback/telegram-status (ניהול בלבד): סך הכול
// ופירוט לפי מזמין — בלי מזהי טלגרם של המצטרפים. כולל (1.11.2) את
// כשל יצירת הקישור האחרון, אם היה.
function tgGroupJoinsStatusJson() {
  const g = tgGroupJoins();
  const byInviter = {};
  for (const j of g.joins) { if (j && j.code) byInviter[j.code] = (byInviter[j.code] || 0) + 1; }
  return { totalGroupJoins: g.joins.length, groupJoinsByInviter: byInviter, personalInviteLinks: Object.keys(g.links).length, lastInviteError: g.lastInviteError || null };
}
// כמו הסיכום הרגיל + botCanInvite: האם לבוט יש הרשאת הזמנה בקבוצה
// (בדיקה חיה מול טלגרם, 1.11.2) — לשימוש נתיב ה־telegram-status.
async function tgGroupJoinsStatusJsonAsync() {
  const base = tgGroupJoinsStatusJson();
  base.botCanInvite = await tgBotCanInvite();
  return base;
}
// רישום ה־webhook מחדש בעליית השרת (1.11.0): נדרש פעם אחת כדי
// שטלגרם יתחיל לשלוח עדכוני chat_member (allowed_updates חדש) —
// בלי שדוד יצטרך להריץ שוב את טופס החיבור. רץ רק כשידועה כתובת
// השרת (RENDER_EXTERNAL_URL, ש־Render קובע לבד); כל כשל רק נרשם
// ללוג ולא מפריע לעלייה.
async function tgEnsureWebhook() {
  if (!tgTokenSet()) return false;
  const base = String(process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
  if (!/^https:\/\//i.test(base)) return false;
  try {
    await tgCall('setWebhook', { url: base + '/telegram/webhook', drop_pending_updates: false, allowed_updates: TG_ALLOWED_UPDATES });
    console.log('telegram webhook re-registered with chat_member updates');
    return true;
  } catch (e) {
    console.error('telegram webhook re-register failed:', e.message);
    return false;
  }
}
function tgEsc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
async function tgCall(method, payload) {
  if (!tgTokenSet()) { const e = new Error('tg_not_configured'); e.code = 'tg_not_configured'; throw e; }
  if (tgTransport) return tgTransport(method, payload || {});
  const resp = await fetch(TELEGRAM_API_BASE + '/bot' + TELEGRAM_BOT_TOKEN + '/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {})
  });
  let json = null;
  try { json = await resp.json(); } catch (e) { /* גוף לא JSON */ }
  if (!json || !json.ok) {
    const desc = String((json && json.description) || ('HTTP ' + resp.status));
    const err = new Error('tg_api_error: ' + desc.slice(0, 160));
    err.code = 'tg_api_error';
    err.tgDescription = desc; // תיאור השגיאה המלא של טלגרם (1.11.2) — לאבחון בלי לחשוף למשתמש
    throw err;
  }
  return json.result;
}
function tgSend(chatId, text, extra) {
  return tgCall('sendMessage', Object.assign({ chat_id: chatId, text, parse_mode: 'HTML' }, extra || {}));
}
function tgSendPhoto(chatId, photo, caption, extra) {
  return tgCall('sendPhoto', Object.assign({ chat_id: chatId, photo, caption, parse_mode: 'HTML' }, extra || {}));
}
// ---------- שליחת תמונה כהעלאת קובץ + אבחון פרסום (חדש ב־1.10.3) ----------
// גם אחרי ציד השדות החסין של 1.10.2 המבצעים החיים המשיכו להתפרסם בלי
// תמונה. שתי אפשרויות נשארו: (א) למוצר באמת אין כתובת תמונה בתשובה,
// או (ב) יש כתובת — אבל השליחה לפי כתובת (sendPhoto עם URL) נכשלת
// בשקט, כי ה־CDN של AliExpress מסרב למוֹשֵך של טלגרם. לכן: אם שליחה
// לפי כתובת נכשלת — מורידים את התמונה בעצמנו (עם User-Agent של דפדפן)
// ומעלים אותה כקובץ ב־multipart. ובמקביל שומרים אבחון של הניסיון
// האחרון (cashbackStore.data.lastDealDiag) שמוצג ב־/cashback/telegram-status,
// כדי לראות בדיוק מה קרה — בלי לחשוף אף פעם את כתובת התמונה המלאה
// (רק שם המארח).
let imgTransport = null; // לבדיקות בלבד: (url) => Promise<{ contentType, body }>
const TG_IMG_MAX_BYTES = 10 * 1024 * 1024; // תקרת הורדה — תמונות מוצר קטנות בהרבה
const TG_IMG_BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
function tgIsImageBytes(buf, contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.startsWith('image/')) return true;
  if (!buf || buf.length < 4) return false;
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return true; // JPEG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return true; // PNG
  return false;
}
// הורדת תמונה מהשרת עצמו. מחזיר { body, contentType } או null בכל כשל
// (רשת, סטטוס לא תקין, תוכן שאינו תמונה, מעל התקרה) — אף פעם לא זורק.
async function tgDownloadImage(url) {
  try {
    if (imgTransport) {
      const r = await imgTransport(url);
      if (!r || !r.body) return null;
      const body = Buffer.isBuffer(r.body) ? r.body : Buffer.from(r.body);
      if (!body.length || body.length > TG_IMG_MAX_BYTES) return null;
      if (!tgIsImageBytes(body, r.contentType)) return null;
      return { body, contentType: String(r.contentType || 'image/jpeg') };
    }
    const resp = await fetch(url, {
      headers: { 'User-Agent': TG_IMG_BROWSER_UA, 'Accept': 'image/avif,image/webp,image/*,*/*;q=0.8' },
      redirect: 'follow',
      signal: AbortSignal.timeout(12000)
    });
    if (!resp.ok) return null;
    const clen = Number(resp.headers.get('content-length') || 0);
    if (clen > TG_IMG_MAX_BYTES) return null;
    const body = Buffer.from(await resp.arrayBuffer());
    if (!body.length || body.length > TG_IMG_MAX_BYTES) return null;
    const contentType = resp.headers.get('content-type') || '';
    if (!tgIsImageBytes(body, contentType)) return null;
    return { body, contentType: contentType || 'image/jpeg' };
  } catch (e) { return null; }
}
// sendPhoto עם העלאת קובץ (multipart/form-data, שדה photo בשם deal.jpg) —
// אותו כיתוב ואותו כפתור כמו בשליחה לפי כתובת.
async function tgSendPhotoUpload(chatId, img, caption, extra) {
  if (!tgTokenSet()) { const e = new Error('tg_not_configured'); e.code = 'tg_not_configured'; throw e; }
  if (tgTransport) {
    return tgTransport('sendPhoto', Object.assign({
      chat_id: chatId, caption, parse_mode: 'HTML',
      photo_upload: true, photo_name: 'deal.jpg', photo_bytes: img.body.length
    }, extra || {}));
  }
  const fd = new FormData();
  fd.append('chat_id', String(chatId));
  if (caption) fd.append('caption', caption);
  fd.append('parse_mode', 'HTML');
  if (extra && extra.reply_markup) fd.append('reply_markup', JSON.stringify(extra.reply_markup));
  const type = /^image\//i.test(img.contentType || '') ? img.contentType : 'image/jpeg';
  fd.append('photo', new Blob([img.body], { type }), 'deal.jpg');
  const resp = await fetch(TELEGRAM_API_BASE + '/bot' + TELEGRAM_BOT_TOKEN + '/sendPhoto', { method: 'POST', body: fd });
  let json = null;
  try { json = await resp.json(); } catch (e) { /* גוף לא JSON */ }
  if (!json || !json.ok) {
    const desc = String((json && json.description) || ('HTTP ' + resp.status));
    const err = new Error('tg_api_error: ' + desc.slice(0, 160));
    err.code = 'tg_api_error';
    err.tgDescription = desc;
    throw err;
  }
  return json.result;
}
function tgImageHost(u) {
  try { return new URL(String(u)).hostname || null; } catch (e) { return null; }
}
function tgErrText(e) { return String((e && e.message) || e || 'unknown').slice(0, 120); }
// אבחון ניסיון הפרסום האחרון — נשמר ב־store ומוצג ב־telegram-status.
function tgDealDiagRecord(d) {
  try {
    cashbackStore.data.lastDealDiag = d;
    cashbackStore.save();
  } catch (_) { /* אבחון בלבד — לא מפיל פרסום */ }
}
function tgLastDealDiag() {
  const d = cashbackStore.data.lastDealDiag;
  return (d && typeof d === 'object') ? d : null;
}
// שמות השדות של המוצר הראשון מהמשיכה האחרונה של product.query —
// לראות אם בכלל יש שדה תמונה בתשובה החיה, ואיך קוראים לו.
function tgFirstProductKeys() {
  const k = cashbackStore.data.firstProductKeys;
  return Array.isArray(k) ? k : [];
}
// מצרף פרמטר תת־מעקב (af=CB-xxxx) לקישור, כמו שהאפליקציה עושה.
function tgAppendSub(link, sub) {
  if (!link || !sub) return link;
  const param = cbSettings().trackingParam || 'af';
  return link + (link.indexOf('?') >= 0 ? '&' : '?') + encodeURIComponent(param) + '=' + encodeURIComponent(sub);
}
// המרת קישור מוצר לקישור שותפים עם מעקב:
// 1) דרך ה־API (aliexpress.affiliate.link.generate) כשהמפתחות מוגדרים.
// 2) קישור s.click שכבר נדבק — משתמשים בו כמו שהוא.
// 3) גיבוי: קישור השותפים השמור בהגדרות (מקושר דרך Portals) + af.
// 4) אם אין כלום — הקישור המקורי.
async function tgTrackedDealLink(productUrl, sub) {
  if (aeConfigured()) {
    try { const l = await aeGenerateLink(productUrl); if (l) return tgAppendSub(l, sub); } catch (e) { /* נופלים לגיבוי */ }
  }
  if (/s\.click\.aliexpress\.com/i.test(productUrl)) return tgAppendSub(productUrl, sub);
  const base = String(cbSettings().affiliateLink || '').trim();
  if (base) return tgAppendSub(base, sub);
  return productUrl;
}
function tgDealText(title, price, link) {
  const lines = [];
  lines.push('🔥 ' + (title ? '<b>' + tgEsc(title) + '</b>' : '<b>מבצע חדש ב־AliExpress!</b>'));
  if (price) lines.push('💰 מחיר: ' + tgEsc(price));
  lines.push('🛒 לקנייה: ' + tgEsc(link));
  // שורת "חבר מביא חבר" בסוף כל פרסום מבצע (1.10.3) — רק כשתוכנית
  // ההפניות פעילה (בונוס גדול מ־0), עם הסכום הנוכחי מההגדרות.
  const footer = tgReferralFooter();
  if (footer) lines.push(footer);
  return lines.join('\n');
}
// שורת הסיום של פרסומי המבצעים (1.10.3): שורה אחת קצרה על תוכנית
// "חבר מביא חבר", עם סכום הבונוס הנוכחי (settings.referralBonusIls).
// מחזיר '' כשהתוכנית כבויה (בונוס 0) — ואז הפרסום נשאר בדיוק כמו קודם.
function tgReferralFooter() {
  const b = Number(cbSettings().referralBonusIls) || 0;
  if (!(b > 0)) return '';
  const amt = Number.isInteger(b) ? String(b) : String(Math.round(b * 100) / 100);
  return '👥 חבר מביא חבר: הזמן חבר לקנות וקבל ₪' + amt + ' בונוס על הקנייה הראשונה שלו — הקוד שלך מחכה באפליקציה';
}
// כיתוב לתמונה (sendPhoto) — אותו טקסט מבצע בדיוק, אבל כיתובי טלגרם
// מוגבלים ל־1024 תווים. מקצרים את הכותרת הגולמית (לפני ה־escape) עד
// שהטקסט נכנס, כדי לא לחתוך תג HTML או ישות באמצע. הטקסטים שלנו קצרים
// בהרבה מהמגבלה — זה רק שומר סף. גם שורת ה"חבר מביא חבר" (1.10.3)
// בטוחה: היא נבנית מחדש שלמה בכל סיבוב, והכותרת סופגת את כל הקיצור.
function tgDealCaption(title, price, link) {
  let t = String(title || '');
  let text = tgDealText(t, price, link);
  while (text.length > 1024 && t.length > 0) {
    t = t.slice(0, Math.max(0, t.length - (text.length - 1024)));
    text = tgDealText(t, price, link);
  }
  return text;
}
// ---------- תרגום כותרות מבצעים לעברית (חדש ב־1.10.6) ----------
// כותרת המוצר בפרסומי המבצעים מתורגמת לעברית דרך Gemini — אותו מפתח
// שרת ואותו מודל של מתכוני ה־AI (geminiGenerate). התרגום רץ בנתיב
// הפרסום המשותף (tgPostDeal), כך שהוא חל על מבצעים אוטומטיים ועל
// מבצעים ידניים מהבוט כאחד. התוצאה נשמרת במטמון ב־cashbackStore לפי
// מזהה מוצר (או לפי הכותרת עצמה כשאין מזהה), כדי שאותו מוצר לא
// יתורגם פעמיים. כל כשל — אין מפתח בשרת, שגיאת API, timeout קצר,
// תשובה ריקה או תוצאה שנראית שגויה — מחזיר את הכותרת המקורית:
// פרסום מבצע לעולם לא נתקע ולא הולך לאיבוד בגלל תרגום.
let tgTitleTranslateTimeoutMs = 8000;
function tgTitleCache() {
  const d = cashbackStore.data;
  if (!d.titleTranslations || typeof d.titleTranslations !== 'object') d.titleTranslations = {};
  return d.titleTranslations;
}
function tgTitleTranslationBody(title) {
  const prompt = 'Translate the following AliExpress product title into natural Hebrew. '
    + 'Translate faithfully: keep brand names, model numbers, sizes, quantities and units exactly as they are. '
    + 'Do not add marketing words, explanations or quotation marks. '
    + 'Output ONLY the translated title, nothing else.\n' + title;
  return {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { maxOutputTokens: 256, temperature: 0.2 }
  };
}
function tgGeminiText(json) {
  try {
    const parts = json && json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts;
    if (!Array.isArray(parts)) return '';
    return parts.map(p => (p && typeof p.text === 'string') ? p.text : '').join('').trim();
  } catch (e) { return ''; }
}
async function tgTranslateTitleToHebrew(title, productId) {
  const src = String(title || '').trim();
  if (!src) return src;
  if (!GEMINI_API_KEY) return src;
  // כותרת שכבר בעברית בעיקרה (למשל כותרת שהבעלים כתב בעצמו) — לא מתרגמים.
  const heCount = (src.match(/[\u0590-\u05FF]/g) || []).length;
  const letterCount = (src.match(/[A-Za-z\u0590-\u05FF]/g) || []).length;
  if (letterCount > 0 && heCount / letterCount > 0.5) return src;
  const cache = tgTitleCache();
  const key = productId ? 'id:' + String(productId) : 't:' + src;
  const hit = cache[key];
  if (hit && typeof hit.he === 'string' && hit.he) return hit.he;
  let translated = '';
  try {
    const call = geminiGenerate(tgTitleTranslationBody(src));
    const timeout = new Promise((_, rej) => { setTimeout(() => rej(new Error('translate_timeout')), tgTitleTranslateTimeoutMs); });
    const r = await Promise.race([call, timeout]);
    if (r && r.status >= 200 && r.status < 300) {
      let j = null;
      try { j = JSON.parse(r.body); } catch (e) { /* תשובה לא־JSON — נופלים לכותרת המקורית */ }
      translated = tgGeminiText(j);
    }
  } catch (e) { translated = ''; }
  // ניקוי: שורה ראשונה בלבד, בלי מירכאות עוטפות.
  translated = String(translated || '').split('\n')[0].replace(/^["'«»\s]+|["'«»\s]+$/g, '').trim();
  // שומר סף: תוצאה ריקה, בלי אף אות עברית, או ארוכה בהרבה מהמקור —
  // נראית שגויה, נשארים עם המקור.
  if (!translated || !/[\u0590-\u05FF]/.test(translated)) return src;
  if (translated.length > src.length * 2 + 20 || translated.length > 400) return src;
  cache[key] = { he: translated, at: Date.now() };
  const keys = Object.keys(cache);
  if (keys.length > 1000) { // גיזום המטמון — הישנים ביותר נמחקים ראשונים
    keys.sort((a, b) => (cache[a].at || 0) - (cache[b].at || 0));
    for (let i = 0; i < keys.length - 1000; i++) delete cache[keys[i]];
  }
  try { cashbackStore.save(); } catch (e) { /* מטמון בלבד — לא מפיל פרסום */ }
  return translated;
}
async function tgPostDeal(opts) {
  if (!tgTokenSet()) { const e = new Error('tg_not_configured'); e.code = 'tg_not_configured'; throw e; }
  // 1.10.7: opts.chatId — שליחה אישית לצ'אט הפרטי של משתמש מחובר במקום
  // לקבוצה (מבצע אישי עם תת־המעקב שלו, דרך opts.sub). בלי chatId —
  // בדיוק כמו קודם: פרסום לקבוצה. (המשתנה groupId הוא יעד השליחה.)
  const personalChat = opts.chatId != null && String(opts.chatId) !== '' ? String(opts.chatId) : '';
  const groupId = personalChat || tgGroupId();
  if (!groupId) { const e = new Error('tg_no_group'); e.code = 'tg_no_group'; throw e; }
  const link = await tgTrackedDealLink(String(opts.url || '').trim(), opts.sub || '');
  const markup = { reply_markup: { inline_keyboard: [[{ text: '🛒 לקנייה', url: link }]] } };
  // 1.10.6: כותרת בעברית — מתרגמים דרך Gemini (מטמון לפי מזהה מוצר);
  // בכל כשל נשארת הכותרת המקורית והפרסום ממשיך בדיוק כרגיל.
  const displayTitle = await tgTranslateTitleToHebrew(opts.title, opts.productId || aeProductIdFromUrl(opts.url || ''));
  // 1.10.1: כשיש תמונת מוצר — מפרסמים אותה עם הטקסט ככיתוב (sendPhoto).
  // 1.10.3: אם השליחה לפי כתובת נכשלת — מורידים את התמונה בעצמנו ומעלים
  // אותה כקובץ. אם גם זה נכשל (או שאין תמונה) — נופלים להודעת טקסט
  // רגילה, כדי לא לאבד את המבצע בגלל תמונה. כל ניסיון נרשם באבחון
  // (lastDealDiag) — עם שם המארח של התמונה בלבד, בלי הכתובת המלאה.
  const image = String(opts.image || '').trim();
  const diag = {
    at: Date.now(),
    source: opts.source === 'auto' ? 'auto' : 'manual',
    productTitle: String(opts.title || '').slice(0, 40),
    imageFound: !!image,
    imageHost: image ? tgImageHost(image) : null,
    photoByUrl: 'not-tried',
    photoByUpload: 'not-tried',
    postedAs: 'text'
  };
  try {
    if (image) {
      const caption = tgDealCaption(displayTitle, opts.price, link);
      try {
        await tgSendPhoto(groupId, image, caption, markup);
        diag.photoByUrl = 'ok';
        diag.postedAs = 'photo-url';
        return link;
      } catch (e) {
        diag.photoByUrl = tgErrText(e);
        try {
          const img = await tgDownloadImage(image);
          if (!img) throw new Error('download_failed');
          await tgSendPhotoUpload(groupId, img, caption, markup);
          diag.photoByUpload = 'ok';
          diag.postedAs = 'photo-upload';
          return link;
        } catch (e2) {
          diag.photoByUpload = tgErrText(e2);
        }
      }
    }
    await tgSend(groupId, tgDealText(displayTitle, opts.price, link), markup);
    diag.postedAs = 'text';
    return link;
  } finally {
    // האבחון (lastDealDiag) מתעד פרסומי קבוצה בלבד — שליחה אישית לצ'אט
    // פרטי (1.10.7) לא נרשמת בו.
    if (!personalChat) tgDealDiagRecord(diag);
  }
}
// ---------- פרסום מבצע לפי יעד המבצעים (חדש ב־1.11.4) ----------
// tgPublishDeal הוא נתיב הפרסום של מבצעי הבעלים (ידניים) ושל המנוע
// האוטומטי — במקום tgPostDeal הישיר שהלך תמיד לקבוצה. היעד נקרא
// מההגדרות (autoDeals.dealsTo, ברירת מחדל 'group' כמו פעם):
//   'group'       — בדיוק כמו פעם: פרסום אחד לקבוצה בקישור הבעלים.
//   'subscribers' — שליחה פרטית לכל מנוי בנפרד: מנוי מחובר מקבל את
//                   המבצע עם הקישור האישי שלו (af=הקוד שלו, דרך אותו
//                   tgPostDeal עם chatId+sub של 1.10.7), ומנוי לא
//                   מחובר — עם קישור השותפים הרגיל של הבעלים.
//   'both'        — גם וגם.
// כללים: השליחות למנויים מרוחקות זו מזו בהשהיה קטנה (בלי פרץ);
// מנוי שחסם את הבוט (השליחה נכשלת ב־Forbidden/blocked) מוסר
// מהרשימה אוטומטית; כשל אצל מנוי אחד אף פעם לא עוצר את הסיבוב.
// מחזיר { link, dealsTo, groupPosted, groupError, subscriberTotal,
// subscriberSent, subscriberFailed, subscriberRemoved } — link הוא
// קישור השותפים הרגיל (של הבעלים), לתצוגה בהודעות אישור.
// זורק רק במקרה אחד: היעד כלל את הקבוצה, פרסום הקבוצה נכשל, ואף
// מנוי לא קיבל את המבצע — כדי שנתיבי הקוראים הוותיקים (שציפו
// לזריקה מ־tgPostDeal) יתנהגו בדיוק כמו פעם.
let tgSubscriberGapMs = 120; // לבדיקות בלבד — ההשהיה בין שליחות למנויים
function tgSleep(ms) { return new Promise(r => setTimeout(r, Math.max(0, ms | 0))); }
// האם כשל שליחה למנוי אומר שהצ'אט מת (חסם את הבוט / נמחק / לא קיים)?
// אז מסירים אותו מהרשימה ולא מנסים שוב בסיבובים הבאים.
function tgIsBlockedError(e) {
  const desc = tgErrorDescription(e);
  return /blocked|deactivated|chat not found|user not found/i.test(desc);
}
async function tgPublishDeal(opts) {
  if (!tgTokenSet()) { const e = new Error('tg_not_configured'); e.code = 'tg_not_configured'; throw e; }
  const dealsTo = tgDealsTo();
  const wantGroup = dealsTo === 'group' || dealsTo === 'both';
  const wantSubs = dealsTo === 'subscribers' || dealsTo === 'both';
  const result = {
    link: '', dealsTo,
    groupPosted: false, groupError: null,
    subscriberTotal: 0, subscriberSent: 0, subscriberFailed: 0, subscriberRemoved: 0
  };
  // 1) מנויים — כל אחד בנפרד, עם השהיה בין שליחות. כשל של אחד לא
  // עוצר את השאר; חסימה מסירה מהרשימה.
  if (wantSubs) {
    const ids = tgSubscriberIds();
    result.subscriberTotal = ids.length;
    let first = true;
    for (const chatId of ids) {
      if (!first && tgSubscriberGapMs > 0) await tgSleep(tgSubscriberGapMs);
      first = false;
      try {
        // בצ'אט פרטי מזהה הצ'אט הוא גם מזהה המשתמש — כך מוצאים חיבור.
        // (הקישור האישי של המנוי לא נשמר ב־result.link — הוא לתצוגת
        // הבעלים, ושם שייך הקישור הרגיל.)
        const code = tgLinkedCode(chatId);
        await tgPostDeal(Object.assign({}, opts, { chatId, sub: code || '' }));
        result.subscriberSent++;
      } catch (e) {
        result.subscriberFailed++;
        if (tgIsBlockedError(e)) {
          if (tgUnsubscribe(chatId)) result.subscriberRemoved++;
        }
      }
    }
  }
  // 2) קבוצה — כמו פעם, בקישור הבעלים בלבד.
  if (wantGroup) {
    try {
      result.link = await tgPostDeal(opts);
      result.groupPosted = true;
    } catch (e) {
      result.groupError = e;
    }
  }
  // הקישור לתצוגה: אם פורסם בקבוצה — זה הקישור שלה; אם רק למנויים —
  // הקישור הרגיל של הבעלים (מחושב בלי לשלוח כלום).
  if (!result.link) {
    try { result.link = await tgTrackedDealLink(String(opts.url || '').trim(), ''); } catch (e) { result.link = ''; }
  }
  if (wantGroup && result.groupError && result.subscriberSent === 0) throw result.groupError;
  return result;
}
// כותרת תוצאת פרסום לפי היעד בפועל — לדפי התוצאה של ההגדרות.
function tgPublishResultTitle(r) {
  if (!r) return 'המבצע פורסם ✓';
  if (r.dealsTo === 'subscribers') return 'המבצע נשלח למנויי הבוט ✓';
  if (r.dealsTo === 'both') return 'המבצע פורסם בקבוצה ונשלח למנויי הבוט ✓';
  return 'המבצע פורסם בקבוצה ✓';
}
// שורת פירוט תוצאת פרסום — לדפי התוצאה של ההגדרות.
function tgPublishResultDetail(r) {
  if (!r) return '';
  const parts = [];
  if (r.dealsTo === 'subscribers' || r.dealsTo === 'both') {
    parts.push('קיבלו אותו ' + r.subscriberSent + ' מתוך ' + r.subscriberTotal + ' מנויי הבוט');
    if (r.subscriberRemoved > 0) parts.push(r.subscriberRemoved + ' מנויים שחסמו את הבוט הוסרו מהרשימה');
  }
  if (r.dealsTo === 'group') parts.push('פורסם בקבוצת הטלגרם');
  if (r.dealsTo === 'both' && !r.groupPosted) parts.push('הפרסום בקבוצה נכשל הפעם — המנויים קיבלו את המבצע');
  return parts.join('. ') + (parts.length ? '.' : '');
}
// התראה פרטית לדוד בלבד. מחזיר true/false, אף פעם לא זורק.
async function tgNotifyOwner(text) {
  try {
    if (!tgTokenSet()) return false;
    const owner = tgOwnerId();
    if (!owner) return false;
    await tgSend(owner, text);
    return true;
  } catch (e) {
    console.error('telegram notify failed:', e.message);
    return false;
  }
}
function tgNotifyOwnerAsync(text) { tgNotifyOwner(text).catch(() => {}); }
function tgStatusJson() {
  return {
    ok: true,
    tokenSet: tgTokenSet(),
    groupId: tgGroupId() || null,
    groupIdSource: tgGroupIdSource(),
    ownerIdSet: !!tgOwnerId(),
    ownerIdSource: tgOwnerIdSource(),
    // מנויי מבצעים + יעד המבצעים (1.11.4)
    subscribers: tgSubscriberCount(),
    dealsTo: tgDealsTo()
  };
}
function tgObserveGroup(chatId) {
  const st = tgState();
  const id = String(chatId);
  if (id && st.groupId !== id) { st.groupId = id; tgSaveState(); }
}
function tgErrorHe(e) {
  const code = String((e && e.code) || '');
  if (code === 'tg_not_configured') return 'הבוט לא מוגדר בשרת — חסר משתנה הסביבה TELEGRAM_BOT_TOKEN ב־Render.';
  if (code === 'tg_no_group') return 'לא ידוע מזהה הקבוצה — הוסף את הבוט לקבוצה ושלח בה הודעה, או הגדר TELEGRAM_GROUP_ID ב־Render.';
  if (code === 'tg_no_owner') return 'לא ידוע המזהה שלך — שלח לבוט /start בצ\'אט פרטי, או הגדר TELEGRAM_OWNER_ID ב־Render.';
  return 'טלגרם החזיר שגיאה: ' + String((e && e.message) || 'unknown').slice(0, 200);
}
// חילוץ מזהה מוצר מכתובת AliExpress: ‎/item/<id>.html או
// ‎/item/<slug>_<id>.html, או פרמטר productId/itemId. ריק אם אין מזהה.
function aeProductIdFromUrl(u) {
  const s = String(u || '');
  let m = s.match(/\/item\/(?:[^/?#]*?[_-])?(\d{6,})\.html/i);
  if (m) return m[1];
  m = s.match(/[?&](?:productId|itemId)=(\d{6,})/i);
  return m ? m[1] : '';
}
// העשרת מבצע ידני (1.10.1): שואלים את ה־API על המוצר לפי המזהה ומחזירים
// { title, priceText, image } מנורמל (אותו מנרמל של המוצרים החמים — כולל
// ציד התמונה החסין של 1.10.2), או null בכל כשל/חוסר — הקורא ממשיך
// בהתנהגות הרגילה בלי העשרה.
async function aeFetchProductInfo(productId) {
  if (!aeConfigured() || !productId) return null;
  try {
    const resp = await aeCall('aliexpress.affiliate.product.query', {
      product_ids: String(productId), page_no: 1, page_size: 1,
      target_currency: 'USD', target_language: 'EN'
    });
    const list = aeExtractProductArray(resp).map(aeNormHotProduct).filter(p => p.id);
    return list[0] || null;
  } catch (e) { return null; }
}
// מבצע אישי למשתמש מחובר (1.10.7): מעשירים כמו במבצע ידני של הבעלים
// (כותרת/מחיר/תמונה מה־API ממלאים חסרים; שורות שהמשתמש כתב מנצחות),
// ממירים עם תת־המעקב האישי שלו ושולחים אליו בצ'אט הפרטי בלבד —
// אף פעם לא לקבוצה. זורק בכל כשל כדי שהקורא ישלח הודעת שגיאה ברורה.
async function tgSendPersonalDeal(chatId, userCode, productUrl, dealTitle, dealPrice) {
  let title = dealTitle || '';
  let price = dealPrice || '';
  let image = '';
  const info = await aeFetchProductInfo(aeProductIdFromUrl(productUrl));
  if (info) {
    if (!title) title = info.title;
    if (!price) price = info.priceText;
    image = info.image || '';
  }
  return tgPostDeal({ url: productUrl, title, price, image, sub: userCode, chatId });
}
// טיפול בעדכון אחד מה־webhook. מזהי צ'אט/משתמש מאומתים מול המוגדר לפני
// כל פעולה. הבעלים: בדיוק כמו תמיד (פרסום מבצעים בקבוצה, /start עם
// המזהה). שאר המשתמשים (1.10.7): חיבור חשבון בקוד אישי, המרת קישורים
// אישית בצ'אט הפרטי, /shop ו־/unlink — בלי לחשוף שום נתון חשבון.
async function tgHandleUpdate(upd) {
  if (!upd || typeof upd !== 'object') return;
  // הצטרפות של חבר לקבוצה (1.11.0): אם הצטרף דרך קישור הזמנה אישי —
  // נזקפת למזמין. מגיע רק כשה־webhook רשום עם chat_member.
  const cm = upd.chat_member;
  if (cm) { tgHandleChatMember(cm); return; }
  // הבוט נוסף לקבוצה/שונה הסטטוס שלו בה — לוכדים את מזהה הקבוצה
  const mc = upd.my_chat_member;
  if (mc && mc.chat && (mc.chat.type === 'group' || mc.chat.type === 'supergroup')) {
    tgObserveGroup(mc.chat.id);
    return;
  }
  const msg = upd.message || upd.channel_post;
  if (!msg || !msg.chat) return;
  const chat = msg.chat;
  if (chat.type === 'group' || chat.type === 'supergroup') { tgObserveGroup(chat.id); return; }
  if (chat.type !== 'private') return;
  const fromId = msg.from && msg.from.id != null ? String(msg.from.id) : '';
  const text = String(msg.text || '');
  const trimmed = text.trim();
  const TG_LINK_FIRST = 'כדי לקבל קאשבק, שלח לי קודם את הקוד האישי שלך מהאפליקציה (למשל CB-1001)';
  // מנוי מבצעים (1.11.4): כל הודעה פרטית לבוט רושמת את הצ'אט כמנוי
  // מבצעים — כך גם /start וגם הודעה ראשונה רגילה. /stop (מטופל ממש
  // כאן למטה) מבטל את הרישום מיד אחר כך, כך שהתוצאה הסופית נכונה.
  tgSubscribe(chat.id);
  // /stop — ביטול מנוי המבצעים (1.11.4). לא נוגע בחיבור החשבון
  // (telegramLinks) — רק במבצעים האוטומטיים שנשלחים לבוט.
  if (/^\/stop\b/.test(trimmed)) {
    const had = tgUnsubscribe(chat.id);
    if (tgTokenSet()) {
      await tgSend(chat.id, had
        ? 'הפסקת לקבל את המבצעים כאן בבוט ✓\nכדי לחדש אותם — כתוב /start.'
        : 'לא היית רשום לקבלת מבצעים כאן, אז אין מה לעצור.\nכדי להתחיל לקבל — כתוב /start.');
    }
    return;
  }
  if (/^\/start\b/.test(text)) {
    // חיבור אוטומטי מקישור עומק (חדש ב־1.11.5): /start <קוד אישי> —
    // ככה מגיעים מדף תוצאת ההרשמה של /cashback/join. קוד של משתמש
    // קיים → חיבור בדיוק כמו בשליחת הקוד כהודעה רגילה, ותשובת
    // "החשבון חובר" עם הצעדים הבאים. בלי פרמטר, או עם פרמטר שאינו
    // קוד קיים — נופלים להתנהגות ה־/start הרגילה שמתחת, בלי שינוי.
    const startParam = (trimmed.match(/^\/start\s+(\S+)/) || [])[1] || '';
    if (fromId && startParam) {
      const linkedUser = tgLinkUser(fromId, startParam);
      if (linkedUser) {
        if (tgTokenSet()) await tgSend(chat.id,
          'החשבון חובר ✓ הגעת מדף ההצטרפות, והחשבון שלך (<b dir="ltr">' + tgEsc(linkedUser.code) + '</b>) מחובר לבוט.\n' +
          'מעכשיו שלח לי קישור של מוצר ואחזיר לך אותו עם הקאשבק האישי שלך, או כתוב /shop לקישור הקנייה האישי שלך.\n' +
          'כתוב /invite לקישור הזמנה אישי לקבוצת המבצעים — כל מי שמצטרף דרכו נספר על שמך.');
        return;
      }
    }
    // שומרים את מזהה הבעלים מה־/start הראשון (גיבוי כש־TELEGRAM_OWNER_ID ריק)
    if (fromId) {
      const st = tgState();
      if (st.ownerId !== fromId) { st.ownerId = fromId; tgSaveState(); }
    }
    if (tgTokenSet() && fromId) {
      if (tgOwnerId() && fromId === String(tgOwnerId())) {
        await tgSend(chat.id,
          'שלום! 👋 המזהה שלך בטלגרם הוא: <code>' + tgEsc(fromId) + '</code>\n\n' +
          'כדי לפרסם מבצע: שלח לי כאן קישור למוצר ב־AliExpress, ואני אהפוך אותו לקישור שותפים ואפרסם לפי יעד המבצעים שמוגדר בדף ההגדרות (עכשיו: ' + tgDealsToLabel() + ').\n' +
          'אפשר להוסיף שורות: שורה ראשונה = שם המבצע, שורה שנייה = מחיר.\n' +
          'גם אתה רשום עכשיו כמנוי בבוט — אם היעד יכלול מנויים, תקבל את המבצעים גם כאן; לעצור את המנוי: /stop.');
      } else {
        // /start של משתמש רגיל (1.10.7): הסבר קצר על חיבור החשבון.
        // 1.11.4: נוסף — רישום כמנוי מבצעים בבוט ו־/stop לעצירה.
        await tgSend(chat.id,
          'שלום! 👋 כאן מקבלים קאשבק על קניות ב־AliExpress.\n\n' +
          '📣 נרשמת כמנוי מבצעים של הבוט: מבצעי AliExpress יכולים להגיע אליך גם לכאן, לבוט, אוטומטית (לפי יעד המבצעים שהבעלים הגדיר). לא רוצה לקבל? כתוב /stop וזה ייפסק.\n\n' +
          '1️⃣ חבר את החשבון: שלח לי את הקוד האישי שלך מהאפליקציה (למשל CB-1001).\n' +
          '2️⃣ אחרי החיבור: שלח לי קישור של מוצר ואחזיר לך אותו עם הקאשבק האישי שלך, או כתוב /shop לקישור הקנייה האישי שלך.\n' +
          '3️⃣ כתוב /invite לקישור הזמנה אישי לקבוצת המבצעים — כל מי שמצטרף דרכו נספר על שמך.');
      }
    }
    return;
  }
  if (!fromId) return;
  const owner = tgOwnerId();
  const isOwner = !!owner && fromId === String(owner);
  const urlMatch = text.match(/https?:\/\/\S+/);
  if (urlMatch) {
    const productUrl = urlMatch[0];
    const rest = text.replace(productUrl, '');
    const lines = rest.split('\n').map(s => s.trim()).filter(Boolean);
    if (!isOwner) {
      // משתמש רגיל עם קישור: מחובר → המרה אישית בצ'אט הפרטי בלבד;
      // לא מחובר → בקשת חיבור. אף פעם לא פרסום בקבוצה.
      const linkedCode = tgLinkedCode(fromId);
      if (!linkedCode) {
        if (tgTokenSet()) await tgSend(chat.id, TG_LINK_FIRST);
        return;
      }
      try {
        await tgSendPersonalDeal(chat.id, linkedCode, productUrl, lines[0] || '', lines[1] || '');
      } catch (e) {
        if (tgTokenSet()) await tgSend(chat.id, 'מצטער, לא הצלחתי להמיר את הקישור כרגע. נסה שוב בעוד כמה דקות.');
      }
      return;
    }
    // פרסום מבצע של הבעלים — בדיוק כמו קודם (הקישור קודם לקוד:
    // הודעה עם קישור תמיד הולכת לנתיב הפרסום, גם אם יש בה גם קוד).
    let dealTitle = lines[0] || '';
    let dealPrice = lines[1] || '';
    let dealImage = '';
    // העשרה (1.10.1): אם בקישור יש מזהה מוצר — מנסים למשוך מה־API כותרת,
    // מחיר ותמונה. שורות שהבעלים כתב בעצמו תמיד מנצחות; ההעשרה רק ממלאת
    // חסרים ומוסיפה תמונה. כל כשל — ממשיכים כרגיל, בלי העשרה.
    const info = await aeFetchProductInfo(aeProductIdFromUrl(productUrl));
    if (info) {
      if (!dealTitle) dealTitle = info.title;
      if (!dealPrice) dealPrice = info.priceText;
      dealImage = info.image || '';
    }
    // 1.11.4: הפרסום עובר דרך tgPublishDeal — לפי יעד המבצעים
    // (מנויי הבוט בפרטי / הקבוצה / שניהם), והאישור לבעלים משקף את היעד.
    const pub = await tgPublishDeal({ url: productUrl, title: dealTitle, price: dealPrice, image: dealImage });
    if (tgTokenSet()) {
      let confirm;
      if (pub.dealsTo === 'subscribers') confirm = 'נשלח ל־' + pub.subscriberSent + ' מנויי הבוט ✓';
      else if (pub.dealsTo === 'both') confirm = 'פורסם בקבוצה ונשלח ל־' + pub.subscriberSent + ' מנויי הבוט ✓';
      else confirm = 'פורסם ✓';
      await tgSend(chat.id, confirm + '\n' + tgEsc(pub.link));
    }
    return;
  }
  // /unlink — ביטול חיבור החשבון (1.10.7)
  if (/^\/unlink\b/.test(trimmed)) {
    const had = tgUnlinkUser(fromId);
    if (tgTokenSet()) await tgSend(chat.id, had
      ? 'החיבור בוטל ✓ החשבון שלך כבר לא מחובר לבוט. כדי לחבר שוב — שלח לי את הקוד האישי שלך.'
      : 'החשבון שלך לא מחובר לבוט, אז אין מה לבטל.');
    return;
  }
  // /shop — קישור קנייה אישי (1.10.7)
  if (/^\/shop\b/.test(trimmed)) {
    const linkedCode = tgLinkedCode(fromId);
    if (!linkedCode) {
      if (tgTokenSet()) await tgSend(chat.id, TG_LINK_FIRST);
      return;
    }
    try {
      const shopLink = await tgPersonalShopLink(linkedCode);
      if (!shopLink) throw new Error('no_shop_link');
      if (tgTokenSet()) await tgSend(chat.id,
        '🛒 קישור הקנייה האישי שלך:\n' + tgEsc(shopLink) + '\n\nפתח את AliExpress דרך הקישור הזה לפני קנייה, והקניות ייזקפו לך.',
        { reply_markup: { inline_keyboard: [[{ text: '🛒 לקנייה ב־AliExpress', url: shopLink }]] } });
    } catch (e) {
      if (tgTokenSet()) await tgSend(chat.id, 'מצטער, לא הצלחתי ליצור את קישור הקנייה כרגע. נסה שוב בעוד כמה דקות.');
    }
    return;
  }
  // /invite — קישור הזמנה אישי לקבוצה + כמה הצטרפו דרכו (1.11.0)
  if (/^\/invite\b/.test(trimmed)) {
    const linkedCode = tgLinkedCode(fromId);
    if (!linkedCode) {
      if (tgTokenSet()) await tgSend(chat.id, TG_LINK_FIRST);
      return;
    }
    try {
      const inv = await tgPersonalInviteLink(linkedCode);
      const count = tgGroupJoinCount(linkedCode);
      if (tgTokenSet()) await tgSend(chat.id,
        '🔗 קישור ההזמנה האישי שלך לקבוצת המבצעים:\n' + tgEsc(inv.link) + '\n\n' +
        'שתף אותו — כל מי שמצטרף לקבוצה דרך הקישור הזה נרשם על שמך.\n' +
        'עד עכשיו הצטרפו דרכך: ' + count + ' 👥\n' +
        'לצפייה במספר בכל רגע כתוב /myjoins');
    } catch (e) {
      // כשל הרשאה מקבל הסבר מדויק (1.11.2); כל כשל אחר — ההודעה
      // הגנרית. התיאור המלא נשמר ב־groupJoins.lastInviteError לאבחון.
      if (tgTokenSet()) await tgSend(chat.id, tgInviteErrorIsPermission(tgErrorDescription(e))
        ? 'לבוט אין הרשאת הזמנת משתמשים בקבוצה. תן לו את ההרשאה בהגדרות המנהלים של הקבוצה ונסה שוב.'
        : 'מצטער, לא הצלחתי ליצור את קישור ההזמנה כרגע. נסה שוב בעוד כמה דקות.');
    }
    return;
  }
  // /myjoins — כמה הצטרפו דרך הקישור האישי שלי (1.11.0)
  if (/^\/myjoins\b/.test(trimmed)) {
    const linkedCode = tgLinkedCode(fromId);
    if (!linkedCode) {
      if (tgTokenSet()) await tgSend(chat.id, TG_LINK_FIRST);
      return;
    }
    const count = tgGroupJoinCount(linkedCode);
    if (tgTokenSet()) await tgSend(chat.id, count > 0
      ? '👥 הצטרפו לקבוצה דרך הקישור האישי שלך: ' + count + '\nלקישור עצמו כתוב /invite'
      : '👥 עוד לא הצטרף אף אחד דרך הקישור האישי שלך.\nכתוב /invite לקבלת הקישור ושתף אותו.');
    return;
  }
  // חיבור חשבון (1.10.7): הודעה שהיא קוד בלבד (CB-xxxx) או /link CB-xxxx.
  // חל על כל משתמש — גם על הבעלים (לא מזיק; פרסום עדיין דורש קישור).
  const linkMatch = trimmed.match(/^(?:\/link\s+)?(CB-\d+)$/i) || trimmed.match(/^\/link\s+(\S+)$/i);
  if (linkMatch) {
    const u = tgLinkUser(fromId, linkMatch[1]);
    if (tgTokenSet()) {
      if (u) await tgSend(chat.id, 'החשבון חובר ✓ מעכשיו שלח לי קישור של מוצר ואחזיר לך אותו עם הקאשבק האישי שלך.\nכתוב לי /shop לקישור הקנייה האישי שלך, ו־/invite לקישור הזמנה אישי לקבוצת המבצעים');
      else await tgSend(chat.id, 'לא מצאתי קוד כזה. בדוק שהעתקת את הקוד האישי שלך מהאפליקציה בדיוק (למשל CB-1001) ונסה שוב.');
    }
    return;
  }
  // הודעה בלי קישור ובלי פקודה מוכרת
  if (isOwner) {
    if (tgTokenSet()) await tgSend(chat.id, 'שלח לי קישור למוצר ב־AliExpress ואפרסם אותו לפי יעד המבצעים שמוגדר (עכשיו: ' + tgDealsToLabel() + '). אפשר להוסיף שם מבצע ומחיר בשורות נפרדות.');
    return;
  }
  if (tgTokenSet()) {
    await tgSend(chat.id, tgLinkedCode(fromId)
      ? 'שלח לי קישור של מוצר ב־AliExpress ואחזיר לך אותו עם הקאשבק האישי שלך. לקישור קנייה אישי כתוב /shop'
      : TG_LINK_FIRST);
  }
}
// POST /telegram/webhook — תמיד עונים 200 כדי שטלגרם לא ינסה שוב ושוב.
async function handleTelegramWebhook(req, res) {
  try {
    const raw = await readRawBody(req, MAX_BODY_CASHBACK);
    let upd = null;
    try { upd = JSON.parse(raw); } catch (e) { /* גוף לא תקין — מתעלמים */ }
    if (upd) {
      try { await tgHandleUpdate(upd); } catch (e) { console.error('telegram webhook error:', e.message); }
    }
  } catch (e) { /* גם גוף ענק — עונים 200 */ }
  return sendJson(res, 200, { ok: true });
}

// ---------- מבצעים אוטומטיים מהבוט (חדש ב־1.9.8; יעד ניתן לשינוי ב־1.11.4) ----------
// עד 1.9.7 הבוט פרסם רק מבצעים שדוד שלח לו ידנית. דוד ביקש שהבוט ימשוך
// בעצמו מוצרים חמים מ־AliExpress ויפרסם בקבוצה: המנוע שואל את
// aliexpress.affiliate.product.query (מוצרים חמים, ממוינים לפי נפח
// הזמנות יורד), ממיר את קישור המוצר דרך אותו נתיב של הפרסום הידני
// (tgPostDeal ← tgTrackedDealLink ← aeGenerateLink) ומפרסם באותו פורמט
// בדיוק (tgDealText + כפתור 🛒 לקנייה).
// כללים: טיק מתזמן כל שעה כשהשרת רץ; בכל טיק מתפרסם מבצע אחד לכל היותר
// (לכן אין "מנות" ואין צורך בהשהיות בין שליחות). פרסום רק אם: הדגל
// פעיל, מזהה הקבוצה ידוע, שעון ישראל בתוך שעות הפעילות המוגדרות
// (ברירת מחדל 09:00–21:00; ניתנות לעריכה מדף ההגדרות מ־1.10.3), והמכסה היומית
// (ברירת מחדל 4) לא נוצלה. אותו מוצר לא מתפרסם שוב תוך 30 יום. שגיאת
// 429 של טלגרם עוצרת את הריצה — מנסים שוב בטיק הבא, בלי סערת ניסיונות.
// המצב נשמר ב־cashbackStore.data.autoDeals (שורד הפעלה מחדש כמו שאר
// נתוני ה־store). ברירת מחדל: פעיל מרגע שמזהה הקבוצה ידוע — כפי שדוד
// ביקש במפורש. כפתור ידני בדף ההגדרות מפרסם מיד מבצע אחד, גם מחוץ
// לשעות/מכסה וגם כשהאוטומטי כבוי (פעולת מנהל מפורשת, כמו Sync now).
// עצירת שבת (1.11.1): כשהדגל shabbatPause דלוק (ברירת המחדל), הפרסום
// האוטומטי נעצר שעתיים לפני הדלקת נרות ביום שישי עד 45 דקות אחרי
// שקיעת מוצאי שבת. הדלקת נרות = שקיעה − 30 דקות, לכן תחילת ההפסקה
// היא שקיעת שישי − 150 דקות. הפרסום הידני לא נחסם אף פעם. פירוט
// ומימוש: isShabbatPause / tgShabbatWindow למטה (ליד tgHourLabel).
const TG_DEAL_TICK_MS = 60 * 60 * 1000;          // טיק כל שעה
const TG_DEAL_FIRST_DELAY_MS = 3 * 60 * 1000;    // טיק ראשון ~3 דקות אחרי עליית השרת
const TG_DEAL_REPOST_DAYS = 30;                  // אותו מוצר — לא שוב תוך 30 יום
const TG_DEAL_DEFAULT_LIMIT = 4;                 // מכסה יומית ברירת מחדל
const TG_DEALS_TO_VALUES = ['subscribers', 'group', 'both']; // יעדי מבצעים אפשריים (1.11.4)
const TG_DEAL_HOUR_START = 9;                    // שעת התחלה ברירת מחדל (ישראל) — ניתנת לעריכה מדף ההגדרות (1.10.3)
const TG_DEAL_HOUR_END = 21;                     // שעת סיום ברירת מחדל (לא כולל; 24 = חצות)
let tgDealNowFn = () => Date.now();              // לבדיקות בלבד — שעון מוזרק
function tgDealNow() { return tgDealNowFn(); }
function tgAutoDealState() {
  const d = cashbackStore.data;
  if (!d.autoDeals || typeof d.autoDeals !== 'object') {
    d.autoDeals = { enabled: true, dailyLimit: TG_DEAL_DEFAULT_LIMIT, startHour: TG_DEAL_HOUR_START, endHour: TG_DEAL_HOUR_END, posted: [], dayDate: '', dayCount: 0, poolSize: 0, lastTick: 0, lastPost: null, shabbatPause: true };
  }
  const st = d.autoDeals;
  if (typeof st.enabled !== 'boolean') st.enabled = true;
  // עצירת שבת אוטומטית (1.11.1): ברירת המחדל — פעילה.
  if (typeof st.shabbatPause !== 'boolean') st.shabbatPause = true;
  // יעד המבצעים (1.11.4): 'group' = לקבוצה כמו פעם (ברירת המחדל —
  // הבעלים הבהיר שהקניות צריכות לבוא ממבצעי הקבוצה, שם הקישורים
  // נושאים רק את מזהה השותפים שלו), 'subscribers' = בפרטי למנויי
  // הבוט, 'both' = שניהם.
  if (!TG_DEALS_TO_VALUES.includes(st.dealsTo)) st.dealsTo = 'group';
  if (typeof st.dailyLimit !== 'number' || !(st.dailyLimit > 0)) st.dailyLimit = TG_DEAL_DEFAULT_LIMIT;
  // שעות פעילות ניתנות לעריכה מדף ההגדרות (1.10.3): התחלה 0–23,
  // סיום 1–24 (24 = חצות), וההתחלה חייבת להיות לפני הסיום.
  if (typeof st.startHour !== 'number' || !(st.startHour >= 0 && st.startHour <= 23)) st.startHour = TG_DEAL_HOUR_START;
  if (typeof st.endHour !== 'number' || !(st.endHour >= 1 && st.endHour <= 24)) st.endHour = TG_DEAL_HOUR_END;
  if (!(st.startHour < st.endHour)) { st.startHour = TG_DEAL_HOUR_START; st.endHour = TG_DEAL_HOUR_END; }
  if (!Array.isArray(st.posted)) st.posted = [];
  if (typeof st.dayDate !== 'string') st.dayDate = '';
  if (typeof st.dayCount !== 'number') st.dayCount = 0;
  if (typeof st.poolSize !== 'number') st.poolSize = 0;
  return st;
}
function tgDealSyncDay(st) {
  const today = israelParts(tgDealNow()).date;
  if (st.dayDate !== today) { st.dayDate = today; st.dayCount = 0; }
  return st.dayCount;
}
function aeExtractProductArray(resp) {
  const top = resp && resp.aliexpress_affiliate_product_query_response;
  const rr = top && top.resp_result;
  const r = rr && rr.result;
  if (!r) return [];
  let p = r.products || r.product_list || r.product || [];
  if (p && !Array.isArray(p)) p = p.product || p.products || [];
  return Array.isArray(p) ? p : [];
}
// ציד תמונה חסין (1.10.2): ב־1.10.1 הסתמכנו על product_main_image_url /
// image_url — אבל בתשובה החיה של product.query התמונה לא הגיעה תחת אף אחד
// מהשמות האלה (המבצעים פורסמו כטקסט בלבד, בלי תמונה). לכן: קודם בודקים
// רשימת שמות שדות ידועים, ואם לא נמצא — סורקים את כל ערכי המחרוזת
// באובייקט המוצר הגולמי, גם רמה אחת פנימה לתוך אובייקטים/מערכים מקוננים,
// ולוקחים את הערך הראשון שנראה כמו כתובת תמונת מוצר של AliExpress:
// כתובת http(s) שהמארח שלה מכיל 'alicdn' או 'aliexpress-media', או
// שמסתיימת ב־.jpg/.jpeg/.png/.webp (מותר query string אחרי הסיומת).
// אם יש כמה מועמדים — מעדיפים ערך משדה ששמו מכיל 'image' או 'pic'
// (וגם 'img', כמו item_img).
const AE_IMAGE_FIELDS = ['product_main_image_url', 'image_url', 'product_image', 'main_image_url', 'pic_url', 'image', 'product_main_image'];
function aeLooksLikeImageUrl(v) {
  if (typeof v !== 'string') return false;
  const s = v.trim();
  if (!/^https?:\/\/\S+$/i.test(s)) return false;
  // סיומת וידאו מפורשת — לא תמונה, גם אם המארח הוא alicdn/aliexpress-media
  if (/\.(?:mp4|mov|webm|m4v|avi)(?:\?\S*)?$/i.test(s)) return false;
  let host = '';
  try { host = new URL(s).hostname.toLowerCase(); } catch (e) { return false; }
  if (host.includes('alicdn') || host.includes('aliexpress-media')) return true;
  return /\.(?:jpe?g|png|webp)(?:\?\S*)?$/i.test(s);
}
function aeFindImageUrl(p) {
  if (!p || typeof p !== 'object') return '';
  for (const f of AE_IMAGE_FIELDS) {
    const v = p[f];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  const candidates = [];
  const consider = (value, fieldName) => {
    if (aeLooksLikeImageUrl(value)) candidates.push({ url: String(value).trim(), field: String(fieldName || '') });
  };
  for (const [key, v] of Object.entries(p)) {
    if (typeof v === 'string') consider(v, key);
    else if (Array.isArray(v)) {
      for (const el of v) {
        if (typeof el === 'string') consider(el, key);
        else if (el && typeof el === 'object') for (const [k2, v2] of Object.entries(el)) consider(v2, k2);
      }
    } else if (v && typeof v === 'object') {
      for (const [k2, v2] of Object.entries(v)) consider(v2, k2);
    }
  }
  if (!candidates.length) return '';
  const named = candidates.find(c => /image|pic|img/i.test(c.field));
  return (named || candidates[0]).url;
}
function aeNormHotProduct(p) {
  const price = String(p.target_sale_price != null ? p.target_sale_price : (p.sale_price != null ? p.sale_price : '')).trim();
  const cur = String(p.target_sale_price_currency || p.sale_price_currency || 'USD').trim().toUpperCase();
  return {
    id: String(p.product_id != null ? p.product_id : ''),
    title: String(p.product_title || '').trim(),
    // מעדיפים את כתובת המוצר הרגילה כדי שנתיב ההמרה הרגיל (link.generate)
    // יעבוד עליה; אם חסרה — נופלים לקישור הקידום שה־API כבר החזיר.
    url: String(p.product_detail_url || p.promotion_link || '').trim(),
    priceText: price ? (cur === 'USD' ? '$' + price : price + ' ' + cur) : '',
    // תמונת המוצר — לפרסום עם תמונה בטלגרם (sendPhoto). 1.10.1 חיפש רק
    // שני שמות שדות; 1.10.2: ציד חסין בכל האובייקט (aeFindImageUrl).
    image: aeFindImageUrl(p)
  };
}
async function aeFetchHotProducts() {
  const resp = await aeCall('aliexpress.affiliate.product.query', {
    page_no: 1, page_size: 20, sort: 'LAST_VOLUME_DESC',
    target_currency: 'USD', target_language: 'EN'
  });
  // שמירת התשובה הגולמית (עמוד ראשון) לדיבוג שמות שדות עתידי — כמו
  // שמירת ה־JSON של ההזמנות ב־aeFetchOrders (1.10.2).
  try {
    const dir = path.join(DATA_DIR, 'cashback', 'ae-raw');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'products-raw-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json'), JSON.stringify(resp, null, 1));
  } catch (e) { /* דיבוג בלבד — לא מפיל משיכת מוצרים */ }
  // אבחון (1.10.3): שמות השדות של המוצר הראשון בתשובה — נשמרים ב־store
  // ומוצגים ב־telegram-status, כדי לראות אם יש בכלל שדה תמונה בתשובה
  // החיה ואיך קוראים לו (בלי ערכים, רק שמות שדות).
  const rawList = aeExtractProductArray(resp);
  try {
    const first = rawList && rawList[0];
    cashbackStore.data.firstProductKeys = (first && typeof first === 'object') ? Object.keys(first) : [];
    cashbackStore.save();
  } catch (e) { /* אבחון בלבד */ }
  return rawList.map(aeNormHotProduct).filter(p => p.id && p.url);
}
let tgDealRunning = false;
async function tgPostOneAutoDeal(opts) {
  const manual = !!(opts && opts.manual);
  const st = tgAutoDealState();
  tgDealSyncDay(st);
  if (!manual && !st.enabled) return { posted: 0, skipped: 'disabled' };
  if (!tgTokenSet()) return { posted: 0, skipped: 'tg_not_configured' };
  // מזהה קבוצה נדרש רק כשהיעד כולל את הקבוצה (1.11.4) — ביעד
  // 'subscribers' המבצעים הולכים למנויי הבוט בפרטי ואין צורך בקבוצה.
  const dealsTo = tgDealsTo();
  if (dealsTo !== 'subscribers' && !tgGroupId()) return { posted: 0, skipped: 'tg_no_group' };
  if (!aeConfigured()) return { posted: 0, skipped: 'ae_not_configured' };
  if (!manual) {
    // עצירת שבת (1.11.1): הטיק והמפרסם חולקים את אותו isShabbatPause,
    // כך שההתנהגות והסטטוס לעולם לא חלוקים. ידני — לא נחסם.
    if (isShabbatPause()) return { posted: 0, skipped: 'shabbat' };
    const hour = parseInt(israelParts(tgDealNow()).time.slice(0, 2), 10);
    if (!(hour >= st.startHour && hour < st.endHour)) return { posted: 0, skipped: 'quiet_hours' };
    if (st.dayCount >= st.dailyLimit) return { posted: 0, skipped: 'daily_limit' };
  }
  if (tgDealRunning) return { posted: 0, skipped: 'already_running' };
  tgDealRunning = true;
  try {
    const products = await aeFetchHotProducts();
    st.poolSize = products.length;
    const cutoff = tgDealNow() - TG_DEAL_REPOST_DAYS * 24 * 3600 * 1000;
    const recent = new Set(st.posted.filter(x => x && x.ts >= cutoff).map(x => String(x.id)));
    const cand = products.find(p => !recent.has(p.id));
    if (!cand) {
      try { cashbackStore.save(); } catch (_) {}
      return { posted: 0, skipped: 'no_new_products', poolSize: products.length };
    }
    let link;
    let pub;
    try {
      // 1.11.4: הפרסום עובר דרך tgPublishDeal — לפי יעד המבצעים
      // (מנויי הבוט בפרטי / הקבוצה / שניהם). המכסה היומית סופרת
      // סיבובי פרסום, לא נמענים.
      pub = await tgPublishDeal({ url: cand.url, title: cand.title, price: cand.priceText, image: cand.image, source: 'auto', productId: cand.id });
    } catch (e) {
      // 429 של טלגרם: עוצרים כאן. המוצר לא מסומן כפורסם, והטיק הבא ינסה שוב.
      if (/429|too many requests/i.test(String((e && e.message) || ''))) return { posted: 0, error: 'tg_rate_limited', poolSize: products.length };
      throw e;
    }
    link = pub.link;
    if (!pub.groupPosted && pub.subscriberSent === 0) {
      // שום יעד לא קיבל את המבצע: אין מנויים עדיין (יעד מנויים) — לא
      // מסמנים כפורסם ולא סופרים במכסה; ננסה שוב כשיירשם מנוי ראשון.
      if (pub.subscriberTotal === 0 && dealsTo !== 'group') return { posted: 0, skipped: 'no_subscribers', poolSize: products.length };
      return { posted: 0, error: 'tg_send_failed', poolSize: products.length };
    }
    st.posted.push({ id: cand.id, ts: tgDealNow() });
    st.posted = st.posted.filter(x => x && x.ts >= cutoff); // ניקוי היסטוריה ישנה מ־30 יום
    tgDealSyncDay(st);
    st.dayCount += 1;
    st.lastPost = { id: cand.id, ts: tgDealNow(), manual };
    try { cashbackStore.save(); } catch (_) {}
    return { posted: 1, productId: cand.id, link, poolSize: products.length, publish: pub };
  } finally {
    tgDealRunning = false;
  }
}
const tgAutoDealSched = { started: false, timer: null, nextTickAt: 0 };
// יעד המבצעים הנוכחי (1.11.4) — תמיד אחד מהערכים החוקיים.
function tgDealsTo() {
  const v = tgAutoDealState().dealsTo;
  return TG_DEALS_TO_VALUES.includes(v) ? v : 'group';
}
// תווית עברית ליעד המבצעים — לדף ההגדרות ולהודעות אישור.
function tgDealsToLabel(v) {
  const t = TG_DEALS_TO_VALUES.includes(v) ? v : tgDealsTo();
  if (t === 'group') return 'לקבוצה בלבד';
  if (t === 'both') return 'למנויי הבוט ולקבוצה';
  return 'למנויי הבוט בפרטי';
}
// שינוי יעד המבצעים מדף ההגדרות (1.11.4): ערך לא חוקי — מחזיר null
// ושום דבר לא נשמר (דף ההגדרות מציג שגיאה).
function tgAutoDealSetDealsTo(v) {
  const val = String(v || '').trim();
  if (!TG_DEALS_TO_VALUES.includes(val)) return null;
  const st = tgAutoDealState();
  st.dealsTo = val;
  try { cashbackStore.save(); } catch (_) {}
  return tgAutoDealStatusJson();
}
function tgAutoDealStatusJson() {
  const st = tgAutoDealState();
  return {
    enabled: st.enabled,
    dealsTo: tgDealsTo(),
    subscribers: tgSubscriberCount(),
    dailyLimit: st.dailyLimit,
    startHour: st.startHour,
    endHour: st.endHour,
    postedToday: tgDealSyncDay(st),
    poolSize: st.poolSize || 0,
    postedTotal: st.posted.length,
    groupKnown: !!tgGroupId(),
    tokenSet: tgTokenSet(),
    aeConfigured: aeConfigured(),
    lastTick: st.lastTick || 0,
    lastPost: st.lastPost || null,
    nextTickApprox: tgAutoDealSched.nextTickAt || 0,
    shabbatPause: !!st.shabbatPause,
    shabbat: tgShabbatStatusJson()
  };
}
function tgDealScheduleNext(delayMs) {
  if (tgAutoDealSched.timer) { clearTimeout(tgAutoDealSched.timer); tgAutoDealSched.timer = null; }
  if (!tgAutoDealSched.started) { tgAutoDealSched.nextTickAt = 0; return; }
  tgAutoDealSched.nextTickAt = Date.now() + delayMs;
  tgAutoDealSched.timer = setTimeout(() => { tgAutoDealSched.timer = null; tgAutoDealTick().catch(() => {}); }, delayMs);
  if (tgAutoDealSched.timer.unref) tgAutoDealSched.timer.unref();
}
async function tgAutoDealTick() {
  const st = tgAutoDealState();
  st.lastTick = tgDealNow();
  try {
    return await tgPostOneAutoDeal({ manual: false });
  } finally {
    tgDealScheduleNext(TG_DEAL_TICK_MS);
  }
}
function tgStartAutoDeals() {
  if (tgAutoDealSched.started) return tgAutoDealStatusJson();
  tgAutoDealSched.started = true;
  tgDealScheduleNext(TG_DEAL_FIRST_DELAY_MS);
  return tgAutoDealStatusJson();
}
function tgStopAutoDeals() {
  tgAutoDealSched.started = false;
  if (tgAutoDealSched.timer) { clearTimeout(tgAutoDealSched.timer); tgAutoDealSched.timer = null; }
  tgAutoDealSched.nextTickAt = 0;
  return tgAutoDealStatusJson();
}
function tgAutoDealSetEnabled(on) {
  const st = tgAutoDealState();
  st.enabled = !!on;
  try { cashbackStore.save(); } catch (_) {}
  return tgAutoDealStatusJson();
}
// שינוי המכסה היומית מדף ההגדרות (1.9.9): נחתך תמיד לטווח 1–24,
// ערך לא־מספרי נופל לברירת המחדל. נשמר ב־store כמו שאר המצב.
function tgAutoDealSetLimit(n) {
  const st = tgAutoDealState();
  let v = parseInt(n, 10);
  if (!isFinite(v)) v = TG_DEAL_DEFAULT_LIMIT;
  st.dailyLimit = Math.min(24, Math.max(1, v));
  try { cashbackStore.save(); } catch (_) {}
  return tgAutoDealStatusJson();
}
// שינוי שעות הפעילות מדף ההגדרות (1.10.3): התחלה 0–23, סיום 1–24
// (24 = חצות), וההתחלה חייבת להיות לפני הסיום. ערכים לא תקינים —
// מחזיר null ושום דבר לא נשמר (דף ההגדרות מציג שגיאה).
function tgAutoDealSetHours(start, end) {
  const s = parseInt(start, 10);
  const e = parseInt(end, 10);
  if (!isFinite(s) || !isFinite(e) || s < 0 || s > 23 || e < 1 || e > 24 || !(s < e)) return null;
  const st = tgAutoDealState();
  st.startHour = s;
  st.endHour = e;
  try { cashbackStore.save(); } catch (_) {}
  return tgAutoDealStatusJson();
}
// תווית שעה לתצוגה: 9 ← "09:00", 24 ← "24:00".
function tgHourLabel(h) { return String(h).padStart(2, '0') + ':00'; }
// הפעלה/כיבוי של עצירת השבת מדף ההגדרות (1.11.1): נשמר ב־store כמו
// שאר ההגדרות של המבצעים האוטומטיים.
function tgAutoDealSetShabbatPause(on) {
  const st = tgAutoDealState();
  st.shabbatPause = !!on;
  try { cashbackStore.save(); } catch (_) {}
  return tgAutoDealStatusJson();
}
// ---------- עצירת שבת אוטומטית למבצעים האוטומטיים (חדש ב־1.11.1) ----------
// דוד ביקש שהפרסום האוטומטי ייעצר מעצמו לקראת שבת: ההפסקה מתחילה
// שעתיים לפני הדלקת נרות ביום שישי ומסתיימת 45 דקות אחרי שקיעת
// מוצאי שבת (שעון ישראל). הדלקת נרות מחושבת כשקיעה − 30 דקות, לכן
// תחילת ההפסקה היא שקיעת יום שישי − 150 דקות. השקיעה מחושבת
// אסטרונומית לבני ברק (32.085, 34.835) בחישוב עצמאי ב־JS טהור, בלי
// תלויות ובלי קריאת רשת — כך שההפסקה עובדת גם בלי אינטרנט זמין
// לזמנים מבחוץ. הפרסום הידני (כפתור בדף ההגדרות) לא נחסם בשבת —
// רק המנוע האוטומטי נעצר, כפי שדוד ביקש.
const TG_SHABBAT_LAT = 32.085;   // בני ברק — קו רוחב
const TG_SHABBAT_LON = 34.835;   // בני ברק — קו אורך
const TG_SHABBAT_CANDLE_BEFORE_SUNSET_MIN = 30;  // הדלקת נרות = שקיעה − 30 דקות
const TG_SHABBAT_START_BEFORE_CANDLES_MIN = 120; // ההפסקה מתחילה שעתיים לפני הדלקת הנרות
const TG_SHABBAT_START_BEFORE_SUNSET_MIN = TG_SHABBAT_CANDLE_BEFORE_SUNSET_MIN + TG_SHABBAT_START_BEFORE_CANDLES_MIN; // 150
const TG_SHABBAT_END_AFTER_SUNSET_MIN = 45;      // מוצאי שבת = שקיעה + 45 דקות
// שקיעת החמה (חותמת זמן UTC) לתאריך לועזי נתון בבני ברק, בשיטת
// NOAA הקלאסית (Almanac for Computers, זווית שיא 90.833°). דיוק
// טיפוסי: כדקה–שתיים מול לוחות מפורסמים (אומת: 1.1.2027 → 16:47
// שעון ישראל, כשהלוחות אומרים 16:46; הדלקת נרות באותו יום 16:26).
function tgSunsetUtcMs(y, m, d) {
  const rad = Math.PI / 180;
  const N = Math.floor((275 * m) / 9) - Math.floor((m + 9) / 12) * (1 + Math.floor((y - 4 * Math.floor(y / 4) + 2) / 3)) + d - 30;
  const lngHour = TG_SHABBAT_LON / 15;
  const t = N + ((18 - lngHour) / 24);
  const M = (0.9856 * t) - 3.289;
  let L = M + (1.916 * Math.sin(M * rad)) + (0.020 * Math.sin(2 * M * rad)) + 282.634;
  L = ((L % 360) + 360) % 360;
  let RA = Math.atan(0.91764 * Math.tan(L * rad)) / rad;
  RA = ((RA % 360) + 360) % 360;
  RA += (Math.floor(L / 90) * 90) - (Math.floor(RA / 90) * 90);
  RA = RA / 15;
  const sinDec = 0.39782 * Math.sin(L * rad);
  const cosDec = Math.cos(Math.asin(sinDec));
  const cosH = (Math.cos(90.833 * rad) - (sinDec * Math.sin(TG_SHABBAT_LAT * rad))) / (cosDec * Math.cos(TG_SHABBAT_LAT * rad));
  if (!(cosH >= -1 && cosH <= 1)) return NaN;
  const H = Math.acos(cosH) / rad / 15;
  const T = H + RA - (0.06571 * t) - 6.622;
  let UT = T - lngHour;
  UT = ((UT % 24) + 24) % 24;
  return Date.UTC(y, m - 1, d) + Math.round(UT * 3600000);
}
// חלון השבת של השבוע שבו נופל ts: יום השבוע נקבע לפי התאריך
// הישראלי של ts (שישי = שישי של אותו שבוע; שבת = שישי של אתמול;
// ראשון–חמישי = שישי הקרוב, והבדיקה מול החלון מחזירה ממילא "לא
// בהפסקה" כי החלון עתידי). מחזיר { start, end, fridaySunset,
// saturdaySunset } כחותמות זמן.
function tgShabbatWindow(ts) {
  const dp = israelParts(ts).date.split('-');
  const dayMs = Date.UTC(Number(dp[0]), Number(dp[1]) - 1, Number(dp[2]));
  const dow = new Date(dayMs).getUTCDay(); // 0=ראשון … 5=שישי, 6=שבת (של התאריך עצמו)
  const friMs = dayMs + (5 - dow) * 86400000;
  const f = new Date(friMs);
  const fridaySunset = tgSunsetUtcMs(f.getUTCFullYear(), f.getUTCMonth() + 1, f.getUTCDate());
  const s = new Date(friMs + 86400000);
  const saturdaySunset = tgSunsetUtcMs(s.getUTCFullYear(), s.getUTCMonth() + 1, s.getUTCDate());
  return {
    fridaySunset, saturdaySunset,
    start: fridaySunset - TG_SHABBAT_START_BEFORE_SUNSET_MIN * 60000,
    end: saturdaySunset + TG_SHABBAT_END_AFTER_SUNSET_MIN * 60000
  };
}
// האם הרגע ts (או שעון המבצעים, tgDealNow) בתוך עצירת השבת?
// זו הפונקציה היחידה שהטיק, המפרסם והסטטוס שואלים — כדי שלא
// ייווצר מצב שהסטטוס אומר "בהפסקה" אבל הטיק מפרסם, או להפך.
function isShabbatPause(ts) {
  const st = tgAutoDealState();
  if (!st.shabbatPause) return false;
  const now = (typeof ts === 'number' && isFinite(ts)) ? ts : tgDealNow();
  const w = tgShabbatWindow(now);
  return now >= w.start && now < w.end;
}
// מצב עצירת השבת ל־telegram-status ולדף ההגדרות: הדגל, האם עכשיו
// בתוך ההפסקה, וגבולות החלון של השבוע הנוכחי.
function tgShabbatStatusJson() {
  const st = tgAutoDealState();
  const w = tgShabbatWindow(tgDealNow());
  return {
    enabled: !!st.shabbatPause,
    active: isShabbatPause(),
    start: w.start,
    end: w.end,
    fridaySunset: w.fridaySunset,
    saturdaySunset: w.saturdaySunset
  };
}
function tgAutoDealSkipHe(r) {
  if (r && r.error === 'tg_rate_limited') return 'טלגרם הגביל זמנית את השליחה (429). לא פורסם כלום — נסה שוב מאוחר יותר.';
  if (r && r.skipped === 'shabbat') return 'עכשיו בתוך עצירת השבת — הפרסום האוטומטי מושהה עד מוצאי שבת. (הפרסום הידני ממשיך לעבוד.)';
  const s = r && r.skipped;
  if (s === 'tg_not_configured') return 'הבוט לא מוגדר בשרת — חסר משתנה הסביבה TELEGRAM_BOT_TOKEN ב־Render.';
  if (s === 'tg_no_group') return 'לא ידוע מזהה הקבוצה — הוסף את הבוט לקבוצה ושלח בה הודעה, או הגדר TELEGRAM_GROUP_ID ב־Render.';
  if (s === 'ae_not_configured') return 'ה־API של AliExpress לא מוגדר בשרת (חסרים AE_APP_KEY / AE_APP_SECRET), ואין מאיפה למשוך מוצרים.';
  if (s === 'no_new_products') return 'כל המוצרים החמים במאגר כבר פורסמו ב־30 הימים האחרונים. נסה שוב מאוחר יותר.';
  if (s === 'no_subscribers') return 'אין עדיין מנויים בבוט — יעד המבצעים הוא מנויי הבוט, וצריך שמישהו יפתח שיחה עם הבוט וילחץ Start (או ישלח הודעה) קודם.';
  if (r && r.error === 'tg_send_failed') return 'השליחה נכשלה אצל כל היעדים. נסה שוב מאוחר יותר.';
  if (s === 'already_running') return 'פרסום אחר רץ ממש עכשיו — נסה שוב בעוד רגע.';
  return 'המבצע לא פורסם.';
}

const CB_ADMIN_HTML = `<!DOCTYPE html>
<html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ניהול קאשבק — דוד</title>
<style>
body{font-family:Arial,sans-serif;background:#121212;color:#F5F5F5;margin:16px;line-height:1.5}
h1{font-size:22px} h2{font-size:18px;margin-top:28px;color:#FFD54F}
input,textarea,button,select{font-size:16px;padding:8px;margin:4px 0;border-radius:8px;border:1px solid #444;background:#1E1E1E;color:#F5F5F5}
button{background:#2E7D32;border:none;cursor:pointer;padding:10px 16px}
button.gray{background:#37474F} button.gold{background:#8D6E00}
table{border-collapse:collapse;width:100%;margin-top:8px}
td,th{border:1px solid #444;padding:6px 8px;text-align:right}
.msg{color:#A5D6A7;white-space:pre-wrap}
.err{color:#EF9A9A}
.card{background:#1A1A1A;border:1px solid #333;border-radius:10px;padding:12px;margin-top:12px}
</style></head><body>
<h1>ניהול קאשבק 💸</h1>
<div class="card">
<label>קוד ניהול: <input type="password" id="admin" size="24"></label>
<button class="gray" onclick="saveAdmin()">שמור קוד</button>
<button onclick="loadData()">טען נתונים</button>
<div id="loginMsg" class="msg"></div>
</div>
<div class="card">
<h2>הגדרות</h2>
<label>אחוז החזר למשתמש מהעמלה: <input type="number" id="pct" min="0" max="100" step="1" size="5"> %</label><br>
<label>קישור שותפים לדוגמה (מ־AliExpress Portals):<br><input type="text" id="affLink" size="70" dir="ltr" style="width:98%"></label><br>
<label>שם פרמטר מעקב: <input type="text" id="trackParam" size="12" dir="ltr"> (ברירת מחדל af)</label><br>
<label>בונוס חבר מביא חבר: <input type="number" id="refBonus" min="0" max="100" step="1" size="5"> ₪ (משולם למפנה כשהחבר עושה קנייה ראשונה; 0 = כבוי)</label><br>
<label>מינימום משיכה: <input type="number" id="minWithdraw" min="0" max="10000" step="1" size="6"> ₪ (0 = אין מינימום; סכום המשיכה בדולרים מומר לפי השער)</label><br>
<label>שער דולר: <input type="number" id="usdRate" min="2" max="6" step="0.001" size="6"> ₪ לדולר אחד</label>
<p>הקישור והפרמטר נשמרים בשרת, וכל האפליקציות מושכות אותם לבד — כך החנות פתוחה אצל כל המשתמשים, לא רק בטלפון שלך.</p>
<button onclick="saveSettings()">שמור הגדרות</button>
<div id="settingsMsg" class="msg"></div>
</div>
<div class="card">
<h2>העלאת דוח עמלות (CSV מ־AliExpress Portals)</h2>
<p>עמודות צפויות: קוד משתמש (af), סכום קנייה, עמלה. שורות בלי קוד מוכר ידלגו.</p>
<input type="file" id="csvFile" accept=".csv,text/csv"><br>
<textarea id="csvText" rows="6" style="width:98%" placeholder="או הדבק כאן את תוכן ה־CSV"></textarea><br>
<button class="gold" onclick="importCsv()">ייבא וזכה משתמשים</button>
<div id="importMsg" class="msg"></div>
</div>
<div class="card">
<h2>זיכויים ממתינים</h2>
<div id="pendingCredits"></div>
<button onclick="approveAll()">אשר את כל הממתינים ← זמין</button>
<div id="approveMsg" class="msg"></div>
</div>
<div class="card">
<h2>בקשות משיכה ממתינות לתשלום</h2>
<div id="withdrawals"></div>
</div>
<div class="card">
<h2>משתמשים ויתרות</h2>
<div id="users"></div>
</div>
<script>
function adminCode(){ return localStorage.getItem('cbAdmin') || document.getElementById('admin').value; }
function saveAdmin(){ localStorage.setItem('cbAdmin', document.getElementById('admin').value); loadData(); }
function headers(){ return { 'Content-Type': 'application/json', 'x-cashback-admin': adminCode() }; }
async function api(method, path, body){
  const res = await fetch(path, { method, headers: headers(), body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(function(){ return {}; });
  if (!res.ok) throw new Error(json.error || ('שגיאה ' + res.status));
  return json;
}
function fmt(n){ return (Math.round(n * 100) / 100).toString(); }
async function loadData(){
  const msg = document.getElementById('loginMsg');
  try {
    const d = await api('GET', '/cashback/admin/data');
    msg.textContent = 'מחובר ✓';
    document.getElementById('pct').value = d.settings.cashbackPercent;
    document.getElementById('affLink').value = d.settings.affiliateLink || '';
    document.getElementById('trackParam').value = d.settings.trackingParam || 'af';
    document.getElementById('refBonus').value = (d.settings.referralBonusIls != null ? d.settings.referralBonusIls : 5);
    document.getElementById('minWithdraw').value = (d.settings.minWithdrawIls != null ? d.settings.minWithdrawIls : 50);
    document.getElementById('usdRate').value = (d.settings.usdIlsRate != null ? d.settings.usdIlsRate : 3.7);
    let h = '<table><tr><th>קוד</th><th>שם</th><th>טלפון</th><th>ממתין</th><th>זמין</th><th>שולם</th><th>בונוס (₪)</th><th>הופנה ע״י</th></tr>';
    d.users.forEach(function(u){ h += '<tr><td>' + u.code + '</td><td>' + u.name + '</td><td>' + u.phone + '</td><td>' + fmt(u.balances.pending) + '</td><td>' + fmt(u.balances.available) + '</td><td>' + fmt(u.balances.paidTotal) + '</td><td>' + fmt(u.bonusIls || 0) + '</td><td>' + (u.referredBy || '') + '</td></tr>'; });
    document.getElementById('users').innerHTML = h + '</table>';
    let pc = '<table><tr><th>קוד</th><th>שם</th><th>קנייה</th><th>עמלה</th><th>זיכוי</th></tr>';
    d.pendingCredits.forEach(function(c){ pc += '<tr><td>' + c.userCode + '</td><td>' + (c.userName || '') + '</td><td>' + fmt(c.orderAmount) + '</td><td>' + fmt(c.commission) + '</td><td>' + fmt(c.creditAmount) + '</td></tr>'; });
    document.getElementById('pendingCredits').innerHTML = d.pendingCredits.length ? pc + '</table>' : 'אין זיכויים ממתינים.';
    let w = '<table><tr><th>קוד</th><th>שם</th><th>טלפון</th><th>סכום ($)</th><th>בונוס (₪)</th><th>אמצעי</th><th></th></tr>';
    d.pendingWithdrawals.forEach(function(x){ w += '<tr><td>' + x.userCode + '</td><td>' + (x.userName || '') + '</td><td>' + (x.userPhone || '') + '</td><td>' + fmt(x.amount) + '</td><td>' + fmt(x.userBonusIls || 0) + '</td><td>' + x.method + '</td><td><button onclick="pay(\'' + x.id + '\')">סמן שולם</button></td></tr>'; });
    document.getElementById('withdrawals').innerHTML = d.pendingWithdrawals.length ? w + '</table>' : 'אין בקשות משיכה ממתינות.';
  } catch (e) { msg.innerHTML = '<span class="err">' + e.message + '</span>'; }
}
async function saveSettings(){
  const out = document.getElementById('settingsMsg');
  try {
    const r = await api('POST', '/cashback/admin/settings', { percent: Number(document.getElementById('pct').value), affiliateLink: document.getElementById('affLink').value.trim(), trackingParam: document.getElementById('trackParam').value.trim() || 'af', referralBonusIls: Number(document.getElementById('refBonus').value), minWithdrawIls: Number(document.getElementById('minWithdraw').value), usdIlsRate: Number(document.getElementById('usdRate').value) });
    document.getElementById('affLink').value = r.settings.affiliateLink || '';
    document.getElementById('trackParam').value = r.settings.trackingParam || 'af';
    out.textContent = 'נשמר ✓ — האפליקציות ימשכו את הקישור מהשרת.';
  }
  catch (e) { out.innerHTML = '<span class="err">' + e.message + '</span>'; }
}
async function importCsv(){
  const file = document.getElementById('csvFile').files[0];
  let text = document.getElementById('csvText').value;
  if (file) text = await file.text();
  const out = document.getElementById('importMsg');
  if (!text.trim()) { out.textContent = 'אין תוכן לייבוא'; return; }
  try {
    const r = await api('POST', '/cashback/admin/import', { csv: text });
    out.textContent = 'זוכו ' + r.credited + ' זיכויים, דולגו ' + r.skipped + ' שורות. סך עמלות: ' + fmt(r.totalCommission) + ', סך זיכויים: ' + fmt(r.totalCredit);
    loadData();
  } catch (e) { out.innerHTML = '<span class="err">' + e.message + '</span>'; }
}
async function approveAll(){
  try { const r = await api('POST', '/cashback/admin/approve', {}); document.getElementById('approveMsg').textContent = 'אושרו ' + r.count + ' זיכויים בסך ' + fmt(r.total); loadData(); }
  catch (e) { alert(e.message); }
}
async function pay(id){
  try { await api('POST', '/cashback/admin/pay', { withdrawalId: id }); loadData(); }
  catch (e) { alert(e.message); }
}
document.getElementById('admin').value = localStorage.getItem('cbAdmin') || '';
</script></body></html>`;

// ---------- דף הגדרות פשוט בלי JavaScript (חדש ב־1.9.2) ----------
// בדפדפן של דוד (שיאומי) ה־JavaScript של דף הניהול לא רץ, והכפתורים לא
// הגיבו בכלל. הדף הזה הוא טופס HTML רגיל: הדפדפן שולח, השרת שומר ומחזיר
// דף אישור — בלי שום script. הנתיבים: GET /cashback/setup (הטופס),
// POST /cashback/setup/save (השמירה, גוף x-www-form-urlencoded).
function cbEscapeHtml(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function readRawBody(req, maxBody) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > maxBody) { reject(new Error('too_large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function cbParseForm(raw) {
  const out = {};
  const params = new URLSearchParams(String(raw || ''));
  for (const [k, v] of params) out[k] = v;
  return out;
}
function cbSetupPageHtml(s) {
  return `<!DOCTYPE html>
<html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>הגדרות קאשבק — דוד</title>
<style>
body{font-family:Arial,sans-serif;background:#121212;color:#F5F5F5;margin:16px;line-height:1.6}
h1{font-size:22px}
.card{background:#1A1A1A;border:1px solid #333;border-radius:10px;padding:14px;margin-top:12px;max-width:640px}
label{display:block;margin-top:12px}
input{font-size:16px;padding:10px;margin-top:4px;border-radius:8px;border:1px solid #444;background:#1E1E1E;color:#F5F5F5;width:96%}
button{font-size:18px;background:#2E7D32;color:#F5F5F5;border:none;cursor:pointer;padding:12px 22px;border-radius:8px;margin-top:18px}
.small{color:#BDBDBD;font-size:14px}
</style></head><body>
<h1>הגדרות קאשבק 💸</h1>
<p>דף הגדרות פשוט: ממלאים את קוד הניהול ואת קישור השותפים מ־AliExpress,
לוחצים על כפתור השמירה בתחתית, ומקבלים אישור. שדה שמשאירים ריק לא משנה
את מה שכבר שמור.</p>
<div class="card">
<form method="POST" action="/cashback/setup/save">
<label>קוד ניהול:
<input type="password" name="adminCode" autocomplete="off">
</label>
<label>קישור שותפים לדוגמה (מ־AliExpress Portals):
<input type="text" name="affiliateLink" dir="ltr" value="${cbEscapeHtml(s.affiliateLink || '')}">
</label>
<label>שם פרמטר מעקב:
<input type="text" name="trackingParam" dir="ltr" value="${cbEscapeHtml(s.trackingParam || 'af')}">
</label>
<p class="small">הפרמטר הרשמי של AliExpress הוא af — לא חייבים לשנות.</p>
<label>אחוז החזר למשתמש מהעמלה (0–100):
<input type="number" name="percent" min="0" max="100" step="1" value="${cbEscapeHtml(s.cashbackPercent)}">
</label>
<label>בונוס חבר מביא חבר (₪):
<input type="number" name="referralBonus" min="0" max="100" step="1" value="${cbEscapeHtml(s.referralBonusIls)}">
</label>
<p class="small">הבונוס משולם פעם אחת למי שהביא חבר, כשהחבר עושה את הקנייה
הראשונה שלו. 0 = התוכנית כבויה. (כדי לכבות באמת צריך לכתוב 0 — שדה ריק
לא משנה כלום.)</p>
<button type="submit">שמור הגדרות</button>
</form>
</div>
<div class="card">
<h2 style="font-size:19px;margin-top:0">משיכה ומטבע 💸</h2>
<p>מינימום משיכה: משתמש יכול לבקש משיכה רק אם הסכום שווה לפחות
למינימום בשקלים. זיכויי הקניות נשמרים בדולרים, ולכן ההשוואה נעשית
אחרי המרה לפי שער הדולר שמוגדר כאן. 0 בשדה המינימום = אין מינימום בכלל.</p>
<p class="small">הערכים הנוכחיים: מינימום ₪${cbEscapeHtml(s.minWithdrawIls)} · שער: $1 = ₪${cbEscapeHtml(s.usdIlsRate)}.</p>
<form method="POST" action="/cashback/setup/withdraw-settings">
<label>קוד ניהול:
<input type="password" name="adminCode" autocomplete="off">
</label>
<label>מינימום משיכה (₪, 0–10000):
<input type="number" name="minWithdrawIls" min="0" max="10000" step="1" value="${cbEscapeHtml(s.minWithdrawIls)}">
</label>
<label>שער דולר (₪ לדולר אחד, 2–6):
<input type="number" name="usdIlsRate" min="2" max="6" step="0.001" value="${cbEscapeHtml(s.usdIlsRate)}">
</label>
<button type="submit">שמור הגדרות משיכה</button>
</form>
</div>
<div class="card">
<h2 style="font-size:19px;margin-top:0">סוכן AliExpress API 🤖</h2>
${aeConfigured()
    ? '<p>ה־API <b>מוגדר</b> ✓ — המפתחות נמצאים בשרת, והסנכרון יכול לרוץ.</p>'
    : '<p>ה־API <b>לא מוגדר</b> ✗ — חסרים משתני הסביבה AE_APP_KEY ו־AE_APP_SECRET ב־Render, והסנכרון לא ירוץ עד שיוגדרו.</p>'}
${(() => { const st = cbAeSyncState(); return st.lastSync ? '<p class="small">סנכרון אחרון: ' + cbEscapeHtml(new Date(st.lastSync).toLocaleString('he-IL')) + (st.lastResult ? ' — נמצאו ' + cbEscapeHtml(st.lastResult.fetched) + ' הזמנות, זוכו ' + cbEscapeHtml(st.lastResult.credited) + ', עודכנו ' + cbEscapeHtml(st.lastResult.updated) + ', הוסרו ' + cbEscapeHtml(st.lastResult.removed) + ', לא משויכות ' + cbEscapeHtml(st.lastResult.unmatched) + (st.lastResult.error ? ', שגיאה: ' + cbEscapeHtml(st.lastResult.error) : '') : '') + '</p>' : '<p class="small">עדיין לא רץ סנכרון.</p>'; })()}
<form method="POST" action="/cashback/setup/sync">
<label>קוד ניהול:
<input type="password" name="adminCode" autocomplete="off">
</label>
<button type="submit">סנכרן עכשיו מה־API</button>
</form>
<p class="small">הסנכרון מושך את הזמנות השותפים מ־30 הימים האחרונים ומזכה אוטומטית
משתמש שהקוד שלו (CB-xxxx) מופיע בהזמנה. הזמנות בלי קוד נשמרות ברשימת
הלא־משויכים בדף הניהול, לזיכוי ידני.</p>
<form method="POST" action="/cashback/setup/linktest">
<label>קוד ניהול:
<input type="password" name="adminCode" autocomplete="off">
</label>
<label>קישור מוצר לבדיקת יצירת קישור שותפים:
<input type="text" name="url" dir="ltr" placeholder="https://www.aliexpress.com/item/...">
</label>
<button type="submit">צור קישור שותפים (בדיקה)</button>
</form>
</div>
<div class="card">
<h2 style="font-size:19px;margin-top:0">בוט טלגרם 📣</h2>
${tgTokenSet()
    ? '<p>הבוט <b>מוגדר</b> ✓ — הטוקן נמצא בשרת.</p>'
    : '<p>הבוט <b>לא מוגדר</b> ✗ — חסר משתנה הסביבה TELEGRAM_BOT_TOKEN ב־Render.</p>'}
${(() => {
  const g = tgGroupId();
  const gs = tgGroupIdSource();
  const gLine = g
    ? '<p class="small">מזהה קבוצה: <span dir="ltr">' + cbEscapeHtml(g) + '</span> (' + (gs === 'env' ? 'ממשתנה סביבה' : 'נלכד מהקבוצה') + ')</p>'
    : '<p class="small">מזהה קבוצה: עדיין לא ידוע — הוסף את הבוט לקבוצה ושלח בה הודעה אחת, או הגדר TELEGRAM_GROUP_ID ב־Render.</p>';
  const oLine = tgOwnerId()
    ? '<p class="small">המזהה שלך: מוגדר ✓ (' + (tgOwnerIdSource() === 'env' ? 'ממשתנה סביבה' : 'נלכד מ־/start') + ')</p>'
    : '<p class="small">המזהה שלך: עדיין לא ידוע — שלח לבוט /start בצ\'אט פרטי, או הגדר TELEGRAM_OWNER_ID ב־Render.</p>';
  return gLine + oLine;
})()}
<p class="small">יעד המבצעים עכשיו: <b>${cbEscapeHtml(tgDealsToLabel())}</b> · מנויי הבוט: <b>${cbEscapeHtml(tgSubscriberCount())}</b> (משנים את היעד בכרטיס "מבצעים אוטומטיים" למטה)</p>
<form method="POST" action="/cashback/setup/tg-post">
<label>קוד ניהול:
<input type="password" name="adminCode" autocomplete="off">
</label>
<label>קישור מוצר ב־AliExpress:
<input type="text" name="url" dir="ltr" placeholder="https://www.aliexpress.com/item/...">
</label>
<label>שם המבצע (לא חובה):
<input type="text" name="title">
</label>
<label>מחיר (לא חובה, למשל $12.99):
<input type="text" name="price">
</label>
<button type="submit">פרסם מבצע</button>
</form>
<form method="POST" action="/cashback/setup/tg-test">
<label>קוד ניהול:
<input type="password" name="adminCode" autocomplete="off">
</label>
<button type="submit">שלח הודעת בדיקה לקבוצה</button>
</form>
<form method="POST" action="/cashback/setup/tg-test-owner">
<label>קוד ניהול:
<input type="password" name="adminCode" autocomplete="off">
</label>
<button type="submit">שלח התראת בדיקה אליי</button>
</form>
<form method="POST" action="/cashback/setup/tg-webhook">
<label>קוד ניהול:
<input type="password" name="adminCode" autocomplete="off">
</label>
<label>כתובת השרת (לחיבור ה־webhook):
<input type="text" name="baseUrl" dir="ltr" value="${cbEscapeHtml(process.env.RENDER_EXTERNAL_URL || '')}" placeholder="https://david-combined.onrender.com">
</label>
<button type="submit">חבר את ה־webhook לכתובת הזו</button>
</form>
<p class="small">ה־webhook נדרש כדי שהבוט יקבל את ההודעות שאתה שולח לו.
לוחצים עליו פעם אחת אחרי שמגדירים את הטוקן ב־Render.</p>
</div>
<div class="card">
<h2 style="font-size:19px;margin-top:0">מבצעים אוטומטיים 🤖</h2>
${(() => {
  const a = tgAutoDealStatusJson();
  const lines = [];
  lines.push('<p>הפרסום האוטומטי: ' + (a.enabled ? '<b>פעיל</b> ✓' : '<b>כבוי</b> ✗') + '</p>');
  lines.push('<p class="small">יעד המבצעים: <b>' + cbEscapeHtml(tgDealsToLabel(a.dealsTo)) + '</b></p>');
  lines.push('<p class="small">מנויי הבוט: ' + cbEscapeHtml(a.subscribers) + ' (כל מי שפתח שיחה עם הבוט מקבל את המבצעים בפרטי)</p>');
  lines.push('<p class="small">פורסמו היום: ' + cbEscapeHtml(a.postedToday) + ' מתוך ' + cbEscapeHtml(a.dailyLimit) + ' ביום</p>');
  lines.push('<p class="small">שעות פעילות: ' + cbEscapeHtml(tgHourLabel(a.startHour)) + '–' + cbEscapeHtml(tgHourLabel(a.endHour)) + ' (שעון ישראל)</p>');
  lines.push('<p class="small">גודל מאגר המוצרים החמים: ' + (a.poolSize ? cbEscapeHtml(a.poolSize) + ' מוצרים' : 'עדיין לא נמשך (יימשך בפרסום הראשון)') + '</p>');
  if (a.lastPost) lines.push('<p class="small">פרסום אחרון: ' + cbEscapeHtml(new Date(a.lastPost.ts).toLocaleString('he-IL')) + (a.lastPost.manual ? ' (ידני)' : ' (אוטומטי)') + '</p>');
  lines.push('<p class="small">עצירת שבת: ' + (a.shabbatPause ? '<b>פעילה</b> ✓ — הפרסום האוטומטי עוצר שעתיים לפני הדלקת נרות וחוזר 45 דקות אחרי שקיעת מוצאי שבת' : '<b>כבויה</b> ✗ — הפרסום האוטומטי לא נעצר בשבת') + '</p>');
  if (a.shabbat && a.shabbat.active) lines.push('<p class="small">⏸️ עכשיו בתוך עצירת השבת — הפרסום האוטומטי יחודש במוצאי שבת.</p>');
  if (!a.tokenSet) lines.push('<p class="small">⚠️ הבוט לא מוגדר (חסר TELEGRAM_BOT_TOKEN) — הפרסום לא ירוץ.</p>');
  else if (!a.groupKnown && a.dealsTo !== 'subscribers') lines.push('<p class="small">⚠️ מזהה הקבוצה עדיין לא ידוע — הפרסום לקבוצה יתחיל כשהקבוצה תהיה ידועה.</p>');
  else if (a.dealsTo !== 'group' && a.subscribers === 0) lines.push('<p class="small">⚠️ עדיין אין מנויים בבוט — המבצעים יתחילו להישלח כשמישהו יפתח שיחה עם הבוט וילחץ Start.</p>');
  if (!a.aeConfigured) lines.push('<p class="small">⚠️ ה־API של AliExpress לא מוגדר — אין מאיפה למשוך מוצרים.</p>');
  return lines.join('\n');
})()}
<form method="POST" action="/cashback/setup/autodeal-now">
<label>קוד ניהול:
<input type="password" name="adminCode" autocomplete="off">
</label>
<button type="submit">משוך ופרסם מבצע עכשיו</button>
</form>
<form method="POST" action="/cashback/setup/autodeal-toggle">
<label>קוד ניהול:
<input type="password" name="adminCode" autocomplete="off">
</label>
<input type="hidden" name="enabled" value="${tgAutoDealState().enabled ? '0' : '1'}">
<button type="submit">${tgAutoDealState().enabled ? 'כבה פרסום אוטומטי' : 'הפעל פרסום אוטומטי'}</button>
</form>
<form method="POST" action="/cashback/setup/autodeal-destination">
<label>קוד ניהול:
<input type="password" name="adminCode" autocomplete="off">
</label>
<label>לאן לשלוח את המבצעים (אוטומטיים וידניים):
<select name="dealsTo">
<option value="subscribers" ${tgDealsTo() === 'subscribers' ? 'selected' : ''}>למנויי הבוט בפרטי</option>
<option value="group" ${tgDealsTo() === 'group' ? 'selected' : ''}>לקבוצה בלבד (ברירת המחדל)</option>
<option value="both" ${tgDealsTo() === 'both' ? 'selected' : ''}>למנויי הבוט ולקבוצה</option>
</select>
</label>
<button type="submit">שמור יעד מבצעים</button>
</form>
<form method="POST" action="/cashback/setup/autodeal-limit">
<label>קוד ניהול:
<input type="password" name="adminCode" autocomplete="off">
</label>
<label>מבצעים ביום:
<input type="number" name="limit" min="1" max="24" value="${tgAutoDealState().dailyLimit}">
</label>
<button type="submit">שמור מכסה יומית</button>
</form>
<form method="POST" action="/cashback/setup/autodeal-hours">
<label>קוד ניהול:
<input type="password" name="adminCode" autocomplete="off">
</label>
<label>משעה:
<input type="number" name="startHour" min="0" max="23" value="${tgAutoDealState().startHour}">
</label>
<label>עד שעה (24 = חצות):
<input type="number" name="endHour" min="1" max="24" value="${tgAutoDealState().endHour}">
</label>
<button type="submit">שמור שעות פעילות</button>
</form>
<form method="POST" action="/cashback/setup/autodeal-shabbat">
<label>קוד ניהול:
<input type="password" name="adminCode" autocomplete="off">
</label>
<input type="hidden" name="enabled" value="${tgAutoDealState().shabbatPause ? '0' : '1'}">
<button type="submit">${tgAutoDealState().shabbatPause ? 'כבה עצירת שבת' : 'הפעל עצירת שבת'}</button>
</form>
<p class="small">איך זה עובד: הבוט מושך מוצרים חמים מ־AliExpress ומפרסם לבד
לפי יעד המבצעים שמוגדר למעלה (ברירת המחדל: לקבוצה — שם הקישורים נושאים
רק את מזהה השותפים שלך. ביעד מנויים: בפרטי לכל מנויי הבוט — כל מי שפתח
שיחה עם הבוט וקיבל מענה; מנוי מחובר מקבל קישור אישי עם הקאשבק שלו),
עד ${cbEscapeHtml(tgAutoDealState().dailyLimit)} מבצעים ביום, רק בין ${cbEscapeHtml(tgHourLabel(tgAutoDealState().startHour))} ל־${cbEscapeHtml(tgHourLabel(tgAutoDealState().endHour))}.
המכסה סופרת סיבובי פרסום, לא נמענים. אותו מוצר לא מתפרסם שוב תוך 30 יום.
הכפתור הידני מפרסם מיד מבצע אחד — גם מחוץ לשעות וגם כשהפרסום האוטומטי כבוי.
כשעצירת השבת פעילה (ברירת המחדל), הפרסום האוטומטי נעצר מעצמו שעתיים
לפני הדלקת נרות ביום שישי וחוזר 45 דקות אחרי שקיעת מוצאי שבת —
גם אז הכפתור הידני ממשיך לעבוד.</p>
</div>
<div class="card">
<h2 style="font-size:19px;margin-top:0">קישור ההזמנה הראשי שלי 🔗</h2>
<p>קישור אישי שלך לשליחה לחברים: מי שנרשם דרכו וקונה פעם ראשונה —
מזכה אותך בבונוס "חבר מביא חבר".</p>
<p class="small">⏳ שים לב, תנאי הבונוס: הקישור תקף ל־3 ימים בלבד מרגע
היצירה. חבר שלא נרשם תוך 3 ימים — לא תקבל עליו בונוס. כשתרצה לשלוח
שוב, צור כאן קישור חדש.</p>
<form method="POST" action="/cashback/setup/my-invite-link">
<label>קוד ניהול:
<input type="password" name="adminCode" autocomplete="off">
</label>
<button type="submit">צור את קישור ההזמנה שלי</button>
</form>
</div>
</body></html>`;
}
function cbTgResultHtml(ok, title, innerHtml) {
  return `<!DOCTYPE html>
<html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${cbEscapeHtml(title)} — קאשבק</title>
<style>
body{font-family:Arial,sans-serif;background:#121212;color:#F5F5F5;margin:16px;line-height:1.6}
.ok{color:#A5D6A7;font-size:24px}.err{color:#EF9A9A;font-size:22px}
.card{background:#1A1A1A;border:1px solid #333;border-radius:10px;padding:14px;margin-top:12px;max-width:640px;word-break:break-all}
a{color:#FFD54F}
</style></head><body>
<p class="${ok ? 'ok' : 'err'}">${cbEscapeHtml(title)}</p>
<div class="card">${innerHtml}</div>
<p><a href="/cashback/setup">חזרה לטופס ההגדרות</a></p>
</body></html>`;
}
function cbSetupSyncResultHtml(r) {
  const err = r.error ? '<p class="err">הסנכרון לא הצליח: ' + cbEscapeHtml(r.error === 'not_configured' ? 'ה־API לא מוגדר בשרת (חסרים AE_APP_KEY / AE_APP_SECRET)' : r.error) + '</p>' : '';
  return `<!DOCTYPE html>
<html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>תוצאת סנכרון — קאשבק</title>
<style>
body{font-family:Arial,sans-serif;background:#121212;color:#F5F5F5;margin:16px;line-height:1.6}
.ok{color:#A5D6A7;font-size:24px}.err{color:#EF9A9A;font-size:20px}
.card{background:#1A1A1A;border:1px solid #333;border-radius:10px;padding:14px;margin-top:12px;max-width:640px}
a{color:#FFD54F}
</style></head><body>
<p class="ok">סנכרון הסתיים</p>
${err}
<div class="card">
<p>הזמנות שנמצאו: ${cbEscapeHtml(r.fetched)}</p>
<p>זיכויים חדשים: ${cbEscapeHtml(r.credited)}</p>
<p>זיכויים שעברו לזמין (הזמנה הושלמה): ${cbEscapeHtml(r.updated)}</p>
<p>זיכויים שהוסרו (הזמנה בוטלה/הוחזרה): ${cbEscapeHtml(r.removed)}</p>
<p>הזמנות בלי שיוך למשתמש: ${cbEscapeHtml(r.unmatched)}</p>
</div>
<p><a href="/cashback/setup">חזרה לטופס ההגדרות</a></p>
</body></html>`;
}
function cbSetupLinkResultHtml(link, errMsg) {
  return `<!DOCTYPE html>
<html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>קישור שותפים — קאשבק</title>
<style>
body{font-family:Arial,sans-serif;background:#121212;color:#F5F5F5;margin:16px;line-height:1.6}
.ok{color:#A5D6A7;font-size:24px}.err{color:#EF9A9A;font-size:20px}
.card{background:#1A1A1A;border:1px solid #333;border-radius:10px;padding:14px;margin-top:12px;max-width:640px;word-break:break-all}
a{color:#FFD54F}
</style></head><body>
${errMsg ? '<p class="err">יצירת הקישור לא הצליחה</p><div class="card"><p>' + cbEscapeHtml(errMsg) + '</p></div>'
    : '<p class="ok">הקישור נוצר ✓</p><div class="card"><p dir="ltr">' + cbEscapeHtml(link) + '</p></div>'}
<p><a href="/cashback/setup">חזרה לטופס ההגדרות</a></p>
</body></html>`;
}
function cbSetupSavedHtml(s) {
  const link = String(s.affiliateLink || '').trim();
  return `<!DOCTYPE html>
<html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>נשמר — הגדרות קאשבק</title>
<style>
body{font-family:Arial,sans-serif;background:#121212;color:#F5F5F5;margin:16px;line-height:1.6}
.ok{color:#A5D6A7;font-size:24px}
.card{background:#1A1A1A;border:1px solid #333;border-radius:10px;padding:14px;margin-top:12px;max-width:640px;word-break:break-all}
a{color:#FFD54F}
</style></head><body>
<p class="ok">נשמר ✓</p>
<div class="card">
<p>קישור השותפים שנשמר:<br><span dir="ltr">${link ? cbEscapeHtml(link) : '(עדיין לא הוגדר קישור)'}</span></p>
<p>אחוז החזר למשתמש: ${cbEscapeHtml(s.cashbackPercent)}%</p>
<p>בונוס חבר מביא חבר: ₪${cbEscapeHtml(s.referralBonusIls)}${s.referralBonusIls > 0 ? '' : ' (התוכנית כבויה)'}</p>
<p>שם פרמטר מעקב: <span dir="ltr">${cbEscapeHtml(s.trackingParam)}</span></p>
</div>
<p><a href="/cashback/setup">חזרה לטופס ההגדרות</a></p>
</body></html>`;
}
function cbSetupErrorHtml(title, msg) {
  return `<!DOCTYPE html>
<html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${cbEscapeHtml(title)} — הגדרות קאשבק</title>
<style>
body{font-family:Arial,sans-serif;background:#121212;color:#F5F5F5;margin:16px;line-height:1.6}
.err{color:#EF9A9A;font-size:22px}
a{color:#FFD54F}
</style></head><body>
<p class="err">${cbEscapeHtml(title)}</p>
<p>${cbEscapeHtml(msg)}</p>
<p><a href="/cashback/setup">חזרה לטופס ההגדרות</a></p>
</body></html>`;
}
// ---------- דף הצטרפות ציבורי מקישור הזמנה (חדש ב־1.10.4) ----------
// GET /cashback/join?ref&exp&sig — דף HTML ציבורי בעברית, בלי JavaScript.
// קישור תקף: טופס הרשמה עם ref/exp/sig נסתרים (החתימה נבדקת שוב בשרת
// בעת ההרשמה עצמה). קישור פג/מזויף/קוד לא קיים: הודעה ברורה שהבונוס
// פג, וטופס הרשמה רגיל בלי שדות נסתרים — ההרשמה תמיד אפשרית.
function cbJoinPageHtml(o) {
  const hidden = o.valid
    ? '<input type="hidden" name="ref" value="' + cbEscapeHtml(o.ref) + '">\n<input type="hidden" name="exp" value="' + cbEscapeHtml(o.exp) + '">\n<input type="hidden" name="sig" value="' + cbEscapeHtml(o.sig) + '">'
    : '';
  const head = o.valid
    ? '<h1>הוזמנת להצטרף ל־Cash Me Back 🎁</h1>\n'
      + '<p>חבר הזמין אותך — נרשמים עכשיו ומקבלים קאשבק על קניות ב־AliExpress</p>\n'
      + '<p>קוד המזמין: <b dir="ltr">' + cbEscapeHtml(o.ref) + '</b></p>\n'
      + '<p>⏳ קישור זה תקף להצטרפות עם בונוס עד ' + cbEscapeHtml(cbInviteExpiryHe(o.exp)) + '</p>\n'
      + '<p class="small">תנאי הבונוס: קישור ההזמנה תקף ל־3 ימים בלבד מהיום שבו הוא נוצר. '
      + 'אם נרשמים דרכו בתוך 3 הימים — החבר שהזמין אותך יקבל את בונוס "חבר מביא חבר" '
      + 'כשתעשה את הקנייה הראשונה שלך. אחרי 3 ימים הקישור כבר לא נותן בונוס.</p>'
    : '<h1>הצטרפות ל־Cash Me Back 💸</h1>\n'
      + '<p class="warn">⌛ הקישור לבונוס פג תוקף — עדיין אפשר להירשם רגיל</p>\n'
      + '<p class="small">קישור הזמנה תקף לבונוס רק 3 ימים מהיום שבו הוא נוצר, והקישור '
      + 'שהגעת דרכו כבר לא בתוקף (או שהקוד לא נמצא). ההרשמה כאן היא הרשמה רגילה, '
      + 'בלי בונוס למזמין. אם חשוב לך הבונוס — בקש מהחבר קישור הזמנה חדש.</p>';
  return `<!DOCTYPE html>
<html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>הצטרפות ל־Cash Me Back</title>
<style>
body{font-family:Arial,sans-serif;background:#121212;color:#F5F5F5;margin:16px;line-height:1.6}
h1{font-size:24px}
.card{background:#1A1A1A;border:1px solid #333;border-radius:10px;padding:14px;margin-top:12px;max-width:640px}
label{display:block;margin-top:12px}
input{font-size:16px;padding:10px;margin-top:4px;border-radius:8px;border:1px solid #444;background:#1E1E1E;color:#F5F5F5;width:96%}
button{font-size:18px;background:#2E7D32;color:#F5F5F5;border:none;cursor:pointer;padding:12px 22px;border-radius:8px;margin-top:18px}
.small{color:#BDBDBD;font-size:14px}
.warn{color:#FFD54F;font-size:18px}
</style></head><body>
${head}
<div class="card">
<form method="POST" action="/cashback/register">
${hidden}
<label>שם:
<input type="text" name="name" autocomplete="name">
</label>
<label>מספר טלפון:
<input type="tel" name="phone" dir="ltr" autocomplete="tel" placeholder="05x-xxxxxxx">
</label>
<button type="submit">הצטרפות</button>
</form>
</div>
</body></html>`;
}
// דף תוצאה להרשמה שבאה מטופס HTML (דף ההצטרפות) — הצלחה או שגיאה.
function cbJoinResultHtml(ok, title, innerHtml) {
  return `<!DOCTYPE html>
<html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${cbEscapeHtml(title)} — Cash Me Back</title>
<style>
body{font-family:Arial,sans-serif;background:#121212;color:#F5F5F5;margin:16px;line-height:1.6}
.ok{color:#A5D6A7;font-size:24px}.err{color:#EF9A9A;font-size:22px}
.card{background:#1A1A1A;border:1px solid #333;border-radius:10px;padding:14px;margin-top:12px;max-width:640px;word-break:break-all}
.bigcode{font-size:34px;font-weight:bold;letter-spacing:1px;margin:4px 0}
.btn{display:inline-block;background:#2E7D32;color:#fff;text-decoration:none;font-size:18px;padding:12px 22px;border-radius:8px;margin:4px 0}
.btn.alt{background:#1565C0}
</style></head><body>
<p class="${ok ? 'ok' : 'err'}">${cbEscapeHtml(title)}</p>
<div class="card">${innerHtml}</div>
</body></html>`;
}
// תוכן דף ההצלחה של הרשמה מדף ההצטרפות (חדש ב־1.11.5): הקוד האישי
// בגדול, שורת הסבר, וכפתורי המשך — לבוט בטלגרם (קישור עומק עם
// הקוד: בבוט לוחצים "התחל" והחשבון מתחבר לבד) ולקבוצת המבצעים
// (רק כשלמזהה הקבוצה יש קישור ציבורי). בלי שם־משתמש־בוט מוגדר
// בתצורה — כפתור הבוט מצביע על קישור הבוט הרגיל, וההסבר אומר
// לשלוח לבוט את הקוד.
function cbJoinSuccessHtml(u) {
  const startLink = tgBotStartLink(u.code);
  const botHref = startLink || 'https://t.me/AvrahamCashbackBot';
  const botNote = startLink
    ? 'בבוט לוחצים "התחל" והחשבון מתחבר לבד — בלי להקליד את הקוד.'
    : 'בבוט שלח את הקוד האישי שלך כדי לחבר את החשבון.';
  let h = '<p>הקוד האישי שלך:</p>'
    + '<p class="bigcode" dir="ltr">' + cbEscapeHtml(u.code) + '</p>'
    + '<p>' + botNote + '</p>'
    + '<p><a class="btn" href="' + cbEscapeHtml(botHref) + '">המשך לבוט בטלגרם 🤖</a></p>';
  const groupLink = tgGroupPublicLink();
  if (groupLink) {
    h += '<p><a class="btn alt" href="' + cbEscapeHtml(groupLink) + '">הצטרף לקבוצת המבצעים 📣</a></p>';
  }
  h += '<p>אפשר גם באפליקציה: פתח את אפליקציית Cash Me Back והירשם בה עם אותו מספר טלפון — תקבל את אותו קוד, והקאשבק יתחיל להיצבר לך.</p>';
  if (u.referredBy) {
    h += '<p>הצטרפת דרך חבר (<b dir="ltr">' + cbEscapeHtml(u.referredBy) + '</b>) — הבונוס שלו יתקבל כשתעשה את הקנייה הראשונה שלך 🎁</p>';
  }
  return h;
}
// דף התוצאה של "קישור ההזמנה הראשי שלי" מדף ההגדרות (1.10.4): הקישור
// כטקסט פשוט לבחירה והעתקה, תאריך התוקף, ותנאי 3 הימים — כתוב ברור.
function cbInviteLinkResultHtml(owner, link) {
  return `<!DOCTYPE html>
<html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>קישור ההזמנה שלי — קאשבק</title>
<style>
body{font-family:Arial,sans-serif;background:#121212;color:#F5F5F5;margin:16px;line-height:1.6}
.ok{color:#A5D6A7;font-size:24px}
.card{background:#1A1A1A;border:1px solid #333;border-radius:10px;padding:14px;margin-top:12px;max-width:640px;word-break:break-all}
.small{color:#BDBDBD;font-size:14px}
a{color:#FFD54F}
</style></head><body>
<p class="ok">קישור ההזמנה שלך מוכן ✓</p>
<div class="card">
<p>הקישור האישי שלך (של <b dir="ltr">${cbEscapeHtml(owner.code)}</b>) — בחר, העתק ושלח לחברים:</p>
<p dir="ltr">${cbEscapeHtml(link.url)}</p>
<p>⏳ הקישור תקף להצטרפות עם בונוס עד ${cbEscapeHtml(cbInviteExpiryHe(link.expiresAt))}</p>
<p class="small">תנאי הבונוס, כתוב ברור: הקישור תקף ל־3 ימים בלבד. חבר שנרשם
דרך הקישור בתוך 3 הימים יזכה אותך בבונוס "חבר מביא חבר" כשייעשה את
הקנייה הראשונה שלו. אחרי 3 ימים הקישור כבר לא נותן בונוס — כשתרצה
לשלוח שוב, צור כאן קישור חדש.</p>
</div>
<p><a href="/cashback/setup">חזרה לטופס ההגדרות</a></p>
</body></html>`;
}

async function handleCashback(req, res, url) {
  const p = url.pathname;
  try {
    if (req.method === 'GET' && p === '/cashback/ping') {
      return sendJson(res, 200, { ok: true, cashback: 'ok' });
    }

    // תצורה ציבורית לקריאה בלבד: קישור השותפים של דוד (מההגדרות בשרת) + שם
    // פרמטר המעקב. האפליקציה מושכת את זה כדי שכל משתמש יקבל את הקישור.
    if (req.method === 'GET' && p === '/cashback/config') {
      return sendJson(res, 200, Object.assign({ ok: true }, cbPublicConfig()));
    }

    // קישור הזמנה אישי חתום (1.10.4) — הזדהות בדיוק כמו /cashback/me:
    // code+token ב־query (האפליקציה שומרת קוד+טוקן מההרשמה, לא טלפון).
    // מחזיר { url, expiresAt } — הקישור תקף ל־3 ימים בלבד. זיהוי שגוי → 401.
    if (req.method === 'GET' && p === '/cashback/invite-link') {
      const u = cbAuth(url.searchParams.get('code'), url.searchParams.get('token'));
      if (!u) return sendJson(res, 401, { error: 'התחברות לא תקינה — צריך קוד וטוקן של משתמש רשום' });
      const link = cbMakeInviteLink(req, u.code);
      return sendJson(res, 200, { ok: true, url: link.url, expiresAt: link.expiresAt, validDays: CB_INVITE_VALID_DAYS });
    }

    // דף הצטרפות ציבורי מקישור הזמנה (1.10.4) — תמיד 200, גם לקלט פגום:
    // קישור תקף → טופס עם מפנה; פג/מזויף/לא מוכר → הודעת "פג תוקף" וטופס רגיל.
    if (req.method === 'GET' && p === '/cashback/join') {
      const ref = url.searchParams.get('ref') || '';
      const exp = url.searchParams.get('exp') || '';
      const sig = url.searchParams.get('sig') || '';
      const valid = cbInviteCheck(ref, exp, sig);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(cbJoinPageHtml({ valid, ref: cbNormCode(ref), exp, sig }));
    }

    // מצב סוכן ה־API (1.9.3) — לניהול בלבד. לעולם לא כולל את הסוד.
    if (req.method === 'GET' && p === '/cashback/api-status') {
      if (!cbAdminOk(req, null, url)) return sendJson(res, 403, { error: 'קוד ניהול שגוי' });
      return sendJson(res, 200, cbAeStatusJson());
    }

    // מצב בוט הטלגרם (1.9.4) — לניהול בלבד. לעולם לא כולל את הטוקן.
    if (req.method === 'GET' && p === '/cashback/telegram-status') {
      if (!cbAdminOk(req, null, url)) return sendJson(res, 403, { error: 'קוד ניהול שגוי' });
      return sendJson(res, 200, Object.assign(tgStatusJson(), { autoDeals: tgAutoDealStatusJson(), lastDealDiag: tgLastDealDiag(), firstProductKeys: tgFirstProductKeys(), groupJoins: await tgGroupJoinsStatusJsonAsync() }));
    }

    if (req.method === 'GET' && p === '/cashback/admin') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(CB_ADMIN_HTML);
    }

    // דף הגדרות פשוט בלי JavaScript (1.9.2) — טופס HTML רגיל, לא נוגע בדף הניהול.
    if (req.method === 'GET' && p === '/cashback/setup') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(cbSetupPageHtml(cbSettings()));
    }

    if (req.method === 'POST' && p === '/cashback/setup/save') {
      const form = cbParseForm(await readRawBody(req, MAX_BODY_CASHBACK));
      if (!cbAdminOk(req, { adminCode: form.adminCode }, url)) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupErrorHtml('קוד ניהול שגוי', 'הקוד שהוקלד לא נכון, וההגדרות לא השתנו.'));
      }
      const s = cbSettings();
      // אותה ולידציה של /cashback/admin/settings, אבל מעדכנים רק שדות
      // שנשלחו ולא ריקים — שדה ריק בטופס לא מוחק ערך שכבר שמור.
      const link = String(form.affiliateLink || '').trim();
      if (link) {
        if (!/^https?:\/\//i.test(link) || link.length > 2000) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(cbSetupErrorHtml('קישור לא תקין', 'קישור השותפים צריך להתחיל ב־http. ההגדרות לא השתנו.'));
        }
        s.affiliateLink = link;
      }
      const tp = String(form.trackingParam || '').trim();
      if (tp) {
        if (!/^[A-Za-z0-9_\-]{1,30}$/.test(tp)) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(cbSetupErrorHtml('שם פרמטר לא תקין', 'שם פרמטר המעקב יכול להכיל רק אותיות באנגלית, ספרות, קו תחתון ומקף. ההגדרות לא השתנו.'));
        }
        s.trackingParam = tp;
      }
      const pctRaw = String(form.percent || '').trim();
      if (pctRaw) {
        const pct = Number(pctRaw);
        if (isNaN(pct) || pct < 0 || pct > 100) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(cbSetupErrorHtml('אחוז לא תקין', 'אחוז ההחזר צריך להיות מספר בין 0 ל־100. ההגדרות לא השתנו.'));
        }
        s.cashbackPercent = pct;
      }
      // בונוס "חבר מביא חבר" (1.10.0): שדה לא ריק מתעדכן (גם 0 — כיבוי
      // התוכנית), שדה ריק לא משנה את השמור, כמו שאר השדות בטופס.
      const refRaw = String(form.referralBonus || '').trim();
      if (refRaw) {
        const rb = Number(refRaw);
        if (isNaN(rb) || rb < 0 || rb > 100) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(cbSetupErrorHtml('בונוס לא תקין', 'בונוס חבר מביא חבר צריך להיות מספר בין 0 ל־100 שקלים. ההגדרות לא השתנו.'));
        }
        s.referralBonusIls = rb;
      }
      cashbackStore.save();
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(cbSetupSavedHtml(s));
    }

    // סנכרון ידני מה־API דרך טופס בלי JavaScript (1.9.3)
    if (req.method === 'POST' && p === '/cashback/setup/sync') {
      const form = cbParseForm(await readRawBody(req, MAX_BODY_CASHBACK));
      if (!cbAdminOk(req, { adminCode: form.adminCode }, url)) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupErrorHtml('קוד ניהול שגוי', 'הקוד שהוקלד לא נכון, והסנכרון לא רץ.'));
      }
      const result = await aeSyncOrders();
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(cbSetupSyncResultHtml(result));
    }

    // בדיקת יצירת קישור שותפים דרך ה־API, בטופס בלי JavaScript (1.9.3)
    if (req.method === 'POST' && p === '/cashback/setup/linktest') {
      const form = cbParseForm(await readRawBody(req, MAX_BODY_CASHBACK));
      if (!cbAdminOk(req, { adminCode: form.adminCode }, url)) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupErrorHtml('קוד ניהול שגוי', 'הקוד שהוקלד לא נכון.'));
      }
      const linkUrl = String(form.url || '').trim();
      if (!/^https?:\/\//i.test(linkUrl) || linkUrl.length > 2000) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupLinkResultHtml('', 'הקישור לא תקין — צריך להתחיל ב־http.'));
      }
      try {
        const link = await aeGenerateLink(linkUrl);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupLinkResultHtml(link, link ? '' : 'ה־API לא החזיר קישור. ייתכן שה־API לא מוגדר או שהקישור לא נתמך.'));
      } catch (e) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupLinkResultHtml('', String(e.code || e.message || 'ae_error') === 'ae_not_configured' ? 'ה־API לא מוגדר בשרת (חסרים AE_APP_KEY / AE_APP_SECRET).' : String(e.message || 'ae_error').slice(0, 200)));
      }
    }

    // פרסום מבצע בקבוצת הטלגרם דרך טופס בלי JavaScript (1.9.4)
    if (req.method === 'POST' && p === '/cashback/setup/tg-post') {
      const form = cbParseForm(await readRawBody(req, MAX_BODY_CASHBACK));
      if (!cbAdminOk(req, { adminCode: form.adminCode }, url)) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupErrorHtml('קוד ניהול שגוי', 'הקוד שהוקלד לא נכון, והמבצע לא פורסם.'));
      }
      const dealUrl = String(form.url || '').trim();
      if (!/^https?:\/\//i.test(dealUrl) || dealUrl.length > 2000) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbTgResultHtml(false, 'הקישור לא תקין', '<p>קישור המוצר צריך להתחיל ב־http. המבצע לא פורסם.</p>'));
      }
      try {
        // 1.11.4: הפרסום עובר דרך tgPublishDeal — לפי יעד המבצעים.
        const pub = await tgPublishDeal({ url: dealUrl, title: cleanText(form.title, 120), price: cleanText(form.price, 40) });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        const detail = tgPublishResultDetail(pub);
        return res.end(cbTgResultHtml(true, tgPublishResultTitle(pub), (detail ? '<p>' + cbEscapeHtml(detail) + '</p>' : '') + '<p>הקישור שפורסם:</p><p dir="ltr">' + cbEscapeHtml(pub.link) + '</p>'));
      } catch (e) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbTgResultHtml(false, 'הפרסום לא הצליח', '<p>' + cbEscapeHtml(tgErrorHe(e)) + '</p>'));
      }
    }

    // הודעת בדיקה לקבוצת הטלגרם, בטופס בלי JavaScript (1.9.4)
    if (req.method === 'POST' && p === '/cashback/setup/tg-test') {
      const form = cbParseForm(await readRawBody(req, MAX_BODY_CASHBACK));
      if (!cbAdminOk(req, { adminCode: form.adminCode }, url)) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupErrorHtml('קוד ניהול שגוי', 'הקוד שהוקלד לא נכון.'));
      }
      try {
        if (!tgTokenSet()) { const e = new Error('tg_not_configured'); e.code = 'tg_not_configured'; throw e; }
        const g = tgGroupId();
        if (!g) { const e = new Error('tg_no_group'); e.code = 'tg_no_group'; throw e; }
        await tgSend(g, '💸 הודעת בדיקה מקאשבק של דוד — הבוט מחובר לקבוצה ✓');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbTgResultHtml(true, 'הודעת הבדיקה נשלחה לקבוצה ✓', '<p>בדוק בקבוצה שההודעה הגיעה.</p>'));
      } catch (e) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbTgResultHtml(false, 'השליחה לא הצליחה', '<p>' + cbEscapeHtml(tgErrorHe(e)) + '</p>'));
      }
    }

    // התראת בדיקה פרטית לדוד, בטופס בלי JavaScript (1.9.4)
    if (req.method === 'POST' && p === '/cashback/setup/tg-test-owner') {
      const form = cbParseForm(await readRawBody(req, MAX_BODY_CASHBACK));
      if (!cbAdminOk(req, { adminCode: form.adminCode }, url)) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupErrorHtml('קוד ניהול שגוי', 'הקוד שהוקלד לא נכון.'));
      }
      try {
        if (!tgTokenSet()) { const e = new Error('tg_not_configured'); e.code = 'tg_not_configured'; throw e; }
        if (!tgOwnerId()) { const e = new Error('tg_no_owner'); e.code = 'tg_no_owner'; throw e; }
        const sent = await tgNotifyOwner('🔔 התראת בדיקה מקאשבק של דוד — ההתראות הפרטיות עובדות ✓');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(sent
          ? cbTgResultHtml(true, 'התראת הבדיקה נשלחה אליך ✓', '<p>בדוק בצ\'אט הפרטי עם הבוט שההתראה הגיעה.</p>')
          : cbTgResultHtml(false, 'השליחה לא הצליחה', '<p>טלגרם לא קיבל את ההודעה. בדוק שהתחלת שיחה עם הבוט (לחצת /start).</p>'));
      } catch (e) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbTgResultHtml(false, 'השליחה לא הצליחה', '<p>' + cbEscapeHtml(tgErrorHe(e)) + '</p>'));
      }
    }

    // חיבור ה־webhook של הבוט לשרת הזה, בטופס בלי JavaScript (1.9.4)
    if (req.method === 'POST' && p === '/cashback/setup/tg-webhook') {
      const form = cbParseForm(await readRawBody(req, MAX_BODY_CASHBACK));
      if (!cbAdminOk(req, { adminCode: form.adminCode }, url)) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupErrorHtml('קוד ניהול שגוי', 'הקוד שהוקלד לא נכון.'));
      }
      const base = String(form.baseUrl || process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
      if (!/^https:\/\//i.test(base) || base.length > 300) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbTgResultHtml(false, 'כתובת לא תקינה', '<p>כתובת השרת צריכה להתחיל ב־https. ה־webhook לא חובר.</p>'));
      }
      try {
        await tgCall('setWebhook', { url: base + '/telegram/webhook', drop_pending_updates: false, allowed_updates: TG_ALLOWED_UPDATES });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbTgResultHtml(true, 'ה־webhook חובר ✓', '<p>הבוט יקבל מעכשיו את ההודעות שתשלח לו. הכתובת שנרשמה:</p><p dir="ltr">' + cbEscapeHtml(base + '/telegram/webhook') + '</p>'));
      } catch (e) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbTgResultHtml(false, 'חיבור ה־webhook לא הצליח', '<p>' + cbEscapeHtml(tgErrorHe(e)) + '</p>'));
      }
    }

    // מבצעים אוטומטיים: משיכה ופרסום ידני מיידי של מבצע חם (1.9.8)
    if (req.method === 'POST' && p === '/cashback/setup/autodeal-now') {
      const form = cbParseForm(await readRawBody(req, MAX_BODY_CASHBACK));
      if (!cbAdminOk(req, { adminCode: form.adminCode }, url)) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupErrorHtml('קוד ניהול שגוי', 'הקוד שהוקלד לא נכון, והמבצע לא פורסם.'));
      }
      try {
        const r = await tgPostOneAutoDeal({ manual: true });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        if (r.posted) {
          const detail = tgPublishResultDetail(r.publish);
          return res.end(cbTgResultHtml(true, tgPublishResultTitle(r.publish), (detail ? '<p>' + cbEscapeHtml(detail) + '</p>' : '') + '<p>הקישור שפורסם:</p><p dir="ltr">' + cbEscapeHtml(r.link || '') + '</p>'));
        }
        return res.end(cbTgResultHtml(false, 'המבצע לא פורסם', '<p>' + cbEscapeHtml(tgAutoDealSkipHe(r)) + '</p>'));
      } catch (e) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbTgResultHtml(false, 'הפרסום לא הצליח', '<p>' + cbEscapeHtml(tgErrorHe(e)) + '</p>'));
      }
    }

    // מבצעים אוטומטיים: הפעלה/כיבוי של המנוע האוטומטי (1.9.8)
    if (req.method === 'POST' && p === '/cashback/setup/autodeal-toggle') {
      const form = cbParseForm(await readRawBody(req, MAX_BODY_CASHBACK));
      if (!cbAdminOk(req, { adminCode: form.adminCode }, url)) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupErrorHtml('קוד ניהול שגוי', 'הקוד שהוקלד לא נכון, וההגדרה לא השתנתה.'));
      }
      const on = String(form.enabled || '') === '1';
      const a = tgAutoDealSetEnabled(on);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(cbTgResultHtml(true, on ? 'הפרסום האוטומטי הופעל ✓' : 'הפרסום האוטומטי כובה',
        '<p>מעכשיו הבוט ' + (on ? 'יפרסם לבד מבצעים חמים (' + cbEscapeHtml(tgDealsToLabel(a.dealsTo)) + '), עד ' + cbEscapeHtml(a.dailyLimit) + ' ביום, בין ' + cbEscapeHtml(tgHourLabel(a.startHour)) + ' ל־' + cbEscapeHtml(tgHourLabel(a.endHour)) + '.' : 'לא יפרסם מבצעים לבד. כפתור הפרסום הידני עדיין עובד.') + '</p>'));
    }

    // מבצעים אוטומטיים: שינוי יעד המבצעים מדף ההגדרות (1.11.4) — מנויי
    // הבוט בפרטי / הקבוצה / שניהם. ערך לא חוקי → דף שגיאה, כלום לא נשמר.
    if (req.method === 'POST' && p === '/cashback/setup/autodeal-destination') {
      const form = cbParseForm(await readRawBody(req, MAX_BODY_CASHBACK));
      if (!cbAdminOk(req, { adminCode: form.adminCode }, url)) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupErrorHtml('קוד ניהול שגוי', 'הקוד שהוקלד לא נכון, וההגדרה לא השתנתה.'));
      }
      const a = tgAutoDealSetDealsTo(form.dealsTo);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (!a) {
        return res.end(cbSetupErrorHtml('יעד לא תקין', 'יעד המבצעים חייב להיות אחד מהשלושה: מנויי הבוט בפרטי, הקבוצה, או שניהם. ההגדרה לא השתנתה.'));
      }
      return res.end(cbTgResultHtml(true, 'יעד המבצעים נשמר ✓',
        '<p>מעכשיו המבצעים (האוטומטיים וגם הידניים מהבוט ומהטופס) יישלחו: <b>' + cbEscapeHtml(tgDealsToLabel(a.dealsTo)) + '</b>.</p>' +
        (a.dealsTo !== 'group' ? '<p>מנויי הבוט כרגע: ' + cbEscapeHtml(a.subscribers) + '. כל מי שפותח שיחה עם הבוט מצטרף אוטומטית כמנוי; /stop בבוט עוצר את המבצעים אצלו.</p>' : '<p>המבצעים יפורסמו בקבוצת הטלגרם כמו פעם.</p>')));
    }

    // מבצעים אוטומטיים: שינוי המכסה היומית מדף ההגדרות (1.9.9) — בלי קוד ובלי GitHub
    if (req.method === 'POST' && p === '/cashback/setup/autodeal-limit') {
      const form = cbParseForm(await readRawBody(req, MAX_BODY_CASHBACK));
      if (!cbAdminOk(req, { adminCode: form.adminCode }, url)) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupErrorHtml('קוד ניהול שגוי', 'הקוד שהוקלד לא נכון, והמכסה לא השתנתה.'));
      }
      const a = tgAutoDealSetLimit(form.limit);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(cbTgResultHtml(true, 'המכסה היומית נשמרה ✓',
        '<p>מעכשיו הבוט יפרסם לבד עד ' + cbEscapeHtml(a.dailyLimit) + ' מבצעים ביום, בין ' + cbEscapeHtml(tgHourLabel(a.startHour)) + ' ל־' + cbEscapeHtml(tgHourLabel(a.endHour)) + '. (פורסמו היום עד עכשיו: ' + cbEscapeHtml(a.postedToday) + ')</p>'));
    }

    // מבצעים אוטומטיים: שינוי שעות הפעילות מדף ההגדרות (1.10.3) — בלי קוד ובלי GitHub
    if (req.method === 'POST' && p === '/cashback/setup/autodeal-hours') {
      const form = cbParseForm(await readRawBody(req, MAX_BODY_CASHBACK));
      if (!cbAdminOk(req, { adminCode: form.adminCode }, url)) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupErrorHtml('קוד ניהול שגוי', 'הקוד שהוקלד לא נכון, והשעות לא השתנו.'));
      }
      const a = tgAutoDealSetHours(form.startHour, form.endHour);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (!a) {
        return res.end(cbSetupErrorHtml('שעות לא תקינות', 'שעת ההתחלה צריכה להיות בין 0 ל־23, שעת הסיום בין 1 ל־24 (24 = חצות), ושעת ההתחלה לפני שעת הסיום. השעות לא השתנו.'));
      }
      return res.end(cbTgResultHtml(true, 'שעות הפעילות נשמרו ✓',
        '<p>מעכשיו הבוט יפרסם לבד מבצעים רק בין ' + cbEscapeHtml(tgHourLabel(a.startHour)) + ' ל־' + cbEscapeHtml(tgHourLabel(a.endHour)) + ' (שעון ישראל). כפתור הפרסום הידני עדיין מפרסם מיד, בכל שעה.</p>'));
    }

    // מבצעים אוטומטיים: עצירת שבת אוטומטית — הפעלה/כיבוי (1.11.1)
    if (req.method === 'POST' && p === '/cashback/setup/autodeal-shabbat') {
      const form = cbParseForm(await readRawBody(req, MAX_BODY_CASHBACK));
      if (!cbAdminOk(req, { adminCode: form.adminCode }, url)) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupErrorHtml('קוד ניהול שגוי', 'הקוד שהוקלד לא נכון, וההגדרה לא השתנתה.'));
      }
      const on = String(form.enabled || '') === '1';
      tgAutoDealSetShabbatPause(on);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(cbTgResultHtml(true, on ? 'עצירת השבת הופעלה ✓' : 'עצירת השבת כובתה',
        '<p>' + (on ? 'הפרסום האוטומטי ייעצר מעצמו בכל שבוע שעתיים לפני הדלקת נרות, ויחודש 45 דקות אחרי שקיעת מוצאי שבת. הפרסום הידני ממשיך לעבוד תמיד.' : 'הפרסום האוטומטי לא ייעצר בשבת. שעות הפעילות והמכסה היומית עדיין חלים כרגיל.') + '</p>'));
    }

    // מינימום משיכה ושער דולר מדף ההגדרות (1.10.5) — בלי קוד ובלי GitHub.
    // שדה ריק = לא משנים את הערך הקיים; ערך לא תקין = דף שגיאה ושום
    // דבר לא נשמר (שני השדות מתעדכנים יחד או בכלל לא).
    if (req.method === 'POST' && p === '/cashback/setup/withdraw-settings') {
      const form = cbParseForm(await readRawBody(req, MAX_BODY_CASHBACK));
      if (!cbAdminOk(req, { adminCode: form.adminCode }, url)) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupErrorHtml('קוד ניהול שגוי', 'הקוד שהוקלד לא נכון, וההגדרות לא השתנו.'));
      }
      const s = cbSettings();
      let newMin = s.minWithdrawIls, newRate = s.usdIlsRate;
      if (String(form.minWithdrawIls || '').trim() !== '') {
        const v = cbParseMinWithdrawIls(form.minWithdrawIls);
        if (v === null) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(cbSetupErrorHtml('מינימום משיכה לא תקין', 'המינימום צריך להיות מספר בין 0 ל־10000 (0 = אין מינימום). ההגדרות לא השתנו.'));
        }
        newMin = v;
      }
      if (String(form.usdIlsRate || '').trim() !== '') {
        const v = cbParseUsdIlsRate(form.usdIlsRate);
        if (v === null) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(cbSetupErrorHtml('שער דולר לא תקין', 'השער צריך להיות מספר בין 2 ל־6 שקלים לדולר אחד. ההגדרות לא השתנו.'));
        }
        newRate = v;
      }
      s.minWithdrawIls = newMin;
      s.usdIlsRate = newRate;
      cashbackStore.save();
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(cbTgResultHtml(true, 'הגדרות המשיכה נשמרו ✓',
        '<p>מינימום משיכה: ' + (newMin > 0 ? '₪' + cbEscapeHtml(newMin) : 'אין מינימום (0)') + '</p><p>שער דולר: $1 = ₪' + cbEscapeHtml(newRate) + '</p><p>המינימום חל רק על בקשות משיכה חדשות — בקשות שכבר נוצרו לא משתנות.</p>'));
    }

    // קישור ההזמנה הראשי של דוד (1.10.4): יוצר קישור חתום טרי למשתמש
    // הראשון שנרשם (CB-1001) ומציג אותו כטקסט פשוט להעתקה, עם תאריך
    // התוקף ותנאי 3 הימים. קוד ניהול שגוי → 403; אין משתמשים → דף שגיאה.
    if (req.method === 'POST' && p === '/cashback/setup/my-invite-link') {
      const form = cbParseForm(await readRawBody(req, MAX_BODY_CASHBACK));
      if (!cbAdminOk(req, { adminCode: form.adminCode }, url)) {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupErrorHtml('קוד ניהול שגוי', 'הקוד שהוקלד לא נכון, והקישור לא נוצר.'));
      }
      const users = cbUsers();
      if (!users.length) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbSetupErrorHtml('עדיין אין משתמשים רשומים', 'קודם צריך להירשם באפליקציית Cash Me Back (המשתמש הראשון הוא אתה) — ואז לחזור לכאן וליצור את קישור ההזמנה.'));
      }
      const owner = users.slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))[0];
      const link = cbMakeInviteLink(req, owner.code);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(cbInviteLinkResultHtml(owner, link));
    }

    if (req.method === 'POST' && p === '/cashback/register') {
      // 1.10.4: טופס דף ההצטרפות (/cashback/join) שולח
      // application/x-www-form-urlencoded — מקבלים גם אותו ומחזירים לו
      // דף HTML; בקשות ה־JSON של האפליקציה ממשיכות בדיוק כרגיל.
      const isForm = String(req.headers['content-type'] || '').includes('application/x-www-form-urlencoded');
      const body = isForm ? cbParseForm(await readRawBody(req, MAX_BODY_CASHBACK)) : await readBody(req, MAX_BODY_CASHBACK);
      const fail = (status, msg) => {
        if (isForm) {
          res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(cbJoinResultHtml(false, 'ההרשמה לא הצליחה', '<p>' + cbEscapeHtml(msg) + '</p>'));
        }
        return sendJson(res, status, { error: msg });
      };
      const name = cleanText(body.name, 60);
      const phone = normalizePhone(body.phone);
      if (!name) return fail(400, 'צריך שם');
      if (!validPhone(phone)) return fail(400, 'מספר טלפון לא תקין');
      if (rateLimited('cashback:register:' + phone, 30, 60 * 60 * 1000)) return fail(429, 'יותר מדי בקשות, נסה שוב מאוחר יותר');
      // "חבר מביא חבר" (1.10.0): קוד מפנה אופציונלי בגוף — ref או referredBy.
      // קוד לא תקין או עצמי מתעלמים ממנו בשקט וההרשמה מצליחה כרגיל.
      let rawRef = body.ref !== undefined ? body.ref : body.referredBy;
      // קישור הזמנה חתום (1.10.4): אם הגיעו exp/sig (מטופס ההצטרפות) —
      // מאמתים חתימה ותוקף בצד השרת; פג/מזויף/קוד לא קיים → המפנה נופל
      // וההרשמה ממשיכה כהרשמה רגילה. בלי exp/sig — נתיב הקוד הרגיל, כרגיל.
      if (body.exp !== undefined || body.sig !== undefined) {
        if (!cbInviteCheck(rawRef, body.exp, body.sig)) rawRef = null;
      }
      const token = crypto.randomBytes(24).toString('hex');
      let u = cbUserByPhone(phone);
      if (!u) {
        const code = 'CB-' + (cashbackStore.data.nextCode || 1001);
        cashbackStore.data.nextCode = (cashbackStore.data.nextCode || 1001) + 1;
        u = { id: uid(), code, name, phone, tokenHash: cbTokenHash(phone, token), createdAt: now(), referredBy: null };
        cbUsers().push(u);
        u.referredBy = cbResolveReferrer(rawRef, u);
      } else {
        u.name = name; // רישום חוזר מאותו טלפון: אותו קוד, טוקן חדש (מבטל את הישן)
        u.tokenHash = cbTokenHash(phone, token);
        if (!u.referredBy) { const ref = cbResolveReferrer(rawRef, u); if (ref) u.referredBy = ref; }
      }
      cashbackStore.save();
      if (isForm) {
        // תשובת HTML להרשמה מדף ההצטרפות (1.10.4; כפתורי המשך
        // לטלגרם — חדש ב־1.11.5): הקוד האישי בגדול + כפתור לבוט
        // (קישור עומק שמחבר את החשבון לבד בלחיצת "התחל") וכפתור
        // לקבוצת המבצעים — ראו cbJoinSuccessHtml.
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(cbJoinResultHtml(true, 'נרשמת בהצלחה ✓', cbJoinSuccessHtml(u)));
      }
      return sendJson(res, 200, { ok: true, user: publicCbUser(u), token, balances: cbBalances(u.code) });
    }

    if (req.method === 'GET' && p === '/cashback/me') {
      const u = cbAuth(url.searchParams.get('code'), url.searchParams.get('token'));
      if (!u) return sendJson(res, 403, { error: 'התחברות לא תקינה — צריך להירשם מחדש' });
      const credits = cbCredits().filter(c => c.userCode === u.code)
        .map(c => ({ id: c.id, orderAmount: c.orderAmount, commission: c.commission, creditAmount: c.creditAmount, status: c.status, createdAt: c.createdAt }))
        .sort((a, b) => b.createdAt - a.createdAt).slice(0, 100);
      const withdrawals = cbWithdrawals().filter(w => w.userCode === u.code)
        .map(w => ({ id: w.id, amount: w.amount, method: w.method, status: w.status, createdAt: w.createdAt, paidAt: w.paidAt || 0 }))
        .sort((a, b) => b.createdAt - a.createdAt).slice(0, 100);
      return sendJson(res, 200, { ok: true, user: publicCbUser(u), balances: cbBalances(u.code), credits, withdrawals });
    }

    if (req.method === 'POST' && p === '/cashback/withdraw') {
      const body = await readBody(req, MAX_BODY_CASHBACK);
      const u = cbAuth(body.code, body.token);
      if (!u) return sendJson(res, 403, { error: 'התחברות לא תקינה — צריך להירשם מחדש' });
      const amount = cbRound(body.amount);
      if (!(amount > 0)) return sendJson(res, 400, { error: 'סכום לא תקין' });
      const bal = cbBalances(u.code);
      if (amount > bal.available) return sendJson(res, 400, { error: 'הסכום גבוה מהיתרה הזמינה', available: bal.available });
      // מינימום משיכה (1.10.5): הזיכויים בדולרים והמינימום בשקלים, אז
      // ממירים לפי השער המוגדר. האכיפה היא רק ביצירת בקשה חדשה — בקשות
      // שכבר נוצרו (ממתינות או ששולמו) לא מושפעות משינוי ההגדרה.
      const wset = cbSettings();
      if (wset.minWithdrawIls > 0) {
        const amountIls = cbRound(amount * wset.usdIlsRate);
        if (amountIls < wset.minWithdrawIls) return sendJson(res, 400, { error: 'אפשר למשוך רק מ־₪' + wset.minWithdrawIls + ' ומעלה', minWithdrawIls: wset.minWithdrawIls, usdIlsRate: wset.usdIlsRate, amountIls });
      }
      const w = { id: uid(), userCode: u.code, amount, method: cleanText(body.method, 20) || 'bit', status: 'pending', createdAt: now(), paidAt: 0 };
      cbWithdrawals().push(w);
      cashbackStore.save();
      // התראת טלגרם פרטית לדוד על בקשת משיכה חדשה (1.9.4) — fire-and-forget,
      // כשל בהתראה אף פעם לא מפיל את בקשת המשיכה.
      tgNotifyOwnerAsync('💸 <b>בקשת משיכה חדשה</b>\nמשתמש: ' + tgEsc(u.name) + ' (' + u.code + ')\nסכום: $' + amount + '\nאמצעי תשלום: ' + tgEsc(w.method));
      return sendJson(res, 200, { ok: true, withdrawal: { id: w.id, amount: w.amount, method: w.method, status: w.status, createdAt: w.createdAt }, balances: cbBalances(u.code) });
    }

    // ----- ניהול (קוד ניהול בכותרת x-cashback-admin או adminCode בגוף) -----
    if (p === '/cashback/admin/data' && req.method === 'GET') {
      if (!cbAdminOk(req, null, url)) return sendJson(res, 403, { error: 'קוד ניהול שגוי' });
      const users = cbUsers().map(u => { const ref = cbReferralInfo(u.code); return { code: u.code, name: u.name, phone: u.phone, createdAt: u.createdAt, balances: cbBalances(u.code), referredBy: u.referredBy || null, bonusIls: ref.bonusIls, referralCount: ref.referralCount, referralPaidCount: ref.referralPaidCount }; });
      const nameOf = (code) => { const u = cbUserByCode(code); return u ? u.name : ''; };
      const phoneOf = (code) => { const u = cbUserByCode(code); return u ? u.phone : ''; };
      const pendingCredits = cbCredits().filter(c => c.status === 'pending')
        .map(c => ({ id: c.id, userCode: c.userCode, userName: nameOf(c.userCode), orderAmount: c.orderAmount, commission: c.commission, creditAmount: c.creditAmount, createdAt: c.createdAt }));
      const pendingWithdrawals = cbWithdrawals().filter(w => w.status === 'pending')
        .map(w => ({ id: w.id, userCode: w.userCode, userName: nameOf(w.userCode), userPhone: phoneOf(w.userCode), amount: w.amount, method: w.method, createdAt: w.createdAt, userBonusIls: cbReferralInfo(w.userCode).bonusIls }));
      return sendJson(res, 200, { ok: true, settings: cbSettings(), users, pendingCredits, pendingWithdrawals, ae: Object.assign(cbAeStatusJson(), { unmatched: cbAeUnmatched(), unmatchedCount: cbAeUnmatched().length }) });
    }

    if (req.method === 'POST' && p === '/cashback/admin/ae-sync') {
      const body = await readBody(req, MAX_BODY_CASHBACK);
      if (!cbAdminOk(req, body, url)) return sendJson(res, 403, { error: 'קוד ניהול שגוי' });
      const result = await aeSyncOrders();
      return sendJson(res, 200, Object.assign({ ok: !result.error }, result));
    }

    if (req.method === 'POST' && p === '/cashback/admin/ae-link') {
      const body = await readBody(req, MAX_BODY_CASHBACK);
      if (!cbAdminOk(req, body, url)) return sendJson(res, 403, { error: 'קוד ניהול שגוי' });
      const linkUrl = String(body.url || '').trim();
      if (!/^https?:\/\//i.test(linkUrl) || linkUrl.length > 2000) return sendJson(res, 400, { error: 'קישור לא תקין' });
      try {
        const link = await aeGenerateLink(linkUrl);
        if (!link) return sendJson(res, 502, { error: 'ה־API לא החזיר קישור' });
        return sendJson(res, 200, { ok: true, link });
      } catch (e) {
        return sendJson(res, 502, { error: String(e.code || 'ae_error') });
      }
    }

    if (req.method === 'POST' && p === '/cashback/admin/settings') {
      const body = await readBody(req, MAX_BODY_CASHBACK);
      if (!cbAdminOk(req, body, url)) return sendJson(res, 403, { error: 'קוד ניהול שגוי' });
      const s = cbSettings();
      // כל שדה נעדכן רק אם נשלח — כך שמירת האחוז לא מוחקת את הקישור ולהפך.
      if (body.percent !== undefined) {
        const pct = Number(body.percent);
        if (isNaN(pct) || pct < 0 || pct > 100) return sendJson(res, 400, { error: 'אחוז לא תקין (0–100)' });
        s.cashbackPercent = pct;
      }
      if (body.affiliateLink !== undefined) {
        const link = String(body.affiliateLink || '').trim();
        if (link && !/^https?:\/\//i.test(link)) return sendJson(res, 400, { error: 'קישור שותפים לא תקין — צריך להתחיל ב־http' });
        if (link.length > 2000) return sendJson(res, 400, { error: 'הקישור ארוך מדי' });
        s.affiliateLink = link;
      }
      if (body.trackingParam !== undefined) {
        const tp = String(body.trackingParam || '').trim();
        if (!/^[A-Za-z0-9_\-]{1,30}$/.test(tp)) return sendJson(res, 400, { error: 'שם פרמטר מעקב לא תקין' });
        s.trackingParam = tp;
      }
      if (body.referralBonusIls !== undefined) {
        const rb = Number(body.referralBonusIls);
        if (isNaN(rb) || rb < 0 || rb > 100) return sendJson(res, 400, { error: 'בונוס חבר מביא חבר לא תקין (0–100)' });
        s.referralBonusIls = rb;
      }
      if (body.minWithdrawIls !== undefined) {
        const mw = cbParseMinWithdrawIls(body.minWithdrawIls);
        if (mw === null) return sendJson(res, 400, { error: 'מינימום משיכה לא תקין (0–10000)' });
        s.minWithdrawIls = mw;
      }
      if (body.usdIlsRate !== undefined) {
        const rt = cbParseUsdIlsRate(body.usdIlsRate);
        if (rt === null) return sendJson(res, 400, { error: 'שער דולר לא תקין (2–6)' });
        s.usdIlsRate = rt;
      }
      cashbackStore.save();
      return sendJson(res, 200, { ok: true, settings: s });
    }

    if (req.method === 'POST' && p === '/cashback/admin/import') {
      const body = await readBody(req, MAX_BODY_CASHBACK);
      if (!cbAdminOk(req, body, url)) return sendJson(res, 403, { error: 'קוד ניהול שגוי' });
      const csvText = typeof body.csv === 'string' ? body.csv : '';
      if (!csvText.trim()) return sendJson(res, 400, { error: 'לא התקבל תוכן CSV' });
      const result = cbImportCsv(csvText, cbSettings().cashbackPercent);
      return sendJson(res, 200, Object.assign({ ok: true }, result));
    }

    if (req.method === 'POST' && p === '/cashback/admin/approve') {
      const body = await readBody(req, MAX_BODY_CASHBACK);
      if (!cbAdminOk(req, body, url)) return sendJson(res, 403, { error: 'קוד ניהול שגוי' });
      let count = 0, total = 0;
      for (const c of cbCredits()) {
        if (c.status === 'pending') { c.status = 'available'; count++; total += c.creditAmount; }
      }
      if (count) cashbackStore.save();
      return sendJson(res, 200, { ok: true, count, total: cbRound(total) });
    }

    if (req.method === 'POST' && p === '/cashback/admin/pay') {
      const body = await readBody(req, MAX_BODY_CASHBACK);
      if (!cbAdminOk(req, body, url)) return sendJson(res, 403, { error: 'קוד ניהול שגוי' });
      const w = cbWithdrawals().find(x => x.id === String(body.withdrawalId || ''));
      if (!w) return sendJson(res, 404, { error: 'בקשת המשיכה לא נמצאה' });
      if (w.status !== 'paid') { w.status = 'paid'; w.paidAt = now(); cashbackStore.save(); }
      return sendJson(res, 200, { ok: true, withdrawal: { id: w.id, userCode: w.userCode, amount: w.amount, status: w.status, paidAt: w.paidAt } });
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
      version: '1.11.5',
      dataDir: DATA_DIR,
      services: [
        { name: 'statusone', version: '1.8.0', basePath: '/' },
        { name: 'barber-queue', version: '1.0.0', basePath: '/api' },
        { name: 'family-locator', version: '3.0.0', basePath: '/family' },
        { name: 'links', version: '1.1.0', basePath: '/links' },
        { name: 'attendance', version: '1.0.0', basePath: '/attendance' },
        { name: 'agent', version: '1.0.0', basePath: '/agent' },
        { name: 'shawarma', version: '1.0.0', basePath: '/shawarma' },
        { name: 'recipes-ai', version: '1.0.0', basePath: '/recipes' },
        { name: 'gabai', version: '1.0.0', basePath: '/gabai' },
        { name: 'guard', version: '1.0.0', basePath: '/guard' },
        { name: 'cashback', version: '1.1.0', basePath: '/cashback' },
        { name: 'aeApiAgent', version: '1.0.0', basePath: '/cashback' },
        { name: 'telegramBot', version: '1.0.0', basePath: '/telegram' }
      ],
      family: 'ok',
      links: 'ok',
      attendance: 'ok',
      agent: 'ok',
      shawarma: 'ok',
      gabai: 'ok',
      guard: 'ok',
      cashback: 'ok',
      aeApiAgent: (process.env.AE_APP_KEY && process.env.AE_APP_SECRET) ? 'ok' : 'not-configured',
      telegramBot: tgTokenSet() ? 'ok' : 'not-configured',
      recipesAi: GEMINI_API_KEY ? 'ok' : 'not-configured',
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
  if (p === '/agent' || p.startsWith('/agent/')) return handleAgent(req, res, url);
  if (p === '/shawarma' || p.startsWith('/shawarma/')) return handleShawarma(req, res, url);
  if (p === '/recipes' || p.startsWith('/recipes/')) return handleRecipesAi(req, res, url);
  if (p === '/gabai' || p.startsWith('/gabai/')) return handleGabai(req, res, url);
  if (p === '/guard' || p.startsWith('/guard/')) return handleGuard(req, res, url);
  if (p === '/telegram/webhook') return handleTelegramWebhook(req, res, url);
  if (p === '/cashback' || p.startsWith('/cashback/')) return handleCashback(req, res, url);
  return handleStatus(req, res, url);
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log('שרת משולב (StatusOne + תור לספר + מיקום משפחתי + קישורי AliExpress + שעון נוכחות + סוכן לקוחות + הזמנות שווארמה + מתכוני AI + הגבאי + השומר + קאשבק + בוט טלגרם) — מאזין על פורט ' + server.address().port + ' (SMS: ' + SMS_PROVIDER + ', RecipesAI: ' + (GEMINI_API_KEY ? 'ok' : 'not-configured') + ', Telegram: ' + (tgTokenSet() ? 'ok' : 'not-configured') + ')');
    // סנכרון AE אוטומטי (1.9.7): ריצה ראשונה ~2 דקות אחרי העלייה, ואז
    // כל AE_SYNC_INTERVAL_HOURS שעות — רק כשה־API מוגדר.
    const auto = aeStartAutoSync();
    console.log('סנכרון AE אוטומטי: ' + (auto.enabled ? ('פעיל, כל ' + auto.intervalHours + ' שעות') : 'כבוי (API לא מוגדר או AE_SYNC_INTERVAL_HOURS=0)'));
    // מבצעים אוטומטיים לטלגרם (1.9.8): טיק ראשון ~3 דקות אחרי העלייה,
    // ואז כל שעה — מפרסם רק אם הדגל פעיל, הקבוצה ידועה, בשעות הפעילות
    // המוגדרות (ברירת מחדל 09:00–21:00, ניתנות לעריכה מדף ההגדרות)
    // והמכסה היומית לא נוצלה.
    const deals = tgStartAutoDeals();
    console.log('מבצעים אוטומטיים לטלגרם: ' + (deals.enabled ? ('פעילים, עד ' + deals.dailyLimit + ' ביום, בין ' + tgHourLabel(deals.startHour) + ' ל־' + tgHourLabel(deals.endHour)) : 'כבויים מההגדרות') + ' (קבוצה: ' + (deals.groupKnown ? 'ידועה' : 'עדיין לא ידועה') + ', עצירת שבת: ' + (deals.shabbatPause ? 'פעילה' : 'כבויה') + ')');
    // רישום webhook מחדש (1.11.0): כדי שטלגרם יתחיל לשלוח עדכוני
    // chat_member למעקב ההצטרפויות — לא חוסם את העלייה, כשל רק נרשם.
    setTimeout(() => { tgEnsureWebhook().catch(() => {}); }, 5000);
  });
}
module.exports = { server, cashbackStore, handleCashback, cbImportCsv, cbParseCsv, cbBalances, cbMapColumns, cbNormCode, cbBonuses, cbReferralInfo, cbResolveReferrer, cbAddCredit, cbInviteSig, cbInviteCheck, cbMakeInviteLink, CB_INVITE_VALID_DAYS, aeCall, aeSign, aeSyncOrders, aeGenerateLink, aeFindSubCode, aeConfigured, cbAeStatusJson,
  aeStartAutoSync, aeStopAutoSync, aeAutoSyncTick, aeAutoSyncState, aeSyncIntervalHours, AE_FIRST_SYNC_DELAY_MS,
  tgCall, tgSend, tgSendPhoto, tgSendPhotoUpload, tgDownloadImage, tgLastDealDiag, tgReferralFooter, tgNotifyOwner, tgPostDeal, tgTrackedDealLink, tgDealText, tgDealCaption, tgTranslateTitleToHebrew, tgTitleTranslationBody, tgStatusJson, tgState, tgGroupId, tgOwnerId, tgTokenSet, handleTelegramWebhook,
  tgBotUsername, tgBotStartLink, tgGroupPublicLink, cbJoinSuccessHtml,
  tgLinks, tgLinkedCode, tgLinkUser, tgUnlinkUser, tgPersonalShopLink, tgSendPersonalDeal,
  tgSubscribe, tgUnsubscribe, tgIsSubscriber, tgSubscriberIds, tgSubscriberCount, tgDealsTo, tgDealsToLabel, tgAutoDealSetDealsTo, tgPublishDeal, tgPublishResultTitle, tgPublishResultDetail, tgIsBlockedError, TG_DEALS_TO_VALUES,
  __setSubscriberGapMs: (ms) => { const n = Number(ms); if (isFinite(n) && n >= 0) tgSubscriberGapMs = n; },
  tgGroupJoins, tgGroupJoinCount, tgMatchInviteCode, tgJoinAttribution, tgJoinEvent, tgJoinNotifyText, tgRecordGroupJoin, tgPersonalInviteLink, tgGroupJoinsStatusJson, tgGroupJoinsStatusJsonAsync, tgResolveGroupNumericId, tgBotId, tgBotCanInvite, tgErrorDescription, tgInviteErrorIsPermission, tgEnsureWebhook, TG_ALLOWED_UPDATES,
  __setTitleTranslateTimeoutMs: (ms) => { const n = Number(ms); if (n > 0) tgTitleTranslateTimeoutMs = n; },
  aeFetchHotProducts, aeExtractProductArray, aeNormHotProduct, aeFindImageUrl, aeLooksLikeImageUrl, aeProductIdFromUrl, aeFetchProductInfo, tgAutoDealState, tgAutoDealStatusJson, tgPostOneAutoDeal, tgAutoDealTick, tgStartAutoDeals, tgStopAutoDeals, tgAutoDealSetEnabled, tgAutoDealSetLimit, tgAutoDealSetHours, tgHourLabel, TG_DEAL_TICK_MS, TG_DEAL_FIRST_DELAY_MS,
  tgSunsetUtcMs, tgShabbatWindow, isShabbatPause, tgShabbatStatusJson, tgAutoDealSetShabbatPause, TG_SHABBAT_START_BEFORE_SUNSET_MIN, TG_SHABBAT_END_AFTER_SUNSET_MIN,
  __setAutoDealNow: (fn) => { tgDealNowFn = (typeof fn === 'function') ? fn : () => Date.now(); },
  __setTgTransport: (fn) => { tgTransport = fn; },
  __setImgTransport: (fn) => { imgTransport = fn; },
  __setAeTransport: (fn) => { aeTransport = fn; }, statusStore, barberStore, familyStore, linksStore, attendanceStore, agentStore, shawarmaStore, recipesStore, gabaiStore, guardStore, handleGuard, haversineKm, guardAlertActive, GUARD_ALERT_TTL_MS, GUARD_COOLDOWN_MS, handleGabai, gabaiLineKey, gabaiPublicData, gabaiPublicView, gabaiStripAliyahLine, gabaiCheckAdmin, normalizePhone, validPhone, feedFor, viewsFor, STATUS_TTL_MS, isOwnerPhone, isOwnerUser, isAdminBlocked,
  handleRecipesAi, recipesUsedToday, recipesPromptText, recipesGeminiBody, RECIPES_DAILY_LIMIT,
  __setGeminiTransport: (fn) => { geminiTransport = fn; },
  normalizeFamilyCode, validFamilyCode, handleFamily, handleLinks, handleAttendance, handleAgent, handleShawarma, shPriceOrder, SHAWARMA_STATUSES, agentMatch, agentNorm, israelParts, attPair, attReport, validHttpUrl,
  isPrivateIp, validatePreviewUrl, parseLinkPreview, sanitizeLink, extractUrlFromText, fetchLinkPreview,
  detectVideoType, mp4DurationMs, videoError, MAX_VIDEO_DURATION_MS, MAX_VIDEO_BYTES };
