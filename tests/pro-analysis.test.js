// Kiểm thử bộ chỉ báo và phân tích kỹ thuật chuyên sâu (dữ liệu tổng hợp, không gọi mạng).
const assert = require('assert');
const path = require('path');
const I = require(path.join(__dirname, '..', 'backend', 'services', 'indicators.js'));
const P = require(path.join(__dirname, '..', 'backend', 'services', 'proAnalysis.js'));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

function bars(n, { drift = 0, vol = 3, seed = 5, start = 3000, buyShare = 0.5 } = {}) {
  let s = seed; const rnd = () => (s = s * 48271 % 2147483647) / 2147483647;
  const out = []; let p = start; const t0 = Date.UTC(2026, 0, 5);
  for (let i = 0; i < n; i++) {
    const o = p; const c = o + drift + (rnd() - 0.5) * 2 * vol; const v = 100 + rnd() * 50;
    out.push({ t: t0 + i * 36e5, o, h: Math.max(o, c) + rnd() * vol, l: Math.min(o, c) - rnd() * vol, c, v, tb: v * (c > o ? buyShare + 0.1 : buyShare - 0.1) });
    p = c;
  }
  return out;
}

test('RSI: chuỗi chỉ tăng → 100; chỉ giảm → 0; EMA hội tụ về giá trị hằng', () => {
  const up = Array.from({ length: 40 }, (_, i) => 100 + i);
  assert.strictEqual(I.last(I.rsi(up)), 100);
  assert.strictEqual(I.last(I.rsi(up.map(x => -x))), 0);
  assert(Math.abs(I.last(I.ema(new Array(100).fill(7), 20)) - 7) < 1e-9);
});

test('MACD dương trong xu hướng tăng, âm trong xu hướng giảm; Supertrend đúng chiều', () => {
  const u = bars(300, { drift: 1.2 }); const d = bars(300, { drift: -1.2, start: 4000 });
  assert(I.last(I.macd(u.map(x => x.c)).line) > 0);
  assert(I.last(I.macd(d.map(x => x.c)).line) < 0);
  assert.strictEqual(I.last(I.supertrend(u).dir), 1);
  assert.strictEqual(I.last(I.supertrend(d).dir), -1);
});

test('Volume Profile: POC nằm ở vùng giá có nhiều khối lượng nhất', () => {
  const b = [];
  for (let i = 0; i < 120; i++) { const mid = i % 3 === 0 ? 2050 : 2000; b.push({ t: i, o: mid, h: mid + 1, l: mid - 1, c: mid, v: mid === 2000 ? 500 : 10 }); }
  const vp = I.volumeProfile(b, 120, 40);
  assert(Math.abs(vp.poc - 2000) < 3, `POC ${vp.poc}`);
  assert(vp.val <= 2000 && vp.vah >= 2000);
});

test('mẫu nến: nhấn chìm tăng, pin bar rút chân, doji', () => {
  assert.strictEqual(I.candlePattern([{ o: 10, h: 10.2, l: 8.9, c: 9 }, { o: 8.9, h: 10.6, l: 8.8, c: 10.5 }]).bias, 1);
  assert.match(I.candlePattern([{ o: 10, h: 10.5, l: 9.5, c: 10.2 }, { o: 10.1, h: 10.2, l: 8, c: 10.15 }]).name, /Hammer/);
  assert.match(I.candlePattern([{ o: 10, h: 11, l: 9, c: 10.5 }, { o: 10, h: 11.5, l: 8.5, c: 10.02 }]).name, /Doji|Inside/);
});

test('phân kỳ RSI giảm: giá đỉnh sau cao hơn, RSI thấp hơn', () => {
  const sw = { highs: [{ i: 250, price: 100 }, { i: 280, price: 105 }], lows: [] };
  const r = new Array(300).fill(50); r[250] = 75; r[280] = 62;
  const div = I.rsiDivergence(new Array(300).fill({}), r, sw);
  assert.strictEqual(div.type, 'bearish');
});

test('xu hướng TĂNG rõ: điểm dương; kế hoạch MUA có SL dưới vùng vào, TP trên, R:R tính đúng', () => {
  const b = bars(320, { drift: 1.0, buyShare: 0.6 });
  const price = I.last(b).c;
  const a = P.analyzeBars(b, { tf: '1h', htfBars: bars(260, { drift: 4, seed: 9 }), daily: b[b.length - 2], price });
  assert(a.score >= 20, `điểm ${a.score}`);
  assert(['TĂNG', 'TĂNG MẠNH'].includes(P.biasLabel(a.score)));
  const s = P.buildSetup('BUY', a, price, '1h');
  assert(s.stopLoss < s.entryZone.from && s.takeProfit[0] > s.entry && s.takeProfit[1] > s.takeProfit[0]);
  assert(Math.abs(s.rr[0] - (s.takeProfit[0] - s.entry) / (s.entry - s.stopLoss)) < 0.02);
  assert(s.riskPips >= Math.round(a.atr * 10) - 1, 'dừng lỗ tối thiểu 1 ATR');
  assert(s.confluence.length >= 1);
});

test('xu hướng GIẢM rõ: điểm âm; kế hoạch BÁN đối xứng', () => {
  const b = bars(320, { drift: -1.0, start: 4000, buyShare: 0.4 });
  const price = I.last(b).c;
  const a = P.analyzeBars(b, { tf: '1h', htfBars: bars(260, { drift: -4, seed: 9, start: 5000 }), daily: b[b.length - 2], price });
  assert(a.score <= -20, `điểm ${a.score}`);
  const s = P.buildSetup('SELL', a, price, '1h');
  assert(s.stopLoss > s.entryZone.to && s.takeProfit[0] < s.entry && s.takeProfit[1] < s.takeProfit[0]);
});

test('điểm tổng hợp luôn nằm trong −100…+100 trên nhiều thị trường ngẫu nhiên', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const b = bars(300, { drift: ((seed % 5) - 2) * 0.6, seed });
    const a = P.analyzeBars(b, { tf: '15m', htfBars: null, daily: null, price: I.last(b).c });
    assert(a.score >= -100 && a.score <= 100 && Number.isFinite(a.score), `seed ${seed}: ${a.score}`);
  }
});

test('Fibonacci: nhịp tăng và nhịp giảm 3688.20 ↔ 3745.40 cho mức hồi đúng; biên độ 0 hoặc thiếu đỉnh/đáy → null', () => {
  const near = (a, b) => assert(Math.abs(a - b) < 0.01, `${a} != ${b}`);
  const up = I.fibonacci({ highs: [{ i: 20, price: 3745.4 }], lows: [{ i: 10, price: 3688.2 }] });
  assert.strictEqual(up.direction, 'up'); near(up.f382, 3723.55); near(up.f618, 3710.05);
  const down = I.fibonacci({ highs: [{ i: 10, price: 3745.4 }], lows: [{ i: 20, price: 3688.2 }] });
  assert.strictEqual(down.direction, 'down'); near(down.f382, 3710.05); near(down.f618, 3723.55);
  assert.strictEqual(I.fibonacci({ highs: [{ i: 2, price: 10 }], lows: [{ i: 1, price: 10 }] }), null);
  assert.strictEqual(I.fibonacci({ highs: [], lows: [{ i: 1, price: 10 }] }), null);
});

(async () => {
  let passed = 0;
  for (const { name, fn } of tests) { await fn(); passed++; console.log('  ✓', name); }
  console.log(`\n${passed} kiểm thử phân tích chuyên sâu đạt`);
})().catch(err => { console.error('✗', err.message); process.exitCode = 1; });
