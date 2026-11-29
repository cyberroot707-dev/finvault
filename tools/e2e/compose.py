"""Збирає скриншоти туру в картинки по розділах (2 колонки, підписи українською)."""
import json
import textwrap

from PIL import Image, ImageDraw, ImageFont

SRC = "/home/claude/e2e/tour"
OUT = "/home/claude/ux"
F = "/usr/share/fonts/truetype/dejavu/"
font = ImageFont.truetype(F + "DejaVuSans.ttf", 21)
font_b = ImageFont.truetype(F + "DejaVuSans-Bold.ttf", 36)
font_s = ImageFont.truetype(F + "DejaVuSans.ttf", 22)
font_n = ImageFont.truetype(F + "DejaVuSans-Bold.ttf", 21)

TILE = 450
GAP = 30
COLS = 2
BG = (233, 235, 240)

m = json.load(open(f"{SRC}/manifest.json"))
by_name = {x["name"]: x for x in m}

GROUPS = [
    ("tour-1-vhid", "Вхід, PIN, відбиток, блокування", "Логін — твій Telegram; пароль лише раз, далі PIN / відбиток / без входу",
     ["a01-setup", "a02-recovery", "a03-pin-create", "l01-pin", "l02-pin-wrong", "l03-bio", "l04-auto-warning", "l05-auto-locked", "l06-password", "l07-recovery"]),
    ("tour-2-oglyad", "Головний екран і звіти", "Тиждень / місяць / квартал / рік / свій період, графіки, бюджети, борги",
     ["o01-overview", "o03-chart", "o04-categories", "o05-budgets", "o06-week", "o07-quarter", "o08-custom", "o09-income", "o10-account", "o11-work-debts"]),
    ("tour-3-dodavannya", "Додавання записів", "Витрата, дохід, переказ, борг, чек, швидкі кнопки, компенсації",
     ["e01-quick", "e02-expense-empty", "e03-expense-qr", "e04-expense-more", "e05-income", "e06-transfer", "e07-debt", "e08-template", "e09-work"]),
    ("tour-4-istoriya", "Історія і чеки", "Пошук, фільтри, операції з Монобанку, фото чеків",
     ["h01-history", "h02-mono", "h03-search", "h06-filtered", "h04-record-receipt", "h05-photo"]),
    ("tour-5-nalashtuvannya", "Налаштування", "Тема, спосіб входу, що показувати, рахунки, бюджети, категорії, експорт",
     ["s02-settings-top", "s03-visibility", "s04-account", "s05-budgets", "s06-categories", "s07-export", "s08-password", "o00-empty"]),
    ("tour-6-mono-temy", "Монобанк і теми", "Підключення за токеном, автоімпорт операцій; чорна / темна / світла тема",
     ["m01-token", "m02-cards", "m03-done", "m05-webhook", "m06-settings", "m04-sync", "t-black", "t-dark", "t-light"]),
]


def rounded(im, r=26):
    mask = Image.new("L", im.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, im.width - 1, im.height - 1], r, fill=255)
    out = Image.new("RGB", im.size, BG)
    out.paste(im, (0, 0), mask)
    ImageDraw.Draw(out).rounded_rectangle([0, 0, im.width - 1, im.height - 1], r, outline=(200, 203, 210), width=2)
    return out


def caption_lines(text, width_px):
    words = text.split()
    lines, cur = [], ""
    for w in words:
        test = (cur + " " + w).strip()
        if font.getlength(test) <= width_px:
            cur = test
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines[:3]


def build(fname, title, subtitle, names):
    tiles = []
    for i, n in enumerate(names, 1):
        x = by_name[n]
        im = Image.open(x["path"]).convert("RGB")
        im = im.resize((TILE, round(im.height * TILE / im.width)), Image.LANCZOS)
        tiles.append((i, rounded(im), x["caption"]))
    tile_h = max(t[1].height for t in tiles)
    cap_h = 3 * 28 + 10
    rows = (len(tiles) + COLS - 1) // COLS
    head = 130
    W = COLS * TILE + (COLS + 1) * GAP
    H = head + rows * (tile_h + cap_h + GAP) + GAP
    canvas = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(canvas)
    d.text((GAP, 28), title, font=font_b, fill=(20, 22, 26))
    d.text((GAP, 80), subtitle, font=font_s, fill=(95, 100, 110))
    for k, (num, im, cap) in enumerate(tiles):
        r, c = divmod(k, COLS)
        x0 = GAP + c * (TILE + GAP)
        y0 = head + r * (tile_h + cap_h + GAP)
        canvas.paste(im, (x0, y0))
        ty = y0 + im.height + 12
        lines = caption_lines(cap, TILE - 40)
        d.text((x0, ty), f"{num}.", font=font_n, fill=(47, 124, 246))
        for j, line in enumerate(lines):
            d.text((x0 + 36, ty + j * 28), line, font=font, fill=(30, 32, 38))
    path = f"{OUT}/{fname}.png"
    canvas.save(path, optimize=True)
    return path, canvas.size


def build_full():
    a = Image.open(by_name["o02-overview-full"]["path"]).convert("RGB")
    b = Image.open(by_name["s01-settings-full"]["path"]).convert("RGB")
    tw = 420
    a = rounded(a.resize((tw, round(a.height * tw / a.width)), Image.LANCZOS))
    b = rounded(b.resize((tw, round(b.height * tw / b.width)), Image.LANCZOS))
    head = 130
    W = 2 * tw + 3 * GAP
    H = head + max(a.height, b.height) + 60 + GAP
    canvas = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(canvas)
    d.text((GAP, 28), "Повні екрани", font=font_b, fill=(20, 22, 26))
    d.text((GAP, 80), "Головний екран і налаштування від верху до низу", font=font_s, fill=(95, 100, 110))
    canvas.paste(a, (GAP, head + 44))
    canvas.paste(b, (2 * GAP + tw, head + 44))
    d.text((GAP, head + 6), "Огляд (листопад)", font=font_n, fill=(30, 32, 38))
    d.text((2 * GAP + tw, head + 6), "Налаштування", font=font_n, fill=(30, 32, 38))
    path = f"{OUT}/tour-7-povni-ekrany.png"
    canvas.save(path, optimize=True)
    return path, canvas.size


if __name__ == "__main__":
    import os
    os.makedirs(OUT, exist_ok=True)
    for g in GROUPS:
        print(build(*g))
    print(build_full())
