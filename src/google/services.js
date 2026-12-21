// Wires the Calendar / Contacts / Tasks / Docs (extra.js) and Chat (chat.js) tool sets.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { tArg } = require('../core/util');
const { DRIVE_API, FFMPEG, MEDIA_PREP_MS } = require('../core/config');
const { withHint } = require('../core/diagnostics');
const { upload } = require('../yemot/client');
const { announce } = require('../core/status');
const { shortName } = require('../media/progress');
const { PHONE_AF, ffmpegRun } = require('../media/ffmpeg');
const { mediaDone } = require('../media/prepare');
const {
  ATT_PLAY_MAX,
  EMAIL_RE,
  GMAIL_API,
  MAIL_CONTACTS,
  PLAY_MAX_SEC,
  askConfirm,
  cleanLine,
  decodeMime,
  ftype,
  gBuffer,
  gJson,
  gJsonReq,
  hdr,
  mimeOf,
  needScope,
  splitAddrs
} = require('./core');
const { PLAYER_ON } = require('../media/player');

// a name that was said: first the list MAIL_CONTACTS, then the people the user wrote to or got mail from
async function resolveContact(name, deadline) {
  const key = String(name).trim().toLowerCase();
  if (MAIL_CONTACTS[key]) return { address: MAIL_CONTACTS[key] };
  // the Google Contacts of the user (when the token has the contacts scope): one address = used, several = the caller chooses
  const gc = [...new Map((await GX.contactEmails(name, deadline)).map(x => [x.address.toLowerCase(), x])).values()];
  if (gc.length === 1) return { address: gc[0].address };
  if (gc.length > 1)
    return {
      choices: gc
        .slice(0, 4)
        .map((x, i) => ({ number: i + 1, untrusted_name: String(x.name).slice(0, 40), address: x.address })),
      note: 'several people match: read the choices and ask which one, then call mail_draft again with the chosen address'
    };
  const nm = String(name)
    .replace(/["()\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  if (!nm) return { error: 'no address found: ask the user to spell the email address' };
  const ids = (
    (
      await gJson(
        'gmail search',
        GMAIL_API + 'messages?maxResults=10&q=' + encodeURIComponent('from:(' + nm + ') OR to:(' + nm + ')'),
        deadline
      )
    ).messages || []
  ).map(m => m.id);
  const msgs = await Promise.all(
    ids.map(id =>
      gJson(
        'gmail search',
        GMAIL_API + 'messages/' + id + '?format=metadata&metadataHeaders=From&metadataHeaders=To',
        deadline
      )
    )
  );
  const lc = nm.toLowerCase(),
    found = new Map();
  for (const m of msgs)
    for (const h of ['From', 'To'])
      for (const p of splitAddrs(decodeMime(hdr(m, h)))) {
        if (!EMAIL_RE.test(p.address)) continue;
        if (!(p.name.toLowerCase().includes(lc) || p.address.toLowerCase().includes(lc))) continue;
        const k = p.address.toLowerCase();
        const e = found.get(k) || { name: p.name, address: p.address, c: 0 };
        e.c++;
        found.set(k, e);
      }
  const list = [...found.values()].sort((a, b) => b.c - a.c);
  if (!list.length) return { error: 'no address found: ask the user to spell the email address' };
  if (list.length === 1) return { address: list[0].address };
  return {
    choices: list
      .slice(0, 4)
      .map((x, i) => ({ number: i + 1, untrusted_name: x.name.slice(0, 40), address: x.address })),
    note: 'several people match: read the choices and ask which one, then call mail_draft again with the chosen address'
  };
}
// ---- extra Google services (chat, calendar, contacts, tasks, docs, sheets): see extra.js ----
const GX = require('./extra')({
  gJson,
  gJsonReq,
  askConfirm,
  needScope,
  cleanLine,
  EMAIL_RE,
  resolveContact,
  ftype,
  driveApi: DRIVE_API
});
// ---- Google Chat: personal chats, groups, threads, search, reactions, playing files, sending: see chat.js ----
// a file of a chat (audio or video) is downloaded, converted to a phone wav and played like an attachment of a mail
async function prepareChatFile(f, d, dl0, s) {
  const mime = mimeOf(f.mime, f.name);
  const name = 'gc' + crypto.createHash('sha1').update(String(f.key)).digest('hex').slice(0, 12);
  const key = d + '/' + name;
  if (mediaDone[key]) return { name };
  const dl = dl0 || Date.now() + MEDIA_PREP_MS + 40000;
  if (!FFMPEG && !/^audio\/(mpeg|mp3|wav|x-wav)$/.test(mime))
    throw new Error('ffmpeg missing: only mp3 and wav can be played');
  const tmp = path.join(os.tmpdir(), name + '-' + crypto.randomBytes(3).toString('hex'));
  try {
    announce(s, 'מוריד את הקובץ מהצאט');
    const raw = await f.get(dl);
    if (raw.length > ATT_PLAY_MAX) throw new Error('media file too large');
    fs.writeFileSync(tmp + '.in', raw);
    let buf;
    if (FFMPEG) {
      announce(s, 'מחלץ אודיו');
      await ffmpegRun(
        [
          '-i',
          tmp + '.in',
          '-vn',
          ...tArg(PLAY_MAX_SEC),
          '-af',
          PHONE_AF,
          '-ar',
          '8000',
          '-ac',
          '1',
          '-c:a',
          'pcm_s16le',
          '-f',
          'wav',
          tmp + '.wav'
        ],
        { timeout: Math.max(5000, dl - Date.now()), limit: PLAY_MAX_SEC, s }
      );
      buf = fs.readFileSync(tmp + '.wav');
    } else buf = raw;
    if (FFMPEG && PLAYER_ON) return { wav: buf, title: shortName(f.name) };
    announce(s, 'מכין את הקובץ להשמעה');
    await upload(name, buf, dl, d, Math.max(60000, dl - Date.now()));
    mediaDone[key] = true;
    return { name };
  } finally {
    for (const x of ['.in', '.wav']) fs.rm(tmp + x, { force: true }, () => {});
  }
}
function playChatFile(s, f) {
  s.mediaNote = { kind: 'קובץ מהצאט', title: f.name || '' };
  s.mediaJob = true;
  s.lastItem = null;
  s.mediaP = prepareChatFile(f, s.d, 0, s).catch(e => {
    console.error('media failed:', withHint(String(e.message).slice(0, 150)));
    return { error: e.message };
  });
  return { status: 'the file will be played right after your reply' };
}
const GC = require('./chat')({
  gJson,
  gJsonReq,
  gBuffer,
  askConfirm,
  needScope,
  ftype,
  driveApi: DRIVE_API,
  playFile: playChatFile,
  announce
});

module.exports = { GC, GX, resolveContact };
