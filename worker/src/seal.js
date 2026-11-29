// «Запечатана скринька» для операцій з вебхука Монобанку.
// Сервер знає лише ПУБЛІЧНИЙ ключ (ECDH P-256). Кожну операцію одразу шифрує ним і забуває відкритий текст.
// Розшифрувати може тільки телефон: приватний ключ лежить усередині зашифрованого сейфу.
//
// Формат: "v1." + base64( epk[65] | iv[12] | AES-256-GCM(ct+tag) )
// Ключ:   HKDF-SHA256(ECDH(eph, user_pub), salt="finvault:inbox:v1", info=epk|user_pub), AAD = та сама мітка
import { b64decode, b64encode, concat, enc } from './util.js';

const LABEL = enc.encode('finvault:inbox:v1');
const P256 = { name: 'ECDH', namedCurve: 'P-256' };

/** Перевіряє, що це справжня точка P-256 (65 байт, нестиснута), і повертає сирі байти. */
export async function parsePublicKey(b64) {
  if (typeof b64 !== 'string' || b64.length > 200 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new Error('bad pubkey');
  const raw = b64decode(b64);
  if (raw.length !== 65 || raw[0] !== 4) throw new Error('expected uncompressed P-256 point');
  await crypto.subtle.importKey('raw', raw, P256, true, []); // кине помилку, якщо точка не на кривій
  return raw;
}

export async function seal(pubRaw, plaintext) {
  const pub = await crypto.subtle.importKey('raw', pubRaw, P256, false, []);
  const eph = await crypto.subtle.generateKey(P256, true, ['deriveBits']);
  const epk = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, eph.privateKey, 256);
  const hk = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: LABEL, info: concat(epk, pubRaw) },
    hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt'],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: LABEL }, key, plaintext));
  return 'v1.' + b64encode(concat(epk, iv, ct));
}
