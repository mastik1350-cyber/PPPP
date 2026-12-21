// Gemini text-to-speech: voices, pace and style tags, text splitting, PCM and WAV helpers.
const { isBudget } = require('../core/util');
const { TTS_LIST, VOICE } = require('../core/config');
const { softNote } = require('../core/diagnostics');
const { gem } = require('./gemini');

// no character modes: plain Gemini (the mode setting is kept only for compatibility and has no effect)
// the user can change the voice or pace by speaking; the model signals it with a tag that the server strips before read-aloud
let VOICE_CTL =
  ' אם המשתמש מבקש לשנות את הקול, את קצב הדיבור או את אורך התשובות, התחל את התשובה בתג מתאים ואחריו אשר בקצרה במשפט אחד. התגים: [[VOICE:male]] לקול גברי, [[VOICE:female]] לקול נשי, [[VOICE:default]] לקול הרגיל, [[PACE:slow]] לדיבור לאט, [[PACE:fast]] לדיבור מהר, [[PACE:normal]] לקצב רגיל, [[LEN:short]] כשהמשתמש מבקש תשובות קצרות יותר, למשל: קצר את התשובה, תקצר, תענה קצר, בקצרה, בקיצור, [[LEN:long]] כשהוא מבקש לחזור לתשובות מפורטות או להרחיב. בקשה כזאת מתייחסת תמיד לאורך התשובות שלך ולא לחפץ או לנושא כלשהו, גם כשהיא מופיעה באותו משפט עם שאלה, ואז ענה על השאלה בקצרה. בקשת המשתמש לגבי אורך התשובה גוברת על כל הנחיית אורך אחרת, ולכן כבר בתשובה הזאת עצמה ענה לפי הבקשה החדשה, ואם יש בבקשה גם שאלה ענה עליה. אפשר לשלב כמה תגים. זה היוצא מן הכלל היחיד לכלל הסימנים המיוחדים. השתמש בתגים רק כשהמשתמש ביקש במפורש שינוי כזה, ולעולם אל תזכיר אותם בטקסט אחר.';
// ---- stage 4: Gemini TTS voices (the 30 prebuilt voices of the Gemini TTS documentation; gender is only the usual perception, Google does not state it) ----
const VOICES = [
  ['zephyr', 'Zephyr', 'זפיר', 'f', 'בהיר'],
  ['puck', 'Puck', 'פאק', 'm', 'עליז'],
  ['charon', 'Charon', 'חרון', 'm', 'מסביר'],
  ['kore', 'Kore', 'קורה', 'f', 'תקיף'],
  ['fenrir', 'Fenrir', 'פנריר', 'm', 'נרגש'],
  ['leda', 'Leda', 'לדה', 'f', 'צעיר'],
  ['orus', 'Orus', 'אורוס', 'm', 'תקיף'],
  ['aoede', 'Aoede', 'אאודה', 'f', 'קליל'],
  ['callirrhoe', 'Callirrhoe', 'קליריהו', 'f', 'נינוח'],
  ['autonoe', 'Autonoe', 'אוטונואה', 'f', 'בהיר'],
  ['enceladus', 'Enceladus', 'אנקלדוס', 'm', 'נשימתי'],
  ['iapetus', 'Iapetus', 'יאפטוס', 'm', 'צלול'],
  ['umbriel', 'Umbriel', 'אומבריאל', 'm', 'נינוח'],
  ['algieba', 'Algieba', 'אלגיבה', 'm', 'חלק'],
  ['despina', 'Despina', 'דספינה', 'f', 'חלק'],
  ['erinome', 'Erinome', 'אריינומי', 'f', 'צלול'],
  ['algenib', 'Algenib', 'אלג׳ניב', 'm', 'צרוד'],
  ['rasalgethi', 'Rasalgethi', 'ראסלגטי', 'm', 'מסביר'],
  ['laomedeia', 'Laomedeia', 'לאומדיה', 'f', 'עליז'],
  ['achernar', 'Achernar', 'אכרנר', 'f', 'רך'],
  ['alnilam', 'Alnilam', 'אלנילם', 'm', 'תקיף'],
  ['schedar', 'Schedar', 'שדר', 'm', 'אחיד'],
  ['gacrux', 'Gacrux', 'גקרוקס', 'f', 'בוגר'],
  ['pulcherrima', 'Pulcherrima', 'פולצ׳רימה', 'f', 'בוטח'],
  ['achird', 'Achird', 'אכירד', 'm', 'ידידותי'],
  ['zubenelgenubi', 'Zubenelgenubi', 'זובנלג׳ובי', 'm', 'קליל'],
  ['vindemiatrix', 'Vindemiatrix', 'וינדמיאטריקס', 'f', 'עדין'],
  ['sadachbia', 'Sadachbia', 'סדכביה', 'm', 'תוסס'],
  ['sadaltager', 'Sadaltager', 'סדלטאגר', 'm', 'בעל ידע'],
  ['sulafat', 'Sulafat', 'סולפת', 'f', 'חם']
].map(v => ({ key: v[0], id: v[1], he: v[2], g: v[3], trait: v[4] }));
const VOICE_ID = {};
for (const v of VOICES) VOICE_ID[v.key] = v.id;
// speaking style: [[STYLE:x]] (English text goes to the model as style instruction)
const STYLE_EN = {
  happy: 'cheerful and happy',
  serious: 'serious and formal',
  excited: 'excited and enthusiastic',
  whisper: 'whispering',
  calm: 'calm and gentle',
  sad: 'sad and subdued'
};
const PACE_EN = { slow: 'speaking slowly', fast: 'speaking rapidly' };
VOICE_CTL +=
  ' אפשר לבקש גם קול לפי שם: [[VOICE:מזהה]] עם אחד המזהים האלה בלבד (אסור להמציא מזהים אחרים): ' +
  VOICES.map(v => v.key + ' (' + v.he + ', ' + (v.g === 'f' ? 'נשי' : 'גברי') + ', ' + v.trait + ')').join('; ') +
  '. כשהמשתמש מבקש "תדבר בקול של" שם, התאם לפי השם בעברית או באנגלית. אם הוא מבקש קול אחר בלי שם בחר קול אחר מהרשימה. סגנון דיבור: [[STYLE:happy]] לטון שמח, [[STYLE:serious]] לטון רציני, [[STYLE:excited]] לטון מתרגש, [[STYLE:whisper]] ללחש, [[STYLE:calm]] לטון רגוע, [[STYLE:sad]] לטון עצוב, [[STYLE:normal]] לחזרה לטון הרגיל.' +
  ' אם כלי מחזיר שדה tell_user אמור את תוכנו למשתמש בקצרה.';

function wav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF');
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

// Gemini 3.8 TTS uses voiceConfig.voice; older TTS models use prebuiltVoiceConfig.voiceName
const isNewTts = m => /^gemini-(3\.[8-9]|[4-9])/.test(m);
const voicesFor = (model, name) =>
  isNewTts(model)
    ? [{ voice: name }, { prebuiltVoiceConfig: { voiceName: name } }]
    : [{ prebuiltVoiceConfig: { voiceName: name } }, { voice: name }];
const vIdx = {};
const ttsDown = {};

// voices that the caller can switch between (override with VOICE_MALE / VOICE_FEMALE)
const VOICE_BY = {
  male: process.env.VOICE_MALE || 'Charon',
  female: process.env.VOICE_FEMALE || process.env.VOICE || 'Kore'
};
// when the caller asked for short answers this is added at the end of the system instruction, so it wins over the length rules
const SHORT_NOTE =
  ' הנחיה מהמשתמש שגוברת על כל הנחיית אורך אחרת: ענה בקצרה, בשניים עד ארבעה משפטים ועד חמישים מילים, בלי הרחבות, עד שהמשתמש יבקש לחזור לתשובות מפורטות.';
const PACE_PREFIX = { slow: 'Say slowly and calmly: ', fast: 'Say quickly: ' };

// a typed question that starts with a clear length request: the server applies it and removes it from the question
const SHORT_RE = /^\s*(?:ת?קצר(?:י)? את התשוב(?:ה|ות)|תענה(?: יותר)? קצר|תענה בקצרה|בקצרה|בקיצור)\s*/;
const LONG_RE = /^\s*(?:תפרט|תרחיב|תאריך את התשוב(?:ה|ות)|תענה(?: יותר)? בהרחבה)\s*/;
// pulls [[VOICE:x]] / [[PACE:x]] / [[Q:transcript]] tags out of the model answer
function parseCtl(text) {
  const ctl = {};
  let q = '';
  const noQ = text.replace(/\[\[\s*Q\s*:([^\]]*)\]\]/gi, (m, v) => {
    if (!q) q = v.replace(/\s+/g, ' ').trim();
    return ' ';
  });
  const clean = noQ.replace(/\[\[\s*(VOICE|PACE|LEN|STYLE)\s*:\s*([a-z]+)\s*\]\]/gi, (m, k, v) => {
    ctl[k.toLowerCase()] = v.toLowerCase();
    return ' ';
  });
  return { text: clean.replace(/\s+/g, ' ').trim(), ctl, q: q.slice(0, 500) };
}

// long answers are read in pieces, in parallel, and joined into one 8 kHz file
const TTS_CHUNK = 900;
function splitText(text) {
  const out = [];
  let cur = '';
  for (let sn of text.split(/(?<=[.!?:;])\s+/)) {
    while (sn.length > TTS_CHUNK) {
      let k = sn.lastIndexOf(' ', TTS_CHUNK);
      if (k < 200) k = TTS_CHUNK;
      if (cur) {
        out.push(cur);
        cur = '';
      }
      out.push(sn.slice(0, k).trim());
      sn = sn.slice(k).trim();
    }
    if (!sn) continue;
    if (cur && cur.length + sn.length + 1 > TTS_CHUNK) {
      out.push(cur);
      cur = sn;
    } else cur = cur ? cur + ' ' + sn : sn;
  }
  if (cur) out.push(cur);
  return out.filter(Boolean);
}
function pcmOf(buf) {
  let p = 12,
    rate = 24000;
  while (p + 8 <= buf.length) {
    const id = buf.toString('ascii', p, p + 4),
      sz = buf.readUInt32LE(p + 4);
    if (id === 'fmt ') rate = buf.readUInt32LE(p + 12);
    if (id === 'data') return { rate, pcm: buf.subarray(p + 8, Math.min(buf.length, p + 8 + sz)) };
    p += 8 + sz + (sz & 1);
  }
  return { rate, pcm: buf.subarray(44) };
}
function to8k(x) {
  const f = x.rate / 8000;
  if (f === 1 || !Number.isInteger(f)) return x;
  const n = Math.floor(x.pcm.length / 2 / f),
    out = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = 0; k < f; k++) sum += x.pcm.readInt16LE((i * f + k) * 2);
    out.writeInt16LE(Math.round(sum / f), i * 2);
  }
  return { rate: 8000, pcm: out };
}
async function tts(text, deadline, o) {
  try {
    return await tts0(text, deadline, o);
  } catch (e) {
    // a voice that the model rejects: the usual voice is used instead of staying silent
    if (o && o.voice && o.voice !== VOICE && e && e.status === 400) {
      softNote('voice-bad', 'הקול שביקשת לא נתמך כרגע, חזרתי לקול הרגיל');
      return tts0(text, deadline, Object.assign({}, o, { voice: VOICE }));
    }
    throw e;
  }
}
async function tts0(text, deadline, o) {
  const parts = splitText(String(text).slice(0, 7000));
  if (parts.length <= 1) return ttsOne(text, deadline, o);
  const bufs = await Promise.all(parts.map(x => ttsOne(x, deadline, o)));
  const gap = Buffer.alloc(3200); // 0.2 s of silence between the pieces
  const pcms = [];
  bufs.forEach((b, i) => {
    if (i) pcms.push(gap);
    pcms.push(to8k(pcmOf(b)).pcm);
  });
  return wav(Buffer.concat(pcms), 8000);
}

async function ttsOne(text, deadline, o) {
  o = o || {};
  const pre = PACE_PREFIX[o.pace] || '';
  let last = new Error('no audio from tts');
  // every model is out of quota: fail at once so the caller can use the Yemot voice without waiting
  if (TTS_LIST.every(m => (ttsDown[m] || 0) > Date.now())) {
    last = new Error('all tts models are out of quota');
    last.status = 429;
    throw last;
  }
  for (let mi = 0; mi < TTS_LIST.length; mi++) {
    const model = TTS_LIST[mi];
    const hasNext = mi < TTS_LIST.length - 1;
    // a model that just ran out of quota is skipped for a while
    if ((ttsDown[model] || 0) > Date.now()) continue;
    const V = voicesFor(model, o.voice || VOICE);
    for (let i = 0; i < 3; i++) {
      try {
        const t = await gem(
          model,
          {
            contents: [{ role: 'user', parts: [ttsPart(model, text.slice(0, 3000), o)] }],
            generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: V[vIdx[model] || 0] } }
          },
          deadline,
          'tts',
          hasNext ? { ms: 50000, retries: 0 } : { ms: 50000 }
        );
        const parts = (((t.candidates || [])[0] || {}).content || {}).parts || [];
        const part = parts.find(p => p.inlineData && p.inlineData.data);
        if (part) {
          let pcm = Buffer.from(part.inlineData.data, 'base64');
          if (pcm.subarray(0, 4).toString() !== 'RIFF') {
            const m = /rate=(\d+)/.exec(part.inlineData.mimeType || '');
            pcm = wav(pcm, m ? Number(m[1]) : 24000);
          }
          return pcm;
        }
        last = new Error('no audio from tts');
      } catch (e) {
        last = e;
        if (isBudget(e)) throw e;
        if (e.status === 400 && /voice|speech/i.test(e.message) && (vIdx[model] || 0) < V.length - 1) {
          vIdx[model] = (vIdx[model] || 0) + 1;
          continue;
        }
        // quota, overload or unknown model: no point in retrying this model
        if (e.status === 429 || e.status === 404 || e.status >= 500) break;
      }
    }
    if (hasNext || last.status === 429) {
      if (hasNext) softNote('tts-fallback', 'מודל הקול הראשי לא זמין, עברתי למודל גיבוי');
      ttsDown[model] = Date.now() + (last.status === 429 ? 600000 : last.status === 404 ? 86400000 : 120000);
      console.error(
        'tts model',
        model,
        'unavailable (' +
          String(last.message || '').slice(0, 60) +
          ')' +
          (hasNext ? ', using ' + TTS_LIST[mi + 1] : '') +
          (last.status === 404
            ? '  ➜ המודל לא קיים: להסיר אותו מ-TTS_MODEL'
            : last.status === 429
              ? '  ➜ חריגה ממכסה: מושבת ל-10 דקות'
              : '')
      );
    }
  }
  throw last;
}
const voiceFor = vc => VOICE_BY[vc] || VOICE_ID[vc] || undefined;
// text part for the TTS call: models 3.8+ get the style in speech_metadata, older models get it as a sentence before the text
function ttsPart(model, text, o) {
  o = o || {};
  const st = [STYLE_EN[o.style], PACE_EN[o.pace]].filter(Boolean);
  if (isNewTts(model)) return st.length ? { text, speech_metadata: { style: st.join(', ') } } : { text };
  const old = st.length
    ? 'Say the following ' +
      st.join(' and ').replace('speaking slowly', 'slowly').replace('speaking rapidly', 'quickly') +
      ': '
    : '';
  return { text: old + text };
}

module.exports = {
  LONG_RE,
  SHORT_NOTE,
  SHORT_RE,
  STYLE_EN,
  VOICE_CTL,
  VOICE_ID,
  isNewTts,
  parseCtl,
  pcmOf,
  to8k,
  tts,
  ttsDown,
  ttsOne,
  voiceFor,
  wav
};
