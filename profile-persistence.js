'use strict';

// Encrypted persistence for the Chrome profile and Chrome Remote Desktop pairing.
// Uses a private Cloudflare R2 bucket through its S3-compatible API.
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { pipeline } = require('stream/promises');
const { Readable, Transform } = require('stream');

const execFileAsync = promisify(execFile);
const PROFILE = path.resolve(process.env.CHROME_PROFILE_DIR || '/data/chrome-profile');
const CRD_HOME = '/home/crd';
const MAGIC = Buffer.from('KAVR2P01');
const MAX_ENCRYPTED_BYTES = 600 * 1024 * 1024;
const PREFIX = 'kav-ai/profile-v1';
const OMIT = new Set([
  'Cache', 'Code Cache', 'GPUCache', 'GrShaderCache', 'ShaderCache',
  'DawnCache', 'Crashpad', 'SingletonLock', 'SingletonCookie',
  'SingletonSocket', 'DevToolsActivePort'
]);

const config = {
  accountId: String(process.env.R2_ACCOUNT_ID || '').trim(),
  accessKeyId: String(process.env.R2_ACCESS_KEY_ID || '').trim(),
  secretAccessKey: String(process.env.R2_SECRET_ACCESS_KEY || ''),
  bucket: String(process.env.R2_BUCKET || '').trim(),
  encryptionKey: String(process.env.PROFILE_BACKUP_KEY || '').trim()
};
const enabled = !!(
  /^[a-f0-9]{32}$/i.test(config.accountId) &&
  config.accessKeyId &&
  config.secretAccessKey &&
  /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(config.bucket) &&
  /^[a-f0-9]{64}$/i.test(config.encryptionKey)
);
const key = enabled ? Buffer.from(config.encryptionKey, 'hex') : null;
const endpoint = enabled ? 'https://' + config.accountId + '.r2.cloudflarestorage.com' : '';
const state = { enabled, restored: false, lastRestore: null, lastBackup: null, lastError: '' };
let lastFingerprint = '';
let busy = Promise.resolve();
let timer = null;

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}
function hmac(secret, value, encoding) {
  return crypto.createHmac('sha256', secret).update(value).digest(encoding);
}
function signingKey(secret, date) {
  const kDate = hmac(Buffer.from('AWS4' + secret), date);
  const kRegion = hmac(kDate, 'auto');
  const kService = hmac(kRegion, 's3');
  return hmac(kService, 'aws4_request');
}
function encodePath(value) {
  return String(value).split('/').map(part => encodeURIComponent(part)).join('/');
}

async function r2Request(method, objectKey, payloadHash, body, contentLength) {
  const date = new Date();
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const shortDate = amzDate.slice(0, 8);
  const url = new URL(endpoint + '/' + encodeURIComponent(config.bucket) + '/' + encodePath(objectKey));
  const canonicalHeaders =
    'host:' + url.host + '\n' +
    'x-amz-content-sha256:' + payloadHash + '\n' +
    'x-amz-date:' + amzDate + '\n';
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = [
    method, url.pathname, '', canonicalHeaders, signedHeaders, payloadHash
  ].join('\n');
  const scope = shortDate + '/auto/s3/aws4_request';
  const stringToSign = [
    'AWS4-HMAC-SHA256', amzDate, scope, sha256(canonicalRequest)
  ].join('\n');
  const signature = hmac(signingKey(config.secretAccessKey, shortDate), stringToSign, 'hex');
  const headers = {
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    'authorization': 'AWS4-HMAC-SHA256 Credential=' + config.accessKeyId + '/' + scope +
      ', SignedHeaders=' + signedHeaders + ', Signature=' + signature
  };
  const options = { method, headers, signal: AbortSignal.timeout(120000) };
  if (method === 'PUT') {
    headers['content-length'] = String(contentLength);
    options.body = body;
    options.duplex = 'half';
  }
  const response = await fetch(url, options);
  if (method === 'GET' && response.status === 404) return null;
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error('R2 ' + method + ' failed (' + response.status + ')');
  }
  return response;
}

async function putFile(objectKey, filePath) {
  const stat = await fsp.stat(filePath);
  if (!stat.isFile() || stat.size < 1 || stat.size > MAX_ENCRYPTED_BYTES) {
    throw new Error('קובץ גיבוי גדול מדי או ריק');
  }
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
  const body = fs.createReadStream(filePath);
  await r2Request('PUT', objectKey, hash.digest('hex'), body, stat.size);
}

async function getFile(objectKey, filePath) {
  const response = await r2Request('GET', objectKey, sha256(Buffer.alloc(0)));
  if (!response) return false;
  const length = Number(response.headers.get('content-length') || 0);
  if (length && (length < 36 || length > MAX_ENCRYPTED_BYTES)) {
    await response.body?.cancel().catch(() => {});
    throw new Error('קובץ הגיבוי ב-R2 בגודל לא תקין');
  }
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(filePath, { mode: 0o600 }));
  const stat = await fsp.stat(filePath);
  if (stat.size < 36 || stat.size > MAX_ENCRYPTED_BYTES) throw new Error('קובץ הגיבוי ב-R2 בגודל לא תקין');
  return true;
}

async function encryptFile(inputPath, outputPath) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  await fsp.writeFile(outputPath, Buffer.concat([MAGIC, iv]), { mode: 0o600 });
  const out = fs.createWriteStream(outputPath, { flags: 'a', mode: 0o600 });
  const appendTag = new Transform({
    transform(chunk, encoding, callback) { callback(null, chunk); },
    flush(callback) {
      try { this.push(cipher.getAuthTag()); callback(); }
      catch (error) { callback(error); }
    }
  });
  await pipeline(fs.createReadStream(inputPath), cipher, appendTag, out);
}

async function decryptFile(inputPath, outputPath) {
  const stat = await fsp.stat(inputPath);
  if (stat.size < 36 || stat.size > MAX_ENCRYPTED_BYTES) throw new Error('קובץ הגיבוי המוצפן אינו תקין');
  const handle = await fsp.open(inputPath, 'r');
  let header, tag;
  try {
    header = Buffer.alloc(20);
    tag = Buffer.alloc(16);
    await handle.read(header, 0, 20, 0);
    await handle.read(tag, 0, 16, stat.size - 16);
  } finally { await handle.close(); }
  if (!header.subarray(0, 8).equals(MAGIC)) throw new Error('סוג קובץ הגיבוי אינו מוכר');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, header.subarray(8, 20));
  decipher.setAuthTag(tag);
  const source = fs.createReadStream(inputPath, { start: 20, end: stat.size - 17 });
  await pipeline(source, decipher, fs.createWriteStream(outputPath, { mode: 0o600 }));
}

function shouldSkip(name) {
  return OMIT.has(name) || name.endsWith('.shm') || name === 'LOCK';
}
async function fingerprintTree(root, hash) {
  let entries;
  try { entries = await fsp.readdir(root, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (shouldSkip(entry.name)) continue;
    const full = path.join(root, entry.name);
    const rel = path.relative('/', full);
    let stat;
    try { stat = await fsp.lstat(full); } catch (_) { continue; }
    hash.update(rel + '\0' + stat.size + '\0' + Math.floor(stat.mtimeMs) + '\0' + stat.mode + '\n');
    if (entry.isDirectory()) await fingerprintTree(full, hash);
    else if (entry.isSymbolicLink()) hash.update(String(await fsp.readlink(full)));
  }
}
async function fingerprint() {
  const hash = crypto.createHash('sha256');
  await fingerprintTree(PROFILE, hash);
  for (const p of [
    path.join(CRD_HOME, '.config', 'chrome-remote-desktop'),
    path.join(CRD_HOME, '.chrome-remote-desktop-session')
  ]) await fingerprintTree(p, hash);
  return hash.digest('hex');
}

function allowedArchivePath(raw) {
  const name = String(raw || '').replace(/\/+$/, '');
  if (!name || name.startsWith('/') || name.includes('\\')) return false;
  const normalized = path.posix.normalize(name);
  if (normalized === '..' || normalized.startsWith('../')) return false;
  return [
    'data', 'data/chrome-profile',
    'home', 'home/crd',
    'home/crd/.config',
    'home/crd/.config/chrome-remote-desktop',
    'home/crd/.chrome-remote-desktop-session'
  ].includes(normalized) ||
    normalized.startsWith('data/chrome-profile/') ||
    normalized.startsWith('home/crd/.config/chrome-remote-desktop/');
}

async function runTar(args, maxBuffer) {
  await execFileAsync('tar', args, {
    timeout: 180000,
    maxBuffer: maxBuffer || 4 * 1024 * 1024
  });
}

function objectKey(name) { return PREFIX + '/' + name; }
async function readManifest() {
  const file = path.join(os.tmpdir(), 'profile-manifest-' + process.pid + '.json');
  try {
    if (!(await getFile(objectKey('manifest.json'), file))) return null;
    const value = JSON.parse(await fsp.readFile(file, 'utf8'));
    if (value && value.version === 1 &&
        ['a', 'b'].includes(value.active) &&
        (value.previous === null || ['a', 'b'].includes(value.previous))) return value;
    return null;
  } finally { await fsp.rm(file, { force: true }).catch(() => {}); }
}

async function extractArchive(archivePath) {
  const listed = await execFileAsync('tar', ['-tzf', archivePath], {
    timeout: 30000, maxBuffer: 20 * 1024 * 1024
  });
  const entries = String(listed.stdout || '').split(/\r?\n/).filter(Boolean);
  if (!entries.length || !entries.every(allowedArchivePath)) throw new Error('הגיבוי כולל נתיב לא צפוי; השחזור נעצר');
  await runTar(['-xzf', archivePath, '-C', '/', '--no-same-owner', '--no-same-permissions']);
  const crdConfig = path.join(CRD_HOME, '.config', 'chrome-remote-desktop');
  if (fs.existsSync(crdConfig)) {
    await execFileAsync('chown', ['-R', '10001:10001', crdConfig], { timeout: 15000 });
  }
  await fsp.mkdir(PROFILE, { recursive: true });
}

async function restore() {
  if (!enabled) {
    state.lastError = 'חסרות הגדרות אחסון R2 או מפתח הצפנה';
    console.log('[אחסון] גיבוי פרופיל בענן אינו מוגדר; הדפדפן משתמש באחסון הזמני של Render');
    return false;
  }
  const manifest = await readManifest();
  if (!manifest) {
    console.log('[אחסון] לא נמצא גיבוי קודם ב-R2; תישמר נקודת גיבוי לאחר שינוי בפרופיל');
    return false;
  }
  const candidates = [manifest.active, manifest.previous].filter((v, i, a) => v && a.indexOf(v) === i);
  for (const slot of candidates) {
    const enc = path.join(os.tmpdir(), 'profile-' + slot + '-' + process.pid + '.enc');
    const archive = path.join(os.tmpdir(), 'profile-' + slot + '-' + process.pid + '.tar.gz');
    try {
      if (!(await getFile(objectKey('slot-' + slot + '.enc'), enc))) continue;
      await decryptFile(enc, archive);
      await extractArchive(archive);
      state.restored = true;
      state.lastRestore = new Date().toISOString();
      lastFingerprint = await fingerprint();
      console.log('[אחסון] פרופיל הדפדפן שוחזר מגיבוי מוצפן (' + slot + ')');
      return true;
    } catch (error) {
      state.lastError = String(error && error.message || error).slice(0, 180);
      console.error('[אחסון] שחזור גיבוי נכשל; מנסה גיבוי קודם אם קיים');
    } finally {
      await fsp.rm(enc, { force: true }).catch(() => {});
      await fsp.rm(archive, { force: true }).catch(() => {});
    }
  }
  return false;
}

async function save() {
  if (!enabled) return false;
  const run = busy.then(async () => {
    const before = await fingerprint();
    if (lastFingerprint && before === lastFingerprint) return false;

    const archive = path.join(os.tmpdir(), 'profile-' + process.pid + '-' + crypto.randomBytes(5).toString('hex') + '.tar.gz');
    const encrypted = archive + '.enc';
    try {
      const entries = [path.relative('/', PROFILE)];
      for (const p of [
        path.join(CRD_HOME, '.config', 'chrome-remote-desktop'),
        path.join(CRD_HOME, '.chrome-remote-desktop-session')
      ]) if (fs.existsSync(p)) entries.push(path.relative('/', p));

      const excludes = [
        '--exclude=Cache', '--exclude=Code Cache', '--exclude=GPUCache',
        '--exclude=GrShaderCache', '--exclude=ShaderCache', '--exclude=DawnCache',
        '--exclude=Crashpad', '--exclude=SingletonLock', '--exclude=SingletonCookie',
        '--exclude=SingletonSocket', '--exclude=DevToolsActivePort', '--exclude=*.shm'
      ];
      await runTar(['-czf', archive, '-C', '/', ...excludes, ...entries]);
      const after = await fingerprint();
      if (before !== after) {
        state.lastError = 'הפרופיל השתנה בזמן הגיבוי; מנסה שוב במחזור הבא';
        return false;
      }
      await encryptFile(archive, encrypted);
      const manifest = await readManifest().catch(() => null);
      const next = manifest?.active === 'a' ? 'b' : 'a';
      const previous = manifest?.active || null;
      await putFile(objectKey('slot-' + next + '.enc'), encrypted);
      const nextManifest = {
        version: 1, active: next, previous,
        updatedAt: new Date().toISOString()
      };
      const manifestFile = path.join(os.tmpdir(), 'profile-manifest-write-' + process.pid + '.json');
      try {
        await fsp.writeFile(manifestFile, JSON.stringify(nextManifest), { mode: 0o600 });
        const size = (await fsp.stat(manifestFile)).size;
        const hash = sha256(await fsp.readFile(manifestFile));
        const body = fs.createReadStream(manifestFile);
        await r2Request('PUT', objectKey('manifest.json'), hash, body, size);
      } finally { await fsp.rm(manifestFile, { force: true }).catch(() => {}); }
      lastFingerprint = after;
      state.lastBackup = nextManifest.updatedAt;
      state.lastError = '';
      console.log('[אחסון] גיבוי מוצפן לפרופיל נשמר ב-R2 (' + next + ')');
      return true;
    } catch (error) {
      state.lastError = String(error && error.message || error).slice(0, 180);
      console.error('[אחסון] שמירת גיבוי נכשלה: ' + state.lastError);
      return false;
    } finally {
      await fsp.rm(archive, { force: true }).catch(() => {});
      await fsp.rm(encrypted, { force: true }).catch(() => {});
    }
  });
  busy = run.catch(() => {});
  return run;
}

function start() {
  if (!enabled || timer) return;
  const minutes = Math.max(5, Math.min(60, Number.parseInt(process.env.PROFILE_BACKUP_INTERVAL_MIN || '10', 10) || 10));
  timer = setInterval(() => {
    save().catch(error => {
      state.lastError = String(error && error.message || error).slice(0, 180);
    });
  }, minutes * 60000);
  timer.unref();
  setTimeout(() => save().catch(() => {}), 90000).unref();
  console.log('[אחסון] גיבוי פרופיל מוצפן ב-R2 פעיל; בדיקה כל ' + minutes + ' דקות');
}

function status() {
  return {
    enabled,
    restored: state.restored,
    lastRestore: state.lastRestore,
    lastBackup: state.lastBackup,
    lastError: state.lastError
  };
}

module.exports = { restore, save, start, status };
