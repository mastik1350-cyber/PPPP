// Songs folder: hold music while an answer is prepared, personal songs, raw-file ingest.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { minLimit, tArg } = require('../core/util');
const { FFMPEG, RAW_TOKEN, ROOT, YM } = require('../core/config');
const { hint } = require('../core/diagnostics');
const { TOKEN, del, http, upload, yp } = require('../yemot/client');
const { PHONE_AF, ffmpegRun } = require('./ffmpeg');
const { EXT_FIRST } = require('../call/extensions');

// ---------- songs folder: music that plays while the answer is being prepared ----------
// SONGS_EXT = the Yemot extension (folder) that holds the songs. The caller hears the songs of the folder from the moment the question
// is sent until the answer is ready. Yemot cannot interrupt a playing file, so every song is cut into short pieces (SONG_SEG_SEC seconds)
// and the server plays a few pieces at a time and checks again whether the answer is ready.
// piece names (letters and digits only): hs<id>x<NNN> shared song, hp<phone>s<id>x<NNN> song of one caller.
// a caller with songs of his own hears only them; everyone else hears the shared songs.
// songs get into the folder in two ways: the page /songs (password SONGS_PASS), or any audio file dropped in the folder (it is cut automatically
// and removed; a file named p<phone>_name.mp3 becomes a personal song).
const SONGS = String(process.env.SONGS_EXT || EXT_FIRST.p + '/9').replace(/^\/+|\/+$/g, '');
const SD = /^[0-9]+(\/[0-9]+)*$/.test(SONGS) ? '/' + SONGS : '';
const SONGS_PASS = String(process.env.SONGS_PASS || '');
const SEG_SEC = Math.min(30, Math.max(3, parseInt(process.env.SONG_SEG_SEC, 10) || 5));
const HOLD_CHAIN = Math.min(6, Math.max(1, parseInt(process.env.HOLD_CHAIN, 10) || 2));
const HOLD_LAG_MS = 1200;
const SONG_MAX_SEC = minLimit(process.env.SONG_MAX_MIN);
const SONG_RE = 'h(?:p(\\d{7,15}))?s([0-9a-f]{6})x(\\d{3})\\.wav';
const enc = encodeURIComponent;
const songsState = { songCache: { t: 0, tracks: new Map() } };

// reads the songs folder: the pieces grouped by song, and the files that were dropped there and still have to be cut
let songsMissingUntil = 0;
// the songs folder is created by the server itself when it does not exist (once in 30 minutes), so nothing has to be opened by hand in Yemot
let songsCreateTried = 0;
async function createSongsExt() {
  if (Date.now() - songsCreateTried < 1800000) return false;
  songsCreateTried = Date.now();
  for (const type of ['menu', 'playfile']) {
    try {
      const r = await http(
        YM + 'UpdateExtension?token=' + enc(TOKEN) + '&path=' + enc('ivr2:' + SD) + '&type=' + type,
        {},
        10000
      );
      const j = await r.json().catch(() => ({}));
      console.log('[שירים] יצירת שלוחת השירים ' + SD + ' (' + type + '):', JSON.stringify(j).slice(0, 150));
      if (j.responseStatus === 'OK') return true;
    } catch (e) {
      console.error('[שירים] יצירת השלוחה נכשלה:', String(e.message).slice(0, 120));
    }
  }
  return false;
}
async function songList(deadline) {
  if (songsMissingUntil > Date.now()) {
    const q = new Error('songs folder missing (checked recently)');
    q.quiet = true;
    throw q;
  }
  let r = await http(YM + 'GetIVR2Dir?token=' + enc(TOKEN) + '&path=' + enc('ivr2:' + SD), {}, 10000, deadline);
  let j = await r.json().catch(() => ({}));
  if (j.responseStatus !== 'OK' && /extension does not exist/.test(JSON.stringify(j)) && (await createSongsExt())) {
    r = await http(YM + 'GetIVR2Dir?token=' + enc(TOKEN) + '&path=' + enc('ivr2:' + SD), {}, 10000, deadline);
    j = await r.json().catch(() => ({}));
  }
  if (j.responseStatus !== 'OK' && !process.env.SONGS_EXT && /extension does not exist/.test(JSON.stringify(j))) {
    songsMissingUntil = Date.now() + 1800000; // the default folder was never created: ask again in 30 minutes, not on every request
    console.error(
      '[שירים] השלוחה ' +
        SD +
        ' לא קיימת בימות, ולכן שירי ההמתנה כבויים. ליצור אותה, או להגדיר SONGS_EXT לשלוחה קיימת (בדיקה חוזרת בעוד 30 דקות)'
    );
  }
  if (j.responseStatus !== 'OK')
    throw new Error(
      'songs list failed (נתיב ' +
        SD +
        ') ' +
        JSON.stringify(j).slice(0, 120) +
        (/extension does not exist/.test(JSON.stringify(j))
          ? '  ➜ ' +
            hint('extension does not exist') +
            (process.env.SONGS_EXT ? '' : ' (SONGS_EXT לא מוגדר, נבחר ברירת מחדל ' + SD + ')')
          : '')
    );
  const txt = JSON.stringify(j);
  const tracks = new Map();
  for (const m of txt.matchAll(new RegExp('(?<![A-Za-z0-9])' + SONG_RE, 'g'))) {
    const key = (m[1] || '') + 's' + m[2];
    const t = tracks.get(key) || { owner: m[1] || '', id: m[2], parts: new Set() };
    t.parts.add(m[0].replace(/\.wav$/, ''));
    tracks.set(key, t);
  }
  const chunk = new RegExp('^' + SONG_RE + '$');
  const raw = [
    ...new Set([...txt.matchAll(/(?<![A-Za-z0-9_\-])([A-Za-z0-9_\-]+\.(?:wav|mp3|m4a|mp4|ogg|aac))/gi)].map(m => m[1]))
  ].filter(n => !chunk.test(n));
  return { tracks, raw };
}

// the pieces the caller hears while waiting, in order (his own songs, else the shared ones); the list is cached for two minutes
async function songsFor(ph) {
  if (!SD) return [];
  const now = Date.now();
  if (now - songsState.songCache.t > 120000) {
    try {
      songsState.songCache = { t: now, tracks: (await songList(now + 8000)).tracks };
    } catch (e) {
      if (!e.quiet) console.error(String(e.message).slice(0, 400));
      songsState.songCache.t = now - 90000;
    }
  }
  const all = [...songsState.songCache.tracks.values()];
  const mine = ph ? all.filter(t => t.owner === ph) : [];
  const use = (mine.length ? mine : all.filter(t => !t.owner)).sort((x, y) => (x.id < y.id ? -1 : 1));
  return use.flatMap(t => [...t.parts].sort());
}

// cuts an audio or video file into phone-format pieces and uploads them to the songs folder; owner = phone number, or empty for everyone
// fixedId and have: used for the files of assets/hold, so an upload that was cut off continues and nothing is uploaded twice
async function ingestSong(buf, owner, fixedId, have) {
  if (!SD) throw new Error('SONGS_EXT לא הוגדר');
  if (!FFMPEG) throw new Error('ffmpeg לא זמין בשרת');
  const id = fixedId || crypto.randomBytes(3).toString('hex');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'song-'));
  const done = [];
  try {
    fs.writeFileSync(path.join(dir, 'in.bin'), buf);
    await ffmpegRun(
      [
        '-i',
        path.join(dir, 'in.bin'),
        '-vn',
        ...tArg(SONG_MAX_SEC),
        '-af',
        PHONE_AF,
        '-ar',
        '8000',
        '-ac',
        '1',
        '-c:a',
        'pcm_s16le',
        '-f',
        'segment',
        '-segment_time',
        String(SEG_SEC),
        '-reset_timestamps',
        '1',
        path.join(dir, 'p%03d.wav')
      ],
      { timeout: 1800000, limit: SONG_MAX_SEC }
    );
    const files = fs
      .readdirSync(dir)
      .filter(f => /^p\d{3}\.wav$/.test(f))
      .sort();
    if (!files.length) throw new Error('הקובץ לא זוהה כקובץ שמע');
    const dl = Date.now() + 240000;
    const base = 'h' + (owner ? 'p' + owner : '') + 's' + id + 'x';
    let next = 0,
      failed = null;
    const worker = async () => {
      while (!failed) {
        const k = next++;
        if (k >= files.length) return;
        const name = base + String(k).padStart(3, '0');
        if (have && have.has(name)) continue;
        try {
          await upload(name, fs.readFileSync(path.join(dir, files[k])), dl, SD, 30000);
          done.push(name);
        } catch (e) {
          failed = e;
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (failed) {
      for (const n of done) del(n, SD);
      throw failed;
    }
    songsState.songCache.t = 0;
    return { id, parts: files.length };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// files that were dropped in the songs folder (for example through the Yemot file manager) are cut and replaced by pieces
let scanning = false;
const rawFail = {};
async function scanRaw() {
  if (!SD || scanning || !RAW_TOKEN) return;
  scanning = true;
  try {
    const l = await songList(Date.now() + 10000);
    const missing = [];
    for (const name of l.raw) {
      if ((rawFail[name] || 0) > Date.now()) continue;
      try {
        const r = await http(
          YM + 'DownloadFile?token=' + enc(TOKEN) + '&path=' + enc(yp(name, SD)),
          {},
          60000,
          Date.now() + 90000
        );
        const b = Buffer.from(await r.arrayBuffer());
        if (!r.ok || b.length < 1000 || b[0] === 0x7b)
          throw new Error(
            'download failed ' +
              r.status +
              ' ' +
              b.length +
              ' ' +
              b.subarray(0, 60).toString('utf8').replace(/\s+/g, ' ')
          );
        const mo = /^p(\d{7,15})[_\-]/.exec(name);
        await ingestSong(b, mo ? mo[1] : '');
        del(name, SD);
        console.log('song ingested from', name);
      } catch (e) {
        const gone = /does not exist/.test(e.message);
        rawFail[name] = gone ? Infinity : Date.now() + 3600000;
        if (gone) missing.push(name);
        else console.error('song ingest failed', name, String(e.message).slice(0, 120));
      }
    }
    if (missing.length)
      console.log(
        '[שירים] ' +
          missing.length +
          ' קבצים ברשימה של ' +
          SD +
          ' לא קיימים להורדה, מדלג עליהם (למשל ' +
          missing[0] +
          ')'
      );
  } catch (e) {
    if (!e.quiet) console.error('songs scan failed:', String(e.message).slice(0, 400));
  } finally {
    scanning = false;
  }
}
if (SD) {
  setTimeout(scanRaw, 20000).unref();
  setInterval(scanRaw, 600000).unref();
}
// the waiting music of the line: every audio file in assets/hold (HOLD_DIR), in the order of the file names, and assets/hold.mp3 (HOLD_FILE).
// the id of a song is its number in that order plus a hash of the file, so after a restart only missing pieces are uploaded
const HOLD_FILE = process.env.HOLD_FILE || path.join(ROOT, 'assets', 'hold.mp3');
const HOLD_DIR = process.env.HOLD_DIR || path.join(ROOT, 'assets', 'hold');
function holdSources() {
  const list = fs.existsSync(HOLD_DIR)
    ? fs
        .readdirSync(HOLD_DIR)
        .filter(f => /\.(mp3|wav|m4a|ogg|aac)$/i.test(f))
        .sort()
        .map(f => path.join(HOLD_DIR, f))
    : [];
  if (fs.existsSync(HOLD_FILE)) list.push(HOLD_FILE);
  return list.slice(0, 99);
}
async function uploadHoldMusic() {
  const files = holdSources();
  for (let i = 0; i < files.length; i++) {
    const name = path.basename(files[i]);
    try {
      const buf = fs.readFileSync(files[i]);
      const id = String(i + 1).padStart(2, '0') + crypto.createHash('sha1').update(buf).digest('hex').slice(0, 4);
      let tracks = new Map();
      try {
        tracks = (await songList(Date.now() + 10000)).tracks;
      } catch (e) {
        /* folder not created yet */
      }
      const t = tracks.get('s' + id);
      const r = await ingestSong(buf, '', id, t && t.parts);
      console.log('hold music ready:', name, r.parts, 'pieces');
    } catch (e) {
      console.error('hold music upload failed:', name, String(e.message).slice(0, 150));
    }
  }
}
if (SD && RAW_TOKEN) setTimeout(uploadHoldMusic, 8000).unref();

module.exports = { HOLD_CHAIN, HOLD_LAG_MS, SD, SEG_SEC, SONGS_PASS, ingestSong, songList, songsFor, songsState };
