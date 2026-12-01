'use strict';
/**
 * The scheduler. Runs every 5 minutes (index.js: runDuePosts) and is also safe to run concurrently with
 * itself - which is the point of this file.
 *
 * HOW DOUBLE-POSTING IS PREVENTED (three layers, all tested):
 *  1. CLAIM-THEN-SEND. A post is moved to `publishing` with a random `claimToken` and a lease
 *     (`leaseUntil`) inside ONE Firestore transaction. A second run that reads the same post sees
 *     `publishing` with a live lease and skips it. Writing the results back requires the claimToken to
 *     still be on the document, so a run whose lease expired mid-flight cannot overwrite the newer run.
 *  2. A RESERVATION PER (post, account):  users/{uid}/publishes/{postId__accountId}
 *     - state 'sent'    -> never send again, whatever the post document says;
 *     - state 'sending' with a live lease -> another run is inside the network call right now: skip;
 *     - state 'sending' that is stale (the function was killed mid-call) -> allowed to try again, and the
 *       document records `retriedAfterStale` so this case is visible in the logs. This is the ONE case
 *       where a duplicate is possible at all: the network accepted the post and our process died before
 *       recording it. Facebook, Instagram, Telegram and TikTok offer no idempotency key to close it.
 *  3. Per-target state on the post (`results[accountId].status`), so a partial failure only retries the
 *     targets that actually failed.
 *
 * RETRIES: a PublishError with retryable=true is retried with the backoff below, up to
 * config.maxAttemptsPerTarget attempts; then the target is terminal with a Hebrew reason.
 * A PublishError with retryable=false (bad media, revoked token, policy rejection) fails at once.
 */
const { PUB, PublishError } = require('./errors');
const { randomToken, idemKey, logId } = require('./util');
const { getProvider } = require('./providers');
const { getAccessToken } = require('./accounts');
const posts = require('./posts');
const media = require('./media');
const log = require('./log');

/** Backoff between attempts for one target (ms). The last value repeats if the cap is raised. */
const BACKOFF_MS = Object.freeze([60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000, 60 * 60 * 1000, 3 * 60 * 60 * 1000]);
const OPEN = Object.freeze(['pending', 'retry']);
const SUCCESS = Object.freeze(['sent', 'processing']);
const RESERVATION_LEASE_MS = 10 * 60 * 1000;

const backoffFor = (attempts) => BACKOFF_MS[Math.min(Math.max(attempts, 1), BACKOFF_MS.length) - 1];
const publishesRef = (db, uid, key) => db.collection('users').doc(uid).collection('publishes').doc(key);
const logsCol = (db, uid) => db.collection('users').doc(uid).collection('logs');

/** Due posts, newest deadline first. Collection-group query: one owner today, any number tomorrow. */
async function selectDue({ db, now, limit }) {
  const q = await db.collectionGroup('posts').where('status', '==', 'scheduled').where('runAfter', '<=', now).orderBy('runAfter').limit(limit).get();
  return q.docs.map((d) => ({ ref: d.ref, postId: d.id, data: d.data(), uid: d.data().uid }));
}

/** Layer 1: claim the post, or report why not. */
async function claimPost({ db, ref, now, config, token = randomToken() }) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { claimed: false, reason: 'gone' };
    const p = snap.data();
    if (p.status === 'cancelled') return { claimed: false, reason: 'cancelled' };
    if (p.status !== 'scheduled') return { claimed: false, reason: 'not_scheduled' };
    if (Number(p.runAfter || 0) > now) return { claimed: false, reason: 'not_due' };
    if (Number(p.leaseUntil || 0) > now) return { claimed: false, reason: 'leased' };
    tx.update(ref, { status: 'publishing', leaseUntil: now + config.leaseSeconds * 1000, claimToken: token, runs: Number(p.runs || 0) + 1, updatedAt: now });
    return { claimed: true, token, post: { ...p, postId: ref.id } };
  });
}

/** Layer 2a: reserve one (post, account) before the network call. */
async function reserve({ db, uid, postId, accountId, attempt, now }) {
  const key = idemKey(postId, accountId);
  const ref = publishesRef(db, uid, key);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      const r = snap.data();
      if (r.state === 'sent') return { ok: false, reason: 'already_sent', externalId: r.externalId || '', state: r.state };
      if (r.state === 'sending' && Number(r.startedAt || 0) + RESERVATION_LEASE_MS > now) return { ok: false, reason: 'in_flight' };
      tx.set(ref, { ...r, state: 'sending', startedAt: now, attempt, retriedAfterStale: Number(r.retriedAfterStale || 0) + 1, updatedAt: now });
      return { ok: true, stale: true, key };
    }
    tx.set(ref, { key, postId, accountId, state: 'sending', startedAt: now, attempt, retriedAfterStale: 0, createdAt: now, updatedAt: now });
    return { ok: true, stale: false, key };
  });
}

/** Layer 2b: the reservation becomes terminal. */
async function closeReservation({ db, uid, postId, accountId, state, externalId = '', error = '', now }) {
  await publishesRef(db, uid, idemKey(postId, accountId)).set({ state, externalId, error: String(error).slice(0, 120), closedAt: now, updatedAt: now }, { merge: true });
}

/** One target: reserve -> token -> media -> provider.publish. Never throws; returns the new target state. */
async function publishTarget({ db, cipher, fileStore, http, sleep, config, uid, post, target, prev, now }) {
  const accountId = target.accountId;
  const attempt = Number(prev.attempts || 0) + 1;
  const provider = getProvider(target.network);
  if (!provider) return { ...prev, status: 'failed', attempts: attempt, error: PUB.notConfigured };

  const res = await reserve({ db, uid, postId: post.postId, accountId, attempt, now });
  if (!res.ok) {
    if (res.reason === 'already_sent') return { ...prev, status: 'sent', attempts: attempt, externalId: res.externalId, error: '', note: 'נשלח בהרצה קודמת', sentAt: prev.sentAt || now };
    return { ...prev, status: 'retry', attempts: prev.attempts || 0, nextAttemptAt: now + backoffFor(1), error: '' }; // in flight elsewhere
  }

  try {
    const accSnap = await db.collection('users').doc(uid).collection('accounts').doc(accountId).get();
    if (!accSnap.exists) throw new PublishError('account_gone', PUB.authExpired, false);
    const account = { accountId, ...accSnap.data() };
    const token = await getAccessToken({ db, cipher, uid, accountId, provider, http, now });
    const resolved = await media.resolve({ fileStore, media: post.media, config, now });
    const out = await provider.publish({
      post: { id: post.postId, text: post.text, title: post.title, media: post.media, scheduledAt: post.scheduledAt },
      account,
      token,
      media: resolved,
      idemKey: res.key,
      http,
      sleep,
      now,
      plannedPublishAt: post.scheduledAt,
      config,
    });
    const status = out.state === 'processing' ? 'processing' : 'sent';
    await closeReservation({ db, uid, postId: post.postId, accountId, state: 'sent', externalId: out.externalId, now });
    return { ...prev, status, attempts: attempt, error: '', externalId: String(out.externalId || ''), state: String(out.state || ''), note: String(out.note || ''), sentAt: now, nextAttemptAt: null };
  } catch (e) {
    const err = e instanceof PublishError ? e : new PublishError('unexpected', PUB.transient, true);
    const exhausted = attempt >= config.maxAttemptsPerTarget;
    if (err.retryable && !exhausted) {
      await closeReservation({ db, uid, postId: post.postId, accountId, state: 'retry', error: err.code, now });
      return { ...prev, status: 'retry', attempts: attempt, nextAttemptAt: now + backoffFor(attempt), error: err.hebrew, code: err.code, state: '' };
    }
    await closeReservation({ db, uid, postId: post.postId, accountId, state: 'failed', error: err.code, now });
    return { ...prev, status: 'failed', attempts: attempt, nextAttemptAt: null, error: err.retryable ? PUB.retriesExhausted : err.hebrew, code: err.code, state: '' };
  }
}

/** Recomputes the post's own status from its targets. */
function summarize({ targets, results, now }) {
  const states = targets.map((t) => (results[t.accountId] || {}).status || 'pending');
  const open = states.filter((s) => OPEN.includes(s)).length;
  const sent = states.filter((s) => SUCCESS.includes(s)).length;
  const failed = states.filter((s) => s === 'failed').length;
  if (open > 0) {
    const next = Math.min(...targets.filter((t) => OPEN.includes((results[t.accountId] || {}).status)).map((t) => Number(results[t.accountId].nextAttemptAt || now)));
    return { status: 'scheduled', pending: open, runAfter: next };
  }
  return { status: failed && sent ? 'partial' : failed ? 'failed' : 'done', pending: 0, runAfter: 0 };
}

/** Writes results back - only if we still hold the claim (layer 1). */
async function finalizePost({ db, ref, token, results, now }) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { written: false, reason: 'gone' };
    const p = snap.data();
    if (p.claimToken !== token) return { written: false, reason: 'lost_lease' };
    const merged = { ...(p.results || {}), ...results };
    const errors = {};
    for (const [id, r] of Object.entries(merged)) if (r && r.error) errors[id] = r.error;
    const sum = summarize({ targets: p.targets || [], results: merged, now });
    tx.update(ref, { results: merged, errors, ...sum, leaseUntil: 0, claimToken: '', updatedAt: now });
    return { written: true, ...sum };
  });
}

/** A post nobody published in time (the function was down for hours): never publish it late. */
async function missPost({ db, ref, token, post, now }) {
  const results = {};
  for (const t of post.targets || []) {
    const prev = (post.results || {})[t.accountId] || {};
    if (OPEN.includes(prev.status || 'pending')) results[t.accountId] = { ...prev, status: 'failed', error: PUB.tooLate, nextAttemptAt: null };
  }
  return finalizePost({ db, ref, token, results, now });
}

/**
 * One scheduler pass.
 * @returns {{claimed:number, skipped:number, sent:number, failed:number, retried:number, missed:number}}
 */
async function runOnce({ db, cipher, fileStore, http, sleep, config, now = Date.now() }) {
  const stats = { claimed: 0, skipped: 0, sent: 0, failed: 0, retried: 0, missed: 0 };
  const due = await selectDue({ db, now, limit: config.maxPostsPerRun });
  for (const item of due) {
    const uid = item.uid || (item.data && item.data.uid);
    if (!uid) continue;
    const c = await claimPost({ db, ref: item.ref, now, config });
    if (!c.claimed) {
      stats.skipped++;
      continue;
    }
    stats.claimed++;
    const post = { ...c.post, postId: item.postId };

    if (now - Number(post.scheduledAt || now) > posts.MISS_AFTER_MS) {
      await missPost({ db, ref: item.ref, token: c.token, post, now });
      stats.missed++;
      log.warn('post missed its window', { uid: logId(uid), postId: item.postId });
      continue;
    }

    const results = {};
    for (const t of post.targets || []) {
      const prev = (post.results || {})[t.accountId] || { status: 'pending', attempts: 0 };
      if (!OPEN.includes(prev.status)) continue;
      if (Number(prev.nextAttemptAt || prev.dueAt || 0) > now) continue; // this target is not due yet
      const next = await publishTarget({ db, cipher, fileStore, http, sleep, config, uid, post, target: t, prev, now });
      results[t.accountId] = next;
      if (SUCCESS.includes(next.status)) stats.sent++;
      else if (next.status === 'retry') stats.retried++;
      else stats.failed++;
      try {
        await logsCol(db, uid).add({
          kind: 'publish',
          postId: post.postId,
          accountId: t.accountId,
          network: t.network,
          result: next.status,
          attempt: next.attempts,
          code: next.code || '',
          error: next.error || '',
          externalId: next.externalId || '',
          at: now,
        });
      } catch (_) {
        /* a log row must never fail a publish */
      }
    }
    const fin = await finalizePost({ db, ref: item.ref, token: c.token, results, now });
    if (!fin.written) log.warn('results not written', { uid: logId(uid), postId: item.postId, reason: fin.reason });
  }
  log.info('scheduler run', stats);
  return stats;
}

module.exports = { BACKOFF_MS, RESERVATION_LEASE_MS, OPEN, SUCCESS, backoffFor, selectDue, claimPost, reserve, closeReservation, publishTarget, summarize, finalizePost, missPost, runOnce, publishesRef };
