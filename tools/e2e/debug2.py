import re
from playwright.sync_api import sync_playwright
from common import SEED_JS, URL, create_vault_with_pin, new_context
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    page = new_context(b, {"cors": True, "hook": None, "calls": []}).new_page()
    page.set_default_timeout(8000)
    create_vault_with_pin(page)
    page.evaluate(SEED_JS)
    page.evaluate("(async () => { const S = await import('/js/store.js'); S.nav.rerender(); })()")
    page.wait_for_timeout(600)
    print("stat count:", page.locator(".stat:has-text('Витрати') .stat-value").count())
    page.click(".acc-chip.eye")
    left = page.evaluate("""() => { const out = []; const w = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT); let n;
      while ((n = w.nextNode())) if (/\\d[\\d\\s\\u00a0\\u202f.,]*\\s?[₴$€]|[$€]\\s?\\d/.test(n.textContent)) out.push(n.parentElement.className + ' :: ' + n.textContent); return out; }""")
    print("visible amounts while masked:", left[:20])
    b.close()
