// Gemini text generation with key rotation, fallback model and retry.
const { RETRY_STATUS, isBudget, rot, sleep } = require('../core/util');
const { GBASE, KEYS, TEXT_FALLBACK, TEXT_MODEL, TTS_KEYS } = require('../core/config');
const { keyTagOf, noteKey, softNote } = require('../core/diagnostics');
const { http } = require('../yemot/client');

// opt.retries: extra tries beyond one pass over the keys (default 1); opt.ms: timeout of a single try
async function gem(model, body, deadline, pool, opt) {
  pool = pool || 'text';
  opt = opt || {};
  const list = pool === 'tts' ? TTS_KEYS : KEYS;
  if (!list.length) throw new Error(pool === 'tts' ? 'GEMINI_TTS_KEYS is empty' : 'GEMINI_API_KEYS is empty');
  const tries = list.length + (opt.retries === undefined ? 1 : opt.retries);
  let err = model + ' failed';
  let status = 0;
  const badTags = [];
  for (let i = 0; i < tries; i++) {
    const ki = rot[pool]++ % list.length;
    const key = list[ki];
    const tag = keyTagOf(pool, ki);
    try {
      const r = await http(
        GBASE + model + ':generateContent',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify(body)
        },
        opt.ms || 25000,
        deadline
      );
      if (r.ok) {
        if (badTags.length) softNote('key:' + badTags.join(), badTags.join(' ו') + ' לא עובד, ממשיך עם מפתח אחר');
        return await r.json();
      }
      status = r.status;
      const errBody = (await r.text()).slice(0, 200);
      err = model + ' ' + r.status + ' ' + errBody;
      // a key that is invalid or has no permission is skipped (the next key is tried); a quota error is named too
      const keyBad =
        (r.status === 400 && /API key (not valid|expired)|API_KEY_INVALID/i.test(errBody)) ||
        (r.status === 403 && /PERMISSION_DENIED|API key|suspended/i.test(errBody));
      if (keyBad || r.status === 429) {
        if (!badTags.includes(tag)) badTags.push(tag);
        noteKey(tag, key, err);
      }
      if (!RETRY_STATUS.includes(r.status) && !keyBad) break;
    } catch (e) {
      if (isBudget(e)) throw e;
      status = 0;
      err = model + ' ' + (e.name === 'TimeoutError' ? 'timeout' : e.message);
    }
    if (i < tries - 1) await sleep(400 * (i + 1));
  }
  const e = new Error(err);
  e.status = status;
  if (badTags.length) e.keyTag = badTags.join(' ו');
  throw e;
}

// fastest thinking level each model accepts; remembered per model after the first call
const THINK = ['minimal', 'low', null];
const thinkIdx = {};
// a model that just failed is skipped for a while, so every turn does not first wait for it to time out again
const downUntil = {};
const DOWN_MS = 120000;
async function textGen(body, deadline) {
  const models = TEXT_FALLBACK ? [TEXT_MODEL, TEXT_FALLBACK] : [TEXT_MODEL];
  let lastErr;
  for (let m = 0; m < models.length; m++) {
    const model = models[m];
    const hasNext = m < models.length - 1;
    if (hasNext && (downUntil[model] || 0) > Date.now()) {
      softNote('text-fallback', 'המודל הראשי של התשובות לא זמין, עברתי למודל גיבוי');
      continue;
    }
    for (;;) {
      const lvl = THINK[thinkIdx[model] || 0];
      const gc = { maxOutputTokens: 8192 };
      if (lvl) gc.thinkingConfig = { thinkingLevel: lvl };
      try {
        // 503 means the model itself is overloaded, so more keys will not help: with a backup model, give up on this one quickly
        return await gem(
          model,
          { ...body, generationConfig: gc },
          deadline,
          'text',
          hasNext ? { retries: 0, ms: 30000 } : { ms: 40000 }
        );
      } catch (e) {
        lastErr = e;
        if (e.status === 400 && /think/i.test(e.message) && (thinkIdx[model] || 0) < THINK.length - 1) {
          thinkIdx[model] = (thinkIdx[model] || 0) + 1;
          continue;
        }
        break;
      }
    }
    // only overload, quota and network errors are worth a different model
    if (isBudget(lastErr) || !(RETRY_STATUS.includes(lastErr.status) || lastErr.status === 0)) throw lastErr;
    if (hasNext) {
      softNote('text-fallback', 'המודל הראשי של התשובות לא זמין, עברתי למודל גיבוי');
      downUntil[model] = Date.now() + DOWN_MS;
      console.error(
        'text model',
        model,
        'unavailable (' + (lastErr.message || '').slice(0, 60) + '), skipping it for 2 minutes and using',
        models[m + 1]
      );
    }
  }
  throw lastErr;
}

module.exports = { THINK, gem, textGen, thinkIdx };
