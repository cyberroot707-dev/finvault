// Чеки: фото (стискаємо, прибираємо EXIF з геолокацією, шифруємо) і QR фіскального чека.
import * as C from './crypto.js';
import * as M from './model.js';
import { api } from './api.js';
import { state } from './store.js';
import { h, tg, ver, toast, openSheet, confirmDialog, openLink } from './ui.js';

const urlCache = new Map(); // id → objectURL розшифрованого фото (лише поки сейф відкритий)

const isHeic = (b) => {
  const brand = String.fromCharCode(...b.subarray(4, 12));
  return /^ftyp(heic|heix|hevc|hevx|heim|heis|mif1|msf1)/.test(brand);
};

function loadImg(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('decode'));
    img.src = src;
  });
}

async function decodeImage(file) {
  // Android WebView (Telegram) інколи віддає «лінивий» файл з камери, який потім не читається.
  // Тому одразу копіюємо байти в пам'ять і далі працюємо з копією.
  let bytes;
  try { bytes = new Uint8Array(await file.arrayBuffer()); } catch { bytes = new Uint8Array(0); }
  if (!bytes.length) throw new Error('Телефон не віддав фото. Спробуй ще раз або вибери знімок із галереї');
  if (isHeic(bytes)) throw new Error('Формат HEIC не підтримується. Увімкни в камері формат JPEG або зроби скріншот фото');
  const blob = new Blob([bytes], { type: file.type && file.type.startsWith('image/') ? file.type : 'image/jpeg' });
  try {
    return await createImageBitmap(blob);
  } catch { /* далі запасні шляхи */ }
  const url = URL.createObjectURL(blob);
  try {
    return await loadImg(url);
  } catch {
    // останній шлях: data: URL (деякі WebView не декодують blob:)
    const dataUrl = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => rej(r.error);
      r.readAsDataURL(blob);
    });
    try {
      return await loadImg(dataUrl);
    } catch {
      throw new Error('Не вдалося відкрити фото. Спробуй інший знімок або зроби скріншот і додай його');
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Обмежуємо загальну кількість пікселів, а не довшу сторону: тоді довгий вузький чек
// із супермаркету лишається читабельним, а звичайне фото 12 Мп стискається до ~2,4 Мп.
export const PHOTO = {
  MAX_PIXELS: 2_400_000, // фото 4:3 → ≈1790×1340; чек 1:8 → ≈550×4400 (але не більше MAX_SIDE)
  MAX_SIDE: 4096, // межа canvas на старих телефонах
  MAX_BYTES: 1_200_000, // після шифрування і base64 ≈1,6 МБ — під ліміт рядка бази (2 МБ)
  QUALITIES: [0.72, 0.6, 0.5],
};

/** Розмір після стискання: не більше MAX_PIXELS і MAX_SIDE, пропорції зберігаються. */
export function fitSize(w0, h0, maxPixels = PHOTO.MAX_PIXELS, maxSide = PHOTO.MAX_SIDE) {
  const scale = Math.min(1, Math.sqrt(maxPixels / (w0 * h0)), maxSide / Math.max(w0, h0));
  return [Math.max(1, Math.floor(w0 * scale)), Math.max(1, Math.floor(h0 * scale))];
}

/** JPEG до 1,2 МБ. Перемальовування через canvas викидає EXIF (зокрема GPS). */
export async function compressImage(file) {
  const img = await decodeImage(file);
  const w0 = img.width || img.naturalWidth;
  const h0 = img.height || img.naturalHeight;
  let [w, hgt] = fitSize(w0, h0);
  const canvas = document.createElement('canvas');
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      canvas.width = w;
      canvas.height = hgt;
      canvas.getContext('2d').drawImage(img, 0, 0, w, hgt);
      for (const q of PHOTO.QUALITIES) {
        const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', q));
        if (!blob) throw new Error('Не вдалося обробити фото');
        if (blob.size <= PHOTO.MAX_BYTES) return new Uint8Array(await blob.arrayBuffer());
      }
      w = Math.max(1, Math.round(w * 0.8));
      hgt = Math.max(1, Math.round(hgt * 0.8));
    }
  } finally {
    img.close?.();
  }
  throw new Error('Фото завелике навіть після стискання');
}

// ---------- Вбудована камера ----------
// Telegram на Android ігнорує <input capture> і відкриває свою галерею, тому знімаємо самі через getUserMedia.
// Якщо доступу до камери не дали — до кінця сесії йдемо запасним шляхом (вибір файлу).

export const cameraApi = () => !!navigator.mediaDevices?.getUserMedia;

/** Зрозуміле пояснення, чому камера в застосунку не відкрилась (щоб не мовчки падати в галерею). */
export function cameraError(e) {
  const name = e?.name || 'Error';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return `Telegram не дав доступу до камери (${name}). Перевір: Налаштування телефону → Застосунки → Telegram → Дозволи → Камера → «Дозволити». Якщо Telegram питав дозвіл для бота — натисни «Дозволити».`;
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return `Камеру не знайдено (${name}).`;
  if (name === 'NotReadableError' || name === 'AbortError') return `Камера зайнята іншим застосунком (${name}). Закрий його і спробуй ще раз.`;
  return `Камера в застосунку недоступна (${name}${e?.message ? ': ' + e.message : ''}).`;
}

const withTimeout = (p, ms) => Promise.race([p, new Promise((res) => setTimeout(() => res(null), ms))]);

/** Відкриває видошукач. Повертає JPEG (Blob) або null, якщо скасовано. Кидає помилку, якщо камера недоступна. */
export async function takePhotoInApp() {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
    audio: false,
  });
  const track = stream.getVideoTracks()[0];
  return new Promise((resolve) => {
    let done = false;
    const sheet = openSheet('Фото чека', { onClose: () => finish(null) });
    function finish(v) {
      if (done) return;
      done = true;
      stream.getTracks().forEach((t) => t.stop());
      if (!sheet.closed) sheet.close();
      resolve(v);
    }
    const video = h('video', { class: 'cam-video', autoplay: true, playsinline: true, muted: true });
    video.muted = true;
    video.setAttribute('playsinline', '');
    video.srcObject = stream;
    video.play().catch(() => {});
    const shot = h('button', {
      type: 'button', class: 'btn primary',
      onclick: async () => {
        shot.disabled = true;
        shot.textContent = 'Знімаю…';
        // ImageCapture дає повну роздільність камери (Chrome/Android); інакше — кадр із відео
        let blob = null;
        if (typeof window.ImageCapture === 'function') {
          try { blob = await withTimeout(new window.ImageCapture(track).takePhoto(), 5000); } catch { blob = null; }
        }
        if (!blob && video.videoWidth) {
          const c = document.createElement('canvas');
          c.width = video.videoWidth;
          c.height = video.videoHeight;
          c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
          blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.92));
        }
        if (!blob) {
          shot.disabled = false;
          shot.textContent = '📸 Зняти';
          toast('Камера ще не готова, спробуй ще раз', 'err');
          return;
        }
        finish(blob);
      },
    }, '📸 Зняти');
    sheet.body.append(video, h('p', { class: 'hint small center' }, 'Тримай чек рівно, щоб він увесь був у кадрі'), shot);
  });
}

export async function uploadPhoto(file) {
  const bytes = await compressImage(file);
  const id = C.newId();
  await api.blobPut(id, C.b64(await C.encryptBlob(state.dek, id, bytes)));
  urlCache.set(id, URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' })));
  return id;
}

export async function photoUrl(id) {
  if (urlCache.has(id)) return urlCache.get(id);
  const data = C.unb64(await api.blobGet(id));
  const bytes = await C.decryptBlob(state.dek, id, data);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
  urlCache.set(id, url);
  return url;
}

export function forgetPhotos() {
  for (const url of urlCache.values()) URL.revokeObjectURL(url);
  urlCache.clear();
}

export const CAPTION_MAX = 200;

export function thumb(id, onClick, caption = '') {
  const img = h('img', { class: 'thumb-img', alt: caption || 'Фото чека' });
  const el = h('button', { type: 'button', class: 'thumb loading', title: caption || '', onclick: () => onClick(id) }, img,
    caption ? h('span', { class: 'thumb-cm', 'aria-label': 'Є підпис' }, '💬') : null);
  photoUrl(id).then((url) => { img.src = url; el.classList.remove('loading'); })
    .catch(() => { el.classList.remove('loading'); el.classList.add('broken'); el.title = 'Не вдалося завантажити'; });
  return el;
}

/**
 * Перегляд фото. caption/onCaption — підпис до фото (зберігається в самому записі, зашифровано);
 * onCaption викликається при закритті, якщо текст змінився. onDelete — прибрати фото із запису.
 */
export function viewPhoto(id, { onDelete, caption = '', onCaption } = {}) {
  let removing = false;
  const text = onCaption ? h('textarea', {
    class: 'comment-input', rows: 2, maxlength: CAPTION_MAX, 'aria-label': 'Підпис до фото',
    placeholder: 'Підпис до фото, напр. «гарантія 2 роки» (необовʼязково)',
  }) : null;
  if (text) text.value = caption;
  const sheet = openSheet('Фото чека', {
    onClose: () => {
      if (removing || !text) return;
      const v = text.value.trim().slice(0, CAPTION_MAX);
      if (v !== caption) onCaption(id, v);
    },
  });
  const img = h('img', { class: 'photo-full', alt: 'Фото чека' });
  photoUrl(id).then((url) => { img.src = url; }).catch((e) => toast(e.message, 'err'));
  sheet.body.append(img);
  if (text) {
    sheet.body.append(h('div', { class: 'field-label' }, '💬 Підпис'), text,
      h('button', { type: 'button', class: 'btn primary', onclick: () => sheet.close() }, 'Готово'));
  } else if (caption) {
    sheet.body.append(h('p', { class: 'photo-caption' }, caption));
  }
  if (onDelete) {
    sheet.body.append(h('button', {
      type: 'button', class: 'btn ghost danger',
      onclick: async () => {
        if (!(await confirmDialog('Прибрати це фото із запису?'))) return;
        removing = true;
        sheet.close();
        onDelete(id);
      },
    }, 'Прибрати фото'));
  }
}

/** Сканує QR (вбудований сканер Telegram). Повертає розібраний фіскальний чек або null. */
export function scanReceiptQr() {
  return new Promise((resolve) => {
    if (!ver('6.4')) {
      const text = window.prompt('Встав текст (посилання) з QR-коду чека');
      resolve(text ? M.parseFiscalQr(text) || 'bad' : null);
      return;
    }
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    try {
      if (ver('7.7')) tg.onEvent('scanQrPopupClosed', function onClosed() { tg.offEvent('scanQrPopupClosed', onClosed); finish(null); });
      tg.showScanQrPopup({ text: 'Наведи на QR-код фіскального чека' }, (text) => {
        const parsed = M.parseFiscalQr(text);
        if (parsed) { finish(parsed); return true; }
        toast('Це не QR фіскального чека', 'err');
        return false;
      });
    } catch {
      // напр. Telegram на ПК без камери
      const text = window.prompt('Сканер недоступний. Встав текст (посилання) з QR-коду чека');
      finish(text ? M.parseFiscalQr(text) || 'bad' : null);
    }
  });
}

export function fiscalLine(fisc) {
  if (!fisc) return null;
  return h('div', { class: 'fisc' },
    h('span', {}, `🧾 Чек${fisc.id ? ' №' + fisc.id : ''}${fisc.time ? ', ' + fisc.time : ''}${fisc.fn ? ' · каса ' + fisc.fn : ''}`),
    M.isTaxUrl(fisc.url) ? h('button', { type: 'button', class: 'link small', onclick: () => openLink(fisc.url) }, 'Перевірити в ДПС') : null);
}
