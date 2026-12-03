# Suite — לידים, לוח הבעלים, מדדים ונייד

החלק הזה של הערכה המשותפת (`suite/`) אחראי על **קליטת פניות מהאתר, הלוח של הבעלים, המדדים וההתקנה בנייד**.
החוזה הטכני המחייב: [`CONTRACT.md`](CONTRACT.md). מדריך התקנה לבעלים, בעברית, צעד-צעד: [`SETUP.md`](SETUP.md).

אותן מוסכמות כמו `scheduler/` ו-`club-kit/`: Node 22, firebase-functions v2, אזור `europe-west1`,
`defineSecret`, שגיאות בעברית, אין סוד בדפדפן, ואין שום כתיבת לקוח לשדה שהשרת אחראי עליו.

## מה יש כאן

```
suite/
  README.md  SETUP.md  CONTRACT.md
  suite.config.json         הגדרה אחת (אזור, מזהה אתר, בעלים, מגבלות קצב, מדדים, התראות)
  firebase.json             functions (nodejs22) + firestore + storage + אמולטורים
  .firebaserc.example       להעתיק ל-.firebaserc ולשים מזהה פרויקט
  firestore.rules           ברירת מחדל deny; רק הבעלים קורא; אף לקוח לא כותב כלום;
                            טוקני התראות ומוני קצב סגורים גם בפני הבעלים
  firestore.indexes.json    leads(siteId,createdAt) ועוד שלושה שילובי סינון, leads(siteId,dayKey),
                            conversations(siteId,lastAt)
  storage.rules             רק הבעלים מעלה מדיה ל-sites/{siteId}/media, עם מגבלות סוג וגודל
  hosting-examples/         כותרות אבטחה (CSP) לאתר, וטופס HTML רגיל בלי JavaScript
  functions/
    index.js                submitLead, leadForm, listLeads, updateLead, getMetrics,
                            registerPush, unregisterPush, rollupMetrics (כל שעה)
                            + חיבור של המודולים של שאר הצוות לפי השמות שבחוזה
    src/leads.js            ולידציה, honeypot, ספאם, הגבלת קצב, איחוד כפילויות, תיבת הפניות
    src/push.js             רישום טוקנים, שליחה, וניקוי טוקנים מתים/ישנים
    src/metrics.js          ריכוז יומי + getMetrics, כולל רשימת מה שאינו זמין ולמה
    src/config.js           טעינה ואימות של suite.config.json
    src/errors.js           הודעות בעברית בלבד
    src/log.js              לוג בלי PII (שם, טלפון, מייל, תוכן — אף פעם לא נכנסים ללוג)
    src/util.js             טקסט, גיבוב עם salt, תאריכים לפי אזור הזמן של הבעלים
    src/optional.js         טעינה בטוחה של המודולים של שאר הצוות (bot.js, content.js)
    test/                   node:test מול מסד נתונים מזויף + בדיקות חוקים מול אמולטור
  web/
    panel/panel.js          הלוח: תיבת פניות, לוח בקרה, הגדרות (ES module אחד)
    panel/panel.css.js      העיצוב, כל המחלקות בתחילית .sui-, בהיר וכהה
    panel/index.html        דף הבית של הלוח (להעתיק ל-/panel/ באתר)
    panel/mock-backend.js   שרת מדומה לבדיקות ולהדגמה (?mock=1)
    panel/demo.html         הדגמה: הטופס והלוח באותו דף, עם אותו שרת מדומה
    widgets/lead-form.js    טופס הפניות הציבורי (.sui-lf-), כולל honeypot ו-UTM
    pwa/                    manifest, service worker, התראות רקע, דף «אין חיבור», סמלים
  test/e2e/                 Playwright: 390x844 ו-1280x800, בהיר וכהה, מול השרת המדומה
```

## כללים שהקוד הזה מקיים

1. **רק הבעלים רואה.** החוקים חוסמים כל השאר, והלוח לא מצייר שום פנייה למי שאינו הבעלים.
2. **הלקוח לא כותב כלום.** כל שינוי עובר ב-callable. זה מה ששומר על אמינות הסטטוס והמדדים.
3. **אין PII בלוגים.** נרשם רק מה קרה ולאיזה אתר — אף פעם לא שם, טלפון, מייל או תוכן.
   גם כתובת ה-IP לא נשמרת: רק גיבוב עם salt מ-Secret Manager.
4. **אין מספר מומצא.** מדד שאי אפשר למדוד מוצג כ«לא זמין» עם הסבר בעברית, ויום שעוד לא חושב מוצג
   כמקף — לא כאפס. אין ממוצע על מדגם ריק.
5. **הנייד אומר את האמת.** באייפון התראות עובדות רק אחרי התקנה למסך הבית, וזה כתוב בממשק במקום להיכשל בשקט.

## בדיקות

```bash
cd suite/functions
npm install
npm test            # יחידה: ולידציה, קצב, כפילויות, ספאם, חשבון המדדים, ניקוי טוקנים
npm run test:rules  # חוקי Firestore ו-Storage מול האמולטור (צריך Java)
npm run test:e2e    # הלוח והטופס בדפדפן אמיתי (Playwright) — אם הוא מותקן
```

`npm test` מריץ גם את הבדיקות של שאר הצוות באותה תיקייה; בדיקות היחידה של החלק הזה הן
`leads`, `push`, `metrics`, `util`, `config` ו-`optional`.

## מה לא אומת

הקוד נכתב בלי גישה לאינטרנט: שום דבר לא נבדק מול Firebase אמיתי, מול FCM אמיתי או מול מכשיר iOS.
הרשימה המלאה, ומה בדיוק לבדוק לפני לקוח אמיתי — [`SETUP.md`](SETUP.md) סעיף 15.
