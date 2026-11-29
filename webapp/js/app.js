// Старт, вхід (пароль / PIN / код відновлення), головний каркас, автоблокування.
import * as C from './crypto.js';
import * as M from './model.js';
import * as R from './reports.js';
import { api } from './api.js';
import { CONFIG } from './config.js';
import { state, nav, loadData, clearSession, saveSettings } from './store.js';
import { h, tg, ver, show, toast, haptic, busy, copyText, pinPad, closeAllSheets, sheets, openSheet, backNav } from './ui.js';
import {
  getDeviceLock, unlockWithPin, unlockAuto, unlockBio, forgetDeviceLock, pinCreator, createPin, pinSkipped, setPinSkipped,
  bioInfo,
} from './pin.js';
import { initTheme } from './theme.js';
import { importInbox, historyJob } from './mono.js';
import { forgetPhotos } from './receipts.js';
import { renderReport } from './overview.js';
import { renderHistory } from './history.js';
import { renderSettings, codeBlock } from './settings.js';
import { openEditor } from './editor.js';
import { checkRecords, remember } from './guard.js';
import { updateIfNeeded, latestVersion, isNewer, reloadTo } from './update.js';
import { VERSION } from './version.js';

const IN_TG = !!tg?.initData;

function authScreen(icon, title, text, ...content) {
  show(h('div', { class: 'auth' },
    h('div', { class: 'logo' }, icon),
    h('h1', {}, title),
    text ? h('p', { class: 'hint' }, text) : null,
    ...content));
}

const pwInput = (placeholder, autocomplete = 'current-password') => h('input', { type: 'password', placeholder, autocomplete, required: true });

function renderError(text, retry) {
  authScreen('⚠️', 'Щось пішло не так', text, retry ? h('button', { class: 'btn primary', onclick: retry }, 'Спробувати ще') : null);
}

// ---------- Після розблокування ----------

async function afterUnlock(dek, settingsBlob, { dekX = null, offerPin = false } = {}) {
  const { bad, settingsError } = await loadData(dek, settingsBlob);
  if (settingsError) toast('Не вдалося розшифрувати налаштування', 'err');
  else if (bad) toast(`${bad} записів не розшифровано (пошкоджені?)`, 'err');
  if (offerPin && dekX && !(await getDeviceLock()) && !(await pinSkipped())) {
    renderPinOffer(dekX);
    return;
  }
  enterMain();
}

function enterMain() {
  state.tab = 'report';
  Object.assign(state.report, { anchor: R.today(), sel: null });
  state.history = { q: '', filter: null, src: 'all', limit: 150 };
  state.lastActive = Date.now();
  state.mask = false; // після входу суми видно; 👁 закриває їх до наступного входу
  renderMain();
  importInbox().catch((e) => console.warn('Моно:', e.message));
  if (historyJob()) toast('📥 Імпорт історії Моно на паузі — продовжи в Налаштуваннях → Монобанк');
  checkRecords(state.settings?.vid, state.records).then((res) => { if (res.alarm) showRecordsAlarm(res); }).catch(() => {});
}

/** Записів поменшало без видалень на цьому пристрої, або зникли найновіші (стара копія бази). */
function showRecordsAlarm({ prev, now, rollback }) {
  haptic('error');
  const lost = prev.n - now.n;
  const sheet = openSheet('⚠️ З сервера зникли записи');
  sheet.body.append(...[
    h('p', {}, lost > 0
      ? `Минулого разу на цьому пристрої було ${prev.n} записів, зараз — ${now.n} (на ${lost} менше).`
      : `Кількість записів та сама (${now.n}), але найновіші зникли.`),
    rollback ? h('p', { class: 'hint' }, 'Схоже, на сервері опинилась старіша копія бази.') : null,
    h('p', { class: 'hint' }, 'Якщо ти сам видаляв записи на іншому пристрої або щойно відновив старий бекап — усе гаразд.'),
    h('p', { class: 'hint' }, 'Якщо ні — нічого не змінюй і віднови дані з бекапу: у чаті бота бекапів знайди файл за день до зникнення і виконай кроки з README, розділ «Відновлення».'),
    h('button', { class: 'btn primary', onclick: async () => { await remember(state.settings?.vid, state.records); sheet.close(); toast('Запам’ятав новий стан'); } },
      'Це я — усе гаразд'),
    h('button', { class: 'btn ghost', onclick: () => sheet.close() }, 'Нагадати при наступному вході'),
  ].filter(Boolean)); // append(null) вставив би текст «null»
}

function renderPinOffer(dekX) {
  const box = h('div', {});
  authScreen('🔢', 'Швидкий вхід', 'Створи 6-значний PIN, щоб не вводити пароль щоразу. Пароль знадобиться, якщо забудеш PIN.',
    box,
    h('p', { class: 'hint small' }, 'Відбиток, Face ID або вхід без PIN можна обрати пізніше в Налаштуваннях.'),
    h('button', { class: 'link', onclick: async () => { await setPinSkipped(); enterMain(); } }, 'Пізніше'));
  pinCreator(box, {
    onDone: async (pin) => {
      await createPin(pin, dekX);
      haptic('success');
      toast('PIN збережено');
      enterMain();
    },
  });
}

// ---------- Екрани входу ----------

function renderSetup() {
  const pw = pwInput('Пароль (мінімум 10 символів)', 'new-password');
  const pw2 = pwInput('Повтори пароль', 'new-password');
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Створити сейф');
  const form = h('form', {
    onsubmit: (e) => {
      e.preventDefault();
      if (pw.value.length < 10) { toast('Мінімум 10 символів', 'err'); return; }
      if (pw.value !== pw2.value) { toast('Паролі не збігаються', 'err'); return; }
      busy(btn, 'Шифрую…', async () => {
        const { meta, dek, dekX, recoveryCode } = await C.createVault(pw.value);
        const settings = M.mergeSettings({ v: 2 });
        settings.vid = C.newId();
        await api.createVault(meta, await C.encryptSettings(dek, settings));
        Object.assign(state, { meta, dek, settings, records: [], lastActive: Date.now() });
        renderRecoveryCode(recoveryCode, () => renderPinOffer(dekX));
      });
    },
  }, pw, pw2, btn);
  authScreen('🔐', 'Новий сейф',
    'Усе шифрується на цьому пристрої. Сервер зберігає лише шифр — ні сум, ні категорій, ні дат. Логін — твій Telegram, тож вводиш лише пароль.',
    form,
    h('p', { class: 'hint small' }, 'Порада: 4–5 випадкових слів, напр. «кіт ракета суп вітрило 42». Пароль ніде не зберігається.'));
  pw.focus();
}

function renderRecoveryCode(code, onNext) {
  const check = h('input', { type: 'checkbox', id: 'saved' });
  const next = h('button', { class: 'btn primary', disabled: true, onclick: onNext }, 'Продовжити');
  check.addEventListener('change', () => { next.disabled = !check.checked; });
  authScreen('🧾', 'Код відновлення',
    'Якщо забудеш пароль, тільки цей код поверне доступ. Запиши його на папір або в менеджер паролів. Більше він не покажеться.',
    codeBlock(code),
    h('button', { class: 'btn ghost', onclick: () => copyText(code) }, 'Скопіювати'),
    h('label', { class: 'check', for: 'saved' }, check, ' Я зберіг код у безпечному місці'),
    next);
}

/** manual = заблоковано вручну / через неактивність (тоді автовхід не спрацьовує сам, а чекає дотику). */
async function renderLock(message, { manual = false } = {}) {
  const lock = await getDeviceLock();
  if (!lock) { renderUnlock(message); return; }
  if (lock.mode === 'pin') renderPinUnlock(message);
  else if (lock.mode === 'bio') renderBioUnlock(message);
  else if (lock.mode === 'auto') {
    if (manual) renderAutoLocked(message); else autoUnlock();
  } else renderUnlock(message);
}

async function slotFailed(e) {
  if (e.status === 410 || e.status === 404) {
    await forgetDeviceLock();
    renderUnlock(e.status === 410 ? 'PIN скинуто після 5 невдалих спроб — увійди паролем' : 'Швидкий вхід на цьому пристрої більше не діє — увійди паролем');
    return true;
  }
  return false;
}

async function finishSlotUnlock(dek) {
  const v = await api.getVault();
  state.meta = v.meta;
  state.backupAt = v.backup_at ?? null;
  state.photos = v.photos ?? null;
  await afterUnlock(dek, v.settings);
  haptic('success');
}

function renderAutoLocked(message) {
  const btn = h('button', { class: 'btn primary', onclick: () => autoUnlock() }, 'Відкрити');
  authScreen('🔒', 'Сейф заблоковано', message || null, btn, h('button', { class: 'link', onclick: () => renderUnlock() }, 'Увійти паролем'));
}

async function autoUnlock() {
  authScreen('⏳', 'Відкриваю…', null);
  try {
    await finishSlotUnlock(await unlockAuto());
  } catch (e) {
    if (!(await slotFailed(e))) renderAutoLocked(e.message || 'Не вдалося відкрити');
  }
}

function renderBioUnlock(message) {
  const status = h('p', { class: 'hint' }, message || '');
  let busyNow = false;
  const tryBio = async () => {
    if (busyNow) return;
    busyNow = true;
    status.textContent = 'Підтверди…';
    status.classList.remove('expense');
    try {
      const dek = await unlockBio();
      if (!dek) { status.textContent = 'Скасовано. Спробуй ще раз або увійди паролем.'; return; }
      await finishSlotUnlock(dek);
    } catch (e) {
      if (!(await slotFailed(e))) { status.textContent = e.message || 'Не вдалося'; status.classList.add('expense'); }
    } finally {
      busyNow = false;
    }
  };
  const btn = h('button', { class: 'btn primary', onclick: tryBio }, 'Увійти');
  authScreen('👆', 'Сейф заблоковано', null, status, btn, h('button', { class: 'link', onclick: () => renderUnlock() }, 'Увійти паролем'));
  bioInfo().then((info) => {
    btn.textContent = info.type === 'face' ? 'Увійти через Face ID' : 'Увійти відбитком';
    if (!document.hidden) tryBio();
  });
}

function renderPinUnlock(message) {
  const pad = pinPad({
    message: message || 'Введи PIN',
    onComplete: async (pin, ctl) => {
      ctl.message('Перевіряю…');
      let dek;
      try {
        dek = await unlockWithPin(pin);
      } catch (e) {
        if (e.data?.error === 'wrong_pin') { haptic('error'); ctl.reset(`Невірний PIN. Залишилось спроб: ${e.data.left}`, true); return; }
        if (await slotFailed(e)) return;
        ctl.reset(e.message || 'Помилка', true);
        return;
      }
      await finishSlotUnlock(dek);
    },
  });
  authScreen('🔒', 'Сейф заблоковано', null, pad.el, h('button', { class: 'link', onclick: () => renderUnlock() }, 'Увійти паролем'));
}

function renderUnlock(message) {
  const pw = pwInput('Пароль');
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Розблокувати');
  const form = h('form', {
    onsubmit: (e) => {
      e.preventDefault();
      busy(btn, 'Розшифровую…', async () => {
        const v = await api.getVault();
        if (!v.exists) { renderSetup(); return; }
        state.meta = v.meta;
        state.backupAt = v.backup_at ?? null;
        state.photos = v.photos ?? null;
        let dekX;
        try {
          dekX = await C.unlockWithPassword(v.meta, pw.value, true);
        } catch (err) {
          if (!(err instanceof C.WrongSecretError)) throw err;
          haptic('error');
          toast('Невірний пароль', 'err');
          pw.select();
          return;
        }
        await afterUnlock(await C.toWorkingKey(dekX), v.settings, { dekX, offerPin: true });
        haptic('success');
      });
    },
  }, pw, btn);
  authScreen('🔒', 'Сейф заблоковано', message || null, form,
    h('button', { class: 'link', onclick: renderRecover }, 'Забув пароль?'));
  pw.focus();
}

function renderRecover() {
  const code = h('input', { type: 'text', placeholder: 'XXXXX-XXXXX-XXXXX-XXXXX-XXXXX', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', required: true });
  const pw = pwInput('Новий пароль (мін. 10 символів)', 'new-password');
  const pw2 = pwInput('Повтори новий пароль', 'new-password');
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Відновити доступ');
  const form = h('form', {
    onsubmit: (e) => {
      e.preventDefault();
      if (pw.value.length < 10) { toast('Мінімум 10 символів', 'err'); return; }
      if (pw.value !== pw2.value) { toast('Паролі не збігаються', 'err'); return; }
      busy(btn, 'Перевіряю…', async () => {
        const v = await api.getVault();
        let dekX;
        try {
          dekX = await C.unlockWithRecovery(v.meta, code.value, true);
        } catch (err) {
          if (!(err instanceof C.WrongSecretError)) throw err;
          toast('Невірний код відновлення', 'err');
          return;
        }
        const meta = await C.changePassword(v.meta, dekX, pw.value);
        await api.updateVault({ meta });
        state.meta = meta;
        toast('Пароль змінено');
        await afterUnlock(await C.toWorkingKey(dekX), v.settings, { dekX, offerPin: true });
      });
    },
  }, code, pw, pw2, btn);
  authScreen('🧾', 'Відновлення', 'Введи код відновлення і новий пароль.', form,
    h('button', { class: 'link', onclick: () => renderUnlock() }, '← Назад'));
  code.focus();
}

// ---------- Головний каркас ----------

function rerender() {
  if (!state.dek) return;
  const y = window.scrollY;
  renderMain();
  window.scrollTo(0, y);
}

function renderMain() {
  if (!state.dek) { renderLock(); return; }
  const content = h('main', { class: 'content' });
  const tabs = [['report', '📊', 'Огляд'], ['history', '📜', 'Історія'], ['settings', '⚙️', 'Налаштування']];
  const navBar = h('nav', { class: 'tabbar' }, tabs.map(([id, icon, label]) => h('button', {
    class: `tab${state.tab === id ? ' active' : ''}`,
    onclick: () => {
      // Вкладка «Історія» з нижньої панелі — завжди повний список: фільтр з Огляду і пошук не «залипають»
      if (id === 'history' && state.tab !== 'history') state.history = { ...state.history, q: '', filter: null, limit: 150 };
      state.tab = id;
      renderMain();
      window.scrollTo(0, 0);
    },
  }, h('span', { class: 'tab-icon' }, icon), h('span', {}, label))));
  const fab = state.tab === 'settings' ? null : h('button', {
    class: 'fab', 'aria-label': 'Додати запис',
    onclick: () => openEditor(null, { t: state.tab === 'report' && state.report.type === 'i' ? 'i' : 'e' }),
  }, '+');
  show(h('div', { class: 'main' }, content, fab, navBar));
  if (state.tab === 'report') renderReport(content);
  else if (state.tab === 'history') renderHistory(content);
  else renderSettings(content);
}

function lock(reason) {
  if (!state.dek) return;
  clearSession();
  forgetPhotos();
  closeAllSheets();
  renderLock(reason, { manual: true });
}

nav.renderMain = renderMain;
nav.rerender = rerender;
nav.lock = lock;

function checkIdle() {
  if (!state.dek) return;
  const limit = (state.settings?.lockMinutes || 5) * 60_000;
  if (Date.now() - state.lastActive > limit) lock('Заблоковано через неактивність');
}

// ---------- Старт ----------

async function boot() {
  if (tg) {
    tg.ready();
    tg.expand?.();
    if (ver('7.7')) tg.disableVerticalSwipes();
    // «Назад» (кнопка Telegram або жест / кнопка Android): спершу закриває вікно, далі — з Історії
    // чи Налаштувань на Огляд; на Огляді кнопка схована, тож «назад» закриває застосунок, як звично
    backNav.canGoBack = () => !!state.dek && state.tab !== 'report';
    backNav.goBack = () => { state.tab = 'report'; renderMain(); window.scrollTo(0, 0); };
    if (ver('6.1')) {
      tg.BackButton.onClick(() => {
        if (sheets.length) sheets[sheets.length - 1].close();
        else if (backNav.canGoBack()) backNav.goBack();
      });
    }
  }
  initTheme();
  if (!IN_TG && !CONFIG.LOCAL) {
    authScreen('🤖', 'Відкрий через Telegram', 'Цей застосунок працює тільки як Mini App у твоєму Telegram-боті.');
    return;
  }
  if (CONFIG.API_URL.includes('YOUR-NAME')) {
    authScreen('🛠️', 'Майже готово', 'Впиши адресу свого Worker у webapp/js/config.js (API_URL) і запуш ще раз.');
    return;
  }
  authScreen('⏳', 'Завантаження…', null);
  // паралельно перевіряємо, чи не лежить на сайті новіша версія (кеш Telegram / GitHub Pages)
  const updating = CONFIG.LOCAL ? Promise.resolve(false) : updateIfNeeded();
  try {
    const [v, reloading] = await Promise.all([api.getVault(), updating]);
    if (reloading) return; // сторінка вже перезавантажується на нову версію
    state.meta = v.exists ? v.meta : null;
    state.backupAt = v.backup_at ?? null;
    state.photos = v.photos ?? null;
    if (v.exists) await renderLock(); else renderSetup();
  } catch (e) {
    renderError(e.message, boot);
  }
}

for (const ev of ['pointerdown', 'keydown', 'input', 'scroll']) {
  document.addEventListener(ev, () => { state.lastActive = Date.now(); }, { passive: true, capture: true });
}
let lastUpdateCheck = Date.now();
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  checkIdle();
  if (state.dek && state.settings?.mono) importInbox().catch(() => {});
  // застосунок довго висів відкритим — раз на 30 хв питаємо, чи є оновлення (без примусового перезавантаження)
  if (!CONFIG.LOCAL && Date.now() - lastUpdateCheck > 30 * 60_000) {
    lastUpdateCheck = Date.now();
    latestVersion().then((latest) => {
      if (latest && isNewer(latest, VERSION)) toast(`Є нова версія v${latest}`, '', { label: 'Оновити', fn: () => reloadTo(latest) });
    }).catch(() => {});
  }
});
setInterval(checkIdle, 10_000);

// для дебагу в консолі під час локальної розробки
if (CONFIG.LOCAL) window.__fv = { state, saveSettings };

boot();
