'use strict';

// The data layer is loaded before script.js and also works when index.html is opened from disk.
const TASKDRIVE_STORAGE_KEY = 'taskdrive-state-v2';
const LEGACY_TODO_STORAGE_KEY = 'class-todo-items-v1';
const TASK_LIMITS = { text: 100, note: 2000, category: 30 };
const PRIORITY_LABELS = { high: '高', normal: '中', low: '低' };
const PRIORITY_ORDER = { high: 0, normal: 1, low: 2 };
const ACTIVITY_LABELS = {
  add: '追加', edit: '更新', done: '完了', reopen: '再開', delete: '削除',
  undo: '復元', import: '読込', sample: '初期化', clear: '消去',
};
const WORKSPACE_VERSION = 2;
const ACTIVITY_LIMIT = 24;

function dateKey(date = new Date()) {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function shiftedDate(date, offset) {
  const result = new Date(date.getTime());
  result.setDate(result.getDate() + offset);
  return dateKey(result);
}

function isDateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(`${value}T12:00:00`);
  return Number.isFinite(date.getTime()) && dateKey(date) === value;
}

function cleanText(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function timestamp(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 8.64e15 ? value : 0;
}

function normalizeTask(raw) {
  const id = cleanText(raw?.id, 128);
  const text = cleanText(raw?.text, TASK_LIMITS.text);
  if (!id || !text) return null;

  return {
    id,
    text,
    note: cleanText(raw.note, TASK_LIMITS.note),
    category: cleanText(raw.category, TASK_LIMITS.category),
    due: isDateKey(raw.due) ? raw.due : '',
    priority: Object.hasOwn(PRIORITY_ORDER, raw.priority) ? raw.priority : 'normal',
    completed: raw.completed === true,
    createdAt: timestamp(raw.createdAt),
    updatedAt: timestamp(raw.updatedAt),
    sample: raw.sample === true,
  };
}

function createTask(fields) {
  const randomWords = crypto.getRandomValues(new Uint32Array(4));
  const id = Array.from(randomWords, word => word.toString(16).padStart(8, '0')).join('');
  const now = Date.now();
  return normalizeTask({ ...fields, id, createdAt: now, updatedAt: now, completed: false, sample: false });
}

function emptyWorkspace(tasks = []) {
  return { version: WORKSPACE_VERSION, tasks, activity: [] };
}

function sampleWorkspace(now) {
  const examples = [
    { text: '情報デザインの課題を仕上げる', category: '授業', priority: 'high', due: -1, note: '改善の意図と、元の画面から変わったことをまとめる。' },
    { text: '発表スライドの構成をまとめる', category: '授業', priority: 'high', due: 0 },
    { text: 'メモ帳の改善アイデアを整理する', category: '制作', priority: 'normal', due: 1 },
    { text: '参考サイトを見直す', category: '制作', priority: 'low', due: null },
    { text: '提出用フォルダを整理する', category: '授業', priority: 'normal', due: -2, completed: true },
    { text: '授業ノートを見返す', category: '個人', priority: 'low', due: -1, completed: true },
  ];
  const tasks = examples.map((example, index) => normalizeTask({
    ...example,
    id: `sample-${index + 1}`,
    due: example.due === null ? '' : shiftedDate(now, example.due),
    createdAt: now.getTime() - index * 60000,
    sample: true,
  }));
  const activity = [
    { type: 'done', text: tasks[5].text, at: now.getTime() - 60000, sample: true },
    { type: 'done', text: tasks[4].text, at: now.getTime() - 180000, sample: true },
    { type: 'sample', text: 'サンプルタスクを読み込み', at: now.getTime() - 240000, sample: true },
  ];
  return { version: WORKSPACE_VERSION, tasks, activity };
}

function mergeTasks(existing, incoming) {
  const seen = new Set(existing.map(task => task.id));
  const tasks = [...existing];
  for (const task of incoming) {
    if (seen.has(task.id)) continue;
    seen.add(task.id);
    tasks.push(task);
  }
  const added = tasks.length - existing.length;
  return { tasks, added, skipped: incoming.length - added };
}

function parseWorkspace(raw) {
  const value = JSON.parse(raw);
  if (value?.version !== WORKSPACE_VERSION || !Array.isArray(value.tasks)) throw new Error('Invalid workspace');
  const tasks = value.tasks.map(normalizeTask);
  if (tasks.some(task => !task)) throw new Error('Invalid task');
  const activity = Array.isArray(value.activity) ? value.activity
    .filter(event => event && Object.hasOwn(ACTIVITY_LABELS, event.type) && timestamp(event.at))
    .slice(0, ACTIVITY_LIMIT)
    .map(event => ({
      type: event.type,
      text: cleanText(event.text, TASK_LIMITS.text),
      at: event.at,
      sample: event.sample === true,
    })) : [];
  return { version: WORKSPACE_VERSION, tasks: mergeTasks([], tasks).tasks, activity };
}

function loadWorkspace(storage, now = new Date()) {
  try {
    const saved = storage.getItem(TASKDRIVE_STORAGE_KEY);
    if (saved !== null) return { workspace: parseWorkspace(saved), source: 'current', saved };

    const legacy = storage.getItem(LEGACY_TODO_STORAGE_KEY);
    if (legacy !== null) {
      const items = JSON.parse(legacy);
      if (!Array.isArray(items)) throw new Error('Invalid legacy workspace');
      const tasks = mergeTasks([], items.map(normalizeTask).filter(Boolean)).tasks;
      return { workspace: emptyWorkspace(tasks), source: 'legacy' };
    }

    return { workspace: sampleWorkspace(now), source: 'sample' };
  } catch {
    return { workspace: emptyWorkspace(), source: 'unavailable' };
  }
}

function summarizeTasks(tasks, today) {
  const summary = { all: tasks.length, pending: 0, completed: 0, today: 0, upcoming: 0, overdue: 0, categories: new Map() };
  for (const task of tasks) {
    if (task.category) summary.categories.set(task.category, (summary.categories.get(task.category) ?? 0) + 1);
    if (task.completed) {
      summary.completed += 1;
      continue;
    }
    summary.pending += 1;
    if (!task.due) continue;
    if (task.due <= today) summary.today += 1;
    if (task.due > today) summary.upcoming += 1;
    if (task.due < today) summary.overdue += 1;
  }
  return summary;
}

function searchText(value) {
  return value.normalize('NFKC').toLocaleLowerCase('ja');
}

function selectTasks(tasks, { view = 'all', category = '', query = '', sort = 'due', today = dateKey() } = {}) {
  const terms = searchText(query).trim().split(/\s+/).filter(Boolean);
  const dueOrder = (a, b) => (a.due || '9999-99-99').localeCompare(b.due || '9999-99-99');
  const priorityOrder = (a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
  const sortBy = {
    due: (a, b) => dueOrder(a, b) || priorityOrder(a, b) || b.createdAt - a.createdAt,
    priority: (a, b) => priorityOrder(a, b) || dueOrder(a, b) || b.createdAt - a.createdAt,
    newest: (a, b) => b.createdAt - a.createdAt,
  };

  return tasks.filter(task => {
    if (category && task.category !== category) return false;
    if (view === 'today' && (task.completed || !task.due || task.due > today)) return false;
    if (view === 'upcoming' && (task.completed || !task.due || task.due <= today)) return false;
    if (view === 'completed' && !task.completed) return false;
    if (!terms.length) return true;
    const haystack = searchText(`${task.text} ${task.category} ${task.note}`);
    return terms.every(term => haystack.includes(term));
  }).sort((a, b) => Number(a.completed) - Number(b.completed) || (sortBy[sort] || sortBy.due)(a, b));
}

function parseTaskBackup(text) {
  let value;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('JSON ファイルを開けませんでした。');
  }

  const items = Array.isArray(value) ? value : value?.version === WORKSPACE_VERSION && value.tasks;
  if (!Array.isArray(items)) throw new Error('TASKDRIVE のバックアップファイルを選んでください。');
  return items.map(raw => {
    if (raw?.due && !isDateKey(raw.due)) throw new Error('期限の日付が正しくないタスクがあります。');
    const task = normalizeTask(raw);
    if (!task) throw new Error('タスク名または ID がない項目があります。');
    return { ...task, sample: false };
  });
}

function makeTaskBackup(tasks) {
  return JSON.stringify({ version: WORKSPACE_VERSION, tasks: tasks.filter(task => !task.sample) }, null, 2);
}
