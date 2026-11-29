// Сховище на пристрої для секрету PIN.
// Пріоритет: Telegram SecureStorage (Keychain / Keystore) → Telegram DeviceStorage → localStorage.
// Секрет пристрою сам по собі нічого не відкриває: потрібні ще PIN і дозвіл сервера (5 спроб).
import { tg, ver } from './ui.js';

const timeout = (p, ms = 4000) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

function wrapTg(st) {
  return {
    get: (k) => new Promise((res, rej) => {
      try { st.getItem(k, (err, val) => (err ? rej(new Error(String(err))) : res(val ?? null))); } catch (e) { rej(e); }
    }),
    set: (k, v) => new Promise((res, rej) => {
      try { st.setItem(k, v, (err, ok) => (err || ok === false ? rej(new Error(String(err || 'not stored'))) : res(true))); } catch (e) { rej(e); }
    }),
    remove: (k) => new Promise((res) => {
      try { st.removeItem(k, () => res(true)); } catch { res(false); }
    }),
  };
}

const local = {
  get: async (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: async (k, v) => { localStorage.setItem(k, v); return true; },
  remove: async (k) => { try { localStorage.removeItem(k); } catch { /* немає */ } return true; },
};

function stores() {
  const list = [];
  if (tg?.SecureStorage && ver('9.0')) list.push(['secure', wrapTg(tg.SecureStorage)]);
  if (tg?.DeviceStorage && ver('9.0')) list.push(['device', wrapTg(tg.DeviceStorage)]);
  list.push(['local', local]);
  return list;
}

export async function deviceGet(key) {
  for (const [, st] of stores()) {
    try {
      const v = await timeout(st.get(key));
      if (v) return v;
    } catch { /* пробуємо наступне сховище */ }
  }
  return null;
}

/** Повертає назву сховища, куди вдалося записати. */
export async function deviceSet(key, value) {
  for (const [name, st] of stores()) {
    try {
      await timeout(st.set(key, value));
      return name;
    } catch { /* наступне */ }
  }
  throw new Error('На цьому пристрої немає сховища для PIN');
}

export async function deviceRemove(key) {
  for (const [, st] of stores()) {
    try { await timeout(st.remove(key)); } catch { /* ігноруємо */ }
  }
}

// ---------- Несекретні налаштування пристрою (тема, прапорці) ----------
// Пишемо в DeviceStorage / localStorage, щоб не займати SecureStorage (там ліміт 10 записів).

function plainStores() {
  const list = [];
  if (tg?.DeviceStorage && ver('9.0')) list.push(wrapTg(tg.DeviceStorage));
  list.push(local);
  return list;
}

export async function plainGet(key) {
  for (const st of plainStores()) {
    try {
      const v = await timeout(st.get(key));
      if (v) return v;
    } catch { /* далі */ }
  }
  return null;
}

export async function plainSet(key, value) {
  for (const st of plainStores()) {
    try { await timeout(st.set(key, value)); return true; } catch { /* далі */ }
  }
  return false;
}

export async function plainRemove(key) {
  for (const st of plainStores()) {
    try { await timeout(st.remove(key)); } catch { /* ігноруємо */ }
  }
}
