#!/usr/bin/env bash
# Gỡ XCapital AI khỏi VPS, chỉ xoá đúng những gì setup-vps.sh đã tạo cho XCapital:
#   sudo bash deploy/uninstall.sh <ten-mien>            # gỡ dịch vụ + site Nginx, GIỮ code, .env, data/
#   sudo bash deploy/uninstall.sh <ten-mien> --purge    # xoá luôn code, dữ liệu, Node riêng, chứng chỉ, người dùng
# Thêm --yes để bỏ qua câu hỏi xác nhận. Không đụng tới site Nginx hay dự án nào khác.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/lib.sh"

DOMAIN="${1:-}"
PURGE=0
YES=0
shift || true
for a in "$@"; do
  case "$a" in
    --purge) PURGE=1 ;;
    --yes) YES=1 ;;
    *) echo "Tham số lạ: $a"; exit 1 ;;
  esac
done

APP_DIR="${APP_DIR:-/opt/xcapital}"
APP_USER=xcapital
SERVICE=xcapital
PRIVATE_NODE_DIR="${PRIVATE_NODE_DIR:-/opt/xcapital-node}"
UNIT="${UNIT_DIR:-/etc/systemd/system}/$SERVICE.service"
NGINX_DIR="${NGINX_DIR:-/etc/nginx}"

die() { printf '\nDỪNG: %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die "Hãy chạy bằng root."
[ -n "$DOMAIN" ] && valid_domain "$DOMAIN" || die "Cách dùng: sudo bash deploy/uninstall.sh <ten-mien> [--purge] [--yes]"

echo "Sẽ làm:"
echo " - Tắt và xoá dịch vụ systemd '$SERVICE' (nếu có)"
echo " - Xoá file Nginx xcapital-$DOMAIN.conf (nếu có), kiểm tra bằng 'nginx -t' rồi nạp lại nhẹ"
if [ "$PURGE" = 1 ]; then
  echo " - XOÁ VĨNH VIỄN $APP_DIR (kể cả .env và data/), $PRIVATE_NODE_DIR, chứng chỉ HTTPS của $DOMAIN, người dùng '$APP_USER'"
else
  echo " - GIỮ NGUYÊN $APP_DIR (code, .env, data/) để bạn có thể cài lại"
fi
if [ "$YES" != 1 ]; then
  read -r -p "Gõ 'yes' để tiếp tục: " ans
  [ "$ans" = yes ] || die "Đã huỷ, chưa thay đổi gì."
fi

# 1. Dịch vụ (chỉ xoá nếu đúng là dịch vụ của thư mục XCapital)
if [ -f "$UNIT" ]; then
  WD=$(sed -n 's/^WorkingDirectory=//p' "$UNIT" | head -n1)
  if [ "$WD" = "$APP_DIR" ]; then
    systemctl stop "$SERVICE" 2>/dev/null || true
    systemctl disable "$SERVICE" 2>/dev/null || true
    rm -f "$UNIT"
    systemctl daemon-reload
    echo "Đã gỡ dịch vụ $SERVICE."
  else
    echo "Bỏ qua: $UNIT chạy ở '$WD', không phải của XCapital ($APP_DIR)."
  fi
fi

# 2. Nginx: chỉ xoá file mang đúng tên của XCapital
REMOVED=0
for f in "$NGINX_DIR/sites-enabled/xcapital-$DOMAIN.conf" "$NGINX_DIR/sites-available/xcapital-$DOMAIN.conf" "$NGINX_DIR/conf.d/xcapital-$DOMAIN.conf"; do
  if [ -e "$f" ] || [ -L "$f" ]; then rm -f "$f"; REMOVED=1; echo "Đã xoá $f"; fi
done
if [ "$REMOVED" = 1 ] && command -v nginx >/dev/null; then
  if nginx -t 2>/dev/null; then
    systemctl reload nginx 2>/dev/null || true
  else
    echo "!! 'nginx -t' báo lỗi SAU khi gỡ site XCapital (có thể do cấu hình khác, không phải của mình). Chưa nạp lại Nginx; hãy kiểm tra: nginx -t"
  fi
fi

# 3. Xoá hẳn (chỉ khi --purge)
if [ "$PURGE" = 1 ]; then
  command -v certbot >/dev/null && certbot delete --cert-name "$DOMAIN" --non-interactive 2>/dev/null || true
  ORIGIN=$(git -c safe.directory="$APP_DIR" -C "$APP_DIR" remote get-url origin 2>/dev/null || true)
  if [[ "$ORIGIN" == *xcapitalfx-terminal* ]] && [[ "$APP_DIR" == /opt/* ]]; then
    rm -rf -- "$APP_DIR"
    echo "Đã xoá $APP_DIR"
  else
    echo "Bỏ qua xoá $APP_DIR: không xác nhận được đó là thư mục XCapital."
  fi
  [[ "$PRIVATE_NODE_DIR" == /opt/xcapital-node* ]] && rm -rf -- "$PRIVATE_NODE_DIR"
  id "$APP_USER" >/dev/null 2>&1 && userdel -r "$APP_USER" 2>/dev/null || true
  echo "Đã dọn Node riêng, chứng chỉ và người dùng '$APP_USER'."
fi
echo "Xong."
