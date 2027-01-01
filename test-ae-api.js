// בדיקות לסוכן AliExpress Affiliate API (1.9.3) — בלי מפתח אמיתי:
// transport מזויף מחליף את הקריאה ל־api-sg.aliexpress.com, והחתימה נבדקת
// מול הסוד של הבדיקה. הרצה: node test-ae-api.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

let pass = 0, fail = 0;
function check(name, ok, extra) {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ FAIL: ' + name + (extra ? ' — ' + extra : '')); }
}

const SECRET_TEST = 'test-ae-secret-abcdef';
function freshServer(dataDir, withKeys) {
  for (const k of Object.keys(require.cache)) delete require.cache[k];
  process.env.DATA_DIR = dataDir;
  process.env.CASHBACK_ADMIN_CODE = 'test-admin';
  delete process.env.NODE_ENV;
  delete process.env.GEMINI_API_KEY;
  if (withKeys) { process.env.AE_APP_KEY = '12345678'; process.env.AE_APP_SECRET = SECRET_TEST; }
  else { delete process.env.AE_APP_KEY; delete process.env.AE_APP_SECRET; }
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
  return { status: res.status, json, text: JSON.stringify(json || {}) };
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

function orderListResponse(orders) {
  return JSON.stringify({
    aliexpress_affiliate_order_list_response: {
      resp_result: { resp_code: 200, resp_msg: 'success', result: { current_page_no: 1, total_record_count: orders.length, orders: { order: orders } } }
    }
  });
}

(async () => {
  // ---------- חלק א: בלי מפתחות — "לא מוגדר", שום קריסה ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ae-test-a-'));
    const mod = freshServer(dir, false);
    const base = await listen(mod);
    try {
      let r = await get(base, '/health');
      check('health 1.11.2 + aeApiAgent not-configured', r.json.version === '1.11.4' && r.json.aeApiAgent === 'not-configured' && r.json.services.some(s => s.name === 'aeApiAgent'));
      r = await get(base, '/cashback/api-status?admin=test-admin');
      check('api-status בלי מפתחות: configured=false', r.status === 200 && r.json.configured === false && r.json.error === 'not_configured' && r.json.ok === false, JSON.stringify(r.json));
      r = await get(base, '/cashback/api-status');
      check('api-status בלי קוד ניהול → 403', r.status === 403);
      const page = await getText(base, '/cashback/setup');
      check('דף setup מראה API לא מוגדר', page.text.includes('לא מוגדר') && page.text.includes('/cashback/setup/sync'));
      const syncPage = await postForm(base, '/cashback/setup/sync', { adminCode: 'test-admin' });
      check('sync בלי מפתחות → דף תוצאה עם שגיאת הגדרה', syncPage.status === 200 && syncPage.text.includes('not_configured') === false && syncPage.text.includes('לא מוגדר בשרת'), syncPage.text.slice(0, 200));
      r = await get(base, '/cashback/config');
      check('config קיים כרגיל', r.status === 200 && r.json.ok === true);
    } finally { await close(mod); }
  }

  // ---------- חלק ב: עם מפתחות דמה + transport מזויף ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ae-test-b-'));
    const mod = freshServer(dir, true);
    const base = await listen(mod);
    try {
      // משתמש רשום → CB-1001
      let r = await post(base, '/cashback/register', { name: 'בודק', phone: '0501234567' });
      const code = r.json.user.code, token = r.json.token;
      check('נרשם CB-1001', code === 'CB-1001', JSON.stringify(r.json));

      let signOk = true, sawMethods = [], sawSignMethods = [];
      let phase = 1;
      mod.__setAeTransport(async (url, bodyStr) => {
        const params = Object.fromEntries(new URLSearchParams(bodyStr));
        sawMethods.push(params.method);
        sawSignMethods.push(params.sign_method);
        // אימות חתימה: בנייה מחדש לפי הפרוטוקול
        const sign = params.sign; delete params.sign;
        let baseStr = '';
        for (const k of Object.keys(params).sort()) baseStr += k + params[k];
        const expect = crypto.createHmac('sha256', SECRET_TEST).update(baseStr).digest('hex').toUpperCase();
        if (expect !== sign) signOk = false;
        if (params.method === 'aliexpress.affiliate.link.generate') {
          return JSON.stringify({ aliexpress_affiliate_link_generate_response: { resp_result: { resp_code: 200, result: { promotion_links: { promotion_link: [{ promotion_link: 'https://s.click.aliexpress.com/e/_test123', source_value: params.urls }] } } } } });
        }
        if (phase === 1) {
          return orderListResponse([
            { order_id: 'A1', order_amount: '40.00', estimated_commission: 10, order_status: 'Wait buyer accept', sub_id: 'CB-1001' },
            { order_id: 'A2', order_amount: '80.00', paid_commission: 20, order_status: 'Buyer confirmed receipt', sub_id: 'CB-1001' },
            { order_id: 'A3', order_amount: '15.00', estimated_commission: 3, order_status: 'Wait buyer accept' },
            { order_id: 'A4', order_amount: '99.00', estimated_commission: 9, order_status: 'Invalid', sub_id: 'CB-1001' }
          ]);
        }
        // phase 2: A1 הושלמה, A2 הוחזרה
        return orderListResponse([
          { order_id: 'A1', order_amount: '40.00', estimated_commission: 10, order_status: 'Completed', sub_id: 'CB-1001' },
          { order_id: 'A2', order_amount: '80.00', paid_commission: 20, order_status: 'Invalid', sub_id: 'CB-1001' }
        ]);
      });

      r = await get(base, '/cashback/api-status?admin=test-admin');
      check('api-status עם מפתחות: configured=true', r.json.configured === true && r.json.ok === true, JSON.stringify(r.json));
      check('api-status לא מכיל את הסוד', !JSON.stringify(r.json).includes(SECRET_TEST));

      r = await post(base, '/cashback/admin/ae-sync', {}, ADMIN);
      check('sync1: fetched=4 credited=2 unmatched=1', r.json.fetched === 4 && r.json.credited === 2 && r.json.unmatched === 1, JSON.stringify(r.json));
      check('חתימת HMAC תקינה בכל הקריאות', signOk);
      check('sign_method הוא hmac-sha256 בכל הקריאות (1.9.5)', sawSignMethods.length > 0 && sawSignMethods.every(m => m === 'hmac-sha256'), sawSignMethods.join(','));
      check('נקראה order.list', sawMethods.includes('aliexpress.affiliate.order.list'));

      r = await get(base, '/cashback/me?code=' + code + '&token=' + token);
      check('יתרות אחרי sync1: ממתין 5, זמין 10', r.json.balances.pending === 5 && r.json.balances.available === 10, JSON.stringify(r.json.balances));

      r = await post(base, '/cashback/admin/ae-sync', {}, ADMIN);
      check('sync חוזר על אותם נתונים: בלי זיכוי כפול', r.json.credited === 0, JSON.stringify(r.json));
      r = await get(base, '/cashback/me?code=' + code + '&token=' + token);
      check('יתרות לא השתנו בסנכרון חוזר', r.json.balances.pending === 5 && r.json.balances.available === 10, JSON.stringify(r.json.balances));

      phase = 2;
      r = await post(base, '/cashback/admin/ae-sync', {}, ADMIN);
      check('sync2: updated=1 removed=1', r.json.updated === 1 && r.json.removed === 1, JSON.stringify(r.json));
      r = await get(base, '/cashback/me?code=' + code + '&token=' + token);
      check('יתרות אחרי sync2: ממתין 0, זמין 5', r.json.balances.pending === 0 && r.json.balances.available === 5, JSON.stringify(r.json.balances));

      r = await get(base, '/cashback/admin/data', ADMIN);
      check('admin/data: לא־משויכים מכיל את A3', r.json.ae && r.json.ae.unmatched.some(u => u.orderId === 'A3'), JSON.stringify(r.json.ae && r.json.ae.unmatched));
      check('admin/data לא מכיל את הסוד', !JSON.stringify(r.json).includes(SECRET_TEST));

      r = await post(base, '/cashback/admin/ae-link', { url: 'https://www.aliexpress.com/item/123.html' }, ADMIN);
      check('ae-link מחזיר קישור שותפים', r.status === 200 && r.json.link === 'https://s.click.aliexpress.com/e/_test123', JSON.stringify(r.json));

      r = await get(base, '/cashback/api-status?admin=test-admin');
      check('api-status אחרי sync: lastSync>0 בלי שגיאה', r.json.lastSync > 0 && r.json.ok === true && r.json.lastResult && r.json.lastResult.fetched === 2, JSON.stringify(r.json));

      const rawDir = path.join(dir, 'cashback', 'ae-raw');
      check('JSON גולמי נשמר לדיבוג', fs.existsSync(rawDir) && fs.readdirSync(rawDir).length >= 1);

      const page = await getText(base, '/cashback/setup');
      check('דף setup מראה API מוגדר + סנכרון אחרון', page.text.includes('מוגדר') && page.text.includes('סנכרון אחרון'));
    } finally { await close(mod); }
  }

  // ---------- חלק ג: error_response אמיתי — הפירוט לא נבלע (1.9.5) ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ae-test-c-'));
    const mod = freshServer(dir, true);
    const base = await listen(mod);
    try {
      const SUB = 'The signature is invalid, please verify your parameters';
      mod.__setAeTransport(async () => JSON.stringify({
        error_response: { code: '27', msg: 'Invalid signature', sub_code: 'isv.invalid-signature', sub_msg: SUB, request_id: 'req-test-1' }
      }));

      let r = await post(base, '/cashback/admin/ae-sync', {}, ADMIN);
      check('sync כושל: error מכיל את פירוט AliExpress (sub_msg)', r.json && typeof r.json.error === 'string' && r.json.error.includes(SUB), JSON.stringify(r.json));
      check('sync כושל: error הוא לא רק הקוד הגנרי ae_api_error', !!r.json && r.json.error !== 'ae_api_error', JSON.stringify(r.json && r.json.error));

      r = await get(base, '/cashback/api-status?admin=test-admin');
      check('api-status: error מכיל את הפירוט המלא', r.json.ok === false && typeof r.json.error === 'string' && r.json.error.includes(SUB), JSON.stringify(r.json));
      check('api-status: lastResult.error מכיל את הפירוט המלא', !!(r.json.lastResult && typeof r.json.lastResult.error === 'string' && r.json.lastResult.error.includes(SUB)), JSON.stringify(r.json.lastResult));
      check('api-status לא מכיל את הסוד', !JSON.stringify(r.json).includes(SECRET_TEST));

      const syncPage = await postForm(base, '/cashback/setup/sync', { adminCode: 'test-admin' });
      check('דף תוצאת הסנכרון מדפיס את פירוט השגיאה', syncPage.status === 200 && syncPage.text.includes(SUB), syncPage.text.slice(0, 300));

      const errFile = path.join(dir, 'cashback', 'ae-raw', 'last-error.json');
      check('ae-raw/last-error.json נשמר', fs.existsSync(errFile));
      if (fs.existsSync(errFile)) {
        const raw = fs.readFileSync(errFile, 'utf8');
        const parsed = JSON.parse(raw);
        check('last-error.json הוא ה־error_response הגולמי', parsed.sub_msg === SUB && parsed.code === '27' && parsed.sub_code === 'isv.invalid-signature', raw.slice(0, 200));
        check('last-error.json לא מכיל את הסוד', !raw.includes(SECRET_TEST));
      }
    } finally { await close(mod); }
  }

  // ---------- חלק ד: פרמטר status חובה + מיזוג ודה־דופ (1.9.6) ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ae-test-d-'));
    const mod = freshServer(dir, true);
    const base = await listen(mod);
    try {
      let r = await post(base, '/cashback/register', { name: 'בודק', phone: '0501234567' });
      const code = r.json.user.code, token = r.json.token;
      check('חלק ד: נרשם CB-1001', code === 'CB-1001', JSON.stringify(r.json));

      const calls = [];
      let signOkD = true;
      mod.__setAeTransport(async (url, bodyStr) => {
        const params = Object.fromEntries(new URLSearchParams(bodyStr));
        const sign = params.sign; delete params.sign;
        let baseStr = '';
        for (const k of Object.keys(params).sort()) baseStr += k + params[k];
        if (crypto.createHmac('sha256', SECRET_TEST).update(baseStr).digest('hex').toUpperCase() !== sign) signOkD = false;
        if (params.method !== 'aliexpress.affiliate.order.list') return orderListResponse([]);
        calls.push({ status: params.status, page_no: params.page_no });
        if (params.status === 'Payment Completed') {
          if (params.page_no === '1') {
            const fifty = [];
            for (let i = 1; i <= 50; i++) fifty.push({ order_id: 'PC-' + String(i).padStart(3, '0'), order_amount: '10.00', estimated_commission: 1, order_status: 'Payment Completed' });
            return orderListResponse(fifty);
          }
          return orderListResponse([
            { order_id: 'PC-051', order_amount: '10.00', estimated_commission: 1, order_status: 'Payment Completed' },
            { order_id: 'P1', order_amount: '20.00', paid_commission: 10, order_status: 'Payment Completed', sub_id: 'CB-1001' },
            { order_id: 'DUP1', order_amount: '40.00', paid_commission: 20, order_status: 'Payment Completed', sub_id: 'CB-1001' }
          ]);
        }
        if (params.status === 'Buyer confirmed receipt') {
          return orderListResponse([
            { order_id: 'B1', order_amount: '16.00', paid_commission: 8, sub_id: 'CB-1001' },
            { order_id: 'B2', order_amount: '12.00', paid_commission: 6, order_status: 'Completed settlement', sub_id: 'CB-1001' }
          ]);
        }
        if (params.status === 'Completed settlement') {
          return orderListResponse([
            { order_id: 'C1', order_amount: '24.00', paid_commission: 12, sub_id: 'CB-1001' },
            { order_id: 'DUP1', order_amount: '40.00', paid_commission: 20, order_status: 'Completed settlement', sub_id: 'CB-1001' }
          ]);
        }
        return orderListResponse([]);
      });

      r = await post(base, '/cashback/admin/ae-sync', {}, ADMIN);
      check('חלק ד: fetched=56 אחרי מיזוג ודה־דופ', r.json.fetched === 56, JSON.stringify(r.json));
      check('חלק ד: credited=5 unmatched=51', r.json.credited === 5 && r.json.unmatched === 51, JSON.stringify(r.json));
      check('חלק ד: חתימת HMAC תקינה בכל הקריאות', signOkD);
      check('חלק ד: לכל קריאת order.list יש status לא־ריק', calls.length >= 4 && calls.every(c => typeof c.status === 'string' && c.status.length > 0), JSON.stringify(calls));
      const statusesSeen = Array.from(new Set(calls.map(c => c.status))).sort();
      check('חלק ד: שלושת הסטטוסים נשאלו', JSON.stringify(statusesSeen) === JSON.stringify(['Buyer confirmed receipt', 'Completed settlement', 'Payment Completed']), statusesSeen.join(' / '));
      check('חלק ד: הדפדוף עובד (עמוד 2 ל־Payment Completed)', calls.some(c => c.status === 'Payment Completed' && c.page_no === '2'), JSON.stringify(calls));

      r = await get(base, '/cashback/me?code=' + code + '&token=' + token);
      check('חלק ד: יתרות — ממתין 9 (P1+B1), זמין 19 (B2+C1+DUP1 פעם אחת)', r.json.balances.pending === 9 && r.json.balances.available === 19, JSON.stringify(r.json.balances));

      r = await post(base, '/cashback/admin/ae-sync', {}, ADMIN);
      check('חלק ד: סנכרון חוזר — DUP1 לא מזוכה שוב', r.json.credited === 0, JSON.stringify(r.json));
      r = await get(base, '/cashback/me?code=' + code + '&token=' + token);
      check('חלק ד: יתרות לא השתנו בסנכרון חוזר', r.json.balances.pending === 9 && r.json.balances.available === 19, JSON.stringify(r.json.balances));

      const rawDir = path.join(dir, 'cashback', 'ae-raw');
      const rawFiles = fs.existsSync(rawDir) ? fs.readdirSync(rawDir) : [];
      check('חלק ד: JSON גולמי נשמר בקובץ נפרד לכל סטטוס',
        rawFiles.some(f => f.startsWith('orders-payment-completed-')) &&
        rawFiles.some(f => f.startsWith('orders-buyer-confirmed-receipt-')) &&
        rawFiles.some(f => f.startsWith('orders-completed-settlement-')), rawFiles.join(','));
    } finally { await close(mod); }
  }

  // ---------- חלק ה: סנכרון אוטומטי על טיימר (1.9.7) ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ae-test-e-'));
    process.env.AE_SYNC_INTERVAL_HOURS = '6';
    const mod = freshServer(dir, true);
    const base = await listen(mod);
    try {
      let r = await post(base, '/cashback/register', { name: 'בודק', phone: '0501234567' });
      check('חלק ה: נרשם CB-1001', r.json.user.code === 'CB-1001', JSON.stringify(r.json));

      // לפני התחלה: אין ריצה קודמת ואין ריצה מתוזמנת
      let st = mod.aeAutoSyncState();
      check('חלק ה: מצב התחלתי — lastAutoRun=0, nextRunApprox=0', st.lastAutoRun === 0 && st.nextRunApprox === 0, JSON.stringify(st));

      // התחלה: נרשם עם המרווח מה־env, ריצה ראשונה ~2 דקות מהעלייה
      const t0 = Date.now();
      st = mod.aeStartAutoSync();
      const t1 = Date.now();
      check('חלק ה: scheduler פעיל עם intervalHours=6', st.enabled === true && st.intervalHours === 6, JSON.stringify(st));
      check('חלק ה: ריצה ראשונה מתוזמנת ~2 דקות מהעלייה',
        st.nextRunApprox >= t0 + mod.AE_FIRST_SYNC_DELAY_MS - 1000 && st.nextRunApprox <= t1 + mod.AE_FIRST_SYNC_DELAY_MS + 1000,
        'nextRunApprox=' + st.nextRunApprox);
      const stAgain = mod.aeStartAutoSync();
      check('חלק ה: start כפול לא מתזמן מחדש', stAgain.nextRunApprox === st.nextRunApprox, JSON.stringify(stAgain));

      // api-status חושף את בלוק autoSync
      r = await get(base, '/cashback/api-status?admin=test-admin');
      check('חלק ה: api-status כולל autoSync תקין',
        !!r.json.autoSync && r.json.autoSync.enabled === true && r.json.autoSync.intervalHours === 6 && r.json.autoSync.nextRunApprox === st.nextRunApprox,
        JSON.stringify(r.json.autoSync));

      // טיק "הגיע זמנו" מריץ סנכרון אמיתי אחד דרך אותו aeSyncOrders
      let transportCalls = 0;
      mod.__setAeTransport(async (url, bodyStr) => {
        transportCalls++;
        const params = Object.fromEntries(new URLSearchParams(bodyStr));
        if (params.method === 'aliexpress.affiliate.order.list' && params.status === 'Payment Completed') {
          return orderListResponse([{ order_id: 'AUTO1', order_amount: '20.00', paid_commission: 10, order_status: 'Payment Completed', sub_id: 'CB-1001' }]);
        }
        return orderListResponse([]);
      });
      const tickRes = await mod.aeAutoSyncTick();
      check('חלק ה: טיק הריץ סנכרון וזיכה הזמנה אחת', !!tickRes && tickRes.error === null && tickRes.credited === 1 && transportCalls >= 3, JSON.stringify(tickRes) + ' calls=' + transportCalls);
      st = mod.aeAutoSyncState();
      check('חלק ה: lastAutoRun התעדכן והבא מתוזמן +6 שעות',
        st.lastAutoRun > 0 && Math.abs((st.nextRunApprox - st.lastAutoRun) - 6 * 60 * 60 * 1000) < 10000,
        JSON.stringify(st));

      // שמירת חפיפה: סנכרון תקוע ב־transport חוסם כל ריצה נוספת
      let releaseGate; const gate = new Promise(res => { releaseGate = res; });
      let gateCalls = 0;
      mod.__setAeTransport(async () => { gateCalls++; await gate; return orderListResponse([]); });
      const p1 = mod.aeAutoSyncTick();
      await new Promise(res => setImmediate(res));
      await new Promise(res => setImmediate(res));
      check('חלק ה: הסנכרון התקוע הגיע ל־transport פעם אחת', gateCalls === 1, 'gateCalls=' + gateCalls);
      const r2 = await mod.aeAutoSyncTick();
      check('חלק ה: טיק שני בזמן ריצה מדולג (already_running)', !!r2 && r2.skipped === 'already_running' && gateCalls === 1, JSON.stringify(r2) + ' gateCalls=' + gateCalls);
      const rm = await mod.aeSyncOrders();
      check('חלק ה: גם סנכרון ידני נחסם בזמן ריצה', !!rm && rm.error === 'already_running' && gateCalls === 1, JSON.stringify(rm) + ' gateCalls=' + gateCalls);
      releaseGate();
      const r1 = await p1;
      check('חלק ה: הסנכרון התקוע הסתיים נקי אחרי השחרור', !!r1 && !r1.skipped && r1.error === null, JSON.stringify(r1));

      // כיבוי דרך env: 0 / לא־מספרי = כבוי; ריק/חסר = ברירת מחדל 6
      process.env.AE_SYNC_INTERVAL_HOURS = '0';
      check('חלק ה: AE_SYNC_INTERVAL_HOURS=0 מכבה', mod.aeSyncIntervalHours() === 0 && mod.aeAutoSyncState().enabled === false);
      const rOff = await mod.aeAutoSyncTick();
      check('חלק ה: טיק כשהטיימר כבוי מדולג (disabled)', !!rOff && rOff.skipped === 'disabled', JSON.stringify(rOff));
      process.env.AE_SYNC_INTERVAL_HOURS = 'abc';
      check('חלק ה: ערך לא־מספרי מכבה', mod.aeSyncIntervalHours() === 0 && mod.aeAutoSyncState().enabled === false);
      process.env.AE_SYNC_INTERVAL_HOURS = '3';
      check('חלק ה: ערך 3 נקרא נכון', mod.aeSyncIntervalHours() === 3 && mod.aeAutoSyncState().enabled === true && mod.aeAutoSyncState().intervalHours === 3);
      delete process.env.AE_SYNC_INTERVAL_HOURS;
      check('חלק ה: בלי env — ברירת מחדל 6', mod.aeSyncIntervalHours() === 6);

      mod.aeStopAutoSync();
      st = mod.aeAutoSyncState();
      check('חלק ה: stop מנקה את התזמון', st.nextRunApprox === 0, JSON.stringify(st));
    } finally { await close(mod); delete process.env.AE_SYNC_INTERVAL_HOURS; }
  }

  // ---------- חלק ו: טיימר בלי מפתחות API — לא נרשם ולא רץ (1.9.7) ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ae-test-f-'));
    delete process.env.AE_SYNC_INTERVAL_HOURS;
    const mod = freshServer(dir, false);
    const base = await listen(mod);
    try {
      const st = mod.aeStartAutoSync();
      check('חלק ו: בלי מפתחות — enabled=false ואין תזמון', st.enabled === false && st.nextRunApprox === 0 && st.intervalHours === 6, JSON.stringify(st));
      const rTick = await mod.aeAutoSyncTick();
      check('חלק ו: טיק בלי מפתחות מדולג (disabled)', !!rTick && rTick.skipped === 'disabled', JSON.stringify(rTick));
      const r = await get(base, '/cashback/api-status?admin=test-admin');
      check('חלק ו: api-status חושף autoSync כבוי', !!r.json.autoSync && r.json.autoSync.enabled === false && r.json.autoSync.lastAutoRun === 0, JSON.stringify(r.json.autoSync));
      mod.aeStopAutoSync();
    } finally { await close(mod); }
  }

  console.log('\nתוצאה: ' + pass + ' עברו, ' + fail + ' נכשלו');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
