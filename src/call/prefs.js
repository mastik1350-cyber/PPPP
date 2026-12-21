// Voice, pace and style kept per phone number between calls.
const { downloadText, uploadText } = require('../yemot/client');
const { HD } = require('./history');
const { STYLE_EN, VOICE_ID } = require('../ai/tts');
const { EXT_FIRST } = require('./extensions');

// ---- stage 4: voice, pace and style are kept for the caller (by phone number) between calls ----
const PREFS_ON =
  String(process.env.PREFS_SAVE || '')
    .trim()
    .toLowerCase() !== 'off';
const prefsMem = {};
const prefsDir = () => HD || EXT_FIRST.d;
async function loadPrefs(s) {
  if (!PREFS_ON || !s.ph || s.prefsLoaded) return;
  s.prefsLoaded = true;
  let p = prefsMem[s.ph];
  if (!p) {
    try {
      p = JSON.parse(await downloadText('vp' + s.ph, Date.now() + 2500, prefsDir()));
    } catch (e) {
      p = null;
    }
  }
  if (p && typeof p === 'object') {
    prefsMem[s.ph] = p;
    if (!s.vc && (p.vc === 'male' || p.vc === 'female' || VOICE_ID[p.vc])) s.vc = p.vc;
    if (!s.pace && (p.pace === 'slow' || p.pace === 'fast')) s.pace = p.pace;
    if (!s.style && STYLE_EN[p.style]) s.style = p.style;
  }
}
function savePrefs(s) {
  if (!PREFS_ON || !s.ph) return;
  const p = { vc: s.vc || '', pace: s.pace || '', style: s.style || '' };
  const old = prefsMem[s.ph];
  if (old && old.vc === p.vc && old.pace === p.pace && old.style === p.style) return;
  prefsMem[s.ph] = p;
  uploadText('vp' + s.ph, JSON.stringify(p), Date.now() + 20000, prefsDir()).catch(e =>
    console.error('prefs save failed:', String(e.message).slice(0, 100))
  );
}

module.exports = { loadPrefs, savePrefs };
