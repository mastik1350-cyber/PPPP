// Saving YouTube videos to Google Drive: token, folder, upload queue, status.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sleep, sp } = require('../core/util');
const {
  DRIVE_API,
  DRIVE_DL_MS,
  DRIVE_FOLDER_ID,
  DRIVE_FOLDER_NAME,
  DRIVE_MAX_BYTES,
  DRIVE_MAX_HEIGHT,
  DRIVE_OAUTH,
  DRIVE_UPLOAD,
  FFMPEG,
  G_ID,
  G_REFRESH,
  G_SECRET,
  HAS_DRIVE,
  HAS_YT
} = require('../core/config');
const { diagnose, problemLog, withHint } = require('../core/diagnostics');
const { DL_SHARE, driveJobs, newJob, shortName, stageWord } = require('../media/progress');
const { ytDownloadVideo } = require('../media/youtube');

const DRIVE_SAVE_DECL = {
  name: 'save_to_drive',
  description:
    "Download a YouTube video as an MP4 file and upload it to the user's Google Drive (runs in the background). Call ONLY when the user asked to save or upload it to Drive. Pass number to choose a result of the last search_media; omit number for the item that was just played.",
  parameters: {
    type: 'OBJECT',
    properties: {
      number: {
        type: 'INTEGER',
        description: 'The number of the result in the last list; omit for the item that was just played'
      }
    }
  }
};
const DRIVE_STATUS_DECL = {
  name: 'drive_status',
  description:
    'Report the state of the recent Google Drive uploads (running, done or failed). Call ONLY when the user asks whether the upload finished.',
  parameters: { type: 'OBJECT', properties: {} }
};

const DRIVE_PROG_HINT =
  ' כשהמשתמש שואל איפה זה אוחז, כמה נשאר או האם ההעלאה התקדמה, הפעל drive_status והקרא לו את השלב (רבע, חצי, שלושה רבעים או סיום) בלי אחוזים מדויקים, ואם יש כמה העלאות ציין לכל אחת את שמה הקצר.';
// ---------- Google Drive upload ----------
// spoken messages of the Drive flow (the question after a YouTube song, and the notice when the upload ends)
const DRIVE_ASK = sp('להעלות לדרייב');
// told to the model on the turn right after the question was played
const DRIVE_YES_NOTE =
  ' בסוף ההשמעה הקודמת הושמעה למשתמש השאלה להעלות לדרייב. אם הוא ענה כן או אישר, הפעל את save_to_drive בלי מספר ואחרי זה ענה במילה אחת בלבד: מעלה. אם הוא ענה לא או ביקש משהו אחר, התעלם מהשאלה וענה כרגיל.';
// added after a YouTube song that was played: the question "להעלות לדרייב"
function drivePrompt(s, media) {
  if (!HAS_DRIVE || !s || !s.lastItem || s.lastItem.src !== 'youtube' || !/^f-/.test(String(media || ''))) return '';
  s.driveAsk = true;
  return '.t-' + DRIVE_ASK;
}
let driveTok = { t: '', exp: 0 };
let driveFolderCache = '';
const googleDriveState = { driveBusy: 0 };
// uploads that run at the same time (each one downloads and converts a video): 1 is safe for a small server; raise DRIVE_PARALLEL only when there is memory to spare
const DRIVE_PARALLEL = Math.min(4, Math.max(1, parseInt(process.env.DRIVE_PARALLEL, 10) || 1));
async function driveToken() {
  if (driveTok.t && Date.now() < driveTok.exp - 60000) return driveTok.t;
  const r = await fetch(DRIVE_OAUTH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: G_ID,
      client_secret: G_SECRET,
      refresh_token: G_REFRESH,
      grant_type: 'refresh_token'
    }),
    signal: AbortSignal.timeout(15000)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error('drive auth ' + r.status + ' ' + JSON.stringify(j).slice(0, 160));
  driveTok = { t: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
  return driveTok.t;
}
// the folder that receives the videos: DRIVE_FOLDER_ID, or a folder that this app finds or creates by name
async function driveFolder() {
  if (DRIVE_FOLDER_ID) return DRIVE_FOLDER_ID;
  if (driveFolderCache) return driveFolderCache;
  const tok = await driveToken();
  const auth = { Authorization: 'Bearer ' + tok };
  const q =
    "mimeType='application/vnd.google-apps.folder' and trashed=false and name='" +
    DRIVE_FOLDER_NAME.replace(/\\/g, '\\\\').replace(/'/g, "\\'") +
    "'";
  const r = await fetch(DRIVE_API + 'files?fields=files(id)&pageSize=1&q=' + encodeURIComponent(q), {
    headers: auth,
    signal: AbortSignal.timeout(15000)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('drive folder lookup ' + r.status + ' ' + JSON.stringify(j).slice(0, 160));
  if (j.files && j.files[0]) return (driveFolderCache = j.files[0].id);
  const c = await fetch(DRIVE_API + 'files?fields=id', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: DRIVE_FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }),
    signal: AbortSignal.timeout(15000)
  });
  const cj = await c.json().catch(() => ({}));
  if (!c.ok || !cj.id) throw new Error('drive folder create ' + c.status + ' ' + JSON.stringify(cj).slice(0, 160));
  return (driveFolderCache = cj.id);
}
// resumable upload in 8 MB pieces: the file is never held in memory as a whole
async function driveUpload(file, name, onProg, mime) {
  const size = fs.statSync(file).size;
  if (!size) throw new Error('empty video file');
  const meta = { name, mimeType: mime || 'video/mp4', parents: [await driveFolder()] };
  const tok = await driveToken();
  const init = await fetch(DRIVE_UPLOAD + '?uploadType=resumable&supportsAllDrives=true&fields=id,name,webViewLink', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + tok,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': mime || 'video/mp4',
      'X-Upload-Content-Length': String(size)
    },
    body: JSON.stringify(meta),
    signal: AbortSignal.timeout(20000)
  });
  if (!init.ok) throw new Error('drive init ' + init.status + ' ' + (await init.text()).slice(0, 200));
  const loc = init.headers.get('location');
  if (!loc) throw new Error('drive init: no upload url');
  const CH = 8 * 1048576; // must be a multiple of 256 KB
  console.log('[drive] upload started:', Math.round(size / 1048576) + 'MB, folder ok, session opened');
  let lastPct = 0;
  const fh = await fs.promises.open(file, 'r');
  try {
    for (let pos = 0; pos < size;) {
      const len = Math.min(CH, size - pos);
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, pos);
      let r = null,
        err = null;
      for (let t = 0; t < 4; t++) {
        err = null;
        try {
          r = await fetch(loc, {
            method: 'PUT',
            headers: { 'Content-Range': 'bytes ' + pos + '-' + (pos + len - 1) + '/' + size },
            body: buf,
            signal: AbortSignal.timeout(120000)
          });
          if (r.status === 308 || r.ok) break;
          err = new Error('drive upload ' + r.status + ' ' + (await r.text()).slice(0, 200));
          err.fatal = r.status < 500 && r.status !== 429; // a 4xx answer (except 429) will not get better by retrying
        } catch (e) {
          err = e;
        }
        if (err.fatal) throw err;
        await sleep(2000 * (t + 1));
      }
      if (err) throw err;
      pos += len;
      if (onProg) onProg(pos / size);
      const pct = Math.floor((pos * 100) / size / 25) * 25;
      if (pct > lastPct && pct < 100) {
        lastPct = pct;
        console.log('[drive] upload ' + pct + '%');
      }
      if (r.ok) return await r.json().catch(() => ({}));
    }
  } finally {
    await fh.close().catch(() => {});
  }
  throw new Error('drive upload ended without a final answer');
}
async function saveToDrive(item, job) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drive-'));
  const t0 = Date.now();
  try {
    job.step = 'download';
    console.log(
      '[drive] 1/3 download started:',
      String(item.title || '').slice(0, 60),
      '(up to ' +
        DRIVE_MAX_HEIGHT +
        'p, limit ' +
        (Number.isFinite(DRIVE_MAX_BYTES) ? Math.round(DRIVE_MAX_BYTES / 1048576) + 'MB' : 'none') +
        ', ' +
        Math.round(DRIVE_DL_MS / 60000) +
        ' min)'
    );
    const file = await ytDownloadVideo(item.url, dir, Date.now() + DRIVE_DL_MS, job);
    job.set(DL_SHARE);
    console.log(
      '[drive] 2/3 download ok:',
      Math.round(fs.statSync(file).size / 1048576) + 'MB in ' + Math.round((Date.now() - t0) / 1000) + 's'
    );
    job.step = 'upload';
    const name =
      (String(item.title || '')
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 100) || 'video') + '.mp4';
    const r = await driveUpload(file, name, p => job.set(DL_SHARE + (100 - DL_SHARE) * p));
    job.set(100);
    job.state = 'done';
    job.link = r.webViewLink || (r.id ? 'https://drive.google.com/file/d/' + r.id + '/view' : '');
    if (job.s) job.s.driveNote = 'done';
    console.log(
      'drive upload ok:',
      name,
      Math.round(fs.statSync(file).size / 1048576) + 'MB',
      '| 3/3 total ' + Math.round((Date.now() - t0) / 1000) + 's',
      r.webViewLink ? '| ' + r.webViewLink : ''
    );
  } catch (e) {
    job.state = 'failed';
    job.error = String(e.message).slice(0, 200);
    if (job.s) {
      job.s.driveNote = 'failed';
      job.s.driveWhy = diagnose(e).admRaw;
    }
    problemLog('העלאה לדרייב בשלב ' + job.step, e);
    console.error(
      'drive upload failed at step "' + job.step + '" after ' + Math.round((Date.now() - t0) / 1000) + 's:',
      withHint(job.error)
    );
  } finally {
    job.s = null;
    fs.rm(dir, { recursive: true, force: true }, () => {});
  }
}
// the model asked to save a video to Drive: the job runs in the background, the call is not held for it
function startDrive(s, n) {
  console.log('[drive] save requested' + (n ? ' (result ' + n + ')' : ' (last played item)'));
  if (!HAS_DRIVE) {
    console.error('[drive] refused: Drive is not active (' + driveWhyOff() + ')');
    return { error: 'google drive is not configured' };
  }
  const item = n ? ((s && s.found) || [])[Number(n) - 1] : s && s.lastItem;
  if (!item) {
    console.error(
      '[drive] refused: ' +
        (n ? 'no result number ' + n + ' in the last search' : 'no item was played yet in this call')
    );
    return { error: n ? 'no such result' : 'no item was played yet: ask the user which one to save' };
  }
  if (item.src !== 'youtube') {
    console.error('[drive] refused: the item is not from YouTube (' + item.src + ')');
    return { error: 'only YouTube videos can be saved to Drive' };
  }
  if (googleDriveState.driveBusy >= DRIVE_PARALLEL) {
    console.error('[drive] refused: ' + DRIVE_PARALLEL + ' upload(s) already running');
    return { error: 'an upload is already running, try again in a few minutes' };
  }
  const job = newJob(item.title, s);
  driveJobs.unshift(job);
  driveJobs.length = Math.min(driveJobs.length, 10);
  googleDriveState.driveBusy++;
  saveToDrive(item, job).finally(() => {
    googleDriveState.driveBusy--;
  });
  return { status: 'upload to Drive started in the background, it takes a few minutes', title: item.title };
}
// why Drive is switched off (printed when it is asked for but not active)
function driveWhyOff() {
  if (
    String(process.env.DRIVE || '')
      .trim()
      .toLowerCase() === 'off'
  )
    return 'DRIVE=off';
  const miss = [
    !G_ID && 'GOOGLE_CLIENT_ID',
    !G_SECRET && 'GOOGLE_CLIENT_SECRET',
    !G_REFRESH && 'GOOGLE_REFRESH_TOKEN'
  ].filter(Boolean);
  if (miss.length) return 'חסרים משתנים: ' + miss.join(', ');
  if (!HAS_YT) return 'yt-dlp לא מותקן או YOUTUBE=off';
  return 'סיבה לא ידועה';
}
// printed once when the server starts: checks the Drive settings (without printing any secret) and tries a real login
async function driveStartupCheck() {
  const any = G_ID || G_SECRET || G_REFRESH;
  if (!any) {
    console.log('[diag] drive: לא מוגדר (אין משתני GOOGLE_*)');
    return;
  }
  const warn = [];
  if (!G_ID) warn.push('חסר GOOGLE_CLIENT_ID');
  else if (!/\.apps\.googleusercontent\.com$/.test(G_ID))
    warn.push('GOOGLE_CLIENT_ID לא נגמר ב-.apps.googleusercontent.com (העתקה חלקית?)');
  if (!G_SECRET) warn.push('חסר GOOGLE_CLIENT_SECRET');
  else if (!/^GOCSPX-/.test(G_SECRET)) warn.push('GOOGLE_CLIENT_SECRET לא מתחיל ב-GOCSPX- (בטוח שזה הסוד?)');
  if (!G_REFRESH) warn.push('חסר GOOGLE_REFRESH_TOKEN');
  else if (/^4\//.test(G_REFRESH))
    warn.push('GOOGLE_REFRESH_TOKEN מתחיל ב-4/ : זה קוד הרשאה חד-פעמי ולא Refresh Token. צריך ערך שמתחיל ב-1//');
  else if (!/^1\/\//.test(G_REFRESH)) warn.push('GOOGLE_REFRESH_TOKEN לא מתחיל ב-1// (Refresh Token תקין מתחיל כך)');
  if (/\s/.test(G_ID + G_SECRET + G_REFRESH)) warn.push('יש רווח באחד הערכים');
  if (!HAS_YT) warn.push('yt-dlp לא מותקן או YOUTUBE=off: ההעלאה לדרייב כבויה');
  if (!FFMPEG) warn.push('ffmpeg חסר: אי אפשר להכין MP4');
  console.log(
    '[diag] drive: הגדרות: id ' +
      G_ID.length +
      ' תווים, secret ' +
      G_SECRET.length +
      ', refresh ' +
      G_REFRESH.length +
      (G_REFRESH ? ' (מתחיל ב-' + G_REFRESH.slice(0, 3) + ')' : '')
  );
  for (const w of warn) console.error('[diag] drive אזהרה: ' + w);
  if (!(G_ID && G_SECRET && G_REFRESH)) return;
  try {
    await driveToken();
    console.log('[diag] drive: התחברות לגוגל הצליחה' + (HAS_DRIVE ? '' : ' (אבל ההעלאה כבויה: ' + driveWhyOff() + ')'));
    if (HAS_DRIVE) {
      const f = await driveFolder();
      console.log('[diag] drive: תיקיית היעד מוכנה (' + String(f).slice(0, 8) + '…)');
    }
  } catch (e) {
    console.error('[diag] drive: התחברות נכשלה: ' + withHint(String(e.message)));
  }
}
function driveStatus() {
  if (!HAS_DRIVE) return { error: 'google drive is not configured' };
  if (!driveJobs.length) return { status: 'no uploads were started' };
  return {
    uploads: driveJobs.slice(0, 3).map(j => ({
      title: shortName(j.title),
      state: j.state,
      step: j.state === 'running' ? j.step : undefined,
      progress: stageWord(j),
      error: j.error
    }))
  };
}

module.exports = {
  DRIVE_PARALLEL,
  DRIVE_PROG_HINT,
  DRIVE_SAVE_DECL,
  DRIVE_STATUS_DECL,
  DRIVE_YES_NOTE,
  driveFolder,
  drivePrompt,
  driveStartupCheck,
  driveStatus,
  driveToken,
  driveUpload,
  driveWhyOff,
  googleDriveState,
  saveToDrive,
  startDrive
};
