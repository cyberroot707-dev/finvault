// Відновлення FinVault з бекапу у Worker (той самий або новий акаунт Cloudflare). Node 22+, без залежностей.
//
//   1) npx wrangler secret put RESTORE_TOKEN        (будь-який довгий випадковий рядок, ≥32 символи)
//   2) node restore.mjs --worker https://finvault.<ім'я>.workers.dev --token <RESTORE_TOKEN> --dir <папка з файлами>
//   3) npx wrangler secret delete RESTORE_TOKEN     (обов'язково: після цього відновлення знову вимкнене)
//
// Папка: файли з чату бота бекапів (finvault-YYYY-MM-DD.fvbackup.json.gz і finvault-photos-*.jsonl.gz)
// або копія із застосунку (finvault-*.fvbackup.json). Береться найновіший основний файл (або --file),
// фото — з усіх пачок. Для копії із застосунку, зробленої поза Telegram, додай --user <твій Telegram ID>.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') || argv[i + 1] === undefined ? true : argv[++i];
  }
  return out;
}

const read = (file) => {
  const buf = fs.readFileSync(file);
  return (file.endsWith('.gz') ? zlib.gunzipSync(buf) : buf).toString('utf8');
};

function listFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p)); else out.push(p);
  }
  return out;
}

export async function runRestore({ worker, token, dir, file, user, log = console.log }) {
  if (!worker || !token || (!dir && !file)) throw new Error('Потрібно: --worker, --token і --dir (або --file)');
  const base = worker.replace(/\/+$/, '');
  const call = async (pathname, { method = 'POST', json, text } = {}) => {
    const res = await fetch(base + pathname, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': json ? 'application/json' : 'text/plain' },
      body: json ? JSON.stringify(json) : text,
    });
    if (!res.ok) {
      const hint = res.status === 404 ? ' (не задано RESTORE_TOKEN у Cloudflare?)' : res.status === 401 ? ' (токен не збігається)' : '';
      throw new Error(`${pathname} → ${res.status}${hint}: ${(await res.text()).slice(0, 200)}`);
    }
    return res.json();
  };

  const files = file ? [file] : listFiles(dir);
  const cores = files.filter((f) => /\.fvbackup\.json(\.gz)?$/.test(f))
    .map((f) => ({ f, data: JSON.parse(read(f)) }))
    .filter((c) => c.data.format === 'finvault-backup')
    .sort((a, b) => b.data.created_at - a.data.created_at);
  if (!cores.length) throw new Error('Не знайдено основного файлу бекапу (*.fvbackup.json[.gz])');
  const { f: coreFile, data: core } = cores[0];
  log(`Основний файл: ${path.basename(coreFile)} від ${new Date(core.created_at * 1000).toLocaleString('uk-UA')}`);

  const fixUser = (row) => {
    if (row.user_id == null) {
      if (!user) throw new Error('У копії немає Telegram ID — додай --user <твій ID>');
      return { ...row, user_id: Number(user) };
    }
    return row;
  };

  let total = 0;
  for (const [table, rows] of Object.entries(core.tables || {})) {
    for (let i = 0; i < rows.length; i += 200) {
      await call(`/api/restore/rows/${table}`, { json: { rows: rows.slice(i, i + 200).map(fixUser) } });
    }
    if (rows.length) log(`  ${table}: ${rows.length}`);
    total += rows.length;
  }

  let photos = 0;
  const seen = new Set();
  for (const pf of files.filter((f) => /finvault-photos-.*\.jsonl(\.gz)?$/.test(f)).sort()) {
    for (const line of read(pf).split('\n')) {
      if (!line.trim()) continue;
      const p = fixUser(JSON.parse(line));
      const key = `${p.user_id}/${p.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      await call(`/api/restore/photo/${p.user_id}/${encodeURIComponent(p.id)}?created_at=${p.created_at || ''}`, { method: 'PUT', text: p.data });
      photos++;
    }
  }
  await call('/api/restore/finish');
  const expected = core.photos_index?.length;
  log(`Готово: ${total} рядків, ${photos} фото${expected !== undefined && expected !== photos ? ` (у бекапі згадано ${expected} — частину пачок не знайдено?)` : ''}.`);
  log('Тепер ОБОВʼЯЗКОВО: npx wrangler secret delete RESTORE_TOKEN');
  return { rows: total, photos };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await runRestore(args(process.argv.slice(2)));
  } catch (e) {
    console.error('Відновлення не вдалося:', e.message);
    process.exit(1);
  }
}
