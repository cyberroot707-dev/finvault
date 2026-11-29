"""UX-тур: знімає всі екрани застосунку з реалістичними даними. Результат: tour/*.png + tour/manifest.json"""
import json
import os
import urllib.request

from playwright.sync_api import expect, sync_playwright

from common import PIN, PW, SEED_JS, TOKEN, URL, mono_item, new_context, pin

OUT = "/home/claude/e2e/tour"
os.makedirs(OUT, exist_ok=True)
manifest = []
errors = []


def snap(page, section, name, caption, full=False, wait=350):
    page.wait_for_timeout(wait)
    path = f"{OUT}/{name}.png"
    if full:  # закріплені елементи (меню, «+») на довгому знімку малюються посередині — ховаємо їх на мить
        page.evaluate("document.querySelectorAll('.tabbar,.fab').forEach(e => e.style.visibility = 'hidden')")
    page.screenshot(path=path, full_page=full)
    if full:
        page.evaluate("document.querySelectorAll('.tabbar,.fab').forEach(e => e.style.visibility = '')")
    manifest.append({"section": section, "name": name, "caption": caption, "path": path, "full": full})


def tab(page, name):
    page.click(f".tab:has-text('{name}')")
    page.wait_for_timeout(200)
    page.evaluate("window.scrollTo(0,0)")


def scroll_to(page, selector):
    page.locator(selector).first.evaluate("el => { el.scrollIntoView({ block: 'start' }); window.scrollBy(0, -14); }")


def close_sheet(page):
    n = page.locator(".sheet").count()
    page.locator(".sheet").last.locator(".sheet-head .icon-btn").click()
    expect(page.locator(".sheet")).to_have_count(n - 1)


def wait_toast_gone(page):
    expect(page.locator("#toast.show")).to_have_count(0, timeout=8000)


A, O, E, H, S, L, T, MN = ("1. Вхід і безпека", "2. Огляд і звіти", "3. Додавання записів", "4. Історія",
                           "5. Налаштування", "6. Екрани блокування", "7. Теми", "8. Монобанк")

mono = {"cors": True, "hook": None, "calls": []}
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = new_context(b, mono)
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)

    # ---------- Перший запуск ----------
    page.wait_for_selector("text=Новий сейф")
    snap(page, A, "a01-setup", "Перший запуск: пароль до сейфу (логін — твій Telegram)")
    page.fill("input[autocomplete=new-password] >> nth=0", PW)
    page.fill("input[autocomplete=new-password] >> nth=1", PW)
    page.click("button[type=submit]")
    page.wait_for_selector(".code")
    page.check("#saved")
    snap(page, A, "a02-recovery", "Код відновлення: показується один раз")
    page.click("text=Продовжити")
    page.wait_for_selector("text=Швидкий вхід")
    pin(page, PIN[:3])
    snap(page, A, "a03-pin-create", "Створення 6-значного PIN")
    pin(page, PIN[3:])
    pin(page, PIN)
    page.wait_for_selector(".quick-row", timeout=15000)
    snap(page, O, "o00-empty", "Перший екран, поки записів немає")

    # ---------- Демо-дані ----------
    n = page.evaluate(SEED_JS)
    print("seeded records:", n)
    page.evaluate("(async () => { const S = await import('/js/store.js'); S.nav.rerender(); })()")

    # ---------- Монобанк ----------
    tab(page, "Налаштування")
    page.click("text=Підключити Монобанк")
    page.wait_for_selector("input[placeholder='Токен з api.monobank.ua']")
    snap(page, MN, "m01-token", "Підключення: токен з api.monobank.ua")
    page.fill("input[placeholder='Токен з api.monobank.ua']", TOKEN)
    page.click(".sheet button[type=submit]")
    page.wait_for_selector(".sheet .check-row:has-text('9999')")
    page.uncheck(".sheet .check-row:has-text('9999') input")
    snap(page, MN, "m02-cards", "Вибір карток для обліку")
    page.click(".sheet button:has-text('Підключити')")
    page.wait_for_selector("text=Підтягнути останні 31 день", timeout=15000)
    snap(page, MN, "m03-done", "Готово: нові операції приходитимуть самі")
    page.click("text=Підтягнути останні 31 день")
    page.wait_for_selector(".banner", timeout=5000)
    snap(page, MN, "m04-sync", "Синхронізація історії (рядок стану)", wait=50)
    expect(page.locator("#toast")).to_contain_text("Додано з Моно", timeout=15000)
    # вебхук: нова операція з'являється сама
    item = mono_item(99, 0, "Кава з видом", 5814, -6500, 1839120)
    req = urllib.request.Request(mono["hook"], data=json.dumps({"type": "StatementItem", "data": {"account": "acc_black", "statementItem": item}}).encode(),
                                 headers={"Content-Type": "application/json"}, method="POST")
    urllib.request.urlopen(req).read()
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    expect(page.locator("#toast")).to_contain_text("З Монобанку", timeout=8000)
    snap(page, MN, "m05-webhook", "Операція з Моно прийшла сама (вебхук)", wait=100)
    scroll_to(page, ".section-title:has-text('Монобанк')")
    snap(page, MN, "m06-settings", "Налаштування Монобанку: синхронізація, правила")

    # ---------- Огляд ----------
    tab(page, "Огляд")
    wait_toast_gone(page)
    snap(page, O, "o01-overview", "Головний екран: швидкі кнопки, нагадування, рахунки, підсумки місяця")
    snap(page, O, "o02-overview-full", "Головний екран повністю (місяць)", full=True)
    scroll_to(page, ".chart")
    page.locator(".chart .bar").nth(26).click()
    snap(page, O, "o03-chart", "Графік: дотик на стовпчик показує суму дня")
    scroll_to(page, ".donut")
    snap(page, O, "o04-categories", "Категорії: кругова діаграма, частки, кількість")
    scroll_to(page, "text=Бюджети на місяць")
    snap(page, O, "o05-budgets", "Бюджети і динаміка за 6 місяців")
    page.evaluate("window.scrollTo(0,0)")
    page.click(".seg.kinds button:has-text('Тиждень')")
    snap(page, O, "o06-week", "Звіт за тиждень")
    page.click(".seg.kinds button:has-text('Квартал')")
    snap(page, O, "o07-quarter", "Звіт за квартал")
    page.click(".seg.kinds button:has-text('Період')")
    page.fill(".custom-range input >> nth=0", "2026-10-15")
    page.dispatch_event(".custom-range input >> nth=0", "change")
    snap(page, O, "o08-custom", "Свій період (з дати по дату)")
    page.click(".seg.kinds button:has-text('Місяць')")
    scroll_to(page, ".seg.type")
    page.click(".seg.type button:has-text('Доходи')")
    snap(page, O, "o09-income", "Доходи за категоріями")
    page.click(".seg.type button:has-text('Витрати')")
    page.evaluate("window.scrollTo(0,0)")
    page.click(".acc-chip:has-text('Готівка')")
    snap(page, O, "o10-account", "Фільтр за рахунком (Готівка)")
    page.click(".acc-chip:has-text('Готівка')")
    scroll_to(page, ".work-card")
    snap(page, O, "o11-work-debts", "«Робота винна» і борги: хто кому скільки")

    # ---------- Додавання ----------
    page.evaluate("window.scrollTo(0,0)")
    page.click(".quick:has-text('Попутка')")
    page.wait_for_selector(".toast-action")
    snap(page, E, "e01-quick", "Швидка кнопка «Попутка»: один дотик (+ Скасувати)", wait=150)
    page.click(".toast-action")
    wait_toast_gone(page)
    page.click(".fab")
    page.wait_for_selector(".sheet.open")
    snap(page, E, "e02-expense-empty", "Нова витрата: сума, категорії (найчастіші — першими)")
    page.evaluate("window.__qrText = 'https://cabinet.tax.gov.ua/cashregs/check?mac=AB&date=20261128&time=1415&id=901&sm=312.40&fn=3000654321'")
    page.click("text=🔳 QR чека")
    expect(page.locator(".amount-input")).to_have_value("312,40")
    page.click(".sheet .chip:has-text('Здоров')")
    page.click("text=Більше")
    page.check(".check-row:has-text('Компенсує робота') input")
    page.fill("input[placeholder='#поїздка #ремонт']", "#здоров'я")
    snap(page, E, "e03-expense-qr", "QR з чека: сума і дата підставились самі")
    page.locator(".sheet").evaluate("el => el.scrollTo(0, el.scrollHeight)")
    snap(page, E, "e04-expense-more", "«Більше»: людина, теги, компенсація від роботи")
    close_sheet(page)
    page.click(".fab")
    page.click(".seg.type4 button:has-text('Дохід')")
    page.fill(".amount-input", "2000")
    page.click(".sheet .chip:has-text('Від батьків')")
    snap(page, E, "e05-income", "Дохід: зарплата, підробіток, від батьків…")
    page.click(".seg.type4 button:has-text('Переказ')")
    page.fill(".amount-input", "4120")
    page.locator("xpath=//div[@class='field-label' and normalize-space(text())='Звідки']/following-sibling::*[1]").select_option(label="💳 Приват")
    page.locator("xpath=//div[@class='field-label' and normalize-space(text())='Куди']/following-sibling::*[1]").select_option(label="💵 Долари")
    page.fill("input[placeholder^='Скільки отримано']", "100")
    snap(page, E, "e06-transfer", "Переказ між рахунками (з обміном валют)")
    page.click(".seg.type4 button:has-text('Борг')")
    page.fill(".amount-input", "500")
    page.click(".sheet .chip:has-text('Андрій')")
    snap(page, E, "e07-debt", "Борг: позичив / мені позичили / повернули")
    close_sheet(page)
    q = page.locator(".quick:has-text('Кава')")
    q.dispatch_event("contextmenu")
    page.wait_for_selector(".sheet.open")
    snap(page, E, "e08-template", "Швидка кнопка / регулярний платіж (довгий дотик)")
    close_sheet(page)
    page.click(".work-card")
    page.wait_for_selector(".sheet.open")
    snap(page, E, "e09-work", "Компенсація від роботи: «Отримав компенсацію»")
    close_sheet(page)

    # ---------- Історія ----------
    tab(page, "Історія")
    snap(page, H, "h01-history", "Історія по днях: 🏦 Моно, 📎 фото, 🧾 чек, 💼 робота")
    page.click(".seg.src button:has-text('Монобанк')")
    snap(page, H, "h02-mono", "Тільки операції з Монобанку")
    page.click(".seg.src button:has-text('Усі')")
    page.fill(".search", "попутка")
    snap(page, H, "h03-search", "Пошук (категорія, нотатка, #тег, людина, сума)")
    page.fill(".search", "")
    page.click(".tx:has-text('Сільпо — продукти')")
    page.wait_for_selector(".thumb img[src^='blob:']", timeout=15000)
    page.locator(".sheet").evaluate("el => el.scrollTo(0, 300)")
    snap(page, H, "h04-record-receipt", "Запис із фото чека і фіскальним QR")
    page.click(".thumb")
    page.wait_for_selector(".photo-full[src^='blob:']")
    snap(page, H, "h05-photo", "Фото чека (розшифровується лише на телефоні)")
    close_sheet(page)
    close_sheet(page)
    tab(page, "Огляд")
    scroll_to(page, ".cat-row:has-text('Попутка')")
    page.click(".cat-row:has-text('Попутка')")
    snap(page, H, "h06-filtered", "Перехід з категорії: усі «Попутки» за місяць")

    # ---------- Налаштування ----------
    tab(page, "Налаштування")
    page.wait_for_selector(".mode-opt")
    snap(page, S, "s01-settings-full", "Налаштування повністю", full=True)
    snap(page, S, "s02-settings-top", "Тема, валюта, автоблокування, спосіб входу")
    scroll_to(page, ".section-title:has-text('Що показувати')")
    snap(page, S, "s03-visibility", "Що показувати: сховати непотрібні розділи")
    page.click(".list-row:has-text('Готівка')")
    page.wait_for_selector(".sheet.open")
    snap(page, S, "s04-account", "Рахунок: назва, валюта, початковий залишок, архів")
    close_sheet(page)
    page.click("text=Налаштувати бюджети")
    page.wait_for_selector(".sheet.open")
    snap(page, S, "s05-budgets", "Бюджети на місяць по категоріях")
    close_sheet(page)
    page.click(".chip-toggle:has-text('Від батьків')")
    page.wait_for_timeout(300)
    scroll_to(page, ".chip-toggle:has-text('🙈')")
    snap(page, S, "s06-categories", "Категорії: 🙈 схована, ✕ видалити, + нова")
    page.click(".chip-toggle:has-text('🙈')")
    page.click("text=Експорт у CSV")
    page.wait_for_selector("textarea.csv")
    snap(page, S, "s07-export", "Експорт у CSV (скопіювати або файл)")
    close_sheet(page)
    page.click("text=Змінити пароль")
    snap(page, S, "s08-password", "Зміна пароля (миттєва, записи не перешифровуються)")
    close_sheet(page)

    # ---------- Екрани блокування ----------
    page.click("text=Заблокувати зараз")
    page.wait_for_selector(".pin-pad")
    snap(page, L, "l01-pin", "Вхід за PIN")
    pin(page, "135790")
    expect(page.locator(".pin-msg")).to_contain_text("Залишилось спроб", timeout=8000)
    snap(page, L, "l02-pin-wrong", "Невірний PIN: 5 спроб, далі — тільки пароль")
    pin(page, PIN)
    page.wait_for_selector(".quick-row", timeout=15000)
    tab(page, "Налаштування")
    page.click(".mode-opt:has-text('Відбиток')")
    page.fill(".sheet input[type=password]", PW)
    page.click(".sheet button[type=submit]")
    expect(page.locator("#toast")).to_contain_text("відбиток", timeout=10000)
    page.evaluate("window.__bioOk = false")
    page.click("text=Заблокувати зараз")
    expect(page.locator(".auth .hint")).to_contain_text("Скасовано", timeout=8000)
    snap(page, L, "l03-bio", "Вхід відбитком / Face ID")
    page.evaluate("window.__bioOk = true")
    page.click("text=Увійти відбитком")
    page.wait_for_selector(".quick-row", timeout=15000)
    tab(page, "Налаштування")
    page.click(".mode-opt:has-text('Без додаткового входу')")
    page.wait_for_selector("text=Зрозуміло, увімкнути")
    snap(page, L, "l04-auto-warning", "Режим «без входу»: чесне попередження")
    page.click("text=Зрозуміло, увімкнути")
    page.fill(".sheet input[type=password]", PW)
    page.click(".sheet button[type=submit]")
    expect(page.locator("#toast")).to_contain_text("Автовхід", timeout=10000)
    page.click("text=Заблокувати зараз")
    page.wait_for_selector("button:has-text('Відкрити')")
    snap(page, L, "l05-auto-locked", "Автовхід після ручного блокування: один дотик")
    page.click("button:has-text('Відкрити')")
    page.wait_for_selector(".quick-row", timeout=15000)
    tab(page, "Налаштування")
    page.click(".mode-opt:has-text('Тільки пароль')")
    expect(page.locator("#toast")).to_contain_text("лише паролем", timeout=8000)
    page.click("text=Заблокувати зараз")
    page.wait_for_selector("input[type=password]")
    snap(page, L, "l06-password", "Вхід паролем (запасний варіант завжди є)")
    page.click("text=Забув пароль?")
    snap(page, L, "l07-recovery", "Відновлення доступу кодом")
    page.click("text=← Назад")
    page.fill("input[type=password]", PW)
    page.click("button[type=submit]")
    page.wait_for_selector(".quick-row", timeout=15000)

    # ---------- Теми ----------
    for theme, label in [("dark", "Темна тема"), ("light", "Світла тема"), ("black", "Чорна тема (за замовчуванням)")]:
        tab(page, "Налаштування")
        page.locator(".row:has-text('Тема') select").select_option(theme)
        tab(page, "Огляд")
        wait_toast_gone(page)
        snap(page, T, f"t-{theme}", label)

    b.close()

json.dump(manifest, open(f"{OUT}/manifest.json", "w"), ensure_ascii=False, indent=1)
print("shots:", len(manifest), "| page errors:", errors or "none")
