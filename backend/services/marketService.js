const binanceRepository = require('../repositories/binanceRepository');
const tradingViewRepository = require('../repositories/tradingViewRepository');

const TV_SYMBOLS = {
  XAUUSD: 'OANDA:XAUUSD',
  XAGUSD: 'TVC:SILVER',
  USOIL: 'FX:USOIL',
};

// Mã dùng cho màn "Cấu trúc thị trường" (kể cả crypto, quét qua scanner crypto của TradingView).
const STRUCTURE_SYMBOLS = {
  XAUUSD: { market: 'cfd', ticker: 'OANDA:XAUUSD' },
  XAGUSD: { market: 'cfd', ticker: 'TVC:SILVER' },
  USOIL: { market: 'cfd', ticker: 'FX:USOIL' },
  BTCUSDT: { market: 'crypto', ticker: 'BINANCE:BTCUSDT' },
};

const BARS_PER_DAY = { '1m': 1440, '5m': 288, '15m': 96, '30m': 48, '1h': 24, '4h': 6, '1d': 1 };

function normalizeSymbol(symbol) {
  return String(symbol || '').trim().toUpperCase();
}

function normalizeInterval(interval) {
  const allowed = new Set(['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M']);
  return allowed.has(interval) ? interval : '1h';
}

function formatCandle(kline) {
  return {
    time: Math.floor(Number(kline[0]) / 1000),
    open: Number(kline[1]),
    high: Number(kline[2]),
    low: Number(kline[3]),
    close: Number(kline[4]),
    volume: Number(kline[5]),
  };
}

function formatTicker(raw) {
  return {
    symbol: raw.symbol,
    price: Number(raw.lastPrice),
    open: Number(raw.openPrice),
    high: Number(raw.highPrice),
    low: Number(raw.lowPrice),
    volume: Number(raw.volume),
    change: Number(raw.priceChangePercent),
  };
}

function formatTradingViewTicker(raw, fallbackSymbol) {
  const [name, close, change, open, high, low, volume] = raw.d;
  return {
    symbol: fallbackSymbol || name,
    price: Number(close),
    open: Number(open),
    high: Number(high),
    low: Number(low),
    volume: Number(volume || 0),
    change: Number(change),
    source: raw.s,
  };
}

function parseTradingViewTechnicals(raw) {
  const row = raw.data?.[0];
  if (!row) throw new Error('No TradingView technicals available');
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
  };
}

function buildTechnicalSummary(technicals, symbol, interval) {
  let score = 0;
  const emaBull = technicals.ema20 > technicals.ema50 && technicals.ema50 >= technicals.ema200 * 0.995;
  const emaBear = technicals.ema20 < technicals.ema50 && technicals.ema50 <= technicals.ema200 * 1.005;
  const macdBull = technicals.macd > technicals.macdSignal;

  if (technicals.change > 0) score += 1;
  if (technicals.change < 0) score -= 1;
  if (emaBull) score += 2;
  if (emaBear) score -= 2;
  if (macdBull) score += 1;
  else score -= 1;
  if (technicals.rsi >= 52 && technicals.rsi <= 70) score += 1;
  if (technicals.rsi <= 48 && technicals.rsi >= 30) score -= 1;
  if (technicals.recommendAll > 0.1) score += 2;
  if (technicals.recommendAll < -0.1) score -= 2;

  const direction = score >= 3 ? 'BUY' : score <= -3 ? 'SELL' : 'WAIT';
  const confidence = Math.max(35, Math.min(92, 44 + Math.abs(score) * 8 + (technicals.adx > 25 ? 8 : 0)));
  const volatility = Number.isFinite(technicals.adx) ? technicals.adx : 0;
  const status = direction === 'BUY'
    ? 'Xu hướng tăng'
    : direction === 'SELL'
      ? 'Xu hướng giảm'
      : 'Thị trường sideways';
  const note = direction === 'BUY'
    ? 'Technical summary nghiêng về phe mua. Ưu tiên chờ giá hồi về EMA/vùng hỗ trợ rồi xác nhận thêm phản ứng nến.'
    : direction === 'SELL'
      ? 'Technical summary nghiêng về phe bán. Ưu tiên chờ giá hồi lên EMA/vùng kháng cự rồi xác nhận thêm phản ứng nến.'
      : 'Tín hiệu kỹ thuật chưa đồng thuận. Nên chờ phá vỡ vùng hỗ trợ/kháng cự hoặc retest rõ hơn.';

  return {
    symbol,
    interval,
    direction,
    status,
    note,
    confidence: Math.round(confidence),
    volatility: Math.round(volatility * 100) / 100,
    score,
    technicals,
  };
}

async function getTechnicalSummary(symbol, interval) {
  const cleanSymbol = normalizeSymbol(symbol);
  const cleanInterval = normalizeInterval(interval);
  if (!TV_SYMBOLS[cleanSymbol]) {
    throw new Error(`Technical summary is not configured for ${cleanSymbol}`);
  }

  const raw = await tradingViewRepository.getTechnicals([TV_SYMBOLS[cleanSymbol]], cleanInterval);
  return buildTechnicalSummary(parseTradingViewTechnicals(raw), cleanSymbol, cleanInterval);
}

async function getKlines(symbol, interval) {
  const cleanSymbol = normalizeSymbol(symbol);
  const cleanInterval = normalizeInterval(interval);
  if (!cleanSymbol) throw new Error('symbol is required');

  const limit = cleanInterval === '1m' || cleanInterval === '5m' ? 200 : 300;
  const raw = await binanceRepository.getKlines(cleanSymbol, cleanInterval, limit);
  return {
    symbol: cleanSymbol,
    interval: cleanInterval,
    candles: raw.map(formatCandle),
  };
}

// ---- Hợp đồng dữ liệu giá dùng chung ----
// Mọi nơi trên web lấy giá qua đây. Mỗi bản ghi ghi rõ nguồn, mã của nguồn, giờ máy chủ nhận, trạng thái
// (live / delayed / closed) và gốc tính % thay đổi. Bản ghi được giữ 2 giây để các khung cùng thấy một giá.
const QUOTE_TTL_MS = 2000;
const quoteCache = new Map();

// Vàng/bạc/dầu nghỉ cuối tuần (xấp xỉ thứ Sáu 22:00 → Chủ nhật 22:00 UTC; chưa tính ngày lễ).
function isWeekendClosed(now = new Date()) {
  const day = now.getUTCDay();
  const hour = now.getUTCHours();
  return day === 6 || (day === 5 && hour >= 22) || (day === 0 && hour < 22);
}

function quoteStatus(symbol, updateMode, now = new Date()) {
  if (TV_SYMBOLS[symbol] && isWeekendClosed(now)) return 'closed';
  return /delayed|endofday/i.test(String(updateMode || '')) ? 'delayed' : 'live';
}

function withContract(ticker, symbol, updateMode, now = new Date()) {
  const tv = TV_SYMBOLS[symbol];
  return {
    ...ticker,
    source: tv ? 'TradingView' : 'Binance',
    sourceSymbol: tv || `BINANCE:${symbol}`,
    status: quoteStatus(symbol, updateMode, now),
    changeBasis: tv ? 'prev_close' : '24h',
    conversion: null,
    receivedAt: now.toISOString(),
  };
}

// Nguồn OANDA chỉ đổi số khoảng 30 giây một lần. Mỗi lần có số mới thì lấy đó làm mốc; giữa hai mốc,
// giá đi theo mức tăng giảm thật của vàng trên Binance. Bản ghi có `conversion` để biết đây là giá quy đổi.
const BRIDGE_GAP_MS = 12000;      // ngừng hỏi lâu hơn thế thì không biết OANDA đổi số lúc nào, chờ mốc sau
const BRIDGE_ECHO_MS = 15000;
const BRIDGE_MAX_MS = 120000;     // OANDA đứng quá lâu (nghỉ giữa phiên, ngày lễ): không tự chạy giá nữa
function createGoldBridge() {
  let raw = null, rawAt = 0, seenAt = 0, basis = null, older = null;
  // fresh = false: nguồn đang lỗi, `quote` là bản lấy được lần trước
  return (quote, live, now = Date.now(), fresh = true) => {
    const ok = Number.isFinite(live) && live > 0;
    // các máy chủ của nguồn không đồng bộ: vừa có số mới lại trả số cũ một hai lần, bỏ qua
    const echo = quote.price === older && now - rawAt < BRIDGE_ECHO_MS;
    if (quote.price !== raw && !echo) {
      older = raw;
      const watched = raw !== null && now - seenAt <= BRIDGE_GAP_MS;
      raw = quote.price;
      rawAt = now;
      basis = watched && ok ? raw - live : null;
    }
    if (fresh) seenAt = now;
    if (basis === null || !ok || quote.status !== 'live' || now - rawAt > BRIDGE_MAX_MS) return quote;
    const price = roundTo(live + basis, 2);
    const prevClose = raw / (1 + quote.change / 100);
    return {
      ...quote,
      price,
      high: Math.max(quote.high, price),
      low: Math.min(quote.low, price),
      change: (price / prevClose - 1) * 100,
      conversion: { source: 'Binance XAUUSDT', basis: roundTo(basis, 2), anchorPrice: raw, anchorAt: new Date(rawAt).toISOString() },
    };
  };
}
const bridgeGold = createGoldBridge();

// TradingView chặn nơi hỏi quá dày, mà số cũng chỉ đổi thưa: hỏi cả ba mã một lần mỗi 5 giây; lỗi thì nghỉ 30 giây.
const TV_POLL_MS = 5000;
const TV_RETRY_MS = 30000;
const tvFeed = { at: 0, rows: new Map(), failedAt: 0, pending: null };
async function refreshTv(now) {
  if (now - tvFeed.at < TV_POLL_MS) return false;
  if (now - tvFeed.failedAt < TV_RETRY_MS) throw new Error('đang chờ hỏi lại');
  tvFeed.pending ??= tradingViewRepository.getQuotes(Object.values(TV_SYMBOLS)).then(raw => {
    for (const quote of raw.data) {
      const symbol = Object.keys(TV_SYMBOLS).find(s => TV_SYMBOLS[s] === quote.s);
      if (symbol) tvFeed.rows.set(symbol, withContract(formatTradingViewTicker(quote, symbol), symbol, quote.d[7]));
    }
    tvFeed.at = Date.now();
    tvFeed.failedAt = 0;
  }).catch(err => { tvFeed.failedAt = Date.now(); throw err; }).finally(() => { tvFeed.pending = null; });
  await tvFeed.pending;
  return true;
}

async function fetchTvQuotes(symbols) {
  const [feed, gold] = await Promise.allSettled([
    refreshTv(Date.now()),
    symbols.includes('XAUUSD') ? binanceRepository.getGoldPrice() : NaN,
  ]);
  const down = feed.status === 'rejected';
  const now = Date.now();
  const out = [];
  for (const symbol of symbols) {
    const row = tvFeed.rows.get(symbol);
    if (!row) continue;
    const quote = symbol === 'XAUUSD' ? bridgeGold(row, gold.value, now, !down) : row;
    if (quote.conversion) out.push({ ...quote, receivedAt: new Date(now).toISOString() });
    else if (!down) out.push(quote); // nguồn lỗi và không quy đổi được thì không đưa số cũ ra như số mới
  }
  if (!out.length) {
    console.warn('[giá] TradingView lỗi:', feed.reason?.message || 'không có dữ liệu');
    throw new Error('Nguồn giá đang bận, vui lòng thử lại sau ít phút.');
  }
  return out;
}

async function fetchQuotes(symbols) {
  const now = Date.now();
  const need = [...new Set(symbols)].filter(s => !(quoteCache.get(s)?.until > now));
  const tvSymbols = need.filter(s => TV_SYMBOLS[s]);
  const binanceSymbols = need.filter(s => !TV_SYMBOLS[s]);
  const put = (symbol, value) => quoteCache.set(symbol, { until: now + QUOTE_TTL_MS, value });

  if (binanceSymbols.length) {
    const raw = await binanceRepository.getTickers24h(binanceSymbols);
    raw.map(formatTicker).forEach(t => put(t.symbol, withContract(t, t.symbol)));
  }
  if (tvSymbols.length) {
    (await fetchTvQuotes(tvSymbols)).forEach(quote => put(quote.symbol, quote));
  }
  // mã vừa lấy hụt thì bỏ ra, không trả bản cũ trong bộ nhớ
  return symbols.map(s => quoteCache.get(s)).filter(hit => hit?.until > now).map(hit => hit.value);
}

async function getTicker24h(symbol) {
  const cleanSymbol = normalizeSymbol(symbol);
  if (!cleanSymbol) throw new Error('symbol is required');

  const [quote] = await fetchQuotes([cleanSymbol]);
  if (!quote) throw new Error(`No quote for ${cleanSymbol}`);
  return quote;
}

async function getTickers24h(symbols) {
  const cleanSymbols = String(symbols || '')
    .split(',')
    .map(normalizeSymbol)
    .filter(Boolean);

  if (!cleanSymbols.length) throw new Error('symbols is required');
  return fetchQuotes(cleanSymbols);
}

function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function roundTo(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(Number(value) * factor) / factor;
}

// Nhớ tạm 10 giây: nhiều khách cùng xem một mã/khung thì chỉ hỏi nguồn một lần.
const STRUCTURE_TTL_MS = 10000;
const structureCache = new Map();
function getMarketStructure(symbol, interval) {
  const key = `${normalizeSymbol(symbol)}:${normalizeInterval(interval)}`;
  const hit = structureCache.get(key);
  if (hit && Date.now() - hit.at < STRUCTURE_TTL_MS) return hit.promise;
  const promise = loadMarketStructure(symbol, interval);
  if (STRUCTURE_SYMBOLS[normalizeSymbol(symbol)]) structureCache.set(key, { at: Date.now(), promise });
  promise.catch(() => structureCache.delete(key));
  return promise;
}

// Trạng thái thị trường: xu hướng, biến động, khối lượng và điểm "đáng chú ý" (chỉ để tham khảo).
async function loadMarketStructure(symbol, interval) {
  const cleanSymbol = normalizeSymbol(symbol);
  const cleanInterval = normalizeInterval(interval);
  const target = STRUCTURE_SYMBOLS[cleanSymbol];
  if (!target) throw new Error(`Market structure is not configured for ${cleanSymbol}`);

  const suffix = tradingViewRepository.intervalSuffix(cleanInterval);
  const col = name => (suffix ? `${name}|${suffix}` : name);
  const columns = [
    'name', 'close', 'change',
    col('EMA20'), col('EMA50'), col('EMA200'), col('ADX'), col('ATR'), col('RSI'),
    col('volume'), 'ATR', 'average_volume_10d_calc', col('high'), col('low'), col('Recommend.All'),
  ];
  const raw = await tradingViewRepository.scan(target.market, [target.ticker], columns);
  const row = raw.data?.[0];
  if (!row) throw new Error(`No TradingView data for ${cleanSymbol}`);

  const [, close, change, ema20, ema50, ema200, adx, atrTf, rsi, volumeTf, atrDaily, avgVolDaily, barHigh, barLow, recommendAll]
    = row.d.map(value => (value === null ? NaN : Number(value)));
  const bars = BARS_PER_DAY[cleanInterval] || 24;

  // Xu hướng: khoảng cách giá tới EMA50 tính theo ATR của khung đang xem.
  const trendAtr = Number.isFinite(atrTf) && atrTf > 0 && Number.isFinite(ema50) ? (close - ema50) / atrTf : 0;
  const stackBull = ema20 > ema50 && ema50 > ema200;
  const stackBear = ema20 < ema50 && ema50 < ema200;
  let trend = 'Sideway';
  if (trendAtr > 0.5 || stackBull) trend = 'Uptrend';
  if (trendAtr < -0.5 || stackBear) trend = 'Downtrend';
  if (Math.abs(trendAtr) < 0.3 && !stackBull && !stackBear) trend = 'Sideway';

  // Biến động: ATR khung hiện tại so với ATR ngày quy đổi về khung (giả định bước ngẫu nhiên).
  const expectedAtr = Number.isFinite(atrDaily) && atrDaily > 0 ? atrDaily / Math.sqrt(bars) : NaN;
  const volRatio = Number.isFinite(expectedAtr) && Number.isFinite(atrTf) ? atrTf / expectedAtr : NaN;
  const volatility = !Number.isFinite(volRatio) ? 'Không rõ' : volRatio < 0.8 ? 'Low' : volRatio > 1.3 ? 'High' : 'Normal';

  // Khối lượng: khối lượng nến hiện tại so với trung bình 10 ngày quy đổi về khung.
  const expectedVol = Number.isFinite(avgVolDaily) && avgVolDaily > 0 ? avgVolDaily / bars : NaN;
  const volumeRatio = Number.isFinite(expectedVol) && Number.isFinite(volumeTf) ? volumeTf / expectedVol : NaN;
  const volumeLabel = !Number.isFinite(volumeRatio) ? 'Không có dữ liệu'
    : volumeRatio < 0.7 ? 'Volume thấp' : volumeRatio > 1.4 ? 'Volume cao' : 'Volume trung bình';

  const rangeSize = barHigh - barLow;
  const closePos = Number.isFinite(rangeSize) && rangeSize > 0 ? (close - barLow) / rangeSize : 0.5;

  const trendPts = Math.round(clampNumber((Number.isFinite(adx) ? adx : 15) / 40, 0, 1) * 25 + clampNumber(Math.abs(trendAtr) / 2, 0, 1) * 15);
  const volPts = Number.isFinite(volRatio) ? Math.round(clampNumber(1 - Math.abs(volRatio - 1.1) / 1.1, 0, 1) * 20) : 10;
  const volumePts = Number.isFinite(volumeRatio) ? Math.round(clampNumber(volumeRatio / 1.5, 0, 1) * 20) : 10;
  const closePts = Math.round(Math.abs(closePos - 0.5) * 2 * 20);
  const opportunity = clampNumber(trendPts + volPts + volumePts + closePts, 0, 100);
  const opportunityLabel = opportunity >= 70 ? 'High opportunity' : opportunity >= 45 ? 'Moderate opportunity' : 'Low opportunity';

  const sign = value => (value >= 0 ? '+' : '');
  return {
    symbol: cleanSymbol,
    interval: cleanInterval,
    source: target.ticker,
    price: close,
    change: roundTo(change, 2),
    trend,
    trendAtr: roundTo(trendAtr, 2),
    adx: roundTo(adx, 1),
    rsi: roundTo(rsi, 1),
    volatility,
    volRatio: Number.isFinite(volRatio) ? roundTo(volRatio, 2) : null,
    volumeLabel,
    volumeRatio: Number.isFinite(volumeRatio) ? roundTo(volumeRatio, 2) : null,
    opportunity,
    opportunityLabel,
    recommendAll: roundTo(recommendAll, 2),
    breakdown: { trend: trendPts, volatility: volPts, volume: volumePts, closePosition: closePts },
    notes: [
      `Xu hướng ${cleanSymbol} khung ${cleanInterval}: giá cách EMA50 ${sign(trendAtr)}${roundTo(trendAtr, 2)} ATR, ADX ${roundTo(adx, 1)}${stackBull ? ', EMA20 > EMA50 > EMA200' : stackBear ? ', EMA20 < EMA50 < EMA200' : ''}.`,
      Number.isFinite(volRatio)
        ? `Độ giãn nến: ATR khung hiện tại bằng ${roundTo(volRatio, 2)} lần mức kỳ vọng từ ATR ngày.`
        : 'Chưa đủ dữ liệu ATR để đánh giá biến động.',
      Number.isFinite(volumeRatio)
        ? `Khối lượng nến hiện tại bằng ${roundTo(volumeRatio, 2)} lần trung bình 10 ngày quy đổi về khung.`
        : 'Nguồn này không cung cấp khối lượng cho khung đang chọn.',
      `Market Opportunity ${opportunity}/100: xu hướng ${trendPts}/40, biến động ${volPts}/20, volume ${volumePts}/20, vị trí giá đóng ${closePts}/20; chỉ là điểm tham khảo.`,
    ],
    updatedAt: new Date().toISOString(),
  };
}

module.exports = {
  createGoldBridge,
  getKlines,
  getTicker24h,
  getTickers24h,
  getTechnicalSummary,
  getMarketStructure,
  quoteStatus,
};
