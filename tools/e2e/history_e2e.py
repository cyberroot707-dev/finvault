"""Імпорт історії з Монобанку: два роки, дві картки, сторінки по 500, перекази між своїми картками, банкомати,
429 і пауза посеред імпорту. Фейковий Монобанк поводиться як справжній API (до 500 найновіших операцій у вікні)."""
import calendar
import datetime as dt
import json
import re
from zoneinfo import ZoneInfo

from playwright.sync_api import expect, sync_playwright

from common import PIN, PW, TOKEN, URL, new_context, pin

KYIV = ZoneInfo("Europe/Kyiv")
ACCOUNTS = [
    {"id": "acc_black", "sendId": "x", "currencyCode": 980, "balance": 1000000, "creditLimit": 0, "type": "black",
     "cashbackType": "UAH", "maskedPan": ["537541******1234"], "iban": "UA00"},
    {"id": "acc_white", "sendId": "y", "currencyCode": 980, "balance": 500000, "creditLimit": 0, "type": "white",
     "cashbackType": "UAH", "maskedPan": ["537541******5678"], "iban": "UA01"},
]


def ts(y, m, d, hh=12, mm=0):
    return int(dt.datetime(y, m, d, hh, mm, tzinfo=KYIV).timestamp())


now = dt.datetime.now(KYIV)
items = {"acc_black": [], "acc_white": []}
seq = 0


def add(acc, t, desc, mcc, amount):
    global seq
    seq += 1
    items[acc].append({"id": f"h{seq}", "time": t, "description": desc, "mcc": mcc, "originalMcc": mcc, "hold": False,
                       "amount": amount, "operationAmount": amount, "currencyCode": 980, "commissionRate": 0,
                       "cashbackAmount": 0, "balance": 100000 + seq})


pairs = atm = 0
d = dt.date(2024, 1, 1)
while d <= now.date() - dt.timedelta(days=1):
    add("acc_black", ts(d.year, d.month, d.day, 13), f"Сільпо {d}", 5411, -(10000 + d.day * 7))
    if d >= dt.date(2025, 1, 1):
        add("acc_white", ts(d.year, d.month, d.day, 18), f"Кава {d}", 5814, -(5000 + d.day))
    if d.day == 10:
        add("acc_black", ts(d.year, d.month, d.day, 15), "Банкомат", 6011, -200000)
        atm += 1
    if d.day == 1 and d >= dt.date(2025, 1, 1):  # переказ між своїми картками: −5000 і +5000 за 20 секунд
        t = ts(d.year, d.month, d.day, 9)
        add("acc_black", t, "На білу картку", 4829, -500000)
        add("acc_white", t + 20, "З чорної картки", 4829, 500000)
        pairs += 1
    d += dt.timedelta(days=1)
# березень 2025: 1200 дрібних операцій — потрібні кілька сторінок по 500
for i in range(1200):
    add("acc_black", ts(2025, 3, 5) + i * 60, f"Метро {i}", 4111, -800)
TOTAL = sum(len(v) for v in items.values())
EXPECTED = TOTAL - pairs  # кожна пара → один переказ

state = {"calls": 0, "429": 0}


def route(r):
    req = r.request
    cors = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "X-Token, Content-Type",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS"}
    if req.method == "OPTIONS":
        return r.fulfill(status=204, headers=cors)
    path = req.url.split("api.monobank.ua")[1]
    m = re.match(r"^/personal/statement/([^/]+)/(\d+)/(\d+)$", path)
    if path == "/personal/client-info":
        body = {"name": "Руслан", "accounts": ACCOUNTS, "jars": []}
    elif path == "/personal/webhook":
        body = {}
    elif m:
        state["calls"] += 1
        if state["calls"] == 2 and not state["429"]:  # один раз «зачекай хвилину»
            state["429"] += 1
            return r.fulfill(status=429, headers={**cors, "Content-Type": "application/json"},
                             body=json.dumps({"errorDescription": "Too many requests"}))
        acc, frm, to = m.group(1), int(m.group(2)), int(m.group(3))
        assert to - frm <= 2682000, "вікно більше 31 доби + 1 година"
        sel = sorted((it for it in items.get(acc, []) if frm <= it["time"] <= to), key=lambda x: -x["time"])[:500]
        body = sel
    else:
        body = []
    r.fulfill(status=200, headers={**cors, "Content-Type": "application/json"}, body=json.dumps(body))


errors = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = new_context(b, {"cors": True, "hook": None, "calls": []})
    ctx.unroute(re.compile(r"https://api\.monobank\.ua/.*"))
    ctx.route(re.compile(r"https://api\.monobank\.ua/.*"), route)
    page = ctx.new_page()
    page.set_default_timeout(15000)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    page.wait_for_selector("text=Новий сейф")
    page.fill("input[autocomplete=new-password] >> nth=0", PW)
    page.fill("input[autocomplete=new-password] >> nth=1", PW)
    page.click("button[type=submit]")
    page.wait_for_selector(".code")
    page.check("#saved")
    page.click("text=Продовжити")
    page.wait_for_selector("text=Швидкий вхід")
    pin(page, PIN)
    pin(page, PIN)
    page.wait_for_selector(".tabbar", timeout=15000)
    page.evaluate("window.__monoRateMs = 30")

    # підключення двох карток
    page.click(".tab:has-text('Налаштування')")
    page.click("text=Підключити Монобанк")
    page.fill("input[placeholder='Токен з api.monobank.ua']", TOKEN)
    page.click(".sheet button[type=submit]")
    page.wait_for_selector(".sheet .check-row:has-text('5678')")
    page.check(".sheet .check-row:has-text('1234') input")
    page.check(".sheet .check-row:has-text('5678') input")
    page.click(".sheet button:has-text('Підключити')")
    page.wait_for_selector("text=Підтягнути останні 31 день")
    page.click("text=Не треба")

    # «Уся історія», пауза посеред (блокування), продовження
    page.click("text=📥 Підтягнути історію")
    page.click(".sheet .seg button:has-text('Уся історія')")
    expect(page.locator(".sheet")).to_contain_text("зупиниться раніше")
    assert page.locator(".sheet .check-row:has-text('Зняття в банкоматі') input").is_checked()
    page.click(".sheet button:has-text('Почати')")
    expect(page.locator(".banner")).to_contain_text("📥", timeout=10000)
    for _ in range(600):  # wait_for_function блокує CSP застосунку — опитуємо самі
        if page.evaluate("window.__fv.state.records.length") > 400:
            break
        page.wait_for_timeout(200)
    page.click(".tab:has-text('Налаштування')")
    page.click("text=Заблокувати зараз")
    page.wait_for_selector(".pin-pad")
    page.wait_for_timeout(1500)
    mid = page.evaluate("window.__fv.state.records.length")
    pin(page, PIN)
    page.wait_for_selector(".tabbar", timeout=15000)
    expect(page.locator("#toast")).to_contain_text("на паузі", timeout=8000)
    page.evaluate("window.__monoRateMs = 30")
    page.click(".tab:has-text('Налаштування')")
    page.click("text=▶️ Імпорт історії: продовжити")
    page.click(".sheet button:has-text('Продовжити')")
    expect(page.locator("#toast")).to_contain_text("Історію завантажено", timeout=600000)

    res = page.evaluate("""() => {
      const r = window.__fv.state.records;
      const ext = r.flatMap(x => [x.ext, x.ext2].filter(Boolean));
      return { n: r.length, own: r.filter(x => x.t === 'x' && x.n === 'Між своїми картками').length,
               atm: r.filter(x => x.cat === '🏧 Зняття готівки').length, ext: ext.length, uniq: new Set(ext).size,
               metro: r.filter(x => (x.n || '').startsWith('Метро ')).length,
               job: !!window.__fv.state.settings.mono.history };
    }""")
    print(f"операцій у банку: {TOTAL}, пар переказів: {pairs}, банкоматів: {atm}; запитів до Моно: {state['calls']}; "
          f"після паузи було {mid}")
    print("результат:", res)
    assert res["n"] == EXPECTED, (res["n"], EXPECTED)
    assert res["own"] == pairs and res["atm"] == atm and res["metro"] == 1200
    assert res["ext"] == res["uniq"] == TOTAL, "дублі або втрачені операції"
    assert not res["job"]
    # повторна синхронізація — нічого нового
    page.click(".tab:has-text('Налаштування')")
    page.click("text=Синхронізувати зараз")
    expect(page.locator("#toast")).to_contain_text("Нових операцій немає", timeout=60000)
    # звіти: перекази між своїми картками не завищують витрати
    exp = page.evaluate("""async () => {
      const R = await import('/js/reports.js'); const S = await import('/js/store.js');
      const range = R.periodRange('month', '2025-06-15');
      return R.summarize(S.state.records, range, 'UAH', R.today()).expense;
    }""")
    want = sum(-it["amount"] for acc in items.values() for it in acc
               if it["amount"] < 0 and it["mcc"] != 4829 and ts(2025, 6, 1, 0) <= it["time"] < ts(2025, 7, 1, 0))
    assert exp == want, (exp, want)
    print("витрати за червень 2025:", exp, "= очікуване (без переказів між своїми картками)")
    print("помилки:", errors or "немає")
    b.close()
print("HISTORY OK")
