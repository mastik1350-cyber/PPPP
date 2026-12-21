// Status announcements: what the caller hears while the server works ("searching the web", ...).
const { sp } = require('./util');

// ---- status: the caller hears what the server is doing while he waits ("מחפש באינטרנט", "מוריד קובץ מיוטיוב לשרת", ...) ----
// STATUS_SPEAK=off turns it off. Every status is also printed in the log, in a line that starts with [סטטוס].
const STATUS_ON =
  String(process.env.STATUS_SPEAK || '')
    .trim()
    .toLowerCase() !== 'off';
function announce(s, text) {
  const t = sp(text || '');
  if (!t) return;
  console.log('[סטטוס] ' + t);
  if (!STATUS_ON || !s) return;
  if (!s.say) s.say = [];
  if (s.lastSay === t || s.say[s.say.length - 1] === t) return; // the same words are not said twice in a row
  s.say.push(t);
  if (s.onStatus) s.onStatus();
}

module.exports = { announce };
