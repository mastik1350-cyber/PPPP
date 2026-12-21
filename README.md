<div dir="rtl">

# קו AI

מערכת טלפון חכמה בעברית, המחוברת לימות המשיח. שואלים בקול או בהקלדה ומקבלים תשובה מוקראת.

**יכולות עיקריות:** שיחה קולית, Gemini, חיפוש באינטרנט לפי בקשה, היסטוריית שיחות, שירותי Google, מדיה ודפדפן Chrome מרוחק.

[מדריך התקנה למתחילים](https://github.com/mastik1350-cyber/PPPP/blob/main/docs/%E2%95%AB%D7%A1%E2%95%AB%D7%A5%E2%95%AB%C3%A1%E2%95%AB%D7%A9%E2%95%AB%C2%A5-%E2%95%AB%D7%A8%E2%95%AB%C2%A3%E2%95%AB%C3%B1%E2%95%AB%D7%A5%E2%95%AB%C6%92-%E2%95%AB%D7%A7%E2%95%AB%C2%A2%E2%95%AB%C2%A5.html) · [מדריך הדפדפן](docs/browser.md) · [הגדרות הסביבה](docs/environment.md)

## התקנה מהירה

1. מעלים את המאגר ל־GitHub.
2. יוצרים ב־Render שירות חדש מסוג Blueprint ובוחרים את המאגר.
3. מגדירים את משתני הסביבה לפי [`.env.example`](.env.example).
4. בימות המשיח יוצרים שלוחת קבצים רגילה, למשל `1`.
5. יוצרים שלוחת API ומגדירים בה:

```ini
type=api
api_link=https://<כתובת-השרת>.onrender.com/yemot
```

6. מתקשרים לשלוחה ובודקים שהמערכת עונה.

להגדרת שלוחת ההיסטוריה משתמשים בכתובת `/history`. פירוט מלא נמצא במדריך למתחילים.

## חיבור Chrome מרוחק

אפשר להתחבר לדפדפן Chrome שפועל בשרת באמצעות Chrome Remote Desktop.

1. נכנסים במאגר GitHub ללשונית **Actions**.
2. בוחרים **Connect Chrome Remote Desktop** ולוחצים **Run workflow**.
3. מזינים את קוד החיבור החד־פעמי ומפעילים.
4. פותחים את Chrome Remote Desktop ומתחברים למחשב **kav-ai**.

לצורך החיבור יש להגדיר ב־GitHub:
- Variable: `RENDER_SERVICE_URL`
- Secrets: `ADMIN_TOKEN`, `CRD_PIN`

**שימו לב:** ב־Render Free אין דיסק קבוע. לאחר הפעלה מחדש או פריסה, ייתכן שיהיה צורך להתחבר מחדש. פירוט נמצא ב[מדריך הדפדפן](docs/browser.md).

## עוגיות YouTube

כאשר Chrome מחובר ל־YouTube, המערכת מייצאת את העוגיות שלו אוטומטית לקובץ זמני בפורמט המתאים ל־`yt-dlp`. הייצוא מתבצע בערך כל חמש דקות, ורענון הדפדפן בערך כל חצי שעה.

אם אין עוגיות פעילות מהדפדפן, אפשר להגדיר ב־Render קובץ `cookies.txt` כחלופה.

**אבטחה:** עוגיות הן פרטי התחברות. אין להעלות אותן ל־GitHub או לשתף אותן.

## שימוש

- מקישים **1** כדי להקליט שאלה.
- מקישים **2** כדי להקליד שאלה.
- במהלך שיחה אפשר לבקש תשובה קצרה או מפורטת, לשנות את קצב ההקראה ולבקש חיפוש באינטרנט.

## תיעוד נוסף

| נושא | מדריך |
|---|---|
| התקנה והפעלה | [המדריך למתחילים](https://github.com/mastik1350-cyber/PPPP/blob/main/docs/%E2%95%AB%D7%A1%E2%95%AB%D7%A5%E2%95%AB%C3%A1%E2%95%AB%D7%A9%E2%95%AB%C2%A5-%E2%95%AB%D7%A8%E2%95%AB%C2%A3%E2%95%AB%C3%B1%E2%95%AB%D7%A5%E2%95%AB%C6%92-%E2%95%AB%D7%A7%E2%95%AB%C2%A2%E2%95%AB%C2%A5.html) |
| Chrome, חיבור מרחוק ועוגיות | [מדריך הדפדפן](docs/browser.md) |
| משתני סביבה | [environment.md](docs/environment.md) |
| מבנה הקוד | [architecture.md](docs/architecture.md) |

## פיתוח

נדרשת סביבת Node.js 22.

```bash
npm install
npm run check
npm test
npm start
```

</div>
