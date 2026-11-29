"""Скриншоти сейфу."""
from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import sync_playwright
from common import SEED_JS, URL, create_vault_with_pin, new_context

shots = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    page = new_context(b, {"cors": True, "hook": None, "calls": []}).new_page()
    page.set_default_timeout(10000)
    create_vault_with_pin(page)
    page.evaluate(SEED_JS)
    page.evaluate("(async () => { const S = await import('/js/store.js'); S.nav.rerender(); })()")
    page.wait_for_timeout(700)

    def snap(name, cap):
        path = f"/home/claude/e2e/s-{name}.png"
        page.evaluate("document.querySelectorAll('.toast').forEach(t => t.className = 'toast')")
        page.wait_for_timeout(300)
        page.screenshot(path=path)
        shots.append((path, cap))

    def save():
        page.locator(".sheet").last.locator("button[type=submit]").click()
        page.wait_for_timeout(500)

    page.click(".tab:has-text('Налаштування')")
    page.click("text=＋ Створити сейф")
    page.fill(".sheet input[placeholder='0']", "20000")
    snap("create", "Налаштування → «Створити сейф»: скільки там уже лежить")
    save()
    page.click(".sheet button:has-text('⬇️ Покласти')")
    page.fill(".amount-input", "3000")
    snap("deposit", "«Покласти»: переказ з готівки в сейф, не витрата")
    save()
    page.click(".tab:has-text('Налаштування')")
    page.click("text=🔒 Відкрити сейф")
    page.click(".sheet button:has-text('Сейф в іншій валюті')")
    page.fill(".sheet input[placeholder='0']", "500")
    save()
    snap("safe", "Сейф: залишки в гривнях і доларах, останні операції")
    page.locator(".sheet .sheet-head .icon-btn").last.click()
    page.evaluate("window.scrollTo(0,0)")
    snap("settings", "У Налаштуваннях сума закрита, поки не натиснеш «Показати»")
    b.close()

F = "/usr/share/fonts/truetype/dejavu/"
font = ImageFont.truetype(F + "DejaVuSans.ttf", 21)
font_b = ImageFont.truetype(F + "DejaVuSans-Bold.ttf", 34)
font_s = ImageFont.truetype(F + "DejaVuSans.ttf", 22)
TILE, GAP, BG = 420, 28, (233, 235, 240)
tiles = []
for path, cap in shots:
    im = Image.open(path).convert("RGB")
    im = im.resize((TILE, int(im.height * TILE / im.width)))
    mask = Image.new("L", im.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, im.width - 1, im.height - 1], 24, fill=255)
    r = Image.new("RGB", im.size, BG)
    r.paste(im, (0, 0), mask)
    tiles.append((r, cap))
th = max(t.height for t, _ in tiles)
W = GAP + len(tiles) * (TILE + GAP)
canvas = Image.new("RGB", (W, 150 + th + 110), BG)
d = ImageDraw.Draw(canvas)
d.text((GAP, 30), "Сейф: гроші вдома окремо від «на руках»", font=font_b, fill=(20, 20, 30))
d.text((GAP, 82), "Не видно на головному і не входить у «Усі рахунки»; вхід — з Налаштувань", font=font_s, fill=(90, 95, 110))
for i, (t, cap) in enumerate(tiles):
    x = GAP + i * (TILE + GAP)
    canvas.paste(t, (x, 140))
    words, lines, cur = cap.split(), [], ""
    for w in words:
        test = (cur + " " + w).strip()
        if font.getlength(test) <= TILE:
            cur = test
        else:
            lines.append(cur)
            cur = w
    lines.append(cur)
    for j, line in enumerate(lines[:3]):
        d.text((x, 140 + th + 14 + j * 28), line, font=font, fill=(40, 40, 50))
canvas.save("/home/claude/ux/v4-safe.png", optimize=True)
print("saved", canvas.size)
