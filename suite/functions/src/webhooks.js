'use strict';
/**
 * The HTTP entry points for the messaging channels. `index.js` (another engineer's file) wraps each of
 * these in `onRequest` under the contract names: `telegramWebhook`, `whatsappWebhook`,
 * `messengerWebhook`. Example wiring is in BOT.md section 12.
 *
 * Every handler does the same four things, in this order:
 *   1. ask the adapter to verify the request (secret-token header for Telegram, HMAC of the RAW body
 *      for WhatsApp and Messenger). A request that does not verify is answered with the adapter's
 *      status and is NOT processed - nothing is written, nothing is sent;
 *   2. answer Meta's GET subscription handshake with `hub.challenge`;
 *   3. answer 200 FAST (CONTRACT.md: "מחזיר 200 מהר (עיבוד אחרי)"). The vendors retry anything that
 *      is not a quick 200, and a retry would be a second delivery;
 *   4. process the events after responding, still inside the same invocation so the instance is not
 *      frozen mid-work. A repeated delivery is harmless because the engine dedupes on the vendor's own
 *      message id, which is the only reason answering before processing is safe.
 *
 * Logs carry a hashed conversation id, the channel and a short code - never the message, the sender or
 * the signature.
 */
const channelsRegistry = require('./channels');
const { logId, createHttp, defaultLog, cleanText, randomId, createRateLimiter, httpsError, MSG } = require('./channels/common');

const MAX_EVENTS_PER_DELIVERY = 25; // a single webhook POST may batch several messages

/**
 * createWebhooks({engine, channels?, log?, siteId?})
 * -> {telegram, whatsapp, messenger, handlerFor, webChatCore}
 */
function createWebhooks(opts = {}) {
  const engine = opts.engine;
  if (!engine || typeof engine.handleEvent !== 'function') throw new Error('createWebhooks: engine is required');
  const channels = opts.channels || channelsRegistry;
  const log = opts.log || defaultLog();
  const http = opts.http || createHttp();
  const secrets = opts.secrets || null;
  const now = opts.now || (() => Date.now());
  const siteId = opts.siteId ? String(opts.siteId) : '';
  const publicLimiter = opts.publicLimiter || createRateLimiter({ max: 20, windowMs: 60000 });

  function handlerFor(channelName) {
    const adapter = channels.get(channelName);
    if (!adapter) throw new Error(`createWebhooks: unknown channel ${channelName}`);

    return async function handler(req, res) {
      let v;
      try {
        v = adapter.verify(req, { http, secrets, now: now() });
      } catch (e) {
        v = { ok: false, status: 400, events: [], reason: 'verify_threw' };
      }
      if (!v || !v.ok) {
        const status = (v && v.status) || 401;
        log.warn('webhook rejected', { channel: channelName, status, reason: (v && v.reason) || 'unknown' });
        res.status(status).send(status === 401 || status === 403 ? 'forbidden' : 'bad request');
        return;
      }
      // Meta's one-time GET handshake: the body must be the challenge, as plain text.
      if (typeof v.challenge === 'string' && !v.events.length) {
        log.info('webhook handshake', { channel: channelName });
        res.status(200).send(v.challenge);
        return;
      }

      const events = (v.events || []).slice(0, MAX_EVENTS_PER_DELIVERY);
      res.status(200).send('ok'); // step 3: fast 200, before any work

      for (const event of events) {
        try {
          const r = await engine.handleEvent(event, siteId ? { siteId } : {});
          if (r && r.ok === false) log.warn('webhook event not handled', { channel: channelName, reason: r.reason || '-' });
        } catch (e) {
          log.error('webhook event failed', { channel: channelName, code: (e && e.code) || 'error' });
        }
      }
    };
  }

  /**
   * The on-site widget's single entry point (`channel: 'web'`). Wired as a callable, NOT a webhook:
   * App Check and the callable's own checks are its authentication.
   *
   * NOTE FOR THE OWNER OF index.js: CONTRACT.md's callable table does not list this one. If it is not
   * wanted, leave it unwired and delete `web/widgets/chat.js` - nothing else depends on it.
   * Suggested name: `webChat`, public, App Check required.
   *
   * data: {action:'send'|'poll', visitorId, text?, clientMsgId?, since?, siteId?}
   *  - visitorId is a random id the browser keeps in localStorage. It is the only thing tying a browser
   *    to its conversation, so it is generated here when missing (32 hex) and never derived from
   *    anything about the visitor.
   */
  async function webChatCore(data = {}, context = {}) {
    const action = String(data.action || 'send');
    const visitorId = /^[A-Za-z0-9_-]{10,40}$/.test(String(data.visitorId || '')) ? String(data.visitorId) : randomId(16);
    const site = String(data.siteId || siteId || 'default');
    const gate = publicLimiter.check(`web:${visitorId}:${String(context.ip || '')}`, now());
    if (!gate.ok) throw httpsError('resource-exhausted', MSG.rateLimited);

    if (action === 'poll') return pollMessages({ convId: engine.conversationId('web', visitorId), since: Number(data.since) || 0, visitorId });

    const text = cleanText(data.text, 1000);
    if (!text) throw httpsError('invalid-argument', MSG.emptyText);
    const event = {
      channel: 'web',
      deliveryId: `web:${visitorId}:${String(data.clientMsgId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || randomId(8)}`,
      externalId: visitorId,
      kind: 'message',
      text,
      payload: cleanText(data.payload, 60),
      at: now(),
    };
    const r = await engine.handleEvent(event, { siteId: site });
    return {
      ok: r.ok !== false,
      visitorId,
      convId: r.convId || '',
      duplicate: r.duplicate === true,
      silent: r.silent || '',
      reply: r.text ? { text: r.text, buttons: r.buttons || [] } : null,
      humanTakeover: r.takeover === true || r.silent === 'human_takeover',
      at: now(),
    };
  }

  /** Messages the widget has not seen yet (what the owner typed while the visitor waited). */
  async function pollMessages({ convId, since }) {
    const db = opts.db;
    if (!db) return { ok: true, convId, messages: [], at: now() };
    const snap = await db.collection('conversations').doc(convId).collection('messages').where('at', '>', Number(since) || 0).orderBy('at', 'asc').limit(30).get();
    const messages = snap.docs
      .map((d) => d.data())
      .filter((m) => m && m.dir === 'out')
      .map((m) => ({ text: String(m.text || ''), at: Number(m.at) || 0, by: String(m.by || 'bot') }));
    return { ok: true, convId, messages, at: now() };
  }

  return {
    handlerFor,
    telegram: handlerFor('telegram'),
    whatsapp: handlerFor('whatsapp'),
    messenger: handlerFor('messenger'),
    webChatCore,
    pollMessages,
    _internals: { MAX_EVENTS_PER_DELIVERY, logId },
  };
}

module.exports = { createWebhooks, MAX_EVENTS_PER_DELIVERY };
