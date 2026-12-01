'use strict';
/**
 * Instagram publisher (Instagram business/creator account linked to a Facebook page).
 * Container-then-publish: create a media container from a public URL, wait for it to finish processing,
 * then publish it. Instagram has NO native scheduling in this API, so the container is created and
 * published at the due time.
 *
 * TEXT-ONLY IS IMPOSSIBLE on Instagram: a target with no image/video is rejected when the post is
 * SCHEDULED (validateTarget), not hours later at publish time.
 *
 * UNVERIFIED - the sandbox had no access to developers.facebook.com. See meta.js M1-M9 plus:
 *  [ ] I1  Container: POST /{ig-user-id}/media  body: image_url | video_url, caption,
 *          media_type=REELS for video (IMAGE is the default for a photo) -> {id}
 *  [ ] I2  Publish: POST /{ig-user-id}/media_publish  body: creation_id=<container id> -> {id}
 *  [ ] I3  Container status: GET /{container-id}?fields=status_code,status -> IN_PROGRESS | FINISHED | ERROR | EXPIRED
 *  [ ] I4  A video container needs processing time; publishing before FINISHED fails
 *  [ ] I5  Caption limit 2200 characters; up to 30 hashtags
 *  [ ] I6  The media URL must be publicly reachable by Instagram's fetcher (our signed Storage URL);
 *          JPEG/PNG for images, MP4/MOV for video
 *  [ ] I7  Publishing limit: 50 published posts per 24 hours per account
 *  [ ] I8  Errors arrive in the same Graph {error:{code,error_subcode}} shape as Facebook
 */
const { PublishError, PUB, MSG, httpsError } = require('../errors');
const meta = require('./meta');

// ---- UNVERIFIED INSTAGRAM FACTS ----------------------------------------------------------------
const MEDIA_PATH = (igId) => `/${encodeURIComponent(igId)}/media`; // I1
const PUBLISH_PATH = (igId) => `/${encodeURIComponent(igId)}/media_publish`; // I2
const STATUS_FIELDS = 'status_code,status'; // I3
const VIDEO_MEDIA_TYPE = 'REELS'; // I1
const STATUS_DONE = 'FINISHED'; // I3
const STATUS_WORKING = 'IN_PROGRESS'; // I3
const STATUS_BAD = Object.freeze(['ERROR', 'EXPIRED']); // I3
const MAX_CAPTION = 2200; // I5
const STATUS_POLLS = 10; // I4
const STATUS_POLL_MS = 6000; // I4

function validateTarget({ post, config }) {
  const media = Array.isArray(post.media) ? post.media : [];
  if (!media.length) throw httpsError('invalid-argument', MSG.igNeedsMedia); // the whole point: fail at scheduling time
  if (media.length > 1) throw httpsError('invalid-argument', MSG.igOneMedia);
  if (media[0].kind !== 'image' && media[0].kind !== 'video') throw httpsError('invalid-argument', MSG.mediaType);
  if (String(post.text || '').length > Math.min(MAX_CAPTION, config.maxTextChars)) throw httpsError('invalid-argument', MSG.textTooLong);
}

async function publish({ post, account, token, media, http, sleep, idemKey }) {
  const igId = String(account.externalId || '');
  if (!igId) throw new PublishError('ig_no_account', PUB.notConfigured, false);
  const item = Array.isArray(media) && media.length ? media[0] : null;
  if (!item) throw new PublishError('ig_no_media', PUB.unsupported, false); // belt and braces: validateTarget already refused
  const { appSecret } = meta.credentials();
  const caption = String(post.text || '').slice(0, MAX_CAPTION);

  // 1. container (I1)
  const params = item.kind === 'video' ? { video_url: item.signedUrl, media_type: VIDEO_MEDIA_TYPE, caption } : { image_url: item.signedUrl, caption };
  const c = await http.json('POST', meta.url(meta.GRAPH, MEDIA_PATH(igId), meta.auth(params, token, appSecret)));
  if (!c.ok || !c.json || !c.json.id) throw meta.graphError(c, 'ig_container');
  const containerId = String(c.json.id);

  // 2. wait for processing (I3/I4)
  for (let i = 0; i < STATUS_POLLS; i++) {
    const s = await http.json('GET', meta.url(meta.GRAPH, `/${encodeURIComponent(containerId)}`, meta.auth({ fields: STATUS_FIELDS }, token, appSecret)));
    if (!s.ok || !s.json) throw meta.graphError(s, 'ig_status');
    const code = String(s.json.status_code || '');
    if (code === STATUS_DONE) break;
    if (STATUS_BAD.includes(code)) throw new PublishError(`ig_container_${code}`, PUB.mediaRejected, false);
    if (code !== STATUS_WORKING && code !== '') throw new PublishError(`ig_container_${code}`, PUB.rejected, false);
    if (i === STATUS_POLLS - 1) throw new PublishError('ig_container_timeout', PUB.transient, true); // next run retries; the container id is re-created (I3 containers expire by themselves)
    await sleep(STATUS_POLL_MS);
  }

  // 3. publish (I2). `idemKey` is ours, not Instagram's: Instagram has no idempotency header,
  //    so double-posting is prevented by the publishes/{idemKey} reservation in the runner.
  void idemKey;
  const p = await http.json('POST', meta.url(meta.GRAPH, PUBLISH_PATH(igId), meta.auth({ creation_id: containerId }, token, appSecret)));
  if (!p.ok || !p.json || !p.json.id) throw meta.graphError(p, 'ig_publish');
  return { externalId: String(p.json.id).slice(0, 120), state: 'published', note: '' };
}

module.exports = {
  network: 'instagram',
  label: 'Instagram',
  needsMedia: true,
  mediaKinds: ['image', 'video'],
  nativeSchedule: null, // I: no scheduled publishing in this API
  secrets: [meta.META_APP_ID, meta.META_APP_SECRET],
  validateTarget,
  publish,
  refresh: null, // the page token is used for Instagram too (M5/F6)
  _internals: { MEDIA_PATH, PUBLISH_PATH, STATUS_DONE, STATUS_WORKING, STATUS_BAD, MAX_CAPTION, STATUS_POLLS },
};
