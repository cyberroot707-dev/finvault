// Самооновлення. GitHub Pages і Telegram тримають файли в кеші, тож «перезапустити» інколи не допомагає.
// При старті питаємо сервер (в обхід кешу), яка версія зараз викладена. Якщо новіша — один раз
// перезавантажуємось на адресу з ?v=<версія>: це нова адреса сторінки, а всі модулі при деплої отримують
// ?v=<версія-коміт> (див. .github/workflows/pages.yml), тож старі файли з кешу вже не підхопляться.
import { VERSION } from './version.js';

const parse = (v) => String(v).split('.').map((x) => parseInt(x, 10) || 0);

/** a новіша за b (формат 4.2.0)? */
export function isNewer(a, b) {
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}

/** Номер версії, яка зараз лежить на сайті (не з кешу). */
export async function latestVersion(timeoutMs = 4000) {
  const url = new URL('js/version.js', document.baseURI);
  url.searchParams.set('t', String(Date.now()));
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout?.(timeoutMs) });
  if (!res.ok) return null;
  return ((await res.text()).match(/VERSION\s*=\s*'([^']+)'/) || [])[1] || null;
}

/** Перезавантаження на свіжу версію. Хеш (#tgWebAppData=…) лишається — Telegram-вхід не губиться. */
export function reloadTo(version) {
  const u = new URL(location.href);
  u.searchParams.set('v', version);
  location.replace(u.toString());
}

/**
 * Якщо на сайті новіша версія — перезавантажуємось на неї (не частіше разу за сесію на кожну версію,
 * щоб не зациклитись, поки CDN ще роздає старе). Повертає true, якщо пішли на перезавантаження.
 */
export async function updateIfNeeded() {
  let latest = null;
  try { latest = await latestVersion(); } catch { return false; }
  if (!latest || !isNewer(latest, VERSION)) return false;
  const key = 'fv_update_' + latest;
  try {
    if (sessionStorage.getItem(key)) return false;
    sessionStorage.setItem(key, '1');
  } catch {
    return false;
  }
  reloadTo(latest);
  return true;
}
