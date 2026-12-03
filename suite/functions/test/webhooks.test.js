'use strict';
/**
 * Webhook handler tests: what each HTTP status is, that an unverified request is never processed, that
 * the 200 goes out before the work, and that the widget's callable core behaves.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const bot = require('../src/bot');
const { createWebhooks } = require('../src/webhooks');
const { FakeFirestore, fakeHttp, fakeReq, fakeRes, SECRETS, seedSite } = require('./helpers/fakes');
const { toMillis } = require('../src/channels/common');

const NOW = 1_700_000_000_000;
const SEND = /api\.telegram\.org\/bot.*\/send/;
const silent = { info() {}, warn() {}, error() {} };

function harness({ engine } = {}) {
  const db = new FakeFirestore();
  seedSite(db, 'default');
  let n = 0;
  const net = fakeHttp([
    { method: 'POST', url: SEND, reply: () => ({ json: { ok: true, result: { message_id: ++n } } }) },
    { method: 'POST', url: /answerCallbackQuery/, reply: { json: { ok: true, result: {} } } },
    { method: 'POST', url: /graph\.facebook\.com/, reply: { json: { messages: [{ id: 'wamid.X' }], message_id: 'mid.X' } } },
  ]);
  const real = bot.createEngine({ db, http: net.http, secrets: SECRETS, now: () => NOW, log: silent, ownerUid: 'owner-1' });
  const hooks = createWebhooks({ engine: engine || real, db, secrets: SECRETS, http: net.http, now: () => NOW, log: silent, siteId: 'default' });
  return { db, hooks, net, engine: real, sent: () => net.calls.filter((c) => SEND.test(c.url)).map((c) => c.json) };
}
const tgUpdate = (id, text) => ({ update_id: id, message: { message_id: id, date: NOW / 1000, chat: { id: 55 }, from: { first_name: 'דנה' }, text } });

test('telegram: a verified delivery is answered 200 and processed', async () => {
  const h = harness();
  const res = fakeRes();
  await h.hooks.telegram(fakeReq({ body: tgUpdate(1, 'מה המחיר'), headers: { 'x-telegram-bot-api-secret-token': SECRETS.TELEGRAM_WEBHOOK_SECRET } }), res);
  assert.deepEqual({ status: res.out.statusCode, body: res.out.body }, { status: 200, body: 'ok' });
  assert.equal(h.sent().length, 1);
  assert.match(h.sent()[0].text, /250/);
  assert.ok(h.db.read('conversations/telegram__55'), 'the conversation was created');
});

test('telegram: a missing or wrong secret token is 401 and NOTHING is written or sent', async () => {
  for (const headers of [{}, { 'x-telegram-bot-api-secret-token': 'wrong' }]) {
    const h = harness();
    const res = fakeRes();
    await h.hooks.telegram(fakeReq({ body: tgUpdate(2, 'מה המחיר'), headers }), res);
    assert.equal(res.out.statusCode, 401);
    assert.equal(h.sent().length, 0);
    assert.equal(h.db.list('conversations/').length, 0);
  }
});

test('the 200 is answered BEFORE the events are processed', async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const calls = [];
  const engine = {
    conversationId: bot.conversationId,
    handleEvent: async (e) => {
      calls.push(e);
      await gate;
      return { ok: true, convId: 'x' };
    },
  };
  const h = harness({ engine });
  const res = fakeRes();
  const done = h.hooks.telegram(fakeReq({ body: tgUpdate(3, 'שלום'), headers: { 'x-telegram-bot-api-secret-token': SECRETS.TELEGRAM_WEBHOOK_SECRET } }), res);
  await new Promise((r) => setImmediate(r));
  assert.equal(res.out.ended, true, 'the response is already out');
  assert.equal(res.out.statusCode, 200);
  assert.equal(calls.length, 1, 'and the processing has started');
  release();
  await done;
});

test('a repeated delivery of the same update is answered 200 and ignored', async () => {
  const h = harness();
  const req = () => fakeReq({ body: tgUpdate(4, 'מה המחיר'), headers: { 'x-telegram-bot-api-secret-token': SECRETS.TELEGRAM_WEBHOOK_SECRET } });
  const r1 = fakeRes();
  const r2 = fakeRes();
  await h.hooks.telegram(req(), r1);
  await h.hooks.telegram(req(), r2);
  assert.deepEqual([r1.out.statusCode, r2.out.statusCode], [200, 200]);
  assert.equal(h.sent().length, 1, 'only one reply ever went out');
});

test('whatsapp: a signed delivery is processed, an unsigned one is 401, and the GET handshake echoes the challenge', async () => {
  const body = {
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ value: { contacts: [{ wa_id: '972501234567', profile: { name: 'נועה' } }], messages: [{ id: 'wamid.1', from: '972501234567', timestamp: String(NOW / 1000), type: 'text', text: { body: 'מה המחיר?' } }] } }] }],
  };
  const h = harness();
  const ok = fakeRes();
  await h.hooks.whatsapp(fakeReq({ body, signWith: SECRETS.WHATSAPP_APP_SECRET }), ok);
  assert.equal(ok.out.statusCode, 200);
  const conv = h.db.read('conversations/whatsapp__972501234567');
  assert.equal(conv.channel, 'whatsapp');
  assert.equal(toMillis(conv.lastInboundAt), NOW, 'times are stored as Firestore Timestamps, like every other collection in the suite');
  assert.ok(h.net.calls.some((c) => /graph\.facebook\.com/.test(c.url)), 'the reply went out through the Cloud API');

  const bad = fakeRes();
  await harness().hooks.whatsapp(fakeReq({ body, signWith: 'wrong' }), bad);
  assert.equal(bad.out.statusCode, 401);

  const hs = fakeRes();
  await h.hooks.whatsapp({ method: 'GET', headers: {}, query: { 'hub.mode': 'subscribe', 'hub.verify_token': SECRETS.WHATSAPP_VERIFY_TOKEN, 'hub.challenge': 'abc123' } }, hs);
  assert.deepEqual({ s: hs.out.statusCode, b: hs.out.body }, { s: 200, b: 'abc123' });
});

test('messenger: the same three cases', async () => {
  const body = { object: 'page', entry: [{ id: 'PAGE', time: NOW, messaging: [{ sender: { id: '9911' }, timestamp: NOW, message: { mid: 'm.1', text: 'שעות פתיחה?' } }] }] };
  const h = harness();
  const ok = fakeRes();
  await h.hooks.messenger(fakeReq({ body, signWith: SECRETS.MESSENGER_APP_SECRET }), ok);
  assert.equal(ok.out.statusCode, 200);
  assert.ok(h.db.read('conversations/messenger__9911'));

  const bad = fakeRes();
  await harness().hooks.messenger(fakeReq({ body }), bad);
  assert.equal(bad.out.statusCode, 401);

  const hs = fakeRes();
  await h.hooks.messenger({ method: 'GET', headers: {}, query: { 'hub.mode': 'subscribe', 'hub.verify_token': SECRETS.MESSENGER_VERIFY_TOKEN, 'hub.challenge': 'zz' } }, hs);
  assert.deepEqual({ s: hs.out.statusCode, b: hs.out.body }, { s: 200, b: 'zz' });
});

test('several messages in one delivery are all handled, and the batch is capped', async () => {
  const messaging = Array.from({ length: 40 }, (_, i) => ({ sender: { id: String(1000 + i) }, timestamp: NOW, message: { mid: `m.${i}`, text: 'מה המחיר?' } }));
  const h = harness();
  const res = fakeRes();
  await h.hooks.messenger(fakeReq({ body: { object: 'page', entry: [{ id: 'P', time: NOW, messaging }] }, signWith: SECRETS.MESSENGER_APP_SECRET }), res);
  assert.equal(res.out.statusCode, 200);
  assert.equal(h.db.list('conversations/').filter((p) => p.split('/').length === 2).length, require('../src/webhooks').MAX_EVENTS_PER_DELIVERY);
});

test('an event that throws does not stop the rest of the delivery or change the 200', async () => {
  let seen = 0;
  const engine = {
    conversationId: bot.conversationId,
    handleEvent: async () => {
      seen += 1;
      if (seen === 1) throw new Error('boom');
      return { ok: true };
    },
  };
  const h = harness({ engine });
  const messaging = [0, 1].map((i) => ({ sender: { id: String(i) }, timestamp: NOW, message: { mid: `x.${i}`, text: 'שלום' } }));
  const res = fakeRes();
  await h.hooks.messenger(fakeReq({ body: { object: 'page', entry: [{ id: 'P', time: NOW, messaging }] }, signWith: SECRETS.MESSENGER_APP_SECRET }), res);
  assert.equal(res.out.statusCode, 200);
  assert.equal(seen, 2);
});

// ───────────────────────────── the on-site widget ─────────────────────────────
test('webChat: a message gets the bot reply back in the response, and a repeat is marked duplicate', async () => {
  const h = harness();
  const first = await h.hooks.webChatCore({ action: 'send', visitorId: 'visitor-abc123', text: 'מה המחיר?', clientMsgId: 'c1' });
  assert.equal(first.ok, true);
  assert.match(first.reply.text, /250/);
  assert.ok(first.reply.buttons.some((b) => b.value === 'human'));
  assert.equal(first.convId, 'web__visitor-abc123');
  const again = await h.hooks.webChatCore({ action: 'send', visitorId: 'visitor-abc123', text: 'מה המחיר?', clientMsgId: 'c1' });
  assert.equal(again.duplicate, true);
  assert.equal(again.reply, null);
});

test('webChat: an empty message is refused, and a visitorId is minted when missing', async () => {
  const h = harness();
  await assert.rejects(() => h.hooks.webChatCore({ action: 'send', text: '   ' }), /אין תוכן/);
  const r = await h.hooks.webChatCore({ action: 'send', text: 'שלום' });
  assert.match(r.visitorId, /^[A-Za-z0-9_-]{10,40}$/);
});

test('webChat: polling returns what the owner typed, and nothing from another conversation', async () => {
  const h = harness();
  const r = await h.hooks.webChatCore({ action: 'send', visitorId: 'visitor-xyz987', text: 'שלום' });
  await h.engine.sendMessageCore({ auth: { uid: 'owner-1' }, convId: r.convId, text: 'שלום, מדברת דנה' });
  const poll = await h.hooks.webChatCore({ action: 'poll', visitorId: 'visitor-xyz987', since: 0 });
  assert.ok(poll.messages.some((m) => m.by === 'human' && /מדברת דנה/.test(m.text)));
  assert.equal(poll.messages.every((m) => m.by !== 'user'), true, 'only outbound messages are returned');
  const other = await h.hooks.webChatCore({ action: 'poll', visitorId: 'visitor-nobody1', since: 0 });
  assert.deepEqual(other.messages, []);
});

test('webChat: a flood from one visitor is rate limited with a Hebrew error', async () => {
  const { createRateLimiter } = require('../src/channels/common');
  const db = new FakeFirestore();
  seedSite(db, 'default');
  const net = fakeHttp([{ method: 'POST', url: SEND, reply: { json: { ok: true, result: { message_id: 1 } } } }]);
  const engine = bot.createEngine({ db, http: net.http, secrets: SECRETS, now: () => NOW, log: silent });
  const hooks = createWebhooks({ engine, db, secrets: SECRETS, http: net.http, now: () => NOW, log: silent, publicLimiter: createRateLimiter({ max: 2, windowMs: 60000 }) });
  await hooks.webChatCore({ action: 'send', visitorId: 'visitor-flood01', text: 'א', clientMsgId: '1' });
  await hooks.webChatCore({ action: 'send', visitorId: 'visitor-flood01', text: 'ב', clientMsgId: '2' });
  await assert.rejects(() => hooks.webChatCore({ action: 'send', visitorId: 'visitor-flood01', text: 'ג', clientMsgId: '3' }), /יותר מדי הודעות/);
});
