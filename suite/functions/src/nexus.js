/**
 * NEXUS Integration — HTTP webhook for NEXUS control plane.
 *
 * Exposes a single onRequest endpoint (nexusWebhook) that lets NEXUS:
 *   GET  /health          — liveness check
 *   GET  /leads/summary   — recent lead counts (last 7 days)
 *   POST /notify          — receive a notification from NEXUS (e.g. video ready)
 *
 * Auth: Bearer token in Authorization header must match NEXUS_AUTH_TOKEN secret.
 * This is machine-to-machine auth — no Firebase Auth involved.
 *
 * Wired in index.js via attach() so it only deploys when this file exists.
 */

'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const admin = require('firebase-admin');
const crypto = require('crypto');

const NEXUS_AUTH_TOKEN = defineSecret('NEXUS_AUTH_TOKEN');

/**
 * Verify bearer token using constant-time comparison to prevent timing attacks.
 * Uses HMAC to normalise length before timingSafeEqual, so tokens of different
 * lengths cannot short-circuit the comparison.
 */
function verifyToken(req, secret) {
  const auth = req.headers['authorization'] || '';
  const match = auth.match(/^Bearer\s+(\S+)$/i);
  if (!match || !secret) return false;
  try {
    const ha = crypto.createHmac('sha256', 'nexus-cmp').update(Buffer.from(match[1])).digest();
    const hb = crypto.createHmac('sha256', 'nexus-cmp').update(Buffer.from(secret)).digest();
    return crypto.timingSafeEqual(ha, hb);
  } catch (_) {
    return false;
  }
}

/** Send JSON response. */
function json(res, status, body) {
  res.set('Content-Type', 'application/json');
  res.status(status).send(JSON.stringify(body));
}

/**
 * nexusWebhook — single HTTP entry point for all NEXUS→CRM calls.
 *
 * Routes:
 *   GET  /health         → {ok, engine_id, status, firestore, timestamp}
 *   GET  /leads/summary  → {ok, period, total, by_status, by_source}
 *   POST /notify         → {ok, event, stored}  — body: {event, job_id?, engine?, payload?}
 */
exports.nexusWebhook = onRequest(
  {
    region: 'europe-west1',
    secrets: [NEXUS_AUTH_TOKEN],
    cors: false,
    invoker: 'public',
    timeoutSeconds: 30,
    memory: '256MiB',
  },
  async (req, res) => {
    const secret = NEXUS_AUTH_TOKEN.value();

    // OPTIONS pre-flight (server-to-server won't send it, but handle anyway)
    if (req.method === 'OPTIONS') {
      res.set('Allow', 'GET, POST, OPTIONS');
      res.status(204).send('');
      return;
    }

    // ── Authentication ──────────────────────────────────────────────────────
    if (!verifyToken(req, secret)) {
      json(res, 401, { ok: false, error: 'Unauthorized' });
      return;
    }

    const path = req.path || '/';

    // ── GET /health ─────────────────────────────────────────────────────────
    if (req.method === 'GET' && path === '/health') {
      let firestoreOk = false;
      try {
        await admin
          .firestore()
          .collection('_nexus_ping')
          .doc('ping')
          .set({ at: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
        firestoreOk = true;
      } catch (_) {
        // non-fatal — CRM is still online even if Firestore is slow
      }
      json(res, 200, {
        ok: true,
        engine_id: 'crm',
        engine_name: 'CRM Hub',
        status: 'online',
        firestore: firestoreOk ? 'ok' : 'degraded',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    // ── GET /leads/summary ──────────────────────────────────────────────────
    if (req.method === 'GET' && path === '/leads/summary') {
      try {
        const db = admin.firestore();
        const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
        const snap = await db
          .collection('leads')
          .where('createdAt', '>=', since)
          .select('status', 'source', 'siteId')
          .get();

        const byStatus = {};
        const bySource = {};
        snap.docs.forEach((doc) => {
          const { status = 'new', source = 'unknown' } = doc.data();
          byStatus[status] = (byStatus[status] || 0) + 1;
          bySource[source] = (bySource[source] || 0) + 1;
        });

        json(res, 200, {
          ok: true,
          period: '7d',
          total: snap.size,
          by_status: byStatus,
          by_source: bySource,
        });
      } catch (_) {
        // Never expose Firestore internals — log server-side only
        json(res, 500, { ok: false, error: 'storage_error' });
      }
      return;
    }

    // ── POST /notify ────────────────────────────────────────────────────────
    if (req.method === 'POST' && path === '/notify') {
      const body = req.body || {};
      const { event, job_id, engine, payload } = body;

      if (!event) {
        json(res, 400, { ok: false, error: 'missing_event' });
        return;
      }

      try {
        // Store notification in Firestore; CRM panel can display these
        await admin.firestore().collection('nexus_events').add({
          event,
          job_id: job_id || null,
          engine: engine || 'nexus',
          payload: payload || {},
          receivedAt: admin.firestore.FieldValue.serverTimestamp(),
          read: false,
        });

        json(res, 200, { ok: true, event, stored: true });
      } catch (_) {
        // Never expose Firestore internals
        json(res, 500, { ok: false, error: 'store_failed' });
      }
      return;
    }

    // ── 404 ─────────────────────────────────────────────────────────────────
    json(res, 404, { ok: false, error: 'not_found', path });
  }
);
