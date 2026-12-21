// Shared settings read from the environment: API keys, models, Yemot token, Drive/Google switches.
const fs = require('fs');
const path = require('path');
const { mbLimit, minLimit, sp } = require('./util');

// ffmpeg comes from the ffmpeg-static package (no system install needed); without it only mp3/wav files can be played
const FFMPEG =
  process.env.FFMPEG_PATH ||
  (() => {
    try {
      return require('ffmpeg-static');
    } catch (e) {
      return null;
    }
  })();
const ROOT = path.join(__dirname, '..', '..'); // repository root (this file is in src/core/)

// two separate key pools: GEMINI_API_KEYS for transcription (audio understanding), GEMINI_TTS_KEYS for read-aloud
const keyList = v =>
  String(v || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
const KEYS = keyList(process.env.GEMINI_API_KEYS);
const TTS_KEYS = keyList(process.env.GEMINI_TTS_KEYS);
// web search through Groq (browser_search tool of the gpt-oss models); several keys can be given separated by commas
const GROQ_KEYS = keyList(process.env.GROQ_API_KEYS);
const GROQ_BASE = process.env.GROQ_BASE || 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODEL = process.env.GROQ_SEARCH_MODEL || 'openai/gpt-oss-120b';
const HAS_SEARCH = GROQ_KEYS.length > 0;
// Jamendo: free music API (full songs, free license); register at developer.jamendo.com for a client id
const JAMENDO_ID = String(process.env.JAMENDO_CLIENT_ID || '').trim();
const JAMENDO_BASE = process.env.JAMENDO_BASE || 'https://api.jamendo.com/v3.0';
// songs can be searched with Jamendo or, as a backup, with the web search of Groq
// YouTube: songs are searched and downloaded with yt-dlp (downloaded automatically by npm install); YOUTUBE=off disables it
const YTDLP = process.env.YTDLP_PATH || path.join(ROOT, 'bin', 'yt-dlp');
const HAS_YT =
  String(process.env.YOUTUBE || '')
    .trim()
    .toLowerCase() !== 'off' && fs.existsSync(YTDLP);
const HAS_FOUND = !!JAMENDO_ID || HAS_SEARCH || HAS_YT;
// ---------- Google Drive: "save this to my Drive" uploads the YouTube video as MP4 ----------
// OAuth of your own Google account (a service account has no storage of its own in a personal Drive):
// GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET + GOOGLE_REFRESH_TOKEN (scope drive.file is enough)
// DRIVE_FOLDER_ID (optional): a folder id; with the drive.file scope only a folder created by this app works,
// so when it is empty the app creates and reuses a folder named DRIVE_FOLDER_NAME (default "YouTube")
const G_ID = String(process.env.GOOGLE_CLIENT_ID || '').trim();
const G_SECRET = String(process.env.GOOGLE_CLIENT_SECRET || '').trim();
const G_REFRESH = String(process.env.GOOGLE_REFRESH_TOKEN || '').trim();
const DRIVE_FOLDER_ID = String(process.env.DRIVE_FOLDER_ID || '').trim();
const DRIVE_FOLDER_NAME = String(process.env.DRIVE_FOLDER_NAME || '').trim() || 'YouTube';
const DRIVE_MAX_HEIGHT = parseInt(process.env.DRIVE_MAX_HEIGHT, 10) || 720;
const DRIVE_MAX_BYTES = mbLimit(process.env.DRIVE_MAX_MB);
const DRIVE_DL_MS = (parseInt(process.env.DRIVE_DL_MIN, 10) || 360) * 60000; // 6 hours: practically no time limit
const DRIVE_OAUTH = process.env.DRIVE_OAUTH_URL || 'https://oauth2.googleapis.com/token';
const DRIVE_API = process.env.DRIVE_API_URL || 'https://www.googleapis.com/drive/v3/';
const DRIVE_UPLOAD = process.env.DRIVE_UPLOAD_URL || 'https://www.googleapis.com/upload/drive/v3/files';
const HAS_DRIVE =
  !!(G_ID && G_SECRET && G_REFRESH) &&
  HAS_YT &&
  String(process.env.DRIVE || '')
    .trim()
    .toLowerCase() !== 'off';
const DRIVE_HINT =
  ' יש לך כלי save_to_drive שמעלה סרטון מיוטיוב לדרייב של המשתמש בפורמט MP4, וכלי drive_status שמדווח אם ההעלאות הסתיימו. אחרי שמושמע שיר מיוטיוב נשמעת למשתמש השאלה להעלות לדרייב. הפעל save_to_drive אך ורק אם המשתמש אישר את השאלה הזאת או ביקש במפורש לשמור, להעלות או לשלוח לדרייב. אם הוא ביקש תוצאה מסוימת מהרשימה האחרונה, העבר את המספר שלה, ואם התכוון לשיר שהושמע הרגע, הפעל בלי מספר. אם הוא ביקש לשמור לדרייב משהו בשמו ועוד לא חיפשת אותו, הפעל קודם search_media, ואם התוצאה הראשונה מתאימה בבירור הפעל save_to_drive עם המספר 1. אחרי שהפעלת save_to_drive ענה במילה אחת בלבד: מעלה. כשהוא שואל אם ההעלאה הסתיימה הפעל drive_status. אל תקריא כתובות.';
const TEXT_MODEL = String(process.env.TEXT_MODEL || '').trim() || 'gemini-3.6-flash';
// backup text model, used when the main one is overloaded (503/429/5xx); set TEXT_MODEL_FALLBACK to change it or to "none" to disable
const TEXT_FALLBACK_RAW = String(process.env.TEXT_MODEL_FALLBACK || '').trim() || 'gemini-3.6-flash';
const TEXT_FALLBACK = TEXT_FALLBACK_RAW === 'none' || TEXT_FALLBACK_RAW === TEXT_MODEL ? '' : TEXT_FALLBACK_RAW;
// TTS_MODEL can hold several models separated by commas: when one runs out of quota the next one is used
const TTS_LIST = String(process.env.TTS_MODEL || 'gemini-3.8-flash-tts')
  .split(',')
  .map(x => x.trim())
  .filter(Boolean);
const TTS_MODEL = TTS_LIST[0];
const VOICE = process.env.VOICE || 'Kore';
const EXT = (process.env.EXT_PATH || '1').replace(/^\/+|\/+$/g, '');
const RAW_TOKEN =
  process.env.YEMOT_TOKEN ||
  (process.env.YEMOT_API_USERNAME && process.env.YEMOT_API_PASSWORD
    ? process.env.YEMOT_API_USERNAME + ':' + process.env.YEMOT_API_PASSWORD
    : '');
const YM = process.env.YEMOT_BASE || 'https://www.call2all.co.il/ym/api/';
const GBASE = process.env.GEMINI_BASE || 'https://generativelanguage.googleapis.com/v1beta/models/';
const BUDGET = Number(process.env.TURN_BUDGET_MS) || 80000;
const REC_MAX = String(parseInt(process.env.REC_MAX, 10) || 30);
const MEDIA_MAX_SEC = minLimit(process.env.MEDIA_MAX_MIN);
const MEDIA_MAX_BYTES = mbLimit(process.env.MEDIA_MAX_MB);
const MEDIA_PREP_MS = Number(process.env.MEDIA_PREP_MS) || 21600000; // 6 hours: practically no time limit
// detailed answers like Gemini: whatever MAX_WORDS says, the limit is never lower than 500 words
const MAXW = Math.min(1000, Math.max(500, parseInt(process.env.MAX_WORDS, 10) || 700));
const EXTRA = String(process.env.EXTRA_INSTRUCTION || '')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, 2000);
const AGAIN = sp('לא שמעתי שאל שוב');
const ERR = sp('הייתה תקלה נסו שוב');

// ---------- personal access: Drive files and Gmail, unlocked by a PIN typed on the phone ----------
// Needs: PERSONAL_PIN (4 digits or more), PERSONAL_PHONES (the caller numbers that are asked for the PIN) and a Google token
// with the scopes gmail.modify, drive and spreadsheets. A caller that is not in PERSONAL_PHONES, or that skips the PIN, gets the normal assistant.
const PERSONAL_ON =
  String(process.env.PERSONAL || '')
    .trim()
    .toLowerCase() !== 'off';
const PERSONAL_PIN = String(process.env.PERSONAL_PIN || '').replace(/\D/g, '');
const phoneKey = p =>
  String(p || '')
    .replace(/\D/g, '')
    .slice(-9);
const PERSONAL_PHONES = String(process.env.PERSONAL_PHONES || '')
  .split(/[\s,;]+/)
  .map(phoneKey)
  .filter(x => x.length >= 7);
const HAS_GOOGLE = !!(G_ID && G_SECRET && G_REFRESH);
const HAS_PERSONAL = PERSONAL_ON && HAS_GOOGLE && PERSONAL_PIN.length >= 4 && PERSONAL_PHONES.length > 0;

module.exports = {
  AGAIN,
  BUDGET,
  DRIVE_API,
  DRIVE_DL_MS,
  DRIVE_FOLDER_ID,
  DRIVE_FOLDER_NAME,
  DRIVE_HINT,
  DRIVE_MAX_BYTES,
  DRIVE_MAX_HEIGHT,
  DRIVE_OAUTH,
  DRIVE_UPLOAD,
  ERR,
  EXT,
  EXTRA,
  FFMPEG,
  GBASE,
  GROQ_BASE,
  GROQ_KEYS,
  GROQ_MODEL,
  G_ID,
  G_REFRESH,
  G_SECRET,
  HAS_DRIVE,
  HAS_FOUND,
  HAS_GOOGLE,
  HAS_PERSONAL,
  HAS_SEARCH,
  HAS_YT,
  JAMENDO_BASE,
  JAMENDO_ID,
  KEYS,
  MAXW,
  MEDIA_MAX_BYTES,
  MEDIA_MAX_SEC,
  MEDIA_PREP_MS,
  PERSONAL_ON,
  PERSONAL_PHONES,
  PERSONAL_PIN,
  RAW_TOKEN,
  REC_MAX,
  ROOT,
  TEXT_FALLBACK,
  TEXT_MODEL,
  TTS_KEYS,
  TTS_LIST,
  TTS_MODEL,
  VOICE,
  YM,
  YTDLP,
  phoneKey
};
