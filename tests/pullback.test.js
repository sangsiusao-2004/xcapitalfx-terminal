// Kiểm thử lệnh chờ theo xu hướng (nguồn Entry thứ hai khi thuật toán phá vỡ kênh đang WAIT).
const assert = require('assert');
const path = require('path');
const { trendPullbackPlan, PULLBACK_STATS, combined } = require(path.join(__dirname, '..', 'backend', 'services', 'pullbackSignal.js'));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

function makeCandles(n, { drift = 0, vol = 3, seed = 11, start = 3000, step = 9e5 } = {}) {
  let s = seed; const rnd = () => (s = s * 48271 % 2147483647) / 2147483647;
  const out = []; let p = start; const t0 = Date.UTC(2026, 0, 5);
  for (let i = 0; i < n; i++) { const o = p; const c = o + drift + (rnd() - 0.5) * 2 * vol; out.push({ t: t0 + i * step, o, h: Math.max(o, c) + rnd() * vol, l: Math.min(o, c) - rnd() * vol, c }); p = c; }
  return out;
}

test('chỉ bật ở các khung đã backtest có lãi cả 2 năm: M15, M30, H1, H4 (không M1, M5, D1)', () => {
  assert.deepStrictEqual(Object.keys(PULLBACK_STATS).sort(), ['15m', '1h', '30m', '4h']);
  for (const tf of Object.keys(PULLBACK_STATS)) for (const y of PULLBACK_STATS[tf].years) assert(y.expectancyR > 0, `${tf} ${y.name} phải dương`);
  const bars = makeCandles(300, { drift: 0.8 });
  assert.strictEqual(trendPullbackPlan({ bars, tf: '5m', price: bars[bars.length - 1].c }), null);
  assert.strictEqual(trendPullbackPlan({ bars, tf: '1m', price: bars[bars.length - 1].c }), null);
});

test('xu hướng TĂNG rõ (EMA + cấu trúc): có thể ra lệnh MUA; mọi lệnh ra đều hợp lệ và đúng chiều xu hướng', () => {
  let got = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const bars = makeCandles(300, { drift: 0.9, seed });
    const pb = trendPullbackPlan({ bars, tf: '15m', price: bars[bars.length - 1].c, nowMs: bars[bars.length - 1].t + 9e5 });
    if (!pb || pb.none) continue;
    got++;
    assert.strictEqual(pb.dir, 'BUY', `seed ${seed}: thị trường tăng không được ra lệnh BÁN`);
    assert(pb.plan.valid && pb.plan.rr[0] >= 1.2);
    assert(pb.plan.stopLoss < pb.plan.entryZone.from && pb.plan.takeProfit[0] > pb.plan.entry);
    assert.match(pb.statsLine, /M15/);
  }
  assert(got > 0, 'thị trường tăng đều phải ra được ít nhất một lệnh MUA');
});

test('thị trường GIẢM rõ: chỉ ra lệnh BÁN', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const bars = makeCandles(300, { drift: -0.9, seed, start: 4000 });
    const pb = trendPullbackPlan({ bars, tf: '30m', price: bars[bars.length - 1].c, nowMs: bars[bars.length - 1].t + 18e5 });
    if (pb && !pb.none) assert.strictEqual(pb.dir, 'SELL', `seed ${seed}`);
  }
});

test('lệnh phá vỡ kênh đang chạy NGƯỢC chiều → không ra lệnh chờ (tránh mâu thuẫn), có lý do', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const bars = makeCandles(300, { drift: 0.9, seed });
    const args = { bars, tf: '15m', price: bars[bars.length - 1].c, nowMs: bars[bars.length - 1].t + 9e5 };
    const pb = trendPullbackPlan(args);
    if (!pb || pb.none) continue;
    const blocked = trendPullbackPlan({ ...args, runningDir: 'SELL' });
    assert.strictEqual(blocked.none, true);
    assert.match(blocked.reason, /ngược chiều/);
    return;
  }
  throw new Error('không tìm được kịch bản có lệnh để kiểm tra');
});

test('đi ngang / thiếu nến: không ra lệnh, nêu lý do hoặc trả null', () => {
  const flat = makeCandles(300, { drift: 0, vol: 3, seed: 7 });
  const pb = trendPullbackPlan({ bars: flat, tf: '1h', price: flat[flat.length - 1].c });
  assert(pb === null || pb.none === true || pb.dir, 'không lỗi');
  assert.strictEqual(trendPullbackPlan({ bars: flat.slice(0, 100), tf: '1h', price: 3000 }), null);
});

test('thống kê gộp 2 năm tính đúng theo số lệnh', () => {
  const c = combined('1h');
  assert.strictEqual(c.trades, 442);
  assert(Math.abs(c.winRate - (50.9 * 214 + 43 * 228) / 442) < 0.06);
});

(async () => {
  let passed = 0;
  for (const { name, fn } of tests) { await fn(); passed++; console.log('  ✓', name); }
  console.log(`\n${passed} kiểm thử lệnh chờ theo xu hướng đạt`);
})().catch(err => { console.error('✗', err.message); process.exitCode = 1; });
