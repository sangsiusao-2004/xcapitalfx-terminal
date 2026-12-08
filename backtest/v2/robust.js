// Độ bền: đổi tham số lân cận và phí cao hơn, xem toàn bộ 6 năm và từng năm.
const L = require('./lib');
const { prepare, S } = require('./strategies');
const bars = L.loadHourly();
const x = prepare(bars);
const rows = [];
for (const n of [15, 20, 30]) for (const slAtr of [1.5, 2, 3]) for (const cost of [1.2, 2.5]) {
  const tr = L.runStrategy(bars, S.donchian(x, { n, exitN: Math.round(n / 2), slAtr }), cost);
  const st = L.stats(tr);
  const y = {}; tr.forEach(t => { const k = new Date(t.t).getUTCFullYear(); y[k] = (y[k] || 0) + t.r; });
  rows.push({ n, slAtr, 'phí bp': cost, lệnh: st.n, win: st.win, expR: st.expR, KTC95: st.KTC95, maxDD: st.maxDD, 'R theo năm': Object.entries(y).map(([k, v]) => `${String(k).slice(2)}:${v.toFixed(0)}`).join(' ') });
}
console.table(rows);
