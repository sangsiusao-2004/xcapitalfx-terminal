// GIAI ĐOẠN HỌC: chỉ dùng dữ liệu tới 30/06/2024. Không nhìn phần sau.
const L = require('./lib');
const { prepare, S } = require('./strategies');
const CUT = Date.UTC(2024, 6, 1);
const all = L.loadHourly();
const bars = all.filter(b => b.t < CUT);
const x = prepare(bars);
const COST = 1.2;

// đối chứng ngẫu nhiên: cùng số lệnh, cùng cách đặt SL/TP, hướng tung đồng xu
function randomize(gen, seed) {
  let s = seed; const rnd = () => (s = s * 48271 % 2147483647) / 2147483647;
  return function* () { for (const g of gen()) { if (rnd() < 0.5) yield g; else { const e = x.bars[g.i].c; yield { ...g, dir: -g.dir, sl: 2 * e - g.sl, tp: g.tp == null ? null : 2 * e - g.tp, trail: g.trail ? (k, d) => g.trail(k, d) : null }; } } };
}

console.log(`Dữ liệu học: ${new Date(bars[0].t).toISOString().slice(0, 10)} → ${new Date(bars.at(-1).t).toISOString().slice(0, 10)}, ${bars.length} nến giờ, phí ${COST} bp\n`);
const rows = [];
for (const [name, mk] of Object.entries(S)) {
  const st = L.stats(L.runStrategy(bars, mk(x), COST));
  const rnd = [1, 2, 3, 4, 5].map(sd => L.stats(L.runStrategy(bars, randomize(mk(x), sd * 7919), COST)).expR);
  rows.push({ 'chiến lược': name, ...st, 'ngẫu nhiên expR': (rnd.reduce((a, b) => a + b, 0) / rnd.length).toFixed(3) });
}
console.table(rows);
