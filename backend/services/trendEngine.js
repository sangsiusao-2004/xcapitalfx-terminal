// =========================================================
//  THUẬT TOÁN v2 — Theo xu hướng khung 4H (phá vỡ kênh Donchian)
//  Đã backtest trên vàng 2020–2026 (xem backtest/KET-QUA-V2.md).
//  Hàm thuần: chỉ nhận dữ liệu, không gọi mạng, để kiểm thử được.
// =========================================================

const PARAMS = Object.freeze({
  channel: 20,        // phá vỡ đỉnh/đáy 20 nến 4H đã đóng
  trailBars: 10,      // dời dừng lỗ theo đáy/đỉnh 10 nến 4H
  atrPeriod: 14,
  stopAtr: 2,         // dừng lỗ ban đầu = 2 ATR(4H)
  targetR: 3,         // chốt lời = 3 lần rủi ro ban đầu
  freshHours: 4,      // tín hiệu chỉ còn hiệu lực 4 giờ sau khi nến 4H đóng
  maxChaseAtr: 1,     // giá đã chạy quá 1 ATR so với điểm phá vỡ → không vào đuổi
  replayBars: 160,    // số nến 4H dùng để dựng lại trạng thái hệ thống
});

const H4 = 4 * 3600000;

// Vàng spot nghỉ từ thứ 6 21:00 UTC đến chủ nhật 22:00 UTC.
function goldOpen(t) {
  const d = new Date(t);
  const day = d.getUTCDay();
  const h = d.getUTCHours();
  return !(day === 6 || (day === 5 && h >= 21) || (day === 0 && h < 22));
}

// Gộp nến 1 giờ thành nến 4H (mốc UTC chia hết cho 4 giờ). Chỉ trả về nến đã đóng tại thời điểm `now`.
function toClosed4h(hourly, now) {
  const out = [];
  let cur = null;
  for (const k of hourly) {
    if (!goldOpen(k.t)) continue;
    const start = Math.floor(k.t / H4) * H4;
    if (!cur || cur.t !== start) {
      if (cur) out.push(cur);
      cur = { t: start, o: k.o, h: k.h, l: k.l, c: k.c, lastHour: k.t };
    } else {
      cur.h = Math.max(cur.h, k.h);
      cur.l = Math.min(cur.l, k.l);
      cur.c = k.c;
      cur.lastHour = k.t;
    }
  }
  if (cur) out.push(cur);
  return out.filter(b => b.t + H4 <= now);
}

function wilderAtr(bars, period) {
  const out = [];
  bars.forEach((b, i) => {
    const tr = i ? Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c)) : b.h - b.l;
    out.push(i < period ? ((out[i - 1] || 0) * i + tr) / (i + 1) : (out[i - 1] * (period - 1) + tr) / period);
  });
  return out;
}

const hiOf = (bars, from, to) => { let m = -Infinity; for (let i = from; i <= to; i++) m = Math.max(m, bars[i].h); return m; };
const loOf = (bars, from, to) => { let m = Infinity; for (let i = from; i <= to; i++) m = Math.min(m, bars[i].l); return m; };

/*
 Dựng lại hệ thống trên các nến 4H đã đóng, đúng như backtest:
 - Nến đóng trên đỉnh 20 nến trước → MUA; dưới đáy → BÁN.
 - Dừng lỗ ban đầu 2 ATR, chốt lời 3R, dời dừng lỗ theo đáy/đỉnh 10 nến.
 - Đang có lệnh thì không mở lệnh mới.
*/
function replay(bars, params = PARAMS) {
  const atr = wilderAtr(bars, params.atrPeriod);
  const start = Math.max(params.channel + 1, params.atrPeriod * 2);
  let pos = null;
  let last = null;
  const trades = [];
  for (let i = start; i < bars.length; i++) {
    const b = bars[i];
    if (pos) {
      // nến này có chạm dừng lỗ / chốt lời không (chạm cả hai trong một nến → tính dừng lỗ)
      const hitStop = pos.dir === 1 ? b.l <= pos.stop : b.h >= pos.stop;
      const hitTarget = pos.dir === 1 ? b.h >= pos.target : b.l <= pos.target;
      if (hitStop || hitTarget) {
        last = { ...pos, closedAt: b.t + H4, result: hitStop ? 'stop' : 'target', exit: hitStop ? pos.stop : pos.target };
        trades.push(last);
        pos = null;
      } else {
        const trail = pos.dir === 1 ? loOf(bars, i - params.trailBars + 1, i) : hiOf(bars, i - params.trailBars + 1, i);
        if (pos.dir === 1 ? trail > pos.stop : trail < pos.stop) pos.stop = trail;
        continue;
      }
    }
    const up = b.c > hiOf(bars, i - params.channel, i - 1);
    const dn = b.c < loOf(bars, i - params.channel, i - 1);
    if (!up && !dn) continue;
    const dir = up ? 1 : -1;
    const entry = b.c;
    const stop = entry - dir * params.stopAtr * atr[i];
    pos = {
      dir,
      entry,
      stop,
      initialStop: stop,
      target: entry + dir * params.targetR * Math.abs(entry - stop),
      atr: atr[i],
      openedAt: b.t + H4,
      index: i,
    };
  }
  const i = bars.length - 1;
  return {
    position: pos,
    lastClosed: last,
    trades,
    channelHigh: hiOf(bars, i - params.channel + 1, i),
    channelLow: loOf(bars, i - params.channel + 1, i),
    atr: atr[i],
    lastBar: bars[i],
  };
}

/*
 Quyết định cho người dùng tại thời điểm `now`:
 BUY / SELL chỉ khi phá vỡ xảy ra ở nến 4H vừa đóng (≤ 4 giờ), giá chưa chạy quá 1 ATR
 và chưa chạm dừng lỗ; còn lại là WAIT kèm các mức giá cần theo dõi.
 `livePrice` là giá hiện tại của cùng nguồn dữ liệu với nến.
*/
function decide(hourly, livePrice, now = Date.now(), params = PARAMS) {
  const bars = toClosed4h(hourly, now).slice(-params.replayBars);
  if (bars.length < params.channel + params.atrPeriod * 2 + 5) {
    return { direction: 'WAIT', state: 'no-data', reason: 'Chưa đủ dữ liệu nến 4H để phân tích.' };
  }
  const sys = replay(bars, params);
  const base = {
    channelHigh: sys.channelHigh,
    channelLow: sys.channelLow,
    atr: sys.atr,
    lastBarClose: sys.lastBar.t + H4,
    nextBarClose: sys.lastBar.t + 2 * H4,
  };
  const pos = sys.position;
  if (!pos) {
    return { ...base, direction: 'WAIT', state: 'flat' };
  }
  const age = now - pos.openedAt;
  const moved = (livePrice - pos.entry) * pos.dir;
  const stopHit = pos.dir === 1 ? livePrice <= pos.stop : livePrice >= pos.stop;
  const fresh = age >= 0 && age <= params.freshHours * 3600000;
  if (fresh && !stopHit && moved <= params.maxChaseAtr * pos.atr) {
    return {
      ...base,
      direction: pos.dir === 1 ? 'BUY' : 'SELL',
      state: 'fresh',
      entry: livePrice,
      signalEntry: pos.entry,
      stopLoss: pos.stop,
      takeProfit: pos.target,
      validUntil: pos.openedAt + params.freshHours * 3600000,
      openedAt: pos.openedAt,
    };
  }
  return {
    ...base,
    direction: 'WAIT',
    state: stopHit ? 'stopped' : fresh ? 'chased' : 'in-trend',
    running: { dir: pos.dir === 1 ? 'BUY' : 'SELL', entry: pos.entry, stop: pos.stop, target: pos.target, openedAt: pos.openedAt },
  };
}

module.exports = { PARAMS, goldOpen, toClosed4h, replay, decide, wilderAtr };
