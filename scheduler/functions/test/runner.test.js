'use strict';
/** The scheduler: due selection, claim-then-send under concurrency, retries, partial failure, idempotency. */
process.env.META_APP_ID = 'APPID';
process.env.META_APP_SECRET = 'APPSECRET';

const test = require('node:test');
const assert = require('node:assert/strict');
const { FakeFirestore } = require('./helpers/fakeFirestore');
const { config, cipherWith, fakeFileStore, fakeHttp, sleep, seedAccount } = require('./helpers/fixtures');
const runner = require('../src/runner');
const posts = require('../src/posts');
const { PUB } = require('../src/errors');

const UID = 'owner';
const NOW = 1_700_000_000_000;
const HOUR = 3600_000;
const MIN = 60_000;

const TG_OK = { method: 'POST', url: /api\.telegram\.org/, reply: { json: { ok: true, result: { message_id: 7 } } } };
const FB_OK = { method: 'POST', url: /graph\.facebook\.com/, reply: { json: { id: '1_2' } } };

async function world({ networks = ['telegram'], routes = [TG_OK] } = {}) {
  const db = new FakeFirestore();
  const cipher = cipherWith();
  const fileStore = fakeFileStore();
  const ids = {};
  for (const n of networks) ids[n] = await seedAccount({ db, cipher, uid: UID, network: n, externalId: n + '9', accessToken: '123456:ABCDEFGHIJKLMNOPQRSTU', now: NOW });
  const net = fakeHttp(routes);
  const ctx = { db, cipher, fileStore, http: net.http, sleep, config, calls: net.calls };
  const create = (data, now = NOW) => posts.createPostCore({ db, fileStore, uid: UID, data, config, now });
  const read = (postId) => db.read(`users/${UID}/posts/${postId}`);
  return { ...ctx, ids, create, read, net };
}
const run = (w, now = NOW) => runner.runOnce({ db: w.db, cipher: w.cipher, fileStore: w.fileStore, http: w.http, sleep, config, now });

test('selectDue: only scheduled posts whose runAfter has passed, earliest first, capped', async () => {
  const w = await world();
  w.db.seed(`users/${UID}/posts/late`, { uid: UID, status: 'scheduled', runAfter: NOW - 10 * MIN });
  w.db.seed(`users/${UID}/posts/soon`, { uid: UID, status: 'scheduled', runAfter: NOW - MIN });
  w.db.seed(`users/${UID}/posts/future`, { uid: UID, status: 'scheduled', runAfter: NOW + HOUR });
  w.db.seed(`users/${UID}/posts/done`, { uid: UID, status: 'done', runAfter: NOW - HOUR });
  w.db.seed(`users/other/posts/x`, { uid: 'other', status: 'scheduled', runAfter: NOW - HOUR });
  const due = await runner.selectDue({ db: w.db, now: NOW, limit: 10 });
  assert.deepEqual(due.map((d) => d.postId), ['x', 'late', 'soon']);
  assert.equal((await runner.selectDue({ db: w.db, now: NOW, limit: 2 })).length, 2);
});

test('claim-then-send: two runs race for the same post and exactly one claims it', async () => {
  const w = await world();
  const p = await w.create({ text: 'שלום', accountIds: [w.ids.telegram], scheduledAt: NOW });
  const ref = w.db.doc(`users/${UID}/posts/${p.postId}`);
  const [a, b] = await Promise.all([runner.claimPost({ db: w.db, ref, now: NOW, config }), runner.claimPost({ db: w.db, ref, now: NOW, config })]);
  assert.equal([a.claimed, b.claimed].filter(Boolean).length, 1, 'only one run may claim');
  const loser = a.claimed ? b : a;
  assert.ok(['leased', 'not_scheduled'].includes(loser.reason), loser.reason);
  const doc = w.read(p.postId);
  assert.equal(doc.status, 'publishing');
  assert.equal(doc.leaseUntil, NOW + config.leaseSeconds * 1000);
  assert.equal(doc.runs, 1);
});

test('TWO CONCURRENT SCHEDULER RUNS DO NOT DOUBLE-POST', async () => {
  const w = await world({ networks: ['telegram', 'facebook'], routes: [TG_OK, FB_OK] });
  const p = await w.create({ text: 'פוסט', accountIds: [w.ids.telegram, w.ids.facebook], scheduledAt: NOW });
  await Promise.all([run(w), run(w)]);
  assert.equal(w.net.used(/api\.telegram\.org/).length, 1, 'Telegram was called exactly once');
  assert.equal(w.net.used(/graph\.facebook\.com/).length, 1, 'Facebook was called exactly once');
  const doc = w.read(p.postId);
  assert.equal(doc.status, 'done');
  assert.equal(doc.pending, 0);
  assert.equal(doc.results[w.ids.telegram].status, 'sent');
  assert.equal(doc.results[w.ids.telegram].externalId, '7');
  assert.equal(doc.claimToken, '');
  assert.equal(doc.leaseUntil, 0);
});

test('a second sequential run after a successful one sends nothing and changes nothing', async () => {
  const w = await world();
  const p = await w.create({ text: 'x', accountIds: [w.ids.telegram], scheduledAt: NOW });
  assert.deepEqual(await run(w), { claimed: 1, skipped: 0, sent: 1, failed: 0, retried: 0, missed: 0 });
  const after = JSON.stringify(w.read(p.postId));
  assert.deepEqual(await run(w, NOW + MIN), { claimed: 0, skipped: 0, sent: 0, failed: 0, retried: 0, missed: 0 });
  assert.equal(JSON.stringify(w.read(p.postId)), after);
  assert.equal(w.net.used(/telegram/).length, 1);
});

test('the reservation alone stops a re-send even if the post document says pending', async () => {
  const w = await world();
  const p = await w.create({ text: 'x', accountIds: [w.ids.telegram], scheduledAt: NOW });
  await run(w);
  // simulate a corrupted/rolled-back post document that still asks for the target
  const doc = w.read(p.postId);
  doc.status = 'scheduled';
  doc.pending = 1;
  doc.results[w.ids.telegram] = { status: 'pending', attempts: 0, dueAt: NOW, nextAttemptAt: NOW };
  w.db.seed(`users/${UID}/posts/${p.postId}`, doc);
  await run(w, NOW + MIN);
  assert.equal(w.net.used(/telegram/).length, 1, 'the publishes/{post__account} reservation blocked the re-send');
  assert.equal(w.read(p.postId).results[w.ids.telegram].status, 'sent');
  assert.match(w.read(p.postId).results[w.ids.telegram].note, /הרצה קודמת/);
});

test('a stale in-flight reservation is allowed to retry and is counted', async () => {
  const w = await world();
  const p = await w.create({ text: 'x', accountIds: [w.ids.telegram], scheduledAt: NOW });
  const key = `${p.postId}__${w.ids.telegram}`;
  w.db.seed(`users/${UID}/publishes/${key}`, { key, state: 'sending', startedAt: NOW - 2 * runner.RESERVATION_LEASE_MS, attempt: 1, retriedAfterStale: 0 });
  await run(w);
  assert.equal(w.net.used(/telegram/).length, 1);
  assert.equal(w.db.read(`users/${UID}/publishes/${key}`).retriedAfterStale, 1, 'the duplicate risk is recorded');

  // a FRESH in-flight reservation, by contrast, makes the runner back off
  const w2 = await world();
  const p2 = await w2.create({ text: 'x', accountIds: [w2.ids.telegram], scheduledAt: NOW });
  const key2 = `${p2.postId}__${w2.ids.telegram}`;
  w2.db.seed(`users/${UID}/publishes/${key2}`, { key: key2, state: 'sending', startedAt: NOW, attempt: 1 });
  const stats = await run(w2);
  assert.equal(w2.net.used(/telegram/).length, 0);
  assert.equal(stats.retried, 1);
  assert.equal(w2.read(p2.postId).status, 'scheduled');
});

test('a transient failure is retried with backoff and the post goes back to scheduled', async () => {
  const w = await world({ routes: [{ method: 'POST', url: /telegram/, reply: { status: 500, json: {} } }] });
  const p = await w.create({ text: 'x', accountIds: [w.ids.telegram], scheduledAt: NOW });
  const stats = await run(w);
  assert.equal(stats.retried, 1);
  const doc = w.read(p.postId);
  assert.equal(doc.status, 'scheduled');
  assert.equal(doc.pending, 1);
  const r = doc.results[w.ids.telegram];
  assert.equal(r.status, 'retry');
  assert.equal(r.attempts, 1);
  assert.equal(r.nextAttemptAt, NOW + runner.BACKOFF_MS[0]);
  assert.equal(doc.runAfter, NOW + runner.BACKOFF_MS[0]);
  assert.equal(doc.errors[w.ids.telegram], PUB.transient);

  // the next run before the backoff elapses does nothing
  assert.equal((await run(w, NOW + 30_000)).claimed, 0);
  // and the one after it retries with a longer delay
  await run(w, NOW + runner.BACKOFF_MS[0]);
  assert.equal(w.read(p.postId).results[w.ids.telegram].nextAttemptAt, NOW + runner.BACKOFF_MS[0] + runner.BACKOFF_MS[1]);
  assert.equal(w.net.used(/telegram/).length, 2);
});

test('backoff grows and stops at the last step', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 9].map(runner.backoffFor), [60_000, 300_000, 900_000, 3_600_000, 10_800_000, 10_800_000]);
});

test('retries are capped: the last attempt fails terminally with a Hebrew reason', async () => {
  const w = await world({ routes: [{ method: 'POST', url: /telegram/, reply: { status: 503, json: {} } }] });
  const p = await w.create({ text: 'x', accountIds: [w.ids.telegram], scheduledAt: NOW });
  let at = NOW;
  for (let i = 0; i < config.maxAttemptsPerTarget; i++) {
    await run(w, at);
    at += runner.BACKOFF_MS[Math.min(i, runner.BACKOFF_MS.length - 1)];
  }
  const doc = w.read(p.postId);
  assert.equal(w.net.used(/telegram/).length, config.maxAttemptsPerTarget);
  assert.equal(doc.results[w.ids.telegram].attempts, config.maxAttemptsPerTarget);
  assert.equal(doc.results[w.ids.telegram].status, 'failed');
  assert.equal(doc.errors[w.ids.telegram], PUB.retriesExhausted);
  assert.equal(doc.status, 'failed');
  assert.equal(doc.pending, 0);
});

test('a terminal failure is not retried at all', async () => {
  const w = await world({ routes: [{ method: 'POST', url: /telegram/, reply: { status: 403, json: { ok: false, error_code: 403 } } }] });
  const p = await w.create({ text: 'x', accountIds: [w.ids.telegram], scheduledAt: NOW });
  await run(w);
  assert.equal(w.read(p.postId).results[w.ids.telegram].attempts, 1);
  assert.equal(w.read(p.postId).errors[w.ids.telegram], PUB.authExpired);
  assert.equal(w.read(p.postId).status, 'failed');
  await run(w, NOW + HOUR);
  assert.equal(w.net.used(/telegram/).length, 1);
});

test('partial failure: one target succeeds, the other fails terminally -> status partial', async () => {
  const w = await world({
    networks: ['telegram', 'facebook'],
    routes: [TG_OK, { method: 'POST', url: /graph\.facebook\.com/, reply: { status: 400, json: { error: { code: 100 } } } }],
  });
  const p = await w.create({ text: 'x', accountIds: [w.ids.telegram, w.ids.facebook], scheduledAt: NOW });
  const stats = await run(w);
  assert.deepEqual({ sent: stats.sent, failed: stats.failed }, { sent: 1, failed: 1 });
  const doc = w.read(p.postId);
  assert.equal(doc.status, 'partial');
  assert.equal(doc.results[w.ids.telegram].status, 'sent');
  assert.equal(doc.results[w.ids.facebook].status, 'failed');
  assert.deepEqual(Object.keys(doc.errors), [w.ids.facebook], 'only the failed target carries a reason');
});

test('a target that is not due yet is left alone inside a claimed post', async () => {
  const w = await world({ networks: ['facebook', 'telegram'], routes: [FB_OK, TG_OK] });
  const p = await w.create({ text: 'x', accountIds: [w.ids.facebook, w.ids.telegram], scheduledAt: NOW + 2 * HOUR });
  const fbDue = p.results[w.ids.facebook].dueAt;
  const stats = await run(w, fbDue);
  assert.deepEqual({ claimed: stats.claimed, sent: stats.sent }, { claimed: 1, sent: 1 });
  assert.equal(w.net.used(/telegram/).length, 0, 'Telegram is not due yet');
  const doc = w.read(p.postId);
  assert.equal(doc.status, 'scheduled');
  assert.equal(doc.pending, 1);
  assert.equal(doc.results[w.ids.facebook].state, 'scheduled', 'Facebook scheduled it natively');
  assert.equal(doc.runAfter, p.scheduledAt);
  // ... and at the due time Telegram goes out
  await run(w, p.scheduledAt);
  assert.equal(w.net.used(/telegram/).length, 1);
  assert.equal(w.read(p.postId).status, 'done');
});

test('a post more than 6 hours late is marked missed and never published', async () => {
  const w = await world();
  const p = await w.create({ text: 'x', accountIds: [w.ids.telegram], scheduledAt: NOW });
  const stats = await run(w, NOW + posts.MISS_AFTER_MS + MIN);
  assert.equal(stats.missed, 1);
  assert.equal(w.net.used(/telegram/).length, 0);
  const doc = w.read(p.postId);
  assert.equal(doc.status, 'failed');
  assert.equal(doc.errors[w.ids.telegram], PUB.tooLate);
});

test('a cancelled post is never claimed', async () => {
  const w = await world();
  const p = await w.create({ text: 'x', accountIds: [w.ids.telegram], scheduledAt: NOW });
  await posts.cancelPostCore({ db: w.db, uid: UID, postId: p.postId, now: NOW });
  assert.equal((await run(w, NOW + MIN)).claimed, 0);
  assert.equal(w.net.used(/telegram/).length, 0);
});

test('finalizePost refuses to write when the lease was taken over by a newer run', async () => {
  const w = await world();
  const p = await w.create({ text: 'x', accountIds: [w.ids.telegram], scheduledAt: NOW });
  const ref = w.db.doc(`users/${UID}/posts/${p.postId}`);
  const c = await runner.claimPost({ db: w.db, ref, now: NOW, config });
  const out = await runner.finalizePost({ db: w.db, ref, token: 'someone-elses-token', results: { [w.ids.telegram]: { status: 'sent' } }, now: NOW });
  assert.deepEqual(out, { written: false, reason: 'lost_lease' });
  assert.equal(w.read(p.postId).status, 'publishing');
  assert.ok(c.claimed);
});

test('every attempt is written to the owner-readable log', async () => {
  const w = await world({ networks: ['telegram', 'facebook'], routes: [TG_OK, { method: 'POST', url: /graph\.facebook/, reply: { status: 500, json: {} } }] });
  const p = await w.create({ text: 'x', accountIds: [w.ids.telegram, w.ids.facebook], scheduledAt: NOW });
  await run(w);
  const logs = w.db.list(`users/${UID}/logs/`).map((path) => w.db.read(path));
  assert.equal(logs.length, 2);
  const byNetwork = Object.fromEntries(logs.map((l) => [l.network, l]));
  assert.equal(byNetwork.telegram.result, 'sent');
  assert.equal(byNetwork.telegram.postId, p.postId);
  assert.equal(byNetwork.facebook.result, 'retry');
  assert.ok(byNetwork.facebook.code.length, 'the machine code is logged for debugging');
});

test('summarize: open targets keep the post scheduled; otherwise done / partial / failed', () => {
  const t = [{ accountId: 'a' }, { accountId: 'b' }];
  assert.deepEqual(runner.summarize({ targets: t, results: { a: { status: 'sent' }, b: { status: 'retry', nextAttemptAt: 50 } }, now: 0 }), { status: 'scheduled', pending: 1, runAfter: 50 });
  assert.deepEqual(runner.summarize({ targets: t, results: { a: { status: 'sent' }, b: { status: 'processing' } }, now: 0 }), { status: 'done', pending: 0, runAfter: 0 });
  assert.deepEqual(runner.summarize({ targets: t, results: { a: { status: 'sent' }, b: { status: 'failed' } }, now: 0 }), { status: 'partial', pending: 0, runAfter: 0 });
  assert.deepEqual(runner.summarize({ targets: t, results: { a: { status: 'failed' }, b: { status: 'failed' } }, now: 0 }), { status: 'failed', pending: 0, runAfter: 0 });
  assert.deepEqual(runner.summarize({ targets: t, results: { a: { status: 'cancelled' }, b: { status: 'cancelled' } }, now: 0 }), { status: 'done', pending: 0, runAfter: 0 });
});

test('an account deleted between scheduling and publishing fails the target without a network call', async () => {
  const w = await world();
  const p = await w.create({ text: 'x', accountIds: [w.ids.telegram], scheduledAt: NOW });
  w.db._remove(`users/${UID}/accounts/${w.ids.telegram}`);
  await run(w);
  assert.equal(w.net.used(/telegram/).length, 0);
  assert.equal(w.read(p.postId).errors[w.ids.telegram], PUB.authExpired);
});

test('media is resolved to a signed URL for the publish call', async () => {
  const w = await world({ networks: ['telegram'], routes: [TG_OK] });
  w.fileStore.put('users/owner/media/a.jpg', { size: 100, contentType: 'image/jpeg' });
  const p = await w.create({ text: 'עם תמונה', media: [{ path: 'users/owner/media/a.jpg' }], accountIds: [w.ids.telegram], scheduledAt: NOW });
  await run(w);
  const sent = JSON.parse(w.net.used(/sendPhoto/)[0].body);
  assert.match(sent.photo, /^https:\/\/storage\.example\//);
  assert.equal(w.read(p.postId).status, 'done');
});
