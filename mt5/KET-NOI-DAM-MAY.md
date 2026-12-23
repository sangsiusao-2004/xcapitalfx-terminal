# Kết nối MT5 qua đám mây (MetaApi)

Khách nhập số tài khoản, mật khẩu, máy chủ như trong MT5 → tạo mã PIN → web tự nối. Không cần cài gì.
**Chỉ nhận tài khoản demo.** Tài khoản thật bị ngắt và xoá khỏi MetaApi ngay khi phát hiện.

## Bật tính năng
1. Đăng ký tại https://app.metaapi.cloud, lấy token ở mục API access.
2. Thêm dòng `METAAPI_TOKEN=...` vào `.env` của máy chủ rồi khởi động lại. Để trống là tắt.

Không gửi token cho ai và không đưa lên GitHub: ai có token là điều khiển được mọi tài khoản đã nối.

## Mật khẩu của khách nằm ở đâu
Mật khẩu đi qua máy chủ X Capital để chuyển cho MetaApi. X Capital chỉ giữ trong bộ nhớ lúc chuyển, không ghi ra tệp hay nhật ký.
MetaApi giữ mật khẩu để chạy MT5. Khách có thể chọn nhập thẳng trên trang của MetaApi, khi đó X Capital không nhận mật khẩu.
Cách nối bằng EA đang ẩn; muốn bật lại đặt `TRADE_EA_ENABLED=true` và khôi phục phần giao diện từ git.

## Chi phí
MetaApi tính phí theo tài khoản đang chạy. Web tự giới hạn:
- `METAAPI_MAX_ACCOUNTS` (20): tổng số tài khoản đang chạy; mỗi khách một tài khoản.
- `METAAPI_IDLE_HOURS` (24): không ai xem và không có lệnh mở thì cho ngủ, khách mở trang là dậy.
- Đăng nhập sai quá 5 phút, hoặc bỏ dở 2 giờ: xoá khỏi MetaApi.

## Giới hạn cho mỗi lệnh
Biến trong `.env`, mặc định trong ngoặc: `TRADE_MIN_QUALITY` (70), `TRADE_MAX_RISK_PERCENT` (2), `TRADE_MAX_ORDERS_PER_DAY` (10),
`TRADE_MAX_DAILY_LOSS_PERCENT` (5), `TRADE_CLOUD_MAX_LOT` (1), `TRADE_MAX_PRICE_OFFSET` (5), `TRADE_MAX_SPREAD` (1).

## Khi mất mạng giữa lúc đặt lệnh
Web không bao giờ tự gửi lại. Lệnh chuyển sang "Đang kiểm tra với sàn" và web dò theo mã riêng của lệnh trong danh sách và lịch sử của sàn.

## Thử trên máy không cần MetaApi
`node tests/fakeMetaApi.js 39401` chạy bản giả lập; đặt `METAAPI_TOKEN=token-gia-lap` và ba biến
`METAAPI_PROVISIONING_URL`, `METAAPI_CLIENT_URL`, `METAAPI_MARKET_URL` bằng `http://127.0.0.1:39401`.

## Danh sách máy chủ của sàn
Lấy từ danh sách công khai của MetaQuotes dùng cho MT5 bản web (hơn 2 800 máy chủ), làm mới mỗi ngày, có bản lưu sẵn trong `backend/utils/mt5Servers.json`.
Khi có token, web gộp thêm kết quả tìm của MetaApi. Sàn nào không nằm trong hai nguồn này thì khách gõ đúng tên máy chủ ghi trong MT5.
10 sàn phổ biến tại Việt Nam (chọn theo bảng tìm kiếm WikiFX tháng 10/2026 và các bài xếp hạng) nằm ở `backend/utils/mt5Brands.json`:
gom mọi công ty con của một sàn về một mục, `extra` là các máy chủ thiếu trong danh sách bản web, đối chiếu từ danh bạ công khai mtbridge.in/brokers.

## Lệnh gửi đi đúng như khách thấy
Máy chủ giữ bản xem trước khách đang nhìn (2 phút) và gửi đúng các mức đó. Giá lệch quá 0,5 hoặc 10% khoảng SL thì từ chối và bắt xem lại.

## Kiểm thử
- `tests/trade-http.test.js`: đi trọn luồng qua HTTP, đối chiếu lệnh khách thấy với lệnh sàn nhận, và thử tấn công.
- `tests/trade-chaos.test.js`: 260 vòng thao tác ngẫu nhiên kèm rớt mạng; đổi `CHAOS_SEED` để chạy kịch bản khác.
