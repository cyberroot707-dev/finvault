// Наскрізна перевірка бекапу: Worker (емулятор D1) → backup.mjs → фейковий Telegram → restore.mjs → чиста база.
// Запуск: node --test backup/test/
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { serve } from '../../worker/dev/server.mjs';
import { D1Shim } from '../../worker/dev/d1shim.mjs';
import { resetSchemaFlag } from '../../worker/src/db.js';

const TOKEN = 'backup-token-' + 'x'.repeat(30);
const RTOKEN = 'restore-token-' + 'y'.repeat(30);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fv-backup-'));
const sentToTelegram = [];
let srcEnv; let srcServer; let tgServer; let backup; let restore;

function env(extra) {
  resetSchemaFlag();
  return { DB: new D1Shim(':memory:'), PHOTOS: new D1Shim(':memory:'), DEV_MODE: '1', ...extra };
}

async function api(port, method, p, body, headers = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method,
    headers: { 'content-type': typeof body === 'string' ? 'text/plain' : 'application/json', ...headers },
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
  });
  const text = await res.text();
  try { return { status: res.status, data: JSON.parse(text) }; } catch { return { status: res.status, data: text }; }
}

const photoB64 = (n) => Buffer.concat([Buffer.from('FV1'), Buffer.alloc(n, 7)]).toString('base64');

before(async () => {
  srcEnv = env({ BACKUP_TOKEN: TOKEN });
  srcServer = await serve(srcEnv, 18787);
  tgServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': req.headers['content-type'] } }).formData();
    const method = req.url.split('/').pop();
    const doc = form.get('document');
    sentToTelegram.push({
      method, token: req.url.split('/')[1], chat: form.get('chat_id'), text: form.get('text'), caption: form.get('caption'),
      name: doc?.name, bytes: doc ? Buffer.from(await doc.arrayBuffer()) : null,
    });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: { message_id: sentToTelegram.length } }));
  });
  await new Promise((r) => tgServer.listen(18790, '127.0.0.1', r));

  Object.assign(process.env, {
    WORKER_URL: 'http://127.0.0.1:18787', BACKUP_TOKEN: TOKEN, TG_BOT_TOKEN: '123:SECRET', TG_CHAT_ID: '111',
    TELEGRAM_API: 'http://127.0.0.1:18790', STATE_FILE: path.join(tmp, 'state.json'), OUT_DIR: path.join(tmp, 'out'),
  });
  backup = await import('../backup.mjs');
  restore = await import('../restore.mjs');

  // дані: сейф, 1250 записів, 3 фото (dev-режим: користувач 1)
  await api(18787, 'POST', '/api/vault', { meta: { v: 1, kdf: { salt: 'AAAA', iter: 600000 } }, settings: 'v1.U0VU' });
  for (let i = 0; i < 1250; i++) await api(18787, 'PUT', `/api/records/rec_${String(i).padStart(5, '0')}_abcdefgh`, { ct: `v1.QUJD${i}` });
  for (let i = 0; i < 3; i++) await api(18787, 'PUT', `/api/blobs/photo_${i}_abcdefghijk`, photoB64(1000 + i));
});

after(() => {
  srcServer.close();
  tgServer.close();
});

test('бекап: файл у Telegram, фото, стан, позначка на сервері', async () => {
  const r = await backup.runBackup();
  assert.deepEqual([r.records, r.photos, r.newPhotos, r.alerts.length], [1250, 3, 3, 0]);
  const docs = sentToTelegram.filter((m) => m.method === 'sendDocument');
  assert.equal(docs.length, 2);
  assert.match(docs[0].name, /^finvault-\d{4}-\d{2}-\d{2}-\d{6}\.fvbackup\.json\.gz$/);
  assert.match(docs[0].caption, /Записів: 1250/);
  assert.equal(docs[0].chat, '111');
  const core = JSON.parse(zlib.gunzipSync(docs[0].bytes));
  assert.equal(core.format, 'finvault-backup');
  assert.equal(core.tables.records.length, 1250);
  assert.equal(core.tables.vaults[0].settings, 'v1.U0VU');
  assert.equal(core.photos_index.length, 3);
  const lines = zlib.gunzipSync(docs[1].bytes).toString().trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 3);
  assert.equal(lines[2].data, photoB64(1002));
  const state = JSON.parse(fs.readFileSync(process.env.STATE_FILE, 'utf8'));
  assert.equal(state.last.users['1'], 1250);
  assert.equal(state.sent_photos.length, 3);
  assert.ok(fs.readdirSync(process.env.OUT_DIR).length >= 2);
  const v = await api(18787, 'GET', '/api/vault');
  assert.ok(v.data.backup_at > 0, 'застосунок має бачити час бекапу');
  assert.ok(!JSON.stringify(sentToTelegram.map((m) => m.text || m.caption)).includes('SECRET'));
});

test('повторний бекап: фото вдруге не шлються; різке зменшення записів — тривога', async () => {
  sentToTelegram.length = 0;
  await new Promise((r) => setTimeout(r, 1100)); // інша секунда — інша назва файлу
  await api(18787, 'PUT', '/api/blobs/photo_new_abcdefghijk', photoB64(500));
  for (let i = 0; i < 200; i++) await api(18787, 'DELETE', `/api/records/rec_${String(i).padStart(5, '0')}_abcdefgh`);
  const r = await backup.runBackup();
  assert.equal(r.newPhotos, 1);
  assert.equal(r.alerts.length, 1);
  const alert = sentToTelegram.find((m) => m.method === 'sendMessage');
  assert.match(alert.text, /1050 замість 1250/);
  const photoDocs = sentToTelegram.filter((m) => m.name?.includes('photos'));
  assert.equal(zlib.gunzipSync(photoDocs[0].bytes).toString().trim().split('\n').length, 1);
});

test('відновлення в чисту базу з файлів бекапу', async () => {
  // файли так, як їх зберіг би Telegram Desktop: усі в одній папці
  const dir = path.join(tmp, 'from-telegram');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(process.env.OUT_DIR)) fs.copyFileSync(path.join(process.env.OUT_DIR, f), path.join(dir, f));

  const dstEnv = env({ RESTORE_TOKEN: RTOKEN });
  const dst = await serve(dstEnv, 18788);
  try {
    const out = [];
    const res = await restore.runRestore({ worker: 'http://127.0.0.1:18788', token: RTOKEN, dir, log: (m) => out.push(m) });
    assert.equal(res.photos, 4);
    const v = await api(18788, 'GET', '/api/vault');
    assert.deepEqual([v.data.settings, v.data.rec_count], ['v1.U0VU', 1050]);
    const recs = await api(18788, 'GET', '/api/records?limit=1');
    assert.equal(recs.data.records[0].id, 'rec_00200_abcdefgh');
    assert.equal((await api(18788, 'GET', '/api/blobs/photo_new_abcdefghijk')).data, photoB64(500));
    // хибний токен відновлення
    await assert.rejects(restore.runRestore({ worker: 'http://127.0.0.1:18788', token: 'z'.repeat(40), dir, log() {} }), /401/);
  } finally {
    dst.close();
  }
});

test('відновлення копії із застосунку (без Telegram ID → потрібен --user)', async () => {
  const dir = path.join(tmp, 'from-app');
  fs.mkdirSync(dir, { recursive: true });
  const copy = {
    format: 'finvault-backup', version: 1, source: 'app', created_at: 1764400000,
    tables: { vaults: [{ user_id: null, meta: '{"v":1}', settings: 'v1.QQ==', created_at: 1, updated_at: 1 }], records: [{ user_id: null, id: 'only_one_record_abc', ct: 'v1.QUJD', updated_at: 1 }] },
  };
  fs.writeFileSync(path.join(dir, 'finvault-2026-11-29.fvbackup.json'), JSON.stringify(copy));
  const dstEnv = env({ RESTORE_TOKEN: RTOKEN });
  const dst = await serve(dstEnv, 18789);
  try {
    await assert.rejects(restore.runRestore({ worker: 'http://127.0.0.1:18789', token: RTOKEN, dir, log() {} }), /--user/);
    await restore.runRestore({ worker: 'http://127.0.0.1:18789', token: RTOKEN, dir, user: '1', log() {} });
    const v = await api(18789, 'GET', '/api/vault');
    assert.deepEqual([v.data.meta, v.data.rec_count], [{ v: 1 }, 1]);
  } finally {
    dst.close();
  }
});
