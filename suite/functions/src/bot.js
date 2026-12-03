'use strict';
/**
 * The bot engine: rules, not a language model (CONTRACT.md, "הבוט").
 *
 * What it does, in order, for every inbound message from any channel:
 *   1. refuses a repeated webhook delivery (idempotency) before anything is written;
 *   2. stores the message in `conversations/{convId}/messages`;
 *   3. if a human took the conversation over, STOPS - the bot never talks over the owner;
 *   4. on the first message, says plainly that it is a bot, then greets;
 *   5. answers from the site's own FAQ with Hebrew keyword matching (prefixes ה/ו/ב/ל/מ/ש/כ);
 *   6. captures a lead when the visitor gives a name / phone / email - once per conversation;
 *   7. always offers "לדבר עם נציג", which sets `humanTakeover` and notifies the owner;
 *   8. falls back to the site's fallback text - or, only if the owner turned it on and a key exists,
 *      to a model, with a per-day cap.
 *
 * Everything the engine touches is injected (db, channels, http, clock, leads helper, notifier), so the
 * tests run it with fakes and never reach a real API.
 *
 * No PII in logs: only a hashed conversation id, the channel, and short codes. Never the text.
 */
const channelsRegistry = require('./channels');
const { MSG, ChannelError, httpsError, createHttp, createRateLimiter, cleanText, logId, randomId, readSecret, defaultLog, scrub, toMillis, ts } = require('./channels/common');

// ---- site content ------------------------------------------------------------------------------
/**
 * Defaults for a site that has no bot content yet. The owner overrides any of these in
 * `sites/{siteId}` (field `bot`), which is the only place content lives - no copy in the code.
 */
const DEFAULT_BOT = Object.freeze({
  botNotice: 'שלום! אני בוט אוטומטי של האתר, לא אדם. אשמח לעזור במה שאפשר, ובכל רגע אפשר לבקש לדבר עם נציג.',
  greeting: 'במה אפשר לעזור?',
  fallback: 'לא הצלחתי להבין את השאלה. אפשר לנסח אחרת, או לבחור "לדבר עם נציג" ונחזור אליכם.',
  humanLabel: 'לדבר עם נציג',
  takeoverReply: 'מעבירה לנציג אנושי. ההודעות שלכם נשמרו וניצור קשר בהקדם.',
  leadThanks: 'תודה, רשמתי את הפרטים. ניצור קשר בהקדם.',
  rateLimited: '',
  faq: [],
  quickReplies: [],
  aiEnabled: false,
  aiDailyCap: 50,
  aiModel: 'claude-opus-5-5',
  aiSystem: '',
  maxRepliesPerMinute: 12,
});

const HUMAN_ACTION = 'human'; // the postback value of the "talk to a person" button
/** Besides the button: phrases that mean "I want a person". Compared AFTER normalizeHe(), which folds
 *  final letters (ם -> מ), so they are written as plain words and normalized here too. */
const HUMAN_PHRASES = ['נציג', 'בן אדם', 'בת אדם', 'אנושי', 'לדבר עם מישהו', 'מוקד', 'שירות לקוחות'];

/** Reads and normalizes the site's bot content. A missing site is not an error: defaults are used. */
async function loadSite(db, siteId) {
  const id = String(siteId || 'default');
  let data = {};
  try {
    const snap = await db.collection('sites').doc(id).get();
    if (snap.exists) data = snap.data() || {};
  } catch (_) {
    data = {};
  }
  const bot = data.bot && typeof data.bot === 'object' ? data.bot : {};
  const faq = (Array.isArray(bot.faq) ? bot.faq : [])
    .filter((e) => e && typeof e === 'object')
    .slice(0, 200)
    .map((e, i) => ({
      id: String(e.id || `faq${i + 1}`),
      keywords: (Array.isArray(e.keywords) ? e.keywords : String(e.keywords || '').split(',')).map((k) => cleanText(k, 60)).filter(Boolean),
      answer: cleanText(e.answer, 3000),
      buttons: normalizeButtons(e.buttons),
    }))
    .filter((e) => e.answer && e.keywords.length);
  return {
    siteId: id,
    ...DEFAULT_BOT,
    ...pickStrings(bot, ['botNotice', 'greeting', 'fallback', 'humanLabel', 'takeoverReply', 'leadThanks', 'rateLimited', 'aiSystem', 'aiModel']),
    faq,
    quickReplies: normalizeButtons(bot.quickReplies),
    aiEnabled: bot.aiEnabled === true,
    aiDailyCap: Number.isFinite(Number(bot.aiDailyCap)) ? Math.max(0, Math.min(2000, Number(bot.aiDailyCap))) : DEFAULT_BOT.aiDailyCap,
    maxRepliesPerMinute: Number.isFinite(Number(bot.maxRepliesPerMinute)) ? Math.max(1, Math.min(60, Number(bot.maxRepliesPerMinute))) : DEFAULT_BOT.maxRepliesPerMinute,
    whatsappTemplates: data.whatsappTemplates && typeof data.whatsappTemplates === 'object' ? data.whatsappTemplates : {},
    channelsEnabled: data.channels && typeof data.channels === 'object' ? data.channels : {},
  };
}
const pickStrings = (o, keys) => {
  const out = {};
  for (const k of keys) if (typeof o[k] === 'string' && o[k].trim()) out[k] = cleanText(o[k], 3000);
  return out;
};
const normalizeButtons = (list) =>
  (Array.isArray(list) ? list : [])
    .map((b) => (typeof b === 'string' ? { label: b, value: b } : b))
    .filter((b) => b && b.label)
    .slice(0, 6)
    .map((b) => ({ label: cleanText(b.label, 40), value: cleanText(b.value || b.label, 60) }));

// ---- Hebrew keyword matching -------------------------------------------------------------------
const HE_PREFIXES = 'הובלמשכ'; // ה ו ב ל מ ש כ - the single-letter prefixes the task asks for
const FINALS = { ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' };

/** Lower-cases, drops niqqud and punctuation, and unifies final letters so מחיר/מחירים compare. */
function normalizeHe(text) {
  return String(text == null ? '' : text)
    .toLowerCase()
    .replace(/[֑-ׇ]/g, '') // niqqud and cantillation
    .replace(/[״”“"׳'`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/[ךםןףץ]/g, (c) => FINALS[c])
    .trim();
}

/**
 * The forms of one word a keyword may be written in: itself, without one Hebrew prefix letter, and
 * without two (ובמחיר -> במחיר -> מחיר). A prefix is only stripped when at least 2 letters remain, so
 * "מה" and "לא" are not turned into noise.
 */
function stemVariants(word) {
  const w = String(word || '');
  const out = new Set();
  if (!w) return out;
  out.add(w);
  let cur = w;
  for (let i = 0; i < 2; i++) {
    if (cur.length >= 3 && HE_PREFIXES.includes(cur[0])) {
      cur = cur.slice(1);
      out.add(cur);
    } else break;
  }
  return out;
}

const tokenSet = (text) => {
  const out = new Set();
  for (const w of normalizeHe(text).split(' ')) if (w) for (const v of stemVariants(w)) out.add(v);
  return out;
};

/** Does this keyword (one word or a phrase) appear in the message? */
function keywordHits(keyword, messageTokens, normalizedMessage) {
  const norm = normalizeHe(keyword);
  if (!norm) return false;
  if (norm.includes(' ')) {
    if (normalizedMessage.includes(norm)) return true; // a phrase: substring, so a prefix before it is fine
    return norm.split(' ').every((w) => [...stemVariants(w)].some((v) => messageTokens.has(v)));
  }
  for (const v of stemVariants(norm)) if (messageTokens.has(v)) return true;
  // last resort: the keyword appears inside a longer word (מחירון contains מחיר)
  return norm.length >= 3 && normalizedMessage.includes(norm);
}

/** Best FAQ entry for a message, or null. Score = how many of the entry's keywords matched. */
function matchFaq(faq, text) {
  const normalized = normalizeHe(text);
  if (!normalized) return null;
  const tokens = tokenSet(text);
  let best = null;
  for (const entry of Array.isArray(faq) ? faq : []) {
    let score = 0;
    for (const k of entry.keywords) if (keywordHits(k, tokens, normalized)) score += 1;
    if (score > 0 && (!best || score > best.score)) best = { entry, score };
  }
  return best;
}

const wantsHuman = (text, payload, humanLabel) => {
  if (String(payload || '') === HUMAN_ACTION) return true;
  const norm = normalizeHe(text);
  if (!norm) return false;
  if (humanLabel && norm === normalizeHe(humanLabel)) return true;
  return HUMAN_PHRASES.some((phrase) => norm.includes(normalizeHe(phrase)));
};

// ---- lead details in free text -----------------------------------------------------------------
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
// Israeli mobile/landline with or without +972, and a generic 9-15 digit international number.
const PHONE_RE = /(?:(?:\+?972|0)(?:[-\s.]?\d){8,9})|(?:\+\d{9,14})/;
const NAME_PHRASES = [/(?:שמי|קוראים\s+לי|השם\s+שלי(?:\s+הוא)?|אני)\s+([֐-׿A-Za-z'׳\-]{2,}(?:\s+[֐-׿A-Za-z'׳\-]{2,})?)/];
/** Words that are never part of a name, so "שמי דנה והטלפון שלי" yields "דנה" alone. */
const NAME_STOP = new Set(['שלי', 'שלנו', 'זה', 'הוא', 'היא', 'וזה', 'מהאתר', 'רוצה', 'צריך', 'צריכה', 'מעניין', 'מחפש', 'מחפשת', 'מתעניין', 'מתעניינת']);
/** Trims a captured name at the first word that cannot belong to one (a ו-prefixed word, a stop word). */
function trimName(raw) {
  const words = String(raw || '').split(/\s+/).filter(Boolean);
  const out = [];
  for (const [n, w] of words.entries()) {
    if (n === 0 && NAME_STOP.has(w)) return '';
    if (n > 0 && (w.startsWith('ו') || NAME_STOP.has(w))) break;
    out.push(w);
  }
  return out.join(' ');
}

/**
 * Pulls name / phone / email out of what the visitor wrote. Deliberately conservative: a false
 * positive creates a junk lead, and the visitor can always be asked again.
 */
function extractLeadFields(text) {
  const s = String(text || '');
  const out = {};
  const email = s.match(EMAIL_RE);
  if (email) out.email = email[0].slice(0, 200);
  const phone = s.match(PHONE_RE);
  if (phone) {
    const digits = phone[0].replace(/[^\d+]/g, '');
    if (digits.replace(/\D/g, '').length >= 9) out.phone = digits.slice(0, 20);
  }
  for (const re of NAME_PHRASES) {
    const m = s.match(re);
    if (m && m[1]) {
      const name = cleanText(trimName(m[1]), 60);
      if (name && !/^\d+$/.test(name)) {
        out.name = name;
        break;
      }
    }
  }
  return out;
}

// ---- conversation ids --------------------------------------------------------------------------
/**
 * Deterministic conversation id: the same sender on the same channel always lands on the same
 * document, which is what makes a redelivery and a parallel delivery safe.
 */
function conversationId(channel, externalId) {
  const safe = String(externalId || '').replace(/[^A-Za-z0-9_-]/g, '');
  const ext = safe && safe.length <= 40 ? safe : logId(String(externalId || ''));
  return `${channel}__${ext}`;
}
const dedupeDocId = (deliveryId) => String(deliveryId || '').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 180) || randomId();

// ---- the engine --------------------------------------------------------------------------------
/**
 * createEngine({db, ...}) -> the object webhooks.js and the callables use.
 *
 * Injectables:
 *   db           Firestore (admin SDK shape)
 *   channels     the channel registry (default: ./channels)
 *   http         HTTP layer (default: a real one) - every adapter and the model call go through it
 *   secrets      {NAME: value} override, for tests
 *   now          () => ms
 *   log          {info, warn, error}
 *   leads        OPTIONAL {createLead({...}) -> {leadId}} - see createLeadDefault() below
 *   notifyOwner  OPTIONAL async ({kind, convId, siteId, channel}) -> void (push.js owns the real one)
 *   modelReply   OPTIONAL async ({site, text, history}) -> string ; default: the Claude call below
 *   defaultSiteId
 */
function createEngine(opts = {}) {
  const db = opts.db;
  if (!db) throw new Error('createEngine: db is required');
  const channels = opts.channels || channelsRegistry;
  const http = opts.http || createHttp();
  const secrets = opts.secrets || null;
  const now = opts.now || (() => Date.now());
  const log = opts.log || defaultLog();
  const defaultSiteId = String(opts.defaultSiteId || process.env.SUITE_SITE_ID || 'default');
  const notifyOwner = typeof opts.notifyOwner === 'function' ? opts.notifyOwner : async () => {};
  const leads = opts.leads || null;
  const modelReply = typeof opts.modelReply === 'function' ? opts.modelReply : (args) => claudeReply({ ...args, http, secrets, log });
  const limiter = opts.limiter || createRateLimiter({ max: 12, windowMs: 60000 });
  const ctxFor = (site) => ({ http, secrets, site, now: now() });

  /**
   * THE LEADS HELPER. `leads.js` is owned by another engineer, so the bot never writes a lead itself
   * unless it has to. Expected shape, documented in BOT.md section 11 and in the handback report:
   *
   *     leads.createLead({ source, siteId, name?, phone?, email?, message?, conversationId })
   *        -> { leadId }      // creates `leads/{leadId}` with status 'new', createdAt/updatedAt
   *
   * Until that function exists, this fallback writes the same document shape straight to `leads/`
   * (functions-only collection per the contract). Either way the bot writes AT MOST ONE lead per
   * conversation: `conversations/{convId}.leadId` is the lock.
   */
  async function createLeadDefault(lead) {
    const ref = db.collection('leads').doc();
    const t = now();
    await ref.set({
      source: lead.source,
      siteId: lead.siteId,
      ...(lead.name ? { name: lead.name } : {}),
      ...(lead.phone ? { phone: lead.phone } : {}),
      ...(lead.email ? { email: lead.email } : {}),
      ...(lead.message ? { message: lead.message } : {}),
      fields: {},
      status: 'new',
      conversationId: lead.conversationId,
      createdAt: ts(t),
      updatedAt: ts(t),
    });
    return { leadId: ref.id };
  }
  /**
   * `leads.js` as it stands exports `submitLeadCore`, which is the public form's path: it validates,
   * rate-limits per IP and dedupes by (site, phone|email) - all of which we WANT for a chat lead too.
   * What it does not do is keep `conversationId`: it writes `conversationId: null` unconditionally.
   * So this adapter calls it and then links the conversation itself.
   *
   * WHAT I NEED FROM leads.js (either one is fine, the first is cleaner):
   *   a) `createLead({source, siteId, name?, phone?, email?, message?, conversationId}) -> {leadId}`, or
   *   b) `submitLeadCore` keeping `data.conversationId` instead of forcing null.
   * Until then the extra `set(..., {merge:true})` below is the link, and it is the only write this
   * module makes to `leads/`.
   */
  async function createLeadViaSubmit(lead) {
    const r = await leads.submitLeadCore({
      db,
      data: { source: lead.source, siteId: lead.siteId, name: lead.name, phone: lead.phone, email: lead.email, message: lead.message },
      ip: '',
      nowMs: now(),
      config: opts.config,
      hashSalt: opts.leadHashSalt || 'suite',
      log: null,
      onCreated: null, // the bot sends its own notification, so this must not notify twice
    });
    if (r && r.leadId && lead.conversationId) await db.collection('leads').doc(String(r.leadId)).set({ conversationId: lead.conversationId, updatedAt: ts(now()) }, { merge: true });
    return { leadId: r && r.leadId ? String(r.leadId) : '', duplicate: !!(r && r.duplicate) };
  }
  const createLead = (lead) => {
    if (leads && typeof leads.createLead === 'function') return leads.createLead(lead);
    if (leads && typeof leads.submitLeadCore === 'function' && opts.config) return createLeadViaSubmit(lead);
    return createLeadDefault(lead);
  };

  /**
   * Claims one inbound delivery. Returns {duplicate:true} for a repeat - the ONE place idempotency is
   * decided. The delivery marker, the conversation and the inbound message are written in a single
   * transaction, so two concurrent copies of the same delivery cannot both win.
   */
  async function claim({ event, siteId }) {
    const convId = conversationId(event.channel, event.externalId);
    const convRef = db.collection('conversations').doc(convId);
    const seenRef = convRef.collection('deliveries').doc(dedupeDocId(event.deliveryId));
    const at = Number(event.at) || now();
    return db.runTransaction(async (tx) => {
      const seen = await tx.get(seenRef);
      if (seen.exists) return { convId, duplicate: true };
      const convSnap = await tx.get(convRef);
      const prev = convSnap.exists ? convSnap.data() : null;
      tx.set(seenRef, { at: ts(now()), kind: event.kind || 'message' });
      const name = cleanText(event.name, 80);
      if (!prev) {
        tx.set(convRef, {
          channel: event.channel,
          externalId: String(event.externalId),
          siteId,
          ...(name ? { name } : {}),
          createdAt: ts(now()),
          lastAt: ts(at),
          lastInboundAt: ts(at),
          unread: 1,
          humanTakeover: false,
          botNoticeSent: false,
          inboundCount: 1,
          leadId: null,
          updatedAt: ts(now()),
        });
      } else {
        tx.update(convRef, {
          lastAt: ts(at),
          lastInboundAt: ts(at),
          unread: Number(prev.unread || 0) + 1,
          inboundCount: Number(prev.inboundCount || 0) + 1,
          ...(prev.name ? {} : name ? { name } : {}),
          updatedAt: ts(now()),
        });
      }
      if (event.text || event.hasMedia) {
        tx.set(convRef.collection('messages').doc(`in_${dedupeDocId(event.deliveryId)}`), {
          dir: 'in',
          text: cleanText(event.text, 2000) || (event.hasMedia ? '[קובץ]' : ''),
          at: ts(at),
          by: 'user',
        });
      }
      const conv = prev
        ? { ...prev, lastInboundAt: at }
        : { channel: event.channel, externalId: String(event.externalId), siteId, humanTakeover: false, botNoticeSent: false, inboundCount: 1, leadId: null, lastInboundAt: at };
      return { convId, duplicate: false, isNew: !prev, conv };
    });
  }

  /** Writes what the bot (or the owner) said into the conversation. */
  async function recordOutbound({ convId, text, by, at, externalId }) {
    const convRef = db.collection('conversations').doc(convId);
    await convRef.collection('messages').doc(`out_${at}_${randomId(6)}`).set({ dir: 'out', text: cleanText(text, 4000), at: ts(at), by, ...(externalId ? { externalId: String(externalId) } : {}) });
    await convRef.update({ lastAt: ts(at), updatedAt: ts(now()) });
  }

  /** The reply plan for one inbound event. Pure: no I/O, so it is trivial to test. */
  function plan({ site, conv, event, isNew }) {
    const text = String(event.text || '');
    const persistent = [{ label: site.humanLabel, value: HUMAN_ACTION }];
    if (wantsHuman(text, event.payload, site.humanLabel)) return { takeover: true, messages: [{ text: site.takeoverReply, buttons: [] }], kind: 'takeover' };

    const parts = [];
    let kind = 'faq';
    if (isNew || !conv.botNoticeSent) parts.push(site.botNotice); // the first message says plainly that this is a bot
    const hit = matchFaq(site.faq, text);
    if (hit) parts.push(hit.entry.answer);
    else if (isNew && !text) {
      parts.push(site.greeting);
      kind = 'greeting';
    } else {
      kind = 'fallback';
    }
    const buttons = [...(hit && hit.entry.buttons.length ? hit.entry.buttons : site.quickReplies), ...persistent].slice(0, 7);
    return { takeover: false, messages: [{ text: parts.join('\n\n'), buttons }], kind, needModel: kind === 'fallback', faqId: hit ? hit.entry.id : '' };
  }

  /** Lead capture, at most one lead per conversation. */
  async function maybeCaptureLead({ convId, conv, site, event }) {
    if (conv.leadId) return { created: false, reason: 'already' };
    const fields = extractLeadFields(event.text);
    if (!fields.phone && !fields.email && !fields.name) return { created: false, reason: 'nothing' };
    if (!fields.phone && !fields.email) return { created: false, reason: 'name_only' }; // a name alone is not a lead
    const convRef = db.collection('conversations').doc(convId);
    // Re-check and lock inside a transaction: two messages arriving together must not create two leads.
    const locked = await db.runTransaction(async (tx) => {
      const snap = await tx.get(convRef);
      const cur = snap.exists ? snap.data() : {};
      if (cur.leadId) return false;
      tx.update(convRef, { leadId: 'pending', updatedAt: ts(now()) });
      return true;
    });
    if (!locked) return { created: false, reason: 'already' };
    let leadId = '';
    try {
      const created = await createLead({
        source: event.channel === 'web' ? 'chat' : event.channel,
        siteId: site.siteId,
        ...fields,
        message: cleanText(event.text, 1000),
        conversationId: convId,
      });
      leadId = created && created.leadId ? String(created.leadId) : '';
    } catch (e) {
      // leads.js refused it (spam filter, a rate limit, a bad phone). Release the lock so a later,
      // better message in the same conversation can still become a lead.
      await convRef.update({ leadId: null, updatedAt: ts(now()) });
      log.warn('bot lead refused', { conv: logId(convId), channel: event.channel, code: (e && (e.code || e.name)) || 'error' });
      return { created: false, reason: 'refused' };
    }
    if (!leadId) {
      await convRef.update({ leadId: null, updatedAt: ts(now()) });
      return { created: false, reason: 'no_lead_id' };
    }
    await convRef.update({ leadId, updatedAt: ts(now()) });
    log.info('bot lead captured', { conv: logId(convId), channel: event.channel, hasPhone: !!fields.phone, hasEmail: !!fields.email });
    return { created: true, leadId };
  }

  /** Per-day cap for the optional model fallback: `sites/{siteId}/botUsage/{YYYY-MM-DD}`. */
  async function takeModelQuota(site) {
    const day = new Date(now()).toISOString().slice(0, 10);
    const ref = db.collection('sites').doc(site.siteId).collection('botUsage').doc(day);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const used = snap.exists ? Number(snap.data().modelCalls || 0) : 0;
      if (used >= site.aiDailyCap) return false;
      if (snap.exists) tx.update(ref, { modelCalls: used + 1, updatedAt: ts(now()) });
      else tx.set(ref, { modelCalls: 1, createdAt: ts(now()), updatedAt: ts(now()) });
      return true;
    });
  }

  /** The outbound send, through the right adapter, with the channel's own rules applied. */
  async function deliver({ site, convId, conv, text, buttons, media, by, template }) {
    const adapter = channels.get(conv.channel);
    if (!adapter) throw new ChannelError('unknown_channel', MSG.unknownChannel, false);
    const out = await adapter.send({ to: conv.externalId, text, buttons, media, template, lastInboundAt: toMillis(conv.lastInboundAt) }, ctxFor(site));
    if (text) await recordOutbound({ convId, text, by, at: now(), externalId: out.externalId });
    return out;
  }

  /** One inbound event, end to end. Never throws for a visitor's sake: it logs and returns a reason. */
  async function handleEvent(event, options = {}) {
    if (!event || !event.channel || !channels.get(event.channel)) return { ok: false, reason: 'unknown_channel' };
    if (!event.externalId) return { ok: false, reason: 'no_sender' };
    const siteId = String(options.siteId || event.siteId || defaultSiteId);
    const claimed = await claim({ event, siteId });
    if (claimed.duplicate) {
      log.info('bot duplicate delivery', { conv: logId(claimed.convId), channel: event.channel });
      return { ok: true, duplicate: true, convId: claimed.convId };
    }
    const site = await loadSite(db, siteId);
    const conv = claimed.conv;
    const convId = claimed.convId;

    if (conv.humanTakeover === true) {
      await notifyOwner({ kind: 'message', convId, siteId, channel: event.channel }).catch(() => {});
      log.info('bot silent: human takeover', { conv: logId(convId), channel: event.channel });
      return { ok: true, convId, silent: 'human_takeover' };
    }

    const lead = await maybeCaptureLead({ convId, conv, site, event });
    if (lead.created) await notifyOwner({ kind: 'lead', convId, siteId, channel: event.channel, leadId: lead.leadId }).catch(() => {});

    const gate = limiter.check(convId, now());
    if (!gate.ok) {
      log.warn('bot rate limited', { conv: logId(convId), channel: event.channel, retryAfterMs: gate.retryAfterMs });
      return { ok: true, convId, silent: 'rate_limited', retryAfterMs: gate.retryAfterMs };
    }

    const p = plan({ site, conv, event, isNew: claimed.isNew });
    const adapter = channels.get(event.channel);
    if (typeof adapter.ack === 'function') await adapter.ack(event, ctxFor(site));

    if (p.takeover) {
      await db.collection('conversations').doc(convId).update({ humanTakeover: true, takeoverAt: ts(now()), updatedAt: ts(now()) });
      await notifyOwner({ kind: 'takeover', convId, siteId, channel: event.channel }).catch(() => {});
    }

    let text = p.messages[0].text;
    let buttons = p.messages[0].buttons;
    let usedModel = false;
    if (p.needModel) {
      const extra = site.aiEnabled && (await takeModelQuota(site)) ? await modelReply({ site, text: event.text }).catch(() => '') : '';
      if (extra) {
        text = [text && !claimed.isNew ? '' : text, extra].filter(Boolean).join('\n\n') || extra;
        usedModel = true;
      } else {
        text = [text, site.fallback].filter(Boolean).join('\n\n');
      }
    }
    if (lead.created && site.leadThanks) text = [text, site.leadThanks].filter(Boolean).join('\n\n');

    let sent = null;
    try {
      sent = await deliver({ site, convId, conv, text, buttons, by: 'bot' });
      if (claimed.isNew || !conv.botNoticeSent) await db.collection('conversations').doc(convId).update({ botNoticeSent: true, updatedAt: ts(now()) });
    } catch (e) {
      const code = e && e.code ? e.code : 'send_failed';
      log.error('bot send failed', { conv: logId(convId), channel: event.channel, code, retryable: !!(e && e.retryable) });
      return { ok: false, convId, reason: code, hebrew: (e && e.hebrew) || MSG.internal, leadCreated: lead.created };
    }
    log.info('bot replied', { conv: logId(convId), channel: event.channel, kind: p.kind, faq: p.faqId || '-', usedModel, parts: sent.parts || 1, leadCreated: lead.created, takeover: p.takeover });
    return { ok: true, convId, kind: p.kind, takeover: p.takeover, usedModel, leadCreated: lead.created, text, buttons, parts: sent.parts || 1 };
  }

  // ---- owner callables (wired by index.js under the contract names) -----------------------------
  const assertOwner = (auth) => {
    const uid = auth && auth.uid ? String(auth.uid) : '';
    if (!uid) throw httpsError('unauthenticated', MSG.unauthenticated);
    const ownerUid = String(opts.ownerUid || process.env.SUITE_OWNER_UID || '');
    if (ownerUid && uid !== ownerUid) throw httpsError('permission-denied', MSG.notOwner);
    return uid;
  };

  /**
   * `sendMessage` - the owner answers by hand. Taking over is implied: once the owner writes, the bot
   * stops answering this conversation (CONTRACT.md: "מענה אנושי במקום הבוט").
   */
  async function sendMessageCore({ auth, convId, text, media, template }) {
    assertOwner(auth);
    const id = String(convId || '');
    const body = cleanText(text, 8000);
    const snap = await db.collection('conversations').doc(id).get();
    if (!snap.exists) throw httpsError('not-found', MSG.convNotFound);
    const conv = snap.data();
    if (!body && !(Array.isArray(media) && media.length) && !template) throw httpsError('invalid-argument', MSG.emptyText);
    const site = await loadSite(db, conv.siteId);
    try {
      const out = await deliver({ site, convId: id, conv, text: body, media, template, by: 'human' });
      await db.collection('conversations').doc(id).update({ humanTakeover: true, unread: 0, lastAt: ts(now()), updatedAt: ts(now()) });
      log.info('owner replied', { conv: logId(id), channel: conv.channel, parts: out.parts || 1, template: !!template });
      return { ok: true, externalId: out.externalId || '' };
    } catch (e) {
      if (e instanceof ChannelError) throw httpsError('failed-precondition', e.hebrew);
      throw e;
    }
  }

  /** `takeOver` - the owner takes the conversation (or hands it back to the bot with on:false). */
  async function takeOverCore({ auth, convId, on }) {
    assertOwner(auth);
    const id = String(convId || '');
    const ref = db.collection('conversations').doc(id);
    const snap = await ref.get();
    if (!snap.exists) throw httpsError('not-found', MSG.convNotFound);
    const value = on !== false;
    await ref.update({ humanTakeover: value, ...(value ? { takeoverAt: ts(now()) } : {}), unread: value ? 0 : Number(snap.data().unread || 0), updatedAt: ts(now()) });
    log.info('takeover changed', { conv: logId(id), channel: snap.data().channel, on: value });
    return { ok: true, humanTakeover: value };
  }

  /**
   * `listConversations` - the owner's inbox. A closed field list: no raw externalId leaves the server
   * (it is a phone number on WhatsApp), and the message bodies are read per conversation, not here.
   */
  async function listConversationsCore({ auth, siteId, limit, humanOnly, channel }) {
    assertOwner(auth);
    const max = Math.max(1, Math.min(100, Number(limit) || 30));
    let q = db.collection('conversations');
    const site = siteId ? String(siteId) : defaultSiteId;
    if (site) q = q.where('siteId', '==', site);
    if (channel && channels.get(String(channel))) q = q.where('channel', '==', String(channel));
    const snap = await q.orderBy('lastAt', 'desc').limit(max).get();
    const rows = snap.docs
      .map((d) => ({ d, v: d.data() }))
      .filter(({ v }) => (humanOnly === true ? v.humanTakeover === true : true))
      .map(({ d, v }) => ({
        convId: d.id,
        channel: String(v.channel || ''),
        siteId: String(v.siteId || ''),
        name: v.name ? String(v.name) : '',
        lastAt: toMillis(v.lastAt),
        lastInboundAt: toMillis(v.lastInboundAt),
        unread: Number(v.unread || 0),
        humanTakeover: v.humanTakeover === true,
        leadId: v.leadId && v.leadId !== 'pending' ? String(v.leadId) : null,
        windowOpen: windowOpenFor(v),
      }));
    return { ok: true, conversations: rows, siteId: site };
  }

  /** Can the owner still write free-form to this conversation? (WhatsApp / Messenger 24h window.) */
  function windowOpenFor(conv) {
    const adapter = channels.get(conv.channel);
    if (!adapter) return false;
    if (typeof adapter.windowState !== 'function') return true;
    return adapter.windowState(toMillis(conv.lastInboundAt), now()).open;
  }

  /** The conversation's messages, for the panel. Owner only. */
  async function listMessagesCore({ auth, convId, limit }) {
    assertOwner(auth);
    const max = Math.max(1, Math.min(200, Number(limit) || 50));
    const snap = await db.collection('conversations').doc(String(convId)).collection('messages').orderBy('at', 'desc').limit(max).get();
    const messages = snap.docs.map((d) => ({ id: d.id, ...d.data(), at: toMillis(d.data().at) })).reverse();
    return { ok: true, convId: String(convId), messages };
  }

  return { handleEvent, sendMessageCore, takeOverCore, listConversationsCore, listMessagesCore, windowOpenFor, loadSite: (siteId) => loadSite(db, siteId), plan, claim, deliver, maybeCaptureLead, takeModelQuota, createLead, conversationId, channels, limiter };
}

// ---- wiring for functions/index.js -------------------------------------------------------------
/**
 * `build(ctx)` is the shape `src/optional.js` looks for: it returns the v2 handlers under the
 * CONTRACT.md names, so `index.js` needs no knowledge of this module beyond `attach()`.
 *
 *   ctx = { db, config, log }   (exactly what index.js passes today)
 *
 * What it wires:
 *   telegramWebhook / whatsappWebhook / messengerWebhook   onRequest, signature-checked
 *   sendMessage / takeOver / listConversations             onCall, owner only
 *   webChat                                                onCall, PUBLIC with App Check - the
 *     on-site widget. It is NOT in the contract's callable table; if you do not want it, delete the
 *     `webChat` line here and `web/widgets/chat.js`. Nothing else depends on it.
 *
 * `fbLeadWebhook` is deliberately NOT here: Facebook Lead Ads is lead intake, not a messaging
 * channel, and `leads.js` owns that path. `attach()` will keep reporting it as not wired.
 */
function build(ctx = {}) {
  const db = ctx.db;
  if (!db) return {};
  let onCall;
  let onRequest;
  try {
    ({ onCall, onRequest } = require('firebase-functions/v2/https'));
  } catch (_) {
    return {}; // outside the Functions runtime (unit tests): nothing to wire
  }
  const config = ctx.config && typeof ctx.config === 'object' ? ctx.config : {};
  const log = ctx.log || defaultLog();
  const secrets = channelsRegistry.secretHandles();
  const leadsModule = ctx.leads || safeRequire('./leads');
  const pushModule = ctx.push || safeRequire('./push');

  /** Owner notification for a new message / takeover / lead, through push.js when it is there. */
  const notifyOwner = async ({ kind, siteId }) => {
    if (!pushModule || typeof pushModule.notify !== 'function' || !config.ownerUid) return;
    const messaging = ctx.messaging || safeMessaging();
    if (!messaging) return;
    await pushModule.notify({ db, messaging, uid: config.ownerUid, kind: kind === 'lead' ? 'newLead' : 'newMessage', payload: { siteId, source: 'chat' }, config, log });
  };

  const engine = createEngine({
    db,
    log,
    config,
    leads: leadsModule,
    notifyOwner,
    ownerUid: config.ownerUid || '',
    defaultSiteId: config.siteId || 'default',
    leadHashSalt: ctx.leadHashSalt || '',
  });
  const hooks = require('./webhooks').createWebhooks({ engine, db, log, siteId: config.siteId || '' });

  const reqOpts = { secrets, cors: false, maxInstances: 10 };
  const callOpts = { secrets, enforceAppCheck: false };
  const call = (fn) => async (request) => fn({ auth: request.auth, ...(request.data && typeof request.data === 'object' ? request.data : {}) });

  return {
    telegramWebhook: onRequest(reqOpts, hooks.telegram),
    whatsappWebhook: onRequest(reqOpts, hooks.whatsapp),
    messengerWebhook: onRequest(reqOpts, hooks.messenger),
    sendMessage: onCall(callOpts, call(engine.sendMessageCore)),
    takeOver: onCall(callOpts, call(engine.takeOverCore)),
    listConversations: onCall(callOpts, call(engine.listConversationsCore)),
    webChat: onCall({ secrets, enforceAppCheck: config.appCheck !== false }, (request) => hooks.webChatCore(request.data, { ip: (request.rawRequest && request.rawRequest.ip) || '' })),
    _engine: engine,
    _hooks: hooks,
  };
}

/** require() that tolerates a module another engineer has not landed yet. */
function safeRequire(id) {
  try {
    return require(id);
  } catch (_) {
    return null;
  }
}
function safeMessaging() {
  try {
    return require('firebase-admin/messaging').getMessaging();
  } catch (_) {
    return null;
  }
}

// ---- the optional model fallback ---------------------------------------------------------------
/**
 * OFF unless the owner sets `sites/{siteId}.bot.aiEnabled = true` AND the secret `BOT_MODEL_API_KEY`
 * exists. Even then it is capped per day (`bot.aiDailyCap`) and it only ever runs when the rules found
 * no answer. A failure is swallowed by the caller, so the visitor gets the plain Hebrew fallback.
 *
 * The key is read from Secret Manager at call time and is never logged, never stored and never sent to
 * anyone but the API. The visitor's text IS sent to the model when this is on - BOT.md says so in
 * plain Hebrew, because the owner has to be able to tell their visitors.
 *
 * VERIFY-WITH-DOCS (the sandbox could not open platform.claude.com; these come from the bundled
 * claude-api skill reference, not from a live fetch):
 *  [ ] A1  POST https://api.anthropic.com/v1/messages
 *  [ ] A2  Headers: `x-api-key: <key>`, `anthropic-version: 2023-06-01`, `content-type: application/json`
 *  [ ] A3  Body: {model, max_tokens, system, messages:[{role:'user', content}], output_config:{effort}}
 *  [ ] A4  Response: {content:[{type:'text', text}], stop_reason}
 *  [ ] A5  Model id `claude-opus-5-5` (the skill's default; `bot.aiModel` overrides it)
 */
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages'; // A1
const ANTHROPIC_VERSION = '2023-06-01'; // A2
const MODEL_MAX_TOKENS = 400; // a chat reply, deliberately short
const MODEL_EFFORT = 'low'; // A3: a FAQ answer does not need deep reasoning
const MODEL_SYSTEM_DEFAULT =
  'את/ה עוזר/ת שירות באתר. עונים בעברית, בקצרה (עד 3 משפטים), ורק על סמך המידע שנמסר. ' +
  'אם אין מידע מתאים - אומרים בפירוש שאין תשובה ומציעים לדבר עם נציג. לא ממציאים מחירים, זמנים, הבטחות או פרטי יצירת קשר.';

async function claudeReply({ site, text, http, secrets, log }) {
  const key = readSecret('BOT_MODEL_API_KEY', secrets);
  if (!key || !text) return '';
  const faqContext = (site.faq || [])
    .slice(0, 20)
    .map((e) => `- ${e.keywords.join(', ')}: ${e.answer}`)
    .join('\n');
  const r = await http.json('POST', ANTHROPIC_URL, {
    headers: { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION }, // A2
    body: JSON.stringify({
      model: String(site.aiModel || DEFAULT_BOT.aiModel), // A5
      max_tokens: MODEL_MAX_TOKENS,
      output_config: { effort: MODEL_EFFORT },
      system: [site.aiSystem || MODEL_SYSTEM_DEFAULT, faqContext ? `מידע על האתר:\n${faqContext}` : ''].filter(Boolean).join('\n\n'),
      messages: [{ role: 'user', content: String(text).slice(0, 1500) }],
    }), // A3
  });
  if (!r.ok || !r.json) {
    if (log) log.warn('bot model call failed', { status: r.status });
    return '';
  }
  if (r.json.stop_reason === 'refusal') return '';
  const blocks = Array.isArray(r.json.content) ? r.json.content : []; // A4
  return cleanText(blocks.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n'), 1200);
}

module.exports = {
  build,
  createEngine,
  loadSite,
  normalizeHe,
  stemVariants,
  matchFaq,
  keywordHits,
  extractLeadFields,
  trimName,
  conversationId,
  dedupeDocId,
  wantsHuman,
  claudeReply,
  scrub,
  DEFAULT_BOT,
  HUMAN_ACTION,
  HE_PREFIXES,
  _internals: { ANTHROPIC_URL, ANTHROPIC_VERSION, MODEL_MAX_TOKENS, MODEL_EFFORT, MODEL_SYSTEM_DEFAULT, EMAIL_RE, PHONE_RE },
};
