#!/usr/bin/env bash
# Kiểm thử các hàm quyết định trong lib.sh bằng dữ liệu giả lập một VPS đang chạy nhiều dự án.
# Chạy: bash deploy/test-lib.sh   (không cần root, không đụng gì tới hệ thống)
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/lib.sh"

PASS=0
FAIL=0
check() { # check "tên" "mong đợi" "thực tế"
  if [ "$2" = "$3" ]; then
    PASS=$((PASS + 1))
    echo "  ✓ $1"
  else
    FAIL=$((FAIL + 1))
    echo "  ✗ $1"
    echo "      mong đợi: [$2]"
    echo "      thực tế : [$3]"
  fi
}

# VPS giả lập: SSH, Postgres, Nginx, và hai dự án khác đã chiếm cổng 3000, 3001, 3100.
SS_BUSY='State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process
LISTEN 0      4096   127.0.0.53%lo:53        0.0.0.0:*     users:(("systemd-resolve",pid=500,fd=14))
LISTEN 0      128          0.0.0.0:22        0.0.0.0:*     users:(("sshd",pid=800,fd=3))
LISTEN 0      511          0.0.0.0:80        0.0.0.0:*     users:(("nginx",pid=900,fd=6),("nginx",pid=901,fd=6))
LISTEN 0      511          0.0.0.0:443       0.0.0.0:*     users:(("nginx",pid=900,fd=7))
LISTEN 0      511        127.0.0.1:3000      0.0.0.0:*     users:(("node",pid=1200,fd=18))
LISTEN 0      511                *:3001            *:*     users:(("node",pid=1300,fd=19))
LISTEN 0      511             [::]:3100         [::]:*     users:(("python3",pid=1400,fd=5))
LISTEN 0      200        127.0.0.1:5432      0.0.0.0:*     users:(("postgres",pid=1500,fd=6))'

echo "Phát hiện cổng đang dùng"
check "đọc đủ cổng IPv4, IPv6, ký tự * và %lo" "22 53 80 443 3000 3001 3100 5432" "$(parse_listen_ports <<<"$SS_BUSY" | tr '\n' ' ' | sed 's/ $//')"

echo "Chọn cổng cho web (không bao giờ trùng dự án khác)"
check "bỏ qua 3100 đã có dự án khác, chọn 3101" "3101" "$(parse_listen_ports <<<"$SS_BUSY" | pick_free_port 3100 3199)"
check "VPS trống: chọn đúng cổng đầu khoảng" "3100" "$(printf '22\n80\n' | pick_free_port 3100 3199)"
check "không có dữ liệu cổng: chọn cổng đầu khoảng" "3100" "$(printf '' | pick_free_port 3100 3199)"
check "cổng 31000 không bị nhầm với 3100" "3100" "$(printf '31000\n' | pick_free_port 3100 3199)"
check "hết cổng trống thì báo lỗi" "FAIL" "$(printf '3100\n3101\n' | pick_free_port 3100 3101 >/dev/null && echo OK || echo FAIL)"

echo "Phát hiện chương trình khác giữ cổng 80/443"
check "chỉ nginx giữ 80/443: được dùng chung" "" "$(foreign_web_listeners <<<"$SS_BUSY")"
SS_APACHE='State Recv-Q Send-Q Local Address:Port Peer Address:Port Process
LISTEN 0 511 *:80 *:* users:(("apache2",pid=700,fd=4))
LISTEN 0 511 *:443 *:* users:(("apache2",pid=700,fd=6))'
check "Apache giữ 80/443: phải báo để không đè" "443:apache2
80:apache2" "$(foreign_web_listeners <<<"$SS_APACHE")"
SS_UNKNOWN='State Recv-Q Send-Q Local Address:Port Peer Address:Port
LISTEN 0 511 0.0.0.0:80 0.0.0.0:*'
check "không rõ tiến trình nào giữ cổng 80: coi là của người khác" "80:?" "$(foreign_web_listeners <<<"$SS_UNKNOWN")"
SS_CADDY='State Recv-Q Send-Q Local Address:Port Peer Address:Port Process
LISTEN 0 4096 *:80 *:* users:(("caddy",pid=1,fd=7))'
check "Caddy giữ cổng 80: phải báo" "80:caddy" "$(foreign_web_listeners <<<"$SS_CADDY")"

echo "Phát hiện tên miền đã được dự án khác khai báo trong Nginx"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/sites-available" "$T/sites-enabled" "$T/conf.d"
cat >"$T/sites-available/shop" <<'EOF'
server {
    listen 80;
    server_name shop.example.org www.shop.example.org;
}
EOF
cat >"$T/sites-available/clash" <<'EOF'
server {
    listen 80;
    # server_name xcapitalfx.net;
    server_name   khac.com   xcapitalfx.net;
}
EOF
cat >"$T/conf.d/commented.conf" <<'EOF'
# server_name xcapitalfx.net;
server { listen 8080; server_name other.net; }
EOF
cat >"$T/sites-available/www-only.conf" <<'EOF'
server { server_name www.xcapitalfx.net; }
EOF
cat >"$T/sites-available/similar.conf" <<'EOF'
server { server_name notxcapitalfx.net xcapitalfx.net.vn; }
EOF
OWN="$T/sites-available/xcapital-xcapitalfx.net.conf"
cat >"$T/sites-available/multiline.conf" <<'EOF'
server {
    listen 443 ssl;
    proxy_ssl_server_name on;
    server_name
        khac.com
        xcapitalfx.net;
}
EOF
cat >"$T/sites-available/ssl-only.conf" <<'EOF'
server { proxy_ssl_server_name xcapitalfx.net; }
EOF
cat >"$OWN" <<'EOF'
server { server_name xcapitalfx.net www.xcapitalfx.net; }
EOF
ln -s "$OWN" "$T/sites-enabled/xcapital-xcapitalfx.net.conf"
# Git Bash trên Windows không tạo được symlink thật (nó chép file): khi đó bỏ bản sao, vì trên Linux mới đúng là symlink.
if [ ! -L "$T/sites-enabled/xcapital-xcapitalfx.net.conf" ]; then rm -f "$T/sites-enabled/xcapital-xcapitalfx.net.conf"; echo "  (môi trường này không có symlink thật: bỏ qua phần kiểm tra symlink của chính mình)"; fi
OWN_CANON=$(readlink -f "$OWN")
FILES=("$T"/sites-available/* "$T"/sites-enabled/* "$T"/conf.d/*)
GOT=$(nginx_domain_conflicts xcapitalfx.net "$OWN_CANON" "${FILES[@]}" | sed "s|$T/||" | sort | tr '\n' ' ' | sed 's/ $//')
check "chỉ báo clash và www-only; viết gọn 1 dòng, xuống dòng giữa chừng; bỏ qua file của mình, chú thích, tên gần giống, proxy_ssl_server_name" "sites-available/clash sites-available/multiline.conf sites-available/www-only.conf" "$GOT"
check "tên miền chưa ai dùng: không có xung đột" "" "$(nginx_domain_conflicts moi.example.com "$OWN_CANON" "${FILES[@]}")"
check "file không tồn tại: bỏ qua, không lỗi" "" "$(nginx_domain_conflicts xcapitalfx.net "$OWN_CANON" "$T/khong-co")"

echo "Điền mẫu cấu hình"
printf 'port=__PORT__ node=__NODE__ dir=__APP_DIR__\n' >"$T/tpl"
check "thay đủ các chỗ" "port=3101 node=/usr/bin/node dir=/opt/xcapital" "$(render_template "$T/tpl" PORT=3101 NODE=/usr/bin/node APP_DIR=/opt/xcapital)"
check "giá trị có ký tự & | \\ không làm hỏng" 'dir=/a&b|c\d' "$(printf 'dir=__X__\n' >"$T/tpl2"; render_template "$T/tpl2" 'X=/a&b|c\d')"

echo "Node có dùng chung được không"
check "node ở /usr/bin: dùng được" "OK" "$(node_path_usable /usr/bin/node && echo OK || echo NO)"
check "node ở /usr/local/bin: dùng được" "OK" "$(node_path_usable /usr/local/bin/node && echo OK || echo NO)"
check "node cài bằng nvm trong /root: không dùng chung được" "NO" "$(node_path_usable /root/.nvm/versions/node/v22.1.0/bin/node && echo OK || echo NO)"
check "node trong /home/ubuntu: không dùng chung được" "NO" "$(node_path_usable /home/ubuntu/.nvm/bin/node && echo OK || echo NO)"

echo "Phiên bản Node và file unit systemd"
check "v22.11.0 -> 22" "22" "$(node_major_of v22.11.0)"
check "18.19.1 -> 18" "18" "$(node_major_of 18.19.1)"
printf '[Service]\nEnvironment=NODE_ENV=production\nEnvironment=PORT=3101\nExecStart=/opt/xcapital-node/bin/node backend/server.js\n' >"$T/unit"
check "đọc PORT trong unit" "3101" "$(unit_env "$T/unit" PORT)"
for ip in 127.0.0.1 172.18.0.1 172.17.0.1 10.0.0.5 192.168.1.10; do
  check "BIND_HOST hợp lệ: $ip" "ok" "$(valid_bind_host "$ip" && echo ok || echo bad)"
done
for ip in 0.0.0.0 103.179.185.29 8.8.8.8 172.32.0.1 172.15.0.1 256.1.1.1 "127.0.0.1;rm" "" abc; do
  check "BIND_HOST bị từ chối: '$ip'" "bad" "$(valid_bind_host "$ip" && echo ok || echo bad)"
done
check "mẫu dịch vụ có chỗ điền HOST" "Environment=HOST=172.18.0.1" "$(render_template "$(dirname "$0")/xcapital.service" PORT=3101 HOST=172.18.0.1 NODE=/usr/bin/node APP_DIR=/opt/xcapital | grep ^Environment=HOST=)"
check "mẫu dịch vụ không còn chỗ trống chưa điền" "0" "$(render_template "$(dirname "$0")/xcapital.service" PORT=3101 HOST=127.0.0.1 NODE=/usr/bin/node APP_DIR=/opt/xcapital | grep -c "__[A-Z_]*__")"
check "đọc NODE_ENV trong unit" "production" "$(unit_env "$T/unit" NODE_ENV)"
check "đọc đường dẫn node trong ExecStart" "/opt/xcapital-node/bin/node" "$(unit_exec_bin "$T/unit")"

echo "Kiểm tra tên miền và email (chặn chèn ký tự lạ vào cấu hình Nginx)"
for d in xcapitalfx.net www.example.co.uk a-b.example.com; do check "tên miền hợp lệ: $d" "OK" "$(valid_domain "$d" && echo OK || echo NO)"; done
for d in 'a.com; } server { listen 1' 'a.com b.com' '-bad.com' 'localhost' 'a..com' 'a.com/' '$(id).com'; do check "tên miền bị chặn: $d" "NO" "$(valid_domain "$d" && echo OK || echo NO)"; done
check "email hợp lệ" "OK" "$(valid_email ban@gmail.com && echo OK || echo NO)"
check "email sai bị chặn" "NO" "$(valid_email 'x@y; rm -rf /' && echo OK || echo NO)"

echo
echo "$PASS đạt, $FAIL lỗi"
[ "$FAIL" -eq 0 ]
