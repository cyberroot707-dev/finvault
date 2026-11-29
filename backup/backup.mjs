// Щоденний бекап FinVault. Запускає GitHub Actions (див. .github/workflows/backup.yml), без залежностей, Node 22+.
//
// 1. Забирає з Worker усі таблиці сторінками (усе вже зашифроване на телефоні).
// 2. Перевіряє: файл цілий, записів раптом не стало набагато менше.
// 3. Надсилає основний файл у Telegram (окремий бот бекапів), нові фото — пачками до 45 МБ.
// 4. Кладе ті самі файли в ./out для копіювання на Google Drive (rclone copy, нічого не видаляє).
// 5. Запам'ятовує стан у state.json (його комітить workflow).
//
// Змінні середовища (секрети репозиторію):
//   WORKER_URL    https://finvault.<ім'я>.workers.dev
//   BACKUP_TOKEN  той самий, що в `wrangler secret put BACKUP_TOKEN`
//   TG_BOT_TOKEN  токен ОКРЕМОГО бота для бекапів (не основного!)
//   TG_CHAT_ID    твій Telegram ID (спершу натисни /start у цьому боті)
//   DROP_ALERT_PCT  (необов'язково) поріг тривоги, % зменшення записів, за замовчуванням 10
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const TABLES = ['vaults', 'records', 'pins', 'mono', 'inbox'];
const TG_LIMIT = 45 * 1024 * 1024; // бот може надіслати до 50 МБ — лишаємо запас
const STATE_FILE = process.env.STATE_FILE || 'state.json';
const OUT_DIR = process.env.OUT_DIR || 'out';

const cfg = {
  worker: (process.env.WORKER_URL || '').replace(/\/+$/, ''),
  token: process.env.BACKUP_TOKEN || '',
  tgToken: process.env.TG_BOT_TOKEN || '',
  chat: process.env.TG_CHAT_ID || '',
  dropPct: Number(process.env.DROP_ALERT_PCT || 10),
  telegramApi: (process.env.TELEGRAM_API || 'https://api.telegram.org').replace(/\/+$/, ''),
};

const human = new Date().toLocaleDateString('uk-UA', { timeZone: 'Europe/Kyiv' });

// ---------- Worker ----------

async function worker(pathname, { method = 'GET', body } = {}) {
  const res = await fetch(cfg.worker + pathname, {
    method,
    headers: { authorization: `Bearer ${cfg.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const hint = { 401: ' (BACKUP_TOKEN не збігається з тим, що в Cloudflare)', 404: ' (бекап вимкнено: не задано BACKUP_TOKEN у Cloudflare, або хибний WORKER_URL)' }[res.status] || '';
    throw new Error(`Worker ${pathname.split('?')[0]} → ${res.status}${hint}`);
  }
  return res;
}

async function dumpTable(table) {
  const rows = [];
  let after = null;
  for (let page = 0; page < 100_000; page++) {
    const q = after ? `?after=${encodeURIComponent(JSON.stringify(after))}` : '';
    const data = await (await worker(`/api/backup/rows/${table}${q}`)).json();
    rows.push(...data.rows);
    if (!data.next) break;
    after = data.next;
  }
  return rows;
}

async function photoIndex() {
  const photos = [];
  let after = 0;
  for (let page = 0; page < 100_000; page++) {
    const data = await (await worker(`/api/backup/photos?after=${after}`)).json();
    photos.push(...data.photos);
    if (!data.next) break;
    after = data.next;
  }
  return photos;
}

// ---------- Telegram ----------

async function tg(method, form) {
  const res = await fetch(`${cfg.telegramApi}/bot${cfg.tgToken}/${method}`, { method: 'POST', body: form, signal: AbortSignal.timeout(120_000) });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error(`Telegram ${method}: ${data.description || res.status}`); // без токена в тексті
  return data.result;
}

function sendText(text) {
  const form = new FormData();
  form.set('chat_id', cfg.chat);
  form.set('text', text);
  return tg('sendMessage', form);
}

function sendFile(name, bytes, caption) {
  const form = new FormData();
  form.set('chat_id', cfg.chat);
  form.set('document', new Blob([bytes]), name);
  if (caption) form.set('caption', caption.slice(0, 1024));
  form.set('disable_notification', 'true');
  return tg('sendDocument', form);
}

// ---------- Стан ----------

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return { last: null, sent_photos: [] }; }
}

function saveState(last, sent) {
  fs.writeFileSync(STATE_FILE, JSON.stringify({ last, sent_photos: [...sent].sort() }, null, 1) + '\n');
}

const sign = (n) => (n > 0 ? `+${n}` : String(n));

// ---------- Основне ----------

export async function runBackup() {
  // мітка часу в назвах файлів: два запуски за день не перезапишуть один одного
  const stamp = new Date().toISOString().slice(0, 19).replace('T', '-').replace(/:/g, '');
  for (const [k, v] of Object.entries({ WORKER_URL: cfg.worker, BACKUP_TOKEN: cfg.token, TG_BOT_TOKEN: cfg.tgToken, TG_CHAT_ID: cfg.chat })) {
    if (!v) throw new Error(`Не задано секрет ${k}`);
  }
  const state = loadState();
  const sent = new Set(state.sent_photos || []);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const info = await (await worker('/api/backup/info')).json();
  const tables = {};
  for (const t of TABLES) tables[t] = await dumpTable(t);
  const photos = await photoIndex();

  // перевірка цілісності: те, що віддав лічильник, має збігатися з тим, що ми забрали
  const perUser = {};
  for (const r of tables.records) perUser[r.user_id] = (perUser[r.user_id] || 0) + 1;
  for (const u of info.users) {
    if ((perUser[u.user_id] || 0) !== u.rec_count) {
      throw new Error(`Розбіжність: у користувача ${u.user_id} лічильник ${u.rec_count}, а забрано ${perUser[u.user_id] || 0} записів`);
    }
  }
  if (tables.records.some((r) => !/^v1\.[A-Za-z0-9+/]+={0,2}$/.test(r.ct))) throw new Error('Пошкоджений запис у відповіді сервера');

  const core = {
    format: 'finvault-backup',
    version: 1,
    source: 'github',
    created_at: Math.floor(Date.now() / 1000),
    tables,
    photos_index: photos.map(({ user_id, id, size, created_at }) => ({ user_id, id, size, created_at })),
  };
  const coreName = `finvault-${stamp}.fvbackup.json.gz`;
  const coreGz = zlib.gzipSync(Buffer.from(JSON.stringify(core)), { level: 9 });
  if (coreGz.length > TG_LIMIT) throw new Error(`Основний файл завеликий для Telegram: ${(coreGz.length / 1048576).toFixed(1)} МБ`);
  fs.writeFileSync(path.join(OUT_DIR, coreName), coreGz);

  // тривога: записів стало помітно менше, ніж минулого разу
  const alerts = [];
  const prev = state.last?.users || {};
  for (const [uid, before] of Object.entries(prev)) {
    const nowN = perUser[uid] || 0;
    const drop = before - nowN;
    if (drop >= 5 && (drop >= 50 || (drop / before) * 100 >= cfg.dropPct)) {
      alerts.push(`⚠️ Користувач ${uid}: записів стало ${nowN} замість ${before} (−${drop}). Якщо ти їх не видаляв — НЕ видаляй старі бекапи і відновись (README → «Відновлення»).`);
    }
  }
  if ((state.last?.photos || 0) - photos.length >= 10) {
    alerts.push(`⚠️ Фото стало ${photos.length} замість ${state.last.photos}.`);
  }
  for (const a of alerts) await sendText(a);

  const totalRec = tables.records.length;
  const prevRec = Object.values(prev).reduce((s, n) => s + n, 0);
  const newPhotos = photos.filter((p) => !sent.has(`${p.user_id}/${p.id}`));
  const caption = [
    `💾 FinVault — ${human}`,
    `Записів: ${totalRec}${state.last ? ` (${sign(totalRec - prevRec)})` : ''}`,
    `Фото: ${photos.length}${newPhotos.length ? `, нових у цьому бекапі: ${newPhotos.length}` : ''}`,
    'Файл зашифрований: відкривається лише паролем сейфу (чинним на цю дату).',
  ].join('\n');
  await sendFile(coreName, coreGz, caption);

  // нові фото — пачками; кожне вже зашифроване на телефоні
  let bundle = [];
  let bundleSize = 0;
  let part = 0;
  const flush = async () => {
    if (!bundle.length) return;
    part++;
    const name = `finvault-photos-${stamp}-${part}.jsonl.gz`;
    const gz = zlib.gzipSync(Buffer.from(bundle.map((b) => JSON.stringify(b)).join('\n') + '\n'));
    fs.writeFileSync(path.join(OUT_DIR, name), gz);
    await sendFile(name, gz, `🖼 Фото чеків, частина ${part} (${bundle.length} шт.)`);
    for (const b of bundle) sent.add(`${b.user_id}/${b.id}`);
    saveState(state.last, sent); // якщо далі щось впаде — ці фото вдруге не надсилатимуться
    bundle = [];
    bundleSize = 0;
  };
  for (const p of newPhotos) {
    const data = await (await worker(`/api/backup/photo/${p.user_id}/${encodeURIComponent(p.id)}`)).text();
    if (bundleSize + data.length > TG_LIMIT) await flush();
    bundle.push({ user_id: p.user_id, id: p.id, created_at: p.created_at, data });
    bundleSize += data.length;
  }
  await flush();

  await worker('/api/backup/done', { method: 'POST', body: { records: totalRec, photos: photos.length } });
  saveState({ at: core.created_at, users: perUser, photos: photos.length }, sent);
  return { records: totalRec, photos: photos.length, newPhotos: newPhotos.length, alerts, files: fs.readdirSync(OUT_DIR) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const r = await runBackup();
    console.log(`OK: записів ${r.records}, фото ${r.photos} (нових ${r.newPhotos}), тривог ${r.alerts.length}`);
  } catch (e) {
    console.error('Бекап не вдався:', e.message);
    if (cfg.tgToken && cfg.chat) await sendText(`❌ Бекап FinVault не вдався: ${e.message}`).catch(() => {});
    process.exit(1);
  }
}
