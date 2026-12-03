'use strict';
/**
 * Shared internals for the three messaging channels (and the on-site `web` channel).
 *
 * Why this file exists: `channels/index.js` is the registry and is required BY nothing that the
 * adapters require, so shared helpers cannot live there without a circular require. Everything here
 * is owned by the bot/channels engineer together with the adapters.
 *
 * Rules kept here, not repeated in each adapter:
 *  - one HTTP layer, injectable, so no test ever reaches a real API (same idea as scheduler/src/http.js);
 *  - Hebrew, user-safe messages only (no token, no internals, no stack);
 *  - no PII in logs: `logId()` pseudonymises, `scrub()` drops forbidden field names;
 *  - signature checks are constant-time.
 */
const crypto = require('node:crypto');

// ---- Hebrew messages the owner / visitor may see ------------------------------------------------
const MSG = Object.freeze({
  // channel configuration
  tgNotConfigured: 'טלגרם אינו מוגדר בשרת: חסר טוקן הבוט. ראו BOT.md סעיף 2.',
  waNotConfigured: 'וואטסאפ אינו מוגדר בשרת. כדי להפעיל אותו צריך חשבון WhatsApp Business ואישור של Meta — ראו BOT.md סעיף 4. עד אז הערוץ כבוי ואי אפשר לשלוח דרכו הודעות.',
  msNotConfigured: 'מסנג\'ר אינו מוגדר בשרת. צריך דף פייסבוק והרשאת pages_messaging מאושרת של Meta — ראו BOT.md סעיף 5. עד אז הערוץ כבוי.',
  waTemplateRequired: 'עברו יותר מ-24 שעות מההודעה האחרונה של הלקוח, ולכן וואטסאפ מרשה לשלוח רק תבנית מאושרת. בחרו תבנית מאושרת, או בקשו מהלקוח לכתוב הודעה חדשה.',
  waTemplateUnknown: 'התבנית הזו אינה מוגדרת בשרת. הוסיפו אותה לרשימת התבניות המאושרות (BOT.md סעיף 4).',
  msWindowClosed: 'עברו יותר מ-24 שעות מההודעה האחרונה של הלקוח. מסנג\'ר אינו מרשה מענה חופשי אחרי החלון הזה.',
  // generic
  badRequest: 'הבקשה אינה תקינה.',
  unknownChannel: 'ערוץ ההודעות אינו מוכר.',
  emptyText: 'אין תוכן לשליחה.',
  noTarget: 'אין למי לשלוח: לשיחה חסר מזהה נמען.',
  network: 'ערוץ ההודעות לא הגיב. נסו שוב.',
  rejected: 'ערוץ ההודעות דחה את ההודעה.',
  rateLimited: 'יותר מדי הודעות בזמן קצר. נסו שוב בעוד רגע.',
  authExpired: 'ההרשאה לערוץ פגה או בוטלה. חדשו את הטוקן בשרת.',
  notOwner: 'הפעולה הזו מיועדת לבעלים בלבד.',
  convNotFound: 'השיחה לא נמצאה.',
  unauthenticated: 'יש להתחבר כדי להמשיך.',
  internal: 'אירעה שגיאה. נסו שוב מאוחר יותר.',
});

/**
 * Error thrown by a channel adapter or by the bot engine.
 *  code       short machine code, safe to log (never a token, never message text)
 *  hebrew     what the owner / visitor is shown
 *  retryable  true -> worth retrying (network, 429, 5xx)
 */
class ChannelError extends Error {
  constructor(code, hebrew, retryable) {
    super(code);
    this.name = 'ChannelError';
    this.code = String(code).slice(0, 60);
    this.hebrew = hebrew || MSG.internal;
    this.retryable = retryable === true;
  }
}
const terminal = (code, hebrew) => new ChannelError(code, hebrew || MSG.rejected, false);
const transient = (code, hebrew) => new ChannelError(code, hebrew || MSG.network, true);

/**
 * HttpsError for the callables. firebase-functions is required lazily so the unit tests run with no
 * node_modules in suite/functions (and so requiring an adapter never boots the Functions runtime).
 */
function httpsError(code, message) {
  try {
    const { HttpsError } = require('firebase-functions/v2/https');
    return new HttpsError(code, message);
  } catch (_) {
    const e = new Error(message);
    e.name = 'HttpsError';
    e.code = code;
    e.httpErrorCode = { status: code };
    return e;
  }
}

// ---- secrets ------------------------------------------------------------------------------------
/**
 * Secret names every channel may need. `index.js` (not ours) declares them on the functions it wires;
 * BOT.md lists what each one is and which channel stops working without it.
 */
const SECRET_NAMES = Object.freeze([
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_WEBHOOK_SECRET',
  'WHATSAPP_TOKEN',
  'WHATSAPP_PHONE_NUMBER_ID',
  'WHATSAPP_APP_SECRET',
  'WHATSAPP_VERIFY_TOKEN',
  'MESSENGER_PAGE_TOKEN',
  'MESSENGER_APP_SECRET',
  'MESSENGER_VERIFY_TOKEN',
  'BOT_MODEL_API_KEY',
]);

const _handles = new Map();
/** defineSecret handles for index.js: `channels.secrets()` -> [SecretParam]. Empty outside Functions. */
function secretHandles() {
  try {
    const { defineSecret } = require('firebase-functions/params');
    return SECRET_NAMES.map((n) => {
      if (!_handles.has(n)) _handles.set(n, defineSecret(n));
      return _handles.get(n);
    });
  } catch (_) {
    return [];
  }
}

/**
 * Reads one secret. Order: an explicit value injected by the caller (tests, and index.js if it wants
 * to pass config), then the defineSecret handle, then process.env (how v2 exposes a declared secret).
 * Returns '' when it is not configured - adapters turn that into a Hebrew "not configured" refusal.
 */
function readSecret(name, injected) {
  if (injected && typeof injected[name] === 'string' && injected[name]) return injected[name];
  const h = _handles.get(name);
  if (h) {
    try {
      const v = h.value();
      if (v) return String(v);
    } catch (_) {
      /* not available outside a function with this secret declared */
    }
  }
  return process.env[name] ? String(process.env[name]) : '';
}

// ---- HTTP (the only place that talks to the outside world) --------------------------------------
const DEFAULT_TIMEOUT_MS = 15000;

function createHttp(opts = {}) {
  const fetchImpl = opts.fetchImpl || ((...a) => fetch(...a));
  async function raw(method, url, { headers = {}, body, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    let res;
    try {
      res = await fetchImpl(url, { method, headers, body, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
    } catch (e) {
      throw transient(e && e.name === 'TimeoutError' ? 'timeout' : 'network');
    }
    let text = '';
    try {
      text = await res.text();
    } catch (_) {
      /* empty body */
    }
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch (_) {
        /* not JSON */
      }
    }
    return { status: res.status, ok: res.status >= 200 && res.status < 300, json, text: text.slice(0, 500) };
  }
  const json = (method, url, o = {}) => raw(method, url, { ...o, headers: { Accept: 'application/json', ...(o.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(o.headers || {}) } });
  return { raw, json, DEFAULT_TIMEOUT_MS };
}

// ---- crypto / signatures ------------------------------------------------------------------------
/** Constant-time equality, safe for different lengths. */
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const key = crypto.randomBytes(32);
  const ha = crypto.createHmac('sha256', key).update(a).digest();
  const hb = crypto.createHmac('sha256', key).update(b).digest();
  return crypto.timingSafeEqual(ha, hb) && a.length === b.length;
}
const hmacHex = (secret, buf) => crypto.createHmac('sha256', secret).update(buf).digest('hex');
/**
 * Milliseconds from a value that may be a number, a Date or a Firestore Timestamp. The suite stores
 * times as Timestamps (that is what `leads.js` writes and what `metrics.js` queries against), so
 * anything read back out of Firestore goes through this before it is compared.
 */
function toMillis(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v instanceof Date) return v.getTime();
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v._seconds === 'number') return v._seconds * 1000;
  return null;
}
/** A stored timestamp. The admin SDK turns a Date into a Firestore Timestamp. */
const ts = (ms) => new Date(Number(ms) || Date.now());

/** Short stable pseudonym for logs. Never log a raw chat id, phone or uid. */
const logId = (v) => (typeof v === 'string' && v ? crypto.createHash('sha256').update(v).digest('hex').slice(0, 10) : '-');
const randomId = (bytes = 15) => crypto.randomBytes(bytes).toString('base64url').slice(0, 20);

/**
 * The raw request bytes, which is what a signature is computed over. Firebase's onRequest gives
 * `rawBody`; Express JSON parsing alone would re-serialise and break the HMAC.
 */
function rawBodyOf(req) {
  if (!req) return Buffer.alloc(0);
  if (Buffer.isBuffer(req.rawBody)) return req.rawBody;
  if (typeof req.rawBody === 'string') return Buffer.from(req.rawBody, 'utf8');
  if (typeof req.body === 'string') return Buffer.from(req.body, 'utf8');
  if (req.body && typeof req.body === 'object') return Buffer.from(JSON.stringify(req.body), 'utf8');
  return Buffer.alloc(0);
}
const parsedBodyOf = (req) => {
  if (req && req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  try {
    return JSON.parse(rawBodyOf(req).toString('utf8') || '{}');
  } catch (_) {
    return null;
  }
};
/** Case-insensitive header read that works for both Express and a plain object. */
function header(req, name) {
  if (!req) return '';
  if (typeof req.get === 'function') {
    const v = req.get(name);
    if (v) return String(v);
  }
  const h = req.headers || {};
  const k = String(name).toLowerCase();
  for (const [key, val] of Object.entries(h)) if (String(key).toLowerCase() === k) return Array.isArray(val) ? String(val[0]) : String(val || '');
  return '';
}

// ---- text ---------------------------------------------------------------------------------------
/** Trim, drop control chars and bidi overrides, cap length. Keeps newlines. */
function cleanText(value, max = 4000) {
  if (typeof value !== 'string') return '';
  const s = value
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‎‏‪-‮]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
  return s.length > max ? s.slice(0, max) : s;
}

/**
 * Splits a long message into chunks of at most `max` characters, preferring a paragraph break, then a
 * line break, then a space - so a Hebrew sentence is not cut in the middle. A single word longer than
 * `max` (a pasted URL) is hard-cut, because the alternative is dropping it.
 */
function splitText(text, max) {
  const s = String(text == null ? '' : text);
  const limit = Math.max(1, Number(max) || 1);
  if (s.length <= limit) return s ? [s] : [];
  const out = [];
  let rest = s;
  while (rest.length > limit) {
    const window = rest.slice(0, limit + 1);
    let cut = -1;
    for (const sep of ['\n\n', '\n', ' ']) {
      const i = window.lastIndexOf(sep);
      if (i > 0) {
        cut = i;
        break;
      }
    }
    if (cut <= 0) cut = limit;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).replace(/^[ \n]+/, '');
  }
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

// ---- rate limiting ------------------------------------------------------------------------------
/**
 * Fixed-window limiter, per instance and in memory. It is a brake on one chatty sender, not a global
 * quota: a second function instance has its own counters. That is stated plainly in BOT.md.
 */
function createRateLimiter({ max = 12, windowMs = 60000, maxKeys = 5000 } = {}) {
  const hits = new Map(); // key -> {count, until}
  return {
    check(key, now = Date.now()) {
      const k = String(key || '-');
      const e = hits.get(k);
      if (!e || e.until <= now) {
        if (hits.size >= maxKeys) for (const [kk, vv] of hits) if (vv.until <= now) hits.delete(kk);
        hits.set(k, { count: 1, until: now + windowMs });
        return { ok: true, remaining: max - 1, retryAfterMs: 0 };
      }
      if (e.count >= max) return { ok: false, remaining: 0, retryAfterMs: e.until - now };
      e.count += 1;
      return { ok: true, remaining: max - e.count, retryAfterMs: 0 };
    },
    _size: () => hits.size,
  };
}

// ---- logging ------------------------------------------------------------------------------------
const FORBIDDEN_KEYS = /(key|secret|token|password|authorization|hash|email|phone|name|card|cvv|signature|text|message|body|content|address)/i;
/** Drops forbidden field names and nested objects, so a request body can never be logged by accident. */
function scrub(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) {
    if (FORBIDDEN_KEYS.test(k)) continue;
    if (typeof v === 'string') out[k] = v.length > 120 ? v.slice(0, 120) + '…' : v;
    else if (typeof v === 'number' || typeof v === 'boolean' || v === null) out[k] = v;
  }
  return out;
}
/** Logger used when the caller injects none. Lazy firebase-functions, console fallback. */
function defaultLog() {
  let logger = null;
  try {
    logger = require('firebase-functions').logger;
  } catch (_) {
    /* outside Functions */
  }
  const emit = (severity) => (message, fields) => {
    const entry = { severity, message, ...scrub(fields) };
    if (logger && typeof logger.write === 'function') logger.write(entry);
    else if (process.env.BOT_TEST_SILENT !== '1') console.log(JSON.stringify(entry));
  };
  return { info: emit('INFO'), warn: emit('WARNING'), error: emit('ERROR') };
}

module.exports = {
  MSG,
  ChannelError,
  terminal,
  transient,
  httpsError,
  SECRET_NAMES,
  secretHandles,
  readSecret,
  createHttp,
  safeEqual,
  hmacHex,
  toMillis,
  ts,
  logId,
  randomId,
  rawBodyOf,
  parsedBodyOf,
  header,
  cleanText,
  splitText,
  createRateLimiter,
  scrub,
  defaultLog,
  DEFAULT_TIMEOUT_MS,
};
