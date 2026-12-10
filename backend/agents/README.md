# Đội Agent phân tích vàng XAU/USD (Node.js, không cần Python/MongoDB/Redis)

Luồng (tham khảo ý tưởng từ TradingAgents, Apache-2.0; mã và prompt viết mới cho vàng):

```
nến đã đóng ─► levels.js (CÔNG THỨC: hỗ trợ/kháng cự, PLAN_BUY, PLAN_SELL: Entry/SL/TP, R:R)
macroData.js (DXY, lợi suất Mỹ, lịch tin, tiêu đề tin) ─┐
                                                         ▼
Tầng 1 (model rẻ):  Technical Analyst ─┬─► Bull Researcher ─┐
                    Macro & News       ─┘   Bear Researcher ─┤
Tầng 2 (model sâu):                         Trader ◄────────┘ ─► Risk Judge (chấm điểm theo thang)
                                                                      ▼
schema.js: kiểm tra JSON + ÉP luật an toàn ─► kết quả JSON chuẩn
```

| File | Vai trò |
|---|---|
| `config.js` | 2 tầng model qua `.env` (OpenAI-compatible hoặc Anthropic), ngân sách tháng, khung chạy |
| `llmClient.js` | gọi API, bóc JSON, thử lại 1 lần, đếm token/chi phí, chặn khi vượt ngân sách |
| `levels.js` | tính Entry/SL/TP bằng công thức (ATR, đỉnh/đáy fractal, vùng cung cầu) — AI không sửa được |
| `macroData.js` | adapter dữ liệu: DXY (TradingView), lợi suất (U.S. Treasury), lịch & tin (feedService của web) |
| `prompts.js` | system prompt 6 Agent + dựng phần DỮ LIỆU; chống chèn lệnh qua tin tức |
| `schema.js` | kiểm tra JSON từng Agent, điểm tin cậy theo thang, luật an toàn, ghép kết quả cuối |

Luật an toàn (ép bằng code trong `schema.js`, không phụ thuộc AI):
- Entry/SL/TP luôn lấy từ `levels.js`. Không chọn kế hoạch có R:R < 1.2.
- Risk Judge chỉ giữ nguyên hoặc hạ về WAIT, không đổi chiều lệnh.
- Điểm tin cậy = 4 mục AI chấm (mỗi mục phải có lý do kèm số liệu, sai thang → 0) + điểm R:R + điểm lịch sử
  backtest do hệ thống tự tính. Dưới ngưỡng (mặc định 60) → WAIT. Rủi ro tin tức CAO → WAIT.
- Điểm tin cậy KHÔNG phải xác suất thắng; giao diện phải ghi rõ.

Kiểm chứng nền: `backtest/v3/KET-QUA-V3.md` (mức giá công thức + đánh thuận xu hướng: +0.23R năm 1, +0.09R năm 2).
Kiểm thử: `node tests/agents.test.js`.
