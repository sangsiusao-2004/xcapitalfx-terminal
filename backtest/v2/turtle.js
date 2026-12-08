// Turtle khung ngày (tham số gốc của hệ thống Turtle, không chỉnh).
const L = require('./lib');
const { prepare, trendD } = require('./strategies');

function turtleDaily(x, { n, exitN, slAtr = 2, trendFilter = false }) {
  const { bars, d1, atrD, mapD } = x;
  const H = d1.map(b => b.h), Lw = d1.map(b => b.l);
  return function* () {
    let lastJ = -1;
    for (let i = 300; i < bars.length - 1; i++) {
      const j = mapD[i]; if (j === lastJ || j < n + 1 || d1[j].last !== i) continue;
      lastJ = j;
      const c = d1[j].c, up = c > L.highest(H, n, j - 1), dn = c < L.lowest(Lw, n, j - 1);
      if (!up && !dn) continue;
      const dir = up ? 1 : -1;
      if (trendFilter && trendD(x, i) !== dir) continue;
      const trail = (k, d) => { const jj = mapD[k]; if (jj <= j || d1[jj].last !== k) return null; return d === 1 ? L.lowest(Lw, exitN, jj) : L.highest(H, exitN, jj); };
      yield { i, dir, sl: c - dir * slAtr * atrD[j], tp: null, maxBars: 24 * 120, trail };
    }
  };
}
function buyHold(x, hold = 24 * 20) { // đối chứng: luôn MUA, giữ 20 ngày, dừng lỗ 2 ATR ngày
  const { bars, d1, atrD, mapD } = x;
  return function* () { let lastJ = -1; for (let i = 300; i < bars.length - 1; i++) { const j = mapD[i]; if (j === lastJ || j < 30 || d1[j].last !== i) continue; lastJ = j; yield { i, dir: 1, sl: d1[j].c - 2 * atrD[j], tp: null, maxBars: hold }; } };
}

const CUT = Date.UTC(2024, 6, 1);
const mode = process.argv[2] || 'in';
const all = L.loadHourly();
const bars = mode === 'in' ? all.filter(b => b.t < CUT) : all;
const x = prepare(bars);
const COST = 1.2;
const only = tr => (mode === 'in' ? tr : tr.filter(t => t.t >= CUT));
const variants = {
  'Turtle 20/10': { n: 20, exitN: 10 },
  'Turtle 55/20': { n: 55, exitN: 20 },
  'Turtle 20/10 + lọc xu hướng ngày': { n: 20, exitN: 10, trendFilter: true },
  'Turtle 55/20 + lọc xu hướng ngày': { n: 55, exitN: 20, trendFilter: true },
};
console.log(mode === 'in' ? 'DỮ LIỆU HỌC (tới 06/2024)' : 'DỮ LIỆU KIỂM TRA (07/2024 → nay), chạy MỘT lần');
const rows = Object.entries(variants).map(([k, v]) => ({ 'hệ thống': k, ...L.stats(only(L.runStrategy(bars, turtleDaily(x, v), COST))) }));
rows.push({ 'hệ thống': 'Đối chứng: luôn MUA', ...L.stats(only(L.runStrategy(bars, buyHold(x), COST))) });
console.table(rows);
module.exports = { turtleDaily };
