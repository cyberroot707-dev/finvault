// Сигналізація про втручання. Телефон пам'ятає, скільки записів бачив минулого разу і коли був створений
// найновіший. Підробити запис сервер не може (кожен підписаний AES-GCM), але може видалити частину
// або підсунути стару копію бази — це й ловимо. Власні видалення на цьому пристрої враховуються.
import { plainGet, plainSet } from './tgstore.js';

const key = (vid) => `fv_seen_${vid}`;

export function snapshot(records) {
  let maxCa = 0;
  for (const r of records) if (Number.isFinite(r.ca) && r.ca > maxCa) maxCa = r.ca;
  return { n: records.length, maxCa };
}

/** Порівнює з минулим разом. Якщо все гаразд — одразу запам'ятовує новий стан. */
export async function checkRecords(vid, records) {
  if (!vid) return { alarm: false };
  const now = snapshot(records);
  let prev = null;
  try { prev = JSON.parse((await plainGet(key(vid))) || 'null'); } catch { prev = null; }
  if (prev && Number.isFinite(prev.n) && (now.n < prev.n || now.maxCa < (prev.maxCa || 0))) {
    return { alarm: true, prev, now, rollback: now.maxCa < (prev.maxCa || 0) };
  }
  await remember(vid, records);
  return { alarm: false, prev, now };
}

export async function remember(vid, records) {
  if (!vid) return;
  try { await plainSet(key(vid), JSON.stringify({ ...snapshot(records), at: Date.now() })); } catch { /* не критично */ }
}
