// Startup and periodic checks of the API keys and the configuration.
const {
  FFMPEG,
  GBASE,
  GROQ_BASE,
  GROQ_KEYS,
  HAS_SEARCH,
  HAS_YT,
  KEYS,
  RAW_TOKEN,
  TEXT_FALLBACK,
  TEXT_MODEL,
  TTS_KEYS,
  TTS_LIST,
  YTDLP
} = require('./config');

// checks every key and every model one by one (a light request that does not use the generation quota)
async function checkKeys() {
  const res = [];
  const add = (ok, line) => res.push({ ok, line });
  const base = GBASE.replace(/\/+$/, '');
  const probe = async (url, headers) => {
    try {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(12000) });
      return { status: r.status, body: (await r.text().catch(() => '')).slice(0, 200) };
    } catch (e) {
      return { status: 0, body: e.message };
    }
  };
  const verdict = (st, body) =>
    st === 200
      ? [true, 'תקין']
      : st === 0
        ? [false, 'אין חיבור (' + body.slice(0, 60) + ')']
        : st === 400 && /API key/i.test(body)
          ? [false, 'המפתח לא תקין או שפג תוקפו']
          : st === 401 || st === 403
            ? [false, 'אין הרשאה, או שהמפתח חסום או לא תקין']
            : st === 429
              ? [false, 'חריגה ממכסה או מקצב']
              : [false, 'תשובה לא צפויה ' + st];
  for (const [name, list] of [
    ['ג׳מיני (תמלול)', KEYS],
    ['ג׳מיני (קול)', TTS_KEYS]
  ]) {
    for (let i = 0; i < list.length; i++) {
      const p = await probe(base + '?pageSize=1', { 'x-goog-api-key': list[i] });
      const [ok, t] = verdict(p.status, p.body);
      add(ok, name + ' מספר ' + (i + 1) + ' (…' + list[i].slice(-4) + '): ' + t);
    }
  }
  for (let i = 0; i < GROQ_KEYS.length; i++) {
    const p = await probe(GROQ_BASE.replace(/\/chat\/completions.*$/, '/models'), {
      Authorization: 'Bearer ' + GROQ_KEYS[i]
    });
    const [ok, t] = verdict(p.status, p.body);
    add(ok, 'Groq מספר ' + (i + 1) + ' (…' + GROQ_KEYS[i].slice(-4) + '): ' + t);
  }
  const model = async (label, list, m, fix) => {
    if (!list.length) return;
    const p = await probe(base + '/' + m, { 'x-goog-api-key': list[0] });
    if (p.status === 200) add(true, 'מודל ' + label + ' ' + m + ': קיים');
    else if (p.status === 404) add(false, 'מודל ' + label + ' ' + m + ': לא קיים  ➜ ' + fix);
    else if (p.status !== 0 && p.status !== 429)
      add(false, 'מודל ' + label + ' ' + m + ': לא ניתן לבדוק (תשובה ' + p.status + ')');
    return p.status;
  };
  await model('טקסט', KEYS, TEXT_MODEL, 'לתקן את TEXT_MODEL');
  if (TEXT_FALLBACK) await model('טקסט גיבוי', KEYS, TEXT_FALLBACK, 'לתקן את TEXT_MODEL_FALLBACK');
  for (const m of [...TTS_LIST]) {
    const st = await model('קול', TTS_KEYS, m, 'להסיר מ-TTS_MODEL');
    // a voice model that does not exist is dropped automatically (as long as another one is left)
    if (st === 404 && TTS_LIST.length > 1) {
      TTS_LIST.splice(TTS_LIST.indexOf(m), 1);
      console.log('[מפתחות] המודל ' + m + ' לא קיים והוסר אוטומטית מרשימת הקול. נשארו: ' + TTS_LIST.join(', '));
    }
  }
  return res;
}
// missing settings that make a part of the system fail, written to the log in one place
function configCheck() {
  const miss = [];
  if (!KEYS.length) miss.push('GEMINI_API_KEYS ריק: אין תמלול ותשובות');
  if (!TTS_KEYS.length) miss.push('GEMINI_TTS_KEYS ריק: אין קול של ג׳מיני (ימות יקרא את הטקסט)');
  if (!RAW_TOKEN) miss.push('אין טוקן של ימות (YEMOT_TOKEN, או YEMOT_API_USERNAME ו-YEMOT_API_PASSWORD)');
  if (!FFMPEG) miss.push('ffmpeg לא זמין: אפשר להשמיע רק mp3 ו-wav');
  if (
    String(process.env.YOUTUBE || '')
      .trim()
      .toLowerCase() !== 'off' &&
    !HAS_YT
  )
    miss.push('yt-dlp לא נמצא ב-' + YTDLP + ': אין חיפוש והורדה מיוטיוב');
  if (!HAS_SEARCH) miss.push('GROQ_API_KEYS ריק: אין חיפוש באינטרנט');
  for (const m of miss) console.error('[תקלה] הגדרות: ' + m);
}
// every KEY_CHECK_MIN minutes (default 60, 0 = never) all the keys are tested again; only problems are written to the log
function keysWatch() {
  const min = process.env.KEY_CHECK_MIN === undefined ? 60 : parseInt(process.env.KEY_CHECK_MIN, 10);
  if (!(min > 0)) return;
  setInterval(() => {
    checkKeys()
      .then(r => {
        for (const x of r) if (!x.ok) console.error('[מפתחות] בדיקה תקופתית: ' + x.line);
      })
      .catch(e => console.error('[מפתחות] בדיקה תקופתית נכשלה:', e && e.message));
  }, min * 60000).unref();
}
async function keysStartupCheck() {
  const r = await checkKeys();
  for (const x of r) (x.ok ? console.log : console.error)('[מפתחות] ' + x.line);
  if (!r.length) console.error('[מפתחות] אין אף מפתח מוגדר');
}

module.exports = { checkKeys, configCheck, keysStartupCheck, keysWatch };
