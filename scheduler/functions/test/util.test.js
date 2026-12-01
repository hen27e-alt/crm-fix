'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanText, safeEqual, isId, isHttpsUrl, hostOk, toMillis, idemKey, formBody, logId } = require('../src/util');

test('cleanText keeps newlines, drops control and bidi chars, caps length', () => {
  assert.equal(cleanText('שלום\r\nעולם', 100), 'שלום\nעולם');
  assert.equal(cleanText('a\u0000b‮c', 100), 'abc');
  assert.equal(cleanText('a\n\n\n\n\n\nb', 100), 'a\n\n\nb');
  assert.equal(cleanText('  x   y  ', 100), 'x y');
  assert.equal(cleanText('abcdef', 3), 'abc');
  assert.equal(cleanText(null, 10), '');
});

test('safeEqual', () => {
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcd'), false);
  assert.equal(safeEqual(null, 'abc'), false);
});

test('ids, urls and hosts', () => {
  assert.equal(isId('facebook-123'), true);
  assert.equal(isId('a/b'), false);
  assert.equal(isId('x'.repeat(65)), false);
  assert.equal(isHttpsUrl('https://a.example/x'), true);
  assert.equal(isHttpsUrl('http://a.example'), false);
  assert.equal(hostOk('https://graph.facebook.com/x', 'facebook.com'), true);
  assert.equal(hostOk('https://evil-facebook.com/x', 'facebook.com'), false);
});

test('toMillis accepts numbers, Dates and Firestore timestamps', () => {
  assert.equal(toMillis(5), 5);
  assert.equal(toMillis(new Date(7)), 7);
  assert.equal(toMillis({ toMillis: () => 9 }), 9);
  assert.equal(toMillis({ _seconds: 2 }), 2000);
  assert.equal(toMillis(null), null);
});

test('idemKey is stable per (post, account); formBody skips empties; logId hides the uid', () => {
  assert.equal(idemKey('p1', 'facebook-9'), 'p1__facebook-9');
  assert.equal(formBody({ a: 1, b: null, c: 'x y' }), 'a=1&c=x+y');
  assert.notEqual(logId('owner-uid'), 'owner-uid');
  assert.equal(logId('owner-uid'), logId('owner-uid'));
});
