// בדיקות לבוט טלגרם של הקאשבק (1.9.4) — בלי טוקן אמיתי:
// transport מזויף מחליף את הקריאות ל־api.telegram.org (ול־AliExpress בחלק ד).
// הרצה: node test-telegram.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

let pass = 0, fail = 0;
function check(name, ok, extra) {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ FAIL: ' + name + (extra ? ' — ' + extra : '')); }
}
const tick = (ms) => new Promise(r => setTimeout(r, ms || 120));

const TG_TOKEN = 'test-tg-token-123456';
const AE_SECRET_TEST = 'test-ae-secret-abcdef';
function freshServer(dataDir, opts) {
  opts = opts || {};
  for (const k of Object.keys(require.cache)) delete require.cache[k];
  process.env.DATA_DIR = dataDir;
  process.env.CASHBACK_ADMIN_CODE = 'test-admin';
  delete process.env.NODE_ENV;
  delete process.env.GEMINI_API_KEY;
  if (opts.geminiKey) process.env.GEMINI_API_KEY = opts.geminiKey;
  delete process.env.RENDER_EXTERNAL_URL;
  if (opts.token) process.env.TELEGRAM_BOT_TOKEN = TG_TOKEN; else delete process.env.TELEGRAM_BOT_TOKEN;
  if (opts.groupId) process.env.TELEGRAM_GROUP_ID = opts.groupId; else delete process.env.TELEGRAM_GROUP_ID;
  if (opts.ownerId) process.env.TELEGRAM_OWNER_ID = opts.ownerId; else delete process.env.TELEGRAM_OWNER_ID;
  if (opts.aeKeys) { process.env.AE_APP_KEY = '12345678'; process.env.AE_APP_SECRET = AE_SECRET_TEST; }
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
async function webhook(base, update) {
  const res = await fetch(base + '/telegram/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(update) });
  let json = null; try { json = await res.json(); } catch (e) {}
  return { status: res.status, json };
}
const ADMIN = { 'x-cashback-admin': 'test-admin' };
function fakeTg(calls) {
  return async (method, payload) => { calls.push({ method, payload }); return { message_id: 42 }; };
}
function sendsTo(calls, chatId) {
  return calls.filter(c => c.method === 'sendMessage' && String(c.payload.chat_id) === String(chatId));
}
function photosTo(calls, chatId) {
  return calls.filter(c => c.method === 'sendPhoto' && String(c.payload.chat_id) === String(chatId));
}
function orderListResponse(orders) {
  return JSON.stringify({
    aliexpress_affiliate_order_list_response: {
      resp_result: { resp_code: 200, resp_msg: 'success', result: { current_page_no: 1, total_record_count: orders.length, orders: { order: orders } } }
    }
  });
}

(async () => {
  // ---------- חלק א: בלי טוקן — "לא מוגדר", שום קריסה ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-a-'));
    const mod = freshServer(dir, {});
    const base = await listen(mod);
    try {
      let r = await get(base, '/health');
      check('health 1.11.2 + telegramBot not-configured', r.json.version === '1.11.5' && r.json.telegramBot === 'not-configured' && r.json.services.some(s => s.name === 'telegramBot'), JSON.stringify(r.json.version) + '/' + r.json.telegramBot);
      r = await get(base, '/cashback/telegram-status');
      check('telegram-status בלי קוד ניהול → 403', r.status === 403);
      r = await get(base, '/cashback/telegram-status?admin=test-admin');
      check('telegram-status בלי טוקן: tokenSet=false', r.status === 200 && r.json.tokenSet === false && r.json.groupId === null && r.json.groupIdSource === null && r.json.ownerIdSet === false, JSON.stringify(r.json));
      const page = await getText(base, '/cashback/setup');
      check('דף setup מכיל כרטיס טלגרם + לא מוגדר', page.text.includes('בוט טלגרם') && page.text.includes('TELEGRAM_BOT_TOKEN') && page.text.includes('/cashback/setup/tg-post'));
      const testPage = await postForm(base, '/cashback/setup/tg-test', { adminCode: 'test-admin' });
      check('tg-test בלי טוקן → דף שגיאה מנומס (200)', testPage.status === 200 && testPage.text.includes('לא מוגדר בשרת'), testPage.text.slice(0, 200));
      const badAdmin = await postForm(base, '/cashback/setup/tg-post', { adminCode: 'wrong', url: 'https://www.aliexpress.com/item/1.html' });
      check('tg-post עם קוד ניהול שגוי → 403', badAdmin.status === 403);
      const wh = await webhook(base, { message: { message_id: 1, chat: { id: 1, type: 'private' }, from: { id: 1 }, text: '/start' } });
      check('webhook בלי טוקן → 200 ok', wh.status === 200 && wh.json && wh.json.ok === true);
    } finally { await close(mod); }
  }

  // ---------- חלק ב: טוקן + מזהי קבוצה/בעלים ממשתני סביבה, בלי מפתחות AE ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-b-'));
    const mod = freshServer(dir, { token: true, groupId: '-100111222', ownerId: '555' });
    const calls = [];
    mod.__setTgTransport(fakeTg(calls));
    const base = await listen(mod);
    mod.tgAutoDealSetDealsTo('group'); // 1.11.4: החלק הזה בודק את התנהגות הקבוצה הוותיקה
    try {
      let r = await get(base, '/health');
      check('health: telegramBot ok', r.json.telegramBot === 'ok');
      r = await get(base, '/cashback/telegram-status?admin=test-admin');
      check('telegram-status: env group/owner', r.json.tokenSet === true && r.json.groupId === '-100111222' && r.json.groupIdSource === 'env' && r.json.ownerIdSet === true && r.json.ownerIdSource === 'env', JSON.stringify(r.json));
      check('telegram-status לא מכיל את הטוקן', !JSON.stringify(r.json).includes(TG_TOKEN));

      // קישור שותפים שמור בהגדרות — בסיס לגיבוי של המרת הקישור
      r = await post(base, '/cashback/admin/settings', { affiliateLink: 'https://s.click.aliexpress.com/e/_saved1' }, ADMIN);
      check('נשמר קישור שותפים', r.status === 200 && r.json.settings.affiliateLink.includes('_saved1'), JSON.stringify(r.json));

      // פרסום מבצע מהטופס — גיבוי לקישור השמור (אין מפתחות AE)
      calls.length = 0;
      const postPage = await postForm(base, '/cashback/setup/tg-post', { adminCode: 'test-admin', url: 'https://www.aliexpress.com/item/999.html', title: 'מטען מהיר 65W', price: '$9.99' });
      const groupSends = sendsTo(calls, '-100111222');
      check('tg-post: דף תוצאה עם הקישור השמור', postPage.status === 200 && postPage.text.includes('פורסם בקבוצה') && postPage.text.includes('_saved1'), postPage.text.slice(0, 200));
      check('tg-post: נשלחה הודעה לקבוצה', groupSends.length === 1, JSON.stringify(calls));
      if (groupSends.length) {
        const pl = groupSends[0].payload;
        check('tg-post: תוכן ההודעה (כותרת+מחיר+קישור)', pl.text.includes('מטען מהיר 65W') && pl.text.includes('$9.99') && pl.text.includes('https://s.click.aliexpress.com/e/_saved1'), pl.text);
        const btn = pl.reply_markup && pl.reply_markup.inline_keyboard && pl.reply_markup.inline_keyboard[0] && pl.reply_markup.inline_keyboard[0][0];
        check('tg-post: כפתור עם הקישור', !!btn && btn.url === 'https://s.click.aliexpress.com/e/_saved1', JSON.stringify(pl.reply_markup));
      }

      // הודעת בדיקה לקבוצה + התראת בדיקה לבעלים מהטפסים
      calls.length = 0;
      const t1 = await postForm(base, '/cashback/setup/tg-test', { adminCode: 'test-admin' });
      check('tg-test: נשלח לקבוצה', t1.status === 200 && sendsTo(calls, '-100111222').length === 1 && sendsTo(calls, '-100111222')[0].payload.text.includes('בדיקה'));
      calls.length = 0;
      const t2 = await postForm(base, '/cashback/setup/tg-test-owner', { adminCode: 'test-admin' });
      check('tg-test-owner: נשלח לבעלים בלבד', t2.status === 200 && sendsTo(calls, '555').length === 1 && calls.every(c => String(c.payload.chat_id) === '555'), JSON.stringify(calls));

      // webhook: /start מהבעלים → תשובה עם המזהה
      calls.length = 0;
      await webhook(base, { update_id: 1, message: { message_id: 1, date: 1, chat: { id: 555, type: 'private' }, from: { id: 555 }, text: '/start' } });
      const startReplies = sendsTo(calls, '555');
      check('webhook /start: תשובה עם המזהה', startReplies.length === 1 && startReplies[0].payload.text.includes('555') && startReplies[0].payload.text.includes('המזהה שלך'), JSON.stringify(calls));

      // webhook: הבעלים שולח קישור + כותרת + מחיר → פרסום בקבוצה + אישור
      calls.length = 0;
      await webhook(base, { update_id: 2, message: { message_id: 2, date: 2, chat: { id: 555, type: 'private' }, from: { id: 555 }, text: 'כותרת מבצע\n$5.50\nhttps://www.aliexpress.com/item/555.html' } });
      const g2 = sendsTo(calls, '-100111222');
      const o2 = sendsTo(calls, '555');
      check('webhook מבצע: פורסם בקבוצה עם כותרת ומחיר', g2.length === 1 && g2[0].payload.text.includes('כותרת מבצע') && g2[0].payload.text.includes('$5.50') && g2[0].payload.text.includes('_saved1'), JSON.stringify(calls));
      check('webhook מבצע: אישור "פורסם ✓" לבעלים', o2.length === 1 && o2[0].payload.text.includes('פורסם ✓'), JSON.stringify(calls));

      // webhook: משתמש לא מוכר שולח קישור → עד 1.10.6 הבוט התעלם מזרים
      // לגמרי. מ־1.10.7 ההתנהגות השתנתה בכוונה (חיבור חשבון לכל משתמש):
      // הזר מקבל תשובה פרטית אחת "חבר קודם את החשבון" — ועדיין שום
      // פרסום בקבוצה ושום הודעה לבעלים. כיסוי מלא: חלק יא.
      calls.length = 0;
      await webhook(base, { update_id: 3, message: { message_id: 3, date: 3, chat: { id: 999, type: 'private' }, from: { id: 999 }, text: 'https://www.aliexpress.com/item/1.html' } });
      const s999 = sendsTo(calls, '999');
      check('webhook מזר לא מוכר: תשובת "חבר קודם" פרטית בלבד', s999.length === 1 && s999[0].payload.text.includes('כדי לקבל קאשבק') && calls.length === 1, JSON.stringify(calls));
      check('webhook מזר לא מוכר: שום פרסום בקבוצה', sendsTo(calls, '-100111222').length === 0 && photosTo(calls, '-100111222').length === 0, JSON.stringify(calls));

      // התראה על בקשת משיכה: רישום → זיכוי CSV → אישור → משיכה
      r = await post(base, '/cashback/register', { name: 'ישראל ישראלי', phone: '0501234567' });
      const code = r.json.user.code, token = r.json.token;
      await post(base, '/cashback/admin/import', { csv: code + ',100,20' }, ADMIN);
      await post(base, '/cashback/admin/approve', {}, ADMIN);
      // מינימום המשיכה (1.10.5, ברירת מחדל ₪50) היה חוסם את משיכת ה־$10
      // של הבדיקה הזו — מכבים אותו כאן; האכיפה נבדקת ב־test-cashback.js.
      await post(base, '/cashback/admin/settings', { minWithdrawIls: 0 }, ADMIN);
      calls.length = 0;
      r = await post(base, '/cashback/withdraw', { code, token, amount: 10, method: 'bit' });
      check('משיכה נוצרה', r.status === 200 && r.json.ok === true, JSON.stringify(r.json));
      await tick();
      const wNotes = sendsTo(calls, '555');
      check('התראת משיכה לבעלים: שם+קוד+סכום', wNotes.length === 1 && wNotes[0].payload.text.includes('בקשת משיכה חדשה') && wNotes[0].payload.text.includes('ישראל ישראלי') && wNotes[0].payload.text.includes('CB-1001') && wNotes[0].payload.text.includes('10'), JSON.stringify(calls));
      check('התראת משיכה לא נשלחה לקבוצה', sendsTo(calls, '-100111222').length === 0);

      const page = await getText(base, '/cashback/setup');
      check('דף setup מראה מזהה קבוצה מהסביבה', page.text.includes('-100111222') && page.text.includes('ממשתנה סביבה'));
    } finally { await close(mod); }
  }

  // ---------- חלק ג: טוקן בלבד — לכידת מזהים מה־webhook ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-c-'));
    const mod = freshServer(dir, { token: true });
    const calls = [];
    mod.__setTgTransport(fakeTg(calls));
    const base = await listen(mod);
    mod.tgAutoDealSetDealsTo('group'); // 1.11.4: החלק הזה בודק את התנהגות הקבוצה הוותיקה
    try {
      let r = await get(base, '/cashback/telegram-status?admin=test-admin');
      check('בלי env: groupId=null, ownerIdSet=false', r.json.groupId === null && r.json.groupIdSource === null && r.json.ownerIdSet === false, JSON.stringify(r.json));

      // הבוט נוסף לקבוצה → my_chat_member לוכד את המזהה
      await webhook(base, { update_id: 10, my_chat_member: { chat: { id: -100777888, type: 'supergroup' }, from: { id: 777 }, date: 1, old_chat_member: { user: { id: 1 }, status: 'left' }, new_chat_member: { user: { id: 1 }, status: 'administrator' } } });
      r = await get(base, '/cashback/telegram-status?admin=test-admin');
      check('מזהה קבוצה נלכד (stored)', r.json.groupId === '-100777888' && r.json.groupIdSource === 'stored', JSON.stringify(r.json));
      const stateFile = path.join(dir, 'cashback', 'telegram.json');
      check('telegram.json נשמר בדיסק', fs.existsSync(stateFile) && JSON.parse(fs.readFileSync(stateFile, 'utf8')).groupId === '-100777888');

      // הודעה רגילה בקבוצה אחרת מעדכנת את המזהה השמור
      await webhook(base, { update_id: 11, message: { message_id: 5, date: 5, chat: { id: -100777888, type: 'supergroup' }, from: { id: 777 }, text: 'שלום' } });
      r = await get(base, '/cashback/telegram-status?admin=test-admin');
      check('מזהה קבוצה נשאר אחרי הודעת קבוצה', r.json.groupId === '-100777888');

      // /start מבעלים חדש → המזהה נשמר ומוחזר בתשובה
      calls.length = 0;
      await webhook(base, { update_id: 12, message: { message_id: 6, date: 6, chat: { id: 777, type: 'private' }, from: { id: 777 }, text: '/start' } });
      r = await get(base, '/cashback/telegram-status?admin=test-admin');
      check('מזהה בעלים נלכד מ־/start (stored)', r.json.ownerIdSet === true && r.json.ownerIdSource === 'stored', JSON.stringify(r.json));
      check('/start החזיר את המזהה', sendsTo(calls, '777').length === 1 && sendsTo(calls, '777')[0].payload.text.includes('777'));

      // הבעלים שנלכד שולח קישור → פורסם בקבוצה שנלכדה; בלי קישור שמור ובלי API — הקישור המקורי
      calls.length = 0;
      await webhook(base, { update_id: 13, message: { message_id: 7, date: 7, chat: { id: 777, type: 'private' }, from: { id: 777 }, text: 'https://www.aliexpress.com/item/777.html' } });
      const g = sendsTo(calls, '-100777888');
      check('פרסום לקבוצה שנלכדה עם הקישור המקורי', g.length === 1 && g[0].payload.text.includes('https://www.aliexpress.com/item/777.html'), JSON.stringify(calls));
      check('אישור לבעלים שנלכד', sendsTo(calls, '777').some(c => c.payload.text.includes('פורסם ✓')));
    } finally { await close(mod); }
  }

  // ---------- חלק ד: עם מפתחות AE — קישור מה־API + התראת סנכרון ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-d-'));
    const mod = freshServer(dir, { token: true, groupId: '-100111222', ownerId: '555', aeKeys: true });
    const calls = [];
    mod.__setTgTransport(fakeTg(calls));
    mod.__setAeTransport(async (url, bodyStr) => {
      const params = Object.fromEntries(new URLSearchParams(bodyStr));
      if (params.method === 'aliexpress.affiliate.link.generate') {
        return JSON.stringify({ aliexpress_affiliate_link_generate_response: { resp_result: { resp_code: 200, result: { promotion_links: { promotion_link: [{ promotion_link: 'https://s.click.aliexpress.com/e/_apiLink', source_value: params.urls }] } } } } });
      }
      return orderListResponse([
        { order_id: 'T1', order_amount: '40.00', estimated_commission: 10, order_status: 'Wait buyer accept', sub_id: 'CB-1001' }
      ]);
    });
    const base = await listen(mod);
    mod.tgAutoDealSetDealsTo('group'); // 1.11.4: החלק הזה בודק את התנהגות הקבוצה הוותיקה
    try {
      let r = await post(base, '/cashback/register', { name: 'בודק', phone: '0501234567' });
      check('נרשם CB-1001', r.json.user.code === 'CB-1001', JSON.stringify(r.json));

      // פרסום מבצע מהטופס — הקישור נוצר דרך ה־API
      calls.length = 0;
      const postPage = await postForm(base, '/cashback/setup/tg-post', { adminCode: 'test-admin', url: 'https://www.aliexpress.com/item/321.html', title: 'מבצע API', price: '' });
      const g = sendsTo(calls, '-100111222');
      check('tg-post עם API: הקישור מה־API', postPage.status === 200 && g.length === 1 && g[0].payload.text.includes('https://s.click.aliexpress.com/e/_apiLink') && postPage.text.includes('_apiLink'), JSON.stringify(calls));

      // סנכרון עם זיכוי חדש → התראת סיכום לבעלים
      calls.length = 0;
      r = await post(base, '/cashback/admin/ae-sync', {}, ADMIN);
      check('sync: credited=1', r.json.credited === 1, JSON.stringify(r.json));
      await tick();
      const notes = sendsTo(calls, '555');
      check('התראת סנכרון לבעלים', notes.length === 1 && notes[0].payload.text.includes('סנכרון קאשבק הושלם') && notes[0].payload.text.includes('זיכויים חדשים: 1') && notes[0].payload.text.includes('ממתין'), JSON.stringify(calls));
      check('התראת סנכרון לא נשלחה לקבוצה', sendsTo(calls, '-100111222').length === 0);

      // חיבור webhook מהטופס
      calls.length = 0;
      const whPage = await postForm(base, '/cashback/setup/tg-webhook', { adminCode: 'test-admin', baseUrl: 'https://david-combined.onrender.com' });
      const setWh = calls.filter(c => c.method === 'setWebhook');
      check('tg-webhook: setWebhook נקרא עם הכתובת הנכונה', whPage.status === 200 && setWh.length === 1 && setWh[0].payload.url === 'https://david-combined.onrender.com/telegram/webhook', JSON.stringify(calls));
    } finally { await close(mod); }
  }

  // ---------- חלק ה: מבצעים אוטומטיים מה־API לקבוצה (1.9.8) ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-e-'));
    const mod = freshServer(dir, { token: true, groupId: '-100222333', ownerId: '555', aeKeys: true });
    const calls = [];
    let tgError = null;
    mod.__setTgTransport(async (method, payload) => {
      if (tgError) throw tgError;
      calls.push({ method, payload });
      return { message_id: 42 };
    });
    // שעון מוזרק: 15.1.2026 10:00 UTC = 12:00 שעון ישראל — בתוך שעות הפעילות
    let clockTs = Date.UTC(2026, 0, 15, 10, 0, 0);
    mod.__setAutoDealNow(() => clockTs);
    const queryCalls = [];
    const PRODUCTS = [
      { product_id: 100500111, product_title: 'אוזניות בלוטות אלחוטיות', product_detail_url: 'https://www.aliexpress.com/item/100500111.html', target_sale_price: '15.99', target_sale_price_currency: 'USD', lastest_volume: 5000 },
      { product_id: 100500222, product_title: 'מטען מהיר USB-C 65W', product_detail_url: 'https://www.aliexpress.com/item/100500222.html', target_sale_price: '9.49', target_sale_price_currency: 'USD', lastest_volume: 3200 },
      { product_id: 100500333, product_title: 'שעון חכם ספורט', product_detail_url: 'https://www.aliexpress.com/item/100500333.html', target_sale_price: '21.30', target_sale_price_currency: 'USD', lastest_volume: 2100 }
    ];
    mod.__setAeTransport(async (url, bodyStr) => {
      const params = Object.fromEntries(new URLSearchParams(bodyStr));
      if (params.method === 'aliexpress.affiliate.product.query') {
        queryCalls.push(params);
        return JSON.stringify({ aliexpress_affiliate_product_query_response: { resp_result: { resp_code: 200, resp_msg: 'success', result: { current_page_no: 1, current_record_count: PRODUCTS.length, total_record_count: PRODUCTS.length, products: { product: PRODUCTS } } } } });
      }
      if (params.method === 'aliexpress.affiliate.link.generate') {
        const src = String(params.urls || '');
        const id = (src.match(/(\d{6,})/) || [])[1] || 'x';
        return JSON.stringify({ aliexpress_affiliate_link_generate_response: { resp_result: { resp_code: 200, result: { promotion_links: { promotion_link: [{ promotion_link: 'https://s.click.aliexpress.com/e/_deal' + id, source_value: src }] } } } } });
      }
      return orderListResponse([]);
    });
    const base = await listen(mod);
    mod.tgAutoDealSetDealsTo('group'); // 1.11.4: החלק הזה בודק את התנהגות הקבוצה הוותיקה
    try {
      // כרטיס בדף ההגדרות + מצב התחלתי
      const page = await getText(base, '/cashback/setup');
      check('חלק ה: דף setup מכיל כרטיס מבצעים אוטומטיים', page.text.includes('מבצעים אוטומטיים') && page.text.includes('/cashback/setup/autodeal-now') && page.text.includes('/cashback/setup/autodeal-toggle'));
      check('חלק ה: סטטוס בכרטיס — פעיל, 0 מתוך 4', page.text.includes('הפרסום האוטומטי:') && page.text.includes('פורסמו היום: 0 מתוך 4'), page.text.slice(page.text.indexOf('מבצעים אוטומטיים'), page.text.indexOf('מבצעים אוטומטיים') + 600));
      let r = await get(base, '/cashback/telegram-status?admin=test-admin');
      check('חלק ה: telegram-status כולל autoDeals פעיל', !!r.json.autoDeals && r.json.autoDeals.enabled === true && r.json.autoDeals.dailyLimit === 4 && r.json.autoDeals.postedToday === 0 && r.json.autoDeals.groupKnown === true, JSON.stringify(r.json.autoDeals));

      // מתזמן: התחלה מתזמנת טיק ראשון, עצירה מנקה
      const stStart = mod.tgStartAutoDeals();
      check('חלק ה: start מתזמן טיק ראשון', stStart.nextTickApprox > 0, JSON.stringify(stStart));
      const stStop = mod.tgStopAutoDeals();
      check('חלק ה: stop מנקה את התזמון', stStop.nextTickApprox === 0, JSON.stringify(stStop));

      // פרסום ידני ראשון מהטופס — מוצר 1, בפורמט הידני, עם קישור מה־API
      calls.length = 0;
      const nowPage = await postForm(base, '/cashback/setup/autodeal-now', { adminCode: 'test-admin' });
      const g1 = sendsTo(calls, '-100222333');
      check('חלק ה: autodeal-now פורסם בקבוצה', nowPage.status === 200 && nowPage.text.includes('פורסם בקבוצה') && g1.length === 1, nowPage.text.slice(0, 200) + ' / ' + JSON.stringify(calls));
      if (g1.length) {
        const pl = g1[0].payload;
        check('חלק ה: תוכן המבצע — כותרת ומחיר מהמוצר', pl.text.includes('אוזניות בלוטות אלחוטיות') && pl.text.includes('$15.99'), pl.text);
        const btn = pl.reply_markup && pl.reply_markup.inline_keyboard && pl.reply_markup.inline_keyboard[0] && pl.reply_markup.inline_keyboard[0][0];
        check('חלק ה: כפתור עם קישור שותפים מה־API', !!btn && btn.url === 'https://s.click.aliexpress.com/e/_deal100500111', JSON.stringify(pl.reply_markup));
      }
      check('חלק ה: product.query נקרא עם פרמטרי ברירת מחדל', queryCalls.length >= 1 && queryCalls[0].sort === 'LAST_VOLUME_DESC' && queryCalls[0].page_size === '20' && queryCalls[0].target_currency === 'USD' && queryCalls[0].target_language === 'EN', JSON.stringify(queryCalls[0]));
      r = await get(base, '/cashback/telegram-status?admin=test-admin');
      check('חלק ה: אחרי פרסום — postedToday=1, poolSize=3', r.json.autoDeals.postedToday === 1 && r.json.autoDeals.poolSize === 3, JSON.stringify(r.json.autoDeals));

      // פרסום ידני שני — מוצר 2 (דה־דופ: לא שוב מוצר 1)
      calls.length = 0;
      await postForm(base, '/cashback/setup/autodeal-now', { adminCode: 'test-admin' });
      const g2 = sendsTo(calls, '-100222333');
      check('חלק ה: פרסום שני — מוצר אחר (דה־דופ)', g2.length === 1 && g2[0].payload.text.includes('מטען מהיר') && !g2[0].payload.text.includes('אוזניות'), JSON.stringify(calls));

      // מכסה יומית: ממלאים את המונה ל־4 → טיק מדולג
      mod.cashbackStore.data.autoDeals.dayCount = 4;
      calls.length = 0;
      const rLimit = await mod.tgAutoDealTick();
      check('חלק ה: מכסה יומית נאכפת בטיק', !!rLimit && rLimit.skipped === 'daily_limit' && sendsTo(calls, '-100222333').length === 0, JSON.stringify(rLimit));

      // שעות שקטות: 23:30 ו־07:00 שעון ישראל → טיק מדולג
      mod.cashbackStore.data.autoDeals.dayCount = 0;
      clockTs = Date.UTC(2026, 0, 15, 21, 30, 0); // 23:30 ישראל
      const rQuiet1 = await mod.tgAutoDealTick();
      check('חלק ה: שעה 23:30 — שעות שקטות', !!rQuiet1 && rQuiet1.skipped === 'quiet_hours', JSON.stringify(rQuiet1));
      clockTs = Date.UTC(2026, 0, 15, 5, 0, 0); // 07:00 ישראל
      const rQuiet2 = await mod.tgAutoDealTick();
      check('חלק ה: שעה 07:00 — שעות שקטות', !!rQuiet2 && rQuiet2.skipped === 'quiet_hours', JSON.stringify(rQuiet2));

      // יום חדש בצהריים: המונה מתאפס וטיק מפרסם את מוצר 3
      clockTs = Date.UTC(2026, 0, 16, 10, 0, 0); // 16.1, 12:00 ישראל
      calls.length = 0;
      const rDay = await mod.tgAutoDealTick();
      const g3 = sendsTo(calls, '-100222333');
      check('חלק ה: יום חדש — טיק מפרסם את מוצר 3', !!rDay && rDay.posted === 1 && g3.length === 1 && g3[0].payload.text.includes('שעון חכם'), JSON.stringify(rDay) + ' / ' + JSON.stringify(calls));
      r = await get(base, '/cashback/telegram-status?admin=test-admin');
      check('חלק ה: מונה יומי התאפס ליום החדש (1)', r.json.autoDeals.postedToday === 1, JSON.stringify(r.json.autoDeals));

      // כל המאגר פורסם ב־30 הימים האחרונים → אין מה לפרסם
      const rNone = await mod.tgAutoDealTick();
      check('חלק ה: כל המוצרים פורסמו לאחרונה — no_new_products', !!rNone && rNone.skipped === 'no_new_products', JSON.stringify(rNone));

      // מוצר שפורסם לפני 31 יום — מותר שוב
      const stA = mod.tgAutoDealState();
      const old = stA.posted.find(x => String(x.id) === '100500111');
      old.ts = clockTs - 31 * 24 * 3600 * 1000;
      calls.length = 0;
      const rOld = await mod.tgAutoDealTick();
      const g4 = sendsTo(calls, '-100222333');
      check('חלק ה: אחרי 31 יום אותו מוצר מתפרסם שוב', !!rOld && rOld.posted === 1 && rOld.productId === '100500111' && g4.length === 1, JSON.stringify(rOld));

      // דגל כבוי: טיק מדולג, הדף מראה כבוי, והטופס מפעיל מחדש
      mod.tgAutoDealSetEnabled(false);
      const rOff = await mod.tgAutoDealTick();
      check('חלק ה: כבוי — טיק מדולג (disabled)', !!rOff && rOff.skipped === 'disabled', JSON.stringify(rOff));
      const pageOff = await getText(base, '/cashback/setup');
      check('חלק ה: הדף מראה פרסום אוטומטי כבוי', pageOff.text.includes('הפרסום האוטומטי:') && pageOff.text.includes('כבוי'));
      const togPage = await postForm(base, '/cashback/setup/autodeal-toggle', { adminCode: 'test-admin', enabled: '1' });
      check('חלק ה: טופס ההפעלה מפעיל מחדש', togPage.status === 200 && togPage.text.includes('הופעל') && mod.tgAutoDealState().enabled === true, togPage.text.slice(0, 160));
      const badTog = await postForm(base, '/cashback/setup/autodeal-toggle', { adminCode: 'wrong', enabled: '0' });
      check('חלק ה: toggle עם קוד שגוי → 403 והמצב לא השתנה', badTog.status === 403 && mod.tgAutoDealState().enabled === true);

      // 429 של טלגרם: לא מתפרסם, המוצר לא מסומן, אין קריסה
      const stB = mod.tgAutoDealState();
      stB.posted = []; stB.dayCount = 0;
      tgError = Object.assign(new Error('tg_api_error: Too Many Requests: retry after 30'), { code: 'tg_api_error' });
      const r429 = await mod.tgPostOneAutoDeal({ manual: true });
      check('חלק ה: 429 — error=tg_rate_limited והמוצר לא סומן כפורסם', !!r429 && r429.error === 'tg_rate_limited' && mod.tgAutoDealState().posted.length === 0, JSON.stringify(r429));
      tgError = null;
      calls.length = 0;
      const okPage = await postForm(base, '/cashback/setup/autodeal-now', { adminCode: 'test-admin' });
      check('חלק ה: אחרי ה־429 הפרסום מתאושש', okPage.status === 200 && sendsTo(calls, '-100222333').length === 1 && mod.tgAutoDealState().posted.length === 1, okPage.text.slice(0, 160));
    } finally { await close(mod); mod.__setAutoDealNow(null); }
  }

  // ---------- חלק ו: שינוי המכסה היומית מדף ההגדרות (1.9.9) ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-f-'));
    const mod = freshServer(dir, { token: true, groupId: '-100222333', ownerId: '555' });
    const base = await listen(mod);
    try {
      // הטופס קיים בכרטיס המבצעים האוטומטיים, ממולא בברירת המחדל
      const page = await getText(base, '/cashback/setup');
      check('חלק ו: הכרטיס מכיל טופס מכסה יומית', page.text.includes('/cashback/setup/autodeal-limit') && page.text.includes('name="limit"'));
      check('חלק ו: שדה המכסה ממולא בברירת המחדל 4', page.text.includes('name="limit"') && page.text.includes('value="4"'));
      check('חלק ו: מצב התחלתי — dailyLimit=4', mod.tgAutoDealState().dailyLimit === 4 && mod.tgAutoDealSetLimit, 'limit=' + mod.tgAutoDealState().dailyLimit);

      // שמירת מכסה חדשה עם קוד ניהול נכון
      const savePage = await postForm(base, '/cashback/setup/autodeal-limit', { adminCode: 'test-admin', limit: '8' });
      check('חלק ו: שמירת מכסה 8 — דף אישור', savePage.status === 200 && savePage.text.includes('המכסה היומית נשמרה') && savePage.text.includes('עד 8 מבצעים'), savePage.text.slice(0, 200));
      check('חלק ו: המצב התעדכן ונשמר ב־store (8)', mod.tgAutoDealState().dailyLimit === 8 && mod.cashbackStore.data.autoDeals.dailyLimit === 8);
      let r = await get(base, '/cashback/telegram-status?admin=test-admin');
      check('חלק ו: telegram-status מראה dailyLimit=8', !!r.json.autoDeals && r.json.autoDeals.dailyLimit === 8, JSON.stringify(r.json.autoDeals));
      const page8 = await getText(base, '/cashback/setup');
      check('חלק ו: הכרטיס מראה "מתוך 8" והשדה ממולא 8', page8.text.includes('פורסמו היום: 0 מתוך 8') && page8.text.includes('value="8"'), page8.text.slice(page8.text.indexOf('מבצעים אוטומטיים'), page8.text.indexOf('מבצעים אוטומטיים') + 700));

      // קוד ניהול שגוי → 403, והמכסה לא משתנה
      const badPage = await postForm(base, '/cashback/setup/autodeal-limit', { adminCode: 'wrong', limit: '3' });
      check('חלק ו: קוד שגוי → 403 והמכסה נשארה 8', badPage.status === 403 && mod.tgAutoDealState().dailyLimit === 8, 'status=' + badPage.status);

      // חיתוך לטווח 1–24
      const lowPage = await postForm(base, '/cashback/setup/autodeal-limit', { adminCode: 'test-admin', limit: '0' });
      check('חלק ו: ערך 0 נחתך ל־1', lowPage.status === 200 && mod.tgAutoDealState().dailyLimit === 1, 'limit=' + mod.tgAutoDealState().dailyLimit);
      const highPage = await postForm(base, '/cashback/setup/autodeal-limit', { adminCode: 'test-admin', limit: '99' });
      check('חלק ו: ערך 99 נחתך ל־24', highPage.status === 200 && mod.tgAutoDealState().dailyLimit === 24, 'limit=' + mod.tgAutoDealState().dailyLimit);
      const page24 = await getText(base, '/cashback/setup');
      check('חלק ו: הכרטיס מראה "מתוך 24" אחרי החיתוך', page24.text.includes('פורסמו היום: 0 מתוך 24'));
    } finally { await close(mod); }
  }

  // ---------- חלק ז: תמונת מוצר בפרסומי מבצעים (1.10.2) ----------
  {
    // יחידה: חילוץ מזהה, נרמול תמונה, חיתוך כיתוב
    const dirU = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-g0-'));
    const modU = freshServer(dirU, {});
    check('חלק ז: חילוץ מזהה מ־/item/<id>.html', modU.aeProductIdFromUrl('https://www.aliexpress.com/item/100500123.html') === '100500123');
    check('חלק ז: חילוץ מזהה מ־/item/<slug>_<id>.html', modU.aeProductIdFromUrl('https://www.aliexpress.com/item/Wireless-Earbuds_100500456.html') === '100500456');
    check('חלק ז: חילוץ מזהה מפרמטר productId', modU.aeProductIdFromUrl('https://www.aliexpress.com/item.html?productId=100500789') === '100500789');
    check('חלק ז: קישור בלי מזהה → ריק', modU.aeProductIdFromUrl('https://s.click.aliexpress.com/e/_abc123') === '');
    check('חלק ז: נרמול — product_main_image_url', modU.aeNormHotProduct({ product_id: 1, product_title: 'x', product_detail_url: 'https://www.aliexpress.com/item/1.html', product_main_image_url: 'https://ae01.alicdn.com/main.jpg' }).image === 'https://ae01.alicdn.com/main.jpg');
    check('חלק ז: נרמול — image_url כגיבוי', modU.aeNormHotProduct({ product_id: 1, product_title: 'x', product_detail_url: 'https://www.aliexpress.com/item/1.html', image_url: 'https://ae01.alicdn.com/alt.jpg' }).image === 'https://ae01.alicdn.com/alt.jpg');
    const longCap = modU.tgDealCaption('כותרת '.repeat(400), '$1.00', 'https://s.click.aliexpress.com/e/_x');
    check('חלק ז: כיתוב ארוך נחתך ל־1024 ושומר את הקישור', longCap.length <= 1024 && longCap.includes('🛒 לקנייה') && longCap.includes('https://s.click.aliexpress.com/e/_x'), 'len=' + longCap.length);
  }
  {
    // מבצעים אוטומטיים: עם תמונה → sendPhoto; שגיאת sendPhoto → טקסט; בלי תמונה → טקסט
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-g1-'));
    const mod = freshServer(dir, { token: true, groupId: '-100222333', ownerId: '555', aeKeys: true });
    const calls = [];
    let failPhoto = false;
    mod.__setTgTransport(async (method, payload) => {
      if (method === 'sendPhoto' && failPhoto) throw Object.assign(new Error('tg_api_error: Bad Request: wrong file identifier'), { code: 'tg_api_error' });
      calls.push({ method, payload });
      return { message_id: 42 };
    });
    let hotProducts = [];
    mod.__setAeTransport(async (url, bodyStr) => {
      const params = Object.fromEntries(new URLSearchParams(bodyStr));
      if (params.method === 'aliexpress.affiliate.product.query') {
        return JSON.stringify({ aliexpress_affiliate_product_query_response: { resp_result: { resp_code: 200, resp_msg: 'success', result: { current_page_no: 1, current_record_count: hotProducts.length, total_record_count: hotProducts.length, products: { product: hotProducts } } } } });
      }
      if (params.method === 'aliexpress.affiliate.link.generate') {
        const src = String(params.urls || '');
        const id = (src.match(/(\d{6,})/) || [])[1] || 'x';
        return JSON.stringify({ aliexpress_affiliate_link_generate_response: { resp_result: { resp_code: 200, result: { promotion_links: { promotion_link: [{ promotion_link: 'https://s.click.aliexpress.com/e/_deal' + id, source_value: src }] } } } } });
      }
      return orderListResponse([]);
    });
    const base = await listen(mod);
    mod.tgAutoDealSetDealsTo('group'); // 1.11.4: החלק הזה בודק את התנהגות הקבוצה הוותיקה
    try {
      // 1) מוצר עם תמונה → sendPhoto עם הכיתוב והכפתור
      hotProducts = [
        { product_id: 100500111, product_title: 'אוזניות עם תמונה', product_detail_url: 'https://www.aliexpress.com/item/100500111.html', product_main_image_url: 'https://ae01.alicdn.com/img-headphones.jpg', target_sale_price: '15.99', target_sale_price_currency: 'USD' }
      ];
      calls.length = 0;
      const r1 = await mod.tgPostOneAutoDeal({ manual: true });
      const ph1 = photosTo(calls, '-100222333');
      check('חלק ז: מבצע אוטומטי עם תמונה — sendPhoto לקבוצה', !!r1 && r1.posted === 1 && ph1.length === 1, JSON.stringify(r1) + ' / ' + JSON.stringify(calls));
      check('חלק ז: מבצע אוטומטי עם תמונה — בלי sendMessage לקבוצה', sendsTo(calls, '-100222333').length === 0, JSON.stringify(calls));
      if (ph1.length) {
        const pl = ph1[0].payload;
        check('חלק ז: sendPhoto — כתובת התמונה מה־API', pl.photo === 'https://ae01.alicdn.com/img-headphones.jpg', JSON.stringify(pl.photo));
        check('חלק ז: כיתוב — כותרת ומחיר', typeof pl.caption === 'string' && pl.caption.includes('אוזניות עם תמונה') && pl.caption.includes('$15.99') && pl.caption.length <= 1024, pl.caption);
        const btn = pl.reply_markup && pl.reply_markup.inline_keyboard && pl.reply_markup.inline_keyboard[0] && pl.reply_markup.inline_keyboard[0][0];
        check('חלק ז: כיתוב — כפתור עם קישור השותפים', !!btn && btn.url === 'https://s.click.aliexpress.com/e/_deal100500111', JSON.stringify(pl.reply_markup));
      }

      // 2) sendPhoto נכשל → נפילה להודעת טקסט מלאה, המבצע לא הולך לאיבוד
      hotProducts = [
        { product_id: 100500222, product_title: 'מטען עם תמונה שבורה', product_detail_url: 'https://www.aliexpress.com/item/100500222.html', product_main_image_url: 'https://ae01.alicdn.com/broken.jpg', target_sale_price: '9.49', target_sale_price_currency: 'USD' }
      ];
      failPhoto = true;
      calls.length = 0;
      const r2 = await mod.tgPostOneAutoDeal({ manual: true });
      failPhoto = false;
      const fb = sendsTo(calls, '-100222333');
      check('חלק ז: שגיאת sendPhoto — נפילה לטקסט והמבצע פורסם', !!r2 && r2.posted === 1 && photosTo(calls, '-100222333').length === 0 && fb.length === 1 && fb[0].payload.text.includes('מטען עם תמונה שבורה') && fb[0].payload.text.includes('$9.49'), JSON.stringify(r2) + ' / ' + JSON.stringify(calls));

      // 3) מוצר בלי תמונה → הודעת טקסט רגילה
      hotProducts = [
        { product_id: 100500333, product_title: 'שעון בלי תמונה', product_detail_url: 'https://www.aliexpress.com/item/100500333.html', target_sale_price: '21.30', target_sale_price_currency: 'USD' }
      ];
      calls.length = 0;
      const r3 = await mod.tgPostOneAutoDeal({ manual: true });
      const tx = sendsTo(calls, '-100222333');
      check('חלק ז: בלי תמונה — sendMessage רגיל', !!r3 && r3.posted === 1 && photosTo(calls, '-100222333').length === 0 && tx.length === 1 && tx[0].payload.text.includes('שעון בלי תמונה'), JSON.stringify(r3) + ' / ' + JSON.stringify(calls));
    } finally { await close(mod); }
  }
  {
    // מבצע ידני מהבוט: העשרה לפי מזהה מוצר, שורות הבעלים מנצחות, כשל בהעשרה → התנהגות ישנה
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-g2-'));
    const mod = freshServer(dir, { token: true, groupId: '-100222333', ownerId: '555', aeKeys: true });
    const calls = [];
    mod.__setTgTransport(fakeTg(calls));
    const idQueries = [];
    let enrichMode = 'ok'; // ok | empty | boom
    mod.__setAeTransport(async (url, bodyStr) => {
      const params = Object.fromEntries(new URLSearchParams(bodyStr));
      if (params.method === 'aliexpress.affiliate.product.query' && params.product_ids) {
        idQueries.push(params);
        if (enrichMode === 'boom') throw new Error('network down');
        const products = enrichMode === 'ok'
          ? [{ product_id: Number(params.product_ids), product_title: 'כותרת מה־API', product_detail_url: 'https://www.aliexpress.com/item/' + params.product_ids + '.html', product_main_image_url: 'https://ae01.alicdn.com/enriched.jpg', target_sale_price: '7.77', target_sale_price_currency: 'USD' }]
          : [];
        return JSON.stringify({ aliexpress_affiliate_product_query_response: { resp_result: { resp_code: 200, resp_msg: 'success', result: { current_page_no: 1, current_record_count: products.length, total_record_count: products.length, products: { product: products } } } } });
      }
      if (params.method === 'aliexpress.affiliate.link.generate') {
        const src = String(params.urls || '');
        const id = (src.match(/(\d{6,})/) || [])[1] || 'x';
        return JSON.stringify({ aliexpress_affiliate_link_generate_response: { resp_result: { resp_code: 200, result: { promotion_links: { promotion_link: [{ promotion_link: 'https://s.click.aliexpress.com/e/_deal' + id, source_value: src }] } } } } });
      }
      return orderListResponse([]);
    });
    const base = await listen(mod);
    mod.tgAutoDealSetDealsTo('group'); // 1.11.4: החלק הזה בודק את התנהגות הקבוצה הוותיקה
    try {
      // 1) קישור בלבד מהבעלים → שאילתת העשרה לפי מזהה + פרסום עם תמונה וכותרת/מחיר מה־API
      calls.length = 0; idQueries.length = 0;
      await webhook(base, { update_id: 1, message: { message_id: 1, date: 1, chat: { id: 555, type: 'private' }, from: { id: 555 }, text: 'https://www.aliexpress.com/item/100500999.html' } });
      const ph = photosTo(calls, '-100222333');
      check('חלק ז: ידני — נשלחה שאילתת העשרה עם product_ids', idQueries.length === 1 && idQueries[0].product_ids === '100500999', JSON.stringify(idQueries));
      check('חלק ז: ידני — פורסם עם תמונה', ph.length === 1 && ph[0].payload.photo === 'https://ae01.alicdn.com/enriched.jpg', JSON.stringify(calls));
      if (ph.length) {
        check('חלק ז: ידני — כיתוב עם כותרת ומחיר מה־API', ph[0].payload.caption.includes('כותרת מה־API') && ph[0].payload.caption.includes('$7.77'), ph[0].payload.caption);
        const btn = ph[0].payload.reply_markup && ph[0].payload.reply_markup.inline_keyboard[0][0];
        check('חלק ז: ידני — כפתור עם קישור השותפים', !!btn && btn.url === 'https://s.click.aliexpress.com/e/_deal100500999', JSON.stringify(ph[0].payload.reply_markup));
      }
      check('חלק ז: ידני — אישור "פורסם ✓" לבעלים', sendsTo(calls, '555').some(c => c.payload.text.includes('פורסם ✓')));

      // 2) הבעלים כתב כותרת ומחיר משלו → הם מנצחים, התמונה עדיין מההעשרה
      calls.length = 0;
      await webhook(base, { update_id: 2, message: { message_id: 2, date: 2, chat: { id: 555, type: 'private' }, from: { id: 555 }, text: 'הכותרת שלי\n$3.33\nhttps://www.aliexpress.com/item/100500888.html' } });
      const ph2 = photosTo(calls, '-100222333');
      check('חלק ז: ידני — שורות הבעלים מנצחות בכיתוב', ph2.length === 1 && ph2[0].payload.caption.includes('הכותרת שלי') && ph2[0].payload.caption.includes('$3.33') && !ph2[0].payload.caption.includes('כותרת מה־API') && !ph2[0].payload.caption.includes('$7.77'), ph2.length ? ph2[0].payload.caption : JSON.stringify(calls));

      // 3) ההעשרה מחזירה ריק → התנהגות ישנה: הודעת טקסט עם הקישור המומר
      enrichMode = 'empty';
      calls.length = 0;
      await webhook(base, { update_id: 3, message: { message_id: 3, date: 3, chat: { id: 555, type: 'private' }, from: { id: 555 }, text: 'https://www.aliexpress.com/item/100500777.html' } });
      const tx3 = sendsTo(calls, '-100222333');
      check('חלק ז: העשרה ריקה — טקסט רגיל בלי תמונה', photosTo(calls, '-100222333').length === 0 && tx3.length === 1 && tx3[0].payload.text.includes('https://s.click.aliexpress.com/e/_deal100500777'), JSON.stringify(calls));

      // 4) ההעשרה קורסת (חריגת רשת) → עדיין התנהגות ישנה, אין קריסה
      enrichMode = 'boom';
      calls.length = 0;
      await webhook(base, { update_id: 4, message: { message_id: 4, date: 4, chat: { id: 555, type: 'private' }, from: { id: 555 }, text: 'https://www.aliexpress.com/item/100500666.html' } });
      const tx4 = sendsTo(calls, '-100222333');
      check('חלק ז: העשרה קורסת — טקסט רגיל בלי תמונה', photosTo(calls, '-100222333').length === 0 && tx4.length === 1 && tx4[0].payload.text.includes('https://s.click.aliexpress.com/e/_deal100500666'), JSON.stringify(calls));
      check('חלק ז: aeFetchProductInfo מחזיר null בכשל', (await mod.aeFetchProductInfo('100500666')) === null);
      enrichMode = 'ok';
    } finally { await close(mod); }
  }

  // ---------- חלק ח: ציד תמונה חסין (1.10.2) ----------
  {
    // יחידה: aeFindImageUrl / aeNormHotProduct מול שמות שדות לא צפויים
    const dirU = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-h0-'));
    const modU = freshServer(dirU, {});
    const baseProd = { product_id: 1, product_title: 'x', product_detail_url: 'https://www.aliexpress.com/item/1.html' };
    check('חלק ח: תמונה רק תחת item_img — נמצאה', modU.aeNormHotProduct(Object.assign({}, baseProd, { item_img: 'https://ae01.alicdn.com/item-img.jpg' })).image === 'https://ae01.alicdn.com/item-img.jpg');
    check('חלק ח: תמונה מקוננת באובייקט פנימי — נמצאה', modU.aeNormHotProduct(Object.assign({}, baseProd, { media: { thumb: 'https://ae01.alicdn.com/nested.jpg' } })).image === 'https://ae01.alicdn.com/nested.jpg');
    check('חלק ח: תמונה בתוך מערך — נמצאה (ודף HTML במערך לא נבחר)', modU.aeNormHotProduct(Object.assign({}, baseProd, { gallery: ['https://www.aliexpress.com/item/1.html', 'https://ae01.alicdn.com/in-array.png'] })).image === 'https://ae01.alicdn.com/in-array.png');
    check('חלק ח: כמה מועמדים — שדה עם image בשם מנצח על מועמד מוקדם יותר', modU.aeNormHotProduct(Object.assign({}, baseProd, { zzz_file: 'https://cdn.example.com/first.jpg', small_image: 'https://ae01.alicdn.com/second.jpg' })).image === 'https://ae01.alicdn.com/second.jpg');
    check('חלק ח: מארח aliexpress-media בלי סיומת — נמצא', modU.aeNormHotProduct(Object.assign({}, baseProd, { thumb_path: 'https://gdp.aliexpress-media.com/img/abc123' })).image === 'https://gdp.aliexpress-media.com/img/abc123');
    check('חלק ח: סיומת תמונה עם query string — נמצאת', modU.aeNormHotProduct(Object.assign({}, baseProd, { photo_src: 'https://cdn.example.com/p.jpeg?x=1' })).image === 'https://cdn.example.com/p.jpeg?x=1');
    check('חלק ח: אין שום ערך דמוי־תמונה — image ריק (קישורי מוצר/וידאו לא נתפסים)', modU.aeNormHotProduct(Object.assign({}, baseProd, { promotion_link: 'https://s.click.aliexpress.com/e/_abc', product_video_url: 'https://video.aliexpress-media.com/v.mp4' })).image === '');
    check('חלק ח: שדה ידוע חדש ברשימה — pic_url', modU.aeNormHotProduct(Object.assign({}, baseProd, { pic_url: 'https://ae01.alicdn.com/pic.jpg' })).image === 'https://ae01.alicdn.com/pic.jpg');
    check('חלק ח: שדה ידוע קלאסי עדיין קודם לסריקה', modU.aeNormHotProduct(Object.assign({}, baseProd, { product_main_image_url: 'https://ae01.alicdn.com/known.jpg', item_img: 'https://ae01.alicdn.com/other.jpg' })).image === 'https://ae01.alicdn.com/known.jpg');
  }
  {
    // מבצעים אוטומטיים: תמונה תחת שם שדה לא צפוי → sendPhoto; אין תמונה בכלל → טקסט;
    // ותשובת product.query הגולמית נשמרת ב־ae-raw.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-h1-'));
    const mod = freshServer(dir, { token: true, groupId: '-100222333', ownerId: '555', aeKeys: true });
    const calls = [];
    mod.__setTgTransport(fakeTg(calls));
    let hotProducts = [];
    mod.__setAeTransport(async (url, bodyStr) => {
      const params = Object.fromEntries(new URLSearchParams(bodyStr));
      if (params.method === 'aliexpress.affiliate.product.query') {
        return JSON.stringify({ aliexpress_affiliate_product_query_response: { resp_result: { resp_code: 200, resp_msg: 'success', result: { current_page_no: 1, current_record_count: hotProducts.length, total_record_count: hotProducts.length, products: { product: hotProducts } } } } });
      }
      if (params.method === 'aliexpress.affiliate.link.generate') {
        const src = String(params.urls || '');
        const id = (src.match(/(\d{6,})/) || [])[1] || 'x';
        return JSON.stringify({ aliexpress_affiliate_link_generate_response: { resp_result: { resp_code: 200, result: { promotion_links: { promotion_link: [{ promotion_link: 'https://s.click.aliexpress.com/e/_deal' + id, source_value: src }] } } } } });
      }
      return orderListResponse([]);
    });
    const base = await listen(mod);
    mod.tgAutoDealSetDealsTo('group'); // 1.11.4: החלק הזה בודק את התנהגות הקבוצה הוותיקה
    try {
      // 1) התמונה רק תחת item_img → sendPhoto עם אותה כתובת
      hotProducts = [
        { product_id: 100500444, product_title: 'מקדחה עם תמונה חבויה', product_detail_url: 'https://www.aliexpress.com/item/100500444.html', item_img: 'https://ae01.alicdn.com/hidden-drill.jpg', target_sale_price: '33.10', target_sale_price_currency: 'USD' }
      ];
      calls.length = 0;
      const r1 = await mod.tgPostOneAutoDeal({ manual: true });
      const ph1 = photosTo(calls, '-100222333');
      check('חלק ח: תמונה תחת item_img — sendPhoto לקבוצה', !!r1 && r1.posted === 1 && ph1.length === 1 && sendsTo(calls, '-100222333').length === 0, JSON.stringify(r1) + ' / ' + JSON.stringify(calls));
      if (ph1.length) check('חלק ח: sendPhoto — כתובת התמונה מ־item_img', ph1[0].payload.photo === 'https://ae01.alicdn.com/hidden-drill.jpg', JSON.stringify(ph1[0].payload.photo));

      // 2) התמונה מקוננת בתוך אובייקט פנימי של המוצר → sendPhoto
      hotProducts = [
        { product_id: 100500445, product_title: 'פנס עם תמונה מקוננת', product_detail_url: 'https://www.aliexpress.com/item/100500445.html', media_info: { main_pic: 'https://ae01.alicdn.com/nested-lantern.webp' }, target_sale_price: '12.00', target_sale_price_currency: 'USD' }
      ];
      calls.length = 0;
      const r2 = await mod.tgPostOneAutoDeal({ manual: true });
      const ph2 = photosTo(calls, '-100222333');
      check('חלק ח: תמונה מקוננת — sendPhoto לקבוצה', !!r2 && r2.posted === 1 && ph2.length === 1 && ph2[0].payload.photo === 'https://ae01.alicdn.com/nested-lantern.webp', JSON.stringify(r2) + ' / ' + JSON.stringify(calls));

      // 3) אין שום ערך דמוי־תמונה (רק קישורי מוצר וקידום) → הודעת טקסט רגילה
      hotProducts = [
        { product_id: 100500446, product_title: 'כבל בלי שום תמונה', product_detail_url: 'https://www.aliexpress.com/item/100500446.html', promotion_link: 'https://s.click.aliexpress.com/e/_promo446', target_sale_price: '4.20', target_sale_price_currency: 'USD' }
      ];
      calls.length = 0;
      const r3 = await mod.tgPostOneAutoDeal({ manual: true });
      const tx3 = sendsTo(calls, '-100222333');
      check('חלק ח: אין תמונה בשום מקום — sendMessage רגיל', !!r3 && r3.posted === 1 && photosTo(calls, '-100222333').length === 0 && tx3.length === 1 && tx3[0].payload.text.includes('כבל בלי שום תמונה'), JSON.stringify(r3) + ' / ' + JSON.stringify(calls));

      // 4) התשובה הגולמית של product.query נשמרה ב־cashback/ae-raw/products-raw-*.json
      const rawDir = path.join(dir, 'cashback', 'ae-raw');
      const rawFiles = fs.existsSync(rawDir) ? fs.readdirSync(rawDir).filter(f => f.startsWith('products-raw-') && f.endsWith('.json')) : [];
      check('חלק ח: נשמר קובץ products-raw ב־ae-raw', rawFiles.length >= 1, JSON.stringify(rawFiles));
      if (rawFiles.length) {
        const saved = JSON.parse(fs.readFileSync(path.join(rawDir, rawFiles[rawFiles.length - 1]), 'utf8'));
        check('חלק ח: הקובץ הגולמי מכיל את תשובת product.query', !!(saved.aliexpress_affiliate_product_query_response && saved.aliexpress_affiliate_product_query_response.resp_result));
      }
    } finally { await close(mod); }
  }
  {
    // מבצע ידני: ההעשרה משתמשת באותו ציד חסין — תמונה תחת שם שדה לא צפוי עדיין נשלחת
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-h2-'));
    const mod = freshServer(dir, { token: true, groupId: '-100222333', ownerId: '555', aeKeys: true });
    const calls = [];
    mod.__setTgTransport(fakeTg(calls));
    mod.__setAeTransport(async (url, bodyStr) => {
      const params = Object.fromEntries(new URLSearchParams(bodyStr));
      if (params.method === 'aliexpress.affiliate.product.query' && params.product_ids) {
        const products = [{ product_id: Number(params.product_ids), product_title: 'כותרת מועשרת', product_detail_url: 'https://www.aliexpress.com/item/' + params.product_ids + '.html', item_img: 'https://ae01.alicdn.com/enrich-hidden.jpg', target_sale_price: '8.88', target_sale_price_currency: 'USD' }];
        return JSON.stringify({ aliexpress_affiliate_product_query_response: { resp_result: { resp_code: 200, resp_msg: 'success', result: { current_page_no: 1, current_record_count: 1, total_record_count: 1, products: { product: products } } } } });
      }
      if (params.method === 'aliexpress.affiliate.link.generate') {
        const src = String(params.urls || '');
        const id = (src.match(/(\d{6,})/) || [])[1] || 'x';
        return JSON.stringify({ aliexpress_affiliate_link_generate_response: { resp_result: { resp_code: 200, result: { promotion_links: { promotion_link: [{ promotion_link: 'https://s.click.aliexpress.com/e/_deal' + id, source_value: src }] } } } } });
      }
      return orderListResponse([]);
    });
    const base = await listen(mod);
    mod.tgAutoDealSetDealsTo('group'); // 1.11.4: החלק הזה בודק את התנהגות הקבוצה הוותיקה
    try {
      calls.length = 0;
      await webhook(base, { update_id: 1, message: { message_id: 1, date: 1, chat: { id: 555, type: 'private' }, from: { id: 555 }, text: 'https://www.aliexpress.com/item/100500555.html' } });
      const ph = photosTo(calls, '-100222333');
      check('חלק ח: ידני — העשרה עם תמונה תחת item_img פורסמה עם תמונה', ph.length === 1 && ph[0].payload.photo === 'https://ae01.alicdn.com/enrich-hidden.jpg', JSON.stringify(calls));
    } finally { await close(mod); }
  }

  // ---------- חלק ט: העלאת תמונה כקובץ + אבחון + שעות פעילות + שורת חבר מביא חבר (1.10.3) ----------
  {
    // יחידה: שורת "חבר מביא חבר" — נוכחת עם הסכום הנוכחי כשהתוכנית פעילה, נעדרת כשהבונוס 0
    const dirU = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-i0-'));
    const modU = freshServer(dirU, {});
    check('חלק ט: שורת חבר מביא חבר — ברירת מחדל ₪5', modU.tgReferralFooter() === '👥 חבר מביא חבר: הזמן חבר לקנות וקבל ₪5 בונוס על הקנייה הראשונה שלו — הקוד שלך מחכה באפליקציה', modU.tgReferralFooter());
    check('חלק ט: טקסט מבצע כולל את השורה בסוף', modU.tgDealText('מוצר', '$1.00', 'https://s.click.aliexpress.com/e/_x').endsWith('הקוד שלך מחכה באפליקציה'));
    modU.cashbackStore.data.settings.referralBonusIls = 7;
    check('חלק ט: הסכום מתעדכן מההגדרות (₪7)', modU.tgReferralFooter().includes('₪7'));
    modU.cashbackStore.data.settings.referralBonusIls = 0;
    check('חלק ט: בונוס 0 — אין שורה', modU.tgReferralFooter() === '' && !modU.tgDealText('מוצר', '$1.00', 'https://s.click.aliexpress.com/e/_x').includes('חבר מביא חבר'));
    modU.cashbackStore.data.settings.referralBonusIls = 5;
    const capF = modU.tgDealCaption('כותרת '.repeat(400), '$1.00', 'https://s.click.aliexpress.com/e/_x');
    check('חלק ט: כיתוב ארוך — השורה לא נחתכת, הכותרת מתקצרת', capF.length <= 1024 && capF.includes('👥 חבר מביא חבר') && capF.includes('הקוד שלך מחכה באפליקציה') && capF.includes('https://s.click.aliexpress.com/e/_x'), 'len=' + capF.length);
  }
  {
    // מבצעים אוטומטיים: sendPhoto לפי כתובת נכשל → הורדת התמונה והעלאה כקובץ;
    // גם העלאה נכשלת → טקסט; אין תמונה → טקסט; הורדה לא־תמונה → טקסט.
    // כל ניסיון נרשם ב־lastDealDiag ומוצג ב־telegram-status.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-i1-'));
    const mod = freshServer(dir, { token: true, groupId: '-100222333', ownerId: '555', aeKeys: true });
    const calls = [];
    let failUrlPhoto = false, failUpload = false;
    mod.__setTgTransport(async (method, payload) => {
      if (method === 'sendPhoto' && typeof payload.photo === 'string' && failUrlPhoto) throw Object.assign(new Error('tg_api_error: Bad Request: wrong file identifier'), { code: 'tg_api_error' });
      if (method === 'sendPhoto' && payload.photo_upload && failUpload) throw Object.assign(new Error('tg_api_error: Bad Request: failed to get file'), { code: 'tg_api_error' });
      calls.push({ method, payload });
      return { message_id: 42 };
    });
    const JPEG = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46]);
    let imgMode = 'ok'; // ok | html
    mod.__setImgTransport(async (url) => {
      if (imgMode === 'html') return { contentType: 'text/html; charset=utf-8', body: Buffer.from('<html>not an image</html>') };
      return { contentType: 'image/jpeg', body: JPEG };
    });
    let hotProducts = [];
    mod.__setAeTransport(async (url, bodyStr) => {
      const params = Object.fromEntries(new URLSearchParams(bodyStr));
      if (params.method === 'aliexpress.affiliate.product.query') {
        return JSON.stringify({ aliexpress_affiliate_product_query_response: { resp_result: { resp_code: 200, resp_msg: 'success', result: { current_page_no: 1, current_record_count: hotProducts.length, total_record_count: hotProducts.length, products: { product: hotProducts } } } } });
      }
      if (params.method === 'aliexpress.affiliate.link.generate') {
        const src = String(params.urls || '');
        const id = (src.match(/(\d{6,})/) || [])[1] || 'x';
        return JSON.stringify({ aliexpress_affiliate_link_generate_response: { resp_result: { resp_code: 200, result: { promotion_links: { promotion_link: [{ promotion_link: 'https://s.click.aliexpress.com/e/_deal' + id, source_value: src }] } } } } });
      }
      return orderListResponse([]);
    });
    const base = await listen(mod);
    mod.tgAutoDealSetDealsTo('group'); // 1.11.4: החלק הזה בודק את התנהגות הקבוצה הוותיקה
    try {
      // A) שליחה לפי כתובת נכשלת → הורדה + העלאה כקובץ, עם אבחון מלא
      hotProducts = [
        { product_id: 100500901, product_title: 'מצלמה עם תמונה חסומה', product_detail_url: 'https://www.aliexpress.com/item/100500901.html', product_main_image_url: 'https://ae01.alicdn.com/blocked-cam.jpg', target_sale_price: '45.00', target_sale_price_currency: 'USD' }
      ];
      failUrlPhoto = true; failUpload = false; imgMode = 'ok';
      calls.length = 0;
      const rA = await mod.tgPostOneAutoDeal({ manual: true });
      const upA = calls.filter(c => c.method === 'sendPhoto' && c.payload.photo_upload);
      check('חלק ט: כתובת נכשלה — פורסם כהעלאת קובץ', !!rA && rA.posted === 1 && upA.length === 1 && sendsTo(calls, '-100222333').length === 0, JSON.stringify(rA) + ' / ' + JSON.stringify(calls.map(c => c.method)));
      if (upA.length) {
        check('חלק ט: ההעלאה — שם קובץ וגודל הבתים', upA[0].payload.photo_name === 'deal.jpg' && upA[0].payload.photo_bytes === JPEG.length, JSON.stringify(upA[0].payload));
        check('חלק ט: ההעלאה — כיתוב עם כותרת, מחיר ושורת חבר מביא חבר', upA[0].payload.caption.includes('מצלמה עם תמונה חסומה') && upA[0].payload.caption.includes('$45.00') && upA[0].payload.caption.includes('👥 חבר מביא חבר') && upA[0].payload.caption.includes('₪5'), upA[0].payload.caption);
        const btn = upA[0].payload.reply_markup && upA[0].payload.reply_markup.inline_keyboard && upA[0].payload.reply_markup.inline_keyboard[0] && upA[0].payload.reply_markup.inline_keyboard[0][0];
        check('חלק ט: ההעלאה — כפתור עם קישור השותפים', !!btn && btn.url === 'https://s.click.aliexpress.com/e/_deal100500901', JSON.stringify(upA[0].payload.reply_markup));
      }
      let r = await get(base, '/cashback/telegram-status?admin=test-admin');
      const dA = r.json.lastDealDiag;
      check('חלק ט: אבחון — photo-upload עם כל השדות', !!dA && dA.source === 'auto' && dA.imageFound === true && dA.imageHost === 'ae01.alicdn.com' && String(dA.photoByUrl).includes('wrong file identifier') && dA.photoByUpload === 'ok' && dA.postedAs === 'photo-upload' && dA.productTitle === 'מצלמה עם תמונה חסומה' && typeof dA.at === 'number' && dA.at > 0, JSON.stringify(dA));
      check('חלק ט: firstProductKeys מהמשיכה האחרונה', Array.isArray(r.json.firstProductKeys) && r.json.firstProductKeys.includes('product_main_image_url') && r.json.firstProductKeys.includes('product_id'), JSON.stringify(r.json.firstProductKeys));
      check('חלק ט: האבחון לא חושף את כתובת התמונה המלאה', JSON.stringify(dA).indexOf('blocked-cam.jpg') === -1, JSON.stringify(dA));

      // B) גם ההעלאה נכשלת → הודעת טקסט מלאה, והאבחון מראה את שתי השגיאות
      hotProducts = [
        { product_id: 100500902, product_title: 'רמקול עם תמונה שבורה', product_detail_url: 'https://www.aliexpress.com/item/100500902.html', product_main_image_url: 'https://ae01.alicdn.com/broken2.jpg', target_sale_price: '19.99', target_sale_price_currency: 'USD' }
      ];
      failUrlPhoto = true; failUpload = true;
      calls.length = 0;
      const rB = await mod.tgPostOneAutoDeal({ manual: true });
      const txB = sendsTo(calls, '-100222333');
      check('חלק ט: גם העלאה נכשלה — נפילה לטקסט והמבצע פורסם', !!rB && rB.posted === 1 && txB.length === 1 && txB[0].payload.text.includes('רמקול עם תמונה שבורה'), JSON.stringify(rB) + ' / ' + JSON.stringify(calls.map(c => c.method)));
      check('חלק ט: טקסט המבצע כולל שורת חבר מביא חבר', txB.length === 1 && txB[0].payload.text.includes('👥 חבר מביא חבר') && txB[0].payload.text.includes('₪5'), txB.length ? txB[0].payload.text : '');
      r = await get(base, '/cashback/telegram-status?admin=test-admin');
      const dB = r.json.lastDealDiag;
      check('חלק ט: אבחון — שתי שגיאות ו־postedAs=text', !!dB && dB.postedAs === 'text' && String(dB.photoByUrl).includes('wrong file identifier') && String(dB.photoByUpload).includes('failed to get file') && dB.imageFound === true, JSON.stringify(dB));

      // C) מוצר בלי תמונה → טקסט, imageFound=false
      hotProducts = [
        { product_id: 100500903, product_title: 'כיסוי בלי תמונה', product_detail_url: 'https://www.aliexpress.com/item/100500903.html', target_sale_price: '3.50', target_sale_price_currency: 'USD' }
      ];
      failUrlPhoto = false; failUpload = false;
      calls.length = 0;
      const rC = await mod.tgPostOneAutoDeal({ manual: true });
      r = await get(base, '/cashback/telegram-status?admin=test-admin');
      const dC = r.json.lastDealDiag;
      check('חלק ט: אין תמונה — טקסט, imageFound=false', !!rC && rC.posted === 1 && sendsTo(calls, '-100222333').length === 1 && !!dC && dC.imageFound === false && dC.imageHost === null && dC.photoByUrl === 'not-tried' && dC.photoByUpload === 'not-tried' && dC.postedAs === 'text', JSON.stringify(dC));

      // D) ההורדה מחזירה תוכן שאינו תמונה → אין ניסיון העלאה, טקסט, download_failed
      hotProducts = [
        { product_id: 100500904, product_title: 'שעון עם תמונת HTML', product_detail_url: 'https://www.aliexpress.com/item/100500904.html', product_main_image_url: 'https://ae01.alicdn.com/notimage.jpg', target_sale_price: '12.00', target_sale_price_currency: 'USD' }
      ];
      failUrlPhoto = true; imgMode = 'html';
      calls.length = 0;
      const rD = await mod.tgPostOneAutoDeal({ manual: true });
      const upD = calls.filter(c => c.method === 'sendPhoto' && c.payload.photo_upload);
      r = await get(base, '/cashback/telegram-status?admin=test-admin');
      const dD = r.json.lastDealDiag;
      check('חלק ט: הורדה לא־תמונה — בלי העלאה, טקסט, download_failed', !!rD && rD.posted === 1 && upD.length === 0 && sendsTo(calls, '-100222333').length === 1 && !!dD && dD.photoByUpload === 'download_failed' && dD.postedAs === 'text', JSON.stringify(dD) + ' / ' + JSON.stringify(calls.map(c => c.method)));
      imgMode = 'ok';
      const dlOk = await mod.tgDownloadImage('https://ae01.alicdn.com/whatever.jpg');
      check('חלק ט: tgDownloadImage — תמונה תקינה מהתחבורה המזויפת', !!dlOk && dlOk.body.equals(JPEG) && dlOk.contentType === 'image/jpeg', dlOk ? String(dlOk.contentType) : 'null');
      imgMode = 'html';
      const dlBad = await mod.tgDownloadImage('https://ae01.alicdn.com/whatever.jpg');
      check('חלק ט: tgDownloadImage — תוכן לא־תמונה → null', dlBad === null);
      imgMode = 'ok';

      // E) בונוס 0 → הפרסום בלי שורת ההפניה
      mod.cashbackStore.data.settings.referralBonusIls = 0;
      hotProducts = [
        { product_id: 100500905, product_title: 'מנורה בלי שורת הפניה', product_detail_url: 'https://www.aliexpress.com/item/100500905.html', target_sale_price: '8.00', target_sale_price_currency: 'USD' }
      ];
      calls.length = 0;
      const rE = await mod.tgPostOneAutoDeal({ manual: true });
      const txE = sendsTo(calls, '-100222333');
      check('חלק ט: בונוס 0 — הפרסום בלי שורת חבר מביא חבר', !!rE && rE.posted === 1 && txE.length === 1 && !txE[0].payload.text.includes('חבר מביא חבר'), txE.length ? txE[0].payload.text : JSON.stringify(calls.map(c => c.method)));
      mod.cashbackStore.data.settings.referralBonusIls = 5;
    } finally { await close(mod); }
  }
  {
    // מבצע ידני מהבוט: אותו נתיב העלאה, והאבחון מסומן source=manual
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-i2-'));
    const mod = freshServer(dir, { token: true, groupId: '-100222333', ownerId: '555', aeKeys: true });
    const calls = [];
    mod.__setTgTransport(async (method, payload) => {
      if (method === 'sendPhoto' && typeof payload.photo === 'string') throw Object.assign(new Error('tg_api_error: Bad Request: wrong file identifier'), { code: 'tg_api_error' });
      calls.push({ method, payload });
      return { message_id: 42 };
    });
    mod.__setImgTransport(async () => ({ contentType: 'image/png', body: Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) }));
    mod.__setAeTransport(async (url, bodyStr) => {
      const params = Object.fromEntries(new URLSearchParams(bodyStr));
      if (params.method === 'aliexpress.affiliate.product.query' && params.product_ids) {
        const products = [{ product_id: Number(params.product_ids), product_title: 'כותרת ידנית מועשרת', product_detail_url: 'https://www.aliexpress.com/item/' + params.product_ids + '.html', product_main_image_url: 'https://ae01.alicdn.com/manual-i2.png', target_sale_price: '11.11', target_sale_price_currency: 'USD' }];
        return JSON.stringify({ aliexpress_affiliate_product_query_response: { resp_result: { resp_code: 200, resp_msg: 'success', result: { current_page_no: 1, current_record_count: 1, total_record_count: 1, products: { product: products } } } } });
      }
      if (params.method === 'aliexpress.affiliate.link.generate') {
        const src = String(params.urls || '');
        const id = (src.match(/(\d{6,})/) || [])[1] || 'x';
        return JSON.stringify({ aliexpress_affiliate_link_generate_response: { resp_result: { resp_code: 200, result: { promotion_links: { promotion_link: [{ promotion_link: 'https://s.click.aliexpress.com/e/_deal' + id, source_value: src }] } } } } });
      }
      return orderListResponse([]);
    });
    const base = await listen(mod);
    mod.tgAutoDealSetDealsTo('group'); // 1.11.4: החלק הזה בודק את התנהגות הקבוצה הוותיקה
    try {
      await webhook(base, { update_id: 1, message: { message_id: 1, date: 1, chat: { id: 555, type: 'private' }, from: { id: 555 }, text: 'https://www.aliexpress.com/item/100500777.html' } });
      const up = calls.filter(c => c.method === 'sendPhoto' && c.payload.photo_upload && String(c.payload.chat_id) === '-100222333');
      check('חלק ט: ידני — פורסם כהעלאת קובץ', up.length === 1, JSON.stringify(calls.map(c => c.method)));
      const r = await get(base, '/cashback/telegram-status?admin=test-admin');
      check('חלק ט: ידני — אבחון source=manual, postedAs=photo-upload', !!r.json.lastDealDiag && r.json.lastDealDiag.source === 'manual' && r.json.lastDealDiag.postedAs === 'photo-upload' && r.json.lastDealDiag.photoByUpload === 'ok' && r.json.lastDealDiag.imageHost === 'ae01.alicdn.com', JSON.stringify(r.json.lastDealDiag));
    } finally { await close(mod); }
  }
  {
    // שעות פעילות מההגדרות: ברירות מחדל, שמירה תקינה, דחיית טווח לא תקין
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-i3-'));
    const mod = freshServer(dir, { token: true, groupId: '-100222333', ownerId: '555' });
    const base = await listen(mod);
    try {
      check('חלק ט: שעות ברירת מחדל 9/21 במצב', mod.tgAutoDealState().startHour === 9 && mod.tgAutoDealState().endHour === 21, JSON.stringify({ s: mod.tgAutoDealState().startHour, e: mod.tgAutoDealState().endHour }));
      let r = await get(base, '/cashback/telegram-status?admin=test-admin');
      check('חלק ט: telegram-status — שעות ברירת מחדל', !!r.json.autoDeals && r.json.autoDeals.startHour === 9 && r.json.autoDeals.endHour === 21, JSON.stringify(r.json.autoDeals));
      const page = await getText(base, '/cashback/setup');
      check('חלק ט: הכרטיס מכיל טופס שעות עם ברירות המחדל', page.text.includes('/cashback/setup/autodeal-hours') && page.text.includes('name="startHour" min="0" max="23" value="9"') && page.text.includes('name="endHour" min="1" max="24" value="21"') && page.text.includes('24 = חצות'), page.text.slice(page.text.indexOf('מבצעים אוטומטיים'), page.text.indexOf('מבצעים אוטומטיים') + 900));
      check('חלק ט: הכרטיס מציג את שעות הפעילות', page.text.includes('שעות פעילות: 09:00–21:00'));
      const savePage = await postForm(base, '/cashback/setup/autodeal-hours', { adminCode: 'test-admin', startHour: '8', endHour: '24' });
      check('חלק ט: שמירת שעות 8–24 — דף אישור', savePage.status === 200 && savePage.text.includes('שעות הפעילות נשמרו') && savePage.text.includes('24:00'), savePage.text.slice(0, 200));
      check('חלק ט: השעות נשמרו ב־store', mod.tgAutoDealState().startHour === 8 && mod.tgAutoDealState().endHour === 24 && mod.cashbackStore.data.autoDeals.startHour === 8 && mod.cashbackStore.data.autoDeals.endHour === 24);
      r = await get(base, '/cashback/telegram-status?admin=test-admin');
      check('חלק ט: telegram-status — שעות 8/24', !!r.json.autoDeals && r.json.autoDeals.startHour === 8 && r.json.autoDeals.endHour === 24, JSON.stringify(r.json.autoDeals));
      const page2 = await getText(base, '/cashback/setup');
      check('חלק ט: הטופס ממולא בשעות החדשות', page2.text.includes('name="startHour" min="0" max="23" value="8"') && page2.text.includes('name="endHour" min="1" max="24" value="24"') && page2.text.includes('שעות פעילות: 08:00–24:00'));
      const bad1 = await postForm(base, '/cashback/setup/autodeal-hours', { adminCode: 'test-admin', startHour: '22', endHour: '21' });
      check('חלק ט: התחלה אחרי סיום — נדחה, כלום לא השתנה', bad1.status === 200 && bad1.text.includes('שעות לא תקינות') && mod.tgAutoDealState().startHour === 8 && mod.tgAutoDealState().endHour === 24, bad1.text.slice(0, 160));
      const bad2 = await postForm(base, '/cashback/setup/autodeal-hours', { adminCode: 'test-admin', startHour: '24', endHour: '24' });
      check('חלק ט: התחלה 24 — נדחה', bad2.text.includes('שעות לא תקינות') && mod.tgAutoDealState().startHour === 8);
      const bad3 = await postForm(base, '/cashback/setup/autodeal-hours', { adminCode: 'test-admin', startHour: '8', endHour: '0' });
      check('חלק ט: סיום 0 — נדחה', bad3.text.includes('שעות לא תקינות') && mod.tgAutoDealState().endHour === 24);
      const badAdmin = await postForm(base, '/cashback/setup/autodeal-hours', { adminCode: 'wrong', startHour: '7', endHour: '22' });
      check('חלק ט: קוד שגוי → 403 והשעות לא השתנו', badAdmin.status === 403 && mod.tgAutoDealState().startHour === 8 && mod.tgAutoDealState().endHour === 24);
      check('חלק ט: setter — טווחים תקינים ופסולים', !!mod.tgAutoDealSetHours(21, 24) && mod.tgAutoDealState().startHour === 21 && mod.tgAutoDealState().endHour === 24 && mod.tgAutoDealSetHours(21, 21) === null && mod.tgAutoDealSetHours(-1, 10) === null && mod.tgAutoDealSetHours(9, 25) === null && mod.tgAutoDealSetHours('x', 'y') === null);
    } finally { await close(mod); }
  }
  {
    // הטיק מכבד את השעות המוגדרות; הכפתור הידני מפרסם בכל שעה
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-i4-'));
    const mod = freshServer(dir, { token: true, groupId: '-100222333', ownerId: '555', aeKeys: true });
    const calls = [];
    mod.__setTgTransport(fakeTg(calls));
    let clockTs = Date.UTC(2026, 0, 15, 19, 30, 0); // 21:30 שעון ישראל
    mod.__setAutoDealNow(() => clockTs);
    const PRODUCTS = [
      { product_id: 100500311, product_title: 'מוצר שעות', product_detail_url: 'https://www.aliexpress.com/item/100500311.html', target_sale_price: '6.66', target_sale_price_currency: 'USD' }
    ];
    mod.__setAeTransport(async (url, bodyStr) => {
      const params = Object.fromEntries(new URLSearchParams(bodyStr));
      if (params.method === 'aliexpress.affiliate.product.query') {
        return JSON.stringify({ aliexpress_affiliate_product_query_response: { resp_result: { resp_code: 200, resp_msg: 'success', result: { current_page_no: 1, current_record_count: PRODUCTS.length, total_record_count: PRODUCTS.length, products: { product: PRODUCTS } } } } });
      }
      if (params.method === 'aliexpress.affiliate.link.generate') {
        const src = String(params.urls || '');
        const id = (src.match(/(\d{6,})/) || [])[1] || 'x';
        return JSON.stringify({ aliexpress_affiliate_link_generate_response: { resp_result: { resp_code: 200, result: { promotion_links: { promotion_link: [{ promotion_link: 'https://s.click.aliexpress.com/e/_deal' + id, source_value: src }] } } } } });
      }
      return orderListResponse([]);
    });
    const base = await listen(mod);
    mod.tgAutoDealSetDealsTo('group'); // 1.11.4: החלק הזה בודק את התנהגות הקבוצה הוותיקה
    try {
      let r = await mod.tgAutoDealTick();
      check('חלק ט: 21:30 עם ברירת מחדל 9–21 — שעות שקטות', !!r && r.skipped === 'quiet_hours' && sendsTo(calls, '-100222333').length === 0, JSON.stringify(r));
      mod.tgAutoDealSetHours(9, 24);
      calls.length = 0;
      r = await mod.tgAutoDealTick();
      check('חלק ט: 21:30 עם סיום 24 — הטיק מפרסם', !!r && r.posted === 1 && sendsTo(calls, '-100222333').length === 1, JSON.stringify(r));
      mod.tgAutoDealSetHours(8, 24);
      mod.cashbackStore.data.autoDeals.posted = [];
      clockTs = Date.UTC(2026, 0, 16, 5, 0, 0); // 07:00 שעון ישראל, יום חדש
      r = await mod.tgAutoDealTick();
      check('חלק ט: 07:00 עם התחלה 8 — שעות שקטות', !!r && r.skipped === 'quiet_hours', JSON.stringify(r));
      calls.length = 0;
      const rm = await mod.tgPostOneAutoDeal({ manual: true });
      check('חלק ט: ידני ב־07:00 — מפרסם בכל זאת (עקיפת בעלים)', !!rm && rm.posted === 1 && sendsTo(calls, '-100222333').length === 1, JSON.stringify(rm));
    } finally { await close(mod); mod.__setAutoDealNow(null); }
  }

  // ---------- חלק י: כותרות מבצעים בעברית דרך Gemini (1.10.6) ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-j-'));
    const mod = freshServer(dir, { token: true, groupId: '-100222333', ownerId: '555', aeKeys: true, geminiKey: 'test-gemini-key' });
    const calls = [];
    mod.__setTgTransport(fakeTg(calls));
    const HE_MAP = {
      'Wireless Bluetooth Earbuds Pro': 'אוזניות בלוטות אלחוטיות פרו',
      'Fast Charger USB-C 65W': 'מטען מהיר USB-C 65W',
      'My English Deal Title': 'כותרת המבצע שלי'
    };
    let geminiCalls = 0;
    mod.__setGeminiTransport(async (bodyObj) => {
      geminiCalls++;
      const promptText = bodyObj.contents[0].parts[0].text;
      const srcTitle = promptText.slice(promptText.lastIndexOf('\n') + 1);
      const he = HE_MAP[srcTitle] || srcTitle;
      return { status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: he }] } }] }) };
    });
    const PRODUCTS = [
      { product_id: 100500111, product_title: 'Wireless Bluetooth Earbuds Pro', product_detail_url: 'https://www.aliexpress.com/item/100500111.html', target_sale_price: '15.99', target_sale_price_currency: 'USD', product_main_image_url: 'https://ae01.alicdn.com/earbuds.jpg' },
      { product_id: 100500222, product_title: 'Fast Charger USB-C 65W', product_detail_url: 'https://www.aliexpress.com/item/100500222.html', target_sale_price: '9.49', target_sale_price_currency: 'USD' }
    ];
    mod.__setAeTransport(async (url, bodyStr) => {
      const params = Object.fromEntries(new URLSearchParams(bodyStr));
      if (params.method === 'aliexpress.affiliate.product.query') {
        if (params.product_ids) {
          const one = [{ product_id: 100500999, product_title: 'Enriched English Title', product_detail_url: 'https://www.aliexpress.com/item/100500999.html', target_sale_price: '7.77', target_sale_price_currency: 'USD', product_main_image_url: 'https://ae01.alicdn.com/enriched.jpg' }];
          return JSON.stringify({ aliexpress_affiliate_product_query_response: { resp_result: { resp_code: 200, resp_msg: 'success', result: { current_page_no: 1, current_record_count: 1, total_record_count: 1, products: { product: one } } } } });
        }
        return JSON.stringify({ aliexpress_affiliate_product_query_response: { resp_result: { resp_code: 200, resp_msg: 'success', result: { current_page_no: 1, current_record_count: PRODUCTS.length, total_record_count: PRODUCTS.length, products: { product: PRODUCTS } } } } });
      }
      if (params.method === 'aliexpress.affiliate.link.generate') {
        const src = String(params.urls || '');
        const id = (src.match(/(\d{6,})/) || [])[1] || 'x';
        return JSON.stringify({ aliexpress_affiliate_link_generate_response: { resp_result: { resp_code: 200, result: { promotion_links: { promotion_link: [{ promotion_link: 'https://s.click.aliexpress.com/e/_deal' + id, source_value: src }] } } } } });
      }
      return orderListResponse([]);
    });
    const base = await listen(mod);
    mod.tgAutoDealSetDealsTo('group'); // 1.11.4: החלק הזה בודק את התנהגות הקבוצה הוותיקה
    try {
      // יחידה: גוף הבקשה ל־Gemini — הנחיית תרגום עם הכותרת
      const body = mod.tgTitleTranslationBody('Wireless Bluetooth Earbuds Pro');
      const promptText = body.contents[0].parts[0].text;
      check('חלק י: הנחיית התרגום — כותרת + עברית + רק הכותרת', promptText.includes('Wireless Bluetooth Earbuds Pro') && promptText.includes('Hebrew') && promptText.includes('ONLY the translated title'), promptText.slice(0, 120));
      // יחידה: כותרת שכבר בעברית — לא מתורגמת ולא קוראת ל־Gemini
      const heOut = await mod.tgTranslateTitleToHebrew('כותרת בעברית לגמרי', '555000111');
      check('חלק י: כותרת עברית נשארת כמו שהיא, בלי קריאת Gemini', heOut === 'כותרת בעברית לגמרי' && geminiCalls === 0, heOut + '/' + geminiCalls);
      // אוטומטי 1: מוצר עם תמונה — הכיתוב בעברית
      const r1 = await mod.tgPostOneAutoDeal({ manual: true });
      const ph1 = photosTo(calls, '-100222333');
      check('חלק י: מבצע אוטומטי — פורסם עם תמונה', !!r1 && r1.posted === 1 && ph1.length === 1, JSON.stringify(r1) + ' / ' + JSON.stringify(calls.map(c => c.method)));
      if (ph1.length) check('חלק י: הכיתוב בעברית, בלי האנגלית', ph1[0].payload.caption.includes('אוזניות בלוטות אלחוטיות פרו') && ph1[0].payload.caption.includes('$15.99') && !ph1[0].payload.caption.includes('Wireless Bluetooth'), ph1[0].payload.caption);
      check('חלק י: Gemini נקרא פעם אחת', geminiCalls === 1, 'calls=' + geminiCalls);
      // אוטומטי 2: מוצר בלי תמונה — טקסט בעברית
      calls.length = 0;
      const r2 = await mod.tgPostOneAutoDeal({ manual: true });
      const tx2 = sendsTo(calls, '-100222333');
      check('חלק י: מבצע אוטומטי שני — טקסט בעברית', !!r2 && r2.posted === 1 && tx2.length === 1 && tx2[0].payload.text.includes('מטען מהיר USB-C 65W') && !tx2[0].payload.text.includes('Fast Charger'), JSON.stringify(r2) + ' / ' + JSON.stringify(calls));
      check('חלק י: Gemini נקרא פעמיים', geminiCalls === 2, 'calls=' + geminiCalls);
      // מטמון: אותו מוצר מתפרסם שוב — בלי קריאת Gemini חדשה
      mod.cashbackStore.data.autoDeals.posted = [];
      calls.length = 0;
      const r3 = await mod.tgPostOneAutoDeal({ manual: true });
      const ph3 = photosTo(calls, '-100222333');
      check('חלק י: פרסום חוזר של אותו מוצר — מהמטמון, בלי קריאת Gemini', !!r3 && r3.posted === 1 && ph3.length === 1 && ph3[0].payload.caption.includes('אוזניות בלוטות אלחוטיות פרו') && geminiCalls === 2, JSON.stringify(r3) + ' / calls=' + geminiCalls);
      check('חלק י: המטמון נשמר ב־store לפי מזהה מוצר', !!(mod.cashbackStore.data.titleTranslations && mod.cashbackStore.data.titleTranslations['id:100500111'] && mod.cashbackStore.data.titleTranslations['id:100500111'].he === 'אוזניות בלוטות אלחוטיות פרו'), JSON.stringify(mod.cashbackStore.data.titleTranslations || {}));
      // ידני: שורת כותרת באנגלית שהבעלים כתב — מתורגמת בפרסום
      calls.length = 0;
      await webhook(base, { message: { message_id: 9, chat: { id: 555, type: 'private' }, from: { id: 555 }, text: 'https://www.aliexpress.com/item/100500999.html\nMy English Deal Title\n$3.33' } });
      await tick();
      const phM = photosTo(calls, '-100222333');
      check('חלק י: מבצע ידני — פורסם עם תמונה', phM.length === 1, JSON.stringify(calls.map(c => c.method)));
      if (phM.length) check('חלק י: ידני — הכיתוב בעברית עם המחיר של הבעלים', phM[0].payload.caption.includes('כותרת המבצע שלי') && phM[0].payload.caption.includes('$3.33') && !phM[0].payload.caption.includes('My English Deal Title'), phM[0].payload.caption);
      check('חלק י: ידני — Gemini נקרא גם בשבילו (3 סה"כ)', geminiCalls === 3, 'calls=' + geminiCalls);
    } finally { await close(mod); }
  }

  // ---------- חלק י (המשך): כשלי תרגום — הפרסום יוצא עם הכותרת האנגלית ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-j2-'));
    const mod = freshServer(dir, { token: true, groupId: '-100222333', ownerId: '555', aeKeys: true, geminiKey: 'test-gemini-key' });
    mod.__setTitleTranslateTimeoutMs(300);
    const calls = [];
    mod.__setTgTransport(fakeTg(calls));
    mod.__setAeTransport(async (url, bodyStr) => {
      const params = Object.fromEntries(new URLSearchParams(bodyStr));
      if (params.method === 'aliexpress.affiliate.link.generate') {
        const src = String(params.urls || '');
        const id = (src.match(/(\d{6,})/) || [])[1] || 'x';
        return JSON.stringify({ aliexpress_affiliate_link_generate_response: { resp_result: { resp_code: 200, result: { promotion_links: { promotion_link: [{ promotion_link: 'https://s.click.aliexpress.com/e/_deal' + id, source_value: src }] } } } } });
      }
      return orderListResponse([]);
    });
    let mode = 'http500';
    mod.__setGeminiTransport(async (bodyObj) => {
      const promptText = bodyObj.contents[0].parts[0].text;
      const srcTitle = promptText.slice(promptText.lastIndexOf('\n') + 1);
      if (mode === 'http500') return { status: 500, body: 'Internal Server Error' };
      if (mode === 'throw') throw new Error('network down');
      if (mode === 'empty') return { status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: '   ' }] } }] }) };
      if (mode === 'english') return { status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: srcTitle }] } }] }) };
      if (mode === 'toolong') return { status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'כותרת ארוכה מדי '.repeat(60) }] } }] }) };
      if (mode === 'hang') return new Promise(() => {});
      return { status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'אוזניות בלוטות אלחוטיות פרו' }] } }] }) };
    });
    const base = await listen(mod);
    try {
      const deal = { url: 'https://www.aliexpress.com/item/100500111.html', title: 'Wireless Bluetooth Earbuds Pro', price: '$15.99', productId: '100500111' };
      const modes = [['http500', 'שגיאת HTTP'], ['throw', 'חריגת רשת'], ['empty', 'תשובה ריקה'], ['english', 'תוצאה בלי עברית'], ['toolong', 'תוצאה ארוכה מדי']];
      for (const [m, label] of modes) {
        mode = m;
        calls.length = 0;
        await mod.tgPostDeal(Object.assign({}, deal));
        const tx = sendsTo(calls, '-100222333');
        check('חלק י: כשל תרגום (' + label + ') — הפרסום יוצא עם הכותרת האנגלית', tx.length === 1 && tx[0].payload.text.includes('Wireless Bluetooth Earbuds Pro'), JSON.stringify(calls.map(c => c.method)));
      }
      // timeout: התחבורה לא עונה בכלל — הפרסום עדיין יוצא, ובזמן סביר
      mode = 'hang';
      calls.length = 0;
      const t0 = Date.now();
      await mod.tgPostDeal(Object.assign({}, deal));
      const elapsed = Date.now() - t0;
      const txH = sendsTo(calls, '-100222333');
      check('חלק י: timeout בתרגום — הפרסום יוצא עם האנגלית ולא נתקע', txH.length === 1 && txH[0].payload.text.includes('Wireless Bluetooth Earbuds Pro') && elapsed < 5000, 'elapsed=' + elapsed);
      // הכשלים לא נשמרו במטמון — ניסיון תקין אחריהם מתרגם כרגיל
      mode = 'ok';
      calls.length = 0;
      await mod.tgPostDeal(Object.assign({}, deal));
      const txOk = sendsTo(calls, '-100222333');
      check('חלק י: אחרי כשלים — תרגום תקין עובד (הכשלים לא נלכדו במטמון)', txOk.length === 1 && txOk[0].payload.text.includes('אוזניות בלוטות אלחוטיות פרו'), txOk.length ? txOk[0].payload.text : JSON.stringify(calls));
    } finally { await close(mod); }
  }

  // ---------- חלק י (המשך): בלי מפתח Gemini בשרת — שום תרגום, שום קריסה ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-j3-'));
    const mod = freshServer(dir, { token: true, groupId: '-100222333', ownerId: '555', aeKeys: true });
    const calls = [];
    mod.__setTgTransport(fakeTg(calls));
    mod.__setAeTransport(async (url, bodyStr) => {
      const params = Object.fromEntries(new URLSearchParams(bodyStr));
      if (params.method === 'aliexpress.affiliate.link.generate') {
        const src = String(params.urls || '');
        const id = (src.match(/(\d{6,})/) || [])[1] || 'x';
        return JSON.stringify({ aliexpress_affiliate_link_generate_response: { resp_result: { resp_code: 200, result: { promotion_links: { promotion_link: [{ promotion_link: 'https://s.click.aliexpress.com/e/_deal' + id, source_value: src }] } } } } });
      }
      return orderListResponse([]);
    });
    let geminiCalls = 0;
    mod.__setGeminiTransport(async () => { geminiCalls++; return { status: 200, body: '{}' }; });
    const base = await listen(mod);
    try {
      const out = await mod.tgTranslateTitleToHebrew('Some English Title', '999111');
      check('חלק י: בלי מפתח Gemini — הכותרת חוזרת כמו שהיא', out === 'Some English Title' && geminiCalls === 0, out + '/' + geminiCalls);
      await mod.tgPostDeal({ url: 'https://www.aliexpress.com/item/100500111.html', title: 'Wireless Bluetooth Earbuds Pro', price: '$15.99', productId: '100500111' });
      const tx = sendsTo(calls, '-100222333');
      check('חלק י: בלי מפתח — הפרסום באנגלית ובלי קריאת Gemini', tx.length === 1 && tx[0].payload.text.includes('Wireless Bluetooth Earbuds Pro') && geminiCalls === 0, JSON.stringify(calls.map(c => c.method)));
    } finally { await close(mod); }
  }

  // ---------- חלק יא: חיבור חשבון קאשבק לבוט (1.10.7) ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-k-'));
    const mod = freshServer(dir, { token: true, groupId: '-100111222', ownerId: '555', aeKeys: true });
    const calls = [];
    mod.__setTgTransport(fakeTg(calls));
    mod.__setAeTransport(async (url, bodyStr) => {
      const params = Object.fromEntries(new URLSearchParams(bodyStr));
      if (params.method === 'aliexpress.affiliate.link.generate') {
        return JSON.stringify({ aliexpress_affiliate_link_generate_response: { resp_result: { resp_code: 200, result: { promotion_links: { promotion_link: [{ promotion_link: 'https://s.click.aliexpress.com/e/_apiLink', source_value: params.urls }] } } } } });
      }
      if (params.method === 'aliexpress.affiliate.product.query') {
        return JSON.stringify({ aliexpress_affiliate_product_query_response: { resp_result: { resp_code: 200, resp_msg: 'success', result: { current_page_no: 1, current_record_count: 1, total_record_count: 1, products: { product: [{ product_id: 100500111, product_title: 'אוזניות בלוטות אלחוטיות', product_detail_url: 'https://www.aliexpress.com/item/100500111.html', target_sale_price: '15.99', target_sale_price_currency: 'USD', product_main_image_url: 'https://ae01.alicdn.com/kf/test.jpg' }] } } } } });
      }
      return orderListResponse([]);
    });
    const base = await listen(mod);
    mod.tgAutoDealSetDealsTo('group'); // 1.11.4: החלק הזה בודק את התנהגות הקבוצה הוותיקה
    try {
      let r = await post(base, '/cashback/register', { name: 'משתמש ראשון', phone: '0501111111' });
      const code1 = r.json.user.code;
      r = await post(base, '/cashback/register', { name: 'משתמש שני', phone: '0502222222' });
      const code2 = r.json.user.code;
      check('חלק יא: נרשמו CB-1001 ו־CB-1002', code1 === 'CB-1001' && code2 === 'CB-1002', code1 + '/' + code2);
      const msg = (uid, text, id) => ({ update_id: id, message: { message_id: id, date: id, chat: { id: uid, type: 'private' }, from: { id: uid }, text } });

      // /start ממשתמש רגיל — הסבר על החיבור, לא טקסט הבעלים
      calls.length = 0;
      await webhook(base, msg(888, '/start', 1));
      const st = sendsTo(calls, '888');
      check('חלק יא: /start של משתמש רגיל — הסבר חיבור', st.length === 1 && st[0].payload.text.includes('הקוד האישי שלך') && st[0].payload.text.includes('/shop') && !st[0].payload.text.includes('המזהה שלך'), JSON.stringify(calls));

      // קוד לא קיים → שגיאה ידידותית, לא נשמר כלום
      calls.length = 0;
      await webhook(base, msg(888, 'CB-9999', 2));
      const e1 = sendsTo(calls, '888');
      check('חלק יא: קוד לא קיים — הודעת שגיאה', e1.length === 1 && e1[0].payload.text.includes('לא מצאתי קוד כזה'), JSON.stringify(calls));
      check('חלק יא: קוד לא קיים — לא נשמר חיבור', mod.tgLinkedCode('888') === '' && Object.keys(mod.cashbackStore.data.telegramLinks || {}).length === 0, JSON.stringify(mod.cashbackStore.data.telegramLinks));

      // /link עם קוד תקין → אישור + שמירה
      calls.length = 0;
      await webhook(base, msg(888, '/link CB-1001', 3));
      const c1 = sendsTo(calls, '888');
      check('חלק יא: /link תקין — אישור חיבור', c1.length === 1 && c1[0].payload.text.includes('החשבון חובר ✓') && c1[0].payload.text.includes('/shop'), JSON.stringify(calls));
      check('חלק יא: החיבור נשמר ב־store', mod.tgLinkedCode('888') === 'CB-1001' && mod.cashbackStore.data.telegramLinks['888'] === 'CB-1001', JSON.stringify(mod.cashbackStore.data.telegramLinks));

      // קישור ממשתמש לא מחובר → "חבר קודם", בלי פרסום
      calls.length = 0;
      await webhook(base, msg(777, 'https://www.aliexpress.com/item/100500111.html', 4));
      const lf = sendsTo(calls, '777');
      check('חלק יא: לא מחובר + קישור — תשובת "חבר קודם"', lf.length === 1 && lf[0].payload.text.includes('כדי לקבל קאשבק') && lf[0].payload.text.includes('CB-1001'), JSON.stringify(calls));
      check('חלק יא: לא מחובר + קישור — שום פרסום בקבוצה', sendsTo(calls, '-100111222').length === 0 && photosTo(calls, '-100111222').length === 0, JSON.stringify(calls));

      // המרה אישית: משתמש מחובר שולח קישור → תמונה פרטית עם af=CB-1001, בלי קבוצה
      calls.length = 0;
      await webhook(base, msg(888, 'https://www.aliexpress.com/item/100500111.html', 5));
      await tick();
      const ph = photosTo(calls, '888');
      check('חלק יא: המרה אישית — נשלחה תמונה למשתמש בפרטי', ph.length === 1, JSON.stringify(calls.map(c => c.method + ':' + c.payload.chat_id)));
      if (ph.length) {
        const cap = ph[0].payload.caption || '';
        const btn = ph[0].payload.reply_markup && ph[0].payload.reply_markup.inline_keyboard[0][0];
        check('חלק יא: המרה אישית — הכיתוב עם כותרת ומחיר מההעשרה', cap.includes('אוזניות בלוטות אלחוטיות') && cap.includes('$15.99'), cap);
        check('חלק יא: המרה אישית — הכפתור עם af=CB-1001', !!btn && btn.url.includes('af=CB-1001'), JSON.stringify(ph[0].payload.reply_markup));
        check('חלק יא: המרה אישית — הקישור בכיתוב עם af=CB-1001', cap.includes('af=CB-1001'), cap);
      }
      check('חלק יא: המרה אישית — שום דבר לא פורסם בקבוצה', sendsTo(calls, '-100111222').length === 0 && photosTo(calls, '-100111222').length === 0, JSON.stringify(calls));
      check('חלק יא: פרטיות — שום נתון חשבון בתשובות למשתמש', !JSON.stringify(calls).includes('0501111111') && !JSON.stringify(calls).includes('משתמש ראשון'), JSON.stringify(calls).slice(0, 300));

      // /shop — קישור קנייה אישי עם af שלו
      calls.length = 0;
      await webhook(base, msg(888, '/shop', 6));
      const sh = sendsTo(calls, '888');
      check('חלק יא: /shop — קישור אישי עם af=CB-1001', sh.length === 1 && sh[0].payload.text.includes('af=CB-1001') && sh[0].payload.text.includes('פתח את AliExpress דרך הקישור הזה לפני קנייה'), JSON.stringify(calls));
      const shBtn = sh.length && sh[0].payload.reply_markup && sh[0].payload.reply_markup.inline_keyboard[0][0];
      check('חלק יא: /shop — כפתור עם הקישור האישי', !!shBtn && shBtn.url.includes('af=CB-1001'), JSON.stringify(sh.length ? sh[0].payload.reply_markup : null));

      // חיבור מחדש בקוד אחר — מחליף
      calls.length = 0;
      await webhook(base, msg(888, 'CB-1002', 7));
      check('חלק יא: חיבור מחדש מחליף את הקוד', mod.tgLinkedCode('888') === 'CB-1002' && sendsTo(calls, '888').some(c => c.payload.text.includes('החשבון חובר ✓')), JSON.stringify(mod.cashbackStore.data.telegramLinks));

      // /unlink — ביטול + אישור; אחריו קישור חוזר ל"חבר קודם"
      calls.length = 0;
      await webhook(base, msg(888, '/unlink', 8));
      const un = sendsTo(calls, '888');
      check('חלק יא: /unlink — אישור ביטול', un.length === 1 && un[0].payload.text.includes('החיבור בוטל ✓') && mod.tgLinkedCode('888') === '', JSON.stringify(calls));
      calls.length = 0;
      await webhook(base, msg(888, 'https://www.aliexpress.com/item/100500111.html', 9));
      check('חלק יא: אחרי /unlink — קישור מחזיר "חבר קודם"', sendsTo(calls, '888').some(c => c.payload.text.includes('כדי לקבל קאשבק')) && photosTo(calls, '888').length === 0, JSON.stringify(calls));

      // הבעלים לא נפגע: קוד מהבעלים מחבר גם אותו, וקישור מהבעלים עדיין מפרסם בקבוצה
      calls.length = 0;
      await webhook(base, msg(555, 'CB-1001', 10));
      check('חלק יא: קוד מהבעלים — מחבר גם אותו', mod.tgLinkedCode('555') === 'CB-1001', JSON.stringify(mod.cashbackStore.data.telegramLinks));
      calls.length = 0;
      await webhook(base, msg(555, 'כותרת הבעלים\n$7.77\nhttps://www.aliexpress.com/item/100500111.html', 11));
      await tick();
      const g = sendsTo(calls, '-100111222');
      const gp = photosTo(calls, '-100111222');
      check('חלק יא: קישור מהבעלים — עדיין מפרסם בקבוצה (לא המרה אישית)', (g.length + gp.length) >= 1 && sendsTo(calls, '555').some(c => c.payload.text.includes('פורסם ✓')), JSON.stringify(calls.map(c => c.method + ':' + c.payload.chat_id)));
      check('חלק יא: פרסום הבעלים בלי af אישי של משתמש', !JSON.stringify(calls.filter(c => String(c.payload.chat_id) === '-100111222')).includes('af=CB-'), JSON.stringify(calls).slice(0, 300));
    } finally { await close(mod); }
  }

  // ---------- חלק יב: הזמנות אישיות לקבוצה ומעקב הצטרפויות (1.11.0) ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-l-'));
    const mod = freshServer(dir, { token: true, groupId: '-100111222', ownerId: '555' });
    const calls = [];
    mod.__setTgTransport(async (method, payload) => {
      calls.push({ method, payload });
      if (method === 'createChatInviteLink') {
        return { invite_link: 'https://t.me/+Invite' + String(payload.name || '').replace(/[^A-Za-z0-9]/g, ''), name: payload.name, creator: { id: 424242, is_bot: true }, is_primary: false, creates_join_request: false };
      }
      return { message_id: 42 };
    });
    const base = await listen(mod);
    try {
      let r = await post(base, '/cashback/register', { name: 'מזמין ראשון', phone: '0503333333' });
      const code1 = r.json.user.code;
      r = await post(base, '/cashback/register', { name: 'מזמין שני', phone: '0504444444' });
      const code2 = r.json.user.code;
      check('חלק יב: נרשמו שני משתמשים', code1 === 'CB-1001' && code2 === 'CB-1002', code1 + '/' + code2);
      const msg = (uid, text, id) => ({ update_id: id, message: { message_id: id, date: id, chat: { id: uid, type: 'private' }, from: { id: uid }, text } });
      const INV1 = { invite_link: 'https://t.me/+InviteCB1001', name: 'CB-1001' };
      const cmJoin = (uid, firstName, invite, id, oldStatus, newStatus) => ({
        update_id: id,
        chat_member: {
          chat: { id: -100111222, type: 'supergroup', title: 'קבוצת מבצעים' },
          from: { id: uid, first_name: firstName },
          date: 1700000000 + id,
          old_chat_member: { user: { id: uid, first_name: firstName }, status: oldStatus || 'left' },
          new_chat_member: { user: { id: uid, first_name: firstName }, status: newStatus || 'member' },
          ...(invite ? { invite_link: invite } : {})
        }
      });

      // חיבור חשבון של 888 ל־CB-1001
      await webhook(base, msg(888, 'CB-1001', 1));
      check('חלק יב: החיבור נשמר', mod.tgLinkedCode('888') === 'CB-1001', JSON.stringify(mod.cashbackStore.data.telegramLinks));

      // /invite ממשתמש לא מחובר — "חבר קודם", בלי יצירת קישור
      calls.length = 0;
      await webhook(base, msg(777, '/invite', 2));
      check('חלק יב: /invite לא מחובר — "חבר קודם"', sendsTo(calls, '777').some(c => c.payload.text.includes('כדי לקבל קאשבק')), JSON.stringify(calls));
      check('חלק יב: /invite לא מחובר — לא נוצר קישור', calls.filter(c => c.method === 'createChatInviteLink').length === 0, JSON.stringify(calls));

      // /invite ממחובר — נוצר קישור אישי עם name=הקוד, נשמר, ומוחזר עם מונה 0
      calls.length = 0;
      await webhook(base, msg(888, '/invite', 3));
      const inv = sendsTo(calls, '888');
      const createCalls = calls.filter(c => c.method === 'createChatInviteLink');
      check('חלק יב: /invite — createChatInviteLink לקבוצה עם name=CB-1001', createCalls.length === 1 && String(createCalls[0].payload.chat_id) === '-100111222' && createCalls[0].payload.name === 'CB-1001', JSON.stringify(calls));
      check('חלק יב: /invite — התשובה עם הקישור ומונה 0', inv.length === 1 && inv[0].payload.text.includes('https://t.me/+InviteCB1001') && inv[0].payload.text.includes('הצטרפו דרכך: 0'), JSON.stringify(calls));
      check('חלק יב: הקישור נשמר ב־store', !!(mod.cashbackStore.data.groupJoins && mod.cashbackStore.data.groupJoins.links['CB-1001'] && mod.cashbackStore.data.groupJoins.links['CB-1001'].link === 'https://t.me/+InviteCB1001'), JSON.stringify(mod.cashbackStore.data.groupJoins));

      // /invite שוב — אותו קישור מהשמורים, בלי קריאת API נוספת
      calls.length = 0;
      await webhook(base, msg(888, '/invite', 4));
      check('חלק יב: /invite חוזר — שימוש חוזר בקישור השמור', calls.filter(c => c.method === 'createChatInviteLink').length === 0 && sendsTo(calls, '888').some(c => c.payload.text.includes('https://t.me/+InviteCB1001')), JSON.stringify(calls));

      // /myjoins לפני הצטרפויות
      calls.length = 0;
      await webhook(base, msg(888, '/myjoins', 5));
      check('חלק יב: /myjoins — עוד לא הצטרף אף אחד', sendsTo(calls, '888').some(c => c.payload.text.includes('עוד לא הצטרף אף אחד')), JSON.stringify(calls));

      // הצטרפות דרך הקישור האישי — נזקפת למזמין
      await webhook(base, cmJoin(999, 'מצטרף ראשון', INV1, 6));
      check('חלק יב: הצטרפות דרך הקישור — נרשמה ל־CB-1001', mod.tgGroupJoinCount('CB-1001') === 1 && mod.cashbackStore.data.groupJoins.joins[0].userId === '999' && mod.cashbackStore.data.groupJoins.joins[0].firstName === 'מצטרף ראשון', JSON.stringify(mod.cashbackStore.data.groupJoins));

      // אותו מצטרף יוצא וחוזר דרך אותו קישור — לא נספר שוב
      await webhook(base, cmJoin(999, 'מצטרף ראשון', INV1, 7, 'member', 'left'));
      await webhook(base, cmJoin(999, 'מצטרף ראשון', INV1, 8));
      check('חלק יב: יציאה וחזרה — לא נספר פעמיים', mod.tgGroupJoinCount('CB-1001') === 1, JSON.stringify(mod.cashbackStore.data.groupJoins.joins));

      // הצטרפות בלי קישור הזמנה, ועם קישור של משתמש בלי קישור שמור — לא נספרות
      await webhook(base, cmJoin(1000, 'בלי קישור', null, 9));
      await webhook(base, cmJoin(1001, 'קישור זר', { invite_link: 'https://t.me/+InviteCB1002', name: 'CB-1002' }, 10));
      check('חלק יב: בלי קישור / קישור לא שמור — לא נספר', mod.tgGroupJoinCount('CB-1001') === 1 && mod.tgGroupJoinCount('CB-1002') === 0, JSON.stringify(mod.cashbackStore.data.groupJoins.joins));

      // התאמה לפי כתובת הקישור בלבד (בלי שם) — נספרת
      await webhook(base, cmJoin(1002, 'לפי כתובת', { invite_link: 'https://t.me/+InviteCB1001' }, 11));
      check('חלק יב: התאמה לפי כתובת הקישור — נספר', mod.tgGroupJoinCount('CB-1001') === 2, JSON.stringify(mod.cashbackStore.data.groupJoins.joins));

      // קידום למנהל (לא הצטרפות) דרך הקישור — לא נספר
      await webhook(base, cmJoin(1003, 'מקודם', INV1, 12, 'member', 'administrator'));
      check('חלק יב: קידום למנהל — לא נספר', mod.tgGroupJoinCount('CB-1001') === 2, JSON.stringify(mod.cashbackStore.data.groupJoins.joins));

      // /myjoins אחרי ההצטרפויות
      calls.length = 0;
      await webhook(base, msg(888, '/myjoins', 13));
      check('חלק יב: /myjoins — מציג 2', sendsTo(calls, '888').some(c => c.payload.text.includes('הצטרפו לקבוצה דרך הקישור האישי שלך: 2')), JSON.stringify(calls));

      // בדיקות יחידה לפונקציות הטהורות
      const links = mod.cashbackStore.data.groupJoins.links;
      check('חלק יב: tgJoinAttribution — בוט לא נספר', mod.tgJoinAttribution({ chat: { type: 'supergroup' }, old_chat_member: { status: 'left' }, new_chat_member: { status: 'member', user: { id: 5, is_bot: true } }, invite_link: INV1 }, links) === null);
      check('חלק יב: tgMatchInviteCode — שם מתחזה עם כתובת אחרת לא מזכה', mod.tgMatchInviteCode({ invite_link: 'https://t.me/+OtherLink', name: 'CB-1001' }, links) === '');
      check('חלק יב: TG_ALLOWED_UPDATES כולל chat_member', Array.isArray(mod.TG_ALLOWED_UPDATES) && mod.TG_ALLOWED_UPDATES.includes('chat_member') && mod.TG_ALLOWED_UPDATES.includes('message'), JSON.stringify(mod.TG_ALLOWED_UPDATES));

      // telegram-status — סיכום הצטרפויות לניהול בלבד
      r = await get(base, '/cashback/telegram-status', ADMIN);
      check('חלק יב: telegram-status — groupJoins עם סך ופירוט', !!r.json.groupJoins && r.json.groupJoins.totalGroupJoins === 2 && r.json.groupJoins.groupJoinsByInviter['CB-1001'] === 2, JSON.stringify(r.json.groupJoins));
      r = await get(base, '/cashback/telegram-status');
      check('חלק יב: telegram-status בלי קוד ניהול — 403', r.status === 403, String(r.status));
    } finally { await close(mod); }
  }

  // ---------- חלק יג: עצירת שבת אוטומטית למבצעים האוטומטיים (1.11.1) ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-m-'));
    const mod = freshServer(dir, { token: true, groupId: '-100222333', ownerId: '555', aeKeys: true });
    const calls = [];
    mod.__setTgTransport(fakeTg(calls));
    const PRODUCTS = [
      { product_id: 100500111, product_title: 'אוזניות בלוטות אלחוטיות', product_detail_url: 'https://www.aliexpress.com/item/100500111.html', target_sale_price: '15.99', target_sale_price_currency: 'USD' },
      { product_id: 100500222, product_title: 'מטען מהיר USB-C 65W', product_detail_url: 'https://www.aliexpress.com/item/100500222.html', target_sale_price: '9.49', target_sale_price_currency: 'USD' },
      { product_id: 100500333, product_title: 'שעון חכם ספורט', product_detail_url: 'https://www.aliexpress.com/item/100500333.html', target_sale_price: '21.30', target_sale_price_currency: 'USD' }
    ];
    mod.__setAeTransport(async (url, bodyStr) => {
      const params = Object.fromEntries(new URLSearchParams(bodyStr));
      if (params.method === 'aliexpress.affiliate.product.query') {
        return JSON.stringify({ aliexpress_affiliate_product_query_response: { resp_result: { resp_code: 200, resp_msg: 'success', result: { current_page_no: 1, current_record_count: PRODUCTS.length, total_record_count: PRODUCTS.length, products: { product: PRODUCTS } } } } });
      }
      if (params.method === 'aliexpress.affiliate.link.generate') {
        const src = String(params.urls || '');
        const id = (src.match(/(\d{6,})/) || [])[1] || 'x';
        return JSON.stringify({ aliexpress_affiliate_link_generate_response: { resp_result: { resp_code: 200, result: { promotion_links: { promotion_link: [{ promotion_link: 'https://s.click.aliexpress.com/e/_deal' + id, source_value: src }] } } } } });
      }
      return orderListResponse([]);
    });
    // שעון מוזרק: שישי 1.1.2027, 12:00 שעון ישראל
    let clockTs = Date.UTC(2027, 0, 1, 10, 0, 0);
    mod.__setAutoDealNow(() => clockTs);
    const base = await listen(mod);
    mod.tgAutoDealSetDealsTo('group'); // 1.11.4: החלק הזה בודק את התנהגות הקבוצה הוותיקה
    try {
      // ברירת מחדל: עצירת השבת פעילה
      check('חלק יג: ברירת מחדל — shabbatPause=true', mod.tgAutoDealState().shabbatPause === true);

      // חישוב השקיעה מול ערכים ידועים מלוחות (בני ברק): 1.1.2027 → 16:47
      // (הלוחות אומרים 16:46), 21.6.2026 → 19:49, 21.12.2026 → 16:40
      check('חלק יג: שקיעה 1.1.2027 ≈ 16:47 (±3 דק׳)', Math.abs(mod.tgSunsetUtcMs(2027, 1, 1) - Date.UTC(2027, 0, 1, 14, 47)) <= 3 * 60000, new Date(mod.tgSunsetUtcMs(2027, 1, 1)).toISOString());
      check('חלק יג: שקיעה 21.6.2026 ≈ 19:49 שעון קיץ (±3 דק׳)', Math.abs(mod.tgSunsetUtcMs(2026, 6, 21) - Date.UTC(2026, 5, 21, 16, 49)) <= 3 * 60000, new Date(mod.tgSunsetUtcMs(2026, 6, 21)).toISOString());
      check('חלק יג: שקיעה 21.12.2026 ≈ 16:40 (±3 דק׳)', Math.abs(mod.tgSunsetUtcMs(2026, 12, 21) - Date.UTC(2026, 11, 21, 14, 40)) <= 3 * 60000, new Date(mod.tgSunsetUtcMs(2026, 12, 21)).toISOString());

      // מבנה החלון לשבת של 1–2.1.2027: מתחיל שקיעת־שישי − 150 דקות
      // (שעתיים לפני הדלקת נרות), נגמר שקיעת־שבת + 45 דקות
      const w = mod.tgShabbatWindow(Date.UTC(2027, 0, 1, 10, 0, 0));
      check('חלק יג: תחילת החלון = שקיעת שישי − 150 דקות', w.start === w.fridaySunset - mod.TG_SHABBAT_START_BEFORE_SUNSET_MIN * 60000 && mod.TG_SHABBAT_START_BEFORE_SUNSET_MIN === 150, JSON.stringify(w));
      check('חלק יג: סוף החלון = שקיעת שבת + 45 דקות', w.end === w.saturdaySunset + mod.TG_SHABBAT_END_AFTER_SUNSET_MIN * 60000 && mod.TG_SHABBAT_END_AFTER_SUNSET_MIN === 45, JSON.stringify(w));
      check('חלק יג: תחילת ההפסקה בשישי ≈ 14:17 (±3 דק׳)', Math.abs(w.start - Date.UTC(2027, 0, 1, 12, 17)) <= 3 * 60000, new Date(w.start).toISOString());
      check('חלק יג: סוף ההפסקה בשבת ≈ 17:32 (±3 דק׳)', Math.abs(w.end - Date.UTC(2027, 0, 2, 15, 32)) <= 3 * 60000, new Date(w.end).toISOString());
      const wSat = mod.tgShabbatWindow(Date.UTC(2027, 0, 2, 10, 0, 0));
      check('חלק יג: אותו חלון מחושב גם מצד שבת', wSat.start === w.start && wSat.end === w.end, JSON.stringify(wSat));

      // גבולות isShabbatPause (יחידה, בלי שעון המערכת)
      check('חלק יג: דקה לפני התחילה — לא בהפסקה', mod.isShabbatPause(w.start - 60000) === false);
      check('חלק יג: בדיוק בתחילה — בהפסקה', mod.isShabbatPause(w.start) === true);
      check('חלק יג: דקה לפני הסוף — בהפסקה', mod.isShabbatPause(w.end - 60000) === true);
      check('חלק יג: בדיוק בסוף — לא בהפסקה', mod.isShabbatPause(w.end) === false);
      check('חלק יג: זמן הדלקת נרות (שישי 16:26) — בתוך ההפסקה', mod.isShabbatPause(Date.UTC(2027, 0, 1, 14, 26)) === true);
      check('חלק יג: רביעי בצהריים — לא בהפסקה', mod.isShabbatPause(Date.UTC(2026, 11, 30, 10, 0)) === false);

      // התנהגות הטיק סביב החלון (שעון מוזרק)
      clockTs = Date.UTC(2027, 0, 1, 12, 10, 0); // שישי 14:10 — רגע לפני תחילת ההפסקה
      calls.length = 0;
      let r = await mod.tgAutoDealTick();
      check('חלק יג: שישי 14:10 (לפני ההפסקה) — הטיק מפרסם', !!r && r.posted === 1 && sendsTo(calls, '-100222333').length === 1, JSON.stringify(r));
      clockTs = Date.UTC(2027, 0, 1, 12, 20, 0); // שישי 14:20 — בתוך ההפסקה
      calls.length = 0;
      r = await mod.tgAutoDealTick();
      check('חלק יג: שישי 14:20 (בתוך ההפסקה) — הטיק מדולג shabbat', !!r && r.skipped === 'shabbat' && sendsTo(calls, '-100222333').length === 0, JSON.stringify(r));
      clockTs = Date.UTC(2027, 0, 2, 10, 0, 0); // שבת 12:00
      r = await mod.tgAutoDealTick();
      check('חלק יג: שבת בצהריים — הטיק מדולג shabbat', !!r && r.skipped === 'shabbat', JSON.stringify(r));
      // פרסום ידני בשבת — לא נחסם
      calls.length = 0;
      const rm = await mod.tgPostOneAutoDeal({ manual: true });
      check('חלק יג: ידני בשבת — מפרסם בכל זאת', !!rm && rm.posted === 1 && sendsTo(calls, '-100222333').length === 1, JSON.stringify(rm));
      clockTs = Date.UTC(2027, 0, 2, 15, 30, 0); // שבת 17:30 — רגע לפני סוף ההפסקה
      r = await mod.tgAutoDealTick();
      check('חלק יג: שבת 17:30 (לפני הסוף) — עדיין מדולג', !!r && r.skipped === 'shabbat', JSON.stringify(r));
      clockTs = Date.UTC(2027, 0, 2, 15, 40, 0); // שבת 17:40 — אחרי סוף ההפסקה
      calls.length = 0;
      r = await mod.tgAutoDealTick();
      check('חלק יג: שבת 17:40 (אחרי הסוף) — הטיק מפרסם שוב', !!r && r.posted === 1 && sendsTo(calls, '-100222333').length === 1, JSON.stringify(r));

      // telegram-status: הדגל + חלון + active לפי אותו helper
      clockTs = Date.UTC(2027, 0, 2, 10, 0, 0); // שבת 12:00
      r = await get(base, '/cashback/telegram-status?admin=test-admin');
      check('חלק יג: telegram-status — shabbatPause=true ו־active=true בשבת', !!r.json.autoDeals && r.json.autoDeals.shabbatPause === true && !!r.json.autoDeals.shabbat && r.json.autoDeals.shabbat.active === true && r.json.autoDeals.shabbat.start === w.start && r.json.autoDeals.shabbat.end === w.end, JSON.stringify(r.json.autoDeals && r.json.autoDeals.shabbat));
      clockTs = Date.UTC(2026, 11, 30, 10, 0, 0); // רביעי 12:00
      r = await get(base, '/cashback/telegram-status?admin=test-admin');
      check('חלק יג: telegram-status — active=false באמצע השבוע', !!r.json.autoDeals && !!r.json.autoDeals.shabbat && r.json.autoDeals.shabbat.active === false, JSON.stringify(r.json.autoDeals && r.json.autoDeals.shabbat));

      // דף ההגדרות: כרטיס עם סטטוס עצירת שבת + טופס, והערת "עכשיו בהפסקה"
      clockTs = Date.UTC(2027, 0, 2, 10, 0, 0); // שבת 12:00
      const page = await getText(base, '/cashback/setup');
      check('חלק יג: דף setup — סטטוס עצירת שבת וטופס ההפעלה', page.text.includes('עצירת שבת:') && page.text.includes('פעילה') && page.text.includes('/cashback/setup/autodeal-shabbat'), page.text.slice(page.text.indexOf('מבצעים אוטומטיים'), page.text.indexOf('מבצעים אוטומטיים') + 800));
      check('חלק יג: דף setup — הערת "עכשיו בתוך עצירת השבת" בשבת', page.text.includes('עכשיו בתוך עצירת השבת'));

      // כיבוי מהטופס: המצב נשמר, isShabbatPause כבוי, והטיק מפרסם גם בשעות ההפסקה
      const offPage = await postForm(base, '/cashback/setup/autodeal-shabbat', { adminCode: 'test-admin', enabled: '0' });
      check('חלק יג: טופס כיבוי — דף אישור והמצב כבוי', offPage.status === 200 && offPage.text.includes('עצירת השבת כובתה') && mod.tgAutoDealState().shabbatPause === false, offPage.text.slice(0, 160));
      check('חלק יג: כבוי — isShabbatPause מחזיר false גם בשבת', mod.isShabbatPause(Date.UTC(2027, 0, 2, 10, 0, 0)) === false);
      mod.cashbackStore.data.autoDeals.posted = [];
      mod.cashbackStore.data.autoDeals.dayCount = 0;
      clockTs = Date.UTC(2027, 0, 8, 13, 0, 0); // שישי הבא, 15:00 — בתוך חלון ההפסקה אילו הייתה פעילה
      calls.length = 0;
      r = await mod.tgAutoDealTick();
      check('חלק יג: כבוי — טיק בשישי אחר הצהריים מפרסם', !!r && r.posted === 1 && sendsTo(calls, '-100222333').length === 1, JSON.stringify(r));
      const badPage = await postForm(base, '/cashback/setup/autodeal-shabbat', { adminCode: 'wrong', enabled: '1' });
      check('חלק יג: טופס עם קוד שגוי → 403 והמצב לא השתנה', badPage.status === 403 && mod.tgAutoDealState().shabbatPause === false);
      const onPage = await postForm(base, '/cashback/setup/autodeal-shabbat', { adminCode: 'test-admin', enabled: '1' });
      check('חלק יג: טופס הפעלה — המצב חזר לפעיל', onPage.status === 200 && onPage.text.includes('עצירת השבת הופעלה') && mod.tgAutoDealState().shabbatPause === true && mod.isShabbatPause(Date.UTC(2027, 0, 2, 10, 0, 0)) === true, onPage.text.slice(0, 160));
      check('חלק יג: setter ישיר — כיבוי והפעלה', mod.tgAutoDealSetShabbatPause(false).shabbatPause === false && mod.tgAutoDealSetShabbatPause(true).shabbatPause === true);
    } finally { await close(mod); mod.__setAutoDealNow(null); }
  }

  // ---------- חלק יד: תיקון /invite — מזהה קבוצה מספרי ואבחון שגיאות (1.11.2) ----------
  {
    // תרחיש הצלחה: TELEGRAM_GROUP_ID הוא שם משתמש (@...) — היצירה
    // חייבת לעבור דרך getChat ולהשתמש במזהה המספרי.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-n-'));
    const mod = freshServer(dir, { token: true, groupId: '@smScannerTest', ownerId: '555' });
    const calls = [];
    mod.__setTgTransport(async (method, payload) => {
      calls.push({ method, payload });
      if (method === 'getChat') return { id: -100555777, type: 'supergroup', title: 'קבוצת מבצעים' };
      if (method === 'getMe') return { id: 424242, is_bot: true, first_name: 'בוט מבצעים' };
      if (method === 'getChatMember') return { status: 'administrator', can_invite_users: true };
      if (method === 'createChatInviteLink') {
        return { invite_link: 'https://t.me/+Invite' + String(payload.name || '').replace(/[^A-Za-z0-9]/g, ''), name: payload.name, creator: { id: 424242, is_bot: true }, is_primary: false, creates_join_request: false };
      }
      return { message_id: 42 };
    });
    const base = await listen(mod);
    try {
      let r = await post(base, '/cashback/register', { name: 'מזמין מספרי', phone: '0505555555' });
      const code1 = r.json.user.code;
      check('חלק יד: נרשם משתמש', code1 === 'CB-1001', code1);
      const msg = (uid, text, id) => ({ update_id: id, message: { message_id: id, date: id, chat: { id: uid, type: 'private' }, from: { id: uid }, text } });
      await webhook(base, msg(888, 'CB-1001', 1));
      calls.length = 0;
      await webhook(base, msg(888, '/invite', 2));
      const getChatCalls = calls.filter(c => c.method === 'getChat');
      const createCalls = calls.filter(c => c.method === 'createChatInviteLink');
      check('חלק יד: getChat נקרא עם שם המשתמש', getChatCalls.length === 1 && getChatCalls[0].payload.chat_id === '@smScannerTest', JSON.stringify(calls.map(c => c.method)));
      check('חלק יד: createChatInviteLink עם המזהה המספרי', createCalls.length === 1 && String(createCalls[0].payload.chat_id) === '-100555777' && createCalls[0].payload.name === 'CB-1001', JSON.stringify(calls));
      check('חלק יד: /invite — התשובה עם הקישור', sendsTo(calls, '888').some(c => c.payload.text.includes('https://t.me/+InviteCB1001')), JSON.stringify(calls));
      const resolved = await mod.tgResolveGroupNumericId();
      check('חלק יד: המזהה המספרי מהמטמון — בלי getChat נוסף', resolved === '-100555777' && calls.filter(c => c.method === 'getChat').length === 1, resolved);
      r = await get(base, '/cashback/telegram-status', ADMIN);
      check('חלק יד: telegram-status — botCanInvite=true', !!r.json.groupJoins && r.json.groupJoins.botCanInvite === true, JSON.stringify(r.json.groupJoins));
      check('חלק יד: telegram-status — lastInviteError ריק אחרי הצלחה', !!r.json.groupJoins && r.json.groupJoins.lastInviteError === null, JSON.stringify(r.json.groupJoins));
    } finally { await close(mod); }
  }
  {
    // תרחיש הרשאה חסרה: createChatInviteLink נכשל ב־"not enough
    // rights" — המשתמש מקבל הסבר מדויק, והשגיאה נרשמת לסטטוס.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-o-'));
    const mod = freshServer(dir, { token: true, groupId: '@smScannerTest', ownerId: '555' });
    const calls = [];
    mod.__setTgTransport(async (method, payload) => {
      calls.push({ method, payload });
      if (method === 'getChat') return { id: -100555777, type: 'supergroup', title: 'קבוצת מבצעים' };
      if (method === 'getMe') return { id: 424242, is_bot: true, first_name: 'בוט מבצעים' };
      if (method === 'getChatMember') return { status: 'administrator', can_invite_users: false };
      if (method === 'createChatInviteLink') {
        const e = new Error('tg_api_error: Bad Request: not enough rights to create an invite link');
        e.code = 'tg_api_error';
        e.tgDescription = 'Bad Request: not enough rights to create an invite link';
        throw e;
      }
      return { message_id: 42 };
    });
    const base = await listen(mod);
    try {
      let r = await post(base, '/cashback/register', { name: 'מזמין הרשאות', phone: '0506666666' });
      const code1 = r.json.user.code;
      const msg = (uid, text, id) => ({ update_id: id, message: { message_id: id, date: id, chat: { id: uid, type: 'private' }, from: { id: uid }, text } });
      await webhook(base, msg(888, code1, 1));
      calls.length = 0;
      await webhook(base, msg(888, '/invite', 2));
      check('חלק יד: כשל הרשאה — תשובת ההסבר המדויקת', sendsTo(calls, '888').some(c => c.payload.text.includes('לבוט אין הרשאת הזמנת משתמשים בקבוצה')), JSON.stringify(calls));
      check('חלק יד: כשל הרשאה — createChatInviteLink נקרא עם המספרי', calls.filter(c => c.method === 'createChatInviteLink').every(c => String(c.payload.chat_id) === '-100555777'), JSON.stringify(calls));
      const rec = mod.cashbackStore.data.groupJoins && mod.cashbackStore.data.groupJoins.lastInviteError;
      check('חלק יד: lastInviteError נרשם ב־store עם תיאור וזמן', !!rec && String(rec.description).includes('not enough rights') && typeof rec.at === 'number' && rec.at > 0, JSON.stringify(rec));
      r = await get(base, '/cashback/telegram-status', ADMIN);
      check('חלק יד: telegram-status — lastInviteError חשוף', !!r.json.groupJoins && !!r.json.groupJoins.lastInviteError && String(r.json.groupJoins.lastInviteError.description).includes('not enough rights'), JSON.stringify(r.json.groupJoins));
      check('חלק יד: telegram-status — botCanInvite=false', !!r.json.groupJoins && r.json.groupJoins.botCanInvite === false, JSON.stringify(r.json.groupJoins));
      check('חלק יד: tgInviteErrorIsPermission — מזהה ולא מזהה', mod.tgInviteErrorIsPermission('Bad Request: not enough rights to create an invite link') === true && mod.tgInviteErrorIsPermission('Bad Request: chat not found') === false);
      const plainErr = new Error('tg_api_error: Forbidden: bot was blocked by the user');
      plainErr.code = 'tg_api_error';
      check('חלק יד: tgErrorDescription — פירוק מההודעה כשאין שדה', mod.tgErrorDescription(plainErr) === 'Forbidden: bot was blocked by the user', mod.tgErrorDescription(plainErr));
    } finally { await close(mod); }
  }

  // ---------- חלק טו: מנויי מבצעים בבוט + יעד מבצעים (1.11.4) ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-p-'));
    const mod = freshServer(dir, { token: true, groupId: '-100111222', ownerId: '555', aeKeys: true });
    const calls = [];
    mod.__setTgTransport(async (method, payload) => {
      // מנוי 777 חסם את הבוט — כל שליחה אליו נכשלת ב־Forbidden
      if (String(payload.chat_id) === '777' && (method === 'sendMessage' || method === 'sendPhoto')) {
        const e = new Error('tg_api_error: Forbidden: bot was blocked by the user');
        e.code = 'tg_api_error';
        e.tgDescription = 'Forbidden: bot was blocked by the user';
        throw e;
      }
      calls.push({ method, payload });
      return { message_id: 42 };
    });
    mod.__setSubscriberGapMs(0);
    const PRODUCTS = [111, 222, 333, 444, 555].map(n => ({
      product_id: 100500000 + n,
      product_title: 'מוצר בדיקה ' + n,
      product_detail_url: 'https://www.aliexpress.com/item/' + (100500000 + n) + '.html',
      target_sale_price: '10.00', target_sale_price_currency: 'USD'
    }));
    mod.__setAeTransport(async (url, bodyStr) => {
      const params = Object.fromEntries(new URLSearchParams(bodyStr));
      if (params.method === 'aliexpress.affiliate.product.query') {
        const list = params.product_ids
          ? [{ product_id: Number(params.product_ids), product_title: 'מוצר ידני מועשר', product_detail_url: 'https://www.aliexpress.com/item/' + params.product_ids + '.html', target_sale_price: '7.50', target_sale_price_currency: 'USD' }]
          : PRODUCTS;
        return JSON.stringify({ aliexpress_affiliate_product_query_response: { resp_result: { resp_code: 200, resp_msg: 'success', result: { current_page_no: 1, current_record_count: list.length, total_record_count: list.length, products: { product: list } } } } });
      }
      if (params.method === 'aliexpress.affiliate.link.generate') {
        const src = String(params.urls || '');
        const id = (src.match(/(\d{6,})/) || [])[1] || 'x';
        return JSON.stringify({ aliexpress_affiliate_link_generate_response: { resp_result: { resp_code: 200, result: { promotion_links: { promotion_link: [{ promotion_link: 'https://s.click.aliexpress.com/e/_deal' + id, source_value: src }] } } } } });
      }
      return orderListResponse([]);
    });
    // שעון מוזרק: רביעי 30.12.2026, 12:00 שעון ישראל — בתוך שעות הפעילות, לא שבת
    mod.__setAutoDealNow(() => Date.UTC(2026, 11, 30, 10, 0, 0));
    const base = await listen(mod);
    try {
      const msg = (uid, text, id) => ({ update_id: id, message: { message_id: id, date: id, chat: { id: uid, type: 'private' }, from: { id: uid }, text } });
      let r = await post(base, '/cashback/register', { name: 'מנוי מחובר', phone: '0507777777' });
      const code1 = r.json.user.code;
      check('חלק טו: נרשם משתמש לחיבור', code1 === 'CB-1001', code1);

      // ברירת מחדל: היעד הוא הקבוצה (התנהגות ותיקה, לפי הבהרת הבעלים —
      // הקניות צריכות לבוא ממבצעי הקבוצה), ואין מנויים עדיין
      check('חלק טו: ברירת מחדל dealsTo=group', mod.tgDealsTo() === 'group' && mod.tgAutoDealState().dealsTo === 'group');
      r = await get(base, '/cashback/telegram-status?admin=test-admin');
      check('חלק טו: telegram-status — dealsTo=group, subscribers=0', r.json.dealsTo === 'group' && r.json.subscribers === 0 && !!r.json.autoDeals && r.json.autoDeals.dealsTo === 'group' && r.json.autoDeals.subscribers === 0, JSON.stringify({ d: r.json.dealsTo, s: r.json.subscribers }));

      // ביעד מנויים אבל בלי מנויים — סיבוב אוטומטי מדולג עם
      // no_subscribers, שום שליחה (מכאן והלאה החלק עובד ביעד מנויים)
      mod.tgAutoDealSetDealsTo('subscribers');
      calls.length = 0;
      const rNone = await mod.tgPostOneAutoDeal({ manual: false });
      check('חלק טו: אין מנויים — skipped=no_subscribers ושום שליחה', !!rNone && rNone.skipped === 'no_subscribers' && calls.length === 0, JSON.stringify(rNone) + ' / ' + JSON.stringify(calls));

      // הודעה פרטית ראשונה רגילה (לא פקודה) — רושמת כמנוי
      await webhook(base, msg(888, 'שלום', 1));
      check('חלק טו: הודעה ראשונה — נרשם כמנוי', mod.tgIsSubscriber('888') === true && mod.tgSubscriberCount() === 1);
      const stateFile = path.join(dir, 'cashback', 'telegram.json');
      check('חלק טו: המנוי נשמר ב־telegram.json על הדיסק', fs.existsSync(stateFile) && JSON.parse(fs.readFileSync(stateFile, 'utf8')).subscribers['888'] != null);

      // /start — גם מנוי, והטקסט אומר שהמבצעים מגיעים לבוט וש־/stop עוצר
      calls.length = 0;
      await webhook(base, msg(999, '/start', 2));
      const st999 = sendsTo(calls, '999');
      check('חלק טו: /start — נרשם כמנוי שני', mod.tgIsSubscriber('999') === true && mod.tgSubscriberCount() === 2);
      check('חלק טו: /start — הטקסט מזכיר מבצעים לבוט ו־/stop', st999.length === 1 && st999[0].payload.text.includes('לבוט') && st999[0].payload.text.includes('אוטומטית') && st999[0].payload.text.includes('/stop'), st999.length ? st999[0].payload.text : JSON.stringify(calls));

      // חיבור חשבון של 888 ל־CB-1001 (להתאמה אישית של הקישורים)
      await webhook(base, msg(888, 'CB-1001', 3));
      check('חלק טו: 888 חובר ל־CB-1001', mod.tgLinkedCode('888') === 'CB-1001');

      // סיבוב אוטומטי ביעד מנויים (הוגדר במפורש למעלה): המבצע הולך למנויים בפרטי, לא לקבוצה
      calls.length = 0;
      const rTick = await mod.tgAutoDealTick();
      const d888 = sendsTo(calls, '888');
      const d999 = sendsTo(calls, '999');
      check('חלק טו: טיק — posted=1', !!rTick && rTick.posted === 1, JSON.stringify(rTick));
      check('חלק טו: טיק — שום דבר לא נשלח לקבוצה', sendsTo(calls, '-100111222').length === 0 && photosTo(calls, '-100111222').length === 0, JSON.stringify(calls.map(c => c.method + ':' + c.payload.chat_id)));
      check('חלק טו: טיק — שני המנויים קיבלו את המבצע בפרטי', d888.length === 1 && d999.length === 1, JSON.stringify(calls.map(c => c.method + ':' + c.payload.chat_id)));
      if (d888.length) {
        const btn = d888[0].payload.reply_markup && d888[0].payload.reply_markup.inline_keyboard[0][0];
        check('חלק טו: מנוי מחובר — הקישור האישי עם af=CB-1001', !!btn && btn.url.includes('af=CB-1001') && d888[0].payload.text.includes('af=CB-1001'), JSON.stringify(d888[0].payload));
      }
      if (d999.length) {
        const btn = d999[0].payload.reply_markup && d999[0].payload.reply_markup.inline_keyboard[0][0];
        check('חלק טו: מנוי לא מחובר — קישור הבעלים הרגיל, בלי af', !!btn && !btn.url.includes('af=') && !d999[0].payload.text.includes('af='), JSON.stringify(d999[0].payload));
      }
      r = await get(base, '/cashback/telegram-status?admin=test-admin');
      check('חלק טו: המכסה סופרת סיבובים לא נמענים (postedToday=1, subscribers=2)', !!r.json.autoDeals && r.json.autoDeals.postedToday === 1 && r.json.subscribers === 2, JSON.stringify(r.json.autoDeals));

      // /stop — 999 מפסיק לקבל; הסיבוב הבא מגיע רק ל־888
      calls.length = 0;
      await webhook(base, msg(999, '/stop', 4));
      check('חלק טו: /stop — אישור הפסקה והמנוי הוסר', sendsTo(calls, '999').some(c => c.payload.text.includes('הפסקת לקבל')) && mod.tgIsSubscriber('999') === false && mod.tgSubscriberCount() === 1, JSON.stringify(calls));
      calls.length = 0;
      const r2 = await mod.tgPostOneAutoDeal({ manual: true });
      check('חלק טו: סיבוב אחרי /stop — רק 888 קיבל', !!r2 && r2.posted === 1 && sendsTo(calls, '888').length === 1 && sendsTo(calls, '999').length === 0, JSON.stringify(r2) + ' / ' + JSON.stringify(calls.map(c => c.method + ':' + c.payload.chat_id)));

      // מנוי שחסם את הבוט — מוסר אוטומטית, והסיבוב לא נעצר
      await webhook(base, msg(777, '/start', 5));
      check('חלק טו: 777 נרשם כמנוי (למרות שתשובת ה־/start נכשלת)', mod.tgIsSubscriber('777') === true && mod.tgSubscriberCount() === 2);
      check('חלק טו: tgIsBlockedError — מזהה חסימה ולא מזהה שגיאה רגילה', mod.tgIsBlockedError(Object.assign(new Error('tg_api_error: Forbidden: bot was blocked by the user'), { tgDescription: 'Forbidden: bot was blocked by the user' })) === true && mod.tgIsBlockedError(new Error('tg_api_error: Bad Request: chat not found')) === true && mod.tgIsBlockedError(new Error('some network error')) === false);
      calls.length = 0;
      const r3 = await mod.tgPostOneAutoDeal({ manual: true });
      check('חלק טו: סיבוב עם מנוי חוסם — פורסם, החוסם הוסר, 888 קיבל', !!r3 && r3.posted === 1 && !!r3.publish && r3.publish.subscriberRemoved === 1 && r3.publish.subscriberSent === 1 && mod.tgIsSubscriber('777') === false && sendsTo(calls, '888').length === 1, JSON.stringify(r3) + ' / subs=' + JSON.stringify(mod.tgSubscriberIds()));

      // יעד 'group' — חזרה להתנהגות הוותיקה: רק הקבוצה מקבלת
      check('חלק טו: setter — ערך לא חוקי נדחה ולא משנה כלום', mod.tgAutoDealSetDealsTo('bogus') === null && mod.tgDealsTo() === 'subscribers');
      mod.tgAutoDealSetDealsTo('group');
      calls.length = 0;
      const r4 = await mod.tgPostOneAutoDeal({ manual: true });
      check('חלק טו: יעד group — רק הקבוצה קיבלה', !!r4 && r4.posted === 1 && sendsTo(calls, '-100111222').length === 1 && sendsTo(calls, '888').length === 0, JSON.stringify(r4) + ' / ' + JSON.stringify(calls.map(c => c.method + ':' + c.payload.chat_id)));

      // יעד 'both' — הקבוצה והמנויים
      mod.tgAutoDealSetDealsTo('both');
      calls.length = 0;
      const r5 = await mod.tgPostOneAutoDeal({ manual: true });
      check('חלק טו: יעד both — קבוצה ומנוי קיבלו', !!r5 && r5.posted === 1 && sendsTo(calls, '-100111222').length === 1 && sendsTo(calls, '888').length === 1, JSON.stringify(r5) + ' / ' + JSON.stringify(calls.map(c => c.method + ':' + c.payload.chat_id)));

      // דף ההגדרות: טופס היעד + שמירה מהטופס + שגיאות
      const page = await getText(base, '/cashback/setup');
      check('חלק טו: דף setup — טופס יעד המבצעים ומונה מנויים', page.text.includes('/cashback/setup/autodeal-destination') && page.text.includes('name="dealsTo"') && page.text.includes('מנויי הבוט: 1'), page.text.slice(page.text.indexOf('מבצעים אוטומטיים'), page.text.indexOf('מבצעים אוטומטיים') + 900));
      const destPage = await postForm(base, '/cashback/setup/autodeal-destination', { adminCode: 'test-admin', dealsTo: 'subscribers' });
      check('חלק טו: טופס יעד — נשמר subscribers', destPage.status === 200 && destPage.text.includes('יעד המבצעים נשמר') && mod.tgDealsTo() === 'subscribers', destPage.text.slice(0, 200));
      const badDest = await postForm(base, '/cashback/setup/autodeal-destination', { adminCode: 'test-admin', dealsTo: 'nowhere' });
      check('חלק טו: טופס יעד — ערך לא חוקי נדחה', badDest.status === 200 && badDest.text.includes('יעד לא תקין') && mod.tgDealsTo() === 'subscribers', badDest.text.slice(0, 160));
      const badAdminDest = await postForm(base, '/cashback/setup/autodeal-destination', { adminCode: 'wrong', dealsTo: 'group' });
      check('חלק טו: טופס יעד — קוד שגוי → 403 והיעד לא השתנה', badAdminDest.status === 403 && mod.tgDealsTo() === 'subscribers');

      // פרסום ידני של הבעלים מהבוט — הולך למנויים בפרטי, לא לקבוצה
      calls.length = 0;
      await webhook(base, msg(555, 'https://www.aliexpress.com/item/100500999.html', 6));
      await tick();
      const m888 = sendsTo(calls, '888');
      const mOwner = sendsTo(calls, '555');
      check('חלק טו: ידני מהבעלים — שום דבר לא פורסם בקבוצה', sendsTo(calls, '-100111222').length === 0 && photosTo(calls, '-100111222').length === 0, JSON.stringify(calls.map(c => c.method + ':' + c.payload.chat_id)));
      check('חלק טו: ידני מהבעלים — המנוי המחובר קיבל עם af=CB-1001', m888.length === 1 && m888[0].payload.text.includes('af=CB-1001'), JSON.stringify(calls));
      check('חלק טו: ידני מהבעלים — אישור שמזכיר את מנויי הבוט', mOwner.some(c => c.payload.text.includes('מנויי הבוט')), JSON.stringify(mOwner.map(c => c.payload.text)));

      // /start מחדש אחרי /stop — המנוי חוזר
      await webhook(base, msg(999, '/start', 7));
      check('חלק טו: /start אחרי /stop — המנוי חזר', mod.tgIsSubscriber('999') === true);

      // הטעינה מהדיסק: מודול טרי על אותו DATA_DIR רואה את המנויים
      const mod2 = freshServer(dir, { token: true, groupId: '-100111222', ownerId: '555' });
      check('חלק טו: מנויים שורדים טעינה מחדש מהדיסק', mod2.tgIsSubscriber('888') === true && mod2.tgIsSubscriber('999') === true && mod2.tgIsSubscriber('777') === false && mod2.tgSubscriberCount() === 3, JSON.stringify(mod2.tgSubscriberIds()));
    } finally { await close(mod); mod.__setAutoDealNow(null); }
  }

  // ---------- חלק טז: התראת הצטרפות לקבוצה לבעלים (1.11.4) ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-q-'));
    const mod = freshServer(dir, { token: true, groupId: '-100111222', ownerId: '555' });
    const calls = [];
    mod.__setTgTransport(async (method, payload) => {
      calls.push({ method, payload });
      if (method === 'createChatInviteLink') {
        return { invite_link: 'https://t.me/+Invite' + String(payload.name || '').replace(/[^A-Za-z0-9]/g, ''), name: payload.name, creator: { id: 424242, is_bot: true }, is_primary: false, creates_join_request: false };
      }
      return { message_id: 42 };
    });
    const base = await listen(mod);
    try {
      let r = await post(base, '/cashback/register', { name: 'מזמין להתראות', phone: '0508888888' });
      const code1 = r.json.user.code;
      check('חלק טז: נרשם משתמש', code1 === 'CB-1001', code1);
      const msg = (uid, text, id) => ({ update_id: id, message: { message_id: id, date: id, chat: { id: uid, type: 'private' }, from: { id: uid }, text } });
      const INV1 = { invite_link: 'https://t.me/+InviteCB1001', name: 'CB-1001' };
      const cmJoin = (uid, firstName, invite, id, oldStatus, newStatus, isBot) => ({
        update_id: id,
        chat_member: {
          chat: { id: -100111222, type: 'supergroup', title: 'קבוצת מבצעים' },
          from: { id: uid, first_name: firstName },
          date: 1700000000 + id,
          old_chat_member: { user: { id: uid, first_name: firstName, ...(isBot ? { is_bot: true } : {}) }, status: oldStatus || 'left' },
          new_chat_member: { user: { id: uid, first_name: firstName, ...(isBot ? { is_bot: true } : {}) }, status: newStatus || 'member' },
          ...(invite ? { invite_link: invite } : {})
        }
      });
      const joinNotes = () => sendsTo(calls, '555').filter(c => c.payload.text.includes('מצטרף חדש לקבוצת המבצעים'));

      // הכנת קישור אישי ל־CB-1001 (888 מחובר)
      await webhook(base, msg(888, 'CB-1001', 1));
      await webhook(base, msg(888, '/invite', 2));
      check('חלק טז: נוצר קישור אישי', !!(mod.cashbackStore.data.groupJoins && mod.cashbackStore.data.groupJoins.links['CB-1001']), JSON.stringify(mod.cashbackStore.data.groupJoins));

      // הצטרפות דרך הקישור האישי — התראה לבעלים עם השם והקוד
      calls.length = 0;
      await webhook(base, cmJoin(999, 'מצטרף ראשון', INV1, 3));
      await tick();
      const n1 = joinNotes();
      check('חלק טז: הצטרפות דרך קישור אישי — התראה אחת לבעלים', n1.length === 1, JSON.stringify(calls.map(c => c.method + ':' + c.payload.chat_id)));
      if (n1.length) check('חלק טז: ההתראה — שם המצטרף + קוד המזמין + סך 1', n1[0].payload.text.includes('מצטרף ראשון') && n1[0].payload.text.includes('CB-1001') && n1[0].payload.text.includes('הצטרפו דרך CB-1001: 1'), n1[0].payload.text);

      // הצטרפות ישירה (בלי קישור) — התראה עם "ישירות/קישור כללי"
      calls.length = 0;
      await webhook(base, cmJoin(1000, 'מצטרף ישיר', null, 4));
      await tick();
      const n2 = joinNotes();
      check('חלק טז: הצטרפות ישירה — התראה לבעלים', n2.length === 1 && n2[0].payload.text.includes('מצטרף ישיר') && n2[0].payload.text.includes('ישירות') && n2[0].payload.text.includes('הקישור הכללי') && !n2[0].payload.text.includes('CB-1001'), JSON.stringify(calls));

      // הצטרפות דרך קישור כללי של הקבוצה (לא אישי) — גם "ישירות/כללי"
      calls.length = 0;
      await webhook(base, cmJoin(1001, 'דרך הכללי', { invite_link: 'https://t.me/+GeneralGroupLink' }, 5));
      await tick();
      const n3 = joinNotes();
      check('חלק טז: הצטרפות דרך הקישור הכללי — התראה בלי ייחוס', n3.length === 1 && n3[0].payload.text.includes('דרך הכללי') && n3[0].payload.text.includes('הקישור הכללי'), JSON.stringify(calls));

      // לא־הצטרפויות — בלי התראה: יציאה, קידום למנהל, בוט שמצטרף
      calls.length = 0;
      await webhook(base, cmJoin(999, 'מצטרף ראשון', INV1, 6, 'member', 'left'));
      await webhook(base, cmJoin(1002, 'מקודם', INV1, 7, 'member', 'administrator'));
      await webhook(base, cmJoin(4242, 'בוט אחר', null, 8, 'left', 'member', true));
      await tick();
      check('חלק טז: יציאה/קידום/בוט — שום התראת הצטרפות', joinNotes().length === 0, JSON.stringify(calls));

      // יחידה: tgJoinEvent
      const links = mod.cashbackStore.data.groupJoins.links;
      const evDirect = mod.tgJoinEvent({ chat: { type: 'supergroup' }, old_chat_member: { status: 'left' }, new_chat_member: { status: 'member', user: { id: 7, first_name: 'שם' } } }, links);
      check('חלק טז: tgJoinEvent — ישיר: code ריק', !!evDirect && evDirect.code === '' && evDirect.userId === '7' && evDirect.firstName === 'שם', JSON.stringify(evDirect));
      const evAttr = mod.tgJoinEvent({ chat: { type: 'supergroup' }, old_chat_member: { status: 'left' }, new_chat_member: { status: 'member', user: { id: 8 } }, invite_link: INV1 }, links);
      check('חלק טז: tgJoinEvent — דרך קישור אישי: code=CB-1001', !!evAttr && evAttr.code === 'CB-1001', JSON.stringify(evAttr));
      check('חלק טז: tgJoinEvent — קידום/יציאה/בוט → null', mod.tgJoinEvent({ chat: { type: 'supergroup' }, old_chat_member: { status: 'member' }, new_chat_member: { status: 'administrator', user: { id: 9 } } }, links) === null
        && mod.tgJoinEvent({ chat: { type: 'supergroup' }, old_chat_member: { status: 'member' }, new_chat_member: { status: 'left', user: { id: 9 } } }, links) === null
        && mod.tgJoinEvent({ chat: { type: 'supergroup' }, old_chat_member: { status: 'left' }, new_chat_member: { status: 'member', user: { id: 9, is_bot: true } } }, links) === null);
      check('חלק טז: tgJoinNotifyText — מיוחס וישיר', mod.tgJoinNotifyText({ firstName: 'דנה', code: 'CB-1001' }).includes('דנה') && mod.tgJoinNotifyText({ firstName: 'דנה', code: 'CB-1001' }).includes('קישור ההזמנה האישי של: CB-1001')
        && mod.tgJoinNotifyText({ firstName: 'דנה', code: '' }).includes('הקישור הכללי'), mod.tgJoinNotifyText({ firstName: 'דנה', code: '' }));
    } finally { await close(mod); }
  }

  // ---------- חלק יז: כפתורי המשך בדף תוצאת ההרשמה + /start עם קוד (1.11.5) ----------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-r-'));
    const mod = freshServer(dir, { token: true, groupId: '@CashMeBackIL', ownerId: '555' });
    const calls = [];
    mod.__setTgTransport(fakeTg(calls));
    const base = await listen(mod);
    process.env.TELEGRAM_BOT_USERNAME = 'AvrahamCashbackBot';
    try {
      // יחידה: בוני הקישורים
      check('חלק יז: tgBotStartLink — קישור עומק עם הקוד', mod.tgBotStartLink('CB-1001') === 'https://t.me/AvrahamCashbackBot?start=CB-1001', mod.tgBotStartLink('CB-1001'));
      check('חלק יז: tgGroupPublicLink — נגזר ממזהה הקבוצה המוגדר', mod.tgGroupPublicLink() === 'https://t.me/CashMeBackIL', mod.tgGroupPublicLink());

      // הרשמה מטופס דף ההצטרפות → דף הצלחה עם הקוד בגדול ושני הכפתורים
      const jf = await postForm(base, '/cashback/register', { name: 'מצטרף מהדף', phone: '0501234567' });
      check('חלק יז: דף הצלחה — הקוד בגדול', jf.status === 200 && jf.text.includes('נרשמת בהצלחה') && jf.text.includes('class="bigcode"') && jf.text.includes('CB-1001'), 'status=' + jf.status);
      check('חלק יז: דף הצלחה — כפתור לבוט עם קישור עומק והקוד של הנרשם', jf.text.includes('המשך לבוט בטלגרם') && jf.text.includes('https://t.me/AvrahamCashbackBot?start=CB-1001'), jf.text.slice(0, 500));
      check('חלק יז: דף הצלחה — כפתור לקבוצת המבצעים', jf.text.includes('הצטרף לקבוצת המבצעים') && jf.text.includes('https://t.me/CashMeBackIL'), jf.text.slice(0, 500));
      check('חלק יז: דף הצלחה — שורת "מתחבר לבד"', jf.text.includes('והחשבון מתחבר לבד'), jf.text.slice(0, 500));

      // /start עם קוד קיים (קישור העומק מהדף) → חיבור אוטומטי + תשובת "חובר" עם הצעדים הבאים
      calls.length = 0;
      await webhook(base, { message: { message_id: 1, chat: { id: 777, type: 'private' }, from: { id: 777 }, text: '/start CB-1001' } });
      await tick();
      check('חלק יז: /start עם קוד קיים — החשבון חובר', mod.tgLinkedCode('777') === 'CB-1001', mod.tgLinkedCode('777'));
      const m777 = sendsTo(calls, '777');
      check('חלק יז: /start עם קוד קיים — תשובת "החשבון חובר" + צעד הבא /invite', m777.length === 1 && m777[0].payload.text.includes('החשבון חובר') && m777[0].payload.text.includes('/invite'), JSON.stringify(m777.map(c => c.payload.text)));
      check('חלק יז: /start עם קוד — גם נרשם כמנוי מבצעים (1.11.4)', mod.tgIsSubscriber('777') === true);

      // /start עם קוד לא קיים → אין חיבור, והתשובה היא ברכת ה־/start הרגילה
      calls.length = 0;
      await webhook(base, { message: { message_id: 2, chat: { id: 778, type: 'private' }, from: { id: 778 }, text: '/start CB-9999' } });
      await tick();
      check('חלק יז: /start עם קוד לא קיים — אין חיבור', mod.tgLinkedCode('778') === '', mod.tgLinkedCode('778'));
      const m778 = sendsTo(calls, '778');
      check('חלק יז: /start עם קוד לא קיים — ברכת /start הרגילה, בלי "חובר"', m778.length === 1 && m778[0].payload.text.includes('כאן מקבלים קאשבק') && !m778[0].payload.text.includes('החשבון חובר'), JSON.stringify(m778.map(c => c.payload.text)));

      // /start בלי פרמטר → בדיוק כמו קודם: ברכה רגילה, בלי חיבור
      calls.length = 0;
      await webhook(base, { message: { message_id: 3, chat: { id: 779, type: 'private' }, from: { id: 779 }, text: '/start' } });
      await tick();
      const m779 = sendsTo(calls, '779');
      check('חלק יז: /start בלי פרמטר — ברכה רגילה ובלי חיבור', m779.length === 1 && m779[0].payload.text.includes('כאן מקבלים קאשבק') && mod.tgLinkedCode('779') === '', JSON.stringify(m779.map(c => c.payload.text)));

      // בלי TELEGRAM_BOT_USERNAME בתצורה: כפתור הבוט נופל לקישור הרגיל
      delete process.env.TELEGRAM_BOT_USERNAME;
      check('חלק יז: בלי שם־משתמש־בוט — tgBotStartLink ריק', mod.tgBotStartLink('CB-1002') === '');
      const jf2 = await postForm(base, '/cashback/register', { name: 'מצטרף שני', phone: '0507654321' });
      check('חלק יז: דף הצלחה בלי שם־משתמש — קישור בוט רגיל בלי start', jf2.status === 200 && jf2.text.includes('href="https://t.me/AvrahamCashbackBot"') && !jf2.text.includes('?start='), jf2.text.slice(0, 500));
      check('חלק יז: דף הצלחה בלי שם־משתמש — כפתור הקבוצה עדיין שם', jf2.text.includes('https://t.me/CashMeBackIL'), jf2.text.slice(0, 500));
    } finally {
      delete process.env.TELEGRAM_BOT_USERNAME;
      await close(mod);
    }
  }

  console.log('\nתוצאה: ' + pass + ' עברו, ' + fail + ' נכשלו');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
