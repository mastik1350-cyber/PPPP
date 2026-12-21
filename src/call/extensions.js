// One entry per Yemot extension: opening message and system prompt.
const { sp } = require('../core/util');
const { EXT } = require('../core/config');
const { buildSys } = require('../ai/prompt');

// one entry per Yemot extension: its own character mode, extra instruction and opening message
let CFG = [];
try {
  CFG = JSON.parse(process.env.EXTENSIONS || '[]');
} catch (e) {
  CFG = [];
}
if (!Array.isArray(CFG) || !CFG.length)
  CFG = [{ p: EXT, m: process.env.MODE || '2', x: '', g: process.env.GREETING || '' }];
// one opening for both ways to ask: typing with the phone keys, or recording
const DEFAULT_GREET = 'שלום וברכה';
const EXTS = {};
for (const c of CFG) {
  const p = String(c.p || '').replace(/^\/+|\/+$/g, '');
  if (!/^[0-9]+(\/[0-9]+)*$/.test(p)) continue;
  EXTS[p.replace(/\//g, '_')] = {
    p,
    d: '/' + p,
    sys: buildSys(
      c.m,
      String(c.x || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 1000)
    ),
    g: sp(String(c.g || '').slice(0, 300)) || sp(DEFAULT_GREET)
  };
}
const EXT_FIRST = EXTS[Object.keys(EXTS)[0]] || { p: EXT, d: '/' + EXT, sys: buildSys('2', ''), g: sp(DEFAULT_GREET) };

module.exports = { EXTS, EXT_FIRST };
