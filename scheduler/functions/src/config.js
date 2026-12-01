'use strict';
/**
 * Loads and validates scheduler.config.json.
 * Cloud Functions only uploads functions/, so the file is read from functions/scheduler.config.json first
 * (copied there by `npm run sync-config`, which firebase.json runs before deploy) and from ../ when running locally.
 */
const fs = require('node:fs');
const path = require('node:path');

const NETWORKS = Object.freeze(['facebook', 'instagram', 'youtube', 'tiktok', 'telegram']);

const DEFAULTS = Object.freeze({
  appId: 'crm-scheduler',
  region: 'europe-west1',
  siteUrl: '',
  returnPath: '/',
  oauthRedirectUri: '',
  ownerUid: '',
  maxPostsPerRun: 10,
  maxTargetsPerPost: 8,
  maxTextChars: 4000,
  leaseSeconds: 540,
  maxAttemptsPerTarget: 5,
  mediaMaxImageBytes: 8 * 1024 * 1024,
  mediaMaxVideoBytes: 200 * 1024 * 1024,
  signedUrlMinutes: 120,
  enforceAppCheck: false,
});

const int = (v, def, min, max) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) return def;
  return n;
};

function normalizeConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const cfg = {
    appId: /^[a-z0-9_-]{1,40}$/.test(String(r.appId || '')) ? r.appId : DEFAULTS.appId,
    region: /^[a-z0-9-]{3,30}$/.test(String(r.region || '')) ? r.region : DEFAULTS.region,
    siteUrl: typeof r.siteUrl === 'string' ? r.siteUrl.replace(/\/+$/, '') : '',
    oauthRedirectUri: typeof r.oauthRedirectUri === 'string' ? r.oauthRedirectUri : '',
    // When set, ONLY this uid may use the callables (the CRM has exactly one owner). Empty = any signed-in user, each with their own data.
    ownerUid: /^[A-Za-z0-9_-]{1,64}$/.test(String(r.ownerUid || '')) ? r.ownerUid : '',
    returnPath: typeof r.returnPath === 'string' && r.returnPath.startsWith('/') ? r.returnPath : DEFAULTS.returnPath,
    maxPostsPerRun: int(r.maxPostsPerRun, DEFAULTS.maxPostsPerRun, 1, 50),
    maxTargetsPerPost: int(r.maxTargetsPerPost, DEFAULTS.maxTargetsPerPost, 1, 20),
    maxTextChars: int(r.maxTextChars, DEFAULTS.maxTextChars, 100, 20000),
    leaseSeconds: int(r.leaseSeconds, DEFAULTS.leaseSeconds, 60, 3600),
    maxAttemptsPerTarget: int(r.maxAttemptsPerTarget, DEFAULTS.maxAttemptsPerTarget, 1, 10),
    mediaMaxImageBytes: int(r.mediaMaxImageBytes, DEFAULTS.mediaMaxImageBytes, 1024, 64 * 1024 * 1024),
    mediaMaxVideoBytes: int(r.mediaMaxVideoBytes, DEFAULTS.mediaMaxVideoBytes, 1024, 2 * 1024 * 1024 * 1024),
    signedUrlMinutes: int(r.signedUrlMinutes, DEFAULTS.signedUrlMinutes, 10, 10080),
    enforceAppCheck: r.enforceAppCheck === true,
    networks: {},
  };
  for (const n of NETWORKS) {
    const o = r.networks && typeof r.networks === 'object' && r.networks[n] && typeof r.networks[n] === 'object' ? r.networks[n] : {};
    cfg.networks[n] = { enabled: o.enabled !== false, ...o };
  }
  if (cfg.networks.youtube.defaultPrivacy !== 'public' && cfg.networks.youtube.defaultPrivacy !== 'unlisted') cfg.networks.youtube.defaultPrivacy = 'private';
  if (cfg.networks.tiktok.defaultPrivacy !== 'PUBLIC_TO_EVERYONE' && cfg.networks.tiktok.defaultPrivacy !== 'MUTUAL_FOLLOW_FRIENDS') cfg.networks.tiktok.defaultPrivacy = 'SELF_ONLY';
  return Object.freeze(cfg);
}

let cached = null;
function loadConfig(reload) {
  if (cached && !reload) return cached;
  let raw = null;
  for (const p of [path.join(__dirname, '..', 'scheduler.config.json'), path.join(__dirname, '..', '..', 'scheduler.config.json')]) {
    try {
      raw = JSON.parse(fs.readFileSync(p, 'utf8'));
      break;
    } catch (_) {
      /* try the next location */
    }
  }
  cached = normalizeConfig(raw);
  return cached;
}

module.exports = { loadConfig, normalizeConfig, NETWORKS, DEFAULTS };
