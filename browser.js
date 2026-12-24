'use strict';
// A real Chrome with a PERSISTENT profile (logged in to a Google account).
// 1) keeps the login alive (opens youtube.com now and then, so YouTube keeps rotating the cookies inside the browser)
// 2) exports fresh cookies for yt-dlp to a Netscape file (read by ytCookieArgs in server.js)
// 3) admin routes: status, and uploading the profile made by the one-time login (see README-BROWSER.md)
// Controls: BROWSER=off | CHROME_PATH | CHROME_PROFILE_DIR | BROWSER_KEEPALIVE_MIN (30) | BROWSER_EXPORT_MIN (5) | ADMIN_TOKEN (required for the admin routes)
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const profilePersistence = require('./profile-persistence');
const { execFile } = require('child_process');

const PROFILE = process.env.CHROME_PROFILE_DIR || path.join(__dirname, 'chrome-profile');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome-stable';
const LIVE = path.join(os.tmpdir(), 'yt-cookies-live.txt');
const KEEPALIVE_MS = Math.max(5, parseInt(process.env.BROWSER_KEEPALIVE_MIN, 10) || 30) * 60000;
const EXPORT_MS = Math.max(1, parseInt(process.env.BROWSER_EXPORT_MIN, 10) || 5) * 60000;
const LIVE_MAX_AGE_MS = 12 * 3600000;
const ADMIN = String(process.env.ADMIN_TOKEN || '');
const OFF = String(process.env.BROWSER || '').trim().toLowerCase() === 'off';

// Chrome Remote Desktop (optional): a real, visually-controllable Chrome, paired once via a one-time code from
// https://remotedesktop.google.com/headless (the code is only valid for under a minute, so it is sent here over
// this HTTP route the moment it is obtained — there is no interactive shell on Render's free plan to type it into).
// Uses the SAME chrome-profile directory as the rest of this file, so the session you see over CRD is the same
// logged-in profile the phone line's own browser uses. On the free plan (no persistent disk) the pairing is lost
// on every restart, exactly like that profile — this needs doing again each time, same as the profile upload.
const CRD_HOST_BIN = '/opt/google/chrome-remote-desktop/start-host';
const CRD_SESSION_BIN = '/opt/google/chrome-remote-desktop/chrome-remote-desktop';
const CRD_USER = 'crd';
const CRD_HOME = '/home/crd';
const CRD_DISPLAY = ':20';
const CRD_AVAILABLE = fs.existsSync(CRD_HOST_BIN) && fs.existsSync(CRD_SESSION_BIN) && fs.existsSync('/usr/bin/sudo');
function crdSessionScript() {
  const f = path.join(CRD_HOME, '.chrome-remote-desktop-session');
  fs.mkdirSync(path.join(CRD_HOME, '.config'), { recursive: true });
  const sh = '#!/bin/sh\nset -eu\nxhost +SI:localuser:root >/dev/null 2>&1 || true\nexec /usr/bin/openbox-session\n';
  fs.writeFileSync(f, sh, { mode: 0o755 });
  fs.chownSync(f, 10001, 10001);
}
const CRD_CONFIG_DIR = path.join(CRD_HOME, '.config', 'chrome-remote-desktop');

function crdConfigPath() {
  try {
    const name = fs.readdirSync(CRD_CONFIG_DIR).filter(n => /^host#.+\.json$/.test(n)).sort()[0];
    return name ? path.join(CRD_CONFIG_DIR, name) : null;
  } catch (_) { return null; }
}

function crdLog(stage, details = {}) {
  console.log('[CRD] ' + JSON.stringify({ time: new Date().toISOString(), stage, ...details }));
}

function topProcessMemory(limit = 8) {
  const rows = [];
  let pids = [];
  try { pids = fs.readdirSync('/proc').filter(x => /^\d+$/.test(x)); } catch (_) { return rows; }
  for (const pid of pids) {
    try {
      const status = fs.readFileSync('/proc/' + pid + '/status', 'utf8');
      const rss = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status);
      if (!rss) continue;
      const command = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').replace(/\0/g, ' ').trim().slice(0, 160);
      rows.push({ pid: Number(pid), rssMiB: Math.round(Number(rss[1]) / 1024), command: command || '[kernel]' });
    } catch (_) {}
  }
  return rows.sort((a, b) => b.rssMiB - a.rssMiB).slice(0, limit);
}

// Once CRD has its own Xorg display (:20), the bootstrap Xvfb (:99) is redundant.
// Stop only that exact display to reclaim memory on Render's 512 MiB instance.
function stopFallbackXvfb() {
  const stopped = [];
  try {
    for (const pid of fs.readdirSync('/proc').filter(x => /^\d+$/.test(x))) {
      try {
        const argv = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\0');
        if (path.basename(argv[0] || '') === 'Xvfb' && argv[1] === ':99') {
          process.kill(Number(pid), 'SIGTERM');
          stopped.push(Number(pid));
        }
      } catch (_) {}
    }
  } catch (_) {}
  crdLog('fallback_xvfb_cleanup', { stopped });
  return stopped.length;
}

function memorySnapshot() {
  const mem = process.memoryUsage();
  const read = p => { try { return fs.readFileSync(p, 'utf8').trim(); } catch (_) { return null; } };
  const current = read('/sys/fs/cgroup/memory.current');
  const limit = read('/sys/fs/cgroup/memory.max');
  return {
    pid: process.pid,
    uptimeSeconds: Math.round(process.uptime()),
    rssMiB: Math.round(mem.rss / 1048576),
    heapUsedMiB: Math.round(mem.heapUsed / 1048576),
    cgroupCurrentMiB: current && /^\d+$/.test(current) ? Math.round(Number(current) / 1048576) : null,
    cgroupLimitMiB: limit && /^\d+$/.test(limit) ? Math.round(Number(limit) / 1048576) : null
  };
}

function runCrdCheck(configPath, flag, timeoutMs = 5000) {
  return new Promise(resolve => {
    if (!configPath) return resolve({ ok: false, exitCode: null, stdout: '', stderr: 'no config file' });
    execFile('/usr/bin/sudo',
      ['-u', CRD_USER, '-H', 'env', 'HOME=' + CRD_HOME, 'DISPLAY=',
        CRD_SESSION_BIN, flag, '--config=' + configPath],
      { timeout: timeoutMs, maxBuffer: 16 * 1024, env: { ...process.env, DISPLAY: '' } },
      (err, stdout, stderr) => resolve({
        ok: !err,
        exitCode: err ? (Number.isInteger(err.code) ? err.code : null) : 0,
        timedOut: !!(err && err.killed),
        stdout: String(stdout || '').trim().slice(0, 400),
        stderr: String(stderr || '').trim().slice(0, 400)
      }));
  });
}

async function crdStatus() {
  if (!CRD_AVAILABLE) return { available: false, paired: false, daemonRunning: false, displayReady: false, ready: false };
  const configPath = crdConfigPath();
  const paired = !!configPath;
  const daemon = paired ? await runCrdCheck(configPath, '--check-running') : { ok: false };
  const status = paired ? await runCrdCheck(configPath, '--get-status') : { stdout: 'NOT_CONFIGURED', stderr: '' };
  const displayReady = fs.existsSync('/tmp/.X11-unix/X20') &&
    await new Promise(resolve => execFile('/usr/bin/xdpyinfo', ['-display', CRD_DISPLAY], { timeout: 2500 }, err => resolve(!err)));
  return {
    available: true, paired,
    configFile: configPath ? path.basename(configPath) : null,
    daemonRunning: !!daemon.ok,
    daemonStatus: status.stdout || (daemon.ok ? 'RUNNING' : 'NOT_RUNNING'),
    daemonCheckExitCode: daemon.exitCode ?? null,
    daemonCheckTimedOut: !!daemon.timedOut,
    daemonError: daemon.stderr || '',
    displayReady,
    ready: paired && !!daemon.ok && displayReady
  };
}

function waitForCrdDaemon(configPath, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(resolve => {
    const check = async () => {
      const result = await runCrdCheck(configPath, '--check-running');
      if (result.ok) return resolve(true);
      if (Date.now() >= deadline) return resolve(false);
      setTimeout(check, 1000);
    };
    check();
  });
}

function waitForCrdDisplay(timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(resolve => {
    const check = () => execFile('/usr/bin/xdpyinfo', ['-display', CRD_DISPLAY], { timeout: 2500 }, err => {
      if (!err) return resolve(true);
      if (Date.now() >= deadline) return resolve(false);
      setTimeout(check, 1000);
    });
    check();
  });
}

function startCrdHost(configPath) {
  const { spawn } = require('child_process');
  const log = '/tmp/crd-host.log';
  const fd = fs.openSync(log, 'a', 0o600);
  crdLog('daemon_spawn_requested', { configFile: path.basename(configPath) });
  const child = spawn('/usr/bin/sudo',
    ['-u', CRD_USER, '-H', 'env', 'HOME=' + CRD_HOME, 'DISPLAY=',
      'XDG_SESSION_CLASS=user', 'XDG_SESSION_TYPE=x11',
      'CHROME_REMOTE_DESKTOP_DEFAULT_DESKTOP_SIZES=1024x600',
      CRD_SESSION_BIN, '--start', '--child-process', '--new-session', '--foreground',
      '--config=' + configPath],
    { detached: true, stdio: ['ignore', fd, fd], env: { ...process.env, DISPLAY: '' } });
  child.once('spawn', () => crdLog('daemon_spawned', { pid: child.pid }));
  child.once('error', e => crdLog('daemon_spawn_error', { message: String(e.message || e) }));
  child.once('exit', (code, signal) => crdLog('daemon_exited', { code, signal }));
  child.unref();
  try { fs.closeSync(fd); } catch (_) {}
  return child.pid;
}


async function restoreCrdState() {
  const encoded = String(process.env.CRD_STATE_B64 || '').trim();
  if (!encoded || !CRD_AVAILABLE) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error('CRD_STATE_B64 אינו קידוד תקין');
  const archive = Buffer.from(encoded, 'base64');
  if (archive.length < 100 || archive.length > 2 * 1024 * 1024) throw new Error('CRD_STATE_B64 חסר או גדול מדי');
  const tgz = path.join(os.tmpdir(), 'crd-state-' + crypto.randomBytes(6).toString('hex') + '.tar.gz');
  try {
    fs.writeFileSync(tgz, archive, { mode: 0o600 });
    const listing = await new Promise((resolve, reject) => execFile('tar', ['-tzf', tgz], { timeout: 10000, maxBuffer: 64 * 1024 }, (err, stdout) => err ? reject(err) : resolve(String(stdout || ''))));
    const entries = listing.split(/\r?\n/).filter(Boolean).map(name => name.replace(/\/+$/, ''));
    const safe = entries.length > 0 && entries.every(name =>
      name === '.config' ||
      name === '.config/chrome-remote-desktop' ||
      name.startsWith('.config/chrome-remote-desktop/') ||
      name === '.chrome-remote-desktop-session');
    if (!safe) throw new Error('קובץ הגיבוי מכיל נתיבים לא צפויים');
    fs.mkdirSync(CRD_HOME, { recursive: true });
    await new Promise((resolve, reject) => execFile('tar', ['-xzf', tgz, '-C', CRD_HOME, '--no-same-owner'], { timeout: 30000 }, err => err ? reject(err) : resolve()));
    await new Promise((resolve, reject) => execFile('chown', ['-R', '10001:10001', CRD_CONFIG_DIR], { timeout: 10000 }, err => err ? reject(err) : resolve()));
    crdSessionScript();
    const configPath = crdConfigPath();
    if (!configPath) throw new Error('הגיבוי נטען אך קובץ הצימוד לא נמצא');
    startCrdHost(configPath);
    if (!(await waitForCrdDaemon(configPath, 30000))) throw new Error('פרטי הצימוד נטענו אך שירות CRD לא עלה');
    if (!(await waitForCrdDisplay(60000))) throw new Error('שירות CRD פועל אך התצוגה לא עלתה');
    process.env.DISPLAY = CRD_DISPLAY;
    process.env.BROWSER_VIEW = '1';
    stopFallbackXvfb();
    const b = await launch();
    if (!(b && b.connected)) throw new Error('Chrome לא הצליח לעלות בתצוגה המרוחקת');
    crdLog('pairing_restored_from_environment', { configFile: path.basename(configPath) });
    return true;
  } finally {
    fs.rmSync(tgz, { force: true });
  }
}

let puppeteer = null;
try { puppeteer = require('puppeteer-core'); } catch (e) { /* not installed: feature stays off */ }
const AVAILABLE = !OFF && !!puppeteer && fs.existsSync(CHROME);

let browser = null, launching = null, closing = null, busy = Promise.resolve();
const state = { loggedIn: null, lastExport: 0, lastKeepAlive: 0, error: '' };
let cookieRefreshStarted = false;
const sleep = ms => new Promise(r => setTimeout(r, ms));
// browser jobs run one after the other (one Chrome, small memory)
const queue = fn => { const run = busy.then(fn, fn); busy = run.catch(() => {}); return run; };

async function launch() {
  // Never reuse a Chrome process that was started on the fallback display while CRD is switching to :20.
  if (closing) await closing;
  if (browser && browser.connected) return browser;
  if (launching) return launching;
  launching = (async () => {
    fs.mkdirSync(PROFILE, { recursive: true });
    for (const f of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) { try { fs.rmSync(path.join(PROFILE, f), { force: true }); } catch (e) {} }
    // BROWSER_VIEW=1 runs Chrome with a real window (not headless) into the Xvfb display start.sh sets up,
    // so it can be watched live over VNC (see scripts/start.sh) — off by default, same headless behavior as before
    const HEADFUL = String(process.env.BROWSER_VIEW || '').trim() === '1';
    const b = await puppeteer.launch({
      executablePath: CHROME, userDataDir: PROFILE, headless: !HEADFUL,
      defaultViewport: { width: 800, height: 500 },
      handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--password-store=basic',
        '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--renderer-process-limit=1', '--process-per-site',
        '--disable-default-apps', '--disable-notifications', '--disable-breakpad',
        '--disable-features=MediaRouter,Translate', '--lang=he-IL']
    });
    b.on('disconnected', () => { if (browser === b) browser = null; });
    browser = b;
    return b;
  })().finally(() => { launching = null; });
  return launching;
}
async function closeBrowser() {
  // A launch can still be in flight when the CRD pairing request arrives.
  // Wait for it, then close that browser before changing DISPLAY to :20.
  if (closing) return closing;
  closing = (async () => {
    const pending = launching;
    if (pending) { try { await pending; } catch (e) {} }
    const b = browser;
    browser = null;
    if (b) { try { await b.close(); } catch (e) {} }
  })().finally(() => { closing = null; });
  return closing;
}

const WANTED = d => /(^|\.)(youtube\.com|google\.com)$/.test(String(d).replace(/^\./, ''));
const LOGIN_NAMES = ['SAPISID', '__Secure-3PAPISID', '__Secure-3PSID', 'SID'];

// writes the YouTube/Google cookies of the live browser as a Netscape cookies file (atomic)
async function exportCookiesNow() {
  const b = await launch();
  const page = await b.newPage();
  try {
    const cdp = await page.createCDPSession();
    const { cookies } = await cdp.send('Network.getAllCookies');
    const mine = cookies.filter(c => WANTED(c.domain));
    state.loggedIn = mine.some(c => LOGIN_NAMES.includes(c.name) && (c.session || !(c.expires > 0) || c.expires > Date.now() / 1000));
    const lines = ['# Netscape HTTP Cookie File'];
    for (const c of mine) {
      const exp = c.session || !(c.expires > 0) ? 0 : Math.floor(c.expires);
      lines.push((c.httpOnly ? '#HttpOnly_' : '') + [c.domain, c.domain.startsWith('.') ? 'TRUE' : 'FALSE', c.path || '/', c.secure ? 'TRUE' : 'FALSE', exp, c.name, c.value].join('\t'));
    }
    const tmp = LIVE + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, lines.join('\n') + '\n', { mode: 0o600 });
    fs.renameSync(tmp, LIVE);
    state.lastExport = Date.now(); state.error = '';
  } finally { await page.close().catch(() => {}); }
}
const exportCookies = () => queue(exportCookiesNow);

// loads youtube.com like a person would (this is what makes YouTube refresh the session cookies), then exports
async function keepAliveNow() {
  const b = await launch();
  const page = await b.newPage();
  try {
    await page.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await sleep(8000);
    state.lastKeepAlive = Date.now();
  } finally { await page.close().catch(() => {}); }
  await exportCookiesNow();
  if (state.loggedIn === false) await autoLoginNow(false);
}
const keepAlive = () => queue(keepAliveNow);


// ---------- automatic login (a fallback, only when the profile is NOT logged in) ----------
// GOOGLE_EMAIL, GOOGLE_PASSWORD (Render environment, never in the code) and, for two-step verification, GOOGLE_TOTP_SECRET
// (the "setup key" shown when you add an authenticator app). Google often stops automated sign-ins with a challenge
// (captcha, "verify it's you", "this browser may not be secure"): then it stops and writes the reason in the log. It is tried at most once
// every 6 hours, so the account is not locked by repeated attempts. The uploaded profile (README-BROWSER.md) is the reliable way.
const G_EMAIL = String(process.env.GOOGLE_EMAIL || '').trim();
const G_PASS = String(process.env.GOOGLE_PASSWORD || '');
const G_TOTP = String(process.env.GOOGLE_TOTP_SECRET || '').trim();
const LOGIN_GAP_MS = 6 * 3600000;
let lastLoginTry = 0;
function totp(secret, t) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = '';
  for (const c of secret.replace(/[\s=-]/g, '').toUpperCase()) { const v = A.indexOf(c); if (v >= 0) bits += v.toString(2).padStart(5, '0'); }
  const bytes = []; for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  const ctr = Buffer.alloc(8); ctr.writeBigUInt64BE(BigInt(Math.floor((t === undefined ? Date.now() : t) / 30000)));
  const h = crypto.createHmac('sha1', Buffer.from(bytes)).update(ctr).digest(), o = h[19] & 15;
  return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1000000).padStart(6, '0');
}
async function autoLoginNow(force) {
  if (!G_EMAIL || !G_PASS) return false;
  if (!force && Date.now() - lastLoginTry < LOGIN_GAP_MS) return false;
  lastLoginTry = Date.now();
  const b = await launch();
  const page = await b.newPage();
  const why = m => { console.error('[דפדפן] התחברות אוטומטית נעצרה: ' + m + ' (כתובת: ' + String(page.url()).replace(/[?#].*$/, '').slice(0, 80) + ')'); return false; };
  try {
    await page.goto('https://accounts.google.com/ServiceLogin?service=youtube&continue=https://www.youtube.com/', { waitUntil: 'domcontentloaded', timeout: 45000 });
    const email = await page.waitForSelector('input[type=email], #identifierId', { visible: true, timeout: 15000 }).catch(() => null);
    if (!email) return why('לא מוצג שדה אימייל');
    await email.type(G_EMAIL, { delay: 40 });
    await page.keyboard.press('Enter');
    const pw = await page.waitForSelector('input[type=password], input[name=Passwd]', { visible: true, timeout: 20000 }).catch(() => null);
    if (!pw) return why('גוגל לא הציגה שדה סיסמה (בדרך כלל אתגר אבטחה, captcha או דפדפן שנחסם)');
    await sleep(800);
    await pw.type(G_PASS, { delay: 40 });
    await page.keyboard.press('Enter');
    await sleep(4000);
    const code = await page.$('input[name=totpPin], input#totpPin, input[type=tel]');
    if (code) {
      if (!G_TOTP) return why('גוגל מבקשת קוד אימות ולא הוגדר GOOGLE_TOTP_SECRET');
      await code.type(totp(G_TOTP), { delay: 40 });
      await page.keyboard.press('Enter');
      await sleep(4000);
    }
    await page.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    await sleep(5000);
  } catch (e) { return why(String(e && e.message || e).slice(0, 120)); }
  finally { await page.close().catch(() => {}); }
  await exportCookiesNow();
  if (state.loggedIn) { console.log('[דפדפן] התחברות אוטומטית הצליחה'); return true; }
  return why('הסיסמה או הקוד לא התקבלו, או שגוגל דורשת אימות נוסף');
}
const autoLogin = force => queue(() => autoLoginNow(force));

// the cookie file for yt-dlp, or null when the browser is off, not logged in, or the file is old
function liveCookieFile() {
  if (!AVAILABLE || state.loggedIn !== true) return null;
  try { return Date.now() - fs.statSync(LIVE).mtimeMs < LIVE_MAX_AGE_MS ? LIVE : null; } catch (e) { return null; }
}

function status() {
  const ago = t => (t ? Math.round((Date.now() - t) / 60000) + ' min ago' : 'never');
  return { available: AVAILABLE, chrome: fs.existsSync(CHROME), puppeteer: !!puppeteer, profile: PROFILE, running: !!(browser && browser.connected),
    loggedIn: state.loggedIn, autoLogin: !!(G_EMAIL && G_PASS), lastExport: ago(state.lastExport), lastKeepAlive: ago(state.lastKeepAlive), error: state.error, profileBackup: profilePersistence.status() };
}

function start() {
  const snapshot = memorySnapshot();
  console.log('[RUNTIME] ' + JSON.stringify({ time: new Date().toISOString(), ...snapshot }));
  setInterval(() => {
    const m = memorySnapshot();
    const high = m.cgroupCurrentMiB !== null && m.cgroupLimitMiB
      ? m.cgroupCurrentMiB / m.cgroupLimitMiB >= 0.72
      : m.rssMiB >= 435;
    console.log('[RUNTIME] ' + JSON.stringify({
      time: new Date().toISOString(), level: high ? 'WARN' : 'INFO', ...m,
      ...(high ? { topProcesses: topProcessMemory(8) } : {})
    }));
  }, 60000).unref();
  crdLog('browser_module_start', { crdAvailable: CRD_AVAILABLE, browserAvailable: AVAILABLE, display: process.env.DISPLAY || null });
  if (!AVAILABLE) { console.log('[דפדפן] כבוי (' + (OFF ? 'BROWSER=off' : !puppeteer ? 'puppeteer-core לא מותקן' : 'Chrome לא נמצא ב-' + CHROME) + ')'); return; }
  const run = (name, fn) => fn().then(() => {
    if (state.loggedIn === false) console.error('[דפדפן] הפרופיל לא מחובר לחשבון גוגל: לבצע את ההתחברות החד-פעמית (README-BROWSER.md)');
    else if (name === 'keepAlive') console.log('[דפדפן] מחובר, העוגיות רועננו');
  }).catch(e => { state.error = String(e && e.message || e).slice(0, 200); console.error('[דפדפן] ' + name + ' נכשל: ' + state.error); });
  const boot = async () => {
    const previousDisplay = process.env.DISPLAY;
    const previousBrowserView = process.env.BROWSER_VIEW;
    try { await restoreCrdState(); }
    catch (e) {
      process.env.DISPLAY = previousDisplay || '';
      process.env.BROWSER_VIEW = previousBrowserView || '';
      crdLog('pairing_restore_failed', { message: String(e && e.message || e).slice(0, 300) });
    }
    // Do not start a hidden Chromium process before the CRD desktop exists.
    // The visible browser starts only after the remote Xorg display (:20) is ready.
    if (process.env.DISPLAY !== CRD_DISPLAY || String(process.env.BROWSER_VIEW || '') !== '1') {
      crdLog('chrome_start_deferred_until_crd_display', { display: process.env.DISPLAY || null });
      return;
    }
    try {
      await launch();
      console.log('[דפדפן] Chrome הופעל על שולחן העבודה המרוחק');
      profilePersistence.start();

      // Keep the signed-in Google/YouTube session fresh and export its cookies for yt-dlp.
      // Start only after the persistent Chrome profile is restored and the remote desktop is ready.
      if (!cookieRefreshStarted) {
        cookieRefreshStarted = true;
        run('keepAlive', keepAlive);
        setInterval(() => run('export', exportCookies), EXPORT_MS).unref();
        setInterval(() => run('keepAlive', keepAlive), KEEPALIVE_MS).unref();
        console.log(
          '[דפדפן] רענון עוגיות פעיל: ייצוא כל ' +
            Math.round(EXPORT_MS / 60000) +
            ' דקות, פתיחת YouTube כל ' +
            Math.round(KEEPALIVE_MS / 60000) +
            ' דקות'
        );
      }
    } catch (e) {
      state.error = String(e && e.message || e).slice(0, 200);
      console.error('[דפדפן] הפעלת Chrome נכשלה: ' + state.error);
    }
  };
  boot();
  const bye = () => {
    closeBrowser()
      .then(() => profilePersistence.save())
      .catch(e => crdLog('profile_backup_on_shutdown_failed', { message: String(e && e.message || e).slice(0, 160) }))
      .finally(() => process.exit(0));
  };
  process.once('SIGTERM', bye); process.once('SIGINT', bye);
}

const authed = req => {
  if (!ADMIN) return false;
  const a = Buffer.from(String(req.get('x-admin-token') || '')), b = Buffer.from(ADMIN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

function attach(app) {
  const express = require('express');
  // Private setup form: secrets are entered in the user's browser and sent directly to this service.
  app.get('/crd-setup', (req, res) => {
    res.set({ 'Cache-Control': 'no-store, max-age=0', 'Pragma': 'no-cache', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'" });
    res.type('html').send(`<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>חיבור Chrome Remote Desktop</title>
<style>body{font:16px Arial,sans-serif;max-width:520px;margin:40px auto;padding:0 18px;color:#222}label{display:block;margin:18px 0 6px}input{box-sizing:border-box;width:100%;padding:12px;font-size:16px}button{margin-top:22px;padding:12px 20px;font-size:16px;cursor:pointer}#msg{white-space:pre-wrap;margin-top:20px}</style>
<h2>חיבור המחשב המרוחק</h2><p>הפרטים שתזין כאן נשלחים ישירות לשרת שלך. הם אינם נשמרים בדפדפן.</p>
<form id="f"><label>ADMIN_TOKEN של Render</label><input id="t" type="password" autocomplete="off" required>
<label>קוד החיבור החד־פעמי מ-Google</label><input id="c" autocomplete="off" required>
<label>בחר PIN של לפחות 6 ספרות</label><input id="p" inputmode="numeric" pattern="[0-9]{6,}" autocomplete="off" required>
<button id="b" type="submit">חבר את המחשב</button></form><div id="msg" role="status"></div><div id="backup"></div>
<script>
const $=id=>document.getElementById(id), msg=$('msg');
$('f').addEventListener('submit',async e=>{e.preventDefault();$('b').disabled=true;msg.textContent='שולח בקשת חיבור...';
const token=$('t').value, code=$('c').value, pin=$('p').value;
try{const r=await fetch('/browser/crd-pair',{method:'POST',headers:{'Content-Type':'application/json','x-admin-token':token},body:JSON.stringify({code,pin}),cache:'no-store'});
const d=await r.json();msg.textContent=r.ok?'הבקשה נשלחה. בודק את מצב החיבור...':('שגיאה: '+(d.error||r.status));
if(r.ok){
const s=await fetch('/browser/crd-status',{headers:{'x-admin-token':token},cache:'no-store'});const v=await s.json();
if(v.ready){
msg.textContent='החיבור הצליח. כעת שמור גיבוי כדי שהצימוד לא יימחק בפריסה הבאה.';
const br=await fetch('/browser/crd-backup',{headers:{'x-admin-token':token},cache:'no-store'});const bd=await br.json();
if(br.ok){
const note=document.createElement('p');note.textContent='העתק את כל הערך שמתחת. ב-Render הוסף Environment Variable בשם CRD_STATE_B64 והדבק את הערך. הוא מכיל פרטי צימוד סודיים — אל תשלח אותו לאיש.';
const area=document.createElement('textarea');area.value=bd.value;area.readOnly=true;area.rows=8;area.style.cssText='box-sizing:border-box;width:100%;font:12px monospace;direction:ltr';
const copy=document.createElement('button');copy.type='button';copy.textContent='העתק גיבוי';copy.onclick=async()=>{try{await navigator.clipboard.writeText(area.value);copy.textContent='הועתק';}catch(_){area.focus();area.select();copy.textContent='סמן והעתק עם Ctrl+C';}};
$('backup').replaceChildren(note,area,copy);
}else{msg.textContent+=' יצירת הגיבוי נכשלה: '+(bd.error||br.status);}
}else{msg.textContent='הבקשה התקבלה אך החיבור לא מוכן. paired='+v.paired+', daemon='+v.daemonStatus+', display='+v.displayReady+'.';}
}else{msg.textContent='החיבור נכשל בשלב '+(d.stage||'לא ידוע')+': '+(d.error||r.status)+'\\nמזהה בדיקה: '+(d.requestId||'לא זמין');}
}catch(_){msg.textContent='לא ניתן ליצור קשר עם השרת. נסה שוב.'}
$('c').value='';$('p').value='';$('t').value='';$('b').disabled=false;
});
</script></html>`);
  });
  app.get('/browser/status', (req, res) => {
    if (!authed(req)) return res.status(403).json({ error: 'ADMIN_TOKEN לא הוגדר או שגוי' });
    res.json(status());
  });
  // tries the automatic login now (needs GOOGLE_EMAIL and GOOGLE_PASSWORD in the environment)
  app.post('/browser/login', async (req, res) => {
    if (!authed(req)) return res.status(403).json({ error: 'ADMIN_TOKEN לא הוגדר או שגוי' });
    if (!AVAILABLE) return res.status(409).json({ error: 'הדפדפן כבוי' });
    if (!G_EMAIL || !G_PASS) return res.status(409).json({ error: 'GOOGLE_EMAIL או GOOGLE_PASSWORD לא הוגדרו' });
    try { await autoLogin(true); res.json(status()); } catch (e) { res.status(500).json({ error: String(e && e.message || e).slice(0, 200) }); }
  });
  // body: a .tar.gz of the profile folder (made by the one-time login). It replaces the profile and restarts the browser.
  app.post('/browser/profile', express.raw({ type: () => true, limit: '400mb' }), async (req, res) => {
    if (!authed(req)) return res.status(403).json({ error: 'ADMIN_TOKEN לא הוגדר או שגוי' });
    if (!AVAILABLE) return res.status(409).json({ error: 'הדפדפן כבוי' });
    if (!Buffer.isBuffer(req.body) || req.body.length < 1000) return res.status(400).json({ error: 'לא התקבל קובץ tar.gz' });
    const tgz = path.join(os.tmpdir(), 'profile-' + crypto.randomBytes(4).toString('hex') + '.tar.gz');
    try {
      fs.writeFileSync(tgz, req.body);
      await queue(async () => {
        await closeBrowser();
        fs.rmSync(PROFILE, { recursive: true, force: true });
        fs.mkdirSync(PROFILE, { recursive: true });
        await new Promise((ok, no) => execFile('tar', ['-xzf', tgz, '-C', PROFILE, '--no-same-owner'], { timeout: 120000 }, e => (e ? no(e) : ok())));
      });
      state.loggedIn = null;
      await keepAlive();
      await profilePersistence.save();
      res.json(status());
    } catch (e) {
      res.status(500).json({ error: String(e && e.message || e).slice(0, 200) });
    } finally { fs.rm(tgz, { force: true }, () => {}); }
  });

  app.get('/browser/crd-backup', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, max-age=0', 'Pragma': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    if (!authed(req)) return res.status(403).json({ error: 'ADMIN_TOKEN לא הוגדר או שגוי' });
    const configPath = crdConfigPath();
    if (!CRD_AVAILABLE || !configPath) return res.status(409).json({ error: 'המחשב עדיין לא מצומד' });
    const tgz = path.join(os.tmpdir(), 'crd-backup-' + crypto.randomBytes(6).toString('hex') + '.tar.gz');
    execFile('tar', ['-czf', tgz, '-C', CRD_HOME, '.config/chrome-remote-desktop', '.chrome-remote-desktop-session'], { timeout: 30000 }, err => {
      if (err) return res.status(500).json({ error: 'יצירת הגיבוי נכשלה' });
      try {
        const raw = fs.readFileSync(tgz);
        if (raw.length > 2 * 1024 * 1024) return res.status(413).json({ error: 'קובץ הגיבוי גדול מדי לשחזור אוטומטי' });
        const value = raw.toString('base64');
        crdLog('pairing_backup_created', { bytes: Buffer.byteLength(value) });
        res.json({ envVar: 'CRD_STATE_B64', value, bytes: Buffer.byteLength(value), instruction: 'שמור את value כמשתנה סביבה סודי בשם CRD_STATE_B64 ב-Render. אין לשלוח או לפרסם אותו.' });
      } catch (e) {
        res.status(500).json({ error: 'קריאת הגיבוי נכשלה' });
      } finally {
        fs.rm(tgz, { force: true }, () => {});
      }
    });
  });

  app.get('/browser/crd-status', async (req, res) => {
    if (!authed(req)) return res.status(403).json({ error: 'ADMIN_TOKEN לא הוגדר או שגוי' });
    try {
      const crd = await crdStatus();
      const runtime = memorySnapshot();
      crdLog('status_checked', { paired: crd.paired, daemonRunning: crd.daemonRunning, displayReady: crd.displayReady, runtime });
      res.json({ ...crd, runtime });
    } catch (e) {
      crdLog('status_check_failed', { message: String(e.message || e) });
      res.status(500).json({ error: String(e && e.message || e).slice(0, 250) });
    }
  });
  // body (JSON): { code, pin }. code: the one-time code from https://remotedesktop.google.com/headless
  // (press "Begin" there, choose the Google account, and copy the code — it expires in under a minute, so
  // call this route immediately). pin: 6+ digits, chosen here and needed again to connect at remotedesktop.google.com.
  app.post('/browser/crd-pair', express.json(), async (req, res) => {
    if (!authed(req)) return res.status(403).json({ error: 'ADMIN_TOKEN לא הוגדר או שגוי' });
    if (!CRD_AVAILABLE) return res.status(409).json({ error: 'Chrome Remote Desktop לא מותקן בתמונה הזו' });
    const code = String((req.body || {}).code || '').trim();
    const pin = String((req.body || {}).pin || '').trim();
    if (!code) return res.status(400).json({ error: 'חסר code (מ-remotedesktop.google.com/headless)' });
    if (!/^[0-9]{6,}$/.test(pin)) return res.status(400).json({ error: 'pin חייב להיות לפחות 6 ספרות' });
    const previousDisplay = process.env.DISPLAY;
    const previousBrowserView = process.env.BROWSER_VIEW;
    const requestId = crypto.randomBytes(6).toString('hex');
    const startedAt = Date.now();
    let stage = 'request_received';
    crdLog('pair_request_received', { requestId, codeLength: code.length, pinLength: pin.length });
    try {
      crdSessionScript();
      // Register as the unprivileged CRD user. --no-start writes the host config
      // but deliberately skips the systemd step; we start the host below in
      // Chromium's supported --child-process mode instead.
      await queue(async () => { await closeBrowser(); });
      stage = 'registration_command';
      crdLog('registration_started', { requestId });
      const output = await new Promise((resolve, reject) => {
        execFile('/usr/bin/sudo',
          ['-u', CRD_USER, '-H', 'env', 'HOME=' + CRD_HOME, 'DISPLAY=',
            CRD_HOST_BIN,
            '--code=' + code,
            '--redirect-url=https://remotedesktop.google.com/_/oauthredirect',
            '--name=kav-ai', '--pin=' + pin,
            '--host-type=single-process', '--no-start'],
          { timeout: 120000, maxBuffer: 2 * 1024 * 1024, env: { ...process.env, DISPLAY: '' } },
          (err, stdout, stderr) => {
            const text = (String(stdout || '') + '\\n' + String(stderr || ''))
              .split(code).join('[redacted]').split(pin).join('[redacted]').trim();
            if (err) {
              crdLog('registration_failed', { requestId, durationMs: Date.now() - startedAt, exitCode: err.code || null, timedOut: !!err.killed, output: text.slice(-700) });
              return reject(new Error(text.slice(-900) || String(err.message || err)));
            }
            crdLog('registration_command_finished', { requestId, durationMs: Date.now() - startedAt, output: text.slice(-700) });
            resolve(text);
          });
      });
      stage = 'config_check';
      const configPath = crdConfigPath();
      if (!configPath) throw new Error(output || 'פקודת ההרשמה הסתיימה אך לא נמצא קובץ host#*.json');
      crdLog('registration_completed', { requestId, durationMs: Date.now() - startedAt, configFile: path.basename(configPath), output: output.slice(-700) });

      stage = 'daemon_start';
      startCrdHost(configPath);
      if (!(await waitForCrdDaemon(configPath, 30000))) {
        const daemon = await runCrdCheck(configPath, '--get-status');
        let log = '';
        try { log = fs.readFileSync('/tmp/crd-host.log', 'utf8').slice(-700); } catch (_) {}
        throw new Error('תהליך CRD לא נשאר פעיל. מצב: ' + (daemon.stdout || daemon.stderr || 'לא ידוע') + '. יומן: ' + log);
      }

      stage = 'display_wait';
      if (!(await waitForCrdDisplay(60000))) throw new Error('תהליך CRD פועל, אך התצוגה :20 לא עלתה. בדוק את יומן CRD ב־Render.');

      stage = 'chromium_launch';
      process.env.DISPLAY = CRD_DISPLAY;
      process.env.BROWSER_VIEW = '1';
      stopFallbackXvfb();
      const b = await launch();
      const status = await crdStatus();
      if (!status.ready || !(b && b.connected)) throw new Error('הבדיקה הסופית נכשלה: ' + JSON.stringify(status));
      stage = 'completed';
      profilePersistence.start();
      crdLog('pair_completed', { requestId, durationMs: Date.now() - startedAt, runtime: memorySnapshot(), topProcesses: topProcessMemory(10) });
      await profilePersistence.save();
      res.json({ ...status, browserVisible: true, requestId, durationMs: Date.now() - startedAt, output: output.slice(-700) });
    } catch (e) {
      process.env.DISPLAY = previousDisplay || '';
      process.env.BROWSER_VIEW = previousBrowserView || '';
      if (previousDisplay === CRD_DISPLAY && previousBrowserView === '1') {
        try { await launch(); } catch (restoreError) { crdLog('browser_restore_failed', { requestId, message: String(restoreError.message || restoreError) }); }
      } else {
        crdLog('browser_restore_skipped_after_pair_failure', { requestId, previousDisplay: previousDisplay || null });
      }
      const status = await crdStatus().catch(() => ({ paired: false, ready: false }));
      crdLog('pair_failed', { requestId, stage, durationMs: Date.now() - startedAt, error: String(e && e.message || e).slice(0, 1200), crd: status, runtime: memorySnapshot() });
      res.status(500).json({ ...status, stage, requestId, durationMs: Date.now() - startedAt, runtime: memorySnapshot(), error: String(e && e.message || e).slice(0, 1200) });
    }
  });
}

module.exports = { totp, start, attach, liveCookieFile, status, exportCookies, keepAlive, launch, queue, available: () => AVAILABLE };
