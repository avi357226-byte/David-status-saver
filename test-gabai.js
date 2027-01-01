// בדיקות HTTP לנתיבי הגבאי (/gabai) בשרת המשולב.
// הרצה: node test-gabai.js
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
  const res = await fetch(base + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(obj)
  });
  let json = null;
  try { json = await res.json(); } catch (e) { /* not json */ }
  return { status: res.status, json };
}
async function getAdmin(base, p, admin) {
  const res = await fetch(base + p, { headers: { 'x-gabai-admin': admin } });
  let json = null;
  try { json = await res.json(); } catch (e) { /* not json */ }
  return { status: res.status, json };
}
async function get(base, p) {
  const res = await fetch(base + p);
  let json = null;
  try { json = await res.json(); } catch (e) { /* not json */ }
  return { status: res.status, json };
}

const PERSON1 = 'משה כהן|משה בן אברהם|0501234567|רחוב הרצל 1|הערה';
const PERSON1_EDITED = 'משה כהן|משה בן אברהם|0501234567|רחוב הרצל 2|הערה מעודכנת';
const PERSON2 = 'דוד לוי|דוד בן יצחק|0527654321||';
const DON1 = '1|משה כהן|10000|1767225600000|נדבה כללית||1|';
const ALIYAH1 = 'ויחי|1767398400000|משה כהן,10000,1|דוד לוי,0,0|,0,0|,0,0|,0,0|,0,0|,0,0|,0,0';
const NOTICE1 = '1767225600000|שיעור תורה במוצאי שבת';
const YAHR1 = 'אברהם כהן|9|14|אביו של משה כהן|';
const TIMES1 = '06:30|13:15|18:00|07:00|12:30|17:45';

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gabai-test-'));
  const mod = freshServer(dir);
  const base = await listen(mod);
  console.log('gabai tests on ' + base);

  // --- health ---
  let r = await get(base, '/health');
  check('/health version 1.11.1', r.json && r.json.version === '1.11.1', JSON.stringify(r.json && r.json.version));
  check('/health gabai: ok', r.json && r.json.gabai === 'ok');
  check('/health services כולל gabai', r.json && r.json.services.some(s => s.name === 'gabai' && s.basePath === '/gabai'));
  check('/health עדיין כולל את כל השירותים הקודמים', r.json && ['statusone', 'barber-queue', 'family-locator', 'links', 'attendance', 'agent', 'shawarma', 'recipes-ai'].every(n => r.json.services.some(s => s.name === n)));
  r = await get(base, '/gabai/health');
  check('/gabai/health ok', r.status === 200 && r.json.gabai === 'ok');

  // --- data לפני הרשמה ---
  r = await getAdmin(base, '/gabai/data?code=' + encodeURIComponent('בית כנסת בדיקה'), '1234');
  check('data לפני הרשמה = 404', r.status === 404);
  r = await get(base, '/gabai/data?code=x');
  check('קוד קצר מדי = 400', r.status === 400);

  // --- register ---
  r = await post(base, '/gabai/register', { businessCode: 'בית כנסת בדיקה', name: 'אברהם הגבאי', phone: '0501234567', synagogueName: 'בית הכנסת המרכזי', adminCode: '1234' });
  check('register ok', r.status === 200 && r.json.ok === true, JSON.stringify(r.json));
  check('register מחזיר מאגר ריק', r.json && r.json.data && r.json.data.persons.length === 0 && r.json.data.nextDonationId === 1);
  r = await post(base, '/gabai/register', { businessCode: 'בית כנסת בדיקה', name: '', phone: '0501234567', adminCode: '1234' });
  check('register בלי שם = 400', r.status === 400);

  // --- sync מלא ---
  const data = {
    persons: [PERSON1, PERSON2], donations: [DON1], aliyot: [ALIYAH1],
    times: TIMES1, notices: [NOTICE1], yahrzeits: [YAHR1], nextDonationId: 7
  };
  r = await post(base, '/gabai/sync', { businessCode: 'בית כנסת בדיקה', adminCode: '1234', data });
  check('sync ok', r.status === 200 && r.json.ok === true, JSON.stringify(r.json));
  check('sync counts', r.json && r.json.counts.persons === 2 && r.json.counts.donations === 1);
  r = await getAdmin(base, '/gabai/data?code=' + encodeURIComponent('בית כנסת בדיקה'), '1234');
  check('data אחרי sync מחזיר הכול', r.status === 200
    && r.json.data.persons[0] === PERSON1 && r.json.data.persons[1] === PERSON2
    && r.json.data.donations[0] === DON1 && r.json.data.aliyot[0] === ALIYAH1
    && r.json.data.times === TIMES1 && r.json.data.notices[0] === NOTICE1
    && r.json.data.yahrzeits[0] === YAHR1 && r.json.data.nextDonationId === 7);
  check('data מחזיר פרטי בית כנסת', r.json.synagogue.synagogueName === 'בית הכנסת המרכזי');

  // nextDonationId לא יורד
  r = await post(base, '/gabai/sync', { businessCode: 'בית כנסת בדיקה', adminCode: '1234', data: { nextDonationId: 3 } });
  check('sync חלקי ok', r.status === 200);
  r = await getAdmin(base, '/gabai/data?code=' + encodeURIComponent('בית כנסת בדיקה'), '1234');
  check('nextDonationId לא יורד (נשאר 7)', r.json.data.nextDonationId === 7);
  check('sync חלקי לא מחק אוספים', r.json.data.persons.length === 2);

  // sync עם נתון פגום נדחה ולא נכתב
  r = await post(base, '/gabai/sync', { businessCode: 'בית כנסת בדיקה', adminCode: '1234', data: { persons: [123] } });
  check('sync עם שורה לא-מחרוזת = 400', r.status === 400);
  r = await getAdmin(base, '/gabai/data?code=' + encodeURIComponent('בית כנסת בדיקה'), '1234');
  check('אחרי sync פגום הנתונים נשמרו', r.json.data.persons.length === 2);

  // --- CRUD נקודתי ---
  r = await post(base, '/gabai/persons', { businessCode: 'בית כנסת בדיקה', line: PERSON1_EDITED, adminCode: '1234' });
  check('upsert מתפלל (אותו שם+טלפון) מעדכן', r.status === 200 && r.json.count === 2);
  r = await getAdmin(base, '/gabai/data?code=' + encodeURIComponent('בית כנסת בדיקה'), '1234');
  check('העריכה נשמרה', r.json.data.persons[0] === PERSON1_EDITED);
  r = await post(base, '/gabai/persons/delete', { businessCode: 'בית כנסת בדיקה', line: PERSON2, adminCode: '1234' });
  check('מחיקת מתפלל ok', r.status === 200 && r.json.count === 1);
  r = await post(base, '/gabai/persons/delete', { businessCode: 'בית כנסת בדיקה', line: PERSON2, adminCode: '1234' });
  check('מחיקה חוזרת = 404', r.status === 404);
  r = await post(base, '/gabai/donations', { businessCode: 'בית כנסת בדיקה', line: '2|דוד לוי|5000|1767225600000|מי שברך||0|', adminCode: '1234' });
  check('upsert תרומה חדשה', r.status === 200 && r.json.count === 2);
  r = await post(base, '/gabai/donations', { businessCode: 'בית כנסת בדיקה', line: '2|דוד לוי|6000|1767225600000|מי שברך||1|', adminCode: '1234' });
  check('upsert תרומה לפי id מעדכן ולא מכפיל', r.status === 200 && r.json.count === 2);
  r = await post(base, '/gabai/aliyot/delete', { businessCode: 'בית כנסת בדיקה', line: ALIYAH1, adminCode: '1234' });
  check('מחיקת עליות לפי פרשה+תאריך', r.status === 200 && r.json.count === 0);
  r = await post(base, '/gabai/times', { businessCode: 'בית כנסת בדיקה', times: '07:00|||||', adminCode: '1234' });
  check('עדכון זמנים ok', r.status === 200);
  r = await getAdmin(base, '/gabai/data?code=' + encodeURIComponent('בית כנסת בדיקה'), '1234');
  check('הזמנים התעדכנו', r.json.data.times === '07:00|||||');
  r = await post(base, '/gabai/persons', { businessCode: 'קוד אחר לגמרי', line: PERSON1, adminCode: '1234' });
  check('CRUD לקוד לא רשום = 404', r.status === 404);

  // --- הפרדה בין בתי כנסת ---
  r = await post(base, '/gabai/register', { businessCode: 'בית כנסת שני', name: 'גבאי שני', phone: '0521111111', adminCode: '9999' });
  check('register שני ok', r.status === 200);
  r = await getAdmin(base, '/gabai/data?code=' + encodeURIComponent('בית כנסת שני'), '9999');
  check('בית כנסת שני מתחיל ריק', r.status === 200 && r.json.data.persons.length === 0 && r.json.data.donations.length === 0);
  r = await getAdmin(base, '/gabai/data?code=' + encodeURIComponent('בית כנסת בדיקה'), '1234');
  check('הנתונים של הראשון לא הושפעו', r.json.data.persons.length === 1 && r.json.data.donations.length === 2);

  // --- תפקידים: מתפלל מול גבאי ---
  const CODE1 = encodeURIComponent('בית כנסת בדיקה');
  r = await post(base, '/gabai/sync', { businessCode: 'בית כנסת בדיקה', data: { persons: [PERSON1] } });
  check('מתפלל: sync בלי קוד ניהול = 403', r.status === 403);
  r = await post(base, '/gabai/sync', { businessCode: 'בית כנסת בדיקה', adminCode: '0000', data: { persons: [PERSON1] } });
  check('sync עם קוד ניהול שגוי = 403', r.status === 403);
  r = await post(base, '/gabai/persons', { businessCode: 'בית כנסת בדיקה', line: PERSON2 });
  check('מתפלל: CRUD בלי קוד ניהול = 403', r.status === 403);
  r = await get(base, '/gabai/data?code=' + CODE1);
  check('מתפלל: קריאת כל הנתונים בלי קוד ניהול = 403', r.status === 403);
  r = await getAdmin(base, '/gabai/data?code=' + CODE1, '1234');
  check('גבאי: קריאת כל הנתונים עם קוד ניהול = 200', r.status === 200 && r.json.data.persons.length === 1);
  r = await post(base, '/gabai/register', { businessCode: 'בית כנסת בדיקה', name: 'מתחזה', phone: '0509999999', adminCode: '7777' });
  check('רישום חוזר עם קוד ניהול שגוי = 403', r.status === 403);
  r = await post(base, '/gabai/register', { businessCode: 'בית כנסת חדש בלי ניהול', name: 'גבאי', phone: '0501234567' });
  check('הרשמה ראשונה בלי קוד ניהול = 400', r.status === 400);

  // תצוגה ציבורית: בלי פרסום עליות
  r = await get(base, '/gabai/public?code=' + CODE1);
  check('public ok', r.status === 200 && r.json.ok === true, JSON.stringify(r.json));
  check('public בלי persons/donations בכלל', r.json && !('persons' in r.json.data) && !('donations' in r.json.data));
  check('public כולל זמנים ומודעות', r.json && typeof r.json.data.times === 'string' && Array.isArray(r.json.data.notices));
  check('public בלי פרסום: aliyot ריק', r.json && r.json.data.aliyot.length === 0);
  check('public מחזיר שם בית כנסת ומתג פרסום', r.json && r.json.synagogue.synagogueName === 'בית הכנסת המרכזי' && r.json.synagogue.publishAliyot === false);
  r = await get(base, '/gabai/public?code=' + encodeURIComponent('אין בית כנסת כזה'));
  check('public לקוד לא קיים = 404', r.status === 404);

  // הגדרות: רק גבאי
  r = await post(base, '/gabai/settings', { businessCode: 'בית כנסת בדיקה', publishAliyot: true });
  check('settings בלי קוד ניהול = 403', r.status === 403);
  r = await post(base, '/gabai/settings', { businessCode: 'בית כנסת בדיקה', adminCode: '1234', publishAliyot: true });
  check('settings עם קוד ניהול ok', r.status === 200 && r.json.synagogue.publishAliyot === true);

  // עליות עתידיות עם סכום — אחרי פרסום המתפלל רואה שמות בלי סכומים
  const futureSat = Date.now() + 3 * 24 * 3600 * 1000;
  const futureAliyah = 'ויחי|' + futureSat + '|משה כהן,10000,1|דוד לוי,5000,0|,0,0|,0,0|,0,0|,0,0|,0,0|,0,0';
  r = await post(base, '/gabai/sync', { businessCode: 'בית כנסת בדיקה', adminCode: '1234', data: { aliyot: [futureAliyah] } });
  check('sync עליות עתידיות (גבאי) ok', r.status === 200);
  r = await get(base, '/gabai/public?code=' + CODE1);
  check('public עם פרסום: יש רשומת עליות אחת', r.status === 200 && r.json.data.aliyot.length === 1);
  check('public: שמות העולים נראים', r.json && r.json.data.aliyot[0].includes('משה כהן') && r.json.data.aliyot[0].includes('דוד לוי'));
  check('public: אין סכומי נדבה', r.json && !r.json.data.aliyot[0].includes('10000') && !r.json.data.aliyot[0].includes('5000'));
  r = await getAdmin(base, '/gabai/data?code=' + CODE1, '1234');
  check('גבאי עדיין רואה את הסכומים המלאים', r.json && r.json.data.aliyot[0].includes('10000'));

  // --- שירותים אחרים לא נשברו ---
  r = await get(base, '/attendance/health');
  check('/attendance/health עדיין ok', r.status === 200 && r.json.attendance === 'ok');
  r = await get(base, '/recipes/health');
  check('/recipes/health עדיין ok', r.status === 200 && r.json.recipesAi === 'not-configured');
  r = await get(base, '/gabai/unknown');
  check('נתיב גבאי לא מוכר = 404', r.status === 404);

  await close(mod);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
