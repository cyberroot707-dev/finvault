"""Точкова перевірка трьох підозрілих сценаріїв з аудиту."""
from playwright.sync_api import sync_playwright

from common import SEED_JS, URL, create_vault_with_pin, new_context

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = new_context(browser, {"cors": True, "hook": None, "calls": []})
    page = ctx.new_page()
    page.set_default_timeout(6000)
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto(URL)
    create_vault_with_pin(page)
    page.evaluate(SEED_JS)
    page.evaluate("(async () => { const S = await import('/js/store.js'); S.nav.rerender(); })()")
    page.wait_for_timeout(500)

    # 1. Борг: дотик на людину
    page.click(".fab")
    page.click(".seg.type4 button:has-text('Борг')")
    for sub in ["Я позичив", "Мені позичили", "Мені повернули", "Я повернув"]:
        page.click(f".seg.grid2 button:has-text('{sub}')")
    chips = page.locator(".sheet .chip.small").all_inner_texts()
    print("chips:", chips)
    page.click(".sheet .chip.small:has-text('Олег')")
    print("inputs Імʼя:", page.locator("input[placeholder^='Імʼя']").count(),
          [page.locator("input[placeholder^='Імʼя']").nth(i).input_value() for i in range(page.locator("input[placeholder^='Імʼя']").count())])
    page.screenshot(path="/home/claude/e2e/dbg-debt.png")
    page.click(".sheet .sheet-head .icon-btn")

    # 2. Категорії витрат у редакторі
    page.click(".fab")
    print("cats:", page.locator(".sheet .chips .chip").all_inner_texts())
    page.click(".sheet .sheet-head .icon-btn")

    # 3. Валюта за рахунком
    page.click(".fab")
    page.locator("xpath=//div[@class='field-label' and normalize-space(text())='Рахунок']/following-sibling::*[1]").select_option(label="💵 Долари")
    print("cur:", page.locator(".sheet select.currency").input_value())
    print("accounts:", page.locator("xpath=//div[@class='field-label' and normalize-space(text())='Рахунок']/following-sibling::*[1]//option").all_inner_texts())
    page.click(".sheet .sheet-head .icon-btn")
    print("errors:", errs)
    browser.close()
