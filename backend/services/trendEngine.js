// =========================================================
//  THUẬT TOÁN v2 — Theo xu hướng, phá vỡ kênh Donchian, chạy được ở MỌI khung
//  (M1, M5, M15, M30 để lướt sóng; 1H, 4H cho trong ngày/vài ngày; 1D để giữ dài).
//  Cùng một bộ quy tắc cho mọi khung — không chỉnh tham số riêng từng khung để
//  tránh "mò số cho đẹp". Kết quả backtest RIÊNG từng khung: backtest/KET-QUA-V2.md.
//  Hàm thuần: chỉ nhận dữ liệu, không gọi mạng, để kiểm thử được.
// =========================================================

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// Quy tắc chung (đơn vị là "nến" của khung đang phân tích).
const RULES = Object.freeze({
  channel: 20,        // phá vỡ đỉnh/đáy 20 nến đã đóng
  trailBars: 10,      // dời dừng lỗ theo đáy/đỉnh 10 nến
  atrPeriod: 14,
  stopAtr: 2,         // dừng lỗ ban đầu = 2 ATR của khung
  targetR: 3,         // chốt lời = 3 lần rủi ro ban đầu
  freshBars: 1,       // tín hiệu chỉ còn hiệu lực trong 1 nến sau khi nến phá vỡ đóng
  maxChaseAtr: 1,     // giá đã chạy quá 1 ATR so với điểm phá vỡ → không vào đuổi
  replayBars: 160,    // số nến dùng để dựng lại trạng thái hệ thống
});

/*
 Các khung hỗ trợ.
 - barMs: độ dài một nến.
 - offsetMs: dịch mốc chia nến. Nến ngày vàng tính từ 22:00 UTC hôm trước
   (lúc thị trường mở lại) tới 22:00 UTC, nên dịch 2 giờ.
 - source: khung nến gốc cần tải để dựng ra khung này.
 - style: phong cách giao dịch để giải thích cho người dùng.
*/
const TIMEFRAMES = Object.freeze({
  '1m': { barMs: MIN, offsetMs: 0, source: '1m', label: 'M1', style: 'Lướt sóng siêu ngắn (scalping)' },
  '5m': { barMs: 5 * MIN, offsetMs: 0, source: '5m', label: 'M5', style: 'Lướt sóng (scalping)' },
  '15m': { barMs: 15 * MIN, offsetMs: 0, source: '15m', label: 'M15', style: 'Lướt sóng / trong phiên' },
  '30m': { barMs: 30 * MIN, offsetMs: 0, source: '30m', label: 'M30', style: 'Giao dịch trong ngày' },
  '1h': { barMs: HOUR, offsetMs: 0, source: '1h', label: '1H', style: 'Giao dịch trong ngày' },
  '4h': { barMs: 4 * HOUR, offsetMs: 0, source: '1h', label: '4H', style: 'Giữ lệnh vài ngày (swing)' },
  '1d': { barMs: DAY, offsetMs: 2 * HOUR, source: '1h', label: '1D', style: 'Giữ lệnh dài hạn (vài tuần)' },
});

function normalizeTf(tf) {
  const key = String(tf || '').trim();
  if (TIMEFRAMES[key]) return key;
  const lower = key.toLowerCase();
  if (TIMEFRAMES[lower]) return lower;
  return '4h';
}

function paramsFor(tf) {
  const key = normalizeTf(tf);
  return Object.freeze({ ...RULES, tf: key, ...TIMEFRAMES[key] });
}

// Giữ tương thích với code/test cũ: PARAMS mặc định là khung 4H.
const PARAMS = paramsFor('4h');

// Vàng spot nghỉ từ thứ 6 21:00 UTC đến chủ nhật 22:00 UTC.
function goldOpen(t) {
  const d = new Date(t);
  const day = d.getUTCDay();
  const h = d.getUTCHours();
  return !(day === 6 || (day === 5 && h >= 21) || (day === 0 && h < 22));
}

/*
 Gộp nến gốc thành nến của khung cần phân tích (bỏ giờ vàng nghỉ cuối tuần).
 Chỉ trả về nến ĐÃ ĐÓNG tại thời điểm `now` — không bao giờ dùng nến đang chạy
 (tránh "nhìn trước" tương lai).
*/
function toClosedBars(source, now, params = PARAMS) {
  const { barMs, offsetMs = 0 } = params;
  const out = [];
  let cur = null;
  for (const k of source) {
    if (!goldOpen(k.t)) continue;
    const key = Math.floor((k.t + offsetMs) / barMs);
    if (!cur || cur.key !== key) {
      if (cur) out.push(cur);
      const t = key * barMs - offsetMs;
      cur = { key, t, end: t + barMs, o: k.o, h: k.h, l: k.l, c: k.c };
    } else {
      cur.h = Math.max(cur.h, k.h);
      cur.l = Math.min(cur.l, k.l);
      cur.c = k.c;
    }
  }
  if (cur) out.push(cur);
  return out.filter(b => b.end <= now);
}

// Giữ tương thích: gộp nến 1 giờ thành nến 4H.
function toClosed4h(hourly, now) {
  return toClosedBars(hourly, now, PARAMS);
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
 Dựng lại hệ thống trên các nến đã đóng, đúng như backtest:
 - Nến đóng trên đỉnh 20 nến trước → MUA; dưới đáy → BÁN.
 - Dừng lỗ ban đầu 2 ATR, chốt lời 3R, dời dừng lỗ theo đáy/đỉnh 10 nến.
 - Đang có lệnh thì không mở lệnh mới.
*/
function replay(bars, params = PARAMS) {
  const endOf = b => (Number.isFinite(b.end) ? b.end : b.t + params.barMs);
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
        last = { ...pos, closedAt: endOf(b), result: hitStop ? 'stop' : 'target', exit: hitStop ? pos.stop : pos.target };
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
      openedAt: endOf(b),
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
 Quyết định cho người dùng tại thời điểm `now`, trên khung `params.tf`:
 BUY / SELL chỉ khi phá vỡ xảy ra ở nến vừa đóng (còn trong 1 nến), giá chưa chạy
 quá 1 ATR và chưa chạm dừng lỗ; còn lại là WAIT kèm các mức giá cần theo dõi.
 `source` là nến gốc của khung, `livePrice` là giá hiện tại cùng nguồn.
*/
function decide(source, livePrice, now = Date.now(), params = PARAMS) {
  const bars = toClosedBars(source, now, params).slice(-params.replayBars);
  if (bars.length < params.channel + params.atrPeriod * 2 + 5) {
    return { direction: 'WAIT', state: 'no-data', reason: `Chưa đủ dữ liệu nến ${params.label} để phân tích.` };
  }
  const sys = replay(bars, params);
  const lastEnd = Number.isFinite(sys.lastBar.end) ? sys.lastBar.end : sys.lastBar.t + params.barMs;
  const base = {
    channelHigh: sys.channelHigh,
    channelLow: sys.channelLow,
    atr: sys.atr,
    lastBarClose: lastEnd,
    nextBarClose: lastEnd + params.barMs,
  };
  const pos = sys.position;
  if (!pos) {
    return { ...base, direction: 'WAIT', state: 'flat' };
  }
  const freshMs = params.freshBars * params.barMs;
  const age = now - pos.openedAt;
  const moved = (livePrice - pos.entry) * pos.dir;
  const stopHit = pos.dir === 1 ? livePrice <= pos.stop : livePrice >= pos.stop;
  const fresh = age >= 0 && age <= freshMs;
  if (fresh && !stopHit && moved <= params.maxChaseAtr * pos.atr) {
    return {
      ...base,
      direction: pos.dir === 1 ? 'BUY' : 'SELL',
      state: 'fresh',
      entry: livePrice,
      signalEntry: pos.entry,
      stopLoss: pos.stop,
      takeProfit: pos.target,
      validUntil: pos.openedAt + freshMs,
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

module.exports = { RULES, TIMEFRAMES, PARAMS, paramsFor, normalizeTf, goldOpen, toClosedBars, toClosed4h, replay, decide, wilderAtr };
