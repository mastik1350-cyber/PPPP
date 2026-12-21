// Small shared helpers: phone-safe text, sleep, limits, timing-safe compare.
const crypto = require('crypto');

// NO LIMITS by default (file size, audio length, download time). A positive number in the variable brings a limit back (0 or empty = no limit)
const mbLimit = v => {
  const n = parseInt(v, 10);
  return n > 0 ? n * 1048576 : Infinity;
};
const minLimit = v => {
  const n = parseInt(v, 10);
  return n > 0 ? n * 60 : Infinity;
};
const tArg = sec => (Number.isFinite(sec) ? ['-t', String(sec)] : []); // ffmpeg: cut the audio only when a length limit was set
const safeEq = (a, b) => {
  const x = Buffer.from(String(a)),
    y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// Yemot cannot read these characters inside t- text, and , = break the read= syntax
// a geresh inside a word (ג'ויש) becomes the Hebrew geresh ׳ so the word stays whole; the other characters that Yemot uses as syntax become spaces
const sp = s =>
  String(s)
    .replace(/(\p{L})['’‘`](?=\p{L})/gu, '$1׳')
    .replace(/[.\-"'&|,=]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isBudget = e => !!(e && e.budget);
const rot = { text: 0, tts: 0 };
const RETRY_STATUS = [429, 500, 502, 503, 504];

module.exports = { RETRY_STATUS, isBudget, mbLimit, minLimit, rot, safeEq, sleep, sp, tArg };
