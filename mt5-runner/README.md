# Máy chạy MT5 (thay cho dịch vụ trả phí)

Khách nhập số tài khoản và mật khẩu trên web. Máy Windows này tự mở một bản MT5 riêng cho khách đó, tự đăng nhập,
rồi web đọc số dư, đặt, sửa và đóng lệnh qua nó. Khách không phải cài gì. Nhận mọi loại tài khoản; đặt `TRADE_ACCOUNTS=demo` ở web để chỉ nhận demo.

## Cần gì
- Một máy Windows luôn bật (máy của bạn, hoặc VPS Windows). VPS Linux đang chạy web không chạy được phần này.
- MetaTrader 5 cài ở `C:\Program Files\MetaTrader 5` (chỗ khác thì đặt `MT5_HOME`) và Node.js 20 trở lên.
- Mỗi khách đang nối tốn khoảng 200–400 MB RAM và 200 MB ổ đĩa. `MT5_RUNNER_MAX` (10) là số khách tối đa.

## Chạy
1. `npm run mt5-runner`. Lần đầu nó tự biên dịch công cụ và tạo khoá kết nối ở `%LOCALAPPDATA%\XCapitalMT5\token.txt`.
2. Trong `.env` của web: `MT5_RUNNER_URL=http://127.0.0.1:39500` và `MT5_RUNNER_TOKEN=` nội dung tệp khoá đó.

Máy này chỉ nghe trên `127.0.0.1`. Web ở máy khác thì phải đi qua đường hầm SSH hoặc https; web từ chối địa chỉ http ở máy khác
vì mật khẩu của khách đi qua đường này. Không đưa khoá lên GitHub: ai có khoá là đặt được lệnh trên mọi tài khoản đang nối.

## Mật khẩu của khách
- Được Windows mã hoá (DPAPI) theo đúng người dùng của máy này, cất trong `accounts.json`. Chép tệp sang máy khác không mở được.
- Lúc MT5 khởi động, mật khẩu nằm trong `start.ini` vài giây tới nửa phút rồi bị xoá. MT5 cũng tự lưu bản mã hoá riêng của nó.
- Khách ngắt kết nối: đóng MT5, xoá mật khẩu và cả thư mục.
- Người có quyền vào tài khoản Windows này thì vẫn lấy được mật khẩu, nên phải giữ máy như giữ két.

## Bên trong
- `runner.js`: HTTP, sổ tài khoản, tự mở lại MT5 khi bị tắt. Sai mật khẩu thì ngừng thử, tránh làm sàn khoá tài khoản khách.
- `terminal.js`: mở/đóng MT5, đọc nhật ký để biết lý do lỗi, trao đổi với công cụ qua tệp.
- `XCapitalWorker.mq5`: chạy trong MT5. Xoá yêu cầu trước khi làm và ghi dấu từng mã lệnh, nên không đặt hai lần.
- `find-broker.ps1`: bản MT5 mới chưa biết địa chỉ các sàn; tệp này gõ tên sàn vào cửa sổ tìm sàn của MT5 để lấy địa chỉ.
- `companies.json`: tiền tố máy chủ → tên công ty trong MT5, để tìm một lần là ra. Danh bạ địa chỉ quét sẵn (nếu có) nằm ở `%LOCALAPPDATA%\XCapitalMT5\library`.
- MetaQuotes chặn tạm nếu tìm sàn dồn dập: đừng quét hàng loạt, địa chỉ đã học thì được giữ lại.
- Lúc khởi động, thư mục dữ liệu được siết quyền: chỉ người dùng đang chạy và hệ thống Windows đọc được. Cổng MCP của MT5 bị tắt.
