// Тести Worker на емуляторі D1. Запуск: cd worker && node --test
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import worker from '../src/index.js';
import { resetSchemaFlag } from '../src/db.js';
import { VERSION } from '../src/version.js';
import { buildCheckString, validateInitData, TELEGRAM_PUBLIC_KEYS, AuthError } from '../src/auth.js';
import { D1Shim } from '../dev/d1shim.mjs';
import * as FC from '../../webapp/js/crypto.js';

const BOT = '12345678';
let PRIV;
let PUB_HEX;

before(async () => {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  PRIV = pair.privateKey;
  PUB_HEX = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('hex');
});

async function initData({ userId = 111, authDate = Math.floor(Date.now() / 1000), botId = BOT, tamper = false } = {}) {
  const fields = new Map([
    ['auth_date', String(authDate)],
    ['chat_instance', '-123'],
    ['chat_type', 'sender'],
    ['user', JSON.stringify({ id: userId, first_name: 'Руслан' })],
  ]);
  const sig = Buffer.from(await crypto.subtle.sign({ name: 'Ed25519' }, PRIV, new TextEncoder().encode(buildCheckString(botId, fields))))
    .toString('base64url');
  if (tamper) fields.set('user', fields.get('user').replace(String(userId), '999'));
  const p = new URLSearchParams([...fields, ['hash', 'deadbeef'], ['signature', sig]]);
  return p.toString();
}

function makeEnv(extra = {}) {
  resetSchemaFlag();
  return {
    DB: new D1Shim(':memory:'),
    PHOTOS: new D1Shim(':memory:'),
    BOT_ID: BOT,
    ALLOWED_USER_IDS: '111,222',
    ALLOWED_ORIGINS: 'https://username.github.io',
    TELEGRAM_PUBLIC_KEY_HEX: PUB_HEX,
    ...extra,
  };
}

const HOST = 'https://finvault.username.workers.dev';

async function call(env, method, path, { body, headers = {}, uid = 111, auth = true, raw = false, host = HOST } = {}) {
  const h = new Headers(headers);
  if (auth && uid) h.set('x-init-data', await initData({ userId: uid }));
  let payload;
  if (typeof body === 'string') payload = body;
  else if (body !== undefined) { payload = JSON.stringify(body); h.set('content-type', 'application/json'); }
  const res = await worker.fetch(new Request(host + path, { method, headers: h, body: payload }), env);
  const textBody = await res.text();
  if (raw) return { status: res.status, body: textBody, headers: res.headers };
  let data = null;
  try { data = textBody ? JSON.parse(textBody) : null; } catch { data = textBody; }
  return { status: res.status, data, headers: res.headers };
}

const META = { v: 1, kdf: { salt: 'AAAA', iter: 600000 } };

describe('перевірка Telegram (initData)', () => {
  test('справжній підпис приймається', async () => {
    const info = await validateInitData(await initData(), BOT, PUB_HEX, 86400);
    assert.equal(info.userId, 111);
  });
  test('підробка, чужий бот, прострочений, чужий ключ, сміття — відхиляються', async () => {
    const bad = [
      await initData({ tamper: true }),
      await initData({ botId: '999' }),
      await initData({ authDate: Math.floor(Date.now() / 1000) - 90000 }),
      await initData({ authDate: Math.floor(Date.now() / 1000) + 3600 }),
    ];
    for (const d of bad) await assert.rejects(validateInitData(d, BOT, PUB_HEX, 86400), AuthError);
    await assert.rejects(validateInitData(await initData(), BOT, TELEGRAM_PUBLIC_KEYS.prod, 86400), AuthError);
    for (const g of ['', 'abc', 'signature=@@@&user=x', 'a=1&a=2', 'signature=%E0%A4%A&x=1']) {
      await assert.rejects(validateInitData(g, BOT, PUB_HEX, 86400), AuthError, g);
    }
  });
});

describe('сейф і записи', () => {
  test('повний цикл + ізоляція користувачів', async () => {
    const env = makeEnv();
    assert.equal((await call(env, 'GET', '/api/vault', { auth: false })).status, 401);
    assert.equal((await call(env, 'GET', '/api/vault', { uid: 333 })).status, 403);
    assert.deepEqual((await call(env, 'GET', '/api/vault')).data, { exists: false, photos: { used: 0, quota: 480 * 1024 * 1024 } });
    assert.equal((await call(env, 'PUT', '/api/records/' + 'a'.repeat(22), { body: { ct: 'v1.AAAA' } })).status, 409);
    assert.equal((await call(env, 'POST', '/api/vault', { body: { meta: META, settings: 'v1.QUJD' } })).status, 201);
    assert.equal((await call(env, 'POST', '/api/vault', { body: { meta: META } })).status, 409);
    const v = (await call(env, 'GET', '/api/vault')).data;
    assert.equal(v.exists, true);
    assert.deepEqual(v.meta, META);
    assert.equal(v.backup_at, null);
    assert.equal((await call(env, 'PUT', '/api/vault', { body: { settings: 'v1.REVG' } })).status, 200);
    assert.equal((await call(env, 'GET', '/api/vault')).data.settings, 'v1.REVG');

    const rid = 'abcdefghijklmnop_-12';
    assert.equal((await call(env, 'PUT', `/api/records/${rid}`, { body: { ct: 'v1.AAAA' } })).status, 200);
    assert.equal((await call(env, 'PUT', `/api/records/${rid}`, { body: { ct: 'v1.BBBB' } })).status, 200);
    assert.equal((await call(env, 'PUT', `/api/records/${rid}`, { body: { ct: '<script>' } })).status, 400);
    assert.equal((await call(env, 'PUT', '/api/records/short', { body: { ct: 'v1.AAAA' } })).status, 400);
    const list = (await call(env, 'GET', '/api/records')).data;
    assert.deepEqual(list.records.map((r) => [r.id, r.ct]), [[rid, 'v1.BBBB']]);
    assert.equal(list.next, null);
    assert.equal((await call(env, 'GET', '/api/vault')).data.rec_count, 1);

    assert.equal((await call(env, 'GET', '/api/vault', { uid: 222 })).data.exists, false);
    assert.deepEqual((await call(env, 'GET', '/api/records', { uid: 222 })).data.records, []);

    assert.equal((await call(env, 'DELETE', `/api/records/${rid}`)).status, 200);
    assert.equal((await call(env, 'DELETE', `/api/records/${rid}`)).status, 404);
    assert.equal((await call(env, 'GET', '/api/vault')).data.rec_count, 0);
    assert.equal((await call(env, 'PUT', '/api/vault', { body: { meta: { v: 2 } } })).status, 400);
    assert.equal((await call(env, 'PUT', '/api/vault', { body: '{bad json' })).status, 400);
    assert.equal((await call(env, 'GET', '/api/nope')).status, 404);
  });

  test('записи віддаються сторінками, лічильник точний', async () => {
    const env = makeEnv();
    await call(env, 'POST', '/api/vault', { body: { meta: META } });
    const ids = Array.from({ length: 2300 }, (_, i) => `rec_${String(i).padStart(6, '0')}_xxxxxx`);
    await env.DB.batch(ids.map((id) => env.DB.prepare('INSERT INTO records(user_id,id,ct,updated_at) VALUES (111,?,?,0)').bind(id, 'v1.AAAA')));
    await env.DB.prepare('UPDATE vaults SET rec_count=? WHERE user_id=111').bind(ids.length).run();
    const got = [];
    let after = '';
    let pages = 0;
    do {
      const { data } = await call(env, 'GET', `/api/records?after=${after}`);
      got.push(...data.records.map((r) => r.id));
      after = data.next || '';
      pages++;
    } while (after);
    assert.equal(pages, 3);
    assert.deepEqual(got, ids);
    assert.equal((await call(env, 'GET', '/api/records?after=../../x')).status, 400);
    // оновлення не міняє лічильник, нова вставка — міняє
    await call(env, 'PUT', `/api/records/${ids[0]}`, { body: { ct: 'v1.BBBB' } });
    await call(env, 'PUT', '/api/records/new_record_000000001', { body: { ct: 'v1.BBBB' } });
    assert.equal((await call(env, 'GET', '/api/vault')).data.rec_count, 2301);
  });
});

describe('PIN, фото, Монобанк', () => {
  test('PIN: 5 спроб, скидання, ізоляція', async () => {
    const env = makeEnv();
    await call(env, 'POST', '/api/vault', { body: { meta: META }, uid: 222 });
    const dev = 'device_' + 'x'.repeat(16);
    const proof = crypto.getRandomValues(new Uint8Array(32));
    const proofHash = Buffer.from(await crypto.subtle.digest('SHA-256', proof)).toString('hex');
    const body = { proof_hash: proofHash, wrapped: { iv: Buffer.from(crypto.getRandomValues(new Uint8Array(12))).toString('base64'), key: 'QUJD' } };
    assert.equal((await call(env, 'PUT', `/api/pin/${dev}`, { body, uid: 222 })).status, 200);
    const good = { proof: Buffer.from(proof).toString('base64') };
    const bad = { proof: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64') };
    let r = await call(env, 'POST', `/api/pin/${dev}/unlock`, { body: good, uid: 222 });
    assert.deepEqual([r.status, r.data.wrapped.key], [200, 'QUJD']);
    for (const left of [4, 3, 2, 1]) {
      r = await call(env, 'POST', `/api/pin/${dev}/unlock`, { body: bad, uid: 222 });
      assert.deepEqual([r.status, r.data], [403, { error: 'wrong_pin', left }]);
    }
    assert.equal((await call(env, 'POST', `/api/pin/${dev}/unlock`, { body: good, uid: 222 })).status, 200);
    for (let i = 0; i < 4; i++) await call(env, 'POST', `/api/pin/${dev}/unlock`, { body: bad, uid: 222 });
    r = await call(env, 'POST', `/api/pin/${dev}/unlock`, { body: bad, uid: 222 });
    assert.deepEqual([r.status, r.data], [410, { error: 'pin_reset' }]);
    assert.equal((await call(env, 'POST', `/api/pin/${dev}/unlock`, { body: good, uid: 222 })).status, 404);
    assert.equal((await call(env, 'PUT', `/api/pin/${dev}`, { body: { proof_hash: 'zz', wrapped: {} }, uid: 222 })).status, 400);
    await call(env, 'PUT', `/api/pin/${dev}`, { body, uid: 222 });
    assert.equal((await call(env, 'POST', `/api/pin/${dev}/unlock`, { body: good, uid: 111 })).status, 404);
    assert.equal((await call(env, 'DELETE', '/api/pin', { uid: 222 })).data.removed, 1);
  });

  test('фото: base64, окрема база, ліміт місця, чуже не видно', async () => {
    const env = makeEnv({ PHOTO_QUOTA_MB: '0.002' }); // ≈2 КБ
    await call(env, 'POST', '/api/vault', { body: { meta: META }, uid: 222 });
    const bid = 'blob_' + 'y'.repeat(16);
    const data = Buffer.concat([Buffer.from('FV1'), crypto.getRandomValues(new Uint8Array(900))]).toString('base64');
    const put = await call(env, 'PUT', `/api/blobs/${bid}`, { body: data, uid: 222 });
    assert.deepEqual([put.status, put.data.used, put.data.quota], [200, data.length, 0.002 * 1024 * 1024]);
    const got = await call(env, 'GET', `/api/blobs/${bid}`, { uid: 222, raw: true });
    assert.deepEqual([got.status, got.body], [200, data]);
    assert.equal(await env.PHOTOS.prepare('SELECT COUNT(*) AS n FROM photos').first('n'), 1);
    assert.equal(await env.DB.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='photos'").first('n'), 0,
      'фото не мають лежати в основній базі');
    const plainJpeg = Buffer.from('PLAINJPEG' + 'x'.repeat(100)).toString('base64');
    assert.equal((await call(env, 'PUT', `/api/blobs/${bid}`, { body: plainJpeg, uid: 222 })).status, 400);
    assert.equal((await call(env, 'PUT', `/api/blobs/${bid}`, { body: 'RlYx' + '!'.repeat(100), uid: 222 })).status, 400);
    assert.equal((await call(env, 'GET', `/api/blobs/${bid}`, { uid: 111 })).status, 404);
    // заміна того самого фото не рахується двічі, нове понад ліміт — 507
    assert.equal((await call(env, 'PUT', `/api/blobs/${bid}`, { body: data, uid: 222 })).status, 200);
    assert.equal((await call(env, 'PUT', '/api/blobs/' + 'z'.repeat(20), { body: data, uid: 222 })).status, 507);
    const v = (await call(env, 'GET', '/api/vault', { uid: 222 })).data;
    assert.deepEqual(v.photos, { used: data.length, quota: 0.002 * 1024 * 1024 });
    assert.equal((await call(env, 'DELETE', `/api/blobs/${bid}`, { uid: 222 })).status, 200);
    assert.equal((await call(env, 'GET', `/api/blobs/${bid}`, { uid: 222 })).status, 404);
  });

  test('фото: адмін (перший у списку) може зайняти всю базу, друзі — лише свій ліміт', async () => {
    const env = makeEnv({ PHOTO_QUOTA_MB: '0.002', PHOTO_TOTAL_MB: '0.01' }); // друзям ≈2 КБ, усього ≈10 КБ
    const data = Buffer.concat([Buffer.from('FV1'), crypto.getRandomValues(new Uint8Array(900))]).toString('base64');
    for (const uid of [111, 222]) await call(env, 'POST', '/api/vault', { body: { meta: META }, uid });
    for (const c of 'abc') {
      assert.equal((await call(env, 'PUT', '/api/blobs/' + c.repeat(20), { body: data, uid: 111 })).status, 200, 'адмін понад 2 КБ');
    }
    assert.equal((await call(env, 'PUT', '/api/blobs/' + 'd'.repeat(20), { body: data, uid: 222 })).status, 200);
    const r = await call(env, 'PUT', '/api/blobs/' + 'e'.repeat(20), { body: data, uid: 222 });
    assert.deepEqual([r.status, r.data.error], [507, 'quota exceeded']);
    const total = 0.01 * 1024 * 1024;
    // адмінові показується все, що лишилось у базі (без місця, яке зайняв друг)
    assert.deepEqual((await call(env, 'GET', '/api/vault', { uid: 111 })).data.photos, { used: 3 * data.length, quota: total - data.length });
    assert.deepEqual((await call(env, 'GET', '/api/vault', { uid: 222 })).data.photos, { used: data.length, quota: 0.002 * 1024 * 1024 });
    // ADMIN_USER_IDS перевизначає, хто адмін
    const env2 = makeEnv({ PHOTO_QUOTA_MB: '0.002', ADMIN_USER_IDS: '222' });
    await call(env2, 'POST', '/api/vault', { body: { meta: META }, uid: 111 });
    await call(env2, 'PUT', '/api/blobs/' + 'a'.repeat(20), { body: data, uid: 111 });
    assert.equal((await call(env2, 'PUT', '/api/blobs/' + 'b'.repeat(20), { body: data, uid: 111 })).status, 507);
  });

  test('фото: загальна стеля бази на всіх людей', async () => {
    const env = makeEnv({ PHOTO_QUOTA_MB: '1', PHOTO_TOTAL_MB: '0.003' }); // ≈3 КБ на всіх
    const data = Buffer.concat([Buffer.from('FV1'), crypto.getRandomValues(new Uint8Array(900))]).toString('base64');
    for (const uid of [111, 222]) await call(env, 'POST', '/api/vault', { body: { meta: META }, uid });
    assert.equal((await call(env, 'PUT', '/api/blobs/' + 'a'.repeat(20), { body: data, uid: 111 })).status, 200);
    assert.equal((await call(env, 'PUT', '/api/blobs/' + 'b'.repeat(20), { body: data, uid: 222 })).status, 200);
    const r = await call(env, 'PUT', '/api/blobs/' + 'c'.repeat(20), { body: data, uid: 222 });
    assert.deepEqual([r.status, r.data.error], [507, 'storage full']);
    // заміна вже наявного фото не впирається в стелю
    assert.equal((await call(env, 'PUT', '/api/blobs/' + 'b'.repeat(20), { body: data, uid: 222 })).status, 200);
  });

  test('фото понад ліміт рядка D1 відхиляється до запису', async () => {
    const env = makeEnv();
    await call(env, 'POST', '/api/vault', { body: { meta: META } });
    const big = 'RlYx' + 'A'.repeat(1_950_000);
    assert.equal((await call(env, 'PUT', '/api/blobs/' + 'b'.repeat(20), { body: big })).status, 413);
  });

  test('Монобанк: вебхук запечатується, телефон відкриває його кодом фронтенду', async () => {
    const env = makeEnv();
    await call(env, 'POST', '/api/vault', { body: { meta: META }, uid: 222 });
    const keys = await FC.newInboxKeys();
    const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
    const setup = { hook_hash: await FC.sha256hex(secret), pubkey: keys.pub };
    assert.equal((await call(env, 'PUT', '/api/mono', { body: { ...setup, pubkey: 'QUJD' }, uid: 222 })).status, 400);
    const offCurve = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64');
    assert.equal((await call(env, 'PUT', '/api/mono', { body: { ...setup, pubkey: offCurve }, uid: 222 })).status, 400);
    assert.equal((await call(env, 'PUT', '/api/mono', { body: setup, uid: 222 })).status, 200);
    assert.equal((await call(env, 'GET', '/api/vault', { uid: 222 })).data.mono, true);

    assert.equal((await call(env, 'GET', `/api/mono/hook/${secret}`, { auth: false })).status, 200);
    assert.equal((await call(env, 'GET', '/api/mono/hook/' + 'w'.repeat(43), { auth: false })).status, 404);
    const item = { id: 'ZuHWzqkKGVo=', time: 1764324000, description: 'Сільпо', mcc: 5411, amount: -45050, currencyCode: 980, balance: 1234500, hold: false };
    const hook = { type: 'StatementItem', data: { account: 'acc1', statementItem: item } };
    assert.equal((await call(env, 'POST', `/api/mono/hook/${secret}`, { body: hook, auth: false })).status, 200);
    assert.equal((await call(env, 'POST', `/api/mono/hook/${secret}`, { body: { type: 'Other' }, auth: false })).status, 200);
    assert.equal((await call(env, 'POST', `/api/mono/hook/${secret}`, { body: '{not json', auth: false })).status, 200);

    const { items } = (await call(env, 'GET', '/api/mono/inbox', { uid: 222 })).data;
    assert.equal(items.length, 1);
    const dump = JSON.stringify(await env.DB.prepare('SELECT * FROM inbox').all());
    assert.ok(!dump.includes('Сільпо') && !dump.includes('45050'), 'у базі не має бути відкритого тексту');
    const opened = await FC.openSealed(await FC.importInboxKey(keys.priv), keys.pub, items[0].blob);
    assert.equal(opened.statementItem.description, 'Сільпо');
    assert.equal(opened.statementItem.amount, -45050);

    assert.deepEqual((await call(env, 'POST', '/api/mono/inbox/ack', { body: { ids: [items[0].id] }, uid: 222 })).data, { removed: 1 });
    assert.deepEqual((await call(env, 'GET', '/api/mono/inbox', { uid: 222 })).data.items, []);
    assert.equal((await call(env, 'DELETE', '/api/mono', { uid: 222 })).status, 200);
    assert.equal((await call(env, 'POST', `/api/mono/hook/${secret}`, { body: hook, auth: false })).status, 404);
  });

  test('Монобанк: запасний шлях через Worker', async () => {
    const seen = {};
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        seen.token = req.headers['x-token'];
        const reply = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
        if (req.method === 'GET' && req.url === '/personal/client-info') reply(200, { name: 'Тест', accounts: [{ id: 'acc1', currencyCode: 980 }] });
        else if (req.method === 'POST') { seen.webhook = JSON.parse(body); reply(200, {}); } else reply(429, { errorDescription: 'Too many requests' });
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const env = makeEnv({ MONO_API_URL: `http://127.0.0.1:${srv.address().port}` });
      const token = 'u' + 'A'.repeat(43);
      let r = await call(env, 'POST', '/api/mono/proxy', { body: { method: 'GET', path: '/personal/client-info', token } });
      assert.deepEqual([r.status, r.data.status, r.data.data.name], [200, 200, 'Тест']);
      assert.equal(seen.token, token);
      r = await call(env, 'POST', '/api/mono/proxy', { body: { method: 'POST', path: '/personal/webhook', token, body: { webHookUrl: 'https://x/api/mono/hook/s' } } });
      assert.equal(r.data.status, 200);
      assert.equal(seen.webhook.webHookUrl, 'https://x/api/mono/hook/s');
      r = await call(env, 'POST', '/api/mono/proxy', { body: { method: 'GET', path: '/personal/statement/acc1/1700000000/1700100000', token } });
      assert.equal(r.data.status, 429);
      for (const bad of [
        { method: 'GET', path: '/bank/currency', token },
        { method: 'DELETE', path: '/personal/client-info', token },
        { method: 'GET', path: '/personal/client-info', token: 'short' },
        { method: 'GET', path: '/personal/client-info/../x', token },
      ]) assert.equal((await call(env, 'POST', '/api/mono/proxy', { body: bad })).status, 400, JSON.stringify(bad));
      const off = makeEnv({ MONO_PROXY: '0' });
      assert.equal((await call(off, 'POST', '/api/mono/proxy', { body: { method: 'GET', path: '/personal/client-info', token } })).status, 404);
    } finally {
      srv.close();
    }
  });
});

describe('безпека налаштувань', () => {
  test('CORS лише для свого сайту', async () => {
    const env = makeEnv();
    const pre = await worker.fetch(new Request(HOST + '/api/vault', { method: 'OPTIONS', headers: { origin: 'https://username.github.io' } }), env);
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), 'https://username.github.io');
    assert.match(pre.headers.get('access-control-allow-headers'), /x-init-data/);
    const evil = await worker.fetch(new Request(HOST + '/api/vault', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } }), env);
    assert.equal(evil.status, 403);
    assert.equal(evil.headers.get('access-control-allow-origin'), null);
    const r = await call(env, 'GET', '/api/vault', { headers: { origin: 'https://username.github.io' } });
    assert.equal(r.headers.get('access-control-allow-origin'), 'https://username.github.io');
    assert.equal(r.headers.get('cache-control'), 'no-store');
  });

  test('DEV_MODE не діє поза localhost', async () => {
    const env = makeEnv({ DEV_MODE: '1' });
    assert.equal((await call(env, 'GET', '/api/vault', { auth: false })).status, 401);
    assert.equal((await call(env, 'GET', '/api/vault', { auth: false, host: 'http://127.0.0.1:8787' })).status, 200);
  });

  test('без BOT_ID / ALLOWED_USER_IDS сервер не пускає нікого', async () => {
    const env = makeEnv({ BOT_ID: '', ALLOWED_USER_IDS: '' });
    assert.equal((await call(env, 'GET', '/api/vault')).status, 503);
    assert.deepEqual((await call(env, 'GET', '/api/health', { auth: false })).data, { ok: true, version: 4, release: VERSION, configured: false });
  });
});

describe('бекап і відновлення', () => {
  const TOKEN = 'b'.repeat(40);
  const authz = { authorization: `Bearer ${TOKEN}` };

  test('бекап вимкнений без токена і захищений токеном', async () => {
    const env = makeEnv();
    assert.equal((await call(env, 'GET', '/api/backup/info', { auth: false })).status, 404);
    const on = makeEnv({ BACKUP_TOKEN: TOKEN });
    assert.equal((await call(on, 'GET', '/api/backup/info', { auth: false })).status, 401);
    assert.equal((await call(on, 'GET', '/api/backup/info', { auth: false, headers: { authorization: 'Bearer ' + 'c'.repeat(40) } })).status, 401);
    assert.equal((await call(on, 'GET', '/api/backup/info', { auth: false, headers: authz })).status, 200);
    // токен бекапу не дає записувати
    assert.equal((await call(on, 'POST', '/api/restore/rows/records', { auth: false, headers: authz, body: { rows: [] } })).status, 404);
  });

  test('повний бекап → відновлення в чисту базу дає те саме', async () => {
    const src = makeEnv({ BACKUP_TOKEN: TOKEN });
    await call(src, 'POST', '/api/vault', { body: { meta: META, settings: 'v1.U0VU' } });
    for (let i = 0; i < 1203; i++) await src.DB.prepare('INSERT INTO records(user_id,id,ct,updated_at) VALUES (111,?,?,1)').bind(`r${String(i).padStart(5, '0')}_aaaaaaaaaaaa`, `v1.Q${i}`).run();
    await src.DB.prepare('UPDATE vaults SET rec_count=1203').run();
    const photo = Buffer.concat([Buffer.from('FV1'), crypto.getRandomValues(new Uint8Array(500))]).toString('base64');
    await call(src, 'PUT', '/api/blobs/photo_aaaaaaaaaaaaaa', { body: photo });

    // «GitHub Actions» забирає все сторінками
    const dump = {};
    for (const table of ['vaults', 'records', 'pins', 'mono', 'inbox']) {
      dump[table] = [];
      let after = null;
      do {
        const q = after ? `?after=${encodeURIComponent(JSON.stringify(after))}` : '';
        const { status, data } = await call(src, 'GET', `/api/backup/rows/${table}${q}`, { auth: false, headers: authz });
        assert.equal(status, 200, table);
        dump[table].push(...data.rows);
        after = data.next;
      } while (after);
    }
    assert.equal(dump.records.length, 1203);
    const { photos } = (await call(src, 'GET', '/api/backup/photos', { auth: false, headers: authz })).data;
    assert.equal(photos.length, 1);
    const ph = await call(src, 'GET', `/api/backup/photo/${photos[0].user_id}/${photos[0].id}`, { auth: false, headers: authz, raw: true });
    assert.equal(ph.body, photo);
    const info = (await call(src, 'GET', '/api/backup/info', { auth: false, headers: authz })).data;
    assert.deepEqual(info.users, [{ user_id: 111, rec_count: 1203 }]);
    assert.equal(info.photos.count, 1);
    assert.equal((await call(src, 'POST', '/api/backup/done', { auth: false, headers: authz, body: { records: 1203, photos: 1 } })).status, 200);
    assert.ok((await call(src, 'GET', '/api/vault')).data.backup_at > 0);

    // відновлення в нову порожню базу
    const RT = 'r'.repeat(40);
    const dst = makeEnv({ RESTORE_TOKEN: RT });
    const rauth = { authorization: `Bearer ${RT}` };
    for (const [table, rows] of Object.entries(dump)) {
      for (let i = 0; i < rows.length; i += 500) {
        const r = await call(dst, 'POST', `/api/restore/rows/${table}`, { auth: false, headers: rauth, body: { rows: rows.slice(i, i + 500) } });
        assert.equal(r.status, 200, table);
      }
    }
    assert.equal((await call(dst, 'PUT', `/api/restore/photo/111/${photos[0].id}?created_at=${photos[0].created_at}`, { auth: false, headers: rauth, body: ph.body })).status, 200);
    assert.equal((await call(dst, 'POST', '/api/restore/finish', { auth: false, headers: rauth })).status, 200);
    const v = (await call(dst, 'GET', '/api/vault')).data;
    assert.deepEqual([v.meta, v.settings, v.rec_count], [META, 'v1.U0VU', 1203]);
    assert.equal((await call(dst, 'GET', `/api/blobs/${photos[0].id}`, { raw: true })).body, photo);
    assert.equal((await call(dst, 'GET', '/api/records?limit=5')).data.records[0].ct, 'v1.Q0');
  });
});

describe('зашифрована копія з телефона', () => {
  test('тимчасове посилання: частини склеюються, чуже/сміття — 404', async () => {
    const env = makeEnv();
    await call(env, 'POST', '/api/vault', { body: { meta: META } });
    const big = '{"format":"finvault-backup","version":1,"pad":"' + 'x'.repeat(3_200_000) + '"}';
    assert.equal((await call(env, 'POST', '/api/export', { body: '{"hello":1}' })).status, 400);
    assert.equal((await call(env, 'POST', '/api/export', { body: big, auth: false })).status, 401);
    const r = await call(env, 'POST', '/api/export', { body: big });
    assert.equal(r.status, 200);
    const path = new URL(r.data.url).pathname;
    assert.match(path, /^\/api\/export\/[A-Za-z0-9_-]{43}$/);
    assert.equal(await env.DB.prepare('SELECT COUNT(*) AS n FROM exports').first('n'), 3);
    const got = await call(env, 'GET', path, { auth: false, raw: true });
    assert.equal(got.status, 200);
    assert.equal(got.body, big);
    assert.match(got.headers.get('content-disposition'), /attachment; filename="finvault-\d{4}-\d{2}-\d{2}\.fvbackup\.json"/);
    assert.equal((await call(env, 'GET', '/api/export/' + 'A'.repeat(43), { auth: false })).status, 404);
    assert.equal((await call(env, 'GET', '/api/export/short', { auth: false })).status, 404);
    // прострочене не віддається і прибирається при наступному експорті
    await env.DB.prepare('UPDATE exports SET expires_at = 1').run();
    assert.equal((await call(env, 'GET', path, { auth: false })).status, 404);
    await call(env, 'POST', '/api/export', { body: '{"format":"finvault-backup"}' });
    assert.equal(await env.DB.prepare('SELECT COUNT(*) AS n FROM exports').first('n'), 1);
  });
});
