// Thư viện nghiên cứu: nến giờ vàng, chỉ báo, mô phỏng lệnh, thống kê.
const fs = require('fs');
const path = require('path');

const goldOpen = t => { const d = new Date(t), day = d.getUTCDay(), h = d.getUTCHours(); return !(day === 6 || (day === 5 && h >= 21) || (day === 0 && h < 22)); };

function loadHourly() {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'PAXG_1h.json')));
  return raw.filter(k => goldOpen(k[0])).map(k => ({ t: k[0], o: k[1], h: k[2], l: k[3], c: k[4] }));
}

// gộp nến giờ thành khung lớn; trả về mảng nến + chỉ số nến giờ cuối cùng của mỗi nến lớn
function resample(bars, hours) {
  const out = [];
  let cur = null;
  bars.forEach((b, i) => {
    const key = Math.floor(b.t / (hours * 3600000));
    if (!cur || cur.key !== key) { if (cur) out.push(cur); cur = { key, t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, last: i }; }
    else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; cur.last = i; }
  });
  if (cur) out.push(cur);
  return out;
}
// ngày giao dịch vàng đổi lúc 22:00 UTC
function daily(bars) {
  const out = []; let cur = null;
  bars.forEach((b, i) => {
    const key = Math.floor((b.t + 2 * 3600000) / 86400000);
    if (!cur || cur.key !== key) { if (cur) out.push(cur); cur = { key, t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, last: i }; }
    else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; cur.last = i; }
  });
  if (cur) out.push(cur);
  return out;
}

const ema = (v, p) => { const k = 2 / (p + 1); const o = []; v.forEach((x, i) => o.push(i ? x * k + o[i - 1] * (1 - k) : x)); return o; };
const rma = (v, p) => { const o = []; let s = 0; v.forEach((x, i) => { if (i < p) { s += x; o.push(s / (i + 1)); } else o.push((o[i - 1] * (p - 1) + x) / p); }); return o; };
function rsi(c, p = 14) { const g = c.map((x, i) => (i ? Math.max(x - c[i - 1], 0) : 0)), l = c.map((x, i) => (i ? Math.max(c[i - 1] - x, 0) : 0)); const ag = rma(g, p), al = rma(l, p); return ag.map((a, i) => (al[i] === 0 ? 100 : 100 - 100 / (1 + a / al[i]))); }
function atr(b, p = 14) { return rma(b.map((x, i) => (i ? Math.max(x.h - x.l, Math.abs(x.h - b[i - 1].c), Math.abs(x.l - b[i - 1].c)) : x.h - x.l)), p); }
function adx(b, p = 14) {
  const tr = b.map((x, i) => (i ? Math.max(x.h - x.l, Math.abs(x.h - b[i - 1].c), Math.abs(x.l - b[i - 1].c)) : x.h - x.l));
  const pd = b.map((x, i) => { if (!i) return 0; const u = x.h - b[i - 1].h, d = b[i - 1].l - x.l; return u > d && u > 0 ? u : 0; });
  const md = b.map((x, i) => { if (!i) return 0; const u = x.h - b[i - 1].h, d = b[i - 1].l - x.l; return d > u && d > 0 ? d : 0; });
  const a = rma(tr, p), P = rma(pd, p), M = rma(md, p);
  const dx = a.map((v, i) => { const pi = v ? 100 * P[i] / v : 0, mi = v ? 100 * M[i] / v : 0; return pi + mi ? 100 * Math.abs(pi - mi) / (pi + mi) : 0; });
  return rma(dx, p);
}
function sma(v, p) { const o = []; let s = 0; v.forEach((x, i) => { s += x; if (i >= p) s -= v[i - p]; o.push(i >= p - 1 ? s / p : NaN); }); return o; }
function stdev(v, p) { const m = sma(v, p); return v.map((_, i) => { if (i < p - 1) return NaN; let s = 0; for (let j = i - p + 1; j <= i; j++) s += (v[j] - m[i]) ** 2; return Math.sqrt(s / p); }); }
const highest = (v, p, i) => { let m = -Infinity; for (let j = i - p + 1; j <= i; j++) m = Math.max(m, v[j]); return m; };
const lowest = (v, p, i) => { let m = Infinity; for (let j = i - p + 1; j <= i; j++) m = Math.min(m, v[j]); return m; };

// tìm chỉ số nến khung lớn ĐÃ ĐÓNG tại thời điểm nến giờ i đóng (không nhìn trước)
function closedIndexMap(bars, htf) {
  const map = new Array(bars.length).fill(-1);
  let j = -1;
  for (let i = 0; i < bars.length; i++) { while (j + 1 < htf.length && htf[j + 1].last <= i) j++; map[i] = j; }
  return map;
}

/*
 Mô phỏng: tín hiệu tạo ra khi nến giờ i đóng → vào lệnh giá mở nến i+1 (lệnh thị trường).
 sig = { i, dir: 1|-1, sl, tp, maxBars, trail? (fn(j) → giá dừng mới) }
 Cùng một nến chạm cả SL và TP → tính SL. Phí tính theo bp trên giá vào.
*/
function simulate(bars, sig, costBp) {
  const e = sig.i + 1;
  if (e >= bars.length) return null;
  const entry = bars[e].o;
  const dir = sig.dir;
  const risk = Math.abs(entry - sig.sl);
  if (!(risk > 0) || (dir === 1 ? sig.sl >= entry : sig.sl <= entry)) return null;
  let stop = sig.sl;
  const cost = entry * costBp / 10000;
  for (let j = e; j < bars.length && j <= e + sig.maxBars; j++) {
    const b = bars[j];
    if (dir === 1 ? b.l <= stop : b.h >= stop) return { r: ((stop - entry) * dir - cost) / risk, exit: j, entry, risk };
    if (sig.tp && (dir === 1 ? b.h >= sig.tp : b.l <= sig.tp)) return { r: ((sig.tp - entry) * dir - cost) / risk, exit: j, entry, risk };
    if (sig.trail) { const s = sig.trail(j, dir); if (s !== null && (dir === 1 ? s > stop : s < stop)) stop = s; }
  }
  const j = Math.min(e + sig.maxBars, bars.length - 1);
  return { r: ((bars[j].c - entry) * dir - cost) / risk, exit: j, entry, risk };
}

function runStrategy(bars, signalsFn, costBp) {
  const trades = [];
  let busy = -1;
  for (const s of signalsFn()) {
    if (s.i <= busy) continue;
    const r = simulate(bars, s, costBp);
    if (!r) continue;
    trades.push({ ...r, t: bars[s.i].t, dir: s.dir });
    busy = r.exit;
  }
  return trades;
}

function stats(tr, seed = 9) {
  const n = tr.length;
  if (!n) return { n: 0 };
  const rs = tr.map(x => x.r);
  const sum = rs.reduce((a, b) => a + b, 0);
  const win = rs.filter(r => r > 0);
  const loss = -rs.filter(r => r < 0).reduce((a, b) => a + b, 0);
  let eq = 0, pk = 0, dd = 0;
  for (const r of rs) { eq += r; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); }
  // bootstrap theo tháng
  const g = {}; tr.forEach(x => (g[new Date(x.t).toISOString().slice(0, 7)] ||= []).push(x.r));
  const M = Object.values(g); let s = seed; const rnd = () => (s = s * 48271 % 2147483647) / 2147483647;
  const ms = [];
  for (let b = 0; b < 2000; b++) { let a = 0, c = 0; for (let i = 0; i < M.length; i++) { const m = M[Math.floor(rnd() * M.length)]; for (const r of m) { a += r; c++; } } ms.push(a / c); }
  ms.sort((a, b) => a - b);
  const years = (tr[n - 1].t - tr[0].t) / (365.25 * 86400000) || 1;
  return { n, 'lệnh/năm': Math.round(n / years), win: +(100 * win.length / n).toFixed(1), expR: +(sum / n).toFixed(3), 'KTC95': `${ms[50].toFixed(3)}…${ms[1949].toFixed(3)}`, totalR: +sum.toFixed(1), PF: +(win.reduce((a, b) => a + b, 0) / (loss || 1e-9)).toFixed(2), maxDD: +dd.toFixed(1) };
}

module.exports = { loadHourly, resample, daily, ema, rma, rsi, atr, adx, sma, stdev, highest, lowest, closedIndexMap, simulate, runStrategy, stats };
