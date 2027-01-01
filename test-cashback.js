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
  delete process.env.INVITE_SECRET;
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
async function getText(base, p) {
  const res = await fetch(base + p);
  return { status: res.status, text: await res.text() };
}
async function postForm(base, p, fields) {
  const res = await fetch(base + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString()
  });
  return { status: res.status, text: await res.text() };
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
    check('health כולל cashback', r.json.cashback === 'ok' && r.json.version === '1.11.4' && r.json.services.some(s => s.name === 'cashback') && r.json.services.some(s => s.name === 'aeApiAgent'));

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

    // ----- מינימום משיכה ושער דולר (1.10.5): ברירות מחדל -----
    r = await get(base, '/cashback/config');
    check('config: מינימום משיכה ברירת מחדל ₪50, שער 3.7', r.json.minWithdrawIls === 50 && r.json.usdIlsRate === 3.7, JSON.stringify(r.json));
    r = await get(base, '/cashback/admin/data', ADMIN);
    check('admin/data: הגדרות משיכה בברירת מחדל (50 / 3.7)', r.json.settings.minWithdrawIls === 50 && r.json.settings.usdIlsRate === 3.7, JSON.stringify(r.json.settings));
    // מכבים את המינימום לזרימת הבדיקות הוותיקה (משיכות של דולרים בודדים) —
    // האכיפה עצמה נבדקת במלואה בחלק הייעודי בהמשך הקובץ.
    r = await post(base, '/cashback/admin/settings', { minWithdrawIls: 0 }, ADMIN);
    check('admin/settings: כיבוי מינימום (0) נשמר', r.status === 200 && r.json.settings.minWithdrawIls === 0);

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

    // ----- דף הגדרות בלי JavaScript (1.9.2): /cashback/setup -----
    // מצב נוכחי בשלב זה: אחוז 40, קישור _oFq8Zt2, פרמטר aff_sub.
    let pg = await getText(base, '/cashback/setup');
    check('דף setup נטען עם טופס POST', pg.status === 200 && pg.text.includes('<form') && pg.text.includes('action="/cashback/setup/save"'), 'status=' + pg.status);
    check('דף setup בלי script בכלל', !pg.text.includes('<script'));
    check('דף setup עם ערכים נוכחיים (אחוז 40, פרמטר aff_sub)', pg.text.includes('value="40"') && pg.text.includes('value="aff_sub"'));
    // קוד שגוי → 403, שום דבר לא משתנה
    let sv = await postForm(base, '/cashback/setup/save', { adminCode: 'wrong', affiliateLink: 'https://example.com/should-not-save', percent: '99' });
    check('setup/save עם קוד שגוי → 403 ודף שגיאה', sv.status === 403 && sv.text.includes('קוד ניהול שגוי'), 'status=' + sv.status);
    r = await get(base, '/cashback/config');
    check('אחרי קוד שגוי ב־setup ה־config לא השתנה', r.json.affiliateLink === 'https://s.click.aliexpress.com/e/_oFq8Zt2' && r.json.trackingParam === 'aff_sub');
    // שמירה תקינה: קישור חדש + אחוז 60, פרמטר ריק → לא משתנה
    sv = await postForm(base, '/cashback/setup/save', { adminCode: 'test-admin', affiliateLink: 'https://s.click.aliexpress.com/e/_SETUP1', trackingParam: '', percent: '60' });
    check('setup/save תקין → דף אישור נשמר', sv.status === 200 && sv.text.includes('נשמר'), 'status=' + sv.status);
    r = await get(base, '/cashback/config');
    check('config אחרי setup: קישור חדש, פרמטר ריק לא שינה', r.json.affiliateLink === 'https://s.click.aliexpress.com/e/_SETUP1' && r.json.trackingParam === 'aff_sub', JSON.stringify(r.json));
    r = await get(base, '/cashback/admin/data', ADMIN);
    check('אחוז התעדכן דרך setup ל־60', r.json.settings.cashbackPercent === 60, JSON.stringify(r.json.settings));
    // שדות ריקים לא מוחקים ערכים קיימים
    sv = await postForm(base, '/cashback/setup/save', { adminCode: 'test-admin', affiliateLink: '', trackingParam: '', percent: '' });
    check('setup/save עם שדות ריקים → נשמר בלי שינוי', sv.status === 200 && sv.text.includes('נשמר'));
    r = await get(base, '/cashback/config');
    check('שדה קישור ריק לא מחק את הקישור', r.json.affiliateLink === 'https://s.click.aliexpress.com/e/_SETUP1');
    // ולידציה: קישור בלי http נדחה גם ב־setup
    sv = await postForm(base, '/cashback/setup/save', { adminCode: 'test-admin', affiliateLink: 'aliexpress.com/item' });
    check('setup/save קישור בלי http → 400', sv.status === 400, 'status=' + sv.status);
    r = await get(base, '/cashback/config');
    check('אחרי קישור פסול ב־setup הקישור נשאר', r.json.affiliateLink === 'https://s.click.aliexpress.com/e/_SETUP1');

    // ----- "חבר מביא חבר" (1.10.0): הפניות ובונוס בשקלים -----
    // דף ההגדרות כולל את שדה הבונוס עם ברירת המחדל 5
    pg = await getText(base, '/cashback/setup');
    check('דף setup כולל שדה בונוס חבר מביא חבר (5)', pg.text.includes('name="referralBonus"') && pg.text.includes('בונוס חבר מביא חבר') && pg.text.includes('value="5"'));
    // config חושף את הבונוס לאפליקציה
    r = await get(base, '/cashback/config');
    check('config: בונוס ברירת מחדל 5, תוכנית פעילה', r.json.referralBonusIls === 5 && r.json.referralEnabled === true, JSON.stringify(r.json));

    // מפנה ומופנה ראשון
    r = await post(base, '/cashback/register', { name: 'מפנה ראשי', phone: '0501111111' });
    check('הרשמת מפנה', r.status === 200 && r.json.user.code === 'CB-1003' && r.json.user.referredBy === null && r.json.user.bonusIls === 0 && r.json.user.referralCount === 0 && r.json.user.referralPaidCount === 0, JSON.stringify(r.json.user));
    const refToken = r.json.token;
    r = await post(base, '/cashback/register', { name: 'חבר חדש', phone: '0502222222', ref: 'CB-1003' });
    check('הרשמה עם ref תקין', r.status === 200 && r.json.user.code === 'CB-1004' && r.json.user.referredBy === 'CB-1003', JSON.stringify(r.json.user));
    r = await get(base, '/cashback/me?code=CB-1003&token=' + refToken);
    check('מפנה: referralCount=1, עדיין בלי בונוס', r.json.user.referralCount === 1 && r.json.user.referralPaidCount === 0 && r.json.user.bonusIls === 0, JSON.stringify(r.json.user));

    // ref לא קיים / עצמי — ההרשמה מצליחה וה־referredBy נשאר null
    r = await post(base, '/cashback/register', { name: 'בלי מפנה', phone: '0503333333', ref: 'CB-9999' });
    check('ref לא קיים — מתעלמים, הרשמה מצליחה', r.status === 200 && r.json.user.code === 'CB-1005' && r.json.user.referredBy === null, JSON.stringify(r.json.user));
    r = await post(base, '/cashback/register', { name: 'בלי מפנה', phone: '0503333333', ref: 'CB-1005' });
    check('ref עצמי (אותו קוד/טלפון) — מתעלמים', r.status === 200 && r.json.user.referredBy === null, JSON.stringify(r.json.user));
    // שם שדה חלופי referredBy + קוד מספרי מתנרמל
    r = await post(base, '/cashback/register', { name: 'חבר שני', phone: '0504444444', referredBy: '1003' });
    check('referredBy חלופי + נרמול קוד מספרי', r.status === 200 && r.json.user.code === 'CB-1006' && r.json.user.referredBy === 'CB-1003', JSON.stringify(r.json.user));

    // קנייה ראשונה של המופנה (ייבוא CSV) → בונוס ₪5 למפנה, פעם אחת בלבד
    r = await post(base, '/cashback/admin/import', { csv: 'CB-1004,100,10' }, ADMIN);
    check('ייבוא למופנה זיכה', r.status === 200 && r.json.credited === 1);
    r = await get(base, '/cashback/me?code=CB-1003&token=' + refToken);
    check('בונוס שולם פעם אחת: ₪5', r.json.user.bonusIls === 5 && r.json.user.referralPaidCount === 1 && r.json.user.referralCount === 2, JSON.stringify(r.json.user));
    r = await post(base, '/cashback/admin/import', { csv: 'CB-1004,100,10' }, ADMIN);
    check('ייבוא שני למופנה זיכה', r.status === 200 && r.json.credited === 1);
    r = await get(base, '/cashback/me?code=CB-1003&token=' + refToken);
    check('אין בונוס כפול על קנייה שנייה', r.json.user.bonusIls === 5 && r.json.user.referralPaidCount === 1);
    // זיכוי למשתמש בלי מפנה — אין בונוס לאף אחד
    r = await post(base, '/cashback/admin/import', { csv: 'CB-1005,100,10' }, ADMIN);
    check('ייבוא למשתמש בלי מפנה זיכה', r.status === 200 && r.json.credited === 1);
    r = await get(base, '/cashback/admin/data', ADMIN);
    const u1005 = r.json.users.find(x => x.code === 'CB-1005');
    check('בלי מפנה: bonusIls נשאר 0', !!u1005 && u1005.bonusIls === 0 && u1005.referralPaidCount === 0);
    const u1003 = r.json.users.find(x => x.code === 'CB-1003');
    check('admin/data: מפנה עם bonusIls=5, הפניות ובונוסים', !!u1003 && u1003.bonusIls === 5 && u1003.referralCount === 2 && u1003.referralPaidCount === 1 && u1003.referredBy === null);
    const u1004 = r.json.users.find(x => x.code === 'CB-1004');
    check('admin/data: המופנה מסומן referredBy', !!u1004 && u1004.referredBy === 'CB-1003');

    // שינוי סכום הבונוס מדף ההגדרות: קוד שגוי נדחה, קוד נכון שומר
    sv = await postForm(base, '/cashback/setup/save', { adminCode: 'wrong', referralBonus: '10' });
    check('setup/save בונוס עם קוד שגוי → 403', sv.status === 403, 'status=' + sv.status);
    r = await get(base, '/cashback/config');
    check('אחרי קוד שגוי הבונוס נשאר 5', r.json.referralBonusIls === 5);
    sv = await postForm(base, '/cashback/setup/save', { adminCode: 'test-admin', referralBonus: '10' });
    check('setup/save בונוס 10 → נשמר ומוצג באישור', sv.status === 200 && sv.text.includes('נשמר') && sv.text.includes('₪10'), 'status=' + sv.status);
    r = await get(base, '/cashback/config');
    check('config: בונוס 10, תוכנית פעילה', r.json.referralBonusIls === 10 && r.json.referralEnabled === true);
    // המופנה השני קונה פעם ראשונה → בונוס בסכום החדש
    r = await post(base, '/cashback/admin/import', { csv: 'CB-1006,100,10' }, ADMIN);
    check('ייבוא למופנה שני זיכה', r.status === 200 && r.json.credited === 1);
    r = await get(base, '/cashback/me?code=CB-1003&token=' + refToken);
    check('בונוס שני בסכום החדש: סה"כ ₪15', r.json.user.bonusIls === 15 && r.json.user.referralPaidCount === 2, JSON.stringify(r.json.user));

    // כיבוי התוכנית (0): מופנה חדש קונה פעם ראשונה → אין בונוס
    sv = await postForm(base, '/cashback/setup/save', { adminCode: 'test-admin', referralBonus: '0' });
    check('setup/save בונוס 0 → נשמר', sv.status === 200);
    r = await get(base, '/cashback/config');
    check('config: תוכנית כבויה', r.json.referralBonusIls === 0 && r.json.referralEnabled === false);
    r = await post(base, '/cashback/register', { name: 'חבר שלישי', phone: '0505555555', ref: 'CB-1003' });
    check('הרשמה עם ref כשהתוכנית כבויה', r.status === 200 && r.json.user.code === 'CB-1007' && r.json.user.referredBy === 'CB-1003', JSON.stringify(r.json.user));
    r = await post(base, '/cashback/admin/import', { csv: 'CB-1007,100,10' }, ADMIN);
    check('ייבוא למופנה שלישי זיכה', r.status === 200 && r.json.credited === 1);
    r = await get(base, '/cashback/me?code=CB-1003&token=' + refToken);
    check('כבוי: אין בונוס על קנייה ראשונה', r.json.user.bonusIls === 15 && r.json.user.referralPaidCount === 2 && r.json.user.referralCount === 3, JSON.stringify(r.json.user));

    // אותו שינוי דרך ניהול ה־JSON: ערך פסול נדחה, 0 תקין
    r = await post(base, '/cashback/admin/settings', { referralBonusIls: 101 }, ADMIN);
    check('admin/settings בונוס מעל 100 נדחה', r.status === 400);
    r = await post(base, '/cashback/admin/settings', { referralBonusIls: 0 }, ADMIN);
    check('admin/settings בונוס 0 נשמר', r.status === 200 && r.json.settings.referralBonusIls === 0);

    // הבונוס מופיע בניהול ליד בקשת משיכה של המפנה (סכום $ ובונוס ₪ יחד)
    r = await post(base, '/cashback/admin/import', { csv: 'CB-1003,200,20' }, ADMIN);
    check('ייבוא למפנה עצמו זיכה', r.status === 200 && r.json.credited === 1);
    r = await post(base, '/cashback/admin/approve', {}, ADMIN);
    check('אישור ממתינים לפני משיכת המפנה', r.status === 200);
    r = await get(base, '/cashback/me?code=CB-1003&token=' + refToken);
    const refAvail = r.json.balances.available;
    check('למפנה יש יתרה זמינה למשיכה', refAvail > 0, JSON.stringify(r.json.balances));
    r = await post(base, '/cashback/withdraw', { code: 'CB-1003', token: refToken, amount: refAvail, method: 'bit' });
    check('משיכת המפנה נוצרה', r.status === 200 && r.json.withdrawal.status === 'pending', JSON.stringify(r.json));
    r = await get(base, '/cashback/admin/data', ADMIN);
    const wd = r.json.pendingWithdrawals.find(x => x.userCode === 'CB-1003');
    check('admin/data: ליד המשיכה מופיע בונוס ₪15', !!wd && wd.userBonusIls === 15 && wd.amount === refAvail, JSON.stringify(wd));

    // ----- קישורי הזמנה אישיים חתומים (1.10.4) -----
    // הסוד בבדיקות: INVITE_SECRET לא מוגדר → קוד הניהול 'test-admin'.
    const cryptoT = require('crypto');
    const invSig = (ref, exp) => cryptoT.createHmac('sha256', 'test-admin').update(ref + '.' + exp).digest('hex');
    // config חושף את תוקף הקישור
    r = await get(base, '/cashback/config');
    check('config: inviteValidDays=3', r.json.inviteValidDays === 3, JSON.stringify(r.json));
    // דף ההגדרות כולל את טופס הקישור הראשי ואת תנאי 3 הימים
    pg = await getText(base, '/cashback/setup');
    check('דף setup כולל טופס קישור הזמנה ראשי + תנאי 3 ימים', pg.text.includes('action="/cashback/setup/my-invite-link"') && pg.text.includes('קישור ההזמנה הראשי שלי') && pg.text.includes('3 ימים'));
    // הזדהות כמו /me: בלי פרטים או עם טוקן שגוי → 401
    r = await get(base, '/cashback/invite-link');
    check('invite-link בלי הזדהות → 401', r.status === 401, 'status=' + r.status);
    r = await get(base, '/cashback/invite-link?code=CB-1003&token=wrong');
    check('invite-link טוקן שגוי → 401', r.status === 401);
    // code+token תקינים → קישור חתום, exp = עכשיו + 3 ימים
    r = await get(base, '/cashback/invite-link?code=CB-1003&token=' + refToken);
    check('invite-link מחזיר קישור הצטרפות', r.status === 200 && typeof r.json.url === 'string' && r.json.url.includes('/cashback/join?ref=CB-1003'), JSON.stringify(r.json));
    const invUrl = new URL(r.json.url);
    const invExp = Number(invUrl.searchParams.get('exp'));
    const invSigVal = invUrl.searchParams.get('sig');
    check('invite-link: expiresAt = exp = עכשיו+3 ימים', r.json.expiresAt === invExp && Math.abs(invExp - (Math.floor(Date.now() / 1000) + 3 * 24 * 3600)) < 120, 'exp=' + invExp);
    check('invite-link: החתימה מתאמתת (HMAC על ref.exp)', invSigVal === invSig('CB-1003', invExp) && invSigVal === mod.cbInviteSig('CB-1003', invExp));
    // דף הצטרפות תקף: כותרת, קוד מזמין, שורת תוקף, טופס עם שדות נסתרים
    let jp = await getText(base, invUrl.pathname + invUrl.search);
    check('join תקף: כותרת הזמנה + קוד מזמין', jp.status === 200 && jp.text.includes('הוזמנת להצטרף') && jp.text.includes('CB-1003'), 'status=' + jp.status);
    check('join תקף: שורת "תקף להצטרפות עם בונוס עד"', jp.text.includes('תקף להצטרפות עם בונוס עד'));
    check('join תקף: טופס עם ref/exp/sig נסתרים', jp.text.includes('name="ref" value="CB-1003"') && jp.text.includes('name="exp"') && jp.text.includes('name="sig" value="' + invSigVal + '"'));
    // הרשמה דרך טופס ההצטרפות התקף → דף הצלחה וה־referredBy נשמר
    let jf = await postForm(base, '/cashback/register', { name: 'מצטרף מהקישור', phone: '0508888888', ref: 'CB-1003', exp: String(invExp), sig: invSigVal });
    check('הרשמה מטופס join תקף → דף הצלחה עם הקוד', jf.status === 200 && jf.text.includes('נרשמת בהצלחה') && jf.text.includes('CB-1008'), 'status=' + jf.status);
    r = await get(base, '/cashback/admin/data', ADMIN);
    const uJoin = r.json.users.find(x => x.code === 'CB-1008');
    check('join תקף: referredBy=CB-1003 נשמר', !!uJoin && uJoin.referredBy === 'CB-1003', JSON.stringify(uJoin));
    // אותו אימות גם בנתיב ה־JSON של האפליקציה
    r = await post(base, '/cashback/register', { name: 'מצטרף JSON', phone: '0508888889', ref: 'CB-1003', exp: invExp, sig: invSigVal });
    check('register JSON עם חתימה תקפה → referredBy', r.status === 200 && r.json.user.referredBy === 'CB-1003', JSON.stringify(r.json.user));
    // פג תוקף: exp בעבר עם חתימה נכונה לאותו exp → הודעה וטופס בלי ref
    const pastExp = Math.floor(Date.now() / 1000) - 3600;
    const pastSig = invSig('CB-1003', pastExp);
    jp = await getText(base, '/cashback/join?ref=CB-1003&exp=' + pastExp + '&sig=' + pastSig);
    check('join פג: הודעת "הקישור לבונוס פג תוקף"', jp.status === 200 && jp.text.includes('הקישור לבונוס פג תוקף'));
    check('join פג: טופס בלי שדה ref', !jp.text.includes('name="ref"'));
    jf = await postForm(base, '/cashback/register', { name: 'מצטרף פג', phone: '0508888890', ref: 'CB-1003', exp: String(pastExp), sig: pastSig });
    check('הרשמה עם חתימה פגה → מצליחה כהרשמה רגילה', jf.status === 200 && jf.text.includes('נרשמת בהצלחה'));
    r = await get(base, '/cashback/admin/data', ADMIN);
    const uExp = r.json.users.find(x => x.phone === '+972508888890');
    check('חתימה פגה: referredBy נופל ל־null', !!uExp && uExp.referredBy === null, JSON.stringify(uExp));
    // חתימה מזויפת עם exp עתידי → כמו פג תוקף
    const futExp = Math.floor(Date.now() / 1000) + 24 * 3600;
    jp = await getText(base, '/cashback/join?ref=CB-1003&exp=' + futExp + '&sig=' + 'a'.repeat(64));
    check('join מזויף: הודעת פג תוקף וטופס בלי ref', jp.status === 200 && jp.text.includes('הקישור לבונוס פג תוקף') && !jp.text.includes('name="ref"'));
    // קוד מפנה לא קיים — גם עם חתימה מתמטית נכונה לאותו קוד
    jp = await getText(base, '/cashback/join?ref=CB-9999&exp=' + futExp + '&sig=' + invSig('CB-9999', futExp));
    check('join קוד לא קיים: כמו חתימה שגויה', jp.status === 200 && jp.text.includes('הקישור לבונוס פג תוקף') && !jp.text.includes('name="ref"'));
    // קלט זבל — אף פעם לא 500
    jp = await getText(base, '/cashback/join?ref=%&exp=abc&sig=');
    check('join קלט זבל → 200 בלי קריסה', jp.status === 200 && jp.text.includes('הקישור לבונוס פג תוקף'));
    // הקישור הראשי של הבעלים מדף ההגדרות: קוד שגוי → 403, נכון → קישור של CB-1001
    let mi = await postForm(base, '/cashback/setup/my-invite-link', { adminCode: 'wrong' });
    check('my-invite-link קוד ניהול שגוי → 403', mi.status === 403, 'status=' + mi.status);
    mi = await postForm(base, '/cashback/setup/my-invite-link', { adminCode: 'test-admin' });
    check('my-invite-link: קישור של CB-1001 + תוקף + תנאי 3 ימים', mi.status === 200 && mi.text.includes('/cashback/join?ref=CB-1001') && mi.text.includes('תקף להצטרפות עם בונוס עד') && mi.text.includes('3 ימים'), 'status=' + mi.status);
    const mLink = mi.text.match(/\/cashback\/join\?ref=CB-1001&(?:amp;)?exp=\d+&(?:amp;)?sig=[0-9a-f]+/);
    check('my-invite-link: הקישור נחלץ מדף התוצאה', !!mLink);
    if (mLink) {
      const ownerJoin = await getText(base, mLink[0].replace(/&amp;/g, '&'));
      check('הקישור הראשי פותח דף הצטרפות תקף', ownerJoin.status === 200 && ownerJoin.text.includes('הוזמנת להצטרף') && ownerJoin.text.includes('name="ref" value="CB-1001"'));
    }
    // יחידה: אימות החתימה
    check('cbInviteCheck: תקין/פג/מזויף', mod.cbInviteCheck('CB-1003', invExp, invSigVal) === true && mod.cbInviteCheck('CB-1003', pastExp, pastSig) === false && mod.cbInviteCheck('CB-1003', futExp, 'a'.repeat(64)) === false);
    check('CB_INVITE_VALID_DAYS=3', mod.CB_INVITE_VALID_DAYS === 3);

    // יחידה: פותר קוד המפנה
    check('cbResolveReferrer: תקין', mod.cbResolveReferrer('CB-1003', { code: 'CB-2000', phone: '0509999999' }) === 'CB-1003');
    check('cbResolveReferrer: לא קיים / ריק', mod.cbResolveReferrer('CB-9999', { code: 'CB-2000', phone: '0509999999' }) === null && mod.cbResolveReferrer('', { code: 'CB-2000', phone: '0509999999' }) === null);
    check('cbResolveReferrer: עצמי לפי קוד', mod.cbResolveReferrer('CB-1003', { code: 'CB-1003', phone: '0509999999' }) === null);
    check('cbResolveReferrer: עצמי לפי טלפון', mod.cbResolveReferrer('CB-1003', { code: 'CB-2000', phone: '+972501111111' }) === null);

    // יחידה: מפרק CSV עם מירכאות ופסיק בתוך שדה
    const rows = mod.cbParseCsv('af,note,commission\n"CB-1001","a,b",12.5');
    check('cbParseCsv מירכאות', rows.length === 2 && rows[1][1] === 'a,b' && rows[1][2] === '12.5');
    check('cbNormCode', mod.cbNormCode('1001') === 'CB-1001' && mod.cbNormCode('cb-1001') === 'CB-1001');

    // ----- מינימום משיכה (1.10.5): אכיפה, שמירה מדף ההגדרות ומהניהול -----
    // משתמש חדש עם יתרה זמינה: ייבוא עמלה 40 באחוז הנוכחי (60) → זיכוי $24.
    r = await post(base, '/cashback/register', { name: 'בודק משיכה', phone: '0509999998' });
    check('הרשמת בודק משיכה', r.status === 200, JSON.stringify(r.json));
    const wdCode = r.json.user.code, wdToken = r.json.token;
    r = await post(base, '/cashback/admin/import', { csv: wdCode + ',200,40' }, ADMIN);
    check('ייבוא לבודק המשיכה זיכה $24', r.status === 200 && r.json.credited === 1 && r.json.totalCredit === 24, JSON.stringify(r.json));
    r = await post(base, '/cashback/admin/approve', {}, ADMIN);
    check('אישור ממתינים לבודק המשיכה', r.status === 200);
    r = await get(base, '/cashback/me?code=' + wdCode + '&token=' + wdToken);
    check('לבודק המשיכה זמין $24', r.json.balances.available === 24, JSON.stringify(r.json.balances));

    // הפעלת המינימום דרך הניהול + חשיפה ב־config
    r = await post(base, '/cashback/admin/settings', { minWithdrawIls: 50, usdIlsRate: 3.7 }, ADMIN);
    check('admin/settings: מינימום 50 ושער 3.7 נשמרו', r.status === 200 && r.json.settings.minWithdrawIls === 50 && r.json.settings.usdIlsRate === 3.7, JSON.stringify(r.json));
    r = await get(base, '/cashback/config');
    check('config: מינימום 50 ושער 3.7 חשופים לאפליקציה', r.json.minWithdrawIls === 50 && r.json.usdIlsRate === 3.7);
    // ערכים פסולים נדחים; שער עם 3 ספרות עשרוניות תקין
    r = await post(base, '/cashback/admin/settings', { minWithdrawIls: -5 }, ADMIN);
    check('admin/settings: מינימום שלילי נדחה', r.status === 400);
    r = await post(base, '/cashback/admin/settings', { minWithdrawIls: 10001 }, ADMIN);
    check('admin/settings: מינימום מעל 10000 נדחה', r.status === 400);
    r = await post(base, '/cashback/admin/settings', { usdIlsRate: 1.5 }, ADMIN);
    check('admin/settings: שער מתחת ל־2 נדחה', r.status === 400);
    r = await post(base, '/cashback/admin/settings', { usdIlsRate: 6.5 }, ADMIN);
    check('admin/settings: שער מעל 6 נדחה', r.status === 400);
    r = await post(base, '/cashback/admin/settings', { usdIlsRate: 3.755 }, ADMIN);
    check('admin/settings: שער 3.755 (3 ספרות) נשמר', r.status === 200 && r.json.settings.usdIlsRate === 3.755);
    r = await post(base, '/cashback/admin/settings', { usdIlsRate: 3.7 }, ADMIN);
    check('admin/settings: שער חזרה ל־3.7', r.status === 200 && r.json.settings.usdIlsRate === 3.7);
    r = await get(base, '/cashback/config');
    check('אחרי ערכים פסולים ההגדרות נשארו 50 / 3.7', r.json.minWithdrawIls === 50 && r.json.usdIlsRate === 3.7);

    // אכיפה: $10 × 3.7 = ₪37 < 50 → נדחה עם ההודעה בעברית; $14 × 3.7 = ₪51.8 → מתקבל
    r = await post(base, '/cashback/withdraw', { code: wdCode, token: wdToken, amount: 10, method: 'bit' });
    check('משיכה $10 (₪37) מתחת למינימום נדחית עם הודעה בעברית', r.status === 400 && r.json.error === 'אפשר למשוך רק מ־₪50 ומעלה' && r.json.minWithdrawIls === 50 && r.json.amountIls === 37, JSON.stringify(r.json));
    r = await post(base, '/cashback/withdraw', { code: wdCode, token: wdToken, amount: 14, method: 'bit' });
    check('משיכה $14 (₪51.8) מעל המינימום מתקבלת', r.status === 200 && r.json.withdrawal.status === 'pending' && r.json.balances.available === 10, JSON.stringify(r.json));

    // דף ההגדרות: הכרטיס קיים עם הערכים הנוכחיים; קוד שגוי → 403;
    // ערך פסול → דף שגיאה וכלום לא נשמר; שמירה תקינה עוברת ל־config.
    pg = await getText(base, '/cashback/setup');
    check('דף setup כולל כרטיס "משיכה ומטבע" עם הערכים (50 / 3.7)', pg.text.includes('action="/cashback/setup/withdraw-settings"') && pg.text.includes('name="minWithdrawIls"') && pg.text.includes('name="usdIlsRate"') && pg.text.includes('value="50"') && pg.text.includes('value="3.7"'));
    let ws = await postForm(base, '/cashback/setup/withdraw-settings', { adminCode: 'wrong', minWithdrawIls: '80', usdIlsRate: '3.9' });
    check('withdraw-settings עם קוד שגוי → 403', ws.status === 403, 'status=' + ws.status);
    ws = await postForm(base, '/cashback/setup/withdraw-settings', { adminCode: 'test-admin', minWithdrawIls: '99999', usdIlsRate: '3.9' });
    check('withdraw-settings מינימום פסול → 400 ודף שגיאה', ws.status === 400 && ws.text.includes('מינימום משיכה לא תקין'), 'status=' + ws.status);
    ws = await postForm(base, '/cashback/setup/withdraw-settings', { adminCode: 'test-admin', minWithdrawIls: '100', usdIlsRate: '9' });
    check('withdraw-settings שער פסול → 400 ודף שגיאה', ws.status === 400 && ws.text.includes('שער דולר לא תקין'), 'status=' + ws.status);
    r = await get(base, '/cashback/config');
    check('אחרי ערכים פסולים ב־setup ההגדרות לא השתנו (50 / 3.7)', r.json.minWithdrawIls === 50 && r.json.usdIlsRate === 3.7);
    ws = await postForm(base, '/cashback/setup/withdraw-settings', { adminCode: 'test-admin', minWithdrawIls: '100', usdIlsRate: '3.9' });
    check('withdraw-settings תקין → נשמר', ws.status === 200 && ws.text.includes('הגדרות המשיכה נשמרו'), 'status=' + ws.status);
    r = await get(base, '/cashback/config');
    check('config אחרי setup: מינימום 100, שער 3.9', r.json.minWithdrawIls === 100 && r.json.usdIlsRate === 3.9, JSON.stringify(r.json));
    // שדה ריק ב־setup = בלי שינוי
    ws = await postForm(base, '/cashback/setup/withdraw-settings', { adminCode: 'test-admin', minWithdrawIls: '', usdIlsRate: '' });
    check('withdraw-settings שדות ריקים → נשמר בלי שינוי', ws.status === 200);
    r = await get(base, '/cashback/config');
    check('אחרי שדות ריקים ההגדרות נשארו 100 / 3.9', r.json.minWithdrawIls === 100 && r.json.usdIlsRate === 3.9);
    // מינימום 0 מכבה את האכיפה לגמרי — גם משיכה קטנה עוברת
    r = await post(base, '/cashback/admin/settings', { minWithdrawIls: 0, usdIlsRate: 3.7 }, ADMIN);
    check('admin/settings: מינימום 0 (כבוי) נשמר', r.status === 200 && r.json.settings.minWithdrawIls === 0);
    r = await post(base, '/cashback/withdraw', { code: wdCode, token: wdToken, amount: 1, method: 'bit' });
    check('מינימום 0: משיכה קטנה של $1 מתקבלת', r.status === 200 && r.json.withdrawal.status === 'pending', JSON.stringify(r.json));
  } finally {
    await close(mod);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ---------- בונוס הפניה דרך סנכרון ה־API (שרת נפרד, מפתחות דמה) ----------
  // אותו cbAddCredit משותף: זיכוי ראשון שנוצר מהסנכרון משלם בונוס למפנה.
  {
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-test-ae-'));
    for (const k of Object.keys(require.cache)) delete require.cache[k];
    process.env.DATA_DIR = dir2;
    process.env.CASHBACK_ADMIN_CODE = 'test-admin';
    process.env.AE_APP_KEY = 'test-key';
    process.env.AE_APP_SECRET = 'test-secret';
    delete process.env.NODE_ENV;
    delete process.env.GEMINI_API_KEY;
    const mod2 = require('./server.js');
    const base2 = await listen(mod2);
    try {
      let r = await post(base2, '/cashback/register', { name: 'מפנה API', phone: '0506666666' });
      const refTok2 = r.json.token;
      check('AE: מפנה נרשם CB-1001', r.json.user.code === 'CB-1001', JSON.stringify(r.json.user));
      r = await post(base2, '/cashback/register', { name: 'חבר API', phone: '0507777777', ref: 'CB-1001' });
      check('AE: חבר נרשם עם מפנה', r.json.user.code === 'CB-1002' && r.json.user.referredBy === 'CB-1001', JSON.stringify(r.json.user));
      mod2.__setAeTransport(async () => JSON.stringify({
        aliexpress_affiliate_order_list_response: { resp_result: { resp_code: 200, resp_msg: 'success', result: { current_page_no: 1, total_record_count: 1, orders: { order: [{ order_id: 'R1', order_amount: '50.00', paid_commission: 10, order_status: 'Payment Completed', sub_id: 'CB-1002' }] } } } }
      }));
      r = await post(base2, '/cashback/admin/ae-sync', {}, ADMIN);
      check('AE: סנכרון זיכה את החבר', r.status === 200 && r.json.credited === 1, JSON.stringify(r.json));
      r = await get(base2, '/cashback/me?code=CB-1001&token=' + refTok2);
      check('AE: בונוס ₪5 למפנה מהסנכרון', r.json.user.bonusIls === 5 && r.json.user.referralPaidCount === 1 && r.json.user.referralCount === 1, JSON.stringify(r.json.user));
      r = await post(base2, '/cashback/admin/ae-sync', {}, ADMIN);
      check('AE: סנכרון חוזר בלי זיכוי כפול', r.status === 200 && r.json.credited === 0, JSON.stringify(r.json));
      r = await get(base2, '/cashback/me?code=CB-1001&token=' + refTok2);
      check('AE: הבונוס לא שולם שוב', r.json.user.bonusIls === 5 && r.json.user.referralPaidCount === 1);
    } finally {
      await close(mod2);
      delete process.env.AE_APP_KEY;
      delete process.env.AE_APP_SECRET;
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  }

  // ---------- קישור הזמנה בשרת ריק (1.10.4): אין משתמשים עדיין ----------
  {
    const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-test-inv-'));
    const mod3 = freshServer(dir3);
    const base3 = await listen(mod3);
    try {
      const mi = await postForm(base3, '/cashback/setup/my-invite-link', { adminCode: 'test-admin' });
      check('my-invite-link בלי משתמשים → דף שגיאה "הירשם קודם"', mi.status === 400 && mi.text.includes('עדיין אין משתמשים'), 'status=' + mi.status);
      const jp = await getText(base3, '/cashback/join?ref=CB-1001&exp=9999999999&sig=xyz');
      check('join בשרת ריק → 200 עם הודעת פג תוקף', jp.status === 200 && jp.text.includes('הקישור לבונוס פג תוקף'));
      let r = await get(base3, '/cashback/invite-link?code=CB-1001&token=x');
      check('invite-link למשתמש לא קיים → 401', r.status === 401);
    } finally {
      await close(mod3);
      fs.rmSync(dir3, { recursive: true, force: true });
    }
  }

  console.log('\nתוצאה: ' + pass + ' עברו, ' + fail + ' נכשלו');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
