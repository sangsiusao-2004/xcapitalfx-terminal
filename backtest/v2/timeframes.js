// Backtest ĐÚNG code backend/services/trendEngine.js trên từng khung thời gian.
// Cùng một bộ quy tắc cho mọi khung (không chỉnh tham số riêng) — tránh mò số cho đẹp.
//
// Dữ liệu (đặt trong thư mục BT_DATA, mặc định là thư mục này):
//   PAXGUSDT.json  nến 1 phút Binance PAXGUSDT  (khoảng 12/2024 → 12/2025)
//   XAUUSDT.json   nến 1 phút Binance XAUUSDT   (khoảng 12/2025 → 12/2026)
//   PAXG_1h.json   nến 1 giờ  Binance PAXGUSDT  (09/2020 → 12/2026)
// Định dạng mỗi phần tử: [time, open, high, low, close, volume].
//
// Chạy: node backtest/v2/timeframes.js   (kết quả JSON ghi ra backtest/v2/timeframes-result.json)
const fs = require('fs');
const path = require('path');
const E = require('../../backend/services/trendEngine.js');

const DATA = process.env.BT_DATA || __dirname;
const load = f => JSON.parse(fs.readFileSync(path.join(DATA, f))).map(k => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4] }));

// Phí khứ hồi tính bằng giá (USD/oz): spread + trượt giá. Vàng thường 0.2–0.4 USD.
const COSTS = [0.2, 0.4];

function evaluate(bars, params, cost) {
  const sys = E.replay(bars, params);
  return sys.trades.map(t => {
    const risk = Math.abs(t.entry - t.initialStop);
    return { t: t.openedAt, r: ((t.exit - t.entry) * t.dir - cost) / risk, risk };
  });
}

function stats(tr) {
  const n = tr.length;
  if (!n) return { n: 0 };
  const rs = tr.map(x => x.r);
  const sum = rs.reduce((a, b) => a + b, 0);
  const wins = rs.filter(r => r > 0);
  let eq = 0, pk = 0, dd = 0, st = 0, worst = 0;
  for (const r of rs) { eq += r; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); st = r < 0 ? st + 1 : 0; worst = Math.max(worst, st); }
  // khoảng tin cậy 95% bằng bootstrap theo tháng (lệnh gần nhau phụ thuộc nhau)
  const g = {};
  tr.forEach(x => (g[new Date(x.t).toISOString().slice(0, 7)] ||= []).push(x.r));
  const M = Object.values(g);
  let s = 7; const rnd = () => (s = s * 48271 % 2147483647) / 2147483647;
  const ms = [];
  for (let b = 0; b < 2000; b++) { let a = 0, c = 0; for (let i = 0; i < M.length; i++) { const m = M[Math.floor(rnd() * M.length)]; for (const r of m) { a += r; c++; } } ms.push(a / c); }
  ms.sort((a, b) => a - b);
  const years = Math.max((tr[n - 1].t - tr[0].t) / (365.25 * 86400000), 1 / 12);
  return {
    n,
    perYear: Math.round(n / years),
    winRate: +(100 * wins.length / n).toFixed(1),
    expectancyR: +(sum / n).toFixed(3),
    ci95: [+ms[50].toFixed(3), +ms[1949].toFixed(3)],
    totalR: +sum.toFixed(1),
    avgWinR: +(wins.reduce((a, b) => a + b, 0) / (wins.length || 1)).toFixed(2),
    maxDrawdownR: +dd.toFixed(1),
    longestLosingStreak: worst,
    medianRiskUsd: +tr.map(x => x.risk).sort((a, b) => a - b)[n >> 1].toFixed(2),
  };
}

const minuteSets = [
  { name: '2025 (PAXG)', file: 'PAXGUSDT.json' },
  { name: '2026 (XAUUSDT)', file: 'XAUUSDT.json' },
];
const hourly = load('PAXG_1h.json');
const minute = minuteSets.map(s => ({ ...s, data: load(s.file) }));
const SPLIT = Date.UTC(2024, 6, 1);

const result = { generatedAt: new Date().toISOString(), costsUsd: COSTS, rules: E.RULES, timeframes: {} };
for (const tf of Object.keys(E.TIMEFRAMES)) {
  const params = E.paramsFor(tf);
  const useHourly = params.source === '1h';
  const out = { label: params.label, style: params.style, data: useHourly ? 'PAXGUSDT 1H 09/2020–12/2026' : 'PAXGUSDT + XAUUSDT 1 phút 12/2024–12/2026', byCost: {} };
  for (const cost of COSTS) {
    let all = [];
    const periods = {};
    if (useHourly) {
      const bars = E.toClosedBars(hourly, Infinity, params);
      all = evaluate(bars, params, cost);
      periods['2020–06/2024'] = stats(all.filter(x => x.t < SPLIT));
      periods['07/2024–2026'] = stats(all.filter(x => x.t >= SPLIT));
    } else {
      for (const set of minute) {
        const tr = evaluate(E.toClosedBars(set.data, Infinity, params), params, cost);
        periods[set.name] = stats(tr);
        all = all.concat(tr);
      }
    }
    out.byCost[cost] = { all: stats(all), periods };
  }
  result.timeframes[tf] = out;
  const a = out.byCost[0.4].all;
  console.log(`${params.label.padEnd(4)} phí 0.4: ${String(a.n).padStart(5)} lệnh, ${a.perYear}/năm, thắng ${a.winRate}%, kỳ vọng ${a.expectancyR}R [${a.ci95.join(' … ')}], rủi ro TB ${a.medianRiskUsd} USD | ` +
    Object.entries(out.byCost[0.4].periods).map(([k, v]) => `${k}: ${v.expectancyR}R`).join(' | '));
}
fs.writeFileSync(path.join(__dirname, 'timeframes-result.json'), JSON.stringify(result, null, 2));
