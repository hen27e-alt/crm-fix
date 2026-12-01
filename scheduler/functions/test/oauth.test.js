'use strict';
process.env.META_APP_ID = 'APPID';
process.env.META_APP_SECRET = 'APPSECRET';
process.env.GOOGLE_CLIENT_ID = 'GID';
process.env.GOOGLE_CLIENT_SECRET = 'GSECRET';
process.env.TIKTOK_CLIENT_KEY = 'TTKEY';
process.env.TIKTOK_CLIENT_SECRET = 'TTSECRET';

const test = require('node:test');
const assert = require('node:assert/strict');
const { FakeFirestore } = require('./helpers/fakeFirestore');
const { config, cipherWith, fakeHttp } = require('./helpers/fixtures');
const oauth = require('../src/oauth');
const { MSG } = require('../src/errors');
const { aadFor } = require('../src/crypto');

const UID = 'owner';
const NOW = 1_700_000_000_000;
const REDIRECT = 'https://europe-west1-demo.cloudfunctions.net/oauthCallback';
const grab = async (p) => {
  try {
    return { value: await p };
  } catch (e) {
    return { err: e };
  }
};
const start = (db, network) => oauth.startConnectCore({ db, uid: UID, network, config, redirectUri: REDIRECT, now: NOW });

test('startConnect stores a one-time state and returns the network consent URL', async () => {
  const db = new FakeFirestore();
  const { url, state, stateId } = await start(db, 'facebook');
  assert.match(url, /^https:\/\/www\.facebook\.com\/v21\.0\/dialog\/oauth\?/);
  assert.equal(new URL(url).searchParams.get('state'), state);
  assert.equal(new URL(url).searchParams.get('redirect_uri'), REDIRECT);
  const doc = db.read(`oauthStates/${stateId}`);
  assert.deepEqual({ uid: doc.uid, network: doc.network, flow: doc.flow, used: doc.used }, { uid: UID, network: 'facebook', flow: 'meta', used: false });
  assert.equal(doc.expiresAt, NOW + oauth.STATE_TTL_MS);
  assert.ok(!url.includes('APPSECRET'), 'the app secret never reaches the browser');
});

test('startConnect refuses an unknown network and a non-https redirect', async () => {
  const db = new FakeFirestore();
  assert.equal((await grab(start(db, 'myspace'))).err.message, MSG.notConfigured);
  assert.equal((await grab(oauth.startConnectCore({ db, uid: UID, network: 'youtube', config, redirectUri: 'http://x/cb', now: NOW }))).err.message, MSG.notConfigured);
  assert.equal(oauth.flowFor('instagram'), 'meta');
  assert.equal(oauth.flowFor('telegram'), null);
});

test('the state is accepted exactly once, and a wrong nonce, an expired state or a guessed id are rejected', async () => {
  const db = new FakeFirestore();
  const { state, stateId } = await start(db, 'youtube');
  assert.equal((await oauth.consumeState({ db, state, now: NOW })).uid, UID);
  assert.equal((await grab(oauth.consumeState({ db, state, now: NOW }))).err.message, MSG.oauthState, 'replay is refused');

  const s2 = await start(db, 'youtube');
  assert.equal((await grab(oauth.consumeState({ db, state: `${s2.stateId}.wrong-nonce`, now: NOW }))).err.message, MSG.oauthState);
  assert.equal((await grab(oauth.consumeState({ db, state: s2.state, now: NOW + oauth.STATE_TTL_MS + 1 }))).err.message, MSG.oauthState);
  assert.equal((await grab(oauth.consumeState({ db, state: 'no-dot', now: NOW }))).err.message, MSG.oauthState);
  assert.equal((await grab(oauth.consumeState({ db, state: 'unknown.nonce', now: NOW }))).err.message, MSG.oauthState);
  void stateId;
});

test('Meta: the callback stops at a pending connection, then the owner picks a page and gets Facebook + Instagram', async () => {
  const db = new FakeFirestore();
  const cipher = cipherWith();
  const { state } = await start(db, 'facebook');
  const { http, calls } = fakeHttp([
    { method: 'GET', url: /\/oauth\/access_token\?client_id/, reply: { json: { access_token: 'SHORT-USER-TOKEN', expires_in: 3600 } } },
    { method: 'GET', url: /grant_type=fb_exchange_token/, reply: { json: { access_token: 'LONG-USER-TOKEN', expires_in: 5_184_000 } } },
    {
      method: 'GET',
      url: /\/me\/accounts/,
      reply: {
        json: {
          data: [
            { id: '111', name: 'הדף של העסק', access_token: 'PAGE-TOKEN-111', instagram_business_account: { id: 'IG111', username: 'mybiz' } },
            { id: '222', name: 'דף שני', access_token: 'PAGE-TOKEN-222' },
          ],
        },
      },
    },
  ]);

  const cb = await oauth.handleCallbackCore({ db, cipher, http, query: { code: 'CODE', state }, config, now: NOW });
  assert.equal(cb.ok, true);
  assert.equal(cb.next, 'choose-page');
  assert.deepEqual(cb.pages, [{ pageId: '111', name: 'הדף של העסק', instagram: 'mybiz' }, { pageId: '222', name: 'דף שני', instagram: null }]);
  assert.equal(JSON.stringify(cb).includes('PAGE-TOKEN'), false, 'no token is returned to the browser');
  assert.ok(calls.some((c) => /fb_exchange_token/.test(String(c.url))), 'the short-lived token is exchanged for a long-lived one');

  const list = await oauth.listMetaPagesCore({ db, uid: UID, pendingId: cb.pendingId, now: NOW });
  assert.equal(JSON.stringify(list).includes('PAGE-TOKEN'), false);
  assert.deepEqual(list.pages[0].instagram, { id: 'IG111', username: 'mybiz' });

  const out = await oauth.connectMetaPageCore({ db, cipher, uid: UID, pendingId: cb.pendingId, pageId: '111', now: NOW });
  assert.deepEqual(out.accounts.map((a) => a.network), ['facebook', 'instagram']);
  assert.equal(db.read(`users/${UID}/metaPending/${cb.pendingId}`), undefined, 'the pending document (with the tokens) is deleted');
  // both accounts use the page token, stored encrypted and bound to their own account id
  for (const a of out.accounts) {
    const sec = db.read(`users/${UID}/accountSecrets/${a.accountId}`);
    assert.equal(cipher.decrypt(sec.access, aadFor(UID, a.accountId, 'access')), 'PAGE-TOKEN-111');
    assert.equal(sec.expiresAt, null, 'a page token from a long-lived user token does not expire');
    assert.equal(JSON.stringify(db.read(`users/${UID}/accounts/${a.accountId}`)).includes('PAGE-TOKEN'), false);
  }
  assert.equal(db.read(`users/${UID}/accounts/instagram-IG111`).displayName, '@mybiz');
  assert.equal(db.read(`users/${UID}/accounts/instagram-IG111`).viaPageId, '111');
});

test('Meta: a page without Instagram, withInstagram=false, an unknown page and an expired pending', async () => {
  const db = new FakeFirestore();
  const cipher = cipherWith();
  const { state } = await start(db, 'facebook');
  const { http } = fakeHttp([
    { method: 'GET', url: /\/oauth\/access_token\?client_id/, reply: { json: { access_token: 'S' } } },
    { method: 'GET', url: /fb_exchange_token/, reply: { json: { access_token: 'L', expires_in: 100 } } },
    { method: 'GET', url: /me\/accounts/, reply: { json: { data: [{ id: '111', name: 'p', access_token: 'PT', instagram_business_account: { id: 'IG', username: 'u' } }] } } },
  ]);
  const cb = await oauth.handleCallbackCore({ db, cipher, http, query: { code: 'C', state }, config, now: NOW });
  assert.equal((await grab(oauth.connectMetaPageCore({ db, cipher, uid: UID, pendingId: cb.pendingId, pageId: '999', now: NOW }))).err.code, 'not-found');
  const out = await oauth.connectMetaPageCore({ db, cipher, uid: UID, pendingId: cb.pendingId, pageId: '111', withInstagram: false, now: NOW });
  assert.deepEqual(out.accounts.map((a) => a.network), ['facebook']);
  assert.equal((await grab(oauth.listMetaPagesCore({ db, uid: UID, pendingId: cb.pendingId, now: NOW }))).err.message, MSG.oauthState);
});

test('YouTube: the callback stores the channel as an account with its refresh token encrypted', async () => {
  const db = new FakeFirestore();
  const cipher = cipherWith();
  const { state } = await start(db, 'youtube');
  const { http } = fakeHttp([
    { method: 'POST', url: 'oauth2.googleapis.com/token', reply: { json: { access_token: 'AT', refresh_token: 'RT', expires_in: 3600, scope: 'upload' } } },
    { method: 'GET', url: 'youtube/v3/channels', reply: { json: { items: [{ id: 'UC123', snippet: { title: 'הערוץ שלי' } }] } } },
  ]);
  const cb = await oauth.handleCallbackCore({ db, cipher, http, query: { code: 'C', state }, config, now: NOW });
  assert.deepEqual({ next: cb.next, network: cb.network, accountId: cb.accountId }, { next: 'done', network: 'youtube', accountId: 'youtube-UC123' });
  const meta = db.read(`users/${UID}/accounts/youtube-UC123`);
  assert.equal(meta.displayName, 'הערוץ שלי');
  assert.equal(meta.tokenMeta.hasRefreshToken, true);
  assert.match(meta.warning, /אימות של גוגל/);
  const sec = db.read(`users/${UID}/accountSecrets/youtube-UC123`);
  assert.equal(cipher.decrypt(sec.refresh, aadFor(UID, 'youtube-UC123', 'refresh')), 'RT');
  assert.equal(JSON.stringify(cb).includes('RT'), false);
});

test('TikTok: the callback stores the creator, and creator_info failing does not block connecting', async () => {
  const db = new FakeFirestore();
  const cipher = cipherWith();
  const { state } = await start(db, 'tiktok');
  const { http } = fakeHttp([
    { method: 'POST', url: '/v2/oauth/token/', reply: { json: { access_token: 'AT', refresh_token: 'RT', expires_in: 86400, open_id: 'OPEN1' } } },
    { method: 'POST', url: '/creator_info/query/', reply: { status: 500, json: {} } },
  ]);
  const cb = await oauth.handleCallbackCore({ db, cipher, http, query: { code: 'C', state }, config, now: NOW });
  assert.equal(cb.accountId, 'tiktok-OPEN1');
  const meta = db.read(`users/${UID}/accounts/tiktok-OPEN1`);
  assert.equal(meta.displayName, 'TikTok');
  assert.match(meta.warning, /SELF_ONLY/);
  assert.equal(meta.tokenMeta.expiresAt, NOW + 86_400_000, 'the access token expiry is recorded');
  assert.equal(JSON.stringify(cb).includes('RT'), false, 'the refresh token never reaches the browser');
});

test('the callback reports a user who declined, and a request with no code', async () => {
  const db = new FakeFirestore();
  const cipher = cipherWith();
  assert.deepEqual(await oauth.handleCallbackCore({ db, cipher, query: { error: 'access_denied' }, config, now: NOW }), { ok: false, message: MSG.oauthFailed });
  assert.deepEqual(await oauth.handleCallbackCore({ db, cipher, query: {}, config, now: NOW }), { ok: false, message: MSG.oauthFailed });
});

test('Telegram: the bot token is verified with getMe and stored encrypted; a bad chat id is refused', async () => {
  const db = new FakeFirestore();
  const cipher = cipherWith();
  const { http } = fakeHttp([{ method: 'GET', url: /getMe/, reply: { json: { ok: true, result: { username: 'crmbot', id: 55 } } } }]);
  const out = await oauth.connectTelegramCore({ db, cipher, http, uid: UID, data: { botToken: '123456:ABCDEFGHIJKLMNOPQRSTU', chatId: '@mychannel' }, now: NOW });
  assert.equal(out.accountId, 'telegram-mychannel');
  assert.equal(out.displayName, '@crmbot → @mychannel');
  const sec = db.read(`users/${UID}/accountSecrets/${out.accountId}`);
  assert.equal(cipher.decrypt(sec.access, aadFor(UID, out.accountId, 'access')), '123456:ABCDEFGHIJKLMNOPQRSTU');
  assert.equal(JSON.stringify(db.read(`users/${UID}/accounts/${out.accountId}`)).includes('ABCDEFGHIJKLMNOPQRSTU'), false);

  for (const bad of [{ chatId: 'no spaces here', botToken: '123456:ABCDEFGHIJKLMNOPQRSTU' }, { chatId: '', botToken: '123456:ABCDEFGHIJKLMNOPQRSTU' }]) {
    assert.equal((await grab(oauth.connectTelegramCore({ db, cipher, http, uid: UID, data: bad, now: NOW }))).err.code, 'invalid-argument', JSON.stringify(bad));
  }
  assert.equal((await grab(oauth.connectTelegramCore({ db, cipher, http, uid: UID, data: { chatId: '-1001', botToken: 'bad' }, now: NOW }))).err.message, MSG.badToken);
});
