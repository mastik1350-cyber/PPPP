// What the caller hears while waiting: wait messages and the next status.
const { sp } = require('../core/util');
const { TAP_EMPTY } = require('./session');

// spoken status messages while the answer is being prepared
const WAIT_MSG = sp('חכה שנייה');
const WAIT_AGAIN = sp('חכה קצת');
const WAIT_REPEAT_MS = Math.min(30000, Math.max(4000, parseInt(process.env.WAIT_REPEAT_SEC, 10) * 1000 || 10000));
// a new signal that fires when the next status is announced (used while the line waits without hold music)
function armStatus(s) {
  s.statusSig = new Promise(res => {
    s.onStatus = res;
  });
}
// returns a short read= that plays the next status message, or '' when there is nothing new to say
function statusMsg(s) {
  let msg = '';
  if (!s.waitSaid) {
    s.waitSaid = true;
    msg = WAIT_MSG;
  } else if (s.say && s.say.length) {
    // the latest status is what is happening now, but quarters of progress that were not said yet are said before it
    const latest = s.say[s.say.length - 1];
    const pend = (s.progPend || []).filter(x => x !== latest);
    msg = sp((pend.length ? pend.join(' ') + ' ' : '') + latest); // no dot inside: in a Yemot read= a dot separates the messages, and a dot in a text breaks the command and drops the call
    s.say = [];
    s.progPend = [];
    s.lastSay = latest;
  }
  if (!msg) return '';
  s.hn++;
  return 'read=t-' + msg + '=H' + s.e + s.hn + ',no,1,1,1' + TAP_EMPTY;
}

module.exports = { WAIT_AGAIN, WAIT_REPEAT_MS, armStatus, statusMsg };
