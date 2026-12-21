// Call state and the building blocks of Yemot read= commands.
const crypto = require('crypto');
const { sp } = require('../core/util');
const { REC_MAX } = require('../core/config');
const { isAdmin } = require('../core/diagnostics');

const calls = {};

// drop state of calls that never sent hangup
setInterval(() => {
  const now = Date.now();
  for (const id of Object.keys(calls)) if (now - calls[id].t > 3600000) delete calls[id];
}, 600000).unref();
const DRIVE_DONE = sp('הסרטון הועלה לדרייב');
const DRIVE_FAIL = sp('ההעלאה לדרייב נכשלה');
// the notice that an upload ended is played at the next message of the call (once)
function dn(s) {
  let pre = '';
  if (s && s.progQ && s.progQ.length) {
    pre = 't-' + sp(s.progQ.map(x => x.text).join('. ')) + '.';
    s.progQ = [];
  }
  const n = s && s.driveNote;
  if (!n) return pre;
  s.driveNote = '';
  const why = n === 'failed' && s.driveWhy && isAdmin(s) ? ' ' + sp(s.driveWhy) : '';
  s.driveWhy = '';
  return pre + 't-' + (n === 'done' ? DRIVE_DONE : DRIVE_FAIL) + why + '.';
}

// ---------- shared helpers of the call flow ----------
const idOf = q =>
  String(q.ApiCallId || 'x')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(-24) || 'x';
const newSession = (d, sys, g, extra) =>
  Object.assign(
    {
      d,
      sys,
      g,
      n: 0,
      hn: 0,
      mode: '',
      job: null,
      vc: '',
      pace: '',
      len: '',
      h: [],
      p: '',
      name: '',
      r: '',
      t: 0,
      e: crypto.randomBytes(3).toString('hex')
    },
    extra || {}
  );

// every turn uses a new parameter and file name, because Yemot accumulates parameters across requests
// (s.e keeps the names unique even if this server restarted in the middle of a call)
const askFor = (s, pre) => {
  s.n++;
  s.mode = 'rec';
  s.p = 'Q' + s.e + s.n;
  s.name = 'q' + s.e + 'n' + s.n;
  return 'read=' + dn(s) + pre + '=' + s.p + ',no,record,' + s.d + ',' + s.name + ',no,,,1,' + REC_MAX;
};
// asks for a single key press
const tapFor = (s, pre) => {
  s.n++;
  s.p = 'M' + s.e + s.n;
  return 'read=' + pre + '=' + s.p + ',no,1,1,7,No';
};
// how long the line waits for the next key while typing (the whole question is typed in one read)
const KB_WAIT = Math.min(60, Math.max(3, parseInt(process.env.KBD_WAIT, 10) || 20));
const MENU = sp('להקלטה הקש 1 להקלדה הקש 2');
// the menu of the opening message (after the greeting)
const MENU_OPEN = sp('להקלטת שאלה הקש 1 להקלדה הקש 2');
const WAIT_SEC = Math.min(15, Math.max(2, parseInt(process.env.INPUT_WAIT_SEC, 10) || 7));
// Yemot does not accept 0 as the minimum of digits: silence is allowed with the "allow empty" fields (Ok + the value that is sent instead of digits)
const EMPTY = 'None';
const TAP_EMPTY = ',No,no,no,,,,Ok,' + EMPTY;
const digitsOf = v => {
  const x = String(v == null ? '' : v).trim();
  return x === EMPTY ? '' : x;
};
// the menu: 1 = record the question, 2 = type it; it is played after the opening message and after every answer
const tapAny = (s, pre, menu) => {
  s.n++;
  s.mode = 'menu';
  s.p = 'K' + s.e + s.n;
  return 'read=' + dn(s) + pre + '.t-' + (menu || MENU) + '=' + s.p + ',no,1,1,' + WAIT_SEC + TAP_EMPTY;
};
// the answer is played in its own read: a key pressed while it plays stops it and moves on to the next question
const ansFor = (s, pre) => {
  s.n++;
  s.mode = 'ans';
  s.p = 'A' + s.e + s.n;
  return 'read=' + pre + '=' + s.p + ',no,1,1,1' + TAP_EMPTY;
};
// AUTO_NEXT=off brings back the menu (1 record, 2 type) after every answer
const AUTO_NEXT =
  String(process.env.AUTO_NEXT || '')
    .trim()
    .toLowerCase() !== 'off';
const SILENCE_LEVEL = Number(process.env.SILENCE_LEVEL) || 150;
// average loudness of a 16 bit PCM wav (0 to 32767), or -1 when the format is not PCM 16 and cannot be measured
function recLevel(buf) {
  try {
    let p = 12,
      fmt = 0,
      bits = 0;
    while (p + 8 <= buf.length) {
      const id = buf.toString('ascii', p, p + 4),
        sz = buf.readUInt32LE(p + 4);
      if (id === 'fmt ') {
        fmt = buf.readUInt16LE(p + 8);
        bits = buf.readUInt16LE(p + 22);
      }
      if (id === 'data') {
        if (fmt !== 1 || bits !== 16) return -1;
        const end = Math.min(buf.length, p + 8 + sz);
        let sum = 0,
          n = 0;
        for (let i = p + 8; i + 1 < end; i += 2) {
          sum += Math.abs(buf.readInt16LE(i));
          n++;
        }
        return n ? Math.round(sum / n) : 0;
      }
      p += 8 + sz + (sz & 1);
    }
  } catch (e) {}
  return -1;
}

module.exports = {
  AUTO_NEXT,
  KB_WAIT,
  MENU_OPEN,
  SILENCE_LEVEL,
  TAP_EMPTY,
  ansFor,
  askFor,
  calls,
  digitsOf,
  dn,
  idOf,
  newSession,
  recLevel,
  tapAny,
  tapFor
};
