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

## Giai đoạn 3: chạy nền, lịch, lưu kết quả, API
| File | Vai trò |
|---|---|
| `candles.js` | nến H1/H4/D1 ĐÃ ĐÓNG (Binance XAUUSDT, dự phòng PAXG), bỏ giờ vàng nghỉ, quy đổi về giá OANDA |
| `orchestrator.js` | chạy 1 lượt: công thức → (bỏ qua AI nếu cả 2 kế hoạch không hợp lệ) → Technical+Macro → Bull+Bear → Trader → Risk Judge → ghép kết quả |
| `store.js` | bản mới nhất mỗi khung (`data/agent-latest.json`) + nhật ký quyết định (`data/agent-decisions.jsonl`) |
| `index.js` | dịch vụ chạy nền, MỘT lượt mỗi lúc, lịch theo giờ đóng nến (2 phút sau khi đóng, nghỉ cuối tuần, H1 chỉ trong giờ thanh khoản) |

API (trong `backend/server.js`):
- `GET /api/agents/latest?tf=1h|4h` — người dùng đã đăng nhập ĐỌC bản đã lưu. Không bao giờ gọi AI.
- `GET /api/agents/status` — admin: cấu hình, chi phí tháng, lượt đang chạy, lịch sử 20 lượt.
- `GET /api/agents/decisions?limit=100` — admin: nhật ký quyết định.
- `POST /api/agents/run {"tf":"1h"}` — admin chạy tay (trả 202 ngay, chạy nền 30–90 giây).

Bật trên VPS: điền các biến `AGENT_*` trong `/opt/xcapital/.env` (mẫu ở `.env.example`), đặt `AGENTS_ENABLED=true`,
rồi `sudo systemctl restart xcapital`. Kiểm tra bằng `GET /api/agents/status` (đăng nhập admin).

## Giai đoạn 4: giao diện + đo hiệu quả thật
- Web (mục **Bản tín hiệu**): thẻ "Hội đồng AI phân tích" chọn H1/H4, hiện quyết định, điểm tin cậy + 6 mục điểm có
  lý do, vùng vào/SL/TP, hạn hiệu lực, 4 báo cáo, ghi chú an toàn. Tự làm mới mỗi phút (chỉ đọc bản đã lưu).
- Admin (`/admin`): trạng thái, chi phí tháng, model 2 tầng, chạy tay H1/H4, lịch sử lượt chạy, nút
  **Chấm hiệu quả thật**.
- `evaluator.js` + `GET /api/agents/performance` (admin): chấm lại nhật ký quyết định bằng giá thật sau đó
  (lệnh giới hạn, khớp tới hạn, SL/TP1, cùng nến chạm cả hai = thua, phí 0.4 USD). So sánh 2 nhóm:
  **lệnh AI duyệt** và **kế hoạch hợp lệ AI chọn đứng ngoài**. Nếu nhóm thứ hai lãi hơn, AI đang làm hại.
  Cần ít nhất 30–50 lệnh đã khớp mới có ý nghĩa; chưa đủ thì đừng quảng cáo tỉ lệ thắng cho khách.
