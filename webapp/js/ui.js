// DOM-хелпери і спільні елементи інтерфейсу. Тільки textContent — жодного innerHTML.

export const tg = window.Telegram?.WebApp;
export const ver = (v) => !!tg?.isVersionAtLeast?.(v);

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function s(tag, attrs, text) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
  if (text != null) el.textContent = text;
  return el;
}

const $app = () => document.getElementById('app');
export function show(...nodes) {
  setKeyHandler(null);
  $app().replaceChildren(...nodes.filter(Boolean));
  syncBackButton(); // новий екран — кнопка «Назад» Telegram (і «назад» Android) показується лише там, де є куди повертатись
}

// ---------- Сповіщення (з кнопкою дії, напр. «Скасувати») ----------

let toastTimer;
export function toast(msg, kind = '', action = null) {
  let el = document.getElementById('toast');
  if (!el) { el = h('div', { id: 'toast', role: 'status' }); document.body.append(el); }
  el.replaceChildren(h('span', {}, msg));
  if (action) {
    el.append(h('button', {
      class: 'toast-action',
      onclick: () => { el.className = 'toast'; action.fn(); },
    }, action.label));
  }
  el.className = `toast show ${kind}${action ? ' has-action' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, action ? 5000 : 2800);
}

export function haptic(type) {
  if (!ver('6.1')) return;
  if (type === 'light') tg.HapticFeedback.impactOccurred('light');
  else tg.HapticFeedback.notificationOccurred(type);
}

export function confirmDialog(text) {
  // вікно Telegram приймає до 256 символів — довше обрізаємо, інакше воно кидає помилку й не з'являється
  const msg = String(text).length > 250 ? String(text).slice(0, 249) + '…' : String(text);
  return new Promise((resolve) => {
    if (ver('6.2')) {
      try { tg.showConfirm(msg, (ok) => resolve(!!ok)); } catch { resolve(window.confirm(msg)); }
    } else resolve(window.confirm(msg));
  });
}

export async function busy(btn, label, fn) {
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try {
    return await fn();
  } catch (e) {
    console.error(e);
    toast(e.message || 'Помилка', 'err');
    haptic('error');
    return undefined;
  } finally {
    if (btn.isConnected) { btn.disabled = false; btn.textContent = old; }
  }
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Скопійовано');
  } catch {
    toast('Не вдалося скопіювати — виділи вручну', 'err');
  }
}

export function openLink(url) {
  if (ver('6.1')) tg.openLink(url); else window.open(url, '_blank', 'noopener,noreferrer');
}

// ---------- Клавіатура (для PIN на комп'ютері, Escape для аркушів) ----------

let keyHandler = null;
let keySheet = null;
export function setKeyHandler(fn, sheet = null) { keyHandler = fn; keySheet = sheet; }
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && sheets.length) { sheets[sheets.length - 1].close(); return; }
  const top = sheets.length ? sheets[sheets.length - 1] : null;
  if (keyHandler && top === keySheet && !(e.target instanceof HTMLInputElement)) keyHandler(e);
});

// ---------- Рядок стану (напр. синхронізація з Моно) ----------

export function banner(text) {
  const el = h('div', { class: 'banner' }, text);
  document.body.append(el);
  return { set: (t) => { el.textContent = t; }, remove: () => el.remove() };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Аркуші (повноекранні вікна) ----------

export const sheets = [];

export function openSheet(title, { onClose } = {}) {
  const body = h('div', { class: 'sheet-body' });
  const el = h('div', { class: 'sheet', role: 'dialog', 'aria-label': title },
    h('div', { class: 'sheet-head' },
      h('h2', {}, title),
      h('button', { class: 'icon-btn', 'aria-label': 'Закрити', onclick: () => close() }, '✕')),
    body);
  const sheet = { el, body, close, closed: false };
  document.body.append(el);
  document.body.classList.add('noscroll');
  requestAnimationFrame(() => el.classList.add('open'));
  sheets.push(sheet);
  syncBackButton();
  function close() {
    const i = sheets.indexOf(sheet);
    if (i < 0) return;
    sheets.splice(i, 1);
    sheet.closed = true;
    el.remove();
    if (!sheets.length) document.body.classList.remove('noscroll');
    syncBackButton();
    onClose?.();
  }
  return sheet;
}

export function closeAllSheets() {
  while (sheets.length) sheets[sheets.length - 1].close();
}

// «Назад» поза вікнами (напр. Історія / Налаштування → Огляд). Задає app.js.
export const backNav = { canGoBack: () => false, goBack: () => {} };

/** Кнопка «Назад» Telegram видима — тоді й системне «назад» Android іде в застосунок, а не закриває його. */
export function syncBackButton() {
  if (!ver('6.1')) return;
  if (sheets.length || backNav.canGoBack()) tg.BackButton.show(); else tg.BackButton.hide();
}

// ---------- Дрібні елементи ----------

export function seg(options, value, onPick, cls = '') {
  return h('div', { class: `seg ${cls}` }, options.map(([v, label]) => h('button', {
    type: 'button', class: v === value ? `on ${v}` : '', onclick: () => onPick(v),
  }, label)));
}

export function select(options, value, onChange, attrs = {}) {
  const el = h('select', attrs, options.map(([v, label]) => h('option', { value: v, selected: String(v) === String(value) }, label)));
  el.addEventListener('change', () => onChange(el.value));
  return el;
}

export function section(title, ...children) {
  return [h('div', { class: 'section-title' }, title), h('div', { class: 'card' }, ...children)];
}

export function chipsPicker(values, current, onPick, extraClass = '') {
  const els = values.map((v) => h('button', {
    type: 'button', class: `chip${v === current ? ' on' : ''} ${extraClass}`,
    onclick: (e) => { els.forEach((x) => x.classList.toggle('on', x === e.currentTarget)); onPick(v); },
  }, v));
  return h('div', { class: 'chips' }, els);
}

// ---------- Клавіатура PIN ----------

export function pinPad({ onComplete, message = '', sheet = null }) {
  let value = '';
  let locked = false;
  const dots = h('div', { class: 'pin-dots' }, Array.from({ length: 6 }, () => h('span', { class: 'dot' })));
  const msg = h('div', { class: 'pin-msg' }, message);
  const update = () => dots.childNodes.forEach((d, i) => d.classList.toggle('on', i < value.length));
  const api = {
    reset(text = '', isError = false) {
      value = '';
      locked = false;
      update();
      msg.textContent = text;
      msg.classList.toggle('err', isError);
      if (isError) {
        dots.classList.remove('shake');
        void dots.offsetWidth; // перезапуск анімації
        dots.classList.add('shake');
      }
    },
    message(text) { msg.textContent = text; msg.classList.remove('err'); },
  };
  const press = (k) => {
    if (locked) return;
    if (k === 'del') value = value.slice(0, -1);
    else if (value.length < 6) value += k;
    haptic('light');
    update();
    if (value.length === 6) {
      locked = true;
      const v = value;
      setTimeout(() => Promise.resolve(onComplete(v, api)).catch((e) => api.reset(e.message || 'Помилка', true)), 80);
    }
  };
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'];
  const pad = h('div', { class: 'pin-pad' }, keys.map((k) => (k === ''
    ? h('span', {})
    : h('button', { type: 'button', class: k === 'del' ? 'pin-key del' : 'pin-key', 'aria-label': k === 'del' ? 'Стерти' : k, onclick: () => press(k) },
      k === 'del' ? '⌫' : k))));
  setKeyHandler((e) => {
    if (/^\d$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') press('del');
  }, sheet);
  return { el: h('div', { class: 'pin-wrap' }, dots, msg, pad), api };
}
