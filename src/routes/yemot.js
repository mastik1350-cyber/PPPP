// The /yemot endpoint of the phone line.
const { sleep } = require('../core/util');
const { YM } = require('../core/config');
const { problemSay } = require('../core/diagnostics');
const { TOKEN, http } = require('../yemot/client');
const { MENU_OPEN, calls, idOf, newSession, tapAny } = require('../call/session');
const { flushSave, phoneOf } = require('../call/history');
const { EXTS, EXT_FIRST } = require('../call/extensions');
const { PIN_ASK, needPin, pinAsk } = require('../call/pin');
const { endCall } = require('../call/player');
const { loadPrefs } = require('../call/prefs');
const { ensureBeep, turnStep } = require('../call/input');

// the opening message can be a recording made by Gemini; it is played when the file greet.wav exists in the extension
const greetOk = {};
async function greetFile(d, deadline) {
  // IGNORE_GREET_FILE=1: never play greet.wav, the opening message is the text greeting (GREETING / the g field / "שלום")
  if (process.env.IGNORE_GREET_FILE === '1') return false;
  if (greetOk[d] !== undefined) return greetOk[d];
  try {
    const r = await http(
      YM + 'GetIVR2Dir?token=' + encodeURIComponent(TOKEN) + '&path=' + encodeURIComponent('ivr2:' + d),
      {},
      3500,
      deadline
    );
    const j = await r.json().catch(() => ({}));
    if (j.responseStatus !== 'OK') return false;
    greetOk[d] = JSON.stringify(j).includes('greet.wav');
    return greetOk[d];
  } catch (e) {
    return false;
  }
}

function mount(app) {
  app.all(['/yemot', '/yemot/:e'], async (req, res) => {
    const q = { ...req.query, ...req.body };
    const id = idOf(q);
    res.type('text/plain');
    const T0 = Date.now();
    const ext = EXTS[String(req.params.e || '')] || EXT_FIRST;
    try {
      if (q.hangup === 'yes') {
        endCall(id);
        return res.send('noop=bye');
      }

      const s = calls[id] || (calls[id] = newSession(ext.d, ext.sys, ext.g, { ph: phoneOf(q) }));
      loadPrefs(s).catch(() => {});
      s.t = Date.now();

      // first request of the call: the opening message, then the line waits for typing or for silence (recording)
      if (!s.mode) {
        const hasGreet = (
          await Promise.all([
            greetFile(s.d, Date.now() + 4000),
            Promise.race([ensureBeep(s.d), sleep(5000).then(() => false)])
          ])
        )[0];
        const g = hasGreet ? 'f-' + s.d + '/greet' : 't-' + s.g;
        if (needPin(s)) return res.send(pinAsk(s, g + '.t-' + PIN_ASK));
        return res.send(tapAny(s, g, MENU_OPEN));
      }
      console.log(
        id,
        'req',
        s.mode || '-',
        'in',
        s.mode === 'pin' ? '"***"' : JSON.stringify(q[s.p] === undefined ? null : q[s.p])
      );
      const out = await turnStep(s, q, id, T0);
      res.send(out);
      flushSave(s);
    } catch (e) {
      // last resort: always answer Yemot with plain text, never HTML or an empty reply
      console.error(id, 'fatal', e.message);
      if (!res.headersSent) res.send('id_list_message=t-' + problemSay(calls[id], e, 'שגיאה כללית בבקשה מימות'));
    }
  });
}

module.exports = { mount, greetOk };
