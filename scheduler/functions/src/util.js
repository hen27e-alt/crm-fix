'use strict';
const crypto = require('node:crypto');

/** Constant-time string equality that is safe for different lengths. */
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const key = crypto.randomBytes(32);
  const ha = crypto.createHmac('sha256', key).update(a).digest();
  const hb = crypto.createHmac('sha256', key).update(b).digest();
  return crypto.timingSafeEqual(ha, hb) && a.length === b.length;
}

/** Trim, drop control chars and bidi overrides, cap length. Keeps newlines (post text needs them). */
function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  const s = value
    // eslint-disable-next-line no-control-regex
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‎‏‪-‮]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
  return s.length > max ? s.slice(0, max) : s;
}

/** Short stable pseudonym for logs (never log a raw uid next to other data). */
function logId(value) {
  if (typeof value !== 'string' || !value) return '-';
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 10);
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const isId = (v) => typeof v === 'string' && ID_RE.test(v);
const randomId = (bytes = 15) => crypto.randomBytes(bytes).toString('base64url').slice(0, 20);
const randomToken = () => crypto.randomBytes(32).toString('base64url');

function isHttpsUrl(s) {
  if (typeof s !== 'string' || s.length > 2048) return false;
  try {
    return new URL(s).protocol === 'https:';
  } catch (_) {
    return false;
  }
}

/** true when the host equals `suffix` or is a subdomain of it. */
function hostOk(url, suffix) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === suffix || h.endsWith('.' + suffix);
  } catch (_) {
    return false;
  }
}

/** Milliseconds from a value that may be a number, a Date or a Firestore Timestamp. */
function toMillis(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v instanceof Date) return v.getTime();
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v._seconds === 'number') return v._seconds * 1000;
  return null;
}

/** Stable idempotency key for one (post, account) pair. */
function idemKey(postId, accountId) {
  return `${postId}__${accountId}`;
}

/** application/x-www-form-urlencoded body from a flat object (skips undefined/null). */
function formBody(obj) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(obj || {})) if (v !== undefined && v !== null) p.set(k, String(v));
  return p.toString();
}

module.exports = { safeEqual, cleanText, logId, isId, randomId, randomToken, isHttpsUrl, hostOk, toMillis, idemKey, formBody, ID_RE };
