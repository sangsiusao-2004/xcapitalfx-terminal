#!/usr/bin/env bash
# Cập nhật XCapital AI lên bản mới nhất trên GitHub (chạy bằng root trên VPS):
#   sudo bash /opt/xcapital/deploy/update.sh
# Chỉ đụng tới thư mục và dịch vụ của XCapital. Bản mới lỗi kiểm thử hoặc không khởi động
# được thì TỰ QUAY VỀ bản cũ, web vẫn chạy như trước.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/lib.sh"

APP_DIR="${APP_DIR:-/opt/xcapital}"
APP_USER=xcapital
SERVICE=xcapital
UNIT="${UNIT_DIR:-/etc/systemd/system}/$SERVICE.service"

die() { printf '\nDỪNG: %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die "Hãy chạy bằng root: sudo bash $0"
[ -f "$UNIT" ] || die "Chưa thấy dịch vụ $SERVICE. Hãy chạy setup-vps.sh trước."

PORT=$(unit_env "$UNIT" PORT)
# Kiểm tra sức khoẻ ở ĐÚNG địa chỉ dịch vụ đang nghe (127.0.0.1, hoặc cổng mạng Docker như 172.18.0.1).
BIND_HOST=$(unit_env "$UNIT" HOST)
BIND_HOST=${BIND_HOST:-127.0.0.1}
NODE_BIN=$(unit_exec_bin "$UNIT")
NODE_DIR=$(dirname "$NODE_BIN")
[ -n "$PORT" ] && [ -x "$NODE_BIN" ] || die "Không đọc được cổng hoặc Node từ $UNIT."
as_app() { runuser -u "$APP_USER" -- env HOME="/home/$APP_USER" PATH="$NODE_DIR:$PATH" "$@"; }

healthy() {
  for _ in $(seq 1 20); do
    curl -fsS -m 3 "http://$BIND_HOST:$PORT/api/health" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

cd "$APP_DIR"
if [ -n "$(as_app git status --porcelain --untracked-files=no)" ]; then
  die "Code trên VPS đã bị sửa tay (git status không sạch). Hãy xử lý trước để khỏi mất thay đổi."
fi

OLD=$(as_app git rev-parse HEAD)
as_app git pull --ff-only
NEW=$(as_app git rev-parse HEAD)
echo "Mã nguồn: ${OLD:0:7} -> ${NEW:0:7}"

if [ "$OLD" = "$NEW" ]; then
  echo "Đã là bản mới nhất, không cần cập nhật."
  exit 0
fi

rollback() {
  echo "!! $1 Quay về bản cũ ${OLD:0:7}."
  as_app git reset --hard "$OLD"
  as_app bash -c "cd '$APP_DIR' && npm ci --no-audit --no-fund" || true
  systemctl restart "$SERVICE" || true
  healthy && echo "Web đã chạy lại bình thường ở bản cũ." || echo "!! Web chưa phản hồi, xem: journalctl -u $SERVICE -n 50"
  exit 1
}

as_app bash -c "cd '$APP_DIR' && npm ci --no-audit --no-fund && HOST=127.0.0.1 npm test" || rollback "Bản mới không qua kiểm thử."
systemctl restart "$SERVICE"
healthy || rollback "Bản mới không khởi động được."

echo "Đã cập nhật và khởi động lại thành công."
if as_app git diff --name-only "$OLD" "$NEW" -- deploy/ | grep -q .; then
  echo "Lưu ý: cấu hình trong deploy/ có thay đổi. Chạy lại setup-vps.sh (cùng tên miền) để áp dụng vào dịch vụ/Nginx."
fi
