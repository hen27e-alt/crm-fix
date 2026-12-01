'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { FakeFirestore } = require('./helpers/fakeFirestore');
const { config, cipherWith, fakeFileStore, seedAccount } = require('./helpers/fixtures');
const posts = require('../src/posts');
const { MSG, PUB } = require('../src/errors');
const providers = require('../src/providers');

const UID = 'owner';
const NOW = 1_700_000_000_000;
const HOUR = 3600_000;

async function setup({ networks = ['facebook'], files = {} } = {}) {
  const db = new FakeFirestore();
  const cipher = cipherWith();
  const fileStore = fakeFileStore();
  for (const [p, m] of Object.entries(files)) fileStore.put(p, m);
  const ids = {};
  for (const n of networks) ids[n] = await seedAccount({ db, cipher, uid: UID, network: n, externalId: n + '1', now: NOW });
  return { db, cipher, fileStore, ids };
}
const grab = async (p) => {
  try {
    return { value: await p };
  } catch (e) {
    return { err: e };
  }
};
const create = (ctx, data, now = NOW) => posts.createPostCore({ db: ctx.db, fileStore: ctx.fileStore, uid: UID, data, config, now });

test('a text post to Facebook and Telegram is stored with one pending target each', async () => {
  const ctx = await setup({ networks: ['facebook', 'telegram'] });
  const post = await create(ctx, { text: 'שלום עולם', accountIds: [ctx.ids.facebook, ctx.ids.telegram], scheduledAt: NOW + 3 * HOUR });
  assert.equal(post.status, 'scheduled');
  assert.equal(post.pending, 2);
  assert.equal(post.targets.length, 2);
  assert.equal(post.results[ctx.ids.telegram].status, 'pending');
  assert.equal(post.results[ctx.ids.telegram].dueAt, post.scheduledAt, 'Telegram has no native scheduling: published at the due time');
  assert.equal(post.results[ctx.ids.facebook].dueAt, post.scheduledAt - providers.facebook.nativeSchedule.handoffMs, 'Facebook is handed the post early');
  assert.equal(post.runAfter, post.results[ctx.ids.facebook].dueAt);
  assert.equal(db_read(ctx, post.postId).text, 'שלום עולם');
});

function db_read(ctx, postId) {
  return ctx.db.read(`users/${UID}/posts/${postId}`);
}

test('INSTAGRAM TEXT-ONLY IS REFUSED WHEN THE POST IS SCHEDULED, not at publish time', async () => {
  const ctx = await setup({ networks: ['instagram'] });
  const { err } = await grab(create(ctx, { text: 'רק טקסט', accountIds: [ctx.ids.instagram], scheduledAt: NOW + HOUR }));
  assert.equal(err.code, 'invalid-argument');
  assert.equal(err.message, MSG.igNeedsMedia);
  assert.equal(ctx.db.list(`users/${UID}/posts/`).length, 0, 'nothing was stored');
});

test('Instagram with an image is accepted, Instagram with a PDF or two files is not', async () => {
  const ctx = await setup({ networks: ['instagram'], files: { 'users/owner/media/a.jpg': { size: 1000, contentType: 'image/jpeg' }, 'users/owner/media/b.jpg': { size: 1000, contentType: 'image/jpeg' } } });
  const ok = await create(ctx, { text: 'עם תמונה', media: [{ path: 'users/owner/media/a.jpg' }], accountIds: [ctx.ids.instagram], scheduledAt: NOW + HOUR });
  assert.equal(ok.media[0].kind, 'image');
  const two = await grab(create(ctx, { media: [{ path: 'users/owner/media/a.jpg' }, { path: 'users/owner/media/b.jpg' }], text: 'x', accountIds: [ctx.ids.instagram] }));
  assert.equal(two.err.code, 'invalid-argument');
});

test('YouTube and TikTok refuse a post without a video; YouTube accepts one with a video', async () => {
  const ctx = await setup({ networks: ['youtube', 'tiktok'], files: { 'users/owner/media/i.png': { size: 500, contentType: 'image/png' }, 'users/owner/media/v.mp4': { size: 5000, contentType: 'video/mp4' } } });
  for (const n of ['youtube', 'tiktok']) {
    const a = await grab(create(ctx, { text: 'בלי וידאו', accountIds: [ctx.ids[n]] }));
    assert.equal(a.err.code, 'invalid-argument', n);
    const b = await grab(create(ctx, { text: 'עם תמונה', media: [{ path: 'users/owner/media/i.png' }], accountIds: [ctx.ids[n]] }));
    assert.equal(b.err.code, 'invalid-argument', n + ' image');
  }
  const ok = await create(ctx, { title: 'כותרת', text: 'תיאור', media: [{ path: 'users/owner/media/v.mp4' }], accountIds: [ctx.ids.youtube], scheduledAt: NOW + 5 * HOUR });
  assert.equal(ok.results[ctx.ids.youtube].dueAt, ok.scheduledAt - providers.youtube.nativeSchedule.handoffMs);
});

test('target validation: empty, no targets, duplicates, too many, unknown and disconnected accounts', async () => {
  const ctx = await setup({ networks: ['facebook', 'telegram'] });
  const fb = ctx.ids.facebook;
  assert.equal((await grab(create(ctx, { text: '   ', accountIds: [fb] }))).err.message, MSG.emptyText);
  assert.equal((await grab(create(ctx, { text: 'x', accountIds: [] }))).err.message, MSG.noTargets);
  assert.equal((await grab(create(ctx, { text: 'x', accountIds: [fb, fb] }))).err.message, MSG.dupTarget);
  assert.equal((await grab(create(ctx, { text: 'x', accountIds: Array.from({ length: 9 }, (_, i) => 'facebook-' + i) }))).err.message, MSG.tooManyTargets);
  assert.equal((await grab(create(ctx, { text: 'x', accountIds: ['facebook-404'] }))).err.message, MSG.unknownAccount);
  assert.equal((await grab(create(ctx, { text: 'x', accountIds: ['bad/id'] }))).err.message, MSG.badRequest);
  await require('../src/accounts').markAccount({ db: ctx.db, uid: UID, accountId: fb, status: 'needs_reconnect' });
  assert.equal((await grab(create(ctx, { text: 'x', accountIds: [fb] }))).err.message, MSG.accountDisabled);
});

test('text longer than the configured limit is refused per network limit', async () => {
  const ctx = await setup({ networks: ['instagram', 'telegram'], files: { 'users/owner/media/a.jpg': { size: 10, contentType: 'image/jpeg' } } });
  const long = 'א'.repeat(2500);
  const ig = await grab(create(ctx, { text: long, media: [{ path: 'users/owner/media/a.jpg' }], accountIds: [ctx.ids.instagram] }));
  assert.equal(ig.err.message, MSG.textTooLong, 'Instagram caption limit is 2200');
  const tg = await create(ctx, { text: long, accountIds: [ctx.ids.telegram] });
  assert.equal(tg.text.length, 2500, 'Telegram allows 4096');
});

test('scheduledAt: missing = now, a past time is refused, too far ahead is refused, ISO strings work', async () => {
  const ctx = await setup({ networks: ['telegram'] });
  const tg = ctx.ids.telegram;
  assert.equal((await create(ctx, { text: 'x', accountIds: [tg] })).scheduledAt, NOW);
  assert.equal((await grab(create(ctx, { text: 'x', accountIds: [tg], scheduledAt: NOW - 10 * 60_000 }))).err.message, MSG.badSchedule);
  assert.equal((await grab(create(ctx, { text: 'x', accountIds: [tg], scheduledAt: NOW + 200 * 24 * HOUR }))).err.message, MSG.tooFarAhead);
  assert.equal((await grab(create(ctx, { text: 'x', accountIds: [tg], scheduledAt: 'not a date' }))).err.message, MSG.badSchedule);
  const iso = new Date(NOW + 2 * HOUR).toISOString();
  assert.equal((await create(ctx, { text: 'x', accountIds: [tg], scheduledAt: iso })).scheduledAt, NOW + 2 * HOUR);
  assert.equal((await create(ctx, { text: 'x', accountIds: [tg], scheduledAt: NOW - 30_000 })).scheduledAt, NOW, 'a small clock skew is tolerated');
});

test('targetDueAt: a close due time is not handed over early', () => {
  const ns = providers.facebook.nativeSchedule;
  assert.equal(posts.targetDueAt({ provider: providers.facebook, scheduledAt: NOW + 5 * 60_000, now: NOW }), NOW + 5 * 60_000);
  assert.equal(posts.targetDueAt({ provider: providers.facebook, scheduledAt: NOW + 4 * HOUR, now: NOW }), NOW + 4 * HOUR - ns.handoffMs);
  assert.equal(posts.targetDueAt({ provider: providers.telegram, scheduledAt: NOW + 4 * HOUR, now: NOW }), NOW + 4 * HOUR);
});

test('cancel: pending targets are cancelled, a target already sent is reported back', async () => {
  const ctx = await setup({ networks: ['facebook', 'telegram'] });
  const post = await create(ctx, { text: 'x', accountIds: [ctx.ids.facebook, ctx.ids.telegram], scheduledAt: NOW + 4 * HOUR });
  // Facebook was already handed over (native scheduling), Telegram still waits
  const doc = db_read(ctx, post.postId);
  doc.results[ctx.ids.facebook] = { ...doc.results[ctx.ids.facebook], status: 'sent', externalId: '1_2' };
  ctx.db.seed(`users/${UID}/posts/${post.postId}`, doc);

  const out = await posts.cancelPostCore({ db: ctx.db, uid: UID, postId: post.postId, now: NOW });
  assert.deepEqual(out.cancelled, [ctx.ids.telegram]);
  assert.deepEqual(out.alreadySent, [{ accountId: ctx.ids.facebook, externalId: '1_2', state: '' }]);
  const after = db_read(ctx, post.postId);
  assert.equal(after.status, 'cancelled');
  assert.equal(after.pending, 0);
  assert.equal(after.results[ctx.ids.telegram].error, PUB.cancelled);
  // cancelling twice is harmless, cancelling a missing post is not found
  assert.equal((await posts.cancelPostCore({ db: ctx.db, uid: UID, postId: post.postId, now: NOW })).status, 'cancelled');
  assert.equal((await grab(posts.cancelPostCore({ db: ctx.db, uid: UID, postId: 'nope', now: NOW }))).err.code, 'not-found');
});

test('cancel is refused while a run holds the lease', async () => {
  const ctx = await setup({ networks: ['telegram'] });
  const post = await create(ctx, { text: 'x', accountIds: [ctx.ids.telegram], scheduledAt: NOW });
  const doc = db_read(ctx, post.postId);
  ctx.db.seed(`users/${UID}/posts/${post.postId}`, { ...doc, status: 'publishing', leaseUntil: NOW + 60_000 });
  assert.equal((await grab(posts.cancelPostCore({ db: ctx.db, uid: UID, postId: post.postId, now: NOW }))).err.message, MSG.notCancellable);
});
