'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kav-agent-tasks-'));
process.env.AGENT_TASK_STORE = path.join(dir, 'tasks.json');
const tasks = require('../src/google/agent-tasks');

test('durable agent tasks can be created, listed and cancelled', () => {
  const runAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const created = tasks.createTask({ kind: 'reminder', title: 'בדיקה', run_at: runAt });
  assert.equal(created.created, true);
  assert.ok(created.id);
  assert.equal(tasks.listTasks().length, 1);
  assert.equal(tasks.listTasks()[0].title, 'בדיקה');

  const cancelled = tasks.cancelTask(created.id);
  assert.equal(cancelled.cancelled, true);
  assert.equal(tasks.listTasks().length, 0);
  assert.match(fs.readFileSync(path.join(dir, 'tasks.json'), 'utf8'), /cancelled/);
});

test('task validation rejects invalid kinds and past dates', () => {
  assert.equal(tasks.createTask({ kind: 'unknown', title: 'x', run_at: new Date(Date.now() + 60000).toISOString() }).error, 'kind must be reminder or daily_news');
  assert.equal(tasks.createTask({ kind: 'reminder', title: 'x', run_at: 'yesterday' }).error, 'run_at must be a future date/time (ISO 8601)');
});
