'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { FakeFirestore } = require('./helpers/fakeFirestore');
const { config, cipherWith, KEY_A, KEY_B, fakeHttp } = require('./helpers/fixtures');
const accounts = require('../src/accounts');
const { aadFor } = require('../src/crypto');
const { PublishError, PUB } = require('../src/errors');

const UID = 'owner';
const NOW = 1_700_000_000_000;
const grab = async (p) => {
  try {
    return { value: await p };
  } catch (e) {
    return { err: e };
  }
};

test('upsertAccount: the owner-readable document holds metadata only, the token lives in the server-only one', async () => {
  const db = new FakeFirestore();
  const cipher = cipherWith();
  const { accountId } = await accounts.upsertAccount({
    db,
    cipher,
    uid: UID,
    network: 'facebook',
    externalId: '555123',
    displayName: 'הדף שלי',
    tokens: { accessToken: 'PAGE-TOKEN-XYZ', expiresAt: null },
    scopes: ['pages_manage_posts'],
    now: NOW,
  });
  assert.equal(accountId, 'facebook-555123');

  const meta = db.read(`users/${UID}/accounts/${accountId}`);
  assert.equal(JSON.stringify(meta).includes('PAGE-TOKEN-XYZ'), false, 'no token in a client-readable document');
  assert.deepEqual(meta.tokenMeta, { expiresAt: null, refreshedAt: NOW, hasRefreshToken: false, keyId: cipher.keyId() });
  assert.equal(meta.status, 'active');
  assert.equal(meta.createdAt, NOW);

  const secret = db.read(`users/${UID}/accountSecrets/${accountId}`);
  assert.equal(JSON.stringify(secret).includes('PAGE-TOKEN-XYZ'), false, 'the token is stored encrypted');
  assert.equal(cipher.decrypt(secret.access, aadFor(UID, accountId, 'access')), 'PAGE-TOKEN-XYZ');
});

test('re-connecting the same page updates the same document and keeps createdAt', async () => {
  const db = new FakeFirestore();
  const cipher = cipherWith();
  const args = { db, cipher, uid: UID, network: 'facebook', externalId: '1', displayName: 'a', tokens: { accessToken: 't1' } };
  await accounts.upsertAccount({ ...args, now: NOW });
  await accounts.upsertAccount({ ...args, displayName: 'b', tokens: { accessToken: 't2' }, now: NOW + 1000 });
  assert.equal(db.list(`users/${UID}/accounts/`).length, 1);
  const meta = db.read(`users/${UID}/accounts/facebook-1`);
  assert.equal(meta.createdAt, NOW);
  assert.equal(meta.displayName, 'b');
});

test('getAccessToken: a token that is not near expiry is returned without any network call', async () => {
  const db = new FakeFirestore();
  const cipher = cipherWith();
  const id = await require('./helpers/fixtures').seedAccount({ db, cipher, uid: UID, network: 'telegram', externalId: '-100', accessToken: 'BOT:TOKEN', expiresAt: null, now: NOW });
  const { http, calls } = fakeHttp([]);
  assert.equal(await accounts.getAccessToken({ db, cipher, uid: UID, accountId: id, provider: null, http, now: NOW }), 'BOT:TOKEN');
  assert.equal(calls.length, 0);
});

test('getAccessToken: refreshes within the margin, stores the new token and a ROTATED refresh token', async () => {
  const db = new FakeFirestore();
  const cipher = cipherWith();
  const id = await require('./helpers/fixtures').seedAccount({ db, cipher, uid: UID, network: 'tiktok', externalId: 'open1', accessToken: 'OLD-ACCESS', refreshToken: 'OLD-REFRESH', expiresAt: NOW + 60_000, now: NOW });
  let seenRefresh = null;
  const provider = {
    refresh: async ({ refreshToken, now }) => {
      seenRefresh = refreshToken;
      return { accessToken: 'NEW-ACCESS', refreshToken: 'NEW-REFRESH', expiresAt: now + 86_400_000 };
    },
  };
  const token = await accounts.getAccessToken({ db, cipher, uid: UID, accountId: id, provider, http: null, now: NOW });
  assert.equal(token, 'NEW-ACCESS');
  assert.equal(seenRefresh, 'OLD-REFRESH');
  const secret = db.read(`users/${UID}/accountSecrets/${id}`);
  assert.equal(cipher.decrypt(secret.access, aadFor(UID, id, 'access')), 'NEW-ACCESS');
  assert.equal(cipher.decrypt(secret.refresh, aadFor(UID, id, 'refresh')), 'NEW-REFRESH');
  assert.equal(db.read(`users/${UID}/accounts/${id}`).tokenMeta.expiresAt, NOW + 86_400_000);
});

test('getAccessToken: an expired token with no refresh token marks the account needs_reconnect', async () => {
  const db = new FakeFirestore();
  const cipher = cipherWith();
  const id = await require('./helpers/fixtures').seedAccount({ db, cipher, uid: UID, network: 'youtube', externalId: 'ch1', accessToken: 'A', expiresAt: NOW - 1, now: NOW });
  const { err } = await grab(accounts.getAccessToken({ db, cipher, uid: UID, accountId: id, provider: { refresh: null }, http: null, now: NOW }));
  assert.equal(err.name, 'PublishError');
  assert.equal(err.retryable, false);
  assert.equal(err.hebrew, PUB.authExpired);
  assert.equal(db.read(`users/${UID}/accounts/${id}`).status, accounts.STATUS.needsReconnect);
});

test('getAccessToken: a REJECTED refresh is terminal (reconnect), a 5xx refresh stays retryable', async () => {
  const cipher = cipherWith();
  for (const [retryable, expectStatus] of [
    [false, accounts.STATUS.needsReconnect],
    [true, accounts.STATUS.active],
  ]) {
    const db = new FakeFirestore();
    const id = await require('./helpers/fixtures').seedAccount({ db, cipher, uid: UID, network: 'youtube', externalId: 'ch1', accessToken: 'A', refreshToken: 'R', expiresAt: NOW - 1, now: NOW });
    const provider = {
      refresh: async () => {
        throw new PublishError('boom', retryable ? PUB.transient : PUB.authExpired, retryable);
      },
    };
    const { err } = await grab(accounts.getAccessToken({ db, cipher, uid: UID, accountId: id, provider, http: null, now: NOW }));
    assert.equal(err.name, 'PublishError');
    assert.equal(err.retryable, retryable);
    assert.equal(db.read(`users/${UID}/accounts/${id}`).status, expectStatus);
  }
});

test('getAccessToken: after a key rotation the stored token is re-encrypted with the new key', async () => {
  const db = new FakeFirestore();
  const id = await require('./helpers/fixtures').seedAccount({ db, cipher: cipherWith(KEY_A), uid: UID, network: 'facebook', externalId: '7', accessToken: 'TOK', expiresAt: null, now: NOW });
  const rotated = cipherWith(KEY_B, KEY_A);
  const before = db.read(`users/${UID}/accountSecrets/${id}`).access.kid;
  assert.equal(await accounts.getAccessToken({ db, cipher: rotated, uid: UID, accountId: id, provider: null, http: null, now: NOW }), 'TOK');
  const after = db.read(`users/${UID}/accountSecrets/${id}`).access;
  assert.notEqual(after.kid, before);
  assert.equal(after.kid, rotated.keyId());
  assert.equal(rotated.decrypt(after, aadFor(UID, id, 'access')), 'TOK');
});

test('disconnectAccount deletes the secret and keeps the history', async () => {
  const db = new FakeFirestore();
  const cipher = cipherWith();
  const id = await require('./helpers/fixtures').seedAccount({ db, cipher, uid: UID, network: 'facebook', externalId: '9', now: NOW });
  await accounts.disconnectAccount({ db, uid: UID, accountId: id, now: NOW });
  assert.equal(db.read(`users/${UID}/accountSecrets/${id}`), undefined);
  assert.equal(db.read(`users/${UID}/accounts/${id}`).status, accounts.STATUS.disconnected);
  const { err } = await grab(accounts.disconnectAccount({ db, uid: UID, accountId: 'facebook-nope' }));
  assert.equal(err.code, 'not-found');
});

test('loadAccounts returns only the accounts that exist', async () => {
  const db = new FakeFirestore();
  const cipher = cipherWith();
  const a = await require('./helpers/fixtures').seedAccount({ db, cipher, uid: UID, network: 'facebook', externalId: '1', now: NOW });
  const map = await accounts.loadAccounts({ db, uid: UID, accountIds: [a, 'facebook-missing'] });
  assert.equal(map.size, 1);
  assert.equal(map.get(a).network, 'facebook');
  void config;
});
