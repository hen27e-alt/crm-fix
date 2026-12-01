'use strict';
/**
 * Server-side OAuth connect flows. The browser never sees a code, a client secret or a token.
 *
 *   1. startConnect({network})          callable  -> {url}          the owner is sent to the network
 *   2. the network redirects to         oauthCallback (HTTP)        ?code=..&state=..
 *   3. for Meta the callback stops at a PENDING connection (the owner still has to pick which page /
 *      Instagram account to use):  listMetaPages / connectMetaPage, both callables.
 *
 * The `state` is a one-time, expiring, uid-bound value stored in the server-only `oauthStates` collection:
 *   state = "<docId>.<nonce>".  The callback accepts it once (transaction), checks the nonce in constant
 *   time and checks the expiry - so a state from another owner, a replayed state or a guessed docId is useless.
 */
const { MSG, httpsError } = require('./errors');
const { randomId, randomToken, safeEqual, isId, logId } = require('./util');
const { createHttp } = require('./http');
const { aadFor } = require('./crypto');
const { upsertAccount } = require('./accounts');
const providers = require('./providers');
const meta = require('./providers/meta');
const log = require('./log');

const STATE_TTL_MS = 15 * 60 * 1000;
const PENDING_TTL_MS = 30 * 60 * 1000;
const MAX_PENDING_PAGES = 50;

const stateRef = (db, id) => db.collection('oauthStates').doc(id);
const pendingRef = (db, uid, id) => db.collection('users').doc(uid).collection('metaPending').doc(id);

/** Which adapter owns the OAuth flow for a network (Facebook and Instagram share the Meta flow). */
function flowFor(network) {
  if (network === 'facebook' || network === 'instagram') return 'meta';
  if (network === 'youtube') return 'youtube';
  if (network === 'tiktok') return 'tiktok';
  return null;
}

async function startConnectCore({ db, uid, network, config, redirectUri, now = Date.now(), creds }) {
  const flow = flowFor(network);
  if (!flow) throw httpsError('invalid-argument', MSG.notConfigured);
  if (!config.networks[network] || config.networks[network].enabled === false) throw httpsError('failed-precondition', MSG.notConfigured);
  if (!/^https:\/\//.test(String(redirectUri || ''))) throw httpsError('failed-precondition', MSG.notConfigured);

  const id = randomId();
  const nonce = randomToken();
  await stateRef(db, id).set({ uid, network, flow, nonce, redirectUri, used: false, createdAt: now, expiresAt: now + STATE_TTL_MS });
  const state = `${id}.${nonce}`;

  let url;
  if (flow === 'meta') url = meta.authorizeUrl({ appId: (creds && creds.meta ? creds.meta : meta.credentials()).appId, redirectUri, state });
  else if (flow === 'youtube') url = providers.youtube.authorizeUrl({ clientId: (creds && creds.youtube ? creds.youtube : providers.youtube.credentials()).clientId, redirectUri, state });
  else url = providers.tiktok.authorizeUrl({ clientKey: (creds && creds.tiktok ? creds.tiktok : providers.tiktok.credentials()).clientKey, redirectUri, state });

  log.info('oauth start', { uid: logId(uid), network });
  return { url, state, stateId: id };
}

/** Consumes the state exactly once. */
async function consumeState({ db, state, now }) {
  const raw = String(state || '');
  const dot = raw.indexOf('.');
  if (dot <= 0) throw httpsError('permission-denied', MSG.oauthState);
  const id = raw.slice(0, dot);
  const nonce = raw.slice(dot + 1);
  if (!isId(id)) throw httpsError('permission-denied', MSG.oauthState);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(stateRef(db, id));
    if (!snap.exists) throw httpsError('permission-denied', MSG.oauthState);
    const s = snap.data();
    if (s.used === true || Number(s.expiresAt || 0) <= now || !safeEqual(String(s.nonce || ''), nonce)) throw httpsError('permission-denied', MSG.oauthState);
    tx.update(stateRef(db, id), { used: true, usedAt: now });
    return { uid: s.uid, network: s.network, flow: s.flow, redirectUri: s.redirectUri };
  });
}

/**
 * The redirect handler's core. Returns what the browser should be told - never a token.
 *   {ok:true, next:'choose-page', pendingId, network}  Meta: the owner still has to pick a page
 *   {ok:true, next:'done', accountId, network, displayName}
 */
async function handleCallbackCore({ db, cipher, http = createHttp(), query, config, now = Date.now(), creds }) {
  const q = query && typeof query === 'object' ? query : {};
  if (q.error || q.error_description) {
    log.warn('oauth denied by user or network', { err: String(q.error || '').slice(0, 60) });
    return { ok: false, message: MSG.oauthFailed };
  }
  const code = typeof q.code === 'string' ? q.code : '';
  if (!code) return { ok: false, message: MSG.oauthFailed };
  const st = await consumeState({ db, state: q.state, now });
  const redirectUri = st.redirectUri;

  if (st.flow === 'meta') {
    const { userToken, expiresAt } = await meta.exchangeCode({ http, code, redirectUri, creds: creds && creds.meta, now });
    const pages = await meta.listPages({ http, userToken, creds: creds && creds.meta });
    const pendingId = randomId();
    const stored = pages.slice(0, MAX_PENDING_PAGES).map((p) => ({
      pageId: p.pageId,
      name: p.name,
      instagram: p.instagram,
      pageToken: p.pageToken ? cipher.encrypt(p.pageToken, aadFor(st.uid, `pending-${pendingId}`, `page-${p.pageId}`)) : null,
    }));
    await pendingRef(db, st.uid, pendingId).set({
      uid: st.uid,
      network: st.network,
      pages: stored,
      userToken: cipher.encrypt(userToken, aadFor(st.uid, `pending-${pendingId}`, 'user')),
      userTokenExpiresAt: expiresAt,
      createdAt: now,
      expiresAt: now + PENDING_TTL_MS,
    });
    return { ok: true, next: 'choose-page', pendingId, network: st.network, uid: st.uid, pages: stored.map((p) => ({ pageId: p.pageId, name: p.name, instagram: p.instagram ? p.instagram.username : null })) };
  }

  if (st.flow === 'youtube') {
    const t = await providers.youtube.exchangeCode({ http, code, redirectUri, creds: creds && creds.youtube, now });
    const ch = await providers.youtube.channelInfo({ http, accessToken: t.accessToken });
    const acc = await upsertAccount({
      db,
      cipher,
      uid: st.uid,
      network: 'youtube',
      externalId: ch.id,
      displayName: ch.title || 'YouTube',
      tokens: t,
      scopes: providers.youtube.SCOPES,
      extra: { warning: 'אפליקציה שלא עברה אימות של גוגל יכולה ליצור סרטונים פרטיים בלבד' },
      now,
    });
    return { ok: true, next: 'done', uid: st.uid, network: 'youtube', accountId: acc.accountId, displayName: acc.displayName };
  }

  // tiktok
  const t = await providers.tiktok.exchangeCode({ http, code, redirectUri, creds: creds && creds.tiktok, now });
  let username = '';
  let privacyOptions = [];
  try {
    const info = await providers.tiktok.creatorInfo({ http, accessToken: t.accessToken });
    username = info.username;
    privacyOptions = info.privacyOptions;
  } catch (e) {
    log.warn('tiktok creator_info failed', { code: e && e.code ? String(e.code) : '' }); // not fatal for connecting
  }
  const acc = await upsertAccount({
    db,
    cipher,
    uid: st.uid,
    network: 'tiktok',
    externalId: t.openId,
    displayName: username || 'TikTok',
    tokens: t,
    scopes: providers.tiktok.SCOPES,
    extra: { privacyOptions, warning: 'אפליקציה שלא עברה אישור של TikTok יכולה לפרסם כפרטי בלבד (SELF_ONLY)' },
    now,
  });
  return { ok: true, next: 'done', uid: st.uid, network: 'tiktok', accountId: acc.accountId, displayName: acc.displayName };
}

/** The pages of a pending Meta connection - names and ids only, never a token. */
async function listMetaPagesCore({ db, uid, pendingId, now = Date.now() }) {
  if (!isId(pendingId)) throw httpsError('invalid-argument', MSG.badRequest);
  const snap = await pendingRef(db, uid, pendingId).get();
  if (!snap.exists || Number(snap.data().expiresAt || 0) <= now) throw httpsError('failed-precondition', MSG.oauthState);
  return {
    pendingId,
    pages: (snap.data().pages || []).map((p) => ({ pageId: p.pageId, name: p.name, hasToken: !!p.pageToken, instagram: p.instagram ? { id: p.instagram.id, username: p.instagram.username } : null })),
  };
}

/** Finishes a Meta connection: creates the Facebook page account and, if asked, the linked Instagram account. */
async function connectMetaPageCore({ db, cipher, uid, pendingId, pageId, withInstagram = true, now = Date.now() }) {
  if (!isId(pendingId)) throw httpsError('invalid-argument', MSG.badRequest);
  const snap = await pendingRef(db, uid, pendingId).get();
  if (!snap.exists || Number(snap.data().expiresAt || 0) <= now) throw httpsError('failed-precondition', MSG.oauthState);
  const page = (snap.data().pages || []).find((p) => p.pageId === String(pageId));
  if (!page) throw httpsError('not-found', MSG.unknownAccount);
  if (!page.pageToken) throw httpsError('failed-precondition', MSG.oauthFailed);

  const pageToken = cipher.decrypt(page.pageToken, aadFor(uid, `pending-${pendingId}`, `page-${page.pageId}`));
  const created = [];
  created.push(
    await upsertAccount({
      db,
      cipher,
      uid,
      network: 'facebook',
      externalId: page.pageId,
      displayName: page.name || 'Facebook Page',
      tokens: { accessToken: pageToken, expiresAt: null }, // M5/F6: a page token from a long-lived user token does not expire
      scopes: meta.SCOPES,
      now,
    })
  );
  if (withInstagram && page.instagram && page.instagram.id) {
    created.push(
      await upsertAccount({
        db,
        cipher,
        uid,
        network: 'instagram',
        externalId: page.instagram.id,
        displayName: page.instagram.username ? '@' + page.instagram.username : 'Instagram',
        tokens: { accessToken: pageToken, expiresAt: null },
        scopes: meta.SCOPES,
        extra: { viaPageId: page.pageId },
        now,
      })
    );
  }
  await pendingRef(db, uid, pendingId).delete(); // the pending document (with the tokens) is gone the moment it is used
  return { accounts: created.map((a) => ({ accountId: a.accountId, network: a.network, displayName: a.displayName })) };
}

/** Telegram is not OAuth: the owner pastes a BotFather token and a chat id, and we verify both. */
async function connectTelegramCore({ db, cipher, http = createHttp(), uid, data, now = Date.now() }) {
  const d = data && typeof data === 'object' ? data : {};
  const botToken = typeof d.botToken === 'string' ? d.botToken.trim() : '';
  const chatId = typeof d.chatId === 'string' ? d.chatId.trim() : '';
  if (!chatId || chatId.length > 80 || !/^(@[A-Za-z0-9_]{3,64}|-?\d{1,20})$/.test(chatId)) throw httpsError('invalid-argument', 'Chat ID או שם ערוץ אינם תקינים.');
  const me = await providers.telegram.verifyBotToken({ http, botToken });
  const acc = await upsertAccount({
    db,
    cipher,
    uid,
    network: 'telegram',
    externalId: chatId,
    displayName: me.username ? `@${me.username} → ${chatId}` : chatId,
    tokens: { accessToken: botToken, expiresAt: null },
    scopes: [],
    now,
  });
  return { accountId: acc.accountId, network: 'telegram', displayName: acc.displayName };
}

module.exports = { STATE_TTL_MS, PENDING_TTL_MS, flowFor, stateRef, pendingRef, startConnectCore, consumeState, handleCallbackCore, listMetaPagesCore, connectMetaPageCore, connectTelegramCore };
