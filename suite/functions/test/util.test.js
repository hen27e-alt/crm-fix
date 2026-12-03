'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const u = require('../src/util');

test('cleanText: control chars out, newlines kept, length capped', () => {
  assert.equal(u.cleanText('  a\u0000b  ', 50), 'ab');
  assert.equal(u.cleanText('a\r\nb', 50), 'a\nb');
  assert.equal(u.cleanText('a\n\n\n\nb', 50), 'a\n\nb');
  assert.equal(u.cleanText('x'.repeat(10), 4), 'xxxx');
  assert.equal(u.cleanText(42, 10), '');
});

test('cleanLine folds newlines away', () => {
  assert.equal(u.cleanLine('a\nb', 50), 'a b');
});

test('logId is stable, short and not reversible', () => {
  assert.equal(u.logId('owner1'), u.logId('owner1'));
  assert.notEqual(u.logId('owner1'), u.logId('owner2'));
  assert.equal(u.logId('owner1').length, 10);
  assert.ok(!u.logId('owner1').includes('owner'));
  assert.equal(u.logId(''), '-');
});

test('keyedHash depends on the salt', () => {
  assert.notEqual(u.keyedHash('a', 'x'), u.keyedHash('b', 'x'));
  assert.equal(u.keyedHash('a', 'x', 'y'), u.keyedHash('a', 'x', 'y'));
  assert.notEqual(u.keyedHash('a', 'xy'), u.keyedHash('a', 'x', 'y'), 'the parts are separated, so there is no collision');
  assert.equal(u.keyedHash('a', 'x').length, 32);
});

test('toMillis accepts a number, a Date and a Timestamp-like value', () => {
  assert.equal(u.toMillis(5), 5);
  assert.equal(u.toMillis(new Date(7)), 7);
  assert.equal(u.toMillis({ toMillis: () => 9 }), 9);
  assert.equal(u.toMillis({ _seconds: 2 }), 2000);
  assert.equal(u.toMillis(null), null);
  assert.equal(u.toMillis(undefined), null);
});

test('dateKey uses the named time zone', () => {
  assert.equal(u.dateKey(Date.parse('2026-12-01T21:30:00Z'), 'Asia/Jerusalem'), '2026-12-01');
  assert.equal(u.dateKey(Date.parse('2026-12-01T22:30:00Z'), 'Asia/Jerusalem'), '2026-12-02');
  assert.equal(u.dateKey(Date.parse('2026-12-01T22:30:00Z'), 'UTC'), '2026-12-01');
});

test('dateRange is inclusive, ordered, capped, and empty when reversed', () => {
  assert.deepEqual(u.dateRange('2026-12-01', '2026-12-03'), ['2026-12-01', '2026-12-02', '2026-12-03']);
  assert.deepEqual(u.dateRange('2026-12-03', '2026-12-01'), []);
  assert.deepEqual(u.dateRange('nope', '2026-12-01'), []);
  assert.equal(u.dateRange('2026-01-01', '2026-12-31', 5).length, 5);
  assert.equal(u.shiftDay('2026-03-01', -1), '2026-02-28');
});

test('clientIp prefers the left-most forwarded hop', () => {
  assert.equal(u.clientIp({ headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' } }), '203.0.113.7');
  assert.equal(u.clientIp({ headers: {}, ip: '198.51.100.4' }), '198.51.100.4');
  assert.equal(u.clientIp({ headers: {}, socket: { remoteAddress: '::1' } }), '::1');
  assert.equal(u.clientIp({}), '');
});

test('median: odd, even, empty', () => {
  assert.equal(u.median([5, 1, 3]), 3);
  assert.equal(u.median([1, 2, 3, 4]), 3);
  assert.equal(u.median([]), null);
  assert.equal(u.median([NaN]), null);
});
