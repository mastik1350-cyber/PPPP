// Durable background tasks stored in Google Tasks, so they survive Render restarts
// and do not depend on a local persistent disk.
'use strict';

const { GMAIL_API, needScope } = require('./core');
const { RAW_TOKEN, YM } = require('../core/config');
const { TOKEN, http } = require('../yemot/client');
const TASKS_API = process.env.TASKS_API_URL || 'https://tasks.googleapis.com/tasks/v1/';
const TASK_LIST = '@default';
const PREFIX = 'KAV_AI_AGENT_TASK_V1:';
const POLL_MS = Math.max(15000, Number(process.env.AGENT_TASK_POLL_MS) || 30000);
const MAX_ATTEMPTS = 3;
let running = false;
let timer = null;

function metadata(task) {
  const notes = String(task.notes || '');
  if (!notes.startsWith(PREFIX)) return null;
  try {
    return JSON.parse(notes.slice(PREFIX.length));
  } catch (e) {
    return null;
  }
}
function taskNotes(meta) {
  return PREFIX + JSON.stringify(meta);
}
function dueDate(iso) {
  return new Date(iso).toISOString().slice(0, 10) + 'T00:00:00.000Z';
}
function validEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
function makeId() {
  return Date.now().toString(36) + '-' + require('crypto').randomBytes(4).toString('hex');
}
async function getAgentTasks(core) {
  const missing = needScope('משימות רקע', ['tasks']);
  if (missing) throw new Error(missing.tell_user || 'Google Tasks permission is missing');
  const url = TASKS_API + 'lists/' + encodeURIComponent(TASK_LIST) + '/tasks?showCompleted=true&showHidden=true&maxResults=100';
  const result = await core.gJson('agent task list', url, Date.now() + 20000);
  return (result.items || []).map(task => ({ task, meta: metadata(task) })).filter(x => x.meta);
}
async function saveTask(core, taskId, meta, status) {
  const body = { notes: taskNotes(meta), status: status || 'needsAction' };
  if (status !== 'completed') body.due = dueDate(meta.runAt);
  await core.gJsonReq(
    'agent task update',
    'PATCH',
    TASKS_API + 'lists/' + encodeURIComponent(TASK_LIST) + '/tasks/' + encodeURIComponent(taskId),
    body,
    Date.now() + 20000
  );
}
async function createTask(args, core) {
  const missing = needScope('משימות רקע', ['tasks']);
  if (missing) return missing;
  const kind = String(args.kind || '').trim();
  if (!['reminder', 'daily_news', 'phone_call'].includes(kind))
    return { error: 'kind must be reminder, daily_news or phone_call' };
  if (kind !== 'phone_call') {
    const mailPermission = needScope('שליחת התראות במייל', ['gmail.send', 'mail.google.com']);
    if (mailPermission) return mailPermission;
  }
  const runAtDate = new Date(args.run_at);
  if (!Number.isFinite(runAtDate.getTime()) || runAtDate.getTime() < Date.now() + 15000)
    return { error: 'run_at must be a future date/time (ISO 8601)' };
  const title = String(args.title || (kind === 'daily_news' ? 'סיכום חדשות יומי' : kind === 'phone_call' ? 'שיחת טלפון מתוזמנת' : '')).replace(/[\r\n]+/g, ' ').trim().slice(0, 180);
  if (!title) return { error: 'missing title' };
  const email = String(args.email || '').trim();
  if (kind !== 'phone_call' && email && !validEmail(email)) return { error: 'email is invalid' };
  const phone = String(args.phone || '').replace(/[\s()-]/g, '');
  const message = String(args.message || '').replace(/\s+/g, ' ').trim().slice(0, 1200);
  if (kind === 'phone_call') {
    if (!/^0[2-9]\d{7,8}$/.test(phone)) return { error: 'phone_call requires an Israeli local-format phone number, for example 0501234567' };
    if (!message) return { error: 'phone_call requires the exact message to read aloud' };
    if (args.confirmed_by_user !== true) return { error: 'Ask the caller to confirm the exact phone number and message first; create the call only after an explicit yes.' };
    if (!RAW_TOKEN) return { error: 'Yemot credentials are not configured for outbound calls' };
  }
  const meta = {
    id: makeId(), kind, title, notes: String(args.notes || '').slice(0, 1000),
    runAt: runAtDate.toISOString(), repeat: kind === 'daily_news' ? 'daily' : 'once',
    email, phone, message, status: 'scheduled', attempts: 0, createdAt: new Date().toISOString()
  };
  const body = { title: '[Kav AI] ' + title, notes: taskNotes(meta), due: dueDate(meta.runAt), status: 'needsAction' };
  const result = await core.gJsonReq(
    'agent task create',
    'POST',
    TASKS_API + 'lists/' + encodeURIComponent(TASK_LIST) + '/tasks',
    body,
    Date.now() + 25000
  );
  return { created: true, id: result.id, kind: meta.kind, title: meta.title, run_at: meta.runAt, repeat: meta.repeat, storage: 'Google Tasks' };
}
async function listTasks(core) {
  const entries = await getAgentTasks(core);
  return entries
    .filter(x => x.meta.status !== 'cancelled')
    .sort((a, b) => new Date(a.meta.runAt) - new Date(b.meta.runAt))
    .slice(0, 30)
    .map(({ task, meta }) => ({
      id: task.id, kind: meta.kind, title: meta.title, run_at: meta.runAt,
      repeat: meta.repeat, status: meta.status, attempts: meta.attempts || 0,
      ...(meta.phone ? { phone: meta.phone } : {}),
      ...(meta.campaignId ? { campaign_id: meta.campaignId } : {}),
      ...(meta.lastError ? { last_error: meta.lastError } : {})
    }));
}
async function cancelTask(id, core) {
  const entries = await getAgentTasks(core);
  const found = entries.find(x => x.task.id === String(id) || x.meta.id === String(id));
  if (!found || ['cancelled', 'completed', 'failed'].includes(found.meta.status))
    return { error: 'task not found or is no longer active' };
  if (found.meta.kind === 'phone_call' && ['submitting', 'submitted', 'needs_review'].includes(found.meta.status))
    return { error: 'the call may already have been submitted to Yemot; check the campaign status before treating it as cancelled' };
  found.meta.status = 'cancelled';
  found.meta.updatedAt = new Date().toISOString();
  await saveTask(core, found.task.id, found.meta, 'completed');
  return { cancelled: true, id: found.task.id, title: found.meta.title };
}
async function submitPhoneCall(phone, message) {
  const normalized = String(phone || '').replace(/[\\s()-]/g, '');
  if (!/^0[2-9]\\d{7,8}$/.test(normalized)) throw new Error('Use an Israeli phone number in local format, for example 0501234567');
  const text = String(message || '').replace(/\\s+/g, ' ').trim().slice(0, 1200);
  if (!text) throw new Error('Phone call message is empty');
  if (!RAW_TOKEN) throw new Error('Yemot credentials are not configured');
  const params = new URLSearchParams();
  params.set('token', String(TOKEN));
  params.set('ttsMode', '1');
  params.set('phones', JSON.stringify({ [normalized]: { text } }));
  const response = await http(YM + 'RunCampaign?' + params.toString(), { method: 'GET' }, 30000);
  const raw = await response.text();
  let result = {};
  try { result = JSON.parse(raw); } catch {}
  if (!response.ok || (result.responseStatus && result.responseStatus !== 'OK')) {
    throw new Error('Yemot RunCampaign failed: ' + (result.message || result.responseMessage || raw).slice(0, 220));
  }
  if (!result.campaignId) throw new Error('Yemot did not return a campaignId');
  return { campaignId: result.campaignId, phone: normalized };
}
async function getCampaignStatus(campaignId) {
  if (!RAW_TOKEN) throw new Error('Yemot credentials are not configured');
  const params = new URLSearchParams({ token: String(TOKEN), campaignId: String(campaignId), entries: 'all' });
  const response = await http(YM + 'GetCampaignStatus?' + params.toString(), { method: 'GET' }, 20000);
  const raw = await response.text();
  let result = {};
  try { result = JSON.parse(raw); } catch {}
  if (!response.ok || (result.responseStatus && result.responseStatus !== 'OK')) {
    throw new Error('Yemot GetCampaignStatus failed: ' + (result.message || result.responseMessage || raw).slice(0, 220));
  }
  return result;
}
async function sendEmail(core, to, subject, body) {
  if (!to) {
    const profile = await core.gJson('gmail profile', GMAIL_API + 'profile', Date.now() + 20000);
    to = profile.emailAddress;
  }
  if (!to || !validEmail(to)) throw new Error('Gmail profile did not return a valid email address');
  subject = String(subject || '').replace(/[\r\n]+/g, ' ').slice(0, 180);
  const encode = s => /^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + Buffer.from(s, 'utf8').toString('base64') + '?=';
  const mime = [
    'To: ' + to, 'Subject: ' + encode(subject), 'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    Buffer.from(body, 'utf8').toString('base64')
  ].join('\r\n');
  const raw = Buffer.from(mime).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  await core.gJsonReq('agent scheduled email', 'POST', GMAIL_API + 'messages/send', { raw }, Date.now() + 30000);
  return to;
}
function parseRss(xml) {
  const items = [];
  const re = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = re.exec(xml)) && items.length < 12) {
    const part = match[1];
    const get = tag => {
      const found = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)<\\/' + tag + '>', 'i').exec(part);
      return found
        ? found[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ')
            .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
            .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim()
        : '';
    };
    const title = get('title');
    if (title) items.push({ title, description: get('description').slice(0, 350), link: get('link') });
  }
  return items;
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
    const source = items.map((x, i) => (i + 1) + '. ' + x.title + (x.description ? ' — ' + x.description : '') + (x.link ? ' (' + x.link + ')' : '')).join('\n');
    const summary = await deps.summarizeText(
      source,
      'סכם את הכותרות הבאות לתקציר חדשות יומי בעברית, בצורה עניינית ומאוזנת. ציין שאין מדובר בסקירה מלאה. התייחס רק למידע שמופיע בכותרות ובתיאורים, ואל תוסיף פרטים שאינם מופיעים בהם.',
      Date.now() + 45000
    );
    const recipient = await sendEmail(
      deps.core, task.email, 'סיכום החדשות היומי',
      summary + '\n\nכותרות ומקורות:\n' + items.map((x, i) => (i + 1) + '. ' + x.title + (x.link ? '\n' + x.link : '')).join('\n\n')
    );
    return 'daily news email sent to ' + recipient;
  }
  throw new Error('unsupported task kind');
}
async function tick(deps) {
  if (running) return;
  running = true;
  try {
    const entries = await getAgentTasks(deps.core);
    const now = Date.now();
    for (const entry of entries) {
      const { task, meta } = entry;
      if (meta.status === 'submitting') {
        if (meta.startedAt && now - new Date(meta.startedAt).getTime() >= 5 * 60000) {
          meta.status = 'needs_review';
          meta.lastError = 'The service restarted during call submission. Check Yemot campaign history before retrying to avoid a duplicate call.';
          await saveTask(deps.core, task.id, meta);
        }
        continue;
      }
      if (meta.status === 'submitted') {
        const checkStatus = deps.getCampaignStatus || getCampaignStatus;
        if (!meta.campaignId || typeof checkStatus !== 'function') {
          meta.status = 'needs_review';
          meta.lastError = 'The call was submitted but campaign status tracking is unavailable.';
          await saveTask(deps.core, task.id, meta);
          continue;
        }
        try {
          const status = await checkStatus(meta.campaignId);
          const campaign = status.campaign || status;
          const pending = Number(campaign.pendingEntries || 0) + Number(campaign.activeEntries || 0) + Number(campaign.bridgedEntries || 0);
          const failed = Number(campaign.failedEntries || 0);
          const done = Number(campaign.doneEntries || 0);
          if (pending > 0 || String(campaign.campaignStatus || '').toUpperCase() === 'RUNNING') {
            meta.lastCheckedAt = new Date().toISOString();
          } else if (failed > 0 && done === 0) {
            meta.status = 'failed';
            meta.lastError = 'Yemot reports failed recipients: ' + failed;
            meta.finishedAt = new Date().toISOString();
          } else {
            meta.status = 'completed';
            meta.finishedAt = new Date().toISOString();
            meta.delivery = { done, failed };
          }
          await saveTask(deps.core, task.id, meta, meta.status === 'completed' || meta.status === 'failed' ? 'completed' : undefined);
        } catch (e) {
          meta.lastError = String(e.message || e).slice(0, 240);
          meta.lastCheckedAt = new Date().toISOString();
          await saveTask(deps.core, task.id, meta).catch(() => {});
        }
        continue;
      }
      if (meta.status === 'running' && now - new Date(meta.startedAt || 0).getTime() > 5 * 60000) {
        meta.status = 'scheduled';
        meta.runAt = new Date(now + 10000).toISOString();
        await saveTask(deps.core, task.id, meta);
      }
      if (meta.status !== 'scheduled' || new Date(meta.runAt).getTime() > now) continue;

      meta.status = meta.kind === 'phone_call' ? 'submitting' : 'running';
      meta.startedAt = new Date().toISOString();
      await saveTask(deps.core, task.id, meta);
      try {
        if (meta.kind === 'phone_call') {
          const sendCall = deps.sendPhoneCall || submitPhoneCall;
          const result = await sendCall(meta.phone, meta.message);
          if (!result || !result.campaignId) {
            meta.status = 'needs_review';
            meta.lastError = 'Yemot response did not include a campaign ID; automatic retry was suppressed to avoid duplicate calls.';
          } else {
            meta.campaignId = result.campaignId;
            meta.status = 'submitted';
            meta.submittedAt = new Date().toISOString();
          }
        } else {
          meta.lastResult = await execute(meta, deps);
          meta.attempts = 0;
          delete meta.lastError;
          if (meta.repeat === 'daily') {
            const next = new Date(meta.runAt);
            do { next.setUTCDate(next.getUTCDate() + 1); } while (next.getTime() <= Date.now());
            meta.runAt = next.toISOString();
            meta.status = 'scheduled';
            meta.startedAt = '';
          } else {
            meta.status = 'completed';
            meta.finishedAt = new Date().toISOString();
          }
        }
        await saveTask(deps.core, task.id, meta, meta.status === 'completed' ? 'completed' : undefined);
      } catch (e) {
        meta.lastError = String(e.message || e).slice(0, 240);
        if (meta.kind === 'phone_call') {
          // A timeout can happen after Yemot accepted the campaign. Never retry an ambiguous call automatically.
          meta.status = 'needs_review';
          meta.startedAt = '';
        } else {
          meta.attempts = (meta.attempts || 0) + 1;
          if (meta.attempts >= MAX_ATTEMPTS) {
            meta.status = 'failed';
            await saveTask(deps.core, task.id, meta, 'completed');
          } else {
            meta.status = 'scheduled';
            meta.runAt = new Date(Date.now() + 5 * 60000).toISOString();
            meta.startedAt = '';
            await saveTask(deps.core, task.id, meta);
          }
          console.error('[agent-tasks] failed', task.id, meta.lastError);
          continue;
        }
        await saveTask(deps.core, task.id, meta);
        console.error('[agent-tasks] call needs review:', task.id, meta.lastError);
      }
    }
  } catch (e) {
    console.error('[agent-tasks] scheduler error:', e.message);
  } finally {
    running = false;
  }
}
function start(deps) {
  if (timer) return;
  console.log('[agent-tasks] scheduler started; durable store=Google Tasks');
  tick(deps);
  timer = setInterval(() => tick(deps), POLL_MS);
  if (timer.unref) timer.unref();
}
module.exports = { cancelTask, createTask, listTasks, start, tick };
