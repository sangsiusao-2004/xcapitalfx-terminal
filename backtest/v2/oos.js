// MỞ DỮ LIỆU KIỂM TRA MỘT LẦN cho các ứng viên đã chốt từ dữ liệu học.
const L = require('./lib');
const { prepare, S } = require('./strategies');
const CUT = Date.UTC(2024, 6, 1);
const bars = L.loadHourly();
const x = prepare(bars);
const COST = 1.2;
const after = tr => tr.filter(t => t.t >= CUT);
process.argv[2] = 'oos';
const { turtleDaily } = require('./turtle');
function buyHold(hold = 24 * 20) { const { d1, atrD, mapD } = x; return function* () { let lastJ = -1; for (let i = 300; i < bars.length - 1; i++) { const j = mapD[i]; if (j === lastJ || j < 30 || d1[j].last !== i) continue; lastJ = j; yield { i, dir: 1, sl: d1[j].c - 2 * atrD[j], tp: null, maxBars: hold }; } }; }
function longOnly(gen) { return function* () { for (const g of gen()) if (g.dir === 1) yield g; }; }
const rows = [
  { 'ứng viên': 'Donchian 4H', ...L.stats(after(L.runStrategy(bars, S.donchian(x), COST))) },
  { 'ứng viên': 'Donchian 4H, chỉ phần MUA', ...L.stats(after(L.runStrategy(bars, longOnly(S.donchian(x)), COST))) },
  { 'ứng viên': 'Donchian 4H, chỉ phần BÁN', ...L.stats(after(L.runStrategy(bars, function* () { for (const g of S.donchian(x)()) if (g.dir === -1) yield g; }, COST))) },
  { 'ứng viên': 'Turtle 20/10 + lọc xu hướng ngày', ...L.stats(after(L.runStrategy(bars, turtleDaily(x, { n: 20, exitN: 10, trendFilter: true }), COST))) },
  { 'ứng viên': 'Đối chứng: luôn MUA', ...L.stats(after(L.runStrategy(bars, buyHold(), COST))) },
];
console.log('\nKẾT QUẢ TRÊN DỮ LIỆU KIỂM TRA (07/2024 → 12/2026)');
console.table(rows);
const first = bars.find(b => b.t >= CUT), lastB = bars.at(-1);
console.log(`Giá vàng trong giai đoạn kiểm tra: ${first.c.toFixed(0)} → ${lastB.c.toFixed(0)} (${((lastB.c / first.c - 1) * 100).toFixed(0)}%)`);
