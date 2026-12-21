# משתני סביבה של ההרחבות (שלבים 1-8)

לכולם יש ברירת מחדל, ושום דבר לא קורס כשמשתנה חסר. הרשימה המלאה של כל המשתנים נמצאת ב-`.env.example`.

```
הרחבות (שלבים 1-8) – משתני סביבה חדשים. לכולם יש ברירת מחדל, ושום דבר לא קורס כשמשתנה חסר.
 שלב 1  PERSONAL_ACT_MAX (10) מגבלת פעולות רגישות בשיחה | PERSONAL_ACT_TTL_MIN (10) תוקף בקשת אישור | ATT_PLAY_MAX_MB (ללא הגבלה) קובץ מצורף להשמעה
 שלב 1  הרשאות OAuth נדרשות: gmail.modify, drive, spreadsheets
 השמעה  PLAYER=off מכבה את השליטה בהשמעה | PL_SEG_SEC (10) אורך קטע | PL_CHAIN (3) קטעים בכל בקשה | PL_SKIP_SEC (30) דילוג | PL_PAUSE_WAIT_SEC (30) | PL_PAUSE_MAX_MIN (3)
        מקשים בזמן השמעה: 5 השהיה/המשך, 4 אחורה, 6 קדימה, 0 עצירה
 שלב 2  SEARCH_SAY=off מכבה את ההודעה "מחפש ב..." | SEARCH_SAY_MAX (60) מקסימום תווים מוקראים מהשאילתה
 שלב 3  הודעות שאינן מפריעות נאמרות פעם אחת בלבד (לא בכל תשובה) | ERR_REPEAT_HOURS (24) אחרי כמה שעות אותה הודעה תיאמר שוב, 0 = רק פעם אחת עד הפעלה מחדש של השרת
 שלב 4  PREFS_SAVE=off מכבה שמירת קול/קצב/סגנון לפי מספר טלפון בין שיחות
 שלב 5  PODCAST=off | PODCAST_VOICE_A (Puck) | PODCAST_VOICE_B (Kore) | PODCAST_MAX_WORDS (900) | PODCAST_WAIT_SEC (150) | PODCAST_CHUNK_CHARS (2000)
 שלב 6  MUSIC_API_KEY (מפתח שירות המוזיקה) | MUSIC_PROVIDER (lyria) | MUSIC_MODEL (lyria-3.5) | MUSIC_CLIP_MODEL (lyria-3-clip-preview) | MUSIC_DAILY_MAX (5) | MUSIC=off
 שלב 7  TITLES=off מכבה כותרות אוטומטיות | TITLE_AFTER (2) אחרי כמה סבבים נוצרת כותרת
 גוגל צאט  GCHAT=off מכבה את כלי הצאט (google-chat.js) | GCHAT_SEARCH_SPACES (15) כמה צאטים אחרונים החיפוש סורק | GCHAT_SEARCH_PAGES (2) כמה עמודים של 100 הודעות בכל צאט
           הרשאות OAuth נדרשות: chat.spaces.readonly, chat.messages, chat.messages.reactions (ולהפעיל Google Chat API בפרויקט)
 שלב 8  SHEET_PROGRESS_COL (E) | SHEET_PROGRESS_SEC (6) | SHEET_PROGRESS_STEP (1) | PROG_SAY=off מכבה דיווח רבעים בקו
```
