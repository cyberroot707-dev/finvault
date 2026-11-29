import { CONFIG } from './config.js';

const tg = window.Telegram?.WebApp;

const MESSAGES = {
  wrong_pin: 'Невірний PIN',
  pin_reset: 'PIN скинуто після 5 невдалих спроб',
  no_pin: 'PIN для цього пристрою не знайдено',
  'quota exceeded': 'Твоє місце під фото закінчилось. Прибери старі фото або попроси адміна збільшити ліміт',
  'storage full': 'База фото на сервері заповнена. Прибери старі фото',
  'too large': 'Файл завеликий',
  not_configured: 'Сервер ще не налаштований: BOT_ID і ALLOWED_USER_IDS у wrangler.toml',
};

// Сервер після кожного фото каже, скільки місця зайнято — store.js підписується сюди
export const hooks = { photos: null };
function photoUsed(r) {
  if (typeof r?.used === 'number') hooks.photos?.(r.used, r.quota);
  return r;
}

async function request(method, path, { json, textBody, asText } = {}) {
  let res;
  try {
    res = await fetch(CONFIG.API_URL + path, {
      method,
      headers: {
        'content-type': textBody !== undefined ? 'text/plain' : 'application/json',
        'x-init-data': tg?.initData || '',
      },
      body: textBody !== undefined ? textBody : (json === undefined ? undefined : JSON.stringify(json)),
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    throw Object.assign(new Error(navigator.onLine === false ? 'Немає інтернету'
      : 'Немає зв\'язку з сервером. Якщо інтернет є — перевір API_URL у config.js і ALLOWED_ORIGINS у wrangler.toml'), { status: 0 });
  }
  if (res.ok && asText) return res.text();
  let data = null;
  try { data = await res.json(); } catch { /* порожня відповідь */ }
  if (!res.ok) {
    const code = data?.error;
    const msg = MESSAGES[code]
      || (res.status === 401 && /expired/.test(code || '') ? 'Сесія Telegram застаріла: закрий застосунок і відкрий його знову'
        : res.status === 401 && /no signature/.test(code || '') ? 'Онови Telegram до останньої версії'
        : res.status === 401 ? 'Відкрий застосунок через Telegram-бота'
        : res.status === 403 ? 'Цьому акаунту доступ не дозволено'
          : code || `Помилка сервера (${res.status})`);
    throw Object.assign(new Error(msg), { status: res.status, data });
  }
  return data;
}

const enc = encodeURIComponent;

export const api = {
  getVault: () => request('GET', '/api/vault'),
  createVault: (meta, settings) => request('POST', '/api/vault', { json: { meta, settings } }),
  updateVault: (patch) => request('PUT', '/api/vault', { json: patch }),
  /** Усі записи сторінками по 1000 (щоб сервер укладався в ліміти Cloudflare). */
  async listRecords() {
    const records = [];
    let after = '';
    for (let page = 0; page < 1000; page++) {
      const res = await request('GET', `/api/records?limit=1000${after ? `&after=${enc(after)}` : ''}`);
      records.push(...res.records);
      if (!res.next) break;
      after = res.next;
    }
    return { records };
  },
  putRecord: (id, ct) => request('PUT', `/api/records/${enc(id)}`, { json: { ct } }),
  deleteRecord: (id) => request('DELETE', `/api/records/${enc(id)}`),

  pinPut: (dev, body) => request('PUT', `/api/pin/${enc(dev)}`, { json: body }),
  pinUnlock: (dev, proof) => request('POST', `/api/pin/${enc(dev)}/unlock`, { json: { proof } }),
  pinDelete: (dev) => request('DELETE', `/api/pin/${enc(dev)}`),
  pinDeleteAll: () => request('DELETE', '/api/pin'),

  // Фото їдуть base64-текстом: перекодування робить телефон, а не сервер
  blobPut: (id, b64) => request('PUT', `/api/blobs/${enc(id)}`, { textBody: b64 }).then(photoUsed),
  blobGet: (id) => request('GET', `/api/blobs/${enc(id)}`, { asText: true }),
  blobDelete: (id) => request('DELETE', `/api/blobs/${enc(id)}`).then(photoUsed),

  exportCreate: (body) => request('POST', '/api/export', { textBody: body }),

  monoSetup: (hookHash, pubkey) => request('PUT', '/api/mono', { json: { hook_hash: hookHash, pubkey } }),
  monoDelete: () => request('DELETE', '/api/mono'),
  monoInbox: () => request('GET', '/api/mono/inbox'),
  monoAck: (ids) => request('POST', '/api/mono/inbox/ack', { json: { ids } }),
  monoProxy: (method, path, token, body) => request('POST', '/api/mono/proxy', { json: { method, path, token, body } }),
};
