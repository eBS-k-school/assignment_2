const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const dataScript = path.join(__dirname, '..', 'task-data.js');
const data = vm.runInNewContext(`
  ${fs.readFileSync(dataScript, 'utf8')}
  ({ loadWorkspace, selectTasks, summarizeTasks, parseTaskBackup, mergeTasks, makeTaskBackup })
`);

const current = 'taskdrive-state-v2';
const legacy = 'class-todo-items-v1';
const now = new Date(2026, 11, 11, 13);

function storage(entries) {
  const values = new Map(Object.entries(entries));
  return { getItem: key => values.get(key) ?? null };
}

function makeTask(id, fields = {}) {
  return { id, text: id, completed: false, due: '', category: '', note: '', priority: 'normal', ...fields };
}

test('loads existing v1 tasks without replacing their IDs, Japanese text, or completion state', () => {
  const saved = JSON.stringify([{ id: 'old-1', text: '授業の課題', completed: true }]);
  const restored = data.loadWorkspace(storage({ [legacy]: saved }), now);
  assert.equal(restored.source, 'legacy');
  const [task] = restored.workspace.tasks;
  assert.equal(task.id, 'old-1');
  assert.equal(task.text, '授業の課題');
  assert.equal(task.completed, true);
  assert.equal(task.priority, 'normal');
  assert.equal(task.due, '');
});

test('a saved empty workspace stays empty after refresh even when old data is present', () => {
  const restored = data.loadWorkspace(storage({
    [current]: JSON.stringify({ version: 2, tasks: [], activity: [] }),
    [legacy]: JSON.stringify([{ id: 'old', text: '旧タスク' }]),
  }), now);
  assert.equal(restored.source, 'current');
  assert.equal(restored.workspace.tasks.length, 0);
});

test('a corrupt workspace is reported instead of triggering a sample reset', () => {
  const restored = data.loadWorkspace(storage({ [current]: 'broken json' }), now);
  assert.equal(restored.source, 'unavailable');
  assert.equal(restored.workspace.tasks.length, 0);
});

test('the today view includes overdue open tasks, excludes completed tasks, and sorts by deadline', () => {
  const tasks = [
    makeTask('today', { due: '2026-12-11' }),
    makeTask('done', { due: '2026-12-09', completed: true }),
    makeTask('future', { due: '2026-12-12' }),
    makeTask('late', { due: '2026-12-10' }),
    makeTask('no-date'),
  ];
  assert.equal(Array.from(data.selectTasks(tasks, { view: 'today', today: '2026-12-11' }), task => task.id).join(','), 'late,today');
  const summary = data.summarizeTasks(tasks, '2026-12-11');
  assert.equal(summary.overdue, 1);
  assert.equal(summary.completed, 1);
});

test('search uses notes and normalized Japanese characters within a selected category', () => {
  const tasks = [
    makeTask('one', { note: 'レポートのＡＩ資料', category: '授業' }),
    makeTask('two', { note: 'AI', category: '個人' }),
  ];
  const visible = data.selectTasks(tasks, { category: '授業', query: ' ai  資料 ' });
  assert.equal(Array.from(visible, task => task.id).join(','), 'one');
});

test('a JSON backup with an impossible date is rejected as a whole', () => {
  const backup = JSON.stringify({ version: 2, tasks: [makeTask('valid'), makeTask('bad', { due: '2026-02-30' })] });
  assert.throws(() => data.parseTaskBackup(backup), /日付/);
});

test('backup merging keeps set-aside deletions restorable without replacing intervening edits', () => {
  const openTasks = [makeTask('first', { text: '更新後' }), makeTask('second')];
  const imported = data.parseTaskBackup(JSON.stringify({ version: 2, tasks: [
    makeTask('first', { text: '古い値' }), makeTask('deleted'), makeTask('deleted'),
  ] }));
  const merged = data.mergeTasks(openTasks, imported);
  assert.equal(merged.added, 1);
  assert.equal(merged.skipped, 2);
  assert.equal(merged.tasks[0].text, '更新後');
  assert.equal(Array.from(merged.tasks, task => task.id).join(','), 'first,second,deleted');
});

test('exports actual tasks without including the first-run samples', () => {
  const exported = JSON.parse(data.makeTaskBackup([makeTask('real'), makeTask('sample', { sample: true })]));
  assert.equal(exported.version, 2);
  assert.equal(exported.tasks.map(task => task.id).join(','), 'real');
});
