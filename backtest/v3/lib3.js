// Thư viện nghiên cứu v3: nến 1 phút, gộp khung, chỉ báo, thực thi TP/SL cố định theo USD.
const fs = require('fs');

// Giờ vàng nghỉ: thứ 6 từ 21:00 UTC tới chủ nhật 22:00 UTC.
const goldOpen = t => { const d = new Date(t), day = d.getUTCDay(), h = d.getUTCHours(); return !(day === 6 || (day === 5 && h >= 21) || (day === 0 && h < 22)); };

function loadMinutes(file) {
  const raw = JSON.parse(fs.readFileSync(file));
  const rows = raw.filter(k => goldOpen(k[0]));
  const n = rows.length;
  const m = { n, t: new Float64Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) };
  rows.forEach((k, i) => { m.t[i] = k[0]; m.o[i] = +k[1]; m.h[i] = +k[2]; m.l[i] = +k[3]; m.c[i] = +k[4]; m.v[i] = +k[5] || 0; });
  return m;
}

// Gộp nến 1 phút thành khung `min` phút. last = chỉ số phút cuối của nến (nến đóng tại phút đó).
function resample(m, min) {
  const out = []; let cur = null; const ms = min * 60000;
  for (let i = 0; i < m.n; i++) {
    const key = Math.floor(m.t[i] / ms);
    if (!cur || cur.key !== key) {
      if (cur) out.push(cur);
      cur = { key, t: key * ms, o: m.o[i], h: m.h[i], l: m.l[i], c: m.c[i], v: m.v[i], first: i, last: i };
    } else { cur.h = Math.max(cur.h, m.h[i]); cur.l = Math.min(cur.l, m.l[i]); cur.c = m.c[i]; cur.v += m.v[i]; cur.last = i; }
  }
  if (cur) out.push(cur);
  // bỏ nến cuối có thể chưa đủ
  return out;
}

const ema = (v, p) => { const k = 2 / (p + 1); const o = new Array(v.length); v.forEach((x, i) => { o[i] = i ? x * k + o[i - 1] * (1 - k) : x; }); return o; };
const rma = (v, p) => { const o = new Array(v.length); let s = 0; v.forEach((x, i) => { if (i < p) { s += x; o[i] = s / (i + 1); } else o[i] = (o[i - 1] * (p - 1) + x) / p; }); return o; };
const sma = (v, p) => { const o = new Array(v.length); let s = 0; v.forEach((x, i) => { s += x; if (i >= p) s -= v[i - p]; o[i] = i >= p - 1 ? s / p : NaN; }); return o; };
function stdev(v, p) { const m = sma(v, p); return v.map((_, i) => { if (i < p - 1) return NaN; let s = 0; for (let j = i - p + 1; j <= i; j++) s += (v[j] - m[i]) ** 2; return Math.sqrt(s / p); }); }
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

// Với mỗi nến khung nhỏ, chỉ số nến khung lớn ĐÃ ĐÓNG (không nhìn trước).
function closedMap(small, big) {
  const map = new Int32Array(small.length).fill(-1); let j = -1;
  for (let i = 0; i < small.length; i++) { while (j + 1 < big.length && big[j + 1].last <= small[i].last) j++; map[i] = j; }
  return map;
}

function buildContext(m1) {
  const m5 = resample(m1, 5), m15 = resample(m1, 15), h1 = resample(m1, 60);
  const withInd = bars => { const c = bars.map(b => b.c); return { bars, c, ema20: ema(c, 20), ema50: ema(c, 50), ema200: ema(c, 200), rsi14: rsi(c, 14), rsi2: rsi(c, 2), atr14: atr(bars, 14), adx14: adx(bars, 14), sma200: sma(c, 200), sma20: sma(c, 20), sd20: stdev(c, 20) }; };
  const ctx = { m1, m5: withInd(m5), m15: withInd(m15), h1: withInd(h1) };
  ctx.m5toH1 = closedMap(m5, h1); ctx.m15toH1 = closedMap(m15, h1);
  return ctx;
}

// Thực thi tuần tự (không chồng lệnh). sig = { at: chỉ số phút nến tín hiệu đóng, dir: 1|-1 }.
function execute(m, sigs, { tp, sl, cost, maxHoldMin }) {
  const trades = []; let busyUntil = -1;
  const sorted = [...sigs].sort((a, b) => a.at - b.at);
  for (const s of sorted) {
    const e = s.at + 1;
    if (e >= m.n || s.at <= busyUntil) continue;
    // khoảng trống thời gian (cuối tuần/mất dữ liệu): bỏ
    if (m.t[e] - m.t[s.at] > 5 * 60000) continue;
    const entry = m.o[e], dir = s.dir;
    const tpPx = entry + dir * tp, slPx = entry - dir * sl;
    let res = null, j = e;
    const endT = m.t[e] + maxHoldMin * 60000;
    for (; j < m.n && m.t[j] <= endT; j++) {
      const hitSl = dir === 1 ? m.l[j] <= slPx : m.h[j] >= slPx;
      const hitTp = dir === 1 ? m.h[j] >= tpPx : m.l[j] <= tpPx;
      if (hitSl) { res = -sl; break; }
      if (hitTp) { res = tp; break; }
    }
    if (res === null) { j = Math.min(j, m.n - 1); res = (m.c[j] - entry) * dir; }
    trades.push({ t: m.t[e], dir, pnl: res - cost, mins: Math.round((m.t[j] - m.t[e]) / 60000) });
    busyUntil = j;
  }
  return trades;
}

function summary(tr, sl, seed = 7) {
  const n = tr.length; if (!n) return { n: 0 };
  const p = tr.map(x => x.pnl);
  const sum = p.reduce((a, b) => a + b, 0);
  const wins = p.filter(x => x > 0).length;
  let eq = 0, pk = 0, dd = 0; for (const x of p) { eq += x; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); }
  const g = {}; tr.forEach(x => (g[new Date(x.t).toISOString().slice(0, 7)] ||= []).push(x.pnl));
  const M = Object.values(g); let s = seed; const rnd = () => (s = s * 48271 % 2147483647) / 2147483647;
  const ms = []; for (let b = 0; b < 1000; b++) { let a = 0, c = 0; for (let i = 0; i < M.length; i++) { const mm = M[Math.floor(rnd() * M.length)]; for (const r of mm) { a += r; c++; } } ms.push(a / c); }
  ms.sort((a, b) => a - b);
  const holds = tr.map(x => x.mins).sort((a, b) => a - b);
  return { n, win: +(100 * wins / n).toFixed(1), exp: +(sum / n).toFixed(2), ci: `${ms[25].toFixed(2)}…${ms[974].toFixed(2)}`, ciLo: +ms[25].toFixed(2), total: +sum.toFixed(0), maxDD: +dd.toFixed(0), medianHoldMin: holds[Math.floor(n / 2)], expR: +(sum / n / sl).toFixed(3) };
}

module.exports = { goldOpen, loadMinutes, resample, ema, rma, sma, stdev, rsi, atr, adx, closedMap, buildContext, execute, summary };
