const test = require('node:test');
const assert = require('node:assert/strict');
const { sp, mbLimit, minLimit, tArg, safeEq, isBudget } = require('../src/core/util');

test('sp makes text safe for a Yemot read= command', () => {
  assert.equal(sp('שלום, עולם. מה=נשמע'), 'שלום עולם מה נשמע');
  assert.equal(sp("ג'ויש"), 'ג׳ויש', 'a geresh inside a word becomes the Hebrew geresh');
  assert.equal(sp('  a   b  '), 'a b');
});

test('limits: a positive number sets a limit, empty or zero means no limit', () => {
  assert.equal(mbLimit('5'), 5 * 1048576);
  assert.equal(mbLimit(''), Infinity);
  assert.equal(mbLimit('0'), Infinity);
  assert.equal(minLimit('2'), 120);
  assert.equal(minLimit(undefined), Infinity);
});

test('tArg cuts the audio only when a length limit exists', () => {
  assert.deepEqual(tArg(10), ['-t', '10']);
  assert.deepEqual(tArg(Infinity), []);
});

test('safeEq compares secrets', () => {
  assert.equal(safeEq('secret', 'secret'), true);
  assert.equal(safeEq('secret', 'secreT'), false);
  assert.equal(safeEq('a', 'longer'), false);
});

test('isBudget recognises the turn-budget error', () => {
  assert.equal(isBudget({ budget: true }), true);
  assert.equal(isBudget(new Error('x')), false);
  assert.equal(isBudget(null), false);
});
