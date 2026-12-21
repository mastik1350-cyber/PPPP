// voiceCheck: every played file is checked on the audio itself (always on, see CLAUDE.md).
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const execFileP = require('util').promisify(require('child_process').execFile);
const { VOICE_PROMPT, voiceVerdict } = require('../safety/filters');
const { isBudget } = require('../core/util');
const { FFMPEG } = require('../core/config');
const { textGen } = require('./gemini');

// ---------- voiceCheck: always on, no switch (see CLAUDE.md) ----------
// samples of the real sound are heard by the model. A song with a woman's or a girl's voice, or one the check is not sure about,
// or one the check could not run on, is NOT played ("when in doubt, block"). A file with no voice at all, or men only, is allowed.
// This is an AI check on the sound itself: it lowers the risk a lot, it is not a guarantee.
const voiceOk = {};
async function voiceCheck(input, key, dl) {
  if (voiceOk[key]) return;
  const block = why => {
    const e = new Error('blocked: ' + why);
    e.blocked = true;
    return e;
  };
  if (!FFMPEG) throw block('no ffmpeg to take samples');
  let dur = 0;
  try {
    await execFileP(FFMPEG, ['-i', input], { timeout: 30000 });
  } catch (e) {
    const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(String(e.stderr || ''));
    if (m) dur = +m[1] * 3600 + +m[2] * 60 + +m[3];
  }
  if (!(dur > 0)) throw block('unknown length');
  const LEN = 25,
    starts = dur <= 70 ? [0] : [0.05, 0.4, 0.75].map(p => Math.max(0, Math.min(dur * p, dur - LEN)));
  const base = path.join(os.tmpdir(), 'vc-' + crypto.randomBytes(5).toString('hex'));
  const parts = [],
    files = [];
  try {
    for (let i = 0; i < starts.length; i++) {
      const f = base + '-' + i + '.mp3';
      files.push(f);
      await execFileP(
        FFMPEG,
        [
          '-y',
          '-ss',
          String(starts[i]),
          '-t',
          String(dur <= 70 ? Math.min(dur, 60) : LEN),
          '-i',
          input,
          '-vn',
          '-ac',
          '1',
          '-ar',
          '16000',
          '-b:a',
          '32k',
          '-f',
          'mp3',
          f
        ],
        { timeout: 60000 }
      );
      parts.push(
        { text: 'Clip ' + (i + 1) + ':' },
        { inlineData: { mimeType: 'audio/mpeg', data: fs.readFileSync(f).toString('base64') } }
      );
    }
    parts.push({ text: VOICE_PROMPT });
    const a = await textGen({ contents: [{ role: 'user', parts }] }, dl);
    const t = ((((a.candidates || [])[0] || {}).content || {}).parts || []).map(p => p.text || '').join('');
    const m = /\{[\s\S]*\}/.exec(t);
    let j = null;
    try {
      j = m && JSON.parse(m[0]);
    } catch (e) {}
    const why = voiceVerdict(j);
    if (why) throw block(why);
    voiceOk[key] = true;
  } catch (e) {
    if (e.blocked || isBudget(e)) throw e;
    console.error('voiceCheck failed (blocked):', String(e.stderr || e.message).slice(0, 160));
    throw block('check failed');
  } finally {
    for (const f of files) fs.rm(f, { force: true }, () => {});
  }
}

module.exports = { voiceCheck };
