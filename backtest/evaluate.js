const fs = require('fs');
const { goldOpen } = require('./engine');
const sym = process.argv[2];
const gold = sym === 'XAUUSDT';
let K = JSON.parse(fs.readFileSync(`${__dirname}/${sym}.json`));
if (gold) K = K.filter(k => goldOpen(k[0]));
const S = JSON.parse(fs.readFileSync(`${__dirname}/signals-${sym}.json`));

// Mô phỏng 1 lệnh trên nến 1 phút. Trả về R (bội số rủi ro) trước phí.
function sim(s, { expiry = 60, tpIdx = 0, hold = 1440, optimistic = false } = {}) {
  const buy = s.dir === 'BUY';
  let j = s.i + 1, filled = -1;
  for (; j < K.length && j <= s.i + expiry; j++) if (buy ? K[j][3] <= s.entry : K[j][2] >= s.entry) { filled = j; break; }
  if (filled < 0) return null;
  const risk = Math.abs(s.entry - s.sl), tp = s.tp[tpIdx];
  for (j = filled; j < K.length && j <= filled + hold; j++) {
    const k = K[j];
    const hitSl = buy ? k[3] <= s.sl : k[2] >= s.sl;
    const hitTp = (j > filled || optimistic) && (buy ? k[2] >= tp : k[3] <= tp);
    if (hitSl && !(optimistic && hitTp)) return { r: -1, exit: j, risk };
    if (hitTp) return { r: Math.abs(tp - s.entry) / risk, exit: j, risk };
  }
  j = Math.min(j, K.length - 1);
  return { r: (buy ? K[j][4] - s.entry : s.entry - K[j][4]) / risk, exit: j, risk };
}

// Chuỗi 3 tầng đúng như giao diện: tổng rủi ro = 1R.
function simLadder(s, { expiry = 10, hold = 1440 } = {}) {
  const buy = s.dir === 'BUY', adv = buy ? -1 : 1;
  const step = Math.abs(s.entry - s.sl) / 5.5;
  const legs = [0, 1, 2].map(n => ({ p: s.entry + adv * step * n, on: false }));
  const size = 1 / legs.reduce((a, l) => a + Math.abs(l.p - s.sl), 0);
  const tp = s.tp[0];
  let started = -1;
  for (let j = s.i + 1; j < K.length; j++) {
    const k = K[j];
    if (started < 0 && j > s.i + expiry) return null;
    if (started >= 0 && j > started + hold) { return { r: legs.filter(l => l.on).reduce((a, l) => a + (buy ? k[4] - l.p : l.p - k[4]) * size, 0), exit: j, risk: Math.abs(s.entry - s.sl) }; }
    let justFirst = false;
    for (const l of legs) if (!l.on && (buy ? k[3] <= l.p : k[2] >= l.p)) { l.on = true; if (started < 0) { started = j; justFirst = true; } }
    if (started < 0) continue;
    const on = legs.filter(l => l.on);
    const pnl = x => on.reduce((a, l) => a + (buy ? x - l.p : l.p - x) * size, 0);
    if (buy ? k[3] <= s.sl : k[2] >= s.sl) return { r: pnl(s.sl), exit: j, risk: Math.abs(s.entry - s.sl) };
    if (!justFirst && (buy ? k[2] >= tp : k[3] <= tp)) return { r: pnl(tp), exit: j, risk: Math.abs(s.entry - s.sl) };
  }
  return null;
}

// chỉ giữ một lệnh tại một thời điểm
function sequence(signals, fn) {
  const trades = []; let busyUntil = -1;
  for (const s of signals) {
    if (s.dir === 'WAIT' || s.i <= busyUntil) continue;
    const res = fn(s);
    if (!res) continue;
    trades.push({ ...res, t: s.t, s });
    busyUntil = res.exit;
  }
  return trades;
}

function stats(trades, cost) {
  const rs = trades.map(x => x.r - cost(x));
  const n = rs.length;
  const sum = rs.reduce((a, b) => a + b, 0);
  const wins = rs.filter(r => r > 0);
  const gl = -rs.filter(r => r < 0).reduce((a, b) => a + b, 0);
  let peak = 0, eq = 0, dd = 0, streak = 0, worst = 0;
  for (const r of rs) { eq += r; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); streak = r < 0 ? streak + 1 : 0; worst = Math.max(worst, streak); }
  const sd = Math.sqrt(rs.reduce((a, r) => a + (r - sum / n) ** 2, 0) / (n - 1));
  return { n, win: +(100 * wins.length / n).toFixed(1), expR: +(sum / n).toFixed(3), totalR: +sum.toFixed(0), PF: +(wins.reduce((a, b) => a + b, 0) / gl).toFixed(2), maxDD: +dd.toFixed(0), streak: worst, t: +(sum / n / (sd / Math.sqrt(n))).toFixed(1) };
}

// phí khứ hồi quy ra R
const COSTS = gold
  ? { 'không phí': () => 0, 'spread 0.20': x => 0.20 / x.risk, 'spread 0.35': x => 0.35 / x.risk }
  : { 'không phí': () => 0, 'phí 0.04%': x => x.s.entry * 0.0004 / x.risk, 'phí 0.10%': x => x.s.entry * 0.001 / x.risk };
const main = Object.keys(COSTS)[1];

console.log(`\n===== ${sym}: ${new Date(S[0].t).toISOString().slice(0, 10)} → ${new Date(S.at(-1).t).toISOString().slice(0, 10)} =====`);
const act = S.filter(s => s.dir !== 'WAIT');
const med = a => a.slice().sort((x, y) => x - y)[a.length >> 1];
console.log('Khoảng cách trung vị: SL', med(act.map(s => Math.abs(s.entry - s.sl))).toFixed(2), '| TP1', med(act.map(s => Math.abs(s.tp[0] - s.entry))).toFixed(2), '| R:R TP1', med(act.map(s => Math.abs(s.tp[0] - s.entry) / Math.abs(s.entry - s.sl))).toFixed(2), '| entry cách giá', med(act.map(s => Math.abs(s.entry - s.price))).toFixed(2));

const rows = [];
const add = (name, trades) => { for (const [c, fn] of Object.entries(COSTS)) rows.push({ 'kịch bản': name, 'phí': c, ...stats(trades, fn) }); };
const base = sequence(S, s => sim(s));
add('TP1, chờ khớp 60p', base);
add('TP1, chờ khớp 24h', sequence(S, s => sim(s, { expiry: 1440 })));
add('TP1 (giả định lạc quan)', sequence(S, s => sim(s, { optimistic: true })));
add('Giữ tới TP2', sequence(S, s => sim(s, { tpIdx: 1 })));
add('Giữ tới TP3', sequence(S, s => sim(s, { tpIdx: 2 })));
add('Chuỗi 3 tầng', sequence(S, s => simLadder(s)));
console.table(rows);

// đối chứng: cùng thời điểm, cùng khoảng cách, đảo chiều / tung đồng xu
const flip = s => { const d = s.price - s.entry; const m = x => (x === undefined ? x : 2 * s.price - x); return { ...s, dir: s.dir === 'BUY' ? 'SELL' : 'BUY', entry: m(s.entry), sl: m(s.sl), tp: s.tp.map(m) }; };
const cmp = [{ 'đối chứng': 'THUẬT TOÁN', ...stats(base, COSTS[main]) }];
cmp.push({ 'đối chứng': 'Đảo ngược hướng', ...stats(sequence(S, s => sim(flip(s))), COSTS[main]) });
const coin = [];
for (let seed = 1; seed <= 20; seed++) {
  let x = seed * 2654435761 % 2147483647;
  const rnd = () => (x = x * 48271 % 2147483647) / 2147483647;
  coin.push(stats(sequence(S, s => sim(rnd() < 0.5 ? s : flip(s))), COSTS[main]));
}
const mean = k => +(coin.reduce((a, c) => a + c[k], 0) / coin.length).toFixed(3);
const es = coin.map(c => c.expR).sort((a, b) => a - b);
cmp.push({ 'đối chứng': 'Tung đồng xu (TB 20 lần)', n: Math.round(mean('n')), win: mean('win'), expR: mean('expR'), totalR: Math.round(mean('totalR')), PF: mean('PF'), maxDD: Math.round(mean('maxDD')) });
console.table(cmp);
console.log('Kỳ vọng R của đồng xu: thấp nhất', es[0], 'cao nhất', es.at(-1));

const by = (label, key) => {
  const g = {};
  for (const x of base) (g[key(x)] ||= []).push(x);
  console.table(Object.keys(g).sort().map(k => ({ [label]: k, ...stats(g[k], COSTS[main]) })));
};
by('độ tin cậy', x => (x.s.conf >= 80 ? 'A (80+)' : x.s.conf >= 70 ? 'B (70-79)' : x.s.conf >= 55 ? 'C (55-69)' : 'D (<55)'));
by('hướng', x => x.s.dir);
by('tháng', x => new Date(x.t).toISOString().slice(0, 7));
