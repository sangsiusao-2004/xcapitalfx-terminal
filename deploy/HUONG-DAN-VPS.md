# Chạy XCapital AI trên VPS riêng (không bao giờ ngủ)

Render bản miễn phí tắt web sau khoảng 15 phút không ai truy cập; lần mở đầu tiên sau đó chờ 30–60 giây.
Trên VPS, web chạy như một dịch vụ hệ thống (systemd): luôn bật, tự chạy lại nếu lỗi, tự bật khi VPS khởi động lại.

```
Internet ──HTTPS──> Nginx (cổng 80/443) ──> Node (127.0.0.1:3000) ──> data/, Supabase
```

## Cần chuẩn bị
- VPS chạy **Ubuntu 22.04/24.04** (hoặc Debian 12), RAM từ 1 GB, có quyền root.
- **VPS không đặt ở Mỹ**: Binance chặn máy chủ ở Mỹ, bot sẽ không lấy được nến vàng. Singapore, Nhật, Việt Nam, châu Âu đều được.
- Tên miền (ví dụ `xcapitalfx.net`): tạo bản ghi **A** trỏ về IP của VPS (thêm `www` nếu muốn). Chờ DNS cập nhật vài phút.
- Bản code mới nhất đã được đẩy lên GitHub (script tải code từ GitHub).

## Cài đặt (khoảng 5–10 phút)
1. Đăng nhập VPS: `ssh root@IP_CUA_VPS`
2. Tải script và chạy:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/sangsiusao-2004/xcapitalfx-terminal/main/deploy/setup-vps.sh -o setup-vps.sh
   sudo bash setup-vps.sh xcapitalfx.net email-cua-ban@gmail.com
   ```
3. Lần chạy đầu, script dừng lại và tạo file `/opt/xcapital/.env`. Mở file và điền **giống hệt các biến môi trường đang đặt trên Render**
   (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, khoá email, `ADMIN_PLAN_KEY`...):
   ```bash
   nano /opt/xcapital/.env
   ```
   Không cần tự đặt `SESSION_SECRET`, script tự sinh. Nếu muốn người dùng **không bị đăng xuất** khi chuyển từ Render sang VPS,
   chép đúng giá trị `SESSION_SECRET` từ Render sang.
4. Chạy lại đúng lệnh ở bước 2. Script sẽ cài thư viện, chạy kiểm thử, bật dịch vụ, cấu hình Nginx, tường lửa và HTTPS.
5. Mở `https://xcapitalfx.net` để kiểm tra.

Script tự làm:
- Chạy web bằng người dùng riêng `xcapital`, không dùng root.
- Chỉ cho Node nghe trong máy (`127.0.0.1`), mọi truy cập phải đi qua Nginx.
- Đặt `NODE_ENV=production`. **Bắt buộc**, vì nếu thiếu, server bật chế độ OTP thử và trả mã OTP thẳng về trình duyệt.
- Tường lửa chỉ mở SSH, 80 và 443. Chứng chỉ HTTPS Let's Encrypt tự gia hạn.

## Cập nhật khi có code mới
Sau khi đẩy code lên GitHub:
```bash
sudo bash /opt/xcapital/deploy/update.sh
```
Script tải code mới, chạy kiểm thử rồi mới khởi động lại. Nếu kiểm thử lỗi, nó tự quay về bản cũ và web vẫn chạy bình thường.

## Lệnh hay dùng
| Việc | Lệnh |
|---|---|
| Xem log trực tiếp | `journalctl -u xcapital -f` |
| Trạng thái | `systemctl status xcapital` |
| Khởi động lại | `sudo systemctl restart xcapital` |
| Kiểm tra web | `curl http://127.0.0.1:3000/api/health` |

## Chuyển từ Render sang VPS an toàn
1. Cài xong trên VPS, kiểm tra kỹ bằng tên miền.
2. Nếu dùng Supabase, tài khoản người dùng dùng chung nên không mất gì. Nếu **không** dùng Supabase, dữ liệu tài khoản nằm trong
   `data/auth-store.json` của Render và sẽ không tự sang VPS.
3. Khi VPS chạy ổn vài ngày, tạm dừng (Suspend) dịch vụ trên Render.

## Repo đang công khai
Hiện ai cũng đọc được toàn bộ code trên GitHub, kể cả thuật toán phân tích. Muốn giấu:
1. GitHub → repo → Settings → Change visibility → **Private**.
2. Trên VPS tạo khoá: `sudo -u xcapital mkdir -p -m 700 /home/xcapital/.ssh && sudo -u xcapital ssh-keygen -t ed25519 -N "" -f /home/xcapital/.ssh/id_ed25519`,
   rồi `cat /home/xcapital/.ssh/id_ed25519.pub`.
3. GitHub → repo → Settings → Deploy keys → Add deploy key, dán khoá vừa in ra (chỉ cần quyền đọc).
4. Chạy setup với địa chỉ SSH:
   `sudo bash setup-vps.sh xcapitalfx.net email@gmail.com git@github.com:sangsiusao-2004/xcapitalfx-terminal.git`
   (nếu đã cài trước đó: `sudo -u xcapital git -C /opt/xcapital remote set-url origin git@github.com:sangsiusao-2004/xcapitalfx-terminal.git`).
   Khi repo đã riêng tư, lệnh `curl` ở bước Cài đặt sẽ không tải được: hãy chép file `setup-vps.sh` lên VPS bằng `scp`.

## Giải pháp tạm nếu chưa muốn rời Render
Cho VPS "gõ cửa" Render mỗi 10 phút để Render không ngủ (bản miễn phí đủ 750 giờ/tháng cho 1 dịch vụ chạy liên tục):
```bash
(crontab -l 2>/dev/null; echo "*/10 * * * * curl -fsS https://TEN-APP.onrender.com/api/health >/dev/null") | crontab -
```
Cách này chỉ là tạm thời: Render có thể đổi chính sách, và Render vẫn tự khởi động lại web mỗi lần deploy.
