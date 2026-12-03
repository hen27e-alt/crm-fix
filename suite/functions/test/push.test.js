'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { FakeFirestore } = require('./helpers/fakeFirestore');
const { config, recordingLog, fakeMessaging } = require('./helpers/fixtures');
const push = require('../src/push');
const { MSG } = require('../src/errors');

const NOW = Date.parse('2026-12-01T10:00:00Z');
const cfg = config();
const TOK = (n) => ('tok' + n).padEnd(80, 'A');
const reg = (db, data, over = {}) => push.registerPushCore({ db, uid: 'owner1', data, nowMs: NOW, config: cfg, hashSalt: 'pepper', ...over });
const tokensOf = (db) => db.list('push/owner1/tokens/');

test('registerPush stores the token on the server and returns only its id', async () => {
  const db = new FakeFirestore();
  const out = await reg(db, { token: TOK(1), platform: 'ios-pwa', label: 'אייפון' });
  assert.equal(out.registered, true);
  assert.equal(out.platform, 'ios-pwa');
  assert.deepEqual(out.topics, { newLead: true, newMessage: true });
  assert.equal(tokensOf(db).length, 1);
  const doc = db.read(tokensOf(db)[0]);
  assert.equal(doc.token, TOK(1));
  assert.equal(doc.label, 'אייפון');
  assert.equal(doc.failures, 0);
});

test('registering the same token twice updates one document (idempotent)', async () => {
  const db = new FakeFirestore();
  const a = await reg(db, { token: TOK(1) });
  const b = await reg(db, { token: TOK(1), newMessage: false }, { nowMs: NOW + 5000 });
  assert.equal(a.tokenId, b.tokenId);
  assert.equal(tokensOf(db).length, 1);
  const doc = db.read(tokensOf(db)[0]);
  assert.equal(doc.createdAt.getTime(), NOW, 'createdAt is kept');
  assert.equal(doc.lastSeenAt.getTime(), NOW + 5000);
  assert.equal(doc.topics.newMessage, false);
});

test('a malformed token is refused in Hebrew', async () => {
  const db = new FakeFirestore();
  for (const bad of ['', 'short', 'x'.repeat(5000), 'has spaces '.padEnd(100, 'a'), null, 42]) {
    await assert.rejects(() => reg(db, { token: bad }), (e) => e.message === MSG.badToken);
  }
  assert.equal(tokensOf(db).length, 0);
});

test('the device cap evicts the least recently seen device, never the new one', async () => {
  const db = new FakeFirestore();
  const small = config({ push: { maxTokensPerUser: 2 } });
  const first = await reg(db, { token: TOK(1) }, { config: small, nowMs: NOW });
  await reg(db, { token: TOK(2) }, { config: small, nowMs: NOW + 1000 });
  await reg(db, { token: TOK(3) }, { config: small, nowMs: NOW + 2000 });
  const ids = tokensOf(db).map((p) => p.split('/').pop());
  assert.equal(ids.length, 2);
  assert.ok(!ids.includes(first.tokenId), 'the oldest device was evicted');
});

test('unregisterPush works by token and by tokenId, and is quiet about an unknown one', async () => {
  const db = new FakeFirestore();
  const a = await reg(db, { token: TOK(1) });
  await reg(db, { token: TOK(2) });
  await push.unregisterPushCore({ db, uid: 'owner1', data: { token: TOK(1) }, hashSalt: 'pepper' });
  assert.equal(tokensOf(db).length, 1);
  await push.unregisterPushCore({ db, uid: 'owner1', data: { tokenId: 'deadbeef' }, hashSalt: 'pepper' });
  assert.equal(tokensOf(db).length, 1);
  assert.ok(!tokensOf(db)[0].endsWith(a.tokenId));
  await assert.rejects(() => push.unregisterPushCore({ db, uid: 'owner1', data: {}, hashSalt: 'pepper' }), (e) => e.message === MSG.badToken);
});

test('the notification text is Hebrew and carries no personal detail', () => {
  const lead = push.buildNotification('newLead', { source: 'whatsapp' });
  assert.equal(lead.title, 'פנייה חדשה');
  assert.match(lead.body, /מוואטסאפ/);
  const msg = push.buildNotification('newMessage', { count: 3 });
  assert.match(msg.body, /3 הודעות/);
  assert.equal(push.buildNotification('newMessage').topic, 'newMessage');
  // nothing in the copy can hold a name or a phone: the payload has no slot for one
  assert.ok(!JSON.stringify(push.buildNotification('newLead', { source: 'form' })).match(/[0-9]{9}/));
});

test('notify sends to every live device and reports what happened', async () => {
  const db = new FakeFirestore();
  await reg(db, { token: TOK(1) });
  await reg(db, { token: TOK(2) });
  const messaging = fakeMessaging([[true, true]]);
  const out = await push.notify({ db, messaging, uid: 'owner1', kind: 'newLead', payload: { siteId: 'site1', source: 'form', leadId: 'L1' }, nowMs: NOW, config: cfg });
  assert.deepEqual(out, { sent: 2, failed: 0, removed: 0, skipped: 0 });
  assert.equal(messaging.calls.length, 1);
  assert.equal(messaging.calls[0].tokens.length, 2);
  assert.equal(messaging.calls[0].data.kind, 'newLead');
  assert.equal(messaging.calls[0].notification.title, 'פנייה חדשה');
});

test('a token FCM calls dead is deleted at once', async () => {
  const db = new FakeFirestore();
  await reg(db, { token: TOK(1) });
  await reg(db, { token: TOK(2) });
  const messaging = fakeMessaging([[true, 'messaging/registration-token-not-registered']]);
  const out = await push.notify({ db, messaging, uid: 'owner1', kind: 'newLead', nowMs: NOW, config: cfg });
  assert.equal(out.sent, 1);
  assert.equal(out.failed, 1);
  assert.equal(out.removed, 1);
  assert.equal(tokensOf(db).length, 1);
});

test('a temporary failure counts, and the fifth one removes the token', async () => {
  const db = new FakeFirestore();
  await reg(db, { token: TOK(1) });
  const messaging = fakeMessaging([['messaging/internal-error'], ['messaging/internal-error'], ['messaging/internal-error'], ['messaging/internal-error'], ['messaging/internal-error']]);
  for (let i = 0; i < 4; i++) await push.notify({ db, messaging, uid: 'owner1', kind: 'newLead', nowMs: NOW, config: cfg });
  assert.equal(tokensOf(db).length, 1);
  assert.equal(db.read(tokensOf(db)[0]).failures, 4);
  const out = await push.notify({ db, messaging, uid: 'owner1', kind: 'newLead', nowMs: NOW, config: cfg });
  assert.equal(out.removed, 1);
  assert.equal(tokensOf(db).length, 0);
});

test('a successful send is sent even when an earlier attempt had failed (the counter is not a block)', async () => {
  const db = new FakeFirestore();
  await reg(db, { token: TOK(1) });
  const messaging = fakeMessaging([['messaging/internal-error'], [true]]);
  await push.notify({ db, messaging, uid: 'owner1', kind: 'newLead', nowMs: NOW, config: cfg });
  const out = await push.notify({ db, messaging, uid: 'owner1', kind: 'newLead', nowMs: NOW, config: cfg });
  assert.equal(out.sent, 1);
});

test('a token nobody has used for too long is dropped instead of being sent to', async () => {
  const db = new FakeFirestore();
  await reg(db, { token: TOK(1) }, { nowMs: NOW - 300 * 86400e3 });
  await reg(db, { token: TOK(2) }, { nowMs: NOW - 10 * 86400e3 });
  const messaging = fakeMessaging([[true]]);
  const out = await push.notify({ db, messaging, uid: 'owner1', kind: 'newLead', nowMs: NOW, config: cfg });
  assert.equal(out.removed, 1);
  assert.equal(out.sent, 1);
  assert.equal(messaging.calls[0].tokens.length, 1);
});

test('a device that turned one topic off is skipped for that topic only', async () => {
  const db = new FakeFirestore();
  await reg(db, { token: TOK(1), newMessage: false });
  const messaging = fakeMessaging([[true], [true]]);
  const a = await push.notify({ db, messaging, uid: 'owner1', kind: 'newMessage', nowMs: NOW, config: cfg });
  assert.deepEqual(a, { sent: 0, failed: 0, removed: 0, skipped: 1 });
  const b = await push.notify({ db, messaging, uid: 'owner1', kind: 'newLead', nowMs: NOW, config: cfg });
  assert.equal(b.sent, 1);
});

test('notify with no devices at all does nothing and logs no PII', async () => {
  const db = new FakeFirestore();
  const log = recordingLog();
  const messaging = fakeMessaging([]);
  const out = await push.notify({ db, messaging, uid: 'owner1', kind: 'newLead', nowMs: NOW, config: cfg, log });
  assert.deepEqual(out, { sent: 0, failed: 0, removed: 0, skipped: 0 });
  assert.equal(messaging.calls.length, 0);
  const dump = JSON.stringify(log.entries);
  assert.ok(!dump.includes('tok'), 'a token must never be logged');
});
