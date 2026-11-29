// Перевірка Telegram.WebApp.initData через Ed25519-підпис Telegram (Bot API 8.0, "third-party validation").
// Сервер НЕ знає токена бота: навіть з доступом до Cloudflare не можна підмінити кнопку застосунку в боті.
import { enc, hexToBytes } from './util.js';

export const TELEGRAM_PUBLIC_KEYS = {
  prod: 'e7bf03a2fa4602af4580703d88dda5bb59f32ed8b02a56c187fe7d34caed242d',
  test: '40055058a4ee38156a06562e52eece92a771bcd8346a8c4615cb7376eddf72ec',
};

export class AuthError extends Error {}

export function buildCheckString(botId, fields) {
  const keys = [...fields.keys()].sort();
  return `${botId}:WebAppData\n` + keys.map((k) => `${k}=${fields.get(k)}`).join('\n');
}

const keyCache = new Map();
async function ed25519Key(hex) {
  if (!keyCache.has(hex)) {
    const raw = hexToBytes(hex);
    const p = crypto.subtle.importKey('raw', raw, { name: 'Ed25519' }, false, ['verify'])
      // старі рантайми Cloudflare знали Ed25519 лише під цією назвою
      .catch(() => crypto.subtle.importKey('raw', raw, { name: 'NODE-ED25519', namedCurve: 'NODE-ED25519' }, false, ['verify']));
    keyCache.set(hex, p);
  }
  return keyCache.get(hex);
}

function decodePart(s) {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    throw new AuthError('malformed');
  }
}

function b64urlDecode(s) {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(s)) throw new AuthError('bad signature');
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export async function validateInitData(initData, botId, publicKeyHex, maxAge, nowSec = Date.now() / 1000) {
  if (!initData || initData.length > 8192) throw new AuthError('no init data');
  const fields = new Map();
  for (const part of initData.split('&')) {
    const eq = part.indexOf('=');
    if (eq < 0) throw new AuthError('malformed');
    const k = decodePart(part.slice(0, eq));
    if (fields.has(k)) throw new AuthError('duplicate field');
    fields.set(k, decodePart(part.slice(eq + 1)));
  }
  const signature = fields.get('signature') || '';
  fields.delete('signature');
  fields.delete('hash');
  if (!signature) throw new AuthError('no signature (update Telegram)');

  let valid = false;
  try {
    const sig = b64urlDecode(signature);
    const key = await ed25519Key(publicKeyHex);
    valid = sig.length === 64 && await crypto.subtle.verify({ name: 'Ed25519' }, key, sig, enc.encode(buildCheckString(botId, fields)))
      .catch(() => crypto.subtle.verify({ name: 'NODE-ED25519' }, key, sig, enc.encode(buildCheckString(botId, fields))));
  } catch (e) {
    if (e instanceof AuthError) throw e;
    valid = false;
  }
  if (!valid) throw new AuthError('bad signature');

  const authDate = fields.get('auth_date') || '';
  let userId;
  try {
    userId = JSON.parse(fields.get('user') || 'null').id;
  } catch {
    throw new AuthError('bad fields');
  }
  if (!/^\d{1,12}$/.test(authDate) || !Number.isSafeInteger(userId)) throw new AuthError('bad fields');
  const ad = Number(authDate);
  if (maxAge && nowSec - ad > maxAge) throw new AuthError('expired');
  if (ad - nowSec > 300) throw new AuthError('from the future');
  return { userId, authDate: ad };
}
