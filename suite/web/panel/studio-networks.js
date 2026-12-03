/**
 * studio-networks.js — the per-network rules, in the browser.
 *
 * This is a MIRROR of `suite/functions/src/content.js` (which is the authority: the server validates
 * everything again). The two tables, and the problems they produce, are compared over a fixture matrix
 * in `suite/functions/test/content-networks.test.js`, so they cannot drift apart.
 *
 * UNVERIFIED: every number here is the author's recollection of the platforms' public docs; the build
 * sandbox refused developers.facebook.com / developers.google.com / developers.tiktok.com /
 * core.telegram.org (HTTP 403 on CONNECT). See the VERIFY-WITH-DOCS table in suite/STUDIO.md.
 */

export const NETWORKS = Object.freeze({
  facebook: Object.freeze({
    network: 'facebook',
    label: 'פייסבוק',
    maxText: 5000,
    maxTextWithMedia: 5000,
    maxTitle: 0,
    media: 'optional',
    mediaKinds: Object.freeze(['image', 'video']),
    maxMedia: 1,
    maxHashtags: 0,
    aspects: Object.freeze(['1:1', '4:5', '9:16', '16:9']),
    privateOnly: false,
    needsReview: false,
    minLeadMinutes: 10,
    notes: 'פרסום לעמוד שאתם מנהלים עובד בלי אישור מיוחד.',
  }),
  instagram: Object.freeze({
    network: 'instagram',
    label: 'אינסטגרם',
    maxText: 2200,
    maxTextWithMedia: 2200,
    maxTitle: 0,
    media: 'required',
    mediaKinds: Object.freeze(['image', 'video']),
    maxMedia: 1,
    maxHashtags: 30,
    aspects: Object.freeze(['1:1', '4:5', '9:16']),
    privateOnly: false,
    needsReview: false,
    minLeadMinutes: 0,
    notes: 'חשבון עסקי/יוצר המקושר לעמוד פייסבוק. חובה תמונה או סרטון.',
  }),
  tiktok: Object.freeze({
    network: 'tiktok',
    label: 'טיקטוק',
    maxText: 2200,
    maxTextWithMedia: 2200,
    maxTitle: 0,
    media: 'video',
    mediaKinds: Object.freeze(['video']),
    maxMedia: 1,
    maxHashtags: 0,
    aspects: Object.freeze(['9:16']),
    privateOnly: true,
    needsReview: true,
    minLeadMinutes: 0,
    notes: 'בלי בדיקת טיקטוק הסרטון עולה כפרטי (SELF_ONLY) ונראה רק לכם.',
  }),
  youtube: Object.freeze({
    network: 'youtube',
    label: 'יוטיוב',
    maxText: 5000,
    maxTextWithMedia: 5000,
    maxTitle: 100,
    media: 'video',
    mediaKinds: Object.freeze(['video']),
    maxMedia: 1,
    maxHashtags: 15,
    aspects: Object.freeze(['16:9', '9:16']),
    privateOnly: true,
    needsReview: true,
    minLeadMinutes: 15,
    notes: 'בלי אימות Google הסרטון עולה פרטי, וה-publishAt לא נאכף.',
  }),
  telegram: Object.freeze({
    network: 'telegram',
    label: 'טלגרם',
    maxText: 4096,
    maxTextWithMedia: 1024,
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

export const NETWORK_NAMES = Object.freeze(Object.keys(NETWORKS));

export const CREATIVE_SIZES = Object.freeze({
  '1:1': Object.freeze({ id: '1:1', label: 'מרובע 1:1', width: 1080, height: 1080 }),
  '4:5': Object.freeze({ id: '4:5', label: 'מאונך 4:5', width: 1080, height: 1350 }),
  '9:16': Object.freeze({ id: '9:16', label: 'סטורי 9:16', width: 1080, height: 1920 }),
  '16:9': Object.freeze({ id: '16:9', label: 'רחב 16:9', width: 1920, height: 1080 }),
});
export const ASPECTS = Object.freeze(Object.keys(CREATIVE_SIZES));

export const CTAS = Object.freeze(['למידע נוסף', 'לקביעת תור', 'להרשמה', 'לרכישה', 'ליצירת קשר', 'להורדה', 'לצפייה']);

export const STATUSES = Object.freeze(['draft', 'approved', 'scheduled', 'published']);
export const STATUS_LABELS = Object.freeze({
  draft: 'טיוטה',
  approved: 'מאושר',
  scheduled: 'מתוזמן',
  published: 'פורסם',
});

export const LIMITS = Object.freeze({
  maxTitle: 300,
  maxBody: 5000,
  maxNote: 300,
  maxHeadline: 80,
  maxPrimaryText: 300,
  maxMedia: 1,
  maxImageBytes: 8 * 1024 * 1024,
  maxVideoBytes: 200 * 1024 * 1024,
  minDim: 200,
  maxDim: 10000,
});

export const IMAGE_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp']);
export const VIDEO_TYPES = Object.freeze(['video/mp4', 'video/quicktime', 'video/webm']);

/** Every piece of user text goes through this before it reaches innerHTML. */
export function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function cleanText(value, max) {
  if (value === null || value === undefined) return '';
  const s = String(value)
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
  return max ? s.slice(0, max) : s;
}

export function countHashtags(text) {
  const m = String(text || '').match(/(^|\s)#[\p{L}\p{N}_]+/gu);
  return m ? m.length : 0;
}

export function mediaKind(contentType) {
  return IMAGE_TYPES.includes(contentType) ? 'image' : VIDEO_TYPES.includes(contentType) ? 'video' : null;
}

export function aspectOf(width, height, tolerance = 0.06) {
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

export function textFor(item, network) {
  const v = (item.variants && item.variants[network]) || {};
  const body = cleanText(v.text, LIMITS.maxBody) || cleanText(item.body, LIMITS.maxBody);
  const title = cleanText(v.title, LIMITS.maxTitle) || cleanText(item.title, LIMITS.maxTitle);
  return { text: body, title };
}

/** Hebrew blockers for one target. Same output as the server's `problemsFor`. */
export function problemsFor(item, network) {
  const spec = NETWORKS[network];
  const out = [];
  if (!spec) return ['אחת הרשתות שנבחרו אינה נתמכת.'];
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

export function noticesFor(item, network) {
  const spec = NETWORKS[network];
  if (!spec) return [];
  const out = [];
  if (spec.privateOnly) out.push(`${spec.label}: עד לאישור הפלטפורמה הפרסום יהיה פרטי בלבד.`);
  if (spec.needsReview) out.push(`${spec.label}: נדרשת בדיקה של הפלטפורמה לפרסום ציבורי.`);
  return out;
}

export function checkTargets(item, networks = null) {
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

/** Client-side file check before the upload even starts (the server checks again, from Storage). */
export function checkFile(file) {
  const type = String(file && file.type ? file.type : '').toLowerCase();
  const kind = mediaKind(type);
  if (!kind) return 'סוג הקובץ אינו נתמך. אפשר JPEG, PNG, WebP, MP4, MOV או WebM.';
  const limit = kind === 'image' ? LIMITS.maxImageBytes : LIMITS.maxVideoBytes;
  if (!file.size) return 'הקובץ ריק.';
  if (file.size > limit) return `הקובץ גדול מהמותר (${Math.round(limit / (1024 * 1024))} מגה-בייט).`;
  return '';
}

export default { NETWORKS, CREATIVE_SIZES, CTAS, checkTargets, problemsFor, noticesFor, esc };
