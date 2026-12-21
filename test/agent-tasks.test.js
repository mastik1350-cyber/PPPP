'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const tasks = require('../src/google/agent-tasks');
const remote = [];
const core = {
  async gJson(_kind, url) {
    assert.match(url, /tasks\\/v1\\/lists\\/%40default\\/tasks/);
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
