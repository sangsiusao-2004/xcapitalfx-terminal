#!/usr/bin/env bash
# Cài XCapital AI lên VPS Ubuntu/Debian ĐANG CHẠY CÁC DỰ ÁN KHÁC, theo nguyên tắc
# "chỉ THÊM, không SỬA, không XOÁ bất cứ thứ gì của người khác".
#
#   BƯỚC 1 (nên làm): xem trước, không thay đổi gì trên máy:
#       sudo DRY_RUN=1 bash deploy/setup-vps.sh <ten-mien> <email>
#   BƯỚC 2: cài thật:
#       sudo bash deploy/setup-vps.sh <ten-mien> <email> [repo-url] [nhanh]
#
# Tuỳ chọn (biến môi trường): DRY_RUN=1 chỉ kiểm tra · NO_NGINX=1 không đụng Nginx/HTTPS/tường lửa
# BIND_HOST=172.18.0.1 nghe ở cổng mạng Docker (dùng với NO_NGINX=1 khi proxy chạy trong Docker)
# (tự gắn reverse proxy của bạn vào cổng in ra) · SKIP_HTTPS=1 bỏ qua bước cấp HTTPS ·
# PORT=3150 ép dùng một cổng · APP_DIR=/opt/xcapital đổi thư mục cài.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/lib.sh"

say()  { printf '%s\n' "$*"; }
step() { printf '\n==> %s\n' "$*"; }
warn() { printf '!! %s\n' "$*"; }
die()  { printf '\nDỪNG: %s\n' "$*" >&2; exit 1; }

DOMAIN="${1:-}"
EMAIL="${2:-}"
REPO="${3:-https://github.com/sangsiusao-2004/xcapitalfx-terminal.git}"
BRANCH="${4:-main}"
APP_DIR="${APP_DIR:-/opt/xcapital}"
APP_USER=xcapital
SERVICE=xcapital
PRIVATE_NODE_DIR="${PRIVATE_NODE_DIR:-/opt/xcapital-node}"
UNIT_DIR="${UNIT_DIR:-/etc/systemd/system}"   # chỉ đổi khi kiểm thử
NGINX_DIR="${NGINX_DIR:-/etc/nginx}"          # chỉ đổi khi kiểm thử
PRIVATE_NODE_VERSION=v22.11.0
DRY_RUN="${DRY_RUN:-0}"
NO_NGINX="${NO_NGINX:-0}"
SKIP_HTTPS="${SKIP_HTTPS:-0}"

[ -n "$DOMAIN" ] && [ -n "$EMAIL" ] || die "Thiếu tham số. Cách dùng: sudo DRY_RUN=1 bash deploy/setup-vps.sh xcapitalfx.net email-cua-ban@gmail.com"
valid_domain "$DOMAIN" || die "Tên miền '$DOMAIN' không hợp lệ."
valid_email "$EMAIL" || die "Email '$EMAIL' không hợp lệ."
[ "$(id -u)" -eq 0 ] || die "Hãy chạy bằng root: sudo bash $0 ..."
command -v apt-get >/dev/null || die "Script chỉ hỗ trợ Ubuntu/Debian (cần apt-get). Dùng NO_NGINX=1 và tự cài theo HUONG-DAN-VPS.md nếu máy khác."
command -v systemctl >/dev/null || die "Máy không chạy systemd."
command -v git >/dev/null || die "Chưa có git. Cài bằng: apt-get install -y git"
command -v ss >/dev/null || die "Thiếu lệnh ss (gói iproute2)."

as_app() { runuser -u "$APP_USER" -- env HOME="/home/$APP_USER" PATH="$NODE_DIR:$PATH" "$@"; }

# ============================================================
# GIAI ĐOẠN 1: KIỂM TRA (chỉ đọc, không thay đổi gì)
# ============================================================
step "Kiểm tra VPS (chưa thay đổi gì)"
ERRORS=()
NOTES=()
PLAN=()

# 1. Thư mục cài: không bao giờ ghi đè thư mục đã có dự án khác.
if [ -e "$APP_DIR" ] && [ -n "$(ls -A "$APP_DIR" 2>/dev/null)" ]; then
  ORIGIN=$(git -c safe.directory="$APP_DIR" -C "$APP_DIR" remote get-url origin 2>/dev/null || true)
  if [[ "$ORIGIN" == *xcapitalfx-terminal* ]]; then
    MODE=update
    NOTES+=("$APP_DIR đã là bản cài XCapital: sẽ cập nhật code, giữ nguyên .env và data/.")
    PLAN+=("Cập nhật code của XCapital (git pull --ff-only) trong $APP_DIR, giữ nguyên .env và data/")
  else
    ERRORS+=("$APP_DIR đã có dự án khác (không phải XCapital). Script sẽ không ghi đè. Đặt APP_DIR=/duong-dan-khac nếu muốn cài chỗ khác.")
    MODE=blocked
  fi
else
  MODE=fresh
  PLAN+=("Tạo thư mục $APP_DIR và tải code về đó")
fi

# 2. Tên dịch vụ systemd: không đè dịch vụ cùng tên của dự án khác.
UNIT=$UNIT_DIR/$SERVICE.service
if [ -f "$UNIT" ]; then
  EXIST_WD=$(sed -n 's/^WorkingDirectory=//p' "$UNIT" | head -n1)
  if [ "$EXIST_WD" != "$APP_DIR" ]; then
    ERRORS+=("Đã có dịch vụ systemd '$SERVICE' chạy ở '$EXIST_WD' (không phải $APP_DIR). Script sẽ không ghi đè.")
  else
    NOTES+=("Dịch vụ $SERVICE đã có, sẽ được cập nhật.")
  fi
fi

# 3. Cổng cho web: tự chọn cổng trống, không đụng cổng dự án khác đang dùng.
USED_PORTS=$(ss -ltn | parse_listen_ports)
if [ -f "$UNIT" ] && [ -n "$(unit_env "$UNIT" PORT)" ] && [ "$MODE" = update ]; then
  PORT=$(unit_env "$UNIT" PORT)
  NOTES+=("Giữ nguyên cổng $PORT đang dùng của XCapital.")
elif [ -n "${PORT:-}" ]; then
  if grep -qx "$PORT" <<<"$USED_PORTS"; then
    ERRORS+=("Cổng $PORT (do bạn chọn qua PORT=) đang có chương trình khác dùng.")
  fi
else
  PORT=$(pick_free_port 3100 3199 <<<"$USED_PORTS") || { ERRORS+=("Không còn cổng trống trong khoảng 3100-3199."); PORT=0; }
  PLAN+=("Dùng cổng nội bộ $PORT (chỉ 127.0.0.1, không mở ra ngoài)")
fi

# 3b. Địa chỉ nghe: mặc định 127.0.0.1. Cập nhật thì GIỮ địa chỉ đang dùng (ví dụ 172.18.0.1 khi proxy
#     chạy trong Docker), nếu không chạy lại script sẽ làm proxy mất kết nối (502).
if [ -n "${BIND_HOST:-}" ]; then
  :
elif [ -f "$UNIT" ] && [ "$MODE" = update ] && [ -n "$(unit_env "$UNIT" HOST)" ]; then
  BIND_HOST=$(unit_env "$UNIT" HOST)
  [ "$BIND_HOST" = 127.0.0.1 ] || NOTES+=("Giữ nguyên địa chỉ nghe $BIND_HOST đang dùng của XCapital.")
else
  BIND_HOST=127.0.0.1
fi
if ! valid_bind_host "$BIND_HOST"; then
  ERRORS+=("BIND_HOST=$BIND_HOST không hợp lệ: chỉ nhận 127.x.x.x hoặc IP mạng nội bộ (10.x, 172.16-31.x, 192.168.x).")
elif [ "${BIND_HOST%%.*}" != 127 ] && [ "$NO_NGINX" != 1 ]; then
  ERRORS+=("Web đang/sẽ nghe ở $BIND_HOST (proxy trong Docker). Hãy chạy kèm NO_NGINX=1 để không tạo site Nginx trỏ sai địa chỉ.")
fi

# 4. Node.js: dùng Node của hệ thống nếu đủ mới, nếu không thì cài RIÊNG, không nâng cấp Node chung.
if SYS_NODE=$(find_system_node); then
  NODE_BIN=$SYS_NODE
  NODE_DIR=$(dirname "$NODE_BIN")
  NEED_PRIVATE_NODE=0
  NOTES+=("Dùng Node.js có sẵn ($("$SYS_NODE" -v)), không cài thêm hay nâng cấp.")
elif [ -x "$PRIVATE_NODE_DIR/bin/node" ]; then
  NODE_BIN="$PRIVATE_NODE_DIR/bin/node"
  NODE_DIR="$PRIVATE_NODE_DIR/bin"
  NEED_PRIVATE_NODE=0
  NOTES+=("Dùng Node.js riêng đã cài ở $PRIVATE_NODE_DIR.")
else
  NODE_BIN="$PRIVATE_NODE_DIR/bin/node"
  NODE_DIR="$PRIVATE_NODE_DIR/bin"
  NEED_PRIVATE_NODE=1
  PLAN+=("Cài Node.js $PRIVATE_NODE_VERSION RIÊNG vào $PRIVATE_NODE_DIR (không đụng Node của hệ thống/dự án khác)")
fi

# 5. Nginx, cổng 80/443 và tên miền.
CONF_NAME="xcapital-$DOMAIN.conf"
if [ "$NO_NGINX" != 1 ]; then
  FOREIGN=$(ss -ltnp | foreign_web_listeners || true)
  if [ -n "$FOREIGN" ]; then
    ERRORS+=("Cổng 80/443 đang do chương trình khác giữ (không phải Nginx): $(echo "$FOREIGN" | tr '\n' ' '). Chạy lại với NO_NGINX=1 rồi tự gắn reverse proxy vào cổng $PORT.")
  fi
  if [ -d "$NGINX_DIR" ]; then
    # Cấu hình Nginx hiện tại phải đang chạy được. Nếu đã hỏng sẵn từ trước thì không thêm gì,
    # để khỏi lẫn lộn lỗi cũ với lỗi do mình.
    if command -v nginx >/dev/null && ! nginx -t >/dev/null 2>&1; then
      ERRORS+=("Cấu hình Nginx hiện tại ĐÃ LỖI sẵn (nginx -t báo lỗi) trước khi script làm gì. Hãy sửa trước rồi chạy lại; script không thêm gì để tránh nhầm lẫn.")
    fi
    if [ -d "$NGINX_DIR/sites-available" ]; then CONF_DIR=$NGINX_DIR/sites-available; else CONF_DIR=$NGINX_DIR/conf.d; fi
    OWN_CANON=$(readlink -f "$CONF_DIR/$CONF_NAME" 2>/dev/null || echo "$CONF_DIR/$CONF_NAME")
    mapfile -t NGX_FILES < <(ls "$NGINX_DIR/nginx.conf" "$NGINX_DIR"/sites-available/* "$NGINX_DIR"/sites-enabled/* "$NGINX_DIR"/conf.d/* 2>/dev/null || true)
    CONFLICTS=$(nginx_domain_conflicts "$DOMAIN" "$OWN_CANON" "${NGX_FILES[@]}" | sort -u || true)
    if [ -n "$CONFLICTS" ]; then
      ERRORS+=("Tên miền $DOMAIN đã được khai báo trong Nginx ở: $(echo "$CONFLICTS" | tr '\n' ' '). Script sẽ không sửa cấu hình của dự án khác.")
    fi
    NOTES+=("Nginx đã có: sẽ THÊM một file riêng $CONF_DIR/$CONF_NAME, không sửa file nào khác.")
    PLAN+=("Thêm file Nginx $CONF_DIR/$CONF_NAME, kiểm tra bằng 'nginx -t', rồi nạp lại nhẹ (reload, không khởi động lại)")
  else
    PLAN+=("Cài Nginx mới (máy chưa có) và thêm site cho $DOMAIN")
  fi
  if ufw_active; then
    PLAN+=("Tường lửa ufw đang bật: chỉ THÊM luật cho cổng 80/443 (không bật/tắt/đặt lại gì)")
  else
    NOTES+=("Tường lửa ufw không bật: script sẽ KHÔNG bật nó, để khỏi chặn nhầm dịch vụ khác.")
  fi
  [ "$SKIP_HTTPS" = 1 ] || PLAN+=("Cấp chứng chỉ HTTPS Let's Encrypt cho $DOMAIN (chỉ sửa file Nginx của $DOMAIN)")
else
  NOTES+=("NO_NGINX=1: không đụng Nginx/HTTPS/tường lửa. Bạn tự trỏ reverse proxy tới 127.0.0.1:$PORT.")
fi

# 6. Thông tin tham khảo (cảnh báo, không chặn).
if getent hosts "$DOMAIN" >/dev/null 2>&1; then
  NOTES+=("DNS: $DOMAIN -> $(getent hosts "$DOMAIN" | awk '{print $1}' | head -n1); IP máy này: $(hostname -I 2>/dev/null | awk '{print $1}'). Hai IP phải khớp thì cấp HTTPS mới được.")
else
  warn "Tên miền $DOMAIN chưa phân giải được. Hãy trỏ bản ghi A về IP VPS trước khi cấp HTTPS."
fi
if ! curl -fsS -m 10 -o /dev/null https://api.binance.com/api/v3/ping 2>/dev/null; then
  warn "VPS không gọi được Binance (có thể máy đặt ở Mỹ bị chặn). Bot sẽ không lấy được nến vàng."
fi
if [ -r /proc/meminfo ]; then
  FREE_MB=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)
  [ "${FREE_MB:-0}" -ge 300 ] || warn "RAM còn trống chỉ ~${FREE_MB:-0}MB. Web giới hạn 512MB nên có thể thiếu."
fi
DISK_MB=$(df -Pm "$(dirname "$APP_DIR")" 2>/dev/null | awk 'NR==2 {print $4}' || true)
if [ -n "${DISK_MB:-}" ] && [ "$DISK_MB" -lt 1000 ] 2>/dev/null; then warn "Ổ đĩa còn trống chỉ ~${DISK_MB}MB (cần khoảng 1GB)."; fi

say "Các dự án/cổng đang có trên máy (chỉ để bạn đối chiếu): $(echo "$USED_PORTS" | tr '\n' ' ')"
for n in "${NOTES[@]:-}"; do [ -n "$n" ] && say " - $n"; done
if [ "${#ERRORS[@]}" -gt 0 ]; then
  printf '\nCÓ VẤN ĐỀ, script dừng và KHÔNG thay đổi gì trên máy:\n'
  for e in "${ERRORS[@]}"; do printf '  x %s\n' "$e"; done
  exit 1
fi

step "Kế hoạch (script sẽ làm đúng những việc này, không thêm)"
PLAN+=("Tạo người dùng hệ thống '$APP_USER' (không có quyền đăng nhập, không có quyền root) nếu chưa có")
PLAN+=("Tạo dịch vụ systemd '$SERVICE': luôn chạy, tự bật lại khi lỗi, giới hạn 512MB RAM / 60% một nhân CPU")
for p in "${PLAN[@]}"; do say " + $p"; done
say "Script KHÔNG làm: sửa/xoá site Nginx khác · nâng cấp gói hệ thống · cài Node chung · bật/đặt lại tường lửa · đụng thư mục dự án khác."

if [ "$DRY_RUN" = 1 ]; then
  say
  say "DRY_RUN=1: chỉ xem trước, chưa thay đổi gì. Muốn cài thật, chạy lại không có DRY_RUN=1."
  exit 0
fi
say
say "Bắt đầu sau 5 giây. Nhấn Ctrl+C nếu muốn huỷ."
sleep 5

# ============================================================
# GIAI ĐOẠN 2: CÀI ĐẶT
# ============================================================
rollback_service() {
  systemctl stop "$SERVICE" 2>/dev/null || true
  systemctl disable "$SERVICE" 2>/dev/null || true
}

step "1/8 Cài các gói còn thiếu (không nâng cấp gói đã có)"
apt-get update -y
PKGS=(ca-certificates openssl curl)
[ "$NEED_PRIVATE_NODE" = 1 ] && PKGS+=(xz-utils)
if [ "$NO_NGINX" != 1 ]; then
  command -v nginx >/dev/null || PKGS+=(nginx)
  if [ "$SKIP_HTTPS" != 1 ] && ! command -v certbot >/dev/null; then PKGS+=(certbot python3-certbot-nginx); fi
fi
apt-get install -y --no-install-recommends --no-upgrade "${PKGS[@]}"

step "2/8 Node.js"
if [ "$NEED_PRIVATE_NODE" = 1 ]; then
  case "$(uname -m)" in x86_64) ARCH=x64 ;; aarch64) ARCH=arm64 ;; *) die "Kiến trúc $(uname -m) chưa hỗ trợ cài Node riêng." ;; esac
  TMP=$(mktemp -d)
  trap 'rm -rf "$TMP"' EXIT
  TARBALL="node-$PRIVATE_NODE_VERSION-linux-$ARCH.tar.xz"
  curl -fsSL "https://nodejs.org/dist/$PRIVATE_NODE_VERSION/$TARBALL" -o "$TMP/$TARBALL"
  curl -fsSL "https://nodejs.org/dist/$PRIVATE_NODE_VERSION/SHASUMS256.txt" -o "$TMP/SHASUMS256.txt"
  (cd "$TMP" && grep " $TARBALL\$" SHASUMS256.txt | sha256sum -c -) || die "Sai mã kiểm tra (checksum) của Node.js, dừng để an toàn."
  mkdir -p "$PRIVATE_NODE_DIR"
  tar -xJf "$TMP/$TARBALL" -C "$PRIVATE_NODE_DIR" --strip-components=1
fi
"$NODE_BIN" -v

step "3/8 Người dùng hệ thống '$APP_USER'"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --home-dir "/home/$APP_USER" --shell /usr/sbin/nologin "$APP_USER"

step "4/8 Mã nguồn"
if [ "$MODE" = fresh ]; then
  mkdir -p "$APP_DIR"
  chown "$APP_USER:$APP_USER" "$APP_DIR"
  as_app git clone --branch "$BRANCH" "$REPO" "$APP_DIR" || die "Không tải được repo $REPO. Repo riêng tư thì cần Deploy key (xem HUONG-DAN-VPS.md)."
else
  as_app git -C "$APP_DIR" pull --ff-only
fi
mkdir -p "$APP_DIR/data"
chown "$APP_USER:$APP_USER" "$APP_DIR/data"

if [ ! -f "$APP_DIR/.env" ]; then
  cp "$APP_DIR/.env.example" "$APP_DIR/.env"
  chown "$APP_USER:$APP_USER" "$APP_DIR/.env"
  chmod 600 "$APP_DIR/.env"
  say
  say "Đã tạo $APP_DIR/.env từ mẫu. Điền các khoá bí mật (giống trên Render) rồi chạy lại ĐÚNG lệnh này:"
  say "    nano $APP_DIR/.env"
  say "(Chưa có gì chạy; các gói và code đã sẵn sàng. Chưa thay đổi Nginx/dịch vụ.)"
  exit 0
fi
chown "$APP_USER:$APP_USER" "$APP_DIR/.env"
chmod 600 "$APP_DIR/.env"
if ! grep -qE '^SESSION_SECRET=.+' "$APP_DIR/.env"; then
  sed -i '/^SESSION_SECRET=/d' "$APP_DIR/.env"
  echo "SESSION_SECRET=$(openssl rand -hex 32)" >>"$APP_DIR/.env"
  say "   Đã tự sinh SESSION_SECRET."
fi

step "5/8 Cài thư viện, đóng gói giao diện, chạy kiểm thử"
as_app bash -c "cd '$APP_DIR' && npm ci --no-audit --no-fund && HOST=127.0.0.1 npm test" || die "Kiểm thử thất bại. Chưa thay đổi dịch vụ hay Nginx. Xem lỗi ở trên."

step "6/8 Dịch vụ chạy nền ($SERVICE)"
render_template "$APP_DIR/deploy/xcapital.service" PORT="$PORT" HOST="$BIND_HOST" NODE="$NODE_BIN" APP_DIR="$APP_DIR" >"$UNIT.new"
[ -f "$UNIT" ] && ! cmp -s "$UNIT" "$UNIT.new" && cp "$UNIT" "$UNIT.bak.$(date +%Y%m%d%H%M%S)"
mv "$UNIT.new" "$UNIT"
systemctl daemon-reload
systemctl enable "$SERVICE"
systemctl restart "$SERVICE"
OK=0
for _ in $(seq 1 20); do
  if curl -fsS -m 3 "http://$BIND_HOST:$PORT/api/health" >/dev/null 2>&1; then OK=1; break; fi
  sleep 1
done
if [ "$OK" != 1 ]; then
  rollback_service
  journalctl -u "$SERVICE" -n 30 --no-pager || true
  die "Web không khởi động được trên cổng $PORT. Đã tắt dịch vụ $SERVICE, Nginx và dự án khác chưa bị đụng tới."
fi
say "   Web đang chạy ở $BIND_HOST:$PORT"

if [ "$NO_NGINX" = 1 ]; then
  say
  say "XONG (không đụng Nginx). Trỏ reverse proxy của bạn tới http://$BIND_HOST:$PORT"
  say "Nhớ truyền các header: Host, X-Forwarded-For (ghi đè bằng \$remote_addr), X-Forwarded-Proto."
  exit 0
fi

step "7/8 Nginx (thêm 1 file riêng, kiểm tra trước khi nạp)"
if [ -d "$NGINX_DIR/sites-available" ]; then
  CONF_FILE="$NGINX_DIR/sites-available/$CONF_NAME"
  LINK="$NGINX_DIR/sites-enabled/$CONF_NAME"
else
  CONF_FILE="$NGINX_DIR/conf.d/$CONF_NAME"
  LINK=""
fi
[ -f "$CONF_FILE" ] && cp "$CONF_FILE" "$CONF_FILE.bak.$(date +%Y%m%d%H%M%S)"
render_template "$APP_DIR/deploy/nginx-xcapital.conf" DOMAIN="$DOMAIN" PORT="$PORT" >"$CONF_FILE"
[ -n "$LINK" ] && ln -sf "$CONF_FILE" "$LINK"
if ! nginx -t 2>/dev/null; then
  rm -f "$CONF_FILE" ${LINK:+"$LINK"}
  nginx -t || true
  die "Cấu hình Nginx lỗi sau khi thêm site. Đã gỡ file vừa thêm; các site khác nguyên vẹn."
fi
if systemctl is-active --quiet nginx; then systemctl reload nginx; else systemctl enable --now nginx; fi
say "   Đã thêm $CONF_FILE và nạp lại Nginx."

if ufw_active; then
  if ufw_has_profile 'Nginx Full'; then ufw allow 'Nginx Full' >/dev/null; else ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; fi
  say "   Đã thêm luật tường lửa cho cổng 80/443."
fi

step "8/8 HTTPS miễn phí (Let's Encrypt)"
if [ "$SKIP_HTTPS" = 1 ]; then
  say "   Bỏ qua (SKIP_HTTPS=1). Web chạy ở http://$DOMAIN"
else
  DOMS=(-d "$DOMAIN")
  getent hosts "www.$DOMAIN" >/dev/null 2>&1 && DOMS+=(-d "www.$DOMAIN")
  if certbot --nginx "${DOMS[@]}" --cert-name "$DOMAIN" --non-interactive --agree-tos -m "$EMAIL" --redirect; then
    say "   Đã bật HTTPS."
  else
    warn "Chưa cấp được HTTPS (thường do DNS chưa trỏ đúng hoặc cổng 80/443 bị chặn ở nhà cung cấp VPS)."
    warn "Web vẫn chạy ở http://$DOMAIN. Sửa DNS/cổng rồi chạy lại đúng lệnh cài để thử cấp lại."
  fi
fi

say
say "XONG. Mở https://$DOMAIN"
say "Xem log:        journalctl -u $SERVICE -f"
say "Cập nhật code:  sudo bash $APP_DIR/deploy/update.sh"
say "Gỡ cài đặt:     sudo bash $APP_DIR/deploy/uninstall.sh $DOMAIN"
