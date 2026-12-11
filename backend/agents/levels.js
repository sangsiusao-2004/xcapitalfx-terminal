// Tính mức giá giao dịch BẰNG CÔNG THỨC (không dùng AI): Entry / Stop Loss / Take Profit cho cả
// kịch bản MUA và BÁN, từ nến đã đóng. AI chỉ được chọn một trong các kế hoạch này (hoặc đứng ngoài),
// KHÔNG được sửa con số. Hàm thuần: chỉ nhận dữ liệu, không gọi mạng → kiểm thử được.
//
// Quy tắc (đơn vị ATR = ATR(14) của khung đang phân tích):
//  - Đỉnh/đáy cấu trúc: fractal 3 nến trái + 3 nến phải (chỉ dùng nến đã đóng, không nhìn trước).
//  - Hỗ trợ / kháng cự: gộp các đáy/đỉnh cách nhau < 0.35 ATR thành một vùng; vùng chạm nhiều lần mạnh hơn.
//  - Vùng vào lệnh:
//      * Có hỗ trợ (MUA) / kháng cự (BÁN) trong phạm vi 1.5 ATR → chờ hồi về vùng đó (lệnh giới hạn).
//      * Không có → vào quanh giá hiện tại (biên 0.2 ATR).
//  - Dừng lỗ: phía sau đỉnh/đáy cấu trúc gần nhất + đệm 0.3 ATR; ép trong khoảng 1.0 – 3.0 ATR từ
//    giữa vùng vào. Cấu trúc xa hơn 3 ATR → dùng 2 ATR (đánh dấu "structureTooWide").
//  - Chốt lời: TP1 = kháng cự/hỗ trợ kế tiếp nếu cách ≥ 1R (đặt trước vùng 0.1 ATR), nếu không = 1.5R;
//    TP2 = vùng kế tiếp nữa nếu ≥ TP1 + 0.5R, nếu không = 3R.
//  - Kế hoạch chỉ "hợp lệ" khi R:R tới TP1 ≥ 1.2.

const CFG = Object.freeze({
  fractal: 3, zoneMergeAtr: 0.35, entryReachAtr: 1.5, entryBandAtr: 0.2, zoneDepthAtr: 0.3,
  slBufferAtr: 0.3, minSlAtr: 1.0, maxSlAtr: 3.0, fallbackSlAtr: 2.0, tpFrontRunAtr: 0.1,
  minRR: 1.2, donchian: 20, validBars: { '5m': 4, '15m': 4, '30m': 4, '1h': 4, '4h': 2, '1d': 1 },
});
const BAR_MS = { '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '4h': 144e5, '1d': 864e5 };

const r2 = v => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

// ---------------------------------------------------------------- chỉ báo
function ema(values, p) { const k = 2 / (p + 1); const out = []; values.forEach((v, i) => out.push(i ? v * k + out[i - 1] * (1 - k) : v)); return out; }
function rma(values, p) { const out = []; let s = 0; values.forEach((v, i) => { if (i < p) { s += v; out.push(s / (i + 1)); } else out.push((out[i - 1] * (p - 1) + v) / p); }); return out; }
function trueRange(c) { return c.map((x, i) => (i ? Math.max(x.h - x.l, Math.abs(x.h - c[i - 1].c), Math.abs(x.l - c[i - 1].c)) : x.h - x.l)); }
function atr(c, p = 14) { return rma(trueRange(c), p); }
function rsi(closes, p = 14) {
  const g = closes.map((x, i) => (i ? Math.max(x - closes[i - 1], 0) : 0));
  const l = closes.map((x, i) => (i ? Math.max(closes[i - 1] - x, 0) : 0));
  const ag = rma(g, p), al = rma(l, p);
  return ag.map((a, i) => (al[i] === 0 ? 100 : 100 - 100 / (1 + a / al[i])));
}
function adx(c, p = 14) {
  const tr = trueRange(c);
  const pd = c.map((x, i) => { if (!i) return 0; const u = x.h - c[i - 1].h, d = c[i - 1].l - x.l; return u > d && u > 0 ? u : 0; });
  const md = c.map((x, i) => { if (!i) return 0; const u = x.h - c[i - 1].h, d = c[i - 1].l - x.l; return d > u && d > 0 ? d : 0; });
  const a = rma(tr, p), P = rma(pd, p), M = rma(md, p);
  const dx = a.map((v, i) => { const pi = v ? 100 * P[i] / v : 0, mi = v ? 100 * M[i] / v : 0; return pi + mi ? 100 * Math.abs(pi - mi) / (pi + mi) : 0; });
  return { adx: rma(dx, p), plusDi: a.map((v, i) => (v ? 100 * P[i] / v : 0)), minusDi: a.map((v, i) => (v ? 100 * M[i] / v : 0)) };
}

// ---------------------------------------------------------------- cấu trúc giá
// Đỉnh/đáy fractal: nến i cao (thấp) nhất trong k nến trái và k nến phải. Nến phải đều đã đóng.
function swings(c, k = CFG.fractal) {
  const highs = []; const lows = [];
  for (let i = k; i < c.length - k; i++) {
    let isH = true; let isL = true;
    for (let j = i - k; j <= i + k; j++) {
      if (j === i) continue;
      if (c[j].h >= c[i].h) isH = false;
      if (c[j].l <= c[i].l) isL = false;
    }
    if (isH) highs.push({ i, t: c[i].t, price: c[i].h });
    if (isL) lows.push({ i, t: c[i].t, price: c[i].l });
  }
  return { highs, lows };
}

// Gộp các mức gần nhau thành vùng; touches = số lần giá tạo đỉnh/đáy ở vùng đó.
function zones(points, tol) {
  const sorted = [...points].sort((a, b) => a.price - b.price);
  const out = [];
  for (const p of sorted) {
    const z = out[out.length - 1];
    if (z && p.price - z.hi <= tol) { z.hi = Math.max(z.hi, p.price); z.lo = Math.min(z.lo, p.price); z.touches++; z.lastT = Math.max(z.lastT, p.t); }
    else out.push({ lo: p.price, hi: p.price, touches: 1, lastT: p.t });
  }
  return out.map(z => ({ ...z, mid: (z.lo + z.hi) / 2 }));
}

// HH/HL = cấu trúc tăng; LH/LL = cấu trúc giảm; còn lại = lẫn lộn.
function marketStructure(sw) {
  const h = sw.highs.slice(-2); const l = sw.lows.slice(-2);
  if (h.length < 2 || l.length < 2) return 'chưa đủ dữ liệu';
  const hh = h[1].price > h[0].price; const hl = l[1].price > l[0].price;
  if (hh && hl) return 'TĂNG (đỉnh sau cao hơn, đáy sau cao hơn)';
  if (!hh && !hl) return 'GIẢM (đỉnh sau thấp hơn, đáy sau thấp hơn)';
  return 'LẪN LỘN (đi ngang/chuyển pha)';
}

function trendOf(closes) {
  const e50 = ema(closes, 50), e200 = ema(closes, 200);
  const i = closes.length - 1;
  if (e50[i] > e200[i] && closes[i] > e50[i]) return 'TĂNG';
  if (e50[i] < e200[i] && closes[i] < e50[i]) return 'GIẢM';
  return 'ĐI NGANG';
}

// ---------------------------------------------------------------- đặc trưng cho Agent đọc
function features(c, tf) {
  const closes = c.map(x => x.c);
  const i = c.length - 1;
  const a = atr(c), r = rsi(closes), d = adx(c), e20 = ema(closes, 20), e50 = ema(closes, 50), e200 = ema(closes, 200);
  const sw = swings(c);
  const last = c[i];
  const ch = c.slice(-CFG.donchian - 1, -1);
  const atrPct = a.slice(-100).filter(v => v < a[i]).length / Math.min(100, a.length); // ATR hiện tại cao hơn bao nhiêu % 100 nến gần
  return {
    timeframe: tf,
    lastClose: r2(last.c),
    lastCloseTime: new Date(last.t + (BAR_MS[tf] || 0)).toISOString(),
    trendEma: trendOf(closes),
    ema20: r2(e20[i]), ema50: r2(e50[i]), ema200: r2(e200[i]),
    rsi14: r2(r[i]), rsi14Prev: r2(r[i - 1]),
    adx14: r2(d.adx[i]), plusDi: r2(d.plusDi[i]), minusDi: r2(d.minusDi[i]),
    atr14: r2(a[i]), atrPercentile100: Math.round(atrPct * 100),
    structure: marketStructure(sw),
    lastSwingHigh: sw.highs.length ? r2(sw.highs[sw.highs.length - 1].price) : null,
    lastSwingLow: sw.lows.length ? r2(sw.lows[sw.lows.length - 1].price) : null,
    donchianHigh20: ch.length ? r2(Math.max(...ch.map(x => x.h))) : null,
    donchianLow20: ch.length ? r2(Math.min(...ch.map(x => x.l))) : null,
    last5: c.slice(-5).map(x => ({ o: r2(x.o), h: r2(x.h), l: r2(x.l), c: r2(x.c) })),
  };
}

// ---------------------------------------------------------------- kế hoạch MUA / BÁN
function buildPlan(dir, { price, atrV, supports, resistances, swingLows, swingHighs, tf, nowMs }) {
  const buy = dir === 'BUY';
  const s = buy ? 1 : -1;
  const reach = CFG.entryReachAtr * atrV;

  // 1) vùng vào lệnh
  const candidates = (buy ? supports : resistances)
    .filter(z => (buy ? z.hi <= price && price - z.hi <= reach : z.lo >= price && z.lo - price <= reach))
    .sort((a, b) => (buy ? b.hi - a.hi : a.lo - b.lo));
  let entryType; let from; let to; let anchor;
  if (candidates.length) {
    const z = candidates[0];
    entryType = 'pullback';
    anchor = buy ? z.lo : z.hi;
    // MUA: vùng ngay trên mép trên của hỗ trợ; BÁN: vùng ngay dưới mép dưới của kháng cự
    if (buy) { from = z.hi; to = Math.min(price, z.hi + CFG.zoneDepthAtr * atrV); }
    else { from = Math.max(price, z.lo - CFG.zoneDepthAtr * atrV); to = z.lo; }
  } else {
    entryType = 'market';
    anchor = null;
    from = buy ? price - CFG.entryBandAtr * atrV : price;
    to = buy ? price : price + CFG.entryBandAtr * atrV;
  }
  const lo = Math.min(from, to); const hi = Math.max(from, to);
  const entry = (lo + hi) / 2;

  // 2) dừng lỗ theo cấu trúc
  const structPts = (buy ? swingLows : swingHighs).map(p => p.price).filter(p => (buy ? p < lo : p > hi));
  const structRef = anchor ?? (structPts.length ? (buy ? Math.max(...structPts) : Math.min(...structPts)) : null);
  let stop = structRef !== null ? structRef - s * CFG.slBufferAtr * atrV : entry - s * CFG.fallbackSlAtr * atrV;
  let dist = Math.abs(entry - stop);
  let structureTooWide = false;
  if (dist < CFG.minSlAtr * atrV) { stop = entry - s * CFG.minSlAtr * atrV; dist = CFG.minSlAtr * atrV; }
  if (dist > CFG.maxSlAtr * atrV) { structureTooWide = true; stop = entry - s * CFG.fallbackSlAtr * atrV; dist = CFG.fallbackSlAtr * atrV; }
  const R = dist;

  // 3) chốt lời theo vùng cản kế tiếp
  const targets = (buy ? resistances : supports)
    .map(z => (buy ? z.lo - CFG.tpFrontRunAtr * atrV : z.hi + CFG.tpFrontRunAtr * atrV))
    .filter(p => (buy ? p > entry : p < entry))
    .sort((a, b) => (buy ? a - b : b - a));
  const t1 = targets.find(p => Math.abs(p - entry) >= R);
  const tp1 = t1 ?? entry + s * 1.5 * R;
  const t2 = targets.find(p => (buy ? p >= tp1 + 0.5 * R : p <= tp1 - 0.5 * R));
  // dự phòng 3R, nhưng luôn xa hơn TP1 ít nhất 1R (TP1 có thể là vùng cản nằm xa hơn 3R)
  const tp2 = t2 ?? (buy ? Math.max(entry + 3 * R, tp1 + R) : Math.min(entry - 3 * R, tp1 - R));
  const rr1 = Math.abs(tp1 - entry) / R;
  const rr2 = Math.abs(tp2 - entry) / R;

  const validBars = CFG.validBars[tf] || 2;
  const reasons = [];
  if (rr1 < CFG.minRR) reasons.push(`R:R tới TP1 chỉ ${rr1.toFixed(2)} (< ${CFG.minRR})`);
  if (structureTooWide) reasons.push('đỉnh/đáy cấu trúc quá xa (> 3 ATR), dùng dừng lỗ 2 ATR');
  return {
    id: buy ? 'PLAN_BUY' : 'PLAN_SELL',
    direction: dir,
    entryType,
    entryZone: { from: r2(lo), to: r2(hi) },
    entry: r2(entry),
    stopLoss: r2(stop),
    takeProfit: [r2(tp1), r2(tp2)],
    riskUsd: r2(R),
    riskPips: Math.round(R * 10),
    rr: [r2(rr1), r2(rr2)],
    tp1Source: t1 !== undefined ? 'vùng cản kế tiếp' : '1.5R (không có vùng cản phù hợp)',
    tp2Source: t2 !== undefined ? 'vùng cản kế tiếp' : 'max(3R, TP1 + 1R)',
    structureTooWide,
    valid: rr1 >= CFG.minRR,
    invalidReasons: reasons,
    validUntil: new Date(nowMs + validBars * (BAR_MS[tf] || 36e5)).toISOString(),
    invalidation: buy
      ? `Huỷ nếu một nến ${tf.toUpperCase()} đóng dưới ${r2(stop)} trước khi khớp, hoặc quá hạn chưa khớp.`
      : `Huỷ nếu một nến ${tf.toUpperCase()} đóng trên ${r2(stop)} trước khi khớp, hoặc quá hạn chưa khớp.`,
  };
}

/**
 * Tính toàn bộ mức giá kỹ thuật.
 * @param {object} p
 *  - candles: nến ĐÃ ĐÓNG của khung phân tích [{t,o,h,l,c}] (cũ → mới), tối thiểu 210 nến
 *  - htfCandles: nến đã đóng của khung lớn hơn (H1 → H4, H4 → D1), có thể thiếu
 *  - price: giá hiện tại (cùng thang giá với nến)
 *  - timeframe: '1h' | '4h' | ...
 *  - nowMs: thời điểm tính (mặc định Date.now())
 */
function computeLevels({ candles, htfCandles, price, timeframe = '1h', nowMs = Date.now() }) {
  if (!Array.isArray(candles) || candles.length < 210) throw new Error('cần tối thiểu 210 nến đã đóng');
  const px = Number.isFinite(price) ? price : candles[candles.length - 1].c;
  const atrV = atr(candles)[candles.length - 1];
  if (!(atrV > 0)) throw new Error('ATR không hợp lệ');
  const look = candles.slice(-150);
  const sw = swings(look);
  const tol = CFG.zoneMergeAtr * atrV;
  const supports = zones(sw.lows, tol).filter(z => z.hi < px);
  const resistances = zones(sw.highs, tol).filter(z => z.lo > px);
  const ctx = { price: px, atrV, supports, resistances, swingLows: sw.lows, swingHighs: sw.highs, tf: timeframe, nowMs };
  const nearest = (arr, dir) => arr.slice().sort((a, b) => (dir > 0 ? a.lo - b.lo : b.hi - a.hi)).slice(0, 3)
    .map(z => ({ from: r2(z.lo), to: r2(z.hi), touches: z.touches }));
  return {
    price: r2(px),
    timeframe,
    generatedAt: new Date(nowMs).toISOString(),
    features: features(candles, timeframe),
    htf: htfCandles && htfCandles.length >= 210 ? features(htfCandles, timeframe === '1h' ? '4h' : '1d') : null,
    supportZones: nearest(supports, -1),
    resistanceZones: nearest(resistances, 1),
    plans: { BUY: buildPlan('BUY', ctx), SELL: buildPlan('SELL', ctx) },
  };
}

module.exports = { computeLevels, swings, zones, atr, rsi, ema, adx, marketStructure, CFG };
