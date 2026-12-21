// Google Sheets queue: rows with YouTube links are downloaded to Drive, progress is written back.
const { HAS_DRIVE } = require('../core/config');
const { hint, withHint } = require('../core/diagnostics');
const { driveJobs, newJob } = require('../media/progress');
const { DRIVE_PARALLEL, driveToken, googleDriveState, saveToDrive } = require('./drive');

// ---------- Google Sheets queue ----------
// A sheet with a header row: A = YouTube link, B = approval (checkbox), C = Drive link (written by the server), D = status.
// A row is picked up when A holds a YouTube link, B is approved, and C and D are empty.
// To try a failed row again, clear its D cell.
const SHEET_ID = String(process.env.SHEET_ID || '').trim();
const SHEET_TAB_ENV = String(process.env.SHEET_TAB || '').trim();
// a row that was cut in the middle by a server restart is started again at most SHEET_MAX_TRIES times in total, then marked as failed (breaks restart loops)
const SHEET_MAX_TRIES = Math.max(1, parseInt(process.env.SHEET_MAX_TRIES, 10) || 2);
const triesOf = x => {
  const m = /(?:🔁|ניסיון)\s*(\d+)/.exec(String(x || ''));
  return m ? parseInt(m[1], 10) : 0;
};
const SHEET_POLL_MS = Math.max(10, parseInt(process.env.SHEET_POLL_SEC, 10) || 30) * 1000;
const SHEETS_API = process.env.SHEETS_API_URL || 'https://sheets.googleapis.com/v4/spreadsheets/';
const HAS_SHEET = HAS_DRIVE && !!SHEET_ID;
const googleSheetsState = { sheetTab: '' };
let sheetTabId = 0;
const sheetBusy = new Set();
let sheetPolling = false,
  sheetLastErr = '';
const isYtUrl = u => /^https?:\/\/((www|m|music)\.)?(youtube\.com|youtu\.be)\//i.test(u);
const isApproved = v => v === true || /^(true|כן|yes|y|v|✓|✔|1)$/i.test(String(v == null ? '' : v).trim());
const cell = v => String(v == null ? '' : v).trim();

async function sheetApi(kind, method, pathAndQuery, body) {
  const tok = await driveToken();
  const r = await fetch(SHEETS_API + SHEET_ID + pathAndQuery, {
    method,
    headers: Object.assign({ Authorization: 'Bearer ' + tok }, body ? { 'Content-Type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000)
  });
  const t = await r.text();
  if (!r.ok) throw new Error('sheet ' + kind + ' ' + r.status + ' ' + t.replace(/\s+/g, ' ').slice(0, 200));
  try {
    return JSON.parse(t);
  } catch (e) {
    return {};
  }
}
// finds the tab (SHEET_TAB, or the first one)
async function sheetMeta() {
  const j = await sheetApi('meta', 'GET', '?fields=sheets(properties(sheetId,title))');
  const list = (j.sheets || []).map(x => x.properties || {});
  const p = SHEET_TAB_ENV ? list.find(x => x.title === SHEET_TAB_ENV) : list[0];
  if (!p) throw new Error('sheet tab לא נמצאה לשונית' + (SHEET_TAB_ENV ? ' בשם ' + SHEET_TAB_ENV : ''));
  googleSheetsState.sheetTab = p.title;
  sheetTabId = p.sheetId || 0;
}
const sheetRng = a => encodeURIComponent("'" + googleSheetsState.sheetTab.replace(/'/g, "''") + "'!" + a);
async function sheetRows() {
  const j = await sheetApi('read', 'GET', '/values/' + sheetRng('A2:D1000') + '?valueRenderOption=UNFORMATTED_VALUE');
  return j.values || [];
}
// stage 8: the progress column of the Sheet (SHEET_PROGRESS_COL, default E; it must be after D, the columns A-D belong to the queue)
const PROG_COL = (() => {
  const c = String(process.env.SHEET_PROGRESS_COL || 'E')
    .trim()
    .toUpperCase();
  return /^[A-Z]{1,2}$/.test(c) && (c.length > 1 || c > 'D') ? c : 'E';
})();
const PROG_SEC = Math.max(2, Number(process.env.SHEET_PROGRESS_SEC) || 6) * 1000;
const PROG_STEP = Math.max(1, parseInt(process.env.SHEET_PROGRESS_STEP, 10) || 1);
const sheetPutProg = (row, v) =>
  sheetApi('write', 'PUT', '/values/' + sheetRng(PROG_COL + row) + '?valueInputOption=USER_ENTERED', { values: [[v]] });
const sheetPut = (row, vals) =>
  sheetApi('write', 'PUT', '/values/' + sheetRng('C' + row + ':D' + row) + '?valueInputOption=USER_ENTERED', {
    values: [vals]
  });
// rows can move when the user inserts or deletes rows: find where the link is now
async function sheetLocate(url, hint) {
  const j = await sheetApi('read', 'GET', '/values/' + sheetRng('A2:A1000') + '?valueRenderOption=UNFORMATTED_VALUE');
  const col = (j.values || []).map(x => cell(x && x[0]));
  if (col[hint - 2] === url) return hint;
  const i = col.indexOf(url);
  return i < 0 ? 0 : i + 2;
}
// header row and checkboxes in column B (set SHEET_CHECKBOXES=off to skip the checkboxes)
async function sheetSetup() {
  await sheetMeta();
  const h = await sheetApi('read', 'GET', '/values/' + sheetRng('A1:D1'));
  if (!(h.values && h.values[0] && h.values[0].some(x => cell(x)))) {
    await sheetApi('write', 'PUT', '/values/' + sheetRng('A1:D1') + '?valueInputOption=RAW', {
      values: [['קישור יוטיוב', 'אישור', 'קישור בדרייב', 'סטטוס']]
    });
    console.log('[sheet] נוספה שורת כותרות');
  }
  const phd = await sheetApi('read', 'GET', '/values/' + sheetRng(PROG_COL + '1'));
  if (!(phd.values && phd.values[0] && cell(phd.values[0][0]))) {
    await sheetApi('write', 'PUT', '/values/' + sheetRng(PROG_COL + '1') + '?valueInputOption=RAW', {
      values: [['התקדמות']]
    });
    console.log('[sheet] נוספה עמודת התקדמות ' + PROG_COL);
  }
  if (
    String(process.env.SHEET_CHECKBOXES || '')
      .trim()
      .toLowerCase() !== 'off'
  ) {
    await sheetApi('setup', 'POST', ':batchUpdate', {
      requests: [
        {
          setDataValidation: {
            range: { sheetId: sheetTabId, startRowIndex: 1, endRowIndex: 1000, startColumnIndex: 1, endColumnIndex: 2 },
            rule: { condition: { type: 'BOOLEAN' }, showCustomUi: true }
          }
        }
      ]
    });
  }
}
// one row: download, upload, then write the Drive link (or the failure) back to the sheet
async function sheetRun(url, row, tries) {
  const tag = tries ? ' (ניסיון ' + (tries + 1) + ')' : '';
  const id = (/(?:v=|youtu\.be\/|shorts\/|embed\/)([\w-]{11})/.exec(url) || [])[1] || '';
  let title = '';
  try {
    const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(url), {
      signal: AbortSignal.timeout(10000)
    });
    if (r.ok) title = String((await r.json()).title || '');
  } catch (e) {
    /* the title is only used for the file name */
  }
  title = title || (id ? 'video ' + id : 'video');
  const job = newJob(title, null);
  driveJobs.unshift(job);
  driveJobs.length = Math.min(driveJobs.length, 10);
  console.log('[sheet] שורה ' + row + ': מתחיל להעלות "' + title.slice(0, 60) + '"');
  let cur = row,
    chain = Promise.resolve();
  const put = vals =>
    (chain = chain.then(async () => {
      try {
        cur = await sheetLocate(url, cur);
        if (cur) await sheetPut(cur, vals);
        else console.error('[sheet] הקישור לא נמצא יותר בגיליון (נמחק או שונה): ' + url);
      } catch (e) {
        console.error('[sheet] כתיבה לגיליון נכשלה: ' + withHint(String(e.message)));
      }
    }));
  put(['', '⏳ מוריד' + tag]);
  // percent of the video in column PROG_COL: written when it moved PROG_STEP points and PROG_SEC seconds passed (the quota of Sheets), and always at the end
  let lastW = 0,
    lastT = 0,
    pend = false;
  const wProg = val =>
    (chain = chain.then(async () => {
      try {
        cur = await sheetLocate(url, cur);
        if (cur) await sheetPutProg(cur, val);
      } catch (e) {
        console.error('[sheet] כתיבת התקדמות נכשלה: ' + withHint(String(e.message)));
      }
    }));
  wProg('0%');
  const ivp = setInterval(() => {
    if (job.state === 'running' && !pend && job.pct - lastW >= PROG_STEP && Date.now() - lastT >= PROG_SEC) {
      lastW = job.pct;
      lastT = Date.now();
      pend = true;
      wProg(job.pct + '%').then(() => {
        pend = false;
      });
    }
  }, 1000);
  let shown = 'download';
  const iv = setInterval(() => {
    if (job.state === 'running' && job.step !== shown) {
      shown = job.step;
      put(['', '⏳ מעלה' + tag]);
    }
  }, 10000);
  try {
    await saveToDrive({ title, url, src: 'youtube' }, job);
  } catch (e) {
    job.state = 'failed';
    job.error = String(e.message).slice(0, 200);
    console.error('drive upload failed:', withHint(job.error));
  } finally {
    clearInterval(iv);
    clearInterval(ivp);
  }
  if (job.state === 'done') {
    await put([job.link || '', '✅ הסתיים']);
    wProg('100%');
  } else {
    await put(['', '❌ נכשל: ' + String(hint(job.error) || job.error || 'שגיאה לא ידועה').slice(0, 250)]);
    wProg('נכשל: ' + String(hint(job.error) || job.error || 'שגיאה').slice(0, 60));
  }
  await chain;
}
async function sheetPoll() {
  if (sheetPolling) return;
  sheetPolling = true;
  try {
    if (!googleSheetsState.sheetTab) await sheetMeta();
    const rows = await sheetRows();
    if (sheetLastErr) {
      console.log('[sheet] החיבור לגיליון חזר לעבוד');
      sheetLastErr = '';
    }
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] || [];
      const url = cell(r[0]);
      if (!url || !isApproved(r[1]) || cell(r[2]) || (cell(r[3]) && !cell(r[3]).startsWith('🔁')) || sheetBusy.has(url))
        continue;
      const tries = triesOf(cell(r[3]));
      const row = i + 2;
      if (!isYtUrl(url)) {
        await sheetPut(row, ['', '❌ זה לא קישור יוטיוב']);
        continue;
      }
      if (googleDriveState.driveBusy >= DRIVE_PARALLEL) break; // the rest wait for the next round
      googleDriveState.driveBusy++;
      sheetBusy.add(url);
      sheetRun(url, row, tries)
        .catch(e => console.error('[sheet] שגיאה בשורה ' + row + ': ' + withHint(String(e && e.message))))
        .finally(() => {
          googleDriveState.driveBusy--;
          sheetBusy.delete(url);
        });
    }
  } catch (e) {
    const m = String(e.message);
    if (m !== sheetLastErr) {
      sheetLastErr = m;
      console.error('[sheet] בדיקת הגיליון נכשלה: ' + withHint(m));
    }
  } finally {
    sheetPolling = false;
  }
}
async function sheetStart() {
  try {
    await sheetSetup();
    // rows that were being handled when the server stopped: clear their status so they are picked up again
    const rows = await sheetRows();
    let reset = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] || [];
      if (cell(r[3]).startsWith('⏳') && !cell(r[2])) {
        const done = Math.max(1, triesOf(cell(r[3]))); // how many times this row was already started (no counter in the status = the first run)
        if (done >= SHEET_MAX_TRIES) {
          await sheetPut(i + 2, [
            '',
            '❌ נכשל: השרת נעצר באמצע ההעלאה ' +
              done +
              ' פעמים (כנראה חוסר זיכרון או דיסק מלא). לנסות סרטון קצר יותר או DRIVE_MAX_HEIGHT נמוך, ולמחוק את הסטטוס כדי לנסות שוב'
          ]);
          sheetPutProg(i + 2, 'נכשל').catch(() => {});
          console.error(
            '[sheet] שורה ' +
              (i + 2) +
              ' נעצרה באמצע ' +
              done +
              ' פעמים ולכן סומנה כנכשלה (SHEET_MAX_TRIES=' +
              SHEET_MAX_TRIES +
              ')'
          );
        } else {
          await sheetPut(i + 2, ['', '🔁' + done]);
          sheetPutProg(i + 2, '').catch(() => {});
          reset++;
        }
      }
    }
    console.log(
      '[sheet] מחובר לגיליון, לשונית "' +
        googleSheetsState.sheetTab +
        '", בדיקה כל ' +
        Math.round(SHEET_POLL_MS / 1000) +
        ' שניות' +
        (reset ? ', ' + reset + ' שורות שנקטעו יתחילו מחדש' : '')
    );
  } catch (e) {
    console.error('[sheet] התחברות לגיליון נכשלה: ' + withHint(String(e.message)));
  }
  setInterval(() => sheetPoll().catch(() => {}), SHEET_POLL_MS);
  sheetPoll().catch(() => {});
}

module.exports = {
  HAS_SHEET,
  PROG_COL,
  SHEET_ID,
  SHEET_POLL_MS,
  cell,
  googleSheetsState,
  sheetApi,
  sheetMeta,
  sheetRows,
  sheetStart
};
