// Các chiến lược kinh điển, tham số đặt sẵn theo chuẩn phổ biến (không tối ưu).
const L = require('./lib');

function prepare(bars) {
  const C = bars.map(b => b.c);
  const h4 = L.resample(bars, 4), d1 = L.daily(bars);
  const C4 = h4.map(b => b.c), Cd = d1.map(b => b.c);
  const x = {
    bars, h4, d1,
    ema20: L.ema(C, 20), ema50: L.ema(C, 50), rsi: L.rsi(C), atr: L.atr(bars), adx: L.adx(bars),
    bbM: L.sma(C, 20), bbS: L.stdev(C, 20),
    e50_4: L.ema(C4, 50), e200_4: L.ema(C4, 200), atr4: L.atr(h4), adx4: L.adx(h4),
    e50_d: L.ema(Cd, 50), e200_d: L.ema(Cd, 200), atrD: L.atr(d1),
    map4: L.closedIndexMap(bars, h4), mapD: L.closedIndexMap(bars, d1),
  };
  return x;
}

// xu hướng khung 4H (đã đóng): 1 tăng, -1 giảm, 0 không rõ
function trend4(x, i) {
  const j = x.map4[i]; if (j < 200) return 0;
  const c = x.h4[j].c;
  if (c > x.e200_4[j] && x.e50_4[j] > x.e200_4[j]) return 1;
  if (c < x.e200_4[j] && x.e50_4[j] < x.e200_4[j]) return -1;
  return 0;
}
function trendD(x, i) {
  const j = x.mapD[i]; if (j < 200) return 0;
  const c = x.d1[j].c;
  if (c > x.e200_d[j] && x.e50_d[j] > x.e200_d[j]) return 1;
  if (c < x.e200_d[j] && x.e50_d[j] < x.e200_d[j]) return -1;
  return 0;
}

const S = {};

// 1) Hồi về trong xu hướng: xu hướng 4H rõ, RSI 1H hồi về dưới 40 rồi quay lên → vào theo xu hướng.
S.pullback = (x, { slAtr = 1.5, tpAtr = 3, maxBars = 48 } = {}) => function* () {
  const { bars, rsi, atr } = x;
  for (let i = 250; i < bars.length - 1; i++) {
    const tr = trend4(x, i); if (!tr) continue;
    const up = tr === 1 && rsi[i - 1] < 40 && rsi[i] >= 40;
    const dn = tr === -1 && rsi[i - 1] > 60 && rsi[i] <= 60;
    if (!up && !dn) continue;
    const e = bars[i].c, a = atr[i];
    yield { i, dir: tr, sl: e - tr * slAtr * a, tp: e + tr * tpAtr * a, maxBars };
  }
};

// 2) Phá vỡ kênh Donchian 4H (kiểu Turtle), dừng lỗ 2 ATR, thoát theo đáy/đỉnh 10 nến 4H.
S.donchian = (x, { n = 20, exitN = 10, slAtr = 2, maxBars = 24 * 20 } = {}) => function* () {
  const { bars, h4, atr4, map4 } = x;
  const H = h4.map(b => b.h), Lw = h4.map(b => b.l);
  let lastJ = -1;
  for (let i = 300; i < bars.length - 1; i++) {
    const j = map4[i]; if (j === lastJ || j < n + 1) continue;
    if (h4[j].last !== i) continue; // chỉ xét khi nến 4H vừa đóng
    lastJ = j;
    const c = h4[j].c, up = c > L.highest(H, n, j - 1), dn = c < L.lowest(Lw, n, j - 1);
    if (!up && !dn) continue;
    const dir = up ? 1 : -1, a = atr4[j];
    const trail = (k, d) => { const jj = map4[k]; if (jj <= j || h4[jj].last !== k) return null; return d === 1 ? L.lowest(Lw, exitN, jj) : L.highest(H, exitN, jj); };
    yield { i, dir, sl: c - dir * slAtr * a, tp: null, maxBars, trail };
  }
};

// 3) Đà tăng/giảm theo ngày: giữ theo chiều lợi nhuận 20 ngày khi xu hướng ngày đồng thuận.
S.dailyMomentum = (x, { look = 20, slAtr = 2.5, maxBars = 24 * 10 } = {}) => function* () {
  const { bars, d1, atrD, mapD } = x;
  let lastJ = -1;
  for (let i = 300; i < bars.length - 1; i++) {
    const j = mapD[i]; if (j === lastJ || j < 210 || d1[j].last !== i) continue;
    lastJ = j;
    const ret = d1[j].c / d1[j - look].c - 1, tr = trendD(x, i);
    const dir = ret > 0 && tr === 1 ? 1 : ret < 0 && tr === -1 ? -1 : 0;
    if (!dir) continue;
    const a = atrD[j];
    yield { i, dir, sl: d1[j].c - dir * slAtr * a, tp: null, maxBars, trail: null };
  }
};

// 4) Đảo chiều trong biên độ: ADX thấp, giá đâm thủng dải Bollinger rồi đóng lại vào trong → về giữa.
S.meanRevert = (x, { slAtr = 1.5, maxBars = 24 } = {}) => function* () {
  const { bars, adx, bbM, bbS, atr, rsi } = x;
  for (let i = 250; i < bars.length - 1; i++) {
    if (!(adx[i] < 20) || trend4(x, i) !== 0) continue;
    const lo = bbM[i] - 2 * bbS[i], hi = bbM[i] + 2 * bbS[i];
    const c = bars[i].c, a = atr[i];
    if (bars[i - 1].c < bbM[i - 1] - 2 * bbS[i - 1] && c > lo && rsi[i] < 40) yield { i, dir: 1, sl: Math.min(bars[i].l, bars[i - 1].l) - 0.5 * a, tp: bbM[i], maxBars };
    else if (bars[i - 1].c > bbM[i - 1] + 2 * bbS[i - 1] && c < hi && rsi[i] > 60) yield { i, dir: -1, sl: Math.max(bars[i].h, bars[i - 1].h) + 0.5 * a, tp: bbM[i], maxBars };
  }
};

// 5) Phá vỡ biên phiên Á khi vào phiên London (07–12 UTC) theo xu hướng 4H.
S.london = (x, { maxBars = 10 } = {}) => function* () {
  const { bars, atr } = x;
  let day = null, hi = -Infinity, lo = Infinity, done = false;
  for (let i = 250; i < bars.length - 1; i++) {
    const d = new Date(bars[i].t), h = d.getUTCHours(), key = d.toISOString().slice(0, 10);
    if (key !== day) { day = key; hi = -Infinity; lo = Infinity; done = false; }
    if (h < 7) { hi = Math.max(hi, bars[i].h); lo = Math.min(lo, bars[i].l); continue; }
    if (done || h > 11 || !isFinite(hi)) continue;
    const tr = trend4(x, i), c = bars[i].c, range = hi - lo;
    if (range < 0.5 * atr[i] || range > 4 * atr[i]) continue;
    if (tr === 1 && c > hi) { done = true; yield { i, dir: 1, sl: lo + range * 0.5, tp: c + range, maxBars }; }
    else if (tr === -1 && c < lo) { done = true; yield { i, dir: -1, sl: hi - range * 0.5, tp: c - range, maxBars }; }
  }
};

module.exports = { prepare, S, trend4, trendD };
