// בדיקות HTTP לנתיב מתכוני AI (/recipes/ai) בשרת המשולב — עם מוק ל־Gemini,
// בלי קריאה אמיתית לגוגל. מריץ שני שלבים: בלי GEMINI_API_KEY ועם מפתח דמה.
// הרצה: node test-recipes-ai.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

let pass = 0, fail = 0;
function check(name, ok, extra) {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ FAIL: ' + name + (extra ? ' — ' + extra : '')); }
}

function freshServer(dataDir, env) {
  for (const k of Object.keys(require.cache)) delete require.cache[k];
  process.env.DATA_DIR = dataDir;
  if (env.GEMINI_API_KEY) process.env.GEMINI_API_KEY = env.GEMINI_API_KEY;
  else delete process.env.GEMINI_API_KEY;
  delete process.env.NODE_ENV;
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

const GEMINI_OK = JSON.stringify({
  candidates: [{
    content: {
      role: 'model',
      parts: [{ text: '{"title":"עוגת בדיקה","time":"כ־30 דקות","servings":"6 מנות","ingredients":["2 כוסות קמח"],"steps":["מערבבים ואופים"]}' }]
    },
    finishReason: 'STOP'
  }]
});

(async () => {
  // ---------- שלב א: בלי מפתח ----------
  console.log('שלב א: בלי GEMINI_API_KEY');
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'recipes-nokey-'));
  let mod = freshServer(dirA, {});
  let base = await listen(mod);
  let h = await get(base, '/health');
  check('health 200', h.status === 200);
  check('recipesAi not-configured', h.json && h.json.recipesAi === 'not-configured', JSON.stringify(h.json && h.json.recipesAi));
  check('health בלי חשיפת מפתח', h.json && !JSON.stringify(h.json).includes('GEMINI'));
  let r = await post(base, '/recipes/ai', { deviceId: 'device-123456', prompt: 'עוגת שוקולד' });
  check('בלי מפתח: 503', r.status === 503, 'status=' + r.status);
  check('בלי מפתח: הודעה ברורה', r.json && r.json.error === 'מצב AI בשרת לא הוגדר', JSON.stringify(r.json));
  r = await post(base, '/recipes/ai', { prompt: 'עוגת שוקולד' });
  check('ולידציה לפני מפתח? חסר deviceId נותן 400', r.status === 400, 'status=' + r.status);
  let rh = await get(base, '/recipes/health');
  check('/recipes/health not-configured', rh.status === 200 && rh.json.recipesAi === 'not-configured');
  await close(mod);

  // ---------- שלב ב: עם מפתח דמה ומוק ----------
  console.log('שלב ב: עם מפתח דמה + מוק Gemini');
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'recipes-key-'));
  mod = freshServer(dirB, { GEMINI_API_KEY: 'dummy-key-for-tests-only' });
  base = await listen(mod);
  h = await get(base, '/health');
  check('recipesAi ok עם מפתח', h.json && h.json.recipesAi === 'ok');
  check('health לא חושף את המפתח', h.json && !JSON.stringify(h.json).includes('dummy-key'));
  const names = (h.json.services || []).map(s => s.name);
  check('כל השירותים ב־health', ['statusone', 'barber-queue', 'family-locator', 'links', 'attendance', 'agent', 'shawarma', 'recipes-ai']
    .every(n => names.includes(n)), names.join(','));

  let lastBody = null;
  mod.__setGeminiTransport(async (bodyObj) => { lastBody = bodyObj; return { status: 200, body: GEMINI_OK }; });

  // ולידציה
  r = await post(base, '/recipes/ai', { prompt: 'עוגה' });
  check('חסר deviceId: 400', r.status === 400 && !!r.json.error);
  r = await post(base, '/recipes/ai', { deviceId: 'abc', prompt: 'עוגה' });
  check('deviceId קצר מדי: 400', r.status === 400);
  r = await post(base, '/recipes/ai', { deviceId: 'device-123456', prompt: '' });
  check('prompt ריק: 400', r.status === 400);
  r = await post(base, '/recipes/ai', { deviceId: 'device-123456', prompt: 'x'.repeat(2001) });
  check('prompt ארוך מדי: 400', r.status === 400);

  // הצלחה + מכסה
  r = await post(base, '/recipes/ai', { deviceId: 'device-123456', prompt: 'עוגת שוקולד עם בננות' });
  check('הצלחה: 200', r.status === 200, 'status=' + r.status + ' ' + JSON.stringify(r.json));
  check('הצלחה: ok:true', r.json && r.json.ok === true);
  check('הצלחה: remaining=4', r.json && r.json.remaining === 4, JSON.stringify(r.json && r.json.remaining));
  check('הצלחה: limit=5', r.json && r.json.limit === 5);
  check('הצלחה: response הוא תשובת Gemini', r.json && r.json.response && Array.isArray(r.json.response.candidates));
  check('המוק קיבל את בקשת המשתמש', lastBody && JSON.stringify(lastBody).includes('עוגת שוקולד עם בננות'));
  check('המוק קיבל סכמת JSON', lastBody && lastBody.generationConfig
    && lastBody.generationConfig.responseMimeType === 'application/json');

  for (let i = 0; i < 4; i++) {
    r = await post(base, '/recipes/ai', { deviceId: 'device-123456', prompt: 'מתכון ' + i });
  }
  check('אחרי 5: remaining=0', r.json && r.json.remaining === 0, JSON.stringify(r.json && r.json.remaining));
  r = await post(base, '/recipes/ai', { deviceId: 'device-123456', prompt: 'עוד אחד' });
  check('בקשה שישית: 429', r.status === 429, 'status=' + r.status);
  check('בקשה שישית: הודעת מכסה', r.json && r.json.error === 'הגעת למכסת ה־AI היומית', JSON.stringify(r.json));
  check('בקשה שישית: remaining=0', r.json && r.json.remaining === 0);

  // מכשיר אחר לא מושפע
  r = await post(base, '/recipes/ai', { deviceId: 'device-999999', prompt: 'פנקייק' });
  check('מכשיר אחר: עדיין 200', r.status === 200 && r.json.remaining === 4);

  // כשל בגוגל לא אוכל מכסה
  mod.__setGeminiTransport(async () => ({ status: 500, body: '{"error":{"message":"boom"}}' }));
  r = await post(base, '/recipes/ai', { deviceId: 'device-777777', prompt: 'מרק' });
  check('כשל גוגל: 502 עם הודעה', r.status === 502 && !!r.json.error, 'status=' + r.status);
  mod.__setGeminiTransport(async () => ({ status: 200, body: GEMINI_OK }));
  r = await post(base, '/recipes/ai', { deviceId: 'device-777777', prompt: 'מרק' });
  check('אחרי כשל: המכסה לא נאכלה (remaining=4)', r.status === 200 && r.json.remaining === 4,
    JSON.stringify(r.json && r.json.remaining));

  // שגיאת מכסת גוגל
  mod.__setGeminiTransport(async () => ({ status: 429, body: '{"error":{"status":"RESOURCE_EXHAUSTED"}}' }));
  r = await post(base, '/recipes/ai', { deviceId: 'device-555555', prompt: 'סלט' });
  check('מכסת גוגל: 429', r.status === 429 && /מכסה/.test(r.json.error || ''));
  mod.__setGeminiTransport(null);

  // הספירה נשמרה לדיסק
  const saved = JSON.parse(fs.readFileSync(path.join(dirB, 'recipes', 'data.json'), 'utf8'));
  check('usage נשמר ב־recipes/data.json', saved.usage && saved.usage['device-123456']
    && saved.usage['device-123456'].count === 5, JSON.stringify(saved.usage));

  // ---------- רגרסיה לשאר השירותים ----------
  console.log('רגרסיה:');
  for (const [p, key] of [['/shawarma/health', 'shawarma'], ['/agent/health', 'agent'],
    ['/attendance/health', 'attendance'], ['/links/health', 'links'], ['/family/health', 'family']]) {
    const g = await get(base, p);
    check(p + ' חי', g.status === 200 && g.json && g.json[key] === 'ok', 'status=' + g.status);
  }
  await close(mod);

  console.log('\nPASS ' + pass + ' / ' + (pass + fail));
  if (fail > 0) process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
