'use strict';

// Encrypted Chrome profile + Chrome Remote Desktop persistence in a private Google Drive folder.
// The backup is AES-256-GCM encrypted before upload. No profile data or secrets enter GitHub.
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');

const execFileAsync = promisify(execFile);
const PROFILE = path.resolve(process.env.CHROME_PROFILE_DIR || '/data/chrome-profile');
const CRD_HOME = '/home/crd';
const CRD_CONFIG = path.join(CRD_HOME, '.config', 'chrome-remote-desktop');
const CRD_SESSION = path.join(CRD_HOME, '.chrome-remote-desktop-session');
const MAGIC = Buffer.from('KAVPROF1');
const MAX_ARCHIVE_BYTES = 450 * 1024 * 1024;
const CHUNK_BYTES = 8 * 1024 * 1024;
const FOLDER_NAME = 'Kav AI Browser Backup';
const FILE_PREFIX = 'chrome-profile-';
const SKIP_NAMES = new Set([
  'Cache', 'Code Cache', 'GPUCache', 'GrShaderCache', 'ShaderCache',
  'DawnCache', 'Crashpad', 'SingletonLock', 'SingletonCookie',
  'SingletonSocket', 'DevToolsActivePort'
]);
const ENV = {
  clientId: String(process.env.GOOGLE_CLIENT_ID || '').trim(),
  clientSecret: String(process.env.GOOGLE_CLIENT_SECRET || '').trim(),
  refreshToken: String(process.env.GOOGLE_REFRESH_TOKEN || '').trim(),
  encryptionKey: String(process.env.PROFILE_BACKUP_KEY || '').trim(),
  folderId: String(process.env.PROFILE_BACKUP_FOLDER_ID || '').trim()
};
const missing = [
  !ENV.clientId && 'GOOGLE_CLIENT_ID',
  !ENV.clientSecret && 'GOOGLE_CLIENT_SECRET',
  !ENV.refreshToken && 'GOOGLE_REFRESH_TOKEN',
  !/^[a-f0-9]{64}$/i.test(ENV.encryptionKey) && 'PROFILE_BACKUP_KEY'
].filter(Boolean);
const ENABLED = missing.length === 0 && PROFILE.startsWith('/data/');
const KEY = ENABLED ? Buffer.from(ENV.encryptionKey, 'hex') : null;
const OAUTH_URL = 'https://oauth2.googleapis.com/token';
const API_URL = 'https://www.googleapis.com/drive/v3/';
const UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files';
const state = {
  configured: ENABLED,
  restored: false,
  lastRestore: null,
  lastBackup: null,
  lastError: '',
  missing
};
let accessToken = '';
let tokenExpiry = 0;
let folderId = ENV.folderId;
let lastFingerprint = '';
let saveQueue = Promise.resolve();
let timer = null;

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}
function isSkipped(name) {
  return SKIP_NAMES.has(name) || name.endsWith('.shm') || name === 'LOCK';
}
function safeError(error) {
  return String(error && error.message || error).replace(/[\r\n]+/g, ' ').slice(0, 180);
}

async function getToken() {
  if (accessToken && Date.now() < tokenExpiry - 60000) return accessToken;
  const response = await fetch(OAUTH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: ENV.clientId,
      client_secret: ENV.clientSecret,
      refresh_token: ENV.refreshToken,
      grant_type: 'refresh_token'
    }),
    signal: AbortSignal.timeout(15000)
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.access_token) {
    throw new Error('Google Drive authentication failed (' + response.status + ')');
  }
  accessToken = body.access_token;
  tokenExpiry = Date.now() + (Number(body.expires_in) || 3600) * 1000;
  return accessToken;
}

async function driveApi(url, options) {
  const token = await getToken();
  const response = await fetch(url, {
    ...options,
    headers: { ...(options && options.headers || {}), Authorization: 'Bearer ' + token },
    signal: (options && options.signal) || AbortSignal.timeout(30000)
  });
  if (!response.ok) {
    const status = response.status;
    await response.body?.cancel().catch(() => {});
    if (status === 401) { accessToken = ''; tokenExpiry = 0; }
    throw new Error('Google Drive API failed (' + status + ')');
  }
  return response;
}

async function ensureFolder() {
  if (folderId) return folderId;
  const query = "name='" + FOLDER_NAME + "' and mimeType='application/vnd.google-apps.folder' and trashed=false";
  const listUrl = API_URL + 'files?fields=files(id,name)&pageSize=10&q=' + encodeURIComponent(query);
  const listing = await (await driveApi(listUrl)).json();
  const existing = (listing.files || [])[0];
  if (existing && existing.id) {
    folderId = existing.id;
    return folderId;
  }
  const created = await (await driveApi(API_URL + 'files?fields=id,name', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' })
  })).json();
  if (!created.id) throw new Error('Google Drive backup folder was not created');
  folderId = created.id;
  return folderId;
}

async function listBackups() {
  const parent = await ensureFolder();
  const query = "'" + parent + "' in parents and name contains '" + FILE_PREFIX + "' and trashed=false";
  const url = API_URL + 'files?fields=files(id,name,modifiedTime,size)&pageSize=10&orderBy=modifiedTime%20desc&q=' + encodeURIComponent(query);
  const result = await (await driveApi(url)).json();
  return Array.isArray(result.files) ? result.files : [];
}

async function uploadFile(filePath, name) {
  const stat = await fsp.stat(filePath);
  if (!stat.isFile() || stat.size < 36 || stat.size > MAX_ARCHIVE_BYTES) {
    throw new Error('Encrypted Chrome backup is empty or too large');
  }
  const parent = await ensureFolder();
  const token = await getToken();
  const init = await fetch(UPLOAD_URL + '?uploadType=resumable&supportsAllDrives=true&fields=id,name,modifiedTime,size', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': 'application/octet-stream',
      'X-Upload-Content-Length': String(stat.size)
    },
    body: JSON.stringify({ name, mimeType: 'application/octet-stream', parents: [parent] }),
    signal: AbortSignal.timeout(20000)
  });
  if (!init.ok) throw new Error('Google Drive upload initialization failed (' + init.status + ')');
  const uploadUrl = init.headers.get('location');
  if (!uploadUrl) throw new Error('Google Drive did not return an upload URL');

  const handle = await fsp.open(filePath, 'r');
  try {
    for (let offset = 0; offset < stat.size;) {
      const length = Math.min(CHUNK_BYTES, stat.size - offset);
      const buffer = Buffer.alloc(length);
      const read = await handle.read(buffer, 0, length, offset);
      if (read.bytesRead !== length) throw new Error('Could not read the complete backup file');
      let response = null;
      let lastError = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          response = await fetch(uploadUrl, {
            method: 'PUT',
            headers: { 'Content-Range': 'bytes ' + offset + '-' + (offset + length - 1) + '/' + stat.size },
            body: buffer,
            signal: AbortSignal.timeout(120000)
          });
          if (response.status === 308 || response.ok) break;
          lastError = new Error('Google Drive upload failed (' + response.status + ')');
          if (response.status < 500 && response.status !== 429) break;
        } catch (error) { lastError = error; }
        if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 1500 * (attempt + 1)));
      }
      if (!response || (response.status !== 308 && !response.ok)) throw lastError || new Error('Google Drive upload failed');
      offset += length;
      if (response.ok) return await response.json().catch(() => ({}));
    }
  } finally { await handle.close().catch(() => {}); }
  throw new Error('Google Drive upload ended without a final response');
}

async function downloadFile(fileId, destination) {
  const response = await driveApi(API_URL + 'files/' + encodeURIComponent(fileId) + '?alt=media');
  const length = Number(response.headers.get('content-length') || 0);
  if (length && (length < 36 || length > MAX_ARCHIVE_BYTES)) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Google Drive backup has an invalid size');
  }
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(destination, { mode: 0o600 }));
  const stat = await fsp.stat(destination);
  if (stat.size < 36 || stat.size > MAX_ARCHIVE_BYTES) throw new Error('Google Drive backup has an invalid size');
}

async function deleteBackup(fileId) {
  const response = await driveApi(API_URL + 'files/' + encodeURIComponent(fileId), { method: 'DELETE' });
  await response.body?.cancel().catch(() => {});
}

async function encryptArchive(source, destination) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  await fsp.writeFile(destination, Buffer.concat([MAGIC, iv]), { mode: 0o600 });
  await pipeline(fs.createReadStream(source), cipher, fs.createWriteStream(destination, { flags: 'a', mode: 0o600 }));
  await fsp.appendFile(destination, cipher.getAuthTag(), { mode: 0o600 });
}

async function decryptArchive(source, destination) {
  const stat = await fsp.stat(source);
  if (stat.size < 36 || stat.size > MAX_ARCHIVE_BYTES) throw new Error('Encrypted backup has an invalid size');
  const handle = await fsp.open(source, 'r');
  let header, tag;
  try {
    header = Buffer.alloc(20);
    tag = Buffer.alloc(16);
    await handle.read(header, 0, header.length, 0);
    await handle.read(tag, 0, tag.length, stat.size - tag.length);
  } finally { await handle.close(); }
  if (!header.subarray(0, 8).equals(MAGIC)) throw new Error('Backup format is not recognized');
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, header.subarray(8, 20));
  decipher.setAuthTag(tag);
  await pipeline(
    fs.createReadStream(source, { start: 20, end: stat.size - 17 }),
    decipher,
    fs.createWriteStream(destination, { mode: 0o600 })
  );
}

async function walkFingerprint(root, hash) {
  let entries;
  try { entries = await fsp.readdir(root, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (isSkipped(entry.name)) continue;
    const full = path.join(root, entry.name);
    let stat;
    try { stat = await fsp.lstat(full); } catch (_) { continue; }
    hash.update(path.relative('/', full) + '\0' + stat.size + '\0' + Math.floor(stat.mtimeMs) + '\0' + stat.mode + '\n');
    if (entry.isDirectory()) await walkFingerprint(full, hash);
    else if (entry.isSymbolicLink()) hash.update(await fsp.readlink(full));
  }
}
async function fingerprint() {
  const hash = crypto.createHash('sha256');
  await walkFingerprint(PROFILE, hash);
  await walkFingerprint(CRD_CONFIG, hash);
  try {
    const stat = await fsp.lstat(CRD_SESSION);
    hash.update(CRD_SESSION + '\0' + stat.size + '\0' + Math.floor(stat.mtimeMs));
  } catch (_) {}
  return hash.digest('hex');
}

async function hasData(root) {
  let entries;
  try { entries = await fsp.readdir(root, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  for (const entry of entries) {
    if (isSkipped(entry.name)) continue;
    const full = path.join(root, entry.name);
    if (entry.isFile() || entry.isSymbolicLink()) return true;
    if (entry.isDirectory() && await hasData(full)) return true;
  }
  return false;
}

function allowedArchiveEntry(raw) {
  const name = String(raw || '').replace(/\/+$/, '');
  if (!name || name.startsWith('/') || name.includes('\\')) return false;
  const normalized = path.posix.normalize(name);
  if (normalized === '..' || normalized.startsWith('../')) return false;
  return [
    'data', 'data/chrome-profile',
    'home', 'home/crd', 'home/crd/.config',
    'home/crd/.config/chrome-remote-desktop',
    'home/crd/.chrome-remote-desktop-session'
  ].includes(normalized) ||
    normalized.startsWith('data/chrome-profile/') ||
    normalized.startsWith('home/crd/.config/chrome-remote-desktop/');
}

async function packProfile(destination) {
  const profileRelative = path.relative('/', PROFILE);
  if (!profileRelative || profileRelative.startsWith('..') || !profileRelative.startsWith('data/')) {
    throw new Error('Chrome profile path must be under /data');
  }
  const entries = [profileRelative];
  if (await hasData(CRD_CONFIG)) entries.push(path.relative('/', CRD_CONFIG));
  try { await fsp.access(CRD_SESSION); entries.push(path.relative('/', CRD_SESSION)); } catch (_) {}
  const excludes = [
    '--exclude=Cache', '--exclude=Code Cache', '--exclude=GPUCache',
    '--exclude=GrShaderCache', '--exclude=ShaderCache', '--exclude=DawnCache',
    '--exclude=Crashpad', '--exclude=SingletonLock', '--exclude=SingletonCookie',
    '--exclude=SingletonSocket', '--exclude=DevToolsActivePort', '--exclude=*.shm'
  ];
  await execFileAsync('tar', ['-czf', destination, '-C', '/', ...excludes, ...entries], {
    timeout: 180000, maxBuffer: 1024 * 1024
  });
  const stat = await fsp.stat(destination);
  if (stat.size < 100 || stat.size > MAX_ARCHIVE_BYTES) {
    throw new Error('Chrome profile backup is empty or larger than 450 MB');
  }
}

async function unpackProfile(archivePath) {
  const listing = await execFileAsync('tar', ['-tzf', archivePath], {
    timeout: 30000, maxBuffer: 20 * 1024 * 1024
  });
  const entries = String(listing.stdout || '').split(/\r?\n/).filter(Boolean);
  if (!entries.length || !entries.every(allowedArchiveEntry)) {
    throw new Error('Backup contains an unexpected file path; restore was stopped');
  }
  await execFileAsync('tar', ['-xzf', archivePath, '-C', '/', '--no-same-owner', '--no-same-permissions'], {
    timeout: 180000, maxBuffer: 1024 * 1024
  });
  await fsp.mkdir(PROFILE, { recursive: true });
  if (await hasData(CRD_CONFIG)) {
    await execFileAsync('chown', ['-R', '10001:10001', CRD_CONFIG], { timeout: 15000 });
  }
  try {
    await execFileAsync('chown', ['10001:10001', CRD_SESSION], { timeout: 10000 });
    await fsp.chmod(CRD_SESSION, 0o755);
  } catch (_) {}
}

async function restore() {
  if (!ENABLED) {
    console.log('[אחסון] גיבוי פרופיל אינו מוגדר; חסרים משתני Render: ' + missing.join(', '));
    return false;
  }
  await fsp.mkdir(PROFILE, { recursive: true });
  if (await hasData(PROFILE) || await hasData(CRD_CONFIG)) {
    console.log('[אחסון] נמצאו נתוני Chrome מקומיים; לא מחליף אותם בגיבוי');
    return false;
  }
  const backups = await listBackups();
  if (!backups.length) {
    console.log('[אחסון] עדיין אין גיבוי Chrome ב-Google Drive');
    return false;
  }
  for (const backup of backups.slice(0, 2)) {
    const encrypted = path.join(os.tmpdir(), 'chrome-profile-' + process.pid + '.enc');
    const archive = path.join(os.tmpdir(), 'chrome-profile-' + process.pid + '.tar.gz');
    try {
      await downloadFile(backup.id, encrypted);
      await decryptArchive(encrypted, archive);
      await unpackProfile(archive);
      state.restored = true;
      state.lastRestore = new Date().toISOString();
      lastFingerprint = await fingerprint();
      console.log('[אחסון] פרופיל Chrome והגדרות שולחן העבודה שוחזרו מגיבוי מוצפן');
      return true;
    } catch (error) {
      state.lastError = safeError(error);
      console.error('[אחסון] שחזור גיבוי נכשל; נבדקת גרסה קודמת');
    } finally {
      await fsp.rm(encrypted, { force: true }).catch(() => {});
      await fsp.rm(archive, { force: true }).catch(() => {});
    }
  }
  return false;
}

async function save() {
  if (!ENABLED) return false;
  const run = saveQueue.then(async () => {
    if (!(await hasData(PROFILE)) && !(await hasData(CRD_CONFIG))) return false;
    const before = await fingerprint();
    if (lastFingerprint && before === lastFingerprint) return false;
    const archive = path.join(os.tmpdir(), 'chrome-profile-' + process.pid + '-' + crypto.randomBytes(5).toString('hex') + '.tar.gz');
    const encrypted = archive + '.enc';
    try {
      await packProfile(archive);
      const after = await fingerprint();
      if (before !== after) {
        state.lastError = 'פרופיל Chrome השתנה תוך כדי הגיבוי; הוא ייבדק שוב במחזור הבא';
        return false;
      }
      await encryptArchive(archive, encrypted);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      await uploadFile(encrypted, FILE_PREFIX + stamp + '.enc');
      const backups = await listBackups();
      for (const old of backups.slice(2)) {
        try { await deleteBackup(old.id); } catch (_) {
          console.error('[אחסון] לא ניתן למחוק גיבוי ישן; הגיבוי החדש כבר נשמר');
        }
      }
      lastFingerprint = after;
      state.lastBackup = new Date().toISOString();
      state.lastError = '';
      console.log('[אחסון] גיבוי Chrome מוצפן נשמר ב-Google Drive (' + Math.round((await fsp.stat(encrypted)).size / 1048576) + ' MB)');
      return true;
    } catch (error) {
      state.lastError = safeError(error);
      console.error('[אחסון] שמירת פרופיל נכשלה: ' + state.lastError);
      return false;
    } finally {
      await fsp.rm(archive, { force: true }).catch(() => {});
      await fsp.rm(encrypted, { force: true }).catch(() => {});
    }
  });
  saveQueue = run.catch(() => {});
  return run;
}

function start() {
  if (!ENABLED || timer) return;
  const interval = Math.max(10, Math.min(60, Number.parseInt(process.env.PROFILE_BACKUP_INTERVAL_MIN || '15', 10) || 15));
  timer = setInterval(() => save().catch(error => {
    state.lastError = safeError(error);
  }), interval * 60000);
  timer.unref();
  setTimeout(() => save().catch(() => {}), 120000).unref();
  console.log('[אחסון] גיבוי Chrome מוצפן ל-Google Drive פעיל; בדיקה כל ' + interval + ' דקות');
}

function status() {
  return {
    configured: state.configured,
    restored: state.restored,
    lastRestore: state.lastRestore,
    lastBackup: state.lastBackup,
    lastError: state.lastError,
    missing: state.missing
  };
}

module.exports = { restore, save, start, status };
