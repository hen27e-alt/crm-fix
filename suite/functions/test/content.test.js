'use strict';
/**
 * Content studio server logic — offline, with fakes. No network, no Firebase, no Storage.
 * Covers: permissions, per-network validation, the state machine, media validation,
 * and the hand-off to the scheduler package (mocked).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { FakeFirestore } = require('./helpers/fakeFirestore');
const { fakeFileStore, fakeScheduler, seedAccounts, image, video } = require('./helpers/studio-fakes');
const C = require('../src/content');

const UID = 'owner1';
const OTHER = 'someoneElse';
const NOW = Date.parse('2026-12-01T09:00:00Z');
const IMG = `users/${UID}/media/pic1.jpg`;
const VID = `users/${UID}/media/clip1.mp4`;

const ctx = (over = {}) => ({ uid: UID, ownerUid: UID, ...over });

function env(files = { [IMG]: image(), [VID]: video() }) {
  return { db: new FakeFirestore(), fileStore: fakeFileStore(files) };
}

const base = (over = {}) => ({
  kind: 'post',
  siteId: 'bach',
  title: 'כותרת',
  body: 'טקסט לפרסום עם תוכן אמיתי',
  networks: ['facebook', 'telegram'],
  variants: {},
  media: [],
  ...over,
});

async function save(e, data, over = {}) {
  return C.saveContentCore({ db: e.db, fileStore: e.fileStore, ...ctx(over), data, now: NOW });
}

async function rejects(fn, code, msgPart) {
  await assert.rejects(fn, (err) => {
    assert.equal(err.code, code, `code: got ${err.code} / ${err.message}`);
    if (msgPart) assert.ok(String(err.message).includes(msgPart), `message: ${err.message}`);
    return true;
  });
}

// ------------------------------------------------------------------ permissions
test('saveContent: an unauthenticated call is refused', async () => {
  const e = env();
  await rejects(() => save(e, base(), { uid: '' }), 'unauthenticated');
});

test('saveContent: a signed-in user who is not the owner is refused', async () => {
  const e = env();
  await rejects(() => save(e, base(), { uid: OTHER }), 'permission-denied', 'הבעלים');
});

test('saveContent: refuses media that lives under another user path', async () => {
  const e = env({ [`users/${OTHER}/media/pic1.jpg`]: image() });
  await rejects(() => save(e, base({ media: [{ path: `users/${OTHER}/media/pic1.jpg` }] })), 'permission-denied');
});

test('saveContent: an item owned by someone else cannot be edited', async () => {
  const e = env();
  e.db.seed('content/x1', { ownerUid: OTHER, status: 'draft', siteId: 'bach' });
  await rejects(() => save(e, base({ itemId: 'x1' })), 'permission-denied');
});

test('listContent / registerMedia / listMedia are owner-only', async () => {
  const e = env();
  await rejects(() => C.listContentCore({ db: e.db, ...ctx({ uid: OTHER }) }), 'permission-denied');
  await rejects(() => C.registerMediaCore({ db: e.db, fileStore: e.fileStore, ...ctx({ uid: OTHER }), data: { path: IMG, siteId: 'bach' } }), 'permission-denied');
  await rejects(() => C.listMediaCore({ db: e.db, ...ctx({ uid: '' }) }), 'unauthenticated');
});

// ------------------------------------------------------------------ basic validation
test('saveContent: stores a draft and never trusts the client status', async () => {
  const e = env();
  const res = await save(e, base());
  assert.equal(res.status, 'draft');
  assert.equal(res.ownerUid, UID);
  assert.equal(res.scheduledPostId, '');
  assert.deepEqual(e.db.read(`content/${res.itemId}`).networks, ['facebook', 'telegram']);
});

test('saveContent: rejects a bad kind, a bad siteId, an empty item and a bad network list', async () => {
  const e = env();
  await rejects(() => save(e, base({ kind: 'campaign' })), 'invalid-argument', 'סוג התוכן');
  await rejects(() => save(e, base({ siteId: 'bad id!' })), 'invalid-argument', 'מזהה האתר');
  await rejects(() => save(e, base({ body: '', title: '', media: [] })), 'invalid-argument', 'אין תוכן');
  await rejects(() => save(e, base({ networks: [] })), 'invalid-argument', 'לפחות רשת אחת');
  await rejects(() => save(e, base({ networks: ['linkedin'] })), 'invalid-argument', 'אינה נתמכת');
  await rejects(() => save(e, base({ networks: ['facebook', 'facebook'] })), 'invalid-argument', 'יותר מפעם אחת');
});

test('saveContent: a variant for a network that is not selected is refused', async () => {
  const e = env();
  await rejects(() => save(e, base({ variants: { instagram: { text: 'כאן' } } })), 'invalid-argument', 'שלא נבחרה');
});

test('saveContent: too long body / title are refused', async () => {
  const e = env();
  await rejects(() => save(e, base({ body: 'א'.repeat(5001) })), 'invalid-argument', 'הטקסט ארוך');
  await rejects(() => save(e, base({ title: 'א'.repeat(301) })), 'invalid-argument', 'הכותרת ארוכה');
});

test('saveContent: control characters are stripped and text is trimmed', async () => {
  const e = env();
  const res = await save(e, base({ body: '  שלום\u0007 עולם  ' }));
  assert.equal(res.body, 'שלום עולם');
});

// ------------------------------------------------------------------ media
test('media: metadata is rebuilt from Storage, not from what the client claims', async () => {
  const e = env();
  const res = await save(e, base({ networks: ['instagram'], media: [{ path: IMG, contentType: 'video/mp4', size: 7, kind: 'video' }] }));
  assert.deepEqual(res.media[0], { path: IMG, contentType: 'image/jpeg', kind: 'image', size: 200000, width: 1080, height: 1080, aspect: '1:1' });
});

test('media: unsupported type, missing file, oversize, bad dimensions and two files are all refused', async () => {
  const e = env({
    [IMG]: image(),
    [`users/${UID}/media/doc.pdf`]: { contentType: 'application/pdf', size: 1000 },
    [`users/${UID}/media/huge.jpg`]: image({ size: 9 * 1024 * 1024 }),
    [`users/${UID}/media/bigvid.mp4`]: video({ size: 300 * 1024 * 1024 }),
    [`users/${UID}/media/tiny.jpg`]: image({ metadata: { width: 10, height: 10 } }),
  });
  const m = (p) => base({ networks: ['instagram'], media: [{ path: `users/${UID}/media/${p}` }] });
  await rejects(() => save(e, m('doc.pdf')), 'invalid-argument', 'סוג הקובץ');
  await rejects(() => save(e, m('nope.jpg')), 'not-found', 'לא נמצא');
  await rejects(() => save(e, m('huge.jpg')), 'invalid-argument', 'גדול מהמותר');
  await rejects(() => save(e, m('bigvid.mp4')), 'invalid-argument', 'גדול מהמותר');
  await rejects(() => save(e, m('tiny.jpg')), 'invalid-argument', 'מידות');
  await rejects(() => save(e, base({ networks: ['instagram'], media: [{ path: IMG }, { path: VID }] })), 'invalid-argument', 'קובץ מדיה אחד');
  await rejects(() => save(e, base({ networks: ['instagram'], media: [{ path: 'uploads/pic.jpg' }] })), 'invalid-argument', 'נתיב הקובץ');
});

test('registerMedia + listMedia: the library keeps only Storage-confirmed metadata', async () => {
  const e = env();
  const reg = await C.registerMediaCore({ db: e.db, fileStore: e.fileStore, ...ctx(), data: { path: IMG, siteId: 'bach', name: 'באנר' }, now: NOW });
  assert.equal(reg.kind, 'image');
  assert.equal(reg.aspect, '1:1');
  assert.equal(reg.name, 'באנר');
  const list = await C.listMediaCore({ db: e.db, ...ctx(), data: { siteId: 'bach' } });
  assert.equal(list.items.length, 1);
  const other = await C.listMediaCore({ db: e.db, ...ctx(), data: { siteId: 'kadur' } });
  assert.equal(other.items.length, 0);
});

// ------------------------------------------------------------------ per-network rules
test('Instagram without media is blocked, and with an image it is fine', async () => {
  const e = env();
  const r1 = C.checkTargets({ body: 'טקסט', media: [], networks: ['instagram'] });
  assert.equal(r1.instagram.ok, false);
  assert.match(r1.instagram.problems[0], /אינסטגרם מחייב תמונה או סרטון/);
  const r2 = C.checkTargets({ body: 'טקסט', media: [{ kind: 'image', width: 1080, height: 1350 }], networks: ['instagram'] });
  assert.equal(r2.instagram.ok, true);
  await rejects(() => save(e, base({ networks: ['instagram'], status: 'approved' })), 'failed-precondition', 'אינסטגרם מחייב');
});

test('TikTok and YouTube need a video; an image is not enough', () => {
  const r = C.checkTargets({ body: 'טקסט', title: 'כותרת', media: [{ kind: 'image', width: 1080, height: 1080 }], networks: ['tiktok', 'youtube'] });
  assert.match(r.tiktok.problems.join(' '), /טיקטוק מחייב קובץ וידאו/);
  assert.match(r.youtube.problems.join(' '), /יוטיוב מחייב קובץ וידאו/);
});

test('Telegram: 4096 characters without media but only 1024 with a photo', () => {
  const long = 'א'.repeat(2000);
  const noMedia = C.checkTargets({ body: long, media: [], networks: ['telegram'] });
  assert.equal(noMedia.telegram.ok, true);
  assert.equal(noMedia.telegram.limit, 4096);
  const withMedia = C.checkTargets({ body: long, media: [{ kind: 'image', width: 1080, height: 1080 }], networks: ['telegram'] });
  assert.equal(withMedia.telegram.limit, 1024);
  assert.match(withMedia.telegram.problems.join(' '), /2000 תווים, המותר 1024/);
});

test('Instagram caption limit is 2200 and hashtags are capped at 30', () => {
  const tags = Array.from({ length: 31 }, (_, i) => `#תג${i}`).join(' ');
  const r = C.checkTargets({ body: tags, media: [{ kind: 'image', width: 1080, height: 1080 }], networks: ['instagram'] });
  assert.match(r.instagram.problems.join(' '), /31 האשטגים, המותר 30/);
  const long = C.checkTargets({ body: 'א'.repeat(2300), media: [{ kind: 'image', width: 1080, height: 1080 }], networks: ['instagram'] });
  assert.match(long.instagram.problems.join(' '), /2300 תווים, המותר 2200/);
});

test('YouTube: a title is mandatory and capped at 100 characters', () => {
  const med = [{ kind: 'video', width: 1920, height: 1080 }];
  const noTitle = C.checkTargets({ body: 'תיאור', title: '', media: med, networks: ['youtube'] });
  assert.match(noTitle.youtube.problems.join(' '), /יוטיוב מחייב כותרת/);
  const longTitle = C.checkTargets({ body: 'תיאור', title: 'א'.repeat(101), media: med, networks: ['youtube'] });
  assert.match(longTitle.youtube.problems.join(' '), /הכותרת 101 תווים, המותר 100/);
});

test('aspect ratio: 16:9 is refused by Instagram and TikTok, accepted by Facebook and YouTube', () => {
  const med = [{ kind: 'image', width: 1920, height: 1080 }];
  const r = C.checkTargets({ body: 'טקסט', media: med, networks: ['instagram', 'facebook'] });
  assert.match(r.instagram.problems.join(' '), /יחס 16:9 אינו נתמך/);
  assert.equal(r.facebook.ok, true);
  const odd = C.checkTargets({ body: 'טקסט', media: [{ kind: 'image', width: 1000, height: 300 }], networks: ['facebook'] });
  assert.match(odd.facebook.problems.join(' '), /יחס הצדדים/);
  assert.equal(C.aspectOf(1080, 1920), '9:16');
  assert.equal(C.aspectOf(1080, 1350), '4:5');
  assert.equal(C.aspectOf(1000, 300), null);
});

test('private-only networks produce a notice, not a blocker', () => {
  const r = C.checkTargets({ body: 'טקסט', title: 'כותרת', media: [{ kind: 'video', width: 1080, height: 1920 }], networks: ['tiktok', 'youtube', 'telegram'] });
  assert.equal(r.tiktok.ok, true);
  assert.match(r.tiktok.notices.join(' '), /פרטי בלבד/);
  assert.match(r.youtube.notices.join(' '), /פרטי בלבד/);
  assert.deepEqual(r.telegram.notices, []);
});

test('variants: each network gets its own text, falling back to the shared body', () => {
  const item = { body: 'משותף', title: 'כותרת', variants: { telegram: { text: 'גרסה לטלגרם' } }, media: [], networks: ['facebook', 'telegram'] };
  assert.equal(C.textFor(item, 'telegram').text, 'גרסה לטלגרם');
  assert.equal(C.textFor(item, 'facebook').text, 'משותף');
  const r = C.checkTargets(item);
  assert.equal(r.telegram.text, 'גרסה לטלגרם');
  assert.equal(r.facebook.text, 'משותף');
});

// ------------------------------------------------------------------ creatives (no paid campaigns)
test('ad creative: headline, primary text, a CTA from the closed list and a supported size', async () => {
  const e = env();
  const ad = (over) => base({ kind: 'ad', networks: ['facebook'], creative: { headline: 'כותרת', primaryText: 'טקסט', cta: 'למידע נוסף', size: '1:1', ...over } });
  const ok = await save(e, ad());
  assert.equal(ok.creative.cta, 'למידע נוסף');
  assert.equal(ok.creative.size, '1:1');
  await rejects(() => save(e, ad({ headline: '' })), 'invalid-argument', 'כותרת');
  await rejects(() => save(e, ad({ primaryText: '' })), 'invalid-argument', 'טקסט ראשי');
  await rejects(() => save(e, ad({ cta: 'קנו עכשיו!!' })), 'invalid-argument', 'קריאה לפעולה');
  await rejects(() => save(e, ad({ size: '3:2' })), 'invalid-argument', 'מידת הקריאייטיב');
});

// ------------------------------------------------------------------ the state machine
test('state machine: draft -> approved is allowed; scheduled and published are not client moves', async () => {
  const e = env();
  const d = await save(e, base());
  const a = await save(e, base({ itemId: d.itemId, status: 'approved' }));
  assert.equal(a.status, 'approved');
  assert.equal(a.approvedAt, NOW);
  await rejects(() => save(e, base({ itemId: d.itemId, status: 'scheduled' })), 'failed-precondition', 'פריט מאושר');
  await rejects(() => save(e, base({ itemId: d.itemId, status: 'published' })), 'failed-precondition');
  await rejects(() => save(e, base({ itemId: d.itemId, status: 'nonsense' })), 'invalid-argument', 'סטטוס');
});

test('state machine: approved can go back to draft for editing', async () => {
  const e = env();
  const d = await save(e, base());
  await save(e, base({ itemId: d.itemId, status: 'approved' }));
  const back = await save(e, base({ itemId: d.itemId, status: 'draft' }));
  assert.equal(back.status, 'draft');
  assert.equal(back.approvedAt, null);
});

test('state machine: a scheduled or published item cannot be edited', async () => {
  const e = env();
  e.db.seed('content/s1', { ownerUid: UID, status: 'scheduled', siteId: 'bach', networks: ['telegram'], media: [], body: 'x' });
  e.db.seed('content/p1', { ownerUid: UID, status: 'published', siteId: 'bach', networks: ['telegram'], media: [], body: 'x' });
  await rejects(() => save(e, base({ itemId: 's1' })), 'failed-precondition', 'אינו ניתן לעריכה');
  await rejects(() => save(e, base({ itemId: 'p1' })), 'failed-precondition', 'אינו ניתן לעריכה');
  await rejects(() => save(e, base({ itemId: 'missing' })), 'not-found');
});

test('assertTransition: published is terminal and only the server may set it', () => {
  assert.throws(() => C.assertTransition('published', 'draft', 'client'), /לא ניתן לעבור/);
  assert.throws(() => C.assertTransition('scheduled', 'published', 'client'));
  C.assertTransition('scheduled', 'published', 'server');
});

// ------------------------------------------------------------------ scheduling hand-off
async function approved(e, over = {}) {
  const d = await save(e, base(over));
  await save(e, base({ ...over, itemId: d.itemId, status: 'approved' }));
  return d.itemId;
}

test('scheduleContent: only an approved item may be scheduled', async () => {
  const e = env();
  const sched = fakeScheduler();
  seedAccounts(e.db, UID, [{ network: 'telegram' }, { network: 'facebook' }]);
  const d = await save(e, base());
  await rejects(
    () => C.scheduleContentCore({ db: e.db, fileStore: e.fileStore, ...ctx(), scheduler: sched, data: { itemId: d.itemId, accountIds: ['telegram-1', 'facebook-1'], scheduledAt: NOW + 3600000 }, now: NOW }),
    'failed-precondition',
    'פריט מאושר'
  );
  assert.equal(sched.calls.length, 0);
});

test('scheduleContent: one scheduler post per network, each with its own variant text', async () => {
  const e = env();
  const sched = fakeScheduler();
  seedAccounts(e.db, UID, [{ network: 'telegram' }, { network: 'facebook' }, { network: 'facebook', accountId: 'facebook-2' }]);
  const itemId = await approved(e, { variants: { telegram: { text: 'גרסה לטלגרם' } } });
  const res = await C.scheduleContentCore({
    db: e.db,
    fileStore: e.fileStore,
    ...ctx(),
    scheduler: sched,
    data: { itemId, accountIds: ['facebook-1', 'facebook-2', 'telegram-1'], scheduledAt: NOW + 7200000 },
    now: NOW,
  });
  assert.equal(sched.calls.length, 2);
  const fb = sched.calls.find((c) => c.data.accountIds.includes('facebook-1'));
  const tg = sched.calls.find((c) => c.data.accountIds.includes('telegram-1'));
  assert.deepEqual(fb.data.accountIds, ['facebook-1', 'facebook-2']);
  assert.equal(fb.data.text, 'טקסט לפרסום עם תוכן אמיתי');
  assert.equal(tg.data.text, 'גרסה לטלגרם');
  assert.equal(fb.data.scheduledAt, NOW + 7200000);
  assert.equal(res.status, 'scheduled');
  assert.equal(res.scheduledPostId, 'post1');
  assert.equal(res.scheduledPosts.length, 2);
  assert.equal(e.db.read(`content/${itemId}`).status, 'scheduled');
});

test('scheduleContent: media is handed over as a path only, and re-checked against Storage', async () => {
  const e = env();
  const sched = fakeScheduler();
  seedAccounts(e.db, UID, [{ network: 'instagram' }]);
  const itemId = await approved(e, { networks: ['instagram'], media: [{ path: IMG }] });
  await C.scheduleContentCore({ db: e.db, fileStore: e.fileStore, ...ctx(), scheduler: sched, data: { itemId, accountIds: ['instagram-1'], scheduledAt: NOW + 600000 }, now: NOW });
  assert.deepEqual(sched.calls[0].data.media, [{ path: IMG }]);
});

test('scheduleContent: a file deleted after approval stops the hand-off', async () => {
  const e = env();
  const sched = fakeScheduler();
  seedAccounts(e.db, UID, [{ network: 'instagram' }]);
  const itemId = await approved(e, { networks: ['instagram'], media: [{ path: IMG }] });
  e.fileStore.remove(IMG);
  await rejects(() => C.scheduleContentCore({ db: e.db, fileStore: e.fileStore, ...ctx(), scheduler: sched, data: { itemId, accountIds: ['instagram-1'] }, now: NOW }), 'not-found', 'לא נמצא');
  assert.equal(sched.calls.length, 0);
  assert.equal(e.db.read(`content/${itemId}`).status, 'approved');
});

test('scheduleContent: accounts must exist, be active, and belong to a selected network', async () => {
  const e = env();
  const sched = fakeScheduler();
  seedAccounts(e.db, UID, [{ network: 'telegram' }, { network: 'facebook' }, { network: 'instagram', status: 'revoked' }]);
  const itemId = await approved(e);
  const call = (accountIds) => C.scheduleContentCore({ db: e.db, fileStore: e.fileStore, ...ctx(), scheduler: sched, data: { itemId, accountIds }, now: NOW });
  await rejects(() => call([]), 'invalid-argument', 'לפחות חשבון אחד');
  await rejects(() => call(['telegram-1', 'telegram-1']), 'invalid-argument', 'יותר מפעם אחת');
  await rejects(() => call(['ghost-9']), 'not-found', 'אינו מחובר');
  await rejects(() => call(['instagram-1']), 'failed-precondition', 'מנותק');
  await rejects(() => call(['telegram-1']), 'failed-precondition', 'אין חשבון מחובר');
  assert.equal(sched.calls.length, 0);
});

test('scheduleContent: an account of a network that is not selected is refused', async () => {
  const e = env();
  const sched = fakeScheduler();
  seedAccounts(e.db, UID, [{ network: 'telegram' }, { network: 'facebook' }, { network: 'instagram' }]);
  const itemId = await approved(e);
  await rejects(
    () => C.scheduleContentCore({ db: e.db, fileStore: e.fileStore, ...ctx(), scheduler: sched, data: { itemId, accountIds: ['telegram-1', 'facebook-1', 'instagram-1'] }, now: NOW }),
    'failed-precondition',
    'שאינה מסומנת'
  );
});

test('scheduleContent: a past date and a far-future date are refused', async () => {
  const e = env();
  const sched = fakeScheduler();
  seedAccounts(e.db, UID, [{ network: 'telegram' }, { network: 'facebook' }]);
  const itemId = await approved(e);
  const at = (scheduledAt) => C.scheduleContentCore({ db: e.db, fileStore: e.fileStore, ...ctx(), scheduler: sched, data: { itemId, accountIds: ['telegram-1', 'facebook-1'], scheduledAt }, now: NOW });
  await rejects(() => at(NOW - 3600000), 'invalid-argument', 'מועד הפרסום אינו תקין');
  await rejects(() => at(NOW + 400 * 24 * 3600000), 'invalid-argument', 'רחוק מדי');
  await rejects(() => at('not a date'), 'invalid-argument', 'מועד');
});

test('scheduleContent: when the scheduler refuses everything, the item stays approved', async () => {
  const e = env();
  const sched = fakeScheduler({ failAll: true });
  seedAccounts(e.db, UID, [{ network: 'telegram' }, { network: 'facebook' }]);
  const itemId = await approved(e);
  await rejects(
    () => C.scheduleContentCore({ db: e.db, fileStore: e.fileStore, ...ctx(), scheduler: sched, data: { itemId, accountIds: ['telegram-1', 'facebook-1'] }, now: NOW }),
    'unavailable'
  );
  const doc = e.db.read(`content/${itemId}`);
  assert.equal(doc.status, 'approved');
  assert.equal(doc.scheduledPostId, '');
});

test('scheduleContent: a partial failure is recorded and reported, not hidden', async () => {
  const e = env();
  const sched = fakeScheduler({ failOn: 'telegram' });
  seedAccounts(e.db, UID, [{ network: 'facebook' }, { network: 'telegram' }]);
  const itemId = await approved(e);
  await rejects(
    () => C.scheduleContentCore({ db: e.db, fileStore: e.fileStore, ...ctx(), scheduler: sched, data: { itemId, accountIds: ['facebook-1', 'telegram-1'] }, now: NOW }),
    'unavailable',
    'חלק מהרשתות'
  );
  const doc = e.db.read(`content/${itemId}`);
  assert.equal(doc.status, 'scheduled');
  assert.equal(doc.scheduledPosts.length, 1);
  assert.equal(doc.scheduleErrors[0].network, 'telegram');
});

test('scheduleContent: scheduling twice is refused', async () => {
  const e = env();
  const sched = fakeScheduler();
  seedAccounts(e.db, UID, [{ network: 'telegram' }, { network: 'facebook' }]);
  const itemId = await approved(e);
  const data = { itemId, accountIds: ['telegram-1', 'facebook-1'], scheduledAt: NOW + 600000 };
  await C.scheduleContentCore({ db: e.db, fileStore: e.fileStore, ...ctx(), scheduler: sched, data, now: NOW });
  await rejects(() => C.scheduleContentCore({ db: e.db, fileStore: e.fileStore, ...ctx(), scheduler: sched, data, now: NOW }), 'failed-precondition', 'כבר מתוזמן');
  assert.equal(sched.calls.length, 2);
});

test('scheduleContent: an item that no longer passes its network rules is not handed over', async () => {
  const e = env();
  const sched = fakeScheduler();
  seedAccounts(e.db, UID, [{ network: 'instagram' }]);
  const itemId = await approved(e, { networks: ['instagram'], media: [{ path: IMG }] });
  // the owner of the item document is the server; simulate media disappearing from the doc itself
  const doc = e.db.read(`content/${itemId}`);
  e.db.seed(`content/${itemId}`, { ...doc, media: [] });
  await rejects(() => C.scheduleContentCore({ db: e.db, fileStore: e.fileStore, ...ctx(), scheduler: sched, data: { itemId, accountIds: ['instagram-1'] }, now: NOW }), 'failed-precondition', 'אינסטגרם מחייב');
});

test('scheduleContent is owner-only', async () => {
  const e = env();
  const sched = fakeScheduler();
  await rejects(() => C.scheduleContentCore({ db: e.db, fileStore: e.fileStore, ...ctx({ uid: OTHER }), scheduler: sched, data: { itemId: 'x' } }), 'permission-denied');
});

// ------------------------------------------------------------------ published sync
test('markPublished: only once every scheduler post is finished', async () => {
  const e = env();
  const sched = fakeScheduler();
  seedAccounts(e.db, UID, [{ network: 'telegram' }, { network: 'facebook' }]);
  const itemId = await approved(e);
  await C.scheduleContentCore({ db: e.db, fileStore: e.fileStore, ...ctx(), scheduler: sched, data: { itemId, accountIds: ['telegram-1', 'facebook-1'] }, now: NOW });
  const half = await C.markPublishedCore({ db: e.db, uid: UID, itemId, postStates: [{ postId: 'post1', status: 'done' }], now: NOW + 1000 });
  assert.equal(half.status, 'scheduled');
  assert.equal(half.pending, 1);
  const full = await C.markPublishedCore({ db: e.db, uid: UID, itemId, postStates: [{ postId: 'post1', status: 'done' }, { postId: 'post2', status: 'partial' }], now: NOW + 2000 });
  assert.equal(full.status, 'published');
  assert.equal(e.db.read(`content/${itemId}`).publishedAt, NOW + 2000);
});

test('markPublished: refuses an item that is not scheduled, or another owner', async () => {
  const e = env();
  e.db.seed('content/d1', { ownerUid: UID, status: 'draft' });
  e.db.seed('content/o1', { ownerUid: OTHER, status: 'scheduled', scheduledPosts: [] });
  await rejects(() => C.markPublishedCore({ db: e.db, uid: UID, itemId: 'd1' }), 'failed-precondition');
  await rejects(() => C.markPublishedCore({ db: e.db, uid: UID, itemId: 'o1' }), 'permission-denied');
});

// ------------------------------------------------------------------ listing
test('listContent: only the owner rows, filtered by status and date range', async () => {
  const e = env();
  const a = await save(e, base());
  await save(e, base({ itemId: a.itemId, status: 'approved' }));
  await save(e, base({ body: 'שני' }));
  e.db.seed('content/foreign', { ownerUid: OTHER, status: 'draft', siteId: 'bach' });
  e.db.seed('content/far', { ownerUid: UID, status: 'scheduled', siteId: 'bach', scheduledAt: NOW + 40 * 24 * 3600000 });

  const all = await C.listContentCore({ db: e.db, ...ctx(), data: {} });
  assert.equal(all.items.length, 3);
  assert.ok(!all.items.some((i) => i.ownerUid === OTHER));
  const drafts = await C.listContentCore({ db: e.db, ...ctx(), data: { status: 'draft' } });
  assert.equal(drafts.items.length, 1);
  const window = await C.listContentCore({ db: e.db, ...ctx(), data: { from: NOW, to: NOW + 7 * 24 * 3600000 } });
  assert.ok(!window.items.some((i) => i.itemId === 'far'));
  await rejects(() => C.listContentCore({ db: e.db, ...ctx(), data: { status: 'nope' } }), 'invalid-argument');
});

// ------------------------------------------------------------------ misc
test('toClientError hides anything unexpected behind a Hebrew message', () => {
  const safe = C.toClientError(new C.ContentError('invalid-argument', 'שגיאה גלויה'));
  assert.equal(safe.message, 'שגיאה גלויה');
  const hidden = C.toClientError(new Error('TypeError: db.collection is not a function'));
  assert.equal(hidden.code, 'internal');
  assert.equal(hidden.message, C.MSG.internal);
});

test('countHashtags counts Hebrew tags and ignores a lone #', () => {
  assert.equal(C.countHashtags('#בריאות ו#עוד טקסט # לבד'), 1);
  assert.equal(C.countHashtags('#one #שתיים #three'), 3);
});

// ------------------------------------------------------------------ site-scoped media + wiring
test('media: the storage.rules path sites/{siteId}/media/{file} is accepted, another site is not', async () => {
  const mine = 'sites/bach/media/banner.png';
  const theirs = 'sites/kadur/media/banner.png';
  const e = env({ [mine]: image(), [theirs]: image() });
  const res = await save(e, base({ networks: ['instagram'], media: [{ path: mine }] }));
  assert.equal(res.media[0].path, mine);
  assert.equal(res.media[0].kind, 'image');
  await rejects(() => save(e, base({ networks: ['instagram'], media: [{ path: theirs }] })), 'permission-denied', 'נתיב הקובץ');
  await rejects(() => save(e, base({ networks: ['instagram'], media: [{ path: 'sites/bach/other/x.png' }] })), 'invalid-argument', 'נתיב הקובץ');
});

test('listMedia: every item carries a short-lived signed URL, because Storage is closed to clients', async () => {
  const p = 'sites/bach/media/banner.png';
  const e = env({ [p]: image() });
  await C.registerMediaCore({ db: e.db, fileStore: e.fileStore, ...ctx(), data: { path: p, siteId: 'bach' }, now: NOW });
  const list = await C.listMediaCore({ db: e.db, fileStore: e.fileStore, ...ctx(), data: {}, now: NOW });
  assert.match(list.items[0].url, /^https:\/\/signed\.example\//);
  assert.ok(list.items[0].urlExpiresAt > NOW);
  e.fileStore.remove(p);
  const after = await C.listMediaCore({ db: e.db, fileStore: e.fileStore, ...ctx(), data: {}, now: NOW });
  assert.equal(after.items[0].url, '', 'a missing file must not break the library');
});

test('build(): exports the contract names index.js wires, and nothing without a db', () => {
  assert.deepEqual(Object.keys(C.build({})), []);
  assert.deepEqual(Object.keys(C.build({ db: {}, config: {} })), ['saveContent', 'scheduleContent', 'listContent', 'listMedia', 'registerMedia']);
});

test('storageFileStore: reads real metadata and returns null for a missing object', async () => {
  const bucket = {
    file: (p) => ({
      getMetadata: async () => {
        if (p === 'gone') throw Object.assign(new Error('nope'), { code: 404 });
        return [{ size: '1234', contentType: 'image/png', metadata: { width: '1080', height: '1080' } }];
      },
      getSignedUrl: async () => ['https://signed/x'],
    }),
  };
  const fs = C.storageFileStore(bucket);
  assert.deepEqual(await fs.metadata('sites/bach/media/a.png'), { size: 1234, contentType: 'image/png', metadata: { width: '1080', height: '1080' } });
  assert.equal(await fs.metadata('gone'), null);
  assert.equal(await fs.signedUrl('sites/bach/media/a.png', NOW), 'https://signed/x');
});
