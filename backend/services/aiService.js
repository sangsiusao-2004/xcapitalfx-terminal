const { CONFIG } = require('../config');
const anthropicRepository = require('../repositories/anthropicRepository');
const marketService = require('./marketService');
const tradingViewRepository = require('../repositories/tradingViewRepository');
const proAnalysis = require('./proAnalysis');
const { scoreQuality } = require('./signalQuality');

const TV_SYMBOLS = {
  XAUUSD: 'OANDA:XAUUSD',
};
// Bộ 3 khung đọc cùng lúc cho từng khung người dùng chọn: [khung lớn (xu hướng), khung setup, khung vào lệnh].
const MTF_SETS = {
  '1m': ['15m', '5m', '1m'], '5m': ['1h', '15m', '5m'], '15m': ['4h', '1h', '15m'], '30m': ['4h', '1h', '30m'],
  '1h': ['1d', '4h', '1h'], '4h': ['1w', '1d', '4h'], '1d': ['1M', '1w', '1d'],
};
// Hệ số co giãn SL/TP theo khung (bản cũ khoá cho lướt sóng M5: SL 6–20 giá, TP1 5–7 giá).
const TF_SCALE = { '1m': 0.6, '5m': 1, '15m': 1.4, '30m': 1.8, '1h': 2.5, '4h': 4.5, '1d': 8, '1w': 14, '1M': 24 };
const TF_LABEL = { '1m': 'M1', '5m': 'M5', '15m': 'M15', '30m': 'M30', '1h': 'H1', '4h': 'H4', '1d': 'D1', '1w': 'W1', '1M': 'MN' };

function normalizeSymbol(symbol) {
  return String(symbol || '').trim().toUpperCase();
}

function normalizeTimeframe(timeframe) {
  const allowed = new Set(['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M']);
  return allowed.has(timeframe) ? timeframe : '1h';
}

function ema(values, period) {
  if (!values.length) return 0;
  const k = 2 / (period + 1);
  let value = values[0];
  for (let i = 1; i < values.length; i++) value = values[i] * k + value * (1 - k);
  return value;
}

function rsi(values, period = 14) {
  if (values.length <= period) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  if (losses === 0) return 100;
  const rs = (gains / period) / (losses / period);
  return 100 - (100 / (1 + rs));
}

function atr(candles, period = 14) {
  if (candles.length <= period) return 0;
  let total = 0;
  for (let i = candles.length - period; i < candles.length; i++) {
    const current = candles[i];
    const prev = candles[i - 1];
    total += Math.max(
      current.high - current.low,
      Math.abs(current.high - prev.close),
      Math.abs(current.low - prev.close)
    );
  }
  return total / period;
}

function highest(candles, key) {
  return Math.max(...candles.map(candle => candle[key]).filter(Number.isFinite));
}

function lowest(candles, key) {
  return Math.min(...candles.map(candle => candle[key]).filter(Number.isFinite));
}

function round(value, digits = 4) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function sameDirection(a, b) {
  return a !== 'WAIT' && b !== 'WAIT' && a === b;
}

function oppositeDirection(a, b) {
  return (a === 'BUY' && b === 'SELL') || (a === 'SELL' && b === 'BUY');
}

function normalizeRiskSettings(riskSettings = {}) {
  const balance = Number(riskSettings.balance);
  const riskPercent = Number(riskSettings.riskPercent);
  return {
    balance: Number.isFinite(balance) && balance > 0 ? balance : 0,
    riskPercent: Number.isFinite(riskPercent) && riskPercent > 0 ? riskPercent : 1,
  };
}

function getScalpProfile(context, riskSettings, marketBias = {}) {
  const k = TF_SCALE[context.timeframe] || 1;
  const atrValue = Number(context.technicals.atr || context.range * 0.25);
  const risk = normalizeRiskSettings(riskSettings);
  const riskAmount = risk.balance ? risk.balance * risk.riskPercent / 100 : 0;
  const riskFactor = clamp((risk.riskPercent - 1) / 4, 0, 1);
  const highRiskPenalty = riskFactor * 8;
  const smallAccountPenalty = risk.balance && riskAmount < 10 ? 1.2 : 0;
  const maxStopPrice = clamp((20 - highRiskPenalty - smallAccountPenalty) * k, 8 * k, 20 * k);
  const stopPrice = clamp((atrValue * 0.42 * (1 - riskFactor * 0.35)) - smallAccountPenalty, 6 * k, maxStopPrice);
  const entryPullbackPrice = clamp((atrValue * 0.12 * (1 - riskFactor * 0.42)) - smallAccountPenalty * 0.15, 1.5 * k, 5 * k);
  const trendStrength = clamp(Math.abs(Number(marketBias.score || 0)) / 7, 0, 1);
  const hotMarket = atrValue >= 18 || Math.abs(Number(context.change || 0)) >= 1.2 || trendStrength > 0.72;
  const tp1Price = clamp(((hotMarket ? 6.2 : 5.4) + trendStrength * 0.8 - riskFactor * 0.9) * k, 5 * k, 7 * k);
  const tp2Price = clamp(tp1Price * (1.75 + trendStrength * 0.45) + (hotMarket ? 1.5 : 0) * k, 9 * k, 22 * k);
  const tp3Price = clamp(tp1Price * (2.9 + trendStrength * 0.9) + (hotMarket ? 3 : 0) * k, 16 * k, 30 * k);
  const confidencePenalty = riskFactor >= 0.75 ? 8 : riskFactor > 0 ? 4 : 0;

  return {
    atrValue,
    risk,
    riskFactor,
    riskAmount,
    stopDistance: stopPrice,
    entryPullback: entryPullbackPrice,
    tp1Distance: tp1Price,
    tp2Distance: tp2Price,
    tp3Distance: tp3Price,
    stopPrice: round(stopPrice, 2),
    tp1Price: round(tp1Price, 2),
    tp2Price: round(tp2Price, 2),
    tp3Price: round(tp3Price, 2),
    confidencePenalty,
  };
}

function parseTradingViewTechnicals(raw) {
  const row = raw.data?.[0];
  if (!row) return null;
  const [
    name,
    close,
    change,
    recommendAll,
    recommendMa,
    recommendOther,
    rsiValue,
    rsiPrev,
    macd,
    macdSignal,
    ema20,
    ema50,
    ema200,
    adx,
    stochK,
    stochD,
    cci20,
    momentum,
    atrValue,
  ] = row.d;

  return {
    name,
    close: Number(close),
    change: Number(change),
    recommendAll: Number(recommendAll),
    recommendMa: Number(recommendMa),
    recommendOther: Number(recommendOther),
    rsi: Number(rsiValue),
    rsiPrev: Number(rsiPrev),
    macd: Number(macd),
    macdSignal: Number(macdSignal),
    ema20: Number(ema20),
    ema50: Number(ema50),
    ema200: Number(ema200),
    adx: Number(adx),
    stochK: Number(stochK),
    stochD: Number(stochD),
    cci20: Number(cci20),
    momentum: Number(momentum),
    atr: Number(atrValue),
  };
}

function buildSnapshotFromTicker(ticker, technicals) {
  const price = Number(technicals?.close || ticker.price);
  const open = Number(ticker.open);
  const high = Number(ticker.high);
  const low = Number(ticker.low);
  const range = Math.max(high - low, price * 0.002);
  return {
    price,
    open,
    high,
    low,
    change: Number(ticker.change),
    volume: Number(ticker.volume || 0),
    range,
    candles: [],
    technicals,
  };
}

async function collectMarketContext(symbol, timeframe) {
  const cleanSymbol = normalizeSymbol(symbol);
  const cleanTimeframe = normalizeTimeframe(timeframe);
  if (!cleanSymbol) throw new Error('symbol is required');

  const ticker = await marketService.getTicker24h(cleanSymbol);
  let candles = [];
  let technicals = null;

  if (TV_SYMBOLS[cleanSymbol]) {
    const rawTechnicals = await tradingViewRepository.getTechnicals([TV_SYMBOLS[cleanSymbol]], cleanTimeframe);
    technicals = parseTradingViewTechnicals(rawTechnicals);
    return {
      symbol: cleanSymbol,
      timeframe: cleanTimeframe,
      source: 'TradingView/OANDA',
      ticker,
      ...buildSnapshotFromTicker(ticker, technicals),
    };
  }

  const klineData = await marketService.getKlines(cleanSymbol, cleanTimeframe);
  candles = klineData.candles || [];
  const closes = candles.map(candle => candle.close);
  const price = Number(ticker.price || closes[closes.length - 1]);
  const high = Number(ticker.high || highest(candles, 'high'));
  const low = Number(ticker.low || lowest(candles, 'low'));

  technicals = {
    ema20: ema(closes.slice(-120), 20),
    ema50: ema(closes.slice(-180), 50),
    ema200: ema(closes.slice(-260), 200),
    rsi: rsi(closes),
    atr: atr(candles),
    macd: ema(closes.slice(-120), 12) - ema(closes.slice(-120), 26),
    macdSignal: ema(closes.slice(-80).map((_, idx, arr) => {
      const source = closes.slice(Math.max(0, closes.length - arr.length + idx - 26), closes.length - arr.length + idx + 1);
      return ema(source, 12) - ema(source, 26);
    }), 9),
  };

  return {
    symbol: cleanSymbol,
    timeframe: cleanTimeframe,
    source: 'Binance',
    ticker,
    price,
    open: Number(ticker.open),
    high,
    low,
    change: Number(ticker.change),
    volume: Number(ticker.volume || 0),
    range: Math.max(high - low, price * 0.002),
    candles,
    technicals,
  };
}

async function collectScalpMarketContexts(symbol, timeframeList) {
  const timeframes = Array.from(new Set(timeframeList.map(normalizeTimeframe)));
  const contexts = await Promise.all(timeframes.map(tf => collectMarketContext(symbol, tf)));
  return Object.fromEntries(contexts.map(context => [context.timeframe, context]));
}

function analyzeMarketContext(context, riskSettings) {
  const { price, high, low, open, change, range, candles, technicals } = context;
  const recent = candles.length ? candles.slice(-50) : [];
  const recentHigh = recent.length ? highest(recent, 'high') : high;
  const recentLow = recent.length ? lowest(recent, 'low') : low;
  const rangePosition = range > 0 ? (price - low) / range : 0.5;
  const atrValue = Number(technicals.atr || range * 0.25);
  const macdBull = Number(technicals.macd) > Number(technicals.macdSignal);
  const emaBull = Number(technicals.ema20) > Number(technicals.ema50)
    && (!Number.isFinite(Number(technicals.ema200)) || Number(technicals.ema50) >= Number(technicals.ema200) * 0.995);
  const emaBear = Number(technicals.ema20) < Number(technicals.ema50)
    && (!Number.isFinite(Number(technicals.ema200)) || Number(technicals.ema50) <= Number(technicals.ema200) * 1.005);

  let score = 0;
  if (change > 0) score += 1;
  if (change < 0) score -= 1;
  if (emaBull) score += 2;
  if (emaBear) score -= 2;
  if (macdBull) score += 1;
  else score -= 1;
  if (technicals.rsi >= 52 && technicals.rsi <= 70) score += 1;
  if (technicals.rsi <= 48 && technicals.rsi >= 30) score -= 1;
  if (rangePosition > 0.62) score += 1;
  if (rangePosition < 0.38) score -= 1;
  if (Number(technicals.recommendAll) > 0.1) score += 2;
  if (Number(technicals.recommendAll) < -0.1) score -= 2;

  const direction = score >= 3 ? 'BUY' : score <= -3 ? 'SELL' : 'WAIT';
  const zone = rangePosition >= 0.66 ? 'premium' : rangePosition <= 0.34 ? 'discount' : 'equilibrium';
  const structure = emaBull
    ? 'Cấu trúc TĂNG: EMA20 nằm trên EMA50, dòng tiền đang nghiêng về phe mua.'
    : emaBear
      ? 'Cấu trúc GIẢM: EMA20 nằm dưới EMA50, dòng tiền đang nghiêng về phe bán.'
      : 'Cấu trúc lẫn lộn: dòng tiền chưa rõ, cần xác nhận phá cấu trúc (BOS/CHoCH).';
  const liquidity = direction === 'SELL'
    ? `Giá đang gần vùng premium/kháng cự. Thanh khoản phe mua (buy-side) nằm quanh ${round(recentHigh || high, 2)}.`
    : direction === 'BUY'
      ? `Giá đang giữ trên vùng hỗ trợ. Thanh khoản phe bán (sell-side) nằm quanh ${round(recentLow || low, 2)}.`
      : `Giá đang ở vùng ${zone === 'premium' ? 'premium (đắt)' : zone === 'discount' ? 'discount (rẻ)' : 'cân bằng'}. Nên chờ quét thanh khoản rồi retest.`;

  const scalp = getScalpProfile(context, riskSettings, { score, direction, zone });
  const ema20 = Number(technicals.ema20) || price;
  const minPullbackRatio = 0.2 + scalp.riskFactor * 0.18;
  const buyRetest = clamp(ema20, price - scalp.entryPullback, price - scalp.entryPullback * minPullbackRatio);
  const sellRetest = clamp(ema20, price + scalp.entryPullback * minPullbackRatio, price + scalp.entryPullback);
  const buyLiquidityRetest = clamp(recentLow + scalp.stopDistance * 0.28, price - scalp.entryPullback, price - scalp.entryPullback * minPullbackRatio);
  const sellLiquidityRetest = clamp(recentHigh - scalp.stopDistance * 0.28, price + scalp.entryPullback * minPullbackRatio, price + scalp.entryPullback);
  let orderType = 'WAIT';
  let entry = price;
  let entryReason = 'Chưa có setup đủ an toàn để đặt lệnh.';

  if (direction === 'BUY') {
    if (zone === 'premium' || price > ema20 + scalp.entryPullback * 0.35) {
      orderType = 'BUY LIMIT';
      entry = buyRetest;
      entryReason = `MUA: rủi ro ${scalp.risk.riskPercent}%, chờ giá hồi ngắn về EMA20/vùng discount rồi vào, SL tối đa ${scalp.stopPrice} giá.`;
    } else {
      orderType = 'BUY LIMIT';
      entry = buyLiquidityRetest;
      entryReason = `MUA: chờ retest hỗ trợ gần giá, TP1 cách khoảng ${scalp.tp1Price} giá để chốt sớm an toàn.`;
    }
  } else if (direction === 'SELL') {
    if (zone === 'discount' || price < ema20 - scalp.entryPullback * 0.35) {
      orderType = 'SELL LIMIT';
      entry = sellRetest;
      entryReason = `BÁN: rủi ro ${scalp.risk.riskPercent}%, chờ giá hồi ngắn lên EMA20/vùng premium rồi vào, SL tối đa ${scalp.stopPrice} giá.`;
    } else {
      orderType = 'SELL LIMIT';
      entry = sellLiquidityRetest;
      entryReason = `BÁN: chờ retest kháng cự gần giá, TP1 cách khoảng ${scalp.tp1Price} giá để chốt sớm an toàn.`;
    }
  }

  const stopLoss = direction === 'SELL'
    ? entry + scalp.stopDistance
    : entry - scalp.stopDistance;
  const takeProfit1 = direction === 'SELL' ? entry - scalp.tp1Distance : entry + scalp.tp1Distance;
  const takeProfit2 = direction === 'SELL' ? entry - scalp.tp2Distance : entry + scalp.tp2Distance;
  const takeProfit3 = direction === 'SELL' ? entry - scalp.tp3Distance : entry + scalp.tp3Distance;
  const confidence = Math.min(94, Math.max(40, 50 + Math.abs(score) * 6 + (Number(technicals.adx) > 25 ? 8 : 0) - scalp.confidencePenalty));

  return {
    direction,
    confidence: Math.round(confidence),
    score,
    orderType,
    entry: round(entry, price > 1000 ? 2 : 4),
    stopLoss: direction === 'WAIT' ? null : round(stopLoss, price > 1000 ? 2 : 4),
    takeProfit1: direction === 'WAIT' ? null : round(takeProfit1, price > 1000 ? 2 : 4),
    takeProfit2: direction === 'WAIT' ? null : round(takeProfit2, price > 1000 ? 2 : 4),
    takeProfit3: direction === 'WAIT' ? null : round(takeProfit3, price > 1000 ? 2 : 4),
    zone,
    structure,
    liquidity,
    entryReason,
    indicators: {
      price: round(price, price > 1000 ? 2 : 4),
      change: round(change, 2),
      rsi: round(technicals.rsi, 2),
      atr: round(atrValue, price > 1000 ? 2 : 4),
      scalpStopPrice: scalp.stopPrice,
      scalpTp1Price: scalp.tp1Price,
      scalpTp2Price: scalp.tp2Price,
      scalpTp3Price: scalp.tp3Price,
      riskPercent: scalp.risk.riskPercent,
      riskAmount: round(scalp.riskAmount, 2),
      ema20: round(technicals.ema20, price > 1000 ? 2 : 4),
      ema50: round(technicals.ema50, price > 1000 ? 2 : 4),
      ema200: round(technicals.ema200, price > 1000 ? 2 : 4),
      macd: round(technicals.macd, 5),
      macdSignal: round(technicals.macdSignal, 5),
      adx: round(technicals.adx, 2),
      recommendAll: round(technicals.recommendAll, 3),
    },
  };
}

function applyMultiTimeframeFilter(analyses, labels = { higher: 'H1', setup: 'M15', entry: 'M5' }) {
  const higher = analyses.higher;
  const setup = analyses.setup;
  const entry = analyses.entry;
  const selected = analyses.selected || entry || setup || higher;
  const base = { ...(entry || selected) };

  if (!base) throw new Error('No analysis context available');

  const mtf = {
    bias: higher?.direction || 'WAIT',
    setup: setup?.direction || 'WAIT',
    entry: entry?.direction || base.direction,
    selected: selected?.direction || base.direction,
    aligned: false,
    reason: '',
  };

  const hasHardConflict =
    oppositeDirection(base.direction, mtf.bias) ||
    oppositeDirection(base.direction, mtf.setup);

  if (base.direction === 'WAIT') {
    mtf.reason = `${labels.entry} chưa có điểm kích hoạt rõ nên ưu tiên đứng ngoài (${labels.higher} ${viDir(mtf.bias)}, ${labels.setup} ${viDir(mtf.setup)}).`;
  } else if (hasHardConflict) {
    mtf.reason = `Đa khung chưa đồng thuận: ${labels.higher} ${viDir(mtf.bias)}, ${labels.setup} ${viDir(mtf.setup)}, ${labels.entry} ${viDir(mtf.entry)}.`;
    return {
      ...base,
      direction: 'WAIT',
      orderType: 'WAIT',
      confidence: Math.min(base.confidence, 48),
      stopLoss: null,
      takeProfit1: null,
      takeProfit2: null,
      takeProfit3: null,
      entryReason: `${mtf.reason} Không ép lệnh khi khung lớn đi ngược hướng.`,
      mtf: { ...mtf, aligned: false },
    };
  } else if (sameDirection(base.direction, mtf.bias) && sameDirection(base.direction, mtf.setup)) {
    mtf.aligned = true;
    mtf.reason = `Đa khung đồng thuận: ${labels.higher} ${viDir(mtf.bias)}, ${labels.setup} ${viDir(mtf.setup)}, ${labels.entry} ${viDir(mtf.entry)}.`;
    base.confidence = Math.min(96, base.confidence + 5);
  } else {
    mtf.reason = `Đa khung tạm chấp nhận: ${labels.higher} ${viDir(mtf.bias)}, ${labels.setup} ${viDir(mtf.setup)}, ${labels.entry} ${viDir(mtf.entry)}.`;
    base.confidence = Math.max(40, base.confidence - 7);
  }

  return {
    ...base,
    entryReason: `${base.entryReason} ${mtf.reason}`,
    mtf,
  };
}

function viDir(d) { return d === 'BUY' ? 'MUA' : d === 'SELL' ? 'BÁN' : 'ĐỨNG NGOÀI'; }

// Đọc từng dây chỉ báo thành câu dễ hiểu.
function indicatorLine(a) {
  const i = a.indicators;
  const parts = [];
  if (Number.isFinite(i.ema20) && Number.isFinite(i.ema50)) parts.push(`EMA20 ${i.ema20} ${i.ema20 > i.ema50 ? '>' : '<'} EMA50 ${i.ema50}${Number.isFinite(i.ema200) ? ` (EMA200 ${i.ema200})` : ''}`);
  if (Number.isFinite(i.rsi)) parts.push(`RSI ${i.rsi}${i.rsi > 70 ? ' — quá mua' : i.rsi < 30 ? ' — quá bán' : i.rsi >= 52 ? ' — đà tăng' : i.rsi <= 48 ? ' — đà giảm' : ' — trung tính'}`);
  if (Number.isFinite(i.macd) && Number.isFinite(i.macdSignal)) parts.push(`MACD ${i.macd > i.macdSignal ? 'trên' : 'dưới'} đường tín hiệu`);
  if (Number.isFinite(i.adx)) parts.push(`ADX ${i.adx}${i.adx > 25 ? ' — xu hướng mạnh' : i.adx < 20 ? ' — xu hướng yếu' : ''}`);
  if (Number.isFinite(i.atr)) parts.push(`ATR ${i.atr}`);
  if (Number.isFinite(i.recommendAll)) parts.push(`tổng hợp TradingView ${i.recommendAll > 0.1 ? 'MUA' : i.recommendAll < -0.1 ? 'BÁN' : 'TRUNG TÍNH'} (${i.recommendAll})`);
  return parts.join(' · ');
}

function fallbackConclusion(context, analysis) {
  const tf = TF_LABEL[context.timeframe] || context.timeframe;
  const mtfReason = analysis.mtf?.reason || '';
  const riskLine = `Rủi ro ${analysis.indicators.riskPercent || 1}%: SL tối đa ${analysis.indicators.scalpStopPrice} giá, TP1 ${analysis.indicators.scalpTp1Price} giá.`;
  const ind = `Chỉ báo ${tf}: ${indicatorLine(analysis)}.`;

  if (analysis.direction === 'WAIT') {
    return `${context.symbol} ${tf}: ĐỨNG NGOÀI. ${mtfReason}
${ind}
${analysis.structure} Giá chưa cho setup đủ sạch; chờ quét thanh khoản/retest rõ hơn rồi mới vào lệnh.`;
  }

  const zoneText = analysis.zone === 'premium' ? 'premium (vùng giá cao)' : analysis.zone === 'discount' ? 'discount (vùng giá thấp)' : 'cân bằng';
  return `${context.symbol} ${tf}: ưu tiên ${analysis.orderType}; thiên hướng ${analysis.direction === 'BUY' ? 'MUA' : 'BÁN'} theo đa khung, thứ tự EMA và động lượng, giá đang ở vùng ${zoneText}.
${ind}
${analysis.structure} ${analysis.liquidity}
${analysis.entryReason} ${riskLine} Lệnh sai khi giá chạm SL; chỉ vào khi giá retest vùng vào có phản ứng rõ.`;
}

// Phần "Lý do thiết lập" của lệnh có hướng: ngắn gọn, mỗi mức giá ghi đúng căn cứ của nó.
const BAR_MINUTES = { '1m': 1, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240, '1d': 1440 };
function durationText(minutes) {
  if (minutes >= 1440) return `${Math.round(minutes / 1440)} ngày`;
  if (minutes >= 60) return `${Math.round(minutes / 6) / 10} giờ`;
  return `${minutes} phút`;
}
// Tên mốc nội bộ kiểu "4R" đổi sang chữ dễ hiểu.
const targetText = name => String(name).replace(/^(\d+(?:\.\d+)?)R\b/, '$1 lần rủi ro');
const upperFirst = t => String(t).charAt(0).toUpperCase() + String(t).slice(1);

function buildSetupNote({ context, a, plan, quality, labels }) {
  const st = plan.setup;
  const tf = TF_LABEL[context.timeframe] || context.timeframe;
  const buy = a.direction === 'BUY';
  const i = a.indicators || {};
  const header = a.mtf?.aligned
    ? `${labels.higher}, ${labels.setup}, ${labels.entry} cùng ${viDir(a.direction)}`
    : `${labels.higher} ${viDir(a.mtf?.bias)} · ${labels.setup} ${viDir(a.mtf?.setup)} · ${labels.entry} ${viDir(a.mtf?.entry)}`;
  const signals = [];
  if (Number.isFinite(i.ema20) && Number.isFinite(i.ema50)) signals.push(`EMA20 ${i.ema20 > i.ema50 ? 'trên' : 'dưới'} EMA50`);
  if (Number.isFinite(i.rsi)) signals.push(`RSI ${Math.round(i.rsi)}`);
  if (Number.isFinite(i.macd) && Number.isFinite(i.macdSignal)) signals.push(`MACD ${i.macd > i.macdSignal ? 'tăng' : 'giảm'}`);
  if (Number.isFinite(i.adx)) signals.push(`ADX ${Math.round(i.adx)}${i.adx > 25 ? ' (xu hướng mạnh)' : i.adx < 20 ? ' (xu hướng yếu)' : ''}`);

  const levels = [
    { label: 'Vào', from: st.entryZone.from, to: st.entryZone.to, basis: st.entryType === 'pullback' ? `Chờ giá hồi về ${st.confluence.join(' + ')}` : 'Quanh giá hiện tại' },
    { label: 'SL', price: st.stopLoss, basis: `${upperFirst(st.stopSource)} · ATR ${st.atr}` },
    ...[st.takeProfit[0], st.takeProfit[1], st.takeProfit3].map((price, n) => ({
      label: `TP${n + 1}`, price, basis: `${upperFirst(targetText(st.targetSources[n]))} · R:R 1:${st.rr[n]}`,
    })),
  ];

  const valid = durationText(st.validBars * (BAR_MINUTES[context.timeframe] || 60));
  const cancel = `nến ${tf} đóng ${buy ? 'dưới' : 'trên'} ${priceText(st.stopLoss)}, hoặc quá ${valid}${st.entryType === 'pullback' ? ' chưa khớp' : ''}. Chạm TP1 thì dời SL về giá vào.`;

  const warnings = [];
  if (!st.good) warnings.push(`TP1 lãi chỉ bằng ${st.rr[0]} lần rủi ro, cân nhắc bỏ qua.`);
  // mục trừ điểm (tin mạnh, phân kỳ ngược, xu hướng yếu) luôn được nêu rõ
  quality.parts.filter(p => !p.max).forEach(p => warnings.push(`${p.label}: ${p.reason}.`));

  const SHORT = { 'Đồng thuận đa khung': 'Đa khung', 'Sức mạnh tín hiệu chỉ báo': 'Chỉ báo', 'Chất lượng điểm vào': 'Điểm vào', 'Động lượng phù hợp': 'Động lượng' };
  const parts = quality.parts.map(p => (p.max ? `${SHORT[p.label] || p.label} ${p.points}/${p.max}` : `${p.label} ${p.points}`));

  return { header, signals: signals.join(' · '), levels, cancel, warnings, quality: { score: quality.score, parts: parts.join(' · ') } };
}

const priceText = v => Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function noteText(context, a, note) {
  const tf = TF_LABEL[context.timeframe] || context.timeframe;
  return [
    `${context.symbol} ${tf}: ${a.orderType} — ${note.header}.`,
    `Tín hiệu: ${note.signals}.`,
    ...note.levels.map(l => `${l.label} ${l.price === undefined ? `${priceText(l.from)} – ${priceText(l.to)}` : priceText(l.price)} — ${l.basis}`),
    `Huỷ lệnh: ${note.cancel}`,
    ...note.warnings.map(w => `⚠ ${w}`),
    `Trade Quality ${note.quality.score}/100: ${note.quality.parts}.`,
  ].join('\n');
}

async function buildAiConclusion(context, analysis) {
  return fallbackConclusion(context, analysis);
}

function fallbackAssistantAnswer(question, symbol, timeframe) {
  const cleanSymbol = normalizeSymbol(symbol) || 'XAUUSD';
  const cleanTimeframe = normalizeTimeframe(timeframe);
  const lower = question.toLowerCase();

  if (/risk|lot|v[oố]n|sl|stop|tp|take/i.test(lower)) {
    return `${cleanSymbol} ${cleanTimeframe}: voi scalping, uu tien risk nho va SL ngan theo setup hien tai. Hay de bot tinh entry/SL/TP bang nut PHAN TICH; neu risk cao, bot se tu dong siết entry va SL de an toàn hơn.`;
  }

  if (/buy|sell|mua|b[aá]n|entry|v[aà]o l[eệ]nh/i.test(lower)) {
    return `${cleanSymbol} ${cleanTimeframe}: khong nen vao lenh chi dua tren cau hoi nhanh. Hay bam PHAN TICH de bot doc MTF 1h/15m/5m, EMA, RSI, ATR, liquidity va risk truoc khi dua tin hieu.`;
  }

  return `${cleanSymbol} ${cleanTimeframe}: bot hien dang uu tien che do mien phi noi bo. Hay dung PHAN TICH de tao tin hieu scalping MTF; cau hoi tu do se tra loi ngan gon theo rule san co, khong goi Claude de tranh ton credit.`;
}

async function askTradingAssistant({ question, symbol, timeframe }) {
  const cleanQuestion = String(question || '').trim();
  if (!cleanQuestion) throw new Error('question is required');

  if (!CONFIG.enableClaudeChat || !CONFIG.anthropicApiKey) {
    return {
      answer: fallbackAssistantAnswer(cleanQuestion, symbol, timeframe),
      source: 'rule-engine',
    };
  }

  try {
    const data = await anthropicRepository.createMessage({
      model: CONFIG.anthropicModel,
      max_tokens: 1000,
      system: `Bạn là AI Trading Assistant cho terminal TradeX.
Trả lời ngắn gọn, súc tích bằng tiếng Việt.
Tập trung vào phân tích thị trường, kỹ thuật, tâm lý giao dịch.
Symbol hiện tại: ${symbol || 'UNKNOWN'}, Timeframe: ${timeframe || 'UNKNOWN'}.
Không dùng markdown phức tạp. Trả lời tối đa 3-4 câu.`,
      messages: [{ role: 'user', content: cleanQuestion }],
    });

    return {
      answer: data.content?.[0]?.text || fallbackAssistantAnswer(cleanQuestion, symbol, timeframe),
      source: 'claude',
    };
  } catch (err) {
    console.warn('[AI Chat] Anthropic failed, using rule-engine answer:', err.message);
    return {
      answer: fallbackAssistantAnswer(cleanQuestion, symbol, timeframe),
      source: 'rule-engine',
    };
  }
}

// Chỉ báo có hướng nhưng không dựng được mốc giá từ nến: đứng ngoài, không Entry/SL/TP, không trừ lượt.
function noPlanResult({ context, analysis, labels, selectedTimeframe, reason }) {
  const tf = TF_LABEL[context.timeframe] || context.timeframe;
  const why = reason || `Chưa đủ dữ liệu nến ${tf}.`;
  const note = `${why} Chỉ báo đang nghiêng ${viDir(analysis.direction)} nhưng web không đưa mức giá ước lượng. Lượt này không bị trừ.`;
  return {
    ...analysis,
    symbol: context.symbol,
    timeframe: selectedTimeframe,
    source: `${context.source} · đa khung ${labels.higher}/${labels.setup}/${labels.entry}`,
    direction: 'WAIT',
    orderType: 'WAIT',
    confidence: null,
    quality: null,
    entry: null, entryZone: null, stopLoss: null, takeProfit1: null, takeProfit2: null, takeProfit3: null,
    validUntil: null,
    entryReason: note,
    mtf: { ...analysis.mtf, reason: note },
    dataMissing: true,
    conclusion: `${context.symbol} ${tf}: ĐỨNG NGOÀI. ${note}\nChỉ báo ${tf}: ${indicatorLine(analysis)}.`,
  };
}

async function analyzeSignal({ symbol, timeframe, riskSettings }) {
  const selectedTimeframe = normalizeTimeframe(timeframe);
  const [higherTf, setupTf, entryTf] = MTF_SETS[selectedTimeframe] || MTF_SETS['5m'];
  const contexts = await collectScalpMarketContexts(symbol, [higherTf, setupTf, entryTf]);
  const analysisByTimeframe = {
    higher: analyzeMarketContext(contexts[higherTf], riskSettings),
    setup: analyzeMarketContext(contexts[setupTf], riskSettings),
    entry: analyzeMarketContext(contexts[entryTf], riskSettings),
  };
  analysisByTimeframe.selected = analysisByTimeframe.entry;
  const context = contexts[entryTf];
  const labels = { higher: TF_LABEL[higherTf], setup: TF_LABEL[setupTf], entry: TF_LABEL[entryTf] };
  let analysis = applyMultiTimeframeFilter(analysisByTimeframe, labels);
  let conclusion;
  let setupNote = null;
  if (analysis.direction === 'WAIT') {
    conclusion = await buildAiConclusion(context, analysis);
    analysis = { ...analysis, confidence: null };
  } else {
    // Hướng lệnh do các dây chỉ báo đa khung quyết định; mức giá + điểm chất lượng lấy từ số đo THẬT của biểu đồ.
    let planError = null;
    const plan = await proAnalysis.planFor({ symbol, timeframe: entryTf, direction: analysis.direction })
      .catch(err => { planError = err.message; return null; });
    // Không có mốc giá thật thì KHÔNG đưa lệnh bằng khoảng cách ước lượng.
    if (!plan) return noPlanResult({ context, analysis, labels, selectedTimeframe, reason: planError });
    const quality = scoreQuality({
      direction: analysis.direction, mtf: analysis.mtf, labels, indicatorScore: analysis.score, indicators: analysis.indicators,
      zone: analysis.zone, setup: plan?.setup, divergence: plan?.analysis?.divergence, adx: analysis.indicators.adx ?? plan?.analysis?.adx, news: plan?.news,
    });
    const st = plan.setup;
    analysis = {
      ...analysis,
      orderType: st.entryType === 'pullback' ? `${analysis.direction} LIMIT` : analysis.direction,
      entry: st.entry, entryZone: st.entryZone, stopLoss: st.stopLoss,
      takeProfit1: st.takeProfit[0], takeProfit2: st.takeProfit[1], takeProfit3: st.takeProfit3,
      validUntil: st.validUntil,
      priceAtPlan: plan.price,
      indicators: { ...analysis.indicators, atr: st.atr },
      liquidity: `Đỉnh cấu trúc gần nhất ${plan.liquidity.swingHigh ?? '--'} (thanh khoản phe mua phía trên), đáy cấu trúc gần nhất ${plan.liquidity.swingLow ?? '--'} (thanh khoản phe bán phía dưới).`,
    };
    analysis = { ...analysis, confidence: quality.score, quality: quality.parts };
    setupNote = buildSetupNote({ context, a: analysis, plan, quality, labels });
    conclusion = noteText(context, analysis, setupNote);
  }

  return {
    symbol: context.symbol,
    timeframe: selectedTimeframe,
    source: `${context.source} · đa khung ${labels.higher}/${labels.setup}/${labels.entry}`,
    conclusion,
    setupNote,
    ...analysis,
  };
}

module.exports = { askTradingAssistant, analyzeSignal };
