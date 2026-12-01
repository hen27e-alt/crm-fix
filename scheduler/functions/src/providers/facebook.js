'use strict';
/**
 * Facebook Page publisher.  Text, photo and video posts on a page the owner administers.
 *
 * Native scheduling: when the due time is still far enough ahead, the post is handed to Facebook with
 * `scheduled_publish_time` (published=false) and Facebook publishes it - so a late or failed scheduler run
 * cannot make the post late. When the due time is close (or already here) the post is published immediately.
 *
 * UNVERIFIED - the sandbox had no access to developers.facebook.com. See meta.js M1-M9 plus:
 *  [ ] F1  Text post: POST /{page-id}/feed  body: message, access_token  -> {id:"<pageid>_<postid>"}
 *  [ ] F2  Photo post: POST /{page-id}/photos  body: url=<public image url>, caption  -> {id, post_id}
 *  [ ] F3  Video post: POST /{page-id}/videos on graph-video.facebook.com  body: file_url=<public video url>,
 *          description, title  -> {id}
 *  [ ] F4  Scheduling: published=false + scheduled_publish_time=<unix seconds>, allowed window
 *          10 minutes .. 6 months ahead (FB_MIN_LEAD_SECONDS / FB_MAX_AHEAD_SECONDS)
 *  [ ] F5  The media URL must be publicly reachable by Facebook's fetcher (our signed Storage URL)
 *  [ ] F6  Page token from a long-lived user token does not expire (so there is nothing to refresh)
 *  [ ] F7  Duplicate protection: Facebook has no idempotency header; we rely on our own (post, account) key
 */
const { PublishError, PUB, MSG, httpsError } = require('../errors');
const meta = require('./meta');

// ---- UNVERIFIED FACEBOOK FACTS -----------------------------------------------------------------
const FEED_PATH = (pageId) => `/${encodeURIComponent(pageId)}/feed`; // F1
const PHOTOS_PATH = (pageId) => `/${encodeURIComponent(pageId)}/photos`; // F2
const VIDEOS_PATH = (pageId) => `/${encodeURIComponent(pageId)}/videos`; // F3
const FB_MIN_LEAD_SECONDS = 600; // F4: Facebook refuses a scheduled time less than 10 minutes ahead
const FB_MAX_AHEAD_SECONDS = 180 * 24 * 3600; // F4: ~6 months
const HANDOFF_MS = 30 * 60 * 1000; // how early WE hand a post over so Facebook does the scheduling
const MAX_MESSAGE = 5000;

/** Facebook can schedule for us, so the runner may claim the target before the due time. */
const nativeSchedule = Object.freeze({ handoffMs: HANDOFF_MS, minLeadMs: FB_MIN_LEAD_SECONDS * 1000, maxAheadMs: FB_MAX_AHEAD_SECONDS * 1000 });

function validateTarget({ post, config }) {
  const text = String(post.text || '');
  const media = Array.isArray(post.media) ? post.media : [];
  if (!text && !media.length) throw httpsError('invalid-argument', MSG.emptyText);
  if (text.length > Math.min(MAX_MESSAGE, config.maxTextChars)) throw httpsError('invalid-argument', MSG.textTooLong);
  if (media.length > 1) throw httpsError('invalid-argument', 'פייסבוק מקבל כאן קובץ מדיה אחד בלבד.');
}

async function publish({ post, account, token, media, http, now, plannedPublishAt }) {
  const pageId = String(account.externalId || '');
  if (!pageId) throw new PublishError('fb_no_page', PUB.notConfigured, false);
  const { appSecret } = meta.credentials();
  const text = String(post.text || '').slice(0, MAX_MESSAGE);
  const item = Array.isArray(media) && media.length ? media[0] : null;

  // Decide between "Facebook schedules it" and "publish now" (F4).
  const leadMs = Number.isFinite(plannedPublishAt) ? plannedPublishAt - now : 0;
  const useSchedule = leadMs >= FB_MIN_LEAD_SECONDS * 1000 && leadMs <= FB_MAX_AHEAD_SECONDS * 1000;
  const sched = useSchedule ? { published: false, scheduled_publish_time: Math.floor(plannedPublishAt / 1000) } : {};

  let base = meta.GRAPH;
  let path;
  let params;
  if (!item) {
    path = FEED_PATH(pageId); // F1
    params = { message: text, ...sched };
  } else if (item.kind === 'image') {
    path = PHOTOS_PATH(pageId); // F2
    params = { url: item.signedUrl, caption: text, ...sched }; // F5
  } else {
    base = meta.GRAPH_VIDEO; // F3
    path = VIDEOS_PATH(pageId);
    params = { file_url: item.signedUrl, description: text, ...sched }; // F5
  }

  const r = await http.json('POST', meta.url(base, path, meta.auth(params, token, appSecret)));
  if (!r.ok || !r.json) throw meta.graphError(r, 'fb_publish');
  const id = String(r.json.post_id || r.json.id || '');
  if (!id) throw new PublishError('fb_no_id', PUB.rejected, false);
  return { externalId: id.slice(0, 120), state: useSchedule ? 'scheduled' : 'published', note: useSchedule ? 'מתוזמן בפייסבוק עצמו' : '' };
}

module.exports = {
  network: 'facebook',
  label: 'Facebook Page',
  needsMedia: false,
  mediaKinds: ['image', 'video'],
  nativeSchedule,
  secrets: [meta.META_APP_ID, meta.META_APP_SECRET],
  validateTarget,
  publish,
  refresh: null, // F6: a page token minted from a long-lived user token does not expire
  _internals: { FEED_PATH, PHOTOS_PATH, VIDEOS_PATH, FB_MIN_LEAD_SECONDS, FB_MAX_AHEAD_SECONDS, HANDOFF_MS },
};
