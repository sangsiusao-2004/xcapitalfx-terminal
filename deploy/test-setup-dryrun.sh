#!/usr/bin/env bash
# Mô phỏng giai đoạn KIỂM TRA của setup-vps.sh trên nhiều kiểu VPS giả lập (đang chạy nhiều dự án,
# Apache giữ cổng 80, trùng tên miền, thư mục đã có dự án khác...). Chạy: bash deploy/test-setup-dryrun.sh
# Không cần root, không đụng gì vào hệ thống thật: mọi lệnh hệ thống được thay bằng bản giả trong thư mục tạm.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SETUP="$HERE/setup-vps.sh"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
PASS=0
FAIL=0

mkdir -p "$T/bin"
mk() { printf '#!/bin/sh\n%s\n' "$2" >"$T/bin/$1"; chmod +x "$T/bin/$1"; }
mk id '[ "$1" = "-u" ] && echo 0 || exec /usr/bin/id "$@"'
mk apt-get 'exit 0'
mk systemctl 'exit 0'
mk ss 'cat "$SS_FIXTURE"'
mk ufw 'case "$1" in status) echo "Status: ${UFW_STATE:-inactive}";; app) echo "Available applications:"; echo "  Nginx Full";; esac'
mk curl 'exit ${BINANCE_RC:-0}'
mk getent 'echo "203.0.113.10 $2"'
mk hostname 'echo 203.0.113.10'
mk nginx 'exit ${NGINX_RC:-0}'
mk node_old '[ "$1" = "-v" ] && echo v18.19.1'

# VPS "bận": SSH, Nginx (80/443), hai dự án Node ở 3000/3001, một dự án Python ở 3100, Postgres.
cat >"$T/ss_busy" <<'EOF'
State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process
LISTEN 0      128          0.0.0.0:22        0.0.0.0:*     users:(("sshd",pid=800,fd=3))
LISTEN 0      511          0.0.0.0:80        0.0.0.0:*     users:(("nginx",pid=900,fd=6))
LISTEN 0      511          0.0.0.0:443       0.0.0.0:*     users:(("nginx",pid=900,fd=7))
LISTEN 0      511        127.0.0.1:3000      0.0.0.0:*     users:(("node",pid=1200,fd=18))
LISTEN 0      511                *:3001            *:*     users:(("node",pid=1300,fd=19))
LISTEN 0      511             [::]:3100         [::]:*     users:(("python3",pid=1400,fd=5))
LISTEN 0      200        127.0.0.1:5432      0.0.0.0:*     users:(("postgres",pid=1500,fd=6))
EOF
sed 's/"nginx"/"apache2"/g' "$T/ss_busy" >"$T/ss_apache"

fresh_world() { # tạo lại "hệ thống" giả: nginx có 2 site của dự án khác, không có dịch vụ xcapital, APP_DIR chưa có
  rm -rf "$T/w"
  mkdir -p "$T/w/nginx/sites-available" "$T/w/nginx/sites-enabled" "$T/w/nginx/conf.d" "$T/w/systemd"
  printf 'server { listen 80; server_name shop.example.org; }\n' >"$T/w/nginx/sites-available/shop"
  printf 'server { listen 80 default_server; server_name _; }\n' >"$T/w/nginx/sites-available/default"
  ln -s "$T/w/nginx/sites-available/shop" "$T/w/nginx/sites-enabled/shop" 2>/dev/null || cp "$T/w/nginx/sites-available/shop" "$T/w/nginx/sites-enabled/shop"
  printf 'user www-data;\nhttp { include /etc/nginx/sites-enabled/*; }\n' >"$T/w/nginx/nginx.conf"
}

snapshot() { (cd "$T/w" && find . -type f -o -type l | sort | while read -r f; do printf '%s %s\n' "$f" "$(cksum <"$f" 2>/dev/null)"; done); }

OUT=""
RC=0
run_setup() { # tham số: các biến môi trường bổ sung dạng K=V ... -- rồi tham số của script
  local envs=()
  while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do envs+=("$1"); shift; done
  shift
  OUT=$(env PATH="$T/bin:$PATH" DRY_RUN=1 APP_DIR="$T/w/app" UNIT_DIR="$T/w/systemd" NGINX_DIR="$T/w/nginx" \
    PRIVATE_NODE_DIR="$T/w/node" "${envs[@]}" bash "$SETUP" "$@" 2>&1)
  RC=$?
}

expect() { # expect "tên" mã_thoát chuỗi_phải_có [chuỗi_phải_có ...]
  local name=$1 want_rc=$2 s ok=1
  shift 2
  [ "$RC" = "$want_rc" ] || ok=0
  for s in "$@"; do [[ "$OUT" == *"$s"* ]] || ok=0; done
  if [ "$ok" = 1 ]; then
    PASS=$((PASS + 1)); echo "  ✓ $name"
  else
    FAIL=$((FAIL + 1)); echo "  ✗ $name (mã thoát $RC, mong đợi $want_rc)"
    for s in "$@"; do [[ "$OUT" == *"$s"* ]] || echo "      thiếu chuỗi: $s"; done
    echo "$OUT" | sed 's/^/      | /' | head -25
  fi
}
absent() { # absent "tên" chuỗi_không_được_có
  if [[ "$OUT" == *"$2"* ]]; then FAIL=$((FAIL + 1)); echo "  ✗ $1 (không được có: $2)"; else PASS=$((PASS + 1)); echo "  ✓ $1"; fi
}

D=example.com
E=admin@example.com

echo "Kịch bản 1: VPS đang chạy nhiều dự án, cài mới (DRY_RUN) — phải không thay đổi GÌ"
fresh_world; BEFORE=$(snapshot)
run_setup SS_FIXTURE="$T/ss_busy" UFW_STATE=active -- $D $E
AFTER=$(snapshot)
expect "kiểm tra xong, thoát 0, chỉ xem trước" 0 "DRY_RUN=1: chỉ xem trước" "Kế hoạch"
expect "bỏ qua các cổng 3000, 3001, 3100 của dự án khác, chọn 3101" 0 "cổng nội bộ 3101"
expect "thêm MỘT file Nginx riêng, không sửa file khác" 0 "THÊM một file riêng" "xcapital-example.com.conf"
expect "ufw đang bật: chỉ thêm luật, không bật/tắt" 0 "chỉ THÊM luật cho cổng 80/443"
expect "cam kết những việc KHÔNG làm" 0 "Script KHÔNG làm" "nâng cấp gói hệ thống"
check_same() { if [ "$BEFORE" = "$AFTER" ] && [ ! -e "$T/w/app" ] && [ ! -e "$T/w/systemd/xcapital.service" ]; then PASS=$((PASS + 1)); echo "  ✓ KHÔNG thay đổi dù chỉ một file (mã băm trước = sau, không tạo thư mục app, không tạo dịch vụ)"; else FAIL=$((FAIL + 1)); echo "  ✗ DRY_RUN đã làm thay đổi hệ thống!"; diff <(echo "$BEFORE") <(echo "$AFTER"); fi; }
check_same

echo "Kịch bản 2: ufw đang tắt — không được tự bật"
fresh_world
run_setup SS_FIXTURE="$T/ss_busy" UFW_STATE=inactive -- $D $E
expect "báo sẽ KHÔNG bật ufw" 0 "sẽ KHÔNG bật nó"
absent "kế hoạch không có việc bật tường lửa" "ufw --force enable"

echo "Kịch bản 3: không có Node mới → cài RIÊNG, không đụng Node chung"
fresh_world
mkdir -p "$T/oldnode" && cp "$T/bin/node_old" "$T/oldnode/node"
run_setup SS_FIXTURE="$T/ss_busy" PATH="$T/oldnode:$T/bin:$PATH" -- $D $E
expect "kế hoạch cài Node riêng vào thư mục riêng" 0 "Node.js v22.11.0 RIÊNG" "không đụng Node của hệ thống"

echo "Kịch bản 4: Apache đang giữ cổng 80/443"
fresh_world; BEFORE=$(snapshot)
run_setup SS_FIXTURE="$T/ss_apache" -- $D $E
AFTER=$(snapshot)
expect "dừng, nêu rõ chương trình đang giữ cổng, gợi ý NO_NGINX=1" 1 "apache2" "NO_NGINX=1" "KHÔNG thay đổi gì"
check_same

echo "Kịch bản 5: NO_NGINX=1 (Apache giữ 80/443) — vẫn cài được phần web, không đụng Nginx"
fresh_world
run_setup SS_FIXTURE="$T/ss_apache" NO_NGINX=1 -- $D $E
expect "chấp nhận, nói rõ không đụng Nginx" 0 "NO_NGINX=1: không đụng Nginx" "cổng nội bộ 3101"
absent "không có kế hoạch sửa Nginx/HTTPS" "Thêm file Nginx"

echo "Kịch bản 6: thư mục cài đã có dự án khác"
fresh_world; mkdir -p "$T/w/app"; echo "du-an-cua-nguoi-khac" >"$T/w/app/index.js"; BEFORE=$(snapshot)
run_setup SS_FIXTURE="$T/ss_busy" -- $D $E
AFTER=$(snapshot)
expect "từ chối ghi đè" 1 "đã có dự án khác" "không ghi đè"
[ "$BEFORE" = "$AFTER" ] && { PASS=$((PASS + 1)); echo "  ✓ file của dự án kia còn nguyên"; } || { FAIL=$((FAIL + 1)); echo "  ✗ file bị thay đổi"; }

echo "Kịch bản 7: tên miền đã được dự án khác khai báo trong Nginx"
fresh_world; printf 'server {\n  listen 80;\n  server_name  other.com   example.com;\n}\n' >"$T/w/nginx/sites-available/cua-nguoi-khac"
run_setup SS_FIXTURE="$T/ss_busy" -- $D $E
expect "từ chối, không sửa cấu hình của dự án kia" 1 "đã được khai báo trong Nginx" "không sửa cấu hình của dự án khác"

echo "Kịch bản 8: đã có dịch vụ systemd trùng tên nhưng chạy ở thư mục khác"
fresh_world; printf '[Service]\nWorkingDirectory=/srv/du-an-khac\nExecStart=/usr/bin/node app.js\n' >"$T/w/systemd/xcapital.service"
run_setup SS_FIXTURE="$T/ss_busy" -- $D $E
expect "từ chối ghi đè dịch vụ của dự án khác" 1 "Đã có dịch vụ systemd 'xcapital'" "không ghi đè"

echo "Kịch bản 9: cập nhật bản XCapital đã cài (giữ nguyên cổng cũ)"
fresh_world; mkdir -p "$T/w/app" && (cd "$T/w/app" && git init -q && git remote add origin https://github.com/sangsiusao-2004/xcapitalfx-terminal.git && echo x >a && cat >/dev/null)
printf '[Service]\nWorkingDirectory=%s\nEnvironment=PORT=3105\nExecStart=/usr/bin/node backend/server.js\n' "$T/w/app" >"$T/w/systemd/xcapital.service"
run_setup SS_FIXTURE="$T/ss_busy" -- $D $E
expect "nhận ra bản đã cài, giữ cổng 3105, cập nhật chứ không cài mới" 0 "đã là bản cài XCapital" "Giữ nguyên cổng 3105" "Cập nhật code"

echo "Kịch bản 10: cổng do người dùng ép đang bị dùng"
fresh_world
run_setup SS_FIXTURE="$T/ss_busy" PORT=3000 -- $D $E
expect "từ chối dùng cổng 3000 của dự án khác" 1 "Cổng 3000" "đang có chương trình khác dùng"

echo "Kịch bản 11: tham số nguy hiểm (chống chèn lệnh vào cấu hình)"
fresh_world
run_setup SS_FIXTURE="$T/ss_busy" -- 'a.com; } server { listen 1' $E
expect "tên miền chứa ký tự lạ bị chặn" 1 "không hợp lệ"
run_setup SS_FIXTURE="$T/ss_busy" -- $D 'x@y; rm -rf /'
expect "email chứa ký tự lạ bị chặn" 1 "không hợp lệ"

echo "Kịch bản 12: Nginx của VPS đã hỏng sẵn từ trước"
fresh_world; BEFORE=$(snapshot)
run_setup SS_FIXTURE="$T/ss_busy" NGINX_RC=1 -- $D $E
AFTER=$(snapshot)
expect "từ chối thêm gì vào Nginx đang hỏng" 1 "ĐÃ LỖI sẵn" "không thêm gì"
check_same

echo "Kịch bản 14: VPS thật — Caddy trong Docker giữ 80/443, XCapital nghe ở cổng mạng Docker 172.18.0.1"
sed 's/"nginx"/"docker-proxy"/g' "$T/ss_busy" >"$T/ss_docker"
fresh_world; mkdir -p "$T/w/app" && (cd "$T/w/app" && git init -q && git remote add origin https://github.com/sangsiusao-2004/xcapitalfx-terminal.git)
printf '[Service]\nWorkingDirectory=%s\nEnvironment=PORT=3101\nEnvironment=HOST=172.18.0.1\nExecStart=/usr/bin/node backend/server.js\n' "$T/w/app" >"$T/w/systemd/xcapital.service"
run_setup SS_FIXTURE="$T/ss_docker" NO_NGINX=1 -- $D $E
expect "cập nhật: GIỮ địa chỉ nghe 172.18.0.1 và cổng 3101 (không làm Caddy mất kết nối)" 0 "Giữ nguyên địa chỉ nghe 172.18.0.1" "Giữ nguyên cổng 3101"
run_setup SS_FIXTURE="$T/ss_docker" -- $D $E
expect "quên NO_NGINX=1 khi đang nghe 172.18.0.1: dừng, không tạo site Nginx trỏ sai" 1 "NO_NGINX=1" "KHÔNG thay đổi gì"

echo "Kịch bản 15: BIND_HOST nguy hiểm bị chặn (không bao giờ mở web thẳng ra Internet)"
for bad in 0.0.0.0 203.0.113.10 "127.0.0.1;rm -rf /"; do
  fresh_world
  run_setup SS_FIXTURE="$T/ss_apache" NO_NGINX=1 BIND_HOST="$bad" -- $D $E
  expect "từ chối BIND_HOST='$bad'" 1 "BIND_HOST=" "không hợp lệ"
done
fresh_world
run_setup SS_FIXTURE="$T/ss_apache" NO_NGINX=1 BIND_HOST=172.18.0.1 -- $D $E
expect "chấp nhận BIND_HOST=172.18.0.1 khi cài mới với NO_NGINX=1" 0 "DRY_RUN=1: chỉ xem trước"

echo "Kịch bản 13: thiếu tham số"
run_setup SS_FIXTURE="$T/ss_busy" --
expect "báo cách dùng" 1 "Thiếu tham số"

echo
echo "$PASS đạt, $FAIL lỗi"
[ "$FAIL" -eq 0 ]
