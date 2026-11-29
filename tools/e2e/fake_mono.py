"""Підроблений Monobank API для тестів (для режиму «через сервер»)."""
import json
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

NOW = int(time.time())
ACCOUNTS = [
    {"id": "acc_black", "sendId": "x", "currencyCode": 980, "balance": 1234500, "creditLimit": 0, "type": "black",
     "cashbackType": "UAH", "maskedPan": ["537541******1234"], "iban": "UA00"},
    {"id": "acc_usd", "sendId": "y", "currencyCode": 840, "balance": 0, "creditLimit": 0, "type": "black",
     "cashbackType": "UAH", "maskedPan": ["444111******9999"], "iban": "UA01"},
]
STATEMENT = [
    {"id": "st1", "time": NOW - 3600, "description": "Сільпо", "mcc": 5411, "originalMcc": 5411, "hold": False,
     "amount": -45050, "operationAmount": -45050, "currencyCode": 980, "commissionRate": 0, "cashbackAmount": 0, "balance": 1234500},
    {"id": "st2", "time": NOW - 7200, "description": "Uklon", "mcc": 4121, "originalMcc": 4121, "hold": False,
     "amount": -18900, "operationAmount": -18900, "currencyCode": 980, "commissionRate": 0, "cashbackAmount": 0, "balance": 1279550},
    {"id": "st3", "time": NOW - 86400, "description": "Зарплата за листопад", "mcc": 4829, "originalMcc": 4829, "hold": False,
     "amount": 3200000, "operationAmount": 3200000, "currencyCode": 980, "commissionRate": 0, "cashbackAmount": 0, "balance": 1298450},
]
LOG = []


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        LOG.append(("GET", self.path, self.headers.get("X-Token")))
        if self.path == "/personal/client-info":
            self.reply(200, {"clientId": "c1", "name": "Руслан", "webHookUrl": "", "permissions": "psfj", "accounts": ACCOUNTS, "jars": []})
        elif self.path.startswith("/personal/statement/acc_black/"):
            self.reply(200, STATEMENT)
        elif self.path.startswith("/personal/statement/"):
            self.reply(200, [])
        elif self.path == "/__log":
            self.reply(200, LOG)
        else:
            self.reply(404, {"errorDescription": "not found"})

    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0))
        body = json.loads(self.rfile.read(n) or b"{}")
        LOG.append(("POST", self.path, body))
        self.reply(200, {})


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()
