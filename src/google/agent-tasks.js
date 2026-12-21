// Durable background tasks for the personal voice agent.
// Tasks are stored on the Render persistent disk and survive process restarts.
'use strict';

const fs = require('fs');
const path = require('path');
const { GMAIL_API } = require('./core');

const STORE = process.env.AGENT_TASK_STORE || (fs.existsSync('/data') ? '/data/agent-tasks.json' : path.join(process.cwd(), 'data', 'agent-tasks.json'));
const POLL_MS = Math.max(10000, Number(process.env.AGENT_TASK_POLL_MS) || 30000);
const MAX_ATTEMPTS = 3;
let running = false;
let timer = null;

function ensureStore() {
  fs.mkdirSync(path.dirname(STORE), { recursive: true });
  if (!fs.existsSync(STORE)) fs.writeFileSync(STORE, JSON.stringify({ version: 1, tasks: [] }, null, 2), { mode: 0o600 });
}
function readStore() {
  ensureStore();
  try {
    const value = JSON.parse(fs.readFileSync(STORE, 'utf8'));
    const tasks = Array.isArray(value.tasks) ? value.tasks : [];
    let recovered = false;
    for (const task of tasks) {
      if (task.status === 'running' && Date.now() - new Date(task.startedAt || 0).getTime() > 5 * 60000) {
        task.status = 'scheduled';
        task.runAt = new Date(Date.now() + 10000).toISOString();
        recovered = true;
      }
    }
    if (recovered) writeStore({ version: 1, tasks });
    return { version: 1, tasks };
  } catch (e) {
    console.error('[agent-tasks] store unreadable:', e.message);
    return { version: 1, tasks: [] };
  }
}
function writeStore(value) {
  ensureStore();
  const tmp = STORE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, STORE);
}
function isoDate(value) {
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d.toISOString() : '';
}
function makeId() {
  return Date.now().toString(36) + '-' + require('crypto').randomBytes(4).toString('hex');
}
function createTask(args) {
  const kind = String(args.kind || '').trim();
  if (!['reminder', 'daily_news'].includes(kind)) return { error: 'kind must be reminder or daily_news' };
  const runAt = isoDate(args.run_at);
  if (!runAt || new Date(runAt).getTime() < Date.now() + 15000) return { error: 'run_at must be a future date/time (ISO 8601)' };
  const title = String(args.title || (kind === 'daily_news' ? 'סיכום חדשות יומי' : '')).replace(/[\\r\\n]+/g, ' ').trim().slice(0, 180);
  if (!title) return { error: 'missing title' };
  const email = String(args.email || '').trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'email is invalid' };
  const task = {
    id: makeId(), kind, title, notes: String(args.notes || '').slice(0, 1000),
    runAt, repeat: kind === 'daily_news' ? 'daily' : 'once',
    email, status: 'scheduled', attempts: 0, createdAt: new Date().toISOString()
  };
  const db = readStore();
  db.tasks.push(task);
  writeStore(db);
  return { created: true, id: task.id, kind: task.kind, title: task.title, run_at: task.runAt, repeat: task.repeat };
}
function listTasks() {
  return readStore().tasks.filter(t => !['cancelled'].includes(t.status))
    .sort((a,b) => new Date(a.runAt) - new Date(b.runAt))
    .slice(0, 30)
    .map(({id,kind,title,runAt,repeat,status,attempts,lastError}) => ({id,kind,title,run_at:runAt,repeat,status,attempts,...(lastError?{last_error:lastError}:{})}));
}
function cancelTask(id) {
  const db = readStore();
  const task = db.tasks.find(t => t.id === String(id));
  if (!task || task.status === 'cancelled') return { error: 'task not found or already cancelled' };
  task.status = 'cancelled';
  task.updatedAt = new Date().toISOString();
  writeStore(db);
  return { cancelled: true, id: task.id, title: task.title };
}
function parseRss(xml) {
  const items = [];
  const re = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = re.exec(xml)) && items.length < 12) {
    const part = m[1];
    const get = tag => {
      const x = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)<\\/' + tag + '>', 'i').exec(part);
      return x ? x[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/\s+/g,' ').trim() : '';
    };
    const title = get('title'), description = get('description'), link = get('link');
    if (title) items.push({ title, description: description.slice(0, 350), link });
  }
  return items;
}
async function sendEmail(core, to, subject, body) {
  if (!to) {
    const profile = await core.gJson('gmail profile', GMAIL_API + 'profile', Date.now() + 20000);
    to = profile.emailAddress;
  }
  if (!to) throw new Error('Gmail profile did not return an email address');
  const encode = s => /^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + Buffer.from(s, 'utf8').toString('base64') + '?=';
  const mime = ['To: ' + to, 'Subject: ' + encode(subject), 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', Buffer.from(body, 'utf8').toString('base64')].join('\r\n');
  const raw = Buffer.from(mime).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  await core.gJsonReq('agent scheduled email', 'POST', GMAIL_API + 'messages/send', { raw }, Date.now() + 30000);
  return to;
}
async function execute(task, deps) {
  if (task.kind === 'reminder') {
    const recipient = await sendEmail(deps.core, task.email, 'תזכורת: ' + task.title, [task.title, task.notes].filter(Boolean).join('\n\n'));
    return 'reminder email sent to ' + recipient;
  }
  if (task.kind === 'daily_news') {
    const url = process.env.AGENT_NEWS_RSS || 'https://news.google.com/rss?hl=he&gl=IL&ceid=IL:he';
    const response = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'KavAI-Agent/1.0' } });
    if (!response.ok) throw new Error('news feed HTTP ' + response.status);
    const items = parseRss(await response.text());
    if (!items.length) throw new Error('news feed returned no headlines');
    const source = items.map((x,i) => (i+1)+'. '+x.title+(x.description?' — '+x.description:'')+(x.link?' ('+x.link+')':'')).join('\n');
    const summary = await deps.summarizeText(source, 'סכם את הכותרות הבאות לתקציר חדשות יומי בעברית, בצורה עניינית ומאוזנת. ציין שאין מדובר בסקירה מלאה. התייחס רק למידע שמופיע בכותרות ובתיאורים, ואל תוסיף פרטים שאינם מופיעים בהם.', Date.now()+45000);
    const recipient = await sendEmail(deps.core, task.email, 'סיכום החדשות היומי', summary + '\n\nכותרות ומקורות:\n' + items.map((x,i)=>(i+1)+'. '+x.title+(x.link?'\n'+x.link:'')).join('\n\n'));
    return 'daily news email sent to ' + recipient;
  }
  throw new Error('unsupported task kind');
}
async function tick(deps) {
  if (running) return;
  running = true;
  try {
    const db = readStore();
    const now = Date.now();
    const due = db.tasks.filter(t => t.status === 'scheduled' && new Date(t.runAt).getTime() <= now).slice(0, 3);
    for (const task of due) {
      task.status = 'running';
      task.startedAt = new Date().toISOString();
      writeStore(db);
      try {
        const result = await execute(task, deps);
        task.lastResult = result;
        task.attempts = (task.attempts || 0) + 1;
        if (task.repeat === 'daily') {
          const next = new Date(task.runAt);
          do { next.setUTCDate(next.getUTCDate() + 1); } while (next.getTime() <= Date.now());
          task.runAt = next.toISOString();
          task.status = 'scheduled';
          task.attempts = 0;
        } else task.status = 'completed';
        delete task.lastError;
        console.log('[agent-tasks] completed', task.id, task.kind);
      } catch (e) {
        task.attempts = (task.attempts || 0) + 1;
        task.lastError = String(e.message || e).slice(0, 240);
        if (task.attempts >= MAX_ATTEMPTS) task.status = 'failed';
        else {
          task.status = 'scheduled';
          task.runAt = new Date(Date.now() + 5 * 60000).toISOString();
        }
        console.error('[agent-tasks] failed', task.id, task.lastError);
      }
      task.updatedAt = new Date().toISOString();
      writeStore(db);
    }
  } catch (e) {
    console.error('[agent-tasks] scheduler error:', e.message);
  } finally {
    running = false;
  }
}
function start(deps) {
  if (timer) return;
  ensureStore();
  console.log('[agent-tasks] scheduler started; store=' + STORE);
  tick(deps);
  timer = setInterval(() => tick(deps), POLL_MS);
  if (timer.unref) timer.unref();
}
module.exports = { cancelTask, createTask, listTasks, start };
