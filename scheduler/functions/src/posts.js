'use strict';
/**
 * Post documents: create, cancel, and the per-target plan the runner executes.
 *
 * users/{uid}/posts/{postId}
 *   text, title, media[]        what to publish
 *   targets[]                   [{accountId, network}]
 *   scheduledAt                 when the OWNER wants it live (ms)
 *   runAfter                    when the RUNNER should next look at this post (ms) = min over pending targets
 *   status                      scheduled | publishing | done | partial | failed | cancelled
 *   results{accountId}          {status, attempts, dueAt, nextAttemptAt, error, externalId, state, note, sentAt}
 *   errors{accountId}           Hebrew reason, mirrors the CRM's post.errors shape
 *   pending                     how many targets are not finished yet
 *   leaseUntil / claimToken     claim-then-send (see runner.js)
 *
 * A target's `dueAt` is NOT always `scheduledAt`: a network that can schedule by itself (Facebook, YouTube)
 * gets the post HANDED OVER early (provider.nativeSchedule.handoffMs), so that a late or failed scheduler run
 * cannot make the post late. Networks without scheduling (Instagram, TikTok, Telegram) are published at the
 * due time itself.
 */
const { MSG, PUB, httpsError } = require('./errors');
const { cleanText, isId, toMillis } = require('./util');
const { getProvider } = require('./providers');
const { loadAccounts, STATUS } = require('./accounts');
const media = require('./media');

const STATUSES = Object.freeze(['scheduled', 'publishing', 'done', 'partial', 'failed', 'cancelled']);
const MAX_AHEAD_MS = 180 * 24 * 3600 * 1000; // half a year
const PAST_GRACE_MS = 2 * 60 * 1000; // a clock skew of a couple of minutes is fine
const MISS_AFTER_MS = 6 * 3600 * 1000; // more than 6 hours late -> do not publish at all (what the CRM called "הוחמץ")
const MAX_TITLE = 300;

const postsCol = (db, uid) => db.collection('users').doc(uid).collection('posts');
const postRef = (db, uid, postId) => postsCol(db, uid).doc(postId);

/** When should the runner first touch this target? */
function targetDueAt({ provider, scheduledAt, now }) {
  const ns = provider && provider.nativeSchedule;
  if (!ns) return scheduledAt;
  const lead = scheduledAt - now;
  if (lead <= ns.handoffMs) return scheduledAt; // not enough lead to hand it over early
  return scheduledAt - ns.handoffMs;
}

function parseScheduledAt(value, now) {
  if (value === null || value === undefined || value === '') return now;
  const ms = typeof value === 'string' && !/^\d+$/.test(value) ? Date.parse(value) : toMillis(Number(value));
  if (!Number.isFinite(ms)) throw httpsError('invalid-argument', MSG.badSchedule);
  if (ms < now - PAST_GRACE_MS) throw httpsError('invalid-argument', MSG.badSchedule);
  if (ms > now + MAX_AHEAD_MS) throw httpsError('invalid-argument', MSG.tooFarAhead);
  return Math.max(ms, now);
}

/**
 * Validates everything and writes the post. Throws Hebrew HttpsErrors - including the Instagram
 * "text-only is impossible" rejection, which happens HERE (at scheduling time) and not hours later.
 */
async function createPostCore({ db, fileStore, uid, data, config, now = Date.now() }) {
  if (!isId(uid)) throw httpsError('invalid-argument', MSG.badRequest);
  const d = data && typeof data === 'object' ? data : {};

  const text = cleanText(d.text, config.maxTextChars);
  const title = cleanText(d.title, MAX_TITLE);
  const mediaItems = await media.validateRefs({ fileStore, uid, refs: d.media, config });
  if (!text && !title && !mediaItems.length) throw httpsError('invalid-argument', MSG.emptyText);

  const ids = Array.isArray(d.accountIds) ? d.accountIds.map(String) : [];
  if (!ids.length) throw httpsError('invalid-argument', MSG.noTargets);
  if (ids.length > config.maxTargetsPerPost) throw httpsError('invalid-argument', MSG.tooManyTargets);
  if (new Set(ids).size !== ids.length) throw httpsError('invalid-argument', MSG.dupTarget);
  for (const id of ids) if (!isId(id)) throw httpsError('invalid-argument', MSG.badRequest);

  const scheduledAt = parseScheduledAt(d.scheduledAt, now);
  const accounts = await loadAccounts({ db, uid, accountIds: ids });

  const draft = { text, title, media: mediaItems };
  const targets = [];
  const results = {};
  for (const id of ids) {
    const acc = accounts.get(id);
    if (!acc) throw httpsError('not-found', MSG.unknownAccount);
    if (acc.status !== STATUS.active) throw httpsError('failed-precondition', MSG.accountDisabled);
    const provider = getProvider(acc.network);
    if (!provider) throw httpsError('failed-precondition', MSG.notConfigured);
    if (!config.networks[acc.network] || config.networks[acc.network].enabled === false) throw httpsError('failed-precondition', MSG.notConfigured);
    provider.validateTarget({ post: draft, account: acc, config }); // <- Instagram/YouTube/TikTok media rules
    const dueAt = targetDueAt({ provider, scheduledAt, now });
    targets.push({ accountId: id, network: acc.network });
    results[id] = { status: 'pending', attempts: 0, dueAt, nextAttemptAt: dueAt, error: '', externalId: '', state: '', note: '', sentAt: null };
  }

  const ref = postsCol(db, uid).doc();
  const doc = {
    uid,
    text,
    title,
    media: mediaItems,
    targets,
    results,
    errors: {},
    scheduledAt,
    runAfter: Math.min(...targets.map((t) => results[t.accountId].dueAt)),
    status: 'scheduled',
    pending: targets.length,
    runs: 0,
    leaseUntil: 0,
    claimToken: '',
    appId: config.appId,
    createdAt: now,
    updatedAt: now,
  };
  await ref.set(doc);
  return { postId: ref.id, ...doc };
}

/**
 * Cancels the targets that have not gone out yet. A target that was already handed to the network
 * (Facebook/YouTube native scheduling) cannot be taken back here: it is reported in `alreadySent`.
 */
async function cancelPostCore({ db, uid, postId, now = Date.now() }) {
  if (!isId(postId)) throw httpsError('invalid-argument', MSG.badRequest);
  const ref = postRef(db, uid, postId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw httpsError('not-found', MSG.notFound);
    const p = snap.data();
    if (p.status === 'cancelled') return { postId, status: 'cancelled', cancelled: [], alreadySent: [] };
    if (p.status === 'publishing' && p.leaseUntil > now) throw httpsError('failed-precondition', MSG.notCancellable);
    if (p.status === 'done' || p.status === 'failed') throw httpsError('failed-precondition', MSG.notCancellable);

    const results = { ...(p.results || {}) };
    const cancelled = [];
    const alreadySent = [];
    for (const [id, r] of Object.entries(results)) {
      if (r.status === 'sent' || r.status === 'processing') alreadySent.push({ accountId: id, externalId: r.externalId || '', state: r.state || '' });
      else if (r.status !== 'failed') {
        results[id] = { ...r, status: 'cancelled', error: PUB.cancelled };
        cancelled.push(id);
      }
    }
    tx.update(ref, { results, status: 'cancelled', pending: 0, runAfter: 0, leaseUntil: 0, claimToken: '', cancelledAt: now, updatedAt: now });
    return { postId, status: 'cancelled', cancelled, alreadySent };
  });
}

module.exports = { STATUSES, MAX_AHEAD_MS, PAST_GRACE_MS, MISS_AFTER_MS, MAX_TITLE, postsCol, postRef, targetDueAt, parseScheduledAt, createPostCore, cancelPostCore };
