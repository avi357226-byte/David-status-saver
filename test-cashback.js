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
    check('health כולל cashback', r.json.cashback === 'ok' && r.json.version === '1.10.2' && r.json.services.some(s => s.name === 'cashback') && r.json.services.some(s => s.name === 'aeApiAgent'));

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

    // יחידה: פותר קוד המפנה
    check('cbResolveReferrer: תקין', mod.cbResolveReferrer('CB-1003', { code: 'CB-2000', phone: '0509999999' }) === 'CB-1003');
    check('cbResolveReferrer: לא קיים / ריק', mod.cbResolveReferrer('CB-9999', { code: 'CB-2000', phone: '0509999999' }) === null && mod.cbResolveReferrer('', { code: 'CB-2000', phone: '0509999999' }) === null);
    check('cbResolveReferrer: עצמי לפי קוד', mod.cbResolveReferrer('CB-1003', { code: 'CB-1003', phone: '0509999999' }) === null);
    check('cbResolveReferrer: עצמי לפי טלפון', mod.cbResolveReferrer('CB-1003', { code: 'CB-2000', phone: '+972501111111' }) === null);

    // יחידה: מפרק CSV עם מירכאות ופסיק בתוך שדה
    const rows = mod.cbParseCsv('af,note,commission\n"CB-1001","a,b",12.5');
    check('cbParseCsv מירכאות', rows.length === 2 && rows[1][1] === 'a,b' && rows[1][2] === '12.5');
    check('cbNormCode', mod.cbNormCode('1001') === 'CB-1001' && mod.cbNormCode('cb-1001') === 'CB-1001');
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

  console.log('\nתוצאה: ' + pass + ' עברו, ' + fail + ' נכשלו');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
