// Періоди, звіти, форматування. Працює тільки з уже розшифрованими даними в пам'яті.
// Дати зберігаються як 'YYYY-MM-DD'; арифметика в «номерах днів» (UTC), щоб не ламалось на переході часу.

export const MONTHS = ['Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень',
  'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень'];
export const MONTHS_GEN = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня',
  'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
const MONTHS_SHORT = ['січ', 'лют', 'бер', 'кві', 'тра', 'чер', 'лип', 'сер', 'вер', 'жов', 'лис', 'гру'];
const WEEKDAYS = ['нд', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const ROMAN = ['I', 'II', 'III', 'IV'];
const DAY = 86_400_000;

const pad2 = (n) => String(n).padStart(2, '0');
export const ymdOf = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
export const parts = (s) => s.split('-').map(Number);
export const dayNum = (s) => { const [y, m, d] = parts(s); return Date.UTC(y, m - 1, d) / DAY; };
export const fromDayNum = (n) => new Date(n * DAY).toISOString().slice(0, 10);
export const addDays = (s, n) => fromDayNum(dayNum(s) + n);
export const diffDays = (a, b) => dayNum(b) - dayNum(a);
const dowMon = (s) => (new Date(dayNum(s) * DAY).getUTCDay() + 6) % 7; // пн = 0
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export function today() {
  const t = new Date();
  return ymdOf(t.getFullYear(), t.getMonth() + 1, t.getDate());
}

export function isValidYmd(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  return fromDayNum(dayNum(s)) === s;
}

// ---------- Періоди ----------

export function periodRange(kind, anchor, custom) {
  const [y, m] = parts(anchor);
  switch (kind) {
    case 'week': { const from = addDays(anchor, -dowMon(anchor)); return { from, to: addDays(from, 6) }; }
    case 'month': return { from: ymdOf(y, m, 1), to: ymdOf(y, m, daysInMonth(y, m)) };
    case 'quarter': {
      const qm = Math.floor((m - 1) / 3) * 3 + 1;
      return { from: ymdOf(y, qm, 1), to: ymdOf(y, qm + 2, daysInMonth(y, qm + 2)) };
    }
    case 'year': return { from: ymdOf(y, 1, 1), to: ymdOf(y, 12, 31) };
    default: {
      let { from, to } = custom || {};
      if (!isValidYmd(from)) from = ymdOf(y, m, 1);
      if (!isValidYmd(to)) to = anchor;
      return from <= to ? { from, to } : { from: to, to: from };
    }
  }
}

export function shiftAnchor(kind, anchor, dir) {
  const [y, m] = parts(anchor);
  const monthShift = (k) => { const t = (y * 12 + (m - 1)) + k; return ymdOf(Math.floor(t / 12), (t % 12) + 1, 1); };
  switch (kind) {
    case 'week': return addDays(anchor, 7 * dir);
    case 'month': return monthShift(dir);
    case 'quarter': return monthShift(3 * dir);
    case 'year': return ymdOf(y + dir, 1, 1);
    default: return anchor;
  }
}

export function prevRange(kind, anchor, custom) {
  if (kind !== 'custom') return periodRange(kind, shiftAnchor(kind, anchor, -1));
  const r = periodRange(kind, anchor, custom);
  const len = diffDays(r.from, r.to) + 1;
  const to = addDays(r.from, -1);
  return { from: addDays(to, -(len - 1)), to };
}

export function fmtDate(s) {
  const [y, m, d] = parts(s);
  return `${pad2(d)}.${pad2(m)}.${y}`;
}

export function fmtDayTitle(s, now = today()) {
  const [y, m, d] = parts(s);
  if (s === now) return 'Сьогодні';
  if (s === addDays(now, -1)) return 'Вчора';
  const wd = WEEKDAYS[new Date(dayNum(s) * DAY).getUTCDay()];
  return `${d} ${MONTHS_GEN[m - 1]}${y !== parts(now)[0] ? ' ' + y : ''}, ${wd}`;
}

function spanLabel(from, to, withYear) {
  const [y1, m1, d1] = parts(from);
  const [y2, m2, d2] = parts(to);
  if (y1 !== y2) return `${d1} ${MONTHS_GEN[m1 - 1]} ${y1} – ${d2} ${MONTHS_GEN[m2 - 1]} ${y2}`;
  const yr = withYear ? ' ' + y1 : '';
  if (m1 === m2) return `${d1}–${d2} ${MONTHS_GEN[m1 - 1]}${yr}`;
  return `${d1} ${MONTHS_GEN[m1 - 1]} – ${d2} ${MONTHS_GEN[m2 - 1]}${yr}`;
}

export function periodLabel(kind, range) {
  const [y, m] = parts(range.from);
  switch (kind) {
    case 'week': return spanLabel(range.from, range.to, true);
    case 'month': return `${MONTHS[m - 1]} ${y}`;
    case 'quarter': return `${ROMAN[Math.floor((m - 1) / 3)]} квартал ${y}`;
    case 'year': return String(y);
    default: return `${fmtDate(range.from)} – ${fmtDate(range.to)}`;
  }
}

// ---------- Агрегація ----------

export const inRange = (r, range) => r.d >= range.from && r.d <= range.to;

/** Рахується в «доходах/витратах»? Перекази, борги й робочі компенсації — ні. */
// не рахуємо: компенсації від роботи (w) і скасовані оплати (rv — оплата і її повернення)
export const countable = (r) => (r.t === 'e' || r.t === 'i') && !r.w && !r.rv;

export function currenciesIn(records, range) {
  const set = new Set();
  for (const r of records) if (countable(r) && inRange(r, range)) set.add(r.c);
  return [...set];
}

export function elapsedDays(range, now = today()) {
  const end = range.to < now ? range.to : now;
  return end < range.from ? 0 : diffDays(range.from, end) + 1;
}

export function summarize(records, range, currency, now = today(), filter = null) {
  const sums = { e: 0, i: 0 };
  const cats = { e: new Map(), i: new Map() };
  const counts = { e: new Map(), i: new Map() };
  const max = { e: null, i: null };
  let count = 0;
  for (const r of records) {
    if (!countable(r) || r.c !== currency || !inRange(r, range) || (filter && !filter(r))) continue;
    const t = r.t;
    count++;
    sums[t] += r.a;
    cats[t].set(r.cat, (cats[t].get(r.cat) || 0) + r.a);
    counts[t].set(r.cat, (counts[t].get(r.cat) || 0) + 1);
    if (!max[t] || r.a > max[t].a) max[t] = r;
  }
  const list = (t) => [...cats[t]].map(([cat, sum]) => ({
    cat, sum, n: counts[t].get(cat), pct: sums[t] ? (sum / sums[t]) * 100 : 0,
  })).sort((a, b) => b.sum - a.sum);
  return {
    income: sums.i, expense: sums.e, balance: sums.i - sums.e, count,
    cats: { e: list('e'), i: list('i') }, max, days: elapsedDays(range, now),
  };
}

export function makeBuckets(kind, range) {
  const len = diffDays(range.from, range.to) + 1;
  const unit = kind === 'week' || kind === 'month' ? 'day'
    : kind === 'quarter' ? 'week'
      : kind === 'year' ? 'month'
        : len <= 62 ? 'day' : len <= 200 ? 'week' : 'month';
  const out = [];
  if (unit === 'day') {
    for (let n = dayNum(range.from); n <= dayNum(range.to); n++) {
      const s = fromDayNum(n);
      const [, m, d] = parts(s);
      out.push({ from: s, to: s, label: String(d), full: `${d} ${MONTHS_GEN[m - 1]}` });
    }
  } else if (unit === 'week') {
    let s = range.from;
    while (s <= range.to) {
      let e = addDays(s, 6 - dowMon(s));
      if (e > range.to) e = range.to;
      const [, m, d] = parts(s);
      out.push({ from: s, to: e, label: `${pad2(d)}.${pad2(m)}`, full: spanLabel(s, e, false) });
      s = addDays(e, 1);
    }
  } else {
    let [y, m] = parts(range.from);
    const [y2, m2] = parts(range.to);
    while (y < y2 || (y === y2 && m <= m2)) {
      const first = ymdOf(y, m, 1);
      const last = ymdOf(y, m, daysInMonth(y, m));
      out.push({
        from: first < range.from ? range.from : first, to: last > range.to ? range.to : last,
        label: MONTHS_SHORT[m - 1], full: `${MONTHS[m - 1]} ${y}`,
      });
      if (++m > 12) { m = 1; y++; }
    }
  }
  return { unit, buckets: out };
}

export function bucketSums(records, buckets, type, currency, filter = null) {
  const sums = new Array(buckets.length).fill(0);
  if (!buckets.length) return sums;
  const first = buckets[0].from;
  const last = buckets[buckets.length - 1].to;
  for (const r of records) {
    if (r.t !== type || !countable(r) || r.c !== currency || r.d < first || r.d > last || (filter && !filter(r))) continue;
    let lo = 0;
    let hi = buckets.length - 1;
    while (lo < hi) { // бінарний пошук кошика
      const mid = (lo + hi + 1) >> 1;
      if (buckets[mid].from <= r.d) lo = mid; else hi = mid - 1;
    }
    sums[lo] += r.a;
  }
  return sums;
}

/** Доходи/витрати за останні N місяців, що закінчуються місяцем anchor. */
export function monthTrend(records, anchor, currency, months = 6, filter = null) {
  const out = [];
  let a = anchor;
  for (let k = 0; k < months; k++) {
    const range = periodRange('month', a);
    const s = summarize(records, range, currency, range.to, filter);
    const [y, m] = parts(range.from);
    out.unshift({ label: MONTHS_SHORT[m - 1], full: `${MONTHS[m - 1]} ${y}`, income: s.income, expense: s.expense });
    a = shiftAnchor('month', a, -1);
  }
  return out;
}

export function budgetsProgress(summary, budgets) {
  const spent = new Map(summary.cats.e.map((c) => [c.cat, c.sum]));
  return Object.entries(budgets).map(([cat, limit]) => {
    const used = spent.get(cat) || 0;
    return { cat, limit, spent: used, pct: (used / limit) * 100 };
  }).sort((a, b) => b.pct - a.pct);
}

export function tagsSummary(records, range, currency, filter = null) {
  const map = new Map();
  for (const r of records) {
    if (!countable(r) || r.c !== currency || !inRange(r, range) || (filter && !filter(r))) continue;
    for (const t of r.tg || []) {
      const e = map.get(t) || { tag: t, e: 0, i: 0, n: 0 };
      e[r.t] += r.a;
      e.n++;
      map.set(t, e);
    }
  }
  return [...map.values()].sort((a, b) => (b.e + b.i) - (a.e + a.i));
}

export function deltaPct(cur, prev) {
  if (!prev) return null;
  return ((cur - prev) / prev) * 100;
}

// ---------- Гроші ----------

const fmtCache = new Map();
function formatter(currency, frac) {
  const key = currency + frac;
  if (!fmtCache.has(key)) {
    fmtCache.set(key, new Intl.NumberFormat('uk-UA', {
      style: 'currency', currency, currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: frac, maximumFractionDigits: frac,
    }));
  }
  return fmtCache.get(key);
}

export function fmtMoney(minor, currency, { sign = false } = {}) {
  const abs = Math.abs(minor);
  const text = formatter(currency, abs % 100 ? 2 : 0).format(abs / 100);
  if (!sign || minor === 0) return minor < 0 ? '−' + text : text;
  return (minor > 0 ? '+' : '−') + text;
}

export function fmtCompact(minor) {
  return new Intl.NumberFormat('uk-UA', { notation: 'compact', maximumFractionDigits: 1 }).format(minor / 100);
}

/** "1 234,56" / "1234.5" / "1,234.56" → копійки (int) або null */
export function parseAmount(input) {
  let s = String(input).replace(/[\s  ']/g, '');
  if (s.includes(',') && s.includes('.')) {
    s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else {
    s = s.replace(',', '.');
  }
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(s)) return null;
  const [int, frac = ''] = s.split('.');
  const minor = Number(int) * 100 + Number(frac.padEnd(2, '0'));
  return minor > 0 ? minor : null;
}

export function amountToInput(minor) {
  return minor % 100 ? (minor / 100).toFixed(2).replace('.', ',') : String(minor / 100);
}

export function toCsv(records, accountName = (id) => id || '') {
  const esc = (v) => {
    const x = String(v ?? '');
    return /[",\n\r;]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x;
  };
  const TYPE = { e: 'витрата', i: 'дохід', x: 'переказ', d: 'борг' };
  const rows = [...records].sort((a, b) => (a.d === b.d ? a.ca - b.ca : a.d < b.d ? -1 : 1))
    .map((r) => [
      r.d, TYPE[r.t] || r.t, (r.a / 100).toFixed(2), r.c, r.cat || '', accountName(r.acc),
      r.t === 'x' ? accountName(r.to) : '', r.p || '', (r.tg || []).join(' '),
      r.w === 'wait' ? 'чекаю компенсацію' : r.w === 'done' ? 'компенсовано' : r.w === 'in' ? 'компенсація' : '',
      r.n, r.src === 'mono' ? 'monobank' : '',
      [r.cm, ...Object.values(r.phn || {})].filter(Boolean).join(' · '),
    ].map(esc).join(','));
  return ['date,type,amount,currency,category,account,to_account,person,tags,work,note,source,comment', ...rows].join('\n');
}
