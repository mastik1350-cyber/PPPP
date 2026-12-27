'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.GITHUB_TASKS_TOKEN = 'test-github-token';
process.env.GITHUB_TASKS_ENCRYPTION_KEY = 'unit-test-secret-that-is-at-least-32-characters-long';
process.env.GITHUB_TASKS_REPO = 'test-owner/test-repo';
process.env.GITHUB_TASKS_BRANCH = 'agent-task-data';
process.env.GITHUB_TASKS_PATH = 'private/tasks.enc.json';
const createAgentTasks = require('../agent-tasks');

async function withGitHubStore(fn) {
  const envNames = ['GITHUB_TASKS_TOKEN','GITHUB_TASKS_ENCRYPTION_KEY','GITHUB_TASKS_REPO','GITHUB_TASKS_BRANCH','GITHUB_TASKS_PATH'];
  const oldEnv = Object.fromEntries(envNames.map(k => [k, process.env[k]]));
  Object.assign(process.env, {
    GITHUB_TASKS_TOKEN: 'test-github-token',
    GITHUB_TASKS_ENCRYPTION_KEY: 'unit-test-secret-that-is-at-least-32-characters-long',
    GITHUB_TASKS_REPO: 'test-owner/test-repo',
    GITHUB_TASKS_BRANCH: 'agent-task-data',
    GITHUB_TASKS_PATH: 'private/tasks.enc.json'
  });
  const originalFetch = global.fetch;
  let file = null;
  let sha = null;
  let version = 0;
  global.fetch = async (url, options = {}) => {
    const u = String(url);
    if (!u.startsWith('https://api.github.com/repos/test-owner/test-repo/contents/')) {
      throw new Error('Unexpected mocked fetch: ' + (options.method || 'GET') + ' ' + u);
    }
    const method = options.method || 'GET';
    if (method === 'GET') {
      if (!file) return new Response(JSON.stringify({message:'Not Found'}), {status:404});
      return new Response(JSON.stringify({sha, content:Buffer.from(file,'utf8').toString('base64'), encoding:'base64'}), {status:200});
    }
    if (method === 'PUT') {
      const body = JSON.parse(options.body);
      assert.equal(body.branch, 'agent-task-data');
      if (sha && body.sha !== sha) return new Response(JSON.stringify({message:'SHA mismatch'}), {status:409});
      if (!sha && body.sha) return new Response(JSON.stringify({message:'Unexpected SHA'}), {status:409});
      file = Buffer.from(body.content,'base64').toString('utf8');
      sha = 'test-sha-' + (++version);
      return new Response(JSON.stringify({content:{path:'private/tasks.enc.json',sha},commit:{sha:'commit-'+version}}), {status:200});
    }
    throw new Error('Unexpected mocked GitHub method: ' + method);
  };
  try {
    await fn({
      getStoredCiphertext: () => file,
      getStoredSha: () => sha
    });
  } finally {
    global.fetch = originalFetch;
    for (const k of envNames) {
      if (oldEnv[k] === undefined) delete process.env[k];
      else process.env[k] = oldEnv[k];
    }
  }
}

function makeTasks(overrides={}) {
  return createAgentTasks({
    getToken: async () => 'unused-for-voice-tasks',
    getScopes: () => [],
    getEmail: () => '',
    pollMs: 60000,
    ...overrides
  });
}

test('blocks direct phone calls to preserve free-only delivery', async () => {
  let callCount = 0;
  const tasks = makeTasks({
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

test('stores reminder details encrypted in GitHub and reads them back', async () => {
  await withGitHubStore(async store => {
    const tasks = makeTasks({
      sendTzintuk:async()=>({responseStatus:'OK'}),
      sendOwnerTzintuk:async()=>({responseStatus:'OK'}),
      storeVoiceReply:async()=> 'unused'
    });
    const saved = await tasks.create({
      kind:'phone_tzintuk',
      title:'תזכורת אישית',
      dueAt:new Date(Date.now()+60_000).toISOString(),
      phone:'0501234567',
      message:'לקנות חלה וגבינה',
      confirmedByUser:true
    });
    assert.ok(saved.id);
    const ciphertext = store.getStoredCiphertext();
    assert.ok(ciphertext);
    assert.equal(ciphertext.includes('0501234567'), false);
    assert.equal(ciphertext.includes('לקנות חלה וגבינה'), false);
    const listed = await tasks.list();
    assert.equal(listed.length,1);
    assert.equal(listed[0].phone,'0501234567');
    const storedAgain = await tasks.list();
    assert.equal(storedAgain[0].title,'תזכורת אישית');
  });
});

test('uses free-list tzintuks for two-way recorded voice replies without Gmail or Google Tasks', async () => {
  await withGitHubStore(async () => {
    let sentTzintuks = 0, ownerNotices = 0, storedAudio = 0;
    const ownerPhone = '0521111111';
    const recipientPhone = '0501234567';
    const tasks = makeTasks({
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
        assert.ok(taskId);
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
    let listed=[];
    for(let i=0;i<120;i++) {
      listed=await tasks.list();
      if(listed[0] && listed[0].status==='waiting_answer') break;
      await new Promise(r=>setTimeout(r,25));
    }
    assert.equal(sentTzintuks,1);
    assert.equal(listed[0].status,'waiting_answer');

    const incoming=await tasks.takeVoiceTask(recipientPhone);
    assert.equal(incoming.phase,'initial');
    await tasks.completeVoiceReply(incoming.id,Buffer.alloc(3200,1));
    assert.equal(ownerNotices,1);
    assert.equal((await tasks.list())[0].status,'owner_reply_pending');

    const ownerReply=await tasks.takeOwnerVoiceReply(ownerPhone);
    assert.ok(ownerReply.replyFile);
    await tasks.completeOwnerVoiceReply(ownerReply.id,Buffer.alloc(3200,2));
    assert.equal(sentTzintuks,2);
    assert.equal((await tasks.list())[0].status,'recipient_reply_pending');

    const recipientFollowup=await tasks.takeVoiceTask(recipientPhone);
    assert.equal(recipientFollowup.phase,'followup');
    assert.ok(recipientFollowup.ownerReplyFile);
    await tasks.completeVoiceReply(recipientFollowup.id,Buffer.alloc(3200,3));
    assert.equal(ownerNotices,2);
    assert.equal(storedAudio,3);
    assert.equal((await tasks.list())[0].status,'owner_reply_pending');
  });
});

test('treats a phone tzintuk to the owner as a self reminder', async () => {
  await withGitHubStore(async () => {
    let sent=0;
    const ownerPhone='0521111111';
    const tasks=makeTasks({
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
    let listed=[];
    for(let i=0;i<120;i++) {
      listed=await tasks.list();
      if(listed[0] && listed[0].status==='waiting_answer') break;
      await new Promise(r=>setTimeout(r,25));
    }
    assert.equal(sent,1);
    assert.equal(listed[0].status,'waiting_answer');
    const self=await tasks.takeVoiceTask(ownerPhone);
    assert.equal(self.phase,'self');
    await tasks.skipVoiceReply(self.id);
    assert.equal((await tasks.list())[0].status,'completed');
  });
});

test('cancels only this agent task from GitHub storage', async () => {
  await withGitHubStore(async () => {
    const tasks=makeTasks({
      sendTzintuk:async()=>({responseStatus:'OK'}),
      sendOwnerTzintuk:async()=>({responseStatus:'OK'}),
      storeVoiceReply:async()=> 'unused'
    });
    await tasks.create({
      kind:'phone_tzintuk',
      dueAt:new Date(Date.now()+60_000).toISOString(),
      phone:'0501234567',
      message:'תזכורת',
      confirmedByUser:true,
      sendTzintuk:async()=>({responseStatus:'OK'}),
      sendOwnerTzintuk:async()=>({responseStatus:'OK'}),
      storeVoiceReply:async()=> 'unused'
    });
    const before=await tasks.list();
    assert.equal(before.length,1);
    assert.deepEqual(await tasks.cancel(before[0].id),{ok:true,cancelled:1,series:false});
    assert.equal((await tasks.list()).length,0);
    await assert.rejects(tasks.cancel('not-a-managed-task'),/Managed task not found/);
  });
});
