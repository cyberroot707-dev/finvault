// Швидкий вхід на цьому пристрої: PIN, відбиток / Face ID (Telegram BiometricManager) або без додаткового входу.
//
// Кожен спосіб — це «слот»: випадковий секрет пристрою (256 біт) → ключ, що загортає ключ даних.
//   • PIN:      ключ = PBKDF2(PIN, секрет); секрет — у SecureStorage (Keychain/Keystore)
//   • відбиток: ключ = HKDF(секрет); секрет — у біометричному сховищі Telegram (віддається лише після відбитка)
//   • автовхід: ключ = HKDF(секрет); секрет — у SecureStorage
// Загорнутий ключ даних лежить на сервері й віддається лише за правильним «доказом» (для PIN — 5 спроб).
// Адмін сервера не має секрету пристрою, тож нічого не відкриє. «Вимкнути на всіх пристроях» видаляє слоти.
import * as C from './crypto.js';
import { api } from './api.js';
import { deviceGet, deviceSet, deviceRemove, plainGet, plainSet, plainRemove } from './tgstore.js';
import { h, pinPad, tg, ver } from './ui.js';

const KEY = 'fv_pin_v1';
const SKIP = 'fv_pin_skip';

export const MODES = {
  pin: '🔢 PIN-код',
  bio: '👆 Відбиток / Face ID',
  auto: '📱 Без додаткового входу',
  password: '🔑 Тільки пароль',
};

export async function getDeviceLock() {
  try {
    const o = JSON.parse((await deviceGet(KEY)) || 'null');
    if (!o?.id) return null;
    const mode = o.mode || 'pin'; // записи першої версії — це PIN
    if ((mode === 'pin' || mode === 'auto') && !o.secret) return null;
    return { ...o, mode };
  } catch {
    return null;
  }
}

export const forgetDeviceLock = () => deviceRemove(KEY);
export const pinSkipped = async () => (await plainGet(SKIP)) === '1';
export const setPinSkipped = () => plainSet(SKIP, '1');

export function weakPin(pin) {
  if (/^(\d)\1{5}$/.test(pin)) return true;
  return '01234567890'.includes(pin) || '09876543210'.includes(pin);
}

// ---------- Біометрія Telegram ----------

const BM = () => (ver('7.2') ? tg?.BiometricManager : null);

export function bioInit() {
  return new Promise((resolve) => {
    const bm = BM();
    if (!bm) { resolve(null); return; }
    if (bm.isInited) { resolve(bm); return; }
    const timer = setTimeout(() => resolve(bm.isInited ? bm : null), 3000);
    try { bm.init(() => { clearTimeout(timer); resolve(bm); }); } catch { clearTimeout(timer); resolve(null); }
  });
}

export async function bioInfo() {
  const bm = await bioInit();
  if (!bm) return { available: false };
  return {
    available: !!bm.isBiometricAvailable, type: bm.biometricType,
    requested: !!bm.isAccessRequested, granted: !!bm.isAccessGranted,
  };
}

export const bioName = (type) => (type === 'face' ? 'Face ID' : type === 'finger' ? 'відбиток' : 'біометрію');

const bioRequest = (bm) => new Promise((res) => bm.requestAccess({ reason: 'Щоб відкривати фінанси відбитком або Face ID' }, (ok) => res(!!ok)));
const bioSave = (bm, token) => new Promise((res) => bm.updateBiometricToken(token, (ok) => res(!!ok)));
const bioAuth = (bm) => new Promise((res) => bm.authenticate({ reason: 'Відкрити фінанси' }, (ok, token) => res(ok ? token || '' : null)));

export function bioOpenSettings() {
  try { BM()?.openSettings(); } catch { /* немає */ }
}

async function bioClear() {
  const bm = await bioInit();
  if (bm?.isBiometricTokenSaved) await bioSave(bm, '').catch(() => {});
}

// ---------- Створення слотів ----------

async function putSlot(extractableDek, keys, record) {
  const old = await getDeviceLock();
  const id = C.newId();
  const wrapped = await C.pinWrap(extractableDek, keys.kek, id);
  await api.pinPut(id, { proof_hash: await C.sha256hex(keys.proof), wrapped });
  await deviceSet(KEY, JSON.stringify({ ...record, id }));
  await plainRemove(SKIP);
  if (old?.id) api.pinDelete(old.id).catch(() => {});
  if (old?.mode === 'bio' && record.mode !== 'bio') await bioClear();
}

export async function createPin(pin, extractableDek) {
  const secret = C.randomBytes(32);
  await putSlot(extractableDek, await C.pinKeys(pin, secret), { mode: 'pin', secret: C.b64(secret) });
}

export async function createAuto(extractableDek) {
  const secret = C.randomBytes(32);
  await putSlot(extractableDek, await C.deviceKeys(secret), { mode: 'auto', secret: C.b64(secret) });
}

export async function createBio(extractableDek) {
  const bm = await bioInit();
  if (!bm?.isBiometricAvailable) throw new Error('Біометрія недоступна на цьому пристрої');
  if (!bm.isAccessGranted) {
    const granted = await bioRequest(bm);
    if (!granted) throw Object.assign(new Error('Telegram не отримав дозволу на біометрію'), { needSettings: true });
  }
  const secret = C.randomBytes(32);
  if (!(await bioSave(bm, C.b64(secret)))) throw new Error('Не вдалося зберегти ключ у захищеному сховищі');
  await putSlot(extractableDek, await C.deviceKeys(secret), { mode: 'bio' });
}

// ---------- Розблокування ----------

async function openSlot(lock, keys) {
  const res = await api.pinUnlock(lock.id, C.b64(keys.proof));
  return C.pinUnwrap(res.wrapped, keys.kek, lock.id);
}

/** Помилки: data.error === 'wrong_pin' (data.left), status 410 (скинуто), 404 (слота немає). */
export async function unlockWithPin(pin) {
  const lock = await getDeviceLock();
  if (lock?.mode !== 'pin') throw Object.assign(new Error('PIN не налаштовано'), { status: 404 });
  return openSlot(lock, await C.pinKeys(pin, C.unb64(lock.secret)));
}

export async function unlockAuto() {
  const lock = await getDeviceLock();
  if (lock?.mode !== 'auto') throw Object.assign(new Error('Автовхід не налаштовано'), { status: 404 });
  return openSlot(lock, await C.deviceKeys(C.unb64(lock.secret)));
}

/** null — користувач скасував; помилка зі status 404 — ключа більше немає (напр. змінили відбитки). */
export async function unlockBio() {
  const lock = await getDeviceLock();
  const bm = await bioInit();
  if (lock?.mode !== 'bio' || !bm) throw Object.assign(new Error('Біометричний вхід не налаштовано'), { status: 404 });
  const token = await bioAuth(bm);
  if (token === null) return null;
  let secret;
  try { secret = C.unb64(token); } catch { secret = null; }
  if (!secret || secret.length !== 32) throw Object.assign(new Error('Ключ біометрії не знайдено'), { status: 404 });
  return openSlot(lock, await C.deviceKeys(secret));
}

export async function disableDeviceLock(all = false) {
  const lock = await getDeviceLock();
  if (all) await api.pinDeleteAll();
  else if (lock) await api.pinDelete(lock.id).catch(() => {});
  await forgetDeviceLock();
  if (lock?.mode === 'bio') await bioClear();
}

/** Ввід нового PIN двічі. onDone(pin, pad) викликається після підтвердження. */
export function pinCreator(container, { onDone, sheet = null, intro = 'Ним відкриватимеш сейф замість пароля' }) {
  let firstPin = null;
  const title = h('h2', { class: 'pin-title' }, 'Придумай 6-значний PIN');
  const pad = pinPad({
    sheet,
    message: intro,
    onComplete: async (pin, ctl) => {
      if (!firstPin) {
        if (weakPin(pin)) { ctl.reset('Занадто простий PIN — спробуй інший', true); return; }
        firstPin = pin;
        title.textContent = 'Повтори PIN';
        ctl.reset('Ще раз, для перевірки');
        return;
      }
      if (pin !== firstPin) {
        firstPin = null;
        title.textContent = 'Придумай 6-значний PIN';
        ctl.reset('PIN не збігся — почнімо спочатку', true);
        return;
      }
      ctl.message('Зберігаю…');
      await onDone(pin, ctl);
    },
  });
  container.replaceChildren(title, pad.el);
}
