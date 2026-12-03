# SETUP — פניות, לוח הבעלים, מדדים ונייד (suite)

> **מה אומת ומה לא — לקרוא לפני שמתחילים.**
> הקוד נכתב בסביבה **בלי גישה לאינטרנט**: לא היה אפשר לפתוח את התיעוד של Firebase, של Google ושל Apple.
> **כל בדיקות הקוד רצו ועברו מול אמולטור מקומי ומול דפדפן אמיתי (Chromium), אבל שום דבר לא נבדק מול שרת אמיתי.**
> מה שלא אומת מרוכז בסעיף 15, ולידו מה בדיוק צריך לבדוק. **לפני לקוח אמיתי ראשון: לעבור על סעיף 15 ועל רשימת הבדיקות בסעיף 14.**

---

## 0. מה בונים כאן

* **טופס פניות באתר** → הפנייה נשמרת בשרת (`leads/`), עם הגנות: honeypot, הגבלת קצב לפי IP ולפי אתר, בדיקת תקינות, סינון ספאם ואיחוד פניות כפולות.
* **לוח לבעלים** (`web/panel/`) → תיבת פניות, לוח בקרה והגדרות. פתוח **רק** לבעלים, בעברית, מותאם לנייד.
* **מדדים** → ריכוז יומי אוטומטי מהנתונים של המערכת עצמה. **מה שאי אפשר למדוד — כתוב שאינו זמין, ולא מוצג כאפס.**
* **נייד** → התקנה למסך הבית (PWA) והתראות על פנייה חדשה ועל הודעה חדשה.

שלוש פונקציות נוספות (בוט ההודעות ואולפן התוכן) נכתבות בנפרד ומתחברות לאותו פרויקט. הלוח עובד גם בלעדיהן.

---

## 1. פרויקט Firebase ותוכנית Blaze

1. <https://console.firebase.google.com> → **Add project** (או הפרויקט הקיים של האתר).
2. **Upgrade → Blaze.** חובה: פונקציה שיוצאת לאינטרנט ופונקציה מתוזמנת לא עובדות ב-Spark.
3. ב-Blaze כדאי להגדיר **Budget alert** של כמה דולרים בחודש (Google Cloud → Billing → Budgets).
4. להעתיק את `.firebaserc.example` ל-`.firebaserc` ולשים שם את מזהה הפרויקט.

## 2. Firestore ו-Storage

1. **Firestore Database → Create database → Production mode**, אזור `europe-west1` (אותו אזור כמו הפונקציות).
2. **Storage → Get started → Production mode**, אותו אזור.
3. החוקים (`firestore.rules`, `storage.rules`) נפרסים בסעיף 12 ודורסים את ברירת המחדל. עד הפריסה — אין גישה לאף אחד, וזה בסדר.

## 3. Authentication (כניסת הבעלים)

1. **Authentication → Get started → Sign-in method → Google → Enable**.
2. **Authentication → Settings → Authorized domains** — להוסיף את הדומיין של האתר.
3. להיכנס פעם אחת ללוח (`/panel/`), ללחוץ «התחברות עם Google», ואז **Authentication → Users** ולהעתיק את ה-UID.

## 4. מי הבעלים (שתי דרכים — צריך אחת)

**דרך א׳, המומלצת — claim בטוקן.** מהמחשב, פעם אחת:

```bash
cd suite/functions
node -e "const a=require('firebase-admin');a.initializeApp({credential:a.credential.applicationDefault()});a.auth().setCustomUserClaims('UID-שלכם',{owner:true}).then(()=>console.log('done'))"
```

(צריך `gcloud auth application-default login` לפני, עם המשתמש שבעלים על הפרויקט.) אחרי זה **להתנתק ולהתחבר מחדש בלוח**, כדי שהטוקן יתרענן.

**דרך ב׳ — מסמך.** ב-Firestore, ליצור ידנית מסמך `owners/<UID>` עם שדה `email`. החוקים מכירים גם בזה.

בנוסף, לשים את אותו UID ב-`suite.config.json` בשדה `ownerUid`. **בלי זה הפונקציות פתוחות לכל משתמש מחובר**, וגם ההתראות לא יישלחו לאף אחד.

## 5. כלים במחשב

```bash
node -v                       # צריך 22
npm i -g firebase-tools
firebase login
cd suite/functions && npm install && npm test
```

## 6. סודות: `LEAD_HASH_SALT`

הפונקציות שומרות **גיבוב** של כתובת ה-IP ושל פרטי הקשר (לצורך מונה קצב ואיחוד כפילויות), לא את הנתון עצמו. ה-salt הוא מה שהופך את הגיבוב לבלתי הפיך:

```bash
cd suite/functions
firebase functions:secrets:set LEAD_HASH_SALT      # להדביק מחרוזת אקראית ארוכה, למשל:
# node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

> **לא להחליף את ה-salt אחרי שיש פניות.** החלפה מאפסת את איחוד הכפילויות ואת מוני הקצב (לא נמחק שום ליד).

## 7. הגדרות: `suite.config.json`

| שדה | ברירת מחדל | מה זה |
|---|---|---|
| `region` | `europe-west1` | אזור הפונקציות. הלוח חייב להשתמש באותו אזור |
| `siteId` | `main` | מזהה האתר שנחתם על כל פנייה. לאתר נוסף — מזהה אחר |
| `siteUrl` | `""` | כתובת האתר (https). נדרש רק להפניית טופס HTML רגיל אחרי שליחה |
| `ownerUid` | `""` | סעיף 4. **ריק = כל משתמש מחובר**, ואין למי לשלוח התראה |
| `timeZone` | `Asia/Jerusalem` | לפי זה נקבע «יום» במדדים ולפי זה רץ הריכוז |
| `enforceAppCheck` | `false` | סעיף 8. להדליק אחרי שה-App Check עובד |
| `allowedOrigins` | `[]` | אתרים (https) שמותר להם לשלוח טופס מ-JavaScript לדומיין אחר |
| `lead.perIpPerHour` / `perIpPerDay` | 5 / 20 | הגבלת קצב לפי כתובת IP |
| `lead.perSitePerHour` / `perSitePerDay` | 60 / 400 | תקרה לכל האתר, נגד הצפה מכמה כתובות |
| `lead.dedupeMinutes` | 30 | אותו אדם ששולח שוב בתוך החלון → אותה פנייה, עם מונה |
| `lead.maxFields` / `maxFieldChars` / `maxMessageChars` | 12 / 120 / 2000 | תקרות גודל |
| `metrics.rollupDays` | 3 | כמה ימים אחורה מחושבים מחדש בכל שעה |
| `metrics.networkMetrics` | `false` | **להשאיר כבוי.** אין מאיפה למשוך מדדי רשתות עד שה-scheduler מחובר ומאושר |
| `push.maxTokensPerUser` | 10 | כמה מכשירים רשומים להתראות |
| `push.tokenStaleDays` | 270 | מכשיר שלא נראה מאז — נמחק אוטומטית |

## 8. App Check (reCAPTCHA) — הגנה על הטופס הציבורי

1. **Firebase Console → App Check → Apps → האפליקציה של האתר → reCAPTCHA Enterprise** (או v3), ולהעתיק את ה-Site key.
2. בדף שמכיל את הטופס, לפני הטעינה של הווידג׳ט:

```html
<script type="module">
  import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js';
  import { initializeAppCheck, ReCaptchaEnterpriseProvider, getToken } from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-app-check.js';
  const app = initializeApp({ apiKey: '…', projectId: '…', appId: '…' });
  const appCheck = initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider('SITE_KEY'), isTokenAutoRefreshEnabled: true });
  const { mountLeadForm } = await import('/suite/web/widgets/lead-form.js');
  mountLeadForm({
    mount: document.querySelector('#lead-form'),
    endpoint: 'https://europe-west1-PROJECT_ID.cloudfunctions.net/leadForm',
    siteId: 'main',
    appCheckToken: async () => (await getToken(appCheck)).token,
  });
</script>
```

3. ב-Console → App Check → APIs, להשאיר **Unenforced** עד שרואים בגרפים שהבקשות מגיעות עם טוקן תקין.
4. רק אז: `enforceAppCheck: true` ב-`suite.config.json`, ופריסה מחדש של הפונקציות.

> **שימו לב:** כשה-App Check דלוק, **טופס HTML רגיל בלי JavaScript (`hosting-examples/plain-form.example.html`) ייחסם**, כי אין לו דרך להפיק טוקן. או שמשתמשים בווידג׳ט, או שמשאירים את האכיפה כבויה לאותו אתר.

## 9. התראות (FCM) — כולל מפתח VAPID והמגבלה של אפל

1. **Firebase Console → Project settings → Cloud Messaging → Web configuration → Web Push certificates → Generate key pair**. המחרוזת שמתחילה ב-`B…` היא ה-**VAPID key** (ציבורית, מותר שתשב בדף).
2. להעתיק את `web/pwa/firebase-messaging-sw.js` אל **שורש האתר**: `https://האתר/firebase-messaging-sw.js`, ולמלא בו `apiKey` / `projectId` / `messagingSenderId` / `appId`. **חייב לשבת בשורש** — service worker שולט רק במה שמתחתיו.
3. להעתיק גם את `web/pwa/sw.js` לשורש (`/sw.js`), ואת התיקייה `web/pwa/` אל `/pwa/`.
4. ב-`panel/index.html` לשים את ה-VAPID key בשדה `vapidKey`.
5. בלוח → **הגדרות → הדלקת התראות**. הדפדפן יבקש אישור, והמכשיר יירשם בשרת.

> ### באייפון ובאייפד — לקרוא
> **התראות אינטרנט עובדות רק אחרי שמתקינים את הלוח למסך הבית:** Safari → כפתור שיתוף → «הוספה למסך הבית», ואז לפתוח את הלוח **מהסמל במסך הבית** ורק אז לאשר התראות.
> כל עוד הלוח פתוח בטאב רגיל ב-Safari, כפתור ההתראות בלוח **כבוי ומסביר למה** — זו מגבלה של אפל, לא תקלה.
> באנדרואיד ובמחשב אין את המגבלה הזו, אבל ההתקנה למסך הבית ממילא נוחה יותר (כפתור «התקנה למסך הבית» מופיע בהגדרות הלוח כשהדפדפן מציע אותה).

מה שההתראה מכילה: «פנייה חדשה» + מאיזה ערוץ. **בכוונה אין בה שם, טלפון או תוכן** — מסך נעול הוא מסך ציבורי. הפרטים נמצאים בלוח.

## 10. הטמעת הלוח באתר

1. להעתיק את `web/panel/` אל `/panel/` באתר, ואת `web/widgets/` אל `/suite/web/widgets/` (או לכל נתיב שנוח, ולעדכן את ה-import).
2. ב-`panel/index.html` למלא את `firebaseConfig` (Console → Project settings → General → Your apps → Web app) ואת `vapidKey`.
3. הלוח **לא מציג כלום** למי שאינו הבעלים: מי שלא מחובר רואה מסך כניסה, ומי שמחובר ואינו הבעלים רואה «אין הרשאה».
4. אפשר לראות את הלוח בלי פרויקט בכלל: `/panel/?mock=1` (נתוני דמה בזיכרון). `?mock=1&theme=dark` למצב כהה.

## 11. הטמעת טופס הפניות באתר

```html
<div id="lead-form"></div>
<script type="module">
  import { mountLeadForm } from '/suite/web/widgets/lead-form.js';
  mountLeadForm({
    mount: document.querySelector('#lead-form'),
    endpoint: 'https://europe-west1-PROJECT_ID.cloudfunctions.net/leadForm',
    siteId: 'main',
  });
</script>
```

* הטופס שולח גם את כתובת העמוד ואת פרמטרי ה-UTM שבשורת הכתובת, כדי שיהיה ברור מאיפה הגיעה הפנייה.
* אתר **באותו דומיין** של הפונקציות לא צריך שום הגדרה נוספת. אתר בדומיין אחר — להוסיף אותו ל-`allowedOrigins`.
* אתר בלי JavaScript: `hosting-examples/plain-form.example.html` (טופס HTML רגיל ישירות ל-`leadForm`).
* כותרות אבטחה: `hosting-examples/firebase.hosting.example.json`.

## 12. סדר הפריסה

```bash
cd suite/functions
npm test                                  # בדיקות יחידה, בלי רשת
npm run test:rules                        # חוקים מול אמולטור (צריך Java)

cd ..
firebase deploy --only firestore:rules,storage                 # 1. קודם החוקים
firebase deploy --only firestore:indexes                       # 2. אינדקסים (בנייה לוקחת כמה דקות)
firebase deploy --only functions:suite                         # 3. הפונקציות
# 4. ואז להעלות את האתר (panel/, pwa/, sw.js, firebase-messaging-sw.js)
```

**למה בסדר הזה:** החוקים נסגרים לפני שיש נתונים, האינדקסים מוכנים לפני שהלוח שואל, והדפים עולים אחרונים.
בפריסה הראשונה הפונקציה המתוזמנת `rollupMetrics` נרשמת ב-Cloud Scheduler — זה מוסיף כמה שניות לפריסה.

## 13. מה רץ מתי

| מה | מתי | מה זה עושה |
|---|---|---|
| `submitLead` / `leadForm` | כשמישהו שולח טופס | בדיקות, מגבלות, שמירה, והתראה לבעלים |
| `listLeads` / `updateLead` | כשהלוח פתוח | קריאת פניות, שינוי סטטוס, הערה |
| `getMetrics` | לוח הבקרה | קריאה של הריכוזים היומיים |
| `registerPush` / `unregisterPush` | הגדרות הלוח | רישום מכשיר להתראות |
| `rollupMetrics` | **כל שעה, בדקה 7** | מחשב מחדש את היום והיומיים שלפניו, לכל אתר |

יום שעוד לא חושב מוצג בלוח כ-«עדיין לא חושב» (קו מקווקו ומקף) — **לא כאפס**.

## 14. בדיקות — מה להריץ ומה אמור לקרות

```bash
cd suite/functions
npm test            # בדיקות יחידה (כל הלוגיקה, מול מסד נתונים מזויף)
npm run test:rules  # חוקי Firestore ו-Storage מול האמולטור (צריך Java)
npm run test:e2e    # הלוח והטופס בדפדפן אמיתי (Playwright), 390px ו-1280px, בהיר וכהה
```

ואחרי הפריסה, ידנית:

| מה עושים | מה אמור לקרות |
|---|---|
| ממלאים את הטופס באתר עם טלפון תקין | «תודה! הפנייה נשלחה», והפנייה מופיעה בלוח תוך שניות |
| ממלאים טופס בלי טלפון ובלי אימייל | «צריך להשאיר טלפון או אימייל», ושום דבר לא נשלח |
| שולחים את אותו אדם פעמיים בתוך 30 דקות | **פנייה אחת** בלוח, עם «נשלח שוב 2 פעמים» |
| שולחים 6 פניות ברצף מאותו מחשב | השישית נענית ב-«נשלחו יותר מדי פניות…» |
| ממלאים גם את השדה המוסתר (כמו בוט) | התשובה נראית כמו הצלחה, **ולא נוצרת פנייה** |
| נכנסים ללוח עם חשבון Google אחר | «אין הרשאה», בלי שום פנייה על המסך |
| משנים סטטוס ל-«בטיפול» | «הסטטוס עודכן», וב-Firestore `firstResponseAt` התמלא פעם אחת בלבד |
| פותחים את לוח הבקרה | מספרים אמיתיים, ולמטה «מה לא זמין, ולמה» עם ההסבר על מדדי הרשתות והכניסות |
| מחכים לשעה העגולה (+7 דקות) | המסמך `metrics/<siteId>/daily/<היום>` מתעדכן |
| מדליקים התראות במחשב ושולחים פנייה | מגיעה התראה «פנייה חדשה» בלי שם ובלי טלפון |
| מדליקים התראות ב-Safari באייפון בלי התקנה | הכפתור כבוי וכתוב למה (סעיף 9) |
| מוחקים את האפליקציה מהטלפון ושולחים פנייה | ההתראה נכשלת פעם אחת, והטוקן המת נמחק אוטומטית |

## 15. מה **לא** אומת כאן — לבדוק לפני לקוח אמיתי

1. **FCM אמיתי.** `sendEachForMulticast`, שמות קודי השגיאה (`messaging/registration-token-not-registered` וכו׳) והתנהגות `webpush.fcmOptions.link` נבדקו מול מימוש מזויף בלבד. לאמת מול התיעוד של firebase-admin 13 ולשלוח התראה אמיתית אחת.
2. **התראות ב-iOS.** המגבלה («רק אחרי התקנה למסך הבית») כתובה בממשק, אבל **לא נוסתה על מכשיר אמיתי**. לבדוק על אייפון אחד לפחות, כולל מה קורה אחרי עדכון גרסה של האתר.
3. **App Check.** לא הופעל מול reCAPTCHA אמיתי. לבדוק שהטופס עדיין עובר אחרי `enforceAppCheck: true`, ושטופס HTML רגיל אכן נחסם (זה מכוון).
4. **כתובת ה-IP מאחורי Cloud Functions.** המונה לפי IP קורא את ההופעה השמאלית ב-`X-Forwarded-For`. לאמת מול התיעוד שזו אכן כתובת המבקר, ולא כתובת של שרת ביניים — אחרת המונה לפי אתר הוא ההגנה האמיתית.
5. **אינדקסים.** נכתבו לפי השאילתות בקוד. אם Firestore מבקש בקונסולה אינדקס נוסף — להוסיף אותו ל-`firestore.indexes.json` ולפרוס מחדש, לא ליצור רק בקונסולה.
6. **שיחות.** ספירת השיחות במדדים קוראת את `conversations` של מודול הבוט. עד שהוא קיים, המספר הוא 0 אמיתי (אין שיחות), ולא הערכה.
7. **מדדי רשתות.** אין להם מקור בפרויקט הזה. `metrics.networkMetrics` נשאר כבוי, והלוח כותב במפורש שהמדד אינו זמין.

## 16. פתרון תקלות

| מה רואים | מה לעשות |
|---|---|
| בלוח: «האזור הזה פתוח לבעל האתר בלבד» | ה-UID ב-`ownerUid` לא תואם, או שהטוקן ישן. להתנתק ולהתחבר מחדש |
| בלוח: רשימה ריקה למרות שיש פניות ב-Firestore | ה-`siteId` בלוח שונה מזה ששמור על הפניות |
| בקונסולה: `The query requires an index` | לפרוס `firestore:indexes` ולחכות כמה דקות |
| הטופס מחזיר «הבקשה נדחתה מטעמי אבטחה» | App Check דלוק והדף לא מפיק טוקן. סעיף 8 |
| ההתראות לא מגיעות באייפון | הלוח לא מותקן למסך הבית. סעיף 9 |
| ההתראות לא מגיעות במחשב | `firebase-messaging-sw.js` לא בשורש, או שחסר VAPID key |
| `rollupMetrics` לא רץ | Cloud Scheduler לא נוצר: לפרוס שוב את הפונקציות ולבדוק ב-Google Cloud → Cloud Scheduler |
