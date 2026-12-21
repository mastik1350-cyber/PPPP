// One turn of a call: start in the background, hold music, answer, read-aloud.
const { sleep, sp } = require('../core/util');
const { AGAIN, BUDGET, ERR } = require('../core/config');
const { isAdmin, problemLog, problemSay, sayOnce, sessAls, softPre } = require('../core/diagnostics');
const { del, download, upload } = require('../yemot/client');
const { AUTO_NEXT, SILENCE_LEVEL, TAP_EMPTY, ansFor, recLevel, tapAny } = require('./session');
const { LONG_RE, SHORT_NOTE, SHORT_RE, STYLE_EN, VOICE_ID, parseCtl, tts, voiceFor } = require('../ai/tts');
const { DRIVE_YES_NOTE, drivePrompt } = require('../google/drive');
const { startFound, takeMedia } = require('../media/found');
const { HOLD_CHAIN, HOLD_LAG_MS, SD, songsFor } = require('../media/songs');
const { askModel } = require('../ai/ask');
const { savePrefs } = require('./prefs');
const { WAIT_AGAIN, WAIT_REPEAT_MS, armStatus, statusMsg } = require('./status');

// starts the turn in the background and plays the songs of the songs folder until the answer is ready
function runTurn(s, q, id, T0, typed) {
  if (!typed && !q[s.p]) return tapAny(s, 't-' + AGAIN);
  s.jobT0 = Date.now();
  s.mediaJob = false;
  s.waitSaid = false;
  s.say = [];
  s.progPend = [];
  s.lastSay = '';
  armStatus(s);
  s.holdP = songsFor(s.ph).catch(() => []);
  s.job = sessAls
    .run(s, () => doTurn(s, q, id, s.jobT0, typed))
    .catch(e => {
      console.error(id, 'turn crashed', e && e.message);
      return tapAny(s, 't-' + problemSay(s, e, 'התור קרס'));
    });
  return holdStep(s, id);
}

// plays result number n of the last song search: hold music while it is downloaded, then the song
function playPick(s, id, n) {
  const item = s.found[n - 1];
  s.pick = false;
  console.log(id, 'play pick', n, item.title.slice(0, 60));
  s.jobT0 = Date.now();
  s.mediaJob = true;
  s.waitSaid = false;
  s.say = [];
  s.lastSay = '';
  armStatus(s);
  s.holdP = songsFor(s.ph).catch(() => []);
  startFound(s, n);
  s.job = takeMedia(s)
    .then(m => {
      if (m === 'PLAYER' || /^f-/.test(String(m))) {
        const kind = item.src === 'youtube' ? 'סרטון מיוטיוב' : 'קובץ מהרשת';
        s.save = {
          qt: 'בחירה מרשימת התוצאות: ' + String(item.title || '').slice(0, 120),
          at: 'הושמע בקו: ' + kind + ' - ' + String(item.title || '').slice(0, 120)
        };
      }
      s.mediaNote = null;
      return ansFor(s, 't-' + sp('משמיע את ' + item.title) + '.' + m + drivePrompt(s, m));
    })
    .catch(e => {
      console.error(id, 'pick failed', e && e.message);
      const d = problemLog('השמעת שיר', e, s);
      return ansFor(s, 't-' + sp('לא הצלחתי להשמיע את השיר' + (isAdmin(s) ? ' ' + d.admRaw : '')));
    });
  return holdStep(s, id);
}

async function holdStep(s, id) {
  // right after the question was sent: "חכה שנייה"
  if (!s.waitSaid) return statusMsg(s);
  const files = await Promise.race([s.holdP, sleep(2500).then(() => [])]);
  // no songs: wait for the answer, but speak up as soon as a web search starts
  if (!files || !files.length) {
    // wakes up as soon as a new status is announced (a status that is already waiting is said at once)
    let sig;
    if (s.say && s.say.length) sig = Promise.resolve(null);
    else {
      armStatus(s);
      sig = s.statusSig.then(() => null);
    }
    const r = await Promise.race([s.job, sig, sleep(WAIT_REPEAT_MS).then(() => null)]);
    if (r !== null) {
      s.job = null;
      s.say = [];
      return r;
    }
    const st = statusMsg(s);
    if (st) return st;
    if (!s.mediaJob && Date.now() - s.jobT0 > BUDGET + 15000) {
      s.job = null;
      return tapAny(
        s,
        't-' +
          problemSay(
            s,
            Object.assign(new Error('turn budget exhausted'), { budget: true }),
            'התשובה לא הייתה מוכנה בזמן'
          )
      );
    }
    // still not ready: a short spoken message every WAIT_REPEAT_MS instead of silence
    s.hn++;
    return 'read=t-' + WAIT_AGAIN + '=H' + s.e + s.hn + ',no,1,1,1' + TAP_EMPTY;
  }
  const r = await Promise.race([s.job, sleep(HOLD_LAG_MS).then(() => null)]);
  if (r !== null) {
    s.job = null;
    s.say = [];
    return r;
  }
  {
    const st = statusMsg(s);
    if (st) return st;
  }
  if (!s.mediaJob && Date.now() - s.jobT0 > BUDGET + 15000) {
    s.job = null;
    return tapAny(
      s,
      't-' +
        problemSay(s, Object.assign(new Error('turn budget exhausted'), { budget: true }), 'התשובה לא הייתה מוכנה בזמן')
    );
  }
  // the music continues where it stopped the last time (an answer or a song cut it), for the whole call
  if (!s.hold) s.hold = { i: 0 };
  s.hold.i %= files.length; // the number of pieces can grow while songs are uploaded: the position is kept
  const msgs = [];
  for (let k = 0; k < HOLD_CHAIN; k++) msgs.push('f-' + SD + '/' + files[(s.hold.i + k) % files.length]);
  s.hold.i = (s.hold.i + HOLD_CHAIN) % files.length;
  s.hn++;
  return 'read=' + msgs.join('.') + '=H' + s.e + s.hn + ',no,1,1,1' + TAP_EMPTY;
}

// one turn: take the recording (or the typed text), ask Gemini, read the answer aloud, upload it; returns the reply for Yemot
async function doTurn(s, q, id, T0, typed) {
  const ask = pre => tapAny(s, pre);
  // after the answer the caller is invited to type or record the next question
  const more = pre => ansFor(s, pre);
  const deadline = T0 + BUDGET;
  const qn = s.name;
  try {
    let userPart;
    let tq = typed;
    if (typed) {
      let m;
      if ((m = SHORT_RE.exec(tq))) {
        s.len = 'short';
        tq = tq.slice(m[0].length).trim() || 'אשר לי בקצרה שמעכשיו התשובות יהיו קצרות';
      } else if ((m = LONG_RE.exec(tq))) {
        s.len = '';
        tq = tq.slice(m[0].length).trim() || 'אשר לי בקצרה שמעכשיו התשובות יהיו מפורטות';
      }
      userPart = {
        text:
          'השאלה הוקלדה במקשי הטלפון ולכן ייתכנו בה שגיאות כתיב ובלי סימני פיסוק. אם בתחילתה יש בקשה לקצר או להאריך את התשובות, זו הנחיה לגבי אורך התשובה שלך ולא חלק מהשאלה. הבן את הכוונה וענה: ' +
          tq
      };
    } else {
      const audio = await download(qn, deadline, s.d);
      del(qn, s.d);
      if (AUTO_NEXT) {
        const lvl = recLevel(audio);
        console.log(id, 'rec level', lvl);
        // nobody spoke: back to the menu (three menus without a choice end the call), so an idle line does not keep asking Gemini
        if (lvl >= 0 && lvl < SILENCE_LEVEL) {
          s.last = '';
          s.save = null;
          return ask('t-' + AGAIN);
        }
      }
      userPart = { inlineData: { mimeType: 'audio/wav', data: audio.toString('base64') } };
    }
    if (s.r) {
      del(s.r, s.d);
      s.r = '';
    }
    const t1 = Date.now();

    s.pick = false;
    const askedDrive = !!s.driveAsk;
    s.driveAsk = false;
    const a = await askModel(
      (s.len === 'short' ? s.sys + SHORT_NOTE : s.sys) + (askedDrive ? DRIVE_YES_NOTE : ''),
      [...(s.base || []), ...s.h.slice(-8), { role: 'user', parts: [userPart] }],
      deadline,
      s
    );
    const parts = (((a.candidates || [])[0] || {}).content || {}).parts || [];
    let text = parts
      .filter(p => !p.thought)
      .map(p => p.text || '')
      .join('')
      .trim();
    if (!text) throw new Error('empty answer ' + JSON.stringify(a.promptFeedback || {}).slice(0, 100));
    const ctl = parseCtl(text);
    text = ctl.text || 'בסדר';
    if (ctl.ctl.voice === 'male' || ctl.ctl.voice === 'female' || VOICE_ID[ctl.ctl.voice]) s.vc = ctl.ctl.voice;
    else if (ctl.ctl.voice === 'default') s.vc = '';
    if (STYLE_EN[ctl.ctl.style]) s.style = ctl.ctl.style;
    else if (ctl.ctl.style === 'normal') s.style = '';
    if (ctl.ctl.len === 'short') s.len = 'short';
    else if (ctl.ctl.len === 'long') s.len = '';
    if (ctl.ctl.pace === 'slow' || ctl.ctl.pace === 'fast') s.pace = ctl.ctl.pace;
    else if (ctl.ctl.pace === 'normal') s.pace = '';
    savePrefs(s);
    const qtext = tq || ctl.q;
    const histQ = { role: 'user', parts: [{ text: qtext || '[שאלה קולית]' }] };
    // the history keeps text only (question and answer), read back later by the Yemot voice
    s.save = { qt: qtext || 'לא תומללה', at: text };
    // everything that was said on the line is kept in the history; HIST_SKIP_PERSONAL=on brings back the old rule (mail and Drive turns are not saved)
    if (s.personalTurn) {
      if (
        String(process.env.HIST_SKIP_PERSONAL || '')
          .trim()
          .toLowerCase() === 'on'
      )
        s.save = null;
      s.personalTurn = false;
    }
    if (s.save) {
      if (!s.tbuf) s.tbuf = [];
      s.tbuf.push({ qt: s.save.qt, at: s.save.at });
      if (s.tbuf.length > 6) s.tbuf.shift();
    }
    const t2 = Date.now();

    let pcm = null;
    try {
      pcm = await tts(text, deadline, { voice: voiceFor(s.vc), pace: s.pace, style: s.style });
    } catch (te) {
      console.error(id, 'gemini voice unavailable, Yemot reads the answer:', String(te.message).slice(0, 80));
      const vd = problemLog('הקול של ג׳מיני', te, s);
      if (isAdmin(s) && sayOnce('tts:' + vd.admRaw)) text = 'הקול של ג׳מיני לא זמין. ' + vd.admRaw + '. ' + text;
    }
    const t3 = Date.now();
    // a requested file is played right after the answer
    const media = await takeMedia(s);
    if (s.save && s.mediaNote && (media === 'PLAYER' || /^f-/.test(String(media)))) {
      s.save.at +=
        '\nהושמע בקו: ' +
        s.mediaNote.kind +
        (s.mediaNote.title ? ' - ' + s.mediaNote.title : '') +
        (s.podText ? '\nתמליל הפודקאסט:\n' + s.podText : '');
    }
    s.mediaNote = null;
    s.podText = null;
    if (s.mediaJob) console.log(id, 'media result:', media ? media.slice(0, 80) : 'none');
    const plNow = media === 'PLAYER';
    const tail =
      media && !plNow ? (/^f-/.test(media) ? '.t-' + sp('משמיע קובץ') : '') + '.' + media + drivePrompt(s, media) : '';
    const sp0 = softPre(s);
    const done = pre => (plNow ? callPlayer.playerFirst(s, pre) : more(pre));
    s.h.push(histQ, { role: 'model', parts: [{ text }] });
    if (s.h.length > 12) s.h = s.h.slice(-12);

    // no Gemini audio: Yemot reads the text itself
    if (!pcm) {
      console.log(id, 'turn', s.n, 'ok (yemot voice)', 'gemini', t2 - t1, 'ms total', Date.now() - T0, 'ms');
      return done(sp0 + 't-' + (sp(text) || ERR) + tail);
    }

    const rn = 'r' + s.e + 'n' + s.n;
    await upload(rn, pcm, Math.max(deadline, Date.now() + 30000), s.d, 30000); // a song that took long to prepare must not use up the time of the answer upload
    s.r = rn;
    console.log(
      id,
      'turn',
      s.n,
      typed ? 'ok (typed)' : 'ok',
      'gemini',
      t2 - t1,
      'ms tts',
      t3 - t2,
      'ms total',
      Date.now() - T0,
      'ms'
    );
    return done(sp0 + 'f-' + s.d + '/' + rn + tail);
  } catch (e) {
    console.error(
      id,
      'turn',
      s.n,
      'failed after',
      Date.now() - T0,
      'ms:',
      e.message,
      e.stderr ? '| ' + String(e.stderr).replace(/\s+/g, ' ') : ''
    );
    s.mediaP = null;
    s.mediaNote = null;
    s.podText = null;
    s.save = null;
    if (!typed) del(qn, s.d);
    return ask('t-' + problemSay(s, e, 'תור ' + s.n));
  }
}

Object.assign(module.exports, { holdStep, runTurn });
const callPlayer = require('./player'); // circular call flow: used only inside functions
