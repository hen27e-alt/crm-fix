'use strict';
/**
 * TikTok publisher - Content Posting API, "direct post" of a video.
 *
 * ############################################################################################
 * ## READ THIS BEFORE YOU EXPECT A PUBLIC VIDEO                                             ##
 * ## An app that has NOT passed TikTok's app review for the Content Posting API can only     ##
 * ## post with privacy_level SELF_ONLY - i.e. the video is visible to the owner alone        ##
 * ## ("private"). It is NOT a bug and no setting in this code can change it: TikTok enforces  ##
 * ## it on their side for unaudited clients. Public posting needs the audit.                 ##
 * ## TikTok also has no scheduling API: the video is posted at the due time.                  ##
 * ## See SETUP.md section 15 and the table in README.md.                                     ##
 * ############################################################################################
 *
 * UNVERIFIED - the sandbox had no access to developers.tiktok.com. Every fact below is from memory:
 *  [ ] T1  OAuth: https://www.tiktok.com/v2/auth/authorize/?client_key&scope&response_type=code
 *          &redirect_uri&state   (note: client_key, NOT client_id)
 *  [ ] T2  Token: POST https://open.tiktokapis.com/v2/oauth/token/ (form) with client_key, client_secret,
 *          code, grant_type=authorization_code, redirect_uri ->
 *          {access_token, expires_in, refresh_token, refresh_expires_in, open_id, scope}
 *  [ ] T3  Refresh: same endpoint, grant_type=refresh_token&refresh_token=...  (the refresh token ROTATES)
 *  [ ] T4  Scopes: user.info.basic, video.publish (direct post), video.upload (draft to the inbox)
 *  [ ] T5  Creator info (required before a direct post): POST /v2/post/publish/creator_info/query/
 *          -> {data:{creator_username, privacy_level_options[], max_video_post_duration_sec, ...}}
 *  [ ] T6  Init with our own file: POST /v2/post/publish/video/init/ with
 *          {post_info:{title, privacy_level, disable_duet, disable_comment, disable_stitch},
 *           source_info:{source:'FILE_UPLOAD', video_size, chunk_size, total_chunk_count}}
 *          -> {data:{publish_id, upload_url}}
 *  [ ] T7  Upload: PUT <upload_url> with the bytes, headers Content-Type: video/mp4 and
 *          Content-Range: bytes 0-<size-1>/<size>
 *  [ ] T8  PULL_FROM_URL is the alternative source, but it needs a VERIFIED domain in the developer
 *          portal, so FILE_UPLOAD is the default here (USE_PULL_FROM_URL)
 *  [ ] T9  Status: POST /v2/post/publish/status/fetch/ {publish_id} ->
 *          {data:{status:'PROCESSING_UPLOAD'|'PUBLISH_COMPLETE'|'FAILED', publicaly_available_post_id[]}}
 *  [ ] T10 privacy_level values: PUBLIC_TO_EVERYONE | MUTUAL_FOLLOW_FRIENDS | FOLLOWER_OF_CREATOR | SELF_ONLY,
 *          and an unaudited client may only use SELF_ONLY
 *  [ ] T11 Errors: {error:{code, message, log_id}}; access_token_invalid / scope_not_authorized /
 *          rate_limit_exceeded / spam_risk_too_many_posts
 *  [ ] T12 Headers: Authorization: Bearer <token>, Content-Type: application/json; charset=UTF-8
 *  [ ] T13 Title limit 2200 characters; MP4/MOV/WEBM; daily post limits per creator
 */
const { defineSecret } = require('firebase-functions/params');
const { PublishError, PUB, MSG, httpsError } = require('../errors');
const { formBody } = require('../util');

const TIKTOK_CLIENT_KEY = defineSecret('TIKTOK_CLIENT_KEY');
const TIKTOK_CLIENT_SECRET = defineSecret('TIKTOK_CLIENT_SECRET');

// ---- UNVERIFIED TIKTOK FACTS -------------------------------------------------------------------
const AUTH_URL = 'https://www.tiktok.com/v2/auth/authorize/'; // T1
const API = 'https://open.tiktokapis.com'; // T2
const TOKEN_PATH = '/v2/oauth/token/'; // T2
const CREATOR_INFO_PATH = '/v2/post/publish/creator_info/query/'; // T5
const INIT_PATH = '/v2/post/publish/video/init/'; // T6
const STATUS_PATH = '/v2/post/publish/status/fetch/'; // T9
const SCOPES = Object.freeze(['user.info.basic', 'video.publish']); // T4
const USE_PULL_FROM_URL = false; // T8: FILE_UPLOAD by default (PULL_FROM_URL needs a verified domain)
const PRIVACY_SELF_ONLY = 'SELF_ONLY'; // T10
const STATUS_DONE = 'PUBLISH_COMPLETE'; // T9
const STATUS_FAILED = 'FAILED'; // T9
const STATUS_POLLS = 8; // T9
const STATUS_POLL_MS = 8000;
const MAX_TITLE = 2200; // T13
const JSON_CT = 'application/json; charset=UTF-8'; // T12
const ERR_AUTH = Object.freeze(['access_token_invalid', 'access_token_expired', 'scope_not_authorized', 'scope_permission_missed']); // T11
const ERR_RATE = Object.freeze(['rate_limit_exceeded', 'spam_risk_too_many_posts', 'spam_risk_user_banned_from_posting']); // T11

const credentials = () => ({ clientKey: TIKTOK_CLIENT_KEY.value(), clientSecret: TIKTOK_CLIENT_SECRET.value() });

function authorizeUrl({ clientKey, redirectUri, state, scopes = SCOPES }) {
  return `${AUTH_URL}?${formBody({ client_key: clientKey, scope: scopes.join(','), response_type: 'code', redirect_uri: redirectUri, state })}`; // T1
}

function tiktokError(r, where) {
  const code = String((r.json && r.json.error && (r.json.error.code || r.json.error)) || '').slice(0, 60); // T11
  if (ERR_AUTH.includes(code) || r.status === 401) return new PublishError(`${where}_${code || '401'}`, PUB.authExpired, false);
  if (ERR_RATE.includes(code) || r.status === 429) return new PublishError(`${where}_${code || 'rate'}`, PUB.rateLimited, true);
  if (r.status >= 500) return new PublishError(`${where}_5xx`, PUB.transient, true);
  return new PublishError(`${where}_http${r.status}_${code}`, PUB.rejected, false);
}

const tokenForm = (extra, creds) => formBody({ client_key: creds.clientKey, client_secret: creds.clientSecret, ...extra });

/** code -> {accessToken, refreshToken, expiresAt, openId, scope} (T2) */
async function exchangeCode({ http, code, redirectUri, creds, now = Date.now() }) {
  const c = creds || credentials();
  const r = await http.json('POST', API + TOKEN_PATH, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: tokenForm({ code, grant_type: 'authorization_code', redirect_uri: redirectUri }, c),
  });
  if (!r.ok || !r.json || typeof r.json.access_token !== 'string') throw tiktokError(r, 'tt_code');
  if (typeof r.json.refresh_token !== 'string' || !r.json.refresh_token) throw new PublishError('tt_no_refresh_token', PUB.authExpired, false);
  return {
    accessToken: r.json.access_token,
    refreshToken: r.json.refresh_token,
    expiresAt: now + (Number(r.json.expires_in) || 86400) * 1000,
    openId: String(r.json.open_id || '').slice(0, 120),
    scope: String(r.json.scope || ''),
  };
}

/** The refresh token ROTATES on TikTok: whatever comes back must be stored (T3). */
async function refresh({ http, refreshToken, creds, now = Date.now() }) {
  const c = creds || credentials();
  const r = await http.json('POST', API + TOKEN_PATH, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: tokenForm({ grant_type: 'refresh_token', refresh_token: refreshToken }, c),
  });
  if (!r.ok || !r.json || typeof r.json.access_token !== 'string') throw tiktokError(r, 'tt_refresh');
  return {
    accessToken: r.json.access_token,
    refreshToken: typeof r.json.refresh_token === 'string' && r.json.refresh_token ? r.json.refresh_token : null,
    expiresAt: now + (Number(r.json.expires_in) || 86400) * 1000,
  };
}

/** Creator name + the privacy levels this creator is allowed to use (T5). */
async function creatorInfo({ http, accessToken }) {
  const r = await http.json('POST', API + CREATOR_INFO_PATH, { headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': JSON_CT }, body: '{}' });
  if (!r.ok || !r.json || !r.json.data) throw tiktokError(r, 'tt_creator');
  const d = r.json.data;
  return { username: String(d.creator_username || '').slice(0, 120), privacyOptions: Array.isArray(d.privacy_level_options) ? d.privacy_level_options.map(String) : [] };
}

function validateTarget({ post, config }) {
  const media = Array.isArray(post.media) ? post.media : [];
  const video = media.filter((m) => m.kind === 'video');
  if (!video.length) throw httpsError('invalid-argument', MSG.ttNeedsVideo);
  if (media.length > 1) throw httpsError('invalid-argument', 'טיקטוק מקבל סרטון אחד בלבד בפוסט.');
  if (String(post.text || '').length > Math.min(MAX_TITLE, config.maxTextChars)) throw httpsError('invalid-argument', MSG.textTooLong);
}

async function publish({ post, token, media, http, sleep, config }) {
  const item = (Array.isArray(media) ? media : []).find((m) => m.kind === 'video');
  if (!item) throw new PublishError('tt_no_video', PUB.unsupported, false);
  const title = String(post.title || post.text || '').slice(0, MAX_TITLE);
  const privacy = (config && config.networks.tiktok.defaultPrivacy) || PRIVACY_SELF_ONLY; // T10: SELF_ONLY unless audited
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': JSON_CT }; // T12

  const post_info = { title, privacy_level: privacy, disable_duet: false, disable_comment: false, disable_stitch: false }; // T6
  const source_info = USE_PULL_FROM_URL
    ? { source: 'PULL_FROM_URL', video_url: item.signedUrl } // T8
    : { source: 'FILE_UPLOAD', video_size: item.size, chunk_size: item.size, total_chunk_count: 1 }; // T6 (single chunk)

  const init = await http.json('POST', API + INIT_PATH, { headers, body: JSON.stringify({ post_info, source_info }) });
  if (!init.ok || !init.json || !init.json.data || !init.json.data.publish_id) throw tiktokError(init, 'tt_init');
  const publishId = String(init.json.data.publish_id);

  if (!USE_PULL_FROM_URL) {
    const uploadUrl = String(init.json.data.upload_url || '');
    if (!/^https:\/\//.test(uploadUrl)) throw new PublishError('tt_no_upload_url', PUB.transient, true);
    const bytes = await item.download();
    const up = await http.raw('PUT', uploadUrl, {
      headers: { 'Content-Type': item.contentType, 'Content-Range': `bytes 0-${bytes.length - 1}/${bytes.length}` }, // T7
      body: bytes,
      timeoutMs: http.UPLOAD_TIMEOUT_MS,
    });
    if (!up.ok) {
      if (up.status >= 500 || up.status === 429) throw new PublishError('tt_upload_5xx', PUB.transient, true);
      throw new PublishError(`tt_upload_http${up.status}`, PUB.mediaRejected, false);
    }
  }

  // Status (T9). PROCESSING is not a failure: the video is already with TikTok, so we report success
  // with the publish id and never re-send it (re-sending would duplicate the video).
  for (let i = 0; i < STATUS_POLLS; i++) {
    const s = await http.json('POST', API + STATUS_PATH, { headers, body: JSON.stringify({ publish_id: publishId }) });
    if (!s.ok || !s.json || !s.json.data) throw tiktokError(s, 'tt_status');
    const st = String(s.json.data.status || '');
    if (st === STATUS_DONE) {
      const ids = Array.isArray(s.json.data.publicaly_available_post_id) ? s.json.data.publicaly_available_post_id : [];
      return { externalId: String(ids[0] || publishId).slice(0, 120), state: 'published', note: privacy === PRIVACY_SELF_ONLY ? 'פורסם כפרטי (SELF_ONLY) - נדרש אישור TikTok לפרסום ציבורי' : '' };
    }
    if (st === STATUS_FAILED) throw new PublishError(`tt_failed_${String(s.json.data.fail_reason || '').slice(0, 40)}`, PUB.rejected, false);
    if (i === STATUS_POLLS - 1) break;
    await sleep(STATUS_POLL_MS);
  }
  return { externalId: publishId.slice(0, 120), state: 'processing', note: 'הסרטון נמסר לטיקטוק ונמצא בעיבוד' };
}

module.exports = {
  network: 'tiktok',
  label: 'TikTok',
  needsMedia: true,
  mediaKinds: ['video'],
  nativeSchedule: null, // T: no scheduling API
  secrets: [TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET],
  credentials,
  authorizeUrl,
  exchangeCode,
  refresh,
  creatorInfo,
  validateTarget,
  publish,
  SCOPES,
  TIKTOK_CLIENT_KEY,
  TIKTOK_CLIENT_SECRET,
  _internals: { AUTH_URL, API, TOKEN_PATH, INIT_PATH, STATUS_PATH, CREATOR_INFO_PATH, PRIVACY_SELF_ONLY, USE_PULL_FROM_URL, STATUS_DONE, STATUS_POLLS, MAX_TITLE },
};
