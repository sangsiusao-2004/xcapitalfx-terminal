# Nghiên cứu v3: lệnh lướt chốt lời cố định 100 pip (10 USD) cho vàng

Mục tiêu: tín hiệu thắng khoảng 100 pip, không giữ lệnh xa, tỉ lệ thắng cao.
Quy ước: 1 pip = 0.1 USD. Phí mỗi lệnh 0.40 USD/oz. Thực thi trên nến 1 phút; chạm cả SL và TP
trong cùng 1 phút thì tính THUA. Năm 1 (PAXG 12/2024–12/2025) để chọn, năm 2 (XAUUSDT 12/2025–12/2026)
chỉ mở một lần để kiểm tra. Đối chứng: vào lệnh ngẫu nhiên cùng TP/SL.

## Kết quả (kỳ vọng USD mỗi lệnh sau phí, SL 20 USD)
| Chiến lược | Năm 1 | Năm 2 (kiểm tra) |
|---|---|---|
| Phá vỡ 15 phút đầu phiên Mỹ (NY ORB) | +1.90 (thắng 67.8%) | +0.22 (thắng 68.5%) |
| NY ORB lọc xu hướng H1 | — | −0.24 |
| Phá vỡ phiên London | +1.13 | +0.37 |
| Nến H1 có đà mạnh | +0.78 | +0.50 |
| Donchian M15 + lọc H1 | +0.97 | −0.33 |
| Connors RSI(2) | +0.36 | −0.34 |
| Hồi về EMA theo xu hướng | −2.24 | −0.25 |
| Bollinger đi ngang | −1.77 | −1.25 |
| Hồi về VWAP | −0.15 | −0.68 |
| Đỉnh/đáy ngày trước | +0.33 | −0.27 |
| Đối chứng: vào ngẫu nhiên | −0.40 | −0.15 |
| Đối chứng: chỉ MUA ngẫu nhiên | +1.11 | −1.01 |

## Kết luận
- Tỉ lệ thắng 65–70% đạt được dễ dàng với TP 10 / SL 20 USD, kể cả vào lệnh ngẫu nhiên. Tỉ lệ thắng cao
  KHÔNG có nghĩa là có lãi.
- Không chiến lược nào có khoảng tin cậy 95% nằm trên 0 ở năm kiểm tra. Lãi năm 1 chủ yếu do vàng tăng mạnh.
- Vì vậy CHƯA đưa chế độ lướt 100 pip lên web. Bot giữ thuật toán v2 (Donchian theo khung, số liệu thật).

## Chạy lại
`DATA_DIR=<thư mục có PAXGUSDT.json, XAUUSDT.json> node backtest/v3/scalp100.js`
`DATA_DIR=... node backtest/v3/split.js XAUUSDT.json nyORB,londonBreakout,randomLong`

---

## Kiểm tra nền cho đội Agent: mức giá do `backend/agents/levels.js` tính (chưa có AI)
`DATA_DIR=... node backtest/v3/levels-baseline.js` — mỗi nến H1 đóng: tính kế hoạch, đặt lệnh giới hạn ở giữa
vùng vào, chờ khớp tới hạn; khớp thì chạy tới SL hoặc TP1 (thoát hết), tối đa 48 giờ; phí 0.4 USD; chỉ lấy kế
hoạch hợp lệ (R:R ≥ 1.2). Tham số của levels.js đặt trước, KHÔNG chỉnh sau khi xem kết quả.

| Luật chọn kế hoạch | Năm 1 (PAXG) | Năm 2 (XAUUSDT, kiểm tra) |
|---|---|---|
| Theo xu hướng (EMA H1 + cấu trúc đỉnh/đáy cùng chiều) | 214 lệnh, thắng 50.9%, +0.23R (KTC95 +0.05…+0.40) | 228 lệnh, thắng 43%, +0.09R (KTC95 −0.03…+0.22) |
| Ngược xu hướng | 258 lệnh, 30.6%, −0.20R | 246 lệnh, 35%, −0.06R |
| Ngẫu nhiên (đối chứng) | 306 lệnh, 37.3%, −0.04R | 282 lệnh, 36.9%, −0.05R |

Kết luận: mức giá theo công thức là nền dùng được KHI đánh thuận xu hướng; ngược xu hướng thì lỗ. Vì vậy prompt
Trader/Risk Judge cấm đánh ngược khung lớn. Năm 2 dương nhưng chưa đủ chắc chắn thống kê: phần AI phải được đo
thật bằng nhật ký quyết định (giai đoạn 4) trước khi khuyến khích người dùng dùng tiền thật.

---

## Lệnh chờ theo xu hướng trên nhiều khung (đã bật trên web từ bản này)
`TF=15m|30m|1h|4h|5m DATA_DIR=... node backtest/v3/levels-baseline.js` — cùng quy tắc, cùng tham số, giữ tối đa 48 nến.

| Khung | Năm 1 (PAXG) | Năm 2 (XAUUSDT) | Ngẫu nhiên năm 2 | Bật trên web |
|---|---|---|---|---|
| M5 | 2406 lệnh, 38%, −0.13R (KTC dưới 0) | 2472 lệnh, 42.2%, +0.02R | −0.09R | KHÔNG |
| M15 | 872 lệnh, 43.6%, +0.05R | 810 lệnh, 43.8%, +0.08R | −0.08R | có |
| M30 | 428 lệnh, 44.6%, +0.06R | 423 lệnh, 44.2%, +0.09R (KTC +0.01…+0.16) | −0.05R | có |
| H1 | 214 lệnh, 50.9%, +0.23R (KTC +0.05…+0.40) | 228 lệnh, 43%, +0.09R | −0.05R | có |
| H4 | 65 lệnh, 47.7%, +0.22R | 40 lệnh, 45%, +0.16R | −0.13R | có |

Trên web (`backend/services/pullbackSignal.js`): khi thuật toán phá vỡ kênh đang WAIT, nếu EMA + cấu trúc cùng
một xu hướng và kế hoạch đạt R:R ≥ 1.2 → đưa LỆNH CHỜ (BUY/SELL LIMIT) tại giữa vùng vào, có hạn hiệu lực
(4 nến; H4: 2 nến). Không đưa khi: tin USD mạnh sắp/đang ra, lệnh phá vỡ kênh đang chạy ngược chiều, hoặc
khung M1/M5. Mức lãi mỗi lệnh nhỏ (+0.05…+0.2R): chỉ rủi ro 0.5–1% vốn mỗi lệnh.
