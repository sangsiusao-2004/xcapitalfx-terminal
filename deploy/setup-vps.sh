#!/usr/bin/env bash
# Cài XCapital AI lên VPS Ubuntu/Debian (chạy MỘT lần, bằng root):
#   sudo bash setup-vps.sh <ten-mien> <email-nhan-thong-bao-ssl> [repo-url] [nhanh]
# Ví dụ:
#   sudo bash setup-vps.sh xcapitalfx.net ban@gmail.com
# Yêu cầu trước: bản ghi DNS (A) của tên miền đã trỏ về IP của VPS.
set -euo pipefail

DOMAIN="${1:?Thiếu tên miền. Ví dụ: sudo bash setup-vps.sh xcapitalfx.net ban@gmail.com}"
EMAIL="${2:?Thiếu email nhận thông báo chứng chỉ SSL}"
REPO="${3:-https://github.com/sangsiusao-2004/xcapitalfx-terminal.git}"
BRANCH="${4:-main}"
APP_DIR=/opt/xcapital
APP_USER=xcapital
PORT=3000

if [ "$(id -u)" -ne 0 ]; then echo "Hãy chạy bằng root: sudo bash $0 ..."; exit 1; fi
# Chạy lệnh dưới người dùng của web, với HOME riêng (npm/git cần ghi bộ nhớ đệm vào đó).
as_app() { runuser -u "$APP_USER" -- env HOME="/home/$APP_USER" "$@"; }

echo "==> 1/9 Cài gói hệ thống"
apt-get update -y
apt-get install -y curl git nginx certbot python3-certbot-nginx ufw ca-certificates openssl

echo "==> 2/9 Cài Node.js 22 LTS"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -v

echo "==> 3/9 Tạo người dùng riêng cho web (không có quyền root)"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --home-dir "/home/$APP_USER" --shell /usr/sbin/nologin "$APP_USER"

echo "==> 4/9 Tải mã nguồn vào $APP_DIR"
if [ ! -d "$APP_DIR/.git" ]; then
  mkdir -p "$APP_DIR"
  chown "$APP_USER:$APP_USER" "$APP_DIR"
  if ! as_app git clone --branch "$BRANCH" "$REPO" "$APP_DIR"; then
    echo "!! Không tải được repo. Nếu repo GitHub để riêng tư, hãy thêm Deploy key (xem deploy/HUONG-DAN-VPS.md) rồi chạy lại."
    exit 1
  fi
else
  as_app git -C "$APP_DIR" pull --ff-only
fi
mkdir -p "$APP_DIR/data"
chown -R "$APP_USER:$APP_USER" "$APP_DIR"

echo "==> 5/9 Kiểm tra file .env (khoá bí mật — KHÔNG bao giờ đưa lên GitHub)"
if [ ! -f "$APP_DIR/.env" ]; then
  cp "$APP_DIR/.env.example" "$APP_DIR/.env"
  chown "$APP_USER:$APP_USER" "$APP_DIR/.env"
  chmod 600 "$APP_DIR/.env"
  echo "!! Đã tạo $APP_DIR/.env từ mẫu. Mở file, điền các khoá giống trên Render (Supabase, email...),"
  echo "   rồi chạy lại đúng lệnh này:  nano $APP_DIR/.env"
  exit 1
fi
chmod 600 "$APP_DIR/.env"
# Tự sinh SESSION_SECRET nếu đang trống, để phiên đăng nhập không mất mỗi lần khởi động lại.
if ! grep -qE '^SESSION_SECRET=.+' "$APP_DIR/.env"; then
  sed -i '/^SESSION_SECRET=/d' "$APP_DIR/.env"
  echo "SESSION_SECRET=$(openssl rand -hex 32)" >> "$APP_DIR/.env"
  echo "   Đã tự sinh SESSION_SECRET."
fi

echo "==> 6/9 Cài thư viện, đóng gói giao diện, chạy kiểm thử"
as_app bash -c "cd '$APP_DIR' && npm ci && npm test"

echo "==> 7/9 Cài dịch vụ chạy nền (tự bật lại khi lỗi hoặc khi VPS khởi động)"
cp "$APP_DIR/deploy/xcapital.service" /etc/systemd/system/xcapital.service
systemctl daemon-reload
systemctl enable xcapital
systemctl restart xcapital
sleep 2
curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null && echo "   Web đang chạy ở 127.0.0.1:$PORT"

echo "==> 8/9 Cấu hình Nginx + tường lửa"
sed "s/TEN_MIEN/$DOMAIN/g" "$APP_DIR/deploy/nginx-xcapital.conf" > /etc/nginx/sites-available/xcapital
ln -sf /etc/nginx/sites-available/xcapital /etc/nginx/sites-enabled/xcapital
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl reload nginx
ufw allow OpenSSH
ufw allow 'Nginx Full'
ufw --force enable

echo "==> 9/9 Cài HTTPS miễn phí (Let's Encrypt)"
DOMAINS=(-d "$DOMAIN")
if getent hosts "www.$DOMAIN" >/dev/null; then DOMAINS+=(-d "www.$DOMAIN"); fi
certbot --nginx "${DOMAINS[@]}" --non-interactive --agree-tos -m "$EMAIL" --redirect

echo
echo "XONG. Mở https://$DOMAIN"
echo "Xem log:        journalctl -u xcapital -f"
echo "Cập nhật code:  sudo bash $APP_DIR/deploy/update.sh"
