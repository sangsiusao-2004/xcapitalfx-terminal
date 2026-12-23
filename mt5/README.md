# Cầu nối MT5 (XCapitalBridge)

**Chỉ chạy trên tài khoản demo.** EA chưa được biên dịch và chạy thử trên MT5 thật: hãy làm bước kiểm thử bên dưới trước khi dùng.

## Cài đặt (máy tính hoặc VPS Windows)
1. Mở MT5, đăng nhập **tài khoản demo** ở sàn của bạn.
2. `File > Open Data Folder`, chép `XCapitalBridge.mq5` vào `MQL5\Experts`.
3. Mở MetaEditor, mở file đó, bấm **Compile** (F7). Phải báo `0 errors`.
4. Trong MT5: `Tools > Options > Expert Advisors`: bật **Allow algorithmic trading** và **Allow WebRequest for listed URL**, thêm `https://xcapitalfx.net`.
5. Trên web: mục **Kết nối MT5**, mở "Cách khác: tự chạy EA", bấm **Lấy mã ghép nối**, nhập mã PIN giao dịch (hiệu lực 10 phút).
6. Kéo EA vào biểu đồ vàng bất kỳ, dán mã vào ô `PairCode`, bật **AutoTrading**.

Góc trái biểu đồ hiện `X Capital: đã kết nối` là xong.

## Giới hạn nằm trên máy của bạn
`MaxLot`, `MaxOrdersPerDay`, `MaxDailyLossPercent`, `MaxPriceOffset`, `MaxSpread`, `ConfirmOnTerminal`.
Máy chủ web không sửa được các giá trị này.

## Tắt khẩn cấp
- Nút **DỪNG KHẨN CẤP** trên web: huỷ lệnh chờ, không nhận lệnh mới. **Không tự đóng vị thế đã khớp.**
- Trong MT5: tắt **AutoTrading**, hoặc gỡ EA khỏi biểu đồ (khi đó lệnh chờ không còn được tự huỷ khi hết hạn).

## Kiểm thử trên demo trước khi tin dùng
1. Đặt một lệnh chờ từ web, kiểm tra lot, SL, TP trong MT5.
2. Để lệnh chờ hết hạn: EA phải tự xoá.
3. Bấm hai lần liên tiếp: chỉ có một lệnh.
4. Bấm DỪNG KHẨN CẤP khi đang có lệnh chờ.
5. Đặt `MaxOrdersPerDay = 0`: EA phải từ chối.
6. Tắt AutoTrading: web phải báo không đặt được.
