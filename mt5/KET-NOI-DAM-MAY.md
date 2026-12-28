# Kết nối MT5 trên web

Khách nhập số tài khoản, mật khẩu, máy chủ như trong MT5 → tạo mã PIN → web tự nối. Không cần cài gì. Nhận mọi loại tài khoản; tài khoản tiền thật phải đồng ý riêng một lần. `TRADE_ACCOUNTS=demo` để chỉ nhận demo.

Phần chạy MT5 nằm ở `mt5-runner/` (miễn phí, máy Windows của mình), xem `mt5-runner/README.md`.
Dịch vụ trả phí MetaApi không dùng nữa; mã cũ chỉ chạy khi đặt rõ `METAAPI_PAID=true`.
Cách nối bằng EA đang ẩn (`TRADE_EA_ENABLED=true` để bật lại).

Mật khẩu đi qua máy chủ web tới máy chạy MT5; web chỉ giữ trong bộ nhớ lúc chuyển, không ghi ra tệp hay nhật ký.
`METAAPI_MAX_ACCOUNTS` (20) và `METAAPI_IDLE_HOURS` (24) vẫn áp dụng: quá số thì không nhận thêm, lâu không dùng thì đóng MT5, mở trang là chạy lại.

## Giới hạn cho mỗi lệnh
Biến trong `.env`, mặc định trong ngoặc: `TRADE_BLOCK_QUALITY` (50, dưới mức này không cho đặt), `TRADE_WARN_QUALITY` (70, dưới mức này chỉ nhắc), `TRADE_MAX_RISK_PERCENT` (2), `TRADE_MAX_ORDERS_PER_DAY` (10),
`TRADE_MAX_DAILY_LOSS_PERCENT` (5), `TRADE_CLOUD_MAX_LOT` (1), `TRADE_MAX_PRICE_OFFSET` (5), `TRADE_MAX_SPREAD` (1).

## Khi mất mạng giữa lúc đặt lệnh
Web không bao giờ tự gửi lại. Lệnh chuyển sang "Đang kiểm tra với sàn" và web dò theo mã riêng của lệnh trong danh sách và lịch sử của sàn.

## Thử giao diện với sàn giả lập
`node tests/fakeMetaApi.js 39401` chạy bản giả lập; đặt `MT5_SIMULATED=true` (hiện dòng chữ sàn giả lập), `METAAPI_TOKEN=token-gia-lap` và ba biến
`METAAPI_PROVISIONING_URL`, `METAAPI_CLIENT_URL`, `METAAPI_MARKET_URL` bằng `http://127.0.0.1:39401`.

## Danh sách máy chủ của sàn
Lấy từ danh sách công khai của MetaQuotes dùng cho MT5 bản web (hơn 2 800 máy chủ), làm mới mỗi ngày, có bản lưu sẵn trong `backend/utils/mt5Servers.json`.
Sàn nào không nằm trong danh sách này thì khách gõ đúng tên máy chủ ghi trong MT5.
10 sàn phổ biến tại Việt Nam (chọn theo bảng tìm kiếm WikiFX tháng 10/2026 và các bài xếp hạng) nằm ở `backend/utils/mt5Brands.json`:
gom mọi công ty con của một sàn về một mục.
Ngày 24/12/2026 đã đối chiếu với ô "Server" trong MT5 thật: GTCFX, Exness, VT Markets, DBG Markets, XM, IC Markets, Vantage khớp hoàn toàn.
85 tên lấy từ mtbridge.in trước đây không có trong MT5 nên đã xoá. HFM, JustMarkets và các công ty con của FBS chưa đối chiếu được (MetaQuotes chặn tạm khi tìm dồn dập).
Không thêm tên máy chủ từ nguồn ngoài MetaQuotes.

## Lệnh gửi đi đúng như khách thấy
Máy chủ giữ bản xem trước khách đang nhìn (2 phút) và gửi đúng các mức đó. Giá lệch quá 0,5 hoặc 10% khoảng SL thì từ chối và bắt xem lại.

## Kiểm thử
- `tests/trade-http.test.js`: đi trọn luồng qua HTTP, đối chiếu lệnh khách thấy với lệnh sàn nhận, và thử tấn công.
- `tests/trade-chaos.test.js`: 260 vòng thao tác ngẫu nhiên kèm rớt mạng; đổi `CHAOS_SEED` để chạy kịch bản khác.
