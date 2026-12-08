// Dịch vụ tín hiệu v2: lấy dữ liệu, chạy trendEngine, lọc tin mạnh, trả về đúng định dạng giao diện đang dùng.
const engine = require('./trendEngine');
const marketService = require('./marketService');
const feedService = require('./feedService');

// Số liệu backtest của đúng code trendEngine (PAXG 1H → 4H, 09/2020–12/2026, phí 2 bp). Xem backtest/KET-QUA-V2.md.
const BACKTEST = Object.freeze({
  period: '2020–2026',
  trades: 335,
  winRate: 38.8,
  expectancyR: 0.155,
  avgWinR: 1.48,
  maxDrawdownR: 11,
  longestLosingStreak: 9,
  losingYears: '2020, 2022',
});

const NEWS_BEFORE_MS = 30 * 60000;
const NEWS_AFTER_MS = 60 * 60000;
const SOURCES = [
  { name: 'Binance XAUUSDT', url: 'https://fapi.binance.com/fapi/v1/klines?symbol=XAUUSDT&interval=1h&limit=1000' },
  { name: 'Binance PAXGUSDT', url: 'https://api.binance.com/api/v3/klines?symbol=PAXGUSDT&interval=1h&limit=1000' },
  { name: 'Binance PAXGUSDT', url: 'https://data-api.binance.vision/api/v3/klines?symbol=PAXGUSDT&interval=1h&limit=1000' },
];
const CACHE_MS = 60000;
let cache = null;

async function fetchHourly() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  let lastErr;
  for (const src of SOURCES) {
    try {
      const res = await fetch(src.url, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = await res.json();
      if (!Array.isArray(rows) || rows.length < 300) throw new Error('not enough candles');
      const hourly = rows.map(r => ({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4] }));
      const value = { hourly, live: hourly[hourly.length - 1].c, source: src.name };
      cache = { at: Date.now(), value };
      return value;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`Không lấy được dữ liệu nến vàng (${lastErr?.message || 'lỗi mạng'})`);
}

const timeVN = ms => new Date(ms).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', hour12: false });
const r2 = v => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const fmt = v => (Number.isFinite(v) ? v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '--');

async function upcomingHighImpactUsd(now) {
  try {
    const cal = await feedService.getCalendar();
    return cal.events.find(e => e.country === 'USD' && e.impact === 'High'
      && new Date(e.date).getTime() - now <= NEWS_BEFORE_MS
      && now - new Date(e.date).getTime() <= NEWS_AFTER_MS) || null;
  } catch {
    return null; // lịch lỗi: không chặn tín hiệu, ghi chú bên dưới
  }
}

function historyLine() {
  return `Lịch sử ${BACKTEST.period}: thắng ${BACKTEST.winRate}% số lệnh, trung bình +${BACKTEST.expectancyR}R mỗi lệnh sau phí; `
    + `có lúc thua ${BACKTEST.longestLosingStreak} lệnh liên tiếp và có năm lỗ (${BACKTEST.losingYears}).`;
}

function waitResponse(symbol, reason, extra = {}) {
  return {
    engine: 'v2',
    symbol,
    timeframe: '4h',
    direction: 'WAIT',
    orderType: 'WAIT',
    confidence: 0,
    entry: extra.price ?? null,
    stopLoss: null,
    takeProfit1: null,
    takeProfit2: null,
    takeProfit3: null,
    structure: reason,
    conclusion: reason,
    entryReason: reason,
    mtf: { bias: 'WAIT', setup: 'WAIT', entry: 'WAIT', aligned: false, reason },
    backtest: BACKTEST,
    ...extra,
  };
}

async function analyzeSignal({ symbol }) {
  const sym = String(symbol || '').trim().toUpperCase();
  if (sym !== 'XAUUSD') {
    return waitResponse(sym || '--', `Chưa có thuật toán đã kiểm chứng cho ${sym || 'mã này'}. Hiện chỉ phát tín hiệu cho XAUUSD; mã khác luôn ĐỨNG NGOÀI để bảo vệ vốn.`);
  }

  const now = Date.now();
  const [data, oanda, news] = await Promise.all([
    fetchHourly(),
    marketService.getTicker24h('XAUUSD').catch(() => null),
    upcomingHighImpactUsd(now),
  ]);

  // Nến lấy từ Binance; quy đổi mọi mức giá sang giá OANDA bằng chênh lệch hiện tại.
  const oandaPrice = Number(oanda?.price);
  const basis = Number.isFinite(oandaPrice) ? oandaPrice - data.live : 0;
  const px = v => r2(v + basis);
  const d = engine.decide(data.hourly, data.live, now);
  const priceNow = Number.isFinite(oandaPrice) ? r2(oandaPrice) : r2(data.live);
  const source = `${data.source} 1H→4H${basis ? `, quy đổi giá OANDA (${basis >= 0 ? '+' : ''}${basis.toFixed(2)})` : ''}`;
  const common = { price: priceNow, source, watch: { high: px(d.channelHigh), low: px(d.channelLow) }, nextCheckAt: d.nextBarClose };

  if (d.state === 'no-data') return waitResponse(sym, d.reason, common);

  const channelText = `Kênh 20 nến 4H hiện tại: đỉnh ${fmt(px(d.channelHigh))} – đáy ${fmt(px(d.channelLow))}.`;
  const nextText = `Nến 4H kế tiếp đóng lúc ${timeVN(d.nextBarClose)}.`;

  if (d.direction !== 'WAIT' && news) {
    const reason = `Có tín hiệu ${d.direction === 'BUY' ? 'MUA' : 'BÁN'} nhưng sắp/đang có tin USD tác động mạnh: ${news.title} lúc ${timeVN(new Date(news.date).getTime())}. `
      + 'Đứng ngoài từ 30 phút trước đến 60 phút sau tin vì giá có thể giật mạnh và giãn spread.';
    return waitResponse(sym, reason, common);
  }

  if (d.direction === 'WAIT') {
    let reason;
    if (d.state === 'flat') {
      reason = `Chưa có phá vỡ. ${channelText} Chỉ có tín hiệu MUA khi một nến 4H đóng trên ${fmt(px(d.channelHigh))}, BÁN khi đóng dưới ${fmt(px(d.channelLow))}. ${nextText}`;
    } else {
      const run = d.running;
      const dirText = run.dir === 'BUY' ? 'MUA' : 'BÁN';
      const why = d.state === 'stopped' ? 'giá đã chạm dừng lỗ của lệnh này'
        : d.state === 'chased' ? 'giá đã chạy quá 1 ATR so với điểm phá vỡ' : 'tín hiệu đã quá 4 giờ';
      reason = `Hệ thống đang theo lệnh ${dirText} mở lúc ${timeVN(run.openedAt)} (giá vào ${fmt(px(run.entry))}, dừng lỗ hiện tại ${fmt(px(run.stop))}, chốt lời ${fmt(px(run.target))}). `
        + `Không vào đuổi vì ${why}. Chờ phá vỡ mới. ${nextText}`;
    }
    return waitResponse(sym, reason, { ...common, mtf: { bias: d.running?.dir || 'WAIT', setup: 'WAIT', entry: 'WAIT', aligned: false, reason } });
  }

  const buy = d.direction === 'BUY';
  const entry = priceNow;
  const stopLoss = px(d.stopLoss);
  const takeProfit = px(d.takeProfit);
  if (!(buy ? stopLoss < entry && takeProfit > entry : stopLoss > entry && takeProfit < entry)) {
    return waitResponse(sym, `Mức giá hiện tại đã vượt khỏi vùng an toàn của tín hiệu. ${channelText} ${nextText}`, common);
  }
  const dirText = buy ? 'MUA' : 'BÁN';
  const reason = `Nến 4H đóng lúc ${timeVN(d.openedAt)} ${buy ? 'vượt lên trên đỉnh' : 'thủng xuống dưới đáy'} 20 nến trước (${fmt(px(buy ? d.channelHigh : d.channelLow))}) → tín hiệu ${dirText} theo xu hướng.`;
  const plan = `Vào lệnh thị trường quanh ${fmt(entry)}. Dừng lỗ ${fmt(stopLoss)} (2 ATR). Chốt lời ${fmt(takeProfit)} (3 lần rủi ro). `
    + `Sau mỗi nến 4H, dời dừng lỗ theo ${buy ? 'đáy' : 'đỉnh'} 10 nến 4H gần nhất (bấm phân tích lại để xem mức mới). `
    + `Tín hiệu hết hiệu lực lúc ${timeVN(d.validUntil)}; sau thời điểm đó không vào đuổi.`;
  return {
    engine: 'v2',
    symbol: sym,
    timeframe: '4h',
    direction: d.direction,
    orderType: buy ? 'BUY' : 'SELL',
    confidence: Math.round(BACKTEST.winRate),
    entry,
    stopLoss,
    takeProfit1: takeProfit,
    takeProfit2: null,
    takeProfit3: null,
    validUntil: d.validUntil,
    price: priceNow,
    source,
    watch: common.watch,
    nextCheckAt: d.nextBarClose,
    structure: reason,
    entryReason: plan,
    conclusion: `${reason}\n${plan}\n${historyLine()}`,
    mtf: { bias: d.direction, setup: d.direction, entry: d.direction, aligned: true, reason },
    backtest: BACKTEST,
  };
}

module.exports = { analyzeSignal, BACKTEST };
