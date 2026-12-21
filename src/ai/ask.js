// askModel: one question to the model, including the tool-call loop.
const web = require('../browser/webbrowse');
const { HAS_DRIVE, HAS_FOUND, HAS_PERSONAL, HAS_SEARCH, HAS_YT } = require('../core/config');
const { ADMIN_HINT, isAdmin, problemLog } = require('../core/diagnostics');
const { textGen } = require('./gemini');
const { announce } = require('../core/status');
const { DRIVE_PROG_HINT, DRIVE_SAVE_DECL, DRIVE_STATUS_DECL, driveStatus, startDrive } = require('../google/drive');
const {
  GEN_DRIVE_DECL,
  HAS_PODCAST,
  PODCAST_DECL,
  PODCAST_HINT,
  saveGeneratedToDrive,
  startPodcast
} = require('../generate/podcast');
const { MUSIC_ON, SONG_DECL, SONG_HINT, startSong } = require('../generate/music');
const { PERSONAL_HINT } = require('../google/core');
const { GC, GX } = require('../google/services');
const {
  PERSONAL_DECLS,
  PERSONAL_HINT2,
  PERSONAL_NAMES,
  personalCall,
  searchSay,
  speakQuery
} = require('../google/personal');
const { SEARCH_DECL, webSearch } = require('./groq');
const {
  FOUND_PLAY_DECL,
  FOUND_SEARCH_DECL,
  HAS_MEDIA,
  MEDIA_DECL,
  searchMedia,
  startFound,
  startMedia
} = require('../media/found');

// asks the model; when it calls a tool (web_search or play_media) the tool is run and the result is sent back, up to 3 rounds
async function askModel(sys, contents, deadline, s) {
  const personal = !!(s && s.auth && HAS_PERSONAL);
  const base = {
    systemInstruction: {
      parts: [
        {
          text:
            (personal ? sys + PERSONAL_HINT + PERSONAL_HINT2 + GX.hint() + GC.hint() : sys) +
            (isAdmin(s) ? ADMIN_HINT : '') +
            (HAS_PODCAST ? PODCAST_HINT : '') +
            (MUSIC_ON ? SONG_HINT : '') +
            (HAS_DRIVE ? DRIVE_PROG_HINT : '')
        }
      ]
    }
  };
  const decls = [];
  if (HAS_SEARCH && !web.enabled()) decls.push(SEARCH_DECL); // the browser has its own web_search; two with one name = Gemini 400
  if (HAS_FOUND) decls.push(FOUND_SEARCH_DECL, FOUND_PLAY_DECL);
  if (HAS_DRIVE) decls.push(DRIVE_SAVE_DECL, DRIVE_STATUS_DECL);
  if (HAS_MEDIA) decls.push(MEDIA_DECL);
  if (HAS_PODCAST) decls.push(PODCAST_DECL);
  if (MUSIC_ON) decls.push(SONG_DECL);
  const WEB_ON = web.enabled();
  if (WEB_ON) decls.push(...web.DECLS);
  if (HAS_DRIVE && (HAS_PODCAST || MUSIC_ON)) decls.push(GEN_DRIVE_DECL);
  if (personal) decls.push(...PERSONAL_DECLS);
  if (!decls.length) return textGen({ ...base, contents }, deadline);
  const tools = [{ functionDeclarations: decls.filter((d, i) => decls.findIndex(x => x.name === d.name) === i) }]; // never send one name twice
  for (let i = 0; i < (WEB_ON ? 7 : personal ? 5 : 3); i++) {
    const a = await textGen({ ...base, contents, tools }, deadline);
    const cand = (a.candidates || [])[0] || {};
    const fcalls = ((cand.content || {}).parts || []).filter(p => p.functionCall);
    if (!fcalls.length) return a;
    const resp = [];
    for (const c of fcalls) {
      const args = c.functionCall.args || {};
      let out;
      if (c.functionCall.name === 'play_media') {
        console.log('media:', String(args.file));
        out = startMedia(s, args.file);
      } else if (c.functionCall.name === 'search_media') {
        console.log('media search:', String(args.query || '').slice(0, 80));
        announce(s, searchSay(HAS_YT ? 'ביוטיוב' : 'שירים', args.query));
        out = await searchMedia(s, args.query, deadline, args.sort);
        if (s) s.pick = !!(out && out.results);
      } else if (c.functionCall.name === 'save_to_drive') {
        console.log('save to drive:', String(args.number || 'last played'));
        out = startDrive(s, args.number);
      } else if (c.functionCall.name === 'create_podcast') {
        console.log('podcast:', String(args.topic || '').slice(0, 80));
        out = startPodcast(s, args);
      } else if (c.functionCall.name === 'generate_song') {
        console.log('generate song:', String(args.topic || '').slice(0, 80));
        out = startSong(s, args);
      } else if (c.functionCall.name === 'save_generated_to_drive') {
        out = saveGeneratedToDrive(s);
      } else if (c.functionCall.name === 'drive_status') {
        out = driveStatus();
      } else if (personal && PERSONAL_NAMES.has(c.functionCall.name)) {
        out = await personalCall(c.functionCall.name, args, s, deadline);
      } else if (WEB_ON && web.NAMES.has(c.functionCall.name)) {
        console.log('web:', c.functionCall.name);
        out = await web.call(c.functionCall.name, args, s, deadline);
      } else if (c.functionCall.name === 'play_found') {
        console.log('play found:', String(args.number));
        out = startFound(s, args.number);
        if (s) s.pick = false;
      } else {
        console.log('search:', String(args.query || '').slice(0, 80));
        announce(s, searchSay(args.site ? 'באינטרנט באתר ' + speakQuery(args.site) + ' ' : 'באינטרנט', args.query));
        out = await webSearch(args.query, args.site, deadline);
      }
      // a failed tool: the cause goes to the log, and to the model (to say it) only when the caller is the owner
      if (out && out.detail) {
        const d = problemLog('כלי ' + c.functionCall.name, { message: out.detail }, s);
        if (isAdmin(s)) out.reason = d.admRaw;
        delete out.detail;
      }
      resp.push({ functionResponse: { name: c.functionCall.name, response: out } });
    }
    // the model turn is sent back unchanged, so its thought signatures stay attached
    contents = [...contents, cand.content, { role: 'user', parts: resp }];
  }
  return textGen({ ...base, contents }, deadline);
}

module.exports = { askModel };
