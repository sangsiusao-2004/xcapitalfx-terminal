// Bộ chỉ báo kỹ thuật mà trader chuyên nghiệp hay dùng. Hàm thuần, chỉ nhận mảng nến đã đóng
// [{t,o,h,l,c,v,tb}] (v = khối lượng, tb = khối lượng mua chủ động) — không gọi mạng, kiểm thử được.
const last = a => a[a.length - 1];

function sma(v, p) { const o = []; let s = 0; v.forEach((x, i) => { s += x; if (i >= p) s -= v[i - p]; o.push(i >= p - 1 ? s / p : NaN); }); return o; }
function ema(v, p) { const k = 2 / (p + 1); const o = []; v.forEach((x, i) => o.push(i ? x * k + o[i - 1] * (1 - k) : x)); return o; }
function rma(v, p) { const o = []; let s = 0; v.forEach((x, i) => { if (i < p) { s += x; o.push(s / (i + 1)); } else o.push((o[i - 1] * (p - 1) + x) / p); }); return o; }
function stdev(v, p) { const m = sma(v, p); return v.map((_, i) => { if (i < p - 1) return NaN; let s = 0; for (let j = i - p + 1; j <= i; j++) s += (v[j] - m[i]) ** 2; return Math.sqrt(s / p); }); }
const highest = (a, from, to) => { let m = -Infinity; for (let i = Math.max(0, from); i <= to; i++) m = Math.max(m, a[i]); return m; };
const lowest = (a, from, to) => { let m = Infinity; for (let i = Math.max(0, from); i <= to; i++) m = Math.min(m, a[i]); return m; };

function trueRange(b) { return b.map((x, i) => (i ? Math.max(x.h - x.l, Math.abs(x.h - b[i - 1].c), Math.abs(x.l - b[i - 1].c)) : x.h - x.l)); }
function atr(b, p = 14) { return rma(trueRange(b), p); }

function rsi(c, p = 14) {
  const g = c.map((x, i) => (i ? Math.max(x - c[i - 1], 0) : 0)); const l = c.map((x, i) => (i ? Math.max(c[i - 1] - x, 0) : 0));
  const ag = rma(g, p), al = rma(l, p);
  return ag.map((a, i) => (al[i] === 0 ? 100 : 100 - 100 / (1 + a / al[i])));
}

function macd(c, f = 12, s = 26, sig = 9) {
  const ef = ema(c, f), es = ema(c, s); const line = ef.map((x, i) => x - es[i]); const signal = ema(line, sig);
  return { line, signal, hist: line.map((x, i) => x - signal[i]) };
}

function stochRsi(c, p = 14, k = 3, d = 3) {
  const r = rsi(c, p);
  const raw = r.map((x, i) => { if (i < p * 2) return NaN; const hi = highest(r, i - p + 1, i), lo = lowest(r, i - p + 1, i); return hi === lo ? 50 : 100 * (x - lo) / (hi - lo); });
  const K = sma(raw.map(x => (Number.isFinite(x) ? x : 50)), k); const D = sma(K.map(x => (Number.isFinite(x) ? x : 50)), d);
  return { k: K, d: D };
}

function adx(b, p = 14) {
  const tr = trueRange(b);
  const pd = b.map((x, i) => { if (!i) return 0; const u = x.h - b[i - 1].h, dn = b[i - 1].l - x.l; return u > dn && u > 0 ? u : 0; });
  const md = b.map((x, i) => { if (!i) return 0; const u = x.h - b[i - 1].h, dn = b[i - 1].l - x.l; return dn > u && dn > 0 ? dn : 0; });
  const a = rma(tr, p), P = rma(pd, p), M = rma(md, p);
  const plus = a.map((v, i) => (v ? 100 * P[i] / v : 0)); const minus = a.map((v, i) => (v ? 100 * M[i] / v : 0));
  const dx = plus.map((v, i) => (v + minus[i] ? 100 * Math.abs(v - minus[i]) / (v + minus[i]) : 0));
  return { adx: rma(dx, p), plus, minus };
}

function bollinger(c, p = 20, mult = 2) {
  const mid = sma(c, p); const sd = stdev(c, p);
  const upper = mid.map((m, i) => m + mult * sd[i]); const lower = mid.map((m, i) => m - mult * sd[i]);
  const width = mid.map((m, i) => (m ? (upper[i] - lower[i]) / m : NaN));
  return { mid, upper, lower, width };
}

// Supertrend (ATR 10, hệ số 3): dir = 1 tăng, -1 giảm.
function supertrend(b, p = 10, mult = 3) {
  const a = atr(b, p); const dir = []; const line = [];
  let up = 0, dn = 0;
  b.forEach((x, i) => {
    const hl2 = (x.h + x.l) / 2; let bu = hl2 - mult * a[i]; let bd = hl2 + mult * a[i];
    if (i) { if (b[i - 1].c > up) bu = Math.max(bu, up); if (b[i - 1].c < dn) bd = Math.min(bd, dn); }
    let d = i ? dir[i - 1] : 1;
    if (i && d === -1 && x.c > dn) d = 1; else if (i && d === 1 && x.c < up) d = -1;
    up = bu; dn = bd; dir.push(d); line.push(d === 1 ? bu : bd);
  });
  return { dir, line };
}

// Ichimoku (9, 26, 52). Mây hiện tại = Span A/B tính từ 26 nến trước.
function ichimoku(b) {
  const H = b.map(x => x.h), L = b.map(x => x.l); const i = b.length - 1;
  const mid = (p, k) => (highest(H, k - p + 1, k) + lowest(L, k - p + 1, k)) / 2;
  const tenkan = mid(9, i), kijun = mid(26, i);
  const k0 = i - 26;
  const spanA = k0 >= 52 ? (mid(9, k0) + mid(26, k0)) / 2 : NaN;
  const spanB = k0 >= 52 ? mid(52, k0) : NaN;
  const prevTenkan = mid(9, i - 1), prevKijun = mid(26, i - 1);
  return { tenkan, kijun, spanA, spanB, cloudTop: Math.max(spanA, spanB), cloudBottom: Math.min(spanA, spanB), tkCross: Math.sign(tenkan - kijun) !== Math.sign(prevTenkan - prevKijun) ? Math.sign(tenkan - kijun) : 0 };
}

function obv(b) { const o = []; b.forEach((x, i) => o.push(i ? o[i - 1] + (x.c > b[i - 1].c ? x.v : x.c < b[i - 1].c ? -x.v : 0) : 0)); return o; }

// Hệ số góc hồi quy tuyến tính của n giá trị cuối (để biết OBV / delta đang đi lên hay xuống).
function slope(arr, n) {
  const ys = arr.slice(-n); const m = ys.length; if (m < 3) return 0;
  const mx = (m - 1) / 2; const my = ys.reduce((a, b) => a + b, 0) / m;
  let num = 0, den = 0; ys.forEach((y, x) => { num += (x - mx) * (y - my); den += (x - mx) ** 2; });
  return den ? num / den : 0;
}

// VWAP neo theo phiên: nến ≤ 1H neo theo ngày giao dịch (22:00 UTC), 4H neo theo tuần, 1D neo theo tháng.
function anchoredVwap(b, anchorKey) {
  let key = null, pv = 0, vv = 0; const out = [];
  b.forEach(x => {
    const k = anchorKey(x.t); if (k !== key) { key = k; pv = 0; vv = 0; }
    const tp = (x.h + x.l + x.c) / 3; const v = x.v || 0; pv += tp * v; vv += v; out.push(vv ? pv / vv : tp);
  });
  return out;
}

// Volume Profile: phân bổ khối lượng theo giá trên n nến gần nhất → POC (giá có khối lượng lớn nhất),
// vùng giá trị 70% (VAL – VAH).
function volumeProfile(b, n = 120, bins = 40) {
  const s = b.slice(-n); const hi = Math.max(...s.map(x => x.h)); const lo = Math.min(...s.map(x => x.l));
  if (!(hi > lo)) return null;
  const step = (hi - lo) / bins; const vol = new Array(bins).fill(0);
  s.forEach(x => {
    const from = Math.max(0, Math.floor((x.l - lo) / step)); const to = Math.min(bins - 1, Math.floor((x.h - lo) / step));
    const share = (x.v || 0) / (to - from + 1); for (let k = from; k <= to; k++) vol[k] += share;
  });
  const total = vol.reduce((a, c) => a + c, 0); if (!total) return null;
  const poc = vol.indexOf(Math.max(...vol));
  let a = poc, z = poc, acc = vol[poc];
  while (acc < total * 0.7 && (a > 0 || z < bins - 1)) {
    const left = a > 0 ? vol[a - 1] : -1; const right = z < bins - 1 ? vol[z + 1] : -1;
    if (right >= left) { z++; acc += vol[z]; } else { a--; acc += vol[a]; }
  }
  return { poc: lo + (poc + 0.5) * step, vah: lo + (z + 1) * step, val: lo + a * step, high: hi, low: lo };
}

// Đỉnh/đáy fractal (k nến hai bên), chỉ xác nhận khi đủ k nến bên phải.
function swings(b, k = 3) {
  const highs = [], lows = [];
  for (let i = k; i < b.length - k; i++) {
    let isH = true, isL = true;
    for (let j = i - k; j <= i + k; j++) { if (j === i) continue; if (b[j].h >= b[i].h) isH = false; if (b[j].l <= b[i].l) isL = false; }
    if (isH) highs.push({ i, price: b[i].h }); if (isL) lows.push({ i, price: b[i].l });
  }
  return { highs, lows };
}

// Phân kỳ RSI giữa hai đỉnh/đáy gần nhất (trong 60 nến): giá tạo đỉnh cao hơn mà RSI thấp hơn → phân kỳ giảm.
function rsiDivergence(b, r, sw) {
  const n = b.length;
  const H = sw.highs.filter(x => x.i > n - 60).slice(-2); const L = sw.lows.filter(x => x.i > n - 60).slice(-2);
  if (H.length === 2 && H[1].price > H[0].price && r[H[1].i] < r[H[0].i] - 2) return { type: 'bearish', text: `Phân kỳ GIẢM: giá đỉnh sau cao hơn (${H[1].price.toFixed(2)} > ${H[0].price.toFixed(2)}) nhưng RSI thấp hơn (${r[H[1].i].toFixed(1)} < ${r[H[0].i].toFixed(1)})` };
  if (L.length === 2 && L[1].price < L[0].price && r[L[1].i] > r[L[0].i] + 2) return { type: 'bullish', text: `Phân kỳ TĂNG: giá đáy sau thấp hơn (${L[1].price.toFixed(2)} < ${L[0].price.toFixed(2)}) nhưng RSI cao hơn (${r[L[1].i].toFixed(1)} > ${r[L[0].i].toFixed(1)})` };
  return null;
}

// Fibonacci của nhịp gần nhất (đỉnh–đáy fractal gần nhất).
function fibonacci(sw) {
  const h = last(sw.highs); const l = last(sw.lows);
  if (!h || !l) return null;
  const up = l.i < h.i;   // đáy trước, đỉnh sau → nhịp tăng; hồi về tìm mua
  const range = h.price - l.price; if (!(range > 0)) return null;
  const lv = r => (up ? h.price - r * range : l.price + r * range);
  return { direction: up ? 'up' : 'down', high: h.price, low: l.price, f382: lv(0.382), f500: lv(0.5), f618: lv(0.618), f786: lv(0.786) };
}

// Pivot cổ điển từ nến ngày đã đóng gần nhất.
function pivots(d) {
  if (!d) return null;
  const P = (d.h + d.l + d.c) / 3;
  return { P, R1: 2 * P - d.l, S1: 2 * P - d.h, R2: P + (d.h - d.l), S2: P - (d.h - d.l) };
}

// Mẫu nến trên nến đã đóng cuối cùng.
function candlePattern(b) {
  const x = b[b.length - 1], p = b[b.length - 2];
  const range = x.h - x.l; if (!(range > 0)) return null;
  const body = Math.abs(x.c - x.o); const upper = x.h - Math.max(x.o, x.c); const lower = Math.min(x.o, x.c) - x.l;
  const pBody = Math.abs(p.c - p.o);
  if (x.c > x.o && p.c < p.o && x.c >= p.o && x.o <= p.c && body > pBody) return { name: 'Nhấn chìm tăng (Bullish Engulfing)', bias: 1 };
  if (x.c < x.o && p.c > p.o && x.c <= p.o && x.o >= p.c && body > pBody) return { name: 'Nhấn chìm giảm (Bearish Engulfing)', bias: -1 };
  if (lower >= 2 * body && upper <= body && lower > 0.55 * range) return { name: 'Pin bar rút chân dưới (Hammer)', bias: 1 };
  if (upper >= 2 * body && lower <= body && upper > 0.55 * range) return { name: 'Pin bar râu trên (Shooting Star)', bias: -1 };
  if (x.h < p.h && x.l > p.l) return { name: 'Inside bar (nén giá, chờ phá vỡ)', bias: 0 };
  if (body < 0.1 * range) return { name: 'Doji (lưỡng lự)', bias: 0 };
  return null;
}

// Tỉ lệ phần trăm của giá trị cuối so với n giá trị trước đó (vd: độ rộng Bollinger đang thấp cỡ nào).
function percentile(arr, n = 120) { const s = arr.slice(-n).filter(Number.isFinite); const v = last(s); return s.length ? Math.round(100 * s.filter(x => x < v).length / s.length) : 50; }

module.exports = { sma, ema, rma, stdev, atr, rsi, macd, stochRsi, adx, bollinger, supertrend, ichimoku, obv, slope, anchoredVwap, volumeProfile, swings, rsiDivergence, fibonacci, pivots, candlePattern, percentile, highest, lowest, last };
