#!/bin/bash
# Перезапуск локального Worker з чистими базами: restart_worker.sh <назва>
NAME=${1:-e2e2}
pkill -f "worker/dev/server.mjs" ; pkill -f "node dev/server.mjs"; sleep 0.5
rm -f /tmp/fv-$NAME.db* /tmp/fv-$NAME-photos.db*
cd /home/claude/finvault/worker && DEV_MODE=1 DB_PATH=/tmp/fv-$NAME.db PHOTOS_PATH=/tmp/fv-$NAME-photos.db \
  MONO_API_URL=http://127.0.0.1:8070 nohup node dev/server.mjs > /tmp/worker-$NAME.log 2>&1 &
# застосунок і фейковий Монобанк, якщо не запущені
curl -sf -o /dev/null http://127.0.0.1:5500/ || (cd /home/claude/finvault/webapp && nohup python3 -m http.server 5500 --bind 127.0.0.1 > /tmp/static.log 2>&1 &)
curl -sf -o /dev/null http://127.0.0.1:8070/ 2>/dev/null || pgrep -f "fake_mono.py" >/dev/null || (cd /home/claude/e2e && nohup python3 fake_mono.py 8070 > /tmp/fake_mono.log 2>&1 &)
for i in $(seq 1 30); do curl -sf http://127.0.0.1:8787/api/health >/dev/null && curl -sf -o /dev/null http://127.0.0.1:5500/ && exit 0; sleep 0.2; done
echo "worker did not start"; cat /tmp/worker-$NAME.log; exit 1
