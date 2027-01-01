// בדיקות HTTP לשכר שעתי בנוכחות (/attendance) — שרת משולב v1.8.0.
// הרצה: node test-attendance-pay.js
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
async function get(base, p) {
  const res = await fetch(base + p);
  let json = null;
  try { json = await res.json(); } catch (e) { /* not json */ }
  return { status: res.status, json };
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'att-pay-test-'));
  const mod = freshServer(dir);
  const base = await listen(mod);
  try {
    // גרסת השרת
    const health = await get(base, '/health');
    check('health version 1.11.2', health.json && health.json.version === '1.11.4',
      health.json && health.json.version);
    check('health attendance ok', health.json && health.json.attendance === 'ok');

    // רישום עם שכר שעתי
    const r1 = await post(base, '/attendance/register',
      { name: 'אברהם', phone: '0501111111', businessCode: '613', hourlyRate: 50 });
    check('register with rate ok', r1.status === 200 && r1.json.ok === true, JSON.stringify(r1.json));
    check('register returns rate 50', r1.json.employee.hourlyRate === 50,
      String(r1.json.employee && r1.json.employee.hourlyRate));

    // רישום בלי שכר — עובד שני, הדוח יחזיר 0
    const r2 = await post(base, '/attendance/register',
      { name: 'יוסי', phone: '0502222222', businessCode: '613' });
    check('register without rate ok', r2.status === 200 && r2.json.ok === true);
    check('register without rate -> 0', r2.json.employee.hourlyRate === 0);

    // הדוח כולל את השכר לכל עובד
    const rep = await get(base, '/attendance/report?code=613');
    check('report ok', rep.status === 200 && Array.isArray(rep.json.employees));
    const empA = rep.json.employees.find(e => e.phone === '+972501111111');
    const empY = rep.json.employees.find(e => e.phone === '+972502222222');
    check('report empA rate 50', empA && empA.hourlyRate === 50, empA && String(empA.hourlyRate));
    check('report empY rate 0', empY && empY.hourlyRate === 0, empY && String(empY.hourlyRate));

    // רישום חוזר בלי שדה שכר לא מוחק את השכר השמור
    await post(base, '/attendance/register',
      { name: 'אברהם', phone: '0501111111', businessCode: '613' });
    const rep2 = await get(base, '/attendance/report?code=613');
    const empA2 = rep2.json.employees.find(e => e.phone === '+972501111111');
    check('re-register without rate keeps 50', empA2 && empA2.hourlyRate === 50,
      empA2 && String(empA2.hourlyRate));

    // רישום חוזר עם שכר חדש מעדכן
    const r3 = await post(base, '/attendance/register',
      { name: 'אברהם', phone: '0501111111', businessCode: '613', hourlyRate: 47.5 });
    check('re-register updates rate', r3.json.employee.hourlyRate === 47.5,
      String(r3.json.employee && r3.json.employee.hourlyRate));

    // שכר לא תקין מתעלמים ממנו — הרישום מצליח והשכר הקודם נשמר
    const r4 = await post(base, '/attendance/register',
      { name: 'אברהם', phone: '0501111111', businessCode: '613', hourlyRate: -5 });
    check('negative rate ignored, register ok', r4.status === 200 && r4.json.employee.hourlyRate === 47.5,
      JSON.stringify(r4.json));
    const r5 = await post(base, '/attendance/register',
      { name: 'אברהם', phone: '0501111111', businessCode: '613', hourlyRate: 'abc' });
    check('string rate ignored', r5.status === 200 && r5.json.employee.hourlyRate === 47.5);
    const r6 = await post(base, '/attendance/register',
      { name: 'אברהם', phone: '0501111111', businessCode: '613', hourlyRate: 99999 });
    check('over-cap rate ignored', r6.status === 200 && r6.json.employee.hourlyRate === 47.5);

    // החתמה עדיין עובדת אחרי השינוי
    const c1 = await post(base, '/attendance/clock',
      { phone: '0501111111', businessCode: '613', type: 'in' });
    check('clock in ok', c1.status === 201, JSON.stringify(c1.json));
    const c2 = await post(base, '/attendance/clock',
      { phone: '0501111111', businessCode: '613', type: 'out' });
    check('clock out ok', c2.status === 201, JSON.stringify(c2.json));
  } finally {
    await close(mod);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('AttendancePayTest: PASS ' + pass + ' FAIL ' + fail);
  if (fail > 0) process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
