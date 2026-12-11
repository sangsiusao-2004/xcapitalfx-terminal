// Kiểm tra nền: các mức Entry/SL/TP do backend/agents/levels.js tính (CHƯA có AI) có giá trị không?
// Mỗi nến H1 đóng: tính kế hoạch; chọn kế hoạch theo một luật đơn giản; đặt lệnh giới hạn ở giữa vùng vào,
// chờ khớp tới hạn validUntil; khớp rồi thì chạy tới SL hoặc TP1 (thoát toàn bộ), tối đa 48 giờ.
// Mô phỏng trên nến 1 phút, cùng phút chạm cả SL và TP → THUA. Phí 0.4 USD/oz.
// Luật chọn so sánh: theo xu hướng (EMA H1 + cấu trúc), ngược xu hướng, và ngẫu nhiên (đối chứng).
// Chạy: DATA_DIR=<thư mục nến 1 phút> node backtest/v3/levels-baseline.js
const path = require('path');
const L = require('./lib3');
const { computeLevels } = require('../../backend/agents/levels');

const DATA = process.env.DATA_DIR;
const COST = 0.4;
// Khung chạy: TF=15m|30m|1h|4h (mặc định 1h). Giữ lệnh tối đa 48 nến của khung.
const TF = process.env.TF || '1h';
const TF_MIN = { '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240 }[TF];
const MAX_HOLD = 48 * TF_MIN;

function run(file) {
  const m = L.loadMinutes(path.join(DATA, file));
  const h1 = L.resample(m, TF_MIN).map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, last: b.last }));
  const res = { trend: [], counter: [], random: [] };
  const busy = { trend: -1, counter: -1, random: -1 };
  let s = 77; const rnd = () => (s = s * 48271 % 2147483647) / 2147483647;
  for (let i = 260; i < h1.length - 1; i++) {
    const win = h1.slice(i - 259, i + 1);
    let lv;
    try { lv = computeLevels({ candles: win, price: win[win.length - 1].c, timeframe: TF, nowMs: win[win.length - 1].t + TF_MIN * 60000 }); } catch { continue; }
    const f = lv.features;
    const up = f.trendEma === 'TĂNG' && /^TĂNG/.test(f.structure);
    const dn = f.trendEma === 'GIẢM' && /^GIẢM/.test(f.structure);
    const picks = {
      trend: up ? 'BUY' : dn ? 'SELL' : null,
      counter: up ? 'SELL' : dn ? 'BUY' : null,
      random: rnd() < 0.15 ? (rnd() < 0.5 ? 'BUY' : 'SELL') : null,
    };
    const startMin = h1[i].last + 1;
    for (const [rule, dir] of Object.entries(picks)) {
      if (!dir || startMin <= busy[rule]) continue;
      const p = lv.plans[dir];
      if (!p.valid) continue;
      const tr = simulate(m, startMin, p);
      if (!tr) continue;
      res[rule].push(tr); busy[rule] = tr.endMin;
    }
  }
  return res;
}

function simulate(m, startMin, p) {
  const buy = p.direction === 'BUY';
  const entry = p.entry; const expire = new Date(p.validUntil).getTime();
  let j = startMin; let filled = -1;
  for (; j < m.n && m.t[j] <= expire; j++) {
    if (buy ? m.l[j] <= entry : m.h[j] >= entry) { filled = j; break; }
    if (buy ? m.l[j] <= p.stopLoss : m.h[j] >= p.stopLoss) return null;   // thủng SL trước khi khớp → huỷ
  }
  if (filled < 0) return null;
  const R = Math.abs(entry - p.stopLoss); const tp = p.takeProfit[0];
  const end = m.t[filled] + MAX_HOLD * 60000;
  for (j = filled; j < m.n && m.t[j] <= end; j++) {
    const hitSl = buy ? m.l[j] <= p.stopLoss : m.h[j] >= p.stopLoss;
    const hitTp = buy ? m.h[j] >= tp : m.l[j] <= tp;
    if (hitSl) return { t: m.t[filled], r: (-R - COST) / R, endMin: j };
    if (hitTp) return { t: m.t[filled], r: (Math.abs(tp - entry) - COST) / R, endMin: j };
  }
  j = Math.min(j, m.n - 1);
  return { t: m.t[filled], r: ((m.c[j] - entry) * (buy ? 1 : -1) - COST) / R, endMin: j };
}

function summary(tr) {
  if (!tr.length) return 'không có lệnh';
  const x = L.summary(tr.map(t => ({ t: t.t, pnl: t.r, mins: 0 })), 1);
  return `${x.n} lệnh, thắng ${x.win}%, kỳ vọng ${x.exp >= 0 ? '+' : ''}${x.exp}R/lệnh, KTC95 ${x.ci}R`;
}

for (const [name, file] of [['Năm 1 PAXG 12/2024–12/2025', 'PAXGUSDT.json'], ['Năm 2 XAUUSDT 12/2025–12/2026', 'XAUUSDT.json']]) {
  const r = run(file);
  console.log(`\n== ${TF} · ${name} ==`);
  for (const k of Object.keys(r)) console.log(`  ${k.padEnd(8)} ${summary(r[k])}`);
}
