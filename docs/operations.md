# תפעול ופריסה

## השירות הפעיל

הפרויקט רץ ב־Render כשירות Docker בשם kav-ai. קובץ ההפעלה הוא scripts/start.sh, והשרת מאזין בפורט שמוגדר על ידי Render.

הגדרות השירות בפועל הן המקור הקובע. render.yaml הוא קובץ Blueprint; הוא אינו משנה שירות קיים עד שמאשרים סנכרון Blueprint. בקובץ הזה מתוארת תצורת Starter עם דיסק קבוע, אך השירות הפעיל בסריקה האחרונה היה בתוכנית Free ללא דיסק. אין לאשר Blueprint או שדרוג בלי לעיין בתוכנית ובמחיר המוצעים.

## פריסה

הענף שמחובר לשירות הוא persist-crd-state-live. לפי הגדרות השירות שנבדקו, Auto Deploy כבוי; לכן שינוי בקוד ב־GitHub אינו בהכרח מפעיל פריסה. לאחר השלמת השינויים יש להפעיל פריסה ידנית ב־Render ולוודא שהסטטוס הוא Live.

## בדיקות אוטומטיות

קובץ .github/workflows/validate.yml מפעיל:

- npm ci
- node --check לקובצי JavaScript מרכזיים
- sh -n scripts/start.sh

תוצאות הבדיקות נמצאות בלשונית Actions ב־GitHub. אין לפרוס שינוי שלא עבר בדיקות תחביר.

## משתני סביבה וסודות

- .env.example הוא קובץ דוגמה בלבד. אין להעתיק אליו ערכים אמיתיים.
- מפתחות API, סיסמאות, OAuth Refresh Tokens, ADMIN_TOKEN ומפתח הצפנת הפרופיל מוגדרים רק ב־Render Environment או Secret Files.
- אין לשים סודות ב־GitHub Actions, בקוד, בלוגים או במסמכי תיעוד.
- PROFILE_BACKUP_KEY הוא מפתח נפרד של הגיבוי; יש לשמור עותק מאובטח שלו מחוץ ל־Render.
- לפני שינוי של משתני סביבה, יש לוודא שהשינוי לא מחליף משתנים קיימים בטעות.

## לוגים ואבחון

ב־Render Logs חפשו את הקידומות:

- [CRD] — מצב Chrome Remote Desktop.
- [דפדפן] — הפעלת Chrome.
- [אחסון] — שחזור וגיבוי פרופיל.
- [RUNTIME] — זיכרון ותהליך השרת.

אם המערכת נעצרת, בדקו גם את Events. אירוע server_failed שמציין oomKilled הוא סימן שמגבלת הזיכרון הופעלה.

## מבנה המאגר

    .
    ├── README.md
    ├── .env.example
    ├── CLAUDE.md
    ├── server.js
    ├── browser.js
    ├── profile-persistence.js
    ├── webbrowse.js
    ├── filters.js
    ├── google-chat.js
    ├── google-extra.js
    ├── scripts/
    │   ├── start.sh
    │   ├── restore-profile.js
    │   └── install-ytdlp.js
    ├── docs/
    │   ├── README.md
    │   ├── usage.md
    │   ├── browser.md
    │   └── operations.md
    └── .github/workflows/

קובצי האודיו שבשורש המאגר נשארים במיקומם כדי לא לשנות נתיבים שהיישום עשוי לצפות להם.
