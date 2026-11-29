"""Спільне для UX-туру і аудиту кнопок: підроблений Telegram, підроблений Монобанк, демо-дані."""
import json
import re
import time

URL = "http://127.0.0.1:5500/"
PW = "кіт ракета суп вітрило"
PIN = "482913"
TOKEN = "uTestToken_" + "A" * 33
NOW = int(time.time())

FAKE_TG = r"""
(() => {
  const store = (prefix) => ({
    setItem(k, v, cb) { localStorage.setItem(prefix + k, v); cb && cb(null, true); },
    getItem(k, cb) { cb(null, localStorage.getItem(prefix + k), false); },
    removeItem(k, cb) { localStorage.removeItem(prefix + k); cb && cb(null, true); },
  });
  window.__opened = [];
  window.Telegram = { WebApp: {
    initData: 'user=%7B%22id%22%3A1%7D&auth_date=1&signature=x&hash=x', initDataUnsafe: {}, version: '9.1', platform: 'android',
    isVersionAtLeast: () => true, ready() {}, expand() {}, disableVerticalSwipes() {}, setHeaderColor() {}, setBackgroundColor() {},
    setBottomBarColor() {},
    BackButton: { isVisible: false, show() { this.isVisible = true; }, hide() { this.isVisible = false; }, onClick(fn) { window.__back = fn; } },
    HapticFeedback: { notificationOccurred() {}, impactOccurred() {} },
    showConfirm(msg, cb) { window.__lastConfirm = msg; setTimeout(() => cb(window.__confirmAnswer !== false), 10); },
    showScanQrPopup(p, cb) { setTimeout(() => cb(window.__qrText || ''), 30); },
    closeScanQrPopup() {}, onEvent() {}, offEvent() {},
    openLink(u) { window.__opened.push(u); },
    downloadFile(p, cb) { (window.__downloads = window.__downloads || []).push(p); setTimeout(() => cb && cb(true), 10); },
    SecureStorage: store('tgsec_'), DeviceStorage: store('tgdev_'),
    BiometricManager: {
      isInited: false, isBiometricAvailable: true, biometricType: 'finger', isAccessRequested: false, isAccessGranted: false,
      isBiometricTokenSaved: !!localStorage.getItem('tgbio_token'), deviceId: 'dev1',
      init(cb) { this.isInited = true; setTimeout(() => cb && cb(), 10); return this; },
      requestAccess(p, cb) { this.isAccessRequested = true; this.isAccessGranted = true; setTimeout(() => cb && cb(true), 10); return this; },
      authenticate(p, cb) { const ok = window.__bioOk !== false; const t = localStorage.getItem('tgbio_token') || '';
        setTimeout(() => cb && cb(ok, ok ? t : undefined), 20); return this; },
      updateBiometricToken(t, cb) { if (t) localStorage.setItem('tgbio_token', t); else localStorage.removeItem('tgbio_token');
        this.isBiometricTokenSaved = !!t; setTimeout(() => cb && cb(true), 10); return this; },
      openSettings() { window.__bioSettings = true; },
    },
  }};
})();
"""

MONO_ACCOUNTS = [
    {"id": "acc_black", "sendId": "x", "currencyCode": 980, "balance": 1845620, "creditLimit": 0, "type": "black",
     "cashbackType": "UAH", "maskedPan": ["537541******1234"], "iban": "UA00"},
    {"id": "acc_usd", "sendId": "y", "currencyCode": 840, "balance": 12000, "creditLimit": 0, "type": "white",
     "cashbackType": "UAH", "maskedPan": ["444111******9999"], "iban": "UA01"},
]


def mono_item(i, hours_ago, desc, mcc, amount, balance, cur=980, op=None):
    return {"id": f"mono{i}", "time": NOW - hours_ago * 3600, "description": desc, "mcc": mcc, "originalMcc": mcc,
            "hold": False, "amount": amount, "operationAmount": op if op is not None else amount, "currencyCode": cur,
            "commissionRate": 0, "cashbackAmount": 0, "balance": balance}


MONO_STATEMENT = [
    mono_item(1, 2, "Сільпо", 5411, -48760, 1845620),
    mono_item(2, 5, "Uklon", 4121, -18900, 1894380),
    mono_item(3, 20, "Аптека АНЦ", 5912, -31240, 1913280),
    mono_item(4, 30, "Rozetka", 5732, -129900, 1944520),
    mono_item(5, 44, "Банкомат ПриватБанк", 6011, -200000, 2074420),
    mono_item(6, 50, "Кешбек за жовтень", 4829, 4560, 2274420),
    mono_item(7, 70, "Netflix", 4899, -27900, 2269860, cur=840, op=-699),
]


def make_mono_route(state):
    """state: {'cors': bool, 'hook': str|None, 'calls': []}"""
    def route(r):
        req = r.request
        if not state["cors"]:
            return r.abort()
        cors = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "X-Token, Content-Type",
                "Access-Control-Allow-Methods": "GET, POST, OPTIONS"}
        if req.method == "OPTIONS":
            return r.fulfill(status=204, headers=cors)
        path = req.url.split("api.monobank.ua")[1]
        state["calls"].append((req.method, path))
        if path == "/personal/client-info":
            body = {"name": "Руслан", "accounts": MONO_ACCOUNTS, "jars": []}
        elif path == "/personal/webhook":
            state["hook"] = json.loads(req.post_data)["webHookUrl"]
            body = {}
        elif path.startswith("/personal/statement/acc_black/"):
            body = MONO_STATEMENT
        else:
            body = []
        r.fulfill(status=200, headers={**cors, "Content-Type": "application/json"}, body=json.dumps(body))
    return route


def new_context(browser, mono_state, **kw):
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, locale="uk-UA",
                              timezone_id="Europe/Kiev", permissions=["clipboard-read", "clipboard-write"], **kw)
    ctx.route(re.compile(r"https://telegram\.org/.*"), lambda r: r.fulfill(status=200, content_type="text/javascript", body=""))
    ctx.route(re.compile(r"https://api\.monobank\.ua/.*"), make_mono_route(mono_state))
    ctx.add_init_script(FAKE_TG)
    return ctx


def pin(page, digits):
    for d in digits:
        page.click(f".pin-key:text-is('{d}')")
    page.wait_for_timeout(150)


def create_vault_with_pin(page):
    page.goto(URL)
    page.wait_for_selector("text=Новий сейф")
    page.fill("input[autocomplete=new-password] >> nth=0", PW)
    page.fill("input[autocomplete=new-password] >> nth=1", PW)
    page.click("button[type=submit]")
    page.wait_for_selector(".code")
    page.check("#saved")
    page.click("text=Продовжити")
    page.wait_for_selector("text=Швидкий вхід")
    pin(page, PIN)
    pin(page, PIN)
    page.wait_for_selector(".quick-row", timeout=15000)


# Демо-дані: 6 місяців реалістичних записів. Виконується в браузері через модулі самого застосунку,
# тож усе шифрується так само, як при ручному введенні.
SEED_JS = r"""
async () => {
  const S = await import('/js/store.js');
  const RC = await import('/js/receipts.js');
  const st = S.state.settings;
  st.accounts = [
    { id: 'cash', name: '💵 Готівка', currency: 'UAH', start: 150000 },
    { id: 'privat', name: '💳 Приват', currency: 'UAH', start: 1250000 },
    { id: 'abank', name: '💳 А-Банк', currency: 'UAH', start: 320000 },
    { id: 'usd', name: '💵 Долари', currency: 'USD', start: 20000 },
  ];
  st.budgets = { '🍔 Їжа': 900000, '☕ Кафе': 200000, '🎉 Розваги': 250000, '🚗 Попутка': 90000 };
  st.templates = [
    { id: 'tpl_ride', title: '🚗 Попутка', t: 'e', a: 6000, c: 'UAH', cat: '🚗 Попутка', acc: 'cash', n: '', quick: true, day: null, last: null },
    { id: 'tpl_coffee', title: '☕ Кава', t: 'e', a: 6500, c: 'UAH', cat: '☕ Кафе', acc: 'privat', n: '', quick: true, day: null, last: null },
    { id: 'tpl_net', title: '🌐 Інтернет', t: 'e', a: 30000, c: 'UAH', cat: "📱 Зв'язок", acc: 'privat', n: 'Домашній інтернет', quick: false, day: 25, last: '2026-10' },
    { id: 'tpl_rent', title: '🏠 Оренда', t: 'e', a: 600000, c: 'UAH', cat: '🏠 Житло', acc: 'privat', n: '', quick: false, day: 1, last: '2026-11' },
  ];
  await S.saveSettings();

  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const recs = [];
  const months = [['2026-06', 30], ['2026-07', 31], ['2026-08', 31], ['2026-09', 30], ['2026-10', 31], ['2026-11', 28]];
  for (const [m, last] of months) {
    const d = (n) => `${m}-${String(Math.min(n, last)).padStart(2, '0')}`;
    const day = () => d(1 + Math.floor(rnd() * last));
    recs.push({ t: 'i', a: 3200000, c: 'UAH', cat: '💼 Зарплата', acc: 'privat', d: d(5), n: 'Зарплата' });
    recs.push({ t: 'e', a: 600000, c: 'UAH', cat: '🏠 Житло', acc: 'privat', d: d(1), n: 'Оренда квартири' });
    recs.push({ t: 'e', a: 170000 + Math.round(rnd() * 70000), c: 'UAH', cat: '🧾 Комуналка', acc: 'privat', d: d(15), n: 'Світло, вода, газ' });
    recs.push({ t: 'e', a: 25000, c: 'UAH', cat: "📱 Зв'язок", acc: 'privat', d: d(10), n: 'Київстар' });
    recs.push({ t: 'e', a: 19900, c: 'UAH', cat: '🔁 Підписки', acc: 'privat', d: d(12), n: 'YouTube Premium' });
    const rides = 9 + Math.floor(rnd() * 6);
    for (let k = 0; k < rides; k++) recs.push({ t: 'e', a: 6000, c: 'UAH', cat: '🚗 Попутка', acc: 'cash', d: day(), n: '' });
    for (let k = 0; k < 9; k++) recs.push({ t: 'e', a: 22000 + Math.round(rnd() * 85000), c: 'UAH', cat: '🍔 Їжа', acc: rnd() < 0.5 ? 'privat' : 'abank', d: day(), n: pick(['АТБ', 'Сільпо', 'Новус', 'Фора', 'Ринок']) });
    for (let k = 0; k < 4; k++) recs.push({ t: 'e', a: 8500 + Math.round(rnd() * 32000), c: 'UAH', cat: '☕ Кафе', acc: 'privat', d: day(), n: pick(['Кава з видом', 'Aroma Kava', 'Піца з друзями', 'Шаурма']) });
    for (let k = 0; k < 2; k++) recs.push({ t: 'e', a: 5000 + Math.round(rnd() * 15000), c: 'UAH', cat: '🚌 Транспорт', acc: 'cash', d: day(), n: pick(['Метро', 'Маршрутка', 'Таксі']) });
    if (rnd() < 0.8) recs.push({ t: 'e', a: 40000 + Math.round(rnd() * 120000), c: 'UAH', cat: '🎉 Розваги', acc: 'privat', d: day(), n: pick(['Кіно', 'Боулінг', 'Концерт']) });
    if (rnd() < 0.5) recs.push({ t: 'e', a: 30000 + Math.round(rnd() * 90000), c: 'UAH', cat: "💊 Здоров'я", acc: 'abank', d: day(), n: 'Аптека' });
    if (rnd() < 0.4) recs.push({ t: 'e', a: 90000 + Math.round(rnd() * 200000), c: 'UAH', cat: '👕 Одяг', acc: 'privat', d: day(), n: pick(['Куртка', 'Кросівки', 'Футболки']) });
    if (m !== '2026-11' && rnd() < 0.6) recs.push({ t: 'i', a: 450000, c: 'UAH', cat: '💻 Підробіток', acc: 'privat', d: day(), n: 'Налаштування мережі в офісі' });
    if (['2026-07', '2026-09', '2026-11'].includes(m)) recs.push({ t: 'i', a: 200000, c: 'UAH', cat: '👨‍👩‍👦 Від батьків', acc: 'cash', d: d(20), n: '', p: 'Батьки' });
    recs.push({ t: 'x', a: 200000, c: 'UAH', acc: 'privat', to: 'cash', d: d(6), n: 'Зняв готівку' });
  }
  // поїздка до Львова (жовтень) і ремонт (листопад) — теги
  recs.push({ t: 'e', a: 64000, c: 'UAH', cat: '🚌 Транспорт', acc: 'privat', d: '2026-10-17', n: 'Інтерсіті Київ — Львів', tg: ['поїздка'] });
  recs.push({ t: 'e', a: 180000, c: 'UAH', cat: '🏠 Житло', acc: 'privat', d: '2026-10-17', n: 'Готель на 2 ночі', tg: ['поїздка'] });
  recs.push({ t: 'e', a: 52000, c: 'UAH', cat: '☕ Кафе', acc: 'privat', d: '2026-10-18', n: 'Кава і круасани', tg: ['поїздка'] });
  recs.push({ t: 'e', a: 145000, c: 'UAH', cat: '📦 Інше', acc: 'abank', d: '2026-11-08', n: 'Фарба і валики', tg: ['ремонт'] });
  recs.push({ t: 'e', a: 89000, c: 'UAH', cat: '📦 Інше', acc: 'abank', d: '2026-11-09', n: 'Шпаклівка', tg: ['ремонт'] });
  // обмін валюти
  recs.push({ t: 'x', a: 412000, c: 'UAH', acc: 'privat', to: 'usd', a2: 10000, c2: 'USD', d: '2026-11-03', n: 'Купив долари' });
  // борги
  recs.push({ t: 'd', a: 100000, c: 'UAH', acc: 'cash', p: 'Андрій', dir: 'give', sub: 'lend', due: '2026-12-05', d: '2026-11-14', n: 'До зарплати' });
  recs.push({ t: 'd', a: 40000, c: 'UAH', acc: 'cash', p: 'Андрій', dir: 'take', sub: 'back_in', d: '2026-11-22', n: '' });
  recs.push({ t: 'd', a: 300000, c: 'UAH', acc: 'privat', p: 'Мама', dir: 'take', sub: 'borrow', d: '2026-10-02', n: 'На ремонт' });
  recs.push({ t: 'd', a: 100000, c: 'UAH', acc: 'privat', p: 'Мама', dir: 'give', sub: 'back_out', d: '2026-11-06', n: '' });
  recs.push({ t: 'd', a: 50000, c: 'UAH', acc: 'cash', p: 'Олег', dir: 'give', sub: 'lend', due: '2026-11-20', d: '2026-11-01', n: '' });
  // компенсації від роботи
  recs.push({ t: 'e', a: 25000, c: 'UAH', cat: '🚌 Транспорт', acc: 'cash', d: '2026-11-19', n: 'Таксі на об’єкт', w: 'wait' });
  recs.push({ t: 'e', a: 64000, c: 'UAH', cat: '📦 Інше', acc: 'privat', d: '2026-11-21', n: 'Патч-корди і конектори RJ45', w: 'wait' });
  recs.push({ t: 'e', a: 38000, c: 'UAH', cat: '📦 Інше', acc: 'privat', d: '2026-10-12', n: 'Кабель UTP', w: 'done' });
  recs.push({ t: 'i', a: 38000, c: 'UAH', cat: '💼 Компенсація', acc: 'privat', d: '2026-10-20', n: 'Компенсація за 1 витрат(и)', w: 'in' });

  let ca = Date.parse('2026-06-01T08:00:00');
  for (const r of recs) {
    ca += 1000;
    await S.saveRecord({ ...r, ca: Date.parse(r.d + 'T' + String(8 + Math.floor(rnd() * 13)).padStart(2, '0') + ':' + String(Math.floor(rnd() * 60)).padStart(2, '0') + ':00') });
  }

  // запис із фото чека і QR
  const c = document.createElement('canvas');
  c.width = 520; c.height = 820;
  const g = c.getContext('2d');
  g.fillStyle = '#fbfaf6'; g.fillRect(0, 0, 520, 820);
  g.fillStyle = '#1f1f1f'; g.font = 'bold 26px monospace'; g.textAlign = 'center';
  g.fillText('ТОВ «СІЛЬПО-ФУД»', 260, 60); g.font = '20px monospace'; g.fillText('м. Бровари, вул. Київська 1', 260, 92);
  g.textAlign = 'left'; g.font = '21px monospace';
  const lines = [['Молоко 2,5% 900г', '46.90'], ['Хліб Український', '32.50'], ['Сир твердий 200г', '119.90'], ['Яблука Голден 1,2кг', '62.40'],
    ['Курка філе 0,8кг', '183.20'], ['Кава мелена 250г', '189.00'], ['Вода 6л', '45.60']];
  lines.forEach(([a, b], i) => { g.fillText(a, 30, 160 + i * 44); g.textAlign = 'right'; g.fillText(b, 490, 160 + i * 44); g.textAlign = 'left'; });
  g.fillRect(30, 480, 460, 2); g.font = 'bold 26px monospace'; g.fillText('СУМА', 30, 525); g.textAlign = 'right'; g.fillText('679.50', 490, 525);
  g.textAlign = 'center'; g.font = '19px monospace'; g.fillText('ФІСКАЛЬНИЙ ЧЕК', 260, 590); g.fillText('№ 777   27.11.2026 19:30', 260, 620);
  for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) if ((i * 7 + j * 3) % 5 < 2) g.fillRect(200 + i * 15, 650 + j * 15, 15, 15);
  const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.92));
  const phId = await RC.uploadPhoto(new File([blob], 'receipt.jpg', { type: 'image/jpeg' }));
  await S.saveRecord({ t: 'e', a: 67950, c: 'UAH', cat: '🍔 Їжа', acc: 'privat', d: '2026-11-27', n: 'Сільпо — продукти на тиждень',
    ph: [phId], fisc: { fn: '3000123456', id: '777', time: '19:30', url: 'https://cabinet.tax.gov.ua/cashregs/check?mac=AB&date=20261127&time=1930&id=777&sm=679.50&fn=3000123456' },
    ca: Date.parse('2026-11-27T19:31:00') });
  return S.state.records.length;
}
"""
