import re, sqlite3, sys, time
from playwright.sync_api import sync_playwright, expect

URL = "http://127.0.0.1:5500/"
PW = "кіт ракета суп вітрило"
SHOTS = "/home/claude/e2e/shots"
errors = []

def shot(page, name):
    page.wait_for_timeout(250)
    page.screenshot(path=f"{SHOTS}/{name}.png")

def add(page, t, amount, cat, date=None, note=None, cur=None):
    page.click(".fab")
    page.wait_for_selector(".sheet.open")
    if t == "i":
        page.click(".sheet .seg.type button:has-text('Дохід')")
    page.fill(".amount-input", amount)
    if cur:
        page.select_option(".sheet select.currency", cur)
    page.click(f".sheet .chip:has-text('{cat}')")
    if date:
        page.fill(".sheet input[type=date]", date)
    if note:
        page.fill(".sheet input[placeholder^='Нотатка']", note)
    page.click(".sheet button[type=submit]")
    page.wait_for_selector(".sheet", state="detached")

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, locale="uk-UA",
                        timezone_id="Europe/Kiev")
    ctx.route(re.compile(r"https://telegram\.org/.*"), lambda r: r.fulfill(status=200, content_type="text/javascript", body=""))
    page = ctx.new_page()
    page.on("console", lambda m: m.type in ("error", "warning") and errors.append(f"{m.type}: {m.text}"))
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.add_init_script("Date.now = (() => { const o = Date.now; const d = new Date('2026-11-28T18:00:00+02:00').getTime() - o(); return () => o() + d; })();")
    page.goto(URL)

    # 1. Створення сейфу
    page.wait_for_selector("text=Новий сейф")
    shot(page, "01-setup")
    page.fill("input[autocomplete=new-password] >> nth=0", "short")
    page.fill("input[autocomplete=new-password] >> nth=1", "short")
    page.click("button[type=submit]")
    expect(page.locator(".toast")).to_contain_text("Мінімум 10")
    page.fill("input[autocomplete=new-password] >> nth=0", PW)
    page.fill("input[autocomplete=new-password] >> nth=1", PW)
    page.click("button[type=submit]")
    page.wait_for_selector(".code")
    code = page.inner_text(".code").strip()
    assert re.fullmatch(r"[0-9A-Z]{5}(-[0-9A-Z]{5}){4}", code), code
    shot(page, "02-recovery-code")
    assert page.is_disabled("text=Продовжити")
    page.check("#saved")
    page.click("text=Продовжити")
    page.wait_for_selector("text=За цей період записів немає")
    shot(page, "03-empty")

    # 2. Записи (сьогодні в тесті = 28.11.2026)
    add(page, "i", "32000", "Зарплата", "2026-11-05", "Листопад")
    add(page, "i", "4500", "Підробіток", "2026-11-18", "налаштування роутера")
    add(page, "e", "6000", "Житло", "2026-11-01")
    add(page, "e", "1 250,50", "Їжа", "2026-11-03", "АТБ")
    add(page, "e", "890", "Їжа", "2026-11-12", "Сільпо")
    add(page, "e", "450", "Транспорт", "2026-11-12")
    add(page, "e", "1800", "Комуналка", "2026-11-15", "світло + вода")
    add(page, "e", "320", "Кафе", "2026-11-22", "кава з видом")
    add(page, "e", "2100", "Розваги", "2026-11-26", "поїздка")
    add(page, "e", "12.99", "Підписки", "2026-11-10", "ChatGPT", cur="USD")
    add(page, "e", "7000", "Житло", "2026-10-01")
    add(page, "i", "30000", "Зарплата", "2026-10-05")
    add(page, "e", "950", "Їжа", "2026-11-28", "сьогодні")
    page.wait_for_timeout(300)
    page.evaluate("window.scrollTo(0,0)")
    shot(page, "04-month")
    txt = page.inner_text(".cards")
    assert "36 500" in txt.replace(" ", " ").replace("\xa0", " "), txt
    page.locator(".chart .bar").nth(11).click()  # 12 листопада
    cap = page.inner_text(".chart-caption")
    assert "12 листопада" in cap and "1 340" in cap.replace(" ", " ").replace("\xa0", " "), cap
    page.locator(".chart").scroll_into_view_if_needed()
    shot(page, "05-month-bar-selected")
    page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
    shot(page, "06-month-categories")

    page.evaluate("window.scrollTo(0,0)")
    page.click(".seg button:has-text('Квартал')")
    assert "IV квартал 2026" in page.inner_text(".period-label")
    shot(page, "07-quarter")
    page.click(".seg button:has-text('Тиждень')")
    assert "23–29 листопада 2026" in page.inner_text(".period-label")
    page.click("button[aria-label=Попередній]")
    assert "16–22 листопада" in page.inner_text(".period-label")
    page.click(".period-label")
    page.click(".seg button:has-text('Період')")
    page.fill(".custom-range input >> nth=0", "2026-10-01")
    page.dispatch_event(".custom-range input >> nth=0", "change")
    page.fill(".custom-range input >> nth=1", "2026-11-28")
    page.dispatch_event(".custom-range input >> nth=1", "change")
    shot(page, "08-custom")
    page.click(".seg button:has-text('Місяць')")
    page.click(".seg.type button:has-text('Доходи')")
    shot(page, "09-income")
    page.click(".chip:has-text('USD')")
    assert "12,99" in page.inner_text(".cards")
    page.click(".chip:has-text('UAH')")
    page.click(".seg.type button:has-text('Витрати')")

    # 3. Клік по категорії → історія з фільтром
    page.click(".cat-row:has-text('Їжа')")
    page.wait_for_selector(".filter-chip")
    assert page.locator(".tx").count() == 3
    shot(page, "10-history-filtered")
    page.click(".filter-chip button")
    assert page.locator(".tx").count() == 13
    page.fill(".search", "кава")
    assert page.locator(".tx").count() == 1
    page.fill(".search", "")
    shot(page, "11-history")

    # 4. Редагування і видалення
    page.click(".tx:has-text('сьогодні')")
    page.wait_for_selector(".sheet.open")
    shot(page, "12-edit")
    page.fill(".amount-input", "1000")
    page.click(".sheet button[type=submit]")
    page.wait_for_selector(".sheet", state="detached")
    assert "1 000" in page.inner_text(".day >> nth=0").replace(" ", " ").replace("\xa0", " ")
    page.on("dialog", lambda d: d.accept())
    page.click(".tx:has-text('кава з видом')")
    page.click(".sheet button:has-text('Видалити')")
    page.wait_for_selector(".sheet", state="detached")
    assert page.locator(".tx").count() == 12

    # 5. Налаштування
    page.click(".tab:has-text('Налаштування')")
    page.fill("input[placeholder^='Нова категорія'] >> nth=0", "🐶 Собака")
    page.click(".inline-form button >> nth=0")
    page.wait_for_selector(".chip:has-text('Собака')")
    page.select_option(".row select >> nth=1", "15")
    page.wait_for_timeout(400)
    shot(page, "13-settings")

    # 6. Блокування → невірний пароль → вірний
    page.click("text=Заблокувати зараз")
    page.wait_for_selector("text=Сейф заблоковано")
    shot(page, "14-locked")
    page.fill("input[type=password]", "wrong password 123")
    page.click("button[type=submit]")
    expect(page.locator(".toast")).to_contain_text("Невірний пароль")
    page.fill("input[type=password]", PW)
    page.click("button[type=submit]")
    page.wait_for_selector(".cards")
    page.click(".tab:has-text('Налаштування')")
    assert page.locator(".chip:has-text('Собака')").count() == 1, "settings not persisted"
    assert page.input_value(".row select >> nth=1") == "15"
    assert "12" in page.inner_text(".row:has-text('Записів у сейфі')")

    # 7. Зміна пароля
    page.click("text=Змінити пароль")
    page.fill(".sheet input >> nth=0", PW)
    page.fill(".sheet input >> nth=1", "новий пароль 2026")
    page.fill(".sheet input >> nth=2", "новий пароль 2026")
    page.click(".sheet button[type=submit]")
    page.wait_for_selector(".sheet", state="detached")
    page.click("text=Заблокувати зараз")
    page.fill("input[type=password]", "новий пароль 2026")
    page.click("button[type=submit]")
    page.wait_for_selector(".cards")

    # 8. Відновлення кодом
    page.click(".tab:has-text('Налаштування')")
    page.click("text=Заблокувати зараз")
    page.click("text=Забув пароль?")
    page.fill("input[autocapitalize=characters]", code.lower().replace("-", " "))
    page.fill("input[autocomplete=new-password] >> nth=0", "третій пароль тест")
    page.fill("input[autocomplete=new-password] >> nth=1", "третій пароль тест")
    shot(page, "15-recover")
    page.click("button[type=submit]")
    page.wait_for_selector(".cards")
    assert "Листопад 2026" in page.inner_text(".period-label")

    # 9. Експорт
    page.click(".tab:has-text('Налаштування')")
    page.click("text=Експорт у CSV")
    csv = page.input_value("textarea.csv")
    assert csv.count("\n") == 12 and "Сільпо" in csv, csv
    page.click(".sheet .icon-btn")

    # 10. Автоблокування через неактивність (15 хв)
    page.evaluate("""() => { const o = Date.now; Date.now = () => o() + 16*60*1000; document.dispatchEvent(new Event('visibilitychange')); }""")
    page.wait_for_selector("text=Сейф заблоковано", timeout=3000)

    # Темна тема
    ctx2 = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, color_scheme="dark")
    ctx2.route(re.compile(r"https://telegram\.org/.*"), lambda r: r.fulfill(status=200, content_type="text/javascript", body=""))
    p2 = ctx2.new_page()
    p2.goto(URL)
    p2.fill("input[type=password]", "третій пароль тест")
    p2.click("button[type=submit]")
    p2.wait_for_selector(".cards")
    p2.wait_for_timeout(300)
    p2.screenshot(path=f"{SHOTS}/16-dark.png")
    b.close()

# 11. Сервер не бачить відкритих даних
con = sqlite3.connect("/tmp/fv-e2e.db")
dump = "\n".join(con.iterdump())
for word in ["Зарплата", "Сільпо", "АТБ", "роутера", "UAH", "2026-11", "32000", "3200000", "Собака", PW]:
    assert word not in dump, f"plaintext leak: {word}"
n = con.execute("select count(*) from records").fetchone()[0]
print("records in DB:", n)
print("sample ct:", con.execute("select ct from records limit 1").fetchone()[0][:80], "...")
print("console errors:", errors or "none")
print("E2E OK")
