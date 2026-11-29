// Модель даних v2: типи записів, рахунки, борги, компенсації, шаблони, Монобанк, чеки.
// Сервер нічого з цього не бачить: усе це поля всередині зашифрованих записів і налаштувань.
import { isValidYmd, ymdOf, today, parseAmount, addDays, countable } from './reports.js';

export { countable };

export const CURRENCIES = ['UAH', 'USD', 'EUR', 'PLN', 'GBP'];
export const CUR_BY_NUM = { 980: 'UAH', 840: 'USD', 978: 'EUR', 985: 'PLN', 826: 'GBP' };
export const LOCK_OPTIONS = [1, 5, 15, 30, 60];
export const WORK_INCOME_CAT = '💼 Компенсація';

export const TYPES = { e: 'Витрата', i: 'Дохід', x: 'Переказ', d: 'Борг' };
// Підтипи боргу: напрям руху грошей визначає, хто кому винен
export const DEBT_SUBS = {
  lend: { dir: 'give', label: 'Я позичив' },
  borrow: { dir: 'take', label: 'Мені позичили' },
  back_in: { dir: 'take', label: 'Мені повернули' },
  back_out: { dir: 'give', label: 'Я повернув' },
};

const DEFAULT_CATEGORIES = {
  e: ['🍔 Їжа', '☕ Кафе', '🏠 Житло', '🧾 Комуналка', '🚗 Попутка', '🚌 Транспорт', '🚕 Таксі', '⛽ Пальне', '🚘 Авто',
    '📱 Зв\'язок', '🛍 Покупки', '💻 Техніка', '🏡 Дім', '💊 Здоров\'я', '💄 Краса', '👕 Одяг', '🏋️ Спорт', '🎉 Розваги',
    '✈️ Подорожі', '📚 Освіта', '🐾 Тварини', '💸 Перекази людям', '💙 Донати', '🏛 Податки', '🛡 Страхування',
    '🎁 Подарунки', '🔁 Підписки', '📦 Інше'],
  i: ['💼 Зарплата', '💻 Підробіток', '👨‍👩‍👦 Від батьків', '🤝 Перекази від людей', '🎁 Подарунок', '💳 Кешбек',
    '🏦 Відсотки', '↩️ Повернення', '🏷 Продаж', '📈 Інвестиції', '📦 Інше'],
};
// Набір стандартних категорій. Коли додаємо нові — збільшуємо номер, і в старих сейфах вони з'являться один раз
// (якщо людина потім видалить категорію, вона більше не повернеться).
export const CAT_VERSION = 2;
const NEW_CATS = {
  2: {
    e: [['Таксі', '🚕 Таксі'], ['Пальне', '⛽ Пальне'], ['Авто', '🚘 Авто'], ['Покупки', '🛍 Покупки'], ['Техніка', '💻 Техніка'],
      ['Дім', '🏡 Дім'], ['Краса', '💄 Краса'], ['Спорт', '🏋️ Спорт'], ['Подорожі', '✈️ Подорожі'], ['Освіта', '📚 Освіта'],
      ['Тварини', '🐾 Тварини'], ['Перекази', '💸 Перекази людям'], ['Донати', '💙 Донати'],
      ['Податки', '🏛 Податки'], ['Страхування', '🛡 Страхування']],
    i: [['Перекази', '🤝 Перекази від людей'], ['Відсотки', '🏦 Відсотки'], ['Повернення', '↩️ Повернення'], ['Продаж', '🏷 Продаж']],
  },
};
const DEFAULT_ACCOUNTS = [
  { id: 'cash', name: '💵 Готівка', currency: 'UAH', start: 0 },
  { id: 'privat', name: '💳 Приват', currency: 'UAH', start: 0 },
  { id: 'abank', name: '💳 А-Банк', currency: 'UAH', start: 0 },
];
const DEFAULT_TEMPLATES = [
  { id: 'tpl_ride', title: '🚗 Попутка', t: 'e', a: 6000, c: 'UAH', cat: '🚗 Попутка', acc: 'cash', quick: true, day: null, last: null },
];

// Розділи, які можна сховати в налаштуваннях («Що показувати»)
export const SECTIONS = [
  ['quick', '⚡ Швидкі кнопки'],
  ['accounts', '💳 Рахунки на головному'],
  ['transfers', '↔ Перекази'],
  ['debts', '🤝 Борги'],
  ['work', '💼 Компенсації від роботи'],
  ['budgets', '🎯 Бюджети'],
  ['tags', '🏷 Теги'],
  ['trend', '📈 Динаміка за 6 місяців'],
];

const str = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

// ---------- Налаштування ----------

export function mergeSettings(raw) {
  const r = isObj(raw) ? raw : {};
  const st = {
    v: 2,
    currency: CURRENCIES.includes(r.currency) ? r.currency : 'UAH',
    lockMinutes: LOCK_OPTIONS.includes(r.lockMinutes) ? r.lockMinutes : 5,
    categories: { e: [...DEFAULT_CATEGORIES.e], i: [...DEFAULT_CATEGORIES.i] },
    accounts: structuredClone(DEFAULT_ACCOUNTS),
    defaultAcc: 'cash',
    templates: structuredClone(DEFAULT_TEMPLATES),
    budgets: {},
    rules: {},
    mono: null,
    ui: { hide: Object.fromEntries(SECTIONS.map(([k]) => [k, false])), hiddenCats: { e: [], i: [] } },
    // стабільний ID сейфу (не змінюється при зміні пароля) — для сигналізації про зникнення записів
    vid: typeof r.vid === 'string' && /^[A-Za-z0-9_-]{8,40}$/.test(r.vid) ? r.vid : null,
  };
  for (const t of ['e', 'i']) {
    const list = r.categories?.[t];
    if (Array.isArray(list) && list.length) st.categories[t] = list.filter((x) => typeof x === 'string').slice(0, 60);
  }
  if (r.v !== 2) {
    // міграція з v1: додаємо нові стандартні категорії, якщо їх ще немає
    for (const [t, name] of [['e', '🚗 Попутка'], ['i', '👨‍👩‍👦 Від батьків']]) {
      if (!st.categories[t].includes(name)) st.categories[t].splice(Math.max(0, st.categories[t].length - 1), 0, name);
    }
  }
  // нові стандартні категорії — в існуючий сейф один раз, перед «Інше»; схожу власну (за ключовим словом) не дублюємо
  const catv = Number.isInteger(r.catv) ? r.catv : 1;
  if (isObj(raw) && Array.isArray(r.categories?.e)) {
    for (let v = catv + 1; v <= CAT_VERSION; v++) {
      for (const t of ['e', 'i']) {
        for (const [word, name] of NEW_CATS[v]?.[t] || []) {
          const list = st.categories[t];
          if (list.length >= 60 || list.some((c) => c.toLowerCase().includes(word.toLowerCase()))) continue;
          const other = list.findIndex((c) => c.includes('Інше'));
          list.splice(other >= 0 ? other : list.length, 0, name);
        }
      }
    }
  }
  st.catv = CAT_VERSION;
  if (Array.isArray(r.accounts) && r.accounts.length) {
    st.accounts = r.accounts.filter((a) => isObj(a) && typeof a.id === 'string' && typeof a.name === 'string')
      .map((a) => ({
        id: a.id, name: str(a.name, 40), currency: CURRENCIES.includes(a.currency) ? a.currency : 'UAH',
        start: Number.isInteger(a.start) ? a.start : 0, archived: !!a.archived, hideBal: !!a.hideBal, safe: !!a.safe, ...(a.mono ? { mono: str(a.mono, 64) } : {}),
      }));
    if (!st.accounts.length) st.accounts = structuredClone(DEFAULT_ACCOUNTS);
  }
  st.defaultAcc = st.accounts.some((a) => a.id === r.defaultAcc) ? r.defaultAcc : st.accounts[0].id;
  if (Array.isArray(r.templates)) {
    st.templates = r.templates.filter((x) => isObj(x) && typeof x.id === 'string' && ['e', 'i'].includes(x.t))
      .map((x) => ({
        id: x.id, title: str(x.title, 40) || 'Шаблон', t: x.t, a: Number.isInteger(x.a) && x.a > 0 ? x.a : null,
        c: CURRENCIES.includes(x.c) ? x.c : st.currency, cat: str(x.cat, 60), acc: str(x.acc, 64), n: str(x.n),
        quick: x.quick !== false, day: Number.isInteger(x.day) && x.day >= 1 && x.day <= 28 ? x.day : null,
        last: typeof x.last === 'string' ? x.last : null,
      }));
  }
  if (isObj(r.budgets)) {
    for (const [cat, v] of Object.entries(r.budgets)) if (Number.isInteger(v) && v > 0) st.budgets[cat] = v;
  }
  if (isObj(r.rules)) {
    for (const [k, v] of Object.entries(r.rules)) {
      if (!isObj(v)) continue;
      // правило-переказ: «Приват я» → завжди переказ на мій рахунок to
      if (v.t === 'x' && typeof v.to === 'string') st.rules[k] = { t: 'x', to: v.to };
      else if (typeof v.cat === 'string') st.rules[k] = { cat: v.cat, t: v.t === 'i' ? 'i' : 'e' };
    }
  }
  if (isObj(r.mono) && typeof r.mono.token === 'string') st.mono = r.mono;
  if (isObj(r.ui)) {
    for (const [k] of SECTIONS) if (typeof r.ui.hide?.[k] === 'boolean') st.ui.hide[k] = r.ui.hide[k];
    for (const t of ['e', 'i']) {
      const list = r.ui.hiddenCats?.[t];
      if (Array.isArray(list)) st.ui.hiddenCats[t] = list.filter((x) => typeof x === 'string' && st.categories[t].includes(x));
    }
  }
  return st;
}

/** Чи показувати розділ (не схований у «Що показувати»). */
export const shown = (st, key) => !st.ui?.hide?.[key];
export const isHiddenCat = (st, t, cat) => !!st.ui?.hiddenCats?.[t]?.includes(cat);

/**
 * Перейменування категорії в налаштуваннях: список, сховані, бюджети, правила Моно, швидкі кнопки.
 * Записи з цією категорією перешифровує той, хто викликає (повертаємо фільтр для них).
 */
export function renameCategory(st, t, from, to) {
  const swap = (x) => (x === from ? to : x);
  st.categories[t] = st.categories[t].map(swap);
  st.ui.hiddenCats[t] = st.ui.hiddenCats[t].map(swap);
  if (t === 'e' && from in st.budgets) {
    st.budgets[to] = st.budgets[from];
    delete st.budgets[from];
  }
  for (const r of Object.values(st.rules)) if (r.t === t && r.cat === from) r.cat = to;
  for (const tpl of st.templates) if (tpl.t === t && tpl.cat === from) tpl.cat = to;
  return (rec) => rec.t === t && rec.cat === from;
}

export const activeAccounts = (st) => st.accounts.filter((a) => !a.archived);
/** 🔒 Сейф: гроші вдома / відкладені. Не видно на головному і не входять у «Усі рахунки». */
export const safeAccounts = (st) => st.accounts.filter((a) => a.safe && !a.archived);
/** Чи показувати рахунок на головному екрані. */
export const onMain = (a) => !a.archived && !a.hideBal && !a.safe;
export const accountById = (st, id) => st.accounts.find((a) => a.id === id) || null;
export const accountName = (st, id) => accountById(st, id)?.name || '—';

// ---------- Записи ----------

export function validRecord(p) {
  if (!isObj(p) || !['e', 'i', 'x', 'd'].includes(p.t)) return false;
  if (!Number.isInteger(p.a) || p.a <= 0 || !/^[A-Z]{3}$/.test(p.c) || !isValidYmd(p.d)) return false;
  if ((p.t === 'e' || p.t === 'i') && typeof p.cat !== 'string') return false;
  if (p.t === 'x' && (typeof p.acc !== 'string' || typeof p.to !== 'string')) return false;
  if (p.t === 'd' && (typeof p.p !== 'string' || !p.p || !['give', 'take'].includes(p.dir))) return false;
  return true;
}

/** Розшифрований запис → вигляд для роботи (з дефолтами для старих записів v1). */
export function normalizeRecord(p, id, st) {
  return {
    ...p, id,
    n: str(p.n), ca: Number.isFinite(p.ca) ? p.ca : 0,
    acc: typeof p.acc === 'string' ? p.acc : st.defaultAcc,
    tg: Array.isArray(p.tg) ? p.tg.filter((x) => typeof x === 'string').slice(0, 10) : [],
    ph: Array.isArray(p.ph) ? p.ph.filter((x) => typeof x === 'string').slice(0, 10) : [],
    cm: typeof p.cm === 'string' && p.cm ? p.cm : undefined,
    phn: photoNotes(p.ph, p.phn),
  };
}

/** Підписи до фото: лише для фото, що є в записі, і лише непорожні. Порожньо → undefined (не зберігається). */
export function photoNotes(ph, phn) {
  if (!Array.isArray(ph) || !phn || typeof phn !== 'object') return undefined;
  const out = {};
  for (const id of ph) {
    const v = typeof phn[id] === 'string' ? phn[id].trim().slice(0, 200) : '';
    if (v) out[id] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Текст для пошуку і CSV: коментар + підписи до фото. */
export const commentText = (r) => [r.cm, ...Object.values(r.phn || {})].filter(Boolean).join(' · ');

/** Що зберігати (без службового id і порожніх полів). */
export function toStored(rec) {
  const out = {};
  for (const [k, v] of Object.entries(rec)) {
    if (k === 'id' || v == null || v === '' || (Array.isArray(v) && !v.length)) continue;
    out[k] = v;
  }
  return out;
}

export function debtLabel(r) {
  const sub = DEBT_SUBS[r.sub] ? r.sub : (r.dir === 'give' ? 'lend' : 'borrow');
  return { lend: `Позичив: ${r.p}`, borrow: `Позичив(ла) мені: ${r.p}`, back_in: `Повернув(ла) мені: ${r.p}`, back_out: `Повернув: ${r.p}` }[sub];
}

export function tagsFrom(input) {
  return [...new Set(String(input).split(/[\s,]+/).map((t) => t.replace(/^#+/, '').trim().toLowerCase())
    .filter((t) => t && t.length <= 30))].slice(0, 10);
}

// ---------- Агрегати ----------

function addTo(map, key, cur, v) {
  if (!map.has(key)) map.set(key, new Map());
  const m = map.get(key);
  m.set(cur, (m.get(cur) || 0) + v);
}

/** Баланс рахунків: стартовий + рух грошей. Для рахунків Моно ще й останній банківський баланс. */
export function accountBalances(records, st) {
  const sums = new Map();
  const bank = new Map();
  for (const a of st.accounts) addTo(sums, a.id, a.currency, a.start || 0);
  for (const r of records) {
    if (r.t === 'e') addTo(sums, r.acc, r.c, -r.a);
    else if (r.t === 'i') addTo(sums, r.acc, r.c, r.a);
    else if (r.t === 'x') {
      addTo(sums, r.acc, r.c, -r.a);
      addTo(sums, r.to, r.c2 || r.c, r.a2 || r.a);
    } else if (r.t === 'd') addTo(sums, r.acc, r.c, r.dir === 'give' ? -r.a : r.a);
    if (r.src === 'mono' && Number.isInteger(r.bal) && r.acc) {
      const prev = bank.get(r.acc);
      if (!prev || r.ca > prev.ca) bank.set(r.acc, { ca: r.ca, bal: r.bal });
    }
    // переказ між своїми картками Моно: залишок картки-отримувача теж свіжий
    if (r.src === 'mono' && Number.isInteger(r.bal2) && r.to) {
      const prev = bank.get(r.to);
      if (!prev || r.ca > prev.ca) bank.set(r.to, { ca: r.ca, bal: r.bal2 });
    }
  }
  return st.accounts.map((a) => {
    const m = sums.get(a.id) || new Map();
    const other = [...m].filter(([c, v]) => c !== a.currency && v !== 0);
    return { ...a, balance: m.get(a.currency) || 0, bank: bank.get(a.id)?.bal ?? null, other };
  });
}

// ---------- Екран картки: операції по днях і залишок ----------

/** Як запис змінює залишок рахунку accId (у його валюті); 0 — не стосується. */
export function accountEffect(r, accId, currency) {
  if (r.t === 'e') return r.acc === accId && r.c === currency ? -r.a : 0;
  if (r.t === 'i') return r.acc === accId && r.c === currency ? r.a : 0;
  if (r.t === 'x') {
    let v = 0;
    if (r.acc === accId && r.c === currency) v -= r.a;
    if (r.to === accId && (r.c2 || r.c) === currency) v += r.a2 || r.a;
    return v;
  }
  if (r.t === 'd') return r.acc === accId && r.c === currency ? (r.dir === 'give' ? -r.a : r.a) : 0;
  return 0;
}

const touchesAcc = (r, accId) => r.acc === accId || (r.t === 'x' && r.to === accId);

/**
 * Операції рахунку по днях (новіші першими) і залишок на кінець кожного дня. Залишок рахуємо назад
 * від поточного; якщо того дня є операція Моно — беремо залишок, який повідомив банк (він точніший).
 * → [{ d, rows, end, spent, income }]
 */
export function accountDays(records, st, accId, range) {
  const acc = accountById(st, accId);
  if (!acc) return [];
  const cur = acc.currency;
  const now = accountBalances(records, st).find((a) => a.id === accId);
  let running = now.bank ?? now.balance;
  const mine = records.filter((r) => touchesAcc(r, accId))
    .sort((a, b) => (a.d === b.d ? (b.ca || 0) - (a.ca || 0) : a.d < b.d ? 1 : -1));
  const days = [];
  for (let i = 0; i < mine.length;) {
    const d = mine[i].d;
    if (d < range.from) break;
    const rows = [];
    let bankEnd = null;
    while (i < mine.length && mine[i].d === d) {
      const r = mine[i++];
      rows.push(r);
      if (bankEnd == null && r.src === 'mono') {
        if (r.acc === accId && Number.isInteger(r.bal)) bankEnd = r.bal;
        else if (r.t === 'x' && r.to === accId && Number.isInteger(r.bal2)) bankEnd = r.bal2;
      }
    }
    const end = bankEnd ?? running;
    running = end - rows.reduce((x, r) => x + accountEffect(r, accId, cur), 0); // = кінець попереднього дня
    if (d <= range.to) {
      let spent = 0;
      let income = 0;
      for (const r of rows) {
        if (!countable(r) || r.acc !== accId || r.c !== cur) continue;
        if (r.t === 'e') spent += r.a; else income += r.a;
      }
      days.push({ d, rows, end, spent, income });
    }
  }
  return days;
}

/** Де витрачено: магазин / сервіс (опис Моно або нотатка), найбільші суми першими. */
export const placeOf = (r) => ((r.src === 'mono' ? monoDesc(r) : r.n) || r.cat || '').trim();
export function placesSummary(records, filter = null) {
  const m = new Map();
  for (const r of records) {
    if (r.t !== 'e' || !countable(r) || (filter && !filter(r))) continue;
    const place = placeOf(r);
    const key = place.toLowerCase();
    const g = m.get(key) || { key, place, sum: 0, n: 0 };
    g.sum += r.a;
    g.n++;
    m.set(key, g);
  }
  return [...m.values()].sort((a, b) => b.sum - a.sum);
}

/** Борги по людях: >0 — людина винна мені, <0 — я винен. */
export function debtsByPerson(records, now = today()) {
  const map = new Map();
  for (const r of records) {
    if (r.t !== 'd') continue;
    if (!map.has(r.p)) map.set(r.p, { person: r.p, sums: new Map(), due: null, last: r.d });
    const e = map.get(r.p);
    e.sums.set(r.c, (e.sums.get(r.c) || 0) + (r.dir === 'give' ? r.a : -r.a));
    if (r.d > e.last) e.last = r.d;
    if (r.due && (r.sub === 'lend' || r.sub === 'borrow') && (!e.due || r.due < e.due)) e.due = r.due;
  }
  return [...map.values()]
    .map((e) => ({ ...e, open: [...e.sums].filter(([, v]) => v !== 0), overdue: !!e.due && e.due < now }))
    .filter((e) => e.open.length)
    .sort((a, b) => (a.due || '9') < (b.due || '9') ? -1 : 1);
}

/** Компенсації від роботи: скільки чекаю і за які витрати. */
export function workSummary(records) {
  const pending = records.filter((r) => r.t === 'e' && r.w === 'wait').sort((a, b) => (a.d < b.d ? -1 : 1));
  const sums = new Map();
  for (const r of pending) sums.set(r.c, (sums.get(r.c) || 0) + r.a);
  return { pending, sums: [...sums] };
}

export function peopleList(records) {
  const seen = new Map();
  for (const r of records) if (r.p) seen.set(r.p, Math.max(seen.get(r.p) || 0, r.ca || 0));
  return [...seen].sort((a, b) => b[1] - a[1]).map(([p]) => p);
}

export function tagsList(records) {
  const n = new Map();
  for (const r of records) for (const t of r.tg || []) n.set(t, (n.get(t) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]).map(([t]) => t);
}

/** Категорії, відсортовані за частотою за останні 120 днів (найчастіші — першими). */
export function sortedCategories(st, records, t, now = today()) {
  const from = addDays(now, -120);
  const n = new Map();
  for (const r of records) if (r.t === t && r.d >= from) n.set(r.cat, (n.get(r.cat) || 0) + 1);
  const base = st.categories[t];
  return base.filter((c) => !isHiddenCat(st, t, c))
    .sort((a, b) => (n.get(b) || 0) - (n.get(a) || 0) || base.indexOf(a) - base.indexOf(b));
}

/** Регулярні платежі, які настав час внести цього місяця. */
export function dueTemplates(st, now = today()) {
  const [y, m, d] = now.split('-').map(Number);
  const month = `${y}-${String(m).padStart(2, '0')}`;
  return st.templates.filter((t) => t.day && t.last !== month && d >= t.day)
    .map((t) => ({ ...t, dueDate: ymdOf(y, m, t.day), month }));
}

// ---------- Монобанк ----------

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

// [слова категорії за пріоритетом (якщо першої немає — беремо наступну), MCC-коди]
const MCC_GROUPS = [
  [['Їжа'], [5411, 5412, 5422, 5441, 5451, 5462, 5499, 5921]],
  [['Кафе'], [5811, 5812, 5813, 5814]],
  [['Таксі', 'Транспорт'], [4121]],
  [['Пальне', 'Авто', 'Транспорт'], [5172, 5541, 5542, 5552, 5983]],
  [['Авто', 'Транспорт'], [5013, 5511, 5521, 5531, 5532, 5533, 5571, 7523, 7531, 7534, 7535, 7538, 7542, 7549]],
  [['Транспорт'], [4011, 4111, 4112, 4131, 4784, 4789, 7512, 7513]],
  [['Подорожі', 'Розваги'], [...range(3000, 3299), ...range(3501, 3999), 4411, 4511, 4582, 4722, 4723, 7011, 7012, 7032, 7033]],
  [['Зв\'язок'], [4812, 4814, 4816, 4821]],
  [['Підписки'], [4899, 5815, 5817, 5818, 7372]],
  [['Розваги'], [5735, 5816, 7832, 7841, 7911, 7922, 7929, 7932, 7933, 7991, 7994, 7995, 7996, 7998, 7999]],
  [['Здоров'], [5047, 5122, 5912, 5975, 5976, 8011, 8021, 8031, 8041, 8042, 8043, 8049, 8050, 8062, 8071, 8099]],
  [['Краса', 'Здоров'], [5977, 7230, 7297, 7298]],
  [['Одяг'], [5137, 5139, 5611, 5621, 5631, 5641, 5651, 5661, 5681, 5691, 5697, 5698, 5699, 5931, 5948, 5949]],
  [['Спорт', 'Розваги'], [5655, 5940, 5941, 7941, 7997]],
  [['Техніка', 'Покупки'], [5045, 5065, 5722, 5732, 5734, 5946]],
  [['Дім', 'Покупки'], [1520, 1711, 1731, 1740, 1750, 1761, 1771, 1799, 5021, 5039, 5200, 5211, 5231, 5251, 5261,
    5712, 5713, 5714, 5718, 5719, 5950, 7641]],
  [['Покупки'], [5262, 5300, 5309, 5310, 5311, 5331, 5399, 5944, 5964, 5965, 5966, 5969, 5999]],
  [['Подарунки'], [5193, 5945, 5947, 5992]],
  [['Освіта'], [5111, 5192, 5942, 5943, 8211, 8220, 8241, 8244, 8249, 8299, 8351]],
  [['Тварини'], [742, 5995]],
  [['Покупки', 'Пошта'], [4214, 4215]], // пошта/доставка — це оплата замовлень
  [['Перекази'], [4829, 6536, 6537, 6538, 6540]],
  [['Донати'], [8398, 8641, 8651, 8661, 8699]],
  [['Податки'], [9211, 9222, 9223, 9311, 9399, 9402, 9405]],
  [['Страхування'], [5960, 6300, 6381, 6399]],
  [['Комуналка'], [4900]],
  [['Житло'], [6513]],
];
const MCC_MAP = new Map(MCC_GROUPS.flatMap(([words, codes]) => codes.map((c) => [c, words])));
const TRANSFER_MCC = new Set([4829, 6010, 6011, 6012, 6051, 6211, 6536, 6537, 6538, 6540]);

// Збір / фонд / донат — раніше за MCC: такі операції часто йдуть із загальним кодом переказу
const DONATE_RE = /фонд|збір на|донат|donat|повернись живим|savelife|prytula|притул|united ?24|госпітальєр|зсу|волонтер|на дрон|благодійн|charity/;

// Назви мереж і сервісів — коли MCC немає або він нічого не каже. Без \b для кирилиці: у JS він її не розуміє.
const KEYWORDS_E = [
  [['Таксі', 'Транспорт'], /uber|bolt(?! ?food)|uklon|ontaxi|таксі|taxi/],
  [['Кафе'], /mcdonald|макдонал|kfc|пузата|puzata|glovo|bolt ?food|starbucks|aroma ?kava|круасан|croissant|кав'?ярн|coffee|піц|pizza|суші|sushi/],
  [['Їжа'], /сільпо|silpo|атб|\batb\b|novus|новус|варус|varus|фора|\bfora\b|\bmetro\b|ашан|auchan|велмарт|megamarket|мегамаркет|рукавичка|близенько|траш/],
  [['Пальне', 'Авто', 'Транспорт'], /\bwog\b|okko|окко|socar|\bupg\b|shell|amic|брсм|\bklo\b|азс/],
  [['Авто', 'Транспорт'], /автомий|car ?wash|шиномонтаж|autodoc|автозапчаст|parking|паркінг|паркуван/],
  [['Транспорт'], /укрзалізниц|uz\.gov|ukrzaliznytsia|київ цифровий|kyiv digital|easyway|проїзд|маршрутк/],
  [['Подорожі', 'Розваги'], /booking\.com|airbnb|hotel|готел|hostel|хостел|ryanair|wizz|airline|авіаквит|flixbus|blablacar/],
  [['Зв\'язок'], /київстар|kyivstar|vodafone|водафон|lifecell|лайфсел|інтертелеком|volia|тріолан|triolan|datagroup|укртелеком|ukrtelecom/],
  [['Підписки'], /netflix|spotify|youtube|apple\.com|icloud|google ?(one|storage|play)|megogo|мегого|sweet\.?tv|chatgpt|openai|patreon|telegram ?premium|deezer|anthropic|claude\.ai/],
  [['Розваги'], /steam|playstation|xbox|nintendo|epic ?games|кінотеатр|multiplex|мультиплекс|планета кіно|cinema|театр|концерт|karabas|карабас/],
  [['Здоров'], /аптек|apteka|\banc\b|подорожник|доброго дня|біла ромашка|медсервіс|сінево|synevo|dila|клінік|clinic|стоматолог|лікарн/],
  [['Краса', 'Здоров'], /\beva\b|prostor|простор|watsons|барбер|barber|перукар|салон краси|манікюр/],
  [['Техніка', 'Покупки'], /comfy|комфі|фокстрот|foxtrot|citrus|цитрус|\ballo\b|алло|moyo|мойо|eldorado|ельдорадо|ябко|yabko|istore/],
  [['Дім', 'Покупки'], /епіцентр|epicentr|нова лінія|leroy|jysk|ikea/],
  [['Покупки'], /rozetka|розетка|prom\.ua|\bolx\b|aliexpress|temu|amazon|kasta|answear|allegro|shein/],
  [['Одяг'], /\bzara\b|h&m|reserved|waikiki|sinsay|colin'?s|intertop|befree|bershka|pull ?& ?bear|cropp|defacto/],
  [['Спорт', 'Розваги'], /спортлайф|sportlife|fitness|фітнес|\bgym\b|спортзал|decathlon|intersport/],
  [['Тварини'], /masterzoo|зоомагаз|зоотовар|ветеринар|petchoice/],
  [['Освіта'], /udemy|coursera|prometheus|курси |школа|school|університет|university|книгарн|yakaboo|якабу/],
  [['Покупки', 'Пошта'], /нова пошта|nova ?poshta|novaposhta|укрпошта|ukrposhta|meest|justin/],
  [['Комуналка'], /комунал|yasno|ясно|дтек|dtek|нафтогаз|naftogaz|газопостач|газмереж|водоканал|теплоенерго|осбб|енергозбут|обленерго/],
  [['Податки'], /податк|\btax\b|дпс|штраф|держмито|diia/],
  [['Страхування'], /страхов|insurance|осцпв|каско/],
  [['Житло'], /оренд/],
];
const KEYWORDS_I = [
  [['Зарплата'], /зарплат|заробітн|salary|аванс|payroll/],
  [['Кешбек'], /кешбек|кешбэк|cashback/],
  [['Відсотки', 'Інвестиції'], /відсотк|interest|депозит|deposit/],
  [['Повернення'], /повернення|refund|reversal|відшкодуван|скасуван/],
  [['Продаж'], /\bolx\b|продаж/],
  [['Перекази'], /^від[: ]|переказ від|from[: ]/],
];

function findByWords(st, t, words) {
  const list = st.categories[t];
  for (const w of words || []) {
    const c = list.find((x) => x.toLowerCase().includes(w.toLowerCase()));
    if (c) return c;
  }
  return null;
}

export const otherCategory = (st, t) => st.categories[t].find((c) => c.includes('Інше')) || st.categories[t][st.categories[t].length - 1];

/** Опис операції Моно з нотатки (без коментаря й суми в іншій валюті). */
export const monoDesc = (rec) => (rec.n || '').split(' — ')[0].split(' (')[0];

// Платіж на ФОП / ТОВ — це оплата покупки (часто інтернет-магазин), а не переказ людині
const FOP_RE = /фоп|\bfop\b|^тов |тов «|тов "|\bllc\b|\bltd\b/;

/** Категорія для операції банку: за MCC, назвою магазину чи сервісу; інакше «Інше». */
export function guessCategory(st, t, mcc, text) {
  const low = String(text || '').toLowerCase();
  if (t === 'e') {
    if (DONATE_RE.test(low)) { const c = findByWords(st, t, ['Донати']); if (c) return c; }
    // код магазину точніший за все інше; код переказу (4829…) — навпаки, найменш точний, тому в самому кінці
    const transferCode = TRANSFER_MCC.has(mcc);
    if (!transferCode) { const byMcc = findByWords(st, t, MCC_MAP.get(mcc)); if (byMcc) return byMcc; }
    if (FOP_RE.test(low)) { const c = findByWords(st, t, ['Покупки']); if (c) return c; }
    for (const [words, re] of KEYWORDS_E) if (re.test(low)) { const c = findByWords(st, t, words); if (c) return c; }
    if (transferCode) { const byMcc = findByWords(st, t, MCC_MAP.get(mcc)); if (byMcc) return byMcc; }
  } else {
    for (const [words, re] of KEYWORDS_I) if (re.test(low)) { const c = findByWords(st, t, words); if (c) return c; }
    // надходження з кодом магазину — це повернення покупки; з кодом переказу — від людини
    const c = TRANSFER_MCC.has(mcc) ? findByWords(st, t, ['Перекази']) : MCC_MAP.has(mcc) ? findByWords(st, t, ['Повернення']) : null;
    if (c) return c;
  }
  return otherCategory(st, t);
}

// ---------- Перекази на свої картки в інших банках («Приват я») ----------

const BANKS = [/приват|privat/, /а-?банк|a-?bank/, /ощад|oschad/, /пумб|pumb/, /райф|raif/, /сенс|sense/, /ізібанк|izibank/,
  /укрсиб|ukrsib/, /альянс|alliance/, /глобус|globus/, /восток|vostok/, /юнекс|unex/, /кредобанк|kredo/, /мтб|mtb/];
const MINE_RE = /(^|\s)я$|^я\s|на свою картку|на власну картку|між своїми|на свій рахунок|own card/;

/** Опис схожий на «Приват я» → ID твого рахунку в тому банку (тієї ж валюти), інакше null. */
export function ownCardAccount(st, desc, monoAcc, currency) {
  const low = String(desc || '').toLowerCase().trim();
  if (!MINE_RE.test(low)) return null;
  for (const re of BANKS) {
    if (!re.test(low)) continue;
    const a = st.accounts.find((x) => !x.archived && x.id !== monoAcc && x.currency === currency && re.test(x.name.toLowerCase()));
    if (a) return a.id;
  }
  return null;
}

/** Переказ між карткою Моно і іншим рахунком: витрата з Моно → «Моно → інший», надходження → «інший → Моно». */
function transferVia(st, monoAcc, other, out, currency) {
  const a = accountById(st, other);
  if (!a || a.id === monoAcc || a.archived || a.currency !== currency) return null;
  return out ? { t: 'x', acc: monoAcc, to: a.id } : { t: 'x', acc: a.id, to: monoAcc };
}

// Підписи, якими Моно позначає будь-який переказ (і людям теж) — правило на них сховало б справжні перекази
const GENERIC_DESC_RE = /^(переказ|переказ на картку|переказ з картки|на картку|з картки|поповнення|поповнення картки|card transfer|p2p|transfer)$/;
export const isGenericDesc = (key) => GENERIC_DESC_RE.test(String(key || '').trim());

/**
 * Чи спрацює правило «опис → переказ на мій рахунок»: { n, works, warn } — скільки операцій з таким описом,
 * скільки з них правило перетворить на переказ, і пояснення, якщо щось не так.
 */
export function transferRuleStatus(st, records, key, rule) {
  const ops = records.filter((r) => r.src === 'mono' && ruleKey(monoDesc(r)) === key);
  const target = accountById(st, rule.to);
  let works = 0;
  let same = 0;
  let otherCur = 0;
  for (const r of ops) {
    // картка Моно, де сталася операція (у вже перетвореного переказу — та сторона, що з Моно)
    const monoAcc = r.t === 'x' ? (accountById(st, r.acc)?.mono ? r.acc : r.to) : r.acc;
    const cur = r.t === 'x' && monoAcc === r.to ? (r.c2 || r.c) : r.c;
    if (!target) continue;
    if (target.id === monoAcc) same++;
    else if (target.currency !== cur) otherCur++;
    else works++;
  }
  let warn = null;
  if (!target) warn = 'Рахунок, на який вказує правило, видалено — правило не діє.';
  else if (isGenericDesc(key)) warn = 'Надто загальний опис: так Моно підписує й перекази іншим людям. Правило сховало б їх як «мої». Краще прибрати.';
  else if (ops.length && !works && same) warn = `Не діє: ці операції і так на «${target.name}» — переказ із картки на неї ж саму не буває. Прибери правило.`;
  else if (ops.length && !works && otherCur) warn = 'Не діє: інша валюта. Перекази між своїми картками Моно (зокрема ₴ → $) склеюються самі, без правил. Прибери правило.';
  else if (!ops.length) warn = 'Операцій з таким описом ще немає — спрацює, коли з’являться.';
  return { n: ops.length, works, warn };
}

/** Як розкласти вже збережену операцію Моно зараз: { cat } або переказ { t: 'x', acc, to }. */
function classifyStored(st, r) {
  const desc = monoDesc(r);
  const out = r.t === 'e';
  const rule = st.rules[ruleKey(desc)];
  if (rule?.t === 'x') { const x = transferVia(st, r.acc, rule.to, out, r.c); if (x) return x; }
  else if (rule && rule.t === r.t) return { cat: rule.cat };
  const own = ownCardAccount(st, desc, r.acc, r.c);
  if (own) return transferVia(st, r.acc, own, out, r.c);
  return { cat: guessCategory(st, r.t, r.mcc, desc) };
}

/**
 * Операції з Моно, які лежать в «Інше» або в автоматичних «Перекази…», але тепер розпізнаються краще:
 * [запис, зміна] — зміна або { cat }, або переказ на свою картку { t: 'x', acc, to, cat: undefined }.
 */
export function reclassifyMono(st, records) {
  // «Пошта» теж: тепер оплати на пошту — це покупки
  const weak = new Set([otherCategory(st, 'e'), otherCategory(st, 'i'), findByWords(st, 'e', ['Перекази']), findByWords(st, 'i', ['Перекази']),
    findByWords(st, 'e', ['Пошта'])].filter(Boolean));
  const out = [];
  for (const r of records) {
    if (r.src !== 'mono' || (r.t !== 'e' && r.t !== 'i') || r.w || r.rv || !weak.has(r.cat)) continue;
    const next = classifyStored(st, r);
    if (!next) continue;
    if (next.t === 'x') out.push([r, { ...next, cat: undefined, p: undefined, tg: undefined }]);
    else if (next.cat && next.cat !== r.cat && st.categories[r.t].includes(next.cat)) out.push([r, { cat: next.cat }]);
  }
  return out;
}

// ---------- Скасовані оплати (напр. Oracle: −1 $ і повернення +1 $) ----------

const REFUND_RE = /скасуван|повернення|refund|reversal|відміна|cancel/;

/** Сума в валюті операції (для оплат у $ із гривневої картки курс при поверненні інший, а долари ті самі). */
function origKey(r) {
  if (Number.isInteger(r.oa) && r.oc) return `${r.oa}|${r.oc}`;
  const m = /\((\d+(?:\.\d{1,2})?) ([A-Z]{3})\)\s*$/.exec(r.n || '');
  return m ? `${Math.round(parseFloat(m[1]) * 100)}|${m[2]}` : null;
}
const normDesc = (r) => monoDesc(r).toLowerCase().replace(/[^a-zа-яіїєґ0-9]+/g, ' ').trim();

/**
 * Пари «оплата → повернення» на тій самій картці до maxDays днів: та сама сума (у валюті картки або операції)
 * і той самий опис (не переказ людині) — або повернення прямо назване «скасування/refund».
 */
export function findReversalPairs(records, maxDays = 31) {
  const mono = records.filter((r) => r.src === 'mono' && (r.t === 'e' || r.t === 'i') && !r.w && !r.rv && r.acc && Number.isFinite(r.ca));
  const outs = mono.filter((r) => r.t === 'e');
  const used = new Set();
  const pairs = [];
  for (const i of mono.filter((r) => r.t === 'i').sort((a, b) => a.ca - b.ca)) {
    const di = normDesc(i);
    const refund = REFUND_RE.test(di);
    const ki = origKey(i);
    let best = null;
    for (const o of outs) {
      if (used.has(o) || o.acc !== i.acc || o.ca > i.ca || i.ca - o.ca > maxDays * 86_400_000) continue;
      if (!((o.a === i.a && o.c === i.c) || (ki && ki === origKey(o)))) continue;
      const sameDesc = di && di === normDesc(o) && !TRANSFER_MCC.has(o.mcc);
      const refundMatch = refund && (!o.mcc || !i.mcc || o.mcc === i.mcc);
      if (!sameDesc && !refundMatch) continue;
      if (!best || o.ca > best.ca) best = o; // найближча раніша оплата
    }
    if (best) { used.add(best); pairs.push({ out: best, inn: i }); }
  }
  return pairs;
}

export function ruleKey(description) {
  return String(description || '').toLowerCase().replace(/[0-9*#№]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
}

/** Операція з Монобанку → наш запис. accInfo = { acc, currency }. */
export function monoItemToRecord(item, accInfo, st, opts = {}) {
  if (!item || !Number.isInteger(item.amount) || item.amount === 0 || !Number.isInteger(item.time)) return null;
  const dt = new Date(item.time * 1000);
  const desc = str(item.description, 120).trim();
  let note = desc + (item.comment ? ` — ${str(item.comment, 80)}` : '');
  const opCur = CUR_BY_NUM[item.currencyCode];
  if (opCur && opCur !== accInfo.currency && Number.isInteger(item.operationAmount)) {
    note += ` (${(Math.abs(item.operationAmount) / 100).toFixed(2)} ${opCur})`;
  }
  const base = {
    a: Math.abs(item.amount), c: accInfo.currency, d: ymdOf(dt.getFullYear(), dt.getMonth() + 1, dt.getDate()),
    n: note.slice(0, 200), ca: item.time * 1000, acc: accInfo.acc, src: 'mono', ext: String(item.id),
    ...(Number.isInteger(item.mcc) ? { mcc: item.mcc } : {}),
    ...(Number.isInteger(item.balance) ? { bal: item.balance } : {}),
    ...(item.hold ? { hold: true } : {}),
    // сума у валюті операції (напр. 1 $ з гривневої картки) — щоб упізнати повернення за іншим курсом
    ...(opCur && opCur !== accInfo.currency && Number.isInteger(item.operationAmount) ? { oa: Math.abs(item.operationAmount), oc: opCur } : {}),
  };
  const out = item.amount < 0;
  const cash = st.accounts.find((a) => a.id === 'cash' && !a.archived && a.currency === accInfo.currency);
  const atm = out && (item.mcc === 6010 || item.mcc === 6011);
  // стара історія: готівку тоді ще не обліковували, тож зняття — це витрата, а не поповнення «Готівки»
  if (atm && opts.atmAsExpense) return { ...base, t: 'e', cat: ATM_CAT };
  if (atm && cash) return { ...base, t: 'x', to: cash.id };
  const rule = st.rules[ruleKey(desc)];
  if (rule?.t === 'x') {
    const x = transferVia(st, accInfo.acc, rule.to, out, accInfo.currency);
    if (x) return { ...base, ...x };
  } else if (rule) {
    return { ...base, t: rule.t, cat: rule.cat };
  }
  // «Приват я» — переказ на свою картку в іншому банку, а не витрата
  const own = ownCardAccount(st, desc, accInfo.acc, accInfo.currency);
  if (own) return { ...base, ...transferVia(st, accInfo.acc, own, out, accInfo.currency) };
  const t = out ? 'e' : 'i';
  return { ...base, t, cat: guessCategory(st, t, item.mcc, desc) };
}

export const ATM_CAT = '🏧 Зняття готівки';

/**
 * Переказ між своїми картками Моно приходить двома операціями: −X на одній і +X на іншій.
 * Знаходимо такі пари (та сама сума й валюта, різні картки, до 3 хвилин різниці), щоб зробити з них
 * один переказ і не рахувати двічі як витрату й дохід.
 */
const FX_RE = /валют|долар|usd|eur|євро|обмін|конверт|купівля|продаж/;

/**
 * Пари «−X на одній своїй картці Моно / +X на іншій» до 3 хвилин різниці.
 * Та сама валюта — та сама сума. Обмін (₴ → $): сума однієї операції у валюті іншої картки
 * (oa/oc або «(1.00 USD)» у нотатці) дорівнює сумі другої; або обидві до 2 хв і в описі «валюта/долар/обмін».
 */
export function findOwnTransferPairs(records, maxGapMs = 180_000) {
  const mono = records.filter((r) => r.src === 'mono' && (r.t === 'e' || r.t === 'i') && !r.w && !r.rv && r.acc && Number.isFinite(r.ca));
  const ins = mono.filter((r) => r.t === 'i');
  const linked = (o, i) => {
    if (o.c === i.c) return o.a === i.a;
    if (origKey(o) === `${i.a}|${i.c}` || origKey(i) === `${o.a}|${o.c}`) return true;
    return Math.abs(i.ca - o.ca) <= 120_000 && (FX_RE.test(monoDesc(o).toLowerCase()) || FX_RE.test(monoDesc(i).toLowerCase()));
  };
  const used = new Set();
  const pairs = [];
  for (const o of mono.filter((r) => r.t === 'e').sort((x, y) => x.ca - y.ca)) {
    let best = null;
    for (const i of ins) {
      if (used.has(i) || i.acc === o.acc) continue;
      const gap = Math.abs(i.ca - o.ca);
      if (gap > maxGapMs || !linked(o, i)) continue;
      // спершу точний збіг валюти й суми, далі — найближчий у часі
      const score = (x) => (x.c === o.c ? 0 : 1) * 1e9 + Math.abs(x.ca - o.ca);
      if (!best || score(i) < score(best)) best = i;
    }
    if (best) { used.add(best); pairs.push({ out: o, inn: best }); }
  }
  return pairs;
}

/** Пара з findOwnTransferPairs → один запис-переказ (обидва ID Моно зберігаються, щоб не імпортувати вдруге). */
export function mergeOwnTransfer(out, inn) {
  const fx = out.c !== inn.c;
  return {
    t: 'x', a: out.a, c: out.c, acc: out.acc, to: inn.acc, d: out.d, n: fx ? 'Між своїми картками (обмін валют)' : 'Між своїми картками',
    ca: out.ca, src: 'mono', ext: out.ext, ext2: inn.ext,
    ...(fx ? { a2: inn.a, c2: inn.c } : {}),
    ...(Number.isInteger(out.bal) ? { bal: out.bal } : {}), ...(Number.isInteger(inn.bal) ? { bal2: inn.bal } : {}),
  };
}

export function monoAccountName(acc) {
  const icon = { black: '🖤', white: '🤍', platinum: '💎', iron: '⚙️', fop: '💼', yellow: '💛', eAid: '🇺🇦' }[acc.type] || '🐈‍⬛';
  const last4 = (acc.maskedPan?.[0] || '').slice(-4);
  const cur = CUR_BY_NUM[acc.currencyCode] || '';
  return `${icon} Моно${acc.type === 'fop' ? ' ФОП' : ''}${last4 ? ' ••' + last4 : ''}${cur && cur !== 'UAH' ? ' ' + cur : ''}`;
}

// ---------- Фіскальний чек (QR) ----------

/** QR з чека: https://cabinet.tax.gov.ua/cashregs/check?...&date=yyyyMMdd&time=HHmm&id=..&sm=780.00&fn=.. */
export function parseFiscalQr(text) {
  let url;
  try { url = new URL(String(text).trim()); } catch { return null; }
  if (url.protocol !== 'https:' || !/(^|\.)tax\.gov\.ua$/.test(url.hostname)) return null;
  const q = url.searchParams;
  const date = q.get('date') || '';
  if (!/^\d{8}$/.test(date)) return null;
  const d = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
  if (!isValidYmd(d)) return null;
  const time = (q.get('time') || '').replace(/\D/g, '');
  return {
    d,
    a: q.get('sm') ? parseAmount(q.get('sm')) : null,
    fisc: {
      fn: str(q.get('fn'), 20), id: str(q.get('id'), 20),
      time: time.length >= 4 ? `${time.slice(0, 2)}:${time.slice(2, 4)}` : '',
      url: url.toString().slice(0, 500),
    },
  };
}

export const isTaxUrl = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && /(^|\.)tax\.gov\.ua$/.test(x.hostname); } catch { return false; } };
