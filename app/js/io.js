// Import / export: AI prompts, tolerant parsing of AI replies (JSON, Markdown checklists), iCalendar.
import { getState, getList, PRIORITIES, sanitizeTask } from './store.js';
import { todayKey, longLabel, normalizeDate, normalizeTime, toKey, addDays } from './dates.js';
import { parseQuickAdd } from './parse.js';

const PRIORITY_NAMES = ['none', 'low', 'medium', 'high'];

// ---------- Export for AI ----------
function taskForAI(t) {
  const out = { id: t.id, title: t.title };
  if (t.notes) out.notes = t.notes;
  out.list = getList(t.listId)?.name || 'Inbox';
  if (t.due) out.due = t.due;
  if (t.time) out.time = t.time;
  if (t.duration) out.duration = t.duration;
  if (t.priority) out.priority = PRIORITY_NAMES[t.priority];
  if (t.tags.length) out.tags = t.tags;
  if (t.repeat) out.repeat = t.repeat;
  if (t.subtasks.length) out.subtasks = t.subtasks.map((s) => (s.done ? { title: s.title, done: true } : s.title));
  if (t.done) out.done = true;
  return out;
}

export function tasksForAI({ scope = 'open', listId = null } = {}) {
  const { tasks } = getState();
  let sel = tasks;
  if (scope === 'open') sel = tasks.filter((t) => !t.done);
  if (scope === 'week') {
    const end = addDays(todayKey(), 6);
    sel = tasks.filter((t) => !t.done && t.due && t.due <= end);
  }
  if (listId) sel = sel.filter((t) => t.listId === listId);
  return sel.map(taskForAI);
}

export const SCHEMA_TEXT = `{
  "lists": [{ "name": "List name" }],
  "tasks": [
    {
      "title": "Required. Short, actionable",
      "notes": "Optional details",
      "list": "List name (existing or new; default Inbox)",
      "due": "YYYY-MM-DD (optional)",
      "time": "HH:MM 24h (optional, needs due)",
      "duration": 30,
      "priority": "none | low | medium | high",
      "tags": ["optional", "lowercase"],
      "repeat": "daily | weekdays | weekly | monthly | yearly (optional)",
      "subtasks": ["Optional checklist item", "Another"]
    }
  ]
}`;

function contextHeader() {
  const t = todayKey();
  const lists = getState().lists.map((l) => l.name).join(', ');
  return `Today is ${longLabel(t)} (${t}). My task lists: ${lists}.`;
}

export const ASK_PRESETS = [
  { label: 'Prioritize my day', text: 'Look at my tasks and tell me what I should focus on today, in what order, and why. Flag anything overdue.' },
  { label: 'Plan my week', text: 'Help me plan the next 7 days. Spread the work out realistically and suggest which day to do each task.' },
  { label: 'Break down big tasks', text: 'Find tasks that are vague or too big and break them into concrete subtasks.' },
  { label: 'What can I drop?', text: 'Which of these tasks could I delegate, defer, or drop entirely? Be honest.' },
];

export const CREATE_PRESETS = [
  { label: 'Weekly plan', text: 'Create a realistic plan for my week with tasks spread across each day.' },
  { label: 'Moving house', text: 'Create a checklist for moving to a new apartment in 4 weeks, scheduled backwards from the move date.' },
  { label: 'Study schedule', text: 'Make a 2-week study schedule for an exam, with daily 1-hour sessions and review days.' },
  { label: 'Workout routine', text: 'Create a 4-week beginner workout calendar, 3 days a week, with times at 7:00.' },
];

const REPLY_RULES = `Reply with a single JSON code block using exactly this format:
\`\`\`json
${SCHEMA_TEXT}
\`\`\`
Rules: use real dates relative to today; include "time" only for things that happen at a specific time (meetings, appointments, scheduled sessions) and "duration" in minutes for those; keep titles short; put detail in "notes". After the JSON you may add a one-paragraph summary.`;

/** Prompt to ask an AI about existing tasks (analysis / advice). */
export function buildAskPrompt(question, opts) {
  const tasks = tasksForAI(opts);
  return `${contextHeader()}

${question.trim() || ASK_PRESETS[0].text}

If you suggest changes I can import back into my to-do app, include them at the end as a JSON code block in this format, keeping the "id" of any existing task you modify (tasks without an id are created as new):
\`\`\`json
{ "tasks": [{ "id": "existing-id", "title": "...", "due": "YYYY-MM-DD" }] }
\`\`\`

My tasks (JSON):
\`\`\`json
${JSON.stringify(tasks, null, 1)}
\`\`\``;
}

/** Prompt to have an AI create tasks / a calendar. */
export function buildCreatePrompt(goal, { includeExisting = false } = {}) {
  let p = `${contextHeader()}

I use a to-do app that can import tasks. ${goal.trim() || CREATE_PRESETS[0].text}

${REPLY_RULES}`;
  if (includeExisting) {
    p += `\n\nFor context, avoid clashing with my existing open tasks:\n\`\`\`json\n${JSON.stringify(tasksForAI({ scope: 'open' }), null, 1)}\n\`\`\``;
  }
  return p;
}

// ---------- Import parsing ----------
function extractJSON(text) {
  const candidates = [];
  const fence = /```(?:json|JSON)?\s*\n?([\s\S]*?)```/g;
  let m;
  while ((m = fence.exec(text))) candidates.push(m[1]);
  const firstObj = text.indexOf('{');
  const firstArr = text.indexOf('[');
  const starts = [firstObj, firstArr].filter((i) => i >= 0).sort((a, b) => a - b);
  for (const s of starts) {
    const end = text.lastIndexOf(text[s] === '{' ? '}' : ']');
    if (end > s) candidates.push(text.slice(s, end + 1));
  }
  candidates.push(text);
  for (const c of candidates) {
    try {
      return JSON.parse(c.trim());
    } catch {
      // Tolerate trailing commas and smart quotes, common in pasted AI output.
      try {
        return JSON.parse(c.trim().replace(/[\u201c\u201d]/g, '"').replace(/,\s*([}\]])/g, '$1'));
      } catch {}
    }
  }
  return undefined;
}

function pick(o, ...keys) {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k];
  return undefined;
}

function normPriority(p) {
  if (p == null) return 0;
  if (typeof p === 'number') return p >= 3 ? 3 : p <= 0 ? 0 : Math.round(p);
  const s = String(p).toLowerCase();
  if (/high|urgent|critical|^p?1$/.test(s)) return 3;
  if (/med|normal|^p?2$/.test(s)) return 2;
  if (/low|^p?3$/.test(s)) return 1;
  return 0;
}

function normRepeat(r) {
  if (!r) return null;
  const s = String(r).toLowerCase();
  if (s.includes('weekday')) return 'weekdays';
  if (/\bdaily\b|\bday\b|every ?day|freq=daily/.test(s)) return 'daily';
  if (s.includes('week')) return 'weekly';
  if (s.includes('month')) return 'monthly';
  if (s.includes('year') || s.includes('annual')) return 'yearly';
  return null;
}

/** Convert one loosely-shaped task object into our raw task shape (listId holds a list *name* or id). */
function normalizeAITask(o) {
  if (typeof o === 'string') return { title: o };
  if (!o || typeof o !== 'object') return null;
  const title = pick(o, 'title', 'name', 'task', 'summary', 'text');
  if (!title) return null;
  let due = pick(o, 'due', 'dueDate', 'due_date', 'date', 'start', 'startDate', 'start_date', 'day');
  let time = pick(o, 'time', 'dueTime', 'due_time', 'startTime', 'start_time');
  // "2026-12-01T09:00" style combined values
  if (typeof due === 'string' && /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(due) && !time) time = due.replace(' ', 'T');
  // Only include fields the source actually had, so an AI edit like {id, due} patches just the date.
  const out = { title: String(title) };
  if (typeof o.id === 'string') out.id = o.id;
  const notes = pick(o, 'notes', 'description', 'details', 'note', 'content');
  if (notes !== undefined) out.notes = String(notes);
  const list = pick(o, 'list', 'listName', 'list_name', 'project', 'category', 'listId');
  if (list !== undefined) out.listId = String(list);
  if (due !== undefined) {
    out.due = normalizeDate(due);
    out.time = out.due ? normalizeTime(time) : null;
  } else if (time !== undefined) {
    out.time = normalizeTime(time);
  }
  const duration = pick(o, 'duration', 'durationMinutes', 'duration_minutes', 'minutes');
  if (duration !== undefined) out.duration = duration;
  if (o.priority !== undefined) out.priority = normPriority(o.priority);
  let tags = pick(o, 'tags', 'labels', 'categories');
  if (typeof tags === 'string') tags = tags.split(/[,\s]+/);
  if (Array.isArray(tags)) out.tags = tags;
  const rep = pick(o, 'repeat', 'recurrence', 'recurring', 'rrule');
  if (rep !== undefined) out.repeat = normRepeat(rep);
  const subs = pick(o, 'subtasks', 'checklist', 'items', 'steps');
  if (Array.isArray(subs)) {
    out.subtasks = subs.map((s) => (typeof s === 'string' ? { title: s } : { title: pick(s, 'title', 'name', 'text'), done: !!(s.done || s.completed) }));
  }
  const done = pick(o, 'done', 'completed');
  if (done !== undefined || o.status) out.done = !!done || /done|complete/i.test(String(o.status || ''));
  return out;
}

function fromMarkdown(text) {
  const tasks = [];
  let list = null;
  let parent = null;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const heading = raw.match(/^\s*#{1,6}\s+(.+?)\s*:?\s*$/) || raw.match(/^\s*\*\*(.+?)\*\*:?\s*$/);
    if (heading) { list = heading[1].replace(/[*_`]/g, '').trim(); parent = null; continue; }
    const item = raw.match(/^(\s*)(?:[-*+•]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.+)$/);
    if (!item) continue;
    const indent = item[1].replace(/\t/g, '  ').length;
    const done = item[2] && item[2].toLowerCase() === 'x';
    const content = item[3].replace(/\*\*/g, '').trim();
    if (indent >= 2 && parent) {
      parent.subtasks.push({ title: content, done });
      continue;
    }
    const q = parseQuickAdd(content);
    parent = {
      title: q.title || content, due: q.due, time: q.time, priority: q.priority, tags: q.tags,
      repeat: q.repeat, listId: q.listName || list || 'Inbox', subtasks: [], done,
    };
    tasks.push(parent);
  }
  return tasks;
}

/**
 * Parse anything a user might paste or upload. Returns
 * { kind: 'backup' | 'tasks', data?, lists, tasks, source } or throws with a friendly message.
 */
export function parseImport(text) {
  const src = String(text || '').trim();
  if (!src) throw new Error('Nothing to import — paste some text or choose a file.');

  if (/BEGIN:VCALENDAR/i.test(src)) {
    const tasks = parseICS(src);
    if (!tasks.length) throw new Error('No events or to-dos found in that calendar file.');
    return finalize(tasks, [], 'calendar (.ics)');
  }

  const json = extractJSON(src);
  if (json !== undefined) {
    if (json && json.app === 'Doable' && Array.isArray(json.tasks) && Array.isArray(json.lists)) {
      return { kind: 'backup', data: json, lists: json.lists, tasks: json.tasks, source: 'Doable backup' };
    }
    let rawTasks = [];
    let rawLists = [];
    if (Array.isArray(json)) rawTasks = json;
    else if (json && typeof json === 'object') {
      rawTasks = json.tasks || json.todos || json.items || json.events || [];
      rawLists = json.lists || json.projects || [];
      // Lists with nested tasks: { lists: [{ name, tasks: [...] }] }
      rawLists.forEach((l) => {
        if (l && Array.isArray(l.tasks)) rawTasks = rawTasks.concat(l.tasks.map((t) => (typeof t === 'string' ? { title: t, list: l.name } : { list: l.name, ...t })));
      });
      if (!rawTasks.length && json.title) rawTasks = [json];
    }
    const tasks = rawTasks.map(normalizeAITask).filter(Boolean);
    if (tasks.length) return finalize(tasks, rawLists, 'JSON');
  }

  const md = fromMarkdown(src);
  if (md.length) return finalize(md, [], 'checklist');

  // Last resort: one task per non-empty line.
  const lines = src.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length && lines.length <= 200) {
    return finalize(lines.map((l) => { const q = parseQuickAdd(l); return { ...q, title: q.title || l, listId: q.listName || 'Inbox' }; }), [], 'text');
  }
  throw new Error("Couldn't find any tasks in that. Ask the AI to reply with the JSON format from the prompt.");
}

function finalize(tasks, rawLists, source) {
  const lists = [];
  const seen = new Set();
  const addList = (name, color) => {
    if (!name) return;
    const key = String(name).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    lists.push({ name: String(name), color });
  };
  rawLists.forEach((l) => addList(typeof l === 'string' ? l : l?.name, l?.color));
  const existing = getState().lists;
  tasks.forEach((t) => {
    const byId = existing.find((l) => l.id === t.listId);
    if (byId) return;
    addList(t.listId);
  });
  // listId values are names here; mergeData maps names to ids (and creates missing lists).
  lists.forEach((l) => (l.id = l.name));
  const preview = tasks.map((t) => ({ ...t, _clean: sanitizeTask({ ...t, listId: 'inbox' }) })).filter((t) => t._clean);
  return { kind: 'tasks', lists, tasks: preview.map(({ _clean, ...t }) => t), source };
}

// ---------- iCalendar ----------
function icsEscape(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}
function icsUnescape(s) {
  return s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
}
function fold(line) {
  const out = [];
  let rest = line;
  while (rest.length > 74) { out.push(rest.slice(0, 74)); rest = ' ' + rest.slice(74); }
  out.push(rest);
  return out.join('\r\n');
}
const compactDate = (key) => key.replace(/-/g, '');
const RRULE = { daily: 'FREQ=DAILY', weekdays: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', weekly: 'FREQ=WEEKLY', monthly: 'FREQ=MONTHLY', yearly: 'FREQ=YEARLY' };

export function buildICS(tasks) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Doable//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Doable'];
  for (const t of tasks) {
    if (!t.due) continue;
    lines.push('BEGIN:VEVENT', `UID:${t.id}@doable`, `DTSTAMP:${stamp}`);
    if (t.time) {
      const start = new Date(`${t.due}T${t.time}:00`);
      const end = new Date(start.getTime() + (t.duration || 30) * 60000);
      const fmt = (d) => `${compactDate(toKey(d))}T${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}00`;
      lines.push(`DTSTART:${fmt(start)}`, `DTEND:${fmt(end)}`);
    } else {
      lines.push(`DTSTART;VALUE=DATE:${compactDate(t.due)}`, `DTEND;VALUE=DATE:${compactDate(addDays(t.due, 1))}`);
    }
    lines.push(`SUMMARY:${icsEscape((t.done ? '✓ ' : '') + t.title)}`);
    const desc = [t.notes, ...t.subtasks.map((s) => `${s.done ? '☑' : '☐'} ${s.title}`)].filter(Boolean).join('\n');
    if (desc) lines.push(`DESCRIPTION:${icsEscape(desc)}`);
    if (t.tags.length) lines.push(`CATEGORIES:${t.tags.map(icsEscape).join(',')}`);
    if (t.repeat && RRULE[t.repeat]) lines.push(`RRULE:${RRULE[t.repeat]}`);
    if (t.priority) lines.push(`PRIORITY:${[0, 9, 5, 1][t.priority]}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

function parseICSDate(value, params) {
  // 20261201, 20261201T090000, 20261201T090000Z
  const m = value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?/);
  if (!m) return { due: null, time: null };
  if (!m[4] || /VALUE=DATE(?!-)/i.test(params)) return { due: `${m[1]}-${m[2]}-${m[3]}`, time: null };
  const d = m[7]
    ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]))
    : new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  return { due: toKey(d), time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, date: d };
}

export function parseICS(text) {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const tasks = [];
  let cur = null;
  for (const line of lines) {
    if (/^BEGIN:(VEVENT|VTODO)/i.test(line)) { cur = { props: {} }; continue; }
    if (/^END:(VEVENT|VTODO)/i.test(line)) {
      if (cur) tasks.push(icsToTask(cur.props));
      cur = null;
      continue;
    }
    if (!cur) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const [name, ...params] = line.slice(0, idx).split(';');
    cur.props[name.toUpperCase()] = { value: line.slice(idx + 1), params: params.join(';') };
  }
  return tasks.filter((t) => t.title);
}

function icsToTask(p) {
  const v = (k) => (p[k] ? icsUnescape(p[k].value) : '');
  const startProp = p.DTSTART || p.DUE;
  const start = startProp ? parseICSDate(startProp.value, startProp.params) : { due: null, time: null };
  let duration = null;
  if (p.DTEND && start.date) {
    const end = parseICSDate(p.DTEND.value, p.DTEND.params);
    if (end.date) duration = Math.round((end.date - start.date) / 60000) || null;
  }
  const pr = +v('PRIORITY');
  const rrule = v('RRULE');
  const freq = (rrule.match(/FREQ=(\w+)/i) || [])[1];
  const repeat = freq === 'WEEKLY' && /BYDAY=MO,TU,WE,TH,FR(;|$)/i.test(rrule) ? 'weekdays' : normRepeat(freq);
  return {
    title: v('SUMMARY').replace(/^✓\s*/, ''),
    notes: v('DESCRIPTION'),
    due: start.due,
    time: start.time,
    duration,
    priority: !pr ? 0 : pr <= 4 ? 3 : pr === 5 ? 2 : 1,
    tags: v('CATEGORIES') ? v('CATEGORIES').split(',').map((s) => s.trim()) : [],
    repeat,
    listId: 'Inbox',
    subtasks: [],
    done: /COMPLETED/i.test(v('STATUS')) || /^✓/.test(v('SUMMARY')),
  };
}

// ---------- Helpers for sharing ----------
export function download(filename, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Share a file through the iOS share sheet when possible (lets you save to Files / send to apps). */
export async function shareOrDownload(filename, content, type) {
  try {
    const file = new File([content], filename, { type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: filename });
      return 'shared';
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return 'cancelled';
  }
  download(filename, content, type);
  return 'downloaded';
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

export const AI_TARGETS = {
  chatgpt: { name: 'ChatGPT', url: (q) => `https://chatgpt.com/?q=${encodeURIComponent(q)}`, base: 'https://chatgpt.com/' },
  claude: { name: 'Claude', url: (q) => `https://claude.ai/new?q=${encodeURIComponent(q)}`, base: 'https://claude.ai/new' },
};

export { PRIORITIES };
