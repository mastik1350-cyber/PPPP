// Plain-Hebrew explanations of failures: hints, problem log, owner-only spoken notices, key checks.
const { AsyncLocalStorage } = require('async_hooks');
const { sp } = require('./util');
const { ERR, PERSONAL_PHONES, phoneKey } = require('./config');

// ---------- diagnostics: a short hint that says what to fix, printed next to the technical error ----------
function hint(msg) {
  const m = String(msg || '');
  const H = [
    [
      /youtube cookies/,
      'העוגיות של יוטיוב פגו או נחסמו: לייצא cookies.txt חדש (חלון גלישה בסתר, חשבון נפרד), להעלות כ-Secret File ולהפעיל מחדש'
    ],
    [/youtube no cookies/, 'חסרות עוגיות של יוטיוב: להעלות cookies.txt כ-Secret File ברנדר'],
    [/media download \d+/, 'הקישור של הקובץ שגוי או חסום: לבדוק את הקישור ב-MEDIA_FILES'],
    [/GROQ_API_KEYS is empty/, 'להגדיר GROQ_API_KEYS בהגדרות השרת ברנדר'],
    [/jamendo/i, 'לבדוק את JAMENDO_CLIENT_ID (מזהה לקוח מ-developer.jamendo.com)'],
    [/ENOSPC/, 'הדיסק של השרת מלא'],
    [/ENOENT.*yt-dlp|yt-dlp.*ENOENT/, 'yt-dlp לא הותקן: לפרוס מחדש (npm install מוריד אותו)'],
    [
      /Gmail API has not been used|gmail\.googleapis\.com.*(disabled|not been used)/i,
      'להפעיל Gmail API ב-APIs & Services'
    ],
    [
      /gmail[\w ]* (401|403)|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient authentication scopes/i,
      'חסרה הרשאה לג׳ימייל: להפיק Refresh Token חדש עם gmail.modify'
    ],
    [/drive[\w ]* (401|403)/, 'חסרה הרשאה לדרייב: להפיק Refresh Token חדש עם drive (המלא, לא drive.file)'],
    [/(gmail|drive)[\w ]* 404/i, 'הקובץ או המייל לא נמצאו: אולי נמחקו או שהמספר שגוי'],
    [
      /(gmail|drive|sheet)[\w ]* 429|rateLimitExceeded|userRateLimitExceeded/i,
      'מכסת הבקשות של גוגל נגמרה זמנית: להמתין כמה דקות'
    ],
    [
      /Google Sheets API|sheets\.googleapis\.com.*(disabled|not been used)/i,
      'להפעיל Google Sheets API ב-APIs & Services'
    ],
    [
      /sheet tab/,
      'לבדוק את SHEET_TAB: שם הלשונית בדיוק כפי שהוא בגיליון (או למחוק את המשתנה כדי להשתמש בלשונית הראשונה)'
    ],
    [
      /sheet \w+ 403/,
      'אין הרשאה לגיליון: להפיק Refresh Token עם scope של spreadsheets (ובנוסף drive.file), ולוודא שהגיליון בחשבון שאיתו הופק הטוקן'
    ],
    [/sheet \w+ 404/, 'SHEET_ID שגוי, או שהגיליון לא נמצא בחשבון הזה'],
    [/sheet \w+ 400.*(Unable to parse range|range)/i, 'שם הלשונית (SHEET_TAB) שגוי'],
    [
      /unauthorized_client/,
      'GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET ו-GOOGLE_REFRESH_TOKEN לא מאותו Client. להפיק Refresh Token חדש ב-OAuth Playground עם אותו Client'
    ],
    [
      /invalid_grant/,
      'ה-Refresh Token פג, בוטל או שגוי (חייב להתחיל ב-1//). אם האפליקציה ב-Testing הוא פג אחרי 7 ימים: לעבור ל-In production ולהפיק מחדש'
    ],
    [/invalid_client/, 'ה-Client ID או ה-Client Secret שגויים (בדקו רווחים והעתקה מלאה)'],
    [
      /accessNotConfigured|has not been used in project|SERVICE_DISABLED/,
      'Google Drive API לא מופעל בפרויקט: להפעיל ב-APIs & Services'
    ],
    [
      /insufficientPermissions|insufficient authentication scopes|ACCESS_TOKEN_SCOPE_INSUFFICIENT/,
      'חסר scope: להפיק טוקן מחדש עם gmail.modify, drive ו-spreadsheets'
    ],
    [/storageQuotaExceeded|quota.*exceeded.*storage/i, 'הדרייב מלא'],
    [/drive folder lookup (401|403)|drive init (401|403)/, 'אין הרשאה לדרייב: בדקו את ה-scope ואת ה-Refresh Token'],
    [/drive upload 4\d\d/, 'גוגל דחתה את ההעלאה: ראו את הפירוט בשגיאה'],
    [/Sign in to confirm|not a bot|cookies/i, 'יוטיוב חוסם את השרת: להגדיר YOUTUBE_COOKIES'],
    [/larger than max-filesize|max-filesize/i, 'הסרטון גדול מ-DRIVE_MAX_MB: להגדיל או להקטין את DRIVE_MAX_HEIGHT'],
    [
      /Requested format is not available/i,
      'יוטיוב לא מציע את הפורמט: לעדכן yt-dlp (פריסה מחדש) או להקטין את DRIVE_MAX_HEIGHT'
    ],
    [
      /ffmpeg timed out/i,
      'ההמרה של ffmpeg לקחה יותר מדי זמן: הקובץ ארוך או גדול או שהשרת חלש. להקטין את אורך הקובץ (DRIVE_PLAY_MAX_MIN, SONG_MAX_MIN) או להשתמש בשרת חזק יותר'
    ],
    [/ffmpeg exit \d+/i, 'ffmpeg נכשל בהמרת הקובץ: הקובץ פגום או בפורמט שלא נתמך (הפרטים בלוג)'],
    [/ffmpeg missing|ENOENT.*ffmpeg|ffmpeg.*ENOENT/i, 'ffmpeg לא זמין: לבדוק שחבילת ffmpeg-static הותקנה'],
    [/timed out|timeout|AbortError/i, 'פג הזמן: להגדיל DRIVE_DL_MIN (הורדה) או לבדוק חיבור'],
    [/empty video file/, 'ההורדה הסתיימה בקובץ ריק'],
    [/extension does not exist/, 'השלוחה לא קיימת בימות: ליצור אותה, או להגדיר SONGS_EXT למספר שלוחה קיימת'],
    [/models\/.*(404|not found)|(^|\s)404(\s|$)/i, 'המודל לא קיים אצל גוגל: להסיר אותו מ-TTS_MODEL / TEXT_MODEL'],
    [/(^|\s)429(\s|$)|RESOURCE_EXHAUSTED/, 'חריגה ממכסה או מקצב: להמתין, להוסיף מפתח, או לחבר חיוב']
  ];
  for (const [re, t] of H) if (re.test(m)) return t;
  return '';
}
const withHint = msg => {
  const h = hint(msg);
  return h ? msg + '  ➜ ' + h : msg;
};

// ---------- problems: one place that explains a failure in plain Hebrew, in the log and (for the owner) on the phone ----------
// By default (ERR_SPEAK=all) every caller hears the cause of a failure (which key, which service, what is wrong); the log (Render) always has it in full, with what to fix.
// ERR_SPEAK=admin: only the owner (PERSONAL_PHONES or ADMIN_PHONES, or a caller that typed the PIN) hears the cause, other callers a short message. ERR_SPEAK=off: nobody hears it.
const ADMIN_KEYS = String(process.env.ADMIN_PHONES || '')
  .split(/[\s,;]+/)
  .map(phoneKey)
  .filter(x => x.length >= 7)
  .concat(PERSONAL_PHONES);
const ERR_SPEAK = String(process.env.ERR_SPEAK || 'all')
  .trim()
  .toLowerCase();
const isAdmin = s =>
  ERR_SPEAK === 'all' || (ERR_SPEAK !== 'off' && !!s && (!!s.auth || (!!s.ph && ADMIN_KEYS.includes(phoneKey(s.ph)))));
const ADMIN_HINT = ' אם כלי מחזיר שדה reason, אמור למשתמש בקצרה ובשפה פשוטה מה הסיבה לתקלה.';
const tagsOf = e => (e && e.keyTag ? ' ' + e.keyTag : '');
// [pattern, what the other callers hear, what the owner hears]
const PROBLEM_RULES = [
  [
    /turn budget exhausted|budget/i,
    'התשובה לקחה יותר מדי זמן נסו שוב',
    () => 'התשובה לקחה יותר מדי זמן. ג׳מיני או ימות איטיים'
  ],
  [/GEMINI_API_KEYS is empty|GEMINI_TTS_KEYS is empty/, '', () => 'חסרים מפתחות ג׳מיני בהגדרות של השרת'],
  [
    /API key not valid|API_KEY_INVALID|API key expired/i,
    '',
    (m, e) => (e.keyTag ? e.keyTag + ' לא תקין או שפג תוקפו' : 'מפתח ג׳מיני לא תקין או שפג תוקפו')
  ],
  [/gemini[\w.-]* 429|RESOURCE_EXHAUSTED/, 'השירות עמוס כרגע נסו עוד דקה', (m, e) => 'מכסת ג׳מיני נגמרה' + tagsOf(e)],
  [/gemini[\w.-]* 403|PERMISSION_DENIED/, '', (m, e) => 'למפתח ג׳מיני אין הרשאה' + tagsOf(e)],
  [
    /gemini[\w.-]* 404|models\/[\w.-]+ is not found/i,
    '',
    () => 'מודל ג׳מיני לא קיים. צריך לתקן את שמות המודלים בהגדרות'
  ],
  [
    /gemini[\w.-]* (500|502|503|504)|UNAVAILABLE|overloaded|gemini[\w.-]* timeout/i,
    'השירות עמוס כרגע נסו עוד דקה',
    () => 'ג׳מיני עמוס או לא זמין'
  ],
  [/empty answer/, '', () => 'ג׳מיני החזיר תשובה ריקה. אולי חסם את התוכן'],
  [/yemot paused|yemot login: account locked|account locked/i, '', () => 'חשבון ימות נעול זמנית'],
  [/(upload|download) failed.*(token|login|unauthorized|session|EXCEPTION)/i, '', () => 'הטוקן של ימות לא תקין או שפג'],
  [/download failed/, '', () => 'ההקלטה לא נמצאה בימות'],
  [/upload failed/, '', () => 'ההעלאה לימות נכשלה. בדוק את השלוחה ואת הטוקן'],
  [/youtube cookies/, 'לא הצלחתי להוריד מיוטיוב', () => 'העוגיות של יוטיוב פגו או נחסמו. צריך לייצא עוגיות חדשות'],
  [/youtube no cookies/, 'לא הצלחתי להוריד מיוטיוב', () => 'חסרות עוגיות של יוטיוב. צריך להעלות קובץ עוגיות'],
  [
    /Sign in to confirm|not a bot|--cookies|cookies/i,
    'לא הצלחתי להוריד מיוטיוב',
    () => 'יוטיוב חוסם את השרת. צריך עוגיות חדשות'
  ],
  [/too large|max-filesize/i, 'הקובץ גדול מדי', () => 'הקובץ גדול מדי. בדוק את המגבלות בהגדרות'],
  [
    /ffmpeg timed out/i,
    'ההמרה לקחה יותר מדי זמן',
    () => 'ההמרה של האודיו לקחה יותר מדי זמן. הקובץ ארוך או גדול או שהשרת חלש'
  ],
  [/ffmpeg exit \d+/i, 'לא הצלחתי להמיר את הקובץ', () => 'ffmpeg נכשל בהמרה. הקובץ פגום או לא נתמך'],
  [/ffmpeg/i, '', () => 'ffmpeg לא זמין בשרת'],
  [/youtube/i, 'לא הצלחתי להוריד מיוטיוב', () => 'ההורדה מיוטיוב נכשלה'],
  [
    /Gmail API has not been used|Sheets API|Drive API has not been used|SERVICE_DISABLED/i,
    '',
    () => 'ה-API של גוגל לא מופעל בפרויקט'
  ],
  [
    /unauthorized_client|invalid_client|invalid_grant|drive auth/i,
    '',
    () => 'ההרשאה לגוגל לא תקינה. צריך להפיק Refresh Token חדש'
  ],
  [
    /(gmail|drive|sheet)[ \w]* (401|403)|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient authentication scopes/i,
    '',
    () => 'חסרה הרשאה בגוגל לשירות הזה'
  ],
  [/groq[\w ]*(401|403)/i, '', (m, e) => 'מפתח Groq לא תקין' + tagsOf(e)],
  [/groq[\w ]*429/i, 'החיפוש באינטרנט עמוס כרגע', (m, e) => 'מכסת Groq נגמרה' + tagsOf(e)],
  [/GROQ_API_KEYS is empty/i, '', () => 'חסרים מפתחות Groq בהגדרות של השרת'],
  [/jamendo/i, 'החיפוש לא זמין כרגע', () => 'החיפוש ב Jamendo נכשל. בדוק את מזהה הלקוח של Jamendo'],
  [/groq|search unavailable/i, 'החיפוש באינטרנט לא זמין כרגע', () => 'החיפוש באינטרנט נכשל'],
  [
    /media download \d+|no playable file found/i,
    'לא הצלחתי להשיג את הקובץ',
    () => 'הורדת הקובץ מהאינטרנט נכשלה או שלא נמצא קובץ שאפשר להשמיע'
  ],
  [
    /before initialization|is not defined|is not a function|Cannot read propert|Cannot access/i,
    '',
    () => 'באג בקוד של השרת. פרטים בלוג ברנדר'
  ],
  [/ENOSPC/, '', () => 'אין מקום פנוי בדיסק של השרת'],
  [/ENOENT/, '', () => 'חסרה תוכנה בשרת. yt-dlp לא נמצא'],
  [/gemini[\w.-]* 400/i, '', () => 'ג׳מיני דחה את הבקשה'],
  [
    /fetch failed|ENOTFOUND|ECONNRESET|ECONNREFUSED|EAI_AGAIN|network|socket/i,
    'יש בעיית רשת נסו שוב',
    () => 'בעיית רשת בשרת'
  ]
];
// ---- stage 3: notices that do not stop the work are said once per call (s.noticed) ----
const sessAls = new AsyncLocalStorage();
function softNote(key, text) {
  const s = sessAls.getStore();
  if (!s) return;
  if (!s.softQ) s.softQ = [];
  if (!s.softQ.some(x => x.key === key)) s.softQ.push({ key, text });
}
// ERR_REPEAT_HOURS (default 24): the same notice is spoken ONCE, not at the start of every answer. 0 = once until the server restarts.
const _erh = parseFloat(process.env.ERR_REPEAT_HOURS);
const ERR_REPEAT_MS = (isNaN(_erh) || _erh < 0 ? 24 : _erh) * 3600000;
const spokenAt = {};
function sayOnce(key) {
  const last = spokenAt[key];
  if (last && (ERR_REPEAT_MS === 0 || Date.now() - last < ERR_REPEAT_MS)) return false;
  spokenAt[key] = Date.now();
  return true;
}
// the spoken part (Yemot voice) that goes before the answer; a notice that was already said is not said again (for any caller)
function softPre(s) {
  if (!s || !s.softQ || !s.softQ.length) return '';
  const q = s.softQ.splice(0);
  if (!isAdmin(s)) return '';
  const fresh = q.filter(x => sayOnce('soft:' + x.key));
  return fresh.length ? 't-' + sp(fresh.map(x => x.text).join('. ')) + '.' : '';
}
PROBLEM_RULES.unshift(
  [
    /(gmail|drive|sheet)[ \w]* (403|429)[\s\S]*(rateLimit|userRateLimit|quota)/i,
    'גוגל עמוסה כרגע נסו שוב',
    () => 'מכסת הבקשות של גוגל נגמרה זמנית. צריך לחכות כמה דקות'
  ],
  [/(gmail|drive)[ \w]* 404/i, 'לא מצאתי את הקובץ או המייל', () => 'הקובץ או המייל לא נמצאו. אולי נמחקו'],
  [/sheet[ \w]* 404/i, '', () => 'הגיליון לא נמצא. בדוק את SHEET_ID ושהגיליון משותף לחשבון'],
  [
    /missing Google permission|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient authentication scopes|insufficientPermissions/i,
    '',
    () => 'חסרה הרשאה בגוגל. צריך להפיק Refresh Token חדש עם ההרשאות gmail.modify ו-drive ולעדכן אותו ב-Render'
  ],
  [
    /music key missing/i,
    'חסר מפתח ליצירת שירים',
    () => 'חסר מפתח ליצירת שירים. צריך להגדיר MUSIC_API_KEY בהגדרות של השרת'
  ],
  [
    /music[ \w]* (401|403)/i,
    'יצירת השירים לא זמינה',
    () => 'מפתח יצירת השירים לא תקין או שאין לו הרשאה. ייתכן שצריך להפעיל חיוב כי אין מסלול חינמי'
  ],
  [/music[ \w]* 429|music quota/i, 'יצירת השירים עמוסה כרגע', () => 'מכסת יצירת השירים נגמרה'],
  [/music blocked/i, 'לא ניתן ליצור את השיר הזה', () => 'הבקשה לשיר נחסמה במסנן הבטיחות'],
  [
    /music daily limit/i,
    'הגעת למגבלת השירים להיום',
    () => 'הגעת למגבלה היומית של יצירת שירים. אפשר להגדיל ב-MUSIC_DAILY_MAX'
  ],
  [/podcast/i, 'הפקת הפודקאסט נכשלה', () => 'הפקת הפודקאסט נכשלה']
);

function diagnose(e) {
  const m = String((e && (e.message || e)) || '') + (e && e.stderr ? ' ' + String(e.stderr).slice(-300) : '');
  const obj = e && typeof e === 'object' ? e : {};
  for (const [re, pub, adm] of PROBLEM_RULES) {
    if (re.test(m) || (obj.budget && re.source.startsWith('turn budget'))) {
      const a = adm(m, obj);
      return { pub: sp(pub || String(ERR)), adm: sp(a), admRaw: a };
    }
  }
  return { pub: sp(String(ERR)), adm: sp('תקלה לא מזוהה בשרת'), admRaw: 'תקלה לא מזוהה בשרת' };
}
// writes the cause (and what to fix) to the log; returns the diagnosis
function problemLog(where, e, s) {
  const d = diagnose(e);
  const tech = String((e && (e.message || e)) || '')
    .replace(/\s+/g, ' ')
    .slice(0, 160);
  const hn = hint(tech);
  console.error('[תקלה] ' + where + ': ' + d.admRaw + (hn ? '  ➜ ' + hn : '') + '  | ' + tech);
  ERR_LOG.unshift({ t: Date.now(), where, what: d.admRaw, fix: hn || '', tech });
  if (ERR_LOG.length > 100) ERR_LOG.length = 100;
  return d;
}
// the last 100 problems (newest first); shown by the page /errors (password SONGS_PASS)
const ERR_LOG = [];
// what to say to the caller: the owner hears the cause, others a short message
function problemSay(s, e, where) {
  const d = problemLog(where, e, s);
  return isAdmin(s) ? sp('הייתה תקלה ' + d.admRaw) : d.pub;
}
// a failing key is named in the log (number and last 4 characters), once in 5 minutes for the same problem
const keyNoteAt = {};
const keyTagOf = (pool, i) => (pool === 'tts' ? 'מפתח הקול ' : 'מפתח ג׳מיני ') + (i + 1);
function noteKey(tag, key, msg) {
  const k = tag + String(msg).slice(0, 40);
  if (Date.now() - (keyNoteAt[k] || 0) < 300000) return;
  keyNoteAt[k] = Date.now();
  const d = diagnose(new Error(String(msg)));
  console.error(
    '[מפתח] ' +
      tag +
      ' (…' +
      String(key).slice(-4) +
      '): ' +
      d.admRaw +
      '  | ' +
      String(msg).replace(/\s+/g, ' ').slice(0, 100)
  );
}

module.exports = {
  ADMIN_HINT,
  ADMIN_KEYS,
  ERR_LOG,
  ERR_SPEAK,
  diagnose,
  hint,
  isAdmin,
  keyTagOf,
  noteKey,
  problemLog,
  problemSay,
  sayOnce,
  sessAls,
  softNote,
  softPre,
  withHint
};
