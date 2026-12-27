'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const createAgentTasks = require('../agent-tasks');

test('blocks direct phone calls to preserve free-only delivery', async () => {
  let callCount = 0;
  const tasks = createAgentTasks({
    getToken: async () => 'test-token',
    getScopes: () => ['https://www.googleapis.com/auth/tasks'],
    getEmail: () => '',
    sendPhoneCall: async () => { callCount++; return { campaignId: 'should-not-run' }; }
  });
  await assert.rejects(
    tasks.create({
      kind: 'phone_call',
      dueAt: new Date().toISOString(),
      phone: '0501234567',
      message: 'בדיקת מערכת',
      confirmedByUser: true
    }),
    /disabled to keep this system free/
  );
  assert.equal(callCount, 0);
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


test('uses free-list tzintuks for two-way recorded voice replies without Gmail', async () => {
  const originalFetch = global.fetch;
  let stored = null, sentTzintuks = 0, ownerNotices = 0, storedAudio = 0;
  const ownerPhone = '0521111111';
  const recipientPhone = '0501234567';
  global.fetch = async (url, options = {}) => {
    const u=String(url), method=options.method||'GET';
    if (method==='POST' && u.endsWith('/users/@me/lists/@default/tasks')) {
      const body=JSON.parse(options.body);
      stored={id:'voice-task-free-1',title:body.title,notes:body.notes,due:body.due};
      return new Response(JSON.stringify(stored),{status:200,headers:{'content-type':'application/json'}});
    }
    if (method==='GET' && u.includes('/users/@me/lists/@default/tasks?')) {
      return new Response(JSON.stringify({items:stored?[stored]:[]}),{status:200,headers:{'content-type':'application/json'}});
    }
    if (method==='PATCH' && u.includes('/users/@me/lists/@default/tasks/voice-task-free-1')) {
      stored.notes=JSON.parse(options.body).notes;
      return new Response(JSON.stringify(stored),{status:200,headers:{'content-type':'application/json'}});
    }
    throw new Error('Unexpected mocked fetch: '+method+' '+u);
  };
  try {
    const tasks=createAgentTasks({
      getToken:async()=>'test-token',
      // No Gmail scope: voice replies are saved to Yemot storage, not emailed.
      getScopes:()=>['https://www.googleapis.com/auth/tasks'],
      getEmail:()=>'',
      pollMs:60000,
      ownerPhone,
      sendTzintuk:async(phone,message)=>{
        sentTzintuks++;
        assert.equal(phone,recipientPhone);
        assert.ok(message);
        return {responseStatus:'OK',callsCount:1,billing:0};
      },
      sendOwnerTzintuk:async message=>{
        ownerNotices++;
        assert.ok(message);
        return {responseStatus:'OK',callsCount:1,billing:0};
      },
      storeVoiceReply:async(taskId,audio,speaker)=>{
        storedAudio++;
        assert.equal(taskId,'voice-task-free-1');
        assert.ok(Buffer.isBuffer(audio));
        return speaker+'_file_'+storedAudio;
      }
    });
    await tasks.create({
      kind:'phone_tzintuk',
      dueAt:new Date(Date.now()-1000).toISOString(),
      phone:recipientPhone,
      message:'לקנות חלה וגבינה',
      confirmedByUser:true
    });
    tasks.start();
    for(let i=0;i<100 && (!stored || !String(stored.notes).includes('"status":"waiting_answer"'));i++) {
      await new Promise(r=>setTimeout(r,20));
    }
    assert.ok(stored);
    assert.equal(sentTzintuks,1);
    assert.match(stored.notes,/"status":"waiting_answer"/);

    const incoming=await tasks.takeVoiceTask(recipientPhone);
    assert.equal(incoming.phase,'initial');
    await tasks.completeVoiceReply(incoming.id,Buffer.alloc(3200,1));
    assert.equal(ownerNotices,1);
    assert.match(stored.notes,/"status":"owner_reply_pending"/);

    const ownerReply=await tasks.takeOwnerVoiceReply(ownerPhone);
    assert.equal(ownerReply.replyFile,'recipient_file_1');
    await tasks.completeOwnerVoiceReply(ownerReply.id,Buffer.alloc(3200,2));
    assert.equal(sentTzintuks,2);
    assert.match(stored.notes,/"status":"recipient_reply_pending"/);

    const recipientFollowup=await tasks.takeVoiceTask(recipientPhone);
    assert.equal(recipientFollowup.phase,'followup');
    assert.equal(recipientFollowup.ownerReplyFile,'owner_file_2');
    await tasks.completeVoiceReply(recipientFollowup.id,Buffer.alloc(3200,3));
    assert.equal(ownerNotices,2);
    assert.equal(storedAudio,3);
    assert.match(stored.notes,/"status":"owner_reply_pending"/);
  } finally {
    global.fetch=originalFetch;
  }
});


test('treats a phone tzintuk to the owner as a self reminder', async () => {
  const originalFetch=global.fetch;
  let stored=null, sent=0;
  global.fetch=async(url,options={})=>{
    const u=String(url),method=options.method||'GET';
    if(method==='POST'&&u.endsWith('/users/@me/lists/@default/tasks')){
      const body=JSON.parse(options.body);
      stored={id:'self-task-1',title:body.title,notes:body.notes,due:body.due};
      return new Response(JSON.stringify(stored),{status:200});
    }
    if(method==='GET'&&u.includes('/users/@me/lists/@default/tasks?')){
      return new Response(JSON.stringify({items:stored?[stored]:[]}),{status:200});
    }
    if(method==='PATCH'&&u.includes('/users/@me/lists/@default/tasks/self-task-1')){
      stored.notes=JSON.parse(options.body).notes;
      return new Response(JSON.stringify(stored),{status:200});
    }
    throw new Error('Unexpected mocked fetch: '+method+' '+u);
  };
  try{
    const ownerPhone='0521111111';
    const tasks=createAgentTasks({
      getToken:async()=>'test-token',
      getScopes:()=>['https://www.googleapis.com/auth/tasks'],
      getEmail:()=>'',
      ownerPhone,
      sendTzintuk:async(phone)=>{sent++;assert.equal(phone,ownerPhone);return {responseStatus:'OK'};},
      sendOwnerTzintuk:async()=>({responseStatus:'OK'}),
      storeVoiceReply:async()=> 'unused'
    });
    await tasks.create({
      kind:'phone_tzintuk',
      dueAt:new Date(Date.now()-1000).toISOString(),
      phone:ownerPhone,
      message:'בדיקת תזכורת לעצמי',
      confirmedByUser:true
    });
    tasks.start();
    for(let i=0;i<100&&(!stored||!String(stored.notes).includes('"status":"waiting_answer"'));i++) await new Promise(r=>setTimeout(r,20));
    assert.equal(sent,1);
    const self=await tasks.takeVoiceTask(ownerPhone);
    assert.equal(self.phase,'self');
    await tasks.skipVoiceReply(self.id);
    assert.match(stored.notes,/"status":"completed"/);
    assert.equal(String(stored.notes).includes('"status":"owner_reply_pending"'),false);
  }finally{
    global.fetch=originalFetch;
  }
});
