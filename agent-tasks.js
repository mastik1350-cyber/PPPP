'use strict';

// Durable background tasks. Task details are encrypted locally, then stored in this
// repository's dedicated data branch. Voice recordings remain in Yemot storage.
const PREFIX = 'KAV_AGENT_TASK_V1:';
const GMAIL = 'https://gmail.googleapis.com/gmail/v1';
const GITHUB_API = String(process.env.GITHUB_API_BASE || 'https://api.github.com').replace(/\/+$/, '');
const GITHUB_REPO = String(process.env.GITHUB_TASKS_REPO || 'mastik1350-cyber/PPPP').trim();
const GITHUB_BRANCH = String(process.env.GITHUB_TASKS_BRANCH || 'agent-task-data').trim();
const GITHUB_PATH = String(process.env.GITHUB_TASKS_PATH || 'data/agent-tasks.enc.json').trim().replace(/^\/+|\/+$/g, '');
const GITHUB_TOKEN = String(process.env.GITHUB_TASKS_TOKEN || '').trim();
function b64url(s) { return Buffer.from(s).toString('base64url'); }
const ENCRYPTION_SECRET = String(process.env.GITHUB_TASKS_ENCRYPTION_KEY || '').trim();

function parseTask(t) {
  const d = String(t.notes || '');
  const i = d.indexOf(PREFIX);
  if (i < 0) return null;
  try { return JSON.parse(d.slice(i + PREFIX.length)); } catch { return null; }
}
function clean(t) {
  const x = parseTask(t);
  if (!x) return null;
  return { id: t.id, title: t.title, kind: x.kind, dueAt: x.dueAt, status: x.status, repeat: x.repeat || '', email: x.email || '', phone: x.phone || '', campaignId: x.campaignId || '', lastError: x.lastError || '', delivery: x.delivery || null, finishedAt: x.finishedAt || '' };
}
function storageReady() {
  return !!GITHUB_TOKEN && ENCRYPTION_SECRET.length >= 32 &&
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(GITHUB_REPO) &&
    !!GITHUB_BRANCH && !!GITHUB_PATH;
}
function encryptionKey() {
  if (ENCRYPTION_SECRET.length < 32) throw new Error('GitHub task storage requires GITHUB_TASKS_ENCRYPTION_KEY (at least 32 characters)');
  return require('crypto').createHash('sha256').update(ENCRYPTION_SECRET, 'utf8').digest();
}
function encryptStore(value) {
  const crypto = require('crypto');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return JSON.stringify({
    version: 1,
    algorithm: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64')
  });
}
function decryptStore(value) {
  const crypto = require('crypto');
  let envelope;
  try { envelope = JSON.parse(value); } catch { throw new Error('GitHub task storage file is not valid encrypted JSON'); }
  if (!envelope || envelope.version !== 1 || envelope.algorithm !== 'aes-256-gcm' ||
      !envelope.iv || !envelope.tag || !envelope.ciphertext) {
    throw new Error('GitHub task storage format is unsupported');
  }
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(envelope.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
      decipher.final()
    ]).toString('utf8');
  } catch {
    throw new Error('Could not decrypt GitHub task data; check GITHUB_TASKS_ENCRYPTION_KEY');
  }
}
module.exports = function createAgentTasks({ getToken, getScopes, getEmail, newsRss, pollMs, sendPhoneCall, sendTzintuk, getCampaignStatus, sendOwnerTzintuk, storeVoiceReply, ownerPhone }) {
  let timer = null, busy = false, started = false;
  let writeQueue = Promise.resolve();

  function githubFileUrl() {
    const file = GITHUB_PATH.split('/').map(encodeURIComponent).join('/');
    return GITHUB_API + '/repos/' + GITHUB_REPO + '/contents/' + file + '?ref=' + encodeURIComponent(GITHUB_BRANCH);
  }
  function githubHeaders(json) {
    return {
      Authorization: 'Bearer ' + GITHUB_TOKEN,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(json ? { 'Content-Type': 'application/json' } : {})
    };
  }
  async function readStore() {
    if (!storageReady()) throw new Error('GitHub task storage is not configured; set GITHUB_TASKS_TOKEN and GITHUB_TASKS_ENCRYPTION_KEY');
    const r = await fetch(githubFileUrl(), { headers: githubHeaders(false), signal: AbortSignal.timeout(15000) });
    if (r.status === 404) return { tasks: [], sha: null };
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('GitHub task storage read ' + r.status + ': ' + JSON.stringify(j).slice(0, 220));
    const encrypted = Buffer.from(String(j.content || '').replace(/\s/g, ''), 'base64').toString('utf8');
    const data = JSON.parse(decryptStore(encrypted));
    if (!data || data.version !== 1 || !Array.isArray(data.tasks)) throw new Error('GitHub task data has an invalid structure');
    return { tasks: data.tasks, sha: j.sha || null };
  }
  async function mutateStore(mutator) {
    const run = async () => {
      if (!storageReady()) throw new Error('GitHub task storage is not configured; set GITHUB_TASKS_TOKEN and GITHUB_TASKS_ENCRYPTION_KEY');
      for (let attempt = 0; attempt < 5; attempt++) {
        const current = await readStore();
        const tasks = current.tasks.map(t => ({ ...t }));
        const result = mutator(tasks);
        const plaintext = JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), tasks });
        const content = Buffer.from(encryptStore(plaintext), 'utf8').toString('base64');
        const body = { message: 'Update encrypted agent task data', content, branch: GITHUB_BRANCH };
        if (current.sha) body.sha = current.sha;
        const r = await fetch(githubFileUrl(), {
          method: 'PUT',
          headers: githubHeaders(true),
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(20000)
        });
        if (r.status === 409 || r.status === 422) continue;
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error('GitHub task storage write ' + r.status + ': ' + JSON.stringify(j).slice(0, 220));
        return result;
      }
      throw new Error('GitHub task storage was updated concurrently; please retry');
    };
    const operation = writeQueue.then(run, run);
    writeQueue = operation.then(() => undefined, () => undefined);
    return operation;
  }
  async function listRaw() {
    return (await readStore()).tasks;
  }
  async function save(t, meta) {
    return mutateStore(tasks => {
      const target = tasks.find(x => String(x.id) === String(t.id));
      if (!target) throw new Error('Managed task not found in GitHub storage');
      target.notes = PREFIX + JSON.stringify(meta);
    });
  }
  async function sendMail(to, subject, body) {
    const token = await getToken();
    const from = getEmail();
    if (!to) to = from;
    if (!to) throw new Error('No destination email is available');
    to = String(to).trim();
    if (/[\\r\\n]/.test(to) || !/^[^\\s@<>]+@[^\\s@<>]+\\.[^\\s@<>]+$/.test(to)) throw new Error('A valid destination email address is required');
    const raw = [
      'To: ' + to,
      'Subject: =?UTF-8?B?' + Buffer.from(subject).toString('base64') + '?=',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(body).toString('base64')
    ].join('\r\n');
    const r = await fetch(GMAIL + '/users/me/messages/send', { method:'POST', headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'}, body:JSON.stringify({raw:b64url(raw)}), signal:AbortSignal.timeout(20000) });
    const j = await r.json().catch(()=>({}));
    if (!r.ok) throw new Error('Gmail send API ' + r.status + ': ' + JSON.stringify(j).slice(0,250));
    return j;
  }
  async function create({kind, title, dueAt, email, query, phone, message, confirmedByUser, repeat}) {
    if (!['reminder_email','daily_news_email','phone_call','phone_tzintuk'].includes(kind)) throw new Error('Unsupported task type');
    if (kind === 'phone_call') throw new Error('Direct outbound phone calls are disabled to keep this system free; use a free-list phone_tzintuk');
    const scopes = getScopes() || [];
    const root = 'https://www.googleapis.com/auth/';
    if (['reminder_email','daily_news_email'].includes(kind) && !scopes.includes(root+'gmail.send') && !scopes.includes('https://mail.google.com/')) throw new Error('Gmail send permission is required for email tasks');
    if (kind === 'phone_tzintuk' && typeof sendTzintuk !== 'function') throw new Error('Yemot free-list tzintuk is not configured');
    if (kind === 'phone_tzintuk' && typeof sendOwnerTzintuk !== 'function') throw new Error('Owner free-list tzintuk is not configured');
    if (kind === 'phone_tzintuk' && typeof storeVoiceReply !== 'function') throw new Error('Durable Yemot voice storage is not configured');
    const when = new Date(dueAt);
    if (!Number.isFinite(when.getTime())) throw new Error('Invalid due date');
    phone = String(phone || '').replace(/[\s()-]/g,'');
    message = String(message || '').replace(/\s+/g,' ').trim().slice(0,1200);
    if (kind === 'phone_tzintuk' && (!/^0[2-9]\d{7,8}$/.test(phone) || !message)) throw new Error(kind+' requires an Israeli local-format phone number and message');
    if (kind === 'phone_tzintuk' && confirmedByUser !== true) throw new Error('Explicit user confirmation is required before scheduling an outbound call');
    repeat = repeat === 'daily' ? 'daily' : '';
    const isSelf = !!String(ownerPhone || '').replace(/\D/g,'') && String(ownerPhone).replace(/\D/g,'') === phone.replace(/\D/g,'');
    const meta = {v:1,kind,dueAt:when.toISOString(),email:email||getEmail()||'',query:query||'',phone,message,status:'pending',repeat,isSelf,seriesId:repeat==='daily'?require('crypto').randomBytes(10).toString('hex'):'',createdAt:new Date().toISOString(),attempts:0};
    const task = {
      id: require('crypto').randomUUID(),
      title: String(title || (kind==='daily_news_email'?'עדכון חדשות יומי':'תזכורת')).slice(0,150),
      notes: PREFIX + JSON.stringify(meta),
      due: when.toISOString()
    };
    await mutateStore(tasks => { tasks.push(task); });
    return clean(task);
  }
  async function list() { return (await listRaw()).map(clean).filter(Boolean); }
  async function cancel(id) {
    const taskId = String(id || '').trim();
    if (!taskId) throw new Error('Task ID is required');
    const all = await listRaw();
    const owned = all.find(t => t.id === taskId && parseTask(t));
    if (!owned) throw new Error('Managed task not found');
    const meta = parseTask(owned);
    const targetIds = meta.seriesId ? all.filter(t => {
      const x=parseTask(t);
      return x && x.seriesId===meta.seriesId && ['pending','waiting_answer','owner_reply_pending','recipient_reply_pending','owner_notification_failed','recipient_notification_failed'].includes(x.status);
    }).map(t=>t.id) : [owned.id];
    await mutateStore(tasks => {
      const remove = new Set(targetIds.map(String));
      for (let i=tasks.length-1;i>=0;i--) if (remove.has(String(tasks[i].id))) tasks.splice(i,1);
    });
    return {ok:true,cancelled:targetIds.length,series:!!meta.seriesId};
  }
  function jerusalemNextDay(iso) {
    const fmt = new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Jerusalem',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
    const parts = date => Object.fromEntries(fmt.formatToParts(date).filter(p=>p.type!=='literal').map(p=>[p.type,Number(p.value)]));
    const p=parts(new Date(iso));
    const wall=Date.UTC(p.year,p.month-1,p.day+1,p.hour,p.minute,p.second);
    let utc=wall;
    for(let i=0;i<3;i++){ const q=parts(new Date(utc)); const represented=Date.UTC(q.year,q.month-1,q.day,q.hour,q.minute,q.second); utc=wall-(represented-utc); }
    return new Date(utc);
  }
  async function createNextDaily(task, meta) {
    const due = jerusalemNextDay(meta.dueAt);
    const next = { ...meta, dueAt: due.toISOString(), status: 'pending', attempts: 0, createdAt: new Date().toISOString(), startedAt: '', submittedAt: '', finishedAt: '', campaignId: '', lastError: '', callPhase: '', recipientReplyFile: '', ownerReplyFile: '', recipientTranscriptFile: '', ownerTranscriptFile: '', replyReceivedAt: '', ownerNotifiedAt: '', recipientNotifiedAt: '' };
    await mutateStore(tasks => {
      tasks.push({
        id: require('crypto').randomUUID(),
        title: task.title,
        notes: PREFIX + JSON.stringify(next),
        due: due.toISOString()
      });
    });
  }
  async function fetchNews(query) {
    const url = newsRss || 'https://news.google.com/rss?hl=he&gl=IL&ceid=IL:he';
    const r=await fetch(url,{signal:AbortSignal.timeout(20000)});
    if(!r.ok) throw new Error('News feed HTTP '+r.status);
    const xml=await r.text();
    const items=[...xml.matchAll(/<item>[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?<link>([\s\S]*?)<\/link>[\s\S]*?<\/item>/gi)].slice(0,12);
    const decode=s=>String(s||'').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&apos;/g,"'");
    const parsed = items.map(m => ({ title: decode(m[1]), link: decode(m[2]) }));
    const terms = String(query || '').toLocaleLowerCase('he').split(/\\s+/).filter(Boolean);
    const filtered = terms.length ? parsed.filter(item => terms.every(term => item.title.toLocaleLowerCase('he').includes(term))) : parsed;
    return filtered.map((m,i)=>(i+1)+'. '+m.title+'\\n'+m.link).join('\\n\\n') || (terms.length ? 'לא נמצאו כותרות התואמות לנושא שביקשת.' : 'לא נמצאו כותרות בעדכון.');
  }
  async function tick() {
    if(busy) return; busy=true;
    try {
      const now=Date.now(), tasks=await listRaw();
      for(const task of tasks) {
        const m=parseTask(task);
        if (m && m.kind==='phone_tzintuk' && ['in_call','recipient_in_call','owner_in_call'].includes(m.status)) {
          if (m.answeredAt && now-Date.parse(m.answeredAt) >= 10*60*1000) {
            if (m.status === 'owner_in_call') m.status = 'owner_reply_pending';
            else if (m.status === 'recipient_in_call' && m.callPhase === 'followup') m.status = 'recipient_reply_pending';
            else m.status = 'waiting_answer';
            m.answeredAt=''; m.lastError='Call ended before the voice reply was submitted';
            await save(task,m);
          }
          continue;
        }
        if(!m || !['pending','running','submitting','submitted'].includes(m.status)) continue;
        if (m.status === 'submitting') {
          if (m.startedAt && now-Date.parse(m.startedAt) >= 5*60*1000) {
            m.status = 'needs_review';
            m.lastError = 'The service restarted during call submission; check Yemot before retrying to avoid a duplicate call.';
            await save(task,m);
          }
          continue;
        }
        if (m.status === 'submitted') {
          if (!m.campaignId || typeof getCampaignStatus !== 'function') {
            m.status = 'needs_review';
            m.lastError = 'Campaign accepted but status tracking is unavailable';
            await save(task,m);
            continue;
          }
          try {
            const status = await getCampaignStatus(m.campaignId);
            const c = status.campaign || status;
            const pending = Number(c.pendingEntries || 0) + Number(c.activeEntries || 0) + Number(c.bridgedEntries || 0);
            const failed = Number(c.failedEntries || 0);
            const done = Number(c.doneEntries || 0);
            if (pending > 0 || String(c.campaignStatus || '').toUpperCase() === 'RUNNING') {
              m.lastCheckedAt = new Date().toISOString();
            } else if (failed > 0 && done === 0) {
              m.status = 'failed';
              m.lastError = 'Yemot reports failed recipients: ' + failed;
              m.finishedAt = new Date().toISOString();
            } else {
              m.status = 'completed';
              m.finishedAt = new Date().toISOString();
              m.delivery = { done, failed };
            }
            await save(task,m);
          } catch(e) {
            m.lastError = String(e.message || e).slice(0,240);
            m.lastCheckedAt = new Date().toISOString();
            await save(task,m).catch(()=>{});
          }
          continue;
        }
        if (new Date(m.dueAt).getTime()>now) continue;
        if(m.status==='running' && m.startedAt && now-Date.parse(m.startedAt)<5*60*1000) continue;
        m.status = ['phone_call','phone_tzintuk'].includes(m.kind) ? 'submitting' : 'running';
        m.startedAt=new Date().toISOString(); m.attempts=(m.attempts||0)+1;
        await save(task,m);
        try {
          if (m.kind === 'phone_call' || m.kind === 'phone_tzintuk') {
            if (m.kind === 'phone_call') throw new Error('Direct outbound phone calls are disabled to preserve free-only delivery');
            if (m.kind === 'phone_tzintuk' && typeof sendTzintuk !== 'function') throw new Error('Yemot tzintuk is not configured');
            // A call submission is never blindly retried: a network timeout may occur after Yemot accepted it.
            // Store "submitted" as soon as an unambiguous campaign ID is returned, then poll status separately.
            const result = m.kind === 'phone_tzintuk' ? await sendTzintuk(m.phone, m.message) : await sendPhoneCall(m.phone, m.message);
            if (m.kind === 'phone_tzintuk') {
              if (!result || result.responseStatus !== 'OK') throw new Error('Yemot did not confirm the tzintuk request');
              m.status = 'waiting_answer';
              m.tzintuk = { callsCount: result.callsCount ?? null, billing: result.biling ?? result.billing ?? null };
              m.submittedAt = new Date().toISOString();
              if (m.repeat === 'daily') await createNextDaily(task, m);
            } else if (!result || !result.campaignId) {
              m.status = 'needs_review';
              m.lastError = 'Yemot response did not include a campaign ID; automatic retry was suppressed to avoid a duplicate call';
            } else {
              m.campaignId = result.campaignId;
              m.status = 'submitted';
              m.submittedAt = new Date().toISOString();
            }
          } else {
            const body=m.kind==='daily_news_email' ? await fetchNews(m.query) : ('תזכורת שביקשת: '+task.title);
            await sendMail(m.email, m.kind==='daily_news_email'?'עדכון חדשות יומי':'תזכורת', body);
            if(m.kind==='daily_news_email') { m.status='pending'; m.dueAt=new Date(now+86400000).toISOString(); m.attempts=0; m.startedAt=''; }
            else { m.status='completed'; m.finishedAt=new Date().toISOString(); }
          }
          await save(task,m);
        } catch(e) {
          m.lastError = String(e.message || e).slice(0,240);
          if (['phone_call','phone_tzintuk'].includes(m.kind)) {
            m.status = 'needs_review';
            m.startedAt = '';
          } else {
            m.status=m.attempts>=3?'failed':'pending';
            m.startedAt='';
            m.dueAt=new Date(now+5*60*1000).toISOString();
          }
          await save(task,m).catch(()=>{});
          console.error('[agent-tasks] task failed:',e.message);
        }
      }
    } catch(e) { console.error('[agent-tasks] poll failed:',e.message); }
    finally { busy=false; }
  }
  async function takeVoiceTask(phone) {
    const normalized = String(phone || '').replace(/\D/g,'');
    if (!normalized) return null;
    const tasks = await listRaw();
    const task = tasks.find(t => {
      const m=parseTask(t);
      return m && m.kind==='phone_tzintuk' &&
        ['waiting_answer','recipient_reply_pending'].includes(m.status) &&
        String(m.phone||'').replace(/\D/g,'')===normalized;
    });
    if (!task) return null;
    const meta=parseTask(task);
    const phase = meta.isSelf ? 'self' : (meta.status === 'recipient_reply_pending' ? 'followup' : 'initial');
    meta.status='recipient_in_call'; meta.callPhase=phase; meta.answeredAt=new Date().toISOString();
    await save(task,meta);
    return { id:task.id, title:task.title, message:meta.message, ownerReplyFile:phase==='followup' ? meta.ownerReplyFile : '', phase };
  }

  async function takeOwnerVoiceReply(phone) {
    const normalized = String(phone || '').replace(/\D/g,'');
    const owner = String(ownerPhone || '').replace(/\D/g,'');
    if (!normalized || !owner || normalized !== owner) return null;
    const tasks = await listRaw();
    const task = tasks.find(t => {
      const m=parseTask(t);
      return m && m.kind==='phone_tzintuk' && m.status==='owner_reply_pending' && m.recipientReplyFile;
    });
    if (!task) return null;
    const meta=parseTask(task);
    meta.status='owner_in_call'; meta.answeredAt=new Date().toISOString();
    await save(task,meta);
    return { id:task.id, title:task.title, replyFile:meta.recipientReplyFile, phone:meta.phone };
  }

  async function storedVoiceFile(id, audio, speaker) {
    if (!Buffer.isBuffer(audio) || audio.length < 1000) throw new Error('The recorded reply is empty or invalid');
    const result = await storeVoiceReply(String(id), audio, speaker);
    const name = typeof result === 'string' ? result : result && result.name;
    const transcriptName = typeof result === 'object' && result ? String(result.transcriptName || '') : '';
    const isSafeName = value => !!value && !/[\\/\n\r]/.test(String(value));
    if (!isSafeName(name) || (transcriptName && !isSafeName(transcriptName))) throw new Error('Voice storage did not return safe Yemot file names');
    return { name: String(name), transcriptName };
  }

  async function completeVoiceReply(id, audio) {
    const task=(await listRaw()).find(t=>t.id===String(id||''));
    if(!task) throw new Error('Voice reminder task not found');
    const meta=parseTask(task);
    if(!meta || meta.kind!=='phone_tzintuk' || meta.status!=='recipient_in_call') throw new Error('Recipient voice reply is not expected');
    const stored = await storedVoiceFile(id, audio, 'recipient');
    meta.recipientReplyFile=stored.name;
    meta.recipientTranscriptFile=stored.transcriptName;
    meta.ownerReplyFile='';
    meta.ownerTranscriptFile='';
    meta.status='owner_reply_pending';
    meta.callPhase='';
    meta.answeredAt='';
    meta.replyReceivedAt=new Date().toISOString();
    meta.lastError='';
    await save(task,meta);
    try {
      await sendOwnerTzintuk('התקבלה עבורך הודעה קולית חדשה. חזור לקו כדי לשמוע אותה ולהשיב.');
      meta.ownerNotifiedAt=new Date().toISOString();
      await save(task,meta);
    } catch(e) {
      meta.status='owner_notification_failed';
      meta.lastError=String(e.message||e).slice(0,240);
      await save(task,meta);
      throw e;
    }
    return {ok:true,file:stored.name,transcriptFile:stored.transcriptName};
  }

  async function completeOwnerVoiceReply(id, audio) {
    const task=(await listRaw()).find(t=>t.id===String(id||''));
    if(!task) throw new Error('Voice reminder task not found');
    const meta=parseTask(task);
    if(!meta || meta.kind!=='phone_tzintuk' || meta.status!=='owner_in_call') throw new Error('Owner voice reply is not expected');
    const stored = await storedVoiceFile(id, audio, 'owner');
    meta.ownerReplyFile=stored.name;
    meta.ownerTranscriptFile=stored.transcriptName;
    meta.status='recipient_reply_pending';
    meta.callPhase='';
    meta.answeredAt='';
    meta.lastError='';
    await save(task,meta);
    try {
      await sendTzintuk(meta.phone,'יש לך הודעה קולית חדשה. חזור לקו כדי לשמוע אותה ולהשיב.');
      meta.recipientNotifiedAt=new Date().toISOString();
      await save(task,meta);
    } catch(e) {
      meta.status='recipient_notification_failed';
      meta.lastError=String(e.message||e).slice(0,240);
      await save(task,meta);
      throw e;
    }
    return {ok:true,file:stored.name,transcriptFile:stored.transcriptName};
  }

  async function skipVoiceReply(id) {
    const task=(await listRaw()).find(t=>t.id===String(id||''));
    if(!task) throw new Error('Voice reminder task not found');
    const meta=parseTask(task);
    if(!meta || meta.kind!=='phone_tzintuk' || meta.status!=='recipient_in_call') throw new Error('Recipient voice reply is not expected');
    meta.status='completed'; meta.finishedAt=new Date().toISOString(); meta.delivery={recorded:false,skipped:true};
    meta.answeredAt=''; meta.callPhase='';
    await save(task,meta);
    return {ok:true};
  }

  async function skipOwnerVoiceReply(id) {
    const task=(await listRaw()).find(t=>t.id===String(id||''));
    if(!task) throw new Error('Voice reminder task not found');
    const meta=parseTask(task);
    if(!meta || meta.kind!=='phone_tzintuk' || meta.status!=='owner_in_call') throw new Error('Owner voice reply is not expected');
    meta.status='completed'; meta.finishedAt=new Date().toISOString(); meta.delivery={recorded:false,ownerSkipped:true};
    meta.answeredAt='';
    await save(task,meta);
    return {ok:true};
  }
  function start() {
    if(started) return;
    if (!storageReady()) {
      console.log('[agent-tasks] disabled: requires GITHUB_TASKS_TOKEN and GITHUB_TASKS_ENCRYPTION_KEY');
      return;
    }
    started=true;
    const initialize = async () => {
      try {
        // Create the encrypted data file once, which verifies GitHub token write permission
        // before the scheduler claims to be ready.
        await mutateStore(() => {});
        timer=setInterval(tick,Math.max(15000,Number(pollMs)||30000));
        timer.unref?.();
        console.log('[agent-tasks] GitHub encrypted storage connected; write access verified');
        console.log('[agent-tasks] scheduler started');
        await tick();
      } catch(e) {
        started=false;
        console.error('[agent-tasks] GitHub storage initialization failed:', String(e.message||e).slice(0,240));
        timer=setTimeout(start,60000);
        timer.unref?.();
      }
    };
    initialize();
  }
  return {create,list,cancel,start,takeVoiceTask,takeOwnerVoiceReply,completeVoiceReply,completeOwnerVoiceReply,skipVoiceReply,skipOwnerVoiceReply};
};
