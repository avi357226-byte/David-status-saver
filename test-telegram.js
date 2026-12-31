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
      check('health 1.9.6 + telegramBot not-configured', r.json.version === '1.9.6' && r.json.telegramBot === 'not-configured' && r.json.services.some(s => s.name === 'telegramBot'), JSON.stringify(r.json.version) + '/' + r.json.telegramBot);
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

      // webhook: משתמש לא מוכר שולח קישור → מתעלמים, אין פרסום
      calls.length = 0;
      await webhook(base, { update_id: 3, message: { message_id: 3, date: 3, chat: { id: 999, type: 'private' }, from: { id: 999 }, text: 'https://www.aliexpress.com/item/1.html' } });
      check('webhook מזר לא מוכר: שום שליחה', calls.length === 0, JSON.stringify(calls));

      // התראה על בקשת משיכה: רישום → זיכוי CSV → אישור → משיכה
      r = await post(base, '/cashback/register', { name: 'ישראל ישראלי', phone: '0501234567' });
      const code = r.json.user.code, token = r.json.token;
      await post(base, '/cashback/admin/import', { csv: code + ',100,20' }, ADMIN);
      await post(base, '/cashback/admin/approve', {}, ADMIN);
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

  console.log('\nתוצאה: ' + pass + ' עברו, ' + fail + ' נכשלו');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
