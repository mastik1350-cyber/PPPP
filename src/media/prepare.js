// Downloads a file, converts it to phone audio and uploads it to the extension.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { tArg } = require('../core/util');
const { FFMPEG, MEDIA_MAX_BYTES, MEDIA_MAX_SEC, MEDIA_PREP_MS } = require('../core/config');
const { http, upload } = require('../yemot/client');
const { announce } = require('../core/status');
const { makeProg } = require('./progress');
const { voiceCheck } = require('../ai/voice-check');
const { PHONE_AF, ffmpegRun } = require('./ffmpeg');

// downloads the file, converts it to a phone wav (8 kHz mono) and uploads it to the extension; a ready file is reused
const mediaDone = {};
async function prepareMedia(m, d, dl0, s) {
  const name = 'mf' + crypto.createHash('sha1').update(m.u).digest('hex').slice(0, 12);
  const key = d + '/' + name;
  if (mediaDone[key]) return { name };
  const dl = dl0 || Date.now() + MEDIA_PREP_MS;
  const tmp = path.join(os.tmpdir(), name + '-' + crypto.randomBytes(3).toString('hex'));
  try {
    announce(s, 'מוריד קובץ לשרת');
    const r = await http(m.u, { redirect: 'follow' }, Math.max(60000, dl - Date.now()), dl);
    if (!r.ok) throw new Error('media download ' + r.status);
    if (Number(r.headers.get('content-length') || 0) > MEDIA_MAX_BYTES) throw new Error('media file too large');
    const out = fs.createWriteStream(tmp + '.in');
    const reader = r.body.getReader();
    const prDl = makeProg(s, 'הורדה'),
      total = Number(r.headers.get('content-length') || 0);
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (total) prDl.set((got / total) * 100);
      if (got > MEDIA_MAX_BYTES) {
        reader.cancel().catch(() => {});
        throw new Error('media file too large');
      }
      if (!out.write(value)) await new Promise(res => out.once('drain', res));
    }
    await new Promise((res, rej) => out.end(e => (e ? rej(e) : res())));
    await voiceCheck(tmp + '.in', key, dl);
    let buf;
    if (FFMPEG) {
      announce(s, 'מחלץ אודיו');
      await ffmpegRun(
        [
          '-i',
          tmp + '.in',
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
          tmp + '.wav'
        ],
        { timeout: Math.max(5000, dl - Date.now()), limit: MEDIA_MAX_SEC, s }
      );
      buf = fs.readFileSync(tmp + '.wav');
    } else {
      buf = fs.readFileSync(tmp + '.in'); // no ffmpeg: Yemot converts the upload itself (works for mp3 and wav)
    }
    announce(s, 'מכין את הקובץ להשמעה');
    await upload(name, buf, dl, d, Math.max(60000, dl - Date.now()));
    mediaDone[key] = true;
    return { name };
  } finally {
    for (const x of ['.in', '.wav']) fs.rm(tmp + x, { force: true }, () => {});
  }
}

module.exports = { mediaDone, prepareMedia };
