# Thuật toán v2: theo xu hướng, phá vỡ kênh Donchian (vàng)

## Cập nhật v2.5.0: chạy theo đúng khung người dùng chọn
Trước đây bot luôn phân tích khung 4H dù người dùng chọn khung khác. Nay cùng một bộ quy tắc
(kênh 20 nến, dừng lỗ 2 ATR, chốt lời 3R, dời dừng lỗ theo 10 nến, tín hiệu hiệu lực 1 nến)
chạy trên M1, M5, M15, M30, 1H, 4H và 1D. Không chỉnh tham số riêng từng khung để tránh mò số.

Backtest đúng code `trendEngine.js` từng khung, phí 0.4 USD/oz mỗi lệnh (`node backtest/v2/timeframes.js`):

| Khung | Dữ liệu | Lệnh/năm | Thắng | Kỳ vọng/lệnh | KTC 95% | Xử lý trên web |
|---|---|---|---|---|---|---|
| M1 | 1 phút 12/2024–12/2026 | ~17.000 | 29.7% | −0.19R | −0.25…−0.13 | Thua chắc: phân tích, nêu thiên hướng, không đưa Entry/SL/TP |
| M5 | 1 phút 12/2024–12/2026 | ~3.150 | 29.3% | −0.11R | −0.17…−0.05 | Thua chắc: như M1 |
| M15 | 1 phút 12/2024–12/2026 | ~1.000 | 32.4% | −0.01R | −0.08…+0.05 | Hoà vốn: ra lệnh kèm cảnh báo |
| M30 | 1 phút 12/2024–12/2026 | ~485 | 35.7% | +0.09R | −0.01…+0.18 | Cả 2 năm dương: ra lệnh |
| 1H | 1 giờ 2020–2026 | ~200 | 32.3% | −0.01R | −0.09…+0.07 | Hoà vốn: ra lệnh kèm cảnh báo |
| 4H | 1 giờ 2020–2026 | ~54 | 38.8% | +0.16R | +0.02…+0.30 | Có lợi thế rõ: ra lệnh |
| 1D | 1 giờ 2020–2026 | ~10 | 45.8% | +0.38R | −0.02…+0.81 | Mọi giai đoạn dương, ít lệnh: ra lệnh |

Khung càng nhỏ thì khoảng dừng lỗ càng ngắn (M1 khoảng 2.6 USD, 4H khoảng 29 USD) nên spread
chiếm phần lớn lợi nhuận. Muốn vẫn cho M1/M5 ra điểm vào: đổi `TRADE_ON_LOSING_TIMEFRAMES`
trong `backend/services/signalServiceV2.js` (không khuyến nghị). Số liệu trên web lấy từ
`backend/services/backtestStats.js`, sinh từ `backtest/v2/timeframes-result.json`.

---

## Phần gốc: khung 4H

## Quy tắc
- Gộp nến 1H thành nến 4H đã đóng (bỏ giờ vàng nghỉ cuối tuần).
- **BUY** khi nến 4H đóng trên đỉnh cao nhất của 20 nến 4H trước; **SELL** khi đóng dưới đáy thấp nhất.
- Dừng lỗ ban đầu 2 × ATR(14, 4H). Chốt lời 3R. Sau mỗi nến 4H, dời dừng lỗ theo đáy (BUY) / đỉnh (SELL) của 10 nến 4H.
- Tín hiệu chỉ còn hiệu lực **4 giờ** sau khi nến 4H đóng, và không vào nếu giá đã chạy quá 1 ATR hoặc đã thủng dừng lỗ.
- Mọi lúc khác: **WAIT**, kèm kênh đỉnh/đáy cần theo dõi.
- Có tin USD tác động mạnh trong khoảng 30 phút trước đến 60 phút sau: **WAIT** (bộ lọc an toàn, chưa backtest được vì thiếu lịch sử tin).
- Chỉ áp dụng XAUUSD. Mã khác trả WAIT vì chưa kiểm chứng.
- Code: `backend/services/trendEngine.js`, `backend/services/signalServiceV2.js`. Quay về thuật toán cũ: đặt biến môi trường `SIGNAL_ENGINE=v1`.

## Cách nghiên cứu
- Dữ liệu: Binance PAXGUSDT 1H, 09/2020 → 12/2026 (khoảng 55.000 nến).
- Chia trước: học tới 06/2024, kiểm tra 07/2024 → 12/2026.
- Thử 5 chiến lược kinh điển với tham số mặc định (không mò tham số):
  - Hồi về trong xu hướng: −0.10R.
  - Donchian 4H: −0.035R.
  - Đà tăng/giảm theo ngày: +0.04R.
  - Đảo chiều trong biên độ: +0.05R, chỉ 27 lệnh.
  - Phá vỡ phiên London: −0.11R.
  - Trên dữ liệu học, không có chiến lược nào có khoảng tin cậy trên 0. Donchian 4H kém tung đồng xu ít nhất (−0.035 so với −0.106).
- Mở dữ liệu kiểm tra một lần: Donchian 4H đạt **+0.36R/lệnh** (khoảng tin cậy 95%: +0.07…+0.68). Lãi chủ yếu từ lệnh MUA vì vàng tăng 63% trong giai đoạn này. Đối chứng "luôn MUA" đạt +0.48R.
- Độ bền: cả 18 tổ hợp tham số lân cận (kênh 15/20/30 nến, dừng lỗ 1.5/2/3 ATR, phí 1.2 và 2.5 bp) đều dương trên 6 năm.
- Cách thoát (chốt 3R kèm dời dừng lỗ) được chọn sau khi đã xem toàn bộ dữ liệu, nên **có thiên lệch chọn lựa**.

## Kết quả của đúng code chạy trên web (phí 2 bp, 2020–2026)
| | |
|---|---|
| Số lệnh | 335 (khoảng 50/năm) |
| Tỉ lệ thắng | 38.8% |
| Kỳ vọng | +0.155R mỗi lệnh |
| Lãi trung bình khi thắng | 1.48R |
| Sụt giảm tối đa | 11R |
| Chuỗi thua dài nhất | 9 lệnh |

| Năm | 2020 | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 |
|---|---|---|---|---|---|---|---|
| Tổng R | −4.6 | +1.5 | −4.4 | +15.2 | −0.1 | +30.0 | +14.5 |

Vào trễ làm mất lợi thế: trễ 2 giờ còn +0.10R, trễ 4 giờ còn +0.03R, trễ 8 giờ thành −0.04R. Vì vậy tín hiệu có hạn 4 giờ.

## Cần biết trước khi dùng tiền thật
- Đây là chiến lược theo xu hướng: **thua nhiều lệnh nhỏ khi thị trường đi ngang**, lãi lớn khi có xu hướng mạnh. Có năm lỗ.
- Phần lớn lãi đến từ giai đoạn vàng tăng mạnh 2023–2026. Nếu vàng đi ngang nhiều năm, kết quả có thể âm.
- Giá dùng để nghiên cứu là PAXG/XAUUSDT, không phải OANDA; mức giá trên web được quy đổi theo chênh lệch hiện tại.
- Chưa mô phỏng spread giãn lúc tin mạnh và trượt giá lớn.
- Nên chạy song song, chỉ ghi nhận tín hiệu, ít nhất 1–2 tháng trước khi khuyến khích người dùng vào tiền thật.

## Chạy lại
Đặt `PAXG_1h.json` vào `backtest/v2/` (tải nến 1H PAXGUSDT từ Binance), rồi chạy:
`node insample.js`, `node oos.js`, `node robust.js`, `node usage.js`, `node engine-check.js`.
