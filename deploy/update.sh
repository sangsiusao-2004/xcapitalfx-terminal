#!/usr/bin/env bash
# Cập nhật web lên bản mới nhất trên GitHub (chạy bằng root trên VPS):
#   sudo bash /opt/xcapital/deploy/update.sh
# Nếu kiểm thử lỗi thì DỪNG, bản đang chạy vẫn giữ nguyên.
set -euo pipefail
APP_DIR=/opt/xcapital
APP_USER=xcapital
# Chạy lệnh dưới người dùng của web, với HOME riêng (npm/git cần ghi bộ nhớ đệm vào đó).
as_app() { runuser -u "$APP_USER" -- env HOME="/home/$APP_USER" "$@"; }

if [ "$(id -u)" -ne 0 ]; then echo "Hãy chạy bằng root: sudo bash $0"; exit 1; fi

cd "$APP_DIR"
OLD=$(as_app git rev-parse --short HEAD)
as_app git pull --ff-only
NEW=$(as_app git rev-parse --short HEAD)
echo "Mã nguồn: $OLD -> $NEW"

if ! as_app bash -c "cd '$APP_DIR' && npm ci && npm test"; then
  echo "!! Bản mới không qua kiểm thử. Quay về bản cũ $OLD, web vẫn chạy như trước."
  as_app git reset --hard "$OLD"
  as_app bash -c "cd '$APP_DIR' && npm ci"
  exit 1
fi

cp "$APP_DIR/deploy/xcapital.service" /etc/systemd/system/xcapital.service
systemctl daemon-reload
systemctl restart xcapital
sleep 2
if curl -fsS http://127.0.0.1:3000/api/health >/dev/null; then
  echo "Đã cập nhật và khởi động lại thành công."
else
  echo "!! Web không phản hồi sau khi khởi động lại. Xem log: journalctl -u xcapital -n 100"
  exit 1
fi
