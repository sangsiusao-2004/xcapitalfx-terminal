// Chấm TỪNG tín hiệu độc lập (đúng với người dùng bấm lúc bất kỳ), so với cách "xong lệnh là vào tiếp".
const fs = require('fs');
const src = fs.readFileSync(__dirname + '/stress.js', 'utf8');
const sym = process.argv[2];
process.argv[2] = sym;
const body = src.slice(0, src.indexOf('console.log(`\\n==='));
eval(body + `
const flip = s => { const m = x => 2 * s.price - x; return { ...s, dir: s.dir === 'BUY' ? 'SELL' : 'BUY', entry: m(s.entry), sl: m(s.sl), tp: s.tp.map(m) }; };
const act = S.filter(s => s.dir !== 'WAIT');
const run = (list, o) => { const out = []; for (const s of list) { const r = sim(s, o); if (r) out.push({ ...r, t: s.t, s }); } return out; };
console.log('\\n=== ' + sym + ': chấm toàn bộ ' + act.length + ' tín hiệu ===');
let seed = 5; const rnd = () => (seed = seed * 48271 % 2147483647) / 2147483647;
const rows = [];
for (const sp of [0, 0.2, 0.3]) {
  const a = run(act, { spread: sp });
  const c = run(act.map(s => (rnd() < 0.5 ? s : flip(s))), { spread: sp });
  rows.push(row('thuật toán, spread ' + sp, a), row('đồng xu, spread ' + sp, c));
}
console.table(rows);
const a = run(act, { spread: 0.3 });
const g = {};
for (const x of a) { const q = new Date(x.t); (g[q.getUTCFullYear() + ' Q' + (Math.floor(q.getUTCMonth() / 3) + 1)] ||= []).push(x); }
console.table(Object.keys(g).sort().map(k => row(k, g[k])));
console.table(['A', 'B', 'C'].map(gr => row('hạng ' + gr, a.filter(x => gr === (x.s.conf >= 80 ? 'A' : x.s.conf >= 70 ? 'B' : 'C')))));
`);
