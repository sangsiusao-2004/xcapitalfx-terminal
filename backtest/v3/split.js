// Tách kết quả theo hướng lệnh và theo nửa năm, cho các chiến lược được chọn (chỉ dữ liệu năm 1).
const path = require('path'); const L = require('./lib3'); const S = require('./strategies3');
const DATA = process.env.DATA_DIR; const file = process.argv[2] || 'PAXGUSDT.json';
const m1 = L.loadMinutes(path.join(DATA, file)); const ctx = L.buildContext(m1);
for (const name of (process.argv[3] || 'nyORB,londonBreakout,randomLong').split(',')) {
  for (const sl of [15, 20]) {
    const tr = L.execute(m1, S[name](ctx), { tp: 10, sl, cost: 0.4, maxHoldMin: 720 });
    const mid = tr.length ? tr[Math.floor(tr.length / 2)].t : 0;
    const part = (f) => { const x = L.summary(tr.filter(f), sl); return x.n ? `${x.n}/${x.win}%/${x.exp}` : '-'; };
    console.log(name.padEnd(16), 'SL', sl, '| MUA', part(t => t.dir === 1).padEnd(16), '| BÁN', part(t => t.dir === -1).padEnd(16), '| nửa đầu', part(t => t.t < mid).padEnd(16), '| nửa sau', part(t => t.t >= mid).padEnd(16), '| giữ (phút, trung vị)', L.summary(tr, sl).medianHoldMin);
  }
}
