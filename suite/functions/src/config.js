'use strict';
/**
 * Loads and validates suite.config.json (same pattern as scheduler/club-kit).
 * Cloud Functions uploads only functions/, so the file is read from functions/suite.config.json first
 * (put there by `npm run sync-config`, which firebase.json runs before deploy) and from ../ when local.
 *
 * Nothing secret lives here. Secrets are `defineSecret` values in index.js.
 */
const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = Object.freeze({
  appId: 'suite',
  region: 'europe-west1',
  siteId: 'main',
  siteUrl: '',
  ownerUid: '',
  timeZone: 'Asia/Jerusalem',
  enforceAppCheck: false,
  allowedOrigins: [],
  lead: Object.freeze({
    maxFields: 12,
    maxFieldChars: 120,
    maxMessageChars: 2000,
    dedupeMinutes: 30,
    perIpPerHour: 5,
    perIpPerDay: 20,
    perSitePerHour: 60,
    perSitePerDay: 400,
  }),
  metrics: Object.freeze({ rollupDays: 3, maxRangeDays: 180, networkMetrics: false }),
  push: Object.freeze({ maxTokensPerUser: 10, tokenStaleDays: 270 }),
});

const int = (v, def, min, max) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : def;
};
const str = (v, def, re) => (typeof v === 'string' && re.test(v) ? v : def);

function normalizeConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const l = r.lead && typeof r.lead === 'object' ? r.lead : {};
  const m = r.metrics && typeof r.metrics === 'object' ? r.metrics : {};
  const p = r.push && typeof r.push === 'object' ? r.push : {};
  const cfg = {
    appId: str(r.appId, DEFAULTS.appId, /^[a-z0-9_-]{1,40}$/),
    region: str(r.region, DEFAULTS.region, /^[a-z0-9-]{3,30}$/),
    // The default siteId stamped on a lead when the form does not send one.
    siteId: str(r.siteId, DEFAULTS.siteId, /^[a-z0-9_-]{1,40}$/),
    siteUrl: typeof r.siteUrl === 'string' ? r.siteUrl.replace(/\/+$/, '') : '',
    // When set, ONLY this uid may call the owner callables. Empty = any signed-in user (dev only).
    ownerUid: str(r.ownerUid, DEFAULTS.ownerUid, /^[A-Za-z0-9_-]{1,64}$/),
    timeZone: str(r.timeZone, DEFAULTS.timeZone, /^[A-Za-z_/+-]{3,40}$/),
    enforceAppCheck: r.enforceAppCheck === true,
    // Origins allowed to POST to the plain-form endpoint. Empty = same-origin / no CORS preflight.
    allowedOrigins: Array.isArray(r.allowedOrigins)
      ? r.allowedOrigins.filter((o) => typeof o === 'string' && /^https:\/\/[a-z0-9.-]{3,120}$/i.test(o)).slice(0, 20)
      : [],
    lead: {
      maxFields: int(l.maxFields, DEFAULTS.lead.maxFields, 1, 40),
      maxFieldChars: int(l.maxFieldChars, DEFAULTS.lead.maxFieldChars, 10, 500),
      maxMessageChars: int(l.maxMessageChars, DEFAULTS.lead.maxMessageChars, 50, 5000),
      dedupeMinutes: int(l.dedupeMinutes, DEFAULTS.lead.dedupeMinutes, 0, 1440),
      perIpPerHour: int(l.perIpPerHour, DEFAULTS.lead.perIpPerHour, 1, 1000),
      perIpPerDay: int(l.perIpPerDay, DEFAULTS.lead.perIpPerDay, 1, 5000),
      perSitePerHour: int(l.perSitePerHour, DEFAULTS.lead.perSitePerHour, 1, 10000),
      perSitePerDay: int(l.perSitePerDay, DEFAULTS.lead.perSitePerDay, 1, 50000),
    },
    metrics: {
      rollupDays: int(m.rollupDays, DEFAULTS.metrics.rollupDays, 1, 30),
      maxRangeDays: int(m.maxRangeDays, DEFAULTS.metrics.maxRangeDays, 7, 730),
      // Stays false until the scheduler can really pull network numbers. See CONTRACT.md principle 5.
      networkMetrics: m.networkMetrics === true,
    },
    push: {
      maxTokensPerUser: int(p.maxTokensPerUser, DEFAULTS.push.maxTokensPerUser, 1, 50),
      tokenStaleDays: int(p.tokenStaleDays, DEFAULTS.push.tokenStaleDays, 7, 3650),
    },
  };
  return Object.freeze(cfg);
}

let cached = null;
function loadConfig(reload) {
  if (cached && !reload) return cached;
  let raw = null;
  for (const f of [path.join(__dirname, '..', 'suite.config.json'), path.join(__dirname, '..', '..', 'suite.config.json')]) {
    try {
      raw = JSON.parse(fs.readFileSync(f, 'utf8'));
      break;
    } catch (_) {
      /* try the next location */
    }
  }
  cached = normalizeConfig(raw);
  return cached;
}

module.exports = { loadConfig, normalizeConfig, DEFAULTS };
