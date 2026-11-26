// Data layer: state, persistence (localStorage), CRUD, recurrence.
import { todayKey, addDays, addMonths, fromKey, toKey, isValidKey, isValidTime } from './dates.js';

const STORAGE_KEY = 'doable:v1';
export const SCHEMA_VERSION = 1;

export const LIST_COLORS = ['#4772fa', '#ff6b6b', '#ffa94d', '#51cf66', '#22b8cf', '#845ef7', '#f06595', '#868e96'];
export const PRIORITIES = [
  { value: 0, label: 'None', color: 'var(--muted)' },
  { value: 1, label: 'Low', color: 'var(--p-low)' },
  { value: 2, label: 'Medium', color: 'var(--p-med)' },
  { value: 3, label: 'High', color: 'var(--p-high)' },
];
export const REPEATS = [
  { value: null, label: 'Never' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'yearly', label: 'Yearly' },
];

export const uid = () =>
  (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).slice(0, 12);

const DEFAULT_SETTINGS = {
  theme: 'auto', // auto | light | dark
  weekStart: 0, // 0 = Sunday, 1 = Monday
  showCompleted: true,
  defaultListId: 'inbox',
};

function defaultState() {
  return {
    version: SCHEMA_VERSION,
    lists: [{ id: 'inbox', name: 'Inbox', color: '#4772fa', system: true }],
    tasks: [],
    settings: { ...DEFAULT_SETTINGS },
  };
}

let state = load();
const listeners = new Set();

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return seed(defaultState());
    const parsed = JSON.parse(raw);
    return migrate(parsed);
  } catch (e) {
    console.error('Failed to load state', e);
    return defaultState();
  }
}

function migrate(s) {
  const base = defaultState();
  const out = {
    version: SCHEMA_VERSION,
    lists: Array.isArray(s.lists) ? s.lists : base.lists,
    tasks: Array.isArray(s.tasks) ? s.tasks.map(sanitizeTask).filter(Boolean) : [],
    settings: { ...DEFAULT_SETTINGS, ...(s.settings || {}) },
  };
  if (!out.lists.some((l) => l.id === 'inbox')) out.lists.unshift(base.lists[0]);
  return out;
}

function seed(s) {
  const t = todayKey();
  const personal = { id: uid(), name: 'Personal', color: '#51cf66' };
  const work = { id: uid(), name: 'Work', color: '#ffa94d' };
  s.lists.push(personal, work);
  const mk = (o) => sanitizeTask({ id: uid(), createdAt: Date.now(), ...o });
  s.tasks.push(
    mk({ title: 'Welcome! Tap a task to see details', notes: 'Swipe a task left to delete it, or tap the box to complete it. Swipe right to complete too.', due: t, listId: 'inbox', priority: 2 }),
    mk({ title: 'Try quick add: "Call mom tomorrow 6pm !high #family"', due: t, listId: 'inbox', priority: 1 }),
    mk({ title: 'Open the AI tab to plan with ChatGPT or Claude', due: addDays(t, 1), listId: personal.id, tags: ['ai'] }),
    mk({ title: 'Weekly review', due: addDays(t, 2), time: '16:00', listId: work.id, repeat: 'weekly', subtasks: [{ id: uid(), title: 'Check calendar', done: false }, { id: uid(), title: 'Plan next week', done: false }] }),
  );
  return s;
}

let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.error('Save failed', e);
    }
  }, 50);
}

// Flush pending writes when the app is backgrounded (iOS may kill it without warning).
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    clearTimeout(saveTimer);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
  }
});

function emit() {
  persist();
  listeners.forEach((fn) => fn(state));
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const getState = () => state;
export const getSettings = () => state.settings;

export function updateSettings(patch) {
  state.settings = { ...state.settings, ...patch };
  emit();
}

// ---------- Lists ----------
export function getList(id) {
  return state.lists.find((l) => l.id === id);
}

export function addList(name, color) {
  const list = { id: uid(), name: name.trim() || 'Untitled', color: color || LIST_COLORS[state.lists.length % LIST_COLORS.length] };
  state.lists.push(list);
  emit();
  return list;
}

export function updateList(id, patch) {
  const l = getList(id);
  if (!l) return;
  Object.assign(l, patch);
  emit();
}

export function deleteList(id) {
  if (id === 'inbox') return;
  state.lists = state.lists.filter((l) => l.id !== id);
  state.tasks.forEach((t) => { if (t.listId === id) t.listId = 'inbox'; });
  emit();
}

// ---------- Tasks ----------
export function sanitizeTask(t) {
  if (!t || typeof t.title !== 'string' || !t.title.trim()) return null;
  const now = Date.now();
  return {
    id: t.id || uid(),
    title: t.title.trim(),
    notes: typeof t.notes === 'string' ? t.notes : '',
    listId: t.listId || 'inbox',
    due: isValidKey(t.due) ? t.due : null,
    time: isValidKey(t.due) && isValidTime(t.time) ? t.time : null,
    duration: Number.isFinite(+t.duration) && +t.duration > 0 ? Math.round(+t.duration) : null,
    priority: [0, 1, 2, 3].includes(+t.priority) ? +t.priority : 0,
    tags: Array.isArray(t.tags) ? [...new Set(t.tags.map((x) => String(x).replace(/^#/, '').trim().toLowerCase()).filter(Boolean))] : [],
    subtasks: Array.isArray(t.subtasks)
      ? t.subtasks.filter((s) => s && s.title).map((s) => ({ id: s.id || uid(), title: String(s.title), done: !!s.done }))
      : [],
    repeat: REPEATS.some((r) => r.value === t.repeat) ? t.repeat : null,
    done: !!t.done,
    completedAt: t.done ? t.completedAt || now : null,
    createdAt: t.createdAt || now,
    updatedAt: t.updatedAt || now,
  };
}

export function getTask(id) {
  return state.tasks.find((t) => t.id === id);
}

export function addTask(data) {
  const task = sanitizeTask({ listId: state.settings.defaultListId, ...data, id: uid(), createdAt: Date.now() });
  if (!task) return null;
  if (!getList(task.listId)) task.listId = 'inbox';
  state.tasks.push(task);
  emit();
  return task;
}

export function updateTask(id, patch) {
  const t = getTask(id);
  if (!t) return;
  Object.assign(t, patch, { updatedAt: Date.now() });
  if (!t.due) t.time = null;
  emit();
}

export function deleteTask(id) {
  const idx = state.tasks.findIndex((t) => t.id === id);
  if (idx < 0) return null;
  const [removed] = state.tasks.splice(idx, 1);
  emit();
  return { task: removed, index: idx };
}

export function restoreTask(snapshot) {
  if (!snapshot) return;
  state.tasks.splice(Math.min(snapshot.index, state.tasks.length), 0, snapshot.task);
  emit();
}

export function nextOccurrence(key, repeat) {
  const base = key || todayKey();
  switch (repeat) {
    case 'daily': return addDays(base, 1);
    case 'weekly': return addDays(base, 7);
    case 'monthly': return addMonths(base, 1);
    case 'yearly': return addMonths(base, 12);
    case 'weekdays': {
      let n = addDays(base, 1);
      while ([0, 6].includes(fromKey(n).getDay())) n = addDays(n, 1);
      return n;
    }
    default: return null;
  }
}

/**
 * Toggle completion. A repeating task is not marked done: instead a completed copy is
 * logged and the original rolls forward to its next date (like TickTick).
 * Returns an undo function.
 */
export function toggleTask(id) {
  const t = getTask(id);
  if (!t) return () => {};
  const before = JSON.parse(JSON.stringify(t));
  if (!t.done && t.repeat) {
    const log = { ...JSON.parse(JSON.stringify(t)), id: uid(), done: true, completedAt: Date.now(), repeat: null };
    state.tasks.push(log);
    t.due = nextOccurrence(t.due, t.repeat);
    t.subtasks.forEach((s) => (s.done = false));
    t.updatedAt = Date.now();
    emit();
    return () => {
      state.tasks = state.tasks.filter((x) => x.id !== log.id);
      Object.assign(getTask(id) || {}, before);
      emit();
    };
  }
  t.done = !t.done;
  t.completedAt = t.done ? Date.now() : null;
  t.updatedAt = Date.now();
  emit();
  return () => {
    Object.assign(getTask(id) || {}, before);
    emit();
  };
}

export function clearCompleted() {
  const n = state.tasks.filter((t) => t.done).length;
  state.tasks = state.tasks.filter((t) => !t.done);
  emit();
  return n;
}

export function allTags() {
  const counts = new Map();
  state.tasks.forEach((t) => !t.done && t.tags.forEach((tag) => counts.set(tag, (counts.get(tag) || 0) + 1)));
  state.tasks.forEach((t) => t.tags.forEach((tag) => counts.has(tag) || counts.set(tag, 0)));
  return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

// ---------- Views ----------
export const SMART_LISTS = [
  { id: 'today', name: 'Today', icon: 'today' },
  { id: 'next7', name: 'Next 7 Days', icon: 'week' },
  { id: 'inbox', name: 'Inbox', icon: 'inbox' },
  { id: 'all', name: 'All', icon: 'all' },
  { id: 'completed', name: 'Completed', icon: 'done' },
];

/** Returns tasks for a view id: smart list id, list id, or "tag:<name>". */
export function tasksForView(viewId) {
  const t = todayKey();
  const week = addDays(t, 6);
  switch (viewId) {
    case 'today': return state.tasks.filter((x) => x.due && (x.done ? x.due === t : x.due <= t));
    case 'next7': return state.tasks.filter((x) => x.due && (x.done ? x.due >= t && x.due <= week : x.due <= week));
    case 'all': return state.tasks;
    case 'completed': return state.tasks.filter((x) => x.done);
    default:
      if (viewId.startsWith('tag:')) {
        const tag = viewId.slice(4);
        return state.tasks.filter((x) => x.tags.includes(tag));
      }
      return state.tasks.filter((x) => x.listId === viewId);
  }
}

export function countForView(viewId) {
  return tasksForView(viewId).filter((x) => !x.done).length;
}

export function tasksOnDate(key) {
  return state.tasks.filter((x) => x.due === key);
}

export function compareTasks(a, b) {
  if (a.done !== b.done) return a.done ? 1 : -1;
  if (a.done) return (b.completedAt || 0) - (a.completedAt || 0);
  const ad = a.due || '9999-99-99';
  const bd = b.due || '9999-99-99';
  if (ad !== bd) return ad < bd ? -1 : 1;
  const at = a.time || '99:99';
  const bt = b.time || '99:99';
  if (at !== bt) return at < bt ? -1 : 1;
  if (a.priority !== b.priority) return b.priority - a.priority;
  return a.createdAt - b.createdAt;
}

// ---------- Bulk import / replace ----------
export function replaceAll(data) {
  state = migrate(data);
  emit();
}

/** Merge lists + tasks. Lists are matched by id or by name (case-insensitive). */
export function mergeData({ lists = [], tasks = [] }) {
  const idMap = new Map();
  for (const l of lists) {
    if (!l || !l.name) continue;
    const existing = state.lists.find((x) => x.id === l.id) || state.lists.find((x) => x.name.toLowerCase() === String(l.name).toLowerCase());
    if (existing) {
      idMap.set(l.id || l.name, existing.id);
    } else {
      const created = { id: uid(), name: String(l.name), color: l.color || LIST_COLORS[state.lists.length % LIST_COLORS.length] };
      state.lists.push(created);
      idMap.set(l.id || l.name, created.id);
    }
  }
  const existingIds = new Set(state.tasks.map((t) => t.id));
  let added = 0;
  let updated = 0;
  for (const raw of tasks) {
    const resolveList = (v) => idMap.get(v) || (getList(v) ? v : null);
    if (raw.id && existingIds.has(raw.id)) {
      // Patch only the provided fields of an existing task.
      const existing = getTask(raw.id);
      const patch = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined));
      if ('listId' in patch) patch.listId = resolveList(patch.listId) || existing.listId;
      const clean = sanitizeTask({ ...existing, ...patch, updatedAt: Date.now() });
      if (clean) Object.assign(existing, clean);
      updated++;
      continue;
    }
    const clean = sanitizeTask({ ...raw, listId: resolveList(raw.listId) || 'inbox' });
    if (!clean) continue;
    clean.id = uid();
    state.tasks.push(clean);
    added++;
  }
  emit();
  return { added, updated };
}

export function exportData() {
  return JSON.parse(JSON.stringify({ app: 'Doable', ...state, exportedAt: new Date().toISOString() }));
}

export { toKey };
