'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.YEMOT_TOKEN = process.env.YEMOT_TOKEN || 'test-yemot-session-token';
process.env.YEMOT_TOKEN = process.env.YEMOT_TOKEN || 'test-yemot-session-token';
const tasks = require('../src/google/agent-tasks');
const remote = [];
const core = {
  async gJson(_kind, url) {
    assert.match(url, /tasks\/v1\/lists\/%40default\/tasks/);
    return { items: remote };
  },
  async gJsonReq(_kind, method, url, body) {
    if (method === 'POST') {
      const item = { id: 'remote-' + (remote.length + 1), title: body.title, notes: body.notes, status: body.status, due: body.due };
      remote.push(item);
      return item;
    }
    const id = decodeURIComponent(url.split('/').pop());
    const item = remote.find(x => x.id === id);
    assert.ok(item);
    Object.assign(item, body);
    return item;
  }
};

test('background tasks are stored remotely, listed and cancelled', async () => {
  const runAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const created = await tasks.createTask({ kind: 'reminder', title: 'בדיקה', run_at: runAt }, core);
  assert.equal(created.created, true);
  assert.equal(created.storage, 'Google Tasks');
  const listed = await tasks.listTasks(core);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].title, 'בדיקה');

  const cancelled = await tasks.cancelTask(created.id, core);
  assert.equal(cancelled.cancelled, true);
  assert.equal((await tasks.listTasks(core)).length, 0);
});

test('task validation rejects invalid kinds and past dates', async () => {
  assert.equal((await tasks.createTask({ kind: 'unknown', title: 'x', run_at: new Date(Date.now() + 60000).toISOString() }, core)).error, 'kind must be reminder or daily_news');
  assert.equal((await tasks.createTask({ kind: 'reminder', title: 'x', run_at: 'yesterday' }, core)).error, 'run_at must be a future date/time (ISO 8601)');
});


test('scheduled outbound calls require explicit confirmation and store exact details', async () => {
  const runAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const common = {
    kind: 'phone_call', title: 'בדיקת חיוג', run_at: runAt,
    phone: '050-123-4567', message: '  הודעת   בדיקה  '
  };
  const refused = await tasks.createTask(common, core);
  assert.match(refused.error, /explicit yes/i);

  const created = await tasks.createTask({ ...common, confirmed_by_user: true }, core);
  assert.equal(created.created, true);
  const item = remote.find(x => x.id === created.id);
  assert.ok(item);
  const meta = JSON.parse(item.notes.slice('KAV_AI_AGENT_TASK_V1:'.length));
  assert.equal(meta.kind, 'phone_call');
  assert.equal(meta.phone, '0501234567');
  assert.equal(meta.message, 'הודעת בדיקה');
  assert.equal(meta.status, 'scheduled');
});

test('a due outbound call is submitted once and campaign status is tracked', async () => {
  const runAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const created = await tasks.createTask({
    kind: 'phone_call', title: 'בדיקת סטטוס', run_at: runAt,
    phone: '0501234567', message: 'בדיקת מערכת', confirmed_by_user: true
  }, core);
  const item = remote.find(x => x.id === created.id);
  const meta = JSON.parse(item.notes.slice('KAV_AI_AGENT_TASK_V1:'.length));
  meta.runAt = new Date(Date.now() - 1000).toISOString();
  item.notes = 'KAV_AI_AGENT_TASK_V1:' + JSON.stringify(meta);

  let sends = 0;
  let campaignState = { campaignStatus: 'RUNNING', pendingEntries: 1, activeEntries: 0, bridgedEntries: 0 };
  const deps = {
    core,
    sendPhoneCall: async (phone, message) => {
      sends++;
      assert.equal(phone, '0501234567');
      assert.equal(message, 'בדיקת מערכת');
      return { campaignId: 'campaign-test-1' };
    },
    getCampaignStatus: async id => {
      assert.equal(id, 'campaign-test-1');
      return { campaign: campaignState };
    }
  };

  await tasks.tick(deps);
  let saved = JSON.parse(item.notes.slice('KAV_AI_AGENT_TASK_V1:'.length));
  assert.equal(sends, 1);
  assert.equal(saved.status, 'submitted');
  assert.equal(saved.campaignId, 'campaign-test-1');

  await tasks.tick(deps);
  saved = JSON.parse(item.notes.slice('KAV_AI_AGENT_TASK_V1:'.length));
  assert.equal(saved.status, 'submitted');
  assert.equal(sends, 1);

  campaignState = { campaignStatus: 'DONE', doneEntries: 1, failedEntries: 0, pendingEntries: 0, activeEntries: 0, bridgedEntries: 0 };
  await tasks.tick(deps);
  saved = JSON.parse(item.notes.slice('KAV_AI_AGENT_TASK_V1:'.length));
  assert.equal(saved.status, 'completed');
  assert.equal(saved.delivery.done, 1);
  assert.equal(sends, 1);
});

test('an ambiguous outbound-call submission is not retried automatically', async () => {
  const runAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const created = await tasks.createTask({
    kind: 'phone_call', title: 'חיוג לא ברור', run_at: runAt,
    phone: '0501234567', message: 'בדיקת מערכת', confirmed_by_user: true
  }, core);
  const item = remote.find(x => x.id === created.id);
  const meta = JSON.parse(item.notes.slice('KAV_AI_AGENT_TASK_V1:'.length));
  meta.runAt = new Date(Date.now() - 1000).toISOString();
  item.notes = 'KAV_AI_AGENT_TASK_V1:' + JSON.stringify(meta);

  let sends = 0;
  const deps = { core, sendPhoneCall: async () => { sends++; throw new Error('network timeout after submission'); } };
  await tasks.tick(deps);
  await tasks.tick(deps);
  const saved = JSON.parse(item.notes.slice('KAV_AI_AGENT_TASK_V1:'.length));
  assert.equal(sends, 1);
  assert.equal(saved.status, 'needs_review');
  assert.match(saved.lastError, /network timeout/);
});


test('scheduled outbound calls require explicit confirmation and store exact details', async () => {
  const runAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const common = {
    kind: 'phone_call', title: 'בדיקת חיוג', run_at: runAt,
    phone: '050-123-4567', message: '  הודעת   בדיקה  '
  };
  const refused = await tasks.createTask(common, core);
  assert.match(refused.error, /explicit yes/i);

  const created = await tasks.createTask({ ...common, confirmed_by_user: true }, core);
  assert.equal(created.created, true);
  const item = remote.find(x => x.id === created.id);
  assert.ok(item);
  const meta = JSON.parse(item.notes.slice('KAV_AI_AGENT_TASK_V1:'.length));
  assert.equal(meta.kind, 'phone_call');
  assert.equal(meta.phone, '0501234567');
  assert.equal(meta.message, 'הודעת בדיקה');
  assert.equal(meta.status, 'scheduled');
});

test('a due outbound call is submitted once and campaign status is tracked', async () => {
  const runAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const created = await tasks.createTask({
    kind: 'phone_call', title: 'בדיקת סטטוס', run_at: runAt,
    phone: '0501234567', message: 'בדיקת מערכת', confirmed_by_user: true
  }, core);
  const item = remote.find(x => x.id === created.id);
  const meta = JSON.parse(item.notes.slice('KAV_AI_AGENT_TASK_V1:'.length));
  meta.runAt = new Date(Date.now() - 1000).toISOString();
  item.notes = 'KAV_AI_AGENT_TASK_V1:' + JSON.stringify(meta);

  let sends = 0;
  let campaignState = { campaignStatus: 'RUNNING', pendingEntries: 1, activeEntries: 0, bridgedEntries: 0 };
  const deps = {
    core,
    sendPhoneCall: async (phone, message) => {
      sends++;
      assert.equal(phone, '0501234567');
      assert.equal(message, 'בדיקת מערכת');
      return { campaignId: 'campaign-test-1' };
    },
    getCampaignStatus: async id => {
      assert.equal(id, 'campaign-test-1');
      return { campaign: campaignState };
    }
  };

  await tasks.tick(deps);
  let saved = JSON.parse(item.notes.slice('KAV_AI_AGENT_TASK_V1:'.length));
  assert.equal(sends, 1);
  assert.equal(saved.status, 'submitted');
  assert.equal(saved.campaignId, 'campaign-test-1');

  await tasks.tick(deps);
  saved = JSON.parse(item.notes.slice('KAV_AI_AGENT_TASK_V1:'.length));
  assert.equal(saved.status, 'submitted');
  assert.equal(sends, 1);

  campaignState = { campaignStatus: 'DONE', doneEntries: 1, failedEntries: 0, pendingEntries: 0, activeEntries: 0, bridgedEntries: 0 };
  await tasks.tick(deps);
  saved = JSON.parse(item.notes.slice('KAV_AI_AGENT_TASK_V1:'.length));
  assert.equal(saved.status, 'completed');
  assert.equal(saved.delivery.done, 1);
  assert.equal(sends, 1);
});

test('an ambiguous outbound-call submission is not retried automatically', async () => {
  const runAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const created = await tasks.createTask({
    kind: 'phone_call', title: 'חיוג לא ברור', run_at: runAt,
    phone: '0501234567', message: 'בדיקת מערכת', confirmed_by_user: true
  }, core);
  const item = remote.find(x => x.id === created.id);
  const meta = JSON.parse(item.notes.slice('KAV_AI_AGENT_TASK_V1:'.length));
  meta.runAt = new Date(Date.now() - 1000).toISOString();
  item.notes = 'KAV_AI_AGENT_TASK_V1:' + JSON.stringify(meta);

  let sends = 0;
  const deps = { core, sendPhoneCall: async () => { sends++; throw new Error('network timeout after submission'); } };
  await tasks.tick(deps);
  await tasks.tick(deps);
  const saved = JSON.parse(item.notes.slice('KAV_AI_AGENT_TASK_V1:'.length));
  assert.equal(sends, 1);
  assert.equal(saved.status, 'needs_review');
  assert.match(saved.lastError, /network timeout/);
});
