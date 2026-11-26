// Natural-language quick add: "Dentist next fri 3pm !high #health ~Personal every month"
import { todayKey, addDays, addMonths, toKey, DAY_NAMES, MONTH_NAMES, normalizeTime, parseRelativeDate } from './dates.js';

const DAY_RE = Object.keys(DAY_NAMES).sort((a, b) => b.length - a.length).join('|');
const BARE_DAY_RE = Object.keys(DAY_NAMES).filter((d) => d !== 'sun' && d !== 'sat').sort((a, b) => b.length - a.length).join('|');
const MON_RE =Object.keys(MONTH_NAMES).sort((a, b) => b.length - a.length).join('|');

function resolveMonthDay(month, day, year) {
  const now = new Date();
  let y = year ? (+year < 100 ? 2000 + +year : +year) : now.getFullYear();
  let d = new Date(y, month, day);
  if (d.getMonth() !== month) return null;
  // Without an explicit year, a date already past this year means next year.
  if (!year && toKey(d) < todayKey()) d = new Date(y + 1, month, day);
  return toKey(d);
}

const RULES = [
  // repeat
  { re: /\b(every ?day|daily)\b/, apply: (m, r) => (r.repeat = 'daily') },
  { re: /\b(every ?weekday|weekdays)\b/, apply: (m, r) => (r.repeat = 'weekdays') },
  { re: /\b(every ?week|weekly)\b/, apply: (m, r) => (r.repeat = 'weekly') },
  { re: /\b(every ?month|monthly)\b/, apply: (m, r) => (r.repeat = 'monthly') },
  { re: /\b(every ?year|yearly|annually)\b/, apply: (m, r) => (r.repeat = 'yearly') },
  {
    re: new RegExp(`\\bevery (${DAY_RE})\\b`),
    apply: (m, r) => { r.repeat = 'weekly'; r.due = r.due || parseRelativeDate(m[1]); },
  },
  // times
  { re: /\b(?:at )?(noon|midday)\b/, apply: (m, r) => (r.time = '12:00') },
  { re: /\btonight\b/, apply: (m, r) => { r.time = r.time || '20:00'; r.due = r.due || todayKey(); } },
  {
    re: /\b(?:at |@ ?)?(\d{1,2}(?::\d{2})?\s?(?:am|pm|a|p))\b/,
    apply: (m, r) => (r.time = normalizeTime(m[1].replace(/\s/g, ''))),
  },
  { re: /\b(?:at |@ ?)(\d{1,2}:\d{2}|\d{1,2})\b/, apply: (m, r) => (r.time = normalizeTime(m[1])) },
  { re: /\b(\d{1,2}:\d{2})\b/, apply: (m, r) => (r.time = normalizeTime(m[1])) },
  // dates
  { re: /\b(?:on )?(today|tod)\b/, apply: (m, r) => (r.due = todayKey()) },
  { re: /\b(?:on )?(tomorrow|tmrw?)\b/, apply: (m, r) => (r.due = addDays(todayKey(), 1)) },
  { re: /\bnext week\b/, apply: (m, r) => (r.due = addDays(todayKey(), 7)) },
  { re: /\bnext month\b/, apply: (m, r) => (r.due = addMonths(todayKey(), 1)) },
  {
    re: /\bin (\d+) (days?|weeks?|months?)\b/,
    apply: (m, r) => (r.due = parseRelativeDate(`in ${m[1]} ${m[2]}`)),
  },
  { re: new RegExp(`\\b(?:on |next |this )(${DAY_RE})\\b`), apply: (m, r) => (r.due = parseRelativeDate(m[1])) },
  // Bare weekday words, minus "sun"/"sat" which are too often ordinary words.
  { re: new RegExp(`\\b(${BARE_DAY_RE})\\b`), apply: (m, r) => (r.due = parseRelativeDate(m[1])) },
  {
    re: new RegExp(`\\b(?:on )?(${MON_RE})\\.? (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?\\b`),
    apply: (m, r) => (r.due = resolveMonthDay(MONTH_NAMES[m[1]], +m[2], m[3])),
  },
  {
    re: new RegExp(`\\b(?:on )?(\\d{1,2})(?:st|nd|rd|th)? (${MON_RE})(?:,? (\\d{4}))?\\b`),
    apply: (m, r) => (r.due = resolveMonthDay(MONTH_NAMES[m[2]], +m[1], m[3])),
  },
  { re: /\b(\d{4})-(\d{2})-(\d{2})\b/, apply: (m, r) => (r.due = `${m[1]}-${m[2]}-${m[3]}`) },
  {
    re: /\b(?:on )?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/,
    apply: (m, r) => (r.due = resolveMonthDay(+m[1] - 1, +m[2], m[3])),
  },
];

/**
 * Parse a quick-add string. Returns { title, due, time, priority, tags, listName, repeat, tokens }.
 * `tokens` is a list of human-readable chips describing what was recognised.
 */
export function parseQuickAdd(input) {
  const r = { due: null, time: null, priority: 0, tags: [], listName: null, repeat: null };
  let text = ` ${input} `;

  // Tags, priority and list markers are explicit symbols, so match them case-sensitively on the raw text.
  text = text.replace(/(^|\s)#([\w-]+)/g, (_, sp, tag) => { r.tags.push(tag.toLowerCase()); return sp; });
  text = text.replace(/(^|\s)[~^]([\w-]+)/g, (_, sp, name) => { r.listName = name; return sp; });
  text = text.replace(/(^|\s)!(high|h|3|!!|med|medium|m|2|!|low|l|1)(?=\s)/gi, (_, sp, p) => {
    const v = p.toLowerCase();
    r.priority = ['high', 'h', '3', '!!'].includes(v) ? 3 : ['med', 'medium', 'm', '2', '!'].includes(v) ? 2 : 1;
    return sp;
  });

  // Date/time words: match on a lowercase copy, cut the same span from the original.
  for (const rule of RULES) {
    const lower = text.toLowerCase();
    const m = lower.match(rule.re);
    if (!m) continue;
    const before = { ...r };
    rule.apply(m, r);
    // Only keep the first match for each field.
    if (before.due && r.due !== before.due) r.due = before.due;
    if (before.time && r.time !== before.time) r.time = before.time;
    text = text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length);
  }

  if (r.time && !r.due) r.due = todayKey();
  r.title = text.replace(/\s+/g, ' ').trim();
  return r;
}
