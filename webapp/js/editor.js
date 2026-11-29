// Редактор записів (витрата / дохід / переказ / борг), шаблони-швидкі кнопки, компенсації від роботи.
import * as C from './crypto.js';
import * as M from './model.js';
import * as R from './reports.js';
import { api } from './api.js';
import { state, saveRecord, removeRecord, saveSettings, nav, money } from './store.js';
import { h, toast, openSheet, busy, haptic, confirmDialog, seg, select, chipsPicker } from './ui.js';
import { uploadPhoto, thumb, viewPhoto, scanReceiptQr, fiscalLine, takePhotoInApp, cameraApi, cameraError } from './receipts.js';

export const COMMENT_MAX = 1000;

const field = (label, el) => [h('div', { class: 'field-label' }, label), el];
const accCur = (id) => M.accountById(state.settings, id)?.currency;
const accOptions = (keepId) => state.settings.accounts.filter((a) => !a.archived || a.id === keepId).map((a) => [a.id, a.name]);
const otherAccount = (id) => M.activeAccounts(state.settings).find((a) => a.id !== id)?.id || id;
const { monoDesc } = M;

export function openEditor(rec, preset = {}) {
  if (!state.dek) return;
  const st = state.settings;
  const isNew = !rec;
  const draft = rec ? structuredClone(rec) : {
    t: preset.t || 'e', cat: preset.cat || null, acc: preset.acc && M.accountById(st, preset.acc) ? preset.acc : st.defaultAcc,
    d: R.today(), n: preset.n || '', tg: [], p: preset.p || '', sub: preset.sub || 'lend', due: '', ph: [], fisc: null,
    to: preset.to && M.accountById(st, preset.to) ? preset.to : null,
  };
  if (!draft.c) draft.c = preset.c || accCur(draft.acc) || st.currency;
  if (draft.t === 'x' && !draft.to) draft.to = otherAccount(draft.acc);
  if (!draft.sub) draft.sub = draft.dir === 'take' ? 'borrow' : 'lend';
  let amountStr = rec ? R.amountToInput(rec.a) : (preset.a ? R.amountToInput(preset.a) : '');
  let a2Str = rec?.a2 ? R.amountToInput(rec.a2) : '';
  let tagsStr = (draft.tg || []).map((t) => '#' + t).join(' ');
  let rememberRule = false;
  let more = !!(rec && (rec.p || rec.tg?.length || rec.w));
  let withComment = !!draft.cm;
  draft.phn = { ...(draft.phn || {}) };
  const added = [];
  const removed = [];
  let saved = false;
  let first = true;
  let els = {};
  const sheet = openSheet(isNew ? 'Новий запис' : 'Редагувати', {
    onClose: () => { if (!saved) for (const id of added) api.blobDelete(id).catch(() => {}); },
  });
  draw();

  function collect() {
    if (els.amount) amountStr = els.amount.value;
    if (els.cur) draft.c = els.cur.value;
    if (els.date) draft.d = els.date.value;
    if (els.note) draft.n = els.note.value;
    if (els.comment) draft.cm = els.comment.value;
    if (els.person) draft.p = els.person.value.trim();
    if (els.tags) tagsStr = els.tags.value;
    if (els.a2) a2Str = els.a2.value;
    if (els.due) draft.due = els.due.value;
    if (els.rule) rememberRule = els.rule.checked;
  }

  function accountField(label) {
    return field(label, select(accOptions(draft.acc), draft.acc, (v) => {
      draft.acc = v;
      const c = accCur(v);
      if (c && els.cur) { draft.c = c; els.cur.value = c; }
    }, { 'aria-label': label }));
  }

  function categoryFields() {
    const cats = M.sortedCategories(st, state.records, draft.t);
    if (draft.cat && !cats.includes(draft.cat)) cats.push(draft.cat);
    const out = [h('div', { class: 'field-label' }, 'Категорія'), chipsPicker(cats, draft.cat, (v) => { draft.cat = v; })];
    if (rec?.src === 'mono' && monoDesc(rec)) {
      els.rule = h('input', { type: 'checkbox', checked: rememberRule });
      out.push(h('label', { class: 'check-row small' }, els.rule, h('span', {}, `Запам’ятати для «${monoDesc(rec)}»`)));
    }
    return out;
  }

  function transferFields() {
    const from = select(accOptions(draft.acc), draft.acc, (v) => {
      collect();
      draft.acc = v;
      draft.c = accCur(v) || draft.c;
      if (draft.to === v) draft.to = otherAccount(v);
      draw();
    });
    const to = select(accOptions(draft.to), draft.to, (v) => { collect(); draft.to = v; draw(); });
    const out = [field('Звідки', from), field('Куди', to)];
    // операцію Моно (напр. «Приват я») можна запам'ятати як переказ на свою картку
    if (rec?.src === 'mono' && monoDesc(rec) && (draft.acc === rec.acc || draft.to === rec.acc)) {
      els.rule = h('input', { type: 'checkbox', checked: rememberRule });
      out.push(h('label', { class: 'check-row small' }, els.rule, h('span', {}, `Запам’ятати «${monoDesc(rec)}» як переказ на свою картку`)));
    }
    const c2 = accCur(draft.to);
    if (c2 && c2 !== draft.c) {
      els.a2 = h('input', { inputmode: 'decimal', placeholder: `Скільки отримано, ${c2}`, value: a2Str });
      out.push(field(`Отримано (${c2})`, els.a2));
    }
    return out;
  }

  function peopleDatalist() {
    return h('datalist', { id: 'people-list' }, M.peopleList(state.records).map((p) => h('option', { value: p })));
  }

  function debtFields() {
    const sub = seg(Object.entries(M.DEBT_SUBS).map(([k, v]) => [k, v.label]), draft.sub, (v) => { collect(); draft.sub = v; draw(); }, 'grid2');
    els.person = h('input', { type: 'text', maxlength: 40, placeholder: 'Імʼя, напр. Андрій', value: draft.p || '', list: 'people-list' });
    const people = M.peopleList(state.records).slice(0, 8);
    const out = [sub, ...field('Хто', els.person), peopleDatalist()];
    if (people.length) {
      out.push(h('div', { class: 'chips' }, people.map((p) => h('button', {
        type: 'button', class: 'chip small', onclick: () => { els.person.value = p; },
      }, p))));
    }
    out.push(...accountField('Рахунок'));
    if (draft.sub === 'lend' || draft.sub === 'borrow') {
      els.due = h('input', { type: 'date', value: draft.due || '' });
      out.push(...field('Повернути до (необовʼязково)', els.due));
    }
    return out;
  }

  function receiptFields() {
    // «Камера» — вбудований видошукач (Telegram на Android ігнорує capture і завжди показує галерею).
    // Якщо камеру в застосунку не дали — запасний шлях через вибір файлу. «Галерея» — готове фото.
    const camInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'hidden-input' });
    const galInput = h('input', { type: 'file', accept: 'image/*', class: 'hidden-input' });
    const camBtn = h('button', {
      type: 'button', class: 'btn ghost half',
      onclick: async () => {
        let reason;
        if (!cameraApi()) {
          reason = 'Ця версія Telegram не дає застосункам камеру (немає getUserMedia). Онови Telegram.';
        } else {
          try {
            const blob = await takePhotoInApp();
            if (blob) await addPhoto(blob);
            return;
          } catch (e) {
            reason = cameraError(e);
          }
        }
        // Пояснюємо причину у вікні (тост сховався б під галереєю), а галерею відкриваємо окремим дотиком
        const why = openSheet('Камера недоступна');
        why.body.append(
          h('p', {}, reason),
          h('p', { class: 'hint small' }, 'У галереї Telegram перша плитка — камера: нею теж можна зняти чек.'),
          h('button', { type: 'button', class: 'btn primary', onclick: () => { why.close(); camInput.click(); } }, '🖼 Відкрити галерею'));
      },
    }, '📷 Камера');
    const galBtn = h('button', { type: 'button', class: 'btn ghost half', onclick: () => galInput.click() }, '🖼 Галерея');
    const onFile = (input) => async () => {
      const f = input.files?.[0];
      input.value = '';
      if (f) await addPhoto(f);
    };
    async function addPhoto(f) {
      collect();
      camBtn.disabled = galBtn.disabled = true;
      camBtn.textContent = 'Шифрую фото…';
      try {
        const id = await uploadPhoto(f);
        added.push(id);
        draft.ph = [...(draft.ph || []), id];
        draw();
      } catch (e) {
        toast(e.message, 'err');
        camBtn.disabled = galBtn.disabled = false;
        camBtn.textContent = '📷 Камера';
      }
    }
    camInput.addEventListener('change', onFile(camInput));
    galInput.addEventListener('change', onFile(galInput));
    const file = h('span', {}, camInput, galInput);
    const qrBtn = h('button', {
      type: 'button', class: 'btn ghost half',
      onclick: async () => {
        collect();
        const q = await scanReceiptQr();
        if (q === 'bad') { toast('Це не QR фіскального чека', 'err'); return; }
        if (!q) return;
        draft.fisc = q.fisc;
        draft.d = q.d;
        if (q.a && !R.parseAmount(amountStr)) amountStr = R.amountToInput(q.a);
        draw();
        haptic('success');
        toast('Чек розпізнано');
      },
    }, '🔳 QR');
    const onPhoto = (pid) => viewPhoto(pid, {
      caption: draft.phn[pid] || '',
      onCaption: (id, text) => {
        if (sheet.closed) return;
        collect();
        if (text) draft.phn[id] = text; else delete draft.phn[id];
        draw();
      },
      onDelete: (rid) => {
        collect();
        draft.ph = draft.ph.filter((x) => x !== rid);
        delete draft.phn[rid];
        const i = added.indexOf(rid);
        if (i >= 0) { added.splice(i, 1); api.blobDelete(rid).catch(() => {}); } else removed.push(rid);
        draw();
      },
    });
    return [
      h('div', { class: 'field-label' }, 'Чек'),
      h('div', { class: 'row-buttons' }, camBtn, galBtn, qrBtn), file,
      draft.ph?.length ? h('div', { class: 'thumbs' }, draft.ph.map((id) => thumb(id, onPhoto, draft.phn[id]))) : null,
      draft.ph?.length ? h('p', { class: 'hint small' }, 'Натисни на фото, щоб додати підпис') : null,
      draft.fisc ? h('div', { class: 'fisc-row' }, fiscalLine(draft.fisc),
        h('button', { type: 'button', class: 'chip-x', 'aria-label': 'Прибрати чек', onclick: () => { collect(); draft.fisc = null; draw(); } }, '✕')) : null,
    ];
  }

  function commentField() {
    if (!withComment) {
      return [h('button', { type: 'button', class: 'link small', onclick: () => { collect(); withComment = true; draw(); els.comment?.focus(); } }, '💬 Додати коментар')];
    }
    els.comment = h('textarea', {
      class: 'comment-input', rows: 3, maxlength: COMMENT_MAX, 'aria-label': 'Коментар',
      placeholder: 'Будь-які деталі: що саме купив, навіщо, гарантія, номер замовлення…',
    });
    els.comment.value = draft.cm || '';
    const left = h('span', { class: 'hint small' });
    const upd = () => { left.textContent = els.comment.value.length > COMMENT_MAX * 0.8 ? `${els.comment.value.length}/${COMMENT_MAX}` : ''; };
    els.comment.addEventListener('input', upd);
    upd();
    return [h('div', { class: 'field-label' }, '💬 Коментар ', left), els.comment];
  }

  function moreFields() {
    const withTags = M.shown(st, 'tags') || !!draft.tg?.length || !!tagsStr.trim();
    const withWork = draft.t === 'e' && (M.shown(st, 'work') || !!draft.w);
    if (!more) {
      const what = [draft.t === 'i' ? 'від кого' : 'людина', withTags ? 'теги' : '', withWork ? 'компенсація' : ''].filter(Boolean).join(', ');
      return [h('button', { type: 'button', class: 'link small', onclick: () => { collect(); more = true; draw(); } }, `Більше: ${what} ▾`)];
    }
    els.person = h('input', { type: 'text', maxlength: 40, placeholder: draft.t === 'i' ? 'Напр. Батьки' : 'Кому / з ким', value: draft.p || '', list: 'people-list' });
    const out = [...field(draft.t === 'i' ? 'Від кого' : 'Людина', els.person), peopleDatalist()];
    if (withTags) {
      els.tags = h('input', { type: 'text', placeholder: '#поїздка #ремонт', value: tagsStr, autocapitalize: 'off' });
      out.push(...field('Теги', els.tags));
    }
    const recent = withTags ? M.tagsList(state.records).slice(0, 8) : [];
    if (recent.length) {
      out.push(h('div', { class: 'chips' }, recent.map((t) => h('button', {
        type: 'button', class: 'chip small',
        onclick: () => {
          const cur = M.tagsFrom(els.tags.value);
          if (!cur.includes(t)) els.tags.value = [...cur, t].map((x) => '#' + x).join(' ');
        },
      }, '#' + t))));
    }
    if (withWork) {
      const box = h('input', { type: 'checkbox', checked: !!draft.w });
      box.addEventListener('change', () => { collect(); draft.w = box.checked ? 'wait' : undefined; draw(); });
      out.push(h('label', { class: 'check-row' }, box, h('span', {}, '💼 Компенсує робота')));
      if (draft.w) out.push(seg([['wait', '⏳ Чекаю'], ['done', '✅ Компенсовано']], draft.w, (v) => { collect(); draft.w = v; draw(); }, 'small'));
      out.push(h('p', { class: 'hint small' }, 'Такі витрати не псують статистику — вони рахуються окремо в «Робота винна».'));
    }
    return out;
  }

  function draw() {
    els = {};
    const t = draft.t;
    const types = Object.entries(M.TYPES).filter(([k]) => k === 'e' || k === 'i' || k === t
      || (k === 'x' && M.shown(st, 'transfers')) || (k === 'd' && M.shown(st, 'debts')));
    const typeSeg = seg(types, t, (v) => {
      if (v === draft.t) return;
      collect();
      draft.t = v;
      if ((v === 'e' || v === 'i') && !st.categories[v].includes(draft.cat)) draft.cat = null;
      if (v === 'x' && (!draft.to || draft.to === draft.acc)) draft.to = otherAccount(draft.acc);
      draw();
    }, 'type4');
    els.amount = h('input', { class: 'amount-input', inputmode: 'decimal', placeholder: '0', value: amountStr, autocomplete: 'off', 'aria-label': 'Сума', enterkeyhint: 'done' });
    els.cur = select(M.CURRENCIES.map((c) => [c, c]), draft.c, (v) => { draft.c = v; }, { class: 'currency', 'aria-label': 'Валюта' });
    const parts = [typeSeg, h('div', { class: 'amount-row' }, els.amount, els.cur)];
    if (t === 'e' || t === 'i') parts.push(...categoryFields(), ...accountField('Рахунок'));
    if (t === 'x') parts.push(...transferFields());
    if (t === 'd') parts.push(...debtFields());
    els.date = h('input', { type: 'date', value: draft.d, 'aria-label': 'Дата' });
    els.note = h('input', { type: 'text', maxlength: 200, placeholder: 'Необовʼязково', value: draft.n || '' });
    parts.push(...field('Дата', els.date), ...field('Нотатка', els.note), ...commentField());
    if (t === 'e' || t === 'i') parts.push(...receiptFields(), ...moreFields());
    if (rec?.src === 'mono') parts.push(h('p', { class: 'hint small' }, '🏦 Імпортовано з Монобанку'));
    if (rec?.rv && (t === 'e' || t === 'i')) {
      parts.push(h('p', { class: 'hint small' }, rec.rv === 'hold'
        ? '↩️ Банк скасував це блокування суми — не рахується у витратах.'
        : '↩️ Оплату повернули — ця операція і повернення не рахуються ні у витратах, ні в доходах.'),
      h('button', { type: 'button', class: 'link small block', onclick: (e) => busy(e.currentTarget, 'Зберігаю…', async () => {
        const pair = state.records.find((x) => x.id === rec.rv);
        await saveRecord({ ...rec, rv: undefined }, rec.id);
        if (pair) await saveRecord({ ...pair, rv: undefined }, pair.id);
        saved = true;
        sheet.close();
        nav.rerender();
        toast('Тепер рахується як звичайна операція');
      }) }, 'Рахувати як звичайну операцію'));
    }
    const save = h('button', { class: 'btn primary', type: 'submit' }, 'Зберегти');
    parts.push(save);
    if (isNew && (t === 'e' || t === 'i')) {
      parts.push(h('button', { type: 'button', class: 'link small block', onclick: () => { collect(); saveAsTemplate(); } }, '⭐ Зробити швидкою кнопкою'));
    }
    if (rec) parts.push(h('button', { type: 'button', class: 'btn ghost danger', onclick: onDelete }, 'Видалити'));
    sheet.body.replaceChildren(h('form', { onsubmit: (e) => { e.preventDefault(); onSave(save); } }, parts));
    if (first && isNew && !amountStr) els.amount.focus();
    first = false;
  }

  function onSave(btn) {
    collect();
    const a = R.parseAmount(amountStr);
    if (!a) { toast('Введи суму, напр. 250 або 99,90', 'err'); els.amount.focus(); return; }
    if (!R.isValidYmd(draft.d)) { toast('Невірна дата', 'err'); return; }
    const base = {
      t: draft.t, a, c: draft.c, d: draft.d, n: (draft.n || '').trim().slice(0, 200), ca: rec?.ca || Date.now(),
      cm: (draft.cm || '').trim().slice(0, COMMENT_MAX) || undefined,
    };
    for (const k of ['src', 'ext', 'ext2', 'mcc', 'bal', 'bal2', 'hold', 'oa', 'oc']) if (rec?.[k] != null) base[k] = rec[k];
    if (rec?.rv && (draft.t === 'e' || draft.t === 'i')) base.rv = rec.rv;
    let plain;
    if (draft.t === 'e' || draft.t === 'i') {
      if (!draft.cat) { toast('Обери категорію', 'err'); return; }
      plain = {
        ...base, cat: draft.cat, acc: draft.acc, p: draft.p || undefined, tg: M.tagsFrom(tagsStr), ph: draft.ph || [],
        phn: M.photoNotes(draft.ph, draft.phn),
        fisc: draft.fisc || undefined, w: draft.t === 'e' ? draft.w : (rec?.w === 'in' ? 'in' : undefined),
      };
    } else if (draft.t === 'x') {
      if (!draft.to || draft.to === draft.acc) { toast('Обери два різні рахунки', 'err'); return; }
      plain = { ...base, acc: draft.acc, to: draft.to };
      const c2 = accCur(draft.to);
      if (c2 && c2 !== draft.c) {
        const a2 = R.parseAmount(a2Str);
        if (!a2) { toast(`Скільки отримано в ${c2}?`, 'err'); return; }
        Object.assign(plain, { a2, c2 });
      }
    } else {
      if (!draft.p) { toast('Вкажи, хто', 'err'); els.person?.focus(); return; }
      plain = {
        ...base, acc: draft.acc, p: draft.p.slice(0, 40), sub: draft.sub, dir: M.DEBT_SUBS[draft.sub].dir,
        due: (draft.sub === 'lend' || draft.sub === 'borrow') && R.isValidYmd(draft.due) ? draft.due : undefined,
      };
    }
    busy(btn, 'Шифрую…', async () => {
      await saveRecord(plain, rec?.id);
      saved = true;
      for (const id of removed) api.blobDelete(id).catch(() => {});
      if (rememberRule && rec?.src === 'mono' && plain.t === 'x') {
        const other = plain.acc === rec.acc ? plain.to : plain.acc;
        st.rules[M.ruleKey(monoDesc(rec))] = { t: 'x', to: other };
        saveSettings().catch(() => {});
      } else if (rememberRule && rec?.src === 'mono' && plain.cat) {
        st.rules[M.ruleKey(monoDesc(rec))] = { cat: plain.cat, t: plain.t };
        saveSettings().catch(() => {});
      }
      haptic('success');
      sheet.close();
      nav.rerender();
      toast(isNew ? { e: 'Витрату додано', i: 'Дохід додано', x: 'Переказ записано', d: 'Борг записано' }[plain.t] : 'Збережено');
    });
  }

  async function onDelete(e) {
    const btn = e.currentTarget;
    if (!(await confirmDialog('Видалити цей запис?'))) return;
    busy(btn, 'Видаляю…', async () => {
      await removeRecord(rec);
      saved = true;
      for (const id of added) api.blobDelete(id).catch(() => {});
      haptic('success');
      sheet.close();
      nav.rerender();
      toast('Видалено');
    });
  }

  function saveAsTemplate() {
    openTemplateEditor(null, {
      title: draft.cat || '', t: draft.t, a: R.parseAmount(amountStr), c: draft.c, cat: draft.cat, acc: draft.acc, n: draft.n || '',
    });
  }
}

// ---------- Швидкі кнопки і регулярні платежі ----------

export async function quickAdd(tpl) {
  const st = state.settings;
  if (!tpl.a) { openEditor(null, { t: tpl.t, c: tpl.c, cat: tpl.cat, acc: tpl.acc, n: tpl.n }); return; }
  try {
    const rec = await saveRecord({
      t: tpl.t, a: tpl.a, c: tpl.c, cat: tpl.cat || M.sortedCategories(st, [], tpl.t)[0],
      acc: M.accountById(st, tpl.acc) ? tpl.acc : st.defaultAcc, d: R.today(), n: tpl.n || '',
    });
    haptic('success');
    nav.rerender();
    toast(`${tpl.title} · ${money(tpl.t === 'i' ? tpl.a : -tpl.a, tpl.c, true)}`, '', {
      label: 'Скасувати',
      fn: async () => { await removeRecord(rec); nav.rerender(); toast('Скасовано'); },
    });
  } catch (e) {
    toast(e.message, 'err');
  }
}

export async function addDueTemplate(tpl) {
  const st = state.settings;
  const rec = await saveRecord({
    t: tpl.t, a: tpl.a, c: tpl.c, cat: tpl.cat, acc: M.accountById(st, tpl.acc) ? tpl.acc : st.defaultAcc,
    d: tpl.dueDate, n: tpl.n || tpl.title,
  });
  const orig = st.templates.find((x) => x.id === tpl.id);
  if (orig) orig.last = tpl.month;
  await saveSettings();
  haptic('success');
  nav.rerender();
  toast(`${tpl.title} внесено`, '', { label: 'Скасувати', fn: async () => { await removeRecord(rec); if (orig) orig.last = null; await saveSettings(); nav.rerender(); } });
}

export async function skipDueTemplate(tpl) {
  const orig = state.settings.templates.find((x) => x.id === tpl.id);
  if (orig) orig.last = tpl.month;
  await saveSettings();
  nav.rerender();
}

export function openTemplateEditor(tpl, prefill = {}) {
  const st = state.settings;
  const d = tpl ? { ...tpl } : {
    id: 'tpl_' + C.newId().slice(0, 10), title: '', t: 'e', a: null, c: st.currency, cat: null, acc: st.defaultAcc,
    n: '', quick: true, day: null, last: null, ...prefill,
  };
  let amountStr = d.a ? R.amountToInput(d.a) : '';
  let els = {};
  const sheet = openSheet(tpl ? 'Шаблон' : 'Нова швидка кнопка');
  draw();

  function collect() {
    if (els.title) d.title = els.title.value.trim();
    if (els.amount) amountStr = els.amount.value;
    if (els.note) d.n = els.note.value;
  }

  function draw() {
    els = {};
    const cats = st.categories[d.t].filter((c) => !M.isHiddenCat(st, d.t, c));
    if (d.cat && !cats.includes(d.cat)) cats.push(d.cat);
    els.title = h('input', { type: 'text', maxlength: 40, placeholder: 'Напр. 🚗 Попутка', value: d.title });
    els.amount = h('input', { inputmode: 'decimal', placeholder: 'Сума (можна лишити порожньою)', value: amountStr });
    els.note = h('input', { type: 'text', maxlength: 200, placeholder: 'Нотатка до запису', value: d.n || '' });
    const quick = h('input', { type: 'checkbox', checked: d.quick });
    quick.addEventListener('change', () => { d.quick = quick.checked; });
    const save = h('button', { class: 'btn primary', type: 'submit' }, 'Зберегти');
    sheet.body.replaceChildren(h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        collect();
        if (!d.cat) { toast('Обери категорію', 'err'); return; }
        const a = amountStr.trim() ? R.parseAmount(amountStr) : null;
        if (amountStr.trim() && !a) { toast('Невірна сума', 'err'); return; }
        if (d.day && !a) { toast('Для регулярного платежу потрібна сума', 'err'); return; }
        Object.assign(d, { a, title: d.title || d.cat });
        const i = st.templates.findIndex((x) => x.id === d.id);
        if (i >= 0) st.templates[i] = d; else st.templates.push(d);
        busy(save, 'Зберігаю…', async () => { await saveSettings(); sheet.close(); nav.rerender(); toast('Збережено'); });
      },
    },
    ...field('Назва', els.title),
    seg([['e', 'Витрата'], ['i', 'Дохід']], d.t, (v) => { collect(); d.t = v; d.cat = null; draw(); }),
    ...field('Сума', h('div', { class: 'amount-row' }, els.amount,
      select(M.CURRENCIES.map((c) => [c, c]), d.c, (v) => { d.c = v; }, { class: 'currency' }))),
    h('div', { class: 'field-label' }, 'Категорія'), chipsPicker(cats, d.cat, (v) => { d.cat = v; }),
    ...field('Рахунок', select(accOptions(d.acc), d.acc, (v) => { d.acc = v; d.c = accCur(v) || d.c; collect(); draw(); })),
    ...field('Нотатка', els.note),
    h('label', { class: 'check-row' }, quick, h('span', {}, '⚡ Кнопка на головному екрані (додає одним дотиком)')),
    ...field('🔁 Нагадувати щомісяця', select([['', 'Ні'], ...Array.from({ length: 28 }, (_, k) => [k + 1, `${k + 1}-го числа`])],
      d.day || '', (v) => { d.day = v ? Number(v) : null; })),
    save,
    tpl ? h('button', {
      type: 'button', class: 'btn ghost danger',
      onclick: async () => {
        if (!(await confirmDialog('Видалити цей шаблон?'))) return;
        st.templates = st.templates.filter((x) => x.id !== d.id);
        await saveSettings();
        sheet.close();
        nav.rerender();
      },
    }, 'Видалити шаблон') : null));
  }
}

// ---------- Компенсації від роботи ----------

export function openWorkSheet() {
  const st = state.settings;
  const { pending } = M.workSummary(state.records);
  const sheet = openSheet('💼 Робота винна');
  if (!pending.length) { sheet.body.append(h('p', { class: 'hint' }, 'Немає витрат, що чекають на компенсацію.')); return; }
  const checks = pending.map((r) => ({ r, el: h('input', { type: 'checkbox', checked: true }) }));
  const total = h('b', {});
  const upd = () => {
    const m = new Map();
    for (const { r, el } of checks) if (el.checked) m.set(r.c, (m.get(r.c) || 0) + r.a);
    total.textContent = [...m].map(([c, v]) => money(v, c)).join(' + ') || '—';
  };
  checks.forEach((c) => c.el.addEventListener('change', upd));
  upd();
  let acc = st.defaultAcc;
  const btn = h('button', { class: 'btn primary' }, 'Отримав компенсацію');
  btn.addEventListener('click', () => {
    const chosen = checks.filter((c) => c.el.checked).map((c) => c.r);
    if (!chosen.length) { toast('Нічого не обрано', 'err'); return; }
    busy(btn, 'Зберігаю…', async () => {
      const byCur = new Map();
      for (const r of chosen) byCur.set(r.c, (byCur.get(r.c) || 0) + r.a);
      for (const [c, a] of byCur) {
        await saveRecord({ t: 'i', a, c, cat: M.WORK_INCOME_CAT, acc, d: R.today(), n: `Компенсація за ${chosen.length} витрат(и)`, w: 'in' });
      }
      for (const r of chosen) await saveRecord({ ...r, w: 'done' }, r.id);
      haptic('success');
      sheet.close();
      nav.rerender();
      toast('Компенсацію записано');
    });
  });
  sheet.body.append(
    h('p', { class: 'hint' }, 'Познач витрати, за які повернули гроші. Створиться дохід «Компенсація» — він, як і самі витрати, не впливає на статистику.'),
    h('div', { class: 'card' }, checks.map(({ r, el }) => h('label', { class: 'check-row' }, el,
      h('span', { class: 'grow' }, `${R.fmtDate(r.d).slice(0, 5)} · ${r.cat}${r.n ? ' · ' + r.n : ''}`),
      h('b', {}, money(r.a, r.c))))),
    h('div', { class: 'card' }, h('div', { class: 'row' }, h('span', {}, 'Разом'), total)),
    ...field('Гроші прийшли на', select(accOptions(acc), acc, (v) => { acc = v; })),
    btn);
}
