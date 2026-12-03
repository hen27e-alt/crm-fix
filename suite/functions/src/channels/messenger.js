'use strict';
/**
 * Facebook Messenger channel (Page inbox). Same interface, same shape as WhatsApp - and like WhatsApp
 * it does nothing until Meta approves `pages_messaging` for the app and the owner subscribes the page
 * to the webhook. Until then `configured()` is false and every send refuses in Hebrew (CONTRACT.md 4).
 *
 * UNVERIFIED - no access to developers.facebook.com from the sandbox (DNS blocked, proxy refused the
 * fetch). Named constants below, and BOT.md section 9.
 *  [ ] N1  Send: POST https://graph.facebook.com/v21.0/me/messages?access_token=<PAGE TOKEN>
 *  [ ] N2  Body: {recipient:{id:'<PSID>'}, messaging_type:'RESPONSE', message:{text}} -> {recipient_id, message_id}
 *  [ ] N3  Quick replies: message:{text, quick_replies:[{content_type:'text', title, payload}]} -
 *          at most 13, title <= 20 chars
 *  [ ] N4  Media: message:{attachment:{type:'image'|'video', payload:{url, is_reusable:true}}}
 *  [ ] N5  Text limit 2000 characters
 *  [ ] N6  Webhook verification (GET): hub.mode/hub.verify_token -> echo hub.challenge
 *  [ ] N7  Webhook signature (POST): `X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the RAW body with
 *          the APP SECRET>`
 *  [ ] N8  Inbound: {object:'page', entry:[{id, time, messaging:[{sender:{id}, recipient:{id},
 *          timestamp, message:{mid, text?, quick_reply:{payload}?, attachments?[]}}]}]}
 *  [ ] N9  Postbacks: messaging[].postback:{mid?, title, payload}
 *  [ ] N10 `mid` is unique and repeats on a redelivery (what we dedupe on)
 *  [ ] N11 The standard messaging window is 24 hours from the user's last message; outside it a message
 *          needs a message tag or the human_agent tag (which itself needs approval) - we refuse instead
 *  [ ] N12 A PSID is page-scoped: it is NOT a Facebook user id and cannot be used anywhere else
 *  [ ] N13 Errors are the Graph shape; code 190 = token, 613 = rate limit, 10/200 = missing permission
 */
const { MSG, terminal, transient, readSecret, safeEqual, hmacHex, header, rawBodyOf, parsedBodyOf, cleanText, splitText } = require('./common');

// ---- UNVERIFIED MESSENGER FACTS ----------------------------------------------------------------
const GRAPH_VERSION = 'v21.0'; // N1
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`; // N1
const SEND_PATH = '/me/messages'; // N1
const MESSAGING_TYPE = 'RESPONSE'; // N2
const MAX_TEXT = 2000; // N5
const MAX_QUICK_REPLIES = 13; // N3
const MAX_QR_TITLE = 20; // N3
const SIG_HEADER = 'X-Hub-Signature-256'; // N7
const SIG_PREFIX = 'sha256='; // N7
const WINDOW_MS = 24 * 3600 * 1000; // N11
const ERR_TOKEN = Object.freeze([190]); // N13
const ERR_RATE = Object.freeze([4, 613]); // N13
const ERR_PERMISSION = Object.freeze([10, 200]); // N13

const cfg = (ctx) => ({
  pageToken: readSecret('MESSENGER_PAGE_TOKEN', ctx && ctx.secrets),
  appSecret: readSecret('MESSENGER_APP_SECRET', ctx && ctx.secrets),
  verifyToken: readSecret('MESSENGER_VERIFY_TOKEN', ctx && ctx.secrets),
});

const capabilities = () => ({ freeForm: true, templatesRequired: false, needsApproval: true, maxTextChars: MAX_TEXT, buttons: true, media: ['image', 'video'], windowMs: WINDOW_MS, permission: 'pages_messaging' });
const configured = (ctx) => {
  const c = cfg(ctx);
  return !!(c.pageToken && c.appSecret);
};
function requireConfig(ctx) {
  const c = cfg(ctx);
  if (!c.pageToken || !c.appSecret) throw terminal('ms_not_configured', MSG.msNotConfigured);
  return c;
}

function msError(r, where) {
  const e = (r && r.json && r.json.error) || {};
  const code = Number(e.code) || 0;
  if (ERR_TOKEN.includes(code)) return terminal(`${where}_token_${code}`, MSG.authExpired); // N13
  if (ERR_PERMISSION.includes(code)) return terminal(`${where}_permission_${code}`, MSG.msNotConfigured); // N13
  if (ERR_RATE.includes(code) || r.status === 429) return transient(`${where}_rate_${code}`, MSG.rateLimited);
  if (r.status >= 500) return transient(`${where}_5xx`);
  return terminal(`${where}_http${r.status}_${code}`);
}

// ---- verify ------------------------------------------------------------------------------------
function verify(req, ctx = {}) {
  const c = cfg(ctx);
  const method = String((req && req.method) || 'POST').toUpperCase();
  if (method === 'GET') {
    const q = (req && req.query) || {};
    if (!c.verifyToken) return { ok: false, status: 503, events: [], reason: 'ms_no_verify_token' };
    if (String(q['hub.mode'] || '') === 'subscribe' && safeEqual(String(q['hub.verify_token'] || ''), c.verifyToken)) return { ok: true, status: 200, events: [], challenge: String(q['hub.challenge'] || '') }; // N6
    return { ok: false, status: 403, events: [], reason: 'ms_bad_verify_token' };
  }
  if (!c.appSecret) return { ok: false, status: 503, events: [], reason: 'ms_not_configured' };
  const got = header(req, SIG_HEADER);
  if (!got.startsWith(SIG_PREFIX)) return { ok: false, status: 401, events: [], reason: 'ms_no_signature' };
  if (!safeEqual(got, SIG_PREFIX + hmacHex(c.appSecret, rawBodyOf(req)))) return { ok: false, status: 401, events: [], reason: 'ms_bad_signature' }; // N7
  const body = parsedBodyOf(req);
  if (!body || typeof body !== 'object') return { ok: false, status: 400, events: [], reason: 'ms_bad_body' };
  return { ok: true, status: 200, events: toEvents(body) };
}

/** Inbound payload -> normalized events (N8/N9). Echoes, deliveries and reads are ignored. */
function toEvents(body) {
  const out = [];
  for (const entry of Array.isArray(body.entry) ? body.entry : []) {
    for (const m of Array.isArray(entry.messaging) ? entry.messaging : []) {
      if (!m || (m.message && m.message.is_echo)) continue;
      const psid = String((m.sender && m.sender.id) || ''); // N12
      const at = Number.isFinite(Number(m.timestamp)) ? Number(m.timestamp) : Date.now();
      if (m.postback) {
        const payload = cleanText(m.postback.payload || m.postback.title || '', 200); // N9
        out.push({ channel: 'messenger', deliveryId: `ms:${String(m.postback.mid || `${psid}:${at}`)}`, externalId: psid, name: '', kind: 'postback', text: payload, payload, messageId: String(m.postback.mid || ''), at });
        continue;
      }
      if (!m.message || !m.message.mid) continue;
      const qr = m.message.quick_reply ? cleanText(m.message.quick_reply.payload || '', 200) : ''; // N3
      out.push({
        channel: 'messenger',
        deliveryId: `ms:${String(m.message.mid)}`, // N10
        externalId: psid,
        name: '',
        kind: qr ? 'postback' : 'message',
        text: cleanText(qr || m.message.text || '', 2000),
        payload: qr,
        messageId: String(m.message.mid),
        hasMedia: Array.isArray(m.message.attachments) && m.message.attachments.length > 0,
        at,
      });
    }
  }
  return out;
}

/** 24-hour standard messaging window (N11), same shape as the WhatsApp one. */
function windowState(lastInboundAt, now = Date.now()) {
  const last = Number(lastInboundAt);
  if (!Number.isFinite(last) || last <= 0) return { open: false, msLeft: 0 };
  const msLeft = last + WINDOW_MS - now;
  return { open: msLeft > 0, msLeft: Math.max(0, msLeft) };
}

// ---- send --------------------------------------------------------------------------------------
async function send({ to, text, media, buttons, lastInboundAt }, ctx = {}) {
  const c = requireConfig(ctx);
  const http = ctx.http;
  const now = Number(ctx.now) || Date.now();
  const psid = String(to || '');
  if (!/^[0-9]{1,32}$/.test(psid)) throw terminal('ms_bad_to', MSG.noTarget);
  if (!windowState(lastInboundAt, now).open) throw terminal('ms_window_closed', MSG.msWindowClosed); // N11

  const body = cleanText(text, 8 * MAX_TEXT);
  const item = Array.isArray(media) && media.length ? media[0] : null;
  if (!body && !item) throw terminal('ms_empty', MSG.emptyText);
  const url = `${GRAPH}${SEND_PATH}?access_token=${encodeURIComponent(c.pageToken)}`; // N1

  let lastId = '';
  let parts = 0;
  if (item) {
    lastId = await call(http, url, { recipient: { id: psid }, messaging_type: MESSAGING_TYPE, message: { attachment: { type: item.kind === 'video' ? 'video' : 'image', payload: { url: item.url, is_reusable: true } } } }); // N4
    parts += 1;
  }
  const chunks = splitText(body, MAX_TEXT);
  const qr = (Array.isArray(buttons) ? buttons : [])
    .filter((b) => b && b.label)
    .slice(0, MAX_QUICK_REPLIES)
    .map((b) => ({ content_type: 'text', title: String(b.label).slice(0, MAX_QR_TITLE), payload: String(b.value || b.label).slice(0, 1000) })); // N3
  for (const [i, chunk] of chunks.entries()) {
    const isLast = i === chunks.length - 1;
    lastId = await call(http, url, { recipient: { id: psid }, messaging_type: MESSAGING_TYPE, message: { text: chunk, ...(isLast && qr.length ? { quick_replies: qr } : {}) } }); // N2
    parts += 1;
  }
  return { ok: true, externalId: lastId, parts, mode: 'free_form' };
}

async function call(http, url, payload) {
  const r = await http.json('POST', url, { body: JSON.stringify(payload) });
  if (!r.ok || !r.json) throw msError(r, 'ms_send');
  const id = r.json.message_id || r.json.mid; // N2
  if (!id) throw terminal('ms_no_id');
  return String(id).slice(0, 120);
}

const ack = async () => ({ ok: true });

module.exports = {
  channel: 'messenger',
  label: 'Messenger',
  capabilities,
  configured,
  verify,
  send,
  ack,
  windowState,
  _internals: { GRAPH, GRAPH_VERSION, SEND_PATH, SIG_HEADER, MAX_TEXT, MAX_QUICK_REPLIES, MAX_QR_TITLE, WINDOW_MS, MESSAGING_TYPE, ERR_TOKEN, ERR_RATE, ERR_PERMISSION, toEvents },
};
