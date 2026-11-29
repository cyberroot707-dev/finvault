// Перевірка після деплою: чи правильно налаштовано Worker, базу, CORS, бекап і застосунок.
//   node worker/smoke.mjs <адреса Worker> <адреса застосунку на GitHub Pages> [BACKUP_TOKEN]
//   node worker/smoke.mjs https://finvault.username.workers.dev https://username.github.io/finvault/
// Нічого не змінює і не бачить твоїх даних.
const [workerArg, appArg, backupToken] = process.argv.slice(2);
if (!workerArg || !appArg) {
  console.log('Використання: node worker/smoke.mjs <адреса Worker> <адреса застосунку> [BACKUP_TOKEN]');
  process.exit(2);
}
const worker = workerArg.replace(/\/+$/, '');
const app = appArg.endsWith('/') ? appArg : appArg + '/';
const origin = new URL(app).origin;
let failed = 0;
const ok = (m) => console.log(`✅ ${m}`);
const bad = (m, fix) => { failed++; console.log(`❌ ${m}\n   → ${fix}`); };
const warn = (m) => console.log(`⚠️  ${m}`);

async function req(path, init = {}) {
  try {
    return await fetch(worker + path, { ...init, signal: AbortSignal.timeout(15000) });
  } catch (e) {
    return { status: 0, error: e.message, json: async () => ({}), text: async () => '' };
  }
}

// 1. Worker живий і налаштований
const health = await req('/api/health');
const h = health.status === 200 ? await health.json() : null;
if (!h) bad(`Worker не відповідає (${health.status || health.error})`, 'перевір адресу і чи виконано `npx wrangler deploy`');
else if (!h.configured) bad('Worker працює, але не налаштований', 'заповни BOT_ID і ALLOWED_USER_IDS у wrangler.toml (або секретами) і задеплой ще раз');
else ok(`Worker працює (v${h.release || '?'}, API ${h.version}), BOT_ID і ALLOWED_USER_IDS задані`);

// 2. База D1 підключена і без підпису Telegram нікого не пускає
const vault = await req('/api/vault');
if (vault.status === 401) ok('База підключена, без підпису Telegram доступу немає');
else if (vault.status === 500) bad('Помилка бази', 'перевір database_id обох баз у wrangler.toml (npx wrangler d1 list)');
else if (vault.status === 200) bad('Сервер пускає БЕЗ підпису Telegram!', 'приберіть DEV_MODE з налаштувань Worker');
else if (vault.status !== 503) warn(`/api/vault → ${vault.status}`);

// 3. CORS: застосунок із GitHub Pages може звертатися до Worker
const pre = await req('/api/vault', { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'x-init-data' } });
const acao = pre.headers?.get?.('access-control-allow-origin');
if (pre.status === 204 && acao === origin) ok(`CORS дозволяє ${origin}`);
else bad(`CORS не дозволяє ${origin}`, `впиши ALLOWED_ORIGINS = "${origin}" у wrangler.toml і задеплой ще раз`);
const evil = await req('/api/vault', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
if (evil.headers?.get?.('access-control-allow-origin')) bad('CORS дозволяє чужі сайти', 'перевір ALLOWED_ORIGINS');

// 4. Бекап і відновлення
const binfo = await req('/api/backup/info', backupToken ? { headers: { authorization: `Bearer ${backupToken}` } } : {});
if (!backupToken) {
  if (binfo.status === 401) ok('Бекап увімкнено (BACKUP_TOKEN задано)');
  else if (binfo.status === 404) warn('BACKUP_TOKEN ще не задано — автоматичного бекапу не буде (README → «Бекап»)');
} else if (binfo.status === 200) {
  const info = await binfo.json();
  ok(`BACKUP_TOKEN правильний: користувачів ${info.users.length}, фото ${info.photos.count}, останній бекап: ${info.last?.last_at ? new Date(info.last.last_at * 1000).toLocaleString('uk-UA') : 'ще не було'}`);
} else bad(`BACKUP_TOKEN не підходить (${binfo.status})`, 'задай той самий рядок у `npx wrangler secret put BACKUP_TOKEN` і в секреті GitHub');
const restore = await req('/api/restore/finish', { method: 'POST' });
if (restore.status === 404) ok('Відновлення вимкнене (так і має бути)');
else warn('RESTORE_TOKEN задано: якщо відновлення завершене — `npx wrangler secret delete RESTORE_TOKEN`');

// 5. Застосунок на GitHub Pages дивиться на цей Worker
try {
  const page = await fetch(app, { signal: AbortSignal.timeout(15000) });
  const cfg = await fetch(new URL('js/config.js', app), { signal: AbortSignal.timeout(15000) });
  const text = cfg.ok ? await cfg.text() : '';
  if (!page.ok) bad(`Застосунок не відкривається (${page.status})`, 'Settings → Pages → Source: GitHub Actions, і зачекай кілька хвилин після push');
  else if (text.includes('YOUR-NAME')) bad('У config.js ще стоїть приклад адреси', `впиши API_URL = '${worker}' і запуш`);
  else if (!text.includes(worker)) bad('config.js дивиться на інший Worker', `API_URL має бути '${worker}'`);
  else ok('Застосунок на GitHub Pages відкривається і дивиться на цей Worker');
} catch (e) {
  bad(`Не вдалося відкрити застосунок: ${e.message}`, 'перевір адресу GitHub Pages');
}

// 6. Версії застосунку і Worker збігаються (щоб не оновити лише щось одне)
try {
  const res = await fetch(new URL(`js/version.js?t=${Date.now()}`, app), { signal: AbortSignal.timeout(15000), cache: 'no-store' });
  const appV = res.ok ? ((await res.text()).match(/VERSION\s*=\s*'([^']+)'/) || [])[1] : null;
  const workerV = h?.release || null;
  const cmp = (a, b) => {
    const pa = a.split('.').map(Number); const pb = b.split('.').map(Number);
    for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
    return 0;
  };
  if (!appV && !workerV) warn('Ні застосунок, ні Worker не знають свого номера версії — онови обидва');
  else if (!appV) warn(`Worker v${workerV}, а застосунок старий (без version.js) — запуш webapp/ на GitHub (або зачекай 5–10 хв, поки оновиться кеш Pages)`);
  else if (!workerV) warn(`Застосунок v${appV}, а Worker старий (без release) — виконай \`npx wrangler deploy\` у папці worker/`);
  else if (appV === workerV) ok(`Версії збігаються: застосунок і Worker — v${appV}`);
  else if (cmp(appV, workerV) > 0) warn(`Застосунок v${appV} новіший за Worker v${workerV} — виконай \`npx wrangler deploy\` у папці worker/`);
  else warn(`Worker v${workerV} новіший за застосунок v${appV} — запуш webapp/ на GitHub (або зачекай 5–10 хв, поки оновиться кеш Pages)`);
} catch (e) {
  warn(`Не вдалося перевірити версію застосунку: ${e.message}`);
}

console.log(failed ? `\nЗнайдено проблем: ${failed}` : '\nУсе налаштовано. Відкривай бота → «Фінанси».');
process.exit(failed ? 1 : 0);
