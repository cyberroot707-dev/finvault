"""Скриншоти: коментар до запису і підпис до фото."""
from playwright.sync_api import sync_playwright
from common import SEED_JS, URL, create_vault_with_pin, new_context

shots = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    page = new_context(b, {"cors": True, "hook": None, "calls": []}).new_page()
    page.set_default_timeout(15000)
    create_vault_with_pin(page)
    page.evaluate(SEED_JS)
    page.evaluate("(async () => { const S = await import('/js/store.js'); S.nav.rerender(); })()")
    page.wait_for_timeout(700)

    def snap(name, full=False):
        path = f"/home/claude/e2e/c-{name}.png"
        page.evaluate("document.querySelectorAll('.toast').forEach(t => t.className = 'toast')")
        page.wait_for_timeout(300)
        page.screenshot(path=path, full_page=full)
        shots.append(path)

    page.click(".fab")
    page.wait_for_selector(".sheet.open")
    snap("new")
    page.fill(".amount-input", "1 850")
    page.click(".sheet .chip:has-text('Кафе')")
    page.click("text=💬 Додати коментар")
    page.fill(".sheet textarea[aria-label='Коментар']", "День народження Олі, ресторан на Подолі.\nДілили на чотирьох — мені мають повернути 1 400.")
    page.set_input_files(".sheet input[type=file]", "/home/claude/e2e/receipt.jpg")
    page.wait_for_selector(".thumb img[src^='blob:']")
    page.click(".thumb")
    page.fill(".sheet textarea[aria-label='Підпис до фото']", "Чек з чайовими 10%")
    snap("caption")
    page.click(".sheet button:text-is('Готово')")
    page.locator(".sheet").last.locator(".sheet-body").evaluate("e => e.scrollTop = 200")
    snap("editor")
    page.locator(".sheet").last.locator("button[type=submit]").click()
    page.wait_for_timeout(800)
    page.click(".tab:has-text('Історія')")
    page.wait_for_timeout(400)
    snap("history")
    b.close()
print(shots)
