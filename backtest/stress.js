const fs = require('fs');
const { goldOpen } = require('./engine');
const sym = process.argv[2];
let K = JSON.parse(fs.readFileSync(`${__dirname}/${sym}.json`)).filter(k => goldOpen(k[0]));
const S = JSON.parse(fs.readFileSync(`${__dirname}/signals-${sym}.json`));

// spread: giá bid/ask thật. delay: số phút người dùng đặt lệnh trễ. slip: trượt giá khi dính SL.
function sim(s, { spread = 0.2, through = 0, delay = 0, slip = 0, expiry = 60, tpIdx = 0, hold = 1440 }) {
  const buy = s.dir === 'BUY', risk = Math.abs(s.entry - s.sl), tp = s.tp[tpIdx];
  const half = spread / 2;
  let j = s.i + 1 + delay, filled = -1;
  for (; j < K.length && j <= s.i + expiry; j++) if (buy ? K[j][3] + half <= s.entry - through : K[j][2] - half >= s.entry + through) { filled = j; break; }
  if (filled < 0) return null;
  for (j = filled; j < K.length && j <= filled + hold; j++) {
    const k = K[j];
    const hitSl = buy ? k[3] - half <= s.sl : k[2] + half >= s.sl;
    const hitTp = j > filled && (buy ? k[2] - half >= tp : k[3] + half <= tp);
    if (hitSl) return { r: -1 - slip / risk, exit: j };
    if (hitTp) return { r: Math.abs(tp - s.entry) / risk, exit: j };
  }
  j = Math.min(j, K.length - 1);
  return { r: (buy ? K[j][4] - half - s.entry : s.entry - K[j][4] - half) / risk, exit: j };
}
function sequence(fn, list = S) {
  const out = []; let busy = -1;
  for (const s of list) { if (s.dir === 'WAIT' || s.i <= busy) continue; const r = fn(s); if (!r) continue; out.push({ ...r, t: s.t }); busy = r.exit; }
  return out;
}
// khoảng tin cậy 95% bằng bootstrap theo tuần (các lệnh gần nhau phụ thuộc nhau)
function ci(tr) {
  const weeks = {};
  for (const x of tr) (weeks[Math.floor(x.t / 604800000)] ||= []).push(x.r);
  const W = Object.values(weeks);
  let seed = 7; const rnd = () => (seed = seed * 48271 % 2147483647) / 2147483647;
  const m = [];
  for (let b = 0; b < 3000; b++) { let s = 0, n = 0; for (let i = 0; i < W.length; i++) { const w = W[Math.floor(rnd() * W.length)]; for (const r of w) { s += r; n++; } } m.push(s / n); }
  m.sort((a, b) => a - b);
  return `${m[75].toFixed(3)} … ${m[2924].toFixed(3)}`;
}
const row = (name, tr) => ({ 'kịch bản': name, n: tr.length, win: +(100 * tr.filter(x => x.r > 0).length / tr.length).toFixed(1), expR: +(tr.reduce((a, x) => a + x.r, 0) / tr.length).toFixed(3), 'KTC 95%': ci(tr) });
console.log(`\n=== ${sym} ${new Date(S[0].t).toISOString().slice(0, 10)} → ${new Date(S.at(-1).t).toISOString().slice(0, 10)} ===`);
console.table([
  row('spread 0.20', sequence(s => sim(s, {}))),
  row('spread 0.30', sequence(s => sim(s, { spread: 0.3 }))),
  row('spread 0.30 + trễ 1 phút', sequence(s => sim(s, { spread: 0.3, delay: 1 }))),
  row('spread 0.30 + trễ 3 phút', sequence(s => sim(s, { spread: 0.3, delay: 3 }))),
  row('spread 0.30 + giá phải xuyên 0.3', sequence(s => sim(s, { spread: 0.3, through: 0.3 }))),
  row('XẤU: spread 0.5, trễ 3p, xuyên 0.3, trượt 0.5', sequence(s => sim(s, { spread: 0.5, delay: 3, through: 0.3, slip: 0.5 }))),
]);
// người dùng thật: 2 lượt/ngày, bấm vào giờ ngẫu nhiên
const byDay = {};
for (const s of S) (byDay[new Date(s.t).toISOString().slice(0, 10)] ||= []).push(s);
const runs = [];
let seed = 11; const rnd = () => (seed = seed * 48271 % 2147483647) / 2147483647;
for (let u = 0; u < 1000; u++) {
  let total = 0, n = 0;
  const days = Object.values(byDay).slice(-64); // ~ 3 tháng giao dịch
  for (const d of days) for (let p = 0; p < 2; p++) { const s = d[Math.floor(rnd() * d.length)]; if (s.dir === 'WAIT') continue; const r = sim(s, { spread: 0.3, delay: 1 }); if (r) { total += r.r; n++; } }
  runs.push({ total, n });
}
runs.sort((a, b) => a.total - b.total);
console.log('Người dùng bấm 2 lần/ngày trong 3 tháng cuối (1000 người giả lập): số lệnh khớp TB', Math.round(runs.reduce((a, r) => a + r.n, 0) / 1000),
  '| tổng R: 10% tệ nhất ≤', runs[100].total.toFixed(1), '| trung vị', runs[500].total.toFixed(1), '| 10% tốt nhất ≥', runs[900].total.toFixed(1), '| tỉ lệ người bị lỗ', (runs.filter(r => r.total < 0).length / 10).toFixed(1) + '%');
