# ארכיטקטורה

השרת מחולק למודולים לפי תחום. כל מודול מייצא רק את מה שמודולים אחרים צריכים, והתלויות זורמות מלמטה למעלה: ליבה, אחר כך בינה מלאכותית ומדיה, אחר כך גוגל והיצירה, ולבסוף זרימת השיחה והנתיבים.

## ליבה

| קובץ | תפקיד |
|---|---|
| `src/core/util.js` | Small shared helpers: phone-safe text, sleep, limits, timing-safe compare. |
| `src/core/config.js` | Shared settings read from the environment: API keys, models, Yemot token, Drive/Google switches. |
| `src/core/diagnostics.js` | Plain-Hebrew explanations of failures: hints, problem log, owner-only spoken notices, key checks. |
| `src/core/status.js` | Status announcements: what the caller hears while the server works ("searching the web", ...). |
| `src/yemot/client.js` | Yemot HaMashiach client: session login, request wrapper, upload / download / delete of files. |

## בינה מלאכותית

| קובץ | תפקיד |
|---|---|
| `src/ai/schema.js` | Builders for the tool (function) declaration schemas. |
| `src/ai/gemini.js` | Gemini text generation with key rotation, fallback model and retry. |
| `src/ai/groq.js` | Web search through Groq, and the text helper used for song and file search. |
| `src/ai/tts.js` | Gemini text-to-speech: voices, pace and style tags, text splitting, PCM and WAV helpers. |
| `src/ai/voice-check.js` | voiceCheck: every played file is checked on the audio itself (always on, see CLAUDE.md). |
| `src/ai/prompt.js` | The system prompt of the line (buildSys). |
| `src/ai/ask.js` | askModel: one question to the model, including the tool-call loop. |

## מדיה

| קובץ | תפקיד |
|---|---|
| `src/media/progress.js` | Progress jobs: percent, quarters said on the phone, values written to the Sheet. |
| `src/media/ffmpeg.js` | ffmpeg runner and the phone audio filter. |
| `src/media/prepare.js` | Downloads a file, converts it to phone audio and uploads it to the extension. |
| `src/media/youtube.js` | YouTube through yt-dlp: cookies, search, download, preparing a file for the line. |
| `src/media/player.js` | Player machinery: a file is cut into short pieces that are uploaded ahead of playing. |
| `src/media/found.js` | Songs and files found on the web or listed by the owner: search, prepare, play. |

## גוגל

| קובץ | תפקיד |
|---|---|
| `src/google/core.js` | Personal Google access: Google requests, text helpers, confirmation of sensitive actions. |
| `src/google/drive.js` | Saving YouTube videos to Google Drive: token, folder, upload queue, status. |
| `src/google/sheets.js` | Google Sheets queue: rows with YouTube links are downloaded to Drive, progress is written back. |
| `src/google/gmail-tools.js` | Gmail tools of the model: search, read, draft, send, labels, forward. |
| `src/google/drive-tools.js` | Drive tools of the model: search, read, play, create, rename, move, trash, share. |
| `src/google/services.js` | Wires the Calendar / Contacts / Tasks / Docs (extra.js) and Chat (chat.js) tool sets. |
| `src/google/personal.js` | Personal tool registry (after the PIN): declarations, status words, personalCall, health checks. |
| `src/google/extra.js` | Calendar, Contacts, Tasks, Docs and Sheets tools (factory that receives the Google helpers). |
| `src/google/chat.js` | Google Chat tools (factory that receives the Google helpers). |

## יצירה

| קובץ | תפקיד |
|---|---|
| `src/generate/podcast.js` | Podcast of two voices: script by the text model, audio by multi-speaker TTS. |
| `src/generate/music.js` | Song generation through a replaceable music provider. |

## זרימת השיחה

| קובץ | תפקיד |
|---|---|
| `src/call/session.js` | Call state and the building blocks of Yemot read= commands. |
| `src/call/extensions.js` | One entry per Yemot extension: opening message and system prompt. |
| `src/call/pin.js` | Personal PIN typed on the phone keys. |
| `src/call/input.js` | Asking: typing on the phone keys or recording, and the main step of the call. |
| `src/call/prefs.js` | Voice, pace and style kept per phone number between calls. |
| `src/call/player.js` | Playback keys (pause, back, forward, stop) and the end of a call. |
| `src/call/status.js` | What the caller hears while waiting: wait messages and the next status. |
| `src/call/history.js` | History: every question and answer is kept in the history extension, with titles and a menu. |
| `src/call/turn.js` | One turn of a call: start in the background, hold music, answer, read-aloud. |

## שירים ובדיקות הפעלה

| קובץ | תפקיד |
|---|---|
| `src/media/songs.js` | Songs folder: hold music while an answer is prepared, personal songs, raw-file ingest. |
| `src/core/startup-checks.js` | Startup and periodic checks of the API keys and the configuration. |

## נתיבים (Express)

| קובץ | תפקיד |
|---|---|
| `src/routes/yemot.js` | The /yemot endpoint of the phone line. |
| `src/routes/history.js` | The /history endpoint (conversation history extension). |
| `src/routes/songs.js` | Songs page and its upload / list / delete API. |
| `src/routes/diagnostics.js` | Health, /errors, /selftest, /record and the YouTube cookie check. |

## כניסה

| קובץ | תפקיד |
|---|---|
| `src/server.js` | Entry point: Express app, routes, error handlers, start-up. |

קבצים שלא חולקו: `src/safety/filters.js` (כללי התוכן, הקובץ היחיד עם כללי חסימה), `src/browser/chrome.js` (Chrome קבוע), `src/browser/webbrowse.js` (גלישה בטלפון).

## מעגל אחד מכוון

זרימת השיחה היא מכונת מצבים: `call/input` מפעיל את `call/turn` ו-`call/player`, והם חוזרים אל `call/input`. שלושת המודולים האלה טוענים זה את זה בסוף הקובץ (`require` אחרי הייצוא) ומשתמשים זה בזה רק בתוך פונקציות. בכל שאר המודולים אין תלות מעגלית, ובדיקת `npm test` נכשלת אם משהו נשבר בטעינה.

## גרף התלויות

```mermaid
flowchart LR
  config --> util
  call_extensions --> config
  call_extensions --> ai_prompt
  call_extensions --> util
  yemot --> config
  media_youtube --> config
  google_drive --> util
  call_session --> util
  google_sheets --> config
  google_core --> util
  call_pin --> util
  google_personal --> ai_schema
  google_services --> google_core
  google_services --> config
  google_personal --> google_services
  google_services --> status
  generate_podcast --> config
  generate_podcast --> ai_tts
  generate_podcast --> ai_schema
  generate_music --> ai_schema
  diagnostics --> config
  call_input --> util
  media_player --> util
  call_status --> util
  call_history --> util
  songs --> call_extensions
  songs --> util
  songs --> config
  yemot --> diagnostics
  ai_prompt --> config
  ai_prompt --> ai_tts
  ai_prompt --> media_found
  ai_prompt --> ai_groq
  ai_gemini --> config
  ai_gemini --> util
  ai_gemini --> diagnostics
  ai_gemini --> yemot
  ai_groq --> config
  ai_groq --> yemot
  ai_groq --> diagnostics
  ai_groq --> util
  ai_voice_check --> config
  ai_voice_check --> ai_gemini
  ai_voice_check --> util
  media_prepare --> config
  media_prepare --> status
  media_prepare --> yemot
  media_prepare --> media_progress
  media_prepare --> ai_voice_check
  media_prepare --> media_ffmpeg
  media_prepare --> util
  media_found --> config
  media_found --> yemot
  media_youtube --> media_ffmpeg
  media_youtube --> media_prepare
  media_youtube --> media_progress
  media_youtube --> status
  media_youtube --> ai_voice_check
  media_youtube --> util
  media_youtube --> yemot
  media_progress --> util
  media_progress --> status
  media_ffmpeg --> media_progress
  media_ffmpeg --> config
  media_ffmpeg --> status
  google_drive --> config
  call_session --> diagnostics
  media_youtube --> diagnostics
  google_drive --> media_youtube
  google_drive --> media_progress
  google_drive --> diagnostics
  google_sheets --> google_drive
  google_sheets --> media_progress
  google_sheets --> diagnostics
  call_pin --> config
  call_pin --> call_session
  google_core --> google_drive
  google_core --> yemot
  google_core --> ai_gemini
  google_drive_tools --> config
  google_drive_tools --> google_core
  google_drive_tools --> media_prepare
  google_drive_tools --> status
  google_drive_tools --> media_progress
  google_drive_tools --> media_player
  google_drive_tools --> yemot
  google_drive_tools --> media_ffmpeg
  google_drive_tools --> util
  google_drive_tools --> diagnostics
  google_gmail_tools --> google_core
  google_gmail_tools --> google_services
  google_drive_tools --> google_services
  google_services --> media_prepare
  google_services --> media_player
  google_services --> media_progress
  google_services --> yemot
  google_services --> media_ffmpeg
  google_services --> util
  google_services --> diagnostics
  generate_podcast --> ai_gemini
  generate_podcast --> util
  generate_podcast --> status
  generate_podcast --> media_progress
  generate_podcast --> diagnostics
  call_player --> media_player
  call_player --> util
  generate_podcast --> media_ffmpeg
  generate_podcast --> google_drive
  generate_music --> yemot
  generate_music --> status
  generate_music --> generate_podcast
  generate_music --> media_progress
  generate_music --> config
  generate_music --> media_ffmpeg
  generate_music --> diagnostics
  google_personal --> status
  google_personal --> google_drive_tools
  google_personal --> google_gmail_tools
  google_personal --> google_core
  google_personal --> util
  google_personal --> diagnostics
  google_personal --> config
  google_personal --> google_drive
  google_personal --> google_sheets
  diagnostics --> util
  startup_checks --> config
  media_found --> media_youtube
  media_found --> util
  media_found --> ai_groq
  media_found --> media_prepare
  media_found --> diagnostics
  media_found --> media_player
  ai_ask --> config
  ai_ask --> google_core
  ai_ask --> google_personal
  ai_ask --> google_services
  ai_ask --> diagnostics
  ai_ask --> generate_podcast
  ai_ask --> generate_music
  ai_ask --> google_drive
  ai_ask --> ai_groq
  ai_ask --> media_found
  ai_ask --> ai_gemini
  ai_ask --> status
  ai_tts --> config
  ai_tts --> diagnostics
  ai_tts --> ai_gemini
  ai_tts --> util
  yemot --> util
  call_session --> config
  call_input --> ai_tts
  call_input --> config
  call_input --> yemot
  call_input --> call_session
  call_input --> call_turn
  call_input --> call_pin
  call_input --> call_player
  call_prefs --> call_history
  call_prefs --> call_extensions
  call_prefs --> yemot
  call_prefs --> ai_tts
  media_player --> ai_tts
  media_player --> yemot
  media_player --> call_session
  call_player --> call_session
  call_player --> config
  call_player --> call_input
  call_player --> yemot
  call_player --> call_history
  status --> util
  call_status --> call_session
  call_turn --> call_session
  call_turn --> config
  call_turn --> call_status
  call_turn --> songs
  call_turn --> diagnostics
  call_turn --> media_found
  call_turn --> util
  call_turn --> google_drive
  call_turn --> ai_ask
  call_turn --> ai_tts
  call_turn --> call_prefs
  call_turn --> yemot
  call_turn --> call_player
  call_history --> ai_gemini
  call_history --> yemot
  call_history --> config
  call_history --> call_session
  songs --> yemot
  songs --> diagnostics
  songs --> media_ffmpeg
```

## בדיקות

```
npm run check   # תחביר
npm run lint    # שמות לא מוגדרים, שימוש לפני הגדרה
npm test        # בדיקות יחידה (test/) והרצת שרת ושיחה מדומה
```
