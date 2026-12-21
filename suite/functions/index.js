'use strict';
/**
 * Marketing suite — Cloud Functions entrypoint (Node 22, firebase-functions v2, region from
 * suite.config.json; europe-west1 by default).
 *
 * MINE (this file plus src/leads.js, src/push.js, src/metrics.js):
 *   submitLead      onCall      the public lead form (App Check per config, honeypot, rate limit, dedupe)
 *   leadForm        onRequest   the same pipeline for a site that posts a PLAIN HTML form
 *   listLeads       onCall      owner: the inbox, filtered by source and status
 *   updateLead      onCall      owner: status + note (and the first touch becomes the response time)
 *   getMetrics      onCall      owner: the dashboard, including what is NOT available and why
 *   registerPush /  onCall      owner: FCM tokens, server-side only
 *   unregisterPush
 *   rollupMetrics   onSchedule  hourly: metrics/{siteId}/daily/{date} from this project's own data
 *
 * NOT MINE — wired here by the CONTRACT.md names, loaded only if the file exists (src/optional.js):
 *   src/bot.js      -> telegramWebhook, whatsappWebhook, messengerWebhook, fbLeadWebhook,
 *                      listConversations, sendMessage, takeOver
 *   src/content.js  -> saveContent, scheduleContent   (scheduleContent calls the scheduler's
 *                      createScheduledPost; this package does not duplicate the scheduler)
 * Until those files land, every other function in this file deploys and works, and the startup log
 * says which names are still missing ("suite: functions not wired yet").
 */
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');
const { getAppCheck } = require('firebase-admin/app-check');
const { setGlobalOptions } = require('firebase-functions/v2');
const { onCall, onRequest } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');

const { loadConfig } = require('./src/config');
const { MSG, httpsError, HttpsError, LeadError, DROP } = require('./src/errors');
const log = require('./src/log');
const { logId, clientIp } = require('./src/util');
const leads = require('./src/leads');
const push = require('./src/push');
const metrics = require('./src/metrics');
const { attach } = require('./src/optional');

/**
 * The salt for every keyed hash (the IP counter and the dedupe key). Keeping it in Secret Manager is
 * what makes those hashes useless to anyone who gets a copy of the database.
 * Set it once:  firebase functions:secrets:set LEAD_HASH_SALT   (SETUP.md section 6)
 */
const LEAD_HASH_SALT = defineSecret('LEAD_HASH_SALT');

initializeApp();
const db = getFirestore();
const config = loadConfig();
setGlobalOptions({ region: config.region, maxInstances: 10 });

const salt = () => {
  try {
    return LEAD_HASH_SALT.value() || 'suite-dev-salt';
  } catch (_) {
    // Local emulator with no secret configured: hashes are still one-way, just not secret.
    return 'suite-dev-salt';
  }
};

/** Signed in, and — when the config names one — the owner. Nothing else sees a lead. */
function requireOwner(request) {
  if (!request.auth) throw httpsError('unauthenticated', MSG.unauthenticated);
  const uid = request.auth.uid;
  if (config.ownerUid && uid !== config.ownerUid) throw httpsError('permission-denied', MSG.notOwner);
  return uid;
}

/** Only HttpsErrors reach the client; anything else becomes a generic Hebrew error. */
async function safely(name, uid, fn) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof HttpsError) throw e;
    if (e instanceof LeadError) throw httpsError('invalid-argument', e.hebrew);
    log.error(`${name} failed`, { uid: logId(uid), errType: e && e.name ? String(e.name) : 'Error', errCode: e && e.code !== undefined ? String(e.code).slice(0, 40) : '' });
    throw httpsError('internal', MSG.internal);
  }
}

const callOpts = (extra = {}) => ({ enforceAppCheck: config.enforceAppCheck, timeoutSeconds: 60, memory: '256MiB', maxInstances: 10, ...extra });

/** Best-effort push on a new lead. Never fails the visitor's submission. */
const notifyOwnerOfLead = ({ leadId, siteId, source }) =>
  config.ownerUid
    ? push.notify({ db, messaging: getMessaging(), uid: config.ownerUid, kind: 'newLead', payload: { leadId, siteId, source }, config, log })
    : Promise.resolve({ sent: 0, failed: 0, removed: 0, skipped: 0 });

/* ========================================================================== *
 * Public: the lead form
 * ========================================================================== */

exports.submitLead = onCall(callOpts({ secrets: [LEAD_HASH_SALT], consumeAppCheckToken: false }), async (request) => {
  const ip = (request.rawRequest && clientIp(request.rawRequest)) || '';
  try {
    const out = await leads.submitLeadCore({ db, data: request.data, ip, config, hashSalt: salt(), log, onCreated: notifyOwnerOfLead });
    return { ok: true, leadId: out.leadId, duplicate: out.duplicate };
  } catch (e) {
    if (e instanceof LeadError) {
      // Logged WITHOUT any field of the submission: only which rule fired.
      log.info('lead rejected', { drop: e.drop });
      // The honeypot and the spam filter answer like a success, so a bot learns nothing.
      if (e.drop === DROP.honeypot || e.drop === DROP.spam) return { ok: true, leadId: null, duplicate: false };
      throw httpsError(e.drop === DROP.rateIp || e.drop === DROP.rateSite ? 'resource-exhausted' : 'invalid-argument', e.hebrew);
    }
    if (e instanceof HttpsError) throw e;
    log.error('submitLead failed', { errType: e && e.name ? String(e.name) : 'Error' });
    throw httpsError('internal', MSG.internal);
  }
});

/**
 * The same pipeline for a site that posts a plain <form> (no JavaScript, no Firebase SDK).
 * CORS is closed by default: only the origins in `allowedOrigins` get the header. A browser form POST
 * from the site's own origin needs no header at all.
 * With `enforceAppCheck`, an App Check token must arrive in `X-Firebase-AppCheck`.
 * `_next` (a path, never a full URL) sends the visitor back to a thank-you page on the site itself.
 */
exports.leadForm = onRequest(
  { secrets: [LEAD_HASH_SALT], cors: false, timeoutSeconds: 60, memory: '256MiB', maxInstances: 10, invoker: 'public' },
  async (req, res) => {
    const origin = String((req.headers && req.headers.origin) || '');
    if (origin && config.allowedOrigins.includes(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Headers', 'Content-Type, X-Firebase-AppCheck');
      res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.set('Access-Control-Max-Age', '3600');
    }
    res.set('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') {
      res.status(204).send('');
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).json({ ok: false, error: MSG.badRequest });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const wantsHtml = String((req.headers && req.headers.accept) || '').includes('text/html');
    const next = typeof body._next === 'string' && /^\/[\w\-./?=&%]{0,200}$/.test(body._next) ? body._next : '';
    const finish = (status, payload) => {
      if (wantsHtml && config.siteUrl && next && payload.ok) {
        res.redirect(303, `${config.siteUrl}${next}${next.includes('?') ? '&' : '?'}lead=ok`);
        return;
      }
      res.status(status).json(payload);
    };

    if (config.enforceAppCheck) {
      const token = String((req.headers && req.headers['x-firebase-appcheck']) || '');
      let ok = false;
      try {
        if (token) {
          await getAppCheck().verifyToken(token);
          ok = true;
        }
      } catch (e) {
        ok = false;
      }
      if (!ok) {
        log.info('leadForm rejected', { drop: 'appcheck' });
        finish(401, { ok: false, error: MSG.appCheck });
        return;
      }
    }

    try {
      const data = {
        ...body,
        pageUrl: body.pageUrl || String((req.headers && req.headers.referer) || ''),
        // A plain form sends flat inputs; anything unknown becomes a `fields` entry.
        fields: body.fields && typeof body.fields === 'object' ? body.fields : flatFields(body),
      };
      const out = await leads.submitLeadCore({ db, data, ip: clientIp(req), config, hashSalt: salt(), log, onCreated: notifyOwnerOfLead });
      finish(200, { ok: true, leadId: out.leadId, duplicate: out.duplicate });
    } catch (e) {
      if (e instanceof LeadError) {
        log.info('leadForm rejected', { drop: e.drop });
        if (e.drop === DROP.honeypot || e.drop === DROP.spam) {
          finish(200, { ok: true, leadId: null, duplicate: false });
          return;
        }
        finish(e.httpStatus || 400, { ok: false, error: e.hebrew });
        return;
      }
      log.error('leadForm failed', { errType: e && e.name ? String(e.name) : 'Error' });
      finish(500, { ok: false, error: MSG.internal });
    }
  }
);

/** Everything in a flat form body that is not a known field or a control field becomes `fields`. */
function flatFields(body) {
  const out = {};
  const skip = new Set(['name', 'phone', 'email', 'message', 'source', 'siteId', 'pageUrl', 'utm', '_next', 'fields', ...leads.HONEYPOT_FIELDS, ...leads.UTM_KEYS]);
  for (const [k, v] of Object.entries(body)) {
    if (skip.has(k) || typeof v === 'object') continue;
    out[k] = v;
  }
  return out;
}

/* ========================================================================== *
 * Owner: inbox, dashboard, push
 * ========================================================================== */

exports.listLeads = onCall(callOpts(), async (request) => {
  const uid = requireOwner(request);
  return safely('listLeads', uid, () => leads.listLeadsCore({ db, data: request.data, config }));
});

exports.updateLead = onCall(callOpts(), async (request) => {
  const uid = requireOwner(request);
  return safely('updateLead', uid, () => leads.updateLeadCore({ db, data: request.data, config }));
});

exports.getMetrics = onCall(callOpts(), async (request) => {
  const uid = requireOwner(request);
  return safely('getMetrics', uid, () => metrics.getMetricsCore({ db, data: request.data, config }));
});

exports.registerPush = onCall(callOpts({ secrets: [LEAD_HASH_SALT] }), async (request) => {
  const uid = requireOwner(request);
  return safely('registerPush', uid, () => push.registerPushCore({ db, uid, data: request.data, config, hashSalt: salt() }));
});

exports.unregisterPush = onCall(callOpts({ secrets: [LEAD_HASH_SALT] }), async (request) => {
  const uid = requireOwner(request);
  return safely('unregisterPush', uid, () => push.unregisterPushCore({ db, uid, data: request.data, hashSalt: salt() }));
});

/** Hourly, on the hour: recompute today and the two days before it (a late lead must not be lost). */
exports.rollupMetrics = onSchedule(
  { schedule: '7 * * * *', timeZone: config.timeZone, timeoutSeconds: 540, memory: '512MiB', maxInstances: 1, retryCount: 0 },
  async () => metrics.rollupRecent({ db, config, log })
);

/* ========================================================================== *
 * The other engineers' functions, by the CONTRACT.md names
 * ========================================================================== */

const path = require('node:path');
const ctx = { db, config, log };
/** Absolute ids: src/optional.js resolves a relative id against ITS OWN folder, not this file's. */
const srcModule = (name) => path.join(__dirname, 'src', name);
attach({ target: exports, id: srcModule('bot'), names: ['telegramWebhook', 'whatsappWebhook', 'messengerWebhook', 'fbLeadWebhook', 'listConversations', 'sendMessage', 'takeOver'], ctx });
attach({ target: exports, id: srcModule('content'), names: ['saveContent', 'scheduleContent'], ctx });

/* ── NEXUS integration ───────────────────────────────────────────────────── */
attach({ target: exports, id: srcModule('nexus'), names: ['nexusWebhook'], ctx });
