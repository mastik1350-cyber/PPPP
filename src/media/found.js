// Songs and files found on the web or listed by the owner: search, prepare, play.
const { isBudget, sp } = require('../core/util');
const { GROQ_KEYS, HAS_YT, JAMENDO_BASE, JAMENDO_ID, MEDIA_PREP_MS } = require('../core/config');
const { isAdmin, problemLog } = require('../core/diagnostics');
const { http, upload } = require('../yemot/client');
const { prepareMedia } = require('./prepare');
const { prepareYoutube, ytSearch } = require('./youtube');
const { PLAYER_ON, startPlayer } = require('./player');
const { MEDIA_JSON_SYS, groqText, parseList } = require('../ai/groq');

const FOUND_HINT =
  ' יש לך גם כלי search_media לחיפוש שירים וקבצי שמע ווידאו שאפשר להאזין להם, גם ביוטיוב, וכלי play_found להשמעת אחת התוצאות. אם המשתמש ביקש לחפש או לראות שירים או קבצים להשמעה, הפעל search_media עם שאילתה קצרה. אם המשתמש ביקש לשמוע שיר מסוים בשמו, הפעל search_media עם שם השיר כפי שנאמר, ואם התוצאה הראשונה מתאימה בבירור הפעל מיד play_found עם המספר 1 בלי לשאול. אחרי שקיבלת את התוצאות הקרא אותן בקצרה, כל אחת עם מספר במילים ואחריו השם, ושאל איזו לנגן. כשהמשתמש מבקש לנגן אחת מהן, לפי מספר או לפי שם, הפעל play_found עם המספר, ואז אמור משפט קצר אחד שאתה מנגן עכשיו. אל תקריא כתובות.';
// audio or video files from the internet that the caller can ask to play ("נגן את הקובץ"); the owner lists them in MEDIA_FILES: [{"n":"name","u":"https://.../file.mp3"}]
let MEDIA = [];
try {
  MEDIA = JSON.parse(process.env.MEDIA_FILES || '[]');
} catch (e) {
  MEDIA = [];
}
MEDIA = (Array.isArray(MEDIA) ? MEDIA : [])
  .map(m => ({
    n: String((m && m.n) || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80),
    u: String((m && m.u) || '').trim()
  }))
  .filter(m => /^https?:\/\//i.test(m.u))
  .slice(0, 30);
MEDIA.forEach((m, i) => {
  if (!m.n) m.n = 'קובץ ' + (i + 1);
});
const HAS_MEDIA = MEDIA.length > 0;
const MEDIA_HINT =
  ' יש לך קבצי שמע שאפשר להשמיע למתקשר. הפעל את הכלי play_media אך ורק אם המשתמש ביקש במפורש לנגן או להשמיע קובץ, והעבר את מספר הקובץ מהרשימה. אם יש רק קובץ אחד והמשתמש ביקש לנגן את הקובץ, הפעל אותו. הקבצים: ' +
  MEDIA.map((m, i) => i + 1 + ' ' + m.n).join(', ') +
  '. אחרי שהפעלת את הכלי ענה במשפט קצר אחד בלבד שאתה מנגן עכשיו את הקובץ, בלי להקריא כתובות.';
// history is kept as text only, so a recorded question needs a transcript: the model adds it as a tag that the server strips
const TRANSCRIBE_HINT =
  ' אם השאלה הגיעה כהקלטה קולית, התחל את התשובה בתג [[Q:תמלול מדויק של השאלה במילים]] ואחריו התשובה עצמה. לשאלה שהוקלדה אל תוסיף את התג. לעולם אל תזכיר את התג בטקסט אחר.';

const MEDIA_DECL = {
  name: 'play_media',
  description:
    'Play an audio or video file from the list to the caller. Call ONLY when the user explicitly asked to play a file.',
  parameters: {
    type: 'OBJECT',
    properties: { file: { type: 'INTEGER', description: 'The number of the file in the list' } },
    required: ['file']
  }
};
// ---------- songs and files found on the web: "search for new songs", then "play number 2" ----------
const FOUND_SEARCH_DECL = {
  name: 'search_media',
  description:
    'Search the web for songs, audio or video files the user can listen to. Call ONLY when the user asked to find songs or files to listen to. Returns a numbered list of titles.',
  parameters: {
    type: 'OBJECT',
    properties: {
      query: {
        type: 'STRING',
        description: 'A short search query in English, empty for just the newest or most popular'
      },
      sort: {
        type: 'STRING',
        description: 'new for the newest songs, popular for the most listened to this week, or relevance (default)'
      }
    }
  }
};
const FOUND_PLAY_DECL = {
  name: 'play_found',
  description:
    'Play one of the results of the last search_media to the caller. Call ONLY when the user asked to play one of them.',
  parameters: {
    type: 'OBJECT',
    properties: { number: { type: 'INTEGER', description: 'The number of the result in the list' } },
    required: ['number']
  }
};
// the list the caller hears: titles only (a direct file link is kept when the search found one)
async function jamendoSearch(s, query, sort, deadline) {
  const u = new URL(JAMENDO_BASE + '/tracks/');
  u.searchParams.set('client_id', JAMENDO_ID);
  u.searchParams.set('format', 'json');
  u.searchParams.set('limit', '6');
  u.searchParams.set('audioformat', 'mp32');
  if (query) u.searchParams.set('search', query);
  const so = String(sort || '').toLowerCase();
  if (so === 'new') u.searchParams.set('order', 'releasedate_desc');
  else if (so === 'popular') u.searchParams.set('order', 'popularity_week');
  const r = await http(u.toString(), {}, 15000, deadline);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.headers || j.headers.status !== 'success')
    throw new Error('jamendo ' + r.status + ' ' + JSON.stringify(j.headers || {}).slice(0, 120));
  return (j.results || [])
    .filter(x => x && x.audio)
    .map(x => ({
      title: (String(x.name || '') + (x.artist_name ? ' - ' + x.artist_name : ''))
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 100),
      url: String(x.audio),
      src: 'jamendo'
    }))
    .filter(x => x.title);
}

async function searchMedia(s, query, deadline, sort) {
  query = String(query || '')
    .trim()
    .slice(0, 200);
  if (HAS_YT && query) {
    // songs are searched on YouTube only: no fallback to Jamendo or to a web search
    try {
      s.found = await ytSearch(query, deadline);
      if (s.found.length) return { results: s.found.map((x, i) => ({ number: i + 1, title: x.title })) };
      console.error('youtube search: no results for', query.slice(0, 60));
      return { error: 'nothing found' };
    } catch (e) {
      if (isBudget(e)) throw e;
      console.error('youtube search failed:', String(e.stderr || e.message).slice(0, 200));
      return { error: 'search unavailable', detail: 'youtube ' + String(e.stderr || e.message).slice(0, 200) };
    }
  }
  if (JAMENDO_ID) {
    try {
      s.found = await jamendoSearch(s, query, sort, deadline);
      if (s.found.length) return { results: s.found.map((x, i) => ({ number: i + 1, title: x.title })) };
      if (!GROQ_KEYS.length) return { error: 'nothing found' };
    } catch (e) {
      if (isBudget(e)) throw e;
      console.error('jamendo search failed:', String(e.message).slice(0, 150));
      if (!GROQ_KEYS.length)
        return { error: 'search unavailable', detail: 'jamendo ' + String(e.message).slice(0, 150) };
    }
  }
  if (!query) return { error: 'ask the user what to search for' };
  if (!GROQ_KEYS.length) return { error: 'search unavailable', detail: 'GROQ_API_KEYS is empty' };
  try {
    const t = await groqText(
      MEDIA_JSON_SYS +
        'Return up to 6 results for the request. title = the song or file name (with the artist when known), in its original language. url = a direct link to an audio or video file (mp3, m4a, mp4, wav) when you found one, otherwise an empty string.',
      query,
      deadline,
      35000
    );
    const items = parseList(t)
      .map(x => ({
        title: String((x && x.title) || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 100),
        url: /^https?:\/\//i.test(String((x && x.url) || '')) ? String(x.url).trim() : ''
      }))
      .filter(x => x.title);
    const seen = new Set();
    s.found = items.filter(x => !seen.has(x.title) && seen.add(x.title)).slice(0, 6);
    if (!s.found.length) return { error: 'nothing found' };
    return { results: s.found.map((x, i) => ({ number: i + 1, title: x.title })) };
  } catch (e) {
    if (isBudget(e)) throw e;
    console.error('media search failed:', String(e.message).slice(0, 150));
    return { error: 'search unavailable', detail: String(e.message).slice(0, 150) };
  }
}
// direct file links for one title (second search, done only when the caller asked to play it)
async function findMediaUrls(title, deadline) {
  const t = await groqText(
    MEDIA_JSON_SYS +
      'Find direct links to an audio or video file (mp3, m4a, mp4, wav) of the requested item. Return up to 4 items, title = the file name, url = the direct link to the file itself and not to a web page.',
    title,
    deadline,
    35000
  );
  return parseList(t)
    .map(x => String((x && x.url) || '').trim())
    .filter(u => /^https?:\/\//i.test(u))
    .slice(0, 4);
}
async function prepareFound(item, d, s) {
  const dl = Date.now() + MEDIA_PREP_MS + 40000;
  const tried = new Set();
  if (item.src === 'youtube') {
    return await prepareYoutube(item, d, dl, s); // YouTube only: no web fallback
  }
  const attempt = async url => {
    tried.add(url);
    return prepareMedia({ n: item.title, u: url }, d, dl, s);
  };
  if (item.url) {
    try {
      return await attempt(item.url);
    } catch (e) {
      if (isBudget(e) || e.blocked) throw e;
      console.error('found file failed:', String(e.message).slice(0, 120));
    }
  }
  if (item.src === 'jamendo' || !GROQ_KEYS.length) throw new Error('no playable file found');
  for (const u of await findMediaUrls(item.title, dl)) {
    if (tried.has(u)) continue;
    try {
      return await attempt(u);
    } catch (e) {
      if (isBudget(e) || e.blocked) throw e;
      console.error('found file failed:', String(e.message).slice(0, 120));
    }
  }
  throw new Error('no playable file found');
}
function startFound(s, n) {
  const item = ((s && s.found) || [])[Number(n) - 1];
  if (!item) return { error: 'no such result' };
  s.mediaNote = {
    kind: item.src === 'youtube' ? 'סרטון מיוטיוב' : 'קובץ מהרשת',
    title: String(item.title || '').slice(0, 120)
  };
  s.mediaJob = true;
  s.lastItem = item;
  s.mediaP = prepareFound(item, s.d, s).catch(e => {
    console.error('media failed:', String(e.message).slice(0, 150));
    return { error: e.message };
  });
  return { status: 'the file will be played right after your reply', title: item.title };
}

// the model asked to play a file: preparation starts at once and runs while the model writes its short reply
function startMedia(s, idx) {
  const m = MEDIA[Number(idx) - 1];
  if (!m || !s) return { error: 'no such file' };
  s.mediaNote = { kind: 'קובץ', title: String(m.n || '') };
  s.mediaP = prepareMedia(m, s.d, 0, s).catch(e => {
    console.error('media failed:', String(e.message).slice(0, 150));
    return { error: e.message };
  });
  return { status: 'the file will be played right after your reply', file: m.n };
}
// message chain for the prepared file, or a spoken apology
async function takeMedia(s) {
  if (!s.mediaP) return '';
  const r = await s.mediaP;
  s.mediaP = null;
  if (r && r.late) return 't-' + sp('ההפקה ארוכה, אשמיע את הפודקאסט כשיהיה מוכן');
  if (r && r.wav) {
    if (PLAYER_ON) {
      startPlayer(s, r);
      return 'PLAYER';
    }
    const pn = 'pg' + s.e + String(Date.now() % 100000);
    await upload(pn, r.wav, Date.now() + 1800000, s.d, 1800000);
    return 'f-' + s.d + '/' + pn;
  }
  if (r && r.name) return 'f-' + s.d + '/' + r.name;
  const blocked = !!(r && /^blocked/.test(String(r.error || '')));
  const d = blocked ? null : problemLog('הכנת קובץ להשמעה', { message: String((r && r.error) || '') }, s);
  return (
    't-' +
    sp(blocked ? 'השיר הזה לא מתאים להשמעה בקו' : 'לא הצלחתי להכין את הקובץ' + (isAdmin(s) ? ' ' + d.admRaw : ''))
  );
}

module.exports = {
  FOUND_HINT,
  FOUND_PLAY_DECL,
  FOUND_SEARCH_DECL,
  HAS_MEDIA,
  MEDIA,
  MEDIA_DECL,
  MEDIA_HINT,
  TRANSCRIBE_HINT,
  jamendoSearch,
  searchMedia,
  startFound,
  startMedia,
  takeMedia
};
