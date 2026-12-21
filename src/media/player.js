// Player machinery: a file is cut into short pieces that are uploaded ahead of playing.
const { sp } = require('../core/util');
const { del, upload } = require('../yemot/client');
const { TAP_EMPTY, dn, tapAny } = require('../call/session');
const { pcmOf, to8k, wav } = require('../ai/tts');

// ---- playback with control: the file is cut into short pieces (PL_SEG_SEC), a few pieces are played per request and the line listens to a key between them ----
// keys while a file plays: 5 pause / resume, 4 back, 6 forward, 0 stop; 1 or 2 stop and record / type the next question
const PLAYER_ON =
  String(process.env.PLAYER || '')
    .trim()
    .toLowerCase() !== 'off';
const PL_SEG_SEC = Math.min(30, Math.max(4, parseInt(process.env.PL_SEG_SEC, 10) || 10));
const PL_CHAIN = Math.min(6, Math.max(1, parseInt(process.env.PL_CHAIN, 10) || 3));
const PL_SKIP_SEC = Math.max(PL_SEG_SEC, parseInt(process.env.PL_SKIP_SEC, 10) || 30);
const PL_PAUSE_WAIT = Math.min(60, Math.max(5, parseInt(process.env.PL_PAUSE_WAIT_SEC, 10) || 30));
const PL_PAUSE_MAX = Math.max(1, Math.round(((parseInt(process.env.PL_PAUSE_MAX_MIN, 10) || 3) * 60) / PL_PAUSE_WAIT));
const PL_AHEAD = 3; // pieces that are uploaded ahead of the one that plays
const PL_HELP = sp('לשליטה בהשמעה הקש חמש להשהיה ולהמשך, ארבע אחורה, שש קדימה, ואפס לעצירה');
const plPad = n => String(n).padStart(3, '0');
// a wav (8 kHz, 16 bit, mono) in memory becomes a player; the first pieces are uploaded at once, the rest ahead of playing
function startPlayer(s, r) {
  stopPlayer(s);
  const x = pcmOf(r.wav);
  const pcm = x.rate === 8000 ? x.pcm : to8k(x).pcm;
  const segBytes = PL_SEG_SEC * 16000;
  s.pl = {
    pcm,
    segBytes,
    segCount: Math.max(1, Math.ceil(pcm.length / segBytes)),
    pos: 0,
    ups: {},
    base: 'pl' + s.e + String(Date.now() % 100000),
    d: s.d,
    title: r.title || '',
    paused: false,
    idle: 0,
    startSeg: 0,
    chainLen: 0,
    t0: 0
  };
  s.plStart = true;
  console.log(
    '[player] ' + (r.title || 'file') + ': ' + Math.round(pcm.length / 16000) + ' sec, ' + s.pl.segCount + ' pieces'
  );
}
function stopPlayer(s) {
  const pl = s && s.pl;
  if (!pl) return;
  s.pl = null;
  for (const i of Object.keys(pl.ups)) del(pl.base + 'x' + plPad(i), pl.d);
  pl.pcm = null;
}
const plName = (pl, i) => pl.base + 'x' + plPad(i);
// makes sure the pieces from..from+count-1 are uploaded (or being uploaded); resolves when the first `need` of them are ready
function plEnsure(pl, from, count, need) {
  const waits = [];
  for (let i = from; i < Math.min(pl.segCount, from + count); i++) {
    if (!pl.ups[i]) {
      const buf = wav(pl.pcm.subarray(i * pl.segBytes, Math.min(pl.pcm.length, (i + 1) * pl.segBytes)), 8000);
      pl.ups[i] = upload(plName(pl, i), buf, Date.now() + 60000, pl.d, 45000)
        .then(() => true)
        .catch(e => {
          console.error('[player] upload of piece ' + i + ' failed:', String(e.message).slice(0, 100));
          delete pl.ups[i];
          return false;
        });
    }
    if (i < from + need) waits.push(pl.ups[i]);
  }
  for (const k of Object.keys(pl.ups))
    if (Number(k) < from - 2) {
      del(plName(pl, Number(k)), pl.d);
      delete pl.ups[k];
    }
  return Promise.all(waits).then(r => r.every(Boolean));
}
// the read of Yemot that plays the next pieces and then waits one second for a key
async function plRead(s, pre) {
  const pl = s.pl;
  const n = Math.min(PL_CHAIN, pl.segCount - pl.pos);
  const ok = await plEnsure(pl, pl.pos, n + PL_AHEAD, n);
  if (!ok) {
    stopPlayer(s);
    return tapAny(s, 't-' + sp('ההשמעה נכשלה'));
  }
  const files = [];
  for (let k = 0; k < n; k++) files.push('f-' + pl.d + '/' + plName(pl, pl.pos + k));
  pl.startSeg = pl.pos;
  pl.chainLen = n;
  pl.t0 = Date.now();
  pl.paused = false;
  s.n++;
  s.mode = 'player';
  s.p = 'L' + s.e + s.n;
  return 'read=' + dn(s) + (pre ? pre + '.' : '') + files.join('.') + '=' + s.p + ',no,1,1,1' + TAP_EMPTY;
}
function plPausedRead(s, pre) {
  const pl = s.pl;
  pl.paused = true;
  s.n++;
  s.mode = 'player';
  s.p = 'L' + s.e + s.n;
  return 'read=' + dn(s) + 't-' + sp(pre) + '=' + s.p + ',no,1,1,' + PL_PAUSE_WAIT + TAP_EMPTY;
}

module.exports = {
  PLAYER_ON,
  PL_HELP,
  PL_PAUSE_MAX,
  PL_SEG_SEC,
  PL_SKIP_SEC,
  plPausedRead,
  plRead,
  startPlayer,
  stopPlayer
};
