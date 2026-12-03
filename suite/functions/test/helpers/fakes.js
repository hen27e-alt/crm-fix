'use strict';
/**
 * Test doubles for the bot and the channels. NOTHING in this suite may reach a real API: `fakeHttp`
 * answers only the routes a test declares and THROWS on anything else, so a test that accidentally
 * pointed at api.telegram.org or graph.facebook.com would fail instead of sending.
 */
const crypto = require('node:crypto');
const { createHttp, hmacHex } = require('../../src/channels/common');
const { FakeFirestore } = require('./fakeFirestore');

/** @param {Array<{method?:string,url:RegExp|string,reply:object|function}>} routes */
function fakeHttp(routes = []) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    calls.push({ method, url: String(url), headers: opts.headers || {}, body: opts.body, json: safeJson(opts.body) });
    const route = routes.find((r) => (!r.method || r.method.toUpperCase() === method) && (typeof r.url === 'string' ? String(url).includes(r.url) : r.url.test(String(url))));
    if (!route) throw Object.assign(new Error(`fakeHttp: no route for ${method} ${url}`), { name: 'NoRouteError' });
    const rep = typeof route.reply === 'function' ? await route.reply({ method, url: String(url), opts, calls }) : route.reply;
    if (rep && rep.throw) throw Object.assign(new Error(rep.throw), { name: rep.throw === 'timeout' ? 'TimeoutError' : 'TypeError' });
    const text = rep && rep.text !== undefined ? rep.text : rep && rep.json !== undefined ? JSON.stringify(rep.json) : '';
    return { status: rep && rep.status !== undefined ? rep.status : 200, headers: { get: () => '' }, text: async () => text };
  };
  return { http: createHttp({ fetchImpl }), calls, used: (re) => calls.filter((c) => re.test(c.url)) };
}
const safeJson = (b) => {
  try {
    return typeof b === 'string' ? JSON.parse(b) : null;
  } catch (_) {
    return null;
  }
};

/** A res object shaped like Express's, so a handler can be driven and asserted on. */
function fakeRes() {
  const out = { statusCode: 0, body: undefined, ended: false };
  return {
    out,
    status(c) {
      out.statusCode = c;
      return this;
    },
    send(b) {
      out.body = b;
      out.ended = true;
      return this;
    },
    json(b) {
      out.body = b;
      out.ended = true;
      return this;
    },
  };
}

/** A webhook request. `signWith` adds the exact X-Hub-Signature-256 Meta would send. */
function fakeReq({ method = 'POST', body = {}, headers = {}, query = {}, signWith = '' } = {}) {
  const raw = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
  const h = { ...headers };
  if (signWith) h['x-hub-signature-256'] = 'sha256=' + hmacHex(signWith, raw);
  return { method, headers: h, query, rawBody: raw, body: typeof body === 'string' ? body : JSON.parse(raw.toString('utf8')), get: (n) => h[String(n).toLowerCase()] || h[n] || '' };
}

/** Secrets as the engine and the adapters read them (no process.env, no Secret Manager in tests). */
const SECRETS = Object.freeze({
  TELEGRAM_BOT_TOKEN: '123456789:AAHfakefakefakefakefakefakefake1',
  TELEGRAM_WEBHOOK_SECRET: 'telegram-webhook-secret-0123456789',
  WHATSAPP_TOKEN: 'WA-TOKEN',
  WHATSAPP_PHONE_NUMBER_ID: '1555000111',
  WHATSAPP_APP_SECRET: 'wa-app-secret',
  WHATSAPP_VERIFY_TOKEN: 'wa-verify-token-123456',
  MESSENGER_PAGE_TOKEN: 'MS-PAGE-TOKEN',
  MESSENGER_APP_SECRET: 'ms-app-secret',
  MESSENGER_VERIFY_TOKEN: 'ms-verify-token-123456',
});

/** A site document with Hebrew FAQ content, seeded the way the owner's panel would write it. */
function seedSite(db, siteId = 'default', overrides = {}) {
  db.seed(`sites/${siteId}`, {
    name: 'אתר לדוגמה',
    channels: { telegram: true },
    whatsappTemplates: { followup_he: { language: 'he' } },
    bot: {
      botNotice: 'שלום, אני בוט אוטומטי ולא אדם.',
      greeting: 'במה אפשר לעזור?',
      fallback: 'לא הבנתי, אפשר לנסח אחרת.',
      humanLabel: 'לדבר עם נציג',
      quickReplies: ['מחירים', 'שעות פעילות'],
      faq: [
        { id: 'price', keywords: ['מחיר', 'כמה עולה', 'עלות'], answer: 'הטיפול עולה 250 ש״ח.', buttons: ['לקבוע תור'] },
        { id: 'hours', keywords: ['שעות', 'פתוח', 'מתי'], answer: 'אנחנו פתוחים בימים א׳-ה׳, 9:00-18:00.' },
        { id: 'parking', keywords: ['חניה'], answer: 'יש חניה חופשית ברחוב.' },
      ],
      ...overrides,
    },
  });
  return siteId;
}

const sleep = async () => {};
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 8);

module.exports = { fakeHttp, fakeRes, fakeReq, FakeFirestore, SECRETS, seedSite, sleep, sha };
