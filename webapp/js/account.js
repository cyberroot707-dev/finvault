// Екран картки (рахунку): скільки зараз, на що і де витрачено, і кожна операція по днях
// із залишком на кінець дня — щоб не згадувати навмання, яка була сума і якого числа.
import * as M from './model.js';
import * as R from './reports.js';
import { state, nav, money } from './store.js';
import { h, openSheet, seg } from './ui.js';
import { openEditor } from './editor.js';

const ALL = { from: '0000-01-01', to: '9999-12-31' };
const COLORS = ['#5b8def', '#f2a33a', '#3fbf7f', '#e2556b', '#a275e8', '#36b9c9', '#e8c547', '#8a9bb0'];

const timeOf = (r) => (r.src === 'mono' && r.ca ? new Date(r.ca).toTimeString().slice(0, 5) : '');

export function openAccountView(accId) {
  const st = state.settings;
  const acc = M.accountById(st, accId);
  if (!acc) return;
  const cur = acc.currency;
  const v = { kind: 'month', anchor: R.today(), cat: null, place: null, limit: 40 };
  // після редагування операції (вікно поверх цього) — перемальовуємо й цей екран
  const origRerender = nav.rerender;
  const sheet = openSheet(acc.name, { onClose: () => { nav.rerender = origRerender; } });
  nav.rerender = () => { origRerender(); if (!sheet.closed) draw(); };
  draw();

  function draw() {
    const range = v.kind === 'all' ? ALL : R.periodRange(v.kind, v.anchor);
    const inAcc = (r) => r.acc === accId;
    const sum = R.summarize(state.records, range, cur, R.today(), inAcc);
    const now = M.accountBalances(state.records, st).find((a) => a.id === accId);
    const days = M.accountDays(state.records, st, accId, range);
    const places = M.placesSummary(state.records.filter((r) => R.inRange(r, range) && r.c === cur), inAcc);
    let xin = 0;
    let xout = 0;
    for (const day of days) {
      for (const r of day.rows) {
        if (r.t !== 'x') continue;
        const e = M.accountEffect(r, accId, cur);
        if (e > 0) xin += e; else xout -= e;
      }
    }

    const head = h('div', { class: 'card stat wide' },
      h('div', { class: 'stat-label' }, now.bank != null ? 'Зараз на картці (за даними банку)' : 'Зараз на рахунку'),
      h('div', { class: `stat-value ${(now.bank ?? now.balance) < 0 ? 'expense' : ''}` }, (now.bank != null ? '🏦 ' : '') + money(now.bank ?? now.balance, cur)));

    const periodNav = v.kind === 'all' ? null : h('div', { class: 'period' },
      h('button', { class: 'icon-btn', 'aria-label': 'Попередній', onclick: () => { v.anchor = R.shiftAnchor(v.kind, v.anchor, -1); v.limit = 40; draw(); } }, '‹'),
      h('button', { class: 'period-label', onclick: () => { v.anchor = R.today(); draw(); } }, R.periodLabel(v.kind, range)),
      h('button', { class: 'icon-btn', 'aria-label': 'Наступний', onclick: () => { v.anchor = R.shiftAnchor(v.kind, v.anchor, 1); v.limit = 40; draw(); } }, '›'));

    const totals = h('div', { class: 'cards' },
      h('div', { class: 'card stat' }, h('div', { class: 'stat-label' }, 'Витрати'), h('div', { class: 'stat-value expense' }, money(sum.expense, cur))),
      h('div', { class: 'card stat' }, h('div', { class: 'stat-label' }, 'Доходи'), h('div', { class: 'stat-value income' }, money(sum.income, cur))),
      xin || xout ? h('div', { class: 'card stat wide' }, h('div', { class: 'stat-label' }, 'Перекази між своїми рахунками'),
        h('div', { class: 'hint' }, `сюди +${money(xin, cur)} · звідси −${money(xout, cur)}`)) : null);

    const barList = (title, items, nameOf, isOn, onPick) => {
      if (!items.length) return null;
      const top = items[0].sum || 1;
      return h('div', { class: 'card' }, h('div', { class: 'card-title' }, title),
        items.map((it, idx) => {
          const fill = h('div', { class: 'bar-fill' });
          fill.style.width = `${Math.max(2, (it.sum / top) * 100)}%`;
          fill.style.background = COLORS[idx % COLORS.length];
          return h('button', { class: `cat-row${isOn(it) ? ' on' : ''}`, onclick: () => onPick(it) },
            h('div', { class: 'cat-top' },
              h('span', { class: 'cat-name' }, nameOf(it), h('span', { class: 'cat-count' }, ` ×${it.n}`)),
              h('span', { class: 'cat-sum' }, money(it.sum, cur)),
              it.pct != null ? h('span', { class: 'cat-pct' }, `${Math.round(it.pct)}%`) : null),
            h('div', { class: 'bar-track' }, fill));
        }));
    };
    const cats = barList('На що витрачено', sum.cats.e, (c) => c.cat, (c) => v.cat === c.cat,
      (c) => { v.cat = v.cat === c.cat ? null : c.cat; v.place = null; v.limit = 40; draw(); });
    const where = barList('Де витрачено', places.slice(0, 10), (p) => p.place, (p) => v.place === p.key,
      (p) => { v.place = v.place === p.key ? null : p.key; v.cat = null; v.limit = 40; draw(); });

    // по днях: операції з часом, місцем і сумою; у заголовку дня — витрачено і залишок на кінець дня
    const match = (r) => (!v.cat || (r.t === 'e' && r.cat === v.cat)) && (!v.place || (r.t === 'e' && M.placeOf(r).toLowerCase() === v.place));
    const filtered = days.map((d) => ({ ...d, rows: d.rows.filter(match) })).filter((d) => d.rows.length);
    const filterChip = v.cat || v.place ? h('div', { class: 'filter-chip' },
      h('span', {}, v.cat || places.find((p) => p.key === v.place)?.place || v.place),
      h('button', { 'aria-label': 'Скинути фільтр', onclick: () => { v.cat = null; v.place = null; draw(); } }, '✕')) : null;
    const list = h('div', {});
    let shown = 0;
    for (const day of filtered) {
      if (shown >= v.limit) break;
      shown++;
      const right = [day.spent ? `−${money(day.spent, cur)}` : '', `залишок ${money(day.end, cur)}`].filter(Boolean).join(' · ');
      list.append(h('div', { class: 'day' },
        h('div', { class: 'day-head' }, h('span', {}, R.fmtDayTitle(day.d)), h('span', {}, right)),
        day.rows.map(row)));
    }
    const more = filtered.length > v.limit
      ? h('button', { class: 'btn ghost', onclick: () => { v.limit += 40; draw(); } }, `Показати ще (${filtered.length - v.limit} дн.)`) : null;

    sheet.body.replaceChildren(
      head,
      seg([['week', 'Тиждень'], ['month', 'Місяць'], ['year', 'Рік'], ['all', 'Весь час']], v.kind,
        (k) => { v.kind = k; v.anchor = R.today(); v.limit = 40; draw(); }, 'small'),
      periodNav, totals, cats, where,
      h('div', { class: 'section-title' }, 'Операції по днях'),
      filterChip,
      filtered.length ? list : h('div', { class: 'card empty' }, 'За цей період операцій немає'),
      more);
  }

  function row(r) {
    const eff = M.accountEffect(r, accId, cur);
    const title = r.t === 'x'
      ? (r.acc === accId ? `↔ → ${M.accountName(st, r.to)}` : `↔ ← ${M.accountName(st, r.acc)}`)
      : r.t === 'd' ? `🤝 ${M.debtLabel(r)}` : r.cat;
    const sub = [timeOf(r), M.placeOf(r) !== r.cat ? M.placeOf(r) : '', r.rv ? '↩️ скасовано' : '', r.w ? '💼 компенсація' : '']
      .filter(Boolean).join(' · ');
    const value = eff || (r.t === 'i' ? r.a : -r.a);
    const cls = r.rv || r.t === 'x' || r.t === 'd' ? 'neutral' : value > 0 ? 'income' : '';
    return h('button', { class: 'tx', onclick: () => openEditor(r) },
      h('div', { class: 'tx-main' },
        h('div', { class: 'tx-cat' }, title, r.src === 'mono' ? h('span', { class: 'badges' }, ' 🏦') : null),
        sub ? h('div', { class: 'tx-note' }, sub) : null,
        r.cm ? h('div', { class: 'tx-cm' }, '💬 ' + r.cm.split('\n')[0]) : null),
      h('div', { class: `tx-amt ${cls}` }, money(value, r.c, true)));
  }
}
