// Lệnh chờ THEO XU HƯỚNG — nguồn Entry thứ hai, dùng khi thuật toán phá vỡ kênh (v2) đang WAIT.
//
// Quy tắc (backend/agents/levels.js, tham số đặt TRƯỚC khi backtest, không chỉnh theo kết quả):
//  - Chỉ đánh cùng chiều xu hướng: EMA50/EMA200 + cấu trúc đỉnh/đáy (HH/HL hoặc LH/LL) cùng hướng.
//  - Vùng vào: hồi về hỗ trợ (MUA) / kháng cự (BÁN) trong phạm vi 1.5 ATR, hoặc quanh giá hiện tại.
//  - Dừng lỗ sau đỉnh/đáy cấu trúc (1–3 ATR); TP1 = vùng cản kế tiếp hoặc 1.5R; chỉ ra lệnh khi R:R ≥ 1.2.
//  - Lệnh giới hạn có hạn hiệu lực 4 nến (H4: 2 nến); quá hạn chưa khớp thì bỏ.
//
// Backtest trên nến 1 phút thật, phí 0.4 USD/lệnh (backtest/v3/levels-baseline.js, KET-QUA-V3.md).
// M5 không đạt (năm 1 lỗ −0.13R) nên KHÔNG bật; M1 chưa kiểm chứng.
const { computeLevels } = require('../agents/levels');

const PULLBACK_STATS = Object.freeze({
  '15m': { label: 'M15', years: [{ name: '2025 (PAXG)', n: 872, winRate: 43.6, expectancyR: 0.05 }, { name: '2026 (XAUUSDT)', n: 810, winRate: 43.8, expectancyR: 0.08 }] },
  '30m': { label: 'M30', years: [{ name: '2025 (PAXG)', n: 428, winRate: 44.6, expectancyR: 0.06 }, { name: '2026 (XAUUSDT)', n: 423, winRate: 44.2, expectancyR: 0.09 }] },
  '1h': { label: 'H1', years: [{ name: '2025 (PAXG)', n: 214, winRate: 50.9, expectancyR: 0.23 }, { name: '2026 (XAUUSDT)', n: 228, winRate: 43.0, expectancyR: 0.09 }] },
  '4h': { label: 'H4', years: [{ name: '2025 (PAXG)', n: 65, winRate: 47.7, expectancyR: 0.22 }, { name: '2026 (XAUUSDT)', n: 40, winRate: 45.0, expectancyR: 0.16 }] },
});

function combined(tf) {
  const s = PULLBACK_STATS[tf];
  const n = s.years.reduce((a, y) => a + y.n, 0);
  const win = s.years.reduce((a, y) => a + y.winRate * y.n, 0) / n;
  const exp = s.years.reduce((a, y) => a + y.expectancyR * y.n, 0) / n;
  return { trades: n, perYear: Math.round(n / 2), winRate: Math.round(win * 10) / 10, expectancyR: Math.round(exp * 1000) / 1000 };
}

function statsLine(tf) {
  const s = PULLBACK_STATS[tf];
  return `Lịch sử lệnh chờ theo xu hướng khung ${s.label} (nến 1 phút thật 12/2024–12/2026, phí 0.4 USD): `
    + s.years.map(y => `${y.name}: ${y.n} lệnh, thắng ${y.winRate}%, ${y.expectancyR >= 0 ? '+' : ''}${y.expectancyR}R/lệnh`).join('; ')
    + '. Thắng dưới 50% nhưng lệnh thắng lớn hơn lệnh thua; có chuỗi thua dài, chỉ rủi ro 0.5–1% vốn mỗi lệnh.';
}

/**
 * @param {object} p
 *  - bars: nến ĐÃ ĐÓNG của khung (thang giá OANDA), tối thiểu 210 nến
 *  - tf, price (OANDA hiện tại), nowMs
 *  - runningDir: hướng lệnh phá vỡ kênh đang chạy (nếu có) — ngược hướng thì không ra lệnh chờ
 * @returns null nếu không có lệnh chờ hợp lệ, ngược lại là object kế hoạch.
 */
function trendPullbackPlan({ bars, tf, price, nowMs = Date.now(), runningDir = null }) {
  if (!PULLBACK_STATS[tf] || !Array.isArray(bars) || bars.length < 210) return null;
  let lv;
  try { lv = computeLevels({ candles: bars, price, timeframe: tf, nowMs }); } catch { return null; }
  const f = lv.features;
  const up = f.trendEma === 'TĂNG' && /^TĂNG/.test(f.structure);
  const down = f.trendEma === 'GIẢM' && /^GIẢM/.test(f.structure);
  const dir = up ? 'BUY' : down ? 'SELL' : null;
  if (!dir) return { none: true, reason: `EMA xếp ${f.trendEma}, cấu trúc ${f.structure.toLowerCase()} — chưa đồng thuận một xu hướng.`, levels: lv };
  if (runningDir && runningDir !== dir) return { none: true, reason: `Xu hướng EMA nghiêng ${dir === 'BUY' ? 'TĂNG' : 'GIẢM'} nhưng lệnh phá vỡ kênh đang chạy ngược chiều — tránh tín hiệu mâu thuẫn.`, levels: lv };
  const plan = lv.plans[dir];
  if (!plan.valid) return { none: true, reason: `Có xu hướng ${dir === 'BUY' ? 'TĂNG' : 'GIẢM'} nhưng ${plan.invalidReasons.join('; ')} — chưa có điểm vào đáng giá.`, levels: lv, watch: plan };
  return { none: false, dir, plan, levels: lv, stats: combined(tf), statsLine: statsLine(tf) };
}

module.exports = { trendPullbackPlan, PULLBACK_STATS, combined, statsLine };
