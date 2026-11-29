// Стан застосунку і збереження. Усе шифрується тут, перед відправкою на сервер.
import * as C from './crypto.js';
import * as M from './model.js';
import * as R from './reports.js';
import { api, hooks } from './api.js';
import { remember } from './guard.js';

export const state = {
  meta: null,
  dek: null, // робочий ключ — тільки в пам'яті, неекспортований
  settings: null,
  records: [],
  cts: new Map(), // id → шифротекст (для зашифрованої копії без повторного шифрування)
  backupAt: null, // коли востаннє відпрацював автоматичний бекап (секунди)
  photos: null, // { used, quota } — місце під фото на сервері, байти
  tab: 'report',
  report: { kind: 'month', anchor: R.today(), custom: null, type: 'e', currency: null, acc: null, sel: null },
  history: { q: '', filter: null, src: 'all', limit: 150 },
  lastActive: Date.now(),
  mask: false, // 👁 суми закриті (лише до наступного входу)
};

hooks.photos = (used, quota) => { state.photos = { used, quota: quota ?? state.photos?.quota ?? 0 }; };

// Усі суми на екранах ідуть через ці функції: коли ввімкнено 👁, замість цифр — крапки
const symbol = (c) => R.fmtMoney(0, c).replace(/[\d\s.,]/g, '');
export const money = (a, c, sign) => (state.mask ? `•••• ${symbol(c)}` : R.fmtMoney(a, c, { sign }));
export const compact = (v) => (state.mask ? '•••' : R.fmtCompact(v));

// Навігація підставляється з app.js (щоб модулі екранів не залежали один від одного)
export const nav = {
  renderMain: () => {},
  rerender: () => {},
  lock: () => {},
};

export async function loadData(dek, settingsBlob) {
  const { records } = await api.listRecords();
  let raw = null;
  let settingsError = false;
  if (settingsBlob) {
    try { raw = await C.decryptSettings(dek, settingsBlob); } catch { settingsError = true; }
  }
  const settings = M.mergeSettings(raw);
  let bad = 0;
  const out = [];
  state.cts = new Map(records.map((r) => [r.id, r.ct]));
  await Promise.all(records.map(async (r) => {
    try {
      const p = await C.decryptRecord(dek, r.id, r.ct);
      if (M.validRecord(p)) out.push(M.normalizeRecord(p, r.id, settings)); else bad++;
    } catch { bad++; }
  }));
  const needSave = !raw || raw.v !== 2 || !settings.vid || raw.catv !== settings.catv;
  if (!settings.vid) settings.vid = C.newId();
  Object.assign(state, { dek, settings, records: out, lastActive: Date.now() });
  // перший запуск після оновлення: зберігаємо мігровані налаштування (рахунки, Попутка, ID сейфу)
  if (needSave) await saveSettings().catch(() => {});
  return { bad, settingsError };
}

export async function saveSettings() {
  await api.updateVault({ settings: await C.encryptSettings(state.dek, state.settings) });
}

/** Шифрує і зберігає запис. Повертає нормалізований запис. */
export const RECORD_MAX_BYTES = 11500;

export async function saveRecord(plain, id = C.newId()) {
  if (!state.dek) throw new Error('Сейф заблоковано');
  const stored = M.toStored({ ...plain, ca: plain.ca || Date.now() });
  // сервер приймає запис до 16 КБ шифротексту — з запасом перевіряємо тут, щоб помилка була зрозуміла
  if (new TextEncoder().encode(JSON.stringify(stored)).length > RECORD_MAX_BYTES) {
    throw new Error('Запис завеликий — скороти коментар або підписи до фото');
  }
  const ct = await C.encryptRecord(state.dek, id, stored);
  await api.putRecord(id, ct);
  state.cts.set(id, ct);
  const rec = M.normalizeRecord(stored, id, state.settings);
  const i = state.records.findIndex((x) => x.id === id);
  if (i >= 0) state.records[i] = rec; else state.records.push(rec);
  return rec;
}

export async function removeRecord(rec) {
  await api.deleteRecord(rec.id);
  state.records = state.records.filter((x) => x.id !== rec.id);
  state.cts.delete(rec.id);
  remember(state.settings?.vid, state.records); // власне видалення — не тривога
  for (const ph of rec.ph || []) api.blobDelete(ph).catch(() => {});
}

export function clearSession() {
  state.dek = null;
  state.records = [];
  state.cts = new Map();
  state.settings = null;
}
