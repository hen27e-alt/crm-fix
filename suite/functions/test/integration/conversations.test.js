'use strict';
/**
 * INTEGRATION test for the bot's Firestore writes — against the real Firestore emulator, not the fake.
 *
 * Run it (the emulator needs Java, and this never touches a real project: `demo-suite`):
 *   cd suite/functions
 *   npx --yes firebase-tools@14 emulators:exec --only firestore --project demo-suite \
 *     --config ../firebase.json "node --test test/integration/*.test.js"
 *
 * It is NOT part of `npm test`, because `npm test` must pass with no emulator and no Java.
 * `emulators:exec` sets FIRESTORE_EMULATOR_HOST, and the admin SDK then writes to the emulator and
 * bypasses the rules — which is the point: these are the writes the FUNCTIONS make.
 *
 * What only a real Firestore can prove, and the fake cannot:
 *  - the time fields really are Timestamps, so `metrics.js`'s day-range query matches them;
 *  - the dedupe transaction holds against genuinely concurrent deliveries;
 *  - `conversations/{id}/messages` and the `deliveries` marker are real subcollections.
 *
 * Still no network to any vendor: every channel send goes through the fake HTTP layer.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const HOST = process.env.FIRESTORE_EMULATOR_HOST || '';
const NOW = 1_700_000_000_000;
const SEND = /api\.telegram\.org\/bot.*\/send/;

if (!HOST) {
  test('skipped: no Firestore emulator (FIRESTORE_EMULATOR_HOST is not set)', { skip: true }, () => {});
} else {
  const { initializeApp, getApps } = require('firebase-admin/app');
  const { getFirestore, Timestamp } = require('firebase-admin/firestore');
  const bot = require('../../src/bot');
  const { fakeHttp, SECRETS } = require('../helpers/fakes');

  if (!getApps().length) initializeApp({ projectId: 'demo-suite' });
  const db = getFirestore();
  const silent = { info() {}, warn() {}, error() {} };

  async function wipe() {
    for (const col of ['conversations', 'leads', 'sites']) await db.recursiveDelete(db.collection(col));
  }
  async function seedSite(siteId = 'default') {
    await db
      .collection('sites')
      .doc(siteId)
      .set({
        name: 'אתר לדוגמה',
        bot: {
          botNotice: 'שלום, אני בוט אוטומטי ולא אדם.',
          greeting: 'במה אפשר לעזור?',
          fallback: 'לא הבנתי.',
          humanLabel: 'לדבר עם נציג',
          faq: [{ id: 'price', keywords: ['מחיר', 'כמה עולה'], answer: 'הטיפול עולה 250 ש״ח.' }],
        },
      });
  }
  function engineFor() {
    let n = 0;
    const net = fakeHttp([
      { method: 'POST', url: SEND, reply: () => ({ json: { ok: true, result: { message_id: ++n } } }) },
      { method: 'POST', url: /answerCallbackQuery/, reply: { json: { ok: true, result: {} } } },
    ]);
    return { net, engine: bot.createEngine({ db, http: net.http, secrets: SECRETS, now: () => NOW, log: silent, ownerUid: 'owner-1' }) };
  }
  const tgEvent = (over = {}) => ({ channel: 'telegram', deliveryId: 'tg:1', externalId: '55', kind: 'message', text: 'מה המחיר?', at: NOW, name: 'דנה', ...over });

  test('the conversation, its messages and the delivery marker are written as the contract describes', async () => {
    await wipe();
    await seedSite();
    const { engine, net } = engineFor();
    const r = await engine.handleEvent(tgEvent());
    assert.equal(r.ok, true);

    const snap = await db.collection('conversations').doc(r.convId).get();
    assert.equal(snap.exists, true);
    const conv = snap.data();
    assert.deepEqual({ channel: conv.channel, externalId: conv.externalId, siteId: conv.siteId, unread: conv.unread, takeover: conv.humanTakeover }, { channel: 'telegram', externalId: '55', siteId: 'default', unread: 1, takeover: false });
    for (const f of ['createdAt', 'lastAt', 'lastInboundAt', 'updatedAt']) assert.ok(conv[f] instanceof Timestamp, `conversations.${f} is a Timestamp in real Firestore`);

    const messages = await db.collection('conversations').doc(r.convId).collection('messages').orderBy('at').get();
    assert.equal(messages.size, 2);
    assert.deepEqual(messages.docs.map((d) => d.data().dir).sort(), ['in', 'out']);
    assert.ok(messages.docs[0].data().at instanceof Timestamp);
    assert.match(
      messages.docs.map((d) => d.data().text).join(' '),
      /250/
    );
    const deliveries = await db.collection('conversations').doc(r.convId).collection('deliveries').get();
    assert.equal(deliveries.size, 1, 'one delivery marker, which is what makes a redelivery safe');
    assert.ok(net.calls.length > 0);
  });

  test("metrics.js's own day query finds the conversation (this is why the times are Timestamps)", async () => {
    await wipe();
    await seedSite();
    const { engine } = engineFor();
    await engine.handleEvent(tgEvent({ deliveryId: 'tg:metrics' }));
    const day = new Date(NOW).toISOString().slice(0, 10);
    const dayStart = new Date(Date.parse(day + 'T00:00:00Z'));
    const dayEnd = new Date(Date.parse(day + 'T00:00:00Z') + 86400000);
    const found = await db.collection('conversations').where('siteId', '==', 'default').where('lastAt', '>=', dayStart).where('lastAt', '<', dayEnd).get();
    assert.equal(found.size, 1);
  });

  test('a redelivery of the same update writes nothing new and sends nothing', async () => {
    await wipe();
    await seedSite();
    const { engine, net } = engineFor();
    await engine.handleEvent(tgEvent({ deliveryId: 'tg:dup' }));
    const before = net.calls.length;
    const again = await engine.handleEvent(tgEvent({ deliveryId: 'tg:dup' }));
    assert.equal(again.duplicate, true);
    assert.equal(net.calls.length, before, 'no second send');
    const messages = await db.collection('conversations').doc(again.convId).collection('messages').get();
    assert.equal(messages.size, 2, 'still one inbound and one reply');
  });

  test('two concurrent copies of one delivery: the real transaction lets exactly one through', async () => {
    await wipe();
    await seedSite();
    const a = engineFor();
    const b = engineFor();
    const [r1, r2] = await Promise.all([a.engine.handleEvent(tgEvent({ deliveryId: 'tg:race' })), b.engine.handleEvent(tgEvent({ deliveryId: 'tg:race' }))]);
    assert.equal([r1, r2].filter((r) => r.duplicate).length, 1, 'one of the two was rejected as a duplicate');
    const conv = await db.collection('conversations').doc(r1.convId).get();
    assert.equal(conv.data().inboundCount, 1);
    assert.equal(a.net.calls.length + b.net.calls.length, 1, 'the visitor got one reply');
  });

  test('a lead written by the bot links back to the conversation, and only one is ever created', async () => {
    await wipe();
    await seedSite();
    const { engine } = engineFor();
    const r = await engine.handleEvent(tgEvent({ deliveryId: 'tg:lead', text: 'קוראים לי דנה, 0521234567' }));
    assert.equal(r.leadCreated, true);
    const leads = await db.collection('leads').get();
    assert.equal(leads.size, 1);
    assert.deepEqual({ source: leads.docs[0].data().source, conv: leads.docs[0].data().conversationId, status: leads.docs[0].data().status }, { source: 'telegram', conv: r.convId, status: 'new' });
    const conv = await db.collection('conversations').doc(r.convId).get();
    assert.equal(conv.data().leadId, leads.docs[0].id);

    await engine.handleEvent(tgEvent({ deliveryId: 'tg:lead2', text: 'וגם המייל dana@example.com' }));
    assert.equal((await db.collection('leads').get()).size, 1, 'no duplicate lead for the same conversation');
  });

  test('takeOver and sendMessage change the real documents, and the bot then stays silent', async () => {
    await wipe();
    await seedSite();
    const { engine, net } = engineFor();
    const r = await engine.handleEvent(tgEvent({ deliveryId: 'tg:over' }));
    await engine.takeOverCore({ auth: { uid: 'owner-1' }, convId: r.convId });
    await engine.sendMessageCore({ auth: { uid: 'owner-1' }, convId: r.convId, text: 'שלום, מדברת דנה' });
    const sentByOwner = net.calls.length;

    const next = await engine.handleEvent(tgEvent({ deliveryId: 'tg:over2', text: 'מה המחיר?' }));
    assert.equal(next.silent, 'human_takeover');
    assert.equal(net.calls.length, sentByOwner, 'the bot did not answer over the human');
    const conv = await db.collection('conversations').doc(r.convId).get();
    assert.equal(conv.data().humanTakeover, true);
    const human = await db.collection('conversations').doc(r.convId).collection('messages').where('by', '==', 'human').get();
    assert.equal(human.size, 1);
  });
}
