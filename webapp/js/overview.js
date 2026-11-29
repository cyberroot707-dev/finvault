// Головний екран «Огляд»: швидкі кнопки, рахунки, звіти, борги, компенсації, бюджети, тренд.
import * as M from './model.js';
import * as R from './reports.js';
import { state, nav, money, compact } from './store.js';
import { h, s, seg, openSheet } from './ui.js';
import { openEditor, quickAdd, openTemplateEditor, addDueTemplate, skipDueTemplate, openWorkSheet } from './editor.js';
import { openAccountView } from './account.js';

const KINDS = [['week', 'Тиждень'], ['month', 'Місяць'], ['quarter', 'Квартал'], ['year', 'Рік'], ['custom', 'Період']];
export const COLORS = ['#4f7cff', '#ff8a3d', '#22b07d', '#e8505b', '#a26bfa', '#f2b705', '#2bb3c0',
  '#ff6fb1', '#8d9db6', '#7a9a3b', '#c0763e', '#5b6bd6'];
// Element.append(null) вставляє текст «null» — тому відсутні картки відфільтровуємо
const add = (root, ...nodes) => root.append(...nodes.filter(Boolean));
const fmtPct = (p) => (p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`);

function goHistory(filter) {
  state.history = { q: '', src: 'all', limit: 150, filter };
  state.tab = 'history';
  nav.renderMain();
  window.scrollTo(0, 0);
}

function longPress(el, onLong) {
  let timer = null;
  let fired = false;
  el.addEventListener('pointerdown', () => { fired = false; timer = setTimeout(() => { fired = true; onLong(); }, 550); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) el.addEventListener(ev, () => clearTimeout(timer));
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); clearTimeout(timer); if (!fired) { fired = true; onLong(); } });
  return () => fired;
}

function quickRow() {
  const tpls = state.settings.templates.filter((t) => t.quick);
  const items = tpls.map((t) => {
    const btn = h('button', { class: 'quick' },
      h('span', { class: 'quick-title' }, t.title),
      t.a ? h('span', { class: 'quick-sum' }, money(t.a, t.c)) : null);
    const wasLong = longPress(btn, () => openTemplateEditor(t));
    btn.addEventListener('click', () => { if (!wasLong()) quickAdd(t); });
    return btn;
  });
  items.push(h('button', { class: 'quick add', 'aria-label': 'Нова швидка кнопка', onclick: () => openTemplateEditor(null) }, '＋'));
  return h('div', { class: 'quick-row' }, items);
}

function remindersCard() {
  const due = M.dueTemplates(state.settings);
  if (!due.length) return null;
  return h('div', { class: 'card reminders' },
    h('div', { class: 'card-title' }, '📅 Регулярні платежі'),
    due.map((t) => h('div', { class: 'row' },
      h('span', { class: 'grow' }, h('span', { class: 'reminder-title' }, `${t.title} · ${money(t.a, t.c)}`),
        h('span', { class: 'hint small' }, `щомісяця з ${t.day}-го`)),
      h('button', { class: 'btn small', onclick: () => addDueTemplate(t) }, 'Внести'),
      h('button', { class: 'link small', onclick: () => skipDueTemplate(t) }, 'Пропустити'))));
}

/** 👁 — закрити / показати всі суми (до наступного входу). */
function eyeButton() {
  return h('button', {
    class: `acc-chip eye${state.mask ? ' on' : ''}`,
    'aria-label': state.mask ? 'Показати суми' : 'Сховати суми',
    title: state.mask ? 'Показати суми' : 'Сховати суми',
    onclick: () => { state.mask = !state.mask; nav.rerender(); },
  }, state.mask ? '🙈' : '👁');
}

function accountsRow(rs) {
  // сейф і рахунки з «ховати залишок» на головному не показуються і не входять у загальну суму
  const balances = M.accountBalances(state.records, state.settings).filter(M.onMain);
  const base = state.settings.currency;
  const total = balances.filter((a) => a.currency === base).reduce((x, a) => x + (a.bank ?? a.balance), 0);
  const chip = (id, name, value, cur, bankMark) => h('button', {
    class: `acc-chip${rs.acc === id ? ' on' : ''}`,
    onclick: () => { rs.acc = rs.acc === id ? null : id; rs.sel = null; nav.rerender(); },
  }, h('span', { class: 'acc-name' }, name), h('span', { class: `acc-bal${value < 0 ? ' expense' : ''}` }, (bankMark ? '🏦 ' : '') + money(value, cur)));
  return h('div', { class: 'acc-row' },
    eyeButton(),
    chip(null, 'Усі рахунки', total, base),
    balances.map((a) => chip(a.id, a.name, a.bank ?? a.balance, a.currency, a.bank != null)));
}

function debtsCard() {
  const debts = M.debtsByPerson(state.records);
  if (!debts.length) return null;
  return h('div', { class: 'card' },
    h('div', { class: 'card-title' }, '🤝 Борги'),
    debts.map((d) => h('button', {
      class: 'list-row', onclick: () => goHistory({ label: `🤝 ${d.person}`, fn: (r) => r.p === d.person }),
    },
    h('span', { class: 'grow' }, d.person,
      d.due ? h('span', { class: `hint small${d.overdue ? ' expense' : ''}` }, ` · ${d.overdue ? '⏰ ' : ''}до ${R.fmtDate(d.due).slice(0, 5)}`) : null),
    h('span', { class: 'debt-sums' }, d.open.map(([c, v]) => h('span', { class: v > 0 ? 'income' : 'expense' },
      v > 0 ? `винен тобі ${money(v, c)}` : `ти винен ${money(-v, c)}`))))),
    h('button', { class: 'link small', onclick: () => openEditor(null, { t: 'd' }) }, '＋ Записати борг'));
}

function workCard() {
  const w = M.workSummary(state.records);
  if (!w.pending.length) return null;
  return h('button', { class: 'card work-card', onclick: openWorkSheet },
    h('span', { class: 'grow' }, '💼 Робота винна', h('span', { class: 'hint small' }, ` · ${w.pending.length} витрат(и)`)),
    h('b', {}, w.sums.map(([c, v]) => money(v, c)).join(' + ')),
    h('span', { class: 'chev' }, '›'));
}

function chartCard(range, cur, filter) {
  const rs = state.report;
  const { buckets } = R.makeBuckets(rs.kind, range);
  const sums = R.bucketSums(state.records, buckets, rs.type, cur, filter);
  const max = Math.max(0, ...sums);
  const W = 320;
  const H = 150;
  const top = 16;
  const ch = H - top - 18;
  const slot = W / buckets.length;
  const bw = Math.min(slot * 0.72, 26);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: `chart ${rs.type}`, role: 'img', 'aria-label': 'Графік' });
  svg.append(s('line', { x1: 0, x2: W, y1: top + ch + 0.5, y2: top + ch + 0.5, class: 'axis' }));
  if (max) {
    svg.append(s('line', { x1: 0, x2: W, y1: top + 0.5, y2: top + 0.5, class: 'grid' }));
    svg.append(s('text', { x: 0, y: 11, class: 'yl' }, compact(max)));
  }
  const step = Math.ceil(buckets.length / 8);
  sums.forEach((v, i) => {
    const bh = max ? Math.max(v ? 2 : 0, (v / max) * ch) : 0;
    const g = s('g', { class: `bar${rs.sel != null && rs.sel !== i ? ' dim' : ''}` });
    g.append(s('rect', { x: i * slot, y: 0, width: slot, height: H, class: 'hit' }));
    if (bh) g.append(s('rect', { x: i * slot + (slot - bw) / 2, y: top + ch - bh, width: bw, height: bh, rx: Math.min(3, bw / 2), class: 'v' }));
    g.addEventListener('click', () => { rs.sel = rs.sel === i ? null : i; wrap.replaceWith(chartCard(range, cur, filter)); });
    svg.append(g);
    if (i % step === 0) svg.append(s('text', { x: i * slot + slot / 2, y: H - 4, 'text-anchor': 'middle', class: 'xl' }, buckets[i].label));
  });
  const caption = rs.sel != null && buckets[rs.sel]
    ? h('div', { class: 'chart-caption' }, h('span', {}, buckets[rs.sel].full), h('b', {}, money(sums[rs.sel], cur)))
    : h('div', { class: 'chart-caption hint' }, 'Натисни на стовпчик, щоб побачити суму');
  const wrap = h('div', { class: 'card' }, svg, caption);
  return wrap;
}

function donut(list, total, cur) {
  const r = 46;
  const C = 2 * Math.PI * r;
  const svg = s('svg', { viewBox: '0 0 120 120', class: 'donut', role: 'img', 'aria-label': 'Частки категорій' });
  svg.append(s('circle', { cx: 60, cy: 60, r, class: 'donut-bg' }));
  let offset = 0;
  list.forEach((c, i) => {
    const len = (c.sum / total) * C;
    const seg2 = s('circle', {
      cx: 60, cy: 60, r, class: 'donut-seg', transform: 'rotate(-90 60 60)',
      'stroke-dasharray': `${Math.max(len - (list.length > 1 ? 1.5 : 0), 0.6)} ${C}`, 'stroke-dashoffset': -offset,
    });
    seg2.style.stroke = COLORS[i % COLORS.length];
    svg.append(seg2);
    offset += len;
  });
  svg.append(s('text', { x: 60, y: 58, 'text-anchor': 'middle', class: 'donut-total' }, compact(total)));
  svg.append(s('text', { x: 60, y: 74, 'text-anchor': 'middle', class: 'donut-cur' }, cur));
  return svg;
}

function categoriesCard(list, range, cur) {
  const rs = state.report;
  const total = list.reduce((x, c) => x + c.sum, 0);
  const top = list[0]?.sum || 1;
  return h('div', { class: 'card' },
    h('div', { class: 'card-title' }, rs.type === 'i' ? 'Доходи за категоріями' : 'Витрати за категоріями'),
    list.length > 1 ? donut(list, total, cur) : null,
    list.map((c, idx) => {
      const fill = h('div', { class: 'bar-fill' });
      fill.style.width = `${Math.max(2, (c.sum / top) * 100)}%`;
      fill.style.background = COLORS[idx % COLORS.length];
      return h('button', {
        class: 'cat-row',
        onclick: () => goHistory({
          label: `${c.cat} · ${R.periodLabel(rs.kind, range)}`,
          fn: (r) => r.cat === c.cat && r.t === rs.type && r.c === cur && R.inRange(r, range) && (!rs.acc || r.acc === rs.acc),
        }),
      },
      h('div', { class: 'cat-top' },
        h('span', { class: 'cat-name' }, c.cat, h('span', { class: 'cat-count' }, ` ×${c.n}`)),
        h('span', { class: 'cat-sum' }, money(c.sum, cur)),
        h('span', { class: 'cat-pct' }, fmtPct(c.pct))),
      h('div', { class: 'bar-track' }, fill));
    }));
}

function budgetsCard(sum, cur) {
  const st = state.settings;
  if (cur !== st.currency || !Object.keys(st.budgets).length) return null;
  const rows = R.budgetsProgress(sum, st.budgets);
  return h('div', { class: 'card' },
    h('div', { class: 'card-title' }, '🎯 Бюджети на місяць'),
    rows.map((b) => {
      const fill = h('div', { class: `bar-fill ${b.pct >= 100 ? 'over' : b.pct >= 80 ? 'warn' : 'okay'}` });
      fill.style.width = `${Math.min(100, Math.max(2, b.pct))}%`;
      return h('div', { class: 'budget-row' },
        h('div', { class: 'cat-top' }, h('span', { class: 'cat-name' }, b.cat),
          h('span', { class: `cat-sum ${b.pct >= 100 ? 'expense' : ''}` }, `${money(b.spent, cur)} / ${money(b.limit, cur)}`)),
        h('div', { class: 'bar-track' }, fill),
        b.pct >= 100 ? h('div', { class: 'hint small expense' }, `Перевищено на ${money(b.spent - b.limit, cur)}`)
          : h('div', { class: 'hint small' }, `Залишилось ${money(b.limit - b.spent, cur)}`));
    }));
}

function trendCard(cur, filter) {
  const rs = state.report;
  const data = R.monthTrend(state.records, rs.anchor, cur, 6, filter);
  const max = Math.max(1, ...data.flatMap((d) => [d.income, d.expense]));
  const W = 320;
  const H = 140;
  const top = 10;
  const ch = H - top - 18;
  const slot = W / data.length;
  const bw = Math.min(slot * 0.3, 18);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart trend', role: 'img', 'aria-label': 'Динаміка за 6 місяців' });
  svg.append(s('line', { x1: 0, x2: W, y1: top + ch + 0.5, y2: top + ch + 0.5, class: 'axis' }));
  data.forEach((d, i) => {
    const x = i * slot + slot / 2;
    const hi = (d.income / max) * ch;
    const he = (d.expense / max) * ch;
    if (hi) svg.append(s('rect', { x: x - bw - 1, y: top + ch - hi, width: bw, height: hi, rx: 3, class: 'vi' }));
    if (he) svg.append(s('rect', { x: x + 1, y: top + ch - he, width: bw, height: he, rx: 3, class: 've' }));
    svg.append(s('text', { x, y: H - 4, 'text-anchor': 'middle', class: 'xl' }, d.label));
  });
  return h('div', { class: 'card' },
    h('div', { class: 'card-title' }, 'Динаміка за 6 місяців'),
    svg,
    h('div', { class: 'legend' },
      h('span', { class: 'lg income' }, '● доходи'), h('span', { class: 'lg expense' }, '● витрати'),
      h('span', { class: 'hint small' }, `в середньому витрати: ${money(Math.round(data.reduce((x, d) => x + d.expense, 0) / data.length), cur)}/міс`)));
}

function tagsCard(range, cur, filter) {
  const tags = R.tagsSummary(state.records, range, cur, filter);
  if (!tags.length) return null;
  return h('div', { class: 'card' },
    h('div', { class: 'card-title' }, '🏷 Теги'),
    h('div', { class: 'chips' }, tags.map((t) => h('button', {
      class: 'chip', onclick: () => goHistory({ label: `#${t.tag}`, fn: (r) => (r.tg || []).includes(t.tag) }),
    }, `#${t.tag} · ${money(t.e || t.i, cur)}`))));
}

const BACKUP_STALE_DAYS = 3;

/** Автоматичний бекап колись працював, а тепер мовчить — показуємо, поки не відновиться. */
function backupCard() {
  if (!state.backupAt) return null;
  const days = Math.floor((Date.now() / 1000 - state.backupAt) / 86400);
  if (days < BACKUP_STALE_DAYS) return null;
  return h('button', { class: 'card warn-card', onclick: openBackupHelp },
    h('b', {}, `⚠️ Бекап не робився ${days} дн.`),
    h('span', { class: 'hint small' }, 'Дані на місці, але свіжої копії немає. Дотик — що перевірити'));
}

export function openBackupHelp() {
  const sheet = openSheet('Автоматичний бекап');
  sheet.body.append(
    h('p', {}, 'Бекап щоночі робить твій приватний репозиторій на GitHub (Actions). Якщо він замовк:'),
    h('ol', { class: 'steps' },
      h('li', {}, 'Відкрий репозиторій бекапу → вкладка Actions.'),
      h('li', {}, 'Якщо запуск червоний — відкрий його: там написано, що не так (часто — змінився токен).'),
      h('li', {}, 'Якщо workflow вимкнений — натисни «Enable workflow».'),
      h('li', {}, 'Натисни «Run workflow», щоб зробити бекап зараз.')),
    h('p', { class: 'hint small' }, 'Покроково — у README, розділ «Бекап».'));
}

export function renderReport(root) {
  const st = state.settings;
  const rs = state.report;
  if (rs.acc && (!M.accountById(st, rs.acc) || !M.onMain(M.accountById(st, rs.acc)) || !M.shown(st, 'accounts'))) rs.acc = null;
  const filter = rs.acc ? (r) => r.acc === rs.acc : null;
  const range = R.periodRange(rs.kind, rs.anchor, rs.custom);
  const prev = R.prevRange(rs.kind, rs.anchor, rs.custom);
  const base = st.currency;
  const accCur = rs.acc ? M.accountById(st, rs.acc)?.currency : null;
  const currencies = [...new Set([accCur || base, ...R.currenciesIn(state.records.filter((r) => !filter || filter(r)), range)])];
  const cur = currencies.includes(rs.currency) ? rs.currency : (accCur || base);
  const sum = R.summarize(state.records, range, cur, R.today(), filter);
  const ps = R.summarize(state.records, prev, cur, R.today(), filter);

  add(root, backupCard(), M.shown(st, 'quick') ? quickRow() : null, remindersCard(),
    M.shown(st, 'accounts') ? accountsRow(rs) : h('div', { class: 'acc-row' }, eyeButton()));

  add(root, seg(KINDS, rs.kind, (k) => {
    if (k === 'custom' && !rs.custom) rs.custom = { ...range };
    rs.kind = k;
    rs.sel = null;
    nav.rerender();
  }, 'kinds'));

  if (rs.kind === 'custom') {
    const onDate = () => { rs.custom = { from: from.value, to: to.value }; rs.sel = null; nav.rerender(); };
    const from = h('input', { type: 'date', value: range.from, onchange: onDate });
    const to = h('input', { type: 'date', value: range.to, onchange: onDate });
    add(root, h('div', { class: 'custom-range' }, from, h('span', {}, '—'), to));
  } else {
    const go = (dir) => { rs.anchor = R.shiftAnchor(rs.kind, rs.anchor, dir); rs.sel = null; nav.rerender(); };
    add(root, h('div', { class: 'period-nav' },
      h('button', { class: 'icon-btn', 'aria-label': 'Попередній', onclick: () => go(-1) }, '‹'),
      h('button', { class: 'period-label', title: 'До поточного періоду', onclick: () => { rs.anchor = R.today(); rs.sel = null; nav.rerender(); } },
        R.periodLabel(rs.kind, range)),
      h('button', { class: 'icon-btn', 'aria-label': 'Наступний', onclick: () => go(1) }, '›')));
  }

  if (currencies.length > 1) {
    add(root, h('div', { class: 'chips center' }, currencies.map((c) => h('button', {
      class: `chip${c === cur ? ' on' : ''}`, onclick: () => { rs.currency = c; rs.sel = null; nav.rerender(); },
    }, c))));
  }

  const card = (label, value, prevValue, t) => {
    const d = R.deltaPct(value, prevValue);
    const good = t === 'i' ? d > 0 : d < 0;
    return h('div', { class: 'card stat' },
      h('div', { class: 'stat-label' }, label),
      h('div', { class: `stat-value ${t === 'i' ? 'income' : 'expense'}` }, money(value, cur)),
      h('div', { class: `delta ${d == null || Math.round(d) === 0 ? '' : good ? 'good' : 'bad'}` },
        d == null ? '—' : `${d >= 0 ? '▲' : '▼'} ${Math.abs(Math.round(d))}%`));
  };
  add(root, h('div', { class: 'cards' },
    card('Доходи', sum.income, ps.income, 'i'),
    card('Витрати', sum.expense, ps.expense, 'e'),
    h('div', { class: 'card stat wide' },
      h('div', { class: 'stat-label' }, rs.acc ? `Баланс · ${M.accountName(st, rs.acc)}` : 'Баланс'),
      h('div', { class: `stat-value ${sum.balance >= 0 ? 'income' : 'expense'}` }, money(sum.balance, cur, true)),
      h('div', { class: 'delta' }, `▲▼ — до попереднього періоду (${R.periodLabel(rs.kind, prev)})`))));

  // вибрана картка → її операції по днях: дата, час, де, сума і залишок на кінець дня
  if (rs.acc) add(root, h('button', { class: 'btn ghost', onclick: () => openAccountView(rs.acc) }, `📋 ${M.accountName(st, rs.acc)}: операції по днях і де витрачено`));
  add(root, M.shown(st, 'work') ? workCard() : null, M.shown(st, 'debts') ? debtsCard() : null);

  if (!sum.count) {
    add(root, h('div', { class: 'card empty' },
      h('div', { class: 'empty-icon' }, '🗒️'),
      h('div', {}, 'За цей період витрат і доходів немає'),
      h('button', { class: 'btn primary', onclick: () => openEditor(null, { t: rs.type }) }, 'Додати запис')));
    if (rs.kind === 'month' && M.shown(st, 'trend')) add(root, trendCard(cur, filter));
    return;
  }

  add(root, seg([['e', 'Витрати'], ['i', 'Доходи']], rs.type, (t) => { rs.type = t; rs.sel = null; nav.rerender(); }, 'type'));
  add(root, chartCard(range, cur, filter));
  if (sum.cats[rs.type].length) add(root, categoriesCard(sum.cats[rs.type], range, cur));
  if (rs.kind === 'month' && rs.type === 'e' && M.shown(st, 'budgets')) add(root, budgetsCard(sum, cur));
  if (rs.kind === 'month' && M.shown(st, 'trend')) add(root, trendCard(cur, filter));
  if (M.shown(st, 'tags')) add(root, tagsCard(range, cur, filter));

  const t = rs.type;
  const total = t === 'i' ? sum.income : sum.expense;
  const max = sum.max[t];
  add(root, h('div', { class: 'card' },
    h('div', { class: 'row' }, h('span', {}, t === 'i' ? 'Середній дохід на день' : 'Середньо на день'),
      h('b', {}, sum.days ? money(Math.round(total / sum.days), cur) : '—')),
    max ? h('div', { class: 'row' }, h('span', {}, t === 'i' ? 'Найбільший дохід' : 'Найбільша витрата'),
      h('b', {}, `${money(max.a, cur)} · ${max.cat}, ${R.fmtDate(max.d).slice(0, 5)}`)) : null,
    h('div', { class: 'row' }, h('span', {}, 'Операцій за період'), h('b', {}, String(sum.count)))));
}
