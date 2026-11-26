// Date helpers. Dates are stored as local "YYYY-MM-DD" strings, times as "HH:MM".

const pad = (n) => String(n).padStart(2, '0');

export function toKey(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function fromKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function todayKey() {
  return toKey(new Date());
}

export function addDays(key, n) {
  const d = fromKey(key);
  d.setDate(d.getDate() + n);
  return toKey(d);
}

export function addMonths(key, n) {
  const d = fromKey(key);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, last));
  return toKey(d);
}

export function diffDays(a, b) {
  return Math.round((fromKey(a) - fromKey(b)) / 86400000);
}

export function isValidKey(key) {
  if (typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const d = fromKey(key);
  return toKey(d) === key;
}

export function isValidTime(t) {
  return typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export { WEEKDAYS, MONTHS, MONTHS_LONG };

export function formatTime(t) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  const ap = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return m === 0 ? `${h12} ${ap}` : `${h12}:${pad(m)} ${ap}`;
}

/** Human label for a due date relative to today: "Today", "Tomorrow", "Fri", "Dec 3". */
export function relativeLabel(key) {
  if (!key) return '';
  const t = todayKey();
  const diff = diffDays(key, t);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  const d = fromKey(key);
  if (diff > 1 && diff < 7) return WEEKDAYS[d.getDay()];
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${sameYear ? '' : ', ' + d.getFullYear()}`;
}

export function longLabel(key) {
  const d = fromKey(key);
  return `${WEEKDAYS[d.getDay()]}, ${MONTHS_LONG[d.getMonth()]} ${d.getDate()}`;
}

/** Normalise many date-ish inputs (ISO strings, Date-parsable strings, relative words) to a key. */
export function normalizeDate(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date && !isNaN(value)) return toKey(value);
  const s = String(value).trim();
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    const key = `${iso[1]}-${pad(+iso[2])}-${pad(+iso[3])}`;
    return isValidKey(key) ? key : null;
  }
  const rel = parseRelativeDate(s.toLowerCase());
  if (rel) return rel;
  const d = new Date(s);
  return isNaN(d) ? null : toKey(d);
}

/** Normalise "5pm", "17:00", "9:30 am", ISO datetime → "HH:MM". */
export function normalizeTime(value) {
  if (value == null || value === '') return null;
  const s = String(value).trim().toLowerCase();
  const isoT = s.match(/t(\d{2}):(\d{2})/);
  if (isoT) return `${isoT[1]}:${isoT[2]}`;
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/);
  if (!m) return null;
  let h = +m[1];
  const min = m[2] ? +m[2] : 0;
  const ap = m[3];
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap.startsWith('p') && h !== 12) h += 12;
    if (ap.startsWith('a') && h === 12) h = 0;
  }
  if (h > 23 || min > 59) return null;
  return `${pad(h)}:${pad(min)}`;
}

const DAY_NAMES = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
};
const MONTH_NAMES = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5,
  jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9,
  nov: 10, november: 10, dec: 11, december: 11,
};

export { DAY_NAMES, MONTH_NAMES };

/** The next occurrence of a weekday (1–7 days from today; "fri" on a Friday means next Friday). */
function nextWeekday(dow) {
  const diff = (dow - new Date().getDay() + 7) % 7 || 7;
  return addDays(todayKey(), diff);
}

function parseRelativeDate(s) {
  const t = todayKey();
  if (s === 'today' || s === 'tod') return t;
  if (s === 'tomorrow' || s === 'tmr' || s === 'tmrw') return addDays(t, 1);
  if (s === 'yesterday') return addDays(t, -1);
  if (s in DAY_NAMES) return nextWeekday(DAY_NAMES[s]);
  const nx = s.match(/^next (\w+)$/);
  if (nx) {
    if (nx[1] === 'week') return addDays(t, 7);
    if (nx[1] === 'month') return addMonths(t, 1);
    if (nx[1] in DAY_NAMES) return nextWeekday(DAY_NAMES[nx[1]]);
  }
  const inN = s.match(/^in (\d+) (day|days|week|weeks|month|months)$/);
  if (inN) {
    const n = +inN[1];
    if (inN[2].startsWith('day')) return addDays(t, n);
    if (inN[2].startsWith('week')) return addDays(t, n * 7);
    return addMonths(t, n);
  }
  return null;
}

export { parseRelativeDate };
