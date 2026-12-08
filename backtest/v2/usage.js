// Mô phỏng cách người dùng thật nhận tín hiệu: vào trễ, chốt cố định hay dời SL.
const L = require('./lib');
const { prepare, S } = require('./strategies');
const bars = L.loadHourly();
const x = prepare(bars);
const COST = 2.0;

function variant({ delay = 0, tpR = null, trail = true, maxChase = Infinity }) {
  const base = S.donchian(x, { n: 20, exitN: 10, slAtr: 2 });
  return function* () {
    for (const g of base()) {
      const i = g.i + delay;
      if (i >= bars.length - 1) continue;
      const sigPrice = bars[g.i].c, now = bars[i].c, atrNow = x.atr4[x.map4[g.i]];
      if (Math.abs(now - sigPrice) > maxChase * atrNow) continue;            // giá đã chạy quá xa → WAIT
      if (g.dir === 1 ? now <= g.sl : now >= g.sl) continue;               // đã thủng SL
      const risk = Math.abs(now - g.sl);
      yield { ...g, i, tp: tpR ? now + g.dir * tpR * risk : null, trail: trail ? g.trail : null };
    }
  };
}
const rows = [];
const add = (name, o) => { const tr = L.runStrategy(bars, variant(o), COST); rows.push({ 'cách dùng': name, ...L.stats(tr) }); };
add('Vào ngay, dời SL theo đáy/đỉnh 10 nến 4H', {});
add('Vào trễ 2 giờ', { delay: 2 });
add('Vào trễ 4 giờ', { delay: 4 });
add('Vào trễ 8 giờ', { delay: 8 });
add('Trễ 4 giờ, bỏ qua nếu giá đã chạy > 1 ATR', { delay: 4, maxChase: 1 });
add('Chốt cố định 2R, không dời SL', { tpR: 2, trail: false });
add('Chốt cố định 3R, không dời SL', { tpR: 3, trail: false });
add('Chốt 3R + dời SL', { tpR: 3 });
console.log('Toàn bộ 2020–2026, phí 2.0 bp');
console.table(rows);
