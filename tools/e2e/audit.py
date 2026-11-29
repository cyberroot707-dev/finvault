"""Аудит кнопок: кожен елемент керування на кожному екрані + очікуваний результат. Не зупиняється на першій помилці."""
import json
import re
import sqlite3
import traceback
import urllib.request

from playwright.sync_api import expect, sync_playwright

from common import PIN, PW, SEED_JS, TOKEN, URL, mono_item, new_context, pin

DB = "/tmp/fv-audit.db"
PHOTOS_DB = "/tmp/fv-audit-photos.db"
results = []
page_errors = []
console_errors = []
state = {"pw": PW, "code": None}
CURRENT = {"section": ""}


def section(name):
    CURRENT["section"] = name


ERRLOG = open("/home/claude/e2e/audit-errors.txt", "w")


def clear_toast():
    page.evaluate("(() => { const t = document.getElementById('toast'); if (t) { t.className = 'toast'; t.textContent = ''; } })()")


def check(name, fn):
    try:
        clear_toast()
        fn()
        results.append((CURRENT["section"], name, True, ""))
    except Exception as e:  # noqa: BLE001
        msg = str(e).split("\n")[0][:160]
        results.append((CURRENT["section"], name, False, msg))
        ERRLOG.write(f"=== {name}\n{str(e)[:1500]}\n{traceback.format_exc()[-800:]}\n")
        ERRLOG.flush()
        try:
            page.screenshot(path=f"/home/claude/e2e/audit-fail-{len(results)}.png")
        except Exception:  # noqa: BLE001
            pass
        recover()


NULL_JS = """() => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n;
  while ((n = w.nextNode())) { const t = n.textContent.trim(); if (t === 'null' || t === 'undefined' || t === 'NaN' || t === '[object Object]') return t; }
  return null; }"""


def bad_text():
    """Службовий текст на екрані (append(null), undefined, NaN) — ознака помилки верстки."""
    return page.evaluate(NULL_JS)


def db_count(sql):
    con = sqlite3.connect(PHOTOS_DB if " photos" in sql else DB)
    try:
        return con.execute(sql).fetchone()[0]
    finally:
        con.close()


def nrec():
    return page.evaluate("window.__fv.state.records.length")


def sheets():
    return page.locator(".sheet").count()


def close_sheets():
    for _ in range(8):
        if not sheets():
            return
        try:
            page.locator(".sheet").last.locator(".sheet-head .icon-btn").click(timeout=3000)
        except Exception:  # noqa: BLE001
            page.wait_for_timeout(500)  # аркуш міг закритися сам (збереження завершилось)
        page.wait_for_timeout(120)


def recover():
    """Після провалу: закрити аркуші, вийти з будь-якого екрана входу, перейти на Огляд."""
    try:
        page.evaluate("window.__bioOk = true; window.__confirmAnswer = true")
        close_sheets()
        for _ in range(5):
            if page.locator(".tabbar").count():
                break
            title = page.locator(".auth h1").inner_text() if page.locator(".auth h1").count() else ""
            if title == "Відновлення":
                page.click("button.link:text-is('← Назад')")
            elif page.locator(".pin-pad").count():
                pin(page, PIN)
            elif page.locator(".auth input[type=password]").count():
                page.fill(".auth input[type=password]", state["pw"])
                page.click(".auth button[type=submit]")
            elif page.locator(".auth button.btn.primary").count():
                page.click(".auth button.btn.primary")
            page.wait_for_timeout(1500)
        page.wait_for_selector(".tabbar", timeout=10000)
        go("Огляд")
    except Exception as e:  # noqa: BLE001
        ERRLOG.write(f"!!! recover failed: {str(e)[:300]}\n")


def go(tab):
    close_sheets()
    page.click(f".tab:has-text('{tab}')")
    page.wait_for_timeout(150)
    page.evaluate("window.scrollTo(0,0)")


def toast(text, timeout=8000):
    expect(page.locator("#toast")).to_contain_text(text, timeout=timeout)


def toast_gone():
    expect(page.locator("#toast.show")).to_have_count(0, timeout=8000)


def fab(t=None):
    page.click(".fab")
    page.wait_for_selector(".sheet.open")
    if t:
        page.click(f".seg.type4 button:has-text('{t}')")


def save():
    clear_toast()
    page.locator(".sheet").last.locator("button[type=submit]").click()


def after_label(label):
    return page.locator(f"xpath=//div[@class='field-label' and normalize-space(text())='{label}']/following-sibling::*[1]")


def unlock_any():
    if page.locator(".pin-pad").count():
        pin(page, PIN)
    page.wait_for_selector(".tabbar", timeout=15000)


mono = {"cors": True, "hook": None, "calls": []}
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = new_context(browser, mono, accept_downloads=True)
    page = ctx.new_page()
    page.set_default_timeout(8000)
    page.on("pageerror", lambda e: page_errors.append(str(e)))
    page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" and "Failed to load resource" not in m.text else None)
    page.goto(URL)

    # =================== 1. Перший запуск ===================
    section("1. Перший запуск")
    page.wait_for_selector("text=Новий сейф")

    def setup_short():
        page.fill("input[autocomplete=new-password] >> nth=0", "short")
        page.fill("input[autocomplete=new-password] >> nth=1", "short")
        page.click("button[type=submit]")
        toast("Мінімум 10")
    check("«Створити сейф»: короткий пароль відхиляється", setup_short)

    def setup_mismatch():
        page.fill("input[autocomplete=new-password] >> nth=0", PW)
        page.fill("input[autocomplete=new-password] >> nth=1", PW + "x")
        page.click("button[type=submit]")
        toast("не збігаються")
    check("«Створити сейф»: різні паролі відхиляються", setup_mismatch)

    def setup_ok():
        page.fill("input[autocomplete=new-password] >> nth=1", PW)
        page.click("button[type=submit]")
        page.wait_for_selector(".code")
        state["code"] = re.sub(r"\s", "", page.inner_text(".code"))
        assert re.fullmatch(r"[0-9A-Z]{5}(-[0-9A-Z]{5}){4}", state["code"])
    check("«Створити сейф»: створює сейф і показує код відновлення", setup_ok)

    def recovery_copy():
        page.click("text=Скопіювати")
        toast("Скопійовано")
        assert re.sub(r"\s", "", page.evaluate("navigator.clipboard.readText()")) == state["code"]
    check("Код відновлення: «Скопіювати» кладе код у буфер", recovery_copy)

    def continue_disabled():
        assert page.is_disabled("text=Продовжити")
        page.check("#saved")
        assert page.is_enabled("text=Продовжити")
        page.click("text=Продовжити")
        page.wait_for_selector("text=Швидкий вхід")
    check("«Продовжити» неактивна, доки не поставиш галочку", continue_disabled)

    def pad_digits_and_delete():
        pin(page, "12")
        assert page.locator(".pin-dots .dot.on").count() == 2
        page.click(".pin-key.del")
        assert page.locator(".pin-dots .dot.on").count() == 1
        page.click(".pin-key.del")
    check("Клавіатура PIN: цифри заповнюють крапки, ⌫ стирає", pad_digits_and_delete)

    def pad_weak():
        pin(page, "123456")
        expect(page.locator(".pin-msg")).to_contain_text("Занадто простий")
    check("PIN: занадто простий (123456) відхиляється", pad_weak)

    def pad_mismatch():
        pin(page, PIN)
        expect(page.locator(".pin-title")).to_have_text("Повтори PIN")
        pin(page, "482914")
        expect(page.locator(".pin-msg")).to_contain_text("не збігся")
    check("PIN: повтор, що не збігся, відхиляється", pad_mismatch)

    def pad_ok():
        pin(page, PIN)
        pin(page, PIN)
        page.wait_for_selector(".tabbar", timeout=15000)
        assert db_count("select count(*) from pins") == 1
    check("PIN: створюється, слот з'являється на сервері", pad_ok)

    page.evaluate(SEED_JS)
    page.evaluate("(async () => { const S = await import('/js/store.js'); S.nav.rerender(); })()")
    page.wait_for_timeout(500)

    # =================== 2. Каркас ===================
    section("2. Каркас і навігація")

    def tabs():
        go("Історія")
        expect(page.locator(".search")).to_be_visible()
        go("Налаштування")
        expect(page.locator(".mode-opt").first).to_be_visible()
        go("Огляд")
        expect(page.locator(".quick-row")).to_be_visible()
    check("Вкладки Огляд / Історія / Налаштування перемикають екрани", tabs)

    def fab_tabs():
        go("Огляд")
        fab()
        expect(page.locator(".seg.type4 button.on")).to_have_text("Витрата")
        close_sheets()
        go("Історія")
        fab()
        close_sheets()
        go("Налаштування")
        expect(page.locator(".fab")).to_have_count(0)
    check("Кнопка «+» на Огляді й в Історії, немає в Налаштуваннях", fab_tabs)

    def back_button():
        go("Огляд")
        fab()
        assert page.evaluate("Telegram.WebApp.BackButton.isVisible")
        page.evaluate("window.__back()")
        expect(page.locator(".sheet")).to_have_count(0)
        assert not page.evaluate("Telegram.WebApp.BackButton.isVisible")
    check("Кнопка «Назад» Telegram закриває вікно", back_button)

    def escape():
        fab()
        page.keyboard.press("Escape")
        expect(page.locator(".sheet")).to_have_count(0)
    check("Escape закриває вікно (на ПК)", escape)

    # =================== 3. Огляд ===================
    section("3. Огляд")

    def quick_add_undo():
        go("Огляд")
        n0 = nrec()
        page.click(".quick:has-text('Попутка')")
        toast("Попутка")
        assert nrec() == n0 + 1
        page.click(".toast-action")
        toast("Скасовано")
        page.wait_for_timeout(300)
        assert nrec() == n0
    check("Швидка кнопка: додає одним дотиком; «Скасувати» прибирає", quick_add_undo)

    def quick_long():
        page.locator(".quick:has-text('Кава')").dispatch_event("contextmenu")
        page.wait_for_selector(".sheet.open")
        expect(page.locator("input[placeholder='Напр. 🚗 Попутка']")).to_have_value("☕ Кава")
        close_sheets()
    check("Довгий дотик на швидкій кнопці відкриває її редагування", quick_long)

    def quick_plus():
        page.click(".quick.add")
        expect(page.locator(".sheet h2")).to_have_text("Нова швидка кнопка")
        close_sheets()
    check("«＋» у швидких кнопках відкриває нову кнопку", quick_plus)

    def reminder_add():
        n0 = nrec()
        page.click(".reminders button:has-text('Внести')")
        toast("внесено")
        expect(page.locator(".reminders")).to_have_count(0)
        assert nrec() == n0 + 1
    check("Регулярний платіж: «Внести» додає запис і ховає нагадування", reminder_add)

    def reminder_skip():
        page.evaluate("""(async () => { const S = await import('/js/store.js');
          S.state.settings.templates.find(t => t.id === 'tpl_net').last = '2026-10'; S.nav.rerender(); })()""")
        page.wait_for_selector(".reminders")
        n0 = nrec()
        page.click(".reminders button:has-text('Пропустити')")
        expect(page.locator(".reminders")).to_have_count(0)
        assert nrec() == n0
    check("Регулярний платіж: «Пропустити» ховає без запису", reminder_skip)

    def acc_filter():
        page.click(".acc-chip:has-text('Готівка')")
        expect(page.locator(".stat.wide .stat-label")).to_contain_text("Готівка")
        page.click(".acc-chip:has-text('Готівка')")
        expect(page.locator(".stat.wide .stat-label")).to_have_text("Баланс")
        page.click(".acc-chip:has-text('Приват')")
        page.click(".acc-chip:has-text('Усі рахунки')")
        expect(page.locator(".stat.wide .stat-label")).to_have_text("Баланс")
    check("Чіпи рахунків: фільтр вмикається / вимикається / «Усі рахунки»", acc_filter)

    def kinds():
        for k, label in [("Тиждень", r"листопада 2026"), ("Квартал", r"IV квартал 2026"), ("Рік", r"^2026$"), ("Місяць", r"Листопад 2026")]:
            page.click(f".seg.kinds button:has-text('{k}')")
            expect(page.locator(".period-label")).to_have_text(re.compile(label))
        page.click(".seg.kinds button:has-text('Період')")
        expect(page.locator(".custom-range input")).to_have_count(2)
        page.fill(".custom-range input >> nth=0", "2026-10-01")
        page.dispatch_event(".custom-range input >> nth=0", "change")
        expect(page.locator(".custom-range input >> nth=0")).to_have_value("2026-10-01")
        page.click(".seg.kinds button:has-text('Місяць')")
    check("Періоди: тиждень / місяць / квартал / рік / свій період", kinds)

    def nav_arrows():
        page.click("button[aria-label=Попередній]")
        expect(page.locator(".period-label")).to_have_text("Жовтень 2026")
        page.click("button[aria-label=Наступний]")
        page.click("button[aria-label=Наступний]")
        expect(page.locator(".period-label")).to_have_text("Грудень 2026")
        page.click(".period-label")
        expect(page.locator(".period-label")).to_have_text("Листопад 2026")
    check("‹ › гортають періоди; дотик на назву — до поточного", nav_arrows)

    def empty_add():
        page.click("button[aria-label=Наступний]")
        page.click(".card.empty button:has-text('Додати запис')")
        page.wait_for_selector(".sheet.open")
        close_sheets()
        page.click(".period-label")
    check("Порожній період: «Додати запис» відкриває редактор", empty_add)

    def type_toggle():
        page.click(".seg.type button:has-text('Доходи')")
        expect(page.locator(".card-title:has-text('Доходи за категоріями')")).to_be_visible()
        page.click(".seg.type button:has-text('Витрати')")
        expect(page.locator(".card-title:has-text('Витрати за категоріями')")).to_be_visible()
    check("Перемикач Витрати / Доходи", type_toggle)

    def chart_bar():
        page.locator(".chart .bar").nth(4).click()
        expect(page.locator(".chart-caption")).to_contain_text("5 листопада")
        page.locator(".chart .bar").nth(4).click()
        expect(page.locator(".chart-caption")).to_contain_text("Натисни")
    check("Стовпчик графіка: дотик показує суму, повторний — ховає", chart_bar)

    def cat_row():
        page.click(".cat-row:has-text('Попутка')")
        expect(page.locator(".filter-chip")).to_contain_text("Попутка")
        n_f = page.locator(".tx").count()
        page.click(".filter-chip button")
        expect(page.locator(".filter-chip")).to_have_count(0)
        assert page.locator(".tx").count() > n_f
    check("Рядок категорії → історія з фільтром; ✕ знімає фільтр", cat_row)

    def debts_row():
        go("Огляд")
        page.click(".card:has-text('🤝 Борги') .list-row:has-text('Андрій')")
        expect(page.locator(".filter-chip")).to_contain_text("Андрій")
        assert page.locator(".tx").count() == 2
    check("Рядок боргу → історія операцій з цією людиною", debts_row)

    def debts_add():
        go("Огляд")
        page.click("text=＋ Записати борг")
        expect(page.locator(".seg.type4 button.on")).to_have_text("Борг")
        close_sheets()
    check("«＋ Записати борг» відкриває редактор боргу", debts_add)

    def tags_chip():
        go("Огляд")
        page.click(".card:has-text('🏷 Теги') .chip:has-text('#ремонт')")
        expect(page.locator(".filter-chip")).to_contain_text("#ремонт")
        assert page.locator(".tx").count() == 2
    check("Тег на Огляді → історія з цим тегом", tags_chip)

    def work_sheet():
        go("Огляд")
        page.click(".work-card")
        page.wait_for_selector(".sheet.open")
        page.locator(".sheet .check-row input").nth(1).uncheck()
        expect(page.locator(".sheet .card .row b")).to_have_text(re.compile(r"^250"))
        page.click("text=Отримав компенсацію")
        toast("Компенсацію записано")
        expect(page.locator(".work-card")).to_contain_text("1 витрат")
    check("«Робота винна»: вибір витрат, сума, «Отримав компенсацію»", work_sheet)

    def budgets_card():
        page.locator("text=Бюджети на місяць").scroll_into_view_if_needed()
        expect(page.locator(".budget-row")).to_have_count(4)
    check("Картка бюджетів показує прогрес", budgets_card)

    # =================== 4. Редактор ===================
    section("4. Редактор записів")

    def ed_types():
        go("Огляд")
        fab()
        expect(page.locator(".sheet .chips .chip").first).to_be_visible()
        page.click(".seg.type4 button:has-text('Переказ')")
        expect(after_label("Звідки")).to_be_visible()
        page.click(".seg.type4 button:has-text('Борг')")
        expect(page.locator("input[placeholder^='Імʼя']")).to_be_visible()
        page.click(".seg.type4 button:has-text('Дохід')")
        expect(page.locator(".sheet .chip:has-text('Зарплата')")).to_be_visible()
        close_sheets()
    check("Типи: Витрата / Дохід / Переказ / Борг міняють поля", ed_types)

    def ed_validation():
        fab()
        save()
        toast("Введи суму")
        page.fill(".amount-input", "12,5,6")
        save()
        toast("Введи суму")
        page.fill(".amount-input", "100")
        save()
        toast("Обери категорію")
        page.click(".seg.type4 button:has-text('Переказ')")
        after_label("Куди").select_option(label="💵 Готівка")
        save()
        toast("різні рахунки")
        after_label("Куди").select_option(label="💵 Долари")
        save()
        toast("Скільки отримано")
        page.click(".seg.type4 button:has-text('Борг')")
        save()
        toast("Вкажи, хто")
        close_sheets()
    check("Перевірки: сума, категорія, різні рахунки, валюта отримання, людина", ed_validation)

    def ed_save_expense():
        fab()
        page.fill(".amount-input", "1 234,56")
        page.click(".sheet .chip:has-text('Одяг')")
        expect(page.locator(".sheet .chip.on")).to_have_text("👕 Одяг")
        after_label("Рахунок").select_option(label="💳 А-Банк")
        page.fill(".sheet input[type=date]", "2026-11-20")
        page.fill("input[placeholder='Необовʼязково']", "Зимові черевики")
        save()
        toast("Витрату додано")
        r = page.evaluate("window.__fv.state.records.find(r => r.n === 'Зимові черевики')")
        assert (r["a"], r["cat"], r["acc"], r["d"], r["c"]) == (123456, "👕 Одяг", "abank", "2026-11-20", "UAH"), r
    check("Збереження витрати: сума «1 234,56», категорія, рахунок, дата, нотатка", ed_save_expense)

    def ed_currency_by_account():
        fab()
        after_label("Рахунок").select_option(label="💵 Долари")
        expect(page.locator(".sheet select.currency")).to_have_value("USD")
        page.fill(".amount-input", "15")
        page.click(".sheet .chip:has-text('Підписки')")
        save()
        toast("Витрату додано")
        go("Огляд")
        page.click(".chips.center .chip:has-text('USD')")
        expect(page.locator(".cards")).to_contain_text("$")
        page.click(".chips.center .chip:has-text('UAH')")
    check("Вибір рахунку в доларах ставить валюту USD; перемикач валют на Огляді", ed_currency_by_account)

    def ed_photo():
        before = db_count("select count(*) from photos")
        fab()
        page.set_input_files(".sheet input[type=file]", "/home/claude/e2e/receipt.jpg")
        page.wait_for_selector(".thumb img[src^='blob:']", timeout=15000)
        assert db_count("select count(*) from photos") == before + 1
        page.click(".thumb")
        page.wait_for_selector(".photo-full[src^='blob:']")
        page.click("text=Прибрати фото")
        expect(page.locator(".thumb")).to_have_count(0)
        close_sheets()
        page.wait_for_timeout(500)
        assert db_count("select count(*) from photos") == before, "фото не видалилось після закриття без збереження"
    check("Фото чека: додати, переглянути, прибрати; без збереження — видаляється з сервера", ed_photo)

    def ed_comments():
        fab()
        page.fill(".amount-input", "42")
        page.click(".sheet .chip:has-text('Кафе')")
        page.click("text=💬 Додати коментар")
        box = page.locator(".sheet textarea[aria-label='Коментар']")
        expect(box).to_be_focused()
        box.fill("Бізнес-ланч з колегами\nрахунок ділили на трьох")
        page.set_input_files(".sheet input[type=file]", "/home/claude/e2e/receipt.jpg")
        page.wait_for_selector(".thumb img[src^='blob:']", timeout=15000)
        expect(box).to_have_value("Бізнес-ланч з колегами\nрахунок ділили на трьох")  # перемальовка не губить текст
        page.click(".thumb")
        page.fill(".sheet textarea[aria-label='Підпис до фото']", "чек з ресторану Пузата")
        page.click(".sheet button:text-is('Готово')")
        expect(page.locator(".thumb .thumb-cm")).to_have_count(1)
        save()
        toast("Витрату додано")
        r = page.evaluate("window.__fv.state.records.find(r => r.cm && r.cm.startsWith('Бізнес-ланч'))")
        assert r and len(r["ph"]) == 1 and r["phn"] == {r["ph"][0]: "чек з ресторану Пузата"}, r
        con = sqlite3.connect(DB)
        cts = " ".join(x[0] for x in con.execute("select ct from records"))
        con.close()
        assert "Бізнес" not in cts and "Пузата" not in cts, "коментар видно на сервері"
        go("Історія")
        page.fill(".search", "пузата")
        expect(page.locator(".tx")).to_have_count(1)
        expect(page.locator(".tx .tx-cm")).to_contain_text("💬 Бізнес-ланч з колегами…")
        page.click(".tx")
        expect(page.locator(".sheet textarea[aria-label='Коментар']")).to_have_value("Бізнес-ланч з колегами\nрахунок ділили на трьох")
        page.click(".thumb")
        cap = page.locator(".sheet textarea[aria-label='Підпис до фото']")
        expect(cap).to_have_value("чек з ресторану Пузата")
        cap.fill("")
        page.click(".sheet button:text-is('Готово')")
        expect(page.locator(".thumb .thumb-cm")).to_have_count(0)
        page.fill(".sheet textarea[aria-label='Коментар']", "")
        save()
        toast("Збережено")
        r2 = page.evaluate(f"window.__fv.state.records.find(r => r.id === '{r['id']}')")
        assert "cm" not in r2 or not r2["cm"], r2
        assert not r2.get("phn"), r2
        page.fill(".search", "")
        go("Налаштування")
        expect(page.locator(".row:has-text('Місце під фото')")).to_contain_text("/ 480 МБ")  # локальний користувач — адмін, йому доступна вся база
        assert not bad_text(), bad_text()
        go("Огляд")
    check("Коментар до запису і підпис до фото: зберігаються зашифровано, шукаються, прибираються", ed_comments)

    def ed_qr():
        fab()
        page.evaluate("window.__qrText = 'просто текст'")
        page.click("text=🔳 QR чека")
        toast("Це не QR")
        page.evaluate("window.__qrText = 'https://cabinet.tax.gov.ua/cashregs/check?mac=AB&date=20261126&time=0915&id=55&sm=99.90&fn=3000111222'")
        page.click("text=🔳 QR чека")
        expect(page.locator(".amount-input")).to_have_value("99,90")
        expect(page.locator(".sheet input[type=date]")).to_have_value("2026-11-26")
        page.click(".fisc .link")
        assert page.evaluate("window.__opened.slice(-1)[0]").startswith("https://cabinet.tax.gov.ua/")
        page.click(".fisc-row .chip-x")
        expect(page.locator(".fisc")).to_have_count(0)
        close_sheets()
    check("QR чека: чужий QR відхиляється; свій — сума, дата, «Перевірити в ДПС», ✕", ed_qr)

    def ed_more():
        fab()
        page.click("text=Більше")
        page.fill("input[placeholder='Кому / з ким']", "Колега")
        page.click(".sheet .chip.small:has-text('#поїздка')")
        expect(page.locator("input[placeholder='#поїздка #ремонт']")).to_have_value("#поїздка")
        page.check(".check-row:has-text('Компенсує робота') input")
        page.click(".seg.small button:has-text('Компенсовано')")
        expect(page.locator(".seg.small button.on")).to_contain_text("Компенсовано")
        page.click(".seg.small button:has-text('Чекаю')")
        page.fill(".amount-input", "77")
        page.click(".sheet .chip:has-text('Кафе')")
        save()
        toast("Витрату додано")
        r = page.evaluate("window.__fv.state.records.find(r => r.p === 'Колега')")
        assert (r["tg"], r["w"]) == (["поїздка"], "wait"), r
    check("«Більше»: людина, тег-підказка, компенсація зі статусом", ed_more)

    def ed_template():
        go("Огляд")
        fab()
        page.fill(".amount-input", "45")
        page.click(".sheet .chip:has-text('Транспорт')")
        page.click("text=⭐ Зробити швидкою кнопкою")
        expect(page.locator("input[placeholder='Напр. 🚗 Попутка']")).to_have_value("🚌 Транспорт")
        page.fill("input[placeholder='Напр. 🚗 Попутка']", "🚇 Метро")
        save()
        toast("Збережено")
        close_sheets()
        expect(page.locator(".quick:has-text('Метро')")).to_be_visible()
    check("«⭐ Зробити швидкою кнопкою» створює нову кнопку", ed_template)

    def ed_edit_delete():
        go("Історія")
        page.fill(".search", "Зимові черевики")
        page.click(".tx:has-text('Зимові черевики')")
        expect(page.locator(".sheet h2")).to_have_text("Редагувати")
        page.fill(".amount-input", "1500")
        save()
        toast("Збережено")
        assert page.evaluate("window.__fv.state.records.find(r => r.n === 'Зимові черевики').a") == 150000
        page.click(".tx:has-text('Зимові черевики')")
        n0 = nrec()
        page.click(".sheet button:has-text('Видалити')")
        toast("Видалено")
        assert nrec() == n0 - 1
    check("Редагування і видалення запису", ed_edit_delete)

    def ed_debt_subs():
        go("Огляд")
        fab("Борг")
        # Олег винен 500 (я позичив) — закриваємо підтипом «Мені повернули», він останній у циклі
        for sub, due in [("Я позичив", True), ("Мені позичили", True), ("Я повернув", False), ("Мені повернули", False)]:
            page.click(f".seg.grid2 button:has-text('{sub}')")
            expect(page.locator(".seg.grid2 button.on")).to_have_text(sub)
            expect(page.locator("text=Повернути до")).to_have_count(1 if due else 0)
        page.click(".sheet .chip.small:text-is('Олег')")
        expect(page.locator("input[placeholder^='Імʼя']")).to_have_value("Олег")
        page.fill(".amount-input", "500")
        save()
        toast("Борг записано")
        go("Огляд")
        expect(page.locator(".card:has-text('🤝 Борги') .list-row:has-text('Олег')")).to_have_count(0)  # повернув 500 з 500
    check("Борг: 4 підтипи, термін лише для позик, підказки людей; борг Олега закрито", ed_debt_subs)

    def ed_transfer_fx():
        fab("Переказ")
        page.fill(".amount-input", "4100")
        after_label("Звідки").select_option(label="💳 Приват")
        after_label("Куди").select_option(label="💵 Долари")
        page.fill("input[placeholder^='Скільки отримано']", "100")
        save()
        toast("Переказ записано")
        r = page.evaluate("window.__fv.state.records.filter(r => r.t === 'x' && r.c2 === 'USD').slice(-1)[0]")
        assert (r["a"], r["a2"], r["c2"]) == (410000, 10000, "USD"), r
    check("Переказ з обміном валют (грн → $)", ed_transfer_fx)

    # =================== 5. Історія ===================
    section("5. Історія")

    def hist_search():
        go("Історія")
        all_n = page.locator(".tx").count()
        page.fill(".search", "#ремонт")
        expect(page.locator(".tx")).to_have_count(2)
        page.fill(".search", "")
        assert page.locator(".tx").count() == all_n
    check("Пошук (зокрема за #тегом) і очищення", hist_search)

    def hist_more():
        go("Історія")
        n1 = page.locator(".tx").count()
        assert n1 == 150, n1
        page.click("text=Показати ще")
        assert page.locator(".tx").count() > 150
    check("«Показати ще» довантажує записи", hist_more)

    def hist_open():
        go("Історія")
        page.locator(".tx").first.click()
        expect(page.locator(".sheet h2")).to_have_text("Редагувати")
        close_sheets()
    check("Дотик на запис відкриває його", hist_open)

    # =================== 6. Монобанк ===================
    section("6. Монобанк")

    def mono_bad_token():
        go("Налаштування")
        page.click("text=Підключити Монобанк")
        page.fill("input[placeholder='Токен з api.monobank.ua']", "abc")
        page.click(".sheet button[type=submit]")
        toast("не токен")
    check("Підключення: невірний токен відхиляється", mono_bad_token)

    def mono_link():
        page.click(".sheet button:has-text('Відкрити api.monobank.ua')")
        assert page.evaluate("window.__opened.slice(-1)[0]") == "https://api.monobank.ua/"
    check("«Відкрити api.monobank.ua» відкриває сайт", mono_link)

    def mono_connect():
        page.fill("input[placeholder='Токен з api.monobank.ua']", TOKEN)
        page.click(".sheet button[type=submit]")
        page.wait_for_selector(".sheet .check-row:has-text('9999')")
        page.uncheck(".sheet .check-row:has-text('9999') input")
        page.uncheck(".sheet .check-row:has-text('1234') input")
        page.click(".sheet button:has-text('Підключити')")
        toast("хоча б одну")
        page.check(".sheet .check-row:has-text('1234') input")
        page.click(".sheet button:has-text('Підключити')")
        page.wait_for_selector("text=Підтягнути останні 31 день", timeout=15000)
        assert mono["hook"] and db_count("select count(*) from mono") == 1
    check("Підключення: вибір карток (без вибору — помилка), вебхук на сервері", mono_connect)

    def mono_no_history():
        page.click("text=Не треба")
        expect(page.locator(".sheet")).to_have_count(0)
    check("«Не треба» закриває без історії", mono_no_history)

    def mono_sync():
        page.evaluate("window.__monoRateMs = 50")  # у тесті не чекаємо хвилину між запитами
        n0 = nrec()
        page.click("text=Синхронізувати зараз")
        toast("Додано з Моно: 7", timeout=15000)
        assert nrec() == n0 + 7
        page.click("text=Синхронізувати зараз")
        toast("Нових операцій немає", timeout=15000)
    check("«Синхронізувати зараз»: імпорт 7 операцій, повторно — без дублів", mono_sync)

    def mono_webhook():
        item = mono_item(77, 0, "Кава тут", 5814, -6500, 1839120)
        req = urllib.request.Request(mono["hook"], data=json.dumps({"type": "StatementItem", "data": {"account": "acc_black", "statementItem": item}}).encode(),
                                     headers={"Content-Type": "application/json"}, method="POST")
        urllib.request.urlopen(req).read()
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        toast("З Монобанку: +1")
    check("Вебхук: нова операція з'являється сама", mono_webhook)

    def mono_rule():
        go("Історія")
        page.click(".seg.src button:has-text('Монобанк')")
        expect(page.locator(".tx")).to_have_count(8)
        page.click(".tx:has-text('Кава тут')")
        page.click(".sheet .chip:has-text('Розваги')")
        page.check(".check-row:has-text('Запам’ятати') input")
        save()
        toast("Збережено")
        page.click(".seg.src button:has-text('Вручну')")
        assert page.locator(".tx .badges:has-text('🏦')").count() == 0
        page.click(".seg.src button:has-text('Усі')")
        go("Налаштування")
        expect(page.locator(".row:has-text('Правила категорій')")).to_contain_text("1")
        page.click(".row:has-text('Правила категорій') button:has-text('очистити')")
        expect(page.locator(".row:has-text('Правила категорій')")).to_contain_text("0")
    check("Фільтр «Монобанк / Вручну», «Запам’ятати категорію», «очистити» правила", mono_rule)

    def mono_disconnect():
        go("Налаштування")
        page.click("text=Відключити Монобанк")
        toast("Монобанк відключено")
        expect(page.locator("text=Підключити Монобанк")).to_be_visible()
        assert db_count("select count(*) from mono") == 0
    check("«Відключити Монобанк» (імпортовані записи лишаються)", mono_disconnect)

    # =================== 7. Налаштування ===================
    section("7. Налаштування")

    def set_theme():
        go("Налаштування")
        for t in ["dark", "light", "tg", "black"]:
            page.locator(".row:has-text('Тема') select").select_option(t)
            page.wait_for_timeout(150)
            cls = page.evaluate("document.documentElement.className")
            assert cls == ("" if t == "tg" else f"theme-{t}"), (t, cls)
    check("Тема: темна / світла / як у Telegram / чорна", set_theme)

    def set_selects():
        page.locator(".row:has-text('Основна валюта') select").select_option("USD")
        page.locator(".row:has-text('Автоблокування') select").select_option("15")
        page.locator(".row:has-text('Рахунок за замовчуванням') select").select_option(label="💳 Приват")
        page.wait_for_timeout(400)
        st = page.evaluate("window.__fv.state.settings")
        assert (st["currency"], st["lockMinutes"], st["defaultAcc"]) == ("USD", 15, "privat"), st
        fab_ok = True
        go("Огляд")
        fab()
        assert after_label("Рахунок").input_value() == "privat"
        close_sheets()
        go("Налаштування")
        page.locator(".row:has-text('Основна валюта') select").select_option("UAH")
        page.locator(".row:has-text('Автоблокування') select").select_option("5")
        page.locator(".row:has-text('Рахунок за замовчуванням') select").select_option(label="💵 Готівка")
        assert fab_ok
    check("Валюта, автоблокування, рахунок за замовчуванням (новий запис бере його)", set_selects)

    def visibility():
        go("Налаштування")
        checks_map = [
            ("Швидкі кнопки", lambda: expect(page.locator(".quick-row")).to_have_count(0)),
            ("Рахунки на головному", lambda: expect(page.locator(".acc-chip:has-text('Усі рахунки')")).to_have_count(0)),
            ("Борги", lambda: expect(page.locator(".card:has-text('🤝 Борги')")).to_have_count(0)),
            ("Компенсації від роботи", lambda: expect(page.locator(".work-card")).to_have_count(0)),
            ("Бюджети", lambda: expect(page.locator("text=Бюджети на місяць")).to_have_count(0)),
            ("Теги", lambda: expect(page.locator(".card:has-text('🏷 Теги')")).to_have_count(0)),
            ("Динаміка за 6 місяців", lambda: expect(page.locator("text=Динаміка за 6 місяців")).to_have_count(0)),
        ]
        for label, _ in checks_map:
            page.uncheck(f".toggle-row:has-text('{label}') input")
        page.uncheck(".toggle-row:has-text('Перекази') input")
        page.wait_for_timeout(400)
        go("Огляд")
        for _, fn in checks_map:
            fn()
        fab()
        assert page.locator(".seg.type4 button").all_inner_texts() == ["Витрата", "Дохід"]
        page.click("text=Більше")
        expect(page.locator("input[placeholder='#поїздка #ремонт']")).to_have_count(0)
        expect(page.locator(".check-row:has-text('Компенсує робота')")).to_have_count(0)
        close_sheets()
        go("Налаштування")
        for label, _ in checks_map:
            page.check(f".toggle-row:has-text('{label}') input")
        page.check(".toggle-row:has-text('Перекази') input")
        page.wait_for_timeout(400)
        go("Огляд")
        expect(page.locator(".quick-row")).to_be_visible()
        expect(page.locator(".acc-row")).to_be_visible()
    check("«Що показувати»: кожен з 8 перемикачів ховає свій розділ і повертає його", visibility)

    def accounts():
        go("Налаштування")
        page.click("text=＋ Додати рахунок")
        page.fill("input[placeholder^='Напр. 💳']", "🏦 Скарбничка")
        page.fill(".sheet input[placeholder='0']", "-250")
        save()
        expect(page.locator(".list-row:has-text('Скарбничка')")).to_contain_text("−250")
        page.click(".list-row:has-text('Скарбничка')")
        page.fill("input[placeholder^='Напр. 💳']", "🏦 Скарбничка 2")
        save()
        expect(page.locator(".list-row:has-text('Скарбничка 2')")).to_be_visible()
        page.click(".list-row:has-text('Скарбничка 2')")
        page.click(".sheet button:has-text('Сховати в архів')")
        expect(page.locator(".list-row:has-text('Скарбничка 2')")).to_contain_text("(архів)")
        page.click(".list-row:has-text('Скарбничка 2')")
        page.click(".sheet button:has-text('Повернути з архіву')")
        expect(page.locator(".list-row:has-text('Скарбничка 2')")).not_to_contain_text("(архів)")
        page.click(".list-row:has-text('Скарбничка 2')")
        page.click(".sheet button:has-text('Видалити')")
        expect(page.locator(".list-row:has-text('Скарбничка')")).to_have_count(0)
    check("Рахунки: додати (з мінусовим залишком), перейменувати, архів, повернути, видалити", accounts)

    def templates():
        go("Налаштування")
        page.click(".list-row:has-text('Метро')")
        page.fill("input[placeholder^='Сума (можна']", "8")
        save()
        toast("Збережено")
        expect(page.locator(".list-row:has-text('Метро')")).to_contain_text("8")
        page.click(".list-row:has-text('Метро')")
        page.click("text=Видалити шаблон")
        expect(page.locator(".list-row:has-text('Метро')")).to_have_count(0)
        page.click(".card:has(.list-row:has-text('Попутка')) >> text=＋ Додати")
        expect(page.locator(".sheet h2")).to_have_text("Нова швидка кнопка")
        save()
        toast("Обери категорію")
        close_sheets()
    check("Швидкі кнопки: змінити суму, видалити, нова (з перевіркою)", templates)

    def recurring():
        go("Налаштування")
        page.click(".card:has(.list-row:has-text('Попутка')) >> text=＋ Додати")
        page.fill("input[placeholder='Напр. 🚗 Попутка']", "🏋️ Спортзал")
        page.click(".sheet .chip:has-text('Здоров')")
        after_label("🔁 Нагадувати щомісяця").select_option("1")
        page.uncheck(".sheet .check-row:has-text('Кнопка на головному') input")
        save()
        toast("потрібна сума")
        page.fill("input[placeholder^='Сума (можна']", "700")
        save()
        toast("Збережено")
        go("Огляд")
        expect(page.locator(".reminders")).to_contain_text("Спортзал")
        expect(page.locator(".reminders")).to_contain_text("щомісяця з 1-го")
        expect(page.locator(".quick:has-text('Спортзал')")).to_have_count(0)
        n0 = nrec()
        page.click(".reminders .row:has-text('Спортзал') button:has-text('Внести')")
        toast("Спортзал внесено")
        assert nrec() == n0 + 1
        r = page.evaluate("window.__fv.state.records.slice(-1)[0]")
        assert (r["a"], r["cat"], r["d"]) == (70000, "💊 Здоров'я", "2026-11-01"), r
    check("Регулярний платіж: без суми не зберігається; нагадування «з 1-го», «Внести» датою 1-го", recurring)

    def budgets():
        go("Налаштування")
        page.click("text=Налаштувати бюджети")
        page.fill("input[aria-label='☕ Кафе']", "")
        page.fill("input[aria-label='👕 Одяг']", "3000")
        save()
        toast("Бюджети збережено")
        b = page.evaluate("window.__fv.state.settings.budgets")
        assert "☕ Кафе" not in b and b["👕 Одяг"] == 300000, b
    check("Бюджети: додати й прибрати ліміт", budgets)

    def categories():
        go("Налаштування")
        page.click(".chip-toggle:has-text('Подарунки')")
        expect(page.locator(".chip-toggle:has-text('🙈 🎁 Подарунки')")).to_be_visible()
        go("Огляд")
        fab()
        expect(page.locator(".sheet .chip:has-text('Подарунки')")).to_have_count(0)
        go("Налаштування")
        page.click(".chip-toggle:has-text('🙈 🎁 Подарунки')")
        go("Огляд")
        fab()
        expect(page.locator(".sheet .chip:has-text('Подарунки')")).to_have_count(1)
        go("Налаштування")
        expect(page.locator(".chip-toggle:has-text('🙈')")).to_have_count(0)
        page.locator(".inline-form input").first.fill("🐶 Собака")
        page.locator(".inline-form button").first.click()
        expect(page.locator(".chip-toggle:has-text('Собака')")).to_be_visible()
        page.locator(".inline-form input").first.fill("🐶 Собака")
        page.locator(".inline-form button").first.click()
        toast("вже є")
        page.click(".chip:has-text('Собака') .chip-del")
        expect(page.locator(".chip-toggle:has-text('Собака')")).to_have_count(0)
    check("Категорії: сховати (зникає з редактора) / показати, додати, дубль відхиляється, видалити", categories)

    def export():
        go("Налаштування")
        page.click("text=Експорт у CSV")
        csv = page.input_value("textarea.csv")
        assert csv.startswith("date,type,amount,currency,category,account"), csv[:60]
        page.click(".sheet button:has-text('Скопіювати')")
        toast("Скопійовано")
        with page.expect_download() as dl:
            page.click("text=Завантажити файл")
        assert dl.value.suggested_filename.startswith("finvault-") and dl.value.suggested_filename.endswith(".csv")
        close_sheets()
    check("Експорт: CSV, «Скопіювати», «Завантажити файл»", export)

    def change_password():
        go("Налаштування")
        page.click("text=Змінити пароль")
        inputs = page.locator(".sheet input[type=password]")
        inputs.nth(0).fill("невірний пароль 1")
        inputs.nth(1).fill("новий пароль 2026")
        inputs.nth(2).fill("новий пароль 2026")
        save()
        toast("невірний")
        inputs.nth(0).fill(state["pw"])
        inputs.nth(2).fill("інший пароль 2026")
        save()
        toast("не збігаються")
        inputs.nth(2).fill("новий пароль 2026")
        save()
        toast("Пароль змінено")
        state["pw"] = "новий пароль 2026"
    check("Зміна пароля: невірний поточний, різні нові, успіх", change_password)

    def new_code():
        page.click("text=Новий код відновлення")
        page.fill(".sheet input[type=password]", state["pw"])
        save()
        page.wait_for_selector(".sheet .code")
        new = re.sub(r"\s", "", page.inner_text(".sheet .code"))
        assert new != state["code"]
        page.click(".sheet button:has-text('Скопіювати')")
        toast("Скопійовано")
        page.click(".sheet button:has-text('Готово')")
        expect(page.locator(".sheet")).to_have_count(0)
        state["code"] = new
    check("Новий код відновлення: пароль → код, «Скопіювати», «Готово»", new_code)

    # =================== 8. Вхід і блокування ===================
    section("8. Вхід і блокування")

    def lock_pin():
        go("Налаштування")
        page.click("text=Заблокувати зараз")
        page.wait_for_selector(".pin-pad")
        pin(page, "135790")
        expect(page.locator(".pin-msg")).to_contain_text("Залишилось спроб: 4", timeout=8000)
        pin(page, PIN)
        page.wait_for_selector(".tabbar", timeout=15000)
    check("«Заблокувати зараз» → PIN: невірний (лишилось 4), вірний", lock_pin)

    def pw_from_pin():
        go("Налаштування")
        page.click("text=Заблокувати зараз")
        page.click("text=Увійти паролем")
        page.fill("input[type=password]", "зовсім не той пароль")
        page.click("button[type=submit]")
        toast("Невірний пароль")
        page.click("text=Забув пароль?")
        expect(page.locator(".auth h1")).to_have_text("Відновлення")
        page.click("text=← Назад")
        expect(page.locator(".auth h1")).to_have_text("Сейф заблоковано")
        page.fill("input[type=password]", state["pw"])
        page.click("button[type=submit]")
        page.wait_for_selector(".tabbar", timeout=15000)
    check("«Увійти паролем», невірний пароль, «Забув пароль?», «← Назад», вірний пароль", pw_from_pin)

    def recovery_full():
        go("Налаштування")
        page.click("text=Заблокувати зараз")
        page.click("text=Увійти паролем")
        page.click("text=Забув пароль?")
        page.fill("input[autocapitalize=characters]", "AAAAA-AAAAA-AAAAA-AAAAA-AAAAA")
        page.fill("input[autocomplete=new-password] >> nth=0", "пароль після відновлення")
        page.fill("input[autocomplete=new-password] >> nth=1", "пароль після відновлення")
        page.click("button[type=submit]")
        toast("Невірний код")
        page.fill("input[autocapitalize=characters]", state["code"].lower())
        page.click("button[type=submit]")
        page.wait_for_selector(".tabbar", timeout=15000)
        state["pw"] = "пароль після відновлення"
    check("Відновлення кодом: чужий код відхиляється, правильний — новий пароль", recovery_full)

    def mode_pin_change_full():
        go("Налаштування")
        page.click(".mode-opt:has-text('PIN-код')")
        page.fill(".sheet input[type=password]", state["pw"])
        save()
        page.wait_for_selector(".sheet .pin-pad")
        for _ in range(2):
            for d in PIN:
                page.locator(f".sheet .pin-key:text-is('{d}')").click()
            page.wait_for_timeout(250)
        toast("PIN збережено", timeout=10000)
        assert db_count("select count(*) from pins") == 1, "старий PIN-слот не видалено"
    check("«PIN-код» у налаштуваннях: змінити PIN (старий слот видаляється)", mode_pin_change_full)

    def mode_bio():
        go("Налаштування")
        page.click(".mode-opt:has-text('Відбиток')")
        page.fill(".sheet input[type=password]", state["pw"])
        save()
        toast("відбиток увімкнено", timeout=10000)
        page.click("text=Заблокувати зараз")
        page.wait_for_selector(".tabbar", timeout=15000)
        go("Налаштування")
        page.evaluate("window.__bioOk = false")
        page.click("text=Заблокувати зараз")
        expect(page.locator(".auth .hint")).to_contain_text("Скасовано", timeout=8000)
        page.evaluate("window.__bioOk = true")
        page.click("text=Увійти відбитком")
        page.wait_for_selector(".tabbar", timeout=15000)
    check("Відбиток: увімкнути, вхід автоматично, скасування, «Увійти відбитком»", mode_bio)

    def bio_to_password():
        go("Налаштування")
        page.evaluate("window.__bioOk = false")
        page.click("text=Заблокувати зараз")
        expect(page.locator(".auth .hint")).to_contain_text("Скасовано", timeout=8000)
        page.click("text=Увійти паролем")
        page.fill("input[type=password]", state["pw"])
        page.click("button[type=submit]")
        page.wait_for_selector(".tabbar", timeout=15000)
        page.evaluate("window.__bioOk = true")
    check("Екран відбитка: «Увійти паролем»", bio_to_password)

    def mode_auto():
        go("Налаштування")
        page.click(".mode-opt:has-text('Без додаткового входу')")
        page.click(".sheet button:has-text('Скасувати')")
        expect(page.locator(".sheet")).to_have_count(0)
        page.click(".mode-opt:has-text('Без додаткового входу')")
        page.click("text=Зрозуміло, увімкнути")
        page.fill(".sheet input[type=password]", state["pw"])
        save()
        toast("Автовхід", timeout=10000)
        assert not page.evaluate("localStorage.getItem('tgbio_token')")
        page.reload()
        page.wait_for_selector(".tabbar", timeout=15000)
        go("Налаштування")
        page.click("text=Заблокувати зараз")
        page.click("button:has-text('Відкрити')")
        page.wait_for_selector(".tabbar", timeout=15000)
    check("Без входу: «Скасувати», увімкнути, відкриття без вводу, «Відкрити» після блокування", mode_auto)

    def auto_to_password():
        go("Налаштування")
        page.click("text=Заблокувати зараз")
        page.click("text=Увійти паролем")
        page.fill("input[type=password]", state["pw"])
        page.click("button[type=submit]")
        page.wait_for_selector(".tabbar", timeout=15000)
    check("Екран автовходу: «Увійти паролем»", auto_to_password)

    def mode_password():
        go("Налаштування")
        page.click(".mode-opt:has-text('Тільки пароль')")
        toast("лише паролем")
        assert db_count("select count(*) from pins") == 0
        page.click("text=Заблокувати зараз")
        page.fill("input[type=password]", state["pw"])
        page.click("button[type=submit]")
        page.wait_for_selector(".tabbar", timeout=15000)
    check("«Тільки пароль»: слот видаляється, вхід паролем без пропозиції PIN", mode_password)

    def disable_all():
        go("Налаштування")
        page.click(".mode-opt:has-text('Без додаткового входу')")
        page.click("text=Зрозуміло, увімкнути")
        page.fill(".sheet input[type=password]", state["pw"])
        save()
        toast("Автовхід", timeout=10000)
        page.click("text=Вимкнути швидкий вхід на всіх пристроях")
        toast("вимкнено всюди")
        assert db_count("select count(*) from pins") == 0
        expect(page.locator(".mode-opt.on")).to_contain_text("Тільки пароль")
    check("«Вимкнути швидкий вхід на всіх пристроях»", disable_all)

    def idle_lock():
        go("Огляд")
        page.evaluate("(() => { const o = Date.now; Date.now = () => o() + 6 * 60 * 1000; document.dispatchEvent(new Event('visibilitychange')); })()")
        page.wait_for_selector(".auth input[type=password]", timeout=15000)
        expect(page.locator(".auth")).to_contain_text("неактивність")
        page.fill(".auth input[type=password]", state["pw"])
        page.click(".auth button[type=submit]")
        # після «вимкнути всюди» цей пристрій знову пропонує PIN — «Пізніше» більше не питає
        page.wait_for_selector("button.link:text-is('Пізніше')", timeout=15000)
        page.click("button.link:text-is('Пізніше')")
        page.wait_for_selector(".tabbar", timeout=15000)
        go("Налаштування")
        page.click("text=Заблокувати зараз")
        page.fill(".auth input[type=password]", state["pw"])
        page.click(".auth button[type=submit]")
        page.wait_for_selector(".tabbar", timeout=15000)
    check("Автоблокування (5 хв) → пароль → пропозиція PIN, «Пізніше» більше не питає", idle_lock)

    # =================== 10. Нове у v4: Cloudflare, сигналізація, бекап, копія ===================
    section("10. Нове у v4")
    import subprocess
    import time as _time

    def relogin():
        go("Налаштування")
        page.click("text=Заблокувати зараз")
        page.fill(".auth input[type=password]", state["pw"])
        page.click(".auth button[type=submit]")
        page.wait_for_selector(".tabbar", timeout=15000)
        page.wait_for_timeout(600)  # перевірка записів іде у фоні після входу

    def alarm_visible():
        return page.locator(".sheet h2:has-text('З сервера зникли записи')").count() > 0

    def sql(q, db=DB):
        con = sqlite3.connect(db)
        try:
            con.execute(q)
            con.commit()
        finally:
            con.close()

    def no_alarm_normally():
        relogin()
        assert not alarm_visible()
    check("Звичайний вхід — без тривоги", no_alarm_normally)

    def tamper_alarm():
        n_before = nrec()
        con = sqlite3.connect(DB)
        ids = [r[0] for r in con.execute("select id from records where user_id=1 order by id limit 3")]
        con.close()
        for i in ids:
            sql(f"delete from records where user_id=1 and id='{i}'")
        relogin()
        page.wait_for_selector(".sheet h2:has-text('З сервера зникли записи')", timeout=5000)
        expect(page.locator(".sheet")).to_contain_text(f"було {n_before} записів, зараз — {n_before - 3} (на 3 менше)")
        assert not bad_text(), f"на екрані текст «{bad_text()}»"
        page.click(".sheet button:has-text('Нагадати при наступному вході')")
        relogin()
        page.wait_for_selector(".sheet h2:has-text('З сервера зникли записи')", timeout=5000)
        page.click(".sheet button:has-text('Це я — усе гаразд')")
        toast("Запам’ятав")
        relogin()
        assert not alarm_visible()
    check("Записи зникли на сервері → тривога; «Нагадати» повторює, «Це я» заспокоює", tamper_alarm)

    def own_delete_no_alarm():
        go("Історія")
        page.locator(".tx").first.click()
        page.click(".sheet button:has-text('Видалити')")
        toast("Видалено")
        relogin()
        assert not alarm_visible()
    check("Власне видалення на цьому пристрої — без тривоги", own_delete_no_alarm)

    def rollback_logic():
        res = page.evaluate("""async () => {
          const G = await import('/js/guard.js');
          await G.remember('test_vid_123456', [{ ca: 100 }, { ca: 300 }]);
          const older = await G.checkRecords('test_vid_123456', [{ ca: 100 }, { ca: 200 }]);
          const more = await G.checkRecords('test_vid_123456', [{ ca: 100 }, { ca: 300 }, { ca: 400 }]);
          return [older.alarm, older.rollback, more.alarm];
        }""")
        assert res == [True, True, False], res
    check("Стара копія бази (зникли найновіші) теж ловиться", rollback_logic)

    def backup_status():
        go("Налаштування")
        expect(page.locator(".row:has-text('Автоматичний бекап')")).to_contain_text("не налаштований")
        expect(page.locator(".warn-card")).to_have_count(0)
        sql(f"insert or replace into backup_state(id,last_at,records,photos) values (1,{int(_time.time()) - 5 * 86400},1,1)")
        relogin()
        go("Огляд")
        expect(page.locator(".warn-card")).to_contain_text("Бекап не робився 5 дн.")
        page.click(".warn-card")
        expect(page.locator(".sheet h2")).to_have_text("Автоматичний бекап")
        expect(page.locator(".sheet .steps li")).to_have_count(4)
        close_sheets()
        go("Налаштування")
        expect(page.locator(".row:has-text('Автоматичний бекап')")).to_contain_text("⚠️ 5 дн. тому")
        sql(f"update backup_state set last_at={int(_time.time())} where id=1")
        relogin()
        go("Огляд")
        expect(page.locator(".warn-card")).to_have_count(0)
        go("Налаштування")
        expect(page.locator(".row:has-text('Автоматичний бекап')")).to_contain_text("✅ сьогодні о")
        page.click("text=❓ Як працює бекап")
        expect(page.locator(".sheet h2")).to_have_text("Автоматичний бекап")
        close_sheets()
    check("Стан бекапу: «не налаштований» → застарів (картка на Огляді) → свіжий", backup_status)

    def encrypted_copy_tg():
        go("Налаштування")
        page.evaluate("window.__downloads = []")
        page.click("text=🔐 Зберегти зашифровану копію")
        toast("Копію збережено")
        d = page.evaluate("window.__downloads[0]")
        assert re.fullmatch(r"finvault-\d{4}-\d{2}-\d{2}\.fvbackup\.json", d["file_name"]), d
        assert re.match(r"^http://127\.0\.0\.1:8787/api/export/[A-Za-z0-9_-]{43}$", d["url"]), d
        body = page.evaluate("async (u) => await (await fetch(u)).text()", d["url"])
        data = json.loads(body)
        assert data["format"] == "finvault-backup" and data["source"] == "app"
        assert len(data["tables"]["records"]) == nrec(), (len(data["tables"]["records"]), nrec())
        assert all(r["ct"].startswith("v1.") for r in data["tables"]["records"])
        for word in ["Попутка", "Кава", "Андрій", "Сільпо"]:
            assert word not in body, f"відкритий текст у копії: {word}"
        open("/tmp/fv-copy.fvbackup.json", "w").write(body)
    check("Зашифрована копія через Telegram (downloadFile): лише шифр, усі записи", encrypted_copy_tg)

    def encrypted_copy_restores():
        out = subprocess.run(["node", "/home/claude/e2e/verify_copy.mjs", "/tmp/fv-copy.fvbackup.json", state["pw"], str(nrec())],
                             capture_output=True, text=True, timeout=120)
        assert "COPY OK" in out.stdout, (out.stdout + out.stderr)[-400:]
    check("Копія відновлюється в чисту базу і відкривається паролем", encrypted_copy_restores)

    def encrypted_copy_browser():
        go("Налаштування")
        page.evaluate("delete window.Telegram.WebApp.downloadFile")
        with page.expect_download() as dl:
            page.click("text=🔐 Зберегти зашифровану копію")
        assert dl.value.suggested_filename.endswith(".fvbackup.json"), dl.value.suggested_filename
        data = json.loads(open(dl.value.path()).read())
        assert data["format"] == "finvault-backup"
        page.evaluate("window.Telegram.WebApp.downloadFile = (p, cb) => { (window.__downloads = window.__downloads || []).push(p); cb && cb(true); }")
    check("Зашифрована копія у звичайному браузері (Telegram Desktop): файл завантажується", encrypted_copy_browser)

    def old_backup_warnings():
        go("Налаштування")
        page.click("text=Змінити пароль")
        expect(page.locator(".sheet")).to_contain_text("відкриваються СТАРИМ паролем")
        close_sheets()
    check("Попередження про старі бекапи при зміні пароля", old_backup_warnings)

    def photo_compression():
        res = page.evaluate("""async () => {
          const RC = await import('/js/receipts.js');
          const fit = [RC.fitSize(4000, 3000), RC.fitSize(1000, 8000), RC.fitSize(800, 600)];
          const c = document.createElement('canvas'); c.width = 4000; c.height = 3000;
          const g = c.getContext('2d');
          for (let y = 0; y < 3000; y += 3) { g.fillStyle = `hsl(${(y * 7) % 360},70%,${30 + (y % 40)}%)`; g.fillRect(0, y, 4000, 3); }
          g.fillStyle = '#000'; g.font = '40px sans-serif';
          for (let y = 60; y < 3000; y += 60) g.fillText('СІЛЬПО  Молоко 2,5%   45,50 грн   ' + y, 40, y);
          const big = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.97));
          const out = await RC.compressImage(new File([big], 'big.jpg', { type: 'image/jpeg' }));
          const bmp = await createImageBitmap(new Blob([out], { type: 'image/jpeg' }));
          const t = document.createElement('canvas'); t.width = 900; t.height = 7200;
          const tg2 = t.getContext('2d'); tg2.fillStyle = '#fff'; tg2.fillRect(0, 0, 900, 7200); tg2.fillStyle = '#000'; tg2.font = '28px monospace';
          for (let y = 40; y < 7200; y += 34) tg2.fillText('Хліб білий 1 шт        28,90', 30, y);
          const tall = await new Promise((r) => t.toBlob(r, 'image/jpeg', 0.95));
          const out2 = await RC.compressImage(new File([tall], 'tall.jpg', { type: 'image/jpeg' }));
          const bmp2 = await createImageBitmap(new Blob([out2], { type: 'image/jpeg' }));
          return { fit, inSize: big.size, size: out.length, w: bmp.width, h: bmp.height, size2: out2.length, w2: bmp2.width, h2: bmp2.height };
        }""")
        assert res["fit"] == [[1788, 1341], [512, 4096], [800, 600]], res["fit"]
        assert res["size"] <= 1_200_000 and res["w"] * res["h"] <= 2_400_000, res
        assert (res["w2"], res["h2"]) == (900, 7200) or res["w2"] * res["h2"] <= 2_400_000, res
        assert res["w2"] >= 500, f"довгий чек став завузьким: {res['w2']}px"
        print(f"   фото 4000×3000 ({res['inSize'] // 1024} КБ) → {res['w']}×{res['h']}, {res['size'] // 1024} КБ; "
              f"чек 900×7200 → {res['w2']}×{res['h2']}, {res['size2'] // 1024} КБ")
    check("Стискання фото: ≤2,4 Мп і ≤1,2 МБ; довгий чек лишається широким", photo_compression)

    # =================== 11. Сховати суми і залишки ===================
    section("11. Сховати суми і залишки")
    DIGIT_MONEY = re.compile(r"\d[\d\s  .,]*\s?[₴$€]|[$€]\s?\d")

    def amounts_visible(selector):
        return bool(DIGIT_MONEY.search(" ".join(page.locator(selector).all_inner_texts())))

    def eye_mask():
        go("Огляд")
        assert amounts_visible(".acc-row") and amounts_visible(".stat-value")
        page.click(".acc-chip.eye")
        expect(page.locator(".acc-chip.eye")).to_have_text("🙈")
        assert not amounts_visible(".acc-row"), page.locator(".acc-row").inner_text()
        assert not amounts_visible("main"), "суми лишились на Огляді"
        expect(page.locator(".stat-value").first).to_contain_text("••••")
        go("Історія")
        assert not amounts_visible(".tx-amt"), "суми в Історії не закрито"
        expect(page.locator(".tx-amt").first).to_contain_text("••••")
        go("Налаштування")
        assert not amounts_visible(".card:has(.list-row:has-text('Приват'))"), "залишки в Налаштуваннях не закрито"
        go("Огляд")
        page.click(".acc-chip.eye")
        assert amounts_visible(".acc-row") and amounts_visible(".stat-value")
        page.click(".acc-chip.eye")
        relogin()
        go("Огляд")
        expect(page.locator(".acc-chip.eye")).to_have_text("👁")
        assert amounts_visible(".acc-row"), "після входу суми мають бути видно"
    check("👁 закриває всі суми (Огляд, Історія, Налаштування); повторний дотик і новий вхід — показують", eye_mask)

    def hide_balance():
        go("Огляд")
        info = page.evaluate("""async () => {
          const M = await import('/js/model.js'); const S = await import('/js/store.js');
          const b = M.accountBalances(S.state.records, S.state.settings);
          const cash = b.find(a => a.id === 'cash');
          const total = b.filter(a => !a.archived && a.currency === S.state.settings.currency).reduce((x, a) => x + (a.bank ?? a.balance), 0);
          return { cash: cash.balance, total };
        }""")
        exp_before = page.locator(".stat:has-text('Витрати') .stat-value").inner_text()
        go("Налаштування")
        page.click(".list-row:has-text('Готівка')")
        page.check(".sheet .check-row:has-text('Не показувати залишок') input")
        save()
        go("Налаштування")
        expect(page.locator(".list-row:has-text('Готівка')")).to_contain_text("🙈")
        go("Огляд")
        expect(page.locator(".acc-chip:has-text('Готівка')")).to_have_count(0)
        all_txt = page.locator(".acc-chip:has-text('Усі рахунки') .acc-bal").inner_text()
        got_total = page.evaluate("(t) => Number(t.replace(/[^\\d,−-]/g, '').replace(',', '.').replace('−', '-')) * 100", all_txt)
        assert round(got_total) == info["total"] - info["cash"], (all_txt, info)
        # витрати готівкою рахуються як звичайно
        assert page.locator(".stat:has-text('Витрати') .stat-value").inner_text() == exp_before
        page.click(".quick:has-text('Попутка')")
        toast("Попутка")
        expect(page.locator(".stat:has-text('Витрати') .stat-value")).not_to_have_text(exp_before)
        page.click(".toast-action")
        toast("Скасовано")
        # залишок можна глянути на вимогу
        go("Налаштування")
        page.click(".list-row:has-text('Готівка')")
        expect(page.locator(".sheet .row:has-text('Залишок зараз')")).to_contain_text("••••")
        page.click(".sheet .row:has-text('Залишок зараз') button:has-text('Показати')")
        expect(page.locator(".sheet .row:has-text('Залишок зараз')")).not_to_contain_text("••••")
        page.uncheck(".sheet .check-row:has-text('Не показувати залишок') input")
        save()
        go("Огляд")
        expect(page.locator(".acc-chip:has-text('Готівка')")).to_have_count(1)
    check("🙈 «Не показувати залишок»: рахунку немає на головному і в загальній сумі, витрати з нього рахуються", hide_balance)

    def eye_without_accounts_row():
        go("Налаштування")
        page.uncheck(".toggle-row:has-text('Рахунки на головному') input")
        page.wait_for_timeout(300)
        go("Огляд")
        expect(page.locator(".acc-chip.eye")).to_have_count(1)
        expect(page.locator(".acc-chip:has-text('Усі рахунки')")).to_have_count(0)
        go("Налаштування")
        page.check(".toggle-row:has-text('Рахунки на головному') input")
        page.wait_for_timeout(300)
    check("👁 лишається, навіть якщо рахунки на головному сховані", eye_without_accounts_row)

    # =================== 12. Сейф ===================
    section("12. Сейф (гроші вдома)")

    def total_all():
        t = page.locator(".acc-chip:has-text('Усі рахунки') .acc-bal").inner_text()
        return round(page.evaluate("(t) => Number(t.replace(/[^\\d,−-]/g, '').replace(',', '.').replace('−', '-')) * 100", t))

    def safe_create_and_move():
        go("Огляд")
        total0 = total_all()
        exp0 = page.locator(".stat:has-text('Витрати') .stat-value").inner_text()
        go("Налаштування")
        expect(page.locator(".section-title").first).to_contain_text("Сейф")
        page.click("text=＋ Створити сейф")
        expect(page.locator(".sheet h2")).to_have_text("🔒 Створити сейф")
        page.fill(".sheet input[placeholder='0']", "5000")
        save()
        expect(page.locator(".sheet h2")).to_have_text("🔒 Сейф")
        expect(page.locator(".sheet .card .row:has-text('Сейф')")).to_contain_text("5 000")
        page.click(".sheet button:has-text('⬇️ Покласти')")
        expect(page.locator(".seg.type4 button.on")).to_have_text("Переказ")
        assert after_label("Звідки").input_value() == "cash"
        assert after_label("Куди").locator("option:checked").inner_text() == "🔒 Сейф"
        page.fill(".amount-input", "1000")
        save()
        toast("Переказ записано")
        go("Огляд")
        expect(page.locator(".acc-chip:has-text('Сейф')")).to_have_count(0)
        assert total_all() == total0 - 100000, (total_all(), total0)
        assert page.locator(".stat:has-text('Витрати') .stat-value").inner_text() == exp0, "переказ у сейф не витрата"
        go("Налаштування")
        expect(page.locator(".row:has-text('У сейфі')")).to_contain_text("••••")
        page.click(".row:has-text('У сейфі') button:has-text('Показати')")
        expect(page.locator(".row:has-text('У сейфі')")).to_contain_text("6 000")
        expect(page.locator(".list-row:has-text('Сейф')")).to_contain_text("🔒")
        assert "🔒 Сейф" not in page.locator(".row:has-text('Рахунок за замовчуванням') select").inner_text()
    check("Створити сейф (5 000), покласти 1 000 з готівки: на головному його немає, «Усі рахунки» менші, витрати ті самі", safe_create_and_move)

    def safe_withdraw_and_ops():
        go("Налаштування")
        page.click("text=🔒 Відкрити сейф")
        expect(page.locator(".sheet .list-row").first).to_contain_text("з «💵 Готівка»")
        expect(page.locator(".sheet .list-row").first).to_contain_text("+1 000")
        page.click(".sheet button:has-text('⬆️ Взяти')")
        assert after_label("Звідки").locator("option:checked").inner_text() == "🔒 Сейф"
        assert after_label("Куди").input_value() == "cash"
        page.fill(".amount-input", "500")
        save()
        toast("Переказ записано")
        go("Налаштування")
        page.click("text=🔒 Відкрити сейф")
        expect(page.locator(".sheet .card .row:has-text('Сейф')").first).to_contain_text("5 500")
        expect(page.locator(".sheet .list-row").first).to_contain_text("у «💵 Готівка»")
        page.locator(".sheet .list-row").first.click()
        expect(page.locator(".sheet h2")).to_have_text("Редагувати")
        close_sheets()
    check("Взяти 500 із сейфа; історія операцій сейфу; запис відкривається", safe_withdraw_and_ops)

    def safe_second_currency():
        go("Налаштування")
        page.click("text=🔒 Відкрити сейф")
        page.click(".sheet button:has-text('Сейф в іншій валюті')")
        expect(page.locator(".sheet h2")).to_have_text("🔒 Сейф в іншій валюті")
        assert page.locator(".sheet select").input_value() == "USD"
        page.fill(".sheet input[placeholder='0']", "200")
        save()
        expect(page.locator(".sheet .card .row")).to_have_count(2)
        expect(page.locator(".sheet .card .row:has-text('$')")).to_contain_text("200")
        expect(page.locator(".sheet .safe-acts")).to_have_count(2)
        close_sheets()
        go("Налаштування")
        page.click(".row:has-text('У сейфі') button:has-text('Показати')")
        expect(page.locator(".row:has-text('У сейфі')")).to_contain_text("$")
        go("Огляд")
        expect(page.locator(".acc-chip:has-text('Сейф')")).to_have_count(0)
    check("Сейф у доларах поруч із гривневим; обидва не на головному", safe_second_currency)

    # =================== 9. Масовий прохід по кнопках ===================
    section("9. Масовий прохід")
    # Пропускаємо те, що змінює дані або вже перевірене окремо вище
    SKIP = re.compile(r"Видалити|Відключити|Вимкнути|Заблокувати|Скасувати|Внести|Пропустити|Попутка|Кава|Метро|Синхронізувати|"
                      r"Підключити|Тільки пароль|Без додаткового|Відбиток|PIN-код|Отримав|очистити|архів|Зберегти|Далі|Готово|Відновити|^✕$")
    MAIN_BTNS = "main button:not(.chip-toggle):not(.chip-del)"

    def sweep_tab(tab):
        go(tab)
        page.evaluate("window.__qrText = ''")  # сканер QR: «скасовано», без змін у записі
        labels, seen = [], set()
        btns = page.locator(MAIN_BTNS)
        for i in range(btns.count()):
            b = btns.nth(i)
            lab = ((b.inner_text() or "") or (b.get_attribute("aria-label") or "")).strip().split("\n")[0]
            key = ("tx" if "tx" in (b.get_attribute("class") or "") else lab)
            if key in seen and key == "tx" and len([x for x in labels if x[1] == "tx"]) >= 3:
                continue
            seen.add(key)
            labels.append((i, key, lab))
        problems, clicked = [], 0
        for i, key, lab in labels[:70]:
            if SKIP.search(lab):
                continue
            go(tab)
            b = page.locator(MAIN_BTNS).nth(i)
            try:
                if not b.is_visible() or b.is_disabled():
                    continue
                errs = len(page_errors)
                b.click(timeout=3000)
                page.wait_for_timeout(200)
                clicked += 1
                if len(page_errors) > errs:
                    problems.append(f"«{lab}»: {page_errors[-1][:120]}")
                if bad_text():
                    problems.append(f"«{lab}»: на екрані текст «{bad_text()}»")
                inner = 0
                while sheets() and inner < 25:
                    top = page.locator(".sheet").last
                    cand = top.locator("button:visible")
                    labs = [(cand.nth(j).inner_text() or cand.nth(j).get_attribute("aria-label") or "").strip() for j in range(cand.count())]
                    todo = [j for j, lj in enumerate(labs) if not SKIP.search(lj) and lj not in ("✕",) and (lab, lj) not in seen]
                    if not todo:
                        break
                    j = todo[0]
                    lj = labs[j]
                    seen.add((lab, lj))
                    if cand.nth(j).is_disabled():
                        continue
                    errs = len(page_errors)
                    cand.nth(j).click(timeout=3000)
                    page.wait_for_timeout(150)
                    clicked += 1
                    inner += 1
                    if len(page_errors) > errs:
                        problems.append(f"«{lab} → {lj}»: {page_errors[-1][:120]}")
                    if bad_text():
                        problems.append(f"«{lab} → {lj}»: на екрані текст «{bad_text()}»")
            except Exception as e:  # noqa: BLE001
                problems.append(f"«{lab}»: {str(e).splitlines()[0][:120]}")
            close_sheets()
        print(f"   {tab}: натиснуто {clicked} кнопок; проблем: {len(problems)}")
        for pr in problems:
            print("     ", pr)
        assert clicked > 5, clicked
        assert not problems, "; ".join(problems[:4])

    check("Огляд: кожна кнопка без JS-помилок", lambda: sweep_tab("Огляд"))
    check("Історія: кожна кнопка без JS-помилок", lambda: sweep_tab("Історія"))
    check("Налаштування: кожна кнопка без JS-помилок", lambda: sweep_tab("Налаштування"))

    browser.close()

# =================== Звіт ===================
ok = sum(1 for r in results if r[2])
lines = [f"# Аудит кнопок FinVault: {ok}/{len(results)} пройдено", ""]
cur = None
for sec, name, passed, msg in results:
    if sec != cur:
        lines.append(f"\n## {sec}")
        cur = sec
    lines.append(f"- {'✅' if passed else '❌'} {name}" + ("" if passed else f" — {msg}"))
lines.append(f"\nJS-помилки на сторінці: {page_errors or 'немає'}")
lines.append(f"Помилки в консолі: {console_errors or 'немає'}")
report = "\n".join(lines)
open("/home/claude/e2e/audit-report.md", "w").write(report)
print(report)
