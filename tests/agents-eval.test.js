// Kiểm thử giai đoạn 4: chấm lại nhật ký quyết định của đội Agent bằng giá thật (dữ liệu nến giả lập).
const assert = require('assert');
const path = require('path');
const { evaluatePlan, planOf, summarize, createEvaluator } = require(path.join(__dirname, '..', 'backend', 'agents', 'evaluator.js'));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const T0 = Date.UTC(2026, 11, 8, 10);
const bars = path5 => path5.map((p, i) => ({ t: T0 + i * 300e3, o: p[0], h: p[1], l: p[2], c: p[3] }));
const buy = { dir: 'BUY', from: 99, to: 101, sl: 95, tp: 110, validUntil: new Date(T0 + 4 * 3600e3).toISOString() };
const NOW = T0 + 10 * 86400e3;

test('khớp lệnh rồi chạm TP1 → thắng, R tính sau phí', () => {
  const r = evaluatePlan(buy, bars([[103, 104, 102, 103], [102, 102, 99.5, 100], [100, 111, 100, 110]]), NOW);
  assert.strictEqual(r.status, 'win');
  assert.strictEqual(+r.r.toFixed(3), +((10 - 0.4) / 5).toFixed(3));
});

test('cùng một nến chạm cả SL và TP → tính THUA (bi quan)', () => {
  const r = evaluatePlan(buy, bars([[100, 100, 99.9, 100], [100, 111, 94, 100]]), NOW);
  assert.strictEqual(r.status, 'loss');
  assert(r.r < -1);
});

test('nến lao qua cả vùng vào lẫn SL → khớp rồi thua; hết hạn không khớp → không khớp; chưa hết hạn → chờ', () => {
  assert.strictEqual(evaluatePlan(buy, bars([[103, 104, 94, 96]]), NOW).status, 'loss');
  const r = evaluatePlan({ ...buy, from: 90, to: 91, sl: 85 }, bars([[100, 101, 99, 100], [100, 101, 99, 100]]), NOW);
  assert.strictEqual(r.status, 'not_filled');
  const pending = evaluatePlan({ ...buy, from: 90, to: 91, sl: 85 }, bars([[100, 101, 99, 100]]), T0 + 3600e3);
  assert.strictEqual(pending.status, 'pending', 'chưa hết hạn thì chờ');
});

test('lệnh BÁN: đối xứng', () => {
  const sell = { dir: 'SELL', from: 99, to: 101, sl: 105, tp: 90, validUntil: buy.validUntil };
  assert.strictEqual(evaluatePlan(sell, bars([[98, 100.5, 98, 100], [100, 100, 89, 90]]), NOW).status, 'win');
  assert.strictEqual(evaluatePlan(sell, bars([[98, 100.5, 98, 100], [100, 106, 99, 104]]), NOW).status, 'loss');
});

test('phân nhóm: lệnh AI duyệt / kế hoạch hợp lệ AI từ chối / không chấm kế hoạch công thức đã loại', () => {
  assert.strictEqual(planOf({ decision: 'BUY', entry_zone: { from: 1, to: 2 }, stop_loss: 0.5, take_profit: [3], valid_until: 'x' }).group, 'approved');
  assert.strictEqual(planOf({ decision: 'WAIT', engine: 'agents', watch_plan: { valid: true, direction: 'SELL', entry_zone: { from: 1, to: 2 }, stop_loss: 3, take_profit: [0], valid_until: 'x' } }).group, 'rejected');
  assert.strictEqual(planOf({ decision: 'WAIT', engine: 'formula-only', watch_plan: { valid: false } }), null);
});

test('tổng hợp: tỉ lệ thắng và R trung bình chỉ tính lệnh đã khớp và đã có kết quả', () => {
  const s = summarize([{ status: 'win', r: 1.5 }, { status: 'loss', r: -1.1 }, { status: 'not_filled', r: 0 }, { status: 'pending', r: null }]);
  assert.deepStrictEqual([s.plans, s.filled, s.wins, s.losses, s.notFilled, s.pending, s.winRate, s.avgR], [4, 2, 1, 1, 1, 1, 50, 0.2]);
});

test('chấm nhật ký: quy đổi giá OANDA về giá nguồn nến bằng độ lệch đã lưu; dòng đã có kết quả không tải nến lại', async () => {
  let fetches = 0;
  const source = bars([[100, 100, 99.5, 100], [100, 111, 100, 110]]);   // thang giá nguồn
  const ev = createEvaluator({ getBars: async () => { fetches++; return source; }, now: () => NOW });
  const rows = [{ at: new Date(T0 - 1).toISOString(), tf: 'H1', decision: 'BUY', engine: 'agents', basis: -3,
    entry_zone: { from: 96, to: 98 }, stop_loss: 92, take_profit: [107], valid_until: buy.validUntil, confidence: 70 }];   // giá OANDA = nguồn − 3
  const p1 = await ev(rows);
  assert.strictEqual(p1.approved.wins, 1, JSON.stringify(p1.recent));
  await ev(rows);
  assert.strictEqual(fetches, 1, 'kết quả đã chốt thì không tải lại nến');
});

(async () => {
  let passed = 0;
  for (const { name, fn } of tests) { await fn(); passed++; console.log('  ✓', name); }
  console.log(`\n${passed} kiểm thử chấm hiệu quả thật đạt`);
})().catch(err => { console.error('✗', err.message); process.exitCode = 1; });
