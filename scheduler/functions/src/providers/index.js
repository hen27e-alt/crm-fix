'use strict';
/**
 * Provider registry. Every adapter exposes the SAME interface:
 *
 *   network        'facebook' | 'instagram' | 'youtube' | 'tiktok' | 'telegram'
 *   label          name for the UI
 *   needsMedia     true  -> a target of this network without media is refused at SCHEDULING time
 *   mediaKinds     which of 'image' | 'video' the network accepts
 *   nativeSchedule null, or {handoffMs, minLeadMs, maxAheadMs}: the network can publish at a future time
 *                  itself, so the runner hands the post over `handoffMs` BEFORE the due time
 *   secrets        defineSecret() handles the function needs to be able to talk to the network
 *   validateTarget({post, account, config})   throws an HttpsError (Hebrew) - called when the post is created
 *   publish({post, account, token, media, idemKey, http, sleep, now, plannedPublishAt, config})
 *                  -> {externalId, state:'published'|'scheduled'|'processing', note}
 *                  throws PublishError(code, hebrew, retryable)
 *   refresh        null, or ({http, refreshToken, now}) -> {accessToken, refreshToken|null, expiresAt}
 *
 * NOTHING here is verified against the networks' documentation: see the VERIFY-WITH-DOCS block at the
 * top of each adapter and section 12-16 of SETUP.md.
 */
const facebook = require('./facebook');
const instagram = require('./instagram');
const youtube = require('./youtube');
const tiktok = require('./tiktok');
const telegram = require('./telegram');

const ALL = Object.freeze({ facebook, instagram, youtube, tiktok, telegram });

const getProvider = (network) => ALL[network] || null;
const networks = () => Object.keys(ALL);

/** Every secret every adapter needs (what the publishing function must declare). */
const allSecrets = () => {
  const seen = new Set();
  const out = [];
  for (const p of Object.values(ALL)) for (const s of p.secrets || []) if (!seen.has(s.name)) (seen.add(s.name), out.push(s));
  return out;
};

module.exports = { ALL, getProvider, networks, allSecrets, facebook, instagram, youtube, tiktok, telegram };
