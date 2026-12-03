'use strict';
/**
 * Channel adapter tests. Every HTTP call is answered by `fakeHttp`, which throws on a route no test
 * declared - so nothing here can reach Telegram or Meta.
 *
 * These tests prove the code does what the VERIFY-WITH-DOCS constants in each adapter SAY. They cannot
 * prove the vendors' APIs behave that way: none of it was verified against documentation (the sandbox
 * has no access to it). See BOT.md sections 7-9.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const channels = require('../src/channels');
const { telegram, whatsapp, messenger, web } = channels;
const { hmacHex, splitText } = require('../src/channels/common');
const { fakeHttp, fakeReq, SECRETS } = require('./helpers/fakes');

const NOW = 1_700_000_000_000;
const HOUR = 3600_000;
const ctx = (http, extra = {}) => ({ http, secrets: SECRETS, now: NOW, ...extra });
const grab = async (p) => {
  try {
    return { value: await p };
  } catch (e) {
    return { err: e };
  }
};

// ───────────────────────────── the interface itself ─────────────────────────────
test('every channel implements the same interface, and approval status matches the contract', () => {
  for (const name of channels.CHANNELS) {
    const a = channels.get(name);
    for (const fn of ['verify', 'send', 'capabilities', 'configured']) assert.equal(typeof a[fn], 'function', `${name}.${fn}`);
    const caps = a.capabilities();
    for (const k of ['freeForm', 'templatesRequired', 'needsApproval']) assert.equal(typeof caps[k], 'boolean', `${name}.capabilities().${k}`);
  }
  assert.equal(telegram.capabilities().needsApproval, false, 'telegram works with no approval');
  assert.equal(whatsapp.capabilities().needsApproval, true);
  assert.equal(whatsapp.capabilities().templatesRequired, true);
  assert.equal(messenger.capabilities().needsApproval, true);
  assert.equal(messenger.capabilities().permission, 'pages_messaging');
});

// ───────────────────────────── Telegram ─────────────────────────────
test('telegram: the secret-token header must match exactly, or nothing is processed', () => {
  const update = { update_id: 7, message: { message_id: 1, date: NOW / 1000, chat: { id: 55 }, from: { first_name: 'דנה' }, text: 'שלום' } };
  const ok = telegram.verify(fakeReq({ body: update, headers: { 'x-telegram-bot-api-secret-token': SECRETS.TELEGRAM_WEBHOOK_SECRET } }), ctx(null));
  assert.equal(ok.ok, true);
  assert.equal(ok.events.length, 1);
  assert.deepEqual(
    { ch: ok.events[0].channel, id: ok.events[0].deliveryId, ext: ok.events[0].externalId, text: ok.events[0].text, name: ok.events[0].name },
    { ch: 'telegram', id: 'tg:7', ext: '55', text: 'שלום', name: 'דנה' }
  );

  for (const header of [{}, { 'x-telegram-bot-api-secret-token': 'wrong' }, { 'x-telegram-bot-api-secret-token': SECRETS.TELEGRAM_WEBHOOK_SECRET + 'x' }]) {
    const bad = telegram.verify(fakeReq({ body: update, headers: header }), ctx(null));
    assert.equal(bad.ok, false, JSON.stringify(header));
    assert.equal(bad.status, 401);
    assert.equal(bad.events.length, 0);
  }
});

test('telegram: a button press becomes a postback event with its payload', () => {
  const r = telegram.verify(
    fakeReq({ body: { update_id: 9, callback_query: { id: 'cb1', data: 'human', from: { first_name: 'רון' }, message: { chat: { id: 77 } } } }, headers: { 'x-telegram-bot-api-secret-token': SECRETS.TELEGRAM_WEBHOOK_SECRET } }),
    ctx(null)
  );
  assert.equal(r.ok, true);
  assert.deepEqual({ kind: r.events[0].kind, payload: r.events[0].payload, cb: r.events[0].callbackQueryId }, { kind: 'postback', payload: 'human', cb: 'cb1' });
});

test('telegram: text longer than 4096 is split on word boundaries and sent in order, buttons on the last part', async () => {
  let n = 0;
  const { http, calls } = fakeHttp([{ method: 'POST', url: /\/sendMessage$/, reply: () => ({ json: { ok: true, result: { message_id: ++n } } }) }]);
  const long = Array.from({ length: 1200 }, (_, i) => `מילה${i}`).join(' ');
  assert.ok(long.length > 2 * telegram._internals.MAX_TEXT);
  const out = await telegram.send({ to: '55', text: long, buttons: [{ label: 'לדבר עם נציג', value: 'human' }] }, ctx(http));
  assert.equal(out.parts, calls.length);
  assert.ok(calls.length >= 3, `expected 3+ parts, got ${calls.length}`);
  for (const c of calls) assert.ok(c.json.text.length <= telegram._internals.MAX_TEXT, 'no part exceeds the limit');
  assert.equal(calls.filter((c) => c.json.reply_markup).length, 1, 'the keyboard rides on exactly one message');
  assert.ok(calls[calls.length - 1].json.reply_markup, 'and it is the last one');
  assert.equal(calls.map((c) => c.json.text).join(' '), long, 'nothing was lost or reordered');
  assert.equal(out.externalId, String(n));
});

test('telegram: a Hebrew button value is capped at 64 BYTES, not 64 characters', () => {
  const data = telegram._internals.callbackData('א'.repeat(50));
  assert.ok(Buffer.byteLength(data, 'utf8') <= 64, 'bytes within limit');
  assert.ok(data.length < 50, 'and it really was shortened');
});

test('telegram: an image is sent with the text as a caption, and the overflow follows as messages', async () => {
  let n = 0;
  const { http, calls } = fakeHttp([
    { method: 'POST', url: /\/sendPhoto$/, reply: () => ({ json: { ok: true, result: { message_id: ++n } } }) },
    { method: 'POST', url: /\/sendMessage$/, reply: () => ({ json: { ok: true, result: { message_id: ++n } } }) },
  ]);
  const text = 'ת'.repeat(1500);
  await telegram.send({ to: '55', text, media: [{ kind: 'image', url: 'https://cdn.example/a.jpg' }] }, ctx(http));
  assert.match(calls[0].url, /sendPhoto/);
  assert.equal(calls[0].json.caption.length, telegram._internals.MAX_CAPTION);
  assert.equal(calls[1].json.text.length, 1500 - telegram._internals.MAX_CAPTION);
});

test('telegram: 429 is retryable, 403 is terminal, and a missing token refuses in Hebrew', async () => {
  const cases = [
    [{ status: 429, json: { ok: false, error_code: 429, parameters: { retry_after: 3 } } }, true],
    [{ status: 403, json: { ok: false, error_code: 403 } }, false],
    [{ status: 500, json: {} }, true],
    [{ throw: 'timeout' }, true],
  ];
  for (const [reply, retryable] of cases) {
    const { http } = fakeHttp([{ method: 'POST', url: /sendMessage/, reply }]);
    const { err } = await grab(telegram.send({ to: '1', text: 'x' }, ctx(http)));
    assert.equal(err.name, 'ChannelError', JSON.stringify(reply));
    assert.equal(err.retryable, retryable, JSON.stringify(reply));
    assert.match(err.hebrew, /[֐-׿]/);
  }
  const { err } = await grab(telegram.send({ to: '1', text: 'x' }, { http: null, secrets: {} }));
  assert.match(err.hebrew, /טלגרם אינו מוגדר/);
});

test('telegram: setWebhook sends the secret token and the allowed updates', () => {
  const r = telegram.setWebhookRequest({ url: 'https://example.com/telegramWebhook', ctx: ctx(null) });
  assert.match(r.url, /api\.telegram\.org\/bot.*\/setWebhook$/);
  assert.equal(r.body.secret_token, SECRETS.TELEGRAM_WEBHOOK_SECRET);
  assert.deepEqual(r.body.allowed_updates, ['message', 'callback_query']);
});

// ───────────────────────────── WhatsApp ─────────────────────────────
const waBody = (overrides = {}) => ({
  object: 'whatsapp_business_account',
  entry: [
    {
      changes: [
        {
          value: {
            contacts: [{ wa_id: '972501234567', profile: { name: 'נועה' } }],
            messages: [{ id: 'wamid.ABC', from: '972501234567', timestamp: String(NOW / 1000), type: 'text', text: { body: 'מה המחיר?' } }],
            ...overrides,
          },
        },
      ],
    },
  ],
});

test('whatsapp: a correct X-Hub-Signature-256 over the raw body passes, a wrong one is 401', () => {
  const body = waBody();
  const ok = whatsapp.verify(fakeReq({ body, signWith: SECRETS.WHATSAPP_APP_SECRET }), ctx(null));
  assert.equal(ok.ok, true);
  assert.deepEqual({ id: ok.events[0].deliveryId, ext: ok.events[0].externalId, name: ok.events[0].name, text: ok.events[0].text }, { id: 'wa:wamid.ABC', ext: '972501234567', name: 'נועה', text: 'מה המחיר?' });

  const wrongKey = whatsapp.verify(fakeReq({ body, signWith: 'not-the-app-secret' }), ctx(null));
  assert.deepEqual({ ok: wrongKey.ok, status: wrongKey.status }, { ok: false, status: 401 });

  const none = whatsapp.verify(fakeReq({ body }), ctx(null));
  assert.deepEqual({ ok: none.ok, reason: none.reason }, { ok: false, reason: 'wa_no_signature' });

  // the signature is over the RAW bytes: the same JSON re-serialised differently must fail
  const tampered = fakeReq({ body, signWith: SECRETS.WHATSAPP_APP_SECRET });
  tampered.rawBody = Buffer.from(JSON.stringify(body) + ' ', 'utf8');
  assert.equal(whatsapp.verify(tampered, ctx(null)).ok, false);
});

test('whatsapp: the GET handshake echoes hub.challenge only for the right verify token', () => {
  const good = whatsapp.verify({ method: 'GET', headers: {}, query: { 'hub.mode': 'subscribe', 'hub.verify_token': SECRETS.WHATSAPP_VERIFY_TOKEN, 'hub.challenge': '12345' } }, ctx(null));
  assert.deepEqual({ ok: good.ok, challenge: good.challenge, events: good.events.length }, { ok: true, challenge: '12345', events: 0 });
  const bad = whatsapp.verify({ method: 'GET', headers: {}, query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '12345' } }, ctx(null));
  assert.deepEqual({ ok: bad.ok, status: bad.status }, { ok: false, status: 403 });
});

test('whatsapp: an interactive button reply becomes a postback', () => {
  const body = waBody({ messages: [{ id: 'wamid.B', from: '972501234567', timestamp: String(NOW / 1000), type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'human', title: 'לדבר עם נציג' } } }] });
  const r = whatsapp.verify(fakeReq({ body, signWith: SECRETS.WHATSAPP_APP_SECRET }), ctx(null));
  assert.deepEqual({ kind: r.events[0].kind, payload: r.events[0].payload }, { kind: 'postback', payload: 'human' });
});

test('whatsapp: inside the 24-hour window free-form text is sent; outside it a template is required', async () => {
  const route = [{ method: 'POST', url: /\/1555000111\/messages$/, reply: { json: { messages: [{ id: 'wamid.OUT' }] } } }];

  const inside = fakeHttp(route);
  const out = await whatsapp.send({ to: '972501234567', text: 'שלום', lastInboundAt: NOW - 23 * HOUR }, ctx(inside.http));
  assert.deepEqual({ id: out.externalId, mode: out.mode }, { id: 'wamid.OUT', mode: 'free_form' });
  assert.equal(inside.calls[0].headers.Authorization, `Bearer ${SECRETS.WHATSAPP_TOKEN}`);
  assert.deepEqual(inside.calls[0].json.text, { body: 'שלום', preview_url: false });
  assert.equal(inside.calls[0].json.messaging_product, 'whatsapp');

  const outside = fakeHttp(route);
  const refused = await grab(whatsapp.send({ to: '972501234567', text: 'שלום', lastInboundAt: NOW - 25 * HOUR }, ctx(outside.http)));
  assert.equal(refused.err.code, 'wa_window_closed');
  assert.match(refused.err.hebrew, /24 שעות/);
  assert.match(refused.err.hebrew, /תבנית מאושרת/);
  assert.equal(outside.calls.length, 0, 'nothing was sent');

  // no inbound message at all is treated as "window closed", the safe direction
  const never = fakeHttp(route);
  const r2 = await grab(whatsapp.send({ to: '972501234567', text: 'x' }, ctx(never.http)));
  assert.equal(r2.err.code, 'wa_window_closed');
  assert.equal(never.calls.length, 0);
  assert.equal(whatsapp.windowState(NOW - 25 * HOUR, NOW).open, false);
  assert.equal(whatsapp.windowState(NOW - HOUR, NOW).open, true);
});

test('whatsapp: an approved template is sent outside the window; an unknown template is refused', async () => {
  const site = { whatsappTemplates: { followup_he: { language: 'he' } } };
  const ok = fakeHttp([{ method: 'POST', url: /messages$/, reply: { json: { messages: [{ id: 'wamid.T' }] } } }]);
  const out = await whatsapp.send({ to: '972501234567', template: { name: 'followup_he' }, lastInboundAt: NOW - 48 * HOUR }, ctx(ok.http, { site }));
  assert.deepEqual({ mode: out.mode, id: out.externalId }, { mode: 'template', id: 'wamid.T' });
  assert.deepEqual(ok.calls[0].json.template, { name: 'followup_he', language: { code: 'he' } });

  const bad = fakeHttp([{ method: 'POST', url: /messages$/, reply: { json: { messages: [{ id: 'x' }] } } }]);
  const refused = await grab(whatsapp.send({ to: '972501234567', template: { name: 'not_approved' } }, ctx(bad.http, { site })));
  assert.equal(refused.err.code, 'wa_template_unknown');
  assert.equal(bad.calls.length, 0);
});

test('whatsapp: with no secrets it refuses in plain Hebrew that says Meta approval is needed', async () => {
  const { err } = await grab(whatsapp.send({ to: '972501234567', text: 'x', lastInboundAt: NOW }, { http: null, secrets: {}, now: NOW }));
  assert.equal(err.code, 'wa_not_configured');
  assert.match(err.hebrew, /וואטסאפ אינו מוגדר/);
  assert.match(err.hebrew, /אישור של Meta/);
  assert.equal(whatsapp.configured({ secrets: {} }), false);
  assert.equal(whatsapp.configured({ secrets: SECRETS }), true);
});

test('whatsapp: buttons become interactive reply buttons, capped at three', async () => {
  const { http, calls } = fakeHttp([{ method: 'POST', url: /messages$/, reply: { json: { messages: [{ id: 'w' }] } } }]);
  await whatsapp.send({ to: '972501234567', text: 'בחרו', buttons: [{ label: 'א' }, { label: 'ב' }, { label: 'ג' }, { label: 'ד' }], lastInboundAt: NOW }, ctx(http));
  assert.equal(calls[0].json.interactive.action.buttons.length, 3);
  assert.equal(calls[0].json.interactive.type, 'button');
});

test('whatsapp: error code 131047 is reported as "the window closed", 190 as an expired token', async () => {
  for (const [code, re, retryable] of [
    [131047, /24 שעות/, false],
    [190, /ההרשאה לערוץ/, false],
    [80007, /יותר מדי הודעות/, true],
  ]) {
    const { http } = fakeHttp([{ method: 'POST', url: /messages$/, reply: { status: 400, json: { error: { code } } } }]);
    const { err } = await grab(whatsapp.send({ to: '972501234567', text: 'x', lastInboundAt: NOW }, ctx(http)));
    assert.match(err.hebrew, re, String(code));
    assert.equal(err.retryable, retryable, String(code));
  }
});

// ───────────────────────────── Messenger ─────────────────────────────
const msBody = (messaging) => ({ object: 'page', entry: [{ id: 'PAGE', time: NOW, messaging }] });

test('messenger: the app-secret signature is checked the same way, and echoes are ignored', () => {
  const body = msBody([
    { sender: { id: '9911' }, recipient: { id: 'PAGE' }, timestamp: NOW, message: { mid: 'm.1', text: 'שלום' } },
    { sender: { id: 'PAGE' }, recipient: { id: '9911' }, timestamp: NOW, message: { mid: 'm.2', text: 'echo', is_echo: true } },
  ]);
  const ok = messenger.verify(fakeReq({ body, signWith: SECRETS.MESSENGER_APP_SECRET }), ctx(null));
  assert.equal(ok.ok, true);
  assert.equal(ok.events.length, 1, 'the echo is dropped');
  assert.deepEqual({ id: ok.events[0].deliveryId, ext: ok.events[0].externalId }, { id: 'ms:m.1', ext: '9911' });

  const bad = messenger.verify(fakeReq({ body, signWith: 'wrong-secret' }), ctx(null));
  assert.deepEqual({ ok: bad.ok, status: bad.status }, { ok: false, status: 401 });
});

test('messenger: a quick reply and a postback both arrive as postbacks', () => {
  const body = msBody([
    { sender: { id: '1' }, timestamp: NOW, message: { mid: 'm.3', text: 'לדבר עם נציג', quick_reply: { payload: 'human' } } },
    { sender: { id: '1' }, timestamp: NOW, postback: { mid: 'm.4', title: 'התחל', payload: 'start' } },
  ]);
  const r = messenger.verify(fakeReq({ body, signWith: SECRETS.MESSENGER_APP_SECRET }), ctx(null));
  assert.deepEqual(r.events.map((e) => [e.kind, e.payload]), [['postback', 'human'], ['postback', 'start']]);
});

test('messenger: quick replies are sent on the last part, and the 24-hour window is enforced', async () => {
  let n = 0;
  const { http, calls } = fakeHttp([{ method: 'POST', url: /\/me\/messages\?access_token=/, reply: () => ({ json: { message_id: `mid.${++n}` } }) }]);
  const long = 'א'.repeat(4500);
  const out = await messenger.send({ to: '9911', text: long, buttons: [{ label: 'לדבר עם נציג', value: 'human' }], lastInboundAt: NOW - HOUR }, ctx(http));
  assert.equal(calls.length, 3, '4500 chars over a 2000 limit is three messages');
  assert.equal(out.parts, 3);
  assert.equal(calls.filter((c) => c.json.message.quick_replies).length, 1);
  assert.ok(calls[2].json.message.quick_replies, 'on the last one');
  assert.equal(calls[0].json.messaging_type, 'RESPONSE');

  const late = fakeHttp([{ method: 'POST', url: /me\/messages/, reply: { json: { message_id: 'x' } } }]);
  const { err } = await grab(messenger.send({ to: '9911', text: 'x', lastInboundAt: NOW - 25 * HOUR }, ctx(late.http)));
  assert.equal(err.code, 'ms_window_closed');
  assert.match(err.hebrew, /24 שעות/);
  assert.equal(late.calls.length, 0);
});

test('messenger: with no page token it refuses in Hebrew and names pages_messaging', async () => {
  const { err } = await grab(messenger.send({ to: '9911', text: 'x', lastInboundAt: NOW }, { http: null, secrets: {}, now: NOW }));
  assert.match(err.hebrew, /מסנג׳ר אינו מוגדר|מסנג'ר אינו מוגדר/);
  assert.match(err.hebrew, /pages_messaging/);
  // a missing permission from Meta is reported the same way, not as a mysterious failure
  const { http } = fakeHttp([{ method: 'POST', url: /me\/messages/, reply: { status: 403, json: { error: { code: 10 } } } }]);
  const r = await grab(messenger.send({ to: '9911', text: 'x', lastInboundAt: NOW }, ctx(http)));
  assert.match(r.err.hebrew, /pages_messaging/);
});

// ───────────────────────────── web + shared text rules ─────────────────────────────
test('web: there is no webhook, and a send is a pull delivery', async () => {
  const v = web.verify(fakeReq({}));
  assert.deepEqual({ ok: v.ok, status: v.status }, { ok: false, status: 404 });
  const out = await web.send({ to: 'visitor1', text: 'שלום' });
  assert.deepEqual({ ok: out.ok, transport: out.transport }, { ok: true, transport: 'pull' });
});

test('splitText never loses a character and prefers paragraph, then line, then word breaks', () => {
  assert.deepEqual(splitText('abc', 10), ['abc']);
  assert.deepEqual(splitText('', 10), []);
  assert.deepEqual(splitText('שלום\n\nעולם', 6), ['שלום', 'עולם']);
  assert.deepEqual(splitText('אחת שתיים שלוש', 10), ['אחת שתיים', 'שלוש']);
  const word = 'x'.repeat(25);
  assert.deepEqual(splitText(word, 10), ['xxxxxxxxxx', 'xxxxxxxxxx', 'xxxxx'], 'one long word is hard-cut rather than dropped');
  const text = Array.from({ length: 300 }, (_, i) => `w${i}`).join(' ');
  assert.equal(splitText(text, 50).join(' '), text);
});

test('the HMAC helper matches what Meta documents (sha256 over the raw bytes)', () => {
  assert.equal(hmacHex('secret', Buffer.from('{"a":1}')), require('node:crypto').createHmac('sha256', 'secret').update('{"a":1}').digest('hex'));
});
