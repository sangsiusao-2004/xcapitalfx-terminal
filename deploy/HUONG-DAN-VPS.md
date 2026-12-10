# Chạy XCapital AI trên VPS đang có dự án khác (không đụng tới dự án kia)

Render bản miễn phí tắt web sau khoảng 15 phút không ai truy cập. Trên VPS, web chạy như một dịch vụ hệ thống
(systemd): luôn bật, tự chạy lại nếu lỗi, tự bật khi VPS khởi động lại.

```
Internet ──HTTPS──> Nginx (80/443, dùng chung) ──> Node của XCapital (127.0.0.1:cổng-riêng) ──> data/, Supabase
```

## Nguyên tắc an toàn của bộ script
Script **chỉ THÊM, không SỬA, không XOÁ** thứ gì của dự án khác. Cụ thể:

| Việc | Cách xử lý |
|---|---|
| Cổng | Tự chọn cổng trống trong 3100–3199, chỉ nghe ở `127.0.0.1`. Không dùng cổng nào đang có chương trình khác giữ |
| Nginx | Thêm **một file riêng** `xcapital-<tên miền>.conf`. Không sửa/xoá site nào khác. Chạy `nginx -t` trước và sau; lỗi thì gỡ đúng file vừa thêm. Chỉ `reload` (không khởi động lại, không ngắt kết nối đang chạy) |
| Cổng 80/443 do chương trình khác giữ (Apache, Caddy...) | Dừng, không đè. Dùng `NO_NGINX=1` rồi tự gắn proxy của bạn |
| Trùng tên miền với site khác | Dừng, không sửa cấu hình site kia |
| Node.js | Dùng Node có sẵn nếu từ bản 20 trở lên. Nếu không, cài **riêng** vào `/opt/xcapital-node` (có kiểm tra mã checksum), không đụng Node chung |
| Gói hệ thống | Chỉ cài gói còn thiếu, dùng `--no-upgrade` nên không nâng cấp gói nào đang có (không chạy `apt upgrade`) |
| Tường lửa ufw | Nếu đang bật: chỉ **thêm** luật cho 80/443. Nếu đang tắt: **không bật** (bật lên có thể chặn dịch vụ khác) |
| Thư mục cài | `/opt/xcapital`. Từ chối nếu thư mục đã có dự án khác. Có dịch vụ `xcapital` của dự án khác: từ chối |
| Quyền | Web chạy bằng người dùng riêng `xcapital` (không root, không đăng nhập được), chỉ ghi được vào `data/` |
| Tài nguyên | Giới hạn 512MB RAM, 60% một nhân CPU. Lỗi hoặc bị tấn công cũng không làm chậm dự án khác |

Bộ script đã được kiểm thử bằng 60 bài mô phỏng nhiều kiểu VPS (nhiều dự án, Apache giữ cổng 80, trùng tên miền,
Nginx hỏng sẵn, thư mục đã có dự án khác...). Chạy lại bất cứ lúc nào: `bash deploy/test-lib.sh` và `bash deploy/test-setup-dryrun.sh`.
Chưa chạy được trên VPS thật vì không có quyền truy cập, nên **luôn xem trước bằng DRY_RUN** (bước 2).

## Cần chuẩn bị
- VPS **Ubuntu 22.04/24.04 hoặc Debian 12**, quyền root (sudo), còn trống khoảng 1GB đĩa và 300MB RAM.
- **VPS không đặt ở Mỹ**: Binance chặn máy chủ ở Mỹ, bot sẽ không lấy được nến vàng.
- Tên miền: tạo bản ghi **A** (và `www`) trỏ về IP VPS. Dùng Cloudflare thì để **DNS only (đám mây xám)**.
- Code đã được push lên GitHub (script tải code từ đó).
- Các khoá Supabase (và email nếu có) trên Render để điền vào `.env`.
- **KHÔNG chép `SESSION_SECRET` từ Render.** Khoá này ký cookie đăng nhập; bản cũ có thể từng lộ (file `data/session-secret`
  của bản cũ từng bị phục vụ công khai). Script tự sinh khoá **mới** trên VPS. Hệ quả: mọi người đăng nhập một lần lại, và
  mọi cookie cũ (kể cả của kẻ xấu) mất hiệu lực. Đây là điều mong muốn.
- Bảng `xcapital_users` đang có trên Supabase cần **thêm cột mới** (xem mục "Cập nhật bảng Supabase" bên dưới) trước khi chạy.

## Cài đặt
1. Đăng nhập VPS rồi lấy bộ script (không cài gì, chỉ tải về thư mục tạm):
   ```bash
   git clone --depth 1 https://github.com/sangsiusao-2004/xcapitalfx-terminal.git /tmp/xcapital-setup
   ```
2. **Xem trước, không thay đổi gì** (bắt buộc làm bước này):
   ```bash
   sudo DRY_RUN=1 bash /tmp/xcapital-setup/deploy/setup-vps.sh xcapitalfx.net email-cua-ban@gmail.com
   ```
   Script in ra: cổng nó sẽ dùng, file Nginx nó sẽ thêm, và danh sách việc nó **không** làm. Có gì lạ hoặc báo lỗi
   thì dừng lại, đừng cài; gửi nội dung cho người hỗ trợ.
3. Cài thật (cùng lệnh, bỏ `DRY_RUN=1`):
   ```bash
   sudo bash /tmp/xcapital-setup/deploy/setup-vps.sh xcapitalfx.net email-cua-ban@gmail.com
   ```
   Lần đầu script dừng ở bước tạo `/opt/xcapital/.env`. Mở file, điền khoá giống Render (`nano /opt/xcapital/.env`,
   lưu bằng Ctrl+O, Enter, thoát Ctrl+X), rồi chạy lại **đúng lệnh trên**.
4. Mở `https://xcapitalfx.net` kiểm tra. `systemctl status xcapital` phải là `active (running)`.

Tuỳ chọn (đặt trước lệnh, ví dụ `sudo NO_NGINX=1 bash ...`): `NO_NGINX=1` không đụng Nginx/HTTPS/tường lửa ·
`SKIP_HTTPS=1` bỏ qua cấp HTTPS · `PORT=3150` ép cổng · `APP_DIR=/opt/ten-khac` đổi thư mục cài ·
`BIND_HOST=172.18.0.1` nghe ở cổng mạng Docker (chỉ nhận 127.x hoặc IP nội bộ; dùng kèm `NO_NGINX=1`).

## Khi cổng 80/443 do reverse proxy chạy trong Docker giữ (Caddy, Traefik...)
Script sẽ dừng với `docker-proxy`. Đây là cách đã làm trên VPS thật (Caddy của dự án khác trong Docker):
1. Xem proxy nằm ở mạng Docker nào:
   `docker inspect TEN-CONTAINER-PROXY --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} gateway={{$v.Gateway}}{{"\n"}}{{end}}'`
   (ví dụ ra `gateway=172.18.0.1`).
2. Cài, cho web nghe ở đúng địa chỉ gateway đó:
   `sudo NO_NGINX=1 BIND_HOST=172.18.0.1 bash /tmp/xcapital-setup/deploy/setup-vps.sh xcapitalfx.net email@...`
3. ufw đang bật thì mở hẹp đúng cổng cho mạng Docker đó (không mở ra Internet):
   `sudo ufw allow from 172.18.0.0/16 to 172.18.0.1 port 3101 proto tcp comment 'xcapital-caddy'`
4. Thử từ trong container proxy: `docker exec TEN-CONTAINER-PROXY wget -T 5 -qO- http://172.18.0.1:3101/api/health` phải ra `{"ok":true}`.
5. Sao lưu cấu hình proxy rồi chỉ THÊM khối mới, ví dụ với Caddy (nối thêm bằng `tee -a`, không sửa dòng cũ):
   ```
   xcapitalfx.net {
           encode gzip zstd
           reverse_proxy 172.18.0.1:3101
   }
   ```
   Kiểm tra `caddy validate`, rồi `caddy reload` (nạp mềm, không ngắt dự án khác). Đổi DNS ngay sau đó.
6. Lần sau chạy lại setup hoặc `update.sh`: địa chỉ nghe đang dùng được GIỮ NGUYÊN tự động.

## Cập nhật khi có code mới
```bash
sudo bash /opt/xcapital/deploy/update.sh
```
Tải code, chạy kiểm thử rồi mới khởi động lại. Kiểm thử lỗi hoặc bản mới không chạy được thì **tự quay về bản cũ**.

## Gỡ cài đặt (chỉ xoá phần của XCapital)
```bash
sudo bash /opt/xcapital/deploy/uninstall.sh xcapitalfx.net           # gỡ dịch vụ + site Nginx, giữ code và dữ liệu
sudo bash /opt/xcapital/deploy/uninstall.sh xcapitalfx.net --purge   # xoá luôn code, dữ liệu, Node riêng, chứng chỉ, người dùng
```

## Lệnh hay dùng
| Việc | Lệnh |
|---|---|
| Xem log | `journalctl -u xcapital -f` |
| Trạng thái | `systemctl status xcapital` |
| Khởi động lại | `sudo systemctl restart xcapital` |
| Cổng web đang dùng | `grep PORT /etc/systemd/system/xcapital.service` |

## Cập nhật bảng Supabase (làm MỘT LẦN cho mỗi file, trước khi chạy bản mới)
`supabase/schema.sql` chỉ tạo bảng khi chưa có nên **không** sửa bảng cũ. Với bảng đã có, chạy lần lượt các file trong
`supabase/migrations/` theo thứ tự số: Supabase Dashboard → SQL Editor → New query → dán toàn bộ file → Run.
- `001-add-role-and-must-change-password.sql`: phân quyền admin + bắt đổi mật khẩu tạm.
- `002-add-locked.sql`: chức năng khoá tài khoản. Chưa chạy thì nút khoá báo lỗi, các phần khác vẫn chạy.
Chạy lại nhiều lần vẫn an toàn và không xoá dữ liệu.

## Tạo tài khoản admin đầu tiên
Sau khi cài xong và đã có `.env` đúng khoá Supabase:
```bash
cd /opt/xcapital && sudo -u xcapital "$(sed -n 's/^ExecStart=\([^ ]*\).*/\1/p' /etc/systemd/system/xcapital.service)" scripts/create-admin.js admin "Quản trị viên"
```
Tham số là tên đăng nhập và họ tên. Mật khẩu chỉ hiện một lần. Lệnh dùng đúng bản Node mà dịch vụ đang chạy.
Đăng nhập admin rồi vào `/admin` để cấp tài khoản cho khách. Khách nhận mật khẩu tạm và bị bắt đổi ngay lần đăng nhập đầu.
Muốn thử đăng nhập bằng tài khoản khách, hãy dùng **cửa sổ ẩn danh**: cùng một trình duyệt chỉ giữ một phiên đăng nhập, nên
đăng nhập khách ở tab khác sẽ đẩy phiên admin ra và trang admin báo không có quyền.

## Chuyển từ Render sang VPS
1. Cài xong trên VPS, kiểm tra kỹ bằng tên miền.
2. Có Supabase thì tài khoản dùng chung, không mất gì. **Không** dùng Supabase thì dữ liệu nằm trong `data/auth-store.json`
   trên Render và sẽ không tự sang VPS.
3. Chạy ổn vài ngày thì Suspend dịch vụ trên Render.
4. Trên Render (hoặc khi tắt hẳn), **đổi `SESSION_SECRET` sang giá trị mới** nếu còn để chạy, để cookie cũ không dùng được nữa.

## Repo đang công khai
Ai cũng đọc được toàn bộ code, kể cả thuật toán. Muốn giấu: GitHub → Settings → Change visibility → Private, rồi:
1. Trên VPS: `sudo -u xcapital mkdir -p -m 700 /home/xcapital/.ssh && sudo -u xcapital ssh-keygen -t ed25519 -N "" -f /home/xcapital/.ssh/id_ed25519`
   và `cat /home/xcapital/.ssh/id_ed25519.pub`.
2. GitHub → repo → Settings → Deploy keys → Add deploy key, dán khoá (chỉ cần quyền đọc).
3. Đổi địa chỉ: `sudo -u xcapital git -C /opt/xcapital remote set-url origin git@github.com:sangsiusao-2004/xcapitalfx-terminal.git`.
Khi repo riêng tư, lệnh `git clone` ở bước 1 sẽ không chạy: chép thư mục `deploy/` lên VPS bằng `scp`.

## Gặp lỗi thì làm gì
| Hiện tượng | Cách xử lý |
|---|---|
| Script dừng với dòng `CÓ VẤN ĐỀ` | Đó là kiểm tra an toàn đã chặn một xung đột với dự án khác; đọc dòng `x` để biết cụ thể. Chưa có gì bị thay đổi |
| Không tải được repo | Chưa push code, hoặc repo đã chuyển riêng tư (xem phần trên) |
| Cấp HTTPS lỗi | Tên miền chưa trỏ đúng IP, hoặc nhà cung cấp VPS chặn cổng 80/443. Web vẫn chạy bằng http. Sửa rồi chạy lại lệnh cài |
| 502 Bad Gateway | Dịch vụ không chạy: `journalctl -u xcapital -n 50` |
| Bot báo không lấy được dữ liệu nến vàng | VPS bị Binance chặn (đặt ở Mỹ?) |
| Đăng nhập báo lỗi máy chủ | Sai khoá Supabase trong `.env`. Sửa rồi `sudo systemctl restart xcapital` |

## Giải pháp tạm nếu chưa muốn rời Render
Cho VPS "gõ cửa" Render mỗi 10 phút để Render không ngủ:
```bash
(crontab -l 2>/dev/null; echo "*/10 * * * * curl -fsS https://TEN-APP.onrender.com/api/health >/dev/null") | crontab -
```
Chỉ là tạm thời: Render có thể đổi chính sách, và Render vẫn khởi động lại web mỗi lần deploy.
