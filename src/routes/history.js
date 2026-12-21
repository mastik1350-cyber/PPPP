// The /history endpoint (conversation history extension).
const { sp } = require('../core/util');
const { problemSay } = require('../core/diagnostics');
const { calls, idOf, newSession } = require('../call/session');
const { HD, flushSave, historyStep, phoneOf } = require('../call/history');
const { EXT_FIRST } = require('../call/extensions');
const { endCall } = require('../call/player');
const { turnStep } = require('../call/input');

function mount(app) {
  // the history extension: point an API extension of Yemot to https://<your service>/history
  app.all('/history', async (req, res) => {
    const q = { ...req.query, ...req.body };
    const id = idOf(q);
    res.type('text/plain');
    const T0 = Date.now();
    try {
      if (q.hangup === 'yes') {
        endCall(id);
        return res.send('noop=bye');
      }
      if (!HD) return res.send('id_list_message=t-' + sp('שלוחת ההיסטוריה עדיין לא הוגדרה'));
      const ph = phoneOf(q);
      if (!ph) return res.send('id_list_message=t-' + sp('לא זוהה מספר הטלפון ולכן אי אפשר להשמיע היסטוריה'));

      const s = calls[id] || (calls[id] = newSession(HD, EXT_FIRST.sys, '', { ph, hm: '', list: [], i: 0 }));
      s.t = Date.now();
      if (!s.hm) console.log(id, 'history start, params:', Object.keys(q).join(','));

      if (s.hm === 'talk') {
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
        return;
      }
      return res.send(await historyStep(s, q));
    } catch (e) {
      console.error(id, 'history fatal', e.message);
      if (!res.headersSent) res.send('id_list_message=t-' + problemSay(calls[id], e, 'שגיאה בשלוחת ההיסטוריה'));
    }
  });
}

module.exports = { mount };
