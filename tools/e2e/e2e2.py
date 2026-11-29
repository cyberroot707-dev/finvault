"""E2E v2: PIN, швидкі кнопки, типи записів, чеки, компенсації, регулярні платежі, бюджети, Монобанк (напряму і через сервер)."""
import json
import re
import sqlite3
import sys
import urllib.request

from PIL import Image
from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, "/home/claude/e2e")
import fake_mono  # noqa: E402

URL = "http://127.0.0.1:5500/"
PW = "кіт ракета суп вітрило"
PIN = "482913"
TOKEN = "uTestToken_" + "A" * 33
SHOTS = "/home/claude/e2e/shots2"
errors = []
hook = {}
mode = {"cors": True}
direct_calls = []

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
    BackButton: { isVisible: false, show() { this.isVisible = true; }, hide() { this.isVisible = false; }, onClick(fn) { window.__back = fn; } },
    HapticFeedback: { notificationOccurred() {}, impactOccurred() {} },
    showConfirm(msg, cb) { setTimeout(() => cb(true), 10); },
    showScanQrPopup(p, cb) { setTimeout(() => cb(window.__qrText || ''), 30); },
    closeScanQrPopup() {}, onEvent() {}, offEvent() {},
    openLink(u) { window.__opened.push(u); },
    SecureStorage: store('tgsec_'), DeviceStorage: store('tgdev_'),
    setBottomBarColor() {},
    BiometricManager: {
      isInited: false, isBiometricAvailable: true, biometricType: 'finger', isAccessRequested: false, isAccessGranted: false,
      isBiometricTokenSaved: !!localStorage.getItem('tgbio_token'), deviceId: 'dev1',
      init(cb) { this.isInited = true; setTimeout(() => cb && cb(), 10); return this; },
      requestAccess(p, cb) { this.isAccessRequested = true; this.isAccessGranted = true; setTimeout(() => cb && cb(true), 10); return this; },
      authenticate(p, cb) { const ok = window.__bioOk !== false; const t = localStorage.getItem('tgbio_token') || '';
        setTimeout(() => cb && cb(ok, ok ? t : undefined), 20); return this; },
      updateBiometricToken(t, cb) { if (t) localStorage.setItem('tgbio_token', t); else localStorage.removeItem('tgbio_token');
        this.isBiometricTokenSaved = !!t; setTimeout(() => cb && cb(true), 10); return this; },
      openSettings() {},
    },
  }};
})();
"""


def mono_route(route):
    req = route.request
    if not mode["cors"]:
        return route.abort()
    cors = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "X-Token, Content-Type",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS"}
    if req.method == "OPTIONS":
        return route.fulfill(status=204, headers=cors)
    path = req.url.split("api.monobank.ua")[1]
    direct_calls.append((req.method, path, req.headers.get("x-token")))
    if path == "/personal/client-info":
        body = {"name": "Руслан", "accounts": fake_mono.ACCOUNTS, "jars": []}
    elif path == "/personal/webhook":
        hook["url"] = json.loads(req.post_data)["webHookUrl"]
        body = {}
    elif path.startswith("/personal/statement/acc_black/"):
        body = fake_mono.STATEMENT
    else:
        body = []
    route.fulfill(status=200, headers={**cors, "Content-Type": "application/json"}, body=json.dumps(body))


def shot(page, name):
    page.wait_for_timeout(300)
    page.screenshot(path=f"{SHOTS}/{name}.png")


def norm(t):
    return t.replace(" ", " ").replace("\xa0", " ")


def pin(page, digits):
    for d in digits:
        page.click(f".pin-key:text-is('{d}')")
    page.wait_for_timeout(150)


def fab(page):
    page.click(".fab")
    page.wait_for_selector(".sheet.open")


def save(page):
    page.click(".sheet button[type=submit]")
    page.wait_for_selector(".sheet", state="detached")


def sel_after_label(page, label):
    return page.locator(f"xpath=//div[@class='field-label' and normalize-space(text())='{label}']/following-sibling::*[1]")


def toast_has(page, text):
    expect(page.locator("#toast")).to_contain_text(text, timeout=8000)


Image.new("RGB", (2400, 3200), (240, 235, 220)).save("/home/claude/e2e/receipt.jpg", quality=90)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, locale="uk-UA", timezone_id="Europe/Kiev")
    ctx.route(re.compile(r"https://telegram\.org/.*"), lambda r: r.fulfill(status=200, content_type="text/javascript", body=""))
    ctx.route(re.compile(r"https://api\.monobank\.ua/.*"), mono_route)
    ctx.add_init_script(FAKE_TG)
    page = ctx.new_page()
    page.on("console", lambda m: m.type == "error" and errors.append(f"console: {m.text}"))
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.goto(URL)

    # ---------- 1. Сейф + PIN ----------
    page.wait_for_selector("text=Новий сейф")
    page.fill("input[autocomplete=new-password] >> nth=0", PW)
    page.fill("input[autocomplete=new-password] >> nth=1", PW)
    page.click("button[type=submit]")
    page.wait_for_selector(".code")
    code = re.sub(r"\s", "", page.inner_text(".code"))
    assert re.fullmatch(r"[0-9A-Z]{5}(-[0-9A-Z]{5}){4}", code), code
    page.check("#saved")
    page.click("text=Продовжити")
    page.wait_for_selector("text=Швидкий вхід")
    pin(page, "111111")
    expect(page.locator(".pin-msg")).to_contain_text("Занадто простий")
    pin(page, PIN)
    expect(page.locator(".pin-title")).to_have_text("Повтори PIN")
    shot(page, "01-pin-create")
    pin(page, "482914")
    expect(page.locator(".pin-msg")).to_contain_text("не збігся")
    pin(page, PIN)
    pin(page, PIN)
    page.wait_for_selector(".quick-row", timeout=15000)
    assert page.evaluate("!!localStorage.getItem('tgsec_fv_pin_v1')"), "PIN secret not in SecureStorage"

    # ---------- 2. Швидка кнопка «Попутка» + скасування ----------
    page.click(".quick:has-text('Попутка')")
    toast_has(page, "Попутка")
    page.wait_for_timeout(300)
    page.click(".quick:has-text('Попутка')")
    page.wait_for_selector(".toast-action")
    page.click(".toast-action")
    toast_has(page, "Скасовано")
    page.wait_for_timeout(300)
    assert page.evaluate("window.__fv.state.records.length") == 1

    # ---------- 3. Витрата з QR-чеком, фото і тегом ----------
    fab(page)
    page.evaluate("window.__qrText = 'https://cabinet.tax.gov.ua/cashregs/check?mac=ABC&date=20261127&time=193012&id=777&sm=245.50&fn=3000123456'")
    page.click("text=🔳 QR чека")
    expect(page.locator(".amount-input")).to_have_value("245,50")
    expect(page.locator(".sheet input[type=date]")).to_have_value("2026-11-27")
    expect(page.locator(".fisc")).to_contain_text("№777")
    page.click(".sheet .chip:has-text('Їжа')")
    page.set_input_files(".sheet input[type=file]", "/home/claude/e2e/receipt.jpg")
    page.wait_for_selector(".thumb img[src^='blob:']", timeout=15000)
    page.click("text=Більше")
    page.fill("input[placeholder='#поїздка #ремонт']", "#поїздка")
    shot(page, "02-editor-receipt")
    page.click(".fisc .link")
    assert page.evaluate("window.__opened[0]").startswith("https://cabinet.tax.gov.ua/")
    save(page)

    # ---------- 4. Робоча витрата (компенсація) ----------
    fab(page)
    page.fill(".amount-input", "250")
    page.click(".sheet .chip:has-text('Транспорт')")
    page.click("text=Більше")
    page.check(".check-row:has-text('Компенсує робота') input")
    save(page)

    # ---------- 5. Переказ Готівка → Приват ----------
    fab(page)
    page.click(".seg.type4 button:has-text('Переказ')")
    page.fill(".amount-input", "500")
    sel_after_label(page, "Куди").select_option(label="💳 Приват")
    save(page)

    # ---------- 6. Борги ----------
    fab(page)
    page.click(".seg.type4 button:has-text('Борг')")
    page.fill(".amount-input", "1000")
    page.fill("input[placeholder^='Імʼя']", "Андрій")
    page.fill(".sheet input[type=date] >> nth=0", "2026-12-05")
    shot(page, "03-editor-debt")
    save(page)
    fab(page)
    page.click(".seg.type4 button:has-text('Борг')")
    page.click(".seg.grid2 button:has-text('Мені повернули')")
    page.fill(".amount-input", "400")
    page.click(".sheet .chip:has-text('Андрій')")
    save(page)

    # ---------- 7. Дохід від батьків ----------
    fab(page)
    page.click(".seg.type4 button:has-text('Дохід')")
    page.fill(".amount-input", "2000")
    page.click(".sheet .chip:has-text('Від батьків')")
    save(page)

    page.evaluate("window.scrollTo(0,0)")
    expect(page.locator(".work-card")).to_contain_text("250")
    debts = norm(page.inner_text(".card:has-text('Борги')"))
    assert "Андрій" in debts and "винен тобі 600" in debts, debts
    cards = norm(page.inner_text(".cards"))
    assert "2 000" in cards and "305,50" in cards, cards  # 60 + 245,50 (робоча витрата не рахується)
    shot(page, "04-overview")
    assert "null" not in page.inner_text("main"), "null rendered on overview"

    # ---------- 8. Компенсація від роботи ----------
    page.click(".work-card")
    page.wait_for_selector(".sheet.open")
    shot(page, "05-work-sheet")
    page.click("text=Отримав компенсацію")
    page.wait_for_selector(".sheet", state="detached")
    expect(page.locator(".work-card")).to_have_count(0)
    assert "2 000" in norm(page.inner_text(".cards"))  # компенсація не стала «доходом»

    # ---------- 9. Регулярний платіж ----------
    page.click(".tab:has-text('Налаштування')")
    page.click(".card:has(.list-row:has-text('Попутка')) >> text=＋ Додати")
    page.fill("input[placeholder='Напр. 🚗 Попутка']", "🏠 Оренда")
    page.fill("input[placeholder^='Сума (можна']", "6000")
    page.click(".sheet .chip:has-text('Житло')")
    page.uncheck(".check-row:has-text('Кнопка на головному') input")
    day = page.evaluate("new Date().getDate()")
    sel_after_label(page, "🔁 Нагадувати щомісяця").select_option(str(min(day, 28)))
    save(page)
    page.click(".tab:has-text('Огляд')")
    page.wait_for_selector(".reminders")
    shot(page, "06-reminder")
    page.click(".reminders button:has-text('Внести')")
    toast_has(page, "Оренда внесено")
    expect(page.locator(".reminders")).to_have_count(0)

    # ---------- 10. Бюджети ----------
    page.click(".tab:has-text('Налаштування')")
    page.click("text=Налаштувати бюджети")
    page.fill("input[aria-label='🍔 Їжа']", "200")
    page.fill("input[aria-label='🏠 Житло']", "7000")
    save(page)
    page.click(".tab:has-text('Огляд')")
    page.wait_for_selector("text=Бюджети на місяць")
    page.locator("text=Бюджети на місяць").scroll_into_view_if_needed()
    shot(page, "07-budgets")
    assert "Перевищено" in page.inner_text(".card:has-text('Бюджети на місяць')")

    # ---------- 11. Фільтр за рахунком ----------
    page.evaluate("window.scrollTo(0,0)")
    page.click(".acc-chip:has-text('Готівка')")
    expect(page.locator(".stat.wide .stat-label")).to_contain_text("Готівка")
    page.click(".acc-chip:has-text('Готівка')")

    # ---------- 12. Монобанк напряму ----------
    page.click(".tab:has-text('Налаштування')")
    page.click("text=Підключити Монобанк")
    page.fill("input[placeholder='Токен з api.monobank.ua']", TOKEN)
    page.click(".sheet button[type=submit]")
    page.wait_for_selector(".sheet .check-row:has-text('9999')")
    page.uncheck(".sheet .check-row:has-text('9999') input")
    shot(page, "08-mono-accounts")
    page.click(".sheet button:has-text('Підключити')")
    page.wait_for_selector("text=Підтягнути останні 31 день", timeout=15000)
    assert hook["url"].startswith("http://127.0.0.1:8787/api/mono/hook/"), hook
    page.click("text=Підтягнути останні 31 день")
    toast_has(page, "Додано з Моно: 3")
    assert all(t == TOKEN for _, _, t in direct_calls)

    # вебхук: Монобанк надсилає нову операцію на сервер
    item = {"id": "wh1", "time": fake_mono.NOW - 60, "description": "Кава тут", "mcc": 5814, "amount": -6500,
            "currencyCode": 980, "balance": 1228000, "hold": False}
    urllib.request.urlopen(urllib.request.Request(hook["url"], method="GET")).read()
    req = urllib.request.Request(hook["url"], data=json.dumps({"type": "StatementItem", "data": {"account": "acc_black", "statementItem": item}}).encode(),
                                 headers={"Content-Type": "application/json"}, method="POST")
    assert urllib.request.urlopen(req).status == 200
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    toast_has(page, "З Монобанку: +1")

    page.click(".tab:has-text('Історія')")
    page.click(".seg.src button:has-text('Монобанк')")
    expect(page.locator(".tx")).to_have_count(4)
    shot(page, "09-history-mono")
    page.click(".tx:has-text('Кава тут')")
    page.click(".sheet .chip:has-text('Розваги')")
    page.check(".check-row:has-text('Запам’ятати') input")
    save(page)
    page.click(".seg.src button:has-text('Усі')")
    shot(page, "10-history-all")

    # ---------- 13. Блокування → PIN ----------
    page.click(".tab:has-text('Налаштування')")
    expect(page.locator(".row:has-text('Правила категорій')")).to_contain_text("1")
    shot(page, "11-settings")
    assert "null" not in page.inner_text("main"), "null rendered in settings"
    page.click("text=Заблокувати зараз")
    page.wait_for_selector(".pin-pad")
    pin(page, "111222")
    expect(page.locator(".pin-msg")).to_contain_text("Залишилось спроб: 4", timeout=8000)
    shot(page, "12-pin-wrong")
    pin(page, PIN)
    page.wait_for_selector(".quick-row", timeout=15000)
    assert page.evaluate("window.__fv.state.records.filter(r => r.src === 'mono').length") == 4

    # ---------- 14. Перепідключення Моно через сервер (CORS заблоковано) ----------
    page.click(".tab:has-text('Налаштування')")
    page.click("text=Відключити Монобанк")
    toast_has(page, "Монобанк відключено")
    mode["cors"] = False
    page.click("text=Підключити Монобанк")
    page.fill("input[placeholder='Токен з api.monobank.ua']", TOKEN)
    page.click(".sheet button[type=submit]")
    page.wait_for_selector("text=Підключити через сервер")
    shot(page, "13-mono-proxy-consent")
    page.click("text=Підключити через сервер")
    page.wait_for_selector(".sheet .check-row:has-text('1234')")
    page.uncheck(".sheet .check-row:has-text('9999') input")
    page.click(".sheet button:has-text('Підключити')")
    page.wait_for_selector("text=Не треба", timeout=15000)
    page.click("text=Не треба")
    log = json.loads(urllib.request.urlopen("http://127.0.0.1:8070/__log").read())
    hooks = [x for x in log if x[0] == "POST" and x[1] == "/personal/webhook"]
    assert hooks and "/api/mono/hook/" in hooks[-1][2]["webHookUrl"], log
    assert page.evaluate("window.__fv.state.settings.mono.via") == "proxy"

    # ---------- 15. 5 невірних PIN → скидання → пароль ----------
    page.click("text=Заблокувати зараз")
    page.wait_for_selector(".pin-pad")
    for k in range(5):
        pin(page, "135790")
        page.wait_for_timeout(700)
    page.wait_for_selector("text=PIN скинуто", timeout=8000)
    assert not page.evaluate("localStorage.getItem('tgsec_fv_pin_v1')")
    page.fill("input[type=password]", PW)
    page.click("button[type=submit]")
    page.wait_for_selector("text=Швидкий вхід", timeout=15000)
    page.click("button.link:text-is('Пізніше')")
    page.wait_for_selector(".quick-row")

    # ---------- 16. Експорт ----------
    page.click(".tab:has-text('Налаштування')")
    page.click("text=Експорт у CSV")
    csv = page.input_value("textarea.csv")
    for word in ["переказ", "борг", "Від батьків", "поїздка", "компенсація", "monobank", "Оренда"]:
        assert word in csv, (word, csv)
    page.click(".sheet .icon-btn")

    # ---------- 17. Тема: чорна за замовчуванням, перемикання, діє ще до входу ----------
    assert page.evaluate("getComputedStyle(document.body).backgroundColor") == "rgb(0, 0, 0)"
    page.locator(".row:has-text('Тема') select").select_option("light")
    page.wait_for_timeout(300)
    assert page.evaluate("document.documentElement.className") == "theme-light"
    assert page.evaluate("getComputedStyle(document.body).backgroundColor") == "rgb(241, 242, 246)"
    page.reload()
    page.wait_for_selector("input[type=password]")
    assert page.evaluate("document.documentElement.className") == "theme-light", "тема не діє на екрані входу"
    shot(page, "15-light-lock")
    page.fill("input[type=password]", PW)
    page.click("button[type=submit]")
    page.wait_for_selector(".quick-row", timeout=15000)  # PIN більше не пропонує («Пізніше» запам'ятовано)
    page.click(".tab:has-text('Налаштування')")
    page.locator(".row:has-text('Тема') select").select_option("black")
    page.wait_for_timeout(300)
    assert page.evaluate("getComputedStyle(document.body).backgroundColor") == "rgb(0, 0, 0)"

    # ---------- 18. Вхід відбитком ----------
    page.wait_for_selector(".mode-opt:has-text('Відбиток')")
    shot(page, "16-login-modes")
    page.click(".mode-opt:has-text('Відбиток')")
    page.fill(".sheet input[type=password]", PW)
    page.click(".sheet button[type=submit]")
    toast_has(page, "відбиток увімкнено")
    assert page.evaluate("!!localStorage.getItem('tgbio_token')")
    slot = json.loads(page.evaluate("localStorage.getItem('tgsec_fv_pin_v1')"))
    assert slot["mode"] == "bio" and "secret" not in slot, slot
    page.click("text=Заблокувати зараз")
    page.wait_for_selector(".quick-row", timeout=15000)  # відбиток спрацював автоматично
    page.evaluate("window.__bioOk = false")
    page.click(".tab:has-text('Налаштування')")
    page.click("text=Заблокувати зараз")
    expect(page.locator(".auth .hint")).to_contain_text("Скасовано", timeout=8000)
    shot(page, "17-bio-lock")
    page.evaluate("window.__bioOk = true")
    page.click("text=Увійти відбитком")
    page.wait_for_selector(".quick-row", timeout=15000)

    # ---------- 19. Без додаткового входу ----------
    page.click(".tab:has-text('Налаштування')")
    page.click(".mode-opt:has-text('Без додаткового входу')")
    page.wait_for_selector("text=Зрозуміло, увімкнути")
    shot(page, "18-auto-warning")
    page.click("text=Зрозуміло, увімкнути")
    page.fill(".sheet input[type=password]", PW)
    page.click(".sheet button[type=submit]")
    toast_has(page, "Автовхід")
    assert not page.evaluate("localStorage.getItem('tgbio_token')"), "старий ключ біометрії не прибрано"
    page.reload()
    page.wait_for_selector(".quick-row", timeout=15000)  # відкрилось без жодного вводу
    page.click(".tab:has-text('Налаштування')")
    page.click("text=Заблокувати зараз")
    page.click("button:has-text('Відкрити')")
    page.wait_for_selector(".quick-row", timeout=15000)

    # ---------- 20. Тільки пароль ----------
    page.click(".tab:has-text('Налаштування')")
    page.click(".mode-opt:has-text('Тільки пароль')")
    toast_has(page, "лише паролем")
    page.click("text=Заблокувати зараз")
    page.fill("input[type=password]", PW)
    page.click("button[type=submit]")
    page.wait_for_selector(".quick-row", timeout=15000)  # без пропозиції PIN

    # ---------- 21. Сховати розділи ----------
    page.click(".tab:has-text('Налаштування')")
    page.uncheck(".toggle-row:has-text('Борги') input")
    page.uncheck(".toggle-row:has-text('Перекази') input")
    page.locator(".toggle-row:has-text('Борги')").scroll_into_view_if_needed()
    shot(page, "19-visibility")
    page.wait_for_timeout(400)
    page.click(".tab:has-text('Огляд')")
    expect(page.locator(".card:has-text('🤝 Борги')")).to_have_count(0)
    fab(page)
    types = page.locator(".seg.type4 button").all_inner_texts()
    assert types == ["Витрата", "Дохід"], types
    page.click(".sheet .icon-btn")

    # ---------- 22. Сховати категорію ----------
    page.click(".tab:has-text('Налаштування')")
    page.click(".chip-toggle:has-text('Від батьків')")
    expect(page.locator(".chip-toggle:has-text('🙈')")).to_have_count(1)
    page.click(".tab:has-text('Огляд')")
    fab(page)
    page.click(".seg.type4 button:has-text('Дохід')")
    expect(page.locator(".sheet .chip:has-text('Від батьків')")).to_have_count(0)
    shot(page, "20-editor-hidden")
    page.click(".sheet .icon-btn")
    # повертаємо все як було
    page.click(".tab:has-text('Налаштування')")
    page.check(".toggle-row:has-text('Борги') input")
    page.check(".toggle-row:has-text('Перекази') input")
    page.wait_for_timeout(400)

    # ---------- Підсумковий екран (чорна тема) ----------
    page.click(".tab:has-text('Огляд')")
    page.evaluate("window.scrollTo(0,0)")
    shot(page, "14-dark")
    assert "null" not in page.inner_text("main")
    b.close()

import base64
con = sqlite3.connect("/tmp/fv-e2e2.db")
pcon = sqlite3.connect("/tmp/fv-e2e2-photos.db")
dump = "\n".join(str(row) for t in ["vaults", "records", "pins", "mono", "inbox"] for row in con.execute(f"select * from {t}"))
blobs = b"".join(base64.b64decode(r[0]) for r in pcon.execute("select data from photos"))
assert all(r[0].startswith("RlYx") for r in pcon.execute("select data from photos")), "фото не у форматі FV1"
for word in ["Сільпо", "Кава тут", "Андрій", "Оренда", "поїздка", "Попутка", "Від батьків", "24550", "245.50", "245,50",
             TOKEN, PW, "3000123456", "cabinet.tax.gov.ua", "acc_black"]:
    assert word not in dump, f"plaintext leak: {word}"
assert b"\xff\xd8\xff" not in blobs, "JPEG stored unencrypted"
print("records:", con.execute("select count(*) from records").fetchone()[0],
      "| photos:", pcon.execute("select count(*), sum(size) from photos").fetchone(),
      "| pins:", con.execute("select count(*) from pins").fetchone()[0],
      "| inbox left:", con.execute("select count(*) from inbox").fetchone()[0])
print("errors:", errors or "none")
print("E2E v2 OK")
