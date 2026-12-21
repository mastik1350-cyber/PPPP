// YouTube through yt-dlp: cookies, search, download, preparing a file for the line.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const execFileP = require('util').promisify(require('child_process').execFile);
const browserLive = require('../browser/chrome');
const { tArg } = require('../core/util');
const { DRIVE_MAX_BYTES, DRIVE_MAX_HEIGHT, FFMPEG, HAS_YT, MEDIA_MAX_SEC, YTDLP } = require('../core/config');
const { withHint } = require('../core/diagnostics');
const { upload } = require('../yemot/client');
const { announce } = require('../core/status');
const { DL_SHARE, makePctProg } = require('./progress');
const { voiceCheck } = require('../ai/voice-check');
const { PHONE_AF, ffmpegRun, runLines } = require('./ffmpeg');
const { mediaDone } = require('./prepare');

// ---------- YouTube through yt-dlp ----------
let ytCookies = null,
  ytLiveStamp = 0;
function ytCookieArgs() {
  // cookies of the live browser (refreshed every few minutes) win over the static cookies.txt
  try {
    const lf = browserLive.liveCookieFile();
    if (lf) {
      const mt = fs.statSync(lf).mtimeMs;
      if (!ytCookies || mt > ytLiveStamp) {
        ytCookies = path.join(os.tmpdir(), 'yt-cookies.txt');
        fs.copyFileSync(lf, ytCookies);
        ytLiveStamp = mt;
      }
      return ['--cookies', ytCookies];
    }
  } catch (e) {}
  if (ytLiveStamp) {
    ytCookies = null;
    ytLiveStamp = 0;
  } // the browser stopped giving cookies: go back to cookies.txt
  // a Render secret file named cookies.txt is found here automatically
  let sf = process.env.YOUTUBE_COOKIES_FILE || '';
  if (!sf) {
    try {
      const f = fs.readdirSync('/etc/secrets').find(n => /cookie/i.test(n));
      if (f) sf = '/etc/secrets/' + f;
    } catch (e) {}
  }
  if (sf && fs.existsSync(sf)) {
    if (!ytCookies) {
      ytCookies = path.join(os.tmpdir(), 'yt-cookies.txt');
      fs.copyFileSync(sf, ytCookies);
    } // yt-dlp rewrites the file, secret files are read-only
    return ['--cookies', ytCookies];
  }
  const c = process.env.YOUTUBE_COOKIES;
  if (!c) return [];
  if (!ytCookies) {
    ytCookies = path.join(os.tmpdir(), 'yt-cookies.txt');
    fs.writeFileSync(ytCookies, c.replace(/\\n/g, '\n'));
  }
  return ['--cookies', ytCookies];
}
// ---- cookies of YouTube: checks the cookies file (does it exist, does it hold the login cookies, did they expire) ----
// it cannot know whether YouTube cancelled them on its side, but it catches a missing, empty or expired file
function ytCookieStatus() {
  const a = ytCookieArgs();
  if (!a.length)
    return {
      ok: false,
      text: 'לא הוגדרו עוגיות ליוטיוב: להעלות cookies.txt כ-Secret File ברנדר (או להגדיר YOUTUBE_COOKIES)'
    };
  let txt = '';
  try {
    txt = fs.readFileSync(a[1], 'utf8');
  } catch (e) {
    return { ok: false, text: 'קובץ העוגיות לא נקרא: ' + String(e.message).slice(0, 80) };
  }
  const LOGIN = ['SID', '__Secure-1PSID', '__Secure-3PSID', 'SAPISID', '__Secure-3PAPISID', 'LOGIN_INFO'];
  const found = {};
  for (const line of txt.split(/\r?\n/)) {
    const l = line.replace(/^#HttpOnly_/, '');
    if (!l.trim() || l.startsWith('#')) continue;
    const f = l.split('\t');
    if (f.length < 7 || !/(youtube|google)\.com$/.test(f[0].replace(/^\./, ''))) continue;
    if (LOGIN.includes(f[5])) found[f[5]] = Number(f[4]) || 0;
  }
  const names = Object.keys(found);
  if (!names.length)
    return { ok: false, text: 'בקובץ העוגיות אין עוגיות התחברות של חשבון (SID, 3PSID): לייצא מחדש כשמחוברים ליוטיוב' };
  const now = Date.now() / 1000;
  const live = names.filter(n => !found[n] || found[n] > now);
  if (!live.length)
    return {
      ok: false,
      text:
        'עוגיות ההתחברות פגו (' +
        new Date(Math.max(...names.map(n => found[n])) * 1000).toISOString().slice(0, 10) +
        '): לייצא עוגיות חדשות'
    };
  const exp = live.map(n => found[n]).filter(x => x > 0);
  return {
    ok: true,
    text:
      'קובץ העוגיות תקין' +
      (exp.length ? ', התוקף עד ' + new Date(Math.min(...exp) * 1000).toISOString().slice(0, 10) : '') +
      ' (יוטיוב עדיין יכול לבטל אותן מצידו)'
  };
}
// YOUTUBE_PROXY (optional): a proxy for yt-dlp, the usual cure when YouTube blocks the addresses of the server (HTTP 403)
function ytArgs(noCookies) {
  const px = String(process.env.YOUTUBE_PROXY || '').trim();
  const pot = String(process.env.YTDLP_POT_PROVIDER_URL || '').trim(); // optional PO-token provider (bgutil-ytdlp-pot-provider); off unless set
  return [
    ...(px ? ['--proxy', px] : []),
    ...(pot ? ['--extractor-args', 'youtubepot-bgutilhttp:base_url=' + pot] : []),
    ...(noCookies ? [] : ytCookieArgs())
  ];
}
// after YouTube actively blocks the server's address (not just "no formats"), stop hammering it for a while
const YT_BLOCK_COOLDOWN_MS = 30 * 60000;
let ytBlockedUntil = 0;
function ytCheckBlocked() {
  const left = ytBlockedUntil - Date.now();
  if (left > 0)
    throw new Error(
      'youtube blocked: יוטיוב חסם את כתובת השרת, ממתינים ' + Math.ceil(left / 60000) + ' דקות לפני ניסיון נוסף'
    );
}
function ytNoteIfBlocked(text) {
  if (/Sign in to confirm|not a bot|HTTP Error 429/i.test(String(text || '')))
    ytBlockedUntil = Date.now() + YT_BLOCK_COOLDOWN_MS;
}
async function ytSearch(query, deadline) {
  const { stdout } = await execFileP(
    YTDLP,
    ['ytsearch8:' + query, '--flat-playlist', '-J', '--no-warnings', ...ytArgs()],
    { timeout: Math.max(5000, Math.min(25000, deadline - Date.now())), maxBuffer: 8 * 1048576 }
  );
  const j = JSON.parse(stdout);
  return (j.entries || [])
    .filter(x => x && x.id && (!x.duration || x.duration <= MEDIA_MAX_SEC))
    .map(x => ({
      title: String(x.title || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 100),
      url: 'https://www.youtube.com/watch?v=' + x.id,
      src: 'youtube'
    }))
    .filter(x => x.title)
    .slice(0, 6);
}
// at startup: fetches YouTube's challenge solver once (it is cached), so the first song of a call is not slowed by it
if (HAS_YT)
  setTimeout(async () => {
    {
      const cs = ytCookieStatus();
      (cs.ok ? console.log : console.error)('[עוגיות] ' + cs.text);
    }
    try {
      const u = await execFileP(YTDLP, ['-U'], { timeout: 60000 });
      console.log(
        'yt-dlp update:',
        String(u.stdout || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(-120)
      );
    } catch (e) {
      console.error(
        'yt-dlp update skipped:',
        String(e.stderr || e.message)
          .replace(/\s+/g, ' ')
          .slice(-120)
      );
    }
    execFileP(
      YTDLP,
      [
        'ytsearch1:niggun',
        '--simulate',
        '--no-warnings',
        '-f',
        'bestaudio/best',
        '--js-runtimes',
        'node:' + process.execPath,
        '--remote-components',
        'ejs:github',
        ...ytArgs()
      ],
      { timeout: 120000 }
    )
      .then(() => console.log('youtube warm-up ok'))
      .catch(e => {
        const msg = String(e.stderr || e.message)
          .replace(/\s+/g, ' ')
          .slice(-300);
        console.error('youtube warm-up failed:', (e.killed ? 'timed out; ' : '') + msg);
        if (/Sign in|not a bot|cookies|403|Forbidden/i.test(msg))
          console.error(
            '[שגיאת עוגיות] יוטיוב דחה את העוגיות (גם אם התוקף בקובץ עוד לא עבר). לייצא cookies.txt חדש: חלון גלישה בסתר, חשבון נפרד, להיכנס ליוטיוב, לפתוח youtube.com/robots.txt באותה לשונית, לייצא, לסגור את החלון, להחליף את ה-Secret File ברנדר ולהפעיל מחדש'
          );
      });
  }, 3000).unref();
// downloads the audio of one video into dir and returns the file path
async function ytDownload(url, dir, dl, s, pr) {
  const left = () => Math.max(5000, dl - Date.now());
  // YouTube often blocks one client from server addresses, so other clients are tried before giving up.
  // android_vr does not support cookies, so it runs without them
  const hasCk = ytCookieArgs().length > 0;
  // more player clients tried, in two passes: with cookies first (if any), then the same clients again without —
  // YouTube often blocks only some clients from a given server address, so the others are worth a try before giving up
  const YT_CLIENTS = ['', 'android', 'ios', 'tv_simply', 'tv,web_safari', 'android_vr', 'web_embedded', 'mweb'];
  const tries = [
    ...(hasCk ? YT_CLIENTS.map(c => ({ c, ck: true })) : []),
    ...YT_CLIENTS.filter(c => c !== '').map(c => ({ c, ck: false })) // android_vr and some others work without cookies too
  ];
  let file = '',
    why = '';
  const whys = [];
  ytCheckBlocked();
  for (const t of tries) {
    if (dl - Date.now() < 15000) break;
    try {
      const { stdout } = await runLines(
        YTDLP,
        [
          url,
          '--no-playlist',
          ...YT_PRG_ARGS,
          '--no-warnings',
          '-f',
          'bestaudio/best',
          '-o',
          path.join(dir, 'in.%(ext)s'),
          '--print',
          'after_move:filepath',
          '--no-simulate',
          // YouTube's JavaScript challenge needs a JS runtime: the Node that runs this server, plus the solver script from GitHub
          '--js-runtimes',
          'node:' + process.execPath,
          '--remote-components',
          'ejs:github',
          ...(t.c ? ['--extractor-args', 'youtube:player_client=' + t.c] : []),
          ...ytArgs(!t.ck)
        ],
        { timeout: left() },
        ytProgress(f => pr && pr.set(Math.min(100, (f * 100) / 0.9)))
      ); // one audio stream: ytProgress ends it at 0.9
      file = stdout.trim().split('\n').pop().trim();
      if (file && fs.existsSync(file)) {
        if (t.c) console.log('youtube download ok with client', t.c);
        break;
      }
      file = '';
    } catch (e) {
      why =
        (e.killed ? 'timed out; ' : '') +
        String(e.stderr || e.message)
          .replace(/\s+/g, ' ')
          .trim()
          .slice(-300);
      whys.push(why);
      ytNoteIfBlocked(why);
      console.error('youtube download failed (client ' + (t.c || 'default') + '):', why);
    }
  }
  if (!file) {
    // a refusal of YouTube (403, no formats, "sign in") almost always means that the cookies are missing, expired or cancelled
    const all = whys.join(' | ').slice(-500);
    const cs = ytCookieStatus();
    if (!hasCk) throw new Error('youtube no cookies: ' + all);
    if (/403|Requested format is not available|Sign in to confirm|not a bot|cookies/i.test(all)) {
      console.error(
        '[שגיאת עוגיות] יוטיוב סירב להורדה. ' +
          cs.text +
          '. לייצא עוגיות חדשות: חלון גלישה בסתר, חשבון נפרד, לייצא cookies.txt של youtube.com ולסגור את החלון, להעלות כ-Secret File ברנדר ולהפעיל מחדש'
      );
      throw new Error('youtube cookies: ' + all);
    }
    throw new Error('youtube: ' + (all || 'no file'));
  }
  return file;
}
async function prepareYoutube(item, d, dl, s) {
  const name = 'yt' + crypto.createHash('sha1').update(item.url).digest('hex').slice(0, 12);
  const key = d + '/' + name;
  if (mediaDone[key]) return { name };
  if (!FFMPEG) throw new Error('ffmpeg missing');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name + '-'));
  try {
    const left = () => Math.max(5000, dl - Date.now());
    const pr = makePctProg(s); // the caller hears how many percent were downloaded
    announce(s, 'מוריד קובץ מיוטיוב לשרת');
    const file = await ytDownload(item.url, dir, dl, s, pr);
    await voiceCheck(file, key, dl);
    announce(s, 'ההורדה הסתיימה. מחלץ אודיו');
    await ffmpegRun(
      [
        '-i',
        file,
        '-vn',
        ...tArg(MEDIA_MAX_SEC),
        '-af',
        PHONE_AF,
        '-ar',
        '8000',
        '-ac',
        '1',
        '-c:a',
        'pcm_s16le',
        '-f',
        'wav',
        path.join(dir, 'out.wav')
      ],
      { timeout: left(), limit: MEDIA_MAX_SEC }
    );
    announce(s, 'מכין את הקובץ להשמעה');
    await upload(name, fs.readFileSync(path.join(dir, 'out.wav')), dl, d, Math.max(60000, dl - Date.now()));
    mediaDone[key] = true;
    return { name };
  } finally {
    fs.rm(dir, { recursive: true, force: true }, () => {});
  }
}
// yt-dlp progress lines: "PRG downloaded total estimate"; a new stream (video, then audio) starts when the byte count drops
function ytProgress(report) {
  let stream = 0,
    last = 0;
  return line => {
    const m = /^PRG (\d+|NA) (\d+|NA) (\d+|NA)/.exec(line);
    if (!m) return;
    const done = Number(m[1]) || 0,
      tot = Number(m[2]) || Number(m[3]) || 0;
    if (done + 1 < last * 0.5) stream++;
    last = done;
    if (tot) {
      const f = Math.min(1, done / tot);
      report(stream === 0 ? 0.9 * f : 0.9 + 0.1 * f);
    }
  };
}
const YT_DL_SHARE = 70; // of the whole preparation of a song, the download is 0-70, the extraction 70-95, the upload 95-100
const YT_PRG_ARGS = [
  '--progress',
  '--newline',
  '--progress-template',
  'download:PRG %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s'
];
// downloads one video as an MP4 file (video + audio, up to DRIVE_MAX_HEIGHT p) into dir and returns the file path
async function ytDownloadVideo(url, dir, dl, job) {
  if (!FFMPEG) throw new Error('ffmpeg missing');
  const left = () => Math.max(5000, dl - Date.now());
  const h = DRIVE_MAX_HEIGHT;
  const fmt =
    'bv*[height<=' +
    h +
    '][ext=mp4]+ba[ext=m4a]/b[height<=' +
    h +
    '][ext=mp4]/bv*[height<=' +
    h +
    ']+ba/b[height<=' +
    h +
    ']/b';
  const clients = ytCookieArgs().length ? ['', 'tv,web_safari', 'android', 'ios'] : ['', 'android_vr', 'web_embedded'];
  let file = '',
    why = '';
  ytCheckBlocked();
  for (const c of clients) {
    if (dl - Date.now() < 15000) break;
    try {
      const { stdout } = await runLines(
        YTDLP,
        [
          url,
          '--no-playlist',
          ...YT_PRG_ARGS,
          '--no-warnings',
          '-f',
          fmt,
          '--merge-output-format',
          'mp4',
          '--remux-video',
          'mp4',
          ...(Number.isFinite(DRIVE_MAX_BYTES) ? ['--max-filesize', String(DRIVE_MAX_BYTES)] : []),
          '-o',
          path.join(dir, 'video.%(ext)s'),
          '--print',
          'after_move:filepath',
          '--no-simulate',
          '--ffmpeg-location',
          FFMPEG,
          '--js-runtimes',
          'node:' + process.execPath,
          '--remote-components',
          'ejs:github',
          ...(c ? ['--extractor-args', 'youtube:player_client=' + c] : []),
          ...ytArgs()
        ],
        { timeout: left() },
        ytProgress(f => job && job.set(DL_SHARE * f))
      );
      file = stdout.trim().split('\n').pop().trim();
      if (file && fs.existsSync(file)) break;
      file = '';
    } catch (e) {
      why =
        (e.killed ? 'timed out; ' : '') +
        String(e.stderr || e.message)
          .replace(/\s+/g, ' ')
          .trim()
          .slice(-300);
      ytNoteIfBlocked(why);
      console.error('youtube video download failed (client ' + (c || 'default') + '):', withHint(why));
    }
  }
  if (!file) throw new Error('youtube: ' + (why || 'no file'));
  return file;
}

module.exports = { prepareYoutube, ytArgs, ytCookieStatus, ytDownload, ytDownloadVideo, ytSearch };
