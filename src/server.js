// Entry point: Express app, routes, error handlers, start-up.
const express = require('express');
const browserLive = require('./browser/chrome');
const web = require('./browser/webbrowse');
const { RULES } = require('./safety/filters');
const { isBudget } = require('./core/util');
const {
  EXT,
  FFMPEG,
  GROQ_KEYS,
  HAS_YT,
  HAS_GOOGLE,
  HAS_PERSONAL,
  JAMENDO_ID,
  KEYS,
  TEXT_FALLBACK,
  TEXT_MODEL,
  TTS_KEYS,
  TTS_LIST,
  YTDLP
} = require('./core/config');
const { ADMIN_KEYS, ERR_SPEAK, problemLog, problemSay } = require('./core/diagnostics');
const { textGen } = require('./ai/gemini');
const { HD, TITLES_ON } = require('./call/history');
const { announce } = require('./core/status');
const { ytArgs } = require('./media/youtube');
const { driveStartupCheck, driveWhyOff } = require('./google/drive');
const { HAS_PODCAST } = require('./generate/podcast');
const { MUSIC_KEY, MUSIC_ON, MUSIC_PROV } = require('./generate/music');
const { PLAYER_ON } = require('./media/player');
const { HAS_SHEET, PROG_COL, SHEET_ID, SHEET_POLL_MS, sheetStart } = require('./google/sheets');
const { googleHealthWatch, personalStartupCheck } = require('./google/personal');
const { gJson, gJsonReq, summarizeText, needScope } = require('./google/core');
const agentTasks = require('./google/agent-tasks');
const { startFound } = require('./media/found');
const { SD } = require('./media/songs');
const { configCheck, keysStartupCheck, keysWatch } = require('./core/startup-checks');

const app = express();
app.use(express.urlencoded({ extended: true }));

// routes: each module registers its own paths
require('./routes/diagnostics').mount(app);
require('./routes/songs').mount(app);
require('./routes/yemot').mount(app);
require('./routes/history').mount(app);

web.init({ textGen, isBudget, announce, startFound, RULES, yt: { has: HAS_YT, path: YTDLP, args: () => ytArgs() } });
browserLive.attach(app);
app.use((err, req, res, next) => {
  console.error('express', err && err.message);
  if (!res.headersSent) res.type('text/plain').send('id_list_message=t-' + problemSay(undefined, err, 'express'));
});
process.on('unhandledRejection', e => {
  console.error('unhandledRejection', e && e.message);
  problemLog('שגיאה לא מטופלת', e);
});
process.on('uncaughtException', e => {
  console.error('uncaughtException', e && e.message);
  try {
    problemLog('קריסה בלתי צפויה', e);
  } catch (x) {}
});

app.listen(process.env.PORT || 3000, () => {
  console.log('kav-ai up');
  browserLive.start();
  // one-time configuration report (no secrets are printed)
  const on = x => (x ? 'כן' : 'לא');
  console.log(
    '[diag] הגדרות: gemini-keys ' +
      KEYS.length +
      ', tts-keys ' +
      TTS_KEYS.length +
      ', groq ' +
      GROQ_KEYS.length +
      ', yt-dlp ' +
      on(HAS_YT) +
      ', ffmpeg ' +
      on(FFMPEG) +
      ', jamendo ' +
      on(JAMENDO_ID)
  );
  console.log(
    '[diag] מודלים: text ' +
      TEXT_MODEL +
      (TEXT_FALLBACK ? ' (גיבוי ' + TEXT_FALLBACK + ')' : '') +
      ', tts ' +
      TTS_LIST.join(' , ')
  );
  console.log(
    '[diag] שלוחות: ראשית ' +
      EXT +
      ', היסטוריה ' +
      (HD || 'לא מוגדרת') +
      ', שירים ' +
      (SD || 'לא מוגדרת') +
      (process.env.SONGS_EXT ? '' : ' (ברירת מחדל: SONGS_EXT לא הוגדר)')
  );
  console.log(
    '[diag] הקראת תקלות: ' +
      (ERR_SPEAK === 'all'
        ? 'לכל המתקשרים'
        : ERR_SPEAK === 'off'
          ? 'כבויה'
          : 'רק לבעלים (' + ADMIN_KEYS.length + ' מספרים)') +
      ', וכל תקלה נרשמת בלוג בשורת [תקלה]'
  );
  console.log(
    '[diag] גיליון: ' +
      (SHEET_ID
        ? HAS_SHEET
          ? 'מוגדר (' + SHEET_ID.length + ' תווים), בדיקה כל ' + Math.round(SHEET_POLL_MS / 1000) + ' שניות'
          : 'SHEET_ID מוגדר אבל הדרייב כבוי: ' + driveWhyOff()
        : 'לא מוגדר (SHEET_ID)')
  );
  console.log(
    '[diag] הרחבות: שליטה בהשמעה ' +
      (PLAYER_ON ? 'פעילה' : 'כבויה') +
      ', פודקאסט ' +
      (HAS_PODCAST ? 'פעיל' : 'כבוי') +
      ', יצירת שירים ' +
      (!MUSIC_ON ? 'כבויה' : MUSIC_KEY ? 'פעילה (' + MUSIC_PROV.model + ')' : 'חסר MUSIC_API_KEY') +
      ', כותרות להיסטוריה ' +
      (TITLES_ON && HD ? 'פעילות' : 'כבויות') +
      ', עמודת התקדמות בגיליון ' +
      PROG_COL
  );
  setTimeout(async () => {
    try {
      await driveStartupCheck();
    } catch (e) {
      console.error('[diag] drive check crashed:', e && e.message);
    }
    await personalStartupCheck().catch(e => console.error('[diag] personal check crashed:', e && e.message));
    if (HAS_GOOGLE && HAS_PERSONAL) {
      const taskScope = needScope('משימות רקע', ['tasks']);
      const mailScope = needScope('שליחת התראות במייל', ['gmail.send', 'mail.google.com']);
      if (!taskScope) {
        agentTasks.start({ core: { gJson, gJsonReq }, summarizeText });
        if (mailScope) console.warn('[agent-tasks] שיחות טלפון מתוזמנות זמינות; משימות מייל כבויות עד הוספת הרשאת Gmail send');
      } else {
        console.warn('[agent-tasks] לא הופעל: חסרה הרשאת Google Tasks בטוקן');
      }
    }
    await googleHealthWatch(true).catch(e => console.error('[diag] google check crashed:', e && e.message));
    const gmin = process.env.GOOGLE_CHECK_MIN === undefined ? 60 : parseInt(process.env.GOOGLE_CHECK_MIN, 10);
    if (gmin > 0) setInterval(() => googleHealthWatch(false).catch(() => {}), gmin * 60000).unref();
    await keysStartupCheck().catch(e => console.error('[diag] key check crashed:', e && e.message));
    configCheck();
    keysWatch();
    if (HAS_SHEET) sheetStart();
  }, 3000);
});
