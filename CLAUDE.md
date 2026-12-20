# הנחיות עבודה במאגר

הפרויקט הוא מערכת טלפונית בעברית המבוססת על Node.js, Gemini וימות המשיח. קראו תחילה את README.md ואת docs/README.md.

## עקרונות עבודה

- כתבו הוראות למשתמש בעברית פשוטה ובצעדים קצרים.
- אל תשנו התנהגות קיימת של שירות הטלפון בלי לבדוק את ההשפעה על server.js ועל השלוחות.
- אל תחלישו או תעקפו מנגנוני סינון ואבטחה קיימים.
- לעולם אל תכניסו מפתחות API, סיסמאות, OAuth Refresh Tokens, ADMIN_TOKEN, קובצי cookies, פרופילי Chrome או קובצי גיבוי ל־GitHub.
- נתוני Chrome נשמרים בפרופיל המקומי; מנגנון profile-persistence.js מגבה את הפרופיל ואת נתוני Chrome Remote Desktop כשהם מוצפנים לפני העלאה ל־Google Drive.
- אין ליצור מנגנון לייצוא או להעברת קובצי cookies של התחברות פעילה לכלי הורדה.
- אין לשנות או למחוק קובצי אודיו שבשורש המאגר בלי לבדוק תחילה את השימוש בהם בקוד.

## מבנה עיקרי

- server.js — שרת הטלפון והחיבורים החיצוניים.
- browser.js — Chrome, Chrome Remote Desktop ונתיבי ניהול.
- profile-persistence.js — גיבוי ושחזור מוצפנים ל־Google Drive.
- scripts/start.sh — נקודת הכניסה למכולה.
- scripts/restore-profile.js — שחזור לפני בדיקת צימוד CRD.
- docs/ — מדריכי שימוש, Chrome ותפעול.

## בדיקות לפני פריסה

הריצו:

    npm ci
    node --check server.js
    node --check browser.js
    node --check profile-persistence.js
    node --check scripts/restore-profile.js
    node --check webbrowse.js
    node --check filters.js
    sh -n scripts/start.sh

GitHub Actions מריץ את אותן בדיקות. Render מוגדר בפרויקט הזה עם Auto Deploy כבוי, ולכן יש לבדוק ידנית את הפריסה לאחר שהקוד והבדיקות מוכנים.
