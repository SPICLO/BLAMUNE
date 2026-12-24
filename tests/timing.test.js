'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { egaleTimingSafe } = require('../lib/timing');

test('timing : egaleTimingSafe accepte des valeurs identiques', () => {
  for (const [a, b] of [
    ['secret', 'secret'],
    ['', ''],
    [null, undefined],
    [123, '123']
  ]) {
    assert.equal(egaleTimingSafe(a, b), true, JSON.stringify(a) + ' vs ' + JSON.stringify(b));
  }
});

test('timing : egaleTimingSafe refuse les differences sans lever', () => {
  for (const [a, b] of [
    ['secret', 'Secret'],
    ['secret', 'secre'],
    ['secret', 'secret '],
    ['a', 'b'],
    ['', 'x'],
    [null, 'null']
  ]) {
    assert.equal(egaleTimingSafe(a, b), false, JSON.stringify(a) + ' vs ' + JSON.stringify(b));
  }
  assert.doesNotThrow(() => egaleTimingSafe('x'.repeat(10000), 'y'.repeat(10000)));
});
