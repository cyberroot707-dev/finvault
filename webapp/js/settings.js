// «Налаштування»: тема, вхід на пристрої, що показувати, Монобанк, рахунки, швидкі кнопки, бюджети, категорії, дані.
import * as C from './crypto.js';
import * as M from './model.js';
import * as R from './reports.js';
import { api } from './api.js';
import { state, saveSettings, saveRecord, removeRecord, nav, money } from './store.js';
import { h, tg, ver, toast, openSheet, busy, haptic, confirmDialog, select, section, copyText } from './ui.js';
import {
  getDeviceLock, createPin, createAuto, createBio, disableDeviceLock, pinCreator, bioInfo, bioName, bioOpenSettings, MODES, setPinSkipped,
} from './pin.js';
import { THEMES, currentTheme, saveTheme } from './theme.js';
import { VERSION } from './version.js';
import { openMonoConnect, openMonoCards, syncNow, disconnectMono, openMonoHistory, historyJob, historyMinutesLeft, markReversals } from './mono.js';
import { openTemplateEditor, openEditor } from './editor.js';
import { openBackupHelp } from './overview.js';
import { openAccountView } from './account.js';

const row = (label, control) => h('div', { class: 'row' }, h('span', {}, label), control);
const listBtn = (label, onclick, extra = '') => h('button', { class: `list-btn ${extra}`, onclick }, label);

function pwInput(placeholder, autocomplete = 'current-password') {
  return h('input', { type: 'password', placeholder, autocomplete, required: true });
}

export function codeBlock(code) {
  const groups = code.split('-');
  return h('div', { class: 'code' }, groups.map((g, i) => h('span', {}, g + (i < groups.length - 1 ? '-' : ''))));
}

/** Просить пароль у аркуші й повертає експортований (тимчасовий) ключ даних. */
function askPassword(sheet, text, onOk) {
  const pw = pwInput('Поточний пароль');
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Далі');
  sheet.body.replaceChildren(h('form', {
    onsubmit: (e) => {
      e.preventDefault();
      busy(btn, 'Перевіряю…', async () => {
        let dekX;
        try {
          dekX = await C.unlockWithPassword(state.meta, pw.value, true);
        } catch (err) {
          if (err instanceof C.WrongSecretError) { toast('Пароль невірний', 'err'); haptic('error'); return; }
          throw err;
        }
        await onOk(dekX);
      });
    },
  }, h('p', { class: 'hint' }, text), pw, btn));
  pw.focus();
}

function openLoginMode(mode, info) {
  const titles = { pin: 'PIN-код', bio: bioName(info.type) === 'Face ID' ? 'Face ID' : 'Відбиток', auto: 'Без додаткового входу' };
  const sheet = openSheet(titles[mode]);
  const intro = {
    pin: 'Щоб налаштувати PIN на цьому пристрої, введи пароль.',
    bio: `Щоб відкривати застосунок через ${bioName(info.type)}, введи пароль. Ключ збережеться в захищеному сховищі телефона.`,
    auto: 'Введи пароль. Після цього застосунок на цьому пристрої відкриватиметься одразу, без PIN і пароля.',
  }[mode];
  const done = (text) => { haptic('success'); sheet.close(); toast(text); nav.rerender(); };
  const start = () => askPassword(sheet, intro, async (dekX) => {
    if (mode === 'pin') {
      pinCreator(sheet.body, { sheet, onDone: async (pin) => { await createPin(pin, dekX); done('PIN збережено'); } });
    } else if (mode === 'bio') {
      try {
        await createBio(dekX);
        done(`Вхід через ${bioName(info.type)} увімкнено`);
      } catch (e) {
        if (!e.needSettings) throw e;
        sheet.body.replaceChildren(
          h('p', {}, 'Telegram не має дозволу на біометрію для цього бота.'),
          h('button', { class: 'btn primary', onclick: () => bioOpenSettings() }, 'Відкрити налаштування біометрії'),
          h('button', { class: 'btn ghost', onclick: () => sheet.close() }, 'Закрити'));
      }
    } else {
      await createAuto(dekX);
      done('Автовхід на цьому пристрої увімкнено');
    }
  });
  if (mode !== 'auto') { start(); return; }
  sheet.body.append(
    h('p', {}, 'Відкрив бота — і одразу бачиш фінанси, нічого не вводячи.'),
    h('p', { class: 'hint' }, '⚠️ Тоді будь-хто з твоїм розблокованим телефоном і відкритим Telegram побачить фінанси. '
      + 'Порада: увімкни код-пароль самого Telegram (Налаштування → Конфіденційність → Код-пароль, там є й відбиток) — тоді вхід буде «паролем телефону».'),
    h('p', { class: 'hint small' }, 'Адмін сервера однаково нічого не прочитає: ключ зберігається тільки на цьому телефоні.'),
    h('button', { class: 'btn primary', onclick: start }, 'Зрозуміло, увімкнути'),
    h('button', { class: 'btn ghost', onclick: () => sheet.close() }, 'Скасувати'));
}

async function loginSection(box) {
  const [lock, info] = await Promise.all([getDeviceLock(), bioInfo()]);
  const current = lock?.mode || 'password';
  const options = ['pin', 'bio', 'auto', 'password'];
  box.replaceChildren(
    h('p', { class: 'hint small' }, 'Як відкривати застосунок на цьому пристрої. Пароль завжди лишається запасним входом.'),
    ...options.map((m) => {
      const disabled = m === 'bio' && !info.available;
      const label = m === 'bio' && info.available ? `👆 ${bioName(info.type) === 'Face ID' ? 'Face ID' : 'Відбиток пальця'}` : MODES[m];
      return h('button', {
        class: `list-btn mode-opt${m === current ? ' on' : ''}`, disabled,
        onclick: async () => {
          if (m === current && m !== 'pin') return;
          if (m === 'password') {
            if (!(await confirmDialog('Вимкнути швидкий вхід на цьому пристрої? Далі — тільки пароль.'))) return;
            await disableDeviceLock(false);
            await setPinSkipped(); // не пропонувати PIN знову після входу паролем
            toast('Тепер вхід лише паролем');
            nav.rerender();
            return;
          }
          openLoginMode(m, info);
        },
      },
      h('span', { class: 'grow' }, label, m === current ? h('span', { class: 'hint small' }, m === 'pin' ? '  · змінити PIN' : '') : null,
        disabled ? h('span', { class: 'hint small' }, ' · недоступно на цьому пристрої') : null),
      h('span', { class: 'mode-check' }, m === current ? '✓' : ''));
    }),
    h('button', {
      class: 'list-btn danger',
      onclick: async () => {
        if (!(await confirmDialog('Вимкнути швидкий вхід (PIN, відбиток, автовхід) на ВСІХ пристроях? Знадобиться, якщо телефон загубився.'))) return;
        await disableDeviceLock(true);
        toast('Швидкий вхід вимкнено всюди');
        nav.rerender();
      },
    }, 'Вимкнути швидкий вхід на всіх пристроях'));
}

function openChangePassword() {
  const sheet = openSheet('Змінити пароль');
  const cur = pwInput('Поточний пароль');
  const pw = pwInput('Новий пароль (мін. 10 символів)', 'new-password');
  const pw2 = pwInput('Повтори новий пароль', 'new-password');
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Змінити');
  sheet.body.append(h('form', {
    onsubmit: (e) => {
      e.preventDefault();
      if (pw.value.length < 10) { toast('Мінімум 10 символів', 'err'); return; }
      if (pw.value !== pw2.value) { toast('Паролі не збігаються', 'err'); return; }
      busy(btn, 'Перешифровую ключ…', async () => {
        let dekX;
        try { dekX = await C.unlockWithPassword(state.meta, cur.value, true); } catch (err) {
          if (err instanceof C.WrongSecretError) { toast('Поточний пароль невірний', 'err'); return; }
          throw err;
        }
        const meta = await C.changePassword(state.meta, dekX, pw.value);
        await api.updateVault({ meta });
        state.meta = meta;
        haptic('success');
        sheet.close();
        toast('Пароль змінено');
      });
    },
  }, cur, pw, pw2, btn,
  h('p', { class: 'hint small' }, 'Записи не перешифровуються — змінюється лише «обгортка» ключа. PIN продовжує працювати.'),
  h('p', { class: 'hint small' }, '💾 Бекапи, зроблені раніше, відкриваються СТАРИМ паролем. Запиши його поруч зі старими бекапами або дочекайся нічного бекапу з новим паролем.')));
  cur.focus();
}

function openNewRecovery() {
  const sheet = openSheet('Новий код відновлення');
  askPassword(sheet, 'Старий код перестане працювати. Введи пароль.', async (dekX) => {
    const { meta, recoveryCode } = await C.newRecoveryCode(state.meta, dekX);
    await api.updateVault({ meta });
    state.meta = meta;
    sheet.body.replaceChildren(
      h('p', { class: 'hint' }, 'Старий код більше не діє. Запиши новий:'),
      codeBlock(recoveryCode),
      h('p', { class: 'hint small' }, '💾 Бекапи, зроблені раніше, відкриваються старим кодом — не викидай його, поки є такі бекапи.'),
      h('button', { class: 'btn ghost', onclick: () => copyText(recoveryCode) }, 'Скопіювати'),
      h('button', { class: 'btn primary', onclick: () => sheet.close() }, 'Готово'));
  });
}

function openAccountEditor(acc) {
  const st = state.settings;
  const isNew = !acc;
  const d = acc ? { ...acc } : { id: 'acc_' + C.newId().slice(0, 10), name: '', currency: st.currency, start: 0 };
  const sheet = openSheet(isNew ? 'Новий рахунок' : 'Рахунок');
  if (!isNew) {
    sheet.body.append(h('button', { type: 'button', class: 'btn ghost', onclick: () => { sheet.close(); openAccountView(d.id); } },
      '📋 Операції по днях і аналіз витрат'));
  }
  const name = h('input', { type: 'text', maxlength: 40, placeholder: 'Напр. 💳 Приват Універсальна', value: d.name });
  const start = h('input', { inputmode: 'decimal', placeholder: '0', value: d.start ? (d.start < 0 ? '-' : '') + R.amountToInput(Math.abs(d.start)) : '' });
  let currency = d.currency;
  const used = state.records.some((r) => r.acc === d.id || r.to === d.id);
  const hideBox = h('input', { type: 'checkbox', checked: !!d.hideBal });
  const balNow = isNew ? null : M.accountBalances(state.records, st).find((a) => a.id === d.id);
  const balOut = h('b', {}, '••••');
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Зберегти');
  sheet.body.append(h('form', {
    onsubmit: (e) => {
      e.preventDefault();
      const nm = name.value.trim();
      if (!nm) { toast('Вкажи назву', 'err'); return; }
      const raw = start.value.trim();
      const neg = raw.startsWith('-');
      const abs = raw.replace(/^-/, '');
      const amount = abs ? R.parseAmount(abs) : 0;
      if (abs && amount == null) { toast('Невірна сума', 'err'); return; }
      Object.assign(d, { name: nm, currency, start: (neg ? -1 : 1) * (amount || 0), hideBal: hideBox.checked });
      const i = st.accounts.findIndex((x) => x.id === d.id);
      if (i >= 0) st.accounts[i] = d; else st.accounts.push(d);
      busy(btn, 'Зберігаю…', async () => { await saveSettings(); sheet.close(); nav.rerender(); });
    },
  },
  h('div', { class: 'field-label' }, 'Назва'), name,
  h('div', { class: 'field-label' }, 'Валюта'),
  // на рахунку вже є записи в цій валюті — зміна валюти зламала б залишок
  used ? h('p', { class: 'hint small' }, `${currency} · валюту не можна змінити, бо на рахунку вже є записи`)
    : select(M.CURRENCIES.map((c) => [c, c]), currency, (v) => { currency = v; }),
  h('div', { class: 'field-label' }, 'Початковий залишок (скільки там було до обліку)'), start,
  d.mono ? h('p', { class: 'hint small' }, '🏦 Рахунок Монобанку: баланс береться з банку.') : null,
  d.safe ? h('p', { class: 'hint small' }, '🔒 Це сейф: його не видно на головному і він не входить у «Усі рахунки».')
    : h('label', { class: 'check-row' }, hideBox, h('span', {}, '🙈 Не показувати залишок на головному')),
  d.safe ? null : h('p', { class: 'hint small' }, 'Рахунок зникне з головного екрана і не входитиме в загальну суму. Витрати й доходи з нього рахуються як звичайно.'),
  balNow && (d.hideBal || d.safe) ? h('div', { class: 'row' }, h('span', {}, 'Залишок зараз'), balOut,
    h('button', { type: 'button', class: 'link small', onclick: (e) => { balOut.textContent = R.fmtMoney(balNow.bank ?? balNow.balance, balNow.currency); e.currentTarget.remove(); } }, 'Показати')) : null,
  btn,
  !isNew && st.accounts.filter((a) => !a.archived).length > 1 ? h('button', {
    type: 'button', class: 'btn ghost',
    onclick: async () => {
      d.archived = !d.archived;
      const i = st.accounts.findIndex((x) => x.id === d.id);
      st.accounts[i] = d;
      if (st.defaultAcc === d.id) st.defaultAcc = st.accounts.find((a) => !a.archived)?.id || st.defaultAcc;
      await saveSettings();
      sheet.close();
      nav.rerender();
    },
  }, d.archived ? 'Повернути з архіву' : 'Сховати в архів') : null,
  !isNew && !used && !d.mono && st.accounts.length > 1 ? h('button', {
    type: 'button', class: 'btn ghost danger',
    onclick: async () => {
      if (!(await confirmDialog('Видалити рахунок?'))) return;
      st.accounts = st.accounts.filter((x) => x.id !== d.id);
      if (st.defaultAcc === d.id) st.defaultAcc = st.accounts[0].id;
      await saveSettings();
      sheet.close();
      nav.rerender();
    },
  }, 'Видалити') : null));
  if (isNew) name.focus();
}

function openBudgets() {
  const st = state.settings;
  const sheet = openSheet('🎯 Бюджети на місяць');
  const inputs = st.categories.e.map((cat) => ({
    cat, el: h('input', { inputmode: 'decimal', placeholder: '—', value: st.budgets[cat] ? R.amountToInput(st.budgets[cat]) : '', 'aria-label': cat }),
  }));
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Зберегти');
  sheet.body.append(h('form', {
    onsubmit: (e) => {
      e.preventDefault();
      const next = {};
      for (const { cat, el } of inputs) {
        if (!el.value.trim()) continue;
        const v = R.parseAmount(el.value);
        if (!v) { toast(`Невірна сума: ${cat}`, 'err'); el.focus(); return; }
        next[cat] = v;
      }
      st.budgets = next;
      busy(btn, 'Зберігаю…', async () => { await saveSettings(); sheet.close(); nav.rerender(); toast('Бюджети збережено'); });
    },
  },
  h('p', { class: 'hint' }, `Ліміт витрат на місяць в ${st.currency}. Порожнє поле — без ліміту. Прогрес видно на Огляді за місяць.`),
  h('div', { class: 'card' }, inputs.map(({ cat, el }) => h('div', { class: 'row budget-input' }, h('span', {}, cat), el))),
  btn));
}

function openExport() {
  const st = state.settings;
  const csv = R.toCsv(state.records, (id) => M.accountName(st, id));
  const sheet = openSheet('Експорт у CSV');
  const ta = h('textarea', { class: 'csv', readonly: true, rows: 10 });
  ta.value = csv;
  const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  sheet.body.append(
    h('p', { class: 'hint small' }, '⚠️ Це вже розшифровані дані — не зберігай файл там, де його можуть прочитати.'),
    ta,
    h('button', { class: 'btn primary', onclick: () => copyText(csv) }, 'Скопіювати'),
    h('a', { class: 'btn ghost', href: url, download: `finvault-${R.today()}.csv` }, 'Завантажити файл'));
}

function fmtWhen(sec) {
  const d = new Date(sec * 1000);
  const time = d.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(new Date()) - day(d)) / 86400000);
  if (diff === 0) return `сьогодні о ${time}`;
  if (diff === 1) return `вчора о ${time}`;
  return `${diff} дн. тому`;
}

function photoStatus() {
  const p = state.photos;
  if (!p) return h('span', { class: 'hint' }, '—');
  const mb = (b) => (b / 1048576).toFixed(b < 10 * 1048576 ? 1 : 0);
  const pct = p.quota ? p.used / p.quota : 0;
  return h('b', { class: pct > 0.9 ? 'backup-bad' : '' }, `${mb(p.used)} / ${mb(p.quota)} МБ`);
}

function backupStatus() {
  if (!state.backupAt) return h('span', { class: 'hint' }, 'не налаштований');
  const stale = Date.now() / 1000 - state.backupAt > 3 * 86400;
  return h('b', { class: stale ? 'backup-bad' : 'backup-ok' }, `${stale ? '⚠️' : '✅'} ${fmtWhen(state.backupAt)}`);
}

/** Зашифрована копія всіх записів і налаштувань (без фото) — файл, який відкриває лише твій пароль. */
async function saveEncryptedCopy(btn) {
  await busy(btn, 'Готую копію…', async () => {
    const uid = tg?.initDataUnsafe?.user?.id ?? null;
    const t = Math.floor(Date.now() / 1000);
    const backup = {
      format: 'finvault-backup',
      version: 1,
      source: 'app',
      created_at: t,
      note: 'Записи і налаштування без фото. Відкривається лише твоїм паролем (або кодом відновлення), чинним на цю дату.',
      tables: {
        vaults: [{ user_id: uid, meta: JSON.stringify(state.meta), settings: await C.encryptSettings(state.dek, state.settings), created_at: t, updated_at: t }],
        records: [...state.cts].map(([id, ct]) => ({ user_id: uid, id, ct, updated_at: t })),
      },
    };
    const { url } = await api.exportCreate(JSON.stringify(backup));
    const fileName = `finvault-${R.today()}.fvbackup.json`;
    if (ver('8.0') && tg?.downloadFile) {
      tg.downloadFile({ url, file_name: fileName }, (ok) => { if (ok) toast('Копію збережено'); });
    } else {
      const a = h('a', { href: url, download: fileName, rel: 'noopener' });
      document.body.append(a);
      a.click();
      a.remove();
      toast('Копію завантажено');
    }
  });
}

// ---------- 🔒 Сейф: гроші вдома / відкладені, окремо від «Усі рахунки» ----------

const safeBalances = () => M.accountBalances(state.records, state.settings).filter((a) => a.safe && !a.archived);
const safeTotal = (list) => list.map((a) => R.fmtMoney(a.balance, a.currency)).join(' · ') || '—';

/** Рахунок «на руках» у тій самій валюті — звідки кладемо в сейф і куди беремо. */
function handAccount(currency) {
  const st = state.settings;
  const def = M.accountById(st, st.defaultAcc);
  if (def && !def.safe && !def.archived && def.currency === currency) return def.id;
  return st.accounts.find((a) => !a.safe && !a.archived && a.currency === currency)?.id || st.defaultAcc;
}

function safeSection(root) {
  const list = safeBalances();
  if (!list.length) {
    root.append(...section('🔒 Сейф',
      h('p', { class: 'hint small' }, 'Гроші, що лежать удома в сейфі чи відкладені. Вони не входять у «Усі рахунки» і не видно на головному екрані.'),
      listBtn('＋ Створити сейф', () => openSafeCreate())));
    return;
  }
  const out = h('b', {}, '••••');
  root.append(...section('🔒 Сейф',
    h('div', { class: 'row' }, h('span', {}, 'У сейфі'), h('span', { class: 'safe-total' }, out,
      h('button', { class: 'link small', onclick: (e) => { out.textContent = safeTotal(safeBalances()); e.currentTarget.remove(); } }, 'Показати'))),
    listBtn('🔒 Відкрити сейф', openSafe)));
}

function openSafe() {
  const st = state.settings;
  const list = safeBalances();
  const sheet = openSheet('🔒 Сейф');
  const deposit = (a) => { sheet.close(); openEditor(null, { t: 'x', acc: handAccount(a.currency), to: a.id, c: a.currency, n: 'У сейф' }); };
  const withdraw = (a) => { sheet.close(); openEditor(null, { t: 'x', acc: a.id, to: handAccount(a.currency), c: a.currency, n: 'Із сейфа' }); };
  const ids = new Set(list.map((a) => a.id));
  const ops = state.records.filter((r) => ids.has(r.acc) || ids.has(r.to))
    .sort((x, y) => y.d.localeCompare(x.d) || (y.ca || 0) - (x.ca || 0)).slice(0, 30);
  sheet.body.append(...[
    h('div', { class: 'card' }, list.map((a) => h('div', { class: 'row' },
      h('span', { class: 'grow' }, a.name),
      h('b', { class: a.balance < 0 ? 'expense' : '' }, money(a.balance, a.currency)),
      list.length > 1 ? h('span', { class: 'safe-acts' },
        h('button', { class: 'link small', onclick: () => deposit(a) }, 'Покласти'),
        h('button', { class: 'link small', onclick: () => withdraw(a) }, 'Взяти')) : null,
      h('button', { class: 'link small', 'aria-label': `Налаштувати ${a.name}`, onclick: () => { sheet.close(); openAccountEditor(st.accounts.find((x) => x.id === a.id)); } }, '⚙️')))),
    list.length === 1 ? h('div', { class: 'btn-pair' },
      h('button', { class: 'btn primary', onclick: () => deposit(list[0]) }, '⬇️ Покласти'),
      h('button', { class: 'btn ghost', onclick: () => withdraw(list[0]) }, '⬆️ Взяти')) : null,
    h('p', { class: 'hint small' }, 'Покласти чи взяти — це переказ між сейфом і готівкою (або карткою), а не витрата чи дохід. Звіти від цього не змінюються.'),
    h('div', { class: 'field-label' }, 'Останні операції'),
    ops.length ? h('div', { class: 'card' }, ops.map((r) => {
      const into = ids.has(r.to) && !ids.has(r.acc);
      const sign = r.t === 'x' ? (into ? 1 : -1) : (r.t === 'i' ? 1 : -1);
      const amt = r.t === 'x' && into && r.a2 ? r.a2 : r.a;
      const cur = r.t === 'x' && into && r.c2 ? r.c2 : r.c;
      const label = r.t === 'x' ? (into ? `⬇️ з «${M.accountName(st, r.acc)}»` : `⬆️ у «${M.accountName(st, r.to)}»`) : (r.cat || r.n || '—');
      return h('button', { class: 'list-row', onclick: () => { sheet.close(); openEditor(r); } },
        h('span', { class: 'grow' }, label, h('span', { class: 'hint small' }, ` · ${R.fmtDate(r.d)}`)),
        h('b', { class: sign > 0 ? 'income' : '' }, money(sign * amt, cur, true)));
    })) : h('p', { class: 'hint small' }, 'Ще немає операцій.'),
    listBtn('＋ Сейф в іншій валюті', () => { sheet.close(); openSafeCreate(); }),
  ].filter(Boolean));
}

function openSafeCreate() {
  const st = state.settings;
  const used = new Set(M.safeAccounts(st).map((a) => a.currency));
  let currency = used.has(st.currency) ? (M.CURRENCIES.find((c) => !used.has(c)) || st.currency) : st.currency;
  const amount = h('input', { inputmode: 'decimal', placeholder: '0' });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Створити');
  const sheet = openSheet(used.size ? '🔒 Сейф в іншій валюті' : '🔒 Створити сейф');
  sheet.body.append(h('form', {
    onsubmit: (e) => {
      e.preventDefault();
      const raw = amount.value.trim();
      const start = raw ? R.parseAmount(raw) : 0;
      if (raw && start == null) { toast('Невірна сума', 'err'); return; }
      if (used.has(currency)) { toast('Сейф у цій валюті вже є', 'err'); return; }
      const sym = R.fmtMoney(0, currency).replace(/[\d\s.,]/g, '');
      st.accounts.push({
        id: 'safe_' + C.newId().slice(0, 10), name: currency === st.currency ? '🔒 Сейф' : `🔒 Сейф ${sym}`,
        currency, start: start || 0, archived: false, hideBal: false, safe: true,
      });
      busy(btn, 'Зберігаю…', async () => { await saveSettings(); sheet.close(); nav.rerender(); openSafe(); });
    },
  },
  h('div', { class: 'field-label' }, 'Валюта'), select(M.CURRENCIES.map((c) => [c, c]), currency, (v) => { currency = v; }),
  h('div', { class: 'field-label' }, 'Скільки там уже лежить'), amount,
  h('p', { class: 'hint small' }, 'Це не дохід, а стартовий залишок. Далі кладеш і береш кнопками в сейфі.'),
  btn));
  amount.focus();
}

/**
 * Наводимо лад в операціях Моно за новими правилами: «Інше» і «Перекази…» → точніші категорії,
 * «Приват я» → переказ на свою картку, оплата + її повернення → «скасовано» (не рахується).
 */
async function recategorizeMono(btn) {
  const st = state.settings;
  // спершу пари між своїми картками Моно (зокрема ₴ → $): їхні записи далі не чіпаємо
  const ownPairs = M.findOwnTransferPairs(state.records);
  const inPairs = new Set(ownPairs.flatMap(({ out, inn }) => [out.id, inn.id]));
  const list = M.reclassifyMono(st, state.records).filter(([r]) => !inPairs.has(r.id));
  const reversals = M.findReversalPairs(state.records.filter((r) => !inPairs.has(r.id))).length;
  if (!list.length && !reversals && !ownPairs.length) { toast('Усе вже розкладено — змінювати нічого'); return; }
  const by = new Map();
  let own = 0;
  for (const [, patch] of list) {
    if (patch.t === 'x') own++; else by.set(patch.cat, (by.get(patch.cat) || 0) + 1);
  }
  const lines = [...by].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([c, n]) => `${c}: ${n}`);
  if (by.size > 6) lines.push('…');
  if (own) lines.push(`↔ на свої картки (переказ, не витрата): ${own}`);
  if (ownPairs.length) lines.push(`↔ між своїми картками Моно: ${ownPairs.length}`);
  if (reversals) lines.push(`↩️ скасовані оплати (не рахувати): ${reversals}`);
  const total = list.length + reversals * 2 + ownPairs.length * 2;
  // найважливіше — перекази собі і скасування — ставимо на початок, бо вікно Telegram обрізає довгий текст
  lines.sort((a, b) => (/^[↔↩]/.test(b) ? 1 : 0) - (/^[↔↩]/.test(a) ? 1 : 0));
  if (!(await confirmDialog(`Змінити ${total} операцій?\n${lines.join('\n')}`))) return;
  await busy(btn, 'Перерозкладаю…', async () => {
    for (let i = 0; i < ownPairs.length; i++) {
      const { out, inn } = ownPairs[i];
      btn.textContent = `Свої картки ${i + 1} з ${ownPairs.length}…`;
      const merged = M.mergeOwnTransfer(out, inn);
      await saveRecord({ ...merged, ph: [...(out.ph || []), ...(inn.ph || [])], fisc: out.fisc, cm: out.cm || inn.cm }, out.id);
      await removeRecord({ ...inn, ph: [] }); // фото (якщо були) переїхали в об'єднаний запис
    }
    for (let i = 0; i < list.length; i++) {
      const [rec, patch] = list[i];
      btn.textContent = `Перерозкладаю ${i + 1} з ${list.length}…`;
      await saveRecord({ ...rec, ...patch }, rec.id);
    }
    if (reversals) { btn.textContent = 'Скасовані оплати…'; await markReversals(); }
    nav.rerender();
    toast(`Готово: змінено ${total}`);
  });
}

/**
 * «Мої картки»: які отримувачі з «Перекази…» — це насправді я (інша моя картка). Для кожного — правило
 * «опис → переказ на мій рахунок»; воно діє і на старі операції, і на нові (в обидва боки).
 */
function openOwnCards() {
  const st = state.settings;
  const sheet = openSheet('↔ Мої картки');
  draw();

  function applyRule(key) {
    const list = M.reclassifyMono(st, state.records).filter(([r]) => M.ruleKey(M.monoDesc(r)) === key && r.t !== 'x');
    return (async () => {
      for (const [rec, patch] of list) if (patch.t === 'x') await saveRecord({ ...rec, ...patch }, rec.id);
      return list.filter(([, p]) => p.t === 'x').length;
    })();
  }

  async function pickAccount(key, label, currency, onPick) {
    if (M.isGenericDesc(key) && !(await confirmDialog(`«${label}» — так Моно підписує й перекази іншим людям. Точно всі вони — тобі на свою картку?`))) return;
    // картки, на яких ці операції і так відбуваються, не пропонуємо: переказ «з картки на неї ж» не буває
    const own = new Set(state.records.filter((r) => r.src === 'mono' && M.ruleKey(M.monoDesc(r)) === key).map((r) => r.acc));
    const pick = openSheet('Куди ці перекази?');
    const options = st.accounts.filter((a) => !a.archived && a.currency === currency && !own.has(a.id));
    pick.body.append(
      h('p', { class: 'hint' }, `«${label}» — це гроші між тобою і твоїм рахунком:`),
      ...options.map((a) => h('button', { class: 'list-row', onclick: () => { pick.close(); onPick(a.id); } }, h('span', { class: 'grow' }, a.name))),
      options.length ? null : h('p', {}, 'Немає жодного іншого рахунку в цій валюті.'),
      h('p', { class: 'hint small' }, 'Немає потрібного? Додай рахунок у Налаштування → Рахунки (тієї ж валюти). Перекази між картками Моно, зокрема ₴ → $, правил не потребують — вони склеюються самі.'));
  }

  /** Усі операції з цим отримувачем: дата, час, картка, сума — щоб згадати, чи це був ти. */
  function showOps(key, label) {
    const ops = state.records.filter((r) => r.src === 'mono' && M.ruleKey(M.monoDesc(r)) === key)
      .sort((a, b) => (a.d === b.d ? (b.ca || 0) - (a.ca || 0) : a.d < b.d ? 1 : -1));
    const sums = new Map();
    for (const r of ops) {
      const k = `${r.t === 'i' || (r.t === 'x' && r.to === r.acc) ? 'in' : 'out'}|${r.c}`;
      sums.set(k, (sums.get(k) || 0) + r.a);
    }
    const total = [...sums].map(([k, a]) => { const [dir, c] = k.split('|'); return `${dir === 'in' ? 'від нього' : 'йому'} ${money(dir === 'in' ? a : -a, c, true)}`; }).join(' · ');
    const view = openSheet(`«${label}»`);
    view.body.append(
      h('p', { class: 'hint' }, `${ops.length} операцій: ${total}`),
      h('div', { class: 'card' }, ops.map((r) => {
        const isX = r.t === 'x';
        const inc = r.t === 'i';
        const card = M.accountName(st, r.acc);
        const time = r.ca ? new Date(r.ca).toTimeString().slice(0, 5) : '';
        const kind = isX ? `↔ ${M.accountName(st, r.acc)} → ${M.accountName(st, r.to)}` : r.rv ? '↩️ скасовано' : r.cat;
        return h('button', { class: 'tx', onclick: () => openEditor(r) },
          h('div', { class: 'tx-main' },
            h('div', { class: 'tx-cat' }, `${R.fmtDayTitle(r.d)}${time ? ', ' + time : ''}`),
            h('div', { class: 'tx-note' }, [isX ? '' : card, kind, r.cm ? '💬 ' + r.cm.split('\n')[0] : ''].filter(Boolean).join(' · '))),
          h('div', { class: `tx-amt ${isX ? 'neutral' : inc ? 'income' : ''}` }, money(inc ? r.a : -r.a, r.c, true)));
      })));
  }

  function addRule(key, label, accId, btn) {
    st.rules[key] = { t: 'x', to: accId };
    busy(btn, 'Зберігаю…', async () => {
      await saveSettings();
      const n = await applyRule(key);
      nav.rerender();
      toast(`«${label}» → ${M.accountName(st, accId)}${n ? `, змінено операцій: ${n}` : ''}`);
      draw();
    });
  }

  function draw() {
    const rules = Object.entries(st.rules).filter(([, r]) => r.t === 'x');
    const catRules = Object.entries(st.rules).filter(([, r]) => r.t !== 'x');
    // кандидати: отримувачі з «Перекази…» серед операцій Моно, найчастіші
    const groups = new Map();
    for (const r of state.records) {
      if (r.src !== 'mono' || (r.t !== 'e' && r.t !== 'i') || r.rv || !/перекази/i.test(r.cat || '')) continue;
      const label = M.monoDesc(r);
      const key = M.ruleKey(label);
      if (!key || st.rules[key]) continue;
      const g = groups.get(key) || { key, label, n: 0, c: r.c, last: '' };
      g.n++;
      if (r.d > g.last) g.last = r.d;
      groups.set(key, g);
    }
    const cand = [...groups.values()].sort((a, b) => b.n - a.n).slice(0, 25);
    const monoCards = Object.values(st.mono?.accounts || {}).map((a) => M.accountName(st, a.acc)).join(', ');

    const input = h('input', { type: 'text', maxlength: 60, placeholder: 'Як у Моно, напр. «Руслан П.»' });
    const accSel = select(st.accounts.filter((a) => !a.archived).map((a) => [a.id, a.name]), st.accounts.find((a) => a.id === 'privat') ? 'privat' : st.accounts[0]?.id, () => {});
    const addBtn = h('button', { class: 'btn small', type: 'submit' }, 'Додати');

    sheet.body.replaceChildren(
      h('div', { class: 'card' },
        h('p', {}, 'Як це працює'),
        h('p', { class: 'hint small' }, 'Моно підписує кожен переказ, напр. «Від: Іван П.» або «Приват я». Правило каже застосунку: операції з таким підписом — це мої гроші між моїми рахунками, тож не рахувати їх ні витратою, ні доходом. Правило діє в обидва боки й на старі операції.'),
        h('p', { class: 'hint small' }, 'Правило НЕ потрібне, якщо обидві картки — Моно і підключені (зокрема ₴ → $): такі перекази склеюються самі. Не став правило на загальний підпис на кшталт «Переказ на картку» — так Моно підписує й перекази іншим людям.')),
      h('div', { class: 'field-label' }, 'Рахується само'),
      h('div', { class: 'card' },
        h('p', { class: 'hint small' }, `🏦 Між підключеними картками Моно (зокрема ₴ → $)${monoCards ? `: ${monoCards}` : ''}.`),
        st.mono ? h('button', { class: 'link small', onclick: () => { sheet.close(); openMonoCards(); } }, '💳 Підключити ще картку Моно (напр. доларову)') : null,
        h('p', { class: 'hint small' }, '💳 «Приват я», «А-Банк я» — на твій рахунок у тому банку.')),
      h('div', { class: 'field-label' }, 'Це я? (з «Перекази людям» і «від людей»)'),
      h('p', { class: 'hint small' }, 'Натисни на ім’я — побачиш усі операції з ним: дату, час, картку і суму.'),
      cand.length
        ? h('div', { class: 'card' }, cand.map((g) => h('div', { class: 'list-row' },
          h('button', { class: 'grow link-row', onclick: () => showOps(g.key, g.label) },
            g.label, h('span', { class: 'hint small' }, `  ×${g.n} · ${g.last ? R.fmtDate(g.last) : ''} ›`)),
          h('button', { class: 'btn small', onclick: (e) => { const b = e.currentTarget; pickAccount(g.key, g.label, g.c, (acc) => addRule(g.key, g.label, acc, b)); } }, 'Це я'))))
        : h('p', { class: 'hint small' }, 'Немає отримувачів, яких ще не розібрано.'),
      catRules.length ? h('div', { class: 'field-label' }, 'Правила категорій («Запам’ятати»)') : null,
      catRules.length ? h('div', { class: 'card' }, catRules.map(([key, r]) => h('div', { class: 'list-row' },
        h('button', { class: 'grow link-row', onclick: () => showOps(key, key) }, `«${key}» → ${r.cat} ›`),
        h('button', { class: 'chip-x', 'aria-label': 'Прибрати', onclick: async () => { delete st.rules[key]; await saveSettings(); draw(); } }, '✕')))) : null,
      h('div', { class: 'field-label' }, 'Мої картки (правила)'),
      rules.length
        ? h('div', { class: 'card' }, rules.map(([key, r]) => {
          const status = M.transferRuleStatus(st, state.records, key, r);
          return h('div', { class: 'rule-item' },
            h('div', { class: 'list-row' },
              h('button', { class: 'grow link-row', onclick: () => showOps(key, key) }, `«${key}» → ${M.accountName(st, r.to) || '?'} ›`),
              h('button', { class: 'chip-x', 'aria-label': 'Прибрати', onclick: async () => { delete st.rules[key]; await saveSettings(); draw(); } }, '✕')),
            status.warn && status.n && !status.works || !M.accountById(st, r.to) || M.isGenericDesc(key)
              ? h('p', { class: 'rule-warn' }, '⚠️ ' + status.warn)
              : h('p', { class: 'hint small' }, status.n ? `✅ Діє: ${status.works} з ${status.n} операцій — переказ, не витрата і не дохід.` : status.warn));
        }))
        : h('p', { class: 'hint small' }, 'Поки немає.'),
      h('form', {
        class: 'inline-form',
        onsubmit: (e) => {
          e.preventDefault();
          const label = input.value.trim();
          const key = M.ruleKey(label);
          if (!key) { toast('Впиши опис, як його показує Моно', 'err'); return; }
          addRule(key, label, accSel.value, addBtn);
        },
      }, input, accSel, addBtn),
      h('p', { class: 'hint small' }, 'Правило діє в обидва боки: переказ туди — «Моно → рахунок», звідти — «рахунок → Моно».'));
  }
}

/** Вікно категорії: перейменувати (зі старими записами), сховати або показати. */
function openCategory(t, cat) {
  const st = state.settings;
  const hidden = M.isHiddenCat(st, t, cat);
  const count = state.records.filter((r) => r.t === t && r.cat === cat).length;
  const sheet = openSheet(t === 'e' ? 'Категорія витрат' : 'Категорія доходів');
  const input = h('input', { type: 'text', maxlength: 40, value: cat, 'aria-label': 'Назва категорії' });
  const renameBtn = h('button', { class: 'btn primary', type: 'submit' }, 'Перейменувати');
  sheet.body.append(
    h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        const name = input.value.trim().replace(/\s+/g, ' ');
        if (!name || name === cat) { sheet.close(); return; }
        if (st.categories[t].includes(name)) { toast('Така категорія вже є', 'err'); return; }
        busy(renameBtn, 'Перейменовую…', async () => {
          const match = M.renameCategory(st, t, cat, name);
          await saveSettings();
          const recs = state.records.filter(match);
          for (let i = 0; i < recs.length; i++) {
            renameBtn.textContent = `Записи ${i + 1} з ${recs.length}…`;
            await saveRecord({ ...recs[i], cat: name }, recs[i].id);
          }
          sheet.close();
          nav.rerender();
          toast(`Перейменовано${recs.length ? `, записів: ${recs.length}` : ''}`);
        });
      },
    },
    h('div', { class: 'field-label' }, 'Назва'), input,
    h('p', { class: 'hint small' }, count ? `Нова назва буде і в ${count} старих записах.` : 'Записів із цією категорією ще немає.'),
    renameBtn),
    h('button', {
      type: 'button', class: 'btn ghost',
      onclick: () => {
        const list = st.ui.hiddenCats[t];
        st.ui.hiddenCats[t] = hidden ? list.filter((x) => x !== cat) : [...list, cat];
        saveSettings().catch((e) => toast(e.message, 'err'));
        sheet.close();
        nav.rerender();
      },
    }, hidden ? '👁 Показати в редакторі' : '🙈 Сховати з редактора'));
}

function categoriesSection(root) {
  const st = state.settings;
  for (const [t, title] of [['e', 'Категорії витрат'], ['i', 'Категорії доходів']]) {
    const input = h('input', { type: 'text', maxlength: 40, placeholder: 'Нова категорія' });
    root.append(...section(title,
      h('p', { class: 'hint small' }, 'Дотик — перейменувати, сховати або показати; ✕ — видалити.'),
      h('div', { class: 'chips' }, st.categories[t].map((cat) => {
        const hidden = M.isHiddenCat(st, t, cat);
        return h('span', { class: `chip removable${hidden ? ' hidden-cat' : ''}` },
          h('button', {
            class: 'chip-toggle', 'aria-label': `Змінити ${cat}`,
            onclick: () => openCategory(t, cat),
          }, hidden ? `🙈 ${cat}` : cat),
          h('button', {
            class: 'chip-del', 'aria-label': `Видалити ${cat}`,
            onclick: async () => {
              if (st.categories[t].length <= 1) { toast('Має лишитись хоча б одна', 'err'); return; }
              if (!(await confirmDialog(`Видалити категорію «${cat}»? Старі записи її збережуть.`))) return;
              st.categories[t] = st.categories[t].filter((x) => x !== cat);
              st.ui.hiddenCats[t] = st.ui.hiddenCats[t].filter((x) => x !== cat);
              saveSettings().catch((e) => toast(e.message, 'err'));
              nav.rerender();
            },
          }, '✕'));
      })),
      h('form', {
        class: 'inline-form',
        onsubmit: (e) => {
          e.preventDefault();
          const name = input.value.trim().replace(/\s+/g, ' ');
          if (!name) return;
          if (st.categories[t].includes(name)) { toast('Така категорія вже є', 'err'); return; }
          st.categories[t].push(name);
          saveSettings().catch((err) => toast(err.message, 'err'));
          nav.rerender();
        },
      }, input, h('button', { class: 'btn small', type: 'submit' }, 'Додати'))));
  }
}

export function renderSettings(root) {
  const st = state.settings;

  safeSection(root);

  root.append(...section('Основне',
    row('Тема (на цьому пристрої)', select(THEMES, currentTheme(), (v) => { saveTheme(v); })),
    row('Основна валюта', select(M.CURRENCIES.map((c) => [c, c]), st.currency, (v) => { st.currency = v; state.report.currency = null; saveSettings(); })),
    row('Автоблокування', select(M.LOCK_OPTIONS.map((m) => [m, `${m} хв`]), st.lockMinutes, (v) => { st.lockMinutes = Number(v); saveSettings(); })),
    row('Рахунок за замовчуванням', select(M.activeAccounts(st).filter((a) => !a.safe).map((a) => [a.id, a.name]), st.defaultAcc, (v) => { st.defaultAcc = v; saveSettings(); }))));

  const loginBox = h('div', {}, h('p', { class: 'hint small' }, 'Завантаження…'));
  loginSection(loginBox).catch((e) => loginBox.replaceChildren(h('p', { class: 'hint' }, e.message)));
  root.append(...section('🔐 Вхід на цьому пристрої', loginBox));
  root.append(...section('🛡 Безпека',
    listBtn('🔑 Змінити пароль', openChangePassword),
    listBtn('🧾 Новий код відновлення', openNewRecovery),
    listBtn('🔒 Заблокувати зараз', () => nav.lock())));

  root.append(...section('👁 Що показувати',
    h('p', { class: 'hint small' }, 'Сховані розділи зникають з головного екрана і з редактора. Дані не видаляються — увімкнеш, і все повернеться.'),
    M.SECTIONS.map(([key, label]) => {
      const box = h('input', { type: 'checkbox', checked: !st.ui.hide[key] });
      box.addEventListener('change', () => {
        st.ui.hide[key] = !box.checked;
        saveSettings().catch((e) => toast(e.message, 'err'));
      });
      return h('label', { class: 'check-row toggle-row' }, h('span', { class: 'grow' }, label), box);
    })));

  const m = st.mono;
  const hasMono = state.records.some((r) => r.src === 'mono');
  const recatBtn = hasMono ? listBtn('🗂 Перерозкласти операції Моно', (e) => recategorizeMono(e.currentTarget)) : null;
  const ownBtn = hasMono ? listBtn('↔ Мої картки (перекази собі)', openOwnCards) : null;
  root.append(...section('🏦 Монобанк', ...(m ? [
    row('Картки', h('b', {}, Object.values(m.accounts).map((a) => M.accountName(st, a.acc)).join(', '))),
    row('Зв’язок', h('span', { class: 'hint' }, m.via === 'proxy' ? 'через сервер (Cloudflare)' : 'напряму з телефона')),
    row(h('button', { class: 'link-row', onclick: openOwnCards }, 'Правила категорій і мої картки ›'), h('span', {}, String(Object.keys(st.rules).length),
      Object.keys(st.rules).length ? h('button', { class: 'link small', onclick: async () => { st.rules = {}; await saveSettings(); nav.rerender(); } }, 'очистити') : null)),
    listBtn('🔄 Синхронізувати зараз (31 день)', () => syncNow({ days: 31 })),
    listBtn(historyJob() ? `▶️ Імпорт історії: продовжити (~${historyMinutesLeft()} хв)` : '📥 Підтягнути історію (рік або вся)', openMonoHistory),
    listBtn('💳 Картки Моно (додати / прибрати)', openMonoCards),
    ownBtn,
    recatBtn,
    listBtn('Відключити Монобанк', async () => {
      if (!(await confirmDialog('Відключити Монобанк? Уже імпортовані операції залишаться.'))) return;
      await disconnectMono();
      toast('Монобанк відключено');
      nav.rerender();
    }, 'danger'),
  ] : [
    h('p', { class: 'hint' }, 'Операції з карток Моно з’являтимуться автоматично з позначкою 🏦. Сервер бачить їх лише в зашифрованому вигляді.'),
    listBtn('Підключити Монобанк', openMonoConnect),
    ownBtn,
    recatBtn,
  ])));

  const balances = M.accountBalances(state.records, st);
  root.append(...section('💳 Рахунки',
    balances.map((a) => h('button', { class: 'list-row', onclick: () => openAccountEditor(st.accounts.find((x) => x.id === a.id)) },
      h('span', { class: `grow${a.archived ? ' hint' : ''}` }, a.name, a.archived ? ' (архів)' : ''),
      a.safe ? h('span', { class: 'hint', title: 'Сейф' }, '🔒') : a.hideBal ? h('span', { class: 'hint', title: 'Залишок схований' }, '🙈') : h('b', {}, money(a.bank ?? a.balance, a.currency)),
      h('span', { class: 'chev' }, '›'))),
    listBtn('＋ Додати рахунок', () => openAccountEditor(null))));

  root.append(...section('⚡ Швидкі кнопки і регулярні платежі',
    st.templates.length ? st.templates.map((t) => h('button', { class: 'list-row', onclick: () => openTemplateEditor(t) },
      h('span', { class: 'grow' }, t.title, h('span', { class: 'hint small' },
        [t.quick ? ' ⚡' : '', t.day ? ` 🔁 ${t.day}-го` : ''].join(''))),
      h('b', {}, t.a ? money(t.a, t.c) : '—'), h('span', { class: 'chev' }, '›')))
      : h('p', { class: 'hint small' }, 'Ще немає. Напр. «🚗 Попутка 60 ₴» — одним дотиком з головного екрана.'),
    listBtn('＋ Додати', () => openTemplateEditor(null))));

  root.append(...section('🎯 Бюджети',
    h('p', { class: 'hint small' }, Object.keys(st.budgets).length ? `Встановлено для ${Object.keys(st.budgets).length} категорій` : 'Ліміти витрат на місяць по категоріях'),
    listBtn('Налаштувати бюджети', openBudgets)));

  categoriesSection(root);

  root.append(...section('Дані',
    row('Усього записів', h('b', {}, String(state.records.length))),
    row('Місце під фото', photoStatus()),
    row('Автоматичний бекап', backupStatus()),
    listBtn('❓ Як працює бекап', openBackupHelp),
    listBtn('🔐 Зберегти зашифровану копію', (e) => saveEncryptedCopy(e.currentTarget)),
    listBtn('📤 Експорт у CSV', openExport)));

  root.append(h('p', { class: 'hint small center about' },
    'AES-256-GCM · PBKDF2-SHA256 (600 000 ітерацій). Ключ існує лише в пам’яті цього пристрою, поки сейф відкритий.',
    h('br'), `FinVault v${VERSION}`));
}
