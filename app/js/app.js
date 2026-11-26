import * as S from './store.js';
import { todayKey, addDays, diffDays, fromKey, toKey, relativeLabel, longLabel, formatTime, MONTHS_LONG, WEEKDAYS } from './dates.js';
import { parseQuickAdd } from './parse.js';
import * as IO from './io.js';

// ---------------------------------------------------------------- UI state
const UI_KEY = 'doable:ui';
const ui = Object.assign(
  {
    tab: 'tasks',
    view: 'today',
    sort: 'date', // date | priority | title
    collapsed: { completed: true },
    calMonth: null, // "YYYY-MM-01"
    calSel: todayKey(),
    searchOpen: false,
    search: '',
    ai: { askQ: '', scope: 'open', createGoal: '', includeExisting: false, importText: '' },
  },
  (() => { try { return JSON.parse(localStorage.getItem(UI_KEY)) || {}; } catch { return {}; } })(),
);
ui.calSel = todayKey();
ui.calMonth = null;
ui.searchOpen = false;
ui.search = '';
const saveUI = () => {
  const { tab, view, sort, collapsed, ai } = ui;
  try { localStorage.setItem(UI_KEY, JSON.stringify({ tab, view, sort, collapsed, ai })); } catch {}
};

// ---------------------------------------------------------------- helpers
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
const icon = (name, cls = '') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const viewEl = $('#view');
const prioColor = (p) => S.PRIORITIES[p]?.color || 'var(--muted)';
const haptic = () => { try { navigator.vibrate && navigator.vibrate(8); } catch {} };

function viewName(id) {
  const smart = S.SMART_LISTS.find((s) => s.id === id);
  if (smart) return smart.name;
  if (id.startsWith('tag:')) return '#' + id.slice(4);
  return S.getList(id)?.name || 'Inbox';
}
function viewExists(id) {
  if (S.SMART_LISTS.some((s) => s.id === id)) return true;
  if (id.startsWith('tag:')) return S.allTags().some(([t]) => t === id.slice(4));
  return !!S.getList(id);
}

// ---------------------------------------------------------------- toast
let toastTimer;
function toast(msg, action) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button>${esc(action.label)}</button>` : ''}`;
  if (action) el.querySelector('button').onclick = () => { action.run(); el.classList.remove('show'); };
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), action ? 4500 : 2400);
}

// ---------------------------------------------------------------- theme
function applyTheme() {
  const t = S.getSettings().theme;
  if (t === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t);
  const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  $$('meta[name="theme-color"]').forEach((m) => {
    m.setAttribute('content', dark ? '#111317' : '#f7f8fa');
    if (t !== 'auto') m.removeAttribute('media');
  });
}

// ---------------------------------------------------------------- keyboard (iOS visual viewport)
if (window.visualViewport) {
  const vv = window.visualViewport;
  const onVV = () => {
    const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    document.documentElement.style.setProperty('--kb', kb > 60 ? `${kb}px` : '0px');
    $$('.sheet').forEach((s) => s.classList.toggle('kb-open', kb > 60));
  };
  vv.addEventListener('resize', onVV);
  vv.addEventListener('scroll', onVV);
}

// ---------------------------------------------------------------- sheets
function openSheet({ title = '', body = '', actions = '', onClose, headExtra = '', cls = '' }) {
  const wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.innerHTML = `
    <div class="sheet-scrim"></div>
    <div class="sheet ${cls}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="sheet-grab"></div>
      ${title || headExtra ? `<div class="sheet-head"><h2>${esc(title)}</h2>${headExtra}<button class="icon-btn" data-sheet-close aria-label="Close">${icon('x')}</button></div>` : ''}
      <div class="sheet-body">${body}</div>
      ${actions ? `<div class="sheet-actions">${actions}</div>` : ''}
    </div>`;
  $('#sheet-root').appendChild(wrap);
  const sheet = $('.sheet', wrap);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.activeElement?.blur?.();
    wrap.classList.add('closing');
    sheet.classList.add('closing');
    setTimeout(() => wrap.remove(), 200);
    onClose && onClose();
  };
  $('.sheet-scrim', wrap).addEventListener('click', close);
  wrap.addEventListener('click', (e) => { if (e.target.closest('[data-sheet-close]')) close(); });
  // Drag the grab handle / header down to dismiss.
  let startY = null;
  const head = $('.sheet-grab', wrap);
  const dragZone = [head, $('.sheet-head', wrap)].filter(Boolean);
  dragZone.forEach((z) => {
    z.addEventListener('touchstart', (e) => { startY = e.touches[0].clientY; sheet.style.transition = 'none'; }, { passive: true });
    z.addEventListener('touchmove', (e) => {
      if (startY == null) return;
      const dy = Math.max(0, e.touches[0].clientY - startY);
      sheet.style.transform = `translateY(${dy}px)`;
    }, { passive: true });
    z.addEventListener('touchend', (e) => {
      if (startY == null) return;
      const dy = e.changedTouches[0].clientY - startY;
      startY = null;
      sheet.style.transition = 'transform .2s';
      if (dy > 90) { sheet.style.transform = 'translateY(100%)'; close(); } else sheet.style.transform = '';
    });
  });
  return { wrap, sheet, body: $('.sheet-body', wrap), close };
}

function closeAllSheets() {
  $$('#sheet-root .sheet-wrap').forEach((w) => w.remove());
}

// ---------------------------------------------------------------- popover menu
function showMenu(anchor, items) {
  const scrim = document.createElement('div');
  scrim.className = 'menu-scrim';
  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.innerHTML = items
    .map((it, i) => (it === '-' ? '<hr>' : `<button data-i="${i}" class="${it.on ? 'on' : ''}" style="${it.danger ? 'color:var(--danger)' : ''}">${it.icon ? icon(it.icon) : ''}<span>${it.html || esc(it.label)}</span></button>`))
    .join('');
  document.body.append(scrim, menu);
  const r = anchor.getBoundingClientRect();
  const mw = Math.max(220, menu.offsetWidth);
  let left = Math.min(window.innerWidth - mw - 10, Math.max(10, r.right - mw));
  let top = r.bottom + 6;
  if (top + menu.offsetHeight > window.innerHeight - 20) {
    top = Math.max(10, r.top - menu.offsetHeight - 6);
    menu.style.transformOrigin = 'bottom right';
  }
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  const close = () => { scrim.remove(); menu.remove(); };
  scrim.addEventListener('click', close);
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    const it = items[+b.dataset.i];
    close();
    it.run && it.run();
  });
}

// ---------------------------------------------------------------- task row
function dueLabel(t) {
  if (!t.due) return '';
  const diff = diffDays(t.due, todayKey());
  const cls = !t.done && diff < 0 ? 'overdue' : diff === 0 ? 'today' : '';
  return `<span class="due ${cls}">${icon('cal')}${esc(relativeLabel(t.due))}${t.time ? ' ' + esc(formatTime(t.time)) : ''}</span>`;
}

function taskRow(t, { showList = true, showDate = true } = {}) {
  const list = S.getList(t.listId);
  const subDone = t.subtasks.filter((s) => s.done).length;
  const meta = [
    showDate ? dueLabel(t) : t.time ? `<span>${icon('clock')}${esc(formatTime(t.time))}</span>` : '',
    t.repeat ? `<span>${icon('repeat')}</span>` : '',
    t.subtasks.length ? `<span>${icon('sub')}${subDone}/${t.subtasks.length}</span>` : '',
    t.notes ? `<span>${icon('notes')}</span>` : '',
    ...t.tags.map((g) => `<span class="tag">#${esc(g)}</span>`),
  ].filter(Boolean).join('');
  return `
  <div class="task ${t.done ? 'done' : ''}" data-id="${t.id}">
    <div class="swipe-bg right">${icon('check')}&nbsp;${t.done ? 'Undo' : 'Done'}</div>
    <div class="swipe-bg left">Delete&nbsp;${icon('trash')}</div>
    <div class="task-inner">
      <button class="check ${t.done ? 'on' : ''}" style="--pc:${prioColor(t.priority)}" data-act="toggle" aria-label="${t.done ? 'Mark not done' : 'Complete'}">${icon('check')}</button>
      <div class="task-body" data-act="open">
        <div class="task-title">${esc(t.title)}</div>
        ${meta ? `<div class="task-meta">${meta}</div>` : ''}
      </div>
      ${showList && list && list.id !== 'inbox' ? `<div class="task-right"><span class="list-dot" style="background:${esc(list.color)}"></span></div>` : ''}
    </div>
  </div>`;
}

function groupHTML(g, opts) {
  const collapsed = !!ui.collapsed[g.key];
  return `
  <section class="group">
    <div class="group-head ${g.cls || ''} ${g.collapsible ? 'collapsible' : ''} ${collapsed ? 'collapsed' : ''}" ${g.collapsible ? `data-collapse="${g.key}"` : ''}>
      ${g.collapsible ? icon('down') : ''}<span>${esc(g.title)}</span><span class="count">${g.tasks.length}</span>
    </div>
    ${collapsed ? '' : `<div class="cards">${g.tasks.map((t) => taskRow(t, opts)).join('')}</div>`}
  </section>`;
}

function buildGroups(tasks, viewId) {
  const t = todayKey();
  const open = tasks.filter((x) => !x.done).sort(S.compareTasks);
  const done = tasks.filter((x) => x.done).sort(S.compareTasks);
  const groups = [];

  if (viewId === 'completed') {
    const by = new Map();
    for (const x of done) {
      const k = x.completedAt ? toKey(new Date(x.completedAt)) : 'unknown';
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(x);
    }
    for (const [k, list] of by) groups.push({ key: 'c-' + k, title: k === 'unknown' ? 'Earlier' : diffDays(k, t) === 0 ? 'Today' : diffDays(k, t) === -1 ? 'Yesterday' : longLabel(k), tasks: list });
    return groups;
  }

  if (ui.sort === 'priority') {
    [3, 2, 1, 0].forEach((p) => {
      const list = open.filter((x) => x.priority === p);
      if (list.length) groups.push({ key: 'p' + p, title: p ? `${S.PRIORITIES[p].label} priority` : 'No priority', tasks: list });
    });
  } else if (ui.sort === 'title') {
    if (open.length) groups.push({ key: 'all', title: 'Tasks', tasks: [...open].sort((a, b) => a.title.localeCompare(b.title)) });
  } else {
    const buckets = { overdue: [], today: [], tomorrow: [], week: [], later: [], none: [] };
    const perDay = new Map();
    for (const x of open) {
      if (!x.due) { buckets.none.push(x); continue; }
      const d = diffDays(x.due, t);
      if (d < 0) buckets.overdue.push(x);
      else if (d === 0) buckets.today.push(x);
      else if (d === 1) buckets.tomorrow.push(x);
      else if (d < 7) {
        if (viewId === 'next7') {
          if (!perDay.has(x.due)) perDay.set(x.due, []);
          perDay.get(x.due).push(x);
        } else buckets.week.push(x);
      } else buckets.later.push(x);
    }
    if (buckets.overdue.length) groups.push({ key: 'overdue', title: 'Overdue', tasks: buckets.overdue, cls: 'overdue' });
    if (buckets.today.length) groups.push({ key: 'today', title: 'Today', tasks: buckets.today });
    if (buckets.tomorrow.length) groups.push({ key: 'tomorrow', title: 'Tomorrow', tasks: buckets.tomorrow });
    for (const [k, list] of [...perDay].sort()) groups.push({ key: 'd' + k, title: longLabel(k), tasks: list });
    if (buckets.week.length) groups.push({ key: 'week', title: 'Next 7 Days', tasks: buckets.week });
    if (buckets.later.length) groups.push({ key: 'later', title: 'Later', tasks: buckets.later });
    if (buckets.none.length) groups.push({ key: 'none', title: 'No Date', tasks: buckets.none });
  }
  if (done.length && S.getSettings().showCompleted) {
    groups.push({ key: 'completed', title: 'Completed', tasks: done, collapsible: true });
  }
  return groups;
}

// ---------------------------------------------------------------- Tasks tab
function emptyState(viewId) {
  const m = {
    today: ['All clear for today', 'Enjoy your day — or tap + to add something.'],
    next7: ['Nothing planned this week', 'Tap + to schedule a task.'],
    completed: ['No completed tasks yet', 'Tasks you finish show up here.'],
  }[viewId] || ['No tasks here', 'Tap + to add one, or use the AI tab to generate a plan.'];
  return `<div class="empty"><div class="art">${icon(viewId === 'completed' ? 'done' : 'tasks')}</div><h3>${m[0]}</h3><p>${m[1]}</p></div>`;
}

function searchResults(q) {
  const s = q.toLowerCase();
  return S.getState().tasks.filter((t) =>
    t.title.toLowerCase().includes(s) || t.notes.toLowerCase().includes(s) ||
    t.tags.some((g) => g.includes(s.replace(/^#/, ''))) || t.subtasks.some((x) => x.title.toLowerCase().includes(s)));
}

function tasksBodyHTML() {
  if (ui.searchOpen && ui.search.trim()) {
    const res = searchResults(ui.search.trim()).sort(S.compareTasks);
    return res.length
      ? `<section class="group"><div class="group-head"><span>Results</span><span class="count">${res.length}</span></div><div class="cards">${res.map((t) => taskRow(t)).join('')}</div></section>`
      : `<div class="empty"><h3>No matches</h3><p>Try a different word or #tag.</p></div>`;
  }
  const isList = !!S.getList(ui.view) && ui.view !== 'inbox';
  const groups = buildGroups(S.tasksForView(ui.view), ui.view);
  return groups.length ? groups.map((g) => groupHTML(g, { showList: !isList })).join('') : emptyState(ui.view);
}

function renderTasks() {
  if (!viewExists(ui.view)) ui.view = 'today';
  viewEl.innerHTML = `
    <header class="header">
      <button class="icon-btn" data-act="drawer" aria-label="Lists">${icon('menu')}</button>
      <h1>${esc(viewName(ui.view))}</h1>
      <button class="icon-btn" data-act="search" aria-label="Search">${icon('search')}</button>
      <button class="icon-btn" data-act="view-menu" aria-label="More">${icon('more')}</button>
    </header>
    ${ui.searchOpen ? `<div class="search-box">${icon('search')}<input id="search" type="search" placeholder="Search tasks, notes, #tags" value="${esc(ui.search)}" autocomplete="off" enterkeyhint="search"><button class="icon-btn" data-act="search-close" style="width:30px;height:30px" aria-label="Close search">${icon('x')}</button></div>` : ''}
    <div id="task-body">${tasksBodyHTML()}</div>`;
}

/** Update just the list (keeps header/search input intact). */
function refreshTaskBody() {
  const b = $('#task-body');
  if (b) b.innerHTML = tasksBodyHTML();
  else render();
}

function viewMenu(anchor) {
  const s = S.getSettings();
  const items = [
    { label: 'Sort by date', icon: 'cal', on: ui.sort === 'date', run: () => { ui.sort = 'date'; saveUI(); render(); } },
    { label: 'Sort by priority', icon: 'flag', on: ui.sort === 'priority', run: () => { ui.sort = 'priority'; saveUI(); render(); } },
    { label: 'Sort by title', icon: 'sort', on: ui.sort === 'title', run: () => { ui.sort = 'title'; saveUI(); render(); } },
    '-',
    { label: s.showCompleted ? 'Hide completed' : 'Show completed', icon: 'done', run: () => S.updateSettings({ showCompleted: !s.showCompleted }) },
  ];
  const list = S.getList(ui.view);
  if (list && !list.system) {
    items.push('-',
      { label: 'Edit list', icon: 'list', run: () => editList(list.id) },
      { label: 'Delete list', icon: 'trash', danger: true, run: () => {
        if (confirm(`Delete "${list.name}"? Its tasks move to Inbox.`)) { S.deleteList(list.id); ui.view = 'inbox'; saveUI(); render(); }
      } });
  }
  const doneHere = S.tasksForView(ui.view).filter((t) => t.done).length;
  if (ui.view === 'completed' && doneHere) {
    items.push('-', { label: 'Clear all completed', icon: 'trash', danger: true, run: () => {
      if (confirm(`Permanently delete ${doneHere} completed task(s)?`)) toast(`Deleted ${S.clearCompleted()} tasks`);
    } });
  }
  showMenu(anchor, items);
}

// ---------------------------------------------------------------- Drawer
function renderDrawer() {
  const p = $('#drawer-panel');
  const navItem = (id, name, ic, color) => {
    const n = S.countForView(id);
    return `<button class="nav-item ${ui.view === id ? 'active' : ''}" data-view="${esc(id)}">
      ${color ? `<svg style="color:${esc(color)}"><use href="#i-list"/></svg>` : icon(ic)}
      <span>${esc(name)}</span>${n ? `<span class="n">${n}</span>` : ''}</button>`;
  };
  const { lists } = S.getState();
  const tags = S.allTags();
  p.innerHTML = `
    <div class="drawer-title"><img src="icons/icon-192.png" alt="">Doable</div>
    ${S.SMART_LISTS.map((s) => navItem(s.id, s.name, s.icon)).join('')}
    <div class="nav-section"><span>Lists</span><button data-act="add-list" aria-label="Add list">${icon('plus')}</button></div>
    ${lists.filter((l) => !l.system).map((l) => navItem(l.id, l.name, null, l.color)).join('') || '<p class="hint" style="padding:0 12px">Tap + to create a list.</p>'}
    ${tags.length ? `<div class="nav-section"><span>Tags</span></div>${tags.map(([t]) => navItem('tag:' + t, t, 'tag')).join('')}` : ''}`;
}
function openDrawer() { renderDrawer(); $('#drawer').classList.add('open'); $('#drawer').setAttribute('aria-hidden', 'false'); }
function closeDrawer() { $('#drawer').classList.remove('open'); $('#drawer').setAttribute('aria-hidden', 'true'); }

$('#drawer').addEventListener('click', (e) => {
  if (e.target.closest('[data-close-drawer]')) return closeDrawer();
  const v = e.target.closest('[data-view]');
  if (v) { ui.view = v.dataset.view; ui.tab = 'tasks'; ui.searchOpen = false; saveUI(); closeDrawer(); render(); viewEl.scrollTop = 0; return; }
  if (e.target.closest('[data-act="add-list"]')) { closeDrawer(); editList(null); }
});

// Swipe from the left edge to open the drawer.
(() => {
  let sx = null, sy = null;
  document.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    sx = ui.tab === 'tasks' && t.clientX < 24 && !$('.sheet-wrap') ? t.clientX : null;
    sy = t.clientY;
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    if (sx == null) return;
    const t = e.changedTouches[0];
    if (t.clientX - sx > 60 && Math.abs(t.clientY - sy) < 50) openDrawer();
    sx = null;
  });
})();

function editList(id) {
  const list = id ? S.getList(id) : null;
  let color = list?.color || S.LIST_COLORS[S.getState().lists.length % S.LIST_COLORS.length];
  const sh = openSheet({
    title: list ? 'Edit list' : 'New list',
    body: `
      <input class="text-input" id="list-name" placeholder="List name" value="${esc(list?.name || '')}" maxlength="60" enterkeyhint="done">
      <div class="section-label">Color</div>
      <div class="color-row">${S.LIST_COLORS.map((c) => `<button class="color-swatch ${c === color ? 'on' : ''}" style="--c:${c}" data-c="${c}" aria-label="Color ${c}"></button>`).join('')}</div>`,
    actions: `<button class="btn" data-sheet-close>Cancel</button><button class="btn primary" id="list-save">${list ? 'Save' : 'Create'}</button>`,
  });
  const input = $('#list-name', sh.wrap);
  input.focus();
  sh.body.addEventListener('click', (e) => {
    const sw = e.target.closest('[data-c]');
    if (!sw) return;
    color = sw.dataset.c;
    $$('.color-swatch', sh.body).forEach((b) => b.classList.toggle('on', b === sw));
  });
  const save = () => {
    const name = input.value.trim();
    if (!name) { input.focus(); return; }
    if (list) S.updateList(list.id, { name, color });
    else { const l = S.addList(name, color); ui.view = l.id; ui.tab = 'tasks'; saveUI(); }
    sh.close();
    render();
  };
  $('#list-save', sh.wrap).onclick = save;
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
}

// ---------------------------------------------------------------- Quick add
function quickAddDefaults() {
  const d = {};
  if (ui.tab === 'calendar') d.due = ui.calSel;
  else if (ui.view === 'today' || ui.view === 'next7') d.due = todayKey();
  if (S.getList(ui.view)) d.listId = ui.view;
  if (ui.view.startsWith('tag:')) d.tags = [ui.view.slice(4)];
  return d;
}

function openQuickAdd(defaults = quickAddDefaults()) {
  const manual = {}; // explicit picks override parsed text
  const sh = openSheet({
    cls: 'qa-sheet',
    body: `
      <div class="qa">
        <input class="qa-input" id="qa-title" placeholder="What would you like to do?" autocomplete="off" enterkeyhint="send">
        <textarea class="qa-notes" id="qa-notes" rows="1" placeholder="Description"></textarea>
        <div class="qa-chips" id="qa-chips"></div>
        <div class="qa-bar">
          <span class="icon-btn" id="qa-date-btn" aria-label="Date">${icon('cal')}<input type="date" class="hidden-input" id="qa-date"></span>
          <button class="icon-btn" id="qa-prio" aria-label="Priority">${icon('flag')}</button>
          <button class="icon-btn" id="qa-list" aria-label="List">${icon('inbox')}</button>
          <button class="icon-btn" id="qa-tag" aria-label="Tag">${icon('tag')}</button>
          <span class="spacer"></span>
          <button class="send-btn" id="qa-send" aria-label="Add" disabled>${icon('check')}</button>
        </div>
      </div>`,
  });
  sh.body.style.padding = '0';
  const title = $('#qa-title', sh.wrap);
  const notes = $('#qa-notes', sh.wrap);
  title.focus(); // synchronous with the tap so iOS shows the keyboard

  const compute = () => {
    const p = parseQuickAdd(title.value);
    const listFromName = p.listName ? S.getState().lists.find((l) => l.name.toLowerCase().replace(/\s+/g, '') === p.listName.toLowerCase()) : null;
    return {
      title: p.title,
      due: manual.due !== undefined ? manual.due : p.due || defaults.due || null,
      time: manual.due !== undefined ? (manual.due ? p.time : null) : p.time,
      priority: manual.priority ?? (p.priority || defaults.priority || 0),
      listId: manual.listId || listFromName?.id || defaults.listId || S.getSettings().defaultListId,
      tags: [...new Set([...(defaults.tags || []), ...p.tags])],
      repeat: p.repeat,
      newListName: p.listName && !listFromName ? p.listName : null,
    };
  };
  const refresh = () => {
    const c = compute();
    const chips = [];
    if (c.due) chips.push(`<span class="chip accent btn" data-chip="due">${icon('cal')}${esc(relativeLabel(c.due))}${c.time ? ' ' + esc(formatTime(c.time)) : ''}${icon('x', 'x')}</span>`);
    if (c.repeat) chips.push(`<span class="chip accent">${icon('repeat')}${esc(S.REPEATS.find((r) => r.value === c.repeat).label)}</span>`);
    if (c.priority) chips.push(`<span class="chip btn" data-chip="prio" style="color:${prioColor(c.priority)}">${icon('flag')}${S.PRIORITIES[c.priority].label}</span>`);
    const list = S.getList(c.listId);
    if (c.newListName) chips.push(`<span class="chip">${icon('plus')}New list “${esc(c.newListName)}”</span>`);
    else if (list && list.id !== 'inbox') chips.push(`<span class="chip"><span class="list-dot" style="background:${esc(list.color)}"></span>${esc(list.name)}</span>`);
    c.tags.forEach((t) => chips.push(`<span class="chip accent">#${esc(t)}</span>`));
    $('#qa-chips', sh.wrap).innerHTML = chips.join('');
    $('#qa-send', sh.wrap).disabled = !c.title;
    $('#qa-date-btn', sh.wrap).classList.toggle('set', !!c.due);
    $('#qa-prio', sh.wrap).classList.toggle('set', !!c.priority);
    $('#qa-prio', sh.wrap).style.color = c.priority ? prioColor(c.priority) : '';
    $('#qa-list', sh.wrap).classList.toggle('set', c.listId !== 'inbox');
    $('#qa-date', sh.wrap).value = c.due || '';
  };
  refresh();
  title.addEventListener('input', refresh);
  notes.addEventListener('input', () => { notes.style.height = 'auto'; notes.style.height = notes.scrollHeight + 'px'; });

  const submit = () => {
    const c = compute();
    if (!c.title) return;
    let listId = c.listId;
    if (c.newListName) listId = S.addList(c.newListName).id;
    const task = S.addTask({ title: c.title, notes: notes.value.trim(), due: c.due, time: c.time, priority: c.priority, listId, tags: c.tags, repeat: c.repeat });
    haptic();
    title.value = '';
    notes.value = '';
    notes.style.height = '';
    delete manual.due;
    delete manual.priority;
    refresh();
    title.focus();
    const where = task.due ? relativeLabel(task.due) : S.getList(task.listId)?.name;
    toast(`Added to ${where}`, { label: 'Undo', run: () => S.deleteTask(task.id) });
  };
  $('#qa-send', sh.wrap).addEventListener('click', submit);
  title.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); } });

  $('#qa-date', sh.wrap).addEventListener('change', (e) => { manual.due = e.target.value || null; refresh(); });
  $('#qa-chips', sh.wrap).addEventListener('click', (e) => {
    const chip = e.target.closest('[data-chip]');
    if (!chip) return;
    if (chip.dataset.chip === 'due') { manual.due = null; refresh(); }
    if (chip.dataset.chip === 'prio') { manual.priority = 0; refresh(); }
  });
  $('#qa-prio', sh.wrap).addEventListener('click', (e) => {
    const cur = compute().priority;
    showMenu(e.currentTarget, [3, 2, 1, 0].map((p) => ({
      html: `<span style="color:${prioColor(p)}">${S.PRIORITIES[p].label} priority</span>`, icon: 'flag', on: cur === p,
      run: () => { manual.priority = p; refresh(); title.focus(); },
    })));
  });
  $('#qa-list', sh.wrap).addEventListener('click', (e) => {
    const cur = compute().listId;
    showMenu(e.currentTarget, S.getState().lists.map((l) => ({
      html: `<span class="list-dot" style="background:${esc(l.color)};display:inline-block;margin-right:8px"></span>${esc(l.name)}`, on: cur === l.id,
      run: () => { manual.listId = l.id; refresh(); title.focus(); },
    })));
  });
  $('#qa-tag', sh.wrap).addEventListener('click', () => {
    const v = title.value;
    title.value = v + (v && !v.endsWith(' ') ? ' #' : '#');
    title.focus();
    refresh();
  });
}

// ---------------------------------------------------------------- Task detail
function openTask(id) {
  const task = S.getTask(id);
  if (!task) return;
  const sh = openSheet({
    headExtra: `<button class="icon-btn" id="d-more" aria-label="More">${icon('more')}</button>`,
    title: ' ',
    body: '',
    onClose: () => render(),
  });
  const draw = () => {
    const t = S.getTask(id);
    if (!t) { sh.close(); return; }
    const scroll = sh.body.scrollTop;
    const listOpts = S.getState().lists.map((l) => `<option value="${esc(l.id)}" ${l.id === t.listId ? 'selected' : ''}>${esc(l.name)}</option>`).join('');
    const repOpts = S.REPEATS.map((r) => `<option value="${r.value ?? ''}" ${r.value === t.repeat ? 'selected' : ''}>${r.label}</option>`).join('');
    sh.body.innerHTML = `
      <div class="detail-top">
        <button class="check ${t.done ? 'on' : ''}" style="--pc:${prioColor(t.priority)}" id="d-toggle" aria-label="Toggle done">${icon('check')}</button>
        <textarea class="detail-title" id="d-title" rows="1" placeholder="Task name" enterkeyhint="done">${esc(t.title)}</textarea>
      </div>
      <div class="field-list">
        <div class="field">${icon('cal')}<label for="d-due">Date</label>
          <input type="date" id="d-due" value="${t.due || ''}">${t.due ? `<button class="clear" data-clear="due" aria-label="Clear date">${icon('x')}</button>` : ''}</div>
        ${t.due ? `
        <div class="field">${icon('clock')}<label for="d-time">Time</label>
          <input type="time" id="d-time" value="${t.time || ''}">${t.time ? `<button class="clear" data-clear="time" aria-label="Clear time">${icon('x')}</button>` : ''}</div>
        ${t.time ? `<div class="field">${icon('clock')}<label for="d-dur">Duration (min)</label><input type="number" id="d-dur" inputmode="numeric" min="5" step="5" placeholder="—" value="${t.duration || ''}"></div>` : ''}
        <div class="field">${icon('repeat')}<label for="d-rep">Repeat</label><select id="d-rep">${repOpts}</select></div>` : ''}
        <div class="field">${icon('flag')}<span class="label">Priority</span>
          <div class="prio-row">${[3, 2, 1, 0].map((p) => `<button class="prio-btn ${t.priority === p ? 'on' : ''}" style="--pc:${prioColor(p)}" data-prio="${p}" aria-label="${S.PRIORITIES[p].label}">${icon('flag')}</button>`).join('')}</div></div>
        <div class="field">${icon('inbox')}<label for="d-list">List</label><select id="d-list">${listOpts}</select></div>
        <div class="field">${icon('tag')}<div class="tags-edit">${t.tags.map((g) => `<span class="chip accent btn" data-untag="${esc(g)}">#${esc(g)}${icon('x', 'x')}</span>`).join('')}<input id="d-tag" placeholder="Add tag" autocomplete="off" autocapitalize="off" enterkeyhint="done"></div></div>
      </div>
      <div class="section-label">Subtasks</div>
      <div class="subtasks">
        ${t.subtasks.map((s) => `
          <div class="sub ${s.done ? 'done' : ''}" data-sub="${s.id}">
            <button class="check ${s.done ? 'on' : ''}" data-subtoggle aria-label="Toggle subtask">${icon('check')}</button>
            <input value="${esc(s.title)}" data-subedit enterkeyhint="done">
            <button class="del" data-subdel aria-label="Delete subtask">${icon('x')}</button>
          </div>`).join('')}
        <div class="sub"><span style="width:19px;display:grid;place-items:center;color:var(--muted)">${icon('plus')}</span><input id="d-newsub" placeholder="Add subtask" enterkeyhint="done"></div>
      </div>
      <div class="section-label">Notes</div>
      <textarea class="notes" id="d-notes" placeholder="Add notes…">${esc(t.notes)}</textarea>
      <div class="detail-foot">
        <span>Created ${new Date(t.createdAt).toLocaleDateString()}</span>
        <button class="danger-btn" id="d-delete">${icon('trash')}Delete</button>
      </div>`;
    sh.body.scrollTop = scroll;
    const ttl = $('#d-title', sh.body);
    const fit = () => { ttl.style.height = 'auto'; ttl.style.height = ttl.scrollHeight + 'px'; };
    fit();
    ttl.addEventListener('input', () => { fit(); const v = ttl.value.replace(/\n/g, ' '); if (v.trim()) S.updateTask(id, { title: v.trim() }); });
    ttl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ttl.blur(); } });
    const notesEl = $('#d-notes', sh.body);
    const fitN = () => { notesEl.style.height = 'auto'; notesEl.style.height = Math.max(90, notesEl.scrollHeight) + 'px'; };
    fitN();
    notesEl.addEventListener('input', () => { fitN(); S.updateTask(id, { notes: notesEl.value }); });
    $('#d-due', sh.body).addEventListener('change', (e) => { S.updateTask(id, { due: e.target.value || null }); draw(); });
    $('#d-time', sh.body)?.addEventListener('change', (e) => { S.updateTask(id, { time: e.target.value || null }); draw(); });
    $('#d-dur', sh.body)?.addEventListener('change', (e) => S.updateTask(id, { duration: +e.target.value > 0 ? Math.round(+e.target.value) : null }));
    $('#d-rep', sh.body)?.addEventListener('change', (e) => S.updateTask(id, { repeat: e.target.value || null }));
    $('#d-list', sh.body).addEventListener('change', (e) => S.updateTask(id, { listId: e.target.value }));
    const tagIn = $('#d-tag', sh.body);
    const addTag = () => {
      const v = tagIn.value.replace(/^#/, '').trim().toLowerCase().replace(/\s+/g, '-');
      if (!v) return;
      const cur = S.getTask(id);
      if (!cur.tags.includes(v)) S.updateTask(id, { tags: [...cur.tags, v] });
      draw();
      $('#d-tag', sh.body).focus();
    };
    tagIn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ',' || e.key === ' ') { e.preventDefault(); addTag(); } });
    tagIn.addEventListener('blur', () => { if (tagIn.value.trim()) addTag(); });
    const newSub = $('#d-newsub', sh.body);
    newSub.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !newSub.value.trim()) return;
      e.preventDefault();
      const cur = S.getTask(id);
      S.updateTask(id, { subtasks: [...cur.subtasks, { id: S.uid(), title: newSub.value.trim(), done: false }] });
      draw();
      $('#d-newsub', sh.body).focus();
    });
    $$('[data-subedit]', sh.body).forEach((inp) => {
      inp.addEventListener('change', () => {
        const sid = inp.closest('[data-sub]').dataset.sub;
        const cur = S.getTask(id);
        S.updateTask(id, { subtasks: cur.subtasks.map((s) => (s.id === sid ? { ...s, title: inp.value.trim() || s.title } : s)) });
      });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
    });
  };
  draw();

  sh.body.addEventListener('click', (e) => {
    const cur = S.getTask(id);
    if (!cur) return;
    if (e.target.closest('#d-toggle')) {
      const wasRepeat = cur.repeat && !cur.done;
      const undo = S.toggleTask(id);
      haptic();
      if (wasRepeat) toast(`Done — next on ${relativeLabel(S.getTask(id).due)}`, { label: 'Undo', run: () => { undo(); draw(); } });
      draw();
      return;
    }
    const pb = e.target.closest('[data-prio]');
    if (pb) { S.updateTask(id, { priority: +pb.dataset.prio }); draw(); return; }
    const cl = e.target.closest('[data-clear]');
    if (cl) { S.updateTask(id, cl.dataset.clear === 'due' ? { due: null, time: null, repeat: null } : { time: null, duration: null }); draw(); return; }
    const ut = e.target.closest('[data-untag]');
    if (ut) { S.updateTask(id, { tags: cur.tags.filter((g) => g !== ut.dataset.untag) }); draw(); return; }
    const sub = e.target.closest('[data-sub]');
    if (sub && e.target.closest('[data-subtoggle]')) {
      S.updateTask(id, { subtasks: cur.subtasks.map((s) => (s.id === sub.dataset.sub ? { ...s, done: !s.done } : s)) });
      haptic();
      draw();
      return;
    }
    if (sub && e.target.closest('[data-subdel]')) {
      S.updateTask(id, { subtasks: cur.subtasks.filter((s) => s.id !== sub.dataset.sub) });
      draw();
      return;
    }
    if (e.target.closest('#d-delete')) {
      const snap = S.deleteTask(id);
      sh.close();
      toast('Task deleted', { label: 'Undo', run: () => S.restoreTask(snap) });
    }
  });

  $('#d-more', sh.wrap).addEventListener('click', (e) => {
    const t = S.getTask(id);
    showMenu(e.currentTarget, [
      { label: 'Duplicate', icon: 'copy', run: () => { const c = S.addTask({ ...t, done: false, title: t.title + ' (copy)' }); sh.close(); toast('Duplicated'); setTimeout(() => openTask(c.id), 250); } },
      { label: 'Ask AI about this task', icon: 'ai', run: () => { askAboutTask(t); } },
      { label: 'Delete', icon: 'trash', danger: true, run: () => { const snap = S.deleteTask(id); sh.close(); toast('Task deleted', { label: 'Undo', run: () => S.restoreTask(snap) }); } },
    ]);
  });
}

function askAboutTask(t) {
  const prompt = IO.buildAskPrompt(
    `Help me with this task: "${t.title}". Break it into concrete subtasks with realistic dates, and point out anything I might be missing.`,
    { scope: 'all' },
  ).replace(/My tasks \(JSON\):[\s\S]*$/, `The task (JSON):\n\`\`\`json\n${JSON.stringify(IO.tasksForAI({ scope: 'all' }).find((x) => x.id === t.id), null, 1)}\n\`\`\``);
  aiTargetMenu(prompt);
}

function aiTargetMenu(prompt) {
  const sh = openSheet({
    title: 'Send to AI',
    body: `<p class="hint" style="margin-top:0">The prompt is copied to your clipboard. If it isn't pre-filled, just paste it.</p>
      <div class="btn-row">
        <button class="btn primary" data-ai="chatgpt">ChatGPT</button>
        <button class="btn primary" data-ai="claude">Claude</button>
        <button class="btn" data-ai="copy">${icon('copy')}Copy</button>
        <button class="btn" data-ai="share">${icon('share')}Share…</button>
      </div>`,
  });
  sh.body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ai]');
    if (!b) return;
    sendPrompt(b.dataset.ai, prompt);
    sh.close();
  });
}

// ---------------------------------------------------------------- AI hand-off
function sendPrompt(target, prompt) {
  if (target === 'copy') {
    IO.copyText(prompt).then((ok) => toast(ok ? 'Prompt copied' : 'Copy failed — long-press to copy'));
    return;
  }
  if (target === 'share') {
    if (navigator.share) {
      navigator.share({ text: prompt }).catch(() => {});
    } else {
      IO.copyText(prompt).then(() => toast('Sharing not supported — prompt copied instead'));
    }
    return;
  }
  const T = IO.AI_TARGETS[target];
  IO.copyText(prompt); // must start inside the tap for iOS clipboard permission
  const url = T.url(prompt);
  const prefill = url.length < 7500;
  window.open(prefill ? url : T.base, '_blank', 'noopener');
  toast(prefill ? `Opening ${T.name} — prompt also copied` : `Prompt copied — paste it into ${T.name}`);
}

// ---------------------------------------------------------------- Calendar tab
function renderCalendar() {
  const s = S.getSettings();
  const t = todayKey();
  if (!ui.calMonth) ui.calMonth = ui.calSel.slice(0, 8) + '01';
  const first = fromKey(ui.calMonth);
  const year = first.getFullYear();
  const month = first.getMonth();
  const offset = (first.getDay() - s.weekStart + 7) % 7;
  const start = addDays(ui.calMonth, -offset);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells = Math.ceil((offset + daysInMonth) / 7) * 7;
  const tasks = S.getState().tasks;
  const byDay = new Map();
  for (const x of tasks) {
    if (!x.due) continue;
    if (!byDay.has(x.due)) byDay.set(x.due, []);
    byDay.get(x.due).push(x);
  }
  const dows = Array.from({ length: 7 }, (_, i) => WEEKDAYS[(i + s.weekStart) % 7]);
  let grid = dows.map((d) => `<div class="cal-dow">${d.slice(0, 2)}</div>`).join('');
  for (let i = 0; i < cells; i++) {
    const k = addDays(start, i);
    const d = fromKey(k);
    const items = (byDay.get(k) || []).filter((x) => !x.done);
    const dots = items.slice(0, 3).map((x) => `<i style="--dc:${x.priority ? prioColor(x.priority) : esc(S.getList(x.listId)?.color || 'var(--accent)')}"></i>`).join('');
    grid += `<button class="cal-day ${d.getMonth() !== month ? 'other' : ''} ${k === t ? 'today' : ''} ${k === ui.calSel ? 'sel' : ''}" data-day="${k}">
      <span class="num">${d.getDate()}</span><span class="dots">${dots}</span></button>`;
  }
  const dayTasks = (byDay.get(ui.calSel) || []).sort(S.compareTasks);
  const overdue = ui.calSel === t ? tasks.filter((x) => !x.done && x.due && x.due < t).sort(S.compareTasks) : [];
  const openCount = dayTasks.filter((x) => !x.done).length;
  viewEl.innerHTML = `
    <header class="header">
      <h1>Calendar</h1>
      <button class="icon-btn accent" data-act="cal-today" aria-label="Go to today" style="width:auto;padding:0 10px;font-weight:600;font-size:15px">Today</button>
    </header>
    <div class="cal-head">
      <h2>${MONTHS_LONG[month]} ${year}</h2>
      <button class="icon-btn" data-act="cal-prev" aria-label="Previous month">${icon('left')}</button>
      <button class="icon-btn" data-act="cal-next" aria-label="Next month">${icon('right')}</button>
    </div>
    <div class="cal-grid" id="cal-grid">${grid}</div>
    <div class="cal-agenda-head"><h3>${esc(ui.calSel === t ? 'Today' : longLabel(ui.calSel))}</h3><span>${openCount ? `${openCount} task${openCount > 1 ? 's' : ''}` : ''}</span></div>
    ${overdue.length ? groupHTML({ key: 'cal-overdue', title: 'Overdue', tasks: overdue, cls: 'overdue', collapsible: true }, {}) : ''}
    ${dayTasks.length
      ? `<section class="group"><div class="cards">${dayTasks.map((x) => taskRow(x, { showDate: false })).join('')}</div></section>`
      : `<div class="empty" style="padding-top:24px"><p>No tasks on this day. Tap + to add one.</p></div>`}`;
}

function shiftMonth(n) {
  const d = fromKey(ui.calMonth);
  d.setMonth(d.getMonth() + n);
  ui.calMonth = toKey(d);
  render();
}

// ---------------------------------------------------------------- AI tab
function renderAI() {
  const a = ui.ai;
  const lists = S.getState().lists;
  viewEl.innerHTML = `
    <header class="header"><h1>AI Assistant</h1></header>
    <div class="page">
      <p class="hint" style="margin:0 2px 14px">Doable doesn't need an API key: it writes a prompt with your tasks, you send it to ChatGPT or Claude, then paste the reply back here to import it.</p>

      <section class="card">
        <h2>${icon('ai')}Ask about my tasks</h2>
        <p class="sub-t">Get advice on priorities, scheduling, or breaking work down.</p>
        <div class="row-opt" style="padding-top:0">
          <span>Include</span>
          <select id="ai-scope">
            <option value="open" ${a.scope === 'open' ? 'selected' : ''}>All open tasks</option>
            <option value="week" ${a.scope === 'week' ? 'selected' : ''}>Due in next 7 days</option>
            <option value="all" ${a.scope === 'all' ? 'selected' : ''}>Everything (incl. completed)</option>
            ${lists.map((l) => `<option value="list:${esc(l.id)}" ${a.scope === 'list:' + l.id ? 'selected' : ''}>List: ${esc(l.name)}</option>`).join('')}
          </select>
        </div>
        <textarea class="ta" id="ai-ask" placeholder="e.g. What should I focus on today?">${esc(a.askQ)}</textarea>
        <div class="chips-row">${IO.ASK_PRESETS.map((p, i) => `<button class="chip btn" data-ask-preset="${i}">${esc(p.label)}</button>`).join('')}</div>
        <div class="btn-row">
          <button class="btn primary" data-send="ask:chatgpt">ChatGPT</button>
          <button class="btn primary" data-send="ask:claude">Claude</button>
          <button class="btn" data-send="ask:copy">${icon('copy')}Copy prompt</button>
          <button class="btn" data-send="ask:share">${icon('share')}Share…</button>
        </div>
      </section>

      <section class="card">
        <h2>${icon('cal')}Have AI plan for me</h2>
        <p class="sub-t">Describe a goal. The AI replies with tasks and a schedule you can import.</p>
        <div class="row-opt" style="padding-top:0"><span><span class="step">1</span>&nbsp; Describe what you need</span></div>
        <textarea class="ta" id="ai-goal" placeholder="e.g. I'm moving apartments on Dec 20. Make me a checklist with dates.">${esc(a.createGoal)}</textarea>
        <div class="chips-row">${IO.CREATE_PRESETS.map((p, i) => `<button class="chip btn" data-create-preset="${i}">${esc(p.label)}</button>`).join('')}</div>
        <div class="row-opt">
          <span>Avoid clashing with my existing tasks</span>
          <label class="switch"><input type="checkbox" id="ai-existing" ${a.includeExisting ? 'checked' : ''}><span></span></label>
        </div>
        <div class="row-opt" style="border:0;padding-bottom:0"><span><span class="step">2</span>&nbsp; Send it to an AI</span></div>
        <div class="btn-row">
          <button class="btn primary" data-send="create:chatgpt">ChatGPT</button>
          <button class="btn primary" data-send="create:claude">Claude</button>
          <button class="btn" data-send="create:copy">${icon('copy')}Copy prompt</button>
          <button class="btn" data-send="create:share">${icon('share')}Share…</button>
        </div>
        <div class="row-opt" style="border:0;padding-bottom:0;margin-top:6px"><span><span class="step">3</span>&nbsp; Paste the AI's reply below</span></div>
      </section>

      <section class="card" id="import-card">
        <h2>${icon('upload')}Import</h2>
        <p class="sub-t">Paste an AI reply, a checklist, JSON, or open a .json / .ics / .txt file.</p>
        <textarea class="ta mono" id="imp-text" placeholder="Paste here…" autocapitalize="off" autocorrect="off" spellcheck="false">${esc(a.importText)}</textarea>
        <div class="btn-row three">
          <button class="btn" data-act="imp-paste">${icon('copy')}Paste</button>
          <label class="btn file-btn">${icon('upload')}File<input type="file" id="imp-file" accept=".json,.ics,.txt,.md,.csv,application/json,text/calendar,text/plain"></label>
          <button class="btn primary" data-act="imp-go">Preview</button>
        </div>
      </section>

      <section class="card">
        <h2>${icon('download')}Export</h2>
        <p class="sub-t">Back up your data, or add your tasks to the iPhone Calendar.</p>
        <div class="btn-row">
          <button class="btn" data-act="exp-json">${icon('download')}Backup (.json)</button>
          <button class="btn" data-act="exp-ics">${icon('cal')}Calendar (.ics)</button>
          <button class="btn" data-act="exp-md">${icon('copy')}Copy as text</button>
          <button class="btn" data-act="exp-ai">${icon('copy')}Copy for AI</button>
        </div>
        <p class="hint">Home-screen apps on iPhone keep their own storage, separate from Safari. Export a backup now and then.</p>
      </section>

      <section class="card">
        <h2>${icon('notes')}Format reference</h2>
        <p class="sub-t">Any AI (or you) can write tasks in this JSON shape. Plain checklists like <code>- [ ] Buy milk tomorrow #shopping</code> work too.</p>
        <textarea class="ta mono" readonly style="min-height:220px">${esc(IO.SCHEMA_TEXT)}</textarea>
      </section>
    </div>`;
}

function aiScopeOpts() {
  const s = ui.ai.scope;
  if (s.startsWith('list:')) return { scope: 'all', listId: s.slice(5) };
  return { scope: s };
}

function runImport(text) {
  let res;
  try {
    res = IO.parseImport(text);
  } catch (e) {
    toast(e.message);
    return;
  }
  if (res.kind === 'backup') {
    const sh = openSheet({
      title: 'Restore backup',
      body: `<p class="imp-summary">This backup has <b>${res.tasks.length}</b> tasks in <b>${res.lists.length}</b> lists${res.data.exportedAt ? `, saved ${new Date(res.data.exportedAt).toLocaleString()}` : ''}.</p>
        <p class="hint"><b>Merge</b> adds anything new and updates matching tasks. <b>Replace</b> wipes this device's data and restores the backup exactly.</p>`,
      actions: `<button class="btn" id="b-merge">Merge</button><button class="btn primary" id="b-replace" style="background:var(--danger)">Replace all</button>`,
    });
    $('#b-merge', sh.wrap).onclick = () => {
      const r = S.mergeData({ lists: res.lists, tasks: res.tasks });
      sh.close();
      toast(`Merged: ${r.added} added, ${r.updated} updated`);
    };
    $('#b-replace', sh.wrap).onclick = () => {
      if (!confirm('Replace all tasks on this device with the backup?')) return;
      S.replaceAll(res.data);
      applyTheme();
      sh.close();
      toast('Backup restored');
    };
    return;
  }
  const existingIds = new Set(S.getState().tasks.map((t) => t.id));
  const existingLists = new Set(S.getState().lists.map((l) => l.name.toLowerCase()));
  const newLists = res.lists.filter((l) => !existingLists.has(l.name.toLowerCase()));
  const listName = (v) => S.getList(v)?.name || v || 'Inbox';
  const sh = openSheet({
    title: `Import ${res.tasks.length} task${res.tasks.length === 1 ? '' : 's'}`,
    body: `
      <p class="imp-summary">Found in ${esc(res.source)}.${newLists.length ? ` New list${newLists.length > 1 ? 's' : ''}: <b>${newLists.map((l) => esc(l.name)).join(', ')}</b>.` : ''}</p>
      ${res.tasks.map((t, i) => {
        const upd = t.id && existingIds.has(t.id);
        const meta = [
          t.due ? `<span>${icon('cal')}${esc(relativeLabel(t.due))}${t.time ? ' ' + esc(formatTime(t.time)) : ''}</span>` : '',
          t.listId !== undefined || !upd ? `<span>${icon('inbox')}${esc(listName(t.listId))}</span>` : '',
          t.priority ? `<span style="color:${prioColor(t.priority)}">${icon('flag')}${S.PRIORITIES[t.priority].label}</span>` : '',
          t.repeat ? `<span>${icon('repeat')}${esc(t.repeat)}</span>` : '',
          t.subtasks?.length ? `<span>${icon('sub')}${t.subtasks.length}</span>` : '',
          ...(t.tags || []).map((g) => `<span class="tag">#${esc(String(g).replace(/^#/, ''))}</span>`),
          upd ? '<span style="color:var(--p-med)">Updates existing</span>' : '',
        ].join('');
        return `<label class="imp-item">
          <input type="checkbox" data-imp="${i}" checked style="width:20px;height:20px;margin-top:2px;accent-color:var(--accent)">
          <div class="task-body"><div class="task-title">${esc(t.title)}</div><div class="task-meta">${meta}</div>${t.notes ? `<div class="hint" style="margin:3px 0 0">${esc(t.notes.slice(0, 140))}</div>` : ''}</div>
        </label>`;
      }).join('')}`,
    actions: `<button class="btn" data-sheet-close>Cancel</button><button class="btn primary" id="imp-confirm">Import</button>`,
  });
  const btn = $('#imp-confirm', sh.wrap);
  const upd = () => {
    const n = $$('[data-imp]:checked', sh.wrap).length;
    btn.textContent = `Import ${n}`;
    btn.disabled = !n;
  };
  sh.body.addEventListener('change', upd);
  upd();
  btn.onclick = () => {
    const picked = $$('[data-imp]:checked', sh.wrap).map((c) => res.tasks[+c.dataset.imp]);
    const usedLists = new Set(picked.map((t) => String(t.listId ?? '').toLowerCase()));
    const r = S.mergeData({ lists: res.lists.filter((l) => usedLists.has(l.name.toLowerCase())), tasks: picked });
    sh.close();
    ui.ai.importText = '';
    saveUI();
    if (ui.tab === 'ai') renderAI();
    toast(`Imported ${r.added} new${r.updated ? `, updated ${r.updated}` : ''}`, {
      label: 'View', run: () => { ui.tab = 'tasks'; ui.view = 'all'; saveUI(); render(); },
    });
  };
}

function exportMarkdown() {
  const { lists, tasks } = S.getState();
  let out = '';
  for (const l of lists) {
    const ts = tasks.filter((t) => t.listId === l.id && !t.done).sort(S.compareTasks);
    if (!ts.length) continue;
    out += `## ${l.name}\n`;
    for (const t of ts) {
      const bits = [t.title];
      if (t.due) bits.push(t.due + (t.time ? ' ' + t.time : ''));
      if (t.priority) bits.push('!' + S.PRIORITIES[t.priority].label.toLowerCase());
      t.tags.forEach((g) => bits.push('#' + g));
      out += `- [ ] ${bits.join(' ')}\n`;
      t.subtasks.forEach((s) => (out += `  - [${s.done ? 'x' : ' '}] ${s.title}\n`));
    }
    out += '\n';
  }
  return out.trim() || 'No open tasks.';
}

// ---------------------------------------------------------------- Settings tab
function renderSettings() {
  const s = S.getSettings();
  const { lists, tasks } = S.getState();
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  viewEl.innerHTML = `
    <header class="header"><h1>Settings</h1></header>
    <div class="page">
      ${standalone ? '' : `
      <section class="card">
        <h2>${icon('share')}Install on iPhone</h2>
        <p class="sub-t" style="margin:0">In Safari, tap the <b>Share</b> button, then <b>Add to Home Screen</b>. Doable then opens full-screen and works offline.</p>
      </section>`}
      <section class="card">
        <h2>Preferences</h2>
        <div class="row-opt"><span>Appearance</span>
          <select data-setting="theme">
            ${[['auto', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<option value="${v}" ${s.theme === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select></div>
        <div class="row-opt"><span>Week starts on</span>
          <select data-setting="weekStart">
            <option value="0" ${s.weekStart === 0 ? 'selected' : ''}>Sunday</option>
            <option value="1" ${s.weekStart === 1 ? 'selected' : ''}>Monday</option>
          </select></div>
        <div class="row-opt"><span>Default list</span>
          <select data-setting="defaultListId">
            ${lists.map((l) => `<option value="${esc(l.id)}" ${s.defaultListId === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}
          </select></div>
        <div class="row-opt"><span>Show completed tasks</span>
          <label class="switch"><input type="checkbox" data-setting="showCompleted" ${s.showCompleted ? 'checked' : ''}><span></span></label></div>
      </section>

      <section class="card">
        <h2>Lists</h2>
        ${lists.filter((l) => !l.system).map((l) => `
          <button class="row-opt" style="width:100%" data-edit-list="${esc(l.id)}">
            <span style="display:flex;align-items:center;gap:10px"><span class="list-dot" style="background:${esc(l.color)};width:12px;height:12px"></span>${esc(l.name)}</span>
            <span style="color:var(--muted);font-size:14px">${tasks.filter((t) => t.listId === l.id && !t.done).length} ${icon('right')}</span>
          </button>`).join('')}
        <button class="btn block" data-act="add-list" style="margin-top:8px">${icon('plus')}New list</button>
      </section>

      <section class="card">
        <h2>Quick add tips</h2>
        <p class="sub-t" style="margin:0">Type naturally: <code>tomorrow</code>, <code>fri 3pm</code>, <code>dec 5</code>, <code>in 3 days</code>, <code>every monday</code>, <code>!high</code>, <code>#tag</code>, <code>~ListName</code>.</p>
      </section>

      <section class="card">
        <h2>Data</h2>
        <p class="sub-t">${tasks.length} tasks · ${lists.length} lists · stored only on this device.</p>
        <div class="btn-row">
          <button class="btn" data-act="exp-json">${icon('download')}Backup</button>
          <button class="btn" data-act="goto-import">${icon('upload')}Restore</button>
          <button class="btn danger" data-act="clear-done">Clear completed</button>
          <button class="btn danger" data-act="reset">Erase all</button>
        </div>
      </section>
      <p class="hint" style="text-align:center">Doable · v${APP_VERSION}</p>
    </div>`;
}

const APP_VERSION = '1.0.0';

// ---------------------------------------------------------------- render + events
function render() {
  const scroll = viewEl.scrollTop;
  const sameTab = render.lastTab === ui.tab;
  $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === ui.tab));
  $('#fab').classList.toggle('hidden', ui.tab === 'ai' || ui.tab === 'settings');
  if (ui.tab === 'tasks') renderTasks();
  else if (ui.tab === 'calendar') renderCalendar();
  else if (ui.tab === 'ai') renderAI();
  else renderSettings();
  if (sameTab) viewEl.scrollTop = scroll;
  render.lastTab = ui.tab;
  if ($('#drawer').classList.contains('open')) renderDrawer();
}

// Re-render on data changes, except while typing in the AI page (would reset textareas).
S.subscribe(() => {
  applyTheme();
  if (ui.tab === 'ai') return;
  if (ui.tab === 'tasks' && ui.searchOpen) { refreshTaskBody(); return; }
  render();
});

$('.tabbar').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (!b) return;
  if (ui.tab === b.dataset.tab) { viewEl.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  ui.tab = b.dataset.tab;
  if (ui.tab === 'calendar') { ui.calSel = todayKey(); ui.calMonth = null; }
  saveUI();
  render();
  viewEl.scrollTop = 0;
});

$('#fab').addEventListener('click', () => openQuickAdd());

function toggleWithFeedback(id) {
  const t = S.getTask(id);
  if (!t) return;
  const wasDone = t.done;
  const wasRepeat = t.repeat && !t.done;
  const undo = S.toggleTask(id);
  haptic();
  if (!wasDone) {
    const msg = wasRepeat ? `Done — next on ${relativeLabel(S.getTask(id).due)}` : 'Completed';
    toast(msg, { label: 'Undo', run: undo });
  }
}

let suppressClick = false;
viewEl.addEventListener('click', async (e) => {
  if (suppressClick) { suppressClick = false; return; }
  const el = e.target.closest('[data-act], [data-collapse], [data-day], [data-send], [data-ask-preset], [data-create-preset], [data-edit-list]');
  if (!el) return;
  const taskEl = e.target.closest('.task');

  if (el.dataset.collapse) {
    ui.collapsed[el.dataset.collapse] = !ui.collapsed[el.dataset.collapse];
    saveUI();
    render();
    return;
  }
  if (el.dataset.day) {
    ui.calSel = el.dataset.day;
    if (ui.calSel.slice(0, 7) !== ui.calMonth.slice(0, 7)) ui.calMonth = ui.calSel.slice(0, 8) + '01';
    render();
    return;
  }
  if (el.dataset.editList) { editList(el.dataset.editList); return; }
  if (el.dataset.askPreset) {
    ui.ai.askQ = IO.ASK_PRESETS[+el.dataset.askPreset].text;
    $('#ai-ask').value = ui.ai.askQ;
    saveUI();
    return;
  }
  if (el.dataset.createPreset) {
    ui.ai.createGoal = IO.CREATE_PRESETS[+el.dataset.createPreset].text;
    $('#ai-goal').value = ui.ai.createGoal;
    saveUI();
    return;
  }
  if (el.dataset.send) {
    const [kind, target] = el.dataset.send.split(':');
    const prompt = kind === 'ask'
      ? IO.buildAskPrompt(ui.ai.askQ, aiScopeOpts())
      : IO.buildCreatePrompt(ui.ai.createGoal, { includeExisting: ui.ai.includeExisting });
    sendPrompt(target, prompt);
    if (kind === 'create') setTimeout(() => $('#import-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 600);
    return;
  }

  switch (el.dataset.act) {
    case 'toggle': if (taskEl) toggleWithFeedback(taskEl.dataset.id); break;
    case 'open': if (taskEl) openTask(taskEl.dataset.id); break;
    case 'drawer': openDrawer(); break;
    case 'view-menu': viewMenu(el); break;
    case 'search':
      ui.searchOpen = !ui.searchOpen;
      ui.search = '';
      render();
      if (ui.searchOpen) $('#search').focus();
      break;
    case 'search-close': ui.searchOpen = false; ui.search = ''; render(); break;
    case 'cal-prev': shiftMonth(-1); break;
    case 'cal-next': shiftMonth(1); break;
    case 'cal-today': ui.calSel = todayKey(); ui.calMonth = null; render(); break;
    case 'add-list': editList(null); break;
    case 'imp-paste':
      try {
        const txt = await navigator.clipboard.readText();
        ui.ai.importText = txt;
        $('#imp-text').value = txt;
        saveUI();
        if (txt.trim()) runImport(txt);
      } catch {
        toast('Long-press the box and choose Paste');
        $('#imp-text').focus();
      }
      break;
    case 'imp-go': runImport($('#imp-text').value); break;
    case 'exp-json': {
      const r = await IO.shareOrDownload(`doable-backup-${todayKey()}.json`, JSON.stringify(S.exportData(), null, 2), 'application/json');
      if (r === 'downloaded') toast('Backup downloaded');
      break;
    }
    case 'exp-ics': {
      const ts = S.getState().tasks.filter((t) => t.due && !t.done);
      if (!ts.length) { toast('No dated tasks to export'); break; }
      const r = await IO.shareOrDownload(`doable-${todayKey()}.ics`, IO.buildICS(ts), 'text/calendar');
      if (r === 'downloaded') toast(`Exported ${ts.length} events`);
      break;
    }
    case 'exp-md': IO.copyText(exportMarkdown()).then((ok) => toast(ok ? 'Copied as checklist' : 'Copy failed')); break;
    case 'exp-ai': IO.copyText(IO.buildAskPrompt('', { scope: 'open' })).then((ok) => toast(ok ? 'Copied tasks + prompt for AI' : 'Copy failed')); break;
    case 'goto-import': ui.tab = 'ai'; saveUI(); render(); setTimeout(() => $('#import-card')?.scrollIntoView({ behavior: 'smooth' }), 50); break;
    case 'clear-done': {
      const n = S.getState().tasks.filter((t) => t.done).length;
      if (!n) { toast('No completed tasks'); break; }
      if (confirm(`Delete ${n} completed task(s)?`)) toast(`Deleted ${S.clearCompleted()} tasks`);
      break;
    }
    case 'reset':
      if (confirm('Erase ALL tasks and lists on this device? This cannot be undone.') && confirm('Are you sure? Consider exporting a backup first.')) {
        S.replaceAll({ lists: [], tasks: [], settings: S.getSettings() });
        ui.view = 'inbox';
        saveUI();
        toast('All data erased');
      }
      break;
  }
});

viewEl.addEventListener('input', (e) => {
  const id = e.target.id;
  if (id === 'search') { ui.search = e.target.value; refreshTaskBody(); return; }
  if (id === 'ai-ask') ui.ai.askQ = e.target.value;
  else if (id === 'ai-goal') ui.ai.createGoal = e.target.value;
  else if (id === 'imp-text') ui.ai.importText = e.target.value;
  else return;
  saveUI();
});

viewEl.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.id === 'ai-scope') { ui.ai.scope = t.value; saveUI(); return; }
  if (t.id === 'ai-existing') { ui.ai.includeExisting = t.checked; saveUI(); return; }
  if (t.id === 'imp-file' && t.files[0]) {
    const text = await t.files[0].text();
    t.value = '';
    runImport(text);
    return;
  }
  const key = t.dataset.setting;
  if (key) {
    let v = t.type === 'checkbox' ? t.checked : t.value;
    if (key === 'weekStart') v = +v;
    S.updateSettings({ [key]: v });
  }
});

// ---------------------------------------------------------------- swipe gestures on task rows
(() => {
  let st = null;
  viewEl.addEventListener('touchstart', (e) => {
    const inner = e.target.closest('.task-inner');
    if (!inner || e.touches.length > 1) { st = null; return; }
    const t = e.touches[0];
    st = { inner, row: inner.parentElement, x: t.clientX, y: t.clientY, dx: 0, mode: null };
  }, { passive: true });

  viewEl.addEventListener('touchmove', (e) => {
    if (!st) return;
    const t = e.touches[0];
    const dx = t.clientX - st.x;
    const dy = t.clientY - st.y;
    if (!st.mode) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      st.mode = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'swipe' : 'scroll';
      if (st.mode === 'swipe') st.row.classList.add('dragging');
    }
    if (st.mode !== 'swipe') return;
    e.preventDefault();
    st.dx = dx;
    st.row.querySelector('.swipe-bg.left').style.opacity = dx < 0 ? 1 : 0;
    st.row.querySelector('.swipe-bg.right').style.opacity = dx > 0 ? 1 : 0;
    st.inner.style.transform = `translateX(${dx}px)`;
  }, { passive: false });

  const end = () => {
    if (!st || st.mode !== 'swipe') { st = null; return; }
    const { inner, row, dx } = st;
    st = null;
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 350);
    row.classList.remove('dragging');
    const id = row.dataset.id;
    const threshold = Math.min(110, window.innerWidth * 0.28);
    if (dx < -threshold) {
      inner.style.transform = 'translateX(-100%)';
      setTimeout(() => {
        const snap = S.deleteTask(id);
        haptic();
        toast('Task deleted', { label: 'Undo', run: () => S.restoreTask(snap) });
      }, 180);
    } else if (dx > threshold) {
      inner.style.transform = '';
      setTimeout(() => toggleWithFeedback(id), 120);
    } else {
      inner.style.transform = '';
    }
  };
  viewEl.addEventListener('touchend', end);
  viewEl.addEventListener('touchcancel', end);

  // Horizontal swipe on the calendar grid changes month.
  let cs = null;
  viewEl.addEventListener('touchstart', (e) => {
    cs = e.target.closest('#cal-grid') ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
  }, { passive: true });
  viewEl.addEventListener('touchend', (e) => {
    if (!cs) return;
    const dx = e.changedTouches[0].clientX - cs.x;
    const dy = e.changedTouches[0].clientY - cs.y;
    cs = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      suppressClick = true;
      setTimeout(() => (suppressClick = false), 350);
      shiftMonth(dx < 0 ? 1 : -1);
    }
  });
})();

// Refresh "Today" labels when the app comes back to the foreground on a new day.
let lastDay = todayKey();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && todayKey() !== lastDay) {
    lastDay = todayKey();
    ui.calSel = lastDay;
    ui.calMonth = null;
    render();
  }
});

matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);

// ---------------------------------------------------------------- boot
applyTheme();
render();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // A new version was deployed and has taken over; offer a reload instead of yanking the page.
    if (hadController) toast('Doable was updated', { label: 'Reload', run: () => location.reload() });
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW registration failed', e));
  });
}

// Expose for debugging in the console.
window.doable = { S, IO, parseQuickAdd };
