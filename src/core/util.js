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
const fs = require('fs');
// Free memory left in THIS container, in MiB — cgroup-aware (the number that actually matters on Render, where
// os.freemem() reports the host machine's memory, not this container's own small slice of it). Falls back to
// os.freemem() when no cgroup files are present (e.g. running outside a container). Used to refuse a new browser
// tab/session gracefully with a clear message instead of risking the whole process getting OOM-killed.
function availableMemMiB() {
  const read = p => { try { return fs.readFileSync(p, 'utf8').trim(); } catch (e) { return null; } };
  const v2max = read('/sys/fs/cgroup/memory.max');
  const v2cur = read('/sys/fs/cgroup/memory.current');
  if (v2max && v2cur && v2max !== 'max') return Math.max(0, (Number(v2max) - Number(v2cur)) / 1048576);
  const v1max = read('/sys/fs/cgroup/memory/memory.limit_in_bytes');
  const v1cur = read('/sys/fs/cgroup/memory/memory.usage_in_bytes');
  if (v1max && v1cur && Number(v1max) < 1e15) return Math.max(0, (Number(v1max) - Number(v1cur)) / 1048576);
  return require('os').freemem() / 1048576;
}
const isBudget = e => !!(e && e.budget);
const rot = { text: 0, tts: 0 };
const RETRY_STATUS = [429, 500, 502, 503, 504];

module.exports = { RETRY_STATUS, availableMemMiB, isBudget, mbLimit, minLimit, rot, safeEq, sleep, sp, tArg };
