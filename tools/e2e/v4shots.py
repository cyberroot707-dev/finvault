"""Скриншоти нових екранів v4 + одна картинка з підписами."""
import sqlite3
import time

from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import sync_playwright

from common import PIN, SEED_JS, URL, create_vault_with_pin, new_context

DB = "/tmp/fv-shots.db"
OUT = "/home/claude/ux"
shots = []


def sql(q):
    con = sqlite3.connect(DB)
    con.execute(q)
    con.commit()
    con.close()


with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = new_context(b, {"cors": True, "hook": None, "calls": []})
    page = ctx.new_page()
    page.set_default_timeout(10000)
    page.goto(URL)
    create_vault_with_pin(page)
    page.evaluate(SEED_JS)
    page.evaluate("(async () => { const S = await import('/js/store.js'); S.nav.rerender(); })()")
    page.wait_for_timeout(600)

    def relogin():
        page.click(".tab:has-text('Налаштування')")
        page.click("text=Заблокувати зараз")
        page.wait_for_selector(".pin-pad")
        for d in PIN:
            page.locator(f".pin-key:text-is('{d}')").click()
        page.wait_for_selector(".tabbar", timeout=15000)
        page.wait_for_timeout(800)

    def snap(name, caption, clip_selector=None):
        path = f"/home/claude/e2e/v4-{name}.png"
        page.evaluate("document.querySelectorAll('.toast').forEach(t => t.className = 'toast')")
        page.wait_for_timeout(300)
        page.screenshot(path=path)
        shots.append((path, caption))

    # 1. Свіжий бекап у налаштуваннях
    sql(f"insert or replace into backup_state(id,last_at,records,photos) values (1,{int(time.time()) - 3600},229,1)")
    relogin()
    page.click(".tab:has-text('Налаштування')")
    page.locator(".row:has-text('Автоматичний бекап')").scroll_into_view_if_needed()
    page.evaluate("[...document.querySelectorAll('.section-title')].find(e => e.textContent.includes('Дані')).scrollIntoView({block:'start'})")
    snap("data", "Налаштування → Дані: стан бекапу, зашифрована копія, CSV")

    # 2. Бекап застарів → картка на Огляді
    sql(f"update backup_state set last_at={int(time.time()) - 5 * 86400} where id=1")
    relogin()
    page.click(".tab:has-text('Огляд')")
    page.evaluate("window.scrollTo(0,0)")
    snap("stale", "Бекап мовчить 3+ дні — попередження на головному")
    page.click(".warn-card")
    page.wait_for_timeout(400)
    snap("help", "Дотик — що перевірити на GitHub")
    page.locator(".sheet .sheet-head .icon-btn").last.click()

    # 3. Сигналізація: записи зникли на сервері
    con = sqlite3.connect(DB)
    ids = [r[0] for r in con.execute("select id from records where user_id=1 order by id limit 4")]
    con.close()
    for i in ids:
        sql(f"delete from records where user_id=1 and id='{i}'")
    relogin()
    page.wait_for_selector(".sheet h2:has-text('З сервера зникли записи')")
    snap("alarm", "Хтось видалив записи на сервері — застосунок помічає")
    b.close()

# ---- одна картинка ----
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
cols = len(tiles)
th = max(t.height for t, _ in tiles)
W = GAP + cols * (TILE + GAP)
H = 150 + th + 110
canvas = Image.new("RGB", (W, H), BG)
d = ImageDraw.Draw(canvas)
d.text((GAP, 30), "FinVault v4: бекап і сигналізація", font=font_b, fill=(20, 20, 30))
d.text((GAP, 82), "Сервер на Cloudflare, щоденний бекап у Telegram, тривога, якщо записи зникли", font=font_s, fill=(90, 95, 110))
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
canvas.save(f"{OUT}/v4-backup-alarm.png", optimize=True)
print("saved", f"{OUT}/v4-backup-alarm.png", canvas.size)
