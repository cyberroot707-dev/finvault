// Локальний запуск Worker без Cloudflare: node dev/server.mjs  →  http://127.0.0.1:8787
// Бази лежать у worker/.dev/ (або DB_PATH / PHOTOS_PATH). За замовчуванням DEV_MODE=1: вхід без Telegram.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from '../src/index.js';
import { D1Shim } from './d1shim.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const devDir = path.join(here, '..', '.dev');
fs.mkdirSync(devDir, { recursive: true });

const PASS = ['BOT_ID', 'ALLOWED_USER_IDS', 'ALLOWED_ORIGINS', 'TELEGRAM_ENV', 'TELEGRAM_PUBLIC_KEY_HEX', 'INIT_DATA_MAX_AGE',
  'MONO_API_URL', 'MONO_PROXY', 'BACKUP_TOKEN', 'RESTORE_TOKEN', 'PHOTO_QUOTA_MB', 'PHOTO_TOTAL_MB', 'ADMIN_USER_IDS'];

export function makeEnv(overrides = {}) {
  const env = {
    DB: new D1Shim(process.env.DB_PATH || path.join(devDir, 'finvault.db')),
    PHOTOS: new D1Shim(process.env.PHOTOS_PATH || path.join(devDir, 'photos.db')),
    DEV_MODE: process.env.DEV_MODE ?? '1',
  };
  for (const k of PASS) if (process.env[k] !== undefined) env[k] = process.env[k];
  return Object.assign(env, overrides);
}

const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection', 'host', 'content-length']);

export function serve(env, port = Number(process.env.PORT || 8787)) {
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      const request = new Request(`http://${req.headers.host || `127.0.0.1:${port}`}${req.url}`, {
        method: req.method,
        headers,
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks),
      });
      const response = await worker.fetch(request, env, { waitUntil() {}, passThroughOnException() {} });
      const out = {};
      response.headers.forEach((v, k) => { out[k] = v; });
      res.writeHead(response.status, out);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (e) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end(String(e?.stack || e));
    }
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = makeEnv();
  await serve(env);
  console.log(`FinVault Worker (локально): http://127.0.0.1:${process.env.PORT || 8787}  DEV_MODE=${env.DEV_MODE}`);
}
