// Unit tests for the pure logic (dates, quick-add parsing, import/export). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Minimal browser shims so the store module can load under Node.
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
globalThis.document = { addEventListener() {}, visibilityState: 'visible' };

const D = await import('../app/js/dates.js');
const { parseQuickAdd } = await import('../app/js/parse.js');
const S = await import('../app/js/store.js');
const IO = await import('../app/js/io.js');

const today = D.todayKey();

test('date helpers', () => {
  assert.equal(D.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(D.addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(D.diffDays('2026-03-10', '2026-03-01'), 9);
  assert.equal(D.normalizeTime('5pm'), '17:00');
  assert.equal(D.normalizeTime('12am'), '00:00');
  assert.equal(D.normalizeTime('9:30 AM'), '09:30');
  assert.equal(D.normalizeTime('2026-12-01T14:15:00'), '14:15');
  assert.equal(D.normalizeTime('25:00'), null);
  assert.equal(D.normalizeDate('2026-2-3'), '2026-02-03');
  assert.equal(D.normalizeDate('tomorrow'), D.addDays(today, 1));
  assert.equal(D.normalizeDate('2026-02-30'), null);
  assert.equal(D.isValidKey('2026-13-01'), false);
});

test('quick add: date, time, priority, tags, list', () => {
  const r = parseQuickAdd('Call mom tomorrow 6pm !high #family ~Personal');
  assert.equal(r.title, 'Call mom');
  assert.equal(r.due, D.addDays(today, 1));
  assert.equal(r.time, '18:00');
  assert.equal(r.priority, 3);
  assert.deepEqual(r.tags, ['family']);
  assert.equal(r.listName, 'Personal');
});

test('quick add: weekdays and repeats', () => {
  const r = parseQuickAdd('Gym every monday at 7am');
  assert.equal(r.title, 'Gym');
  assert.equal(r.repeat, 'weekly');
  assert.equal(D.fromKey(r.due).getDay(), 1);
  assert.equal(r.time, '07:00');
  assert.equal(parseQuickAdd('Standup weekdays 9:30').repeat, 'weekdays');
  assert.equal(parseQuickAdd('Water plants in 3 days').due, D.addDays(today, 3));
});

test('quick add: does not eat ordinary words', () => {
  const r = parseQuickAdd('Enjoy the sun and read a book');
  assert.equal(r.title, 'Enjoy the sun and read a book');
  assert.equal(r.due, null);
  assert.equal(parseQuickAdd('Fix issue #12').tags[0], '12');
});

test('quick add: month names and numeric dates resolve to the future', () => {
  const r = parseQuickAdd('Dentist dec 5 3pm');
  assert.equal(r.title, 'Dentist');
  assert.match(r.due, /^\d{4}-12-05$/);
  assert.ok(r.due >= today);
  assert.equal(r.time, '15:00');
  assert.match(parseQuickAdd('Pay rent 1/15').due, /^\d{4}-01-15$/);
});

test('import: AI JSON reply inside prose and a code fence', () => {
  const reply = `Sure! Here's your plan:\n\`\`\`json\n{
    "lists": [{"name": "Moving"}],
    "tasks": [
      {"title": "Book movers", "list": "Moving", "due": "2026-12-01", "time": "9:00", "priority": "high", "subtasks": ["Get 3 quotes"]},
      {"title": "Pack books", "list": "Moving", "dueDate": "2026-12-03", "tags": ["home"], "repeat": "every day"},
    ]
  }\n\`\`\`\nGood luck!`;
  const res = IO.parseImport(reply);
  assert.equal(res.kind, 'tasks');
  assert.equal(res.tasks.length, 2);
  assert.equal(res.tasks[0].time, '09:00');
  assert.equal(res.tasks[0].priority, 3);
  assert.equal(res.tasks[1].due, '2026-12-03');
  assert.equal(res.tasks[1].repeat, 'daily');
  assert.deepEqual(res.lists.map((l) => l.name), ['Moving']);
});

test('import: markdown checklist with headings and subtasks', () => {
  const res = IO.parseImport('## Groceries\n- [ ] Milk tomorrow #dairy\n  - [x] Check fridge\n- [x] Bread');
  assert.equal(res.tasks.length, 2);
  assert.equal(res.tasks[0].title, 'Milk');
  assert.equal(res.tasks[0].listId, 'Groceries');
  assert.equal(res.tasks[0].subtasks[0].done, true);
  assert.equal(res.tasks[1].done, true);
});

test('import: merge creates lists and patches existing tasks by id', () => {
  const t = S.addTask({ title: 'Original', notes: 'keep me', priority: 2, tags: ['x'] });
  const res = IO.parseImport(JSON.stringify({ tasks: [{ id: t.id, title: 'Original', due: '2027-01-02' }, { title: 'New one', list: 'Brand New' }] }));
  const r = S.mergeData(res);
  assert.equal(r.added, 1);
  assert.equal(r.updated, 1);
  const updated = S.getTask(t.id);
  assert.equal(updated.due, '2027-01-02');
  assert.equal(updated.notes, 'keep me');
  assert.equal(updated.priority, 2);
  assert.deepEqual(updated.tags, ['x']);
  const list = S.getState().lists.find((l) => l.name === 'Brand New');
  assert.ok(list);
  assert.ok(S.getState().tasks.some((x) => x.title === 'New one' && x.listId === list.id));
});

test('ics round trip', () => {
  const tasks = [
    S.sanitizeTask({ title: 'Meeting, important', due: '2026-12-10', time: '14:30', duration: 45, repeat: 'weekdays', priority: 3 }),
    S.sanitizeTask({ title: 'All day thing', due: '2026-12-11', tags: ['a', 'b'] }),
  ];
  const ics = IO.buildICS(tasks);
  assert.match(ics, /DTSTART:20261210T143000/);
  assert.match(ics, /DTEND:20261210T151500/);
  assert.match(ics, /DTSTART;VALUE=DATE:20261211/);
  const back = IO.parseImport(ics).tasks;
  assert.equal(back[0].title, 'Meeting, important');
  assert.equal(back[0].time, '14:30');
  assert.equal(back[0].duration, 45);
  assert.equal(back[0].repeat, 'weekdays');
  assert.equal(back[0].priority, 3);
  assert.equal(back[1].time, null);
  assert.deepEqual(back[1].tags, ['a', 'b']);
});

test('repeating task rolls forward and logs a completed copy', () => {
  const t = S.addTask({ title: 'Daily standup', due: today, repeat: 'daily' });
  const before = S.getState().tasks.length;
  const undo = S.toggleTask(t.id);
  assert.equal(S.getTask(t.id).due, D.addDays(today, 1));
  assert.equal(S.getTask(t.id).done, false);
  assert.equal(S.getState().tasks.length, before + 1);
  undo();
  assert.equal(S.getTask(t.id).due, today);
  assert.equal(S.getState().tasks.length, before);
});

test('backup export is recognised on import', () => {
  const res = IO.parseImport(JSON.stringify(S.exportData()));
  assert.equal(res.kind, 'backup');
});

test('ask prompt embeds tasks as JSON', () => {
  const p = IO.buildAskPrompt('What first?', { scope: 'open' });
  assert.match(p, /What first\?/);
  const json = p.match(/My tasks \(JSON\):\n```json\n([\s\S]*?)\n```/)[1];
  assert.ok(Array.isArray(JSON.parse(json)));
});
