// Kiểm thử Trade Quality: điểm hoàn toàn từ số đo của lệnh, không có điểm nền cố định; mỗi mục có lý do.
const assert = require('assert');
const path = require('path');
const { scoreQuality, qualityLines } = require(path.join(__dirname, '..', 'backend', 'services', 'signalQuality.js'));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const labels = { higher: 'H1', setup: 'M15', entry: 'M5' };
const good = {
  direction: 'BUY', mtf: { bias: 'BUY', setup: 'BUY', entry: 'BUY' }, labels, indicatorScore: 10,
  indicators: { rsi: 58, macd: 1.2, macdSignal: 0.8 }, zone: 'discount', adx: 30,
  setup: { rr: [2.1], entryType: 'pullback', confluence: ['EMA21', 'VWAP', 'Fibo 0.618'], confluenceCount: 3, stopAtr: 1.6 },
};

test('lệnh hoàn hảo đạt 100: đủ đa khung, chỉ báo mạnh, R:R ≥ 2, 3 mốc hội tụ, mua vùng rẻ, SL 1.6 ATR, RSI/MACD thuận', () => {
  assert.strictEqual(scoreQuality(good).score, 100);
});

test('không có điểm nền: mọi thứ ngược/thiếu thì về 0, không phải 50', () => {
  const q = scoreQuality({ direction: 'BUY', mtf: { bias: 'SELL', setup: 'SELL', entry: 'SELL' }, labels, indicatorScore: 0, indicators: { rsi: 80, macd: -1, macdSignal: 0 }, zone: 'premium', setup: { rr: [0.9], entryType: 'market', stopAtr: 0.5 } });
  assert.strictEqual(q.score, 0);
});

test('mua khi RSI quá mua, MACD ngược, ở vùng giá cao, R:R thấp → điểm thấp và nêu đúng lý do', () => {
  const q = scoreQuality({ ...good, indicators: { rsi: 76, macd: -0.5, macdSignal: 0.1 }, zone: 'premium', setup: { ...good.setup, rr: [1.1] } });
  assert(q.score < 70, `điểm ${q.score}`);
  const text = qualityLines(q).join(' | ');
  assert(/RSI 76 quá mua/.test(text) && /ngược chiều lệnh/.test(text) && /premium/.test(text) && /1:1.1/.test(text), text);
});

test('trừ điểm: tin USD mạnh trong 60 phút (−15), phân kỳ ngược chiều (−8), ADX < 18 (−5)', () => {
  const base = scoreQuality(good).score;
  const q = scoreQuality({ ...good, adx: 12, news: { title: 'CPI m/m', minutes: 20 }, divergence: { type: 'bearish', text: 'Phân kỳ GIẢM' } });
  assert.strictEqual(q.score, base - 28);
  assert(qualityLines(q).some(l => /CPI m\/m.*sau 20 phút/.test(l)));
});

test('lệnh BÁN chấm đối xứng: bán ở vùng giá cao được cộng, RSI 40 và MACD dưới tín hiệu là thuận', () => {
  const q = scoreQuality({ ...good, direction: 'SELL', mtf: { bias: 'SELL', setup: 'SELL', entry: 'SELL' }, zone: 'premium', indicators: { rsi: 40, macd: -1, macdSignal: 0 } });
  assert.strictEqual(q.score, 100);
});

test('điểm luôn trong 0–100 và mỗi mục đều có lý do', () => {
  for (let i = 0; i < 200; i++) {
    const r = k => [0, 1, 2][(i * k) % 3];
    const dirs = ['BUY', 'SELL', 'WAIT'];
    const q = scoreQuality({ direction: i % 2 ? 'BUY' : 'SELL', mtf: { bias: dirs[r(1)], setup: dirs[r(2)], entry: dirs[r(3)] }, labels, indicatorScore: (i % 13) - 6,
      indicators: { rsi: 20 + (i % 60), macd: (i % 5) - 2, macdSignal: 0 }, zone: ['premium', 'discount', 'equilibrium'][r(5)], adx: i % 40,
      setup: { rr: [(i % 30) / 10], entryType: i % 3 ? 'pullback' : 'market', confluence: ['A'], confluenceCount: i % 5, stopAtr: (i % 35) / 10 }, news: i % 7 === 0 ? { title: 'NFP', minutes: 10 } : null });
    assert(q.score >= 0 && q.score <= 100);
    q.parts.forEach(p => assert(p.reason && p.reason.length > 3));
  }
});

(async () => {
  let passed = 0;
  for (const { name, fn } of tests) { await fn(); passed++; console.log('  ✓', name); }
  console.log(`\n${passed} kiểm thử Trade Quality đạt`);
})().catch(err => { console.error('✗', err.message); process.exitCode = 1; });
