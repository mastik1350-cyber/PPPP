// Web search through Groq, and the text helper used for song and file search.
const { isBudget } = require('../core/util');
const { GROQ_BASE, GROQ_KEYS, GROQ_MODEL } = require('../core/config');
const { noteKey } = require('../core/diagnostics');
const { http } = require('../yemot/client');

const SEARCH_HINT =
  ' יש לך כלי חיפוש באינטרנט בשם web_search. הפעל אותו אך ורק אם המשתמש ביקש ממך במפורש לחפש באינטרנט או באתר מסוים, למשל חפש באינטרנט או חפש לי באתר. אם הוא ביקש אתר מסוים, העבר את שמו בשדה site. אם הוא לא ביקש חיפוש במפורש, ענה מהידע שלך בלי להשתמש בכלי, גם אם השאלה עוסקת בחדשות או בעניינים עדכניים ואתה לא בטוח בתשובה, ואז אמור בקצרה שאתה יכול לחפש אם יבקשו. אחרי החיפוש ענה בקצרה בלי להקריא כתובות אתרים.';

// Groq: the gpt-oss models search the web on the server side and answer with what they found
let grot = 0;
async function groqSearch(query, site, deadline) {
  let last = 'groq search failed';
  for (let i = 0; i < GROQ_KEYS.length; i++) {
    const gi = grot++ % GROQ_KEYS.length;
    const key = GROQ_KEYS[gi];
    try {
      const r = await http(
        GROQ_BASE,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
          body: JSON.stringify({
            model: GROQ_MODEL,
            messages: [
              {
                role: 'system',
                content:
                  'Search the web and answer in at most 80 words, in plain text, with the facts only. No links and no citations.'
              },
              {
                role: 'user',
                content: site
                  ? 'Look only at the website "' +
                    site +
                    '" (open it directly if you can). Request: ' +
                    (query || 'the current main headlines')
                  : query
              }
            ],
            tools: [{ type: 'browser_search' }],
            tool_choice: 'required',
            reasoning_effort: 'low',
            max_completion_tokens: 700,
            stream: false
          })
        },
        15000,
        deadline
      );
      if (r.ok) {
        const j = await r.json();
        const m = ((j.choices || [])[0] || {}).message || {};
        // drop citation markers such as 【2†L6-L10】
        const text = String(m.content || '')
          .replace(/【[^】]*】/g, '')
          .replace(/\s+/g, ' ')
          .trim();
        if (text) return { answer: text.slice(-1200), results: [] };
        last = 'groq empty answer';
        continue;
      }
      last = 'groq ' + r.status + ' ' + (await r.text()).slice(0, 150);
      if (r.status === 401 || r.status === 403 || r.status === 429) noteKey('מפתח Groq ' + (gi + 1), key, last);
      if (r.status === 400) break;
    } catch (e) {
      if (isBudget(e)) throw e;
      last = 'groq ' + (e.name === 'TimeoutError' ? 'timeout' : e.message);
    }
  }
  console.error(last);
  return { error: 'search unavailable', detail: last };
}

async function webSearch(query, site, deadline) {
  query = String(query || '')
    .trim()
    .slice(0, 300);
  site = String(site || '')
    .trim()
    .slice(0, 100);
  if (!query && !site) return { error: 'empty query' };
  if (!GROQ_KEYS.length) return { error: 'search unavailable', detail: 'GROQ_API_KEYS is empty' };
  return groqSearch(query, site, deadline);
}

const SEARCH_DECL = {
  name: 'web_search',
  description:
    'Search the web. Call ONLY when the user explicitly asked to search the web or a specific website. Returns a short answer.',
  parameters: {
    type: 'OBJECT',
    properties: {
      query: { type: 'STRING', description: 'A short search query' },
      site: {
        type: 'STRING',
        description: 'Optional: the website the user asked to look at, as spoken, such as N12 or ynet'
      }
    },
    required: ['query']
  }
};
async function groqText(system, user, deadline, ms) {
  let last = 'groq failed';
  for (let i = 0; i < GROQ_KEYS.length; i++) {
    const gi = grot++ % GROQ_KEYS.length;
    const key = GROQ_KEYS[gi];
    try {
      const r = await http(
        GROQ_BASE,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
          body: JSON.stringify({
            model: GROQ_MODEL,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user }
            ],
            tools: [{ type: 'browser_search' }],
            tool_choice: 'required',
            reasoning_effort: 'low',
            max_completion_tokens: 1500,
            stream: false
          })
        },
        ms || 30000,
        deadline
      );
      if (r.ok) {
        const j = await r.json();
        const m = ((j.choices || [])[0] || {}).message || {};
        const text = String(m.content || '')
          .replace(/【[^】]*】/g, '')
          .trim();
        if (text) return text;
        last = 'groq empty answer';
        continue;
      }
      last = 'groq ' + r.status + ' ' + (await r.text()).slice(0, 150);
      if (r.status === 401 || r.status === 403 || r.status === 429) noteKey('מפתח Groq ' + (gi + 1), key, last);
      if (r.status === 400) break;
    } catch (e) {
      if (isBudget(e)) throw e;
      last = 'groq ' + (e.name === 'TimeoutError' ? 'timeout' : e.message);
    }
  }
  throw new Error(last);
}
const parseList = t => {
  const m = /\[[\s\S]*\]/.exec(String(t || ''));
  if (!m) return [];
  try {
    const a = JSON.parse(m[0]);
    return Array.isArray(a) ? a : [];
  } catch (e) {
    return [];
  }
};
const MEDIA_JSON_SYS =
  'Search the web. Reply with ONLY a JSON array and no other text. Each item is an object {"title": string, "url": string}. ';

module.exports = { MEDIA_JSON_SYS, SEARCH_DECL, SEARCH_HINT, groqSearch, groqText, parseList, webSearch };
