// Nến vàng ĐÃ ĐÓNG cho đội Agent, quy đổi sang thang giá OANDA (giá người dùng thấy trên web).
// Nguồn nến giống thuật toán v2: Binance XAUUSDT (futures), dự phòng PAXGUSDT. Bỏ giờ vàng nghỉ cuối tuần.
const marketService = require('../services/marketService');

const BAR_MS = { '1h': 36e5, '4h': 144e5, '1d': 864e5 };
const LIMIT = { '1h': 1000, '4h': 600, '1d': 400 };
const SOURCES = [
  { name: 'Binance XAUUSDT', base: 'https://fapi.binance.com/fapi/v1/klines', symbol: 'XAUUSDT', max: 1500 },
  { name: 'Binance PAXGUSDT', base: 'https://api.binance.com/api/v3/klines', symbol: 'PAXGUSDT', max: 1000 },
  { name: 'Binance PAXGUSDT', base: 'https://data-api.binance.vision/api/v3/klines', symbol: 'PAXGUSDT', max: 1000 },
];

// Vàng nghỉ từ thứ 6 21:00 UTC tới chủ nhật 22:00 UTC.
function goldOpen(t) {
  const d = new Date(t); const day = d.getUTCDay(); const h = d.getUTCHours();
  return !(day === 6 || (day === 5 && h >= 21) || (day === 0 && h < 22));
}

async function fetchKlines(interval, limit) {
  let lastErr;
  for (const src of SOURCES) {
    try {
      const url = `${src.base}?symbol=${src.symbol}&interval=${interval}&limit=${Math.min(limit, src.max)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = await res.json();
      if (!Array.isArray(rows) || rows.length < 50) throw new Error('dữ liệu nến không đủ');
      return { source: src.name, rows: rows.map(r => ({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4] })) };
    } catch (err) { lastErr = err; }
  }
  throw new Error(`Không lấy được nến ${interval}: ${lastErr?.message || 'lỗi mạng'}`);
}

// Chỉ giữ nến đã đóng hoàn toàn và nến rơi vào giờ vàng mở cửa (nến ngày: bỏ thứ 7, chủ nhật).
function closedGoldBars(rows, interval, nowMs) {
  const ms = BAR_MS[interval];
  return rows.filter(b => b.t + ms <= nowMs).filter(b => (interval === '1d' ? ![0, 6].includes(new Date(b.t).getUTCDay()) : goldOpen(b.t)));
}

const shift = (bars, basis) => bars.map(b => ({ t: b.t, o: b.o + basis, h: b.h + basis, l: b.l + basis, c: b.c + basis }));

/**
 * Nến cho khung giao dịch + khung lớn hơn, cùng giá hiện tại OANDA và độ lệch quy đổi.
 * H1 → khung lớn H4; H4 → khung lớn D1.
 */
async function getAnalysisCandles(timeframe, nowMs = Date.now()) {
  const htf = timeframe === '1h' ? '4h' : '1d';
  const [main, big, quote] = await Promise.all([
    fetchKlines(timeframe, LIMIT[timeframe]),
    fetchKlines(htf, LIMIT[htf]),
    marketService.getTicker24h('XAUUSD').catch(() => null),
  ]);
  const live = main.rows[main.rows.length - 1].c;            // nến đang chạy: giá gần nhất của nguồn
  const oanda = Number(quote?.price);
  const basis = Number.isFinite(oanda) ? oanda - live : 0;
  return {
    timeframe,
    htf,
    price: Number.isFinite(oanda) ? oanda : live,
    basis: Math.round(basis * 100) / 100,
    source: `${main.source}${basis ? ' (quy đổi giá OANDA)' : ''}`,
    candles: shift(closedGoldBars(main.rows, timeframe, nowMs), basis),
    htfCandles: shift(closedGoldBars(big.rows, htf, nowMs), basis),
  };
}

module.exports = { getAnalysisCandles, closedGoldBars, goldOpen, BAR_MS };
