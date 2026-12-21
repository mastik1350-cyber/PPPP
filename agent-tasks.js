'use strict';

// Durable background tasks for the legacy Render service.
// Tasks live in Google Tasks so they survive process restarts and call disconnects.
const PREFIX = 'KAV_AGENT_TASK_V1:';
const TASKS = 'https://tasks.googleapis.com/tasks/v1';
const GMAIL = 'https://gmail.googleapis.com/gmail/v1';

function b64url(s) { return Buffer.from(s).toString('base64url'); }
function parseTask(t) {
  const d = String(t.notes || '');
  const i = d.indexOf(PREFIX);
  if (i < 0) return null;
  try { return JSON.parse(d.slice(i + PREFIX.length)); } catch { return null; }
}
function clean(t) {
  const x = parseTask(t);
  if (!x) return null;
  return { id: t.id, title: t.title, kind: x.kind, dueAt: x.dueAt, status: x.status, email: x.email || '', phone: x.phone || '', campaignId: x.campaignId || '' };
}
module.exports = function createAgentTasks({ getToken, getScopes, getEmail, newsRss, pollMs, sendPhoneCall }) {
  let timer = null, busy = false, started = false;
  async function request(path, options={}) {
    const token = await getToken();
    const r = await fetch(TASKS + path, { ...options, headers: { Authorization: 'Bearer ' + token, ...(options.headers || {}) }, signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('Google Tasks API ' + r.status + ': ' + JSON.stringify(j).slice(0,250));
    return j;
  }
  async function listRaw() {
    const j = await request('/users/@me/lists/@default/tasks?showCompleted=true&maxResults=100');
    return j.items || [];
  }
  async function save(t, meta) {
    const notes = PREFIX + JSON.stringify(meta);
    return request('/users/@me/lists/@default/tasks/' + encodeURIComponent(t.id), {
      method: 'PATCH', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ notes })
    });
  }
  async function sendMail(to, subject, body) {
    const token = await getToken();
    const from = getEmail();
    if (!to) to = from;
    if (!to) throw new Error('No destination email is available');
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
  async function create({kind, title, dueAt, email, query}) {
    if (!['reminder_email','daily_news_email','phone_call'].includes(kind)) throw new Error('Unsupported task type');
    if (kind === 'phone_call') { const p=String(arguments[0]?.phone||'').replace(/[\\s()-]/g,''); if(!/^\\+?\\d{9,15}$/.test(p)) throw new Error('Invalid phone number'); if(!String(arguments[0]?.message||'').trim()) throw new Error('Phone call message is required'); }
    const when = new Date(dueAt);
    if (!Number.isFinite(when.getTime())) throw new Error('Invalid due date');
    const input = arguments[0] || {};
    const phone = String(input.phone || '').replace(/[\\s()-]/g,'');
    const message = String(input.message || '').replace(/\\s+/g,' ').trim().slice(0,1200);
    if (kind === 'phone_call' && (!/^\\+?\\d{9,15}$/.test(phone) || !message)) throw new Error('phone_call requires a valid phone and message');
    const meta = {v:1,kind,dueAt:when.toISOString(),email:email||'',query:query||'',phone,message,status:'pending',createdAt:new Date().toISOString(),attempts:0};
    const token = await getToken();
    const r = await fetch(TASKS + '/users/@me/lists/@default/tasks', {method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({title:String(title|| (kind==='daily_news_email'?'עדכון חדשות יומי':'תזכורת'),).slice(0,150),notes:PREFIX+JSON.stringify(meta),due:when.toISOString() }),signal:AbortSignal.timeout(20000)});
    const j=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error('Google Tasks create '+r.status+': '+JSON.stringify(j).slice(0,250));
    return clean(j);
  }
  async function list() { return (await listRaw()).map(clean).filter(Boolean); }
  async function cancel(id) {
    const token=await getToken();
    const r=await fetch(TASKS+'/users/@me/lists/@default/tasks/'+encodeURIComponent(id),{method:'DELETE',headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(15000)});
    if(!r.ok && r.status!==204) throw new Error('Google Tasks delete '+r.status);
    return {ok:true};
  }
  async function fetchNews(query) {
    const url = newsRss || 'https://news.google.com/rss?hl=he&gl=IL&ceid=IL:he';
    const r=await fetch(url,{signal:AbortSignal.timeout(20000)});
    if(!r.ok) throw new Error('News feed HTTP '+r.status);
    const xml=await r.text();
    const items=[...xml.matchAll(/<item>[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?<link>([\s\S]*?)<\/link>[\s\S]*?<\/item>/gi)].slice(0,12);
    const decode=s=>String(s||'').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&apos;/g,"'");
    return items.map((m,i)=>(i+1)+'. '+decode(m[1])+'\n'+decode(m[2])).join('\n\n') || 'לא נמצאו כותרות בעדכון.';
  }
  async function tick() {
    if(busy) return; busy=true;
    try {
      const now=Date.now(), tasks=await listRaw();
      for(const t of tasks) {
        const m=parseTask(t); if(!m || !['pending','running'].includes(m.status) || new Date(m.dueAt).getTime()>now) continue;
        if(m.status==='running' && m.startedAt && now-Date.parse(m.startedAt)<5*60*1000) continue;
        m.status='running'; m.startedAt=new Date().toISOString(); m.attempts=(m.attempts||0)+1;
        await save(t,m);
        try {
          if (m.kind === 'phone_call') {
            if (typeof sendPhoneCall !== 'function') throw new Error('Phone calling is not configured');
            const result = await sendPhoneCall(m.phone, m.message);
            m.campaignId = result.campaignId || '';
            m.status = 'completed';
          } else {
            const body=m.kind==='daily_news_email' ? await fetchNews(m.query) : ('תזכורת שביקשת: '+t.title);
            await sendMail(m.email, m.kind==='daily_news_email'?'עדכון חדשות יומי':'תזכורת', body);
            if(m.kind==='daily_news_email') { m.status='pending'; m.dueAt=new Date(now+86400000).toISOString(); m.attempts=0; m.startedAt=''; }
            else m.status='completed';
          }
          await save(t,m);
        } catch(e) {
          m.status=m.attempts>=3?'failed':'pending'; m.startedAt='';
          m.dueAt=new Date(now+5*60*1000).toISOString();
          await save(t,m).catch(()=>{});
          console.error('[agent-tasks] task failed:',e.message);
        }
      }
    } catch(e) { console.error('[agent-tasks] poll failed:',e.message); }
    finally { busy=false; }
  }
  function start() {
    if(started) return;
    const scopes=getScopes(), root='https://www.googleapis.com/auth/';
    if(!scopes.includes(root+'tasks') || (!scopes.includes(root+'gmail.send') && !scopes.includes('https://mail.google.com/'))) {
      console.log('[agent-tasks] disabled: requires Google Tasks and Gmail send scopes'); return;
    }
    started=true; timer=setInterval(tick,Math.max(15000,Number(pollMs)||30000)); timer.unref?.(); tick();
    console.log('[agent-tasks] scheduler started');
  }
  return {create,list,cancel,start};
};
