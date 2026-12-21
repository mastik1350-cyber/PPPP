const test = require('node:test');
const assert = require('node:assert/strict');
process.env.GEMINI_API_KEYS = 'test';
const { wav, pcmOf, to8k, parseCtl } = require('../src/ai/tts');

test('wav then pcmOf returns the same samples and rate', () => {
  const pcm = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
  const file = wav(pcm, 8000);
  assert.equal(file.slice(0, 4).toString(), 'RIFF');
  assert.equal(file.length, 44 + pcm.length);
  const back = pcmOf(file);
  assert.equal(back.rate, 8000);
  assert.deepEqual(back.pcm, pcm);
});

test('to8k converts 24 kHz audio to 8 kHz (a third of the bytes)', () => {
  const out = to8k({ pcm: Buffer.alloc(48000), rate: 24000 });
  assert.equal(out.pcm.length, 16000);
});

test('parseCtl strips voice, pace and question tags from the answer', () => {
  assert.deepEqual(parseCtl('[[VOICE:male]] שלום'), { text: 'שלום', ctl: { voice: 'male' }, q: '' });
  const r = parseCtl('[[PACE:fast]][[Q: מה קורה ]] הי');
  assert.equal(r.text, 'הי');
  assert.equal(r.ctl.pace, 'fast');
  assert.equal(r.q, 'מה קורה');
});
