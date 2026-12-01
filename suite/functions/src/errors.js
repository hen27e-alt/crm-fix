'use strict';
const { HttpsError } = require('firebase-functions/v2/https');

/**
 * User-safe Hebrew messages. Nothing here ever contains a token, an internal detail or PII.
 * The public ones (the lead form) are deliberately vague about WHY something was refused,
 * so a spammer learns nothing, while a real visitor still gets a clear next step.
 */
const MSG = Object.freeze({
  unauthenticated: 'יש להתחבר כדי להמשיך.',
  notOwner: 'האזור הזה פתוח לבעל האתר בלבד.',
  badRequest: 'הבקשה אינה תקינה. נסו לרענן את הדף.',
  appCheck: 'הבקשה נדחתה מטעמי אבטחה. רעננו את הדף ונסו שוב.',
  rateLimited: 'נשלחו יותר מדי פניות מהחיבור הזה. נסו שוב בעוד שעה, או התקשרו אלינו.',
  // The honeypot and the spam filter return this: a bot must not learn that it was caught.
  leadRejected: 'לא הצלחנו לשלוח את הפנייה. בדקו את הפרטים ונסו שוב.',
  needContact: 'צריך להשאיר טלפון או אימייל כדי שנוכל לחזור אליכם.',
  badEmail: 'כתובת האימייל אינה תקינה.',
  badPhone: 'מספר הטלפון אינו תקין.',
  badName: 'השם קצר מדי.',
  tooLong: 'אחד השדות ארוך מהמותר.',
  tooManyFields: 'הטופס שלח יותר שדות מהמותר.',
  messageTooLong: 'ההודעה ארוכה מהמותר.',
  leadNotFound: 'הפנייה לא נמצאה.',
  badStatus: 'הסטטוס אינו תקין.',
  noteTooLong: 'ההערה ארוכה מהמותר.',
  badRange: 'טווח התאריכים אינו תקין.',
  rangeTooLong: 'טווח התאריכים ארוך מהמותר.',
  badToken: 'מזהה ההתראות אינו תקין. פתחו את האפליקציה מחדש.',
  tooManyTokens: 'יש יותר מדי מכשירים רשומים להתראות. הסירו מכשיר אחד ונסו שוב.',
  internal: 'אירעה שגיאה. נסו שוב מאוחר יותר.',
});

/** Reasons a lead was dropped. Safe to log (no PII) and used by the unit tests. */
const DROP = Object.freeze({
  honeypot: 'honeypot',
  spam: 'spam',
  rateIp: 'rate_ip',
  rateSite: 'rate_site',
  duplicate: 'duplicate',
  invalid: 'invalid',
});

function httpsError(code, message, details) {
  return details === undefined ? new HttpsError(code, message) : new HttpsError(code, message, details);
}

/** Thrown by the lead pipeline. `drop` is a short machine code; `message` is the Hebrew text. */
class LeadError extends Error {
  constructor(drop, message, httpStatus) {
    super(drop);
    this.name = 'LeadError';
    this.drop = drop;
    this.hebrew = message || MSG.leadRejected;
    this.httpStatus = httpStatus || 400;
  }
}

module.exports = { MSG, DROP, httpsError, HttpsError, LeadError };
