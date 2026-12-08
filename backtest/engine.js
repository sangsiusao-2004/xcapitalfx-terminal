const fs = require('fs');
const vm = require('vm');

// ---------- nạp đúng mã thuật toán của dự án ----------
function loadAlgo() {
  const src = fs.readFileSync(require('path').join(__dirname, '..', 'backend', 'services', 'aiService.js'), 'utf8');
  const ctx = { require: () => ({ CONFIG: {} }), module: { exports: {} }, console };
  vm.createContext(ctx);
  vm.runInContext(src + '\n;this.__x = { analyzeMarketContext, applyMultiTimeframeFilter, ema, rsi, atr };', ctx);
  return ctx.__x;
}

// ---------- chỉ báo kiểu TradingView ----------
const last = a => a[a.length - 1];
function emaArr(v, p) { const k = 2 / (p + 1); const o = new Array(v.length); let e = v[0]; for (let i = 0; i < v.length; i++) { e = i ? v[i] * k + e * (1 - k) : v[0]; o[i] = e; } return o; }
function rmaArr(v, p) { const o = new Array(v.length); let s = 0, e = 0; for (let i = 0; i < v.length; i++) { if (i < p) { s += v[i]; e = s / (i + 1); } else e = (e * (p - 1) + v[i]) / p; o[i] = e; } return o; }
function sma(v, p, end = v.length) { let s = 0; for (let i = end - p; i < end; i++) s += v[i]; return s / p; }
function wma(v, p, end) { let s = 0, w = 0; for (let i = 0; i < p; i++) { s += v[end - p + i] * (i + 1); w += i + 1; } return s / w; }
const hi = (v, p, end) => { let m = -Infinity; for (let i = end - p; i < end; i++) if (v[i] > m) m = v[i]; return m; };
const lo = (v, p, end) => { let m = Infinity; for (let i = end - p; i < end; i++) if (v[i] < m) m = v[i]; return m; };

function technicals(bars) {
  const n = bars.length;
  const H = bars.map(b => b[2]), L = bars.map(b => b[3]), C = bars.map(b => b[4]), V = bars.map(b => b[5]);
  const c = C[n - 1];
  const e = {}; for (const p of [10, 13, 20, 30, 50, 100, 200, 12, 26]) e[p] = emaArr(C, p);
  const gains = C.map((x, i) => (i ? Math.max(x - C[i - 1], 0) : 0));
  const losses = C.map((x, i) => (i ? Math.max(C[i - 1] - x, 0) : 0));
  const ag = rmaArr(gains, 14), al = rmaArr(losses, 14);
  const rsiA = ag.map((g, i) => (al[i] === 0 ? 100 : 100 - 100 / (1 + g / al[i])));
  const macdA = e[12].map((x, i) => x - e[26][i]);
  const sigA = emaArr(macdA, 9);
  const tr = H.map((h, i) => (i ? Math.max(h - L[i], Math.abs(h - C[i - 1]), Math.abs(L[i] - C[i - 1])) : h - L[i]));
  const pdm = H.map((h, i) => { if (!i) return 0; const up = h - H[i - 1], dn = L[i - 1] - L[i]; return up > dn && up > 0 ? up : 0; });
  const mdm = H.map((h, i) => { if (!i) return 0; const up = h - H[i - 1], dn = L[i - 1] - L[i]; return dn > up && dn > 0 ? dn : 0; });
  const atrA = rmaArr(tr, 14), pS = rmaArr(pdm, 14), mS = rmaArr(mdm, 14);
  const pdi = pS.map((x, i) => (atrA[i] ? 100 * x / atrA[i] : 0));
  const mdi = mS.map((x, i) => (atrA[i] ? 100 * x / atrA[i] : 0));
  const dx = pdi.map((p, i) => (p + mdi[i] ? 100 * Math.abs(p - mdi[i]) / (p + mdi[i]) : 0));
  const adxA = rmaArr(dx, 14);

  // nhóm đường trung bình
  const ma = [];
  const vote = x => (x < c ? 1 : x > c ? -1 : 0);
  for (const p of [10, 20, 30, 50, 100, 200]) { ma.push(vote(last(e[p]))); ma.push(vote(sma(C, p))); }
  let pv = 0, vv = 0; for (let i = n - 20; i < n; i++) { pv += C[i] * V[i]; vv += V[i]; }
  ma.push(vv ? vote(pv / vv) : 0);
  const hmaRaw = []; for (let end = n - 2; end <= n; end++) hmaRaw.push(2 * wma(C, 4, end) - wma(C, 9, end));
  ma.push(vote(wma(hmaRaw, 3, 3)));
  const conv = (hi(H, 9, n) + lo(L, 9, n)) / 2, base = (hi(H, 26, n) + lo(L, 26, n)) / 2;
  const leadA = (conv + base) / 2, leadB = (hi(H, 52, n) + lo(L, 52, n)) / 2;
  ma.push(leadA > leadB && base > leadA && conv > base && c > conv ? 1 : leadA < leadB && base < leadA && conv < base && c < conv ? -1 : 0);

  // nhóm dao động
  const up = c > last(e[50]), down = c < last(e[50]);
  const osc = [];
  const r = rsiA[n - 1], rp = rsiA[n - 2];
  osc.push(r < 30 && r > rp ? 1 : r > 70 && r < rp ? -1 : 0);
  const rawK = []; for (let end = n - 6; end <= n; end++) { const h = hi(H, 14, end), l = lo(L, 14, end); rawK.push(h > l ? 100 * (C[end - 1] - l) / (h - l) : 50); }
  const kS = [3, 4, 5, 6, 7].map(end => sma(rawK, 3, end));
  const K = last(kS), D = sma(kS, 3);
  osc.push(K < 20 && D < 20 && K > D ? 1 : K > 80 && D > 80 && K < D ? -1 : 0);
  const cci = end => { const tp = []; for (let i = end - 20; i < end; i++) tp.push((H[i] + L[i] + C[i]) / 3); const m = tp.reduce((a, b) => a + b, 0) / 20; const md = tp.reduce((a, b) => a + Math.abs(b - m), 0) / 20; return md ? (tp[19] - m) / (0.015 * md) : 0; };
  const cc = cci(n), ccp = cci(n - 1);
  osc.push(cc < -100 && cc > ccp ? 1 : cc > 100 && cc < ccp ? -1 : 0);
  const adx = adxA[n - 1];
  osc.push(adx > 20 && pdi[n - 2] < mdi[n - 2] && pdi[n - 1] > mdi[n - 1] ? 1 : adx > 20 && pdi[n - 2] > mdi[n - 2] && pdi[n - 1] < mdi[n - 1] ? -1 : 0);
  const hl2 = H.map((h, i) => (h + L[i]) / 2);
  const ao = end => sma(hl2, 5, end) - sma(hl2, 34, end);
  const a0 = ao(n), a1 = ao(n - 1), a2 = ao(n - 2);
  osc.push((a0 > 0 && a1 < 0) || (a0 > 0 && a0 > a1 && a1 < a2) ? 1 : (a0 < 0 && a1 > 0) || (a0 < 0 && a0 < a1 && a1 > a2) ? -1 : 0);
  const mom = c - C[n - 11], momp = C[n - 2] - C[n - 12];
  osc.push(mom > momp ? 1 : mom < momp ? -1 : 0);
  osc.push(last(macdA) > last(sigA) ? 1 : last(macdA) < last(sigA) ? -1 : 0);
  const srRaw = []; for (let end = n - 4; end <= n; end++) { const h = hi(rsiA, 14, end), l = lo(rsiA, 14, end); srRaw.push(h > l ? 100 * (rsiA[end - 1] - l) / (h - l) : 50); }
  const srk = [3, 4, 5].map(end => sma(srRaw, 3, end)); const sK = last(srk), sD = sma(srk, 3);
  osc.push(down && sK < 20 && sD < 20 && sK > sD ? 1 : up && sK > 80 && sD > 80 && sK < sD ? -1 : 0);
  const wr = end => { const h = hi(H, 14, end), l = lo(L, 14, end); return h > l ? -100 * (h - C[end - 1]) / (h - l) : -50; };
  osc.push(wr(n) < -80 && wr(n) > wr(n - 1) ? 1 : wr(n) > -20 && wr(n) < wr(n - 1) ? -1 : 0);
  const bull = H[n - 1] - e[13][n - 1], bear = L[n - 1] - e[13][n - 1], bullP = H[n - 2] - e[13][n - 2], bearP = L[n - 2] - e[13][n - 2];
  osc.push(up && bear < 0 && bear > bearP ? 1 : down && bull > 0 && bull < bullP ? -1 : 0);
  const uoAvg = p => { let bp = 0, t = 0; for (let i = n - p; i < n; i++) { const m = Math.min(L[i], C[i - 1]); bp += C[i] - m; t += Math.max(H[i], C[i - 1]) - m; } return t ? bp / t : 0.5; };
  const uo = 100 * (4 * uoAvg(7) + 2 * uoAvg(14) + uoAvg(28)) / 7;
  osc.push(uo > 70 ? 1 : uo < 30 ? -1 : 0);

  const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
  const recommendMa = avg(ma), recommendOther = avg(osc);
  return {
    close: c, rsi: r, macd: last(macdA), macdSignal: last(sigA),
    ema20: last(e[20]), ema50: last(e[50]), ema200: last(e[200]), adx,
    recommendMa, recommendOther, recommendAll: (recommendMa + recommendOther) / 2,
  };
}

// ---------- gộp nến ----------
const TF = { '5m': 300000, '15m': 900000, '1h': 3600000 };
function makeAgg(ms) {
  const done = []; let cur = null;
  return {
    add(k) {
      const start = Math.floor(k[0] / ms) * ms;
      if (!cur || cur[0] !== start) { if (cur) done.push(cur); cur = [start, k[1], k[2], k[3], k[4], k[5]]; if (done.length > 1200) done.splice(0, 400); }
      else { cur[2] = Math.max(cur[2], k[2]); cur[3] = Math.min(cur[3], k[3]); cur[4] = k[4]; cur[5] += k[5]; }
    },
    window(n) { const w = done.slice(-(n - 1)); w.push(cur); return w; },
    size() { return done.length; },
  };
}

// Vàng spot nghỉ từ thứ 6 21:00 UTC đến chủ nhật 22:00 UTC.
const goldOpen = t => { const d = new Date(t), day = d.getUTCDay(), h = d.getUTCHours(); return !(day === 6 || (day === 5 && h >= 21) || (day === 0 && h < 22)); };

module.exports = { loadAlgo, technicals, makeAgg, TF, goldOpen };
