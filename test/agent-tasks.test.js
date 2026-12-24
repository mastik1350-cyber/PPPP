'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const createAgentTasks = require('../agent-tasks');

test('creates and submits a confirmed outbound call as a durable task', async () => {
  const originalFetch = global.fetch;
  let stored = null;
  let callCount = 0;
  let callStartedResolve;
  const callStarted = new Promise(resolve => { callStartedResolve = resolve; });
  global.fetch = async (url, options = {}) => {
    const u = String(url), method = options.method || 'GET';
    if (method === 'POST' && u.endsWith('/users/@me/lists/@default/tasks')) {
      const body = JSON.parse(options.body);
      stored = { id: 'task-1', title: body.title, notes: body.notes, due: body.due };
      return new Response(JSON.stringify(stored), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (method === 'GET' && u.includes('/users/@me/lists/@default/tasks?')) {
      return new Response(JSON.stringify({ items: stored ? [stored] : [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (method === 'PATCH' && u.includes('/users/@me/lists/@default/tasks/task-1')) {
      stored.notes = JSON.parse(options.body).notes;
      return new Response(JSON.stringify(stored), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error('Unexpected mocked fetch: ' + method + ' ' + u);
  };
  try {
    const tasks = createAgentTasks({
      getToken: async () => 'test-token',
      getScopes: () => ['https://www.googleapis.com/auth/tasks'],
      getEmail: () => '',
      pollMs: 60000,
      sendPhoneCall: async (phone, message) => {
        callCount++;
        assert.equal(phone, '0501234567');
        assert.equal(message, 'בדיקת מערכת');
        callStartedResolve();
        return { campaignId: 'campaign-test-1' };
      },
      getCampaignStatus: async () => ({ campaign: { campaignStatus: 'RUNNING', pendingEntries: 1, activeEntries: 0, bridgedEntries: 0 } })
    });
    await assert.rejects(
      tasks.create({ kind: 'phone_call', dueAt: new Date().toISOString(), phone: '0501234567', message: 'בדיקת מערכת' }),
      /Explicit user confirmation/
    );
    await tasks.create({
      kind: 'phone_call', dueAt: new Date(Date.now() - 1000).toISOString(),
      phone: '0501234567', message: 'בדיקת מערכת', confirmedByUser: true
    });
    tasks.start();
    await Promise.race([
      callStarted,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Call submission timed out in test')), 3000))
    ]);
    for (let i = 0; i < 30 && !String(stored.notes).includes('"status":"submitted"'); i++) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(callCount, 1);
    assert.match(stored.notes, /"campaignId":"campaign-test-1"/);
    assert.match(stored.notes, /"status":"submitted"/);
  } finally {
    global.fetch = originalFetch;
  }
});


test('refuses to delete a Google Task that is not owned by this agent', async () => {
  const originalFetch = global.fetch;
  let deleteCalled = false;
  global.fetch = async (url, options = {}) => {
    const u = String(url), method = options.method || 'GET';
    if (method === 'GET' && u.includes('/users/@me/lists/@default/tasks?')) {
      return new Response(JSON.stringify({ items: [{ id: 'unrelated-task', title: 'User task', notes: 'ordinary notes' }] }), { status: 200 });
    }
    if (method === 'DELETE') deleteCalled = true;
    throw new Error('Unexpected mocked fetch: ' + method + ' ' + u);
  };
  try {
    const tasks = createAgentTasks({
      getToken: async () => 'test-token',
      getScopes: () => ['https://www.googleapis.com/auth/tasks'],
      getEmail: () => ''
    });
    await assert.rejects(tasks.cancel('unrelated-task'), /Managed task not found/);
    assert.equal(deleteCalled, false);
  } finally {
    global.fetch = originalFetch;
  }
});


test('sends an answered tzintuk, records a reply, and emails the WAV attachment', async () => {
  const originalFetch = global.fetch;
  let stored = null, sentTzintuk = 0, sentMail = 0;
  global.fetch = async (url, options = {}) => {
    const u=String(url), method=options.method||'GET';
    if (method==='POST' && u.endsWith('/users/@me/lists/@default/tasks')) {
      const body=JSON.parse(options.body);
      stored={id:'voice-task-1',title:body.title,notes:body.notes,due:body.due};
      return new Response(JSON.stringify(stored),{status:200,headers:{'content-type':'application/json'}});
    }
    if (method==='GET' && u.includes('/users/@me/lists/@default/tasks?')) {
      return new Response(JSON.stringify({items:stored?[stored]:[]}),{status:200,headers:{'content-type':'application/json'}});
    }
    if (method==='PATCH' && u.includes('/users/@me/lists/@default/tasks/voice-task-1')) {
      stored.notes=JSON.parse(options.body).notes;
      return new Response(JSON.stringify(stored),{status:200,headers:{'content-type':'application/json'}});
    }
    if (method==='POST' && u.endsWith('/users/me/messages/send')) {
      sentMail++;
      assert.ok(JSON.parse(options.body).raw);
      return new Response(JSON.stringify({id:'mail-1'}),{status:200,headers:{'content-type':'application/json'}});
    }
    throw new Error('Unexpected mocked fetch: '+method+' '+u);
  };
  try {
    const tasks=createAgentTasks({
      getToken:async()=>'test-token',
      getScopes:()=>['https://www.googleapis.com/auth/tasks','https://www.googleapis.com/auth/gmail.send'],
      getEmail:()=>'owner@example.com',
      pollMs:60000,
      sendTzintuk:async(phone,message)=>{
        sentTzintuk++;
        assert.equal(phone,'0501234567');
        assert.equal(message,'לקנות חלה וגבינה');
        return {responseStatus:'OK',callsCount:1,biling:0.1};
      }
    });
    await tasks.create({
      kind:'phone_tzintuk',dueAt:new Date(Date.now()-1000).toISOString(),
      phone:'0501234567',message:'לקנות חלה וגבינה',confirmedByUser:true
    });
    tasks.start();
    for(let i=0;i<50 && !String(stored.notes).includes('"status":"waiting_answer"');i++) await new Promise(r=>setTimeout(r,20));
    assert.equal(sentTzintuk,1);
    assert.match(stored.notes,/"status":"waiting_answer"/);
    const incoming=await tasks.takeVoiceTask('0501234567');
    assert.equal(incoming.id,'voice-task-1');
    await tasks.completeVoiceReply(incoming.id,Buffer.alloc(3200,1));
    assert.equal(sentMail,1);
    assert.match(stored.notes,/"status":"completed"/);
  } finally {
    global.fetch=originalFetch;
  }
});
