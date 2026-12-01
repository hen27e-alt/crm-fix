# SETUP — תזמון ופרסום לרשתות החברתיות (scheduler)

> **חשוב — מה אומת ומה לא.**
> הקוד הזה נכתב בסביבה **בלי גישה לאינטרנט**: לא היה אפשר לפתוח את התיעוד של Meta, של גוגל/יוטיוב, של TikTok או של טלגרם
> (`developers.facebook.com` ו-`developers.google.com` לא נפתרו כלל ב-DNS). **אף פרט API לא אומת.**
> כל כתובת, שדה, הרשאה וקוד שגיאה יושבים בקבוע עם שם בראש המתאם המתאים ב-`functions/src/providers/`, ורשומים
> ברשימות ה-VERIFY-WITH-DOCS בסעיפים 12–16. בדיקות היחידה מוכיחות שהקוד עושה **מה שההנחות אומרות**, מול רשת מדומה —
> הן לא מוכיחות שה-API מתנהג כך. **לפני פרסום אמיתי ראשון: לעבור על סעיפים 12–16 ועל הבדיקות בסעיף 17.**

---

## 0. מה בונים

שרת שמפרסם פוסטים בזמן שנקבע **גם כשה-CRM סגור**:

- מתחברים פעם אחת לכל רשת (Facebook Page, Instagram, YouTube, TikTok) ולטלגרם.
- יוצרים פוסט ב-CRM, בוחרים חשבונות ושעה.
- פונקציה מתוזמנת רצה **כל 5 דקות**, לוקחת את מה שהגיע זמנו, מפרסמת, ושומרת לכל חשבון הצלחה/שגיאה בעברית.
- כישלון זמני (רשת למטה, מגבלת קריאות) → ניסיון חוזר עם השהיות עולות, עד 5 פעמים. כישלון סופי (הרשאה בוטלה,
  מדיה נדחתה) → נכשל מיד עם סיבה בעברית.

### מה אפשר לפרסם **בלי** אישור (App Review / audit) של כל רשת

| רשת | בלי אישור | אחרי אישור | מה צריך לבקש |
|---|---|---|---|
| **Facebook Page** | פרסום לדף **שאתם מנהלים**, עם חשבון המפתח שלכם, במצב Development/Advanced Access לעצמכם. טקסט, תמונה, וידאו, וגם תזמון בצד פייסבוק. | אותו דבר לדפים של אחרים / לאפליקציה ציבורית. | `pages_manage_posts`, `pages_read_engagement`, `pages_show_list` ב-App Review |
| **Instagram** | פרסום לחשבון **Business/Creator** שמקושר לדף שלכם, עם חשבון המפתח שלכם. **חייב תמונה או וידאו — אין פוסט טקסט.** | פרסום לחשבונות של אחרים. | `instagram_basic`, `instagram_content_publish` |
| **YouTube** | העלאה **פרטית בלבד** (private). גם `public` וגם `publishAt` לא יעבדו עד שמסך ההסכמה יעבור אימות של גוגל. מכסה ברירת מחדל 10,000 יחידות ליום, והעלאה אחת ≈ 1,600 → **כ-6 העלאות ביום**. בלי אימות, כל חשבון חייב להיות Test User ו-refresh token פג אחרי 7 ימים. | העלאה ציבורית ותזמון אמיתי; מכסה גדולה יותר בבקשה נפרדת. | OAuth verification + YouTube API audit |
| **TikTok** | פרסום **SELF_ONLY** בלבד (רק אתם רואים). | `PUBLIC_TO_EVERYONE`. | Content Posting API audit |
| **Telegram** | **הכול עובד מיד**, בלי אישורים. | — | — |

> בשורה התחתונה: **טלגרם ופייסבוק יעבדו ביום הראשון. אינסטגרם יעבוד אם יש חשבון Business מקושר.
> יוטיוב וטיקטוק יפרסמו פרטי בלבד עד שהאפליקציות יעברו אישור.**

---

## 1. פרויקט Firebase ותוכנית Blaze

1. <https://console.firebase.google.com> → **Add project** (או הפרויקט הקיים של ה-CRM).
2. **Upgrade → Blaze** (חובה: פונקציות שיוצאות לאינטרנט ופונקציה מתוזמנת לא עובדות ב-Spark).
3. ב-Blaze כדאי להגדיר **Budget alert** של כמה דולרים בחודש.
4. להעתיק את `.firebaserc.example` ל-`.firebaserc` ולשים את מזהה הפרויקט.

## 2. Authentication

1. Firebase Console → **Authentication → Get started → Sign-in method → Google → Enable**.
2. להתחבר פעם אחת מה-CRM (`S.signIn()`), ואז **Authentication → Users** ולהעתיק את ה-UID.
3. לשים את ה-UID ב-`scheduler.config.json` בשדה `ownerUid`. מאותו רגע אף משתמש אחר לא יכול להשתמש בפונקציות.
4. **Authentication → Settings → Authorized domains** — להוסיף את הדומיין של ה-CRM.

## 3. Firestore ו-Storage

1. **Firestore Database → Create database → Production mode**, אזור `europe-west1` (אותו אזור כמו הפונקציות).
2. **Storage → Get started → Production mode**, אותו אזור. (זה ה-bucket שבו יישמרו התמונות והסרטונים.)
3. החוקים בתיקייה הזו (`firestore.rules`, `storage.rules`) נפרסים בסעיף 11 ודורסים את ברירת המחדל.

## 4. כלים במחשב

```bash
node -v        # צריך 22
npm i -g firebase-tools
firebase login
cd scheduler/functions && npm install && npm test
```

## 5. הגדרות: `scheduler.config.json`

| שדה | ברירת מחדל | מה זה |
|---|---|---|
| `appId` | `crm-scheduler` | נשמר על כל פוסט |
| `region` | `europe-west1` | אזור הפונקציות. ה-CRM חייב להשתמש באותו אזור |
| `siteUrl` | `""` | הכתובת של ה-CRM (https). לשם חוזר הדפדפן אחרי חיבור רשת |
| `returnPath` | `/` | הנתיב שאליו חוזרים; נוספים `?connect=ok&network=...` |
| `oauthRedirectUri` | `""` | ריק = `https://<region>-<project>.cloudfunctions.net/oauthCallback`. **זו הכתובת שרושמים בכל רשת** |
| `ownerUid` | `""` | סעיף 2. ריק = כל משתמש מחובר, כל אחד עם הנתונים שלו |
| `maxPostsPerRun` | 10 | כמה פוסטים בהרצה אחת |
| `maxTargetsPerPost` | 8 | כמה חשבונות בפוסט אחד |
| `leaseSeconds` | 540 | כמה זמן הרצה "מחזיקה" פוסט (זהה ל-timeout של הפונקציה) |
| `maxAttemptsPerTarget` | 5 | ניסיונות לכל חשבון לפני כישלון סופי |
| `mediaMaxImageBytes` / `mediaMaxVideoBytes` | 8MB / 200MB | מגבלות העלאה (גם ב-`storage.rules`) |
| `signedUrlMinutes` | 120 | כמה זמן תקף הקישור החתום שהרשתות מורידות ממנו מדיה |
| `networks.youtube.defaultPrivacy` | `private` | **אל תשנו ל-`public` לפני אימות גוגל** |
| `networks.tiktok.defaultPrivacy` | `SELF_ONLY` | **אל תשנו לפני אישור TikTok** |

## 6. מפתח ההצפנה (חובה, לפני כל חיבור)

כל refresh token / page token / bot token נשמר **מוצפן** (AES-256-GCM). המפתח הוא סוד ב-Secret Manager.

```bash
# יוצרים מפתח של 32 בתים ומכניסים אותו (לא שומרים אותו בקובץ, לא שולחים במייל)
openssl rand -base64 32

cd scheduler
firebase functions:secrets:set TOKEN_ENC_KEY       # להדביק את הפלט של openssl
```

החלפת מפתח (rotation), כשצריך: `firebase functions:secrets:set TOKEN_ENC_KEY_OLD` עם המפתח הישן,
`TOKEN_ENC_KEY` עם החדש, לפרוס, ואחרי כמה ימים למחוק את `TOKEN_ENC_KEY_OLD`. הקוד קורא בשני המפתחות
וכותב מחדש בחדש בכל נגיעה בטוקן.

## 7. Meta: אפליקציה, דף ואינסטגרם

1. <https://developers.facebook.com> → **My Apps → Create App** → סוג **Business**.
2. **Add Product → Facebook Login → Settings**:
   - **Valid OAuth Redirect URIs**: `https://<region>-<project>.cloudfunctions.net/oauthCallback`
   - Client OAuth Login: כן. Web OAuth Login: כן.
3. **App Settings → Basic**: להעתיק **App ID** ו-**App Secret**.
4. דרוש גם **Instagram Graph API** (או "Instagram" במוצרים) אם רוצים אינסטגרם.
5. האינסטגרם חייב להיות **Business או Creator** ו**מקושר לדף הפייסבוק**:
   אפליקציית אינסטגרם → Settings → Account type → Switch to professional account, ואז
   Page → Settings → Linked accounts → Instagram.
6. הרשאות: בפיתוח יש לכם Advanced Access לעצמכם. לפרסום לדף של מישהו אחר — App Review.
7. סודות:
```bash
firebase functions:secrets:set META_APP_ID
firebase functions:secrets:set META_APP_SECRET
```
8. אחרי החיבור ב-CRM: הפונקציה מחזירה את **רשימת הדפים**, אתם בוחרים דף, והיא יוצרת חשבון Facebook
   וחשבון Instagram (אם יש מקושר) — שניהם עם **page token** שלא פג.

## 8. YouTube: Google Cloud ו-API

1. <https://console.cloud.google.com> → אותו פרויקט של Firebase.
2. **APIs & Services → Library → YouTube Data API v3 → Enable**.
3. **OAuth consent screen**: External, שם אפליקציה, מייל תמיכה, דומיין. **Scopes**: להוסיף
   `https://www.googleapis.com/auth/youtube.upload` ו-`.../auth/youtube.readonly`.
   להוסיף את עצמכם ב-**Test users** (בלי זה אין חיבור בכלל).
4. **Credentials → Create credentials → OAuth client ID → Web application**:
   - **Authorized redirect URIs**: `https://<region>-<project>.cloudfunctions.net/oauthCallback`
5. סודות:
```bash
firebase functions:secrets:set GOOGLE_CLIENT_ID
firebase functions:secrets:set GOOGLE_CLIENT_SECRET
```
6. **האימות (audit) של גוגל** — `youtube.upload` הוא scope רגיש. עד שהאפליקציה עוברת אימות:
   כל סרטון יוצא **private**, `publishAt` לא מועיל, ה-refresh token פג אחרי 7 ימים, והמכסה קטנה.
   התהליך: OAuth consent screen → **Publish app** → Verification (מסך הסבר, סרטון הדגמה, מדיניות פרטיות
   בדומיין שלכם). בנפרד: **YouTube API Services audit** בטופס של גוגל. זה שבועות, לא ימים.

## 9. TikTok

1. <https://developers.tiktok.com> → **Manage apps → Create an app**.
2. **Add products → Content Posting API**. להפעיל **Direct Post**.
3. **Login Kit**: scopes `user.info.basic`, `video.publish`.
4. **Redirect URI**: `https://<region>-<project>.cloudfunctions.net/oauthCallback`
5. סודות (שימו לב: ב-TikTok זה **client key**, לא client id):
```bash
firebase functions:secrets:set TIKTOK_CLIENT_KEY
firebase functions:secrets:set TIKTOK_CLIENT_SECRET
```
6. **האישור של TikTok** — עד שה-Content Posting API של האפליקציה עובר audit, כל פרסום הוא `SELF_ONLY`.
   בנוסף: אם תרצו ש-TikTok **ימשוך** את הסרטון מכתובת (PULL_FROM_URL) צריך **אימות דומיין** בפורטל;
   ברירת המחדל כאן היא העלאה ישירה (FILE_UPLOAD) כדי לא להיות תלויים בזה.

## 10. Telegram

1. בטלגרם: `@BotFather` → `/newbot` → להעתיק את הטוקן.
2. להוסיף את הבוט לערוץ/קבוצה כ**מנהל** עם הרשאת פרסום.
3. ב-CRM: "חיבור טלגרם" → להדביק טוקן ו-`@שם_הערוץ` (או Chat ID מספרי).
   השרת בודק את הטוקן ב-`getMe` ושומר אותו **מוצפן**. אין יותר טוקן ב-localStorage של הדפדפן.

## 11. פריסה

```bash
cd scheduler
npm --prefix functions test                 # חייב לעבור
firebase deploy --only firestore:rules,firestore:indexes,storage --project <PROJECT>
firebase deploy --only functions --project <PROJECT>
```

סדר הפעולות: **קודם סודות (6–9), אחר כך חוקים ואינדקסים, אחר כך פונקציות.** בפריסה הראשונה
Firebase יבקש להפעיל Cloud Scheduler ו-Secret Manager — לאשר.

אחרי הפריסה:
1. להעתיק את הכתובת של `oauthCallback` מהפלט, ולוודא שהיא **בדיוק** מה שרשום בכל רשת ובקונפיג.
2. `firebase functions:list` — לוודא ש-`runDuePosts` קיימת ושה-schedule הוא every 5 minutes.
3. Cloud Scheduler בקונסולה של Google Cloud → הג'וב קיים ומופעל.

## 12. VERIFY-WITH-DOCS — Meta (משותף לפייסבוק ואינסטגרם)

כל אלה הנחות מזיכרון. הקבועים ב-`functions/src/providers/meta.js`. מול <https://developers.facebook.com/docs/graph-api>.

| # | הנחה | קבוע |
|---|---|---|
| M1 | `https://graph.facebook.com/v21.0`, וידאו ב-`graph-video.facebook.com` | `GRAPH`, `GRAPH_VIDEO` |
| M2 | דיאלוג התחברות `https://www.facebook.com/v21.0/dialog/oauth` עם `scope` מופרד בפסיקים | `DIALOG_URL` |
| M3 | `GET /oauth/access_token` עם `code` → טוקן קצר | `TOKEN_PATH` |
| M4 | `grant_type=fb_exchange_token` → טוקן ארוך (~60 יום) | `TOKEN_PATH` |
| M5 | `GET /me/accounts?fields=id,name,access_token,instagram_business_account{id,username}`; page token מטוקן ארוך **לא פג** | `ACCOUNTS_PATH` |
| M6 | ההרשאות: `pages_show_list`, `pages_manage_posts`, `pages_read_engagement`, `business_management`, `instagram_basic`, `instagram_content_publish` | `SCOPES` |
| M7 | `GET /debug_token` → `data.expires_at` (0 = לא פג) | `DEBUG_TOKEN_PATH` |
| M8 | שגיאות: `error.code` 190 = טוקן פג, 4/17/32/613 = מגבלת קריאות, 100 = פרמטר | `ERR_INVALID_TOKEN`, `ERR_RATE` |
| M9 | `appsecret_proof` = HMAC-SHA256 של הטוקן עם ה-App Secret | `USE_APPSECRET_PROOF` |

## 13. VERIFY-WITH-DOCS — Facebook Page (`providers/facebook.js`)

| # | הנחה | קבוע |
|---|---|---|
| F1 | טקסט: `POST /{page-id}/feed` עם `message` | `FEED_PATH` |
| F2 | תמונה: `POST /{page-id}/photos` עם `url` + `caption` | `PHOTOS_PATH` |
| F3 | וידאו: `POST /{page-id}/videos` ב-graph-video עם `file_url` + `description` | `VIDEOS_PATH` |
| F4 | תזמון: `published=false` + `scheduled_publish_time` (שניות), חלון 10 דקות–6 חודשים | `FB_MIN_LEAD_SECONDS`, `FB_MAX_AHEAD_SECONDS` |
| F5 | כתובת המדיה חייבת להיות נגישה לפייסבוק (אצלנו: קישור חתום מ-Storage) | — |
| F6 | page token לא פג → אין מה לרענן | `refresh: null` |
| F7 | אין ב-Graph מפתח idempotency; הכפילות נמנעת אצלנו | `publishes/{postId__accountId}` |

## 14. VERIFY-WITH-DOCS — Instagram (`providers/instagram.js`)

| # | הנחה | קבוע |
|---|---|---|
| I1 | `POST /{ig-user-id}/media` עם `image_url` או `video_url`+`media_type=REELS`, `caption` | `MEDIA_PATH`, `VIDEO_MEDIA_TYPE` |
| I2 | `POST /{ig-user-id}/media_publish` עם `creation_id` | `PUBLISH_PATH` |
| I3 | `GET /{container-id}?fields=status_code` → `IN_PROGRESS`/`FINISHED`/`ERROR`/`EXPIRED` | `STATUS_*` |
| I4 | וידאו דורש זמן עיבוד; פרסום לפני `FINISHED` נכשל | `STATUS_POLLS` |
| I5 | כיתוב עד 2200 תווים | `MAX_CAPTION` |
| I6 | JPEG/PNG לתמונה, MP4/MOV לווידאו, מכתובת ציבורית | — |
| I7 | עד 50 פוסטים ב-24 שעות לחשבון | — |
| I8 | אין תזמון ב-API — מפרסמים בזמן היעד | `nativeSchedule: null` |

## 15. VERIFY-WITH-DOCS — YouTube (`providers/youtube.js`)

| # | הנחה | קבוע |
|---|---|---|
| Y1 | `https://accounts.google.com/o/oauth2/v2/auth` עם `access_type=offline&prompt=consent` | `AUTH_URL` |
| Y2 | `POST https://oauth2.googleapis.com/token` (form) | `TOKEN_URL` |
| Y3 | scope `youtube.upload` (+`youtube.readonly`) | `SCOPES` |
| Y4 | `GET /youtube/v3/channels?part=snippet&mine=true` | `CHANNELS_URL` |
| Y5 | `POST /upload/youtube/v3/videos?uploadType=resumable&part=snippet,status` + כותרות `X-Upload-Content-*` → כותרת `Location` | `UPLOAD_URL`, `UPLOAD_PARTS` |
| Y6 | `PUT <Location>` עם הבתים → משאב הווידאו עם `id` | — |
| Y7 | `status.publishAt` דורש `privacyStatus: private` | `PRIVACY_PRIVATE` |
| Y8 | כותרת חובה עד 100 תווים, תיאור עד 5000, `categoryId=22` | `MAX_TITLE`, `DEFAULT_CATEGORY` |
| Y9 | 401 = טוקן בוטל; 403 `quotaExceeded`/`uploadLimitExceeded`; 308 בהעלאה = לא הושלם | `QUOTA_REASONS` |
| Y10 | **אפליקציה בלי אימות → private בלבד** | סעיף 8 |

## 16. VERIFY-WITH-DOCS — TikTok (`providers/tiktok.js`) וטלגרם (`providers/telegram.js`)

| # | הנחה | קבוע |
|---|---|---|
| T1 | `https://www.tiktok.com/v2/auth/authorize/` עם `client_key` | `AUTH_URL` |
| T2 | `POST https://open.tiktokapis.com/v2/oauth/token/` → `access_token`, `refresh_token`, `open_id` | `TOKEN_PATH` |
| T3 | ב-refresh ה-refresh token **מתחלף** וצריך לשמור אותו | `refresh()` |
| T4 | scopes `user.info.basic`, `video.publish` | `SCOPES` |
| T5 | `POST /v2/post/publish/creator_info/query/` לפני direct post | `CREATOR_INFO_PATH` |
| T6 | `POST /v2/post/publish/video/init/` עם `post_info` + `source_info` | `INIT_PATH` |
| T7 | `PUT <upload_url>` עם `Content-Range: bytes 0-<n-1>/<n>` | — |
| T8 | `PULL_FROM_URL` דורש אימות דומיין → ברירת מחדל FILE_UPLOAD | `USE_PULL_FROM_URL` |
| T9 | `POST /v2/post/publish/status/fetch/` → `PUBLISH_COMPLETE` / `FAILED` | `STATUS_PATH` |
| T10 | בלי audit — `SELF_ONLY` בלבד | `PRIVACY_SELF_ONLY` |
| T11 | שגיאות: `access_token_invalid`, `rate_limit_exceeded`, `spam_risk_*` | `ERR_AUTH`, `ERR_RATE` |
| G1 | `https://api.telegram.org/bot<TOKEN>/<method>` | `API` |
| G2–G4 | `sendMessage` / `sendPhoto` / `sendVideo` עם `chat_id` | `M_MESSAGE`, `M_PHOTO`, `M_VIDEO` |
| G5 | `getMe` לבדיקת טוקן | `M_GETME` |
| G6 | טקסט 4096, כיתוב 1024 | `MAX_TEXT`, `MAX_CAPTION` |
| G7–G8 | 429 = `retry_after`; 401/403 = טוקן בוטל או שהבוט הוסר | `tgError` |

## 17. בדיקות לפני פרסום אמיתי (לעשות בסדר הזה)

| # | מה עושים | מה אמור לקרות |
|---|---|---|
| 1 | `npm --prefix functions test` | כל הבדיקות עוברות, בלי רשת |
| 2 | `npm --prefix functions run test:rules` (צריך Java) | חוקי Firestore ו-Storage עוברים |
| 3 | חיבור טלגרם ב-CRM עם טוקן שגוי | "הטוקן שהוזן אינו תקין", לא נשמר כלום |
| 4 | חיבור טלגרם נכון, ואז פוסט טקסט **לעכשיו** | מגיע לערוץ תוך עד 5 דקות (או מיד עם "פרסם עכשיו"); סטטוס "פורסם" |
| 5 | פוסט לטלגרם ל-15 דקות קדימה; **לסגור את הדפדפן** | מגיע בזמן. זו כל המטרה |
| 6 | פוסט לאינסטגרם **בלי מדיה** | נדחה **בזמן התזמון** עם "אינסטגרם מחייב תמונה או סרטון"; הפוסט לא נוצר |
| 7 | חיבור Meta → בחירת דף | נוצרים חשבון Facebook ו-Instagram; ב-Firestore `accounts/*` **אין טוקן** |
| 8 | פוסט טקסט לפייסבוק ל-3 שעות קדימה | בהרצה ~30 דקות לפני היעד הסטטוס הופך ל-`scheduled`; הפוסט מופיע ב-Publishing Tools של הדף כמתוזמן |
| 9 | פוסט תמונה לאינסטגרם ולפייסבוק יחד | שניהם מפורסמים; אם אחד נכשל — הפוסט "פורסם חלקית" ורק הנכשל מנסה שוב |
| 10 | חיבור יוטיוב והעלאת סרטון קצר | הסרטון מופיע ב-Studio כ-**private** (גם אם ביקשתם ציבורי — זה סעיף 8) |
| 11 | חיבור טיקטוק והעלאת סרטון | מופיע בטיקטוק כ-SELF_ONLY, והערה בעברית אומרת זאת |
| 12 | לנתק חשבון ולנסות לתזמן אליו | "החשבון מנותק או שההרשאה פגה" |
| 13 | לבטל מראש פוסט מתוזמן | סטטוס "בוטל"; חשבון שכבר נמסר לרשת מדווח ב-`alreadySent` |
| 14 | לנסות לכתוב מהדפדפן ל-`users/<uid>/posts/<id>` | Firestore דוחה (`permission-denied`) |
| 15 | להשאיר פונקציה כבויה 7 שעות ואז להדליק | הפוסט מסומן נכשל עם "מועד הפרסום חלף מזמן" — לא מפרסם באיחור |

## 18. ניטור ותקלות

- **Cloud Logging**: `jsonPayload.message="scheduler run"` מראה כל הרצה (claimed/sent/failed/retried/missed).
  כדאי התראה על `severity=ERROR`.
- `users/{uid}/logs` — שורה לכל ניסיון פרסום, קריאה לבעלים. זו הדרך הקצרה לראות למה משהו נכשל.
- אין בלוגים שום טוקן, סוד, מייל או שם: `functions/src/log.js` מסנן לפי שמות שדות.

| תסמין | מה לבדוק |
|---|---|
| "תהליך החיבור פג או אינו תקין" | ה-redirect URI לא זהה בין הרשת, `oauthRedirectUri` והפונקציה; או שעברו 15 דקות |
| "ההרשאה לרשת פגה או בוטלה" | להתחבר מחדש; ביוטיוב בלי אימות זה קורה כל 7 ימים |
| הכול "ינוסה שוב" | הנחות API שגויות (סעיפים 12–16) או סודות חסרים — לוג של `publish` עם `code` |
| יוטיוב נכשל ב-403 | מכסה (כ-6 העלאות ביום) — ממתינים ליום הבא |
| הפוסט נשלח פעמיים | לדווח מיד: הדבר האפשרי היחיד הוא נפילה של הפונקציה בדיוק בתוך הקריאה לרשת (`retriedAfterStale` ב-`publishes/*`) |

## 19. צ'קליסט לפני שימוש אמיתי

- [ ] `TOKEN_ENC_KEY` הוגדר, והמפתח לא שמור בשום קובץ בריפו
- [ ] `ownerUid` מוגדר
- [ ] חוקי Firestore ו-Storage נפרסו (לא "test mode")
- [ ] `npm test` ו-`npm run test:rules` עוברים
- [ ] סעיפים 12–16 נבדקו מול התיעוד האמיתי וסומנו
- [ ] בדיקות 1–15 בסעיף 17 בוצעו
- [ ] יודעים שיוטיוב וטיקטוק יפרסמו פרטי בלבד עד אישור
- [ ] Budget alert ב-Blaze
