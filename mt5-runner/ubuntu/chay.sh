#!/bin/bash
# Chạy (hoặc cập nhật) khu MT5 trên VPS. Không đụng tới web hay dự án khác: chỉ tạo đúng một container tên xcapital-mt5.
# Máy bận thì web và dự án khác được dùng CPU trước, MT5 nhường (--cpu-shares).
#   bash chay.sh [ảnh]     mặc định xcapital-mt5:moi
# Vượt giới hạn RAM thì chỉ MT5 trong khu này bị tắt rồi tự mở lại, web và dự án khác không bị ảnh hưởng.
set -euo pipefail
IMAGE=${1:-xcapital-mt5:moi}; NAME=${XC_NAME:-xcapital-mt5}; PORT=${XC_PORT:-39500}; RAM=${XC_RAM:-1400m}; MAX=${XC_MAX:-4}
docker image inspect "$IMAGE" >/dev/null
# Mở thử MT5 trước. Máy này không chạy được thì dừng ở đây, bản đang chạy vẫn còn nguyên.
docker run --rm --init --memory "$RAM" --memory-swap "$RAM" --cpus 1.5 --pids-limit 800 --shm-size 16m --cap-drop ALL --security-opt no-new-privileges "$IMAGE" node /opt/runner/thu-mo.js
if docker container inspect "$NAME" >/dev/null 2>&1; then docker stop -t 40 "$NAME" >/dev/null; docker rm "$NAME" >/dev/null; fi
docker run -d --name "$NAME" --restart unless-stopped --init \
  --memory "$RAM" --memory-swap "$RAM" --cpus 1.5 --cpu-shares 256 --pids-limit 800 --shm-size 16m \
  --cap-drop ALL --security-opt no-new-privileges --log-opt max-size=5m --log-opt max-file=3 \
  -p "127.0.0.1:$PORT:39500" -v "$NAME-data:/data" -e MT5_RUNNER_MAX="$MAX" "$IMAGE" >/dev/null
for _ in $(seq 60); do docker logs "$NAME" 2>&1 | grep -q 'sẵn sàng' && break; sleep 1; done
docker logs --tail 3 "$NAME"
