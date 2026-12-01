'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCipher, aadFor, parseKey } = require('../src/crypto');
const { KEY_A, KEY_B, cipherWith } = require('./helpers/fixtures');

test('parseKey accepts 32-byte base64 and 64-char hex only', () => {
  assert.ok(parseKey(KEY_A));
  assert.ok(parseKey(Buffer.alloc(32, 3).toString('hex')));
  for (const bad of ['', null, 5, 'short', Buffer.alloc(16, 1).toString('base64'), Buffer.alloc(33, 1).toString('base64'), 'zz'.repeat(40)]) assert.equal(parseKey(bad), null, String(bad));
});

test('encryption round-trip, and the ciphertext leaks nothing', () => {
  const c = cipherWith();
  const aad = aadFor('owner', 'facebook-123', 'access');
  const rec = c.encrypt('EAAG-super-secret-token', aad);
  assert.equal(c.decrypt(rec, aad), 'EAAG-super-secret-token');
  const blob = JSON.stringify(rec);
  assert.ok(!blob.includes('EAAG'), 'plaintext must not appear in the record');
  assert.deepEqual(Object.keys(rec).sort(), ['aad', 'ct', 'iv', 'kid', 'tag', 'v']);
  assert.equal(rec.kid, c.keyId());
});

test('two encryptions of the same token differ (random IV)', () => {
  const c = cipherWith();
  const aad = aadFor('owner', 'a-1', 'access');
  assert.notEqual(c.encrypt('same', aad).ct, c.encrypt('same', aad).ct);
});

test('the AAD binds a token to one owner, one account and one field', () => {
  const c = cipherWith();
  const rec = c.encrypt('tok', aadFor('owner', 'facebook-1', 'access'));
  assert.throws(() => c.decrypt(rec, aadFor('intruder', 'facebook-1', 'access')), /aad mismatch/);
  assert.throws(() => c.decrypt(rec, aadFor('owner', 'facebook-2', 'access')), /aad mismatch/);
  assert.throws(() => c.decrypt(rec, aadFor('owner', 'facebook-1', 'refresh')), /aad mismatch/);
  // and a record whose stored aad was tampered with to match is still rejected by the GCM tag
  const moved = { ...rec, aad: aadFor('intruder', 'facebook-1', 'access') };
  assert.throws(() => c.decrypt(moved, aadFor('intruder', 'facebook-1', 'access')), /decryption failed/);
});

test('a tampered ciphertext or tag is rejected', () => {
  const c = cipherWith();
  const aad = aadFor('o', 'a', 'access');
  const rec = c.encrypt('tok', aad);
  const flip = (b64) => {
    const b = Buffer.from(b64, 'base64');
    b[0] ^= 0xff;
    return b.toString('base64');
  };
  assert.throws(() => c.decrypt({ ...rec, ct: flip(rec.ct) }, aad), /decryption failed/);
  assert.throws(() => c.decrypt({ ...rec, tag: flip(rec.tag) }, aad), /decryption failed/);
  assert.throws(() => c.decrypt({ ...rec, v: 2 }, aad), /bad ciphertext/);
});

test('key rotation: the old key still decrypts, isStale flags re-encryption', () => {
  const aad = aadFor('o', 'a', 'refresh');
  const before = cipherWith(KEY_A).encrypt('refresh-token', aad);
  const rotated = cipherWith(KEY_B, KEY_A);
  assert.equal(rotated.decrypt(before, aad), 'refresh-token');
  assert.equal(rotated.isStale(before), true);
  assert.equal(rotated.isStale(rotated.encrypt('x', aad)), false);
  // without the old key the record cannot be read (and says so instead of silently failing)
  assert.throws(() => cipherWith(KEY_B).decrypt(before, aad), /no key matches kid/);
});

test('a missing key is a loud error, never a plaintext fallback', () => {
  const c = createCipher(() => ({ primary: '' }));
  assert.throws(() => c.encrypt('x', 'a:b:c'), /TOKEN_ENC_KEY missing/);
});
