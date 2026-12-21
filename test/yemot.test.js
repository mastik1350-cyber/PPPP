const test = require('node:test');
const assert = require('node:assert/strict');
process.env.YEMOT_EXT = '';
const { yp } = require('../src/yemot/client');

test('yp builds the ivr2 path of a file in the extension', () => {
  assert.match(yp('beep'), /^ivr2:\/\d+(\/\d+)*\/beep\.wav$/);
  assert.equal(yp('a.mp3', '/5'), 'ivr2:/5/a.mp3', 'a name with an extension is kept as is');
  assert.equal(yp('a', '/5'), 'ivr2:/5/a.wav');
});
