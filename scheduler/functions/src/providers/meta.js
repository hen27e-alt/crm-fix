'use strict';
/**
 * Meta (Facebook Pages + Instagram) shared layer: OAuth, long-lived token exchange, page / IG-account discovery.
 *
 * ---------------------------------------------------------------------------------------------
 * HOW MUCH OF THIS WAS VERIFIED?  NOTHING.
 * The build sandbox could not resolve developers.facebook.com (DNS blocked), and no Meta app, page or
 * Instagram business account was available. Every path, field, scope and enum below is the author's
 * recollection of the public Graph API and is therefore UNVERIFIED. Each one is a named constant so it
 * can be corrected in one place. The unit tests prove the code behaves as these constants say - they do
 * NOT prove the API behaves that way.
 *
 * VERIFY-WITH-DOCS checklist (repeated in SETUP.md section 12):
 *  [ ] M1  Graph version + hosts: https://graph.facebook.com/v21.0 , video uploads on https://graph-video.facebook.com/v21.0
 *  [ ] M2  Login dialog: https://www.facebook.com/v21.0/dialog/oauth?client_id&redirect_uri&state&response_type=code&scope=<comma list>
 *  [ ] M3  Code -> short-lived user token: GET /oauth/access_token?client_id&client_secret&redirect_uri&code
 *          -> {access_token, token_type, expires_in}
 *  [ ] M4  Short-lived -> long-lived (~60d) user token: GET /oauth/access_token?grant_type=fb_exchange_token
 *          &client_id&client_secret&fb_exchange_token=<short> -> {access_token, expires_in}
 *  [ ] M5  Pages of the user: GET /me/accounts?fields=id,name,access_token,instagram_business_account{id,username}
 *          (paged via data[] + paging.next). A PAGE token minted from a LONG-LIVED user token does not expire.
 *  [ ] M6  Scopes needed: pages_show_list, pages_manage_posts, pages_read_engagement, business_management,
 *          instagram_basic, instagram_content_publish  (+ App Review / Advanced Access for a page you do not own)
 *  [ ] M7  Token debug: GET /debug_token?input_token&access_token=<app_id>|<app_secret> -> data.expires_at (0 = never)
 *  [ ] M8  Error shape: {error:{message, type, code, error_subcode, fbtrace_id}}; code 190 = invalid/expired token,
 *          code 4 / 17 / 32 / 613 = rate limiting, code 100 = bad parameter
 *  [ ] M9  appsecret_proof (sha256 HMAC of the token with the app secret) is required when the app enables it
 * ---------------------------------------------------------------------------------------------
 */
const crypto = require('node:crypto');
const { defineSecret } = require('firebase-functions/params');
const { PublishError, PUB } = require('../errors');
const { formBody } = require('../util');

const META_APP_ID = defineSecret('META_APP_ID');
const META_APP_SECRET = defineSecret('META_APP_SECRET');

// ---- UNVERIFIED META FACTS ---------------------------------------------------------------------
const GRAPH_VERSION = 'v21.0'; // M1
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`; // M1
const GRAPH_VIDEO = `https://graph-video.facebook.com/${GRAPH_VERSION}`; // M1
const DIALOG_URL = `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`; // M2
const TOKEN_PATH = '/oauth/access_token'; // M3 / M4
const ACCOUNTS_PATH = '/me/accounts'; // M5
const ACCOUNTS_FIELDS = 'id,name,access_token,instagram_business_account{id,username}'; // M5
const DEBUG_TOKEN_PATH = '/debug_token'; // M7
const SCOPES = Object.freeze(['pages_show_list', 'pages_manage_posts', 'pages_read_engagement', 'business_management', 'instagram_basic', 'instagram_content_publish']); // M6
const ERR_INVALID_TOKEN = Object.freeze([190]); // M8
const ERR_RATE = Object.freeze([4, 17, 32, 613]); // M8
const USE_APPSECRET_PROOF = true; // M9
const MAX_PAGES_LISTED = 50;

const credentials = () => ({ appId: META_APP_ID.value(), appSecret: META_APP_SECRET.value() });

const appsecretProof = (token, appSecret) => crypto.createHmac('sha256', appSecret).update(token).digest('hex'); // M9

/** Adds access_token (+ appsecret_proof) to a query object. */
function auth(params, token, appSecret) {
  const out = { ...params, access_token: token };
  if (USE_APPSECRET_PROOF && appSecret) out.appsecret_proof = appsecretProof(token, appSecret);
  return out;
}

const url = (base, path, params) => `${base}${path}?${formBody(params)}`;

/** Turns a Graph error body into the right PublishError (retryable or terminal). */
function graphError(r, where) {
  const e = (r.json && r.json.error) || {};
  const code = Number(e.code);
  const sub = Number(e.error_subcode) || 0;
  if (ERR_INVALID_TOKEN.includes(code)) return new PublishError(`${where}_token_${code}_${sub}`, PUB.authExpired, false); // M8
  if (ERR_RATE.includes(code) || r.status === 429) return new PublishError(`${where}_rate_${code}`, PUB.rateLimited, true); // M8
  if (r.status >= 500) return new PublishError(`${where}_5xx`, PUB.transient, true);
  return new PublishError(`${where}_http${r.status}_${code || 0}_${sub}`, PUB.rejected, false);
}

/** The Meta login URL the owner is sent to. */
function authorizeUrl({ appId, redirectUri, state, scopes = SCOPES }) {
  return url('', DIALOG_URL, { client_id: appId, redirect_uri: redirectUri, state, response_type: 'code', scope: scopes.join(','), auth_type: 'rerequest' }); // M2
}

/** code -> short-lived user token -> long-lived user token. Returns {userToken, expiresAt}. */
async function exchangeCode({ http, code, redirectUri, creds, now = Date.now() }) {
  const c = creds || credentials();
  const short = await http.json('GET', url(GRAPH, TOKEN_PATH, { client_id: c.appId, client_secret: c.appSecret, redirect_uri: redirectUri, code })); // M3
  if (!short.ok || !short.json || typeof short.json.access_token !== 'string') throw graphError(short, 'code_exchange');
  const long = await http.json('GET', url(GRAPH, TOKEN_PATH, { grant_type: 'fb_exchange_token', client_id: c.appId, client_secret: c.appSecret, fb_exchange_token: short.json.access_token })); // M4
  if (!long.ok || !long.json || typeof long.json.access_token !== 'string') throw graphError(long, 'long_lived');
  const ttl = Number(long.json.expires_in);
  return { userToken: long.json.access_token, expiresAt: Number.isFinite(ttl) && ttl > 0 ? now + ttl * 1000 : null };
}

/**
 * Pages the owner administers, with their page token and linked Instagram business account.
 * Returns [{pageId, name, pageToken, instagram:{id,username}|null}].
 */
async function listPages({ http, userToken, creds }) {
  const c = creds || credentials();
  const r = await http.json('GET', url(GRAPH, ACCOUNTS_PATH, auth({ fields: ACCOUNTS_FIELDS, limit: MAX_PAGES_LISTED }, userToken, c.appSecret))); // M5
  if (!r.ok || !r.json || !Array.isArray(r.json.data)) throw graphError(r, 'list_pages');
  return r.json.data.slice(0, MAX_PAGES_LISTED).map((p) => ({
    pageId: String(p.id || ''),
    name: String(p.name || '').slice(0, 120),
    pageToken: typeof p.access_token === 'string' ? p.access_token : '',
    instagram: p.instagram_business_account && p.instagram_business_account.id ? { id: String(p.instagram_business_account.id), username: String(p.instagram_business_account.username || '').slice(0, 120) } : null,
  }));
}

/** Expiry of a token as Meta sees it, or null when it never expires. */
async function tokenExpiry({ http, token, creds }) {
  const c = creds || credentials();
  const r = await http.json('GET', url(GRAPH, DEBUG_TOKEN_PATH, { input_token: token, access_token: `${c.appId}|${c.appSecret}` })); // M7
  if (!r.ok || !r.json || !r.json.data) throw graphError(r, 'debug_token');
  const exp = Number(r.json.data.expires_at);
  return !Number.isFinite(exp) || exp === 0 ? null : exp * 1000;
}

module.exports = {
  META_APP_ID,
  META_APP_SECRET,
  credentials,
  authorizeUrl,
  exchangeCode,
  listPages,
  tokenExpiry,
  graphError,
  auth,
  url,
  appsecretProof,
  SCOPES,
  GRAPH,
  GRAPH_VIDEO,
  GRAPH_VERSION,
  _internals: { DIALOG_URL, TOKEN_PATH, ACCOUNTS_PATH, DEBUG_TOKEN_PATH, ERR_INVALID_TOKEN, ERR_RATE, USE_APPSECRET_PROOF },
};
