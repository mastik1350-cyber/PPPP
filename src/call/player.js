// Playback keys (pause, back, forward, stop) and the end of a call.
const web = require('../browser/webbrowse');
const { sp } = require('../core/util');
const { AGAIN } = require('../core/config');
const { del } = require('../yemot/client');
const { calls, digitsOf, tapAny } = require('./session');
const { makeTitle } = require('./history');
const {
  PL_HELP,
  PL_PAUSE_MAX,
  PL_SEG_SEC,
  PL_SKIP_SEC,
  plPausedRead,
  plRead,
  startPlayer,
  stopPlayer
} = require('../media/player');

// a podcast that was ready only after the answer: it is played at the next request
function podReadyStep(s) {
  const r = s.podReady;
  s.podReady = null;
  if (r && r.note)
    s.save = {
      qt: 'פודקאסט שהוכן ברקע',
      at:
        'הושמע בקו: ' +
        r.note.kind +
        (r.note.title ? ' - ' + r.note.title : '') +
        (r.text ? '\nתמליל הפודקאסט:\n' + r.text : '')
    };
  startPlayer(s, r);
  return playerFirst(s, 't-' + sp('הפודקאסט מוכן'));
}
// the answer of the turn is played first, then the file
function playerFirst(s, pre) {
  const help = s.plHelp ? '' : '.t-' + PL_HELP;
  s.plHelp = true;
  s.plStart = false;
  return plRead(s, pre + '.t-' + sp('משמיע קובץ') + help);
}
async function playerStep(s, q, id, T0) {
  const pl = s.pl;
  if (!pl) {
    s.mode = 'menu';
    return tapAny(s, 't-' + AGAIN);
  }
  const d = digitsOf(q[s.p]);
  if (!pl.paused) {
    // how many pieces were heard before the key (all of them when no key was pressed)
    const heard = d ? Math.min(pl.chainLen, Math.floor((Date.now() - pl.t0) / (PL_SEG_SEC * 1000))) : pl.chainLen;
    pl.pos = pl.startSeg + heard;
  }
  const skip = Math.ceil(PL_SKIP_SEC / PL_SEG_SEC);
  if (d === '0') {
    stopPlayer(s);
    return tapAny(s, 't-' + sp('ההשמעה הופסקה'));
  }
  if (d === '1' || d === '2') {
    stopPlayer(s);
    s.mode = 'menu';
    return callInput.turnStep(s, q, id, T0);
  }
  if (d === '5') {
    if (!pl.paused) {
      pl.idle = 0;
      return plPausedRead(s, 'מושהה. להמשך הקש חמש');
    }
    pl.idle = 0;
    return plRead(s, 't-' + sp('ממשיך'));
  }
  if (d === '4') {
    pl.pos = Math.max(0, pl.pos - skip - (pl.paused ? 0 : 0));
    pl.idle = 0;
    return plRead(s, 't-' + sp('אחורה'));
  }
  if (d === '6') {
    pl.pos = Math.min(pl.segCount, pl.pos + skip);
    pl.idle = 0;
    if (pl.pos >= pl.segCount) {
      stopPlayer(s);
      return tapAny(s, 't-' + sp('הגעת לסוף הקובץ'));
    }
    return plRead(s, 't-' + sp('קדימה'));
  }
  if (pl.paused) {
    // nothing pressed while paused: wait again, and stop after PL_PAUSE_MAX waits
    if (++pl.idle >= PL_PAUSE_MAX) {
      stopPlayer(s);
      return tapAny(s, 't-' + sp('ההשמעה הופסקה כי עבר זמן רב'));
    }
    return plPausedRead(s, 'מושהה. להמשך הקש חמש');
  }
  if (pl.pos >= pl.segCount) {
    // the file ended by itself: the line goes on as after any answer
    stopPlayer(s);
    s.mode = 'ans';
    return callInput.turnStep(s, Object.assign({}, q, { [s.p]: '' }), id, T0);
  }
  return plRead(s, '');
}

function endCall(id) {
  const old = calls[id];
  if (old && old.r) del(old.r, old.d);
  if (old && old.pl) stopPlayer(old);
  if (old && old.web) web.close(old).catch(() => {});
  if (old && !old.titled && old.tn >= 1) makeTitle(old); // the end of the call: a conversation that has no title yet gets one
  delete calls[id];
}

Object.assign(module.exports, { endCall, playerFirst, playerStep, podReadyStep });
const callInput = require('./input'); // circular call flow: used only inside functions
