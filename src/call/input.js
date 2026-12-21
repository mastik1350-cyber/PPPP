// Asking: typing on the phone keys or recording, and the main step of the call.
const { sp } = require('../core/util');
const { RAW_TOKEN, YM } = require('../core/config');
const { TOKEN, http, upload } = require('../yemot/client');
const { AUTO_NEXT, KB_WAIT, TAP_EMPTY, askFor, digitsOf, dn, tapAny } = require('./session');
const { wav } = require('../ai/tts');
const { pinStep } = require('./pin');

// ---------- asking: the caller either types the question with the phone keys or records it ----------
// after the opening message (and after every answer) the line waits a few seconds for a key press:
//   a key was pressed -> typing mode, nothing pressed -> the caller is asked to speak and the question is recorded
// typing like an old phone: press the key as many times as the place of the letter on it: 7 = ר, 77 = ש, 777 = ת
// the whole question is typed in one go and sent with # (Yemot ends the read when # is pressed)
// 1 = between two letters on the same key, so the same letter can be typed twice: 3 1 3 = אא (a different key starts a new letter by itself: 3 7 = אר)
// 11 = the digit 1; a digit is 5 presses of its key (44444 = 4); 0 = space, 00 = delete the last character
// final letters (ך ם ן ף ץ) are added automatically at the end of a word
// the same table as the keyboard of Yemot itself (final letters have their own presses: 55 = כ, 555 = ך, 5555 = ל)
const KB_KEYS = { 3: 'אבג', 2: 'דהו', 6: 'זחט', 5: 'יכךל', 4: 'מםנן', 9: 'סעפף', 8: 'צץק', 7: 'רשת' };
const KB_NAME = {
  א: 'אלף',
  ב: 'בית',
  ג: 'גימל',
  ד: 'דלת',
  ה: 'הא',
  ו: 'ואו',
  ז: 'זין',
  ח: 'חית',
  ט: 'טית',
  י: 'יוד',
  כ: 'כף',
  ל: 'למד',
  מ: 'מם',
  נ: 'נון',
  ס: 'סמך',
  ע: 'עין',
  פ: 'פא',
  צ: 'צדי',
  ק: 'קוף',
  ך: 'כף סופית',
  ם: 'מם סופית',
  ן: 'נון סופית',
  ף: 'פא סופית',
  ץ: 'צדי סופית',
  ר: 'ריש',
  ש: 'שין',
  ת: 'תו'
};
const KB_FINAL = { כ: 'ך', מ: 'ם', נ: 'ן', פ: 'ף', צ: 'ץ' };
const KB_MORE = sp('לשאלה נוספת');
const KB_START = sp(
  'הקלד את השאלה. כל אות לפי מקומה על המקש. בין שתי אותיות על אותו מקש הקש אחת. לרווח הקש אפס. ובסיום הקש סולמית'
);
const KB_SHORT = sp('הקלד את השאלה ובסיום הקש סולמית');
const kbFinal = t => t.replace(/(?<=[א-ת])[כמנפצ](?=\s|$)/g, c => KB_FINAL[c]);
// a short beep is played before the line waits for typing or recording; it is created and uploaded once to every extension that is used
const beepOk = {};
const beepP = {};
const beepFail = {};
function makeBeep() {
  const rate = 8000,
    n = Math.round(rate * 0.35),
    pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i / 80, (n - i) / 80);
    pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 1000 * i) / rate) * 12000 * env), i * 2);
  }
  return wav(pcm, rate);
}
function ensureBeep(d) {
  if (!RAW_TOKEN || beepOk[d]) return Promise.resolve(!!beepOk[d]);
  if (Date.now() - (beepFail[d] || 0) < 60000) return Promise.resolve(false);
  if (!beepP[d]) {
    beepP[d] = (async () => {
      const dl = Date.now() + 25000;
      try {
        const r = await http(
          YM + 'GetIVR2Dir?token=' + encodeURIComponent(TOKEN) + '&path=' + encodeURIComponent('ivr2:' + d),
          {},
          6000,
          dl
        );
        const j = await r.json().catch(() => ({}));
        if (j.responseStatus !== 'OK') throw new Error('dir ' + JSON.stringify(j).slice(0, 100));
        if (!JSON.stringify(j).includes('beep.wav')) await upload('beep', makeBeep(), dl, d);
        beepOk[d] = true;
        return true;
      } catch (e) {
        console.error('beep ' + d + ' failed:', String(e.message).slice(0, 120));
        beepFail[d] = Date.now();
        return false;
      } finally {
        delete beepP[d];
      }
    })();
  }
  return beepP[d];
}
// prompt before recording: a few words and a short beep
const recPre = s => 't-' + sp('דבר אחרי הצליל') + (beepOk[s.d] ? '.f-' + s.d + '/beep' : '');
// speech mode: the prompt is a read of its own that accepts one key, so 1 (speak) or 2 (type) can still be pressed;
// when nothing is pressed the recording starts right after, with the beep
const recAsk = s => {
  if (!beepOk[s.d]) return askFor(s, recPre(s));
  s.n++;
  s.mode = 'pre';
  s.p = 'R' + s.e + s.n;
  return 'read=' + dn(s) + 't-' + sp('דבר אחרי הצליל') + '=' + s.p + ',no,1,1,1' + TAP_EMPTY;
};
// waits for one key sequence (up to 30 digits, ended by #, 10 seconds); every request uses a new parameter name
const kbAsk = (s, pre) => {
  s.n++;
  s.mode = 'type';
  s.p = 'K' + s.e + s.n;
  return 'read=' + dn(s) + pre + '=' + s.p + ',no,*,1,' + KB_WAIT + TAP_EMPTY;
};
// applies the keys of one typed question to s.buf (see the table above)
function kbKey(s, raw) {
  const d = String(raw || '')
    .replace(/#/g, '')
    .trim();
  for (const r of d.match(/(\d)\1*/g) || []) {
    const k = r[0],
      n = r.length;
    if (k === '1') {
      s.buf += '1'.repeat(Math.floor(n / 2));
      continue;
    }
    if (n === 5) {
      s.buf += k;
      continue;
    }
    if (k === '0') {
      if (n === 1) s.buf += ' ';
      else if (n === 2) s.buf = s.buf.slice(0, -1);
      continue;
    }
    const L = KB_KEYS[k];
    if (L && n <= L.length) s.buf += L[n - 1];
  }
}
// the typed keys of the whole question arrive in one request, ended by #
async function kbStep(s, q, id, T0, first) {
  const d = digitsOf(first !== undefined ? first : q[s.p]);
  if (!d) return tapAny(s, 't-' + sp('לא הוקלד כלום'));
  s.buf = '';
  kbKey(s, d);
  const text = kbFinal(s.buf.replace(/\s+/g, ' ').trim().slice(0, 600));
  s.buf = '';
  if (!text) return kbAsk(s, 't-' + sp('לא הוקלד טקסט נסו שוב'));
  return callTurn.runTurn(s, q, id, T0, text);
}
// the next request of a call: decides between typing, recording and the hold music of a question that is being answered
async function turnStep(s, q, id, T0) {
  if (s.mode === 'pin') return pinStep(s, q);
  if (s.job) {
    // 1 or 2 pressed while the answer is prepared: the next question is recorded (1) or typed (2)
    const hd = digitsOf(q['H' + s.e + s.hn]);
    if (hd === '1') s.last = 'rec';
    else if (hd === '2') s.last = 'type';
    return callTurn.holdStep(s, id);
  }
  if (s.mode === 'player') return callPlayer.playerStep(s, q, id, T0);
  if (s.podReady && (s.mode === 'ans' || s.mode === 'menu')) return callPlayer.podReadyStep(s);
  if (s.mode === 'ans') {
    const d = digitsOf(q[s.p]);
    // (a song is chosen by voice or by typing, not with a key: 1 and 2 always mean record and type)
    if (d) {
      // the caller stopped the answer: the model is told, so the next question continues from it
      const lm = s.h[s.h.length - 1];
      if (lm && lm.role === 'model' && lm.parts && lm.parts[0]) lm.parts[0].text += ' (המשתמש עצר את ההקראה לפני סופה)';
      // 1 = record and 2 = type right away, any other key opens the menu
      if (d === '1' || d === '2') s.mode = 'menu';
    }
    if (s.mode === 'ans') {
      // AUTO_NEXT: no menu after an answer, the line goes straight to recording (or typing), whichever the caller chose last
      if (AUTO_NEXT && s.last === 'rec') return recAsk(s);
      if (AUTO_NEXT && s.last === 'type') {
        s.buf = '';
        return kbAsk(s, 't-' + KB_SHORT);
      }
      return tapAny(s, 't-' + KB_MORE);
    }
  }
  if (s.mode === 'menu') {
    const d = digitsOf(q[s.p]);
    if (d === '1') {
      s.miss = 0;
      s.last = 'rec';
      return askFor(s, recPre(s));
    }
    if (d === '2') {
      s.miss = 0;
      s.last = 'type';
      s.buf = '';
      const help = s.kbSeen ? KB_SHORT : KB_START;
      s.kbSeen = true;
      return kbAsk(s, 't-' + help);
    }
    s.miss = (s.miss || 0) + 1;
    if (s.miss >= 3) return 'id_list_message=t-' + sp('להתראות');
    return tapAny(s, 't-' + sp(d ? 'המקש לא מוכר' : 'לא התקבלה בחירה'));
  }
  if (s.mode === 'pre') {
    const d = digitsOf(q[s.p]);
    if (d === '2') {
      s.miss = 0;
      s.last = 'type';
      s.buf = '';
      const help = s.kbSeen ? KB_SHORT : KB_START;
      s.kbSeen = true;
      return kbAsk(s, 't-' + help);
    }
    return askFor(s, 'f-' + s.d + '/beep'); // 1 or nothing: the beep and the recording
  }
  if (s.mode === 'type') return kbStep(s, q, id, T0);
  return callTurn.runTurn(s, q, id, T0);
}

Object.assign(module.exports, { ensureBeep, turnStep });
const callPlayer = require('./player'); // circular call flow: used only inside functions
const callTurn = require('./turn'); // circular call flow: used only inside functions
