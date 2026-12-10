#!/usr/bin/env bash
# Hàm dùng chung cho setup-vps.sh / update.sh / uninstall.sh.
# Chỉ `source` file này thì KHÔNG có tác dụng phụ. Các hàm quyết định "có đụng dự án khác
# trên VPS không" đều nhận dữ liệu qua stdin/tham số nên kiểm thử được: bash deploy/test-lib.sh

# Đọc kết quả `ss -ltn` (hoặc `ss -ltnp`) ở stdin, in mỗi cổng TCP đang lắng nghe một dòng.
parse_listen_ports() {
  awk 'NR>1 { n=split($4, a, ":"); p=a[n]; if (p ~ /^[0-9]+$/) print p }' | sort -un
}

# $1..$2: khoảng cổng cần tìm; stdin: danh sách cổng đang dùng (mỗi dòng một cổng).
# In ra cổng trống đầu tiên, hết cổng thì trả mã lỗi.
pick_free_port() {
  local start=$1 end=$2 used p
  used=$(cat)
  for ((p = start; p <= end; p++)); do
    if ! grep -qx "$p" <<<"$used"; then
      echo "$p"
      return 0
    fi
  done
  return 1
}

# Đọc kết quả `ss -ltnp` ở stdin; in "cổng:tên-tiến-trình" cho mọi tiến trình KHÔNG phải nginx
# đang giữ cổng 80 hoặc 443 (nginx là thứ script sẽ dùng chung, các chương trình khác thì không).
foreign_web_listeners() {
  awk 'NR>1 {
    n = split($4, a, ":"); p = a[n]
    if (p == "80" || p == "443") {
      proc = "?"
      if (match($0, /\(\("[^"]+"/)) proc = substr($0, RSTART + 3, RLENGTH - 4)
      if (proc != "nginx") print p ":" proc
    }
  }' | sort -u
}

# $1: tên miền; $2: đường dẫn file nginx của chính mình (bỏ qua); còn lại: các file cần quét.
# In tên các file KHÁC đã khai báo server_name trùng tên miền này (hoặc www.<tên miền>).
nginx_domain_conflicts() {
  local domain=$1 own=$2 f canon
  shift 2
  for f in "$@"; do
    [ -f "$f" ] || continue
    canon=$(readlink -f "$f" 2>/dev/null || echo "$f")
    [ "$canon" = "$own" ] && continue
    # Gộp cả file thành một chuỗi (đã bỏ chú thích) rồi tìm mọi lệnh `server_name ...;`, nên đọc
    # đúng cả khi viết gọn một dòng `server { server_name a.com; }` hoặc xuống dòng giữa chừng.
    if awk -v d="$domain" '
        { sub(/#.*/, ""); all = all " " $0 }
        END {
          s = all
          while (match(s, /server_name[ \t]+[^;]*;/)) {
            pre = (RSTART > 1) ? substr(s, RSTART - 1, 1) : " "
            seg = substr(s, RSTART, RLENGTH)
            s = substr(s, RSTART + RLENGTH)
            if (pre !~ /[ \t{};]/) continue   # bỏ qua proxy_ssl_server_name, ssl_server_name...
            sub(/^server_name[ \t]+/, "", seg)
            sub(/;$/, "", seg)
            n = split(seg, tok, /[ \t]+/)
            for (i = 1; i <= n; i++) if (tok[i] == d || tok[i] == "www." d) found = 1
          }
          exit found ? 0 : 1
        }' "$f"; then
      echo "$f"
    fi
  done
}

# render_template FILE KEY=VALUE ...: thay mọi __KEY__ trong FILE bằng VALUE rồi in ra stdout.
render_template() {
  local file=$1 kv k v
  local args=()
  shift
  for kv in "$@"; do
    k=${kv%%=*}
    v=${kv#*=}
    v=${v//\\/\\\\}
    v=${v//&/\\&}
    v=${v//|/\\|}
    args+=(-e "s|__${k}__|${v}|g")
  done
  sed "${args[@]}" "$file"
}

# "v22.11.0" hoặc "22.11.0" -> "22"
node_major_of() {
  local v=${1#v}
  echo "${v%%.*}"
}

# Node nằm trong thư mục cá nhân (/root, /home: thường là nvm) thì người dùng riêng 'xcapital'
# không chạy được, nên không dùng.
node_path_usable() {
  case "$1" in
    /root/* | /home/*) return 1 ;;
    *) return 0 ;;
  esac
}

# In đường dẫn node của hệ thống nếu phiên bản >= 20 và dùng chung được, ngược lại trả mã lỗi.
find_system_node() {
  local n v
  n=$(command -v node 2>/dev/null) || return 1
  node_path_usable "$n" || return 1
  v=$("$n" -v 2>/dev/null) || return 1
  [ "$(node_major_of "$v")" -ge 20 ] || return 1
  echo "$n"
}

# Đọc giá trị Environment=NAME=... trong file unit systemd.
unit_env() {
  sed -n "s/^Environment=$2=//p" "$1" | head -n1
}

# Đường dẫn chương trình trong ExecStart= (từ đầu tới dấu cách đầu tiên).
unit_exec_bin() {
  sed -n 's/^ExecStart=\([^ ]*\) .*/\1/p' "$1" | head -n1
}

# Địa chỉ nghe cho web: chỉ chấp nhận loopback (127.x) hoặc IP mạng nội bộ (10.x, 172.16-31.x, 192.168.x),
# ví dụ cổng của mạng Docker khi reverse proxy chạy trong Docker. Không bao giờ nghe 0.0.0.0 / IP công khai.
valid_bind_host() {
  local ip=$1 a b c d
  [[ $ip =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] || return 1
  a=${BASH_REMATCH[1]} b=${BASH_REMATCH[2]} c=${BASH_REMATCH[3]} d=${BASH_REMATCH[4]}
  ((a <= 255 && b <= 255 && c <= 255 && d <= 255)) || return 1
  ((a == 127)) && return 0
  ((a == 10)) && return 0
  ((a == 172 && b >= 16 && b <= 31)) && return 0
  ((a == 192 && b == 168)) && return 0
  return 1
}

# Tên miền hợp lệ (chặn ký tự lạ vì tên miền được đưa vào file cấu hình Nginx).
valid_domain() {
  [[ $1 =~ ^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$ ]]
}

valid_email() {
  [[ $1 =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]]
}

# ufw đang bật? Lưu kết quả vào biến rồi so, tránh `lệnh | grep -q` kết hợp pipefail báo sai do SIGPIPE.
ufw_active() {
  local out
  command -v ufw >/dev/null || return 1
  out=$(ufw status 2>/dev/null || true)
  [[ $out == *'Status: active'* ]]
}

ufw_has_profile() { # $1 = tên profile, ví dụ 'Nginx Full'
  local out
  out=$(ufw app list 2>/dev/null || true)
  [[ $out == *"$1"* ]]
}
