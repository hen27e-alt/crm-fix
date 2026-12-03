'use strict';
/**
 * Content studio — the server side of `content/{itemId}`.
 *
 * One idea is written once and adapted per network (`variants{}`), approved, then handed to the
 * **scheduler package** (`scheduler/functions` → `createScheduledPost`) for the actual publishing.
 * Nothing here talks to a social network, uploads anything, or retries a publish: that is the
 * scheduler's job and it is not duplicated.
 *
 * Everything is a pure-ish core: Firestore, Storage and the scheduler are injected, so every test
 * runs offline with fakes (the same shape club-kit and scheduler use).
 *
 *   content/{itemId}
 *     kind      'post' | 'ad'
 *     siteId, title, body
 *     media[]   [{path, kind, contentType, size, width?, height?}]  — always rebuilt from Storage
 *     networks[]  ['facebook','instagram','tiktok','youtube','telegram']
 *     variants{}  { <network>: {text, title?, hashtags?, note?} }    — per-network copy
 *     creative{}  (kind==='ad') {headline, primaryText, cta, size, exportPath?}
 *     status    'draft' | 'approved' | 'scheduled' | 'published'
 *     scheduledPostId?   the first scheduler post id (contract field)
 *     scheduledPosts[]   [{network, postId, accountIds[]}] — one scheduler post per network
 *     scheduledAt?, approvedAt?, publishedAt?, ownerUid, createdAt, updatedAt
 *
 * The client NEVER writes this document. `status` only moves through the transitions below, and only
 * `scheduleContent` may reach 'scheduled', only the server-side sync may reach 'published'.
 *
 * UNVERIFIED: every per-network limit in NETWORKS is the author's recollection of the public docs.
 * The sandbox proxy refused developers.facebook.com / developers.google.com / developers.tiktok.com /
 * core.telegram.org (HTTP 403 on CONNECT), so nothing could be checked against live documentation.
 * See the VERIFY-WITH-DOCS table in `suite/STUDIO.md`.
 */

// HttpsError when we run inside functions; a look-alike when we run in an offline unit test.
let HttpsErrorCtor = null;
try {
  // eslint-disable-next-line global-require
  ({ HttpsError: HttpsErrorCtor } = require('firebase-functions/v2/https'));
} catch (_) {
  HttpsErrorCtor = null;
}

class ContentError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ContentError';
    this.code = code;
  }
}

function httpsError(code, message) {
  return HttpsErrorCtor ? new HttpsErrorCtor(code, message) : new ContentError(code, message);
}

/** Anything thrown out of here is already client-safe; anything else becomes a generic Hebrew error. */
function toClientError(err) {
  if (err && (err instanceof ContentError || (HttpsErrorCtor && err instanceof HttpsErrorCtor))) return err;
  return httpsError('internal', MSG.internal);
}

// ---------------------------------------------------------------- Hebrew messages
const MSG = Object.freeze({
  unauthenticated: 'יש להתחבר כדי להמשיך.',
  notOwner: 'רק הבעלים יכול לנהל תוכן.',
  badRequest: 'הבקשה אינה תקינה. נסו לרענן את הדף.',
  notFound: 'הפריט לא נמצא.',
  badKind: 'סוג התוכן אינו תקין (פוסט או קריאייטיב).',
  badSite: 'מזהה האתר אינו תקין.',
  emptyBody: 'אין תוכן לשמור. כתבו טקסט או צרפו מדיה.',
  titleTooLong: 'הכותרת ארוכה מהמותר.',
  bodyTooLong: 'הטקסט ארוך מהמותר.',
  noNetworks: 'בחרו לפחות רשת אחת.',
  badNetwork: 'אחת הרשתות שנבחרו אינה נתמכת.',
  dupNetwork: 'אותה רשת נבחרה יותר מפעם אחת.',
  badVariant: 'גרסה לרשת מתייחסת לרשת שלא נבחרה.',
  badStatus: 'סטטוס לא חוקי.',
  badTransition: 'לא ניתן לעבור מהסטטוס הנוכחי לסטטוס המבוקש.',
  lockedForEdit: 'פריט מתוזמן או שפורסם אינו ניתן לעריכה. בטלו את התזמון קודם.',
  needApproval: 'אפשר לתזמן רק פריט מאושר. אשרו אותו קודם.',
  alreadyScheduled: 'הפריט כבר מתוזמן.',
  badSchedule: 'מועד הפרסום אינו תקין. בחרו מועד עתידי.',
  tooFarAhead: 'מועד הפרסום רחוק מדי.',
  noAccounts: 'בחרו לפחות חשבון אחד לפרסום.',
  tooManyAccounts: 'נבחרו יותר מדי חשבונות.',
  dupAccount: 'אותו חשבון נבחר יותר מפעם אחת.',
  unknownAccount: 'אחד החשבונות שנבחרו אינו מחובר. חברו אותו מחדש במסך החיבורים.',
  accountDisabled: 'החשבון מנותק או שההרשאה פגה. חברו אותו מחדש.',
  accountNotSelected: 'נבחר חשבון של רשת שאינה מסומנת בפריט.',
  networkWithoutAccount: 'לרשת שנבחרה אין חשבון מחובר לפרסום.',
  mediaMissing: 'קובץ המדיה לא נמצא. העלו אותו מחדש.',
  mediaType: 'סוג הקובץ אינו נתמך. אפשר JPEG, PNG, WebP, MP4, MOV או WebM.',
  mediaTooBig: 'הקובץ גדול מהמותר.',
  tooManyMedia: 'ניתן לצרף קובץ מדיה אחד לפריט.',
  badMediaPath: 'נתיב הקובץ אינו תקין.',
  badDims: 'מידות התמונה אינן תקינות.',
  adNeedsHeadline: 'קריאייטיב מחייב כותרת.',
  adNeedsText: 'קריאייטיב מחייב טקסט ראשי.',
  adBadCta: 'כפתור הקריאה לפעולה אינו מהרשימה.',
  adBadSize: 'מידת הקריאייטיב אינה נתמכת.',
  schedulerFailed: 'התזמון נכשל בשלב ההעברה למתזמן. לא נוצר פרסום.',
  schedulerPartial: 'חלק מהרשתות תוזמנו וחלק נכשלו. בדקו את הפריט ותזמנו מחדש רק את מה שנכשל.',
  internal: 'אירעה שגיאה. נסו שוב מאוחר יותר.',
});

// ---------------------------------------------------------------- per-network constraints (UNVERIFIED)
/**
 * Mirrored for the browser in `suite/web/panel/studio-networks.js`; a unit test compares the two
 * tables so they cannot drift apart. The server is the authority — the panel only warns earlier.
 */
const NETWORKS = Object.freeze({
  facebook: Object.freeze({
    network: 'facebook',
    label: 'פייסבוק',
    maxText: 5000, // F-STUDIO-1
    maxTextWithMedia: 5000,
    maxTitle: 0, // Facebook has no separate title for a page post
    media: 'optional',
    mediaKinds: Object.freeze(['image', 'video']),
    maxMedia: 1, // the scheduler publishes one file per post
    maxHashtags: 0, // 0 = no documented limit
    aspects: Object.freeze(['1:1', '4:5', '9:16', '16:9']),
    privateOnly: false,
    needsReview: false,
    minLeadMinutes: 10, // Facebook refuses a native schedule less than 10 minutes ahead
    notes: 'פרסום לעמוד שאתם מנהלים עובד בלי אישור מיוחד.',
  }),
  instagram: Object.freeze({
    network: 'instagram',
    label: 'אינסטגרם',
    maxText: 2200, // I5
    maxTextWithMedia: 2200,
    maxTitle: 0,
    media: 'required', // I: a text-only Instagram post is impossible
    mediaKinds: Object.freeze(['image', 'video']),
    maxMedia: 1,
    maxHashtags: 30, // I5
    aspects: Object.freeze(['1:1', '4:5', '9:16']),
    privateOnly: false,
    needsReview: false,
    minLeadMinutes: 0,
    notes: 'חשבון עסקי/יוצר המקושר לעמוד פייסבוק. חובה תמונה או סרטון.',
  }),
  tiktok: Object.freeze({
    network: 'tiktok',
    label: 'טיקטוק',
    maxText: 2200, // T13
    maxTextWithMedia: 2200,
    maxTitle: 0,
    media: 'video',
    mediaKinds: Object.freeze(['video']),
    maxMedia: 1,
    maxHashtags: 0,
    aspects: Object.freeze(['9:16']),
    privateOnly: true, // T10: SELF_ONLY until the app passes TikTok's audit
    needsReview: true,
    minLeadMinutes: 0,
    notes: 'בלי בדיקת טיקטוק הסרטון עולה כפרטי (SELF_ONLY) ונראה רק לכם.',
  }),
  youtube: Object.freeze({
    network: 'youtube',
    label: 'יוטיוב',
    maxText: 5000, // Y8 description
    maxTextWithMedia: 5000,
    maxTitle: 100, // Y8 title
    media: 'video',
    mediaKinds: Object.freeze(['video']),
    maxMedia: 1,
    maxHashtags: 15, // YouTube ignores/rejects a description with too many tags
    aspects: Object.freeze(['16:9', '9:16']),
    privateOnly: true, // Y7: private only until the app is verified
    needsReview: true,
    minLeadMinutes: 15,
    notes: 'בלי אימות Google הסרטון עולה פרטי, וה-publishAt לא נאכף.',
  }),
  telegram: Object.freeze({
    network: 'telegram',
    label: 'טלגרם',
    maxText: 4096, // G6 sendMessage
    maxTextWithMedia: 1024, // G6 caption
    maxTitle: 0,
    media: 'optional',
    mediaKinds: Object.freeze(['image', 'video']),
    maxMedia: 1,
    maxHashtags: 0,
    aspects: Object.freeze(['1:1', '4:5', '9:16', '16:9']),
    privateOnly: false,
    needsReview: false,
    minLeadMinutes: 0,
    notes: 'עובד מלא ומיד, בלי אישורים.',
  }),
});

const NETWORK_NAMES = Object.freeze(Object.keys(NETWORKS));

/** Creative sizes the studio can render and export (canvas, no external image service). */
const CREATIVE_SIZES = Object.freeze({
  '1:1': Object.freeze({ id: '1:1', label: 'מרובע 1:1', width: 1080, height: 1080 }),
  '4:5': Object.freeze({ id: '4:5', label: 'מאונך 4:5', width: 1080, height: 1350 }),
  '9:16': Object.freeze({ id: '9:16', label: 'סטורי 9:16', width: 1080, height: 1920 }),
  '16:9': Object.freeze({ id: '16:9', label: 'רחב 16:9', width: 1920, height: 1080 }),
});
const ASPECTS = Object.freeze(Object.keys(CREATIVE_SIZES));

/** A closed list — the panel cannot invent a CTA. */
const CTAS = Object.freeze(['למידע נוסף', 'לקביעת תור', 'להרשמה', 'לרכישה', 'ליצירת קשר', 'להורדה', 'לצפייה']);

const STATUSES = Object.freeze(['draft', 'approved', 'scheduled', 'published']);
/** Who may ask for which move. 'client' = saveContent, 'schedule' = scheduleContent, 'server' = sync only. */
const TRANSITIONS = Object.freeze({
  draft: Object.freeze({ draft: 'client', approved: 'client' }),
  approved: Object.freeze({ approved: 'client', draft: 'client', scheduled: 'schedule' }),
  scheduled: Object.freeze({ published: 'server', approved: 'server' }), // un-schedule happens via the scheduler's cancel
  published: Object.freeze({}),
});

const IMAGE_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp']);
const VIDEO_TYPES = Object.freeze(['video/mp4', 'video/quicktime', 'video/webm']);

const LIMITS = Object.freeze({
  maxTitle: 300,
  maxBody: 5000,
  maxNote: 300,
  maxHeadline: 80,
  maxPrimaryText: 300,
  maxMedia: 1,
  maxAccounts: 8,
  maxImageBytes: 8 * 1024 * 1024,
  maxVideoBytes: 200 * 1024 * 1024,
  maxAheadMs: 180 * 24 * 3600 * 1000,
  pastGraceMs: 2 * 60 * 1000,
  maxList: 200,
  minDim: 200,
  maxDim: 10000,
});

// ---------------------------------------------------------------- small pure helpers
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/**
 * Two shapes are accepted:
 *   sites/{siteId}/media/{file}  — what `suite/storage.rules` lets the owner upload (the canonical one)
 *   users/{uid}/media/{file}     — what the scheduler package's own rules use
 * Anything else is refused. `parseMediaPath` says which one it is and who it belongs to.
 */
const SITE_MEDIA_RE = /^sites\/([A-Za-z0-9_-]{1,64})\/media\/([A-Za-z0-9_.-]{1,80})$/;
const USER_MEDIA_RE = /^users\/([A-Za-z0-9_-]{1,64})\/media\/([A-Za-z0-9_.-]{1,80})$/;
const isId = (v) => typeof v === 'string' && ID_RE.test(v);

function parseMediaPath(path, { uid, siteId }) {
  const s = SITE_MEDIA_RE.exec(path);
  if (s) return { scope: 'site', owner: s[1], file: s[2], ok: !siteId || s[1] === siteId };
  const u = USER_MEDIA_RE.exec(path);
  if (u) return { scope: 'user', owner: u[1], file: u[2], ok: u[1] === uid };
  return null;
}

/** Trims, normalises newlines, strips control characters, and caps the length. */
function cleanText(value, max) {
  if (value === null || value === undefined) return '';
  const s = String(value)
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
  return max ? s.slice(0, max) : s;
}

/** Hashtags in a text. Hebrew letters count, a lone '#' does not. */
function countHashtags(text) {
  const m = String(text || '').match(/(^|\s)#[\p{L}\p{N}_]+/gu);
  return m ? m.length : 0;
}

const mediaKind = (contentType) =>
  IMAGE_TYPES.includes(contentType) ? 'image' : VIDEO_TYPES.includes(contentType) ? 'video' : null;

/** Closest supported aspect ratio for w×h, or null when it is far from all of them. */
function aspectOf(width, height, tolerance = 0.06) {
  if (!(width > 0) || !(height > 0)) return null;
  const r = width / height;
  let best = null;
  let bestDiff = Infinity;
  for (const id of ASPECTS) {
    const s = CREATIVE_SIZES[id];
    const diff = Math.abs(r - s.width / s.height) / (s.width / s.height);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = id;
    }
  }
  return bestDiff <= tolerance ? best : null;
}

/** The copy that actually goes to one network: its variant, falling back to the shared body/title. */
function textFor(item, network) {
  const v = (item.variants && item.variants[network]) || {};
  const body = cleanText(v.text, LIMITS.maxBody) || cleanText(item.body, LIMITS.maxBody);
  const title = cleanText(v.title, LIMITS.maxTitle) || cleanText(item.title, LIMITS.maxTitle);
  return { text: body, title };
}

/**
 * Every problem that blocks publishing `item` to `network`, in Hebrew. Pure, and the single source of
 * truth for the composer's live warnings and for the server. An empty array means "this target is fine".
 */
function problemsFor(item, network) {
  const spec = NETWORKS[network];
  const out = [];
  if (!spec) return [MSG.badNetwork];
  const media = Array.isArray(item.media) ? item.media : [];
  const { text, title } = textFor(item, network);
  const hasImage = media.some((m) => m.kind === 'image');
  const hasVideo = media.some((m) => m.kind === 'video');

  if (spec.media === 'required' && !media.length) out.push(`${spec.label} מחייב תמונה או סרטון — הוסיפו מדיה או הסירו את הרשת.`);
  if (spec.media === 'video' && !hasVideo) out.push(`${spec.label} מחייב קובץ וידאו — הוסיפו סרטון או הסירו את הרשת.`);
  if (media.length > spec.maxMedia) out.push(`${spec.label} מקבל ${spec.maxMedia} קובץ מדיה בפוסט אחד.`);
  for (const m of media) {
    if (!spec.mediaKinds.includes(m.kind)) out.push(`${spec.label} אינו מקבל ${m.kind === 'image' ? 'תמונה' : 'סרטון'} בפוסט הזה.`);
  }

  const cap = media.length ? spec.maxTextWithMedia : spec.maxText;
  if (!text && !media.length) out.push(`${spec.label}: אין תוכן לפרסום.`);
  if (text.length > cap) out.push(`${spec.label}: הטקסט ${text.length} תווים, המותר ${cap}.`);
  if (spec.maxTitle && title.length > spec.maxTitle) out.push(`${spec.label}: הכותרת ${title.length} תווים, המותר ${spec.maxTitle}.`);
  if (spec.maxTitle && !title) out.push(`${spec.label} מחייב כותרת.`);
  if (spec.maxHashtags) {
    const n = countHashtags(text);
    if (n > spec.maxHashtags) out.push(`${spec.label}: ${n} האשטגים, המותר ${spec.maxHashtags}.`);
  }
  for (const m of media) {
    if (m.width && m.height) {
      const a = aspectOf(m.width, m.height);
      if (!a) out.push(`${spec.label}: יחס הצדדים של המדיה (${m.width}×${m.height}) אינו אחד מהיחסים הנתמכים. חתכו את התמונה.`);
      else if (!spec.aspects.includes(a)) out.push(`${spec.label}: יחס ${a} אינו נתמך. היחסים הנתמכים: ${spec.aspects.join(', ')}.`);
    }
    if (m.kind === 'image' && hasVideo) out.push(`${spec.label}: אי אפשר לשלוח תמונה וסרטון יחד.`);
  }
  if (hasImage && hasVideo) out.push('אפשר לצרף תמונה או סרטון, לא שניהם.');
  return [...new Set(out)];
}

/** Non-blocking Hebrew notices: what will happen but is not an error (private-only networks). */
function noticesFor(item, network) {
  const spec = NETWORKS[network];
  if (!spec) return [];
  const out = [];
  if (spec.privateOnly) out.push(`${spec.label}: עד לאישור הפלטפורמה הפרסום יהיה פרטי בלבד.`);
  if (spec.needsReview) out.push(`${spec.label}: נדרשת בדיקה של הפלטפורמה לפרסום ציבורי.`);
  return out;
}

/** { [network]: {problems[], notices[], ok, text, title, used, limit} } for the whole item. */
function checkTargets(item, networks = null) {
  const list = Array.isArray(networks) && networks.length ? networks : Array.isArray(item.networks) ? item.networks : [];
  const report = {};
  for (const n of list) {
    const spec = NETWORKS[n];
    const { text, title } = textFor(item, n);
    const media = Array.isArray(item.media) ? item.media : [];
    const problems = problemsFor(item, n);
    report[n] = {
      network: n,
      label: spec ? spec.label : n,
      problems,
      notices: noticesFor(item, n),
      ok: problems.length === 0,
      text,
      title,
      used: text.length,
      limit: spec ? (media.length ? spec.maxTextWithMedia : spec.maxText) : 0,
      hashtags: countHashtags(text),
      maxHashtags: spec ? spec.maxHashtags : 0,
    };
  }
  return report;
}

// ---------------------------------------------------------------- auth
function requireOwner(ctx) {
  const uid = ctx && ctx.uid ? String(ctx.uid) : '';
  if (!uid || !isId(uid)) throw httpsError('unauthenticated', MSG.unauthenticated);
  // Same rule as index.js: an empty ownerUid in the config means "any signed-in user" (local dev only).
  const owner = ctx && ctx.ownerUid ? String(ctx.ownerUid) : '';
  if (owner && uid !== owner) throw httpsError('permission-denied', MSG.notOwner);
  return uid;
}

// ---------------------------------------------------------------- media
/**
 * Validates the media refs the panel sent. The result is always rebuilt from Storage's own metadata —
 * the client's claims about type and size are never stored. `width`/`height` come from the custom
 * metadata the panel writes at upload time (Storage does not decode images), so they are advisory:
 * the hard checks are the path, the real content type and the real size.
 */
async function validateMediaRefs({ fileStore, uid, refs, siteId = '' }) {
  const list = Array.isArray(refs) ? refs : [];
  if (!list.length) return [];
  if (list.length > LIMITS.maxMedia) throw httpsError('invalid-argument', MSG.tooManyMedia);
  const out = [];
  for (const r of list) {
    const path = r && typeof r.path === 'string' ? r.path : '';
    const m = parseMediaPath(path, { uid, siteId });
    if (!m) throw httpsError('invalid-argument', MSG.badMediaPath);
    if (!m.ok) throw httpsError('permission-denied', MSG.badMediaPath);
    const meta = await fileStore.metadata(path);
    if (!meta) throw httpsError('not-found', MSG.mediaMissing);
    const contentType = String(meta.contentType || '').toLowerCase().split(';')[0].trim();
    const kind = mediaKind(contentType);
    if (!kind) throw httpsError('invalid-argument', MSG.mediaType);
    const size = Number(meta.size);
    if (!Number.isFinite(size) || size <= 0) throw httpsError('invalid-argument', MSG.mediaMissing);
    const limit = kind === 'image' ? LIMITS.maxImageBytes : LIMITS.maxVideoBytes;
    if (size > limit) throw httpsError('invalid-argument', MSG.mediaTooBig);
    const custom = meta.metadata || {};
    const width = Number(custom.width || meta.width || 0) || 0;
    const height = Number(custom.height || meta.height || 0) || 0;
    if (width || height) {
      if (width < LIMITS.minDim || height < LIMITS.minDim || width > LIMITS.maxDim || height > LIMITS.maxDim) {
        throw httpsError('invalid-argument', MSG.badDims);
      }
    }
    const item = { path, contentType, kind, size };
    if (width && height) {
      item.width = width;
      item.height = height;
      item.aspect = aspectOf(width, height) || '';
    }
    const thumb = typeof r.thumbPath === 'string' ? parseMediaPath(r.thumbPath, { uid, siteId }) : null;
    if (thumb && thumb.ok) {
      item.thumbPath = r.thumbPath;
    }
    out.push(item);
  }
  return out;
}

/**
 * Registers an uploaded file in the media library so the panel can list and reuse it.
 * Storage holds the bytes; this document holds only metadata that Storage confirmed.
 */
async function registerMediaCore({ db, fileStore, uid, ownerUid, data, now = Date.now() }) {
  requireOwner({ uid, ownerUid });
  const d = data && typeof data === 'object' ? data : {};
  const siteId = cleanText(d.siteId, 64);
  if (!isId(siteId)) throw httpsError('invalid-argument', MSG.badSite);
  const [media] = await validateMediaRefs({ fileStore, uid, siteId, refs: [{ path: d.path, thumbPath: d.thumbPath }] });
  const mediaId = parseMediaPath(media.path, { uid, siteId }).file.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
  const doc = {
    ...media,
    mediaId,
    siteId,
    ownerUid: uid,
    name: cleanText(d.name, 120) || mediaId,
    createdAt: now,
    updatedAt: now,
  };
  await db.collection('media').doc(mediaId).set(doc);
  return { mediaId, ...doc };
}

/**
 * The library the panel shows. Storage is closed to clients (`storage.rules`: `allow read: if false`),
 * so each item carries a short-lived signed URL minted here, exactly like the scheduler does for the
 * networks' fetchers. Without a `fileStore` the list still works, just without pictures.
 */
async function listMediaCore({ db, fileStore = null, uid, ownerUid, data = {}, now = Date.now(), signedUrlMinutes = 60 }) {
  requireOwner({ uid, ownerUid });
  const limit = Math.min(Number(data.limit) || 60, LIMITS.maxList);
  let q = db.collection('media').where('ownerUid', '==', uid);
  if (data.siteId) {
    if (!isId(String(data.siteId))) throw httpsError('invalid-argument', MSG.badSite);
    q = q.where('siteId', '==', String(data.siteId));
  }
  const snap = await q.limit(limit).get();
  const items = snap.docs.map((s) => ({ mediaId: s.id, ...s.data() }));
  if (fileStore && typeof fileStore.signedUrl === 'function') {
    const expiresAt = now + Math.min(Math.max(signedUrlMinutes, 5), 240) * 60 * 1000;
    for (const item of items) {
      try {
        item.url = await fileStore.signedUrl(item.thumbPath || item.path, expiresAt);
        item.urlExpiresAt = expiresAt;
      } catch (_) {
        item.url = ''; // a missing file must not break the whole library
      }
    }
  }
  return { items };
}

// ---------------------------------------------------------------- the item itself
function parseNetworks(value) {
  const list = Array.isArray(value) ? value.map((n) => cleanText(n, 32)) : [];
  if (!list.length) throw httpsError('invalid-argument', MSG.noNetworks);
  if (new Set(list).size !== list.length) throw httpsError('invalid-argument', MSG.dupNetwork);
  for (const n of list) if (!NETWORKS[n]) throw httpsError('invalid-argument', MSG.badNetwork);
  return list;
}

function parseVariants(value, networks) {
  const src = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const out = {};
  for (const [network, v] of Object.entries(src)) {
    if (!NETWORKS[network]) throw httpsError('invalid-argument', MSG.badNetwork);
    if (!networks.includes(network)) throw httpsError('invalid-argument', MSG.badVariant);
    const obj = v && typeof v === 'object' ? v : {};
    const variant = { text: cleanText(obj.text, LIMITS.maxBody) };
    const title = cleanText(obj.title, LIMITS.maxTitle);
    if (title) variant.title = title;
    const note = cleanText(obj.note, LIMITS.maxNote);
    if (note) variant.note = note;
    out[network] = variant;
  }
  return out;
}

function parseCreative(value, kind) {
  if (kind !== 'ad') return null;
  const d = value && typeof value === 'object' ? value : {};
  const headline = cleanText(d.headline, LIMITS.maxHeadline);
  const primaryText = cleanText(d.primaryText, LIMITS.maxPrimaryText);
  const cta = cleanText(d.cta, 40);
  const size = cleanText(d.size, 8);
  if (!headline) throw httpsError('invalid-argument', MSG.adNeedsHeadline);
  if (!primaryText) throw httpsError('invalid-argument', MSG.adNeedsText);
  if (!CTAS.includes(cta)) throw httpsError('invalid-argument', MSG.adBadCta);
  if (!CREATIVE_SIZES[size]) throw httpsError('invalid-argument', MSG.adBadSize);
  const out = { headline, primaryText, cta, size };
  const subtitle = cleanText(d.subtitle, LIMITS.maxPrimaryText);
  if (subtitle) out.subtitle = subtitle;
  const preset = cleanText(d.preset, 40);
  if (preset) out.preset = preset;
  if (typeof d.exportPath === 'string' && (SITE_MEDIA_RE.test(d.exportPath) || USER_MEDIA_RE.test(d.exportPath))) out.exportPath = d.exportPath;
  return out;
}

function assertTransition(from, to, by) {
  if (!STATUSES.includes(to)) throw httpsError('invalid-argument', MSG.badStatus);
  const allowed = TRANSITIONS[from] || {};
  const who = allowed[to];
  if (!who) throw httpsError('failed-precondition', MSG.badTransition);
  if (who !== by) {
    // e.g. the panel asking for 'scheduled' directly, or for 'published'
    throw httpsError('failed-precondition', to === 'scheduled' ? MSG.needApproval : MSG.badTransition);
  }
}

/**
 * Creates or updates a content item. The panel may only ask for 'draft' or 'approved'; a scheduled or
 * published item is read-only here. Everything the composer checks is checked again, from scratch.
 */
async function saveContentCore({ db, fileStore, uid, ownerUid, data, now = Date.now() }) {
  requireOwner({ uid, ownerUid });
  const d = data && typeof data === 'object' ? data : {};

  const itemId = d.itemId === undefined || d.itemId === null || d.itemId === '' ? '' : String(d.itemId);
  if (itemId && !isId(itemId)) throw httpsError('invalid-argument', MSG.badRequest);

  const ref = itemId ? db.collection('content').doc(itemId) : db.collection('content').doc();
  const snap = itemId ? await ref.get() : null;
  if (itemId && (!snap || !snap.exists)) throw httpsError('not-found', MSG.notFound);
  const prev = snap && snap.exists ? snap.data() : null;
  if (prev && prev.ownerUid && prev.ownerUid !== uid) throw httpsError('permission-denied', MSG.notOwner);
  const from = prev ? String(prev.status || 'draft') : 'draft';
  if (from === 'scheduled' || from === 'published') throw httpsError('failed-precondition', MSG.lockedForEdit);

  const kind = cleanText(d.kind, 8) || 'post';
  if (kind !== 'post' && kind !== 'ad') throw httpsError('invalid-argument', MSG.badKind);
  const siteId = cleanText(d.siteId, 64) || (prev && prev.siteId) || '';
  if (!isId(siteId)) throw httpsError('invalid-argument', MSG.badSite);

  const title = cleanText(d.title, LIMITS.maxTitle + 1);
  if (title.length > LIMITS.maxTitle) throw httpsError('invalid-argument', MSG.titleTooLong);
  const body = cleanText(d.body, LIMITS.maxBody + 1);
  if (body.length > LIMITS.maxBody) throw httpsError('invalid-argument', MSG.bodyTooLong);

  const networks = parseNetworks(d.networks);
  const variants = parseVariants(d.variants, networks);
  const media = await validateMediaRefs({ fileStore, uid, siteId, refs: d.media });
  const creative = parseCreative(d.creative, kind);
  if (!body && !media.length && !Object.values(variants).some((v) => v.text)) {
    throw httpsError('invalid-argument', MSG.emptyBody);
  }

  const wanted = cleanText(d.status, 16) || from;
  const draft = { kind, siteId, title, body, media, networks, variants, creative };
  if (wanted !== from) assertTransition(from, wanted, 'client');

  // Approval is the gate: an item may only become 'approved' when every selected target can really ship.
  const report = checkTargets(draft, networks);
  const blocking = Object.values(report).flatMap((r) => r.problems);
  if (wanted === 'approved' && blocking.length) throw httpsError('failed-precondition', blocking[0]);

  const doc = {
    kind,
    siteId,
    title,
    body,
    media,
    networks,
    variants,
    status: wanted,
    ownerUid: uid,
    createdAt: prev ? prev.createdAt || now : now,
    updatedAt: now,
    approvedAt: wanted === 'approved' ? (from === 'approved' && prev ? prev.approvedAt || now : now) : null,
    scheduledAt: null,
    publishedAt: null,
    scheduledPostId: '',
    scheduledPosts: [],
    problems: blocking,
  };
  if (creative) doc.creative = creative;
  await ref.set(doc);
  return { itemId: ref.id, ...doc, targets: report };
}

function parseScheduledAt(value, now) {
  if (value === null || value === undefined || value === '') return now;
  const ms = typeof value === 'string' && !/^\d+$/.test(value) ? Date.parse(value) : Number(value);
  if (!Number.isFinite(ms)) throw httpsError('invalid-argument', MSG.badSchedule);
  if (ms < now - LIMITS.pastGraceMs) throw httpsError('invalid-argument', MSG.badSchedule);
  if (ms > now + LIMITS.maxAheadMs) throw httpsError('invalid-argument', MSG.tooFarAhead);
  return Math.max(ms, now);
}

/**
 * Hands an approved item to the scheduler package. One scheduler post per network, so each network
 * gets its own variant text; the accounts are grouped by the network they belong to.
 *
 * `scheduler.createScheduledPost({uid, data})` is the scheduler's own entry point (its
 * `createPostCore` / `createScheduledPost` callable). Scheduling, retries, publishing and the
 * per-target status all stay there — nothing is reimplemented here.
 */
async function scheduleContentCore({ db, fileStore, uid, ownerUid, scheduler, data, now = Date.now() }) {
  requireOwner({ uid, ownerUid });
  const d = data && typeof data === 'object' ? data : {};
  const itemId = String(d.itemId || '');
  if (!isId(itemId)) throw httpsError('invalid-argument', MSG.badRequest);

  const ref = db.collection('content').doc(itemId);
  const snap = await ref.get();
  if (!snap.exists) throw httpsError('not-found', MSG.notFound);
  const item = snap.data();
  if (item.ownerUid && item.ownerUid !== uid) throw httpsError('permission-denied', MSG.notOwner);
  if (item.status === 'scheduled') throw httpsError('failed-precondition', MSG.alreadyScheduled);
  if (item.status !== 'approved') throw httpsError('failed-precondition', MSG.needApproval);

  const ids = Array.isArray(d.accountIds) ? d.accountIds.map(String) : [];
  if (!ids.length) throw httpsError('invalid-argument', MSG.noAccounts);
  if (ids.length > LIMITS.maxAccounts) throw httpsError('invalid-argument', MSG.tooManyAccounts);
  if (new Set(ids).size !== ids.length) throw httpsError('invalid-argument', MSG.dupAccount);
  for (const id of ids) if (!isId(id)) throw httpsError('invalid-argument', MSG.badRequest);

  const scheduledAt = parseScheduledAt(d.scheduledAt, now);

  // Re-read the media from Storage: the file may have been deleted since the item was approved.
  const media = await validateMediaRefs({ fileStore, uid, siteId: item.siteId || '', refs: item.media });
  const networks = parseNetworks(item.networks);
  const draft = { ...item, media, networks };

  // Group the chosen accounts by network, straight from the scheduler's own account documents.
  const byNetwork = new Map();
  for (const id of ids) {
    const accSnap = await db.collection('users').doc(uid).collection('accounts').doc(id).get();
    if (!accSnap.exists) throw httpsError('not-found', MSG.unknownAccount);
    const acc = accSnap.data();
    if (String(acc.status || '') !== 'active') throw httpsError('failed-precondition', MSG.accountDisabled);
    const network = String(acc.network || '');
    if (!NETWORKS[network]) throw httpsError('failed-precondition', MSG.badNetwork);
    if (!networks.includes(network)) throw httpsError('failed-precondition', MSG.accountNotSelected);
    if (!byNetwork.has(network)) byNetwork.set(network, []);
    byNetwork.get(network).push(id);
  }
  for (const n of networks) if (!byNetwork.has(n)) throw httpsError('failed-precondition', MSG.networkWithoutAccount);

  // Everything is re-validated here, not only at save time.
  const report = checkTargets(draft, networks);
  for (const n of networks) {
    const r = report[n];
    if (r && r.problems.length) throw httpsError('failed-precondition', r.problems[0]);
  }

  const created = [];
  const failed = [];
  for (const [network, accountIds] of byNetwork) {
    const { text, title } = textFor(draft, network);
    try {
      const res = await scheduler.createScheduledPost({
        uid,
        data: {
          text,
          title,
          media: media.map((m) => ({ path: m.path })),
          accountIds,
          scheduledAt,
        },
      });
      const postId = res && (res.postId || res.id) ? String(res.postId || res.id) : '';
      if (!postId) throw new Error('no postId');
      created.push({ network, postId, accountIds });
    } catch (err) {
      failed.push({ network, reason: err && err.message ? String(err.message).slice(0, 200) : MSG.schedulerFailed });
      break; // stop at the first failure: do not keep handing out posts we may have to explain away
    }
  }

  if (!created.length) {
    const reason = failed.length && failed[0].reason ? failed[0].reason : MSG.schedulerFailed;
    throw httpsError('unavailable', reason);
  }

  const update = {
    status: 'scheduled',
    scheduledAt,
    scheduledPostId: created[0].postId,
    scheduledPosts: created,
    scheduleErrors: failed,
    updatedAt: now,
  };
  await ref.set({ ...item, ...update });
  if (failed.length) throw httpsError('unavailable', MSG.schedulerPartial);
  return { itemId, ...update, targets: report };
}

/**
 * Server-side status sync: the scheduler owns `users/{uid}/posts/{postId}`, so the studio copies the
 * outcome back onto the item. Only the server may call this (never a panel callable).
 * `postStates` is [{postId, status}] as the scheduler reports it.
 */
async function markPublishedCore({ db, uid, itemId, postStates = [], now = Date.now() }) {
  if (!isId(uid) || !isId(itemId)) throw httpsError('invalid-argument', MSG.badRequest);
  const ref = db.collection('content').doc(itemId);
  const snap = await ref.get();
  if (!snap.exists) throw httpsError('not-found', MSG.notFound);
  const item = snap.data();
  if (item.ownerUid && item.ownerUid !== uid) throw httpsError('permission-denied', MSG.notOwner);
  if (item.status !== 'scheduled') throw httpsError('failed-precondition', MSG.badTransition);

  const states = Array.isArray(postStates) ? postStates : [];
  const wanted = new Set((item.scheduledPosts || []).map((p) => p.postId));
  const seen = states.filter((s) => wanted.has(String(s.postId)));
  const done = seen.filter((s) => s.status === 'done' || s.status === 'partial');
  if (!wanted.size || done.length !== wanted.size) {
    // nothing to do yet: the scheduler has not finished every network
    return { itemId, status: item.status, publishedAt: item.publishedAt || null, pending: wanted.size - done.length };
  }
  assertTransition('scheduled', 'published', 'server');
  const update = { status: 'published', publishedAt: now, updatedAt: now };
  await ref.set({ ...item, ...update });
  return { itemId, ...update };
}

/** The calendar's list. Owner-only; the rules may also allow a direct read, this is the safe path. */
async function listContentCore({ db, uid, ownerUid, data = {} }) {
  requireOwner({ uid, ownerUid });
  const d = data && typeof data === 'object' ? data : {};
  const limit = Math.min(Number(d.limit) || 100, LIMITS.maxList);
  let q = db.collection('content').where('ownerUid', '==', uid);
  if (d.siteId) {
    if (!isId(String(d.siteId))) throw httpsError('invalid-argument', MSG.badSite);
    q = q.where('siteId', '==', String(d.siteId));
  }
  if (d.status) {
    const s = String(d.status);
    if (!STATUSES.includes(s)) throw httpsError('invalid-argument', MSG.badStatus);
    q = q.where('status', '==', s);
  }
  const snap = await q.limit(limit).get();
  let items = snap.docs.map((s) => ({ itemId: s.id, ...s.data() }));
  const fromMs = Number(d.from);
  const toMs = Number(d.to);
  if (Number.isFinite(fromMs)) items = items.filter((i) => !i.scheduledAt || i.scheduledAt >= fromMs);
  if (Number.isFinite(toMs)) items = items.filter((i) => !i.scheduledAt || i.scheduledAt <= toMs);
  return { items };
}

// ---------------------------------------------------------------- wiring for index.js
/**
 * Firebase Storage behind the `fileStore` interface the cores use:
 *   metadata(path) -> {size, contentType, metadata{width,height}} | null
 *   signedUrl(path, expiresAtMs) -> string
 * The Admin SDK bypasses storage.rules, which is why `allow read: if false` is fine for the client.
 */
function storageFileStore(bucket) {
  return {
    async metadata(path) {
      try {
        const [meta] = await bucket.file(path).getMetadata();
        return meta ? { size: Number(meta.size), contentType: meta.contentType, metadata: meta.metadata || {} } : null;
      } catch (e) {
        if (e && (e.code === 404 || e.code === '404')) return null;
        throw e;
      }
    },
    async signedUrl(path, expiresAtMs) {
      const [url] = await bucket.file(path).getSignedUrl({ action: 'read', expires: expiresAtMs });
      return url;
    },
  };
}

/**
 * The scheduler package's entry point, as `scheduleContentCore` needs it.
 * The suite does NOT reimplement scheduling: `createScheduledPost` is the scheduler's own
 * `createPostCore`. Deploy wires it one of two ways (see suite/STUDIO.md):
 *   1. the scheduler's `functions/src` is vendored into this package (`npm run sync-scheduler`), or
 *   2. `build({ scheduler })` is given a bridge that calls the deployed callable.
 * With neither, scheduling fails loudly in Hebrew instead of pretending to work.
 */
function schedulerFromLib({ db, fileStore, config }) {
  const ids = ['./scheduler/posts', '../../scheduler/functions/src/posts'];
  for (const id of ids) {
    try {
      // eslint-disable-next-line global-require, import/no-dynamic-require
      const posts = require(id);
      if (posts && typeof posts.createPostCore === 'function') {
        return {
          async createScheduledPost({ uid, data }) {
            return posts.createPostCore({ db, fileStore: typeof fileStore === 'function' ? fileStore() : fileStore, uid, data, config });
          },
        };
      }
    } catch (_) {
      /* not vendored here: try the next one */
    }
  }
  return {
    async createScheduledPost() {
      throw httpsError('failed-precondition', 'חבילת המתזמן אינה מותקנת בשרת, ולכן אי אפשר לתזמן. ראו STUDIO.md.');
    },
  };
}

/**
 * `index.js` calls this through `src/optional.js`:
 *   attach({ target: exports, id: './src/content', names: ['saveContent', 'scheduleContent'], ctx })
 * Add 'listContent', 'listMedia' and 'registerMedia' to that list to give the panel its library.
 */
function build(ctx = {}) {
  const { db, config = {}, log = null, scheduler = null, bucket = null } = ctx;
  if (!db) return {};
  let onCall;
  let getStorage;
  try {
    // eslint-disable-next-line global-require
    ({ onCall } = require('firebase-functions/v2/https'));
    // eslint-disable-next-line global-require
    ({ getStorage } = require('firebase-admin/storage'));
  } catch (_) {
    return {}; // not inside functions (a unit test): the cores are exported on their own
  }
  const fileStore = () => storageFileStore(bucket || getStorage().bucket());
  const sched = scheduler || schedulerFromLib({ db, fileStore, config: { ...config, maxTextChars: LIMITS.maxBody, maxTargetsPerPost: LIMITS.maxAccounts } });
  const opts = { enforceAppCheck: config.enforceAppCheck === true, timeoutSeconds: 60, memory: '256MiB', maxInstances: 10 };
  const owner = (request) => {
    if (!request.auth) throw httpsError('unauthenticated', MSG.unauthenticated);
    return { uid: request.auth.uid, ownerUid: config.ownerUid || '' };
  };
  const run = async (name, request, fn) => {
    const who = owner(request);
    try {
      return await fn(who);
    } catch (e) {
      const safeErr = toClientError(e);
      if (safeErr !== e && log && log.error) log.error(`${name} failed`, { errType: e && e.name ? String(e.name) : 'Error' });
      throw safeErr;
    }
  };

  return {
    saveContent: onCall(opts, (request) =>
      run('saveContent', request, ({ uid, ownerUid }) => saveContentCore({ db, fileStore: fileStore(), uid, ownerUid, data: request.data }))
    ),
    scheduleContent: onCall(opts, (request) =>
      run('scheduleContent', request, ({ uid, ownerUid }) => scheduleContentCore({ db, fileStore: fileStore(), uid, ownerUid, scheduler: sched, data: request.data }))
    ),
    listContent: onCall(opts, (request) => run('listContent', request, ({ uid, ownerUid }) => listContentCore({ db, uid, ownerUid, data: request.data }))),
    listMedia: onCall(opts, (request) => run('listMedia', request, ({ uid, ownerUid }) => listMediaCore({ db, fileStore: fileStore(), uid, ownerUid, data: request.data }))),
    registerMedia: onCall(opts, (request) =>
      run('registerMedia', request, ({ uid, ownerUid }) => registerMediaCore({ db, fileStore: fileStore(), uid, ownerUid, data: request.data }))
    ),
  };
}

module.exports = {
  // index.js wires these through src/optional.js
  build,
  storageFileStore,
  // callable cores — wire these in suite/functions/index.js under the contract names
  saveContentCore,
  scheduleContentCore,
  listContentCore,
  registerMediaCore,
  listMediaCore,
  markPublishedCore, // server-side only
  // pure helpers, shared with the panel
  checkTargets,
  problemsFor,
  noticesFor,
  textFor,
  countHashtags,
  aspectOf,
  cleanText,
  validateMediaRefs,
  requireOwner,
  assertTransition,
  toClientError,
  // constants
  NETWORKS,
  NETWORK_NAMES,
  CREATIVE_SIZES,
  ASPECTS,
  CTAS,
  STATUSES,
  TRANSITIONS,
  LIMITS,
  IMAGE_TYPES,
  VIDEO_TYPES,
  MSG,
  ContentError,
};
