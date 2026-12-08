# Backtest thuật toán AI Signal (aiService.js)

## Kết luận
Chưa tìm thấy lợi thế có thể dùng được. Chấm từng tín hiệu độc lập (giống người dùng bấm lúc bất kỳ),
kỳ vọng xấp xỉ 0 khi không tính phí và âm khi tính spread.

## Cách đo
- Chạy đúng hàm `analyzeMarketContext` và `applyMultiTimeframeFilter` của dự án tại mỗi mốc đóng nến 5 phút.
- Vàng: nến 1 phút Binance XAUUSDT (12/2025–12/2026) và PAXGUSDT (12/2024–12/2025), bỏ cuối tuần.
- Chỉ số TradingView được tính lại từ nến, đã đối chiếu với TradingView.
- Lệnh limit chờ tối đa 60 phút, thoát ở TP1/SL, giữ tối đa 24h; chạm SL và TP cùng một nến tính là SL.
- R = số tiền rủi ro của một lệnh (ví dụ 10 USD).

## Vàng, từng tín hiệu độc lập (khoảng 42.000 lệnh khớp mỗi năm)
| Dữ liệu | Spread | Tỉ lệ thắng | Kỳ vọng/lệnh | Tung đồng xu |
|---|---|---|---|---|
| 2026 | 0 | 53.4% | -0.006R | -0.021R |
| 2026 | 0.30 | 51.5% | -0.044R | -0.057R |
| 2025 | 0 | 48.4% | -0.020R | -0.027R |
| 2025 | 0.30 | 46.8% | -0.053R | -0.059R |

## Chạy liên tục (đóng lệnh xong vào ngay tín hiệu kế tiếp)
Kỳ vọng +0.06R với spread 0.2–0.3 ở cả hai năm. Mất dần khi đặt lệnh trễ 3 phút, âm (-0.06 đến -0.07R)
với giả định xấu. Đây là hiệu ứng chọn thời điểm, người dùng bấm thủ công không hưởng được. Cần nghiên cứu thêm,
chưa phải bằng chứng.

## Người dùng bấm 2 lần/ngày trong 3 tháng (giả lập 1000 người, spread 0.30)
- 2026: trung vị -6.4R, 78% bị lỗ.
- 2025: trung vị -10.5R, 89% bị lỗ.

## Vấn đề phát hiện trong thuật toán
1. R:R tại TP1 khoảng 0.96, cần thắng khoảng 53% mới hoà khi có spread.
2. "Độ tin cậy" không phải xác suất thắng: nhóm 80+ vẫn chỉ thắng khoảng 47–52%.
3. Khung thời gian người dùng chọn không đổi Entry/SL/TP: luôn lấy từ phân tích 5 phút.
4. BTC: SL tối đa 20 USD trên giá khoảng 47.000, nhỏ hơn phí giao dịch. Lỗ gần như chắc chắn.
5. Chuỗi lệnh 3 tầng kém hơn lệnh đơn (-0.03R với spread 0.35, chạy liên tục).

## Giới hạn
Giá không phải OANDA; không mô phỏng giãn spread lúc tin mạnh; quá khứ không bảo đảm tương lai.

## Chạy lại
`node fetch.js`, `node run.js XAUUSDT`, `node evaluate.js XAUUSDT`, `node stress.js XAUUSDT`, `node allsignals.js XAUUSDT`
(`run2.js` dùng cho PAXGUSDT; dữ liệu PAXGUSDT tải riêng cùng định dạng).
