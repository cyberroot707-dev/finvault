from playwright.sync_api import sync_playwright
import common
from common import new_context, pin, PW, PIN
errors = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    page = new_context(b, {"cors": True, "hook": None, "calls": []}).new_page()
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.goto("http://127.0.0.1:5600/webapp/")
    page.wait_for_selector("text=Новий сейф")
    page.fill("input[autocomplete=new-password] >> nth=0", PW)
    page.fill("input[autocomplete=new-password] >> nth=1", PW)
    page.click("button[type=submit]")
    page.wait_for_selector(".code"); page.check("#saved"); page.click("text=Продовжити")
    page.wait_for_selector("text=Швидкий вхід"); pin(page, PIN); pin(page, PIN)
    page.wait_for_selector(".quick-row", timeout=15000)
    page.click(".quick:has-text('Попутка')")
    page.wait_for_timeout(800)
    page.click(".fab"); page.wait_for_selector(".sheet.open")
    page.set_input_files(".sheet input[type=file]", "/home/claude/e2e/receipt.jpg")
    page.wait_for_selector(".thumb img[src^='blob:']", timeout=15000)
    page.locator(".sheet .sheet-head .icon-btn").last.click()
    page.click(".tab:has-text('Налаштування')"); page.wait_for_timeout(400)
    page.click(".tab:has-text('Історія')"); page.wait_for_timeout(400)
    n = page.evaluate("window.__fv.state.records.length")
    css_ok = page.evaluate("getComputedStyle(document.querySelector('.tabbar')).position")
    print("records:", n, "| tabbar css:", css_ok, "| errors:", errors or "немає")
    b.close()
