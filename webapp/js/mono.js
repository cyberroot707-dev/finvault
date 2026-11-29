// Монобанк: підключення, вебхук → запечатана скринька → імпорт при відкритті, ручна синхронізація.
// Токен зберігається тільки всередині зашифрованих налаштувань (сервер його не бачить).
import * as C from './crypto.js';
import * as M from './model.js';
import * as R from './reports.js';
import { api } from './api.js';
import { CONFIG } from './config.js';
import { state, saveSettings, saveRecord, nav } from './store.js';
import { h, toast, openSheet, busy, openLink, banner, sleep, haptic } from './ui.js';

const MONO = 'https://api.monobank.ua';
const MAX_SPAN = 2682000 - 60; // 31 доба + 1 година (обмеження Моно), з запасом

class CorsError extends Error {}

async function direct(method, path, token, body) {
  let res;
  try {
    res = await fetch(MONO + path, {
      method,
      headers: { 'X-Token': token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', mode: 'cors',
    });
  } catch {
    throw new CorsError('Монобанк не приймає запити з Telegram напряму');
  }
  let data = null;
  try { data = await res.json(); } catch { /* порожньо */ }
  return { status: res.status, data };
}

async function proxied(method, path, token, body) {
  const r = await api.monoProxy(method, path, token, body);
  return { status: r.status, data: r.data };
}

function check({ status, data }) {
  if (status === 200) return data;
  const d = data?.errorDescription || '';
  if (status === 401 || status === 403) throw new Error('Монобанк не прийняв токен — перевір його');
  if (status === 429) throw new Error('Монобанк просить зачекати хвилину (ліміт: 1 запит на 60 с)');
  throw new Error(`Монобанк: ${d || 'помилка ' + status}`);
}

export async function monoCall(method, path, body) {
  const m = state.settings.mono;
  return check(await (m.via === 'proxy' ? proxied : direct)(method, path, m.token, body));
}

/**
 * Додає операції, яких ще немає (дедуп за ID операції Моно). Перекази між своїми картками
 * склеюються в один переказ. Повертає кількість нових записів.
 */
export async function importItems(list, opts = {}) {
  const st = state.settings;
  const known = new Set();
  for (const r of state.records) {
    if (r.ext) known.add(r.ext);
    if (r.ext2) known.add(r.ext2);
  }
  const fresh = [];
  for (const entry of list) {
    const info = st.mono?.accounts?.[entry?.account];
    const it = entry?.statementItem;
    if (!info || !it?.id || known.has(String(it.id))) continue;
    const rec = M.monoItemToRecord(it, info, st, opts);
    if (!rec) continue;
    known.add(String(it.id));
    fresh.push(rec);
  }
  if (!fresh.length) return 0;

  // перекази між своїми картками: шукаємо пари серед нових і серед уже збережених поруч у часі
  const freshSet = new Set(fresh);
  const lo = Math.min(...fresh.map((r) => r.ca)) - 300_000;
  const hi = Math.max(...fresh.map((r) => r.ca)) + 300_000;
  const nearby = state.records.filter((r) => r.src === 'mono' && r.ca >= lo && r.ca <= hi);
  const toSave = new Set(fresh);
  const updates = [];
  for (const { out, inn } of M.findOwnTransferPairs([...fresh, ...nearby])) {
    if (!freshSet.has(out) && !freshSet.has(inn)) continue; // старі записи не чіпаємо
    const merged = M.mergeOwnTransfer(out, inn);
    if (freshSet.has(out) && freshSet.has(inn)) {
      toSave.delete(out);
      toSave.delete(inn);
      toSave.add(merged);
    } else {
      const existing = freshSet.has(out) ? inn : out;
      toSave.delete(freshSet.has(out) ? out : inn);
      updates.push({ id: existing.id, rec: { ...merged, ph: existing.ph, fisc: existing.fisc } });
    }
  }
  const jobs = [...[...toSave].map((r) => () => saveRecord(r)), ...updates.map((u) => () => saveRecord(u.rec, u.id))];
  for (let i = 0; i < jobs.length; i += 5) await Promise.all(jobs.slice(i, i + 5).map((f) => f()));
  // оплата і її повернення (Oracle −1 $ / +1 $) — не рахуємо ні витратою, ні доходом
  await markReversals(new Set(fresh.map((r) => r.ext))).catch(() => {});
  return toSave.size;
}

/**
 * Позначає пари «оплата → повернення» як скасовані (rv = ID пари). onlyExt — лише пари, де є хоч одна
 * з цих операцій Моно (нові); без нього — серед усіх записів. Повертає кількість пар.
 */
export async function markReversals(onlyExt = null) {
  const pairs = M.findReversalPairs(state.records)
    .filter(({ out, inn }) => !onlyExt || onlyExt.has(out.ext) || onlyExt.has(inn.ext));
  for (const { out, inn } of pairs) {
    await saveRecord({ ...out, rv: inn.id }, out.id);
    await saveRecord({ ...inn, rv: out.id }, inn.id);
  }
  return pairs.length;
}

/** Забирає запечатані вебхуком операції і розшифровує їх на телефоні. */
export async function importInbox() {
  const m = state.settings?.mono;
  if (!m) return 0;
  const { items } = await api.monoInbox();
  if (!items.length) return 0;
  const key = await C.importInboxKey(m.priv);
  const opened = [];
  for (const it of items) {
    try { opened.push(await C.openSealed(key, m.pub, it.blob)); } catch { /* старий ключ — пропускаємо */ }
  }
  const added = await importItems(opened); // якщо впаде — не підтверджуємо, спробуємо наступного разу
  await api.monoAck(items.map((it) => it.id));
  if (added) {
    toast(`🏦 З Монобанку: +${added}`);
    nav.rerender();
  }
  return added;
}

// ---------- Обмеження Монобанку: виписка не частіше 1 разу на 60 секунд ----------

let lastStatementAt = 0;
const rateMs = () => (CONFIG.LOCAL && Number.isFinite(window.__monoRateMs) ? window.__monoRateMs : 61_000);

/** Чекає своєї черги до Монобанку, щосекунди повідомляючи, скільки лишилось. false — якщо сейф заблокували. */
async function waitTurn(onTick, keepAlive = false) {
  for (;;) {
    const left = lastStatementAt + rateMs() - Date.now();
    if (left <= 0) return !!state.dek;
    if (!state.dek) return false;
    if (keepAlive) state.lastActive = Date.now(); // імпорт історії — це активність, щоб не спрацювало автоблокування
    onTick?.(Math.ceil(left / 1000));
    await sleep(Math.min(1000, left));
  }
}

/** Виписка картки за проміжок (≤ 31 доби) з урахуванням ліміту 500 операцій за відповідь. */
async function statementWindow(acc, from, to, onTick, keepAlive) {
  const all = [];
  let end = to;
  for (let page = 0; page < 50; page++) {
    if (!(await waitTurn(onTick, keepAlive))) return null;
    lastStatementAt = Date.now();
    let items;
    try {
      items = (await monoCall('GET', `/personal/statement/${acc}/${from}/${end}`)) || [];
    } catch (e) {
      if (/зачекати/.test(e.message)) continue; // 429: ще раз після паузи
      throw e;
    }
    all.push(...items);
    if (items.length < 500) break;
    // 500 — це не все: просимо ще, зменшивши кінець до часу найстарішої операції (дублі відсіються)
    const oldest = Math.min(...items.map((it) => it.time));
    end = oldest < end ? oldest : end - 1;
    if (end <= from) break;
  }
  return all;
}

/**
 * Холд (блокування суми), який банк потім скасував, просто зникає з виписки, а вебхук уже приніс його нам.
 * Такі записи (старші за годину, у вікні виписки, але без своєї операції в ній) позначаємо скасованими.
 */
async function markCancelledHolds(acc, items, from) {
  const seen = new Set(items.map((it) => String(it.id)));
  const gone = state.records.filter((r) => r.src === 'mono' && r.hold && !r.rv && r.acc === acc
    && r.ca >= from * 1000 && r.ca < Date.now() - 3_600_000 && !seen.has(r.ext));
  for (const r of gone) await saveRecord({ ...r, rv: 'hold' }, r.id);
  return gone.length;
}

let syncing = false;

/** Ручна синхронізація: виписка за останні N днів по кожній картці (1 запит на хвилину). */
export async function syncNow({ days = 31 } = {}) {
  const m = state.settings?.mono;
  if (!m) return;
  if (syncing) { toast('Синхронізація вже йде'); return; }
  syncing = true;
  const ids = Object.keys(m.accounts);
  const bar = banner('🏦 Синхронізація з Моно…');
  let added = 0;
  let cancelled = 0;
  try {
    for (let k = 0; k < ids.length; k++) {
      const label = `🏦 Картка ${k + 1} з ${ids.length}`;
      bar.set(`${label}: завантажую…`);
      const to = Math.floor(Date.now() / 1000);
      const from = to - Math.min(days * 86400, MAX_SPAN);
      const items = await statementWindow(ids[k], from, to, (left) => bar.set(`${label}: ще ${left} с (ліміт Монобанку)`));
      if (!items) return;
      bar.set(`${label}: завантажую…`);
      added += await importItems(items.map((it) => ({ account: ids[k], statementItem: it })));
      cancelled += await markCancelledHolds(m.accounts[ids[k]].acc, items, from);
      m.accounts[ids[k]].last = to;
    }
    await saveSettings();
    const parts = [added ? `додано ${added}` : '', cancelled ? `скасованих оплат: ${cancelled}` : ''].filter(Boolean);
    toast(parts.length ? `🏦 Моно: ${parts.join(', ')}` : '🏦 Нових операцій немає');
    nav.rerender();
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    syncing = false;
    bar.remove();
  }
}

// ---------- Історія за довгий період (рік або вся) ----------
// Банк віддає виписку шматками по 31 добі і не частіше разу на хвилину, тому рік — це ~12 хвилин на картку.
// Прогрес зберігається в зашифрованих налаштуваннях: якщо перерветься, можна продовжити з того ж місця.

const MONO_START = Math.floor(Date.UTC(2017, 10, 1) / 1000); // Монобанк запустився в листопаді 2017
const EMPTY_STOP = 6; // для «уся історія»: 6 порожніх місяців поспіль — далі історії немає

export function historyJob() {
  return state.settings?.mono?.history || null;
}

/** Скільки запитів (≈ хвилин) лишилось. */
export function historyMinutesLeft(job = historyJob()) {
  if (!job) return 0;
  return job.queue.reduce((n, q) => n + Math.max(1, Math.ceil((q.to - job.from) / MAX_SPAN)), 0);
}

let historyRunning = false;
const monthLabel = (ts) => new Date(ts * 1000).toLocaleDateString('uk-UA', { month: 'long', year: 'numeric' });

export async function runHistory() {
  const m = state.settings?.mono;
  const job = m?.history;
  if (!job || historyRunning) return;
  historyRunning = true;
  const bar = banner('📥 Історія Моно: починаю…');
  let lock = null;
  try { lock = await navigator.wakeLock?.request('screen'); } catch { /* не всі телефони дозволяють */ }
  try {
    while (job.queue.length) {
      const q = job.queue[0];
      const name = M.accountName(state.settings, m.accounts[q.acc]?.acc) || 'Картка';
      const from = Math.max(job.from, q.to - MAX_SPAN);
      const head = `📥 ${name} · ${monthLabel(from)} · додано ${job.added} · лишилось ~${historyMinutesLeft(job)} хв`;
      bar.set(head);
      const items = await statementWindow(q.acc, from, q.to, (left) => bar.set(`${head} · запит через ${left} с`), true);
      if (!items) return; // сейф заблоковано — продовжимо пізніше
      job.added += await importItems(items.map((it) => ({ account: q.acc, statementItem: it })), { atmAsExpense: job.atm });
      q.empty = items.length ? 0 : (q.empty || 0) + 1;
      q.to = from;
      if (q.to <= job.from || (job.all && q.empty >= EMPTY_STOP)) job.queue.shift();
      await saveSettings(); // прогрес
      nav.rerender();
    }
    const total = job.added;
    m.history = null;
    await saveSettings();
    haptic('success');
    toast(`📥 Історію завантажено: +${total}`);
    nav.rerender();
  } catch (e) {
    toast(`Імпорт історії на паузі: ${e.message}`, 'err');
  } finally {
    historyRunning = false;
    lock?.release?.().catch(() => {});
    bar.remove();
  }
}

export function openMonoHistory() {
  const m = state.settings.mono;
  const sheet = openSheet('📥 Історія з Монобанку');
  const job = m.history;
  if (job) {
    sheet.body.append(
      h('p', {}, historyRunning ? 'Імпорт іде зараз.' : 'Імпорт історії на паузі.'),
      h('p', { class: 'hint' }, `Уже додано ${job.added}. Лишилось приблизно ${historyMinutesLeft(job)} хв (1 запит на хвилину — ліміт Монобанку).`),
      historyRunning ? null : h('button', { class: 'btn primary', onclick: () => { sheet.close(); runHistory(); } }, '▶️ Продовжити'),
      h('button', {
        class: 'btn ghost danger',
        onclick: async () => {
          m.history = null;
          await saveSettings();
          sheet.close();
          toast('Імпорт історії скасовано (уже додане лишається)');
          nav.rerender();
        },
      }, 'Скасувати імпорт'));
    return;
  }
  const now = Math.floor(Date.now() / 1000);
  const year = new Date().getFullYear();
  const presets = [
    ['year', `З 1 січня ${year}`],
    ['12m', 'За 12 місяців'],
    ['all', 'Уся історія'],
    ['date', 'Від дати…'],
  ];
  let mode = 'year';
  const date = h('input', { type: 'date', value: `${year - 1}-01-01`, max: R.today() });
  const atm = h('input', { type: 'checkbox', checked: true });
  const estimate = h('p', { class: 'hint' });
  const startTs = () => {
    if (mode === 'year') return Math.floor(new Date(year, 0, 1).getTime() / 1000);
    if (mode === '12m') return now - 365 * 86400;
    if (mode === 'all') return MONO_START;
    const t = Math.floor(new Date(`${date.value}T00:00:00`).getTime() / 1000);
    return Number.isFinite(t) ? Math.max(MONO_START, Math.min(t, now - 86400)) : now - 365 * 86400;
  };
  const cards = Object.keys(m.accounts).length;
  const refresh = () => {
    const months = Math.max(1, Math.ceil((now - startTs()) / MAX_SPAN));
    date.parentElement && (date.style.display = mode === 'date' ? '' : 'none');
    estimate.textContent = mode === 'all'
      ? `До ${months} запитів на картку (${cards} шт.), але зупиниться раніше, коли історія закінчиться. Орієнтовно до ${Math.ceil(months * cards / 60)} год.`
      : `${months} запитів на картку × ${cards} шт. ≈ ${months * cards} хв.`;
  };
  const segEl = h('div', { class: 'seg grid2' }, presets.map(([k, label]) => h('button', {
    type: 'button', class: k === mode ? 'on' : '',
    onclick: (e) => { mode = k; segEl.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.currentTarget)); refresh(); },
  }, label)));
  sheet.body.append(
    h('p', { class: 'hint' }, 'Операції з усіх підключених карток за вибраний період. Те, що вже є, не задублюється, а перекази між своїми картками стануть одним переказом.'),
    segEl, date, estimate,
    h('label', { class: 'check-row' }, atm, h('span', {}, '🏧 Зняття в банкоматі — як витрата')),
    h('p', { class: 'hint small' }, 'Для старої історії так правильніше: готівку тоді ще не обліковував, і вона не завищить залишок «Готівки».'),
    h('p', { class: 'hint small' }, '⏳ Монобанк дає 1 запит на хвилину. Тримай застосунок відкритим (екран не згасне сам, якщо телефон дозволяє). Перервалось — продовжиш з того ж місця.'),
    h('button', {
      class: 'btn primary',
      onclick: async () => {
        m.history = { from: startTs(), all: mode === 'all', atm: atm.checked, added: 0, queue: Object.keys(m.accounts).map((acc) => ({ acc, to: now, empty: 0 })) };
        await saveSettings();
        sheet.close();
        nav.rerender();
        runHistory();
      },
    }, 'Почати'));
  refresh();
}

export async function disconnectMono() {
  try { await monoCall('POST', '/personal/webhook', { webHookUrl: '' }); } catch { /* не критично */ }
  await api.monoDelete().catch(() => {});
  state.settings.mono = null;
  await saveSettings();
}

/** Змінити, які картки Моно підключені (напр. додати доларову, щоб перекази ₴ → $ склеювались). */
export async function openMonoCards() {
  const st = state.settings;
  const m = st.mono;
  if (!m) return;
  const sheet = openSheet('Картки Моно');
  sheet.body.append(h('p', { class: 'hint' }, 'Завантажую картки з Монобанку…'));
  let info;
  try {
    info = await monoCall('GET', '/personal/client-info');
  } catch (e) {
    sheet.body.replaceChildren(h('p', {}, e.message), h('button', { class: 'btn ghost', onclick: () => sheet.close() }, 'Закрити'));
    return;
  }
  if (sheet.closed) return;
  const accounts = (info.accounts || []).filter((a) => M.CUR_BY_NUM[a.currencyCode]);
  const checks = accounts.map((a) => ({ a, el: h('input', { type: 'checkbox', checked: !!m.accounts[a.id] }) }));
  const btn = h('button', { class: 'btn primary' }, 'Зберегти');
  btn.addEventListener('click', () => busy(btn, 'Зберігаю…', async () => {
    const chosen = checks.filter((c) => c.el.checked).map((c) => c.a);
    if (!chosen.length) { toast('Обери хоча б одну картку', 'err'); return; }
    const added = [];
    const next = {};
    for (const a of chosen) {
      if (m.accounts[a.id]) { next[a.id] = m.accounts[a.id]; continue; }
      const currency = M.CUR_BY_NUM[a.currencyCode];
      let local = st.accounts.find((x) => x.mono === a.id);
      if (!local) {
        local = { id: 'm_' + C.newId().slice(0, 10), name: M.monoAccountName(a), currency, start: 0, mono: a.id };
        st.accounts.push(local);
      }
      local.archived = false;
      next[a.id] = { acc: local.id, currency, last: Math.floor(Date.now() / 1000) };
      added.push(a);
    }
    m.accounts = next;
    await saveSettings();
    sheet.close();
    nav.rerender();
    // нові картки: підтягуємо останній місяць — перекази між картками склеяться з уже наявними операціями
    if (added.length) syncNow({ days: 31 });
    else toast('Збережено');
  }));
  sheet.body.replaceChildren(
    h('p', {}, 'Які картки враховувати:'),
    h('div', { class: 'card' }, checks.map(({ a, el }) => h('label', { class: 'check-row' }, el,
      h('span', { class: 'grow' }, M.monoAccountName(a)),
      h('b', {}, R.fmtMoney(a.balance, M.CUR_BY_NUM[a.currencyCode]))))),
    h('p', { class: 'hint small' }, 'Перекази між підключеними картками (зокрема ₴ → $) — це не витрата і не дохід: вони склеюються в один переказ. Нові картки одразу підтягнуть останні 31 день.'),
    btn);
}

export function openMonoConnect() {
  const sheet = openSheet('Підключити Монобанк');
  let token = '';
  let via = 'direct';
  let info = null;
  step1();

  function step1() {
    const input = h('input', { type: 'text', placeholder: 'Токен з api.monobank.ua', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' });
    const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Далі');
    sheet.body.replaceChildren(
      h('p', { class: 'hint' }, 'Операції з карток Моно з’являтимуться тут самі, з позначкою 🏦.'),
      h('ol', { class: 'steps' },
        h('li', {}, 'Відкрий api.monobank.ua і увійди, відсканувавши QR-код у застосунку Моно.'),
        h('li', {}, 'Скопіюй особистий токен і встав його нижче.')),
      h('button', { class: 'btn ghost', type: 'button', onclick: () => openLink('https://api.monobank.ua/') }, 'Відкрити api.monobank.ua'),
      h('form', {
        onsubmit: (e) => {
          e.preventDefault();
          token = input.value.trim();
          if (!/^[A-Za-z0-9_-]{20,128}$/.test(token)) { toast('Схоже, це не токен Монобанку', 'err'); return; }
          busy(btn, 'Перевіряю…', tryDirect);
        },
      }, input, btn),
      h('p', { class: 'hint small' },
        'Токен дає тільки перегляд виписки — переказати ним гроші не можна. Він зберігається лише всередині твого зашифрованого сейфу.'));
    input.focus();
  }

  async function tryDirect() {
    try {
      info = check(await direct('GET', '/personal/client-info', token));
      via = 'direct';
      step3();
    } catch (e) {
      if (e instanceof CorsError) step2(); else throw e;
    }
  }

  function step2() {
    const btn = h('button', { class: 'btn primary' }, 'Підключити через сервер');
    btn.addEventListener('click', () => busy(btn, 'Перевіряю…', async () => {
      info = check(await proxied('GET', '/personal/client-info', token));
      via = 'proxy';
      step3();
    }));
    sheet.body.replaceChildren(
      h('p', {}, 'Монобанк не дозволяє звертатися до нього напряму з Telegram.'),
      h('p', { class: 'hint' },
        'Налаштування, підтягування історії і ручна синхронізація підуть через твій сервер у Cloudflare: токен проходить крізь нього лише в пам’яті й ніде не записується. '
        + 'Нові операції однаково приходять вебхуком і одразу запечатуються ключем, який є тільки в сейфі на телефоні.'),
      h('p', { class: 'hint small' }, '⚠️ Сервер бачить токен лише в момент запиту. Доступ до нього маєш тільки ти (твій акаунт Cloudflare).'),
      btn,
      h('button', { class: 'btn ghost', onclick: () => sheet.close() }, 'Скасувати'));
  }

  function step3() {
    const accounts = (info.accounts || []).filter((a) => M.CUR_BY_NUM[a.currencyCode]);
    if (!accounts.length) { sheet.body.replaceChildren(h('p', {}, 'Монобанк не повернув жодної картки.')); return; }
    const checks = accounts.map((a) => ({ a, el: h('input', { type: 'checkbox', checked: a.currencyCode === 980 || a.balance !== 0 }) }));
    const btn = h('button', { class: 'btn primary' }, 'Підключити');
    btn.addEventListener('click', () => {
      const chosen = checks.filter((c) => c.el.checked).map((c) => c.a);
      if (!chosen.length) { toast('Обери хоча б одну картку', 'err'); return; }
      busy(btn, 'Підключаю…', () => connect(chosen));
    });
    sheet.body.replaceChildren(
      h('p', {}, `${info.name ? info.name + ', о' : 'О'}бери картки для обліку:`),
      h('div', { class: 'card' }, checks.map(({ a, el }) => h('label', { class: 'check-row' }, el,
        h('span', { class: 'grow' }, M.monoAccountName(a)),
        h('b', {}, R.fmtMoney(a.balance, M.CUR_BY_NUM[a.currencyCode]))))),
      btn);
  }

  async function connect(chosen) {
    const st = state.settings;
    const secret = C.b64url(C.randomBytes(32));
    const keys = await C.newInboxKeys();
    const accounts = {};
    for (const a of chosen) {
      const currency = M.CUR_BY_NUM[a.currencyCode];
      let local = st.accounts.find((x) => x.mono === a.id);
      if (!local) {
        local = { id: 'm_' + C.newId().slice(0, 10), name: M.monoAccountName(a), currency, start: 0, mono: a.id };
        st.accounts.push(local);
      }
      local.archived = false;
      accounts[a.id] = { acc: local.id, currency, last: Math.floor(Date.now() / 1000) };
    }
    st.mono = { token, via, secret, pub: keys.pub, priv: keys.priv, accounts, connectedAt: Date.now() };
    await saveSettings();
    await api.monoSetup(await C.sha256hex(secret), keys.pub);
    let hookOk = true;
    try {
      await monoCall('POST', '/personal/webhook', { webHookUrl: `${CONFIG.API_URL}/api/mono/hook/${secret}` });
    } catch (e) {
      hookOk = false;
      toast(`Вебхук не встановлено: ${e.message}`, 'err');
    }
    haptic('success');
    step4(hookOk, chosen.length);
  }

  function step4(hookOk, n) {
    const btn = h('button', { class: 'btn primary' }, 'Підтягнути останні 31 день');
    btn.addEventListener('click', () => { sheet.close(); nav.rerender(); syncNow({ days: 31 }); });
    sheet.body.replaceChildren(
      h('div', { class: 'logo center' }, '✅'),
      h('p', { class: 'center' }, hookOk
        ? 'Готово! Нові операції з’являтимуться автоматично.'
        : 'Картки підключено, але вебхук не встановився. Синхронізувати можна вручну в налаштуваннях.'),
      h('p', { class: 'hint center' }, `Підтягнути історію? Монобанк дає 1 запит на хвилину, тож це займе приблизно ${n} хв.`),
      h('p', { class: 'hint small center' }, 'Старішу історію (рік або всю) — потім у Налаштуваннях → Монобанк → «Підтягнути історію».'),
      btn,
      h('button', { class: 'btn ghost', onclick: () => { sheet.close(); nav.rerender(); } }, 'Не треба'));
  }
}
