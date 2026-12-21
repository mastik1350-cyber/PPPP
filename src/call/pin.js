// Personal PIN typed on the phone keys.
const crypto = require('crypto');
const { sp } = require('../core/util');
const { HAS_PERSONAL, PERSONAL_PHONES, PERSONAL_PIN, phoneKey } = require('../core/config');
const { KB_WAIT, MENU_OPEN, TAP_EMPTY, digitsOf, dn, tapAny } = require('./session');

// ---- the PIN ----
const pinFails = {};
const pinLocked = k => (pinFails[k] = (pinFails[k] || []).filter(t => Date.now() - t < 1800000)).length >= 5;
const needPin = s =>
  HAS_PERSONAL &&
  !s.auth &&
  !s.pinSkip &&
  !!s.ph &&
  PERSONAL_PHONES.includes(phoneKey(s.ph)) &&
  !pinLocked(phoneKey(s.ph));
const PIN_ASK = sp('הקש את הקוד האישי וסולמית. לדילוג הקש סולמית');
const pinAsk = (s, pre) => {
  s.n++;
  s.mode = 'pin';
  s.p = 'P' + s.e + s.n;
  return 'read=' + dn(s) + pre + '=' + s.p + ',no,*,1,' + KB_WAIT + TAP_EMPTY;
};
function pinEq(a) {
  const x = Buffer.from(String(a)),
    y = Buffer.from(PERSONAL_PIN);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function pinStep(s, q) {
  const k = phoneKey(s.ph);
  const d = digitsOf(q[s.p]).replace(/\D/g, '');
  if (!d) {
    s.pinSkip = true;
    return tapAny(s, 't-' + sp('ממשיכים בלי גישה אישית'), MENU_OPEN);
  }
  if (pinLocked(k)) {
    s.pinSkip = true;
    return tapAny(s, 't-' + sp('הקוד נעול זמנית. ממשיכים בלי גישה אישית'), MENU_OPEN);
  }
  if (pinEq(d)) {
    pinFails[k] = [];
    s.auth = true;
    console.log('[personal] נפתחה גישה אישית לשיחה');
    return tapAny(s, 't-' + sp('הקוד התקבל'), MENU_OPEN);
  }
  (pinFails[k] = pinFails[k] || []).push(Date.now());
  s.pinTries = (s.pinTries || 0) + 1;
  console.error('[personal] קוד שגוי (' + s.pinTries + ' בשיחה, ' + pinFails[k].length + ' ב-30 הדקות האחרונות)');
  if (s.pinTries >= 3 || pinLocked(k)) {
    s.pinSkip = true;
    return tapAny(s, 't-' + sp('הקוד שגוי. ממשיכים בלי גישה אישית'), MENU_OPEN);
  }
  return pinAsk(s, 't-' + sp('הקוד שגוי. נסו שוב'));
}

module.exports = { PIN_ASK, needPin, pinAsk, pinStep };
