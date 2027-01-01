// בדיקות HTTP לנתיבי השומר (/guard) בשרת המשולב.
// הרצה: node test-guard.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

let pass = 0, fail = 0;
function check(name, ok, extra) {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ FAIL: ' + name + (extra ? ' — ' + extra : '')); }
}

function freshServer(dataDir) {
  for (const k of Object.keys(require.cache)) delete require.cache[k];
  process.env.DATA_DIR = dataDir;
  delete process.env.NODE_ENV;
  delete process.env.GEMINI_API_KEY;
  return require('./server.js');
}
async function listen(mod) {
  await new Promise(r => mod.server.listen(0, '127.0.0.1', r));
  return 'http://127.0.0.1:' + mod.server.address().port;
}
async function close(mod) { await new Promise(r => mod.server.close(r)); }
async function post(base, p, obj) {
  const res = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });
  let json = null; try { json = await res.json(); } catch (e) {}
  return { status: res.status, json };
}
async function get(base, p) {
  const res = await fetch(base + p);
  let json = null; try { json = await res.json(); } catch (e) {}
  return { status: res.status, json };
}

// נקודות בירושלים: A במרכז, B כ־1 ק"מ צפונה, C כ־5 ק"מ משם
const A = { lat: 31.7767, lng: 35.2345 };
const B = { lat: 31.7857, lng: 35.2345 }; // ~1.0 km
const C = { lat: 31.8217, lng: 35.2345 }; // ~5.0 km

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-test-'));
  const mod = freshServer(dir);
  const base = await listen(mod);

  // --- haversine ---
  const dAB = mod.haversineKm(A.lat, A.lng, B.lat, B.lng);
  check('haversine: ~1km בין A ל־B', dAB > 0.9 && dAB < 1.1, 'got ' + dAB);
  const dAC = mod.haversineKm(A.lat, A.lng, C.lat, C.lng);
  check('haversine: ~5km בין A ל־C', dAC > 4.8 && dAC < 5.2, 'got ' + dAC);
  check('haversine: אותה נקודה = 0', mod.haversineKm(A.lat, A.lng, A.lat, A.lng) === 0);

  // --- health ---
  const h = await get(base, '/guard/health');
  check('/guard/health תקין', h.status === 200 && h.json.guard === 'ok');
  const hc = await get(base, '/health');
  check('/health: גרסה 1.11.1 + guard ok', hc.json.version === '1.11.1' && hc.json.guard === 'ok' &&
    hc.json.services.some(s => s.name === 'guard' && s.basePath === '/guard'));

  // --- הרשמה ---
  const r1 = await post(base, '/guard/register', { name: 'רחל', phone: '0501111111' });
  check('הרשמה שולחת (A)', r1.status === 200 && !!r1.json.token && r1.json.user.phone === '+972501111111', JSON.stringify(r1.json));
  const r2 = await post(base, '/guard/register', { name: 'משה', phone: '0502222222', radiusKm: 2 });
  const r3 = await post(base, '/guard/register', { name: 'יוסי', phone: '0503333333', radiusKm: 2 });
  check('הרשמות B ו־C', r2.status === 200 && r3.status === 200);
  const badReg = await post(base, '/guard/register', { name: 'x', phone: '123' });
  check('הרשמה עם טלפון לא תקין נדחית', badReg.status === 400);
  const t1 = r1.json.token, t2 = r2.json.token, t3 = r3.json.token;
  const p1 = '+972501111111', p2 = '+972502222222', p3 = '+972503333333';

  // --- מיקום ---
  const locBad = await post(base, '/guard/location', { phone: p2, token: 'wrong', lat: B.lat, lng: B.lng });
  check('עדכון מיקום עם טוקן שגוי נדחה', locBad.status === 403);
  check('עדכון מיקום B', (await post(base, '/guard/location', { phone: p2, token: t2, lat: B.lat, lng: B.lng })).status === 200);
  check('עדכון מיקום C', (await post(base, '/guard/location', { phone: p3, token: t3, lat: C.lat, lng: C.lng })).status === 200);
  const locBadCoord = await post(base, '/guard/location', { phone: p2, token: t2, lat: 999, lng: 0 });
  check('קואורדינטות לא תקינות נדחות', locBadCoord.status === 400);

  // --- יצירת התראה ---
  const al = await post(base, '/guard/alert', { phone: p1, token: t1, lat: A.lat, lng: A.lng });
  check('יצירת התראה', al.status === 200 && !!al.json.alert.id, JSON.stringify(al.json));
  check('nearbyCount: רק B בתוך הרדיוס שלו (C רחוק)', al.json.nearbyCount === 1, 'got ' + al.json.nearbyCount);
  const alertId = al.json.alert.id;

  const dup = await post(base, '/guard/alert', { phone: p1, token: t1, lat: A.lat, lng: A.lng });
  check('התראה כפולה נדחית (409)', dup.status === 409);

  // --- שליפה ברדיוס ---
  const nearB = await get(base, `/guard/alerts?phone=${encodeURIComponent(p2)}&token=${t2}&lat=${B.lat}&lng=${B.lng}&radiusKm=2`);
  check('B רואה את ההתראה ברדיוס 2 ק"מ', nearB.status === 200 && nearB.json.alerts.length === 1 && nearB.json.alerts[0].id === alertId);
  check('מרחק מחושב ל־B (~1 ק"מ)', nearB.json.alerts.length === 1 && nearB.json.alerts[0].distanceKm > 0.8 && nearB.json.alerts[0].distanceKm < 1.2);
  const nearC = await get(base, `/guard/alerts?phone=${encodeURIComponent(p3)}&token=${t3}&lat=${C.lat}&lng=${C.lng}&radiusKm=2`);
  check('C לא רואה את ההתראה ברדיוס 2 ק"מ', nearC.status === 200 && nearC.json.alerts.length === 0);
  const nearC10 = await get(base, `/guard/alerts?phone=${encodeURIComponent(p3)}&token=${t3}&lat=${C.lat}&lng=${C.lng}&radiusKm=10`);
  check('C רואה את ההתראה ברדיוס 10 ק"מ', nearC10.status === 200 && nearC10.json.alerts.length === 1);
  const selfList = await get(base, `/guard/alerts?phone=${encodeURIComponent(p1)}&token=${t1}&lat=${A.lat}&lng=${A.lng}&radiusKm=10`);
  check('השולח לא רואה את ההתראה של עצמו ברשימה', selfList.status === 200 && selfList.json.alerts.length === 0);

  // --- "אני בדרך" ---
  const cm = await post(base, '/guard/coming', { phone: p2, token: t2, alertId });
  check('"בדרך" מ־B נספר', cm.status === 200 && cm.json.comingCount === 1);
  const cmDup = await post(base, '/guard/coming', { phone: p2, token: t2, alertId });
  check('"בדרך" כפול לא נספר פעמיים', cmDup.status === 200 && cmDup.json.comingCount === 1);
  const cmSelf = await post(base, '/guard/coming', { phone: p1, token: t1, alertId });
  check('"בדרך" על התראה עצמית נדחה', cmSelf.status === 400);

  const mine = await get(base, `/guard/myalert?phone=${encodeURIComponent(p1)}&token=${t1}`);
  check('myalert: השולח רואה 1 בדרך עם שם', mine.status === 200 && !!mine.json.alert && mine.json.alert.comingCount === 1 && mine.json.alert.coming[0].name === 'משה');

  // --- דיווח שווא ---
  const rp = await post(base, '/guard/report', { phone: p3, token: t3, alertId });
  check('דיווח שווא נספר', rp.status === 200 && rp.json.reportCount === 1);
  const rpDup = await post(base, '/guard/report', { phone: p3, token: t3, alertId });
  check('דיווח כפול מאותו משתמש לא נספר פעמיים', rpDup.status === 200 && rpDup.json.reportCount === 1);

  // --- ביטול ---
  const cancelOther = await post(base, '/guard/cancel', { phone: p2, token: t2, alertId });
  check('ביטול בידי משתמש אחר נדחה (403)', cancelOther.status === 403);
  const cancelBadToken = await post(base, '/guard/cancel', { phone: p1, token: 'nope', alertId });
  check('ביטול עם טוקן שגוי נדחה', cancelBadToken.status === 403);
  const cancel = await post(base, '/guard/cancel', { phone: p1, token: t1, alertId });
  check('ביטול בידי השולח מצליח', cancel.status === 200 && cancel.json.cancelled === true);
  const afterCancel = await get(base, `/guard/alerts?phone=${encodeURIComponent(p2)}&token=${t2}&lat=${B.lat}&lng=${B.lng}&radiusKm=10`);
  check('אחרי ביטול ההתראה נעלמת מהרשימה', afterCancel.status === 200 && afterCancel.json.alerts.length === 0);
  const mineAfter = await get(base, `/guard/myalert?phone=${encodeURIComponent(p1)}&token=${t1}`);
  check('אחרי ביטול אין התראה פעילה לשולח', mineAfter.status === 200 && mineAfter.json.alert === null);

  // --- חסימת הפעלה חוזרת (cooldown) ---
  const again = await post(base, '/guard/alert', { phone: p1, token: t1, lat: A.lat, lng: A.lng });
  check('התראה חדשה בתוך 10 דקות מהביטול נחסמת (429)', again.status === 429 && again.json.retryAfterSec > 0, 'got ' + again.status);

  // --- תפוגה ---
  const u1 = mod.guardStore.data.users.find(u => u.phone === p1);
  u1.cooldownUntil = 0; // מעקף cooldown לבדיקת התפוגה
  const al2 = await post(base, '/guard/alert', { phone: p1, token: t1, lat: A.lat, lng: A.lng });
  check('התראה חדשה אחרי איפוס cooldown', al2.status === 200);
  const rec = mod.guardStore.data.alerts.find(a => a.id === al2.json.alert.id);
  rec.createdAt = Date.now() - mod.GUARD_ALERT_TTL_MS - 1000; // הזדקנות מלאכותית
  check('guardAlertActive: התראה ישנה לא פעילה', mod.guardAlertActive(rec) === false);
  const expiredList = await get(base, `/guard/alerts?phone=${encodeURIComponent(p2)}&token=${t2}&lat=${B.lat}&lng=${B.lng}&radiusKm=10`);
  check('התראה שפגה לא מופיעה ברשימה', expiredList.status === 200 && expiredList.json.alerts.length === 0);

  await close(mod);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
