'use strict';
/**
 * Telegram channel. This is the one channel that works on day one: a bot token from BotFather, one
 * `setWebhook` call, and it is live. No approval from anyone.
 *
 * It implements the contract's channel interface (CONTRACT.md, "ממשק ערוץ אחד"):
 *   verify(req, ctx) -> { ok, status, events[] }
 *   send({to, text, media?, buttons?}, ctx) -> { ok, externalId }
 *   capabilities() -> { freeForm, templatesRequired, needsApproval }
 *
 * UNVERIFIED (the sandbox could not reach core.telegram.org: `api.telegram.org` did not resolve, and a
 * fetch of the Bot API page was refused by the proxy). Every assumption is a named constant here and a
 * row in BOT.md section 7. The same list numbers as scheduler/providers/telegram.js are reused where
 * the fact is the same, so correcting one place is enough to know what else to check.
 *  [ ] G1  Base URL: https://api.telegram.org/bot<TOKEN>/<method>
 *  [ ] G2  sendMessage {chat_id, text, reply_markup?} -> {ok:true, result:{message_id}}
 *  [ ] G3  sendPhoto {chat_id, photo:<public url>, caption}
 *  [ ] G4  sendVideo {chat_id, video:<public url>, caption}
 *  [ ] G6  Limits: text 4096 chars, caption 1024 chars
 *  [ ] G7  Failure body {ok:false, error_code, description, parameters:{retry_after}}; 429 -> retry_after
 *  [ ] G8  401/403 -> token revoked, or the user blocked the bot
 *  [ ] G9  setWebhook {url, secret_token, allowed_updates, drop_pending_updates}
 *  [ ] G10 Every webhook POST carries header `X-Telegram-Bot-Api-Secret-Token` equal to that secret_token
 *  [ ] G11 Update shape: {update_id, message:{message_id, date(seconds), chat:{id}, from:{first_name,last_name},
 *          text?, photo?[], caption?}} and {update_id, callback_query:{id, data, from, message:{chat:{id}}}}
 *  [ ] G12 Buttons: reply_markup {inline_keyboard:[[{text, callback_data}]]}, callback_data <= 64 BYTES
 *  [ ] G13 answerCallbackQuery {callback_query_id} must be called, or the button keeps spinning
 *  [ ] G14 update_id is unique per update and repeats only on a redelivery (what we dedupe on)
 */
const { MSG, terminal, transient, readSecret, safeEqual, header, parsedBodyOf, cleanText, splitText } = require('./common');

// ---- UNVERIFIED TELEGRAM FACTS -----------------------------------------------------------------
const API = 'https://api.telegram.org'; // G1
const TOKEN_RE = /^\d{5,15}:[A-Za-z0-9_-]{20,60}$/; // BotFather token shape
const MAX_TEXT = 4096; // G6
const MAX_CAPTION = 1024; // G6
const M_MESSAGE = 'sendMessage'; // G2
const M_PHOTO = 'sendPhoto'; // G3
const M_VIDEO = 'sendVideo'; // G4
const M_SET_WEBHOOK = 'setWebhook'; // G9
const M_ANSWER_CB = 'answerCallbackQuery'; // G13
const SECRET_HEADER = 'X-Telegram-Bot-Api-Secret-Token'; // G10
const MAX_CALLBACK_DATA_BYTES = 64; // G12
const MAX_BUTTONS = 8;
const ALLOWED_UPDATES = Object.freeze(['message', 'callback_query']); // G9

const endpoint = (token, method) => `${API}/bot${token}/${method}`;
const cfg = (ctx) => ({
  token: readSecret('TELEGRAM_BOT_TOKEN', ctx && ctx.secrets),
  webhookSecret: readSecret('TELEGRAM_WEBHOOK_SECRET', ctx && ctx.secrets),
});

const capabilities = () => ({ freeForm: true, templatesRequired: false, needsApproval: false, maxTextChars: MAX_TEXT, buttons: true, media: ['image', 'video'] });
const configured = (ctx) => {
  const c = cfg(ctx);
  return TOKEN_RE.test(c.token) && c.webhookSecret.length >= 16;
};

/** Hebrew error for the owner when the channel cannot be used at all. */
function requireConfig(ctx) {
  const c = cfg(ctx);
  if (!TOKEN_RE.test(c.token)) throw terminal('tg_not_configured', MSG.tgNotConfigured);
  return c;
}

function tgError(r, where) {
  const j = (r && r.json) || {};
  const code = Number(j.error_code || r.status); // G7
  if (code === 429) return transient(`${where}_rate`, MSG.rateLimited); // G7
  if (code === 401 || code === 403) return terminal(`${where}_${code}`, MSG.authExpired); // G8
  if (code >= 500) return transient(`${where}_5xx`);
  return terminal(`${where}_http${code}`);
}

/** Button value -> callback_data, capped at 64 BYTES (G12), not characters: Hebrew is 2 bytes a letter. */
function callbackData(value) {
  const s = String(value == null ? '' : value);
  let out = s;
  while (Buffer.byteLength(out, 'utf8') > MAX_CALLBACK_DATA_BYTES) out = out.slice(0, -1);
  return out;
}
const keyboard = (buttons) => {
  const list = (Array.isArray(buttons) ? buttons : []).filter((b) => b && b.label).slice(0, MAX_BUTTONS);
  if (!list.length) return undefined;
  return { inline_keyboard: list.map((b) => [{ text: String(b.label).slice(0, 64), callback_data: callbackData(b.value || b.label) }]) }; // G12
};

// ---- verify ------------------------------------------------------------------------------------
/**
 * Telegram does not sign the body. The protection is a shared secret we choose and give to
 * `setWebhook`, which Telegram then sends back in a header on every delivery (G10). Anything without
 * the exact secret is rejected with 401 and NOT processed - that is the whole webhook auth story.
 */
function verify(req, ctx = {}) {
  const c = cfg(ctx);
  if (!c.webhookSecret) return { ok: false, status: 503, events: [], reason: 'tg_no_webhook_secret' };
  const got = header(req, SECRET_HEADER);
  if (!got || !safeEqual(got, c.webhookSecret)) return { ok: false, status: 401, events: [], reason: 'tg_bad_secret' };
  const body = parsedBodyOf(req);
  if (!body || typeof body !== 'object') return { ok: false, status: 400, events: [], reason: 'tg_bad_body' };
  return { ok: true, status: 200, events: toEvents(body) };
}

const displayName = (from) => cleanText([from && from.first_name, from && from.last_name].filter(Boolean).join(' '), 80);

/** One Telegram update -> zero or one normalized bot events (G11). */
function toEvents(update) {
  const updateId = update && (update.update_id !== undefined && update.update_id !== null) ? String(update.update_id) : '';
  if (!updateId) return [];
  const deliveryId = `tg:${updateId}`; // G14
  const cb = update.callback_query;
  if (cb && cb.message && cb.message.chat) {
    return [
      {
        channel: 'telegram',
        deliveryId,
        externalId: String(cb.message.chat.id || ''),
        name: displayName(cb.from),
        kind: 'postback',
        text: cleanText(cb.data, 200),
        payload: cleanText(cb.data, 200),
        messageId: String(cb.id || ''),
        callbackQueryId: String(cb.id || ''),
        at: Date.now(),
      },
    ];
  }
  const m = update.message;
  if (m && m.chat) {
    const hasMedia = !!(m.photo || m.video || m.document || m.voice || m.audio);
    return [
      {
        channel: 'telegram',
        deliveryId,
        externalId: String(m.chat.id || ''),
        name: displayName(m.from),
        kind: 'message',
        text: cleanText(m.text || m.caption || '', 2000),
        payload: '',
        messageId: String(m.message_id || ''),
        hasMedia,
        at: Number.isFinite(Number(m.date)) ? Number(m.date) * 1000 : Date.now(),
      },
    ];
  }
  return [{ channel: 'telegram', deliveryId, externalId: '', kind: 'other', text: '', at: Date.now() }];
}

// ---- send --------------------------------------------------------------------------------------
/**
 * Sends one outbound message. Long text is split (G6) and sent as several messages in order; the
 * buttons ride on the LAST part, so the visitor sees the full answer before the choices.
 * Returns the externalId of the last message, which is what the conversation stores.
 */
async function send({ to, text, media, buttons }, ctx = {}) {
  const c = requireConfig(ctx);
  const http = ctx.http;
  const chatId = String(to || '');
  if (!chatId) throw terminal('tg_no_chat', MSG.noTarget);
  const body = cleanText(text, 8 * MAX_TEXT);
  const item = Array.isArray(media) && media.length ? media[0] : null;
  if (!body && !item) throw terminal('tg_empty', MSG.emptyText);

  const kb = keyboard(buttons);
  let lastId = '';
  let parts = 0;

  if (item) {
    // Media goes in one call with the text as its caption (G3/G4). Caption limit is tighter (G6), so
    // anything longer is sent as plain follow-up messages.
    const method = item.kind === 'video' ? M_VIDEO : M_PHOTO;
    const caption = body.slice(0, MAX_CAPTION);
    const payload = { chat_id: chatId, caption };
    payload[item.kind === 'video' ? 'video' : 'photo'] = item.url;
    const overflow = body.slice(caption.length).trim();
    const tail = splitText(overflow, MAX_TEXT);
    // The buttons ride on the last call only, so the visitor reads everything before choosing.
    lastId = await call(http, c.token, method, !tail.length && kb ? { ...payload, reply_markup: kb } : payload);
    parts += 1;
    for (const [i, chunk] of tail.entries()) {
      const isLast = i === tail.length - 1;
      lastId = await call(http, c.token, M_MESSAGE, { chat_id: chatId, text: chunk, ...(isLast && kb ? { reply_markup: kb } : {}) });
      parts += 1;
    }
    return { ok: true, externalId: lastId, parts };
  }

  const chunks = splitText(body, MAX_TEXT);
  for (const [i, chunk] of chunks.entries()) {
    const isLast = i === chunks.length - 1;
    lastId = await call(http, c.token, M_MESSAGE, { chat_id: chatId, text: chunk, disable_web_page_preview: true, ...(isLast && kb ? { reply_markup: kb } : {}) });
    parts += 1;
  }
  return { ok: true, externalId: lastId, parts };
}

async function call(http, token, method, payload) {
  const r = await http.json('POST', endpoint(token, method), { body: JSON.stringify(payload) });
  if (!r.ok || !r.json || r.json.ok !== true || !r.json.result) throw tgError(r, 'tg_' + method);
  return String(r.json.result.message_id || '').slice(0, 120); // G2
}

/** Stops the spinner on an inline button (G13). A failure here is cosmetic, so it never throws. */
async function ack(event, ctx = {}) {
  if (!event || !event.callbackQueryId) return { ok: false };
  const c = cfg(ctx);
  if (!TOKEN_RE.test(c.token) || !ctx.http) return { ok: false };
  try {
    await ctx.http.json('POST', endpoint(c.token, M_ANSWER_CB), { body: JSON.stringify({ callback_query_id: event.callbackQueryId }) });
    return { ok: true };
  } catch (_) {
    return { ok: false };
  }
}

/**
 * Registers the webhook (G9). Not wired to a callable: the owner runs the curl in BOT.md section 2.
 * Kept here so the URL and parameters live next to the facts they depend on.
 */
function setWebhookRequest({ url, ctx = {} }) {
  const c = requireConfig(ctx);
  return {
    method: 'POST',
    url: endpoint(c.token, M_SET_WEBHOOK),
    body: { url, secret_token: c.webhookSecret, allowed_updates: ALLOWED_UPDATES, drop_pending_updates: true },
  };
}

module.exports = {
  channel: 'telegram',
  label: 'Telegram',
  capabilities,
  configured,
  verify,
  send,
  ack,
  setWebhookRequest,
  _internals: { API, MAX_TEXT, MAX_CAPTION, SECRET_HEADER, TOKEN_RE, MAX_CALLBACK_DATA_BYTES, ALLOWED_UPDATES, toEvents, keyboard, callbackData, M_MESSAGE, M_PHOTO, M_VIDEO, M_ANSWER_CB, M_SET_WEBHOOK },
};
