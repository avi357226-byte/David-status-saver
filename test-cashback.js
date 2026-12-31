// בדיקות HTTP לנתיבי הקאשבק (/cashback) בשרת המשולב.
// הרצה: node test-cashback.js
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
  process.env.CASHBACK_ADMIN_CODE = 'test-admin';
  delete process.env.NODE_ENV;
  delete process.env.GEMINI_API_KEY;
  return require('./server.js');
}
async function listen(mod) {
  await new Promise(r => mod.server.listen(0, '127.0.0.1', r));
  return 'http://127.0.0.1:' + mod.server.address().port;
}
async function close(mod) { await new Promise(r => mod.server.close(r)); }
async function post(base, p, obj, headers) {
  const res = await fetch(base + p, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}), body: JSON.stringify(obj) });
  let json = null; try { json = await res.json(); } catch (e) {}
  return { status: res.status, json };
}
async function get(base, p, headers) {
  const res = await fetch(base + p, { headers: headers || {} });
  let json = null; try { json = await res.json(); } catch (e) {}
  return { status: res.status, json };
}
const ADMIN = { 'x-cashback-admin': 'test-admin' };
const BADADMIN = { 'x-cashback-admin': 'wrong' };

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-test-'));
  const mod = freshServer(dir);
  const base = await listen(mod);
  try {
    // ping + health
    let r = await get(base, '/cashback/ping');
    check('ping ok', r.status === 200 && r.json.ok === true && r.json.cashback === 'ok');
    r = await get(base, '/health');
    check('health כולל cashback', r.json.cashback === 'ok' && r.json.version === '1.9.1' && r.json.services.some(s => s.name === 'cashback'));

    // הרשמה
    r = await post(base, '/cashback/register', { name: 'ישראל כהן', phone: '0501234567' });
    check('הרשמה ראשונה', r.status === 200 && r.json.user.code === 'CB-1001' && !!r.json.token, JSON.stringify(r.json));
    const token1 = r.json.token;
    r = await post(base, '/cashback/register', { name: 'דנה לוי', phone: '0527654321' });
    check('הרשמה שנייה — קוד עולה', r.status === 200 && r.json.user.code === 'CB-1002');
    const token2 = r.json.token;

    // כפילות לפי טלפון: אותו קוד, טוקן חדש, הישן מתבטל
    r = await post(base, '/cashback/register', { name: 'ישראל כהן', phone: '+972501234567' });
    check('כפילות מחזירה משתמש קיים', r.status === 200 && r.json.user.code === 'CB-1001');
    const token1b = r.json.token;
    r = await get(base, '/cashback/me?code=CB-1001&token=' + token1);
    check('טוקן ישן נדחה אחרי רישום חוזר', r.status === 403);
    r = await get(base, '/cashback/me?code=CB-1001&token=' + token1b);
    check('me עם טוקן חדש', r.status === 200 && r.json.balances.pending === 0 && r.json.balances.available === 0);

    // ניהול בלי קוד נכון נדחה
    r = await get(base, '/cashback/admin/data', BADADMIN);
    check('ניהול עם קוד שגוי נדחה', r.status === 403);
    r = await get(base, '/cashback/admin/data', ADMIN);
    check('ניהול עם קוד נכון', r.status === 200 && r.json.settings.cashbackPercent === 50 && r.json.users.length === 2);

    // ייבוא CSV עם כותרות AliExpress (af / Order Amount / Commission)
    const csv = [
      'af,Order Amount,Commission',
      'CB-1001,200,16',
      'CB-1002,100,10',
      'CB-9999,50,5',     // קוד לא מוכר — ידלג
      ',80,4',            // בלי קוד — ידלג
      'CB-1001,300,0'     // עמלה 0 — ידלג
    ].join('\n');
    r = await post(base, '/cashback/admin/import', { csv }, ADMIN);
    check('ייבוא CSV: זוכו 2, דולגו 3', r.status === 200 && r.json.credited === 2 && r.json.skipped === 3, JSON.stringify(r.json));
    check('ייבוא CSV: סך זיכויים 13 (50%)', r.json.totalCredit === 13 && r.json.totalCommission === 26);

    // יתרות: ממתין
    r = await get(base, '/cashback/me?code=CB-1001&token=' + token1b);
    check('יתרת ממתין 8 למשתמש 1', r.json.balances.pending === 8 && r.json.balances.available === 0 && r.json.credits.length === 1);
    r = await get(base, '/cashback/me?code=1002&token=' + token2); // קוד בלי מקף־מספר מלא גם עובד
    check('קוד מספרי בלבד מתקבל, ממתין 5', r.status === 200 && r.json.balances.pending === 5);

    // משיכה מעל הזמין (הכול עדיין ממתין) נדחית
    r = await post(base, '/cashback/withdraw', { code: 'CB-1001', token: token1b, amount: 5, method: 'bit' });
    check('משיכה לפני אישור נדחית', r.status === 400);

    // אישור ממתינים → זמין
    r = await post(base, '/cashback/admin/approve', {}, ADMIN);
    check('אישור ממתינים', r.status === 200 && r.json.count === 2 && r.json.total === 13);
    r = await get(base, '/cashback/me?code=CB-1001&token=' + token1b);
    check('אחרי אישור: זמין 8', r.json.balances.available === 8 && r.json.balances.pending === 0);

    // משיכה מעל היתרה נדחית
    r = await post(base, '/cashback/withdraw', { code: 'CB-1001', token: token1b, amount: 99, method: 'bit' });
    check('משיכה מעל היתרה נדחית', r.status === 400);
    // משיכה תקינה
    r = await post(base, '/cashback/withdraw', { code: 'CB-1001', token: token1b, amount: 8, method: 'bit' });
    check('משיכה תקינה', r.status === 200 && r.json.withdrawal.status === 'pending' && r.json.balances.available === 0);
    const wid = r.json.withdrawal.id;
    // משיכה נוספת כשאין זמין נדחית (היתרה שמורה לבקשה הקיימת)
    r = await post(base, '/cashback/withdraw', { code: 'CB-1001', token: token1b, amount: 1, method: 'bit' });
    check('משיכה כפולה מעל השמור נדחית', r.status === 400);

    // סימון שולם
    r = await post(base, '/cashback/admin/pay', { withdrawalId: wid }, ADMIN);
    check('סימון שולם', r.status === 200 && r.json.withdrawal.status === 'paid');
    r = await get(base, '/cashback/me?code=CB-1001&token=' + token1b);
    check('אחרי תשלום: שולם סה"כ 8', r.json.balances.paidTotal === 8 && r.json.withdrawals[0].status === 'paid');

    // שינוי אחוז החזר + ייבוא בפורמט קבוע בלי כותרות (קוד, סכום, עמלה)
    r = await post(base, '/cashback/admin/settings', { percent: 25 }, ADMIN);
    check('שינוי אחוז ל־25', r.status === 200 && r.json.settings.cashbackPercent === 25);
    r = await post(base, '/cashback/admin/import', { csv: 'CB-1002,400,20' }, ADMIN);
    check('ייבוא בלי כותרות מזכה 25%', r.status === 200 && r.json.credited === 1 && r.json.totalCredit === 5);

    // ----- config ציבורי: קישור שותפים מהשרת (1.9.1) -----
    r = await get(base, '/cashback/config');
    check('config ריק: affiliateLink הוא null, פרמטר af', r.status === 200 && r.json.affiliateLink === null && r.json.trackingParam === 'af', JSON.stringify(r.json));
    // הגדרת קישור עם קוד ניהול שגוי נדחית
    r = await post(base, '/cashback/admin/settings', { affiliateLink: 'https://s.click.aliexpress.com/e/_abc' }, BADADMIN);
    check('הגדרת קישור עם קוד שגוי נדחית', r.status === 403);
    r = await get(base, '/cashback/config');
    check('אחרי ניסיון שגוי ה־config עדיין ריק', r.json.affiliateLink === null);
    // קישור לא תקין (לא http) נדחה
    r = await post(base, '/cashback/admin/settings', { affiliateLink: 'aliexpress.com/item' }, ADMIN);
    check('קישור בלי http נדחה', r.status === 400);
    // הגדרה תקינה דרך הניהול
    r = await post(base, '/cashback/admin/settings', { affiliateLink: 'https://s.click.aliexpress.com/e/_oFq8Zt2', trackingParam: 'af' }, ADMIN);
    check('הגדרת קישור בשרת', r.status === 200 && r.json.settings.affiliateLink === 'https://s.click.aliexpress.com/e/_oFq8Zt2' && r.json.settings.trackingParam === 'af', JSON.stringify(r.json));
    r = await get(base, '/cashback/config');
    check('config מחזיר את הקישור מהשרת', r.status === 200 && r.json.affiliateLink === 'https://s.click.aliexpress.com/e/_oFq8Zt2' && r.json.trackingParam === 'af');
    // שמירת אחוז בלבד לא מוחקת את הקישור
    r = await post(base, '/cashback/admin/settings', { percent: 40 }, ADMIN);
    check('שמירת אחוז שומרת קישור', r.status === 200 && r.json.settings.cashbackPercent === 40 && r.json.settings.affiliateLink === 'https://s.click.aliexpress.com/e/_oFq8Zt2');
    // שינוי שם פרמטר
    r = await post(base, '/cashback/admin/settings', { trackingParam: 'aff_sub' }, ADMIN);
    check('שינוי שם פרמטר', r.status === 200 && r.json.settings.trackingParam === 'aff_sub');
    r = await get(base, '/cashback/config');
    check('config עם פרמטר חדש וקישור קיים', r.json.trackingParam === 'aff_sub' && r.json.affiliateLink === 'https://s.click.aliexpress.com/e/_oFq8Zt2');
    // שם פרמטר פסול נדחה
    r = await post(base, '/cashback/admin/settings', { trackingParam: 'a b&c' }, ADMIN);
    check('שם פרמטר פסול נדחה', r.status === 400);
    // ניהול data כולל את הקישור
    r = await get(base, '/cashback/admin/data', ADMIN);
    check('admin/data כולל קישור ופרמטר', r.json.settings.affiliateLink === 'https://s.click.aliexpress.com/e/_oFq8Zt2' && r.json.settings.trackingParam === 'aff_sub');

    // דף ניהול HTML נטען
    const page = await fetch(base + '/cashback/admin');
    const html = await page.text();
    check('דף ניהול HTML', page.status === 200 && html.includes('ניהול קאשבק'));
    check('דף ניהול כולל שדות קישור שותפים ופרמטר', html.includes('id="affLink"') && html.includes('id="trackParam"'));

    // יחידה: מפרק CSV עם מירכאות ופסיק בתוך שדה
    const rows = mod.cbParseCsv('af,note,commission\n"CB-1001","a,b",12.5');
    check('cbParseCsv מירכאות', rows.length === 2 && rows[1][1] === 'a,b' && rows[1][2] === '12.5');
    check('cbNormCode', mod.cbNormCode('1001') === 'CB-1001' && mod.cbNormCode('cb-1001') === 'CB-1001');
  } finally {
    await close(mod);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('\nתוצאה: ' + pass + ' עברו, ' + fail + ' נכשלו');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
