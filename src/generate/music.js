// Song generation through a replaceable music provider.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { FFMPEG } = require('../core/config');
const { withHint } = require('../core/diagnostics');
const { http } = require('../yemot/client');
const { OBJ, STR } = require('../ai/schema');
const { announce } = require('../core/status');
const { shortName } = require('../media/progress');
const { PHONE_AF, ffmpegRun } = require('../media/ffmpeg');
const { keepGenerated } = require('./podcast');

// ---- stage 6: song generation. The provider is a small replaceable object (MUSIC_PROVIDERS); MUSIC_PROVIDER picks it ----
// Checked in the Gemini API documentation (Oct 2026): model lyria-3.5 (full song, about two minutes) and lyria-3-clip-preview (30 seconds),
// POST models/<model>:generateContent with x-goog-api-key, the answer has text parts (lyrics) and an inlineData part (mp3).
// The pricing page says there is NO free tier for these models via the API (about $0.08 per song and $0.04 per clip): MUSIC_API_KEY must belong to a project with billing.
const MUSIC_ON =
  String(process.env.MUSIC || '')
    .trim()
    .toLowerCase() !== 'off';
const MUSIC_KEY = String(process.env.MUSIC_API_KEY || '').trim();
const MUSIC_DAILY_MAX = parseInt(process.env.MUSIC_DAILY_MAX, 10) || 5;
const musicCount = { day: '', n: 0 };
const MUSIC_PROVIDERS = {
  lyria: {
    base: process.env.MUSIC_BASE || 'https://generativelanguage.googleapis.com/v1beta/models/',
    model: String(process.env.MUSIC_MODEL || '').trim() || 'lyria-3.5',
    clip: String(process.env.MUSIC_CLIP_MODEL || '').trim() || 'lyria-3-clip-preview',
    // returns { audio: Buffer (mp3), mime, lyrics }
    async generate(req, key, deadline) {
      const model = req.short ? this.clip : this.model;
      const lang = req.language || 'Hebrew';
      let prompt =
        'Create ' +
        (req.short ? 'a 30-second ' : 'a full-length ') +
        (req.style ? req.style + ' ' : '') +
        (req.instrumental ? 'instrumental track, no vocals' : 'song') +
        ' about: ' +
        req.topic +
        '.';
      if (!req.instrumental) prompt += ' The lyrics are in ' + lang + '.';
      if (req.lyrics) prompt += '\n\nUse exactly these lyrics:\n' + req.lyrics;
      const r = await http(
        this.base + model + ':generateContent',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
        },
        170000,
        deadline
      );
      const body = await r.text();
      if (!r.ok) {
        const e = new Error('music ' + r.status + ' ' + body.replace(/\s+/g, ' ').slice(0, 200));
        e.status = r.status;
        throw e;
      }
      let j = {};
      try {
        j = JSON.parse(body);
      } catch (e) {
        /* handled below */
      }
      const parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
      const ap = parts.find(p => p.inlineData && p.inlineData.data);
      if (!ap)
        throw new Error(
          'music blocked or empty: ' +
            JSON.stringify(
              j.promptFeedback || (j.candidates && j.candidates[0] && j.candidates[0].finishReason) || ''
            ).slice(0, 120)
        );
      return {
        audio: Buffer.from(ap.inlineData.data, 'base64'),
        mime: ap.inlineData.mimeType || 'audio/mpeg',
        lyrics: parts
          .filter(p => p.text)
          .map(p => p.text)
          .join('\n')
      };
    }
  }
};
const MUSIC_PROV =
  MUSIC_PROVIDERS[String(process.env.MUSIC_PROVIDER || 'lyria').toLowerCase()] || MUSIC_PROVIDERS.lyria;
const SONG_DECL = {
  name: 'generate_song',
  description:
    'Compose a new original song with AI and play it to the caller. Call ONLY when the user asked to create or compose a song (not to find an existing one).',
  parameters: OBJ(
    {
      topic: STR('What the song is about'),
      style: STR('Optional: musical style, for example pop, jazz, slow, cheerful'),
      lyrics: STR('Optional: lyrics that the user dictated'),
      short: { type: 'BOOLEAN', description: 'true for a 30 second clip, false (default) for a full song' },
      instrumental: { type: 'BOOLEAN', description: 'true for music without singing' }
    },
    ['topic']
  )
};
const SONG_HINT =
  ' יש לך כלי generate_song שמלחין שיר חדש. הפעל אותו רק כשהמשתמש ביקש ליצור או להלחין שיר חדש, ולא לחפש שיר קיים (לזה יש search_media). אחרי שהפעלת אותו ענה במשפט אחד בלבד: מלחין את השיר.';
async function makeSong(s, args) {
  const today = new Date().toISOString().slice(0, 10);
  if (musicCount.day !== today) {
    musicCount.day = today;
    musicCount.n = 0;
  }
  if (musicCount.n >= MUSIC_DAILY_MAX) throw new Error('music daily limit');
  announce(s, 'מלחין את השיר');
  const dl = Date.now() + 170000;
  musicCount.n++;
  let r;
  try {
    r = await MUSIC_PROV.generate(
      {
        topic: String(args.topic).slice(0, 300),
        style: String(args.style || '').slice(0, 80),
        lyrics: String(args.lyrics || '').slice(0, 1500),
        short: args.short === true,
        instrumental: args.instrumental === true
      },
      MUSIC_KEY,
      dl
    );
  } catch (e) {
    musicCount.n--;
    throw e;
  }
  await keepGenerated(s, r.audio, shortName(args.topic) + ' שיר', true);
  const title = shortName(args.topic);
  if (!FFMPEG) throw new Error('ffmpeg missing: the song cannot be played');
  const tmp = path.join(os.tmpdir(), 'song-' + crypto.randomBytes(4).toString('hex'));
  try {
    fs.writeFileSync(tmp + '.in', r.audio);
    announce(s, 'מכין את השיר להשמעה');
    await ffmpegRun(
      [
        '-i',
        tmp + '.in',
        '-vn',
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
      { timeout: 120000, limit: 600, s }
    );
    return { wav: fs.readFileSync(tmp + '.wav'), title };
  } finally {
    for (const x of ['.in', '.wav']) fs.rm(tmp + x, { force: true }, () => {});
  }
}
function startSong(s, args) {
  if (!MUSIC_ON) return { error: 'song generation is off', tell_user: 'יצירת שירים כבויה בשרת' };
  if (!MUSIC_KEY)
    return {
      error: 'music key missing',
      tell_user:
        'חסר מפתח ליצירת שירים. צריך להגדיר MUSIC_API_KEY בהגדרות של השרת. שים לב שאין מסלול חינמי ל-API של ליריה'
    };
  if (!String(args.topic || '').trim()) return { error: 'missing topic' };
  s.mediaNote = { kind: 'שיר שנוצר', title: String(args.topic || '').slice(0, 100) };
  s.mediaJob = true;
  s.lastItem = null;
  s.mediaP = makeSong(s, args).catch(e => {
    console.error('song failed:', withHint(String(e.message).slice(0, 150)));
    return {
      error:
        'music ' +
        (/music (daily limit|key missing|blocked)/.test(e.message) ? e.message : (e.status || '') + ' ' + e.message)
    };
  });
  return { status: 'the song is being composed and will be played after your reply' };
}

module.exports = { MUSIC_KEY, MUSIC_ON, MUSIC_PROV, SONG_DECL, SONG_HINT, startSong };
