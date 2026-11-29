// FinVault API на Cloudflare Workers. Сервер — «тупе сховище» шифротексту:
// усе шифрування і всі звіти відбуваються на телефоні.
import * as db from './db.js';
import { AuthError, TELEGRAM_PUBLIC_KEYS, validateInitData } from './auth.js';
import { parsePublicKey, seal } from './seal.js';
import { VERSION } from './version.js';
import { HttpError, b64decode, b64url, dec, empty, enc, json, safeEqual, sha256hex, text } from './util.js';

const CT_RE = /^v1\.[A-Za-z0-9+/]+={0,2}$/;
const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{20,128}$/;
const HOOK_RE = /^[A-Za-z0-9_-]{32,64}$/;

export const LIMITS = {
  META: 8 * 1024,
  SETTINGS: 128 * 1024,
  RECORD: 16 * 1024, // запис із коментарем і підписами до фото
  RECORDS_PER_USER: 100_000,
  PIN_FAILURES: 5,
  PIN_DEVICES: 20,
  PHOTO_B64: 1_900_000, // ≈1,4 МБ зашифрованого фото; рядок D1 — до 2 МБ
  INBOX: 5000,
  PAGE: 1000,
  EXPORT: 12 * 1024 * 1024, // ≈40 тис. записів; фото сюди не входять
};

// Дозволені запити до Монобанку через запасний шлях (якщо банк не пускає запити прямо з телефона)
const MONO_ALLOWED = [
  ['GET', /^\/personal\/client-info$/],
  ['POST', /^\/personal\/webhook$/],
  ['GET', /^\/personal\/statement\/[A-Za-z0-9_-]{1,64}\/\d{1,12}(\/\d{1,12})?$/],
];

const DEV_UID = 1;

function config(env) {
  const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean).map(Number).filter(Number.isSafeInteger);
  const ids = list(env.ALLOWED_USER_IDS);
  // Адмін (власник) не має особистого ліміту фото — йому доступна вся база.
  // ADMIN_USER_IDS можна не задавати: тоді адмін — перший ID в ALLOWED_USER_IDS.
  const admins = list(env.ADMIN_USER_IDS);
  return {
    botId: String(env.BOT_ID || '').trim(),
    allowed: new Set(ids),
    admins: new Set(admins.length ? admins : ids.slice(0, 1)),
    origins: String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean),
    // TELEGRAM_PUBLIC_KEY_HEX — лише для тестів; у бою береться офіційний ключ Telegram
    publicKey: env.TELEGRAM_PUBLIC_KEY_HEX || TELEGRAM_PUBLIC_KEYS[env.TELEGRAM_ENV || 'prod'] || TELEGRAM_PUBLIC_KEYS.prod,
    maxAge: Number(env.INIT_DATA_MAX_AGE || 86400),
    dev: env.DEV_MODE === '1',
    monoApi: String(env.MONO_API_URL || 'https://api.monobank.ua').replace(/\/+$/, ''),
    monoProxy: env.MONO_PROXY !== '0',
    backupToken: String(env.BACKUP_TOKEN || ''),
    restoreToken: String(env.RESTORE_TOKEN || ''),
    // місце під фото: на кожного користувача і загалом на базу PHOTOS (D1 free — 500 МБ на базу)
    photoQuota: Number(env.PHOTO_QUOTA_MB || 70) * 1024 * 1024,
    photoTotal: Number(env.PHOTO_TOTAL_MB || 480) * 1024 * 1024,
  };
}

const configured = (cfg) => /^\d+$/.test(cfg.botId) && cfg.allowed.size > 0;

// Локальний режим розробки (користувач 1) — теж адмін
const isAdmin = (cfg, uid) => cfg.admins.has(uid) || (cfg.dev && uid === DEV_UID);

/** Скільки місця під фото реально доступно цій людині: її ліміт (в адміна — без нього), але не більше, ніж лишилось у базі. */
function photoLimit(cfg, uid, { total, mine }) {
  const personal = isAdmin(cfg, uid) ? Infinity : cfg.photoQuota;
  return { used: mine, quota: Math.max(0, Math.min(personal, cfg.photoTotal - (total - mine))) };
}

// ---------- Розбір запиту ----------

async function readBody(request, limit) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > limit) throw new HttpError(413, 'too large');
  const buf = new Uint8Array(await request.arrayBuffer());
  if (buf.length > limit) throw new HttpError(413, 'too large');
  return buf;
}

async function readJson(request, limit) {
  let data;
  try {
    data = JSON.parse(dec.decode(await readBody(request, limit)));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, 'bad json');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, 'bad json');
  return data;
}

function checkCt(value, limit, name) {
  if (typeof value !== 'string' || value.length > limit || !CT_RE.test(value)) throw new HttpError(400, `bad ${name}`);
  return value;
}

function checkMeta(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.v !== 1) throw new HttpError(400, 'bad meta');
  const dumped = JSON.stringify(value);
  if (dumped.length > LIMITS.META) throw new HttpError(400, 'bad meta');
  return dumped;
}

function checkId(value) {
  if (!ID_RE.test(value)) throw new HttpError(400, 'bad id');
  return value;
}

function b64Bytes(value, length = null) {
  if (typeof value !== 'string' || value.length > 4096 || !B64_RE.test(value)) throw new HttpError(400, 'bad base64');
  let raw;
  try { raw = b64decode(value); } catch { throw new HttpError(400, 'bad base64'); }
  if (length !== null && raw.length !== length) throw new HttpError(400, 'bad length');
  return raw;
}

async function requireVault(env, uid) {
  const row = await db.getVault(env.DB, uid);
  if (!row) throw new HttpError(409, 'no vault');
  return row;
}

async function authenticate(request, ctx) {
  const { cfg, url } = ctx;
  // Режим розробки працює ТІЛЬКИ на localhost — навіть якщо DEV_MODE випадково задати в Cloudflare
  if (cfg.dev && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')) return DEV_UID;
  if (!configured(cfg)) throw new HttpError(503, 'not_configured');
  let info;
  try {
    info = await validateInitData(request.headers.get('x-init-data') || '', cfg.botId, cfg.publicKey, cfg.maxAge);
  } catch (e) {
    if (e instanceof AuthError) throw new HttpError(401, `unauthorized: ${e.message}`);
    throw e;
  }
  if (!cfg.allowed.has(info.userId)) throw new HttpError(403, 'forbidden');
  return info.userId;
}

async function bearer(request, token) {
  if (!token || token.length < 32) throw new HttpError(404, 'not found'); // вимкнено, якщо токен не задано
  const got = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!safeEqual(await sha256hex(got), await sha256hex(token))) throw new HttpError(401, 'unauthorized');
}

// ---------- Сейф і записи ----------

async function getVault(request, env, ctx) {
  const uid = await authenticate(request, ctx);
  const [row, mono, backup, stats] = await Promise.all([db.getVault(env.DB, uid), db.monoGet(env.DB, uid), db.backupState(env.DB),
    db.photoStats(db.photosDb(env), uid, '').catch(() => null)]);
  const photos = stats ? photoLimit(ctx.cfg, uid, stats) : null;
  if (!row) return json({ exists: false, photos });
  return json({
    exists: true,
    meta: JSON.parse(row.meta),
    settings: row.settings,
    updated_at: row.updated_at,
    rec_count: row.rec_count,
    mono: Boolean(mono),
    backup_at: backup?.last_at ?? null,
    photos,
  });
}

async function createVault(request, env, ctx) {
  const uid = await authenticate(request, ctx);
  const data = await readJson(request, LIMITS.META + LIMITS.SETTINGS + 1024);
  const meta = checkMeta(data.meta);
  const settings = data.settings == null ? null : checkCt(data.settings, LIMITS.SETTINGS, 'settings');
  if (!(await db.createVault(env.DB, uid, meta, settings))) throw new HttpError(409, 'vault exists');
  return json({ ok: true }, 201);
}

async function updateVault(request, env, ctx) {
  const uid = await authenticate(request, ctx);
  const data = await readJson(request, LIMITS.META + LIMITS.SETTINGS + 1024);
  const meta = 'meta' in data ? checkMeta(data.meta) : null;
  const setSettings = 'settings' in data;
  const settings = setSettings ? checkCt(data.settings, LIMITS.SETTINGS, 'settings') : null;
  if (meta === null && !setSettings) throw new HttpError(400, 'nothing to update');
  if (!(await db.updateVault(env.DB, uid, meta, settings, setSettings))) throw new HttpError(404, 'no vault');
  return json({ ok: true });
}

async function listRecords(request, env, ctx) {
  const uid = await authenticate(request, ctx);
  const after = ctx.url.searchParams.get('after') || '';
  if (after && !ID_RE.test(after)) throw new HttpError(400, 'bad cursor');
  const limit = Math.min(LIMITS.PAGE, Math.max(1, Number(ctx.url.searchParams.get('limit')) || LIMITS.PAGE));
  const records = await db.listRecords(env.DB, uid, after, limit);
  return json({ records, next: records.length === limit ? records[records.length - 1].id : null });
}

async function putRecord(request, env, ctx, [recId]) {
  const uid = await authenticate(request, ctx);
  checkId(recId);
  const data = await readJson(request, LIMITS.RECORD + 256);
  const ct = checkCt(data.ct, LIMITS.RECORD, 'ct');
  const vault = await requireVault(env, uid);
  if (vault.rec_count >= LIMITS.RECORDS_PER_USER && !(await db.recordExists(env.DB, uid, recId))) {
    throw new HttpError(507, 'too many records');
  }
  await db.putRecord(env.DB, uid, recId, ct);
  return json({ ok: true });
}

async function deleteRecord(request, env, ctx, [recId]) {
  const uid = await authenticate(request, ctx);
  checkId(recId);
  if (!(await db.deleteRecord(env.DB, uid, recId))) throw new HttpError(404, 'not found');
  return json({ ok: true });
}

// ---------- PIN ----------
// Ключ PIN = PBKDF2(PIN, секрет пристрою). Секрет пристрою (256 біт) живе лише на телефоні,
// тому той, хто має базу, не може перебрати PIN. А злодій телефона не може перебирати PIN офлайн:
// загорнутий ключ віддається тільки після перевірки тут, і на це є 5 спроб.

async function pinPut(request, env, ctx, [dev]) {
  const uid = await authenticate(request, ctx);
  checkId(dev);
  const data = await readJson(request, 4096);
  const { proof_hash: proofHash, wrapped } = data;
  if (typeof proofHash !== 'string' || !HEX64_RE.test(proofHash)) throw new HttpError(400, 'bad proof_hash');
  if (!wrapped || typeof wrapped !== 'object' || Object.keys(wrapped).sort().join() !== 'iv,key') throw new HttpError(400, 'bad wrapped');
  b64Bytes(wrapped.iv, 12);
  b64Bytes(wrapped.key);
  await requireVault(env, uid);
  if (!(await db.pinGet(env.DB, uid, dev)) && (await db.pinCount(env.DB, uid)) >= LIMITS.PIN_DEVICES) {
    throw new HttpError(507, 'too many devices');
  }
  await db.pinPut(env.DB, uid, dev, proofHash, JSON.stringify({ iv: wrapped.iv, key: wrapped.key }));
  return json({ ok: true });
}

async function pinUnlock(request, env, ctx, [dev]) {
  const uid = await authenticate(request, ctx);
  checkId(dev);
  const data = await readJson(request, 1024);
  const proof = b64Bytes(data.proof, 32);
  const row = await db.pinGet(env.DB, uid, dev);
  if (!row) throw new HttpError(404, 'no_pin');
  if (safeEqual(await sha256hex(proof), row.proof_hash)) {
    await db.pinSetFailures(env.DB, uid, dev, 0);
    return json({ wrapped: JSON.parse(row.wrapped) });
  }
  const failures = row.failures + 1;
  if (failures >= LIMITS.PIN_FAILURES) {
    await db.pinDelete(env.DB, uid, dev);
    throw new HttpError(410, 'pin_reset');
  }
  await db.pinSetFailures(env.DB, uid, dev, failures);
  throw new HttpError(403, 'wrong_pin', { left: LIMITS.PIN_FAILURES - failures });
}

async function pinDelete(request, env, ctx, [dev]) {
  const uid = await authenticate(request, ctx);
  checkId(dev);
  await db.pinDelete(env.DB, uid, dev);
  return json({ ok: true });
}

async function pinDeleteAll(request, env, ctx) {
  const uid = await authenticate(request, ctx);
  return json({ ok: true, removed: await db.pinDelete(env.DB, uid) });
}

// ---------- Фото чеків ----------
// Телефон шифрує фото (формат FV1) і шле його base64-текстом: так Worker не витрачає
// процесорний час на перекодування, а D1 зберігає звичайний рядок.

function checkPhoto(body) {
  if (body.length < 44 || body.length > LIMITS.PHOTO_B64 || !body.startsWith('RlYx') || !B64_RE.test(body)) {
    throw new HttpError(400, 'bad blob');
  }
  return body;
}

async function blobPut(request, env, ctx, [blobId]) {
  const uid = await authenticate(request, ctx);
  checkId(blobId);
  const body = checkPhoto(dec.decode(await readBody(request, LIMITS.PHOTO_B64)));
  await requireVault(env, uid);
  const ph = db.photosDb(env);
  const u = await db.photoStats(ph, uid, blobId); // заміна того самого фото не рахується двічі
  const after = { total: u.total - u.old + body.length, mine: u.mine - u.old + body.length };
  if (!isAdmin(ctx.cfg, uid) && after.mine > ctx.cfg.photoQuota) throw new HttpError(507, 'quota exceeded');
  if (after.total > ctx.cfg.photoTotal) throw new HttpError(507, 'storage full');
  await db.photoPut(ph, uid, blobId, body);
  return json({ ok: true, ...photoLimit(ctx.cfg, uid, after) });
}

async function blobGet(request, env, ctx, [blobId]) {
  const uid = await authenticate(request, ctx);
  checkId(blobId);
  const data = await db.photoGet(db.photosDb(env), uid, blobId);
  if (data == null) throw new HttpError(404, 'not found');
  return text(data);
}

async function blobDelete(request, env, ctx, [blobId]) {
  const uid = await authenticate(request, ctx);
  checkId(blobId);
  const ph = db.photosDb(env);
  await db.photoDelete(ph, uid, blobId);
  return json({ ok: true, ...photoLimit(ctx.cfg, uid, await db.photoStats(ph, uid, '')) });
}

// ---------- Монобанк ----------

async function monoSetup(request, env, ctx) {
  const uid = await authenticate(request, ctx);
  const data = await readJson(request, 2048);
  if (typeof data.hook_hash !== 'string' || !HEX64_RE.test(data.hook_hash)) throw new HttpError(400, 'bad hook_hash');
  try { await parsePublicKey(data.pubkey); } catch { throw new HttpError(400, 'bad pubkey'); }
  await requireVault(env, uid);
  await db.monoPut(env.DB, uid, data.hook_hash, data.pubkey);
  return json({ ok: true });
}

async function monoDelete(request, env, ctx) {
  const uid = await authenticate(request, ctx);
  await db.monoDelete(env.DB, uid);
  return json({ ok: true });
}

async function monoInbox(request, env, ctx) {
  const uid = await authenticate(request, ctx);
  return json({ items: await db.inboxList(env.DB, uid) });
}

async function monoAck(request, env, ctx) {
  const uid = await authenticate(request, ctx);
  const { ids } = await readJson(request, 64 * 1024);
  if (!Array.isArray(ids) || ids.length > 1000 || !ids.every(Number.isSafeInteger)) throw new HttpError(400, 'bad ids');
  return json({ removed: await db.inboxDelete(env.DB, uid, ids) });
}

/** Публічна адреса для Монобанку. Відповідати треба строго 200 і швидко (до 5 с). */
async function monoHook(request, env, ctx, [secret]) {
  if (!HOOK_RE.test(secret)) return empty(404);
  const row = await db.monoByHook(env.DB, await sha256hex(secret));
  if (!row) return empty(404);
  if (request.method === 'GET') return empty(200); // перевірка адреси під час підключення вебхука
  let payload;
  try {
    payload = JSON.parse(dec.decode(await readBody(request, 64 * 1024)));
  } catch {
    return empty(200);
  }
  if (!payload || payload.type !== 'StatementItem' || !payload.data || typeof payload.data !== 'object') return empty(200);
  const sealed = await seal(b64decode(row.pubkey), enc.encode(JSON.stringify(payload.data)));
  payload = null; // відкритий текст більше не потрібен
  if ((await db.inboxCount(env.DB, row.user_id)) < LIMITS.INBOX) await db.inboxAdd(env.DB, row.user_id, sealed);
  return empty(200);
}

/** Запасний шлях до Монобанку. Токен проходить через Worker лише в пам'яті, ніде не зберігається і не логується. */
async function monoProxy(request, env, ctx) {
  if (!ctx.cfg.monoProxy) throw new HttpError(404, 'proxy disabled');
  await authenticate(request, ctx);
  const data = await readJson(request, 4096);
  const { method, path, token, body } = data;
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) throw new HttpError(400, 'bad token');
  if (!MONO_ALLOWED.some(([m, rx]) => method === m && typeof path === 'string' && rx.test(path))) {
    throw new HttpError(400, 'path not allowed');
  }
  let res;
  try {
    res = await fetch(ctx.cfg.monoApi + path, {
      method,
      headers: { 'X-Token': token, 'Content-Type': 'application/json', 'User-Agent': 'FinVault/4' },
      body: body === undefined || body === null ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    return json({ status: 502, data: { errorDescription: `monobank unreachable: ${e.name}` } });
  }
  const raw = await res.text();
  let parsed = null;
  try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = { raw: raw.slice(0, 500) }; }
  return json({ status: res.status, data: parsed });
}

// ---------- Зашифрована копія з телефона ----------
// Telegram на телефоні вміє зберегти файл лише за https-посиланням (WebApp.downloadFile),
// тому телефон кладе вже зашифровану копію сюди на 10 хвилин і отримує одноразову адресу.

const EXPORT_ID_RE = /^[A-Za-z0-9_-]{43}$/;

async function exportCreate(request, env, ctx) {
  const uid = await authenticate(request, ctx);
  const body = dec.decode(await readBody(request, LIMITS.EXPORT));
  if (!body.startsWith('{"format":"finvault-backup"')) throw new HttpError(400, 'bad export');
  const id = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const expires = await db.exportPut(env.DB, id, uid, body);
  return json({ url: `${ctx.url.origin}/api/export/${id}`, expires_at: expires });
}

async function exportGet(request, env, ctx, [id]) {
  if (!EXPORT_ID_RE.test(id)) return empty(404);
  const parts = await db.exportParts(env.DB, id);
  if (!parts.length) return empty(404);
  const stream = new ReadableStream({
    async pull(controller) {
      const part = parts.shift();
      if (part === undefined) { controller.close(); return; }
      controller.enqueue(enc.encode(await db.exportPart(env.DB, id, part)));
    },
  });
  const day = new Date().toISOString().slice(0, 10);
  return new Response(stream, {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="finvault-${day}.fvbackup.json"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

// ---------- Бекап (його забирає GitHub Actions за BACKUP_TOKEN) ----------
// Усе, що віддається, і так зашифроване на телефоні: токен дає лише шифротекст.

const TABLES = {
  vaults: { cols: ['user_id', 'meta', 'settings', 'created_at', 'updated_at'], key: ['user_id'] },
  records: { cols: ['user_id', 'id', 'ct', 'updated_at'], key: ['user_id', 'id'] },
  pins: { cols: ['user_id', 'device_id', 'proof_hash', 'wrapped', 'failures', 'created_at', 'used_at'], key: ['user_id', 'device_id'] },
  mono: { cols: ['user_id', 'hook_hash', 'pubkey', 'created_at'], key: ['user_id'] },
  inbox: { cols: ['id', 'user_id', 'blob', 'created_at'], key: ['id'] },
};

function pageLimit(url, max = LIMITS.PAGE) {
  return Math.min(max, Math.max(1, Number(url.searchParams.get('limit')) || max));
}

async function backupInfo(request, env, ctx) {
  await bearer(request, ctx.cfg.backupToken);
  const ph = db.photosDb(env);
  const [users, photos, state] = await Promise.all([
    env.DB.prepare('SELECT user_id, rec_count FROM vaults ORDER BY user_id').all(),
    ph.prepare('SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS bytes FROM photos').first(),
    db.backupState(env.DB),
  ]);
  return json({ version: 1, users: users.results, photos, last: state });
}

async function backupRows(request, env, ctx, [table]) {
  await bearer(request, ctx.cfg.backupToken);
  const t = TABLES[table];
  if (!t) throw new HttpError(404, 'no table');
  const limit = pageLimit(ctx.url, 500);
  let after = null;
  if (ctx.url.searchParams.has('after')) {
    try { after = JSON.parse(ctx.url.searchParams.get('after')); } catch { throw new HttpError(400, 'bad cursor'); }
    if (!Array.isArray(after) || after.length !== t.key.length) throw new HttpError(400, 'bad cursor');
  }
  const keyExpr = t.key.length === 1 ? t.key[0] : `(${t.key.join(', ')})`;
  const where = after ? `WHERE ${keyExpr} > ${t.key.length === 1 ? '?' : `(${t.key.map(() => '?').join(', ')})`}` : '';
  const sql = `SELECT ${t.cols.join(', ')} FROM ${table} ${where} ORDER BY ${t.key.join(', ')} LIMIT ?`;
  const { results } = await env.DB.prepare(sql).bind(...(after || []), limit).all();
  const last = results[results.length - 1];
  return json({ rows: results, next: results.length === limit ? t.key.map((k) => last[k]) : null });
}

async function backupPhotos(request, env, ctx) {
  await bearer(request, ctx.cfg.backupToken);
  const after = Number(ctx.url.searchParams.get('after') || 0);
  const limit = pageLimit(ctx.url, 1000);
  const { results } = await db.photosDb(env)
    .prepare('SELECT rowid AS rid, user_id, id, size, created_at FROM photos WHERE rowid > ? ORDER BY rowid LIMIT ?')
    .bind(Number.isSafeInteger(after) ? after : 0, limit).all();
  return json({ photos: results, next: results.length === limit ? results[results.length - 1].rid : null });
}

async function backupPhoto(request, env, ctx, [uid, id]) {
  await bearer(request, ctx.cfg.backupToken);
  checkId(id);
  const data = await db.photoGet(db.photosDb(env), Number(uid), id);
  if (data == null) throw new HttpError(404, 'not found');
  return text(data);
}

async function backupDone(request, env, ctx) {
  await bearer(request, ctx.cfg.backupToken);
  const data = await readJson(request, 1024);
  await db.backupDone(env.DB, Number(data.records) || 0, Number(data.photos) || 0);
  return json({ ok: true });
}

// ---------- Відновлення з бекапу (вмикається лише тимчасовим RESTORE_TOKEN) ----------

async function restoreRows(request, env, ctx, [table]) {
  await bearer(request, ctx.cfg.restoreToken);
  const t = TABLES[table];
  if (!t) throw new HttpError(404, 'no table');
  const { rows } = await readJson(request, 8 * 1024 * 1024);
  if (!Array.isArray(rows) || rows.length > 500) throw new HttpError(400, 'bad rows');
  const sql = `INSERT OR REPLACE INTO ${table} (${t.cols.join(', ')}) VALUES (${t.cols.map(() => '?').join(', ')})`;
  if (rows.length) {
    await env.DB.batch(rows.map((r) => env.DB.prepare(sql).bind(...t.cols.map((c) => (r[c] === undefined ? null : r[c])))));
  }
  return json({ ok: true, restored: rows.length });
}

async function restorePhoto(request, env, ctx, [uid, id]) {
  await bearer(request, ctx.cfg.restoreToken);
  checkId(id);
  const body = checkPhoto(dec.decode(await readBody(request, LIMITS.PHOTO_B64)));
  const createdAt = Number(ctx.url.searchParams.get('created_at')) || undefined;
  await db.photoPut(db.photosDb(env), Number(uid), id, body, createdAt);
  return json({ ok: true });
}

async function restoreFinish(request, env, ctx) {
  await bearer(request, ctx.cfg.restoreToken);
  await env.DB.prepare('UPDATE vaults SET rec_count = (SELECT COUNT(*) FROM records r WHERE r.user_id = vaults.user_id)').run();
  return json({ ok: true });
}

// ---------- Маршрути ----------

const ROUTES = [
  ['GET', /^\/api\/health$/, async (req, env, ctx) => json({ ok: true, version: 4, release: VERSION, configured: configured(ctx.cfg) })],
  ['GET', /^\/api\/vault$/, getVault],
  ['POST', /^\/api\/vault$/, createVault],
  ['PUT', /^\/api\/vault$/, updateVault],
  ['GET', /^\/api\/records$/, listRecords],
  ['PUT', /^\/api\/records\/([^/]+)$/, putRecord],
  ['DELETE', /^\/api\/records\/([^/]+)$/, deleteRecord],
  ['DELETE', /^\/api\/pin$/, pinDeleteAll],
  ['PUT', /^\/api\/pin\/([^/]+)$/, pinPut],
  ['DELETE', /^\/api\/pin\/([^/]+)$/, pinDelete],
  ['POST', /^\/api\/pin\/([^/]+)\/unlock$/, pinUnlock],
  ['PUT', /^\/api\/blobs\/([^/]+)$/, blobPut],
  ['GET', /^\/api\/blobs\/([^/]+)$/, blobGet],
  ['DELETE', /^\/api\/blobs\/([^/]+)$/, blobDelete],
  ['PUT', /^\/api\/mono$/, monoSetup],
  ['DELETE', /^\/api\/mono$/, monoDelete],
  ['GET', /^\/api\/mono\/inbox$/, monoInbox],
  ['POST', /^\/api\/mono\/inbox\/ack$/, monoAck],
  ['POST', /^\/api\/mono\/proxy$/, monoProxy],
  ['GET', /^\/api\/mono\/hook\/([^/]+)$/, monoHook],
  ['POST', /^\/api\/mono\/hook\/([^/]+)$/, monoHook],
  ['POST', /^\/api\/export$/, exportCreate],
  ['GET', /^\/api\/export\/([^/]+)$/, exportGet],
  ['GET', /^\/api\/backup\/info$/, backupInfo],
  ['GET', /^\/api\/backup\/rows\/([a-z]+)$/, backupRows],
  ['GET', /^\/api\/backup\/photos$/, backupPhotos],
  ['GET', /^\/api\/backup\/photo\/(\d{1,15})\/([^/]+)$/, backupPhoto],
  ['POST', /^\/api\/backup\/done$/, backupDone],
  ['POST', /^\/api\/restore\/rows\/([a-z]+)$/, restoreRows],
  ['PUT', /^\/api\/restore\/photo\/(\d{1,15})\/([^/]+)$/, restorePhoto],
  ['POST', /^\/api\/restore\/finish$/, restoreFinish],
];

function corsHeaders(request, cfg, url) {
  const origin = request.headers.get('origin');
  if (!origin) return null;
  const devLocal = cfg.dev && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
  if (!devLocal && !cfg.origins.includes(origin)) return null;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE',
    'Access-Control-Allow-Headers': 'content-type, x-init-data',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

function withHeaders(response, extra) {
  if (!extra) return response;
  const res = new Response(response.body, response);
  for (const [k, v] of Object.entries(extra)) res.headers.set(k, v);
  return res;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cfg = config(env);
    const cors = corsHeaders(request, cfg, url);
    if (request.method === 'OPTIONS') return withHeaders(empty(cors ? 204 : 403), cors);

    let response;
    try {
      const route = ROUTES.find(([m, rx]) => m === request.method && rx.test(url.pathname));
      if (!route) {
        response = json({ error: 'not found' }, 404);
      } else {
        await db.ensureSchema(env);
        let params;
        try { params = url.pathname.match(route[1]).slice(1).map(decodeURIComponent); } catch { throw new HttpError(400, 'bad path'); }
        response = await route[2](request, env, { cfg, url }, params);
      }
    } catch (e) {
      if (e instanceof HttpError) {
        response = json({ error: e.error, ...e.extra }, e.status);
      } else {
        console.error('internal error:', e?.message); // без даних запиту
        response = json({ error: 'internal' }, 500);
      }
    }
    return withHeaders(response, cors);
  },
};
