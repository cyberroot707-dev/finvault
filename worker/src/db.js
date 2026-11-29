// Cloudflare D1 (SQLite). Зберігається тільки шифротекст: сервер не знає ні сум, ні категорій, ні дат.
// Дві бази: DB (сейф, записи, PIN, Моно) і PHOTOS (зашифровані фото чеків, base64).
import { now } from './util.js';

export const SCHEMA_MAIN = [
  `CREATE TABLE IF NOT EXISTS vaults (
    user_id    INTEGER PRIMARY KEY,
    meta       TEXT    NOT NULL,
    settings   TEXT,
    rec_count  INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS records (
    user_id    INTEGER NOT NULL,
    id         TEXT    NOT NULL,
    ct         TEXT    NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS pins (
    user_id    INTEGER NOT NULL,
    device_id  TEXT    NOT NULL,
    proof_hash TEXT    NOT NULL,
    wrapped    TEXT    NOT NULL,
    failures   INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    used_at    INTEGER,
    PRIMARY KEY (user_id, device_id)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS mono (
    user_id    INTEGER PRIMARY KEY,
    hook_hash  TEXT    NOT NULL UNIQUE,
    pubkey     TEXT    NOT NULL,
    created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS inbox (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    blob       TEXT    NOT NULL,
    created_at INTEGER NOT NULL)`,
  'CREATE INDEX IF NOT EXISTS inbox_user ON inbox(user_id)',
  `CREATE TABLE IF NOT EXISTS exports (
    id         TEXT    NOT NULL,
    part       INTEGER NOT NULL,
    user_id    INTEGER NOT NULL,
    data       TEXT    NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (id, part))`,
  `CREATE TABLE IF NOT EXISTS backup_state (
    id        INTEGER PRIMARY KEY CHECK (id = 1),
    last_at   INTEGER,
    records   INTEGER,
    photos    INTEGER)`,
];

export const SCHEMA_PHOTOS = [
  `CREATE TABLE IF NOT EXISTS photos (
    user_id    INTEGER NOT NULL,
    id         TEXT    NOT NULL,
    data       TEXT    NOT NULL,
    size       INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (user_id, id))`,
];

// Таблиці створюються самі при першому запиті (один раз на запуск ізолята)
let ready = null;
export function ensureSchema(env) {
  if (!ready) {
    const ph = photosDb(env);
    ready = Promise.all([
      env.DB.batch(SCHEMA_MAIN.map((s) => env.DB.prepare(s))),
      ph.batch(SCHEMA_PHOTOS.map((s) => ph.prepare(s))),
    ]).catch((e) => { ready = null; throw e; });
  }
  return ready;
}

export function resetSchemaFlag() { ready = null; }

/** Якщо окрему базу для фото не підключили — фото лежать в основній. */
export const photosDb = (env) => env.PHOTOS || env.DB;

const changes = (res) => res?.meta?.changes ?? 0;

// ---------- Сейф ----------

export const getVault = (db, uid) =>
  db.prepare('SELECT meta, settings, rec_count, updated_at FROM vaults WHERE user_id=?').bind(uid).first();

export async function createVault(db, uid, meta, settings) {
  const t = now();
  const res = await db.prepare('INSERT OR IGNORE INTO vaults(user_id, meta, settings, rec_count, created_at, updated_at) VALUES (?,?,?,0,?,?)')
    .bind(uid, meta, settings, t, t).run();
  return changes(res) === 1;
}

export async function updateVault(db, uid, meta, settings, setSettings) {
  const sets = [];
  const args = [];
  if (meta !== null) { sets.push('meta=?'); args.push(meta); }
  if (setSettings) { sets.push('settings=?'); args.push(settings); }
  sets.push('updated_at=?');
  args.push(now(), uid);
  const res = await db.prepare(`UPDATE vaults SET ${sets.join(', ')} WHERE user_id=?`).bind(...args).run();
  return changes(res) === 1;
}

// ---------- Записи ----------

export async function listRecords(db, uid, after, limit) {
  const { results } = await db.prepare('SELECT id, ct, updated_at FROM records WHERE user_id=? AND id>? ORDER BY id LIMIT ?')
    .bind(uid, after, limit).all();
  return results;
}

export const recordExists = async (db, uid, id) =>
  (await db.prepare('SELECT 1 AS x FROM records WHERE user_id=? AND id=?').bind(uid, id).first()) !== null;

/** Вставка або заміна + лічильник записів, атомарно (batch = одна транзакція). */
export async function putRecord(db, uid, id, ct) {
  await db.batch([
    db.prepare('UPDATE vaults SET rec_count = rec_count + 1 WHERE user_id=?1 AND NOT EXISTS (SELECT 1 FROM records WHERE user_id=?1 AND id=?2)')
      .bind(uid, id),
    db.prepare('INSERT INTO records(user_id, id, ct, updated_at) VALUES (?1,?2,?3,?4) '
      + 'ON CONFLICT(user_id, id) DO UPDATE SET ct=excluded.ct, updated_at=excluded.updated_at')
      .bind(uid, id, ct, now()),
  ]);
}

export async function deleteRecord(db, uid, id) {
  const [, del] = await db.batch([
    db.prepare('UPDATE vaults SET rec_count = rec_count - 1 WHERE user_id=?1 AND EXISTS (SELECT 1 FROM records WHERE user_id=?1 AND id=?2)')
      .bind(uid, id),
    db.prepare('DELETE FROM records WHERE user_id=? AND id=?').bind(uid, id),
  ]);
  return changes(del) === 1;
}

// ---------- PIN ----------

export const pinGet = (db, uid, dev) =>
  db.prepare('SELECT proof_hash, wrapped, failures FROM pins WHERE user_id=? AND device_id=?').bind(uid, dev).first();

export const pinCount = async (db, uid) =>
  (await db.prepare('SELECT COUNT(*) AS n FROM pins WHERE user_id=?').bind(uid).first('n')) || 0;

export const pinPut = (db, uid, dev, proofHash, wrapped) =>
  db.prepare('INSERT INTO pins(user_id, device_id, proof_hash, wrapped, failures, created_at) VALUES (?,?,?,?,0,?) '
    + 'ON CONFLICT(user_id, device_id) DO UPDATE SET proof_hash=excluded.proof_hash, wrapped=excluded.wrapped, '
    + 'failures=0, created_at=excluded.created_at')
    .bind(uid, dev, proofHash, wrapped, now()).run();

export const pinSetFailures = (db, uid, dev, failures) =>
  db.prepare('UPDATE pins SET failures=?, used_at=? WHERE user_id=? AND device_id=?').bind(failures, now(), uid, dev).run();

export async function pinDelete(db, uid, dev = null) {
  const res = dev === null
    ? await db.prepare('DELETE FROM pins WHERE user_id=?').bind(uid).run()
    : await db.prepare('DELETE FROM pins WHERE user_id=? AND device_id=?').bind(uid, dev).run();
  return changes(res);
}

// ---------- Фото чеків ----------

export const photoUsage = async (ph, uid) =>
  (await ph.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM photos WHERE user_id=?').bind(uid).first('n')) || 0;

// одним запитом: усього в базі, у цього користувача, і розмір фото з цим id (якщо його замінюють)
export const photoStats = async (ph, uid, id) => {
  const r = await ph.prepare('SELECT COALESCE(SUM(size), 0) AS total, '
    + 'COALESCE(SUM(CASE WHEN user_id=?1 THEN size END), 0) AS mine, '
    + 'COALESCE(SUM(CASE WHEN user_id=?1 AND id=?2 THEN size END), 0) AS old FROM photos').bind(uid, id).first();
  return { total: r?.total || 0, mine: r?.mine || 0, old: r?.old || 0 };
};

export const photoSize = async (ph, uid, id) =>
  (await ph.prepare('SELECT size FROM photos WHERE user_id=? AND id=?').bind(uid, id).first('size')) || 0;

export const photoPut = (ph, uid, id, data, createdAt = now()) =>
  ph.prepare('INSERT INTO photos(user_id, id, data, size, created_at) VALUES (?,?,?,?,?) '
    + 'ON CONFLICT(user_id, id) DO UPDATE SET data=excluded.data, size=excluded.size')
    .bind(uid, id, data, data.length, createdAt).run();

export const photoGet = (ph, uid, id) =>
  ph.prepare('SELECT data FROM photos WHERE user_id=? AND id=?').bind(uid, id).first('data');

export const photoDelete = async (ph, uid, id) =>
  changes(await ph.prepare('DELETE FROM photos WHERE user_id=? AND id=?').bind(uid, id).run()) === 1;

// ---------- Монобанк ----------

export const monoPut = (db, uid, hookHash, pubkey) =>
  db.prepare('INSERT INTO mono(user_id, hook_hash, pubkey, created_at) VALUES (?,?,?,?) '
    + 'ON CONFLICT(user_id) DO UPDATE SET hook_hash=excluded.hook_hash, pubkey=excluded.pubkey, created_at=excluded.created_at')
    .bind(uid, hookHash, pubkey, now()).run();

export const monoByHook = (db, hookHash) =>
  db.prepare('SELECT user_id, pubkey FROM mono WHERE hook_hash=?').bind(hookHash).first();

export const monoGet = (db, uid) => db.prepare('SELECT created_at FROM mono WHERE user_id=?').bind(uid).first();

export const monoDelete = (db, uid) => db.batch([
  db.prepare('DELETE FROM mono WHERE user_id=?').bind(uid),
  db.prepare('DELETE FROM inbox WHERE user_id=?').bind(uid),
]);

export const inboxCount = async (db, uid) =>
  (await db.prepare('SELECT COUNT(*) AS n FROM inbox WHERE user_id=?').bind(uid).first('n')) || 0;

export const inboxAdd = (db, uid, blob) =>
  db.prepare('INSERT INTO inbox(user_id, blob, created_at) VALUES (?,?,?)').bind(uid, blob, now()).run();

export async function inboxList(db, uid, limit = 500) {
  const { results } = await db.prepare('SELECT id, blob FROM inbox WHERE user_id=? ORDER BY id LIMIT ?').bind(uid, limit).all();
  return results;
}

export async function inboxDelete(db, uid, ids) {
  if (!ids.length) return 0;
  const res = await db.batch(ids.map((i) => db.prepare('DELETE FROM inbox WHERE user_id=? AND id=?').bind(uid, i)));
  return res.reduce((n, r) => n + changes(r), 0);
}

// ---------- Стан бекапу ----------

export const backupState = (db) => db.prepare('SELECT last_at, records, photos FROM backup_state WHERE id=1').first();

export const backupDone = (db, records, photos) =>
  db.prepare('INSERT INTO backup_state(id, last_at, records, photos) VALUES (1,?,?,?) '
    + 'ON CONFLICT(id) DO UPDATE SET last_at=excluded.last_at, records=excluded.records, photos=excluded.photos')
    .bind(now(), records, photos).run();

// ---------- Тимчасові файли для «Зберегти зашифровану копію» (живуть 10 хвилин) ----------

export const EXPORT_PART = 1_500_000;

export async function exportPut(db, id, uid, data, ttl = 600) {
  const exp = now() + ttl;
  const parts = [];
  for (let i = 0; i * EXPORT_PART < data.length; i++) parts.push(data.slice(i * EXPORT_PART, (i + 1) * EXPORT_PART));
  await db.prepare('DELETE FROM exports WHERE expires_at < ?').bind(now()).run();
  // по одному запиту на частину: великі пакети D1 не любить
  for (let i = 0; i < parts.length; i++) {
    await db.prepare('INSERT INTO exports(id, part, user_id, data, expires_at) VALUES (?,?,?,?,?)').bind(id, i, uid, parts[i], exp).run();
  }
  return exp;
}

export async function exportParts(db, id) {
  const { results } = await db.prepare('SELECT part FROM exports WHERE id=? AND expires_at >= ? ORDER BY part').bind(id, now()).all();
  return results.map((r) => r.part);
}

export const exportPart = (db, id, part) =>
  db.prepare('SELECT data FROM exports WHERE id=? AND part=?').bind(id, part).first('data');
