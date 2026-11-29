// Усе шифрування — тут, на телефоні. Сервер не бачить ні пароля, ні ключа.
//
// Схема:
//   DEK  — випадковий AES-256-GCM ключ даних (шифрує записи)
//   KEK  — PBKDF2-SHA256(пароль, сіль, 600 000) → «загортає» DEK
//   RC   — код відновлення (125 біт) → другий загорнутий DEK
// На сервері лежать тільки сіль і загорнутий DEK — без пароля це шум.

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();

export const KDF_ITER = 600_000;
const RC_ITER = 100_000;
const MIN_ITER = 100_000;
const PAD = 64; // довжину вирівнюємо, щоб розмір шифру не видавав довжину нотаток

const AAD = {
  pw: enc.encode('finvault:dek:pw:v1'),
  rc: enc.encode('finvault:dek:rc:v1'),
  settings: 'finvault:settings:v1',
  record: (id) => 'finvault:rec:v1:' + id,
};

export class WrongSecretError extends Error {}

export function randomBytes(n) {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

export function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

export function unb64(str) {
  const s = atob(str);
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b;
}

export function newId() {
  return b64(randomBytes(16)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Код відновлення: 25 символів Crockford Base32 (5 біт на символ = 125 біт)
const RC_CHARS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function generateRecoveryCode() {
  const chars = Array.from(randomBytes(25), (b) => RC_CHARS[b & 31]); // 256 % 32 = 0 → рівномірно
  const groups = [];
  for (let i = 0; i < 25; i += 5) groups.push(chars.slice(i, i + 5).join(''));
  return groups.join('-');
}

export function normalizeRecoveryCode(code) {
  // O→0, I/L→1: прощаємо типові помилки при переписуванні з паперу
  return String(code).toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1')
    .replace(/[^0-9A-Z]/g, '');
}

async function deriveKek(secret, salt, iterations) {
  if (!(iterations >= MIN_ITER)) throw new Error('Підозрілі параметри KDF');
  const base = await subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['wrapKey', 'unwrapKey'],
  );
}

async function wrapDek(dek, kek, aad) {
  const iv = randomBytes(12);
  const wrapped = await subtle.wrapKey('raw', dek, kek, { name: 'AES-GCM', iv, additionalData: aad });
  return { iv: b64(iv), key: b64(new Uint8Array(wrapped)) };
}

async function unwrapDek(wrapped, kek, aad, extractable) {
  try {
    return await subtle.unwrapKey(
      'raw', unb64(wrapped.key), kek,
      { name: 'AES-GCM', iv: unb64(wrapped.iv), additionalData: aad },
      { name: 'AES-GCM', length: 256 },
      extractable,
      ['encrypt', 'decrypt'],
    );
  } catch {
    throw new WrongSecretError('Невірний пароль або код');
  }
}

async function passwordBlock(dek, password) {
  const salt = randomBytes(16);
  const kek = await deriveKek(password, salt, KDF_ITER);
  return { kdf: { name: 'PBKDF2-SHA256', iter: KDF_ITER, salt: b64(salt) }, pw: await wrapDek(dek, kek, AAD.pw) };
}

async function recoveryBlock(dek) {
  const code = generateRecoveryCode();
  const salt = randomBytes(16);
  const kek = await deriveKek(normalizeRecoveryCode(code), salt, RC_ITER);
  return { code, rc: { iter: RC_ITER, salt: b64(salt), ...(await wrapDek(dek, kek, AAD.rc)) } };
}

/** Новий сейф. Повертає meta (на сервер), dek (в пам'ять) і код відновлення (показати 1 раз). */
export async function createVault(password) {
  const dek = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const pwPart = await passwordBlock(dek, password);
  const { code, rc } = await recoveryBlock(dek);
  const meta = { v: 1, alg: 'AES-256-GCM', ...pwPart, rc };
  // dek — неекспортована копія для роботи; dekX — тимчасово, щоб одразу налаштувати PIN
  return { meta, dek: await toWorkingKey(dek), dekX: dek, recoveryCode: code };
}

export async function unlockWithPassword(meta, password, extractable = false) {
  const kek = await deriveKek(password, unb64(meta.kdf.salt), meta.kdf.iter);
  return unwrapDek(meta.pw, kek, AAD.pw, extractable);
}

export async function unlockWithRecovery(meta, code, extractable = false) {
  const kek = await deriveKek(normalizeRecoveryCode(code), unb64(meta.rc.salt), meta.rc.iter);
  return unwrapDek(meta.rc, kek, AAD.rc, extractable);
}

/** Зміна пароля: перезагортаємо той самий DEK — записи перешифровувати не треба. */
export async function changePassword(meta, extractableDek, newPassword) {
  return { ...meta, ...(await passwordBlock(extractableDek, newPassword)) };
}

export async function newRecoveryCode(meta, extractableDek) {
  const { code, rc } = await recoveryBlock(extractableDek);
  return { meta: { ...meta, rc }, recoveryCode: code };
}

async function encryptJson(dek, obj, aadStr) {
  let json = JSON.stringify(obj);
  const len = enc.encode(json).length;
  json += ' '.repeat((PAD - (len % PAD)) % PAD);
  const iv = randomBytes(12);
  const ct = new Uint8Array(await subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(aadStr) }, dek, enc.encode(json)));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return 'v1.' + b64(out);
}

async function decryptJson(dek, blob, aadStr) {
  if (!blob.startsWith('v1.')) throw new Error('Невідомий формат');
  const raw = unb64(blob.slice(3));
  const pt = await subtle.decrypt(
    { name: 'AES-GCM', iv: raw.subarray(0, 12), additionalData: enc.encode(aadStr) },
    dek, raw.subarray(12));
  return JSON.parse(dec.decode(pt));
}

export const encryptRecord = (dek, id, rec) => encryptJson(dek, rec, AAD.record(id));
export const decryptRecord = (dek, id, blob) => decryptJson(dek, blob, AAD.record(id));
export const encryptSettings = (dek, s) => encryptJson(dek, s, AAD.settings);
export const decryptSettings = (dek, blob) => decryptJson(dek, blob, AAD.settings);

// ---------- Робочий ключ ----------

/** Неекспортована копія ключа даних для щоденної роботи. */
export async function toWorkingKey(extractableDek) {
  const raw = await subtle.exportKey('raw', extractableDek);
  return subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export function b64url(bytes) {
  return b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256hex(data) {
  const bytes = typeof data === 'string' ? enc.encode(data) : data;
  const hash = new Uint8Array(await subtle.digest('SHA-256', bytes));
  return Array.from(hash, (x) => x.toString(16).padStart(2, '0')).join('');
}

// ---------- PIN ----------
// PBKDF2(PIN, секрет пристрою 256 біт) → 512 біт: половина — ключ-обгортка, половина — «доказ» для сервера.
// Без секрету пристрою PIN не перебрати; без сервера (5 спроб) не отримати загорнутий ключ.

export const PIN_ITER = 100_000;

export async function pinKeys(pin, deviceSecret) {
  const base = await subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await subtle.deriveBits(
    { name: 'PBKDF2', salt: deviceSecret, iterations: PIN_ITER, hash: 'SHA-256' }, base, 512));
  const kek = await subtle.importKey('raw', bits.slice(0, 32), { name: 'AES-GCM' }, false, ['wrapKey', 'unwrapKey']);
  return { kek, proof: bits.slice(32) };
}

const pinAad = (deviceId) => enc.encode('finvault:dek:pin:v1:' + deviceId);
export const pinWrap = (extractableDek, kek, deviceId) => wrapDek(extractableDek, kek, pinAad(deviceId));
export const pinUnwrap = (wrapped, kek, deviceId) => unwrapDek(wrapped, kek, pinAad(deviceId), false);

// ---------- Фото чеків ----------
// Формат: "FV1" | iv[12] | AES-256-GCM(ct+tag), AAD = ID файлу

const MAGIC = enc.encode('FV1');

export async function encryptBlob(dek, id, bytes) {
  const iv = randomBytes(12);
  const ct = new Uint8Array(await subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode('finvault:blob:v1:' + id) }, dek, bytes));
  const out = new Uint8Array(3 + 12 + ct.length);
  out.set(MAGIC);
  out.set(iv, 3);
  out.set(ct, 15);
  return out;
}

export async function decryptBlob(dek, id, data) {
  if (data[0] !== MAGIC[0] || data[1] !== MAGIC[1] || data[2] !== MAGIC[2]) throw new Error('Невідомий формат файлу');
  const pt = await subtle.decrypt(
    { name: 'AES-GCM', iv: data.subarray(3, 15), additionalData: enc.encode('finvault:blob:v1:' + id) },
    dek, data.subarray(15));
  return new Uint8Array(pt);
}

// ---------- «Скринька» Монобанку (ECDH P-256) ----------

const INBOX = enc.encode('finvault:inbox:v1');

export async function newInboxKeys() {
  const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const priv = new Uint8Array(await subtle.exportKey('pkcs8', pair.privateKey));
  const pub = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  return { priv: b64(priv), pub: b64(pub) };
}

export function importInboxKey(privB64) {
  return subtle.importKey('pkcs8', unb64(privB64), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
}

export async function openSealed(privKey, pubB64, blob) {
  if (!blob.startsWith('v1.')) throw new Error('Невідомий формат');
  const raw = unb64(blob.slice(3));
  const epk = raw.subarray(0, 65);
  const iv = raw.subarray(65, 77);
  const ct = raw.subarray(77);
  const epkKey = await subtle.importKey('raw', epk, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await subtle.deriveBits({ name: 'ECDH', public: epkKey }, privKey, 256);
  const hk = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const pub = unb64(pubB64);
  const info = new Uint8Array(epk.length + pub.length);
  info.set(epk);
  info.set(pub, epk.length);
  const key = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: INBOX, info }, hk,
    { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: INBOX }, key, ct);
  return JSON.parse(dec.decode(pt));
}

/** Ключі слоту пристрою без PIN (відбиток / автовхід): HKDF від 256-бітного секрету. */
export async function deviceKeys(secret) {
  const base = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  const bits = new Uint8Array(await subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('finvault:device:v1'), info: enc.encode('kek+proof') }, base, 512));
  const kek = await subtle.importKey('raw', bits.slice(0, 32), { name: 'AES-GCM' }, false, ['wrapKey', 'unwrapKey']);
  return { kek, proof: bits.slice(32) };
}
