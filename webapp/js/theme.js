// Тема оформлення. Зберігається на пристрої (а не в сейфі), щоб навіть екран входу був у потрібних кольорах.
import { tg, ver } from './ui.js';
import { plainGet, plainSet } from './tgstore.js';

const KEY = 'fv_theme';
export const THEMES = [['black', '⚫ Чорна'], ['dark', '🌑 Темна'], ['light', '☀️ Світла'], ['tg', '📱 Як у Telegram']];
const CHROME = {
  black: { bg: '#000000', bar: '#000000' },
  dark: { bg: '#0f1115', bar: '#1b1e24' },
  light: { bg: '#f1f2f6', bar: '#ffffff' },
};

let current = 'black';
export const currentTheme = () => current;

export function applyTheme(name) {
  const t = THEMES.some(([k]) => k === name) ? name : 'black';
  current = t;
  const root = document.documentElement;
  root.classList.remove('theme-black', 'theme-dark', 'theme-light');
  if (t !== 'tg') root.classList.add(`theme-${t}`);
  if (ver('6.1')) {
    const c = CHROME[t];
    try {
      tg.setHeaderColor(c ? c.bg : 'secondary_bg_color');
      tg.setBackgroundColor(c ? c.bg : 'secondary_bg_color');
      if (ver('7.10')) tg.setBottomBarColor(c ? c.bar : 'bottom_bar_bg_color');
    } catch { /* старий клієнт */ }
  }
}

/** Миттєво (синхронно) — з localStorage; потім уточнюємо з DeviceStorage Telegram. */
export function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch { /* немає */ }
  applyTheme(saved || 'black');
  plainGet(KEY).then((v) => {
    if (v && v !== current) {
      applyTheme(v);
      try { localStorage.setItem(KEY, v); } catch { /* немає */ }
    }
  });
}

export async function saveTheme(name) {
  applyTheme(name);
  try { localStorage.setItem(KEY, current); } catch { /* немає */ }
  await plainSet(KEY, current);
}
