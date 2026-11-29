// Перевіряє, що зашифрована копія із застосунку справді відновлюється і відкривається паролем.
// node verify_copy.mjs <файл копії> <пароль> <очікувана кількість записів>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serve } from '/home/claude/finvault/worker/dev/server.mjs';
import { D1Shim } from '/home/claude/finvault/worker/dev/d1shim.mjs';
import { resetSchemaFlag } from '/home/claude/finvault/worker/src/db.js';
import { runRestore } from '/home/claude/finvault/backup/restore.mjs';
import * as C from '/home/claude/finvault/webapp/js/crypto.js';

const [file, password, expected] = process.argv.slice(2);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fv-copy-'));
fs.copyFileSync(file, path.join(dir, path.basename(file)));
resetSchemaFlag();
const env = { DB: new D1Shim(':memory:'), PHOTOS: new D1Shim(':memory:'), DEV_MODE: '1', RESTORE_TOKEN: 'r'.repeat(40) };
const srv = await serve(env, 18799);
try {
  await runRestore({ worker: 'http://127.0.0.1:18799', token: 'r'.repeat(40), dir, user: '1', log() {} });
  const vault = await (await fetch('http://127.0.0.1:18799/api/vault')).json();
  const dekX = await C.unlockWithPassword(vault.meta, password, true);
  const dek = await C.toWorkingKey(dekX);
  const settings = await C.decryptSettings(dek, vault.settings);
  let records = [];
  let after = '';
  do {
    const page = await (await fetch(`http://127.0.0.1:18799/api/records?after=${after}`)).json();
    records = records.concat(page.records);
    after = page.next || '';
  } while (after);
  let ok = 0;
  for (const r of records) { await C.decryptRecord(dek, r.id, r.ct); ok++; }
  if (ok !== Number(expected)) throw new Error(`розшифровано ${ok}, очікувалось ${expected}`);
  console.log(`COPY OK: ${ok} записів розшифровано паролем, налаштувань v${settings.v}, валюта ${settings.currency}`);
} finally {
  srv.close();
}
