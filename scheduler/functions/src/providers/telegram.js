'use strict';
/**
 * Telegram publisher. This is the logic that used to live in the CRM page (`sendTelegram` in index.html),
 * moved to the server so a scheduled post is sent even when the CRM is closed - and so the bot token is
 * no longer kept in the browser's localStorage.
 *
 * The bot token is not an OAuth flow: the owner pastes it once (BotFather) and it is stored encrypted.
 *
 * UNVERIFIED (the sandbox had no access to core.telegram.org), though this is the best-known of the five:
 *  [ ] G1  Base: https://api.telegram.org/bot<TOKEN>/<method>
 *  [ ] G2  sendMessage {chat_id, text, disable_web_page_preview?} -> {ok:true, result:{message_id}}
 *  [ ] G3  sendPhoto {chat_id, photo:<public url>, caption}
 *  [ ] G4  sendVideo {chat_id, video:<public url>, caption}
 *  [ ] G5  getMe -> {ok:true, result:{username}} (used to validate the token at connect time)
 *  [ ] G6  Limits: text 4096 chars, caption 1024 chars
 *  [ ] G7  Failure: {ok:false, error_code, description, parameters:{retry_after}}; 429 -> retry_after seconds
 *  [ ] G8  401/403 -> the token was revoked or the bot was kicked from the channel
 */
const { PublishError, PUB, MSG, httpsError } = require('../errors');

// ---- UNVERIFIED TELEGRAM FACTS -----------------------------------------------------------------
const API = 'https://api.telegram.org'; // G1
const TOKEN_RE = /^\d{5,15}:[A-Za-z0-9_-]{20,60}$/; // BotFather token shape
const MAX_TEXT = 4096; // G6
const MAX_CAPTION = 1024; // G6
const M_MESSAGE = 'sendMessage'; // G2
const M_PHOTO = 'sendPhoto'; // G3
const M_VIDEO = 'sendVideo'; // G4
const M_GETME = 'getMe'; // G5

const endpoint = (token, method) => `${API}/bot${token}/${method}`;

function tgError(r, where) {
  const j = r.json || {};
  const code = Number(j.error_code || r.status); // G7
  if (code === 429) return new PublishError(`${where}_rate`, PUB.rateLimited, true);
  if (code === 401 || code === 403) return new PublishError(`${where}_${code}`, PUB.authExpired, false); // G8
  if (code >= 500) return new PublishError(`${where}_5xx`, PUB.transient, true);
  return new PublishError(`${where}_http${code}`, PUB.rejected, false);
}

/** Validates a pasted bot token against Telegram and returns the bot's username (G5). */
async function verifyBotToken({ http, botToken }) {
  if (typeof botToken !== 'string' || !TOKEN_RE.test(botToken)) throw httpsError('invalid-argument', MSG.badToken);
  const r = await http.json('GET', endpoint(botToken, M_GETME));
  if (!r.ok || !r.json || r.json.ok !== true || !r.json.result) throw httpsError('invalid-argument', MSG.badToken);
  return { username: String(r.json.result.username || '').slice(0, 120), botId: String(r.json.result.id || '') };
}

function validateTarget({ post, config }) {
  const text = String(post.text || '');
  const media = Array.isArray(post.media) ? post.media : [];
  if (!text && !media.length) throw httpsError('invalid-argument', MSG.emptyText);
  const cap = media.length ? MAX_CAPTION : MAX_TEXT;
  if (text.length > Math.min(cap, config.maxTextChars)) throw httpsError('invalid-argument', MSG.textTooLong);
  if (media.length > 1) throw httpsError('invalid-argument', 'טלגרם מקבל כאן קובץ מדיה אחד בלבד.');
}

async function publish({ post, account, token, media, http }) {
  const chatId = String(account.externalId || '');
  if (!chatId) throw new PublishError('tg_no_chat', PUB.notConfigured, false);
  const item = Array.isArray(media) && media.length ? media[0] : null;
  const text = String(post.text || '');

  let method = M_MESSAGE;
  let body = { chat_id: chatId, text: text.slice(0, MAX_TEXT) };
  if (item && item.kind === 'image') {
    method = M_PHOTO;
    body = { chat_id: chatId, photo: item.signedUrl, caption: text.slice(0, MAX_CAPTION) };
  } else if (item && item.kind === 'video') {
    method = M_VIDEO;
    body = { chat_id: chatId, video: item.signedUrl, caption: text.slice(0, MAX_CAPTION) };
  }

  const r = await http.json('POST', endpoint(token, method), { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok || !r.json || r.json.ok !== true || !r.json.result) throw tgError(r, 'tg_send');
  return { externalId: String(r.json.result.message_id || '').slice(0, 120), state: 'published', note: '' };
}

module.exports = {
  network: 'telegram',
  label: 'Telegram',
  needsMedia: false,
  mediaKinds: ['image', 'video'],
  nativeSchedule: null,
  secrets: [], // the bot token is the owner's, stored encrypted per account - not an app-wide secret
  validateTarget,
  publish,
  verifyBotToken,
  refresh: null,
  TOKEN_RE,
  _internals: { API, MAX_TEXT, MAX_CAPTION, M_MESSAGE, M_PHOTO, M_VIDEO, M_GETME },
};
