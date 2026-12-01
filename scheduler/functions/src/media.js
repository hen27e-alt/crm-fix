'use strict';
/**
 * Media stored in Firebase Storage under  users/{uid}/media/{mediaId}
 *
 * The client uploads straight to that path with the Firebase SDK (storage.rules allow only the owner's own
 * path, only the MIME types below and only up to the size limits). The server then:
 *   - verifies, when the post is created, that the file really exists and that its real contentType/size
 *     (as Storage reports them, not as the client claims) are allowed;
 *   - hands the networks that FETCH media by URL (Facebook, Instagram, Telegram) a time-limited signed URL;
 *   - downloads the bytes for the networks that UPLOAD (YouTube, TikTok).
 *
 * `fileStore` is injected so no test ever touches Storage:
 *   { metadata(path) -> {size, contentType} | null,  signedUrl(path, expiresAtMs) -> string,  download(path) -> Buffer }
 */
const { MSG, httpsError, PublishError, PUB } = require('./errors');

const IMAGE_TYPES = Object.freeze({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' });
const VIDEO_TYPES = Object.freeze({ 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' });
const ALL_TYPES = Object.freeze({ ...IMAGE_TYPES, ...VIDEO_TYPES });
const MAX_ITEMS = 1; // one file per post for now: every network here takes at most one in a single call
const PATH_RE = /^users\/([A-Za-z0-9_-]{1,64})\/media\/([A-Za-z0-9_.-]{1,80})$/;

const kindOf = (contentType) => (IMAGE_TYPES[contentType] ? 'image' : VIDEO_TYPES[contentType] ? 'video' : null);
const mediaPath = (uid, mediaId) => `users/${uid}/media/${mediaId}`;
const allowedTypes = () => Object.keys(ALL_TYPES);

/**
 * Validates the media refs a client sent with a new post. Returns the normalized array to store
 * ({path, contentType, kind, size}) - always built from Storage's own metadata.
 */
async function validateRefs({ fileStore, uid, refs, config }) {
  const list = Array.isArray(refs) ? refs : [];
  if (!list.length) return [];
  if (list.length > MAX_ITEMS) throw httpsError('invalid-argument', 'ניתן לצרף קובץ מדיה אחד לפוסט.');
  const out = [];
  for (const r of list) {
    const path = r && typeof r.path === 'string' ? r.path : '';
    const m = PATH_RE.exec(path);
    if (!m || m[1] !== uid) throw httpsError('invalid-argument', MSG.mediaMissing);
    const meta = await fileStore.metadata(path);
    if (!meta) throw httpsError('not-found', MSG.mediaMissing);
    const contentType = String(meta.contentType || '').toLowerCase().split(';')[0].trim();
    const kind = kindOf(contentType);
    if (!kind) throw httpsError('invalid-argument', MSG.mediaType);
    const size = Number(meta.size);
    if (!Number.isFinite(size) || size <= 0) throw httpsError('invalid-argument', MSG.mediaMissing);
    const limit = kind === 'image' ? config.mediaMaxImageBytes : config.mediaMaxVideoBytes;
    if (size > limit) throw httpsError('invalid-argument', MSG.mediaTooBig);
    out.push({ path, contentType, kind, size });
  }
  return out;
}

/**
 * Turns the stored refs into what an adapter needs at publish time.
 * The signed URL lives `config.signedUrlMinutes` minutes - long enough for a network's fetcher to pull the
 * file (Instagram processes video asynchronously), short enough that a leaked URL stops working.
 */
async function resolve({ fileStore, media, config, now = Date.now() }) {
  const out = [];
  for (const m of Array.isArray(media) ? media : []) {
    const meta = await fileStore.metadata(m.path);
    if (!meta) throw new PublishError('media_gone', PUB.mediaRejected, false);
    const expiresAt = now + config.signedUrlMinutes * 60 * 1000;
    out.push({
      path: m.path,
      kind: m.kind,
      contentType: m.contentType,
      size: Number(meta.size) || m.size,
      signedUrl: await fileStore.signedUrl(m.path, expiresAt),
      expiresAt,
      download: () => fileStore.download(m.path),
    });
  }
  return out;
}

/** Firebase Storage implementation of the fileStore interface. */
function storageFileStore(bucket) {
  return {
    async metadata(path) {
      try {
        const [meta] = await bucket.file(path).getMetadata();
        return { size: Number(meta.size), contentType: meta.contentType };
      } catch (_) {
        return null;
      }
    },
    async signedUrl(path, expiresAtMs) {
      const [url] = await bucket.file(path).getSignedUrl({ version: 'v4', action: 'read', expires: expiresAtMs });
      return url;
    },
    async download(path) {
      const [buf] = await bucket.file(path).download();
      return buf;
    },
  };
}

module.exports = { IMAGE_TYPES, VIDEO_TYPES, ALL_TYPES, MAX_ITEMS, PATH_RE, kindOf, mediaPath, allowedTypes, validateRefs, resolve, storageFileStore };
