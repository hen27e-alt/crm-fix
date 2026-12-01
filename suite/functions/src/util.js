'use strict';
const crypto = require('node:crypto');

/** Trim, drop control chars and bidi overrides, collapse blanks, cap length. Newlines survive. */
function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  const s = value
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‎‏‪-‮⁦-⁩]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return s.length > max ? s.slice(0, max) : s;
}

/** Single-line variant: a name, an email or a field label never contains a newline. */
const cleanLine = (value, max) => cleanText(value, max).replace(/\n+/g, ' ').trim();

/** Short stable pseudonym for logs. NEVER log a raw uid, IP, email or phone. */
function logId(value) {
  if (typeof value !== 'string' || !value) return '-';
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 10);
}

/** Keyed one-way hash, for dedupe and per-IP counters. The salt keeps it un-reversible. */
function keyedHash(salt, ...parts) {
  return crypto.createHmac('sha256', String(salt || 'suite')).update(parts.map((p) => String(p == null ? '' : p)).join('\u0000')).digest('hex').slice(0, 32);
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const isId = (v) => typeof v === 'string' && ID_RE.test(v);
const randomId = (bytes = 15) => crypto.randomBytes(bytes).toString('base64url').slice(0, 20);

/** Milliseconds from a number, Date or Firestore Timestamp. */
function toMillis(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v instanceof Date) return v.getTime();
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v._seconds === 'number') return v._seconds * 1000;
  if (typeof v.seconds === 'number') return v.seconds * 1000;
  return null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDateKey = (s) => typeof s === 'string' && DATE_RE.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z'));

/**
 * The YYYY-MM-DD key of a moment in a named time zone (metrics are "per day" in the owner's day,
 * not in UTC). Uses Intl, which Node 22 ships with full ICU.
 */
function dateKey(ms, timeZone) {
  const d = new Date(ms);
  try {
    const f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    return f.format(d); // en-CA formats as YYYY-MM-DD
  } catch (_) {
    return d.toISOString().slice(0, 10);
  }
}

/** Inclusive list of YYYY-MM-DD keys from `from` to `to`. Returns [] when the range is backwards. */
function dateRange(from, to, maxDays = 400) {
  if (!isDateKey(from) || !isDateKey(to)) return [];
  const out = [];
  let t = Date.parse(from + 'T00:00:00Z');
  const end = Date.parse(to + 'T00:00:00Z');
  if (end < t) return [];
  while (t <= end && out.length < maxDays) {
    out.push(new Date(t).toISOString().slice(0, 10));
    t += 86400000;
  }
  return out;
}

/** The date key `n` days before `dayKey`. */
function shiftDay(dayKey, n) {
  if (!isDateKey(dayKey)) return dayKey;
  return new Date(Date.parse(dayKey + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
}

/** Client IP from an onRequest: the left-most hop of X-Forwarded-For, else the socket. */
function clientIp(req) {
  const xff = req && req.headers ? req.headers['x-forwarded-for'] : '';
  const first = String(xff || '').split(',')[0].trim();
  if (first) return first.slice(0, 60);
  const ip = (req && (req.ip || (req.socket && req.socket.remoteAddress))) || '';
  return String(ip).slice(0, 60);
}

const median = (nums) => {
  const a = nums.filter((n) => typeof n === 'number' && Number.isFinite(n)).sort((x, y) => x - y);
  if (!a.length) return null;
  const mid = a.length >> 1;
  return a.length % 2 ? a[mid] : Math.round((a[mid - 1] + a[mid]) / 2);
};

module.exports = { cleanText, cleanLine, logId, keyedHash, isId, randomId, toMillis, isDateKey, dateKey, dateRange, shiftDay, clientIp, median, ID_RE };
