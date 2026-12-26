// Nến cho "biểu đồ lệnh" trên web. Dùng đúng nguồn nến mà proAnalysis dùng để đặt Entry/SL/TP,
// nên các mức vẽ lên khớp với nến. Vàng: nến Binance XAUUSDT dời về giá OANDA; bỏ lúc vàng nghỉ.
const marketService = require('./marketService');
const { SYMBOLS, BAR_MS, fetchRows } = require('./proAnalysis');

const TARGET_BARS = 500;
const BAR_COUNTS = [500, 1500, 5000]; // số nến được phép xin; nhiều hơn để web dò lại lệnh cũ bằng nến 1 phút
const PAGE = 1000;          // Binance spot tối đa 1000 nến/lần
const MAX_PAGES = 6;
const CACHE_MS = 10000;     // nhiều khách cùng xem thì chỉ hỏi nguồn một lần
const cache = new Map();

// Phiên vàng OANDA: nghỉ từ 17:00 thứ Sáu tới 18:00 Chủ nhật giờ New York (tự theo giờ mùa hè/đông).
const nyClock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hourCycle: 'h23' });
function goldOpen(ms) {
  if (![0, 5, 6].includes(new Date(ms).getUTCDay())) return true;
  const parts = Object.fromEntries(nyClock.formatToParts(ms).map(p => [p.type, p.value]));
  const hour = Number(parts.hour);
  return !(parts.weekday === 'Sat' || (parts.weekday === 'Fri' && hour >= 17) || (parts.weekday === 'Sun' && hour < 18));
}
function inSession(t, interval) {
  if (interval === '1d') return ![0, 6].includes(new Date(t).getUTCDay());
  return goldOpen(t) || goldOpen(t + BAR_MS[interval] - 1);
}

async function loadBars(cfg, interval, target) {
  const keep = rows => (cfg.gold ? rows.filter(r => inSession(r[0], interval)) : rows);
  let lastErr;
  for (const src of cfg.sources) {
    try {
      let rows = await fetchRows(src, interval, PAGE);
      let bars = keep(rows);
      for (let page = 1; page < MAX_PAGES && bars.length < target && rows.length; page++) {
        const oldest = rows[0][0];
        const older = (await fetchRows(src, interval, PAGE, oldest - 1).catch(() => [])).filter(r => r[0] < oldest);
        if (!older.length) break;
        rows = older;
        bars = [...keep(older), ...bars];
      }
      if (!bars.length) throw new Error('nguồn không trả nến');
      return { bars: bars.slice(-target), source: src.name };
    } catch (err) { lastErr = err; }
  }
  throw new Error(`Không lấy được nến: ${lastErr?.message || 'lỗi mạng'}`);
}

async function loadCandles(symbol, interval, target) {
  const cfg = SYMBOLS[symbol];
  const [{ bars, source }, quote] = await Promise.all([
    loadBars(cfg, interval, target),
    cfg.gold ? marketService.getTicker24h(symbol) : null,
  ]);
  let basis = 0;
  if (cfg.gold) {
    // Thiếu giá OANDA thì báo lỗi, không vẽ nến lệch giá so với các mức của lệnh.
    if (!Number.isFinite(Number(quote?.price))) throw new Error('Không lấy được giá OANDA để quy đổi nến.');
    basis = Number(quote.price) - Number(bars[bars.length - 1][4]);
  }
  const p = v => Number((Number(v) + basis).toFixed(cfg.digits));
  return {
    symbol, interval, source, basis: Number(basis.toFixed(cfg.digits)),
    // [giờ mở nến (giây), mở, cao, thấp, đóng]; nến cuối có thể đang chạy
    bars: bars.map(r => [r[0] / 1000, p(r[1]), p(r[2]), p(r[3]), p(r[4])]),
    updatedAt: new Date().toISOString(),
  };
}

function getCandles(symbol, interval, count) {
  const sym = String(symbol || '').toUpperCase();
  const tf = String(interval || '');
  if (!Object.hasOwn(SYMBOLS, sym) || !Object.hasOwn(BAR_MS, tf) || tf === '1w') return null;
  const target = BAR_COUNTS.includes(Number(count)) ? Number(count) : TARGET_BARS;
  const key = `${sym}:${tf}:${target}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.promise;
  const promise = loadCandles(sym, tf, target);
  cache.set(key, { at: Date.now(), promise });
  promise.catch(() => { if (cache.get(key)?.promise === promise) cache.delete(key); });
  return promise;
}

module.exports = { getCandles, goldOpen, _cache: cache };
