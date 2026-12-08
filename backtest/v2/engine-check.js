// Chạy đúng code trendEngine.js của dự án trên toàn bộ lịch sử, so với nghiên cứu.
const fs = require('fs');
const path = require('path');
const E = require('../../backend/services/trendEngine.js');
const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'PAXG_1h.json'))).map(k => ({ t: k[0], o: k[1], h: k[2], l: k[3], c: k[4] }));
const bars = E.toClosed4h(raw, Date.now());
const sys = E.replay(bars);
const COST_BP = 2;
const rs = sys.trades.map(t => { const risk = Math.abs(t.entry - t.initialStop); return ((t.exit - t.entry) * t.dir - t.entry * COST_BP / 1e4) / risk; });
const byYear = {};
sys.trades.forEach((t, i) => { const y = new Date(t.openedAt).getUTCFullYear(); (byYear[y] ||= []).push(rs[i]); });
const sum = a => a.reduce((x, y) => x + y, 0);
console.log('Nến 4H:', bars.length, '| lệnh:', rs.length, '| thắng:', (100 * rs.filter(r => r > 0).length / rs.length).toFixed(1) + '%', '| kỳ vọng:', (sum(rs) / rs.length).toFixed(3) + 'R', '| tổng:', sum(rs).toFixed(1) + 'R');
console.table(Object.entries(byYear).map(([y, a]) => ({ năm: y, lệnh: a.length, thắng: (100 * a.filter(r => r > 0).length / a.length).toFixed(0) + '%', 'tổng R': sum(a).toFixed(1), 'kỳ vọng': (sum(a) / a.length).toFixed(3) })));
let eq = 0, pk = 0, dd = 0, st = 0, worst = 0; for (const r of rs) { eq += r; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); st = r < 0 ? st + 1 : 0; worst = Math.max(worst, st); }
console.log('Sụt giảm tối đa:', dd.toFixed(1) + 'R', '| chuỗi thua dài nhất:', worst, 'lệnh', '| lãi TB khi thắng:', (sum(rs.filter(r => r > 0)) / rs.filter(r => r > 0).length).toFixed(2) + 'R');

// Thử quyết định tại mọi mốc giờ: tín hiệu tươi có đúng là phá vỡ vừa xảy ra không
let fresh = 0, checked = 0;
for (let k = raw.length - 24 * 120; k < raw.length; k += 1) {
  const now = raw[k].t + 3600000;
  const d = E.decide(raw.slice(0, k + 1), raw[k].c, now);
  checked++; if (d.direction !== 'WAIT') fresh++;
}
console.log(`120 ngày gần nhất: ${fresh}/${checked} giờ có tín hiệu BUY/SELL còn hiệu lực (${(100 * fresh / checked).toFixed(1)}%)`);
