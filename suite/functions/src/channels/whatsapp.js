'use strict';
/**
 * WhatsApp Cloud API channel. Fully implemented behind the same interface as Telegram - and it will
 * still not send a single message until Meta approves the WhatsApp Business account, the phone number
 * and the message templates. CONTRACT.md principle 4: the feature is built, stays off until approval,
 * and says WHY in Hebrew instead of failing obscurely.
 *
 * The two rules that make WhatsApp different from Telegram:
 *  1. The 24-hour customer service window. Free-form text is allowed only within 24 hours of the
 *     customer's LAST inbound message. Outside it, only an approved template may be sent.
 *  2. Templates are per-account artefacts approved by Meta. We hold a closed list of template names
 *     the owner configured; anything else is refused in Hebrew rather than sent and rejected.
 *
 * UNVERIFIED - the sandbox has no access to developers.facebook.com (DNS blocked, and the proxy
 * refused the fetch). Every fact below is a named constant and a row in BOT.md section 8.
 *  [ ] W1  Base: https://graph.facebook.com/v21.0 ; send: POST /{PHONE_NUMBER_ID}/messages
 *  [ ] W2  Auth: header `Authorization: Bearer <system user or page token>`
 *  [ ] W3  Text body: {messaging_product:'whatsapp', recipient_type:'individual', to:'<E.164 digits>',
 *          type:'text', text:{body, preview_url:false}} -> {messages:[{id:'wamid....'}]}
 *  [ ] W4  Template body: {..., type:'template', template:{name, language:{code}, components:[...]}}
 *  [ ] W5  Interactive buttons: type:'interactive', interactive:{type:'button', body:{text},
 *          action:{buttons:[{type:'reply', reply:{id, title}}]}} - at most 3 buttons, title <= 20 chars
 *  [ ] W6  Media: type:'image'|'video' with {link:<public https url>, caption}
 *  [ ] W7  Text body limit 4096 characters
 *  [ ] W8  Webhook verification (GET): hub.mode=subscribe & hub.verify_token=<ours> -> echo hub.challenge
 *  [ ] W9  Webhook signature (POST): header `X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the RAW
 *          body with the APP SECRET>`
 *  [ ] W10 Inbound shape: {object:'whatsapp_business_account', entry:[{changes:[{value:{contacts:[{wa_id,
 *          profile:{name}}], messages:[{id:'wamid...', from, timestamp:'<unix seconds>', type:'text',
 *          text:{body}}], statuses:[...]}}]}]}
 *  [ ] W11 Button replies arrive as type:'interactive' with interactive.button_reply:{id,title}
 *  [ ] W12 `wamid` is unique and repeats on a redelivery (what we dedupe on). Meta retries a webhook
 *          that did not answer 200.
 *  [ ] W13 Error shape is the Graph one: {error:{message,type,code,error_subcode}}; code 190 = token,
 *          131047 = outside the 24h window, 4/80007 = rate limit
 *  [ ] W14 The 24-hour window is measured from the customer's last inbound message
 */
const { MSG, terminal, transient, readSecret, safeEqual, hmacHex, header, rawBodyOf, parsedBodyOf, cleanText, splitText } = require('./common');

// ---- UNVERIFIED WHATSAPP FACTS -----------------------------------------------------------------
const GRAPH_VERSION = 'v21.0'; // W1
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`; // W1
const MESSAGES_PATH = (phoneNumberId) => `/${encodeURIComponent(phoneNumberId)}/messages`; // W1
const MESSAGING_PRODUCT = 'whatsapp'; // W3
const MAX_TEXT = 4096; // W7
const MAX_BUTTONS = 3; // W5
const MAX_BUTTON_TITLE = 20; // W5
const SIG_HEADER = 'X-Hub-Signature-256'; // W9
const SIG_PREFIX = 'sha256='; // W9
const WINDOW_MS = 24 * 3600 * 1000; // W14
const DEFAULT_TEMPLATE_LANG = 'he'; // W4
const ERR_OUTSIDE_WINDOW = Object.freeze([131047, 131026]); // W13
const ERR_TOKEN = Object.freeze([190]); // W13
const ERR_RATE = Object.freeze([4, 80007, 130429]); // W13

const PHONE_RE = /^[0-9]{7,15}$/; // E.164 digits, no '+' (W3)

const cfg = (ctx) => ({
  token: readSecret('WHATSAPP_TOKEN', ctx && ctx.secrets),
  phoneNumberId: readSecret('WHATSAPP_PHONE_NUMBER_ID', ctx && ctx.secrets),
  appSecret: readSecret('WHATSAPP_APP_SECRET', ctx && ctx.secrets),
  verifyToken: readSecret('WHATSAPP_VERIFY_TOKEN', ctx && ctx.secrets),
  /** Closed list of template names Meta approved for this account, from sites/{siteId} or config. */
  templates: (ctx && ctx.site && ctx.site.whatsappTemplates) || (ctx && ctx.whatsappTemplates) || {},
});

const capabilities = () => ({ freeForm: true, templatesRequired: true, needsApproval: true, maxTextChars: MAX_TEXT, buttons: true, media: ['image', 'video'], windowMs: WINDOW_MS });
const configured = (ctx) => {
  const c = cfg(ctx);
  return !!(c.token && c.phoneNumberId && c.appSecret);
};
function requireConfig(ctx) {
  const c = cfg(ctx);
  if (!c.token || !c.phoneNumberId || !c.appSecret) throw terminal('wa_not_configured', MSG.waNotConfigured);
  return c;
}

function waError(r, where) {
  const e = (r && r.json && r.json.error) || {};
  const code = Number(e.code) || 0;
  const sub = Number(e.error_subcode) || 0;
  if (ERR_OUTSIDE_WINDOW.includes(code) || ERR_OUTSIDE_WINDOW.includes(sub)) return terminal(`${where}_window_${code}`, MSG.waTemplateRequired); // W13
  if (ERR_TOKEN.includes(code)) return terminal(`${where}_token_${code}`, MSG.authExpired);
  if (ERR_RATE.includes(code) || r.status === 429) return transient(`${where}_rate_${code}`, MSG.rateLimited);
  if (r.status >= 500) return transient(`${where}_5xx`);
  return terminal(`${where}_http${r.status}_${code}_${sub}`);
}

// ---- verify ------------------------------------------------------------------------------------
/**
 * Two different things arrive at this URL:
 *  - GET  : Meta's one-time subscription handshake, answered with hub.challenge (W8);
 *  - POST : a delivery signed with the app secret over the RAW bytes (W9). A body that was re-serialised
 *           would not match, which is why common.rawBodyOf() exists.
 * No signature, wrong signature, or no app secret configured -> not processed.
 */
function verify(req, ctx = {}) {
  const c = cfg(ctx);
  const method = String((req && req.method) || 'POST').toUpperCase();
  if (method === 'GET') {
    const q = (req && req.query) || {};
    const mode = String(q['hub.mode'] || '');
    const token = String(q['hub.verify_token'] || '');
    const challenge = String(q['hub.challenge'] || '');
    if (!c.verifyToken) return { ok: false, status: 503, events: [], reason: 'wa_no_verify_token' };
    if (mode === 'subscribe' && safeEqual(token, c.verifyToken)) return { ok: true, status: 200, events: [], challenge };
    return { ok: false, status: 403, events: [], reason: 'wa_bad_verify_token' };
  }
  if (!c.appSecret) return { ok: false, status: 503, events: [], reason: 'wa_not_configured' };
  const got = header(req, SIG_HEADER);
  if (!got.startsWith(SIG_PREFIX)) return { ok: false, status: 401, events: [], reason: 'wa_no_signature' };
  const expected = SIG_PREFIX + hmacHex(c.appSecret, rawBodyOf(req)); // W9
  if (!safeEqual(got, expected)) return { ok: false, status: 401, events: [], reason: 'wa_bad_signature' };
  const body = parsedBodyOf(req);
  if (!body || typeof body !== 'object') return { ok: false, status: 400, events: [], reason: 'wa_bad_body' };
  return { ok: true, status: 200, events: toEvents(body) };
}

/** Inbound payload -> normalized events (W10/W11). Statuses (delivered/read) are ignored on purpose. */
function toEvents(body) {
  const out = [];
  for (const entry of Array.isArray(body.entry) ? body.entry : []) {
    for (const change of Array.isArray(entry.changes) ? entry.changes : []) {
      const value = (change && change.value) || {};
      const names = new Map();
      for (const contact of Array.isArray(value.contacts) ? value.contacts : []) {
        if (contact && contact.wa_id) names.set(String(contact.wa_id), cleanText(contact.profile && contact.profile.name, 80));
      }
      for (const m of Array.isArray(value.messages) ? value.messages : []) {
        if (!m || !m.id) continue;
        const from = String(m.from || '');
        const isButton = m.type === 'interactive' && m.interactive && m.interactive.button_reply; // W11
        const buttonPayload = isButton ? String(m.interactive.button_reply.id || m.interactive.button_reply.title || '') : m.type === 'button' && m.button ? String(m.button.payload || m.button.text || '') : '';
        out.push({
          channel: 'whatsapp',
          deliveryId: `wa:${m.id}`, // W12
          externalId: from,
          name: names.get(from) || '',
          kind: buttonPayload ? 'postback' : 'message',
          text: cleanText(buttonPayload || (m.text && m.text.body) || (m.image && m.image.caption) || (m.video && m.video.caption) || '', 2000),
          payload: cleanText(buttonPayload, 200),
          messageId: String(m.id),
          hasMedia: ['image', 'video', 'audio', 'document', 'sticker'].includes(String(m.type || '')),
          at: Number.isFinite(Number(m.timestamp)) ? Number(m.timestamp) * 1000 : Date.now(),
        });
      }
    }
  }
  return out;
}

// ---- the 24-hour window ------------------------------------------------------------------------
/**
 * @param {number|null} lastInboundAt  ms of the customer's last inbound message (conversation field)
 * @returns {{open: boolean, msLeft: number}}
 */
function windowState(lastInboundAt, now = Date.now()) {
  const last = Number(lastInboundAt);
  if (!Number.isFinite(last) || last <= 0) return { open: false, msLeft: 0 };
  const msLeft = last + WINDOW_MS - now;
  return { open: msLeft > 0, msLeft: Math.max(0, msLeft) };
}

// ---- send --------------------------------------------------------------------------------------
/**
 * send({to, text, media?, buttons?, lastInboundAt?, template?})
 *
 * `lastInboundAt` and `template` are extensions the other adapters ignore; without `lastInboundAt`
 * the window is treated as CLOSED, which is the safe direction: we refuse in Hebrew instead of
 * letting Meta reject the message (and charging a failed conversation to the owner).
 */
async function send({ to, text, media, buttons, lastInboundAt, template }, ctx = {}) {
  const c = requireConfig(ctx);
  const http = ctx.http;
  const now = Number(ctx.now) || Date.now();
  const phone = String(to || '').replace(/[^0-9]/g, '');
  if (!PHONE_RE.test(phone)) throw terminal('wa_bad_to', MSG.noTarget);

  const win = windowState(lastInboundAt, now);
  if (template) {
    const name = String(template.name || '');
    const approved = c.templates && Object.prototype.hasOwnProperty.call(c.templates, name);
    if (!approved) throw terminal('wa_template_unknown', MSG.waTemplateUnknown);
    const payload = {
      messaging_product: MESSAGING_PRODUCT,
      recipient_type: 'individual',
      to: phone,
      type: 'template',
      template: {
        name,
        language: { code: String(template.language || (c.templates[name] && c.templates[name].language) || DEFAULT_TEMPLATE_LANG) },
        ...(Array.isArray(template.components) && template.components.length ? { components: template.components } : {}),
      },
    }; // W4
    return { ok: true, externalId: await call(http, c, payload), parts: 1, mode: 'template' };
  }

  if (!win.open) throw terminal('wa_window_closed', MSG.waTemplateRequired); // W14: free-form needs the window

  const body = cleanText(text, 8 * MAX_TEXT);
  const item = Array.isArray(media) && media.length ? media[0] : null;
  if (!body && !item) throw terminal('wa_empty', MSG.emptyText);

  let lastId = '';
  let parts = 0;
  if (item) {
    const kind = item.kind === 'video' ? 'video' : 'image';
    lastId = await call(http, c, { messaging_product: MESSAGING_PRODUCT, recipient_type: 'individual', to: phone, type: kind, [kind]: { link: item.url, caption: body.slice(0, 1024) } }); // W6
    parts += 1;
    for (const chunk of splitText(body.slice(1024).trim(), MAX_TEXT)) {
      lastId = await call(http, c, textPayload(phone, chunk));
      parts += 1;
    }
    return { ok: true, externalId: lastId, parts, mode: 'free_form' };
  }

  const chunks = splitText(body, MAX_TEXT);
  const btns = (Array.isArray(buttons) ? buttons : []).filter((b) => b && b.label).slice(0, MAX_BUTTONS);
  for (const [i, chunk] of chunks.entries()) {
    const isLast = i === chunks.length - 1;
    const payload =
      isLast && btns.length
        ? {
            messaging_product: MESSAGING_PRODUCT,
            recipient_type: 'individual',
            to: phone,
            type: 'interactive',
            interactive: { type: 'button', body: { text: chunk }, action: { buttons: btns.map((b) => ({ type: 'reply', reply: { id: String(b.value || b.label).slice(0, 256), title: String(b.label).slice(0, MAX_BUTTON_TITLE) } })) } },
          } // W5
        : textPayload(phone, chunk);
    lastId = await call(http, c, payload);
    parts += 1;
  }
  return { ok: true, externalId: lastId, parts, mode: 'free_form' };
}

const textPayload = (phone, body) => ({ messaging_product: MESSAGING_PRODUCT, recipient_type: 'individual', to: phone, type: 'text', text: { body, preview_url: false } }); // W3

async function call(http, c, payload) {
  const r = await http.json('POST', `${GRAPH}${MESSAGES_PATH(c.phoneNumberId)}`, { headers: { Authorization: `Bearer ${c.token}` }, body: JSON.stringify(payload) }); // W2
  if (!r.ok || !r.json) throw waError(r, 'wa_send');
  const id = r.json.messages && r.json.messages[0] && r.json.messages[0].id; // W3
  if (!id) throw terminal('wa_no_id');
  return String(id).slice(0, 120);
}

/** What `verify()` answers a GET handshake with (W8): the handler echoes `challenge` as plain text. */
const ack = async () => ({ ok: true });

module.exports = {
  channel: 'whatsapp',
  label: 'WhatsApp',
  capabilities,
  configured,
  verify,
  send,
  ack,
  windowState,
  _internals: { GRAPH, GRAPH_VERSION, MESSAGES_PATH, SIG_HEADER, WINDOW_MS, MAX_TEXT, MAX_BUTTONS, MAX_BUTTON_TITLE, DEFAULT_TEMPLATE_LANG, ERR_OUTSIDE_WINDOW, ERR_TOKEN, ERR_RATE, toEvents, textPayload, PHONE_RE },
};
