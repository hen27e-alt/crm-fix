'use strict';
/**
 * Public lead intake + the owner's inbox.
 *
 * Everything here is pure or takes Firestore / the clock as an argument, so the unit tests drive it
 * with a fake (test/leads.test.js). The two entrypoints in index.js (the callable `submitLead` and the
 * plain-form `leadForm` onRequest) both end up in `submitLeadCore`, so there is ONE set of rules.
 *
 * Order of checks, cheapest first:
 *   1. honeypot          (free, and silent: a bot gets a 200-looking answer)
 *   2. shape + length    (pure)
 *   3. spam heuristics   (pure)
 *   4. rate limits       (one transaction, per IP and per site, hour and day)
 *   5. dedupe            (same person, same site, inside a short window)
 *   6. write leads/{id}  (server only; the rules let no client near it)
 *
 * PII: a name, phone, email or message is NEVER logged. The IP is never stored — only a keyed hash,
 * which is enough for a counter and useless to anyone who reads the database.
 */
const { MSG, DROP, LeadError } = require('./errors');
const { cleanText, cleanLine, keyedHash, randomId, toMillis, isId, dateKey } = require('./util');

const SOURCES = Object.freeze(['form', 'chat', 'fb_lead', 'whatsapp', 'telegram', 'messenger']);
const STATUSES = Object.freeze(['new', 'open', 'won', 'lost', 'spam']);
const UTM_KEYS = Object.freeze(['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid', 'ref']);
/** Field names the widget may send as the well-known ones; anything else goes into `fields`. */
const KNOWN = Object.freeze(['name', 'phone', 'email', 'message']);
/** The honeypot input the widget renders and hides. A human never fills it. */
const HONEYPOT_FIELDS = Object.freeze(['_hp', 'website_url', 'company_url']);

const EMAIL_RE = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const PHONE_SHAPE_RE = /^\+?[\d٠-٩ ()./-]{8,25}$/;
const FIELD_KEY_RE = /^[A-Za-z0-9_-]{1,40}$/;
const LINK_RE = /(https?:\/\/|www\.)/gi;
const BBCODE_RE = /\[\/?(url|link|b|i)\b|<\s*a\s|<\s*script/i;
/** Words that only ever show up in the mass-mailed "we can rank your site" kind of message. */
const SPAM_WORDS = Object.freeze([
  'viagra', 'cialis', 'casino', 'crypto investment', 'bitcoin profit', 'forex signals',
  'seo services', 'seo audit', 'backlinks', 'guest post', 'link building', 'rank #1',
  'binary options', 'loan offer', 'make money fast', 'adult dating', 'escort',
  'הלוואה מיידית', 'קידום אתרים בזול', 'קישורים נכנסים',
]);

const digitsOf = (s) => String(s || '').replace(/[^\d]/g, '');

/** E.164-ish normalisation, Israel-aware: 05x -> +9725x. Used for dedupe and click-to-call. */
function normalizePhone(raw) {
  const s = String(raw || '').trim();
  if (!PHONE_SHAPE_RE.test(s)) return '';
  let d = digitsOf(s);
  const plus = s.trim().startsWith('+') || d.startsWith('00');
  if (d.startsWith('00')) d = d.slice(2);
  if (!plus && d.startsWith('0')) d = '972' + d.slice(1);
  if (d.length < 9 || d.length > 15) return '';
  return '+' + d;
}

function normalizeEmail(raw) {
  const s = cleanLine(raw, 254).toLowerCase();
  if (!s || s.length > 254 || s.includes('..') || !EMAIL_RE.test(s)) return '';
  return s;
}

/** Keeps only origin + path + the UTM-ish query of a page URL. Never stores a fragment. */
function normalizePageUrl(raw) {
  const s = cleanLine(raw, 500);
  if (!s) return '';
  let u;
  try {
    u = new URL(s);
  } catch (_) {
    return '';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
  const q = new URLSearchParams();
  for (const k of UTM_KEYS) if (u.searchParams.has(k)) q.set(k, cleanLine(u.searchParams.get(k), 80));
  const qs = q.toString();
  return (u.origin + u.pathname).slice(0, 300) + (qs ? '?' + qs : '');
}

/** UTM from the explicit object and, as a fallback, from the page URL's own query string. */
function collectUtm(raw, pageUrl) {
  const out = {};
  const src = raw && typeof raw === 'object' ? raw : {};
  for (const k of UTM_KEYS) {
    const v = cleanLine(src[k], 80);
    if (v) out[k] = v;
  }
  if (pageUrl) {
    try {
      const sp = new URL(pageUrl).searchParams;
      for (const k of UTM_KEYS) if (!out[k] && sp.get(k)) out[k] = cleanLine(sp.get(k), 80);
    } catch (_) {
      /* a page URL that does not parse simply adds nothing */
    }
  }
  return out;
}

/**
 * Pure spam heuristics. Returns { spam, signals[] }.
 * Deliberately conservative: a real customer who pastes one link is NOT spam.
 */
function spamCheck({ name = '', message = '', fields = {} }) {
  const signals = [];
  const text = `${message}\n${Object.values(fields).join('\n')}`;
  const links = (text.match(LINK_RE) || []).length;
  if (links > 2) signals.push('many_links');
  if (LINK_RE.test(String(name))) signals.push('link_in_name');
  LINK_RE.lastIndex = 0;
  if (BBCODE_RE.test(text) || BBCODE_RE.test(String(name))) signals.push('markup');
  const low = text.toLowerCase();
  if (SPAM_WORDS.some((w) => low.includes(w))) signals.push('blockword');
  if (/(.)\1{19,}/.test(text)) signals.push('char_run');
  // A message that is one long word with no spaces is a machine, not a person.
  if (message.length > 120 && !/\s/.test(message)) signals.push('no_spaces');
  return { spam: signals.length > 0, signals };
}

/**
 * Validates and normalises one submission. Pure: no clock, no database.
 * Throws LeadError with a Hebrew message; `drop` says which rule fired.
 */
function normalizeLeadInput(raw, config) {
  const lim = config.lead;
  const d = raw && typeof raw === 'object' ? raw : {};

  for (const hp of HONEYPOT_FIELDS) if (cleanLine(d[hp], 200)) throw new LeadError(DROP.honeypot, MSG.leadRejected);

  const source = SOURCES.includes(d.source) ? d.source : 'form';
  const siteId = isId(d.siteId) ? d.siteId : config.siteId;
  const name = cleanLine(d.name, lim.maxFieldChars);
  const email = normalizeEmail(d.email);
  const phone = normalizePhone(d.phone);
  const message = cleanText(d.message, lim.maxMessageChars + 1);

  if (typeof d.email === 'string' && d.email.trim() && !email) throw new LeadError(DROP.invalid, MSG.badEmail);
  if (typeof d.phone === 'string' && d.phone.trim() && !phone) throw new LeadError(DROP.invalid, MSG.badPhone);
  if (!email && !phone) throw new LeadError(DROP.invalid, MSG.needContact);
  if (name && name.length < 2) throw new LeadError(DROP.invalid, MSG.badName);
  if (message.length > lim.maxMessageChars) throw new LeadError(DROP.invalid, MSG.messageTooLong);

  // Extra fields: a closed count, a closed key shape, a hard length cap each.
  const fields = {};
  const rawFields = d.fields && typeof d.fields === 'object' && !Array.isArray(d.fields) ? d.fields : {};
  const keys = Object.keys(rawFields).filter((k) => !KNOWN.includes(k) && !HONEYPOT_FIELDS.includes(k) && FIELD_KEY_RE.test(k));
  if (Object.keys(rawFields).length > lim.maxFields) throw new LeadError(DROP.invalid, MSG.tooManyFields);
  for (const k of keys.slice(0, lim.maxFields)) {
    const v = rawFields[k];
    if (v === null || v === undefined || typeof v === 'object') continue;
    if (typeof v === 'string' && v.length > lim.maxFieldChars * 4) throw new LeadError(DROP.invalid, MSG.tooLong);
    const clean = cleanText(String(v), lim.maxFieldChars);
    if (clean) fields[k] = clean;
  }

  const pageUrl = normalizePageUrl(d.pageUrl);
  const utm = collectUtm(d.utm, pageUrl);

  const { spam, signals } = spamCheck({ name, message, fields });
  if (spam) throw new LeadError(DROP.spam, MSG.leadRejected);

  return { source, siteId, name, email, phone, message, fields, pageUrl, utm, spamSignals: signals };
}

/* -------------------------------------------------------------------------- *
 * Rate limiting: plain Firestore counters, one document per (subject, window).
 * -------------------------------------------------------------------------- */

const hourKey = (ms) => new Date(ms).toISOString().slice(0, 13); // YYYY-MM-DDTHH
const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);

/** The four buckets one submission is counted in. */
function rateBuckets({ ipHash, siteId, nowMs, limits }) {
  return [
    { id: `ip-h-${ipHash}-${hourKey(nowMs)}`, max: limits.perIpPerHour, drop: DROP.rateIp, ttlMs: 2 * 3600e3 },
    { id: `ip-d-${ipHash}-${dayKey(nowMs)}`, max: limits.perIpPerDay, drop: DROP.rateIp, ttlMs: 2 * 86400e3 },
    { id: `site-h-${siteId}-${hourKey(nowMs)}`, max: limits.perSitePerHour, drop: DROP.rateSite, ttlMs: 2 * 3600e3 },
    { id: `site-d-${siteId}-${dayKey(nowMs)}`, max: limits.perSitePerDay, drop: DROP.rateSite, ttlMs: 2 * 86400e3 },
  ];
}

/* -------------------------------------------------------------------------- *
 * The write path
 * -------------------------------------------------------------------------- */

/**
 * submitLeadCore — validate, count, dedupe and store. One transaction does the counting, the dedupe
 * reservation and the lead write, so two simultaneous posts cannot both get through.
 *
 * @returns {{ leadId: string, duplicate: boolean, created: boolean }}
 */
async function submitLeadCore({ db, data, ip = '', nowMs = Date.now(), config, hashSalt = 'suite', log = null, onCreated = null }) {
  const lead = normalizeLeadInput(data, config);
  const limits = config.lead;
  const ipHash = keyedHash(hashSalt, 'ip', ip || 'unknown');
  const buckets = rateBuckets({ ipHash, siteId: lead.siteId, nowMs, limits });
  // Dedupe identity: the same site + the same phone (or email) is the same person.
  const identity = lead.phone || lead.email;
  const dedupeId = keyedHash(hashSalt, 'dedupe', lead.siteId, identity);
  const leadId = randomId();

  const result = await db.runTransaction(async (tx) => {
    const bucketSnaps = [];
    for (const b of buckets) bucketSnaps.push(await tx.get(db.collection('rateLimits').doc(b.id)));
    for (let i = 0; i < buckets.length; i++) {
      const n = (bucketSnaps[i].exists && Number(bucketSnaps[i].data().n)) || 0;
      if (n >= buckets[i].max) throw new LeadError(buckets[i].drop, MSG.rateLimited, 429);
    }

    const dedupeRef = db.collection('leadDedupe').doc(dedupeId);
    const dedupeSnap = await tx.get(dedupeRef);
    const prev = dedupeSnap.exists ? dedupeSnap.data() : null;
    const prevAt = prev ? toMillis(prev.at) : null;
    const withinWindow = prevAt !== null && nowMs - prevAt < limits.dedupeMinutes * 60e3;

    // Counters move even for a duplicate: a loop that resubmits must still hit the ceiling.
    for (let i = 0; i < buckets.length; i++) {
      const b = buckets[i];
      const n = (bucketSnaps[i].exists && Number(bucketSnaps[i].data().n)) || 0;
      tx.set(db.collection('rateLimits').doc(b.id), { n: n + 1, expiresAt: new Date(nowMs + b.ttlMs) });
    }

    if (withinWindow && prev && prev.leadId) {
      // Keep the first lead; only note that the person came back, so the owner sees one row.
      tx.set(db.collection('leads').doc(prev.leadId), { resubmits: (Number(prev.count) || 1), updatedAt: new Date(nowMs) }, { merge: true });
      tx.set(dedupeRef, { leadId: prev.leadId, siteId: lead.siteId, at: new Date(prevAt), count: (Number(prev.count) || 1) + 1 });
      return { leadId: prev.leadId, duplicate: true, created: false };
    }

    tx.set(db.collection('leads').doc(leadId), {
      source: lead.source,
      siteId: lead.siteId,
      name: lead.name || null,
      phone: lead.phone || null,
      email: lead.email || null,
      message: lead.message || null,
      fields: lead.fields,
      pageUrl: lead.pageUrl || null,
      utm: lead.utm,
      status: 'new',
      assignedNote: null,
      conversationId: null,
      ipHash,
      dayKey: dateKey(nowMs, config.timeZone),
      firstResponseAt: null,
      resubmits: 0,
      createdAt: new Date(nowMs),
      updatedAt: new Date(nowMs),
    });
    tx.set(dedupeRef, { leadId, siteId: lead.siteId, at: new Date(nowMs), count: 1 });
    return { leadId, duplicate: false, created: true };
  });

  if (log) log.info('lead accepted', { siteId: lead.siteId, source: lead.source, duplicate: result.duplicate, ipRef: ipHash.slice(0, 10) });
  if (result.created && onCreated) {
    try {
      await onCreated({ leadId: result.leadId, siteId: lead.siteId, source: lead.source });
    } catch (e) {
      // A push that fails must never fail the visitor's form.
      if (log) log.warn('lead notify failed', { errType: e && e.name ? String(e.name) : 'Error' });
    }
  }
  return result;
}

/* -------------------------------------------------------------------------- *
 * The owner's inbox
 * -------------------------------------------------------------------------- */

/** What the panel is allowed to see. The ipHash and the dedupe helpers stay on the server. */
function publicLead(id, d) {
  return {
    leadId: id,
    source: d.source || 'form',
    siteId: d.siteId || '',
    name: d.name || '',
    phone: d.phone || '',
    email: d.email || '',
    message: d.message || '',
    fields: d.fields || {},
    pageUrl: d.pageUrl || '',
    utm: d.utm || {},
    status: d.status || 'new',
    assignedNote: d.assignedNote || '',
    conversationId: d.conversationId || null,
    resubmits: Number(d.resubmits) || 0,
    createdAt: toMillis(d.createdAt),
    updatedAt: toMillis(d.updatedAt),
    firstResponseAt: toMillis(d.firstResponseAt),
  };
}

async function listLeadsCore({ db, data, config }) {
  const d = data && typeof data === 'object' ? data : {};
  const siteId = isId(d.siteId) ? d.siteId : config.siteId;
  const limit = Number.isInteger(d.limit) && d.limit > 0 && d.limit <= 200 ? d.limit : 50;
  let q = db.collection('leads').where('siteId', '==', siteId);
  if (STATUSES.includes(d.status)) q = q.where('status', '==', d.status);
  if (SOURCES.includes(d.source)) q = q.where('source', '==', d.source);
  const snap = await q.orderBy('createdAt', 'desc').limit(limit).get();
  return { leads: snap.docs.map((s) => publicLead(s.id, s.data())), siteId };
}

/** Status change and/or note. Both are owner-only and both go through the server. */
async function updateLeadCore({ db, data, nowMs = Date.now(), config }) {
  const d = data && typeof data === 'object' ? data : {};
  if (!isId(d.leadId)) throw new LeadError(DROP.invalid, MSG.badRequest, 400);
  const hasStatus = d.status !== undefined && d.status !== null && d.status !== '';
  const hasNote = d.assignedNote !== undefined;
  if (hasStatus && !STATUSES.includes(d.status)) throw new LeadError(DROP.invalid, MSG.badStatus, 400);
  const note = hasNote ? cleanText(d.assignedNote, 1000) : null;
  if (hasNote && typeof d.assignedNote === 'string' && d.assignedNote.length > 4000) throw new LeadError(DROP.invalid, MSG.noteTooLong, 400);
  if (!hasStatus && !hasNote) throw new LeadError(DROP.invalid, MSG.badRequest, 400);

  const ref = db.collection('leads').doc(d.leadId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new LeadError(DROP.invalid, MSG.leadNotFound, 404);
    const cur = snap.data();
    const patch = { updatedAt: new Date(nowMs) };
    if (hasStatus) patch.status = d.status;
    if (hasNote) patch.assignedNote = note || null;
    // The first time the owner touches a new lead, that is the response time the dashboard reports.
    const answered = (hasStatus && d.status !== 'new') || (hasNote && !!note);
    if (answered && !cur.firstResponseAt) patch.firstResponseAt = new Date(nowMs);
    tx.set(ref, patch, { merge: true });
    return { leadId: d.leadId, status: patch.status || cur.status || 'new', updated: true };
  });
}

module.exports = {
  SOURCES,
  STATUSES,
  UTM_KEYS,
  HONEYPOT_FIELDS,
  normalizePhone,
  normalizeEmail,
  normalizePageUrl,
  collectUtm,
  spamCheck,
  normalizeLeadInput,
  rateBuckets,
  submitLeadCore,
  listLeadsCore,
  updateLeadCore,
  publicLead,
};
