'use strict';

const byId = id => document.getElementById(id);
const form = byId('todo-form');
const input = byId('todo-input');
const list = byId('todo-list');
const search = byId('task-search');
const sort = byId('task-sort');
const categoryLinks = byId('category-links');
const editor = byId('task-editor');
const editorForm = byId('editor-form');
const editorText = byId('task-text');
const editorDue = byId('task-due');
const editorPriority = byId('task-priority');
const editorCategory = byId('task-category');
const editorNote = byId('task-note');
const guide = byId('guide');
const driveFrame = byId('drive-frame');
const toast = byId('toast');
const viewLinks = [...document.querySelectorAll('[data-view]')];
const viewTitles = { all: '作業キュー', today: '今日', upcoming: '予定', completed: '完了済み' };
const clockFormat = new Intl.DateTimeFormat('ja-JP', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const weekdayFormat = new Intl.DateTimeFormat('ja-JP', { weekday: 'short' });

let now = new Date();
let today = dateKey(now);
let view = 'all';
let category = '';
let editingTask = null;
let editorTrigger = null;
let toastTimer;
let machineTimer;
let categorySignature;
const deletedTasks = new Map();

let storage;
try {
  storage = window.localStorage;
} catch {
  // The app remains usable in memory when browser storage is disabled.
}

const initial = loadWorkspace(storage, now);
let workspace = initial.workspace;
let writeBlocked = initial.source === 'unavailable';
let unsaved = false;
let lastSavedValue = initial.saved ?? null;

function displayStorageStatus() {
  const failed = writeBlocked || unsaved;
  const label = byId('storage-label');
  const status = byId('storage-status');
  status.dataset.state = failed ? 'warning' : 'saved';
  status.title = failed ? 'このセッションのタスクは「書き出し」で保存できます。' : 'このブラウザに保存されています。';
  const message = failed ? '保存できません' : 'ローカル保存';
  if (label.textContent !== message) label.textContent = message;
}

function syncFromStorage() {
  if (writeBlocked || unsaved) return false;
  try {
    const raw = storage.getItem(TASKDRIVE_STORAGE_KEY);
    if (raw === null || raw === lastSavedValue) return false;
    workspace = parseWorkspace(raw);
    lastSavedValue = raw;
    return true;
  } catch {
    writeBlocked = true;
    displayStorageStatus();
    notify('保存済みデータを読み込めませんでした。現在のタスクは書き出せます。', true);
    return false;
  }
}

function persist() {
  if (writeBlocked) return;
  try {
    if (unsaved && storage.getItem(TASKDRIVE_STORAGE_KEY) !== lastSavedValue) {
      writeBlocked = true;
    } else {
      const raw = JSON.stringify(workspace);
      storage.setItem(TASKDRIVE_STORAGE_KEY, raw);
      lastSavedValue = raw;
      unsaved = false;
    }
  } catch {
    unsaved = true;
  }
  displayStorageStatus();
}

async function withWorkspaceLock(callback) {
  let entered = false;
  try {
    if (navigator.locks) {
      return await navigator.locks.request(TASKDRIVE_STORAGE_KEY, () => {
        entered = true;
        return callback();
      });
    }
  } catch (error) {
    if (entered) throw error;
  }
  return callback();
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name) {
  const node = element('span', `icon icon-${name}`);
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function numberText(value) {
  return String(value).padStart(2, '0');
}

function monthDay(value) {
  return `${Number(value.slice(5, 7))}/${Number(value.slice(8, 10))}`;
}

function activeFilters() {
  return { view, category, query: search.value, sort: sort.value, today };
}

function displayDate() {
  const clock = byId('local-date');
  clock.dateTime = today;
  clock.replaceChildren(element('span', '', today.replaceAll('-', '.')), element('span', 'header-weekday', weekdayFormat.format(now)));
}

function displayNavigation(summary) {
  for (const link of viewLinks) {
    const value = link.dataset.view;
    link.querySelector('[data-count]').textContent = numberText(summary[value]);
    if (view === value && !category) link.setAttribute('aria-current', 'true');
    else link.removeAttribute('aria-current');
  }

  const categories = [...summary.categories].sort(([first], [second]) => first.localeCompare(second, 'ja'));
  if (category && !summary.categories.has(category)) categories.push([category, 0]);
  const signature = JSON.stringify([categories, category]);
  if (signature === categorySignature) return;
  categorySignature = signature;

  const focusedCategory = document.activeElement?.dataset.category;
  const links = categories.map(([name, count]) => {
    const button = element('button', 'rail-link category-link');
    button.type = 'button';
    button.dataset.category = name;
    button.title = name;
    if (category === name) button.setAttribute('aria-current', 'true');
    const badge = element('span', 'rail-count', numberText(count));
    badge.setAttribute('aria-hidden', 'true');
    button.append(element('span', 'category-dot'), element('span', 'category-name', name), badge);
    return button;
  });
  categoryLinks.replaceChildren(...links);
  byId('category-group').hidden = !links.length;
  byId('category-options').replaceChildren(...categories.map(([name]) => {
    const option = document.createElement('option');
    option.value = name;
    return option;
  }));
  if (focusedCategory) links.find(link => link.dataset.category === focusedCategory)?.focus({ preventScroll: true });
}

function displayQueueHeader(summary, visible) {
  byId('queue-title').textContent = category || viewTitles[view];
  const listing = byId('queue-summary');
  if (search.value.trim()) {
    listing.textContent = `検索結果 ${visible} 件`;
    return;
  }

  if (category) listing.textContent = `このカテゴリのタスク ${visible} 件`;
  else if (view === 'today') listing.textContent = `今日までの未完了 ${summary.today} 件`;
  else if (view === 'upcoming') listing.textContent = `明日以降が期限のタスク ${summary.upcoming} 件`;
  else if (view === 'completed') listing.textContent = `完了したタスク ${summary.completed} 件`;
  else listing.textContent = `未完了 ${summary.pending} 件`;

  if (!category && (view === 'all' || view === 'today') && summary.overdue > 0) {
    listing.append(element('span', 'summary-overdue', `期限切れ ${summary.overdue} 件`));
  }
}

function renderDeadline(task) {
  if (!task.due) {
    const absent = element('span', 'task-due task-due--none', '—');
    absent.setAttribute('aria-label', '期限なし');
    return absent;
  }

  const deadline = element('time', 'task-due', monthDay(task.due));
  deadline.dateTime = task.due;
  deadline.title = `${Number(task.due.slice(0, 4))}年${Number(task.due.slice(5, 7))}月${Number(task.due.slice(8, 10))}日`;
  if (task.completed) return deadline;

  if (task.due < today) {
    deadline.classList.add('task-due--late');
    deadline.append(element('span', 'due-flag', '超過'));
  } else if (task.due === today) {
    deadline.classList.add('task-due--today');
    deadline.textContent = '今日';
  } else if (task.due === shiftedDate(now, 1)) {
    deadline.textContent = '明日';
  }
  return deadline;
}

function renderRow(task, effect) {
  const row = element('li', 'task-grid task-row');
  row.dataset.id = task.id;
  if (task.completed) row.classList.add('task-row--complete');
  if (effect?.id === task.id) row.dataset.effect = effect.type;

  const checkbox = element('input', 'task-check');
  checkbox.type = 'checkbox';
  checkbox.checked = task.completed;
  checkbox.dataset.control = 'toggle';
  checkbox.setAttribute('aria-label', `「${task.text}」を${task.completed ? '未完了に戻す' : '完了にする'}`);

  const taskName = element('div', 'task-name');
  const title = element('button', 'task-title', task.text);
  title.type = 'button';
  title.dataset.control = 'title';
  title.title = task.text;
  taskName.append(title);

  if (task.category || task.note) {
    const meta = element('span', 'task-meta');
    if (task.category) meta.append(element('span', 'task-category', task.category));
    if (task.note) {
      const note = icon('note');
      note.removeAttribute('aria-hidden');
      note.setAttribute('role', 'img');
      note.setAttribute('aria-label', 'メモあり');
      note.title = 'メモあり';
      meta.append(note);
    }
    taskName.append(meta);
  }

  const priority = element('span', `task-priority task-priority--${task.priority}`, PRIORITY_LABELS[task.priority]);
  priority.prepend(element('i'));
  priority.setAttribute('aria-label', `優先度 ${PRIORITY_LABELS[task.priority]}`);
  const edit = element('button', 'icon-button row-edit');
  edit.type = 'button';
  edit.dataset.control = 'edit';
  edit.setAttribute('aria-label', `「${task.text}」を編集`);
  edit.title = 'タスクを編集';
  edit.append(icon('edit'));

  row.append(checkbox, taskName, priority, renderDeadline(task), edit);
  return row;
}

function findRow(id) {
  return [...list.children].find(row => row.dataset.id === id);
}

function renderQueue(summary, effect) {
  const visible = selectTasks(workspace.tasks, activeFilters());
  const focus = document.activeElement;
  const focusedRow = focus?.closest('.task-row');
  const previousIndex = focusedRow ? [...list.children].indexOf(focusedRow) : -1;
  const rows = document.createDocumentFragment();
  for (const task of visible) rows.append(renderRow(task, effect));
  list.replaceChildren(rows);

  if (focusedRow) {
    const row = findRow(focusedRow.dataset.id) || list.children[Math.min(previousIndex, list.children.length - 1)];
    const target = row?.querySelector(`[data-control="${focus.dataset.control}"]`) ?? search;
    target.focus({ preventScroll: true });
  }

  displayQueueHeader(summary, visible.length);
  byId('clear-samples').hidden = !workspace.tasks.some(task => task.sample);
  byId('empty-state').hidden = Boolean(visible.length);
  if (visible.length) return;

  byId('empty-title').textContent = search.value.trim() ? '該当するタスクがありません' : '表示するタスクはありません';
  byId('empty-message').textContent = search.value.trim() ? '検索語を変えるか、別のビューを選んでください。' : '新しいタスクを追加するか、別のビューを選べます。';
}

function displayMachineIdle(summary) {
  const allDone = summary.all > 0 && summary.pending === 0;
  byId('machine-status').dataset.state = allDone ? 'complete' : 'idle';
  byId('machine-label').textContent = allDone ? '全件完了' : '待機中';
}

function renderProgress(summary) {
  const progress = summary.all ? Math.round(summary.completed * 100 / summary.all) : 0;
  byId('drive-ring').style.setProperty('--drive-progress', `${progress}%`);
  byId('drive-percent').textContent = String(progress);
  byId('drive-dial').setAttribute('aria-valuenow', String(progress));
  byId('pending-count').textContent = numberText(summary.pending);
  byId('completed-count').textContent = numberText(summary.completed);
  if (!driveFrame.dataset.effect) displayMachineIdle(summary);
}

function renderActivity() {
  const entries = workspace.activity.slice(0, 4).map(event => {
    const date = new Date(event.at);
    const key = dateKey(date);
    const time = element('time', 'activity-time', key === today ? clockFormat.format(date) : monthDay(key));
    time.dateTime = date.toISOString();
    time.title = `${key} ${clockFormat.format(date)}`;
    const item = element('li', 'activity-item');
    const kind = element('span', `activity-kind activity-kind--${event.type}`, ACTIVITY_LABELS[event.type]);
    const description = element('span', 'activity-text', event.text);
    description.title = event.text;
    item.append(time, kind, description);
    return item;
  });
  byId('activity-list').replaceChildren(...entries);
  byId('activity-empty').hidden = Boolean(entries.length);
}

function render(effect) {
  const summary = summarizeTasks(workspace.tasks, today);
  displayNavigation(summary);
  renderQueue(summary, effect);
  renderProgress(summary);
  renderActivity();
}

function notify(message, error = false) {
  clearTimeout(toastTimer);
  byId('toast-text').textContent = message;
  byId('announcement').textContent = message;
  byId('undo-delete').hidden = !deletedTasks.size;
  toast.dataset.error = String(error);
  toast.hidden = false;
  if (!deletedTasks.size && !error) toastTimer = setTimeout(() => { toast.hidden = true; }, 4600);
}

function signalProcessing(type) {
  clearTimeout(machineTimer);
  delete driveFrame.dataset.effect;
  // Restart the scan if two actions are made within the same animation.
  driveFrame.getBoundingClientRect();
  driveFrame.dataset.effect = type;
  byId('machine-status').dataset.state = type === 'done' ? 'complete' : 'processing';
  byId('machine-label').textContent = type === 'done' ? '完了' : `${ACTIVITY_LABELS[type]}処理`;
  machineTimer = setTimeout(() => {
    delete driveFrame.dataset.effect;
    displayMachineIdle(summarizeTasks(workspace.tasks, today));
  }, 800);
}

function changeTasks(update) {
  return withWorkspaceLock(() => applyChange(update));
}

function applyChange(update) {
  syncFromStorage();
  const result = update(workspace.tasks);
  if (!result) {
    render();
    notify('タスクが見つかりませんでした。', true);
    return;
  }

  if (!result.type) {
    render();
    notify(result.message);
    return;
  }

  const activity = result.clearSampleHistory ? workspace.activity.filter(event => !event.sample) : workspace.activity;
  workspace = {
    ...workspace,
    tasks: result.tasks,
    activity: [{ type: result.type, text: result.text, at: Date.now(), sample: Boolean(result.sample) }, ...activity].slice(0, ACTIVITY_LIMIT),
  };
  persist();

  if (result.reveal) {
    if (!selectTasks([result.reveal], { ...activeFilters(), query: '' }).length) {
      view = 'all';
      category = '';
    }
    if (!selectTasks([result.reveal], activeFilters()).length) search.value = '';
  }
  signalProcessing(result.type);
  render(result.id ? { id: result.id, type: result.type } : null);
  const message = result.message || `タスクを${ACTIVITY_LABELS[result.type]}しました。`;
  notify(writeBlocked || unsaved ? `${message} 保存できません。必要に応じて書き出してください。` : message, writeBlocked || unsaved);
}

function defaultFields(text) {
  let due = '';
  if (view === 'today') due = today;
  if (view === 'upcoming') due = shiftedDate(now, 1);
  return { text, due, priority: 'normal', category, note: '' };
}

function addTask(fields) {
  const task = createTask(fields);
  if (!task) return;
  return changeTasks(tasks => ({ tasks: [...tasks, task], type: 'add', id: task.id, text: task.text, reveal: task }));
}

function toggleTask(id, completed) {
  changeTasks(tasks => {
    const task = tasks.find(item => item.id === id);
    if (!task) return null;
    if (task.completed === completed) return { message: 'タスクの状態は更新済みです。' };
    const updated = { ...task, completed, updatedAt: Date.now() };
    return {
      tasks: tasks.map(item => item.id === id ? updated : item),
      type: completed ? 'done' : 'reopen', id, text: task.text, sample: task.sample,
      message: completed ? 'タスクを完了しました。' : 'タスクを未完了に戻しました。',
    };
  });
}

function openEditor(task, trigger) {
  editingTask = task;
  editorTrigger = trigger;
  const fields = task || defaultFields(input.value);
  byId('editor-title').textContent = task ? 'タスクを編集' : 'タスクを追加';
  byId('save-task').textContent = task ? '保存' : '追加';
  byId('delete-task').hidden = !task;
  editorText.value = fields.text;
  editorText.setCustomValidity('');
  editorDue.value = fields.due;
  editorPriority.value = fields.priority;
  editorCategory.value = fields.category;
  editorNote.value = fields.note;
  editor.showModal();
}

async function finishEditor(commit) {
  const save = byId('save-task');
  const remove = byId('delete-task');
  if (save.disabled) return;

  save.disabled = true;
  remove.disabled = true;
  try {
    await commit();
    editor.close();
  } finally {
    save.disabled = false;
    remove.disabled = false;
  }
}

function submitEditor(event) {
  event.preventDefault();
  if (!hasTitle(editorText)) return;
  const fields = {
    text: editorText.value.trim(), due: editorDue.value, priority: editorPriority.value,
    category: editorCategory.value.trim(), note: editorNote.value.trim(),
  };

  if (!editingTask) {
    finishEditor(async () => {
      await addTask(fields);
      input.value = '';
      input.setCustomValidity('');
    });
    return;
  }

  const previous = editingTask;
  const changed = Object.keys(fields).filter(key => fields[key] !== previous[key]);
  finishEditor(() => {
    if (!changed.length) return;
    return changeTasks(tasks => {
      const task = tasks.find(item => item.id === previous.id);
      if (!task) return null;
      const updated = { ...task, updatedAt: Date.now(), sample: false };
      for (const key of changed) updated[key] = fields[key];
      return {
        tasks: tasks.map(item => item.id === task.id ? updated : item),
        type: 'edit', id: task.id, text: updated.text,
      };
    });
  });
}

function removeTasks(matches, clearSamples = false) {
  return changeTasks(tasks => {
    const removed = tasks.filter(matches);
    if (!removed.length) return null;
    const ids = new Set(removed.map(task => task.id));
    for (const task of removed) deletedTasks.set(task.id, task);
    return {
      tasks: tasks.filter(task => !ids.has(task.id)),
      type: clearSamples ? 'clear' : 'delete',
      text: clearSamples ? `サンプル ${removed.length} 件を消去` : removed[0].text,
      clearSampleHistory: clearSamples,
      sample: !clearSamples && removed[0].sample,
      message: clearSamples ? `サンプル ${removed.length} 件を消去しました。` : 'タスクを削除しました。',
    };
  });
}

function undoDeletion() {
  changeTasks(tasks => {
    const restored = mergeTasks(tasks, [...deletedTasks.values()]);
    deletedTasks.clear();
    if (!restored.added) return { message: 'タスクはすでに復元されています。' };
    return {
      tasks: restored.tasks, type: 'undo', text: `${restored.added} 件のタスクを復元`,
      message: `タスクを ${restored.added} 件復元しました。`,
    };
  });
}

function exportTasks() {
  if (syncFromStorage()) render();
  const blob = new Blob([makeTaskBackup(workspace.tasks)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `taskdrive-${today}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  notify('サンプルを除いたタスクを書き出しました。');
}

async function importTasks(event) {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    const incoming = parseTaskBackup(await file.text());
    await changeTasks(tasks => {
      const merged = mergeTasks(tasks, incoming);
      if (!merged.added) return { message: merged.skipped ? 'すべてのタスクが登録済みです。' : '読み込むタスクがありません。' };
      const description = `${merged.added} 件のタスクを追加`;
      return {
        tasks: merged.tasks, type: 'import', text: description,
        message: merged.skipped ? `${description}しました。重複 ${merged.skipped} 件を省きました。` : `${description}しました。`,
      };
    });
  } catch (error) {
    notify(error.message || 'ファイルを読み込めませんでした。', true);
  }
}

function hasTitle(field) {
  if (field.value.trim()) return true;
  field.setCustomValidity('タスク名を入力してください。');
  field.reportValidity();
  return false;
}

function chooseView(nextView, nextCategory = '') {
  view = nextView;
  category = nextCategory;
  render();
}

for (const link of viewLinks) link.addEventListener('click', () => chooseView(link.dataset.view));
categoryLinks.addEventListener('click', event => {
  const link = event.target.closest('[data-category]');
  if (link) chooseView('all', link.dataset.category);
});
byId('brand-home').addEventListener('click', () => {
  search.value = '';
  chooseView('all');
});

for (const field of [input, editorText]) field.addEventListener('input', () => field.setCustomValidity(''));
form.addEventListener('submit', event => {
  event.preventDefault();
  if (!hasTitle(input)) return;
  const fields = defaultFields(input.value);
  addTask(fields);
  input.value = '';
  input.focus();
});
byId('quick-details').addEventListener('click', event => openEditor(null, event.currentTarget));

search.addEventListener('input', () => renderQueue(summarizeTasks(workspace.tasks, today)));
sort.addEventListener('change', () => renderQueue(summarizeTasks(workspace.tasks, today)));

list.addEventListener('change', event => {
  if (event.target.dataset.control === 'toggle') toggleTask(event.target.closest('.task-row').dataset.id, event.target.checked);
});
list.addEventListener('click', event => {
  const trigger = event.target.closest('button[data-control]');
  if (!trigger) return;
  const row = trigger.closest('.task-row');
  const task = workspace.tasks.find(item => item.id === row.dataset.id);
  if (task) openEditor(task, trigger);
});

editorForm.addEventListener('submit', submitEditor);
editor.addEventListener('close', () => {
  let target = editorTrigger;
  if (!target?.isConnected && editingTask) {
    const row = findRow(editingTask.id);
    target = row?.querySelector(`[data-control="${editorTrigger.dataset.control}"]`);
  }
  (target || input).focus({ preventScroll: true });
  editingTask = null;
  editorTrigger = null;
});
byId('delete-task').addEventListener('click', () => {
  if (!editingTask) return;
  const id = editingTask.id;
  finishEditor(() => removeTasks(task => task.id === id));
});
byId('clear-samples').addEventListener('click', () => {
  removeTasks(task => task.sample, true);
  search.focus({ preventScroll: true });
});
byId('undo-delete').addEventListener('click', () => {
  undoDeletion();
  byId('dismiss-toast').focus({ preventScroll: true });
});
byId('dismiss-toast').addEventListener('click', () => {
  clearTimeout(toastTimer);
  deletedTasks.clear();
  toast.hidden = true;
  input.focus({ preventScroll: true });
});

byId('export-tasks').addEventListener('click', () => withWorkspaceLock(exportTasks));
byId('import-tasks').addEventListener('click', () => byId('backup-file').click());
byId('backup-file').addEventListener('change', importTasks);
byId('open-guide').addEventListener('click', () => guide.showModal());
editor.addEventListener('cancel', event => {
  if (byId('save-task').disabled) event.preventDefault();
});
for (const dialog of [editor, guide]) {
  const close = () => {
    if (dialog !== editor || !byId('save-task').disabled) dialog.close();
  };
  for (const button of dialog.querySelectorAll('[data-close-dialog]')) button.addEventListener('click', close);
  dialog.addEventListener('click', event => { if (event.target === dialog) close(); });
}

document.addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
  if (editor.open && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault();
    editorForm.requestSubmit();
    return;
  }
  if (editor.open || guide.open || event.ctrlKey || event.altKey || event.metaKey) return;
  if (event.target.closest?.('input, textarea, select, [contenteditable]')) return;
  if (event.key.toLowerCase() === 'n') {
    event.preventDefault();
    input.focus();
  } else if (event.key === '/') {
    event.preventDefault();
    search.focus();
  }
});

function refreshDate() {
  now = new Date();
  const nextDate = dateKey(now);
  if (nextDate === today) return;
  today = nextDate;
  displayDate();
  render();
}

window.addEventListener('storage', event => {
  if (event.key === TASKDRIVE_STORAGE_KEY && syncFromStorage()) render();
});
window.addEventListener('focus', refreshDate);
setInterval(refreshDate, 60000);

if (initial.source === 'legacy' || initial.source === 'sample') {
  withWorkspaceLock(() => {
    if (syncFromStorage()) render();
    else persist();
  });
}
displayStorageStatus();
displayDate();
render();
if (writeBlocked) notify('保存済みデータを読み込めませんでした。作業中のタスクは書き出せます。', true);
