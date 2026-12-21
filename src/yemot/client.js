// Yemot HaMashiach client: session login, request wrapper, upload / download / delete of files.
const { isBudget, sleep } = require('../core/util');
const { EXT, RAW_TOKEN, YM } = require('../core/config');
const { problemLog } = require('../core/diagnostics');

// ---------- Yemot session token (one login instead of a login on every request) ----------
// A "user:password" token makes Yemot log in on EVERY request, which gets the account locked.
// Here we log in once, reuse the session token, and pause all Yemot calls for a while if the account is locked.
let ymSession = '';
let ymLockedUntil = 0;
let ymLoginBusy = false;
let ymLastRelogin = 0;
const YM_LOCK_PAUSE_MS = 10 * 60 * 1000;
let ymLockStrikes = 0;
// every new lock doubles the pause (10, 20, 40 min ... max 2 h), so the bot does not keep knocking on a locked account
function ymSetLocked(where) {
  const pause = Math.min(YM_LOCK_PAUSE_MS * Math.pow(2, ymLockStrikes), 2 * 60 * 60 * 1000);
  ymLockStrikes++;
  ymLockedUntil = Date.now() + pause;
  ymSession = '';
  console.error('yemot: account locked (' + where + '), pausing yemot calls for ' + Math.round(pause / 60000) + ' min');
  setTimeout(ymLogin, pause + 2000).unref(); // one single retry when the pause ends
}
const TOKEN = {
  toString() {
    return ymSession || 'pending-login';
  },
  valueOf() {
    return ymSession || 'pending-login';
  },
  get length() {
    return RAW_TOKEN.length;
  }
};
async function ymLogin() {
  if (!RAW_TOKEN || ymLoginBusy || Date.now() < ymLockedUntil) return;
  const i = RAW_TOKEN.indexOf(':');
  if (i < 0) {
    ymSession = RAW_TOKEN;
    return;
  } // already a session token
  ymLoginBusy = true;
  try {
    const u = RAW_TOKEN.slice(0, i),
      pw = RAW_TOKEN.slice(i + 1);
    const r = await fetch(YM + 'Login?username=' + encodeURIComponent(u) + '&password=' + encodeURIComponent(pw), {
      signal: AbortSignal.timeout(10000)
    });
    const t = await r.text();
    if (/account locked/i.test(t)) {
      ymSetLocked('login');
      problemLog('התחברות לימות', new Error('yemot login: account locked'));
      return;
    }
    let j = {};
    try {
      j = JSON.parse(t);
    } catch (e) {}
    if (j.token) {
      ymSession = String(j.token);
      ymLockStrikes = 0;
      console.log('yemot login ok');
    } else {
      console.error('yemot login failed:', t.slice(0, 200));
      problemLog('התחברות לימות', new Error('yemot upload failed token login ' + t.slice(0, 100)));
    }
  } catch (e) {
    console.error('yemot login error:', e.message);
    problemLog('התחברות לימות', e);
  } finally {
    ymLoginBusy = false;
  }
}
setTimeout(ymLogin, 500).unref();
setInterval(
  () => {
    ymLogin();
  },
  20 * 60 * 1000
).unref(); // the old session stays in use until a new one arrives

const EXTP = '/' + EXT;
const yp = (name, d) => 'ivr2:' + (d === undefined ? EXTP : d) + '/' + name + (/\.[a-z0-9]+$/.test(name) ? '' : '.wav');

// fetch with a timeout that never exceeds the remaining time of the current turn
async function http(url, opt, ms, deadline) {
  const left = deadline ? deadline - Date.now() : ms;
  if (left < 800) {
    const e = new Error('turn budget exhausted');
    e.budget = true;
    throw e;
  }
  const isYm = typeof url === 'string' && url.startsWith(YM);
  if (isYm && Date.now() < ymLockedUntil) throw new Error('yemot paused: account locked');
  if (isYm && !ymSession && RAW_TOKEN.indexOf(':') >= 0) {
    ymLogin();
    throw new Error('yemot paused: not logged in yet');
  } // never send the placeholder token to Yemot
  const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(Math.min(ms, left)) });
  if (isYm) {
    const ct = r.headers.get('content-type') || '';
    if (/json|text/i.test(ct)) {
      try {
        const t = await r.clone().text();
        if (/account locked/i.test(t)) {
          if (Date.now() >= ymLockedUntil) ymSetLocked('request');
        } else if (/"responseStatus":"EXCEPTION"/.test(t) && /token/i.test(t) && Date.now() - ymLastRelogin > 60000) {
          ymLastRelogin = Date.now();
          ymSession = '';
          ymLogin();
        }
      } catch (e) {}
    }
  }
  return r;
}

async function download(name, deadline, d) {
  let last = '';
  for (let i = 0; i < 4; i++) {
    try {
      const r = await http(
        YM + 'DownloadFile?token=' + encodeURIComponent(TOKEN) + '&path=' + encodeURIComponent(yp(name, d)),
        {},
        8000,
        deadline
      );
      const b = Buffer.from(await r.arrayBuffer());
      if (r.ok && b.length > 100 && b.subarray(0, 4).toString() === 'RIFF') return b;
      last = r.status + ' ' + b.subarray(0, 80).toString('utf8').replace(/\s+/g, ' ');
    } catch (e) {
      if (isBudget(e)) throw e;
      last = e.message;
    }
    await sleep(500);
  }
  throw new Error('download failed ' + last);
}

async function upload(name, buf, deadline, d, ms) {
  const path = yp(name, d);
  // documented form first (token and path in the URL, file in the body), then the all-in-body form
  const attempts = [
    { q: true, field: 'file' },
    { q: true, field: 'upload' },
    { q: false, field: 'upload' },
    { q: false, field: 'file' }
  ];
  let last = '';
  for (const a of attempts) {
    try {
      const f = new FormData();
      let url = YM + 'UploadFile';
      if (a.q) {
        url += '?token=' + encodeURIComponent(TOKEN) + '&path=' + encodeURIComponent(path) + '&convertAudio=1';
      } else {
        f.append('token', TOKEN);
        f.append('path', path);
        f.append('convertAudio', '1');
      }
      f.append(a.field, new Blob([buf], { type: 'audio/wav' }), name + '.wav');
      const r = await http(url, { method: 'POST', body: f }, ms || 15000, deadline);
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.responseStatus === 'OK') return;
      last = JSON.stringify(j).slice(0, 200);
    } catch (e) {
      if (isBudget(e)) throw e;
      last = e.message;
      if (ms && e.name === 'TimeoutError') break;
    }
  }
  throw new Error('upload failed ' + last);
}

// text files (history of typed questions): UploadTextFile first, an ordinary file upload as a backup
async function uploadText(name, text, deadline, d) {
  const what = yp(name + '.txt', d);
  let last = '';
  try {
    const r = await http(
      YM + 'UploadTextFile',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: TOKEN, what, contents: text })
      },
      15000,
      deadline
    );
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.responseStatus === 'OK') return;
    last = JSON.stringify(j).slice(0, 200);
  } catch (e) {
    if (isBudget(e)) throw e;
    last = e.message;
  }
  try {
    const f = new FormData();
    f.append('file', new Blob([text], { type: 'text/plain' }), name + '.txt');
    const r = await http(
      YM + 'UploadFile?token=' + encodeURIComponent(TOKEN) + '&path=' + encodeURIComponent(what) + '&convertAudio=0',
      { method: 'POST', body: f },
      15000,
      deadline
    );
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.responseStatus === 'OK') return;
    last += ' | ' + JSON.stringify(j).slice(0, 150);
  } catch (e) {
    if (isBudget(e)) throw e;
    last += ' | ' + e.message;
  }
  throw new Error('text upload failed ' + last);
}
async function downloadText(name, deadline, d) {
  const r = await http(
    YM + 'DownloadFile?token=' + encodeURIComponent(TOKEN) + '&path=' + encodeURIComponent(yp(name + '.txt', d)),
    {},
    8000,
    deadline
  );
  const t = await r.text();
  if (!r.ok || /^\s*\{\s*"responseStatus"/.test(t)) throw new Error('text download failed ' + t.slice(0, 80));
  return t;
}

// cleanup is best effort and never blocks or fails a call
function del(name, d) {
  http(
    YM + 'FileAction?token=' + encodeURIComponent(TOKEN) + '&action=delete&what=' + encodeURIComponent(yp(name, d)),
    {},
    8000
  ).catch(() => {});
}

module.exports = { EXTP, TOKEN, del, download, downloadText, http, upload, uploadText, yp };
