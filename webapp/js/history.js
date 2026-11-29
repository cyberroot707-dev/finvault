// «Історія»: усі записи по днях, пошук, фільтр «вручну / з Монобанку», фільтри з Огляду.
import * as M from './model.js';
import * as R from './reports.js';
import { state, nav, money } from './store.js';
import { h, seg } from './ui.js';
import { openEditor } from './editor.js';


// Перший рядок коментаря, до ~90 символів — повністю він видно в самому записі
const cmPreview = (cm) => {
  const line = cm.split('\n')[0];
  return line.length > 90 || cm.includes('\n') ? line.slice(0, 90).trimEnd() + '…' : line;
};

function txRow(r) {
  const st = state.settings;
  let title;
  let amount;
  let cls = '';
  if (r.t === 'e' || r.t === 'i') {
    title = r.cat;
    amount = money(r.t === 'i' ? r.a : -r.a, r.c, true);
    cls = r.rv ? 'neutral' : r.t === 'i' ? 'income' : '';
  } else if (r.t === 'x') {
    title = `↔ ${M.accountName(st, r.acc)} → ${M.accountName(st, r.to)}`;
    amount = money(r.a, r.c) + (r.a2 ? ` → ${money(r.a2, r.c2)}` : '');
    cls = 'neutral';
  } else {
    title = `🤝 ${M.debtLabel(r)}`;
    amount = money(r.dir === 'give' ? -r.a : r.a, r.c, true);
    cls = 'neutral';
  }
  const badges = [
    r.src === 'mono' ? '🏦' : '', r.ph?.length ? '📎' : '', r.fisc ? '🧾' : '', !r.cm && r.phn ? '💬' : '',
    r.w === 'wait' ? '💼⏳' : r.w === 'done' ? '💼✅' : r.w === 'in' ? '💼' : '',
    r.rv ? '↩️ скасовано' : '',
  ].filter(Boolean).join(' ');
  const multiAcc = M.activeAccounts(st).length > 1;
  const sub = [
    r.n, r.t !== 'x' && multiAcc ? M.accountName(st, r.acc) : '', r.t !== 'd' && r.p ? r.p : '',
    ...(r.tg || []).map((t) => '#' + t),
  ].filter(Boolean).join(' · ');
  return h('button', { class: 'tx', onclick: () => openEditor(r) },
    h('div', { class: 'tx-main' },
      h('div', { class: 'tx-cat' }, title, badges ? h('span', { class: 'badges' }, ' ' + badges) : null),
      sub ? h('div', { class: 'tx-note' }, sub) : null,
      r.cm ? h('div', { class: 'tx-cm' }, '💬 ' + cmPreview(r.cm)) : null),
    h('div', { class: `tx-amt ${cls}` }, amount));
}

export function renderHistory(root) {
  const hs = state.history;
  const list = h('div', {});
  const search = h('input', {
    type: 'search', class: 'search', placeholder: 'Пошук: категорія, нотатка, #тег, людина, сума', value: hs.q,
    oninput: () => { hs.q = search.value; hs.limit = 150; draw(); },
  });
  root.append(search);
  const hasMono = state.records.some((r) => r.src === 'mono') || !!state.settings.mono;
  if (hasMono) {
    root.append(seg([['all', 'Усі'], ['manual', '✍️ Вручну'], ['mono', '🏦 Монобанк']], hs.src,
      (v) => { hs.src = v; hs.limit = 150; nav.renderMain(); }, 'src'));
  }
  if (hs.filter) {
    root.append(h('div', { class: 'filter-chip' },
      h('span', {}, hs.filter.label),
      h('button', { 'aria-label': 'Скинути фільтр', onclick: () => { hs.filter = null; nav.renderMain(); } }, '✕')));
  }
  root.append(list);

  function draw() {
    let items = state.records;
    if (hs.filter) items = items.filter(hs.filter.fn);
    if (hs.src === 'mono') items = items.filter((r) => r.src === 'mono');
    if (hs.src === 'manual') items = items.filter((r) => r.src !== 'mono');
    const q = hs.q.trim().toLowerCase();
    if (q) {
      items = items.filter((r) => [r.cat, r.n, r.p, ...(r.tg || []).map((t) => '#' + t), R.amountToInput(r.a), M.commentText(r),
        M.accountName(state.settings, r.acc), r.t === 'x' ? M.accountName(state.settings, r.to) : '']
        .filter(Boolean).join(' ').toLowerCase().includes(q));
    }
    items = [...items].sort((a, b) => (a.d === b.d ? b.ca - a.ca : a.d < b.d ? 1 : -1));
    list.replaceChildren();
    if (!items.length) {
      list.append(h('div', { class: 'card empty' }, h('div', { class: 'empty-icon' }, '🔍'),
        state.records.length ? 'Нічого не знайдено' : 'Ще немає жодного запису'));
      return;
    }
    const dayTotals = new Map();
    for (const r of items) {
      if (!M.countable(r)) continue;
      const m = dayTotals.get(r.d) || new Map();
      m.set(r.c, (m.get(r.c) || 0) + (r.t === 'i' ? r.a : -r.a));
      dayTotals.set(r.d, m);
    }
    let day = null;
    let group = null;
    for (const r of items.slice(0, hs.limit)) {
      if (r.d !== day) {
        day = r.d;
        const totals = [...(dayTotals.get(day) || [])].map(([c, v]) => money(v, c, true)).join(' · ');
        group = h('div', { class: 'day' }, h('div', { class: 'day-head' }, h('span', {}, R.fmtDayTitle(day)), h('span', {}, totals)));
        list.append(group);
      }
      group.append(txRow(r));
    }
    if (items.length > hs.limit) {
      list.append(h('button', { class: 'btn ghost', onclick: () => { hs.limit += 150; draw(); } },
        `Показати ще (${items.length - hs.limit})`));
    }
  }
  draw();
}
