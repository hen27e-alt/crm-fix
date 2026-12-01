'use strict';
/**
 * Social media scheduler - Cloud Functions entrypoint (Node 22, firebase-functions v2, region from
 * scheduler.config.json).
 *
 *   startConnect        onCall      -> {url}  the network's consent page (Facebook/Instagram, YouTube, TikTok)
 *   oauthCallback       onRequest   the redirect URI every network returns to (no token ever reaches the browser)
 *   listMetaPages       onCall      the pages of a pending Meta connection
 *   connectMetaPage     onCall      finish a Meta connection: page + linked Instagram business account
 *   connectTelegram     onCall      bot token + chat id (verified with getMe, stored encrypted)
 *   disconnectAccount   onCall      delete the stored tokens, keep the history
 *   createScheduledPost onCall      validate + store a post (this is where Instagram text-only is refused)
 *   cancelScheduledPost onCall      cancel what has not gone out yet
 *   runDuePosts         onSchedule  every 5 minutes: claim-then-send, retry with backoff
 *   runDueNow           onCall      the same pass on demand (the CRM's "send now" / manual retry)
 */
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { setGlobalOptions } = require('firebase-functions/v2');
const { onCall, onRequest } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');

const { loadConfig } = require('./src/config');
const providers = require('./src/providers');
const { createCipher } = require('./src/crypto');
const { createHttp } = require('./src/http');
const { storageFileStore } = require('./src/media');
const { createPostCore, cancelPostCore } = require('./src/posts');
const { runOnce } = require('./src/runner');
const { startConnectCore, handleCallbackCore, listMetaPagesCore, connectMetaPageCore, connectTelegramCore } = require('./src/oauth');
const { disconnectAccount } = require('./src/accounts');
const { httpsError, MSG, HttpsError } = require('./src/errors');
const log = require('./src/log');
const { logId } = require('./src/util');

// The key that encrypts the stored tokens. TOKEN_ENC_KEY_OLD is only read while a rotation is in progress.
const TOKEN_ENC_KEY = defineSecret('TOKEN_ENC_KEY');
const TOKEN_ENC_KEY_OLD = defineSecret('TOKEN_ENC_KEY_OLD');

initializeApp();
const db = getFirestore();
const config = loadConfig();
setGlobalOptions({ region: config.region, maxInstances: 10 });

const ALL_SECRETS = [...providers.allSecrets(), TOKEN_ENC_KEY, TOKEN_ENC_KEY_OLD];
const cipher = createCipher(() => ({
  primary: TOKEN_ENC_KEY.value(),
  old: (() => {
    try {
      return TOKEN_ENC_KEY_OLD.value();
    } catch (_) {
      return '';
    }
  })(),
}));
const http = createHttp();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fileStore = () => storageFileStore(getStorage().bucket());

/** The redirect URI registered with every network. Set `oauthRedirectUri` in the config to be explicit. */
function redirectUri() {
  if (config.oauthRedirectUri) return config.oauthRedirectUri;
  const project = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
  return project ? `https://${config.region}-${project}.cloudfunctions.net/oauthCallback` : '';
}

/** Signed in, and - when the config names one - the owner. */
function requireOwner(request) {
  if (!request.auth) throw httpsError('unauthenticated', MSG.unauthenticated);
  const uid = request.auth.uid;
  if (config.ownerUid && uid !== config.ownerUid) throw httpsError('permission-denied', MSG.notOwner);
  return uid;
}

/** Only HttpsErrors reach the client; anything else becomes a generic Hebrew error. */
async function safely(name, uid, fn) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof HttpsError) throw e;
    log.error(`${name} failed`, { uid: logId(uid), errType: e && e.name ? String(e.name) : 'Error', errCode: e && e.code !== undefined ? String(e.code).slice(0, 40) : '' });
    throw httpsError('internal', MSG.internal);
  }
}

const callOpts = (extra = {}) => ({ enforceAppCheck: config.enforceAppCheck, timeoutSeconds: 60, memory: '256MiB', maxInstances: 10, ...extra });

exports.startConnect = onCall(callOpts({ secrets: ALL_SECRETS }), async (request) => {
  const uid = requireOwner(request);
  const network = request.data && typeof request.data === 'object' ? String(request.data.network || '') : '';
  return safely('startConnect', uid, () => startConnectCore({ db, uid, network, config, redirectUri: redirectUri() }));
});

/**
 * The OAuth redirect target. It never renders a token; it redirects the browser back to the CRM with
 * a short status in the query string (and shows a minimal Hebrew page when no siteUrl is configured).
 */
exports.oauthCallback = onRequest({ secrets: ALL_SECRETS, cors: false, timeoutSeconds: 60, memory: '256MiB', maxInstances: 10, invoker: 'public' }, async (req, res) => {
  let out;
  try {
    out = await handleCallbackCore({ db, cipher, http, query: req.query || {}, config });
  } catch (e) {
    log.warn('oauthCallback failed', { errType: e && e.name ? String(e.name) : 'Error' });
    out = { ok: false, message: e instanceof HttpsError ? e.message : MSG.oauthFailed };
  }
  const params = new URLSearchParams({ connect: out.ok ? 'ok' : 'error', ...(out.network ? { network: out.network } : {}), ...(out.next ? { next: out.next } : {}), ...(out.pendingId ? { pendingId: out.pendingId } : {}), ...(out.accountId ? { accountId: out.accountId } : {}) });
  if (config.siteUrl) {
    res.set('Cache-Control', 'no-store');
    res.redirect(303, `${config.siteUrl}${config.returnPath}?${params.toString()}`);
    return;
  }
  res.set('Content-Type', 'text/html; charset=utf-8').set('Cache-Control', 'no-store').status(out.ok ? 200 : 400).send(
    `<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><title>חיבור רשת</title><body style="font-family:system-ui;padding:24px">
<h1>${out.ok ? 'החיבור הצליח' : 'החיבור נכשל'}</h1><p>${out.ok ? 'אפשר לחזור ל-CRM ולרענן את רשימת החשבונות.' : String(out.message || '').replace(/[<>&]/g, '')}</p>
<p style="color:#666;font-size:.85rem">${params.toString().replace(/[<>&]/g, '')}</p></body></html>`
  );
});

exports.listMetaPages = onCall(callOpts({ secrets: ALL_SECRETS }), async (request) => {
  const uid = requireOwner(request);
  const pendingId = request.data && typeof request.data === 'object' ? String(request.data.pendingId || '') : '';
  return safely('listMetaPages', uid, () => listMetaPagesCore({ db, uid, pendingId }));
});

exports.connectMetaPage = onCall(callOpts({ secrets: ALL_SECRETS }), async (request) => {
  const uid = requireOwner(request);
  const d = request.data && typeof request.data === 'object' ? request.data : {};
  return safely('connectMetaPage', uid, () => connectMetaPageCore({ db, cipher, uid, pendingId: String(d.pendingId || ''), pageId: String(d.pageId || ''), withInstagram: d.withInstagram !== false }));
});

exports.connectTelegram = onCall(callOpts({ secrets: ALL_SECRETS }), async (request) => {
  const uid = requireOwner(request);
  return safely('connectTelegram', uid, () => connectTelegramCore({ db, cipher, http, uid, data: request.data }));
});

exports.disconnectAccount = onCall(callOpts({ secrets: ALL_SECRETS }), async (request) => {
  const uid = requireOwner(request);
  const accountId = request.data && typeof request.data === 'object' ? String(request.data.accountId || '') : '';
  return safely('disconnectAccount', uid, () => disconnectAccount({ db, uid, accountId }));
});

exports.createScheduledPost = onCall(callOpts({ secrets: ALL_SECRETS }), async (request) => {
  const uid = requireOwner(request);
  return safely('createScheduledPost', uid, async () => {
    const post = await createPostCore({ db, fileStore: fileStore(), uid, data: request.data, config });
    return { postId: post.postId, status: post.status, scheduledAt: post.scheduledAt, runAfter: post.runAfter, targets: post.targets };
  });
});

exports.cancelScheduledPost = onCall(callOpts(), async (request) => {
  const uid = requireOwner(request);
  const postId = request.data && typeof request.data === 'object' ? String(request.data.postId || '') : '';
  return safely('cancelScheduledPost', uid, () => cancelPostCore({ db, uid, postId }));
});

/** Every 5 minutes. 1 GiB because a video is buffered in memory on the way to YouTube / TikTok. */
exports.runDuePosts = onSchedule(
  { schedule: 'every 5 minutes', timeZone: 'Asia/Jerusalem', secrets: ALL_SECRETS, timeoutSeconds: 540, memory: '1GiB', maxInstances: 1, retryCount: 0 },
  async () => {
    const stats = await runOnce({ db, cipher, fileStore: fileStore(), http, sleep, config });
    return stats;
  }
);

exports.runDueNow = onCall(callOpts({ secrets: ALL_SECRETS, timeoutSeconds: 540, memory: '1GiB', maxInstances: 1 }), async (request) => {
  const uid = requireOwner(request);
  return safely('runDueNow', uid, () => runOnce({ db, cipher, fileStore: fileStore(), http, sleep, config }));
});
