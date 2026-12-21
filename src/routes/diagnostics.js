// Health, /errors, /selftest, /record and the YouTube cookie check.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const execFileP = require('util').promisify(require('child_process').execFile);
const browserLive = require('../browser/chrome');
const { safeEq } = require('../core/util');
const {
  DRIVE_API,
  EXT,
  FFMPEG,
  GROQ_KEYS,
  HAS_DRIVE,
  HAS_GOOGLE,
  HAS_YT,
  JAMENDO_ID,
  KEYS,
  RAW_TOKEN,
  TEXT_MODEL,
  TTS_KEYS,
  TTS_MODEL,
  YM
} = require('../core/config');
const { ERR_LOG, diagnose, hint } = require('../core/diagnostics');
const { EXTP, TOKEN, del, downloadText, http, upload, uploadText, yp } = require('../yemot/client');
const { THINK, textGen, thinkIdx } = require('../ai/gemini');
const { HD } = require('../call/history');
const { tts, wav } = require('../ai/tts');
const { ytCookieStatus, ytDownload, ytSearch } = require('../media/youtube');
const { driveFolder, driveToken } = require('../google/drive');
const { GMAIL_API, gJson } = require('../google/core');
const { HAS_SHEET, SHEET_ID, cell, googleSheetsState, sheetMeta, sheetRows } = require('../google/sheets');
const { googleHealthWatch } = require('../google/personal');
const { groqSearch } = require('../ai/groq');
const { HAS_MEDIA, MEDIA, jamendoSearch } = require('../media/found');
const { SD, SONGS_PASS, songList } = require('../media/songs');
const { checkKeys } = require('../core/startup-checks');
const { greetOk } = require('./yemot');

// asks Gemini to read the given text aloud and stores it as a file in the given extension
// dir is an extension number such as 5 or 5/2, or empty for the main menu of the line; file is the name without .wav
let lastRec = 0;

// quick end to end check of the whole chain, without a phone call
let lastTest = 0;

function mount(app) {
  // Private, read-only diagnostic: never returns cookie values or file contents.
  app.get('/admin/youtube-cookie-check', (req, res) => {
    const expected = Buffer.from(String(process.env.ADMIN_TOKEN || ''));
    const supplied = Buffer.from(String(req.get('x-admin-token') || ''));
    if (!expected.length || expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
      return res.status(403).json({ ok: false, error: 'forbidden' });
    }
    const browser = browserLive.status();
    const liveFile = browserLive.liveCookieFile();
    const cookie = ytCookieStatus();
    res.json({
      checkedAt: new Date().toISOString(),
      ytDlpInstalled: HAS_YT,
      chromeAvailable: !!browser.available,
      chromeRunning: !!browser.running,
      googleLoggedIn: browser.loggedIn === true,
      lastCookieExport: browser.lastExport,
      cookieSource: liveFile ? 'live-chrome' : cookie.ok ? 'fallback-secret-file-or-env' : 'none',
      cookiesUsableByYtDlp: !!cookie.ok,
      cookieCheck: cookie.text
    });
  });

  app.get('/', (q, r) => {
    r.set('Access-Control-Allow-Origin', '*');
    r.send('ok');
  });
  app.post('/record', async (req, res) => {
    res.set('Access-Control-Allow-Origin', '*').type('text/plain; charset=utf-8');
    try {
      if (!RAW_TOKEN || !safeEq((req.body || {}).token || '', RAW_TOKEN))
        return res.send('ERR הטוקן לא תואם לטוקן ששמור בשירות');
      if (Date.now() - lastRec < 6000) return res.send('ERR חכו כמה שניות ונסו שוב');
      const dir = String(req.body.dir || '').replace(/^\/+|\/+$/g, '');
      const file = String(req.body.file || 'greet');
      if (dir && !/^[0-9]+(\/[0-9]+)*$/.test(dir)) return res.send('ERR מספר שלוחה לא תקין');
      if (!/^[A-Za-z0-9_]{1,20}$/.test(file)) return res.send('ERR שם קובץ לא תקין');
      const text = String(req.body.text || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 600);
      if (!text) return res.send('ERR הטקסט ריק');
      lastRec = Date.now();
      const d = dir ? '/' + dir : '';
      const deadline = Date.now() + 80000;
      const pcm = await tts(text, deadline);
      await upload(file, pcm, deadline, d);
      if (file === 'greet') greetOk[d] = true;
      res.send(
        'OK ההקלטה נוצרה על ידי ג׳מיני והועלתה אל ' +
          (dir ? 'שלוחה ' + dir : 'השלוחה הראשית') +
          ' בשם ' +
          file +
          '.wav (' +
          Math.round(pcm.length / 1024) +
          'KB)'
      );
    } catch (e) {
      res.send('ERR ' + String(e.message).slice(0, 200));
    }
  });
  // the last problems with time, place, cause and what to fix: /errors?pass=<SONGS_PASS> (or the header x-songs-pass)
  app.get('/errors', (req, res) => {
    res.set('Access-Control-Allow-Origin', '*').type('text/plain; charset=utf-8');
    if (!SONGS_PASS || !safeEq(String(req.query.pass || req.get('x-songs-pass') || ''), SONGS_PASS))
      return res.status(403).send('סיסמה שגויה או שלא הוגדרה SONGS_PASS');
    const fmt = t =>
      new Intl.DateTimeFormat('he-IL', {
        timeZone: 'Asia/Jerusalem',
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      }).format(new Date(t));
    if (!ERR_LOG.length) return res.send('אין תקלות שנרשמו מאז שהשרת עלה');
    res.send(
      ERR_LOG.map(
        x => fmt(x.t) + '  ' + x.where + ': ' + x.what + (x.fix ? '\n    ➜ ' + x.fix : '') + '\n    | ' + x.tech
      ).join('\n\n')
    );
  });
  app.get('/selftest', async (req, res) => {
    res.set('Access-Control-Allow-Origin', '*').type('text/plain; charset=utf-8');
    if (Date.now() - lastTest < 20000) return res.send('ERR נבדק הרגע, חכו 20 שניות ונסו שוב');
    lastTest = Date.now();
    const out = [];
    const deadline = Date.now() + 90000;
    const step = async (name, fn) => {
      try {
        out.push('OK  ' + name + ((await fn()) || ''));
      } catch (e) {
        out.push('ERR ' + name + ': ' + String(e.message).slice(0, 220));
      }
    };
    const silent = wav(Buffer.alloc(3200), 8000);

    await step('מפתחות ומודלים: בדיקה אחד אחד', async () => {
      const r = await checkKeys();
      r.forEach(x => out.push((x.ok ? 'OK  ' : 'ERR ') + '  ' + x.line));
      const bad = r.filter(x => !x.ok).length;
      if (bad) throw new Error(bad + ' בעיות, הפירוט בשורות שלמעלה');
      return ' (' + r.length + ')';
    });
    await step('מפתחות ג׳מיני לתמלול', async () => {
      if (!KEYS.length) throw new Error('GEMINI_API_KEYS ריק');
      return ' (' + KEYS.length + ')';
    });
    if (HAS_GOOGLE)
      await step('גוגל: ג׳ימייל, דרייב' + (SHEET_ID ? ' ושיטס' : ''), async () => {
        const r = await googleHealthWatch(false);
        const bad = r.filter(x => !x.ok);
        bad.forEach(x =>
          out.push(
            'ERR   ' +
              x.name +
              ': ' +
              diagnose(x.err).admRaw +
              (hint(String(x.err.message)) ? '  ➜ ' + hint(String(x.err.message)) : '')
          )
        );
        if (bad.length) throw new Error(bad.length + ' שירותים לא עובדים, הפירוט בשורות שלמעלה');
        return ' (' + r.length + ')';
      });
    await step('מפתחות ג׳מיני להקראה', async () => {
      if (!TTS_KEYS.length) throw new Error('GEMINI_TTS_KEYS ריק');
      return ' (' + TTS_KEYS.length + ')';
    });
    if (GROQ_KEYS.length)
      await step('חיפוש Groq (' + GROQ_KEYS.length + ' מפתחות)', async () => {
        const r = await groqSearch('weather today', '', deadline);
        if (r.error) throw new Error(r.error);
        return ' (' + String(r.answer || '').length + ' תווים)';
      });
    if (HAS_YT)
      await step('יוטיוב: חיפוש והורדה', async () => {
        const found = await ytSearch('ניגון חסידי', deadline);
        if (!found.length) throw new Error('החיפוש לא החזיר תוצאות');
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yttest-'));
        try {
          const f = await ytDownload(found[0].url, dir, Date.now() + 70000);
          return ' (' + Math.round(fs.statSync(f).size / 1024) + ' KB)';
        } finally {
          fs.rm(dir, { recursive: true, force: true }, () => {});
        }
      });
    if (HAS_DRIVE)
      await step('Google Drive: התחברות ותיקיה', async () => {
        const tok = await driveToken();
        const r = await fetch(DRIVE_API + 'about?fields=user(emailAddress)', {
          headers: { Authorization: 'Bearer ' + tok },
          signal: AbortSignal.timeout(15000)
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(JSON.stringify(j).slice(0, 180));
        if (!FFMPEG) throw new Error('אין ffmpeg: אי אפשר להכין MP4');
        const f = await driveFolder();
        return ' (' + ((j.user || {}).emailAddress || '') + ', תיקיה ' + f.slice(0, 8) + '…)';
      });
    if (HAS_SHEET)
      await step('Google Sheets: קריאה מהגיליון', async () => {
        await sheetMeta();
        const rows = await sheetRows();
        return (
          ' (לשונית ' +
          googleSheetsState.sheetTab +
          ', ' +
          rows.filter(r => r && cell(r[0])).length +
          ' שורות עם קישור)'
        );
      });
    if (HAS_GOOGLE && (process.env.PERSONAL_PIN || process.env.PERSONAL_PHONES)) {
      await step('Gmail: קריאה (הרשאת gmail.modify)', async () => {
        const j = await gJson('gmail search', GMAIL_API + 'profile', deadline);
        return (
          ' (' +
          String(j.emailAddress || '').replace(/^(.).*(@.*)$/, '$1***$2') +
          ', ' +
          (j.messagesTotal || 0) +
          ' מיילים)'
        );
      });
      await step('Drive: חיפוש בקבצים (הרשאת drive)', async () => {
        const j = await gJson('drive search', DRIVE_API + 'files?pageSize=1&fields=files(id)', deadline);
        return ' (' + ((j.files || []).length ? 'יש קבצים' : 'אין קבצים') + ')';
      });
    }
    await step('טוקן ימות', async () => {
      if (!RAW_TOKEN || /undefined/.test(RAW_TOKEN)) throw new Error('YEMOT_TOKEN ריק');
    });
    await step('ימות: קריאת השלוחה ' + EXT, async () => {
      const r = await http(
        YM + 'GetIVR2Dir?token=' + encodeURIComponent(TOKEN) + '&path=' + encodeURIComponent('ivr2:' + EXTP),
        {},
        10000,
        deadline
      );
      const j = await r.json().catch(() => ({}));
      if (j.responseStatus !== 'OK') throw new Error(JSON.stringify(j).slice(0, 180));
    });
    if (HD)
      await step('ימות: קריאת שלוחת ההיסטוריה ' + HD, async () => {
        const r = await http(
          YM + 'GetIVR2Dir?token=' + encodeURIComponent(TOKEN) + '&path=' + encodeURIComponent('ivr2:' + HD),
          {},
          10000,
          deadline
        );
        const j = await r.json().catch(() => ({}));
        if (j.responseStatus !== 'OK') throw new Error(JSON.stringify(j).slice(0, 180));
      });
    if (SD)
      await step('ימות: קריאת תקיית השירים ' + SD, async () => {
        const l = await songList(deadline);
        const n = [...l.tracks.values()].length;
        if (!FFMPEG) throw new Error('אין ffmpeg: אי אפשר לחתוך שירים');
        await execFileP(FFMPEG, ['-version'], { timeout: 8000 });
        return (
          ' (' +
          n +
          ' שירים, ' +
          l.raw.length +
          ' קבצים שממתינים לחיתוך' +
          (SONGS_PASS ? '' : ', SONGS_PASS לא הוגדר: דף ההעלאה חסום') +
          ')'
        );
      });
    if (JAMENDO_ID)
      await step('Jamendo (חיפוש שירים)', async () => {
        const r = await jamendoSearch({}, '', 'new', deadline);
        if (!r.length) throw new Error('לא חזרו שירים: בדקו את JAMENDO_CLIENT_ID');
        return ' (' + r.length + ' תוצאות)';
      });
    if (HAS_MEDIA)
      await step('קבצי שמע להשמעה (' + MEDIA.length + ')', async () => {
        if (!FFMPEG) return ' (ללא ffmpeg: יושמעו רק קבצי mp3 ו-wav)';
        await execFileP(FFMPEG, ['-version'], { timeout: 8000 });
      });
    await step('ימות: העלאה ומחיקה של קובץ', async () => {
      await upload('selftest', silent, deadline);
      const r = await http(
        YM +
          'FileAction?token=' +
          encodeURIComponent(TOKEN) +
          '&action=delete&what=' +
          encodeURIComponent(yp('selftest')),
        {},
        8000,
        deadline
      );
      const j = await r.json().catch(() => ({}));
      if (j.responseStatus !== 'OK') throw new Error('מחיקה: ' + JSON.stringify(j).slice(0, 150));
    });
    if (HD)
      await step('ימות: שמירת טקסט להיסטוריה (שאלות מוקלדות)', async () => {
        await uploadText('selftesttxt', 'בדיקה', deadline, HD);
        const t = await downloadText('selftesttxt', deadline, HD);
        del('selftesttxt.txt', HD);
        if (t.trim() !== 'בדיקה') throw new Error('הטקסט שחזר שונה: ' + t.slice(0, 40));
      });
    await step('ג׳מיני ' + TEXT_MODEL + ' (קלט אודיו)', async () => {
      const a = await textGen(
        {
          contents: [
            {
              role: 'user',
              parts: [
                { inlineData: { mimeType: 'audio/wav', data: silent.toString('base64') } },
                { text: 'ענה במילה אחת' }
              ]
            }
          ]
        },
        deadline
      );
      if (!((a.candidates || [])[0] || {}).content) throw new Error('תשובה ריקה');
      return ' (thinking: ' + (THINK[thinkIdx[TEXT_MODEL] || 0] || 'ברירת מחדל') + ')';
    });
    await step('ג׳מיני ' + TTS_MODEL + ' (קול)', async () => {
      const p = await tts('בדיקה', deadline);
      return ' (' + Math.round(p.length / 1024) + 'KB)';
    });
    res.send(out.join('\n'));
  });
}

module.exports = { mount };
