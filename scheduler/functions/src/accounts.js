'use strict';
/**
 * Connected social accounts and their tokens.
 *
 * TWO documents per account, on purpose:
 *   users/{uid}/accounts/{accountId}        owner-READABLE metadata. NO token, ever. Only token *metadata*
 *                                          (when it expires, when it was refreshed, whether a refresh token exists).
 *   users/{uid}/accountSecrets/{accountId}  server-ONLY (firestore.rules denies clients both read and write).
 *                                          Holds the AES-256-GCM records produced by src/crypto.js.
 * Nothing in this file ever returns a token to a caller outside the functions package.
 */
const { MSG, httpsError, PublishError, PUB } = require('./errors');
const { aadFor } = require('./crypto');
const { isId, logId } = require('./util');
const log = require('./log');

const STATUS = Object.freeze({ active: 'active', needsReconnect: 'needs_reconnect', disconnected: 'disconnected' });
/** Refresh this long before the access token actually expires. */
const REFRESH_MARGIN_MS = 10 * 60 * 1000;

const accountRef = (db, uid, accountId) => db.collection('users').doc(uid).collection('accounts').doc(accountId);
const secretRef = (db, uid, accountId) => db.collection('users').doc(uid).collection('accountSecrets').doc(accountId);

/** Deterministic account id: one document per (network, external id), so re-connecting updates instead of duplicating. */
function accountIdFor(network, externalId) {
  const safe = String(externalId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
  return `${network}-${safe || 'x'}`;
}

/**
 * Creates or updates an account + its encrypted tokens.
 * @param {object} p.tokens {accessToken, refreshToken?, expiresAt?} - plaintext, only here
 */
async function upsertAccount({ db, cipher, uid, network, externalId, displayName, tokens, scopes = [], extra = {}, now = Date.now() }) {
  if (!isId(uid)) throw httpsError('invalid-argument', MSG.badRequest);
  const accountId = accountIdFor(network, externalId);
  const enc = { access: cipher.encrypt(tokens.accessToken, aadFor(uid, accountId, 'access')) };
  if (tokens.refreshToken) enc.refresh = cipher.encrypt(tokens.refreshToken, aadFor(uid, accountId, 'refresh'));

  await secretRef(db, uid, accountId).set({
    uid,
    accountId,
    network,
    ...enc,
    ...(tokens.refreshToken ? {} : { refresh: null }),
    expiresAt: Number.isFinite(tokens.expiresAt) ? tokens.expiresAt : null,
    updatedAt: now,
  });

  const meta = {
    network,
    externalId: String(externalId).slice(0, 120),
    displayName: String(displayName || '').slice(0, 120),
    status: STATUS.active,
    scopes: (Array.isArray(scopes) ? scopes : []).map((s) => String(s).slice(0, 120)).slice(0, 30),
    tokenMeta: {
      expiresAt: Number.isFinite(tokens.expiresAt) ? tokens.expiresAt : null,
      refreshedAt: now,
      hasRefreshToken: !!tokens.refreshToken,
      keyId: cipher.keyId(),
    },
    ...extra,
    updatedAt: now,
  };
  const existing = await accountRef(db, uid, accountId).get();
  await accountRef(db, uid, accountId).set(existing.exists ? meta : { ...meta, createdAt: now }, { merge: true });
  log.info('account connected', { uid: logId(uid), accountId, network });
  return { accountId, ...meta };
}

async function markAccount({ db, uid, accountId, status, reason = '', now = Date.now() }) {
  await accountRef(db, uid, accountId).set({ status, statusReason: String(reason).slice(0, 200), updatedAt: now }, { merge: true });
}

/** Owner-driven disconnect: the metadata is kept (status disconnected) and the secret document is deleted. */
async function disconnectAccount({ db, uid, accountId, now = Date.now() }) {
  if (!isId(accountId)) throw httpsError('invalid-argument', MSG.badRequest);
  const snap = await accountRef(db, uid, accountId).get();
  if (!snap.exists) throw httpsError('not-found', MSG.unknownAccount);
  await secretRef(db, uid, accountId).delete();
  await markAccount({ db, uid, accountId, status: STATUS.disconnected, reason: 'disconnected by owner', now });
  log.info('account disconnected', { uid: logId(uid), accountId });
  return { accountId, status: STATUS.disconnected };
}

/**
 * The ONLY way the publishing path gets a usable token.
 * Refreshes when the token is about to expire (or already has), persists the new token (TikTok rotates its
 * refresh token, so whatever comes back is stored), and re-encrypts with the current key after a key rotation.
 * A terminal refresh failure marks the account `needs_reconnect` so the CRM can tell the owner.
 */
async function getAccessToken({ db, cipher, uid, accountId, provider, http, now = Date.now() }) {
  const sec = await secretRef(db, uid, accountId).get();
  if (!sec.exists) throw new PublishError('no_secret', PUB.authExpired, false);
  const d = sec.data();
  const expiresAt = Number.isFinite(d.expiresAt) ? d.expiresAt : null;
  const needsRefresh = expiresAt !== null && expiresAt - REFRESH_MARGIN_MS <= now;
  const stale = cipher.isStale(d.access);

  if (!needsRefresh) {
    const token = cipher.decrypt(d.access, aadFor(uid, accountId, 'access'));
    if (stale) {
      // key rotation: re-encrypt in place with the current key, same plaintext
      await secretRef(db, uid, accountId).set({ access: cipher.encrypt(token, aadFor(uid, accountId, 'access')), updatedAt: now }, { merge: true });
      await accountRef(db, uid, accountId).set({ tokenMeta: { ...(await readTokenMeta(db, uid, accountId)), keyId: cipher.keyId() }, updatedAt: now }, { merge: true });
    }
    return token;
  }

  if (!provider || typeof provider.refresh !== 'function' || !d.refresh) {
    await markAccount({ db, uid, accountId, status: STATUS.needsReconnect, reason: 'token expired and cannot be refreshed', now });
    throw new PublishError('token_expired_no_refresh', PUB.authExpired, false);
  }

  const refreshToken = cipher.decrypt(d.refresh, aadFor(uid, accountId, 'refresh'));
  let fresh;
  try {
    fresh = await provider.refresh({ http, refreshToken, now });
  } catch (e) {
    if (e instanceof PublishError && e.retryable) throw e; // a 5xx while refreshing: the scheduler retries later
    await markAccount({ db, uid, accountId, status: STATUS.needsReconnect, reason: 'refresh rejected', now });
    throw e instanceof PublishError ? e : new PublishError('refresh_failed', PUB.authExpired, false);
  }

  const patch = {
    access: cipher.encrypt(fresh.accessToken, aadFor(uid, accountId, 'access')),
    expiresAt: Number.isFinite(fresh.expiresAt) ? fresh.expiresAt : null,
    updatedAt: now,
  };
  if (fresh.refreshToken) patch.refresh = cipher.encrypt(fresh.refreshToken, aadFor(uid, accountId, 'refresh')); // TikTok rotates it
  await secretRef(db, uid, accountId).set(patch, { merge: true });
  await accountRef(db, uid, accountId).set(
    { status: STATUS.active, statusReason: '', tokenMeta: { expiresAt: patch.expiresAt, refreshedAt: now, hasRefreshToken: true, keyId: cipher.keyId() }, updatedAt: now },
    { merge: true }
  );
  log.info('token refreshed', { uid: logId(uid), accountId });
  return fresh.accessToken;
}

async function readTokenMeta(db, uid, accountId) {
  const s = await accountRef(db, uid, accountId).get();
  return (s.exists && s.data().tokenMeta) || {};
}

/** Accounts as the publishing path needs them (metadata only). */
async function loadAccounts({ db, uid, accountIds }) {
  const refs = accountIds.map((id) => accountRef(db, uid, id));
  const snaps = await db.getAll(...refs);
  const out = new Map();
  snaps.forEach((s) => {
    if (s.exists) out.set(s.id, { accountId: s.id, ...s.data() });
  });
  return out;
}

module.exports = { STATUS, REFRESH_MARGIN_MS, accountIdFor, accountRef, secretRef, upsertAccount, markAccount, disconnectAccount, getAccessToken, loadAccounts };
