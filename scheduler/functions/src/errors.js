'use strict';
const { HttpsError } = require('firebase-functions/v2/https');

/**
 * User-safe Hebrew messages. Nothing here ever includes tokens, secrets, internals or stack traces.
 * `PUB` holds the reasons that are stored on a post target and shown in the CRM.
 */
const MSG = Object.freeze({
  unauthenticated: 'יש להתחבר כדי להמשיך.',
  notOwner: 'החשבון הזה אינו שלך.',
  badRequest: 'הבקשה אינה תקינה. נסו לרענן את הדף.',
  emptyText: 'אין תוכן לפרסום.',
  textTooLong: 'הטקסט ארוך מהמותר.',
  noTargets: 'בחרו לפחות חשבון אחד לפרסום.',
  tooManyTargets: 'נבחרו יותר מדי חשבונות לפוסט אחד.',
  dupTarget: 'אותו חשבון נבחר יותר מפעם אחת.',
  unknownAccount: 'אחד החשבונות שנבחרו אינו מחובר יותר. חברו אותו מחדש.',
  accountDisabled: 'החשבון מנותק או שההרשאה פגה. חברו אותו מחדש.',
  badSchedule: 'מועד הפרסום אינו תקין. בחרו מועד עתידי.',
  tooFarAhead: 'מועד הפרסום רחוק מדי.',
  notCancellable: 'הפוסט כבר בפרסום או שפורסם, ולא ניתן לבטל אותו.',
  notFound: 'הפוסט לא נמצא.',
  mediaMissing: 'קובץ המדיה לא נמצא. העלו אותו מחדש.',
  mediaTooBig: 'הקובץ גדול מהמותר.',
  mediaType: 'סוג הקובץ אינו נתמך.',
  igNeedsMedia: 'אינסטגרם מחייב תמונה או סרטון. הוסיפו מדיה או הסירו את חשבון האינסטגרם מהפוסט.',
  igOneMedia: 'אינסטגרם מקבל כאן קובץ מדיה אחד בלבד.',
  ytNeedsVideo: 'יוטיוב מחייב קובץ וידאו.',
  ttNeedsVideo: 'טיקטוק מחייב קובץ וידאו.',
  network: 'הרשת החברתית לא הגיבה. ננסה שוב אוטומטית.',
  oauthState: 'תהליך החיבור פג או אינו תקין. התחילו את החיבור מחדש.',
  oauthFailed: 'החיבור לרשת החברתית נכשל. נסו שוב.',
  notConfigured: 'הרשת הזו עדיין אינה מוגדרת בשרת.',
  badToken: 'הטוקן שהוזן אינו תקין.',
  internal: 'אירעה שגיאה. נסו שוב מאוחר יותר.',
});

/** Hebrew reasons stored per target on a post (what the owner sees next to a failed target). */
const PUB = Object.freeze({
  authExpired: 'ההרשאה לרשת פגה או בוטלה. חברו את החשבון מחדש.',
  rejected: 'הרשת דחתה את הפוסט.',
  mediaRejected: 'הרשת דחתה את קובץ המדיה.',
  rateLimited: 'הרשת חסמה בגלל מגבלת קריאות. ננסה שוב מאוחר יותר.',
  quota: 'נגמרה המכסה היומית של הרשת. נסו שוב מחר.',
  transient: 'תקלה זמנית ברשת החברתית.',
  retriesExhausted: 'הפרסום נכשל גם אחרי כל הניסיונות החוזרים.',
  notConfigured: 'הרשת אינה מוגדרת בשרת (חסרים סודות).',
  tooLate: 'מועד הפרסום חלף מזמן ולכן הפוסט לא נשלח.',
  cancelled: 'הפוסט בוטל.',
  unsupported: 'סוג הפוסט אינו נתמך ברשת הזו.',
});

function httpsError(code, message, details) {
  return details === undefined ? new HttpsError(code, message) : new HttpsError(code, message, details);
}

/** Convert anything thrown into an HttpsError that is safe to send to the client. */
function toClientError(err) {
  if (err instanceof HttpsError) return err;
  return new HttpsError('internal', MSG.internal);
}

/**
 * Error thrown by provider adapters.
 *  code       short machine code, safe to log (never a token)
 *  hebrew     the reason stored on the target and shown to the owner
 *  retryable  true  -> the scheduler retries with backoff
 *             false -> terminal, the target is marked failed at once
 */
class PublishError extends Error {
  constructor(code, hebrew, retryable) {
    super(code);
    this.name = 'PublishError';
    this.code = String(code).slice(0, 60);
    this.hebrew = hebrew || PUB.transient;
    this.retryable = retryable !== false;
  }
}

const transient = (code) => new PublishError(code, PUB.transient, true);
const terminal = (code, hebrew) => new PublishError(code, hebrew || PUB.rejected, false);

module.exports = { MSG, PUB, httpsError, toClientError, HttpsError, PublishError, transient, terminal };
