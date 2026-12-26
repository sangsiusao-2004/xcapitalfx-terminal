# Chạy MT5 của khách trên Ubuntu

MT5 là phần mềm Windows nên chạy qua Wine, đóng trong một khu Docker riêng tên `xcapital-mt5`.
Web nằm ngoài khu này và nói chuyện với nó qua `127.0.0.1:39500`. Không cổng nào mở ra Internet.

## Đã khoá phiên bản
MT5 5.0.0.6416 bản thường (x64), Wine staging 12.0-rc3, Node 22.24.0, Ubuntu 22.04. Bốn thứ này đã thử cùng nhau.
MT5 tự tải bản mới cũng không được dùng. Muốn đổi thứ nào thì dựng ảnh mới và thử lại trên tài khoản demo trước.

## Dựng ảnh (trên máy Windows của bạn)
1. `pwsh mt5-runner/ubuntu/dong-goi.ps1 -Terminal <terminal64.exe bản thường>` tạo thư mục `goi/`. **Không đưa lên GitHub**, vì có phần mềm của MetaQuotes.
2. Trong Ubuntu: `docker build -t xcapital-mt5:moi goi/`.
3. Thử trên tài khoản demo, rồi `docker save xcapital-mt5:moi | gzip > xcapital-mt5.tar.gz`.

VPS nạp đúng ảnh đã thử, không dựng lại, nên cái chạy thật chính là cái đã kiểm tra.

## CPU của VPS
MetaQuotes phát hành MT5 theo từng loại CPU và bộ cài tự chọn. Bản AVX2 lấy từ máy tính mới sẽ sập ngay (`illegal instruction`)
trên VPS CPU cũ như Xeon E5 v2. Vì vậy gói chỉ dùng bản thường, chạy được trên cả CPU cũ lẫn mới.
Muốn lấy bản này thì chạy `mt5setup.exe /auto` trong máy ảo QEMU với `-cpu Westmere`.
`chay.sh` tự mở thử MT5 trước; không mở được thì dừng và giữ nguyên khu đang chạy.

## Cài lên VPS
1. Chép `xcapital-mt5.tar.gz` và `chay.sh` lên `/root/`.
2. `docker load < /root/xcapital-mt5.tar.gz` rồi `bash /root/chay.sh`.
3. Lên bản web có MT5: `bash /opt/xcapital/deploy/update.sh`.
4. Thêm vào `/opt/xcapital/.env`:
   ```
   MT5_RUNNER_URL=http://127.0.0.1:39500
   MT5_RUNNER_TOKEN=<kết quả của: docker exec xcapital-mt5 cat /data/token.txt>
   TRADE_ACCOUNTS=demo
   TRUST_PROXY_HOPS=1
   ```
   `TRADE_ACCOUNTS=all` để nhận cả tài khoản tiền thật. `TRUST_PROXY_HOPS=1` vì web nằm sau Caddy.
5. `systemctl restart xcapital`.

## Vận hành
| Việc | Lệnh |
|---|---|
| Xem đang chạy không | `docker ps --filter name=xcapital-mt5` |
| Xem nhật ký | `docker logs --tail 50 xcapital-mt5` |
| Xem RAM, CPU | `docker stats --no-stream xcapital-mt5` |
| Tắt hẳn MT5 | `docker stop -t 40 xcapital-mt5` |
| Lên bản mới | nạp ảnh mới rồi `bash /root/chay.sh` |

Giới hạn mặc định: 1400 MB RAM, 1.5 nhân CPU, 4 khách. Vượt RAM thì chỉ MT5 bị tắt rồi tự mở lại.
Lệnh của khách có SL và TP nằm trên sàn nên vẫn an toàn khi khu này tắt.

## Dữ liệu
Nằm trong ổ Docker `xcapital-mt5-data`: `accounts.json` (mật khẩu đã mã hoá AES-256-GCM), `seal.key` (khoá mã hoá), `token.txt`.
Mất `seal.key` thì khách phải đăng nhập lại. Ai có cả `accounts.json` và `seal.key` là đọc được mật khẩu:
**đừng chép hai tệp này đi đâu, và coi quyền root của VPS như chìa khoá két.**
