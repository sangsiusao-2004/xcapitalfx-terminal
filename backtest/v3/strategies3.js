// Các chiến lược phổ biến ngoài thị trường, tham số mặc định sách vở. Mỗi hàm trả về danh sách
// { at: chỉ số phút nến tín hiệu ĐÓNG, dir: 1 (BUY) | -1 (SELL) }. Chỉ dùng nến đã đóng.
const utcH = t => new Date(t).getUTCHours() + new Date(t).getUTCMinutes() / 60;
const dayKey = t => Math.floor((t + 2 * 3600000) / 86400000); // ngày giao dịch vàng đổi lúc 22:00 UTC

// 1. Hồi về EMA theo xu hướng H1 (EMA50 > EMA200), RSI M15 hồi về 40 rồi bật lên.
function trendPullback(ctx) {
  const { m15, h1, m15toH1 } = ctx; const out = [];
  for (let i = 1; i < m15.bars.length; i++) {
    const k = m15toH1[i]; if (k < 200) continue;
    const up = h1.ema50[k] > h1.ema200[k] && h1.c[k] > h1.ema50[k];
    const dn = h1.ema50[k] < h1.ema200[k] && h1.c[k] < h1.ema50[k];
    if (up && m15.rsi14[i - 1] < 40 && m15.rsi14[i] >= 40) out.push({ at: m15.bars[i].last, dir: 1 });
    if (dn && m15.rsi14[i - 1] > 60 && m15.rsi14[i] <= 60) out.push({ at: m15.bars[i].last, dir: -1 });
  }
  return out;
}

// 2. Phá vỡ biên độ phiên Á khi London mở (London breakout): biên 00:00–06:00 UTC, vào 07:00–11:00.
function londonBreakout(ctx) {
  const { m5 } = ctx; const out = []; let day = -1, hi = -Infinity, lo = Infinity, done = false;
  for (const b of m5.bars) {
    const d = dayKey(b.t), h = utcH(b.t);
    if (d !== day) { day = d; hi = -Infinity; lo = Infinity; done = false; }
    if (h >= 0 && h < 6) { hi = Math.max(hi, b.h); lo = Math.min(lo, b.l); continue; }
    if (done || h < 7 || h >= 11 || !Number.isFinite(hi)) continue;
    if (b.c > hi) { out.push({ at: b.last, dir: 1 }); done = true; }
    else if (b.c < lo) { out.push({ at: b.last, dir: -1 }); done = true; }
  }
  return out;
}

// 3. Phá vỡ biên 15 phút đầu phiên Mỹ (NY opening range breakout): 13:30–13:45 UTC, vào tới 16:00.
function nyORB(ctx) {
  const { m5 } = ctx; const out = []; let day = -1, hi = -Infinity, lo = Infinity, done = false;
  for (const b of m5.bars) {
    const d = dayKey(b.t), h = utcH(b.t);
    if (d !== day) { day = d; hi = -Infinity; lo = Infinity; done = false; }
    if (h >= 13.5 && h < 13.75) { hi = Math.max(hi, b.h); lo = Math.min(lo, b.l); continue; }
    if (done || h < 13.75 || h >= 16 || !Number.isFinite(hi)) continue;
    if (b.c > hi) { out.push({ at: b.last, dir: 1 }); done = true; }
    else if (b.c < lo) { out.push({ at: b.last, dir: -1 }); done = true; }
  }
  return out;
}

// 4. Connors RSI(2) đảo chiều ngắn hạn theo xu hướng SMA200 (M15).
function connorsRsi2(ctx) {
  const { m15 } = ctx; const out = [];
  for (let i = 200; i < m15.bars.length; i++) {
    if (m15.c[i] > m15.sma200[i] && m15.rsi2[i] < 10) out.push({ at: m15.bars[i].last, dir: 1 });
    if (m15.c[i] < m15.sma200[i] && m15.rsi2[i] > 90) out.push({ at: m15.bars[i].last, dir: -1 });
  }
  return out;
}

// 5. Bollinger Bands đảo chiều khi thị trường đi ngang (ADX < 20), M15.
function bollingerRange(ctx) {
  const { m15 } = ctx; const out = [];
  for (let i = 21; i < m15.bars.length; i++) {
    if (!(m15.adx14[i] < 20)) continue;
    const lo = m15.sma20[i] - 2 * m15.sd20[i], hi = m15.sma20[i] + 2 * m15.sd20[i];
    const loP = m15.sma20[i - 1] - 2 * m15.sd20[i - 1], hiP = m15.sma20[i - 1] + 2 * m15.sd20[i - 1];
    if (m15.c[i - 1] < loP && m15.c[i] > lo) out.push({ at: m15.bars[i].last, dir: 1 });
    if (m15.c[i - 1] > hiP && m15.c[i] < hi) out.push({ at: m15.bars[i].last, dir: -1 });
  }
  return out;
}

// 6. Phá vỡ đỉnh/đáy ngày hôm trước (PDH/PDL), xác nhận nến M15 đóng ngoài.
function prevDayBreak(ctx) {
  const { m15 } = ctx; const out = []; let day = -1, ph = NaN, pl = NaN, ch = -Infinity, cl = Infinity, done = false;
  for (const b of m15.bars) {
    const d = dayKey(b.t);
    if (d !== day) { if (day !== -1) { ph = ch; pl = cl; } day = d; ch = -Infinity; cl = Infinity; done = false; }
    if (!done && Number.isFinite(ph)) {
      if (b.c > ph) { out.push({ at: b.last, dir: 1 }); done = true; }
      else if (b.c < pl) { out.push({ at: b.last, dir: -1 }); done = true; }
    }
    ch = Math.max(ch, b.h); cl = Math.min(cl, b.l);
  }
  return out;
}

// 7. Donchian 20 nến M15, lọc theo xu hướng H1 (EMA50 vs EMA200).
function donchianM15(ctx) {
  const { m15, h1, m15toH1 } = ctx; const out = [];
  for (let i = 21; i < m15.bars.length; i++) {
    const k = m15toH1[i]; if (k < 200) continue;
    let hh = -Infinity, ll = Infinity; for (let j = i - 20; j < i; j++) { hh = Math.max(hh, m15.bars[j].h); ll = Math.min(ll, m15.bars[j].l); }
    if (m15.c[i] > hh && h1.ema50[k] > h1.ema200[k]) out.push({ at: m15.bars[i].last, dir: 1 });
    if (m15.c[i] < ll && h1.ema50[k] < h1.ema200[k]) out.push({ at: m15.bars[i].last, dir: -1 });
  }
  return out;
}

// 8. Hồi về VWAP trong ngày theo xu hướng H1 (M5): giá chạm VWAP rồi đóng lại phía xu hướng.
function vwapPullback(ctx) {
  const { m5, h1, m5toH1 } = ctx; const out = []; let day = -1, pv = 0, vv = 0;
  for (let i = 0; i < m5.bars.length; i++) {
    const b = m5.bars[i], d = dayKey(b.t);
    if (d !== day) { day = d; pv = 0; vv = 0; }
    const tp = (b.h + b.l + b.c) / 3; pv += tp * (b.v || 1); vv += (b.v || 1);
    const vwap = pv / vv, k = m5toH1[i];
    if (k < 200 || utcH(b.t) < 7 || utcH(b.t) >= 20) continue;
    const up = h1.ema50[k] > h1.ema200[k] && h1.c[k] > h1.ema50[k];
    const dn = h1.ema50[k] < h1.ema200[k] && h1.c[k] < h1.ema50[k];
    if (up && b.l <= vwap && b.c > vwap && b.c > b.o) out.push({ at: b.last, dir: 1 });
    if (dn && b.h >= vwap && b.c < vwap && b.c < b.o) out.push({ at: b.last, dir: -1 });
  }
  return out;
}

// 9. Nến H1 có đà mạnh (thân > 1.5 ATR) → đi tiếp theo hướng nến.
function h1Momentum(ctx) {
  const { h1 } = ctx; const out = [];
  for (let i = 15; i < h1.bars.length; i++) {
    const b = h1.bars[i], body = b.c - b.o;
    if (Math.abs(body) > 1.5 * h1.atr14[i - 1]) out.push({ at: b.last, dir: Math.sign(body) });
  }
  return out;
}

// ĐỐI CHỨNG: vào lệnh ngẫu nhiên mỗi ~2 giờ, hướng ngẫu nhiên (hạt giống cố định).
function randomControl(ctx) {
  const { m15 } = ctx; const out = []; let s = 12345; const rnd = () => (s = s * 48271 % 2147483647) / 2147483647;
  for (let i = 0; i < m15.bars.length; i++) if (rnd() < 1 / 8) out.push({ at: m15.bars[i].last, dir: rnd() < 0.5 ? 1 : -1 });
  return out;
}
// ĐỐI CHỨNG 2: chỉ MUA ngẫu nhiên (vàng tăng mạnh 2 năm qua, phải hơn mức này mới có ý nghĩa).
function randomLong(ctx) {
  const { m15 } = ctx; const out = []; let s = 999; const rnd = () => (s = s * 48271 % 2147483647) / 2147483647;
  for (let i = 0; i < m15.bars.length; i++) if (rnd() < 1 / 8) out.push({ at: m15.bars[i].last, dir: 1 });
  return out;
}

module.exports = { trendPullback, londonBreakout, nyORB, connorsRsi2, bollingerRange, prevDayBreak, donchianM15, vwapPullback, h1Momentum, randomControl, randomLong };

// Biến thể đăng ký TRƯỚC khi mở dữ liệu năm 2: NY ORB chỉ lấy lệnh cùng chiều xu hướng H1.
module.exports.nyORBTrend = function nyORBTrend(ctx) {
  const { m5, h1, m5toH1 } = ctx;
  const idx = new Map(m5.bars.map((b, i) => [b.last, i]));
  return module.exports.nyORB(ctx).filter(s => {
    const k = m5toH1[idx.get(s.at)]; if (k < 200) return false;
    return s.dir === 1 ? h1.ema50[k] > h1.ema200[k] : h1.ema50[k] < h1.ema200[k];
  });
};
