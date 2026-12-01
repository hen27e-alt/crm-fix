'use strict';
/**
 * YouTube publisher: resumable upload + `status.publishAt` so YouTube itself makes the video public at the
 * due time. The upload is handed over early (HANDOFF_MS before the due time) exactly for that reason.
 *
 * ############################################################################################
 * ## READ THIS BEFORE YOU EXPECT A PUBLIC VIDEO                                             ##
 * ## 1. An app whose OAuth consent screen has NOT passed Google's verification/audit can     ##
 * ##    only create PRIVATE videos. `privacyStatus: public` (and `publishAt`) are ignored     ##
 * ##    and the video stays private until a human changes it in YouTube Studio.              ##
 * ## 2. The default YouTube Data API quota is 10,000 units/day and ONE upload costs ~1,600    ##
 * ##    units, so roughly SIX uploads a day, whatever the scheduler is told to do. More       ##
 * ##    quota is a separate written request to Google.                                       ##
 * ## 3. Until the app is verified, every connected account must be added as a Test User in    ##
 * ##    the Google Cloud consent screen, and the refresh token expires after 7 days.          ##
 * ## See SETUP.md section 14 and the table in README.md.                                     ##
 * ############################################################################################
 *
 * UNVERIFIED - the sandbox could not resolve developers.google.com. Every fact below is from memory:
 *  [ ] Y1  OAuth: https://accounts.google.com/o/oauth2/v2/auth?client_id&redirect_uri&response_type=code
 *          &scope&access_type=offline&prompt=consent&include_granted_scopes=true&state
 *  [ ] Y2  Token / refresh: POST https://oauth2.googleapis.com/token (form) ->
 *          {access_token, expires_in, refresh_token?, scope, token_type}
 *  [ ] Y3  Scope for uploading: https://www.googleapis.com/auth/youtube.upload
 *          (+ .../auth/youtube.readonly to read the channel name)
 *  [ ] Y4  Channel: GET https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true
 *  [ ] Y5  Resumable init: POST https://www.googleapis.com/upload/youtube/v3/videos
 *          ?uploadType=resumable&part=snippet,status  headers X-Upload-Content-Length / -Type,
 *          JSON body {snippet:{title,description,categoryId},status:{privacyStatus,publishAt,selfDeclaredMadeForKids}}
 *          -> 200 + `Location` header = the upload URL
 *  [ ] Y6  Upload: PUT <Location> with the bytes -> 200/201 + the video resource {id}
 *  [ ] Y7  `status.publishAt` (RFC3339) REQUIRES privacyStatus 'private'; YouTube flips it to public then
 *  [ ] Y8  Title: required, <=100 chars. Description: <=5000 chars. categoryId '22' = People & Blogs
 *  [ ] Y9  Errors: 401 -> token revoked; 403 reason quotaExceeded / uploadLimitExceeded; 400 badRequest;
 *          a 5xx or a 308 during upload is resumable
 *  [ ] Y10 Unverified app -> private only (the point of the box above)
 */
const { defineSecret } = require('firebase-functions/params');
const { PublishError, PUB, MSG, httpsError } = require('../errors');
const { formBody } = require('../util');

const GOOGLE_CLIENT_ID = defineSecret('GOOGLE_CLIENT_ID');
const GOOGLE_CLIENT_SECRET = defineSecret('GOOGLE_CLIENT_SECRET');

// ---- UNVERIFIED YOUTUBE FACTS ------------------------------------------------------------------
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'; // Y1
const TOKEN_URL = 'https://oauth2.googleapis.com/token'; // Y2
const SCOPES = Object.freeze(['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly']); // Y3
const CHANNELS_URL = 'https://www.googleapis.com/youtube/v3/channels'; // Y4
const UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/videos'; // Y5
const UPLOAD_PARTS = 'snippet,status'; // Y5
const DEFAULT_CATEGORY = '22'; // Y8
const MAX_TITLE = 100; // Y8
const MAX_DESCRIPTION = 5000; // Y8
const PRIVACY_PRIVATE = 'private'; // Y7
const HANDOFF_MS = 45 * 60 * 1000; // upload early; YouTube flips the video public at publishAt
const MIN_LEAD_MS = 15 * 60 * 1000; // below this, do not bother with publishAt - just upload as configured
const QUOTA_REASONS = Object.freeze(['quotaExceeded', 'dailyLimitExceeded']); // Y9
const UPLOAD_LIMIT_REASONS = Object.freeze(['uploadLimitExceeded']); // Y9

const nativeSchedule = Object.freeze({ handoffMs: HANDOFF_MS, minLeadMs: MIN_LEAD_MS, maxAheadMs: 365 * 24 * 3600 * 1000 });

const credentials = () => ({ clientId: GOOGLE_CLIENT_ID.value(), clientSecret: GOOGLE_CLIENT_SECRET.value() });

/** The Google consent URL the owner is sent to. access_type=offline is what yields a refresh token. */
function authorizeUrl({ clientId, redirectUri, state, scopes = SCOPES }) {
  return `${AUTH_URL}?${formBody({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: scopes.join(' '), access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state })}`; // Y1
}

function googleError(r, where) {
  const e = (r.json && r.json.error) || {};
  const reason = (Array.isArray(e.errors) && e.errors[0] && e.errors[0].reason) || e.status || '';
  if (r.status === 401 || e === 'invalid_grant' || r.json?.error === 'invalid_grant') return new PublishError(`${where}_401`, PUB.authExpired, false); // Y9
  if (r.status === 403 && QUOTA_REASONS.includes(reason)) return new PublishError(`${where}_quota`, PUB.quota, true); // Y9: retry tomorrow
  if (r.status === 403 && UPLOAD_LIMIT_REASONS.includes(reason)) return new PublishError(`${where}_uploadlimit`, PUB.quota, true);
  if (r.status === 429) return new PublishError(`${where}_rate`, PUB.rateLimited, true);
  if (r.status >= 500) return new PublishError(`${where}_5xx`, PUB.transient, true);
  return new PublishError(`${where}_http${r.status}_${String(reason).slice(0, 30)}`, PUB.rejected, false);
}

/** code -> {accessToken, refreshToken, expiresAt, scope} (Y2) */
async function exchangeCode({ http, code, redirectUri, creds, now = Date.now() }) {
  const c = creds || credentials();
  const r = await http.json('POST', TOKEN_URL, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: formBody({ code, client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' }),
  });
  if (!r.ok || !r.json || typeof r.json.access_token !== 'string') throw googleError(r, 'yt_code');
  if (typeof r.json.refresh_token !== 'string' || !r.json.refresh_token) throw new PublishError('yt_no_refresh_token', PUB.authExpired, false);
  return { accessToken: r.json.access_token, refreshToken: r.json.refresh_token, expiresAt: now + (Number(r.json.expires_in) || 3600) * 1000, scope: String(r.json.scope || '') };
}

/** refresh token -> a fresh access token (Y2). Google does not rotate the refresh token here. */
async function refresh({ http, refreshToken, creds, now = Date.now() }) {
  const c = creds || credentials();
  const r = await http.json('POST', TOKEN_URL, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: formBody({ refresh_token: refreshToken, client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'refresh_token' }),
  });
  if (!r.ok || !r.json || typeof r.json.access_token !== 'string') throw googleError(r, 'yt_refresh');
  return { accessToken: r.json.access_token, refreshToken: null, expiresAt: now + (Number(r.json.expires_in) || 3600) * 1000 };
}

/** Channel id + title, used as the account's display name (Y4). */
async function channelInfo({ http, accessToken }) {
  const r = await http.json('GET', `${CHANNELS_URL}?${formBody({ part: 'snippet', mine: 'true' })}`, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!r.ok || !r.json || !Array.isArray(r.json.items) || !r.json.items.length) throw googleError(r, 'yt_channel');
  const it = r.json.items[0];
  return { id: String(it.id || ''), title: String(it.snippet && it.snippet.title ? it.snippet.title : '').slice(0, 120) };
}

function validateTarget({ post, config }) {
  const media = Array.isArray(post.media) ? post.media : [];
  const video = media.filter((m) => m.kind === 'video');
  if (!video.length) throw httpsError('invalid-argument', MSG.ytNeedsVideo);
  if (media.length > 1) throw httpsError('invalid-argument', 'יוטיוב מקבל סרטון אחד בלבד בפוסט.');
  if (!String(post.title || post.text || '').trim()) throw httpsError('invalid-argument', MSG.emptyText);
  if (String(post.text || '').length > Math.min(MAX_DESCRIPTION, config.maxTextChars)) throw httpsError('invalid-argument', MSG.textTooLong);
}

async function publish({ post, token, media, http, now, plannedPublishAt, config }) {
  const item = (Array.isArray(media) ? media : []).find((m) => m.kind === 'video');
  if (!item) throw new PublishError('yt_no_video', PUB.unsupported, false);
  const title = (String(post.title || '').trim() || String(post.text || '').trim().split('\n')[0] || 'וידאו').slice(0, MAX_TITLE);
  const description = String(post.text || '').slice(0, MAX_DESCRIPTION);

  const leadMs = Number.isFinite(plannedPublishAt) ? plannedPublishAt - now : 0;
  const schedule = leadMs >= MIN_LEAD_MS;
  const status = schedule
    ? { privacyStatus: PRIVACY_PRIVATE, publishAt: new Date(plannedPublishAt).toISOString(), selfDeclaredMadeForKids: false } // Y7
    : { privacyStatus: (config && config.networks.youtube.defaultPrivacy) || PRIVACY_PRIVATE, selfDeclaredMadeForKids: false };

  // 1. resumable init (Y5)
  const init = await http.json('POST', `${UPLOAD_URL}?${formBody({ uploadType: 'resumable', part: UPLOAD_PARTS })}`, {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Upload-Content-Length': String(item.size), 'X-Upload-Content-Type': item.contentType },
    body: JSON.stringify({ snippet: { title, description, categoryId: DEFAULT_CATEGORY }, status }),
  });
  if (!init.ok) throw googleError(init, 'yt_init');
  const location = init.header('location') || init.header('Location');
  if (!location || !/^https:\/\//.test(location)) throw new PublishError('yt_no_location', PUB.transient, true);

  // 2. send the bytes (Y6)
  const bytes = await item.download();
  const up = await http.raw('PUT', location, {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': item.contentType, 'Content-Length': String(bytes.length) },
    body: bytes,
    timeoutMs: http.UPLOAD_TIMEOUT_MS,
  });
  if (up.status === 308) throw new PublishError('yt_incomplete', PUB.transient, true); // Y9: resumable - a retry starts over
  if (!up.ok || !up.json || !up.json.id) throw googleError(up, 'yt_upload');
  return {
    externalId: String(up.json.id).slice(0, 120),
    state: schedule ? 'scheduled' : 'published',
    note: schedule ? 'הועלה כפרטי; יוטיוב יפרסם במועד (רק אם האפליקציה עברה אימות של גוגל)' : 'הועלה; אפליקציה שלא עברה אימות יוצרת סרטון פרטי בלבד',
  };
}

module.exports = {
  network: 'youtube',
  label: 'YouTube',
  needsMedia: true,
  mediaKinds: ['video'],
  nativeSchedule,
  secrets: [GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET],
  credentials,
  authorizeUrl,
  exchangeCode,
  refresh,
  channelInfo,
  validateTarget,
  publish,
  SCOPES,
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  _internals: { AUTH_URL, TOKEN_URL, UPLOAD_URL, CHANNELS_URL, PRIVACY_PRIVATE, MAX_TITLE, MAX_DESCRIPTION, HANDOFF_MS, MIN_LEAD_MS, DEFAULT_CATEGORY },
};
