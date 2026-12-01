# Suite — חוזה טכני

ערכה משותפת שכל אחד מהאתרים מטמיע: לידים, בוט הודעות, אולפן תוכן, מדדים, והתקנה בנייד עם התראות.
המקור כאן (`crm-fix/suite/`). כל אתר מקבל עותק, עם פרויקט Firebase משלו. בעלים יחיד לכל אתר.

כמו `club-kit` ו-`scheduler`: Node 22, firebase-functions v2, אזור `europe-west1`, `defineSecret`, שגיאות בעברית, אין סוד בדפדפן, אין כתיבת לקוח לשדות שרת.
**הערכה משתמשת ב-`scheduler/` הקיים לפרסום ולתזמון. אין לשכפל אותו.**

## עקרונות
1. **רק הבעלים רואה לידים, שיחות ומדדים.** ברירת מחדל בחוקים: deny.
2. **כל קלט ציבורי עובר ולידציה בשרת.** טופס ליד והודעת בוט מגיעים מהאינטרנט הפתוח.
3. **אין PII בלוגים.** לא שם, לא טלפון, לא מייל, לא תוכן שיחה.
4. **מה שדורש אישור מ-Meta נבנה מאחורי אותו ממשק ונשאר כבוי עד האישור.** אסור להציג למשתמש פיצ'ר שלא עובד בלי לומר למה.
5. אין להמציא מדדים. מדד שאי אפשר למשוך, לא מוצג.

## Firestore
```
leads/{leadId}                      // functions בלבד
  source: 'form'|'chat'|'fb_lead'|'whatsapp'|'telegram'|'messenger'
  siteId, name?, phone?, email?, message?, fields{}, pageUrl?, utm{}
  status: 'new'|'open'|'won'|'lost'|'spam', assignedNote?
  conversationId?, createdAt, updatedAt
conversations/{convId}              // functions בלבד
  channel: 'telegram'|'whatsapp'|'messenger'|'web'
  externalId, siteId, name?, lastAt, unread: int, humanTakeover: bool
  messages/{msgId}: { dir:'in'|'out', text, at, by:'bot'|'human'|'user' }
content/{itemId}                    // הבעלים כותב דרך callable
  kind:'post'|'ad', siteId, title, body, media[], networks[], variants{}
  status:'draft'|'approved'|'scheduled'|'published', scheduledPostId?
metrics/{siteId}/daily/{YYYY-MM-DD}  // functions בלבד
  leads:int, conversations:int, bySource{}, siteVisits?:int, networks{}
push/{uid}/tokens/{tokenId}          // functions בלבד
sites/{siteId}                       // הגדרות אתר: שם, צבע, ערוצים פעילים
```
**הלקוח לא כותב לאף אחד מאלה.** הכול דרך callables.

## Callables (`europe-west1`)
| שם | מי | תיאור |
|---|---|---|
| `submitLead` | ציבורי | טופס באתר. App Check או reCAPTCHA חובה, הגבלת קצב לפי IP, honeypot, גודל שדות |
| `listLeads` / `updateLead` | בעלים | סינון, סטטוס, הערה |
| `listConversations` / `sendMessage` / `takeOver` | בעלים | מענה אנושי במקום הבוט |
| `saveContent` / `scheduleContent` | בעלים | `scheduleContent` קורא ל-`createScheduledPost` של ה-scheduler |
| `getMetrics` | בעלים | טווח תאריכים |
| `registerPush` / `unregisterPush` | בעלים | FCM |

## Webhooks (onRequest)
`telegramWebhook`, `whatsappWebhook`, `messengerWebhook`, `fbLeadWebhook` — כל אחד מאמת חתימה, אידמפוטנטי, ומחזיר 200 מהר (עיבוד אחרי).

## ממשק ערוץ אחד (`functions/src/channels/<name>.js`)
```js
verify(req) -> { ok, events[] }      // אימות חתימה והמרה לאירועים
send({ to, text, media? }) -> { ok, externalId }
capabilities() -> { freeForm: bool, templatesRequired: bool, needsApproval: bool }
```
- **telegram**: עובד מלא, בלי אישור.
- **whatsapp**: יוצא מחוץ לחלון 24 שעות דורש תבנית מאושרת. `needsApproval: true`.
- **messenger**: `pages_messaging`. `needsApproval: true`.

## הבוט
מנוע כללים + תשובות מוכנות לכל אתר (`sites/{siteId}` → שאלות נפוצות), לא מודל שפה, אלא אם הבעלים מגדיר מפתח. תמיד: כפתור "לדבר עם נציג" שמעביר ל-`humanTakeover`, ולכידת ליד כששואלים פרטים. הודעה ראשונה אומרת שזה בוט.

## נייד
PWA: `manifest.webmanifest`, service worker (לא בתוך Artifact), התקנה למסך הבית, והתראות FCM על ליד חדש והודעה חדשה. **ב-iOS התראות עובדות רק אחרי התקנה למסך הבית.** זה חייב להיכתב בממשק.

## מדדים
רק מה שניתן למדוד באמת: לידים לפי מקור ולפי יום, שיחות, זמן תגובה, המרה לפי סטטוס, ומדדי רשתות **רק** אם ה-scheduler הצליח למשוך אותם. אין מספרים מומצאים ואין ממוצעים על מדגם ריק.

## אבטחה
App Check על כל callable ציבורי, הגבלת קצב, אימות חתימה בכל webhook, סודות ב-Secret Manager, הצפנת טוקנים במנוחה (כמו ב-scheduler), וכותרות אבטחה לפי `scheduler/hosting-examples`.
