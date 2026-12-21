const test = require('node:test');
const assert = require('node:assert/strict');
const filters = require('../src/safety/filters');

// The server imports these three from filters.js. When one is missing the import is silently undefined,
// the rules vanish from the system prompt and the voice check breaks. This test makes that loud.
test('filters.js exports everything the server imports', () => {
  assert.equal(typeof filters.RULES, 'string');
  assert.equal(typeof filters.VOICE_PROMPT, 'string');
  assert.equal(typeof filters.voiceVerdict, 'function');
});

test('urlAllowed refuses local and non-web addresses', async () => {
  for (const url of ['http://127.0.0.1/', 'http://localhost:3000', 'file:///etc/passwd']) {
    assert.equal(await filters.urlAllowed(url), false, url);
  }
});

test('resourceBlocked blocks media but not documents', () => {
  assert.equal(filters.resourceBlocked('media'), true);
  assert.equal(filters.resourceBlocked('document'), false);
});

test('the system prompt never contains the word undefined', () => {
  process.env.GEMINI_API_KEYS = 'test';
  const { buildSys } = require('../src/ai/prompt');
  assert.ok(!buildSys('2', '').includes('undefined'));
});
