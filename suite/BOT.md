# BOT — בוט ההודעות של הערכה (טלגרם, וואטסאפ, מסנג׳ר, צ׳אט באתר)

> **חשוב — מה אומת ומה לא.**
> הקוד נכתב בסביבה שבה **התיעוד של הספקים חסום**. ניסיתי בפועל:
> `core.telegram.org/bots/api`, `developers.facebook.com/docs/whatsapp/cloud-api` ו-
> `developers.facebook.com/docs/messenger-platform` — כולם חזרו `CONNECT tunnel failed, response 403`
> מה-proxy. **אף פרט API של טלגרם או של Meta לא אומת.**
> כל כתובת, שדה, כותרת, מגבלה וקוד שגיאה יושבים בקבוע עם שם בראש המתאם המתאים ב-
> `functions/src/channels/`, ורשומים בטבלאות VERIFY-WITH-DOCS בסעיפים 7–10.
> בדיקות היחידה מוכיחות שהקוד עושה **מה שההנחות אומרות**, מול רשת מדומה — הן לא מוכיחות שה-API
> מתנהג כך. **לפני שימוש אמיתי: לעבור על סעיפים 7–10 ולסמן כל שורה.**

---

## 0. מה נבנה, ומה יעבוד מתי

| ערוץ | עובד ביום הראשון? | מה חוסם | הקובץ |
|---|---|---|---|
| **טלגרם** | **כן, מלא.** טוקן מ-BotFather ושורת `setWebhook` אחת. | — | `src/channels/telegram.js` |
| **וואטסאפ (Cloud API)** | לא. הקוד מלא, הערוץ כבוי עד שיש חשבון WhatsApp Business, מספר מאומת ותבניות מאושרות. | אישור של Meta | `src/channels/whatsapp.js` |
| **מסנג׳ר** | לא. הקוד מלא, כבוי עד שההרשאה `pages_messaging` מאושרת והדף מחובר ל-webhook. | אישור של Meta | `src/channels/messenger.js` |
| **צ׳אט באתר** | כן, אם מחברים את ה-callable (סעיף 6). אין ספק חיצוני. | — | `src/channels/web.js` + `web/widgets/chat.js` |

כל ארבעתם מאחורי **ממשק אחד** (`verify` / `send` / `capabilities`), בדיוק כמו ב-CONTRACT.md. ערוץ שאינו
מוגדר **מסרב בעברית ואומר למה** — הוא לא נכשל בשקט ולא מוצג כאילו הוא עובד (עקרון 4 בחוזה).

מה הבוט עושה בכל ערוץ, באותו סדר:
1. דוחה מסירה חוזרת של אותה הודעה (אידמפוטנטיות) **לפני** שנכתב משהו;
2. שומר את ההודעה ב-`conversations/{convId}/messages`;
3. אם מטפל אנושי לקח את השיחה — **שותק**. הבוט לא מדבר מעל בן אדם;
4. בהודעה הראשונה אומר בפירוש **"אני בוט אוטומטי, לא אדם"**, ואז פותח;
5. עונה מתוך השאלות הנפוצות של האתר, עם התאמה בעברית שמטפלת בתחיליות ה/ו/ב/ל/מ/ש/כ;
6. לוכד ליד כשמוסרים טלפון או מייל — **ליד אחד לכל שיחה**, לא יותר;
7. מציג תמיד "לדבר עם נציג", שמסמן `humanTakeover` ושולח התראה לבעלים;
8. אם לא הבין — אומר את זה. מודל שפה נכנס לתמונה **רק** אם הבעלים הדליק דגל ויש מפתח (סעיף 11).

**אין PII בלוגים**: רק מזהה שיחה מגובב (hash), שם הערוץ וקוד קצר. לא טקסט, לא טלפון, לא שם.

---

## 1. לפני הכול

- פרויקט Firebase עם **Blaze** (webhook שיוצא לאינטרנט לא עובד ב-Spark), אזור `europe-west1`.
- Node 22, ו-`firebase-tools` מותקן.
- מסמך אתר ב-Firestore: `sites/{siteId}` (סעיף 10 — שם יושב כל התוכן של הבוט).
- `functions/index.js` מחבר את הפונקציות (סעיף 12). זה קובץ של מפתח אחר בערכה.

---

## 2. טלגרם — יוצרים בוט ומחברים webhook

1. בטלגרם: לפתוח שיחה עם **@BotFather** → `/newbot` → לבחור שם ושם משתמש שנגמר ב-`bot`.
   BotFather מחזיר **טוקן** בצורה `123456789:AA...`. **הטוקן הוא סיסמה.** לא לשלוח במייל ולא לשמור בקובץ.
2. להמציא **סוד webhook** משלכם (לא מטלגרם) — 32 תווים מקריים:
   ```bash
   openssl rand -base64 32
   ```
3. לשמור את שניהם ב-Secret Manager:
   ```bash
   cd suite
   firebase functions:secrets:set TELEGRAM_BOT_TOKEN       # הטוקן של BotFather
   firebase functions:secrets:set TELEGRAM_WEBHOOK_SECRET  # הפלט של openssl
   ```
4. לפרוס את הפונקציות (סעיף 12), ואז לרשום את ה-webhook **פעם אחת**:
   ```bash
   TOKEN='123456789:AA...'                 # הטוקן
   SECRET='...'                            # TELEGRAM_WEBHOOK_SECRET
   URL='https://europe-west1-<project>.cloudfunctions.net/telegramWebhook'
   curl -sS -X POST "https://api.telegram.org/bot$TOKEN/setWebhook" \
     -H 'Content-Type: application/json' \
     -d "{\"url\":\"$URL\",\"secret_token\":\"$SECRET\",\"allowed_updates\":[\"message\",\"callback_query\"],\"drop_pending_updates\":true}"
   ```
   התשובה הצפויה: `{"ok":true,"result":true,...}`. (הפרמטרים האלה הם בדיוק מה ש-
   `telegram.setWebhookRequest()` בונה, כדי שלא יהיו שתי גרסאות של אותה אמת.)
5. לבדוק: `curl "https://api.telegram.org/bot$TOKEN/getWebhookInfo"` — צריך להראות את ה-URL ו-
   `has_custom_certificate: false`, ו-`last_error_message` ריק.
6. לשלוח "שלום" לבוט. אמורה לחזור הודעת הבוט הראשונה עם הכפתורים.

**אבטחה:** טלגרם **אינו חותם** על הגוף. ההגנה היחידה היא הכותרת
`X-Telegram-Bot-Api-Secret-Token`, שמושווית בזמן קבוע לסוד שלנו. בקשה בלי הסוד המדויק מקבלת **401
ולא מעובדת בכלל**. לכן אם מחליפים את הסוד — חייבים `setWebhook` מחדש, אחרת כל ההודעות ייחסמו.

---

## 3. הסודות — מה כל אחד שובר אם הוא חסר

| סוד | ערוץ | בלעדיו |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | טלגרם | אי אפשר לשלוח. סירוב בעברית: "טלגרם אינו מוגדר בשרת". |
| `TELEGRAM_WEBHOOK_SECRET` | טלגרם | ה-webhook מחזיר 503 ולא מעבד כלום. |
| `WHATSAPP_TOKEN` | וואטסאפ | אי אפשר לשלוח. |
| `WHATSAPP_PHONE_NUMBER_ID` | וואטסאפ | אי אפשר לשלוח. |
| `WHATSAPP_APP_SECRET` | וואטסאפ | אימות החתימה בלתי אפשרי → כל מסירה נדחית. |
| `WHATSAPP_VERIFY_TOKEN` | וואטסאפ | Meta לא תצליח לרשום את ה-webhook. |
| `MESSENGER_PAGE_TOKEN` | מסנג׳ר | אי אפשר לשלוח. |
| `MESSENGER_APP_SECRET` | מסנג׳ר | כל מסירה נדחית. |
| `MESSENGER_VERIFY_TOKEN` | מסנג׳ר | Meta לא תצליח לרשום את ה-webhook. |
| `BOT_MODEL_API_KEY` | מודל שפה (אופציונלי) | הבוט פשוט נשאר מנוע כללים. זה המצב הרצוי כברירת מחדל. |

כולם ב-Secret Manager (`firebase functions:secrets:set <NAME>`). **אין סוד בדפדפן ואין סוד בקובץ בריפו.**
הרשימה בקוד: `channels/common.js` → `SECRET_NAMES`.

---

## 4. וואטסאפ — מה Meta צריכה לאשר לפני שזה עובד בכלל

בלי השלבים האלה **אין שליחה**, וזה לא תקלה בקוד:

1. **אפליקציה ב-Meta** (<https://developers.facebook.com>) מסוג Business, עם המוצר **WhatsApp**.
2. **חשבון WhatsApp Business (WABA)** ובתוכו **מספר טלפון מאומת**. מספר שכבר בשימוש באפליקציית
   וואטסאפ רגילה **אינו מתאים** — צריך מספר נקי, או להעביר אותו.
3. **אימות העסק (Business Verification)** אצל Meta. זה תהליך של ימים עד שבועות, עם מסמכים.
4. **טוקן קבוע** (System User token) עם ההרשאות `whatsapp_business_messaging` ו-
   `whatsapp_business_management` → `WHATSAPP_TOKEN`. טוקן של 24 שעות מה-Dashboard טוב רק לבדיקה.
5. **webhook**: בהגדרות המוצר, Callback URL =
   `https://europe-west1-<project>.cloudfunctions.net/whatsappWebhook`, Verify Token =
   `WHATSAPP_VERIFY_TOKEN`, ולסמן את השדה `messages`.
6. **תבניות מאושרות** (Message Templates) — ראו למטה.

### שני הכללים שמבדילים את וואטסאפ מטלגרם

- **חלון 24 שעות.** טקסט חופשי מותר רק עד 24 שעות מההודעה האחרונה **של הלקוח**. מחוץ לחלון, הערוץ
  מסרב בעברית: *"עברו יותר מ-24 שעות… וואטסאפ מרשה לשלוח רק תבנית מאושרת"*. אם אין בשיחה הודעה נכנסת
  בכלל — החלון נחשב **סגור**. זה הכיוון הבטוח: עדיף לסרב מראש מאשר ש-Meta תדחה ותחייב שיחה כושלת.
- **תבניות.** תבנית נוצרת ומאושרת אצל Meta, ואז נרשמת אצלנו ב-
  `sites/{siteId}.whatsappTemplates`:
  ```json
  { "whatsappTemplates": { "followup_he": { "language": "he" } } }
  ```
  תבנית שאינה ברשימה נדחית בעברית ולא נשלחת. שליחה מחוץ לחלון נעשית דרך
  `sendMessage({convId, template:{name:'followup_he'}})`.

---

## 5. מסנג׳ר — מה Meta צריכה לאשר

1. אותה אפליקציה ב-Meta, מוצר **Messenger**.
2. **דף פייסבוק** שאתם מנהלים, ו**Page Access Token** שלו → `MESSENGER_PAGE_TOKEN`.
3. **הרשאת `pages_messaging` ב-App Review.** עד שהיא מאושרת, הדף יכול להתכתב רק עם מי שמוגדר
   Admin/Tester באפליקציה. אחרי האישור — עם כולם.
4. **webhook**: Callback URL = `https://europe-west1-<project>.cloudfunctions.net/messengerWebhook`,
   Verify Token = `MESSENGER_VERIFY_TOKEN`, שדות `messages` ו-`messaging_postbacks`, ואז
   **Add Subscriptions** לדף עצמו (שלב שנשכח, ואז "לא קורה כלום").
5. גם למסנג׳ר יש **חלון 24 שעות** (Standard Messaging). מחוצה לו הערוץ מסרב בעברית. תגיות הודעה
   (`human_agent` וכו׳) דורשות אישור נפרד ו**לא מיושמות כאן בכוונה**.

**PSID:** המזהה שמסנג׳ר נותן הוא לכל דף בנפרד, ואינו מזהה פייסבוק. אין לו שימוש מחוץ לדף.

---

## 6. צ׳אט באתר

הווידג׳ט: `web/widgets/chat.js`. שתי שורות בעמוד:

```html
<script>window.SUITE_CHAT = { projectId: 'my-project', region: 'europe-west1', siteId: 'default' };</script>
<script src="/widgets/chat.js" defer></script>
```

- אין בווידג׳ט סוד. הוא יודע לקרוא ל-callable אחד בלבד (`webChat`).
- זיהוי המבקר: מזהה מקרי ב-`localStorage`. אין קוקי ואין מעקב.
- תשובת הבוט חוזרת בגוף התשובה; כשהשיחה עוברת לנציג, הווידג׳ט מושך הודעות כל 6 שניות (`poll`).
- **עם App Check** (מומלץ) מעבירים פונקציית קריאה משלכם, כדי שה-SDK יצרף אסימון:
  ```js
  window.SUITE_CHAT = { siteId: 'default', call: (d) => httpsCallable(functions, 'webChat')(d).then(r => r.data) };
  ```
- **שקיפות:** ה-callable `webChat` **אינו מופיע** בטבלת ה-callables של CONTRACT.md. אם לא רוצים
  אותו — לא מחברים אותו ב-`index.js`, ואפשר למחוק את `web/widgets/chat.js`. שום דבר אחר לא תלוי בו.

---

## 7. VERIFY-WITH-DOCS — טלגרם (`channels/telegram.js`)

מול <https://core.telegram.org/bots/api> (חסום בסביבה הזו).

| # | הנחה | קבוע |
|---|---|---|
| G1 | `https://api.telegram.org/bot<TOKEN>/<method>` | `API` |
| G2 | `sendMessage {chat_id, text, reply_markup?}` → `{ok:true, result:{message_id}}` | `M_MESSAGE` |
| G3–G4 | `sendPhoto` / `sendVideo` עם כתובת ציבורית + `caption` | `M_PHOTO`, `M_VIDEO` |
| G6 | טקסט 4096 תווים, כיתוב 1024 | `MAX_TEXT`, `MAX_CAPTION` |
| G7 | שגיאה: `{ok:false, error_code, parameters:{retry_after}}`; 429 = מגבלת קריאות | `tgError` |
| G8 | 401/403 = הטוקן בוטל או שהמשתמש חסם את הבוט | `tgError` |
| G9 | `setWebhook {url, secret_token, allowed_updates, drop_pending_updates}` | `M_SET_WEBHOOK` |
| G10 | כל מסירה נושאת `X-Telegram-Bot-Api-Secret-Token` שווה ל-`secret_token` | `SECRET_HEADER` |
| G11 | מבנה ה-update: `message{message_id,date,chat{id},from{first_name}}`, `callback_query{id,data}` | `toEvents` |
| G12 | כפתורים: `reply_markup{inline_keyboard[[{text,callback_data}]]}`, `callback_data` עד **64 בתים** | `MAX_CALLBACK_DATA_BYTES` |
| G13 | חייבים `answerCallbackQuery`, אחרת הכפתור ממשיך "לטעון" | `M_ANSWER_CB` |
| G14 | `update_id` ייחודי, וחוזר רק במסירה חוזרת (עליו אנחנו עושים dedupe) | `bot.js` → `claim()` |

## 8. VERIFY-WITH-DOCS — וואטסאפ (`channels/whatsapp.js`)

מול <https://developers.facebook.com/docs/whatsapp/cloud-api> (חסום).

| # | הנחה | קבוע |
|---|---|---|
| W1 | `https://graph.facebook.com/v21.0` ; שליחה: `POST /{PHONE_NUMBER_ID}/messages` | `GRAPH`, `MESSAGES_PATH` |
| W2 | אימות: `Authorization: Bearer <token>` | `call()` |
| W3 | טקסט: `{messaging_product:'whatsapp', recipient_type:'individual', to, type:'text', text:{body,preview_url}}` → `{messages:[{id:'wamid...'}]}` | `textPayload` |
| W4 | תבנית: `type:'template', template:{name, language:{code}, components}` | `DEFAULT_TEMPLATE_LANG` |
| W5 | כפתורים: `type:'interactive'`, עד **3** כפתורים, כותרת עד 20 תווים | `MAX_BUTTONS`, `MAX_BUTTON_TITLE` |
| W6 | מדיה: `type:'image'/'video'` עם `{link, caption}` | `send()` |
| W7 | טקסט עד 4096 תווים | `MAX_TEXT` |
| W8 | אימות webhook ב-GET: `hub.mode=subscribe` + `hub.verify_token` → להחזיר `hub.challenge` | `verify()` |
| W9 | חתימה ב-POST: `X-Hub-Signature-256: sha256=<HMAC-SHA256 של הגוף הגולמי עם ה-App Secret>` | `SIG_HEADER` |
| W10 | מבנה נכנס: `entry[].changes[].value.{contacts,messages,statuses}`, `messages[].id = wamid...` | `toEvents` |
| W11 | לחיצת כפתור: `type:'interactive'` עם `interactive.button_reply{id,title}` | `toEvents` |
| W12 | `wamid` ייחודי וחוזר במסירה חוזרת; Meta חוזרת על מסירה שלא קיבלה 200 | `claim()` |
| W13 | שגיאות: 131047 = מחוץ לחלון, 190 = טוקן, 4/80007 = מגבלת קריאות | `ERR_OUTSIDE_WINDOW`, `ERR_TOKEN`, `ERR_RATE` |
| W14 | חלון 24 השעות נמדד מההודעה הנכנסת האחרונה של הלקוח | `WINDOW_MS`, `windowState()` |

## 9. VERIFY-WITH-DOCS — מסנג׳ר (`channels/messenger.js`)

מול <https://developers.facebook.com/docs/messenger-platform> (חסום).

| # | הנחה | קבוע |
|---|---|---|
| N1 | `POST https://graph.facebook.com/v21.0/me/messages?access_token=<PAGE TOKEN>` | `GRAPH`, `SEND_PATH` |
| N2 | גוף: `{recipient:{id}, messaging_type:'RESPONSE', message:{text}}` → `{message_id}` | `MESSAGING_TYPE` |
| N3 | `quick_replies[{content_type:'text',title,payload}]`, עד 13, כותרת עד 20 | `MAX_QUICK_REPLIES`, `MAX_QR_TITLE` |
| N4 | מדיה: `message.attachment{type,payload:{url,is_reusable}}` | `send()` |
| N5 | טקסט עד 2000 תווים | `MAX_TEXT` |
| N6 | אימות webhook ב-GET כמו בוואטסאפ | `verify()` |
| N7 | חתימה: `X-Hub-Signature-256` עם ה-App Secret, על הגוף הגולמי | `SIG_HEADER` |
| N8 | נכנס: `entry[].messaging[].{sender{id},message{mid,text,quick_reply,attachments}}` | `toEvents` |
| N9 | postback: `messaging[].postback{mid,title,payload}` | `toEvents` |
| N10 | `mid` ייחודי וחוזר במסירה חוזרת | `claim()` |
| N11 | חלון 24 שעות; מחוצה לו צריך תגית מאושרת — אנחנו מסרבים במקום | `WINDOW_MS` |
| N12 | PSID הוא מזהה לכל דף בנפרד, לא מזהה פייסבוק | — |
| N13 | שגיאות: 190 = טוקן, 613 = מגבלת קריאות, 10/200 = חסרה הרשאה | `ERR_*` |

## 10. VERIFY-WITH-DOCS — המודל (אופציונלי, `bot.js`)

| # | הנחה | קבוע |
|---|---|---|
| A1 | `POST https://api.anthropic.com/v1/messages` | `ANTHROPIC_URL` |
| A2 | כותרות: `x-api-key`, `anthropic-version: 2023-06-01` | `ANTHROPIC_VERSION` |
| A3 | גוף: `{model, max_tokens, system, messages[], output_config:{effort}}` | `MODEL_MAX_TOKENS`, `MODEL_EFFORT` |
| A4 | תשובה: `{content:[{type:'text',text}], stop_reason}` | `claudeReply` |
| A5 | מזהה מודל `claude-opus-5-5` (ניתן לשינוי ב-`bot.aiModel`) | `DEFAULT_BOT.aiModel` |

> הפרטים האלה נלקחו מהמסמך המקומי של ה-API שמותקן בסביבה, **לא** מאחזור חי של
> <https://platform.claude.com/docs>: הדומיין נגיש, אבל העמוד נבנה בדפדפן ולא היה אפשר לקרוא ממנו טקסט.
> **לסמן לפני הדלקת הדגל.**

---

## 11. איך עורכים את השאלות הנפוצות (וכל טקסט של הבוט)

הכול במסמך **אחד** — `sites/{siteId}`, בשדה `bot`. אין טקסט בקוד.

```json
{
  "name": "הקליניקה שלי",
  "channels": { "telegram": true },
  "whatsappTemplates": { "followup_he": { "language": "he" } },
  "bot": {
    "botNotice": "שלום! אני בוט אוטומטי של האתר, לא אדם.",
    "greeting": "במה אפשר לעזור?",
    "fallback": "לא הצלחתי להבין. אפשר לנסח אחרת, או לבחור \"לדבר עם נציג\".",
    "humanLabel": "לדבר עם נציג",
    "takeoverReply": "מעבירה לנציג אנושי. ניצור קשר בהקדם.",
    "leadThanks": "תודה, רשמתי את הפרטים.",
    "quickReplies": ["מחירים", "שעות פעילות"],
    "faq": [
      { "id": "price", "keywords": ["מחיר", "כמה עולה", "עלות"], "answer": "הטיפול עולה 250 ש\"ח.", "buttons": ["לקבוע תור"] },
      { "id": "hours", "keywords": ["שעות", "פתוח", "מתי"], "answer": "א׳-ה׳, 9:00-18:00." }
    ],
    "maxRepliesPerMinute": 12,
    "aiEnabled": false,
    "aiDailyCap": 50,
    "aiModel": "claude-opus-5-5",
    "aiSystem": ""
  }
}
```

**איך ההתאמה עובדת (חשוב לכתיבת מילות מפתח):**
- כותבים את מילת המפתח **בצורת הבסיס**: `מחיר`. הקוד מזהה לבד `המחיר`, `ומחיר`, `במחיר`, `למחיר`,
  `מהמחיר`, `שמחיר`, `כמחיר`, וגם `מחירים` ו`מחירון` (המילה מוכלת במילה ארוכה).
- ניקוד, גרשיים ואותיות סופיות לא משנים: `שָׁלוֹם` ו`שלום` זהים.
- מילת מפתח של **כמה מילים** (`שעות פתיחה`) נבדקת גם כרצף וגם מילה-מילה.
- ניצחון למי שהתאים **יותר** מילות מפתח. אם אף אחת לא התאימה — `fallback`, בלי להמציא תשובה.
- `quickReplies` מופיעים בכל תשובה, ואחריהם תמיד הכפתור "לדבר עם נציג".

**המודל (`aiEnabled`)**: כבוי. כשמדליקים אותו ויש `BOT_MODEL_API_KEY`, הוא נכנס **רק** כשהכללים לא
מצאו תשובה, עד `aiDailyCap` קריאות ביום (נמנה ב-`sites/{siteId}/botUsage/{YYYY-MM-DD}`). המפתח נקרא
מ-Secret Manager, נשלח רק בכותרת, ולא נרשם בשום לוג. **שימו לב: כשהדגל דלוק, הטקסט של המבקר נשלח
לספק המודל.** זה צריך להופיע בהצהרת הפרטיות של האתר.

---

## 12. חיבור ב-`functions/index.js` (לא קובץ שלי)

```js
const { onCall, onRequest } = require('firebase-functions/v2/https');
const channels = require('./src/channels');
const { createEngine } = require('./src/bot');
const { createWebhooks } = require('./src/webhooks');

const engine = createEngine({ db, ownerUid: OWNER_UID, notifyOwner: push.notifyOwner, leads });
const hooks = createWebhooks({ engine, db });
const SECRETS = channels.secretHandles();           // כל הסודות של כל הערוצים

exports.telegramWebhook  = onRequest({ secrets: SECRETS }, hooks.telegram);
exports.whatsappWebhook  = onRequest({ secrets: SECRETS }, hooks.whatsapp);
exports.messengerWebhook = onRequest({ secrets: SECRETS }, hooks.messenger);
exports.sendMessage = onCall({ secrets: SECRETS }, (req) => engine.sendMessageCore({ auth: req.auth, ...req.data }));
exports.takeOver    = onCall({ secrets: SECRETS }, (req) => engine.takeOverCore({ auth: req.auth, ...req.data }));
// אופציונלי (אינו בחוזה): exports.webChat = onCall({ secrets: SECRETS, enforceAppCheck: true }, (req) => hooks.webChatCore(req.data, { ip: req.rawRequest?.ip }));
```

`onRequest` חייב להעביר את **הגוף הגולמי** — ב-firebase-functions v2 הוא זמין כ-`req.rawBody`, וזה מה
שאימות החתימה של Meta משתמש בו. גוף שעבר פירוק והרכבה מחדש **לא** ייתן את אותו HMAC.

---

## 13. בדיקות

```bash
cd suite/functions && node --test test/*.test.js
```

57 בדיקות, בלי רשת: כל קריאת HTTP נענית על ידי `fakeHttp`, שזורק שגיאה על כל כתובת שבדיקה לא הכריזה
עליה — כך שבדיקה שבטעות פונה לטלגרם או ל-Meta **נכשלת, לא שולחת**. מה מכוסה:

| מה | איפה |
|---|---|
| אימות חתימה עובר ונכשל, לכל ערוץ | `channels.test.js`, `webhooks.test.js` |
| מסירה חוזרת (גם שתי מסירות במקביל) | `bot.test.js` |
| חלון 24 השעות, ודרישת תבנית | `channels.test.js` |
| סירוב בעברית כשערוץ לא מוגדר | `channels.test.js` |
| התאמת עברית כולל תחיליות | `bot.test.js` |
| לכידת ליד ומניעת כפילות | `bot.test.js` |
| מעבר לנציג משתיק את הבוט | `bot.test.js` |
| פיצול הודעה ארוכה | `channels.test.js` |
| הגבלת קצב (שיחה וצ׳אט באתר) | `bot.test.js`, `webhooks.test.js` |
| 200 מהיר לפני העיבוד | `webhooks.test.js` |

**אמולטור Firestore**: לא רץ בסביבה הזו (אין Java ואין הורדה של האמולטור), ולכן **אין** בדיקות
אינטגרציה מול אמולטור. הכתיבות נבדקות מול `FakeFirestore` — אותו fake של ה-scheduler, כולל טרנזקציות
עם זיהוי התנגשות, וזה מה שמאפשר להוכיח אידמפוטנטיות תחת מסירות במקביל.

### בדיקות ידניות לפני שימוש אמיתי

| # | מה עושים | מה אמור לקרות |
|---|---|---|
| 1 | `setWebhook` עם סוד שגוי, ואז לשלוח הודעה לבוט | שום דבר לא נכתב; בלוגים `webhook rejected` עם 401 |
| 2 | "שלום" לבוט בטלגרם | הודעה שאומרת שזה בוט + כפתורים |
| 3 | שאלה שיש לה תשובה ב-FAQ | התשובה מהמסמך, בלי חזרה על הודעת הבוט |
| 4 | "אפשר לדבר עם נציג" | `humanTakeover: true`, התראה לבעלים, והבוט שותק מכאן |
| 5 | מסירת אותו `update_id` פעמיים (`curl` לפונקציה עם אותו גוף) | תשובה אחת בלבד |
| 6 | לשלוח טלפון בשיחה, ואז מייל | **ליד אחד**, עם `conversationId` |
| 7 | `sendMessage` בוואטסאפ 30 שעות אחרי ההודעה האחרונה | שגיאה בעברית על תבנית מאושרת; לא נשלח כלום |
| 8 | לשלוח 30 הודעות ברצף מאותו מספר | התשובות נעצרות, ההודעות ממשיכות להישמר |

---

## 14. מגבלות ידועות — בכוונה, ולא באגים

- **הגבלת הקצב היא לפי מכונה ובזיכרון.** מכונה שנייה של הפונקציה מתחילה מאפס. זה בלם על שולח אחד
  רועש, לא מכסה גלובלית.
- **200 ואז עיבוד.** הספקים חוזרים על מסירה שלא קיבלה 200 מהר, ולכן אנחנו עונים 200 לפני העיבוד,
  בתוך אותה הרצה. מה שהופך את זה לבטוח הוא ה-dedupe על מזהה ההודעה של הספק (G14 / W12 / N10).
- **הצ׳אט באתר מבוסס משיכה (poll)** ולא דחיפה. אין WebSocket.
- **מזהה המבקר בצ׳אט נוצר בדפדפן.** מי שיחזיק את המזהה של עצמו יראה את השיחה של עצמו; מזהה של אחר
  אינו ניחוש סביר (128 ביט מקריים), אבל זו לא הזדהות. אין בשיחת הצ׳אט תיק ואין נתוני מטופל.
- **אין חתימות מרחוק, אין קבצים מהמבקר, אין תשלומים** באף ערוץ.
- **וואטסאפ ומסנג׳ר לא ישלחו הודעה אחת עד שMeta תאשר** (סעיפים 4–5). זה לא מוסתר בממשק.
