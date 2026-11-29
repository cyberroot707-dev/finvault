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
  e: ['🍔 Їжа', '🏠 Житло', '🧾 Комуналка', '🚗 Попутка', '🚌 Транспорт', '📱 Зв\'язок', '☕ Кафе',
    '💊 Здоров\'я', '👕 Одяг', '🎉 Розваги', '🎁 Подарунки', '🔁 Підписки', '📦 Інше'],
  i: ['💼 Зарплата', '💻 Підробіток', '👨‍👩‍👦 Від батьків', '🎁 Подарунок', '💳 Кешбек', '📈 Інвестиції', '📦 Інше'],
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
    for (const [k, v] of Object.entries(r.rules)) if (isObj(v) && typeof v.cat === 'string') st.rules[k] = { cat: v.cat, t: v.t === 'i' ? 'i' : 'e' };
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

const MCC_GROUPS = [
  ['Їжа', [5411, 5412, 5422, 5441, 5451, 5462, 5499]],
  ['Кафе', [5811, 5812, 5813, 5814]],
  ['Транспорт', [4011, 4111, 4112, 4121, 4131, 4784, 4789, 5541, 5542, 5983, 7512, 7523]],
  ['Зв\'язок', [4812, 4814, 4816, 4821]],
  ['Підписки', [4899, 5815, 5816, 5817, 5818, 7372]],
  ['Здоров', [5122, 5912, 5975, 5976, 8011, 8021, 8031, 8041, 8042, 8043, 8049, 8050, 8062, 8071, 8099]],
  ['Одяг', [5137, 5139, 5611, 5621, 5631, 5641, 5651, 5655, 5661, 5681, 5691, 5697, 5698, 5699, 5948]],
  ['Розваги', [5735, 5942, 5994, 7832, 7841, 7922, 7929, 7932, 7933, 7941, 7991, 7994, 7996, 7997, 7998, 7999]],
  ['Подарунки', [5193, 5945, 5947, 5992]],
  ['Комуналка', [4900]],
  ['Житло', [6513]],
];
const MCC_MAP = new Map(MCC_GROUPS.flatMap(([word, codes]) => codes.map((c) => [c, word])));

function findCategory(st, t, word) {
  const list = st.categories[t];
  return (word && list.find((c) => c.toLowerCase().includes(word.toLowerCase())))
    || list.find((c) => c.includes('Інше')) || list[list.length - 1];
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
  };
  const out = item.amount < 0;
  const cash = st.accounts.find((a) => a.id === 'cash' && !a.archived && a.currency === accInfo.currency);
  const atm = out && (item.mcc === 6010 || item.mcc === 6011);
  // стара історія: готівку тоді ще не обліковували, тож зняття — це витрата, а не поповнення «Готівки»
  if (atm && opts.atmAsExpense) return { ...base, t: 'e', cat: ATM_CAT };
  if (atm && cash) return { ...base, t: 'x', to: cash.id };
  const rule = st.rules[ruleKey(desc)];
  if (rule) return { ...base, t: rule.t, cat: rule.cat };
  if (out) return { ...base, t: 'e', cat: findCategory(st, 'e', MCC_MAP.get(item.mcc)) };
  const low = desc.toLowerCase();
  const word = /зарплат|заробітн|salary|аванс/.test(low) ? 'Зарплата' : /кешбек|cashback/.test(low) ? 'Кешбек' : null;
  return { ...base, t: 'i', cat: findCategory(st, 'i', word) };
}

export const ATM_CAT = '🏧 Зняття готівки';

/**
 * Переказ між своїми картками Моно приходить двома операціями: −X на одній і +X на іншій.
 * Знаходимо такі пари (та сама сума й валюта, різні картки, до 3 хвилин різниці), щоб зробити з них
 * один переказ і не рахувати двічі як витрату й дохід.
 */
export function findOwnTransferPairs(records, maxGapMs = 180_000) {
  const mono = records.filter((r) => r.src === 'mono' && (r.t === 'e' || r.t === 'i') && !r.w && r.acc && Number.isFinite(r.ca));
  const ins = new Map();
  for (const r of mono) {
    if (r.t !== 'i') continue;
    const k = `${r.a}|${r.c}`;
    if (!ins.has(k)) ins.set(k, []);
    ins.get(k).push(r);
  }
  const used = new Set();
  const pairs = [];
  for (const o of mono.filter((r) => r.t === 'e').sort((x, y) => x.ca - y.ca)) {
    let best = null;
    for (const i of ins.get(`${o.a}|${o.c}`) || []) {
      if (used.has(i) || i.acc === o.acc) continue;
      const gap = Math.abs(i.ca - o.ca);
      if (gap <= maxGapMs && (!best || gap < Math.abs(best.ca - o.ca))) best = i;
    }
    if (best) { used.add(best); pairs.push({ out: o, inn: best }); }
  }
  return pairs;
}

/** Пара з findOwnTransferPairs → один запис-переказ (обидва ID Моно зберігаються, щоб не імпортувати вдруге). */
export function mergeOwnTransfer(out, inn) {
  return {
    t: 'x', a: out.a, c: out.c, acc: out.acc, to: inn.acc, d: out.d, n: 'Між своїми картками',
    ca: out.ca, src: 'mono', ext: out.ext, ext2: inn.ext,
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
