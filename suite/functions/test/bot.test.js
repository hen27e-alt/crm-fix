'use strict';
/**
 * Bot engine tests, against the in-memory Firestore fake and a fake HTTP layer. No network, no emulator.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const bot = require('../src/bot');
const { FakeFirestore, fakeHttp, SECRETS, seedSite } = require('./helpers/fakes');

const NOW = 1_700_000_000_000;
const silent = { info() {}, warn() {}, error() {} };
const HOUR = 3600_000;
const SEND = /api\.telegram\.org\/bot.*\/send/;

/** An engine wired to a fresh fake database, with Telegram as the channel under test. */
function harness({ siteOverrides = {}, routes = null, leads = null, modelReply, now = () => NOW, limiter } = {}) {
  const db = new FakeFirestore();
  seedSite(db, 'default', siteOverrides);
  let n = 0;
  const net = fakeHttp(routes || [{ method: 'POST', url: SEND, reply: () => ({ json: { ok: true, result: { message_id: ++n } } }) }, { method: 'POST', url: /answerCallbackQuery/, reply: { json: { ok: true, result: {} } } }]);
  const notes = [];
  const engine = bot.createEngine({
    db,
    http: net.http,
    secrets: SECRETS,
    now,
    log: { info() {}, warn() {}, error() {} },
    leads,
    modelReply,
    limiter,
    notifyOwner: async (n2) => notes.push(n2),
    ownerUid: 'owner-1',
  });
  return { db, engine, net, notes, sent: () => net.calls.filter((c) => SEND.test(c.url)).map((c) => c.json) };
}
const tgEvent = (over = {}) => ({ channel: 'telegram', deliveryId: 'tg:1', externalId: '55', kind: 'message', text: 'שלום', at: NOW, name: 'דנה', ...over });
const msgs = (db, convId) => db.list(`conversations/${convId}/messages/`).map((p) => db.read(p)).sort((a, b) => a.at - b.at);

// ───────────────────────────── Hebrew matching ─────────────────────────────
test('Hebrew keyword matching handles the prefixes ה/ו/ב/ל/מ/ש/כ and final letters', () => {
  const faq = [
    { id: 'price', keywords: ['מחיר'], answer: 'a', buttons: [] },
    { id: 'hours', keywords: ['שעות פתיחה'], answer: 'b', buttons: [] },
  ];
  const hits = ['מה המחיר?', 'ומחיר?', 'במחיר כולל מעמ?', 'למחיר יש הנחה?', 'מהמחיר אפשר להוריד?', 'שמחיר כזה גבוה', 'כמחיר התחלתי', 'מחירים', 'המחירון שלכם'];
  for (const t of hits) {
    const m = bot.matchFaq(faq, t);
    assert.ok(m && m.entry.id === 'price', `should match price: ${t}`);
  }
  for (const t of ['שעות פתיחה', 'ושעות הפתיחה שלכם?', 'מה שעות הפתיחה']) {
    const m = bot.matchFaq(faq, t);
    assert.ok(m && m.entry.id === 'hours', `should match hours: ${t}`);
  }
  assert.equal(bot.matchFaq(faq, 'איפה אתם נמצאים?'), null, 'an unrelated question matches nothing');
  assert.equal(bot.matchFaq(faq, ''), null);
  // a one- or two-letter word is never stripped into noise
  assert.deepEqual([...bot.stemVariants('מה')], ['מה']);
  assert.deepEqual([...bot.stemVariants('ובמחיר')], ['ובמחיר', 'במחיר', 'מחיר']);
  // normalizeHe also folds final letters, which is what makes שלום/שלומ and מחיר/מחירם compare
  assert.equal(bot.normalizeHe('מָחִיר, שָׁלוֹם!'), 'מחיר שלומ');
});

test('the entry that matches the most keywords wins', () => {
  const faq = [
    { id: 'a', keywords: ['טיפול'], answer: 'a', buttons: [] },
    { id: 'b', keywords: ['טיפול', 'מחיר'], answer: 'b', buttons: [] },
  ];
  assert.equal(bot.matchFaq(faq, 'כמה עולה טיפול? מה המחיר').entry.id, 'b');
});

test('asking for a person is recognised from the button and from free text', () => {
  for (const t of ['אני רוצה לדבר עם נציג', 'תעבירו אותי לבן אדם', 'יש שם מישהו אנושי?']) assert.equal(bot.wantsHuman(t, '', 'לדבר עם נציג'), true, t);
  assert.equal(bot.wantsHuman('', 'human', 'לדבר עם נציג'), true);
  assert.equal(bot.wantsHuman('מה המחיר', '', 'לדבר עם נציג'), false);
});

// ───────────────────────────── first message, FAQ, buttons ─────────────────────────────
test('the first message says plainly that this is a bot, and every reply offers a human', async () => {
  const h = harness();
  const r = await h.engine.handleEvent(tgEvent({ text: '' }));
  assert.equal(r.ok, true);
  const out = h.sent();
  assert.match(out[0].text, /בוט אוטומטי ולא אדם/);
  assert.match(out[0].text, /במה אפשר לעזור/);
  const labels = out[out.length - 1].reply_markup.inline_keyboard.flat().map((b) => b.text);
  assert.ok(labels.includes('לדבר עם נציג'), 'the persistent action is there');
  assert.ok(labels.includes('מחירים'), 'the site quick replies are there too');
  assert.equal(h.db.read(`conversations/${r.convId}`).botNoticeSent, true);
});

test('a known question is answered from the FAQ, and the notice is not repeated', async () => {
  const h = harness();
  const first = await h.engine.handleEvent(tgEvent({ text: 'שלום' }));
  const second = await h.engine.handleEvent(tgEvent({ deliveryId: 'tg:2', text: 'כמה עולה טיפול?' }));
  assert.equal(second.kind, 'faq');
  const out = h.sent();
  assert.match(out[out.length - 1].text, /250/);
  assert.equal(/בוט אוטומטי/.test(out[out.length - 1].text), false, 'the bot notice is sent once');
  const stored = msgs(h.db, first.convId);
  assert.deepEqual(stored.map((m) => [m.dir, m.by]), [['in', 'user'], ['out', 'bot'], ['in', 'user'], ['out', 'bot']].slice(0, stored.length));
  assert.equal(h.db.read(`conversations/${first.convId}`).inboundCount, 2);
});

test('an unknown question gets the site fallback, not an invented answer', async () => {
  const h = harness();
  const r = await h.engine.handleEvent(tgEvent({ text: 'יש לכם סניף בחיפה?' }));
  assert.equal(r.kind, 'fallback');
  assert.match(h.sent()[0].text, /לא הבנתי/);
});

// ───────────────────────────── idempotency ─────────────────────────────
test('a repeated webhook delivery changes nothing and sends nothing', async () => {
  const h = harness();
  const first = await h.engine.handleEvent(tgEvent({ text: 'מה המחיר' }));
  const before = { conv: h.db.read(`conversations/${first.convId}`), msgs: msgs(h.db, first.convId).length, sent: h.sent().length };
  const again = await h.engine.handleEvent(tgEvent({ text: 'מה המחיר' }));
  assert.deepEqual({ duplicate: again.duplicate, convId: again.convId }, { duplicate: true, convId: first.convId });
  assert.deepEqual(h.db.read(`conversations/${first.convId}`), before.conv, 'the conversation is untouched');
  assert.equal(msgs(h.db, first.convId).length, before.msgs);
  assert.equal(h.sent().length, before.sent, 'no second reply');
});

test('two copies of the same delivery arriving together produce one reply', async () => {
  const h = harness();
  const results = await Promise.all([h.engine.handleEvent(tgEvent()), h.engine.handleEvent(tgEvent())]);
  assert.equal(results.filter((r) => r.duplicate).length, 1, 'exactly one was rejected as a duplicate');
  assert.equal(h.sent().length, 1);
  assert.equal(h.db.read(`conversations/${results[0].convId}`).inboundCount, 1);
});

// ───────────────────────────── human takeover ─────────────────────────────
test('asking for a person sets humanTakeover, notifies the owner and silences the bot', async () => {
  const h = harness();
  const r = await h.engine.handleEvent(tgEvent({ text: 'אפשר לדבר עם נציג?' }));
  assert.equal(r.takeover, true);
  assert.equal(h.db.read(`conversations/${r.convId}`).humanTakeover, true);
  assert.ok(h.notes.some((n) => n.kind === 'takeover'), 'the owner was notified');
  const sentBefore = h.sent().length;

  const next = await h.engine.handleEvent(tgEvent({ deliveryId: 'tg:3', text: 'מה המחיר?' }));
  assert.equal(next.silent, 'human_takeover');
  assert.equal(h.sent().length, sentBefore, 'the bot did not answer over the human');
  assert.deepEqual(msgs(h.db, r.convId).filter((m) => m.dir === 'in').length, 2, 'but the message was stored for the owner');
  assert.ok(h.notes.some((n) => n.kind === 'message'));
});

test('the owner can hand the conversation back to the bot', async () => {
  const h = harness();
  const r = await h.engine.handleEvent(tgEvent({ text: 'נציג בבקשה' }));
  await h.engine.takeOverCore({ auth: { uid: 'owner-1' }, convId: r.convId, on: false });
  assert.equal(h.db.read(`conversations/${r.convId}`).humanTakeover, false);
  const after = await h.engine.handleEvent(tgEvent({ deliveryId: 'tg:9', text: 'מה המחיר?' }));
  assert.equal(after.kind, 'faq');
});

// ───────────────────────────── lead capture ─────────────────────────────
test('a phone number creates exactly one lead per conversation, through the leads helper', async () => {
  const created = [];
  const leads = { createLead: async (lead) => (created.push(lead), { leadId: `lead-${created.length}` }) };
  const h = harness({ leads });
  const r = await h.engine.handleEvent(tgEvent({ text: 'שמי דנה והטלפון שלי 052-1234567' }));
  assert.equal(r.leadCreated, true);
  assert.deepEqual({ source: created[0].source, name: created[0].name, phone: created[0].phone, conv: created[0].conversationId, site: created[0].siteId }, { source: 'telegram', name: 'דנה', phone: '0521234567', conv: r.convId, site: 'default' });
  assert.equal(h.db.read(`conversations/${r.convId}`).leadId, 'lead-1');
  assert.ok(h.notes.some((n) => n.kind === 'lead'));
  assert.match(h.sent()[0].text, /תודה, רשמתי את הפרטים/);

  const second = await h.engine.handleEvent(tgEvent({ deliveryId: 'tg:2', text: 'וגם המייל dana@example.com' }));
  assert.equal(second.leadCreated, false);
  assert.equal(created.length, 1, 'no duplicate lead for the same conversation');
});

test('two details arriving at once still create only one lead', async () => {
  const created = [];
  const leads = { createLead: async (l) => (created.push(l), { leadId: `lead-${created.length}` }) };
  const h = harness({ leads });
  await Promise.all([h.engine.handleEvent(tgEvent({ deliveryId: 'tg:a', text: 'הטלפון שלי 0501111111' })), h.engine.handleEvent(tgEvent({ deliveryId: 'tg:b', text: 'והמייל a@b.co.il' }))]);
  assert.equal(created.length, 1);
});

test('without a leads.js helper the bot writes the contract lead shape itself', async () => {
  const h = harness();
  const r = await h.engine.handleEvent(tgEvent({ text: 'קוראים לי רון, 0523334444' }));
  const path = h.db.list('leads/')[0];
  const lead = h.db.read(path);
  assert.deepEqual({ source: lead.source, status: lead.status, siteId: lead.siteId, conv: lead.conversationId, name: lead.name }, { source: 'telegram', status: 'new', siteId: 'default', conv: r.convId, name: 'רון' });
  assert.ok(lead.createdAt && lead.updatedAt);
});

test('a name with no way to reach the visitor is not a lead', async () => {
  const h = harness();
  const r = await h.engine.handleEvent(tgEvent({ text: 'שמי דנה' }));
  assert.equal(r.leadCreated, false);
  assert.equal(h.db.list('leads/').length, 0);
});

// ───────────────────────────── rate limiting ─────────────────────────────
test('a flood from one sender is stored but stops getting answers', async () => {
  const { createRateLimiter } = require('../src/channels/common');
  const h = harness({ limiter: createRateLimiter({ max: 3, windowMs: 60000 }) });
  const results = [];
  for (let i = 0; i < 6; i++) results.push(await h.engine.handleEvent(tgEvent({ deliveryId: `tg:${i}`, text: 'מה המחיר' })));
  assert.equal(h.sent().length, 3, 'only three replies went out');
  assert.equal(results.filter((r) => r.silent === 'rate_limited').length, 3);
  assert.equal(h.db.read(`conversations/${results[0].convId}`).inboundCount, 6, 'every message is still recorded');
});

// ───────────────────────────── the optional model fallback ─────────────────────────────
test('the model fallback stays off unless the owner turns it on', async () => {
  let called = 0;
  const h = harness({ modelReply: async () => (called++, 'תשובה מהמודל') });
  await h.engine.handleEvent(tgEvent({ text: 'שאלה מורכבת מאוד' }));
  assert.equal(called, 0, 'aiEnabled is false by default');
  assert.match(h.sent()[0].text, /לא הבנתי/);
});

test('when it is on it answers the fallback case, and the per-day cap stops it', async () => {
  let called = 0;
  const h = harness({ siteOverrides: { aiEnabled: true, aiDailyCap: 2 }, modelReply: async () => (called++, 'תשובה מהמודל') });
  for (let i = 0; i < 4; i++) await h.engine.handleEvent(tgEvent({ deliveryId: `tg:${i}`, text: `שאלה חופשית ${i}` }));
  assert.equal(called, 2, 'capped at two calls a day');
  const day = new Date(NOW).toISOString().slice(0, 10);
  assert.equal(h.db.read(`sites/default/botUsage/${day}`).modelCalls, 2);
  const texts = h.sent().map((m) => m.text);
  assert.equal(texts.filter((t) => /תשובה מהמודל/.test(t)).length, 2);
  assert.equal(texts.filter((t) => /לא הבנתי/.test(t)).length, 2, 'after the cap, the plain Hebrew fallback');
});

test('the model call sends the key as a header and never in the body or the URL', async () => {
  const { http, calls } = fakeHttp([{ method: 'POST', url: /api\.anthropic\.com\/v1\/messages/, reply: { json: { content: [{ type: 'text', text: 'שלום' }] } } }]);
  const out = await bot.claudeReply({ site: { faq: [{ keywords: ['מחיר'], answer: '250' }], aiModel: 'claude-opus-5-5' }, text: 'מה המחיר', http, secrets: { BOT_MODEL_API_KEY: 'sk-test-key' } });
  assert.equal(out, 'שלום');
  assert.equal(calls[0].headers['x-api-key'], 'sk-test-key');
  assert.equal(calls[0].headers['anthropic-version'], '2023-06-01');
  assert.equal(calls[0].url.includes('sk-test-key'), false);
  assert.equal(calls[0].body.includes('sk-test-key'), false);
  assert.equal(calls[0].json.model, 'claude-opus-5-5');

  // no key -> no call at all
  const none = fakeHttp([{ method: 'POST', url: /anthropic/, reply: { json: {} } }]);
  assert.equal(await bot.claudeReply({ site: {}, text: 'x', http: none.http, secrets: {} }), '');
  assert.equal(none.calls.length, 0);
});

// ───────────────────────────── owner callables ─────────────────────────────
test('sendMessage is owner-only, routes through the channel and takes the conversation over', async () => {
  const h = harness();
  const r = await h.engine.handleEvent(tgEvent({ text: 'מה המחיר' }));
  const before = h.sent().length;
  const out = await h.engine.sendMessageCore({ auth: { uid: 'owner-1' }, convId: r.convId, text: 'שלום, מדברת דנה מהמשרד' });
  assert.equal(out.ok, true);
  assert.equal(h.sent().length, before + 1);
  const conv = h.db.read(`conversations/${r.convId}`);
  assert.deepEqual({ takeover: conv.humanTakeover, unread: conv.unread }, { takeover: true, unread: 0 });
  assert.equal(msgs(h.db, r.convId).filter((m) => m.by === 'human').length, 1);

  await assert.rejects(() => h.engine.sendMessageCore({ auth: { uid: 'someone-else' }, convId: r.convId, text: 'x' }), /אינה שלך|בעלים/);
  await assert.rejects(() => h.engine.sendMessageCore({ auth: null, convId: r.convId, text: 'x' }), /להתחבר/);
  await assert.rejects(() => h.engine.sendMessageCore({ auth: { uid: 'owner-1' }, convId: 'conversations/nope', text: 'x' }), /לא נמצאה/);
});

test('an owner reply to a stale WhatsApp conversation fails with the Hebrew template explanation', async () => {
  const db = new FakeFirestore();
  seedSite(db, 'default');
  db.seed('conversations/whatsapp__972501234567', { channel: 'whatsapp', externalId: '972501234567', siteId: 'default', humanTakeover: true, lastInboundAt: NOW - 30 * HOUR, unread: 1 });
  const net = fakeHttp([{ method: 'POST', url: /messages$/, reply: { json: { messages: [{ id: 'x' }] } } }]);
  const engine = bot.createEngine({ db, http: net.http, secrets: SECRETS, now: () => NOW, log: { info() {}, warn() {}, error() {} }, ownerUid: 'owner-1' });
  await assert.rejects(() => engine.sendMessageCore({ auth: { uid: 'owner-1' }, convId: 'whatsapp__972501234567', text: 'שלום' }), /תבנית מאושרת/);
  assert.equal(net.calls.length, 0);
  const ok = await engine.sendMessageCore({ auth: { uid: 'owner-1' }, convId: 'whatsapp__972501234567', template: { name: 'followup_he' } });
  assert.equal(ok.ok, true);
});

test('conversation documents hold exactly what the contract says', async () => {
  const h = harness();
  const r = await h.engine.handleEvent(tgEvent({ text: 'מה המחיר' }));
  const conv = h.db.read(`conversations/${r.convId}`);
  for (const f of ['channel', 'externalId', 'siteId', 'lastAt', 'unread', 'humanTakeover']) assert.ok(f in conv, `conversations.${f}`);
  assert.equal(typeof conv.unread, 'number');
  assert.equal(conv.humanTakeover, false);
  assert.equal(conv.channel, 'telegram');
  const m = msgs(h.db, r.convId)[0];
  assert.deepEqual(Object.keys(m).sort(), ['at', 'by', 'dir', 'text']);
});

test('a send failure is reported, not swallowed, and the lead is still kept', async () => {
  const h = harness({ routes: [{ method: 'POST', url: SEND, reply: { status: 403, json: { ok: false, error_code: 403 } } }] });
  const r = await h.engine.handleEvent(tgEvent({ text: 'הטלפון שלי 0501234567' }));
  assert.equal(r.ok, false);
  assert.match(r.hebrew, /ההרשאה לערוץ/);
  assert.equal(r.leadCreated, true);
  assert.equal(h.db.list('leads/').length, 1);
});

// ───────────────────────── wiring and the owner's inbox ─────────────────────────
test('build(ctx) exports exactly the contract names, and index.js attach() picks them up', () => {
  const db = new FakeFirestore();
  const map = bot.build({ db, config: { siteId: 'default', ownerUid: 'owner-1' }, log: silent });
  for (const name of ['telegramWebhook', 'whatsappWebhook', 'messengerWebhook', 'sendMessage', 'takeOver', 'listConversations']) assert.equal(typeof map[name], 'function', name);
  assert.equal(typeof bot.build({}), 'object', 'no db -> nothing wired, no crash');

  // the real attach() from index.js's own helper
  const { attach } = require('../src/optional');
  const target = {};
  const r = attach({ target, id: './bot', names: ['telegramWebhook', 'whatsappWebhook', 'messengerWebhook', 'fbLeadWebhook', 'listConversations', 'sendMessage', 'takeOver'], ctx: { db, config: { siteId: 'default', ownerUid: 'owner-1' }, log: silent } });
  assert.deepEqual(r.missing, ['fbLeadWebhook'], 'everything but Facebook Lead Ads is wired by the bot module');
  assert.equal(r.loaded, true);
  for (const n of r.present) assert.equal(typeof target[n], 'function');
});

test('listConversations is owner-only, newest first, and says whether the 24-hour window is open', async () => {
  const h = harness();
  await h.engine.handleEvent(tgEvent({ text: 'מה המחיר' }));
  h.db.seed('conversations/whatsapp__972501234567', { channel: 'whatsapp', externalId: '972501234567', siteId: 'default', unread: 3, humanTakeover: true, name: 'נועה', lastAt: new Date(NOW + 1000), lastInboundAt: new Date(NOW - 30 * HOUR), leadId: 'pending' });
  const out = await h.engine.listConversationsCore({ auth: { uid: 'owner-1' }, siteId: 'default' });
  assert.equal(out.conversations.length, 2);
  assert.equal(out.conversations[0].channel, 'whatsapp', 'ordered by lastAt desc');
  assert.deepEqual(Object.keys(out.conversations[0]).sort(), ['channel', 'convId', 'humanTakeover', 'lastAt', 'lastInboundAt', 'leadId', 'name', 'siteId', 'unread', 'windowOpen']);
  assert.equal(out.conversations[0].externalId, undefined, 'the phone number never leaves the server');
  assert.equal(out.conversations[0].windowOpen, false, '30 hours since the last inbound message');
  assert.equal(out.conversations[0].leadId, null, 'a half-written lead lock is not shown as a lead');
  assert.equal(out.conversations[1].windowOpen, true, 'telegram has no window');
  assert.equal(typeof out.conversations[0].lastAt, 'number', 'times go out as milliseconds');

  const human = await h.engine.listConversationsCore({ auth: { uid: 'owner-1' }, siteId: 'default', humanOnly: true });
  assert.equal(human.conversations.length, 1);
  await assert.rejects(() => h.engine.listConversationsCore({ auth: { uid: 'nope' }, siteId: 'default' }), /בעלים|אינה שלך/);
});

test('listMessages returns the conversation in order, owner only', async () => {
  let t = NOW;
  const h = harness({ now: () => (t += 1000) }); // a moving clock, so the order is the real order
  const r = await h.engine.handleEvent(tgEvent({ text: 'מה המחיר' }));
  const out = await h.engine.listMessagesCore({ auth: { uid: 'owner-1' }, convId: r.convId });
  assert.deepEqual(out.messages.map((m) => m.dir), ['in', 'out']);
  assert.equal(typeof out.messages[0].at, 'number');
  await assert.rejects(() => h.engine.listMessagesCore({ auth: null, convId: r.convId }), /להתחבר/);
});

test('times are stored as Firestore Timestamps, so metrics.js can query them by day', async () => {
  const h = harness();
  const r = await h.engine.handleEvent(tgEvent({ text: 'מה המחיר' }));
  const conv = h.db.read(`conversations/${r.convId}`);
  for (const f of ['createdAt', 'lastAt', 'lastInboundAt', 'updatedAt']) assert.ok(conv[f] instanceof Date, `conversations.${f} is a timestamp`);
  assert.ok(msgs(h.db, r.convId)[0].at instanceof Date, 'messages.at is a timestamp');
  // this is the query metrics.js runs for the daily rollup
  const dayStart = new Date(Date.parse(new Date(NOW).toISOString().slice(0, 10) + 'T00:00:00Z'));
  const dayEnd = new Date(dayStart.getTime() + 86400000);
  const snap = await h.db.collection('conversations').where('siteId', '==', 'default').where('lastAt', '>=', dayStart).where('lastAt', '<', dayEnd).get();
  assert.equal(snap.size, 1, 'the conversation is counted for its day');
});

// ───────────────────────── the real leads.js adapter ─────────────────────────
test('with the real leads.js the bot goes through submitLeadCore and links the conversation', async () => {
  const leadsModule = require('../src/leads');
  const config = require('../src/config').loadConfig();
  const db = new FakeFirestore();
  seedSite(db, 'default');
  let n = 0;
  const net = fakeHttp([{ method: 'POST', url: SEND, reply: () => ({ json: { ok: true, result: { message_id: ++n } } }) }]);
  const engine = bot.createEngine({ db, http: net.http, secrets: SECRETS, now: () => NOW, log: silent, leads: leadsModule, config, ownerUid: 'owner-1' });

  const r = await engine.handleEvent(tgEvent({ text: 'קוראים לי דנה, 052-1234567' }));
  assert.equal(r.leadCreated, true);
  const lead = db.read(db.list('leads/').find((p) => p.split('/').length === 2));
  // the phone arrives in E.164 because leads.js normalizes it - the bot does not second-guess that
  assert.deepEqual({ source: lead.source, status: lead.status, phone: lead.phone, name: lead.name, conv: lead.conversationId }, { source: 'telegram', status: 'new', phone: '+972521234567', name: 'דנה', conv: r.convId });
  assert.ok(lead.utm && lead.fields, 'leads.js own fields are there: this really went through submitLeadCore');
  const leadId = db.list('leads/').find((p) => p.split('/').length === 2).split('/')[1];
  assert.equal(db.read(`conversations/${r.convId}`).leadId, leadId, 'the conversation points at the lead');

  // the same person again in a NEW conversation: leads.js dedupes by phone, and no second lead appears
  const r2 = await engine.handleEvent({ ...tgEvent({ deliveryId: 'tg:50', text: 'דנה שוב, 0521234567' }), externalId: '66' });
  assert.equal(db.list('leads/').filter((p) => p.split('/').length === 2).length, 1, 'leads.js dedupe held');
  assert.ok(r2.ok);
});

test('a lead leads.js refuses releases the lock, so a later message can still become a lead', async () => {
  const refusing = {
    createLead: async () => {
      const e = new Error('spam');
      e.code = 'spam';
      throw e;
    },
  };
  const h = harness({ leads: refusing });
  const r = await h.engine.handleEvent(tgEvent({ text: 'הטלפון שלי 0501111111' }));
  assert.equal(r.leadCreated, false);
  assert.equal(h.db.read(`conversations/${r.convId}`).leadId, null, 'the lock was released');

  const created = [];
  const h2 = harness({ leads: { createLead: async (l) => (created.push(l), { leadId: 'L1' }) } });
  await h2.engine.handleEvent(tgEvent({ text: 'הטלפון שלי 0501111111' }));
  assert.equal(created.length, 1);
});
