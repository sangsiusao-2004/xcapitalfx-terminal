// PHÂN TÍCH KỸ THUẬT CHUYÊN SÂU theo thời gian thực — cách trader chuyên nghiệp đọc thị trường:
// xu hướng (EMA 9/21/50/200, Supertrend, Ichimoku), động lượng (RSI + phân kỳ, MACD, Stoch RSI),
// sức mạnh (ADX, +DI/−DI), khối lượng (volume tương đối, OBV, lực mua/bán chủ động, VWAP, Volume Profile),
// biến động (ATR, Bollinger), vùng giá (pivot ngày, hỗ trợ/kháng cự, Fibonacci), mẫu nến, khung lớn hơn.
// Mỗi chỉ báo bỏ một "phiếu" có trọng số → điểm tổng hợp −100…+100 → thiên hướng → điểm vào tại vùng hội tụ.
// Đây là phân tích tại thời điểm hiện tại; không thay thế backtest và không đảm bảo kết quả.
const I = require('./indicators');
const marketService = require('./marketService');
const feedService = require('./feedService');

const BAR_MS = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '4h': 144e5, '1d': 864e5, '1w': 6048e5 };
const HTF = { '1m': '15m', '5m': '1h', '15m': '1h', '30m': '4h', '1h': '4h', '4h': '1d', '1d': '1w' };
const TF_LABEL = { '1m': 'M1', '5m': 'M5', '15m': 'M15', '30m': 'M30', '1h': 'H1', '4h': 'H4', '1d': 'D1', '1w': 'W1' };
const SYMBOLS = {
  XAUUSD: { gold: true, sources: [{ base: 'https://fapi.binance.com/fapi/v1/klines', symbol: 'XAUUSDT', name: 'Binance XAUUSDT' }], digits: 2 },
  BTCUSDT: { gold: false, sources: [{ base: 'https://api.binance.com/api/v3/klines', symbol: 'BTCUSDT', name: 'Binance BTCUSDT' }, { base: 'https://data-api.binance.vision/api/v3/klines', symbol: 'BTCUSDT', name: 'Binance BTCUSDT' }], digits: 2 },
};
const CACHE_MS = 30e3;
const MIN_BARS = 210;     // tối thiểu để EMA200 và các chỉ báo có nghĩa
const TARGET_BARS = 300;  // ít hơn mức này thì tải thêm nến cũ
const cache = new Map();

const r2 = v => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const fmt = v => (Number.isFinite(v) ? v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '--');
const goldOpen = t => { const d = new Date(t), day = d.getUTCDay(), h = d.getUTCHours(); return !(day === 6 || (day === 5 && h >= 21) || (day === 0 && h < 22)); };

// ---------------------------------------------------------------- dữ liệu
// Sau khi bỏ nến lúc vàng nghỉ, số nến còn lại có thể quá ít (vd M5 sáng thứ Hai chỉ còn vài chục).
// Khi đó lùi tiếp về quá khứ từng trang cho tới khi đủ `minBars` (tối đa MAX_OLDER_PAGES trang).
const PAGE_LIMIT = 1500;
const OLDER_PAGE_LIMIT = 1000; // Binance spot chỉ cho tối đa 1000 nến/lần
const MAX_OLDER_PAGES = 6;

async function fetchRows(src, interval, limit, endTime) {
  const end = endTime ? `&endTime=${endTime}` : '';
  const res = await fetch(`${src.base}?symbol=${src.symbol}&interval=${interval}&limit=${limit}${end}`, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rows = await res.json();
  if (!Array.isArray(rows)) throw new Error('dữ liệu nến không hợp lệ');
  return rows;
}

async function fetchKlines(cfg, interval, limit, nowMs, minBars = 0) {
  const usable = rows => rows.map(r => ({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5], tb: +r[9] }))
    .filter(b => b.t + BAR_MS[interval] <= nowMs)
    .filter(b => !cfg.gold || interval === '1w' || (interval === '1d' ? ![0, 6].includes(new Date(b.t).getUTCDay()) : goldOpen(b.t)));
  let lastErr;
  for (const src of cfg.sources) {
    try {
      let rows = await fetchRows(src, interval, Math.min(limit, PAGE_LIMIT));
      if (rows.length < 30) throw new Error('thiếu nến');
      const live = +rows[rows.length - 1][4];
      let closed = usable(rows);
      for (let page = 0; page < MAX_OLDER_PAGES && closed.length < minBars; page++) {
        // trang cũ lỗi thì dùng phần đã có; nơi gọi sẽ tự báo nếu vẫn thiếu
        const older = await fetchRows(src, interval, OLDER_PAGE_LIMIT, rows[0][0] - 1).catch(() => []);
        const fresh = older.filter(r => r[0] < rows[0][0]);
        if (!fresh.length) break;
        rows = [...fresh, ...rows];
        closed = usable(rows);
      }
      return { bars: closed, live, source: src.name };
    } catch (err) { lastErr = err; }
  }
  throw new Error(`Không lấy được nến ${interval}: ${lastErr?.message || 'lỗi mạng'}`);
}

const shift = (bars, d) => (d ? bars.map(b => ({ ...b, o: b.o + d, h: b.h + d, l: b.l + d, c: b.c + d })) : bars);

// ---------------------------------------------------------------- chấm điểm
const VERDICT = v => (v > 0 ? 'Tăng' : v < 0 ? 'Giảm' : 'Trung tính');
function item(name, value, vote, note, weight = 1) { return { name, value, vote, weight, signal: VERDICT(vote), note }; }

function trendState(b) {
  const c = b.map(x => x.c); const i = c.length - 1;
  const e50 = I.ema(c, 50)[i], e200 = I.ema(c, 200)[i]; const st = I.supertrend(b).dir[i];
  const vote = (c[i] > e50 ? 1 : -1) + (e50 > e200 ? 1 : -1) + st;
  return { vote: Math.sign(vote) * (Math.abs(vote) >= 2 ? 2 : 1), text: `${c[i] > e50 ? 'giá trên' : 'giá dưới'} EMA50, EMA50 ${e50 > e200 ? '>' : '<'} EMA200, Supertrend ${st > 0 ? 'tăng' : 'giảm'}` };
}

function analyzeBars(b, { tf, htfBars, daily, price }) {
  const c = b.map(x => x.c); const i = c.length - 1; const x = b[i];
  const at = I.atr(b)[i];
  const e9 = I.ema(c, 9)[i], e21 = I.ema(c, 21)[i], e50 = I.ema(c, 50)[i], e200 = I.ema(c, 200)[i];
  const st = I.supertrend(b); const ich = I.ichimoku(b);
  const r = I.rsi(c); const m = I.macd(c); const sr = I.stochRsi(c); const dx = I.adx(b); const bb = I.bollinger(c);
  const ob = I.obv(b); const delta = b.map(y => 2 * (y.tb || 0) - (y.v || 0));
  const volSma = I.sma(b.map(y => y.v), 20)[i]; const relVol = volSma ? x.v / volSma : 1;
  const anchor = tf === '4h' ? t => Math.floor((t + 4 * 864e5) / 6048e5) : tf === '1d' ? t => new Date(t).toISOString().slice(0, 7) : t => Math.floor((t + 2 * 36e5) / 864e5);
  const vwap = I.anchoredVwap(b, anchor)[i];
  const vwapSpan = tf === '4h' ? 'tuần' : tf === '1d' ? 'tháng' : 'ngày, bắt đầu 22:00 UTC';
  const vp = I.volumeProfile(b, 120);
  const sw = I.swings(b.slice(-200)); const off = Math.max(0, b.length - 200);
  const swAbs = { highs: sw.highs.map(s => ({ ...s, i: s.i + off })), lows: sw.lows.map(s => ({ ...s, i: s.i + off })) };
  const div = I.rsiDivergence(b, r, swAbs);
  const fib = I.fibonacci(swAbs);
  const piv = I.pivots(daily);
  const pat = I.candlePattern(b);
  const bwPct = I.percentile(bb.width, 120);
  const H = swAbs.highs.slice(-2), L = swAbs.lows.slice(-2);
  const structure = H.length === 2 && L.length === 2 ? (H[1].price > H[0].price && L[1].price > L[0].price ? 1 : H[1].price < H[0].price && L[1].price < L[0].price ? -1 : 0) : 0;
  const adxV = dx.adx[i]; const diVote = dx.plus[i] > dx.minus[i] ? 1 : -1;

  // ---- XU HƯỚNG
  const stack = e9 > e21 && e21 > e50 && e50 > e200 ? 2 : e9 < e21 && e21 < e50 && e50 < e200 ? -2 : (e21 > e50 ? 1 : -1);
  const ichVote = price > ich.cloudTop ? 1 : price < ich.cloudBottom ? -1 : 0;
  const trend = [
    item('EMA 9/21/50/200', `${fmt(e9)} / ${fmt(e21)} / ${fmt(e50)} / ${fmt(e200)}`, stack, Math.abs(stack) === 2 ? `xếp ${stack > 0 ? 'TĂNG' : 'GIẢM'} hoàn chỉnh` : `EMA21 ${e21 > e50 ? 'trên' : 'dưới'} EMA50, chưa xếp hoàn chỉnh`, 1.5),
    item('Giá so với EMA200', `${fmt(price)} vs ${fmt(e200)}`, price > e200 ? 1 : -1, price > e200 ? 'trên EMA200: xu hướng lớn tăng' : 'dưới EMA200: xu hướng lớn giảm'),
    item('Supertrend (10, 3)', fmt(st.line[i]), st.dir[i], st.dir[i] > 0 ? 'đang ở chế độ TĂNG, đường hỗ trợ động bên dưới' : 'đang ở chế độ GIẢM, đường kháng cự động bên trên'),
    item('Ichimoku', Number.isFinite(ich.cloudTop) ? `mây ${fmt(ich.cloudBottom)} – ${fmt(ich.cloudTop)}` : 'thiếu dữ liệu', ichVote + (ich.tkCross || 0) * 0.5,
      `${ichVote > 0 ? 'giá trên mây' : ichVote < 0 ? 'giá dưới mây' : 'giá trong mây (lưỡng lự)'}; Tenkan ${ich.tenkan > ich.kijun ? '>' : '<'} Kijun${ich.tkCross ? ` (vừa cắt ${ich.tkCross > 0 ? 'lên' : 'xuống'})` : ''}`),
    item('Cấu trúc đỉnh/đáy', structure > 0 ? 'HH + HL' : structure < 0 ? 'LH + LL' : 'lẫn lộn', structure, structure > 0 ? 'đỉnh sau cao hơn, đáy sau cao hơn' : structure < 0 ? 'đỉnh sau thấp hơn, đáy sau thấp hơn' : 'chưa rõ cấu trúc'),
  ];

  // ---- ĐỘNG LƯỢNG
  const rv = r[i]; const rVote = rv > 55 ? 1 : rv < 45 ? -1 : 0;
  const mh = m.hist[i], mhPrev = m.hist[i - 1];
  const mVote = (mh > 0 ? 1 : -1) * (Math.sign(mh - mhPrev) === Math.sign(mh) ? 1 : 0.5);
  const kx = sr.k[i], dxk = sr.d[i]; const srVote = kx > dxk && kx < 80 ? 0.5 : kx < dxk && kx > 20 ? -0.5 : 0;
  const momentum = [
    item('RSI 14', r2(rv), rVote, rv > 70 ? 'QUÁ MUA — dễ điều chỉnh, tránh mua đuổi' : rv < 30 ? 'QUÁ BÁN — dễ hồi, tránh bán đuổi' : rv > 55 ? 'động lượng tăng' : rv < 45 ? 'động lượng giảm' : 'trung tính quanh 50'),
    item('MACD (12, 26, 9)', `histogram ${r2(mh)}`, mVote, `${mh > 0 ? 'trên 0' : 'dưới 0'}, ${Math.abs(mh) > Math.abs(mhPrev) ? 'đang mở rộng (đà mạnh lên)' : 'đang thu hẹp (đà yếu đi)'}`),
    item('Stoch RSI', `K ${r2(kx)} / D ${r2(dxk)}`, srVote, kx > 80 ? 'vùng quá mua' : kx < 20 ? 'vùng quá bán' : kx > dxk ? 'K cắt lên D' : 'K cắt xuống D'),
    item('Phân kỳ RSI', div ? (div.type === 'bullish' ? 'phân kỳ tăng' : 'phân kỳ giảm') : 'không có', div ? (div.type === 'bullish' ? 2 : -2) : 0, div ? div.text : 'giá và RSI đồng thuận', 1.2),
  ];

  // ---- SỨC MẠNH
  const strength = [
    item('ADX 14', r2(adxV), adxV >= 20 ? diVote : 0, adxV >= 25 ? `xu hướng MẠNH, ${diVote > 0 ? '+DI' : '−DI'} trội` : adxV >= 20 ? `xu hướng vừa, ${diVote > 0 ? '+DI' : '−DI'} trội` : 'xu hướng yếu: dễ đi ngang, lệnh phá vỡ hay bị quét'),
  ];

  // ---- KHỐI LƯỢNG
  const obvSlope = I.slope(ob, 20); const deltaSum = delta.slice(-20).reduce((a, y) => a + y, 0);
  const lastDir = Math.sign(x.c - x.o);
  const volume = [
    item(`VWAP (${vwapSpan})`, fmt(vwap), price > vwap ? 1 : -1, price > vwap ? 'giá trên VWAP: bên mua kiểm soát phiên' : 'giá dưới VWAP: bên bán kiểm soát phiên', 1.2),
    item('OBV (20 nến)', obvSlope > 0 ? 'đi lên' : 'đi xuống', obvSlope > 0 ? 1 : -1, obvSlope > 0 ? 'dòng tiền tích luỹ' : 'dòng tiền phân phối'),
    item('Lực mua/bán chủ động (20 nến)', `${deltaSum > 0 ? '+' : ''}${Math.round(deltaSum)}`, deltaSum > 0 ? 1 : -1, deltaSum > 0 ? 'bên MUA chủ động áp đảo' : 'bên BÁN chủ động áp đảo'),
    item('Khối lượng nến cuối', `${r2(relVol)}× trung bình`, relVol > 1.5 ? lastDir : 0, relVol > 1.5 ? `nến ${lastDir > 0 ? 'tăng' : 'giảm'} có khối lượng lớn: xác nhận lực` : relVol < 0.6 ? 'khối lượng thấp: thiếu xác nhận' : 'khối lượng bình thường'),
    item('Volume Profile (120 nến)', vp ? `POC ${fmt(vp.poc)} · vùng giá trị ${fmt(vp.val)} – ${fmt(vp.vah)}` : 'thiếu', vp ? (price > vp.vah ? 1 : price < vp.val ? -1 : 0) : 0,
      vp ? (price > vp.vah ? 'giá trên vùng giá trị: thị trường chấp nhận giá cao hơn' : price < vp.val ? 'giá dưới vùng giá trị: thị trường chấp nhận giá thấp hơn' : 'giá trong vùng giá trị: cân bằng, dễ đi ngang') : ''),
  ];

  // ---- BIẾN ĐỘNG + MẪU NẾN
  const bbPos = (price - bb.lower[i]) / (bb.upper[i] - bb.lower[i]);
  const volatility = [
    item('ATR 14', `${fmt(at)} (${Math.round(at * 10)} pip)`, 0, 'biên độ dao động trung bình mỗi nến — dùng đặt dừng lỗ'),
    item('Bollinger (20, 2)', `${fmt(bb.lower[i])} – ${fmt(bb.upper[i])}`, 0, bwPct < 15 ? 'dải đang BÓP rất hẹp: sắp có cú bung mạnh' : bbPos > 1 ? 'giá vượt dải trên: đà mạnh nhưng căng' : bbPos < 0 ? 'giá thủng dải dưới: đà mạnh nhưng căng' : `giá ở ${Math.round(bbPos * 100)}% độ rộng dải`),
    item('Mẫu nến gần nhất', pat ? pat.name : 'không có mẫu rõ', pat ? pat.bias : 0, pat ? (pat.bias > 0 ? 'tín hiệu đảo chiều/tiếp diễn TĂNG' : pat.bias < 0 ? 'tín hiệu đảo chiều/tiếp diễn GIẢM' : 'thị trường đang lưỡng lự') : '', 0.8),
  ];

  // ---- KHUNG LỚN
  const htf = htfBars && htfBars.length >= 210 ? trendState(htfBars) : null;
  const higher = htf ? [item(`Xu hướng khung lớn (${TF_LABEL[HTF[tf]]})`, htf.vote > 0 ? 'TĂNG' : 'GIẢM', htf.vote, htf.text, 2)] : [];

  // ---- TỔNG HỢP: ADX yếu thì giảm trọng số nhóm xu hướng
  const trendMul = adxV < 18 ? 0.6 : adxV > 25 ? 1.2 : 1;
  const groups = { trend, momentum, strength, volume, volatility, higher };
  const GW = { trend: 0.30 * trendMul, momentum: 0.22, strength: 0.08, volume: 0.22, volatility: 0.06, higher: 0.16 };
  let num = 0, den = 0;
  for (const [g, list] of Object.entries(groups)) {
    if (!list.length) continue;
    const maxG = list.reduce((a, it) => a + 2 * it.weight, 0);
    const sumG = list.reduce((a, it) => a + it.vote * it.weight, 0);
    num += GW[g] * (sumG / maxG); den += GW[g];
  }
  const score = Math.round(100 * num / den);

  const levels = { e21, e50, vwap, vp, fib, piv, bb: { upper: bb.upper[i], mid: bb.mid[i], lower: bb.lower[i] }, st: st.line[i], swings: swAbs, donHigh: I.highest(b.map(y => y.h), i - 20, i - 1), donLow: I.lowest(b.map(y => y.l), i - 20, i - 1) };
  return { score, groups, levels, atr: at, rsi: rv, adx: adxV, divergence: div, pattern: pat, htf, bwPct };
}

// ---------------------------------------------------------------- điểm vào tại vùng hội tụ
function cluster(points, tol) {
  const s = points.filter(p => Number.isFinite(p.price)).sort((a, b) => a.price - b.price); const out = [];
  for (const p of s) { const z = out[out.length - 1]; if (z && p.price - z.hi <= tol) { z.hi = p.price; z.items.push(p.name); } else out.push({ lo: p.price, hi: p.price, items: [p.name] }); }
  return out.map(z => ({ ...z, mid: (z.lo + z.hi) / 2 }));
}

function buildSetup(dir, a, price, tf) {
  const buy = dir === 'BUY'; const s = buy ? 1 : -1; const at = a.atr; const lv = a.levels;
  const pts = [
    { name: 'EMA21', price: lv.e21 }, { name: 'EMA50', price: lv.e50 }, { name: 'VWAP', price: lv.vwap }, { name: 'Supertrend', price: lv.st },
    { name: 'Bollinger giữa', price: lv.bb.mid },
    lv.vp && { name: 'POC', price: lv.vp.poc }, lv.vp && { name: buy ? 'VAL' : 'VAH', price: buy ? lv.vp.val : lv.vp.vah },
    lv.fib && { name: 'Fibo 0.5', price: lv.fib.f500 }, lv.fib && { name: 'Fibo 0.618', price: lv.fib.f618 },
    lv.piv && { name: 'Pivot P', price: lv.piv.P }, lv.piv && { name: buy ? 'Pivot S1' : 'Pivot R1', price: buy ? lv.piv.S1 : lv.piv.R1 },
    ...lv.swings[buy ? 'lows' : 'highs'].slice(-6).map(p => ({ name: buy ? 'đáy cũ' : 'đỉnh cũ', price: p.price })),
  ].filter(Boolean).filter(p => (buy ? p.price < price && price - p.price <= 1.5 * at : p.price > price && p.price - price <= 1.5 * at));
  const zones = cluster(pts, 0.3 * at).sort((x, y) => y.items.length - x.items.length || Math.abs(x.mid - price) - Math.abs(y.mid - price));
  let zone = zones[0];
  let type = 'pullback';
  if (!zone) { type = 'market'; zone = { lo: buy ? price - 0.15 * at : price, hi: buy ? price : price + 0.15 * at, items: ['giá hiện tại'] }; }
  if (zone.hi - zone.lo < 0.2 * at) { const m = (zone.lo + zone.hi) / 2; zone = { ...zone, lo: m - 0.1 * at, hi: m + 0.1 * at }; }
  const entry = (zone.lo + zone.hi) / 2;
  // dừng lỗ sau đỉnh/đáy cấu trúc gần nhất phía sau vùng vào, ép 1–3 ATR
  const behind = lv.swings[buy ? 'lows' : 'highs'].map(p => p.price).filter(p => (buy ? p < zone.lo : p > zone.hi));
  const ref = behind.length ? (buy ? Math.max(...behind) : Math.min(...behind)) : null;
  let sl = ref !== null ? ref - s * 0.3 * at : entry - s * 1.5 * at;
  let R = Math.abs(entry - sl);
  // ghi lại dừng lỗ thực sự được đặt theo gì, để lời giải thích khớp với mức giá
  const swingName = buy ? 'đáy' : 'đỉnh';
  let stopBasis = ref !== null ? 'structure' : 'no-swing';
  if (R < at) { sl = entry - s * at; R = at; stopBasis = 'min'; }
  if (R > 3 * at) { sl = entry - s * 2 * at; R = 2 * at; stopBasis = 'max'; }
  // mục tiêu: vùng cản THẬT kế tiếp (pivot ngày, đỉnh/đáy, VAH/VAL, dải Bollinger, đỉnh/đáy nhịp Fibo), đặt trước mốc 0.1 ATR
  const tgt = [
    lv.piv && { price: buy ? lv.piv.R1 : lv.piv.S1, name: buy ? 'Pivot R1' : 'Pivot S1' },
    lv.piv && { price: buy ? lv.piv.R2 : lv.piv.S2, name: buy ? 'Pivot R2' : 'Pivot S2' },
    lv.vp && { price: buy ? lv.vp.vah : lv.vp.val, name: buy ? 'đỉnh vùng giá trị (VAH)' : 'đáy vùng giá trị (VAL)' },
    { price: buy ? lv.bb.upper : lv.bb.lower, name: buy ? 'dải Bollinger trên' : 'dải Bollinger dưới' },
    lv.fib && { price: buy ? lv.fib.high : lv.fib.low, name: buy ? 'đỉnh nhịp gần nhất' : 'đáy nhịp gần nhất' },
    { price: buy ? lv.donHigh : lv.donLow, name: buy ? 'đỉnh 20 nến' : 'đáy 20 nến' },
    ...lv.swings[buy ? 'highs' : 'lows'].slice(-8).map(p => ({ price: p.price, name: buy ? 'đỉnh cũ' : 'đáy cũ' })),
  ].filter(t => t && Number.isFinite(t.price)).map(t => ({ ...t, price: t.price - s * 0.1 * at }))
    .filter(t => (buy ? t.price > entry : t.price < entry)).sort((x, y) => (buy ? x.price - y.price : y.price - x.price));
  const t1 = tgt.find(t => Math.abs(t.price - entry) >= R);
  const tp1 = t1 ? t1.price : entry + s * 1.5 * R;
  const t2 = tgt.find(t => (buy ? t.price >= tp1 + 0.5 * R : t.price <= tp1 - 0.5 * R));
  const tp2 = t2 ? t2.price : (buy ? Math.max(entry + 2.5 * R, tp1 + R) : Math.min(entry - 2.5 * R, tp1 - R));
  const t3 = tgt.find(t => (buy ? t.price >= tp2 + 0.5 * R : t.price <= tp2 - 0.5 * R));
  const tp3 = t3 ? t3.price : (buy ? Math.max(entry + 4 * R, tp2 + R) : Math.min(entry - 4 * R, tp2 - R));
  const rr = Math.abs(tp1 - entry) / R;
  const stopRef = stopBasis === 'structure' ? `${buy ? 'dưới' : 'trên'} ${swingName} cấu trúc gần nhất`
    : stopBasis === 'min' ? (ref !== null ? `cách vào 1 ATR (${swingName} gần nhất quá sát)` : 'cách vào 1 ATR')
      : stopBasis === 'max' ? `cách vào 2 ATR (${swingName} gần nhất quá xa)`
        : `cách vào 1.5 ATR (không có ${swingName} phù hợp)`;
  return {
    direction: dir,
    orderType: type === 'pullback' ? `${dir} LIMIT` : dir,
    entryType: type,
    entryZone: { from: r2(Math.min(zone.lo, zone.hi)), to: r2(Math.max(zone.lo, zone.hi)) },
    entry: r2(entry), stopLoss: r2(sl), takeProfit: [r2(tp1), r2(tp2)], takeProfit3: r2(tp3),
    rr: [r2(rr), r2(Math.abs(tp2 - entry) / R), r2(Math.abs(tp3 - entry) / R)], riskPips: Math.round(R * 10), riskUsd: r2(R),
    stopAtr: r2(R / at), atr: r2(at),
    targetSources: [t1 ? t1.name : '1.5R (không có cản gần)', t2 ? t2.name : '2.5R', t3 ? t3.name : '4R'],
    stopSource: stopRef,
    confluence: mergeNames(zone.items),
    confluenceCount: zone.items.length,
    validBars: 6, validUntil: null,
    good: rr >= 1.2,
    invalidation: `Huỷ nếu một nến ${TF_LABEL[tf]} đóng ${buy ? 'dưới' : 'trên'} ${fmt(sl)}.`,
  };
}

function mergeNames(names) {
  const count = new Map();
  names.forEach(n => count.set(n, (count.get(n) || 0) + 1));
  return [...count].map(([n, c]) => (c > 1 ? `${c} ${n}` : n));
}

function biasLabel(score) {
  if (score >= 50) return 'TĂNG MẠNH'; if (score >= 20) return 'TĂNG'; if (score > -20) return 'TRUNG TÍNH';
  if (score > -50) return 'GIẢM'; return 'GIẢM MẠNH';
}

// ---------------------------------------------------------------- API chính
// Tải nến (khung chính, khung lớn, ngày), giá OANDA và lịch kinh tế; nhớ tạm 30 giây.
const dataCache = new Map();
const shortage = (tf, have) => new Error(`Chưa đủ dữ liệu nến ${TF_LABEL[tf]} để phân tích (có ${have}/${MIN_BARS} nến).`);
async function loadData(sym, cfg, tf, nowMs) {
  const key = `${sym}:${tf}`; const hit = dataCache.get(key);
  if (hit && nowMs - hit.at < CACHE_MS) return hit.value;
  const [main, big, day, quote, cal] = await Promise.all([
    fetchKlines(cfg, tf, 500, nowMs, TARGET_BARS), fetchKlines(cfg, HTF[tf], 400, nowMs, MIN_BARS).catch(() => null), fetchKlines(cfg, '1d', 10, nowMs).catch(() => null),
    cfg.gold ? marketService.getTicker24h('XAUUSD').catch(() => null) : null,
    cfg.gold ? feedService.getCalendar().catch(() => null) : null,
  ]);
  const value = { main, big, day, quote, cal };
  dataCache.set(key, { at: nowMs, value });
  return value;
}

// Kế hoạch Entry/SL/TP THẬT cho một hướng đã chọn (dùng bởi thuật toán chỉ báo đa khung):
// vùng vào tại vùng hội tụ, SL sau đỉnh/đáy cấu trúc, TP tại các mốc cản thật.
async function planFor({ symbol = 'XAUUSD', timeframe = '1h', direction, nowMs = Date.now() } = {}) {
  const sym = String(symbol).toUpperCase(); const tf = BAR_MS[timeframe] && timeframe !== '1w' ? timeframe : '1h';
  const cfg = SYMBOLS[sym]; if (!cfg) return null;
  const { main, big, day, quote, cal } = await loadData(sym, cfg, tf, nowMs);
  const oanda = Number(quote?.price);
  const basis = cfg.gold && Number.isFinite(oanda) ? oanda - main.live : 0;
  const price = cfg.gold && Number.isFinite(oanda) ? oanda : main.live;
  const bars = shift(main.bars, basis);
  if (bars.length < MIN_BARS) throw shortage(tf, bars.length);
  const daily = day ? shift(day.bars, basis) : [];
  const a = analyzeBars(bars, { tf, htfBars: big ? shift(big.bars, basis) : null, daily: daily[daily.length - 1], price });
  const setup = buildSetup(direction, a, price, tf);
  setup.validUntil = nowMs + setup.validBars * BAR_MS[tf];
  const lastHigh = a.levels.swings.highs[a.levels.swings.highs.length - 1];
  const lastLow = a.levels.swings.lows[a.levels.swings.lows.length - 1];
  const news = cal?.events?.filter(e => e.country === 'USD' && e.impact === 'High')
    .map(e => ({ title: e.title, minutes: Math.round((new Date(e.date).getTime() - nowMs) / 6e4) }))
    .filter(e => e.minutes > -60 && e.minutes < 180).sort((x, y) => Math.abs(x.minutes) - Math.abs(y.minutes))[0] || null;
  return {
    price: r2(price), source: `${main.source}${basis ? ' (quy đổi giá OANDA)' : ''}`, setup, analysis: a, news,
    liquidity: { swingHigh: lastHigh ? r2(lastHigh.price) : null, swingLow: lastLow ? r2(lastLow.price) : null },
  };
}

async function analyze({ symbol = 'XAUUSD', timeframe = '1h', nowMs = Date.now() } = {}) {
  const sym = String(symbol).toUpperCase(); const tf = BAR_MS[timeframe] && timeframe !== '1w' ? timeframe : '1h';
  const cfg = SYMBOLS[sym]; if (!cfg) throw new Error(`Chưa hỗ trợ phân tích chuyên sâu cho ${sym}.`);
  const key = `${sym}:${tf}`; const hit = cache.get(key);
  if (hit && nowMs - hit.at < CACHE_MS) return hit.value;
  const { main, big, day, quote, cal } = await loadData(sym, cfg, tf, nowMs);
  const oanda = Number(quote?.price);
  const basis = cfg.gold && Number.isFinite(oanda) ? oanda - main.live : 0;
  const price = cfg.gold && Number.isFinite(oanda) ? oanda : main.live;
  const bars = shift(main.bars, basis);
  if (bars.length < MIN_BARS) throw shortage(tf, bars.length);
  const daily = day ? shift(day.bars, basis) : [];
  const a = analyzeBars(bars, { tf, htfBars: big ? shift(big.bars, basis) : null, daily: daily[daily.length - 1], price });

  const bias = biasLabel(a.score);
  const warnings = [];
  if (a.rsi > 70) warnings.push('RSI quá mua: không mua đuổi, chờ giá hồi về vùng vào.');
  if (a.rsi < 30) warnings.push('RSI quá bán: không bán đuổi, chờ giá hồi lên vùng vào.');
  if (a.adx < 18) warnings.push(`ADX ${r2(a.adx)} thấp: thị trường dễ đi ngang, giảm khối lượng hoặc ưu tiên kịch bản phá vỡ.`);
  if (a.bwPct < 15) warnings.push('Bollinger bóp hẹp: sắp có biến động mạnh, đặt dừng lỗ đúng mức.');
  if (a.divergence) warnings.push(a.divergence.text + '.');
  const news = cal?.events?.find(e => e.country === 'USD' && e.impact === 'High' && new Date(e.date).getTime() > nowMs - 30 * 6e4 && new Date(e.date).getTime() < nowMs + 2 * 36e5);
  if (news) warnings.push(`Tin USD tác động mạnh "${news.title}" lúc ${new Date(news.date).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' })}: giá có thể giật mạnh, nên chờ sau tin.`);

  let setup = null; let scenarios = null;
  const dir = a.score >= 20 ? 'BUY' : a.score <= -20 ? 'SELL' : null;
  if (dir) {
    setup = buildSetup(dir, a, price, tf);
    setup.validUntil = nowMs + setup.validBars * BAR_MS[tf];
    if (a.htf && Math.sign(a.htf.vote) !== (dir === 'BUY' ? 1 : -1)) warnings.push(`Khung lớn ${TF_LABEL[HTF[tf]]} đang ${a.htf.vote > 0 ? 'TĂNG' : 'GIẢM'}, ngược chiều lệnh: giảm khối lượng, chốt lời sớm ở TP1.`);
    if (!setup.good) warnings.push(`R:R tới TP1 chỉ ${setup.rr[0]}: chờ giá về sâu hơn trong vùng vào hoặc bỏ qua.`);
  } else {
    // Trung tính: hai kịch bản phá vỡ
    const at = a.atr; const lv = a.levels;
    scenarios = [
      { direction: 'BUY', trigger: `Nến ${TF_LABEL[tf]} đóng trên ${fmt(lv.donHigh)} (đỉnh 20 nến)`, entry: r2(lv.donHigh + 0.1 * at), stopLoss: r2(lv.donHigh - 1.5 * at), takeProfit: [r2(lv.donHigh + 0.1 * at + 2 * at), r2(lv.donHigh + 0.1 * at + 3.5 * at)] },
      { direction: 'SELL', trigger: `Nến ${TF_LABEL[tf]} đóng dưới ${fmt(lv.donLow)} (đáy 20 nến)`, entry: r2(lv.donLow - 0.1 * at), stopLoss: r2(lv.donLow + 1.5 * at), takeProfit: [r2(lv.donLow - 0.1 * at - 2 * at), r2(lv.donLow - 0.1 * at - 3.5 * at)] },
    ];
  }

  const lv = a.levels;
  const value = {
    symbol: sym, timeframe: tf, label: TF_LABEL[tf], price: r2(price), source: `${main.source}${basis ? ' (quy đổi giá OANDA)' : ''}`,
    updatedAt: new Date(nowMs).toISOString(),
    volumeNote: `Khối lượng, VWAP, OBV và Volume Profile tính từ nến ${main.source}, ${sym === 'XAUUSD' ? 'là hợp đồng vàng trên một sàn, không phải khối lượng vàng toàn thị trường' : 'chỉ phản ánh giao dịch trên sàn đó'}.`,
    score: a.score, bias,
    groups: {
      trend: { title: 'Xu hướng', items: a.groups.trend }, momentum: { title: 'Động lượng', items: a.groups.momentum },
      strength: { title: 'Sức mạnh xu hướng', items: a.groups.strength }, volume: { title: 'Khối lượng & dòng tiền', items: a.groups.volume },
      volatility: { title: 'Biến động & mẫu nến', items: a.groups.volatility }, higher: { title: 'Khung lớn hơn', items: a.groups.higher },
    },
    keyLevels: {
      pivots: lv.piv ? { P: r2(lv.piv.P), R1: r2(lv.piv.R1), R2: r2(lv.piv.R2), S1: r2(lv.piv.S1), S2: r2(lv.piv.S2) } : null,
      fibonacci: lv.fib ? { direction: lv.fib.direction, high: r2(lv.fib.high), low: r2(lv.fib.low), f382: r2(lv.fib.f382), f500: r2(lv.fib.f500), f618: r2(lv.fib.f618) } : null,
      volumeProfile: lv.vp ? { poc: r2(lv.vp.poc), vah: r2(lv.vp.vah), val: r2(lv.vp.val) } : null,
      vwap: r2(lv.vwap), ema21: r2(lv.e21), ema50: r2(lv.e50),
    },
    setup, scenarios, warnings,
    summary: summaryText(a, bias, setup, tf),
    disclaimer: 'Phân tích kỹ thuật tại thời điểm hiện tại, kết hợp nhiều chỉ báo. Không đảm bảo kết quả; luôn đặt dừng lỗ và chỉ rủi ro 0.5–1% vốn mỗi lệnh.',
  };
  cache.set(key, { at: nowMs, value });
  return value;
}

function summaryText(a, bias, setup, tf) {
  const pro = [], con = [];
  for (const list of Object.values(a.groups)) for (const it of list) { if (it.vote > 0) pro.push(it.name); else if (it.vote < 0) con.push(it.name); }
  const base = `Thiên hướng ${TF_LABEL[tf]}: ${bias} (điểm ${a.score > 0 ? '+' : ''}${a.score}/100). Ủng hộ TĂNG: ${pro.join(', ') || 'không'}. Ủng hộ GIẢM: ${con.join(', ') || 'không'}.`;
  if (!setup) return `${base} Chưa nghiêng rõ một phía: chờ phá vỡ theo hai kịch bản.`;
  return `${base} Kế hoạch ${setup.direction === 'BUY' ? 'MUA' : 'BÁN'} tại vùng hội tụ ${setup.confluence.join(' + ')} (${fmt(setup.entryZone.from)} – ${fmt(setup.entryZone.to)}).`;
}

module.exports = { analyze, analyzeBars, buildSetup, biasLabel, planFor, fetchRows, SYMBOLS, HTF, BAR_MS };
