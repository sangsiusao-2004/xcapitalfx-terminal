// "Lý do thiết lập": đủ năm mức giá, căn cứ dừng lỗ đúng với cách tính, bản chữ và bảng cùng một dữ liệu.
const assert = require('assert');
const path = require('path');
const at = p => require(path.join(__dirname, '..', 'backend', p));
const P = at('services/proAnalysis.js');

const base = { atr: 6, levels: { e21: null, e50: null, vwap: null, st: null, bb: { upper: 3750, mid: null, lower: 3700 }, vp: { poc: 3722, vah: 3730, val: 3700 }, fib: null, piv: null, donHigh: 3745, donLow: 3705, swings: { highs: [], lows: [] } } };
const withHigh = price => ({ ...base, levels: { ...base.levels, swings: { highs: [{ price }], lows: [] } } });

// đỉnh quá sát vùng vào → SL bị đẩy ra 1 ATR, lời giải thích phải nói vậy
let s = P.buildSetup('SELL', withHigh(3724), 3716, '5m');
assert.strictEqual(Math.round((s.stopLoss - s.entry) * 100) / 100, 6);
assert(/cách vào 1 ATR \(đỉnh gần nhất quá sát\)/.test(s.stopSource), s.stopSource);
// đỉnh cách hợp lý → đúng là dựa vào đỉnh
s = P.buildSetup('SELL', withHigh(3731), 3716, '5m');
assert.strictEqual(s.stopSource, 'trên đỉnh cấu trúc gần nhất');
// quá xa → 2 ATR
s = P.buildSetup('SELL', withHigh(3790), 3716, '5m');
assert(/2 ATR/.test(s.stopSource), s.stopSource);
// không có đỉnh nào
s = P.buildSetup('SELL', base, 3716, '5m');
assert(/1\.5 ATR/.test(s.stopSource), s.stopSource);
console.log('  ✓ căn cứ dừng lỗ khớp với cách tính mức giá');

const tv = at('repositories/tradingViewRepository.js');
tv.getTechnicals = async () => ({ data: [{ s: 'OANDA:XAUUSD', d: ['XAUUSD', 3716, -0.4, -0.6, -0.7, -0.5, 38, 40, -4, -2, 3727, 3729, 3740, 30, 40, 45, -80, -5, 6] }] });
at('services/marketService.js').getTicker24h = async () => ({ symbol: 'XAUUSD', price: 3716, open: 3730, high: 3745, low: 3714, change: -0.4, volume: 1 });
P.planFor = async () => ({ price: 3716, setup: { ...P.buildSetup('SELL', withHigh(3724), 3716, '5m'), validUntil: 1 }, analysis: {}, news: null, liquidity: { swingHigh: 3724, swingLow: null } });

(async () => {
  const r = await at('services/aiService.js').analyzeSignal({ symbol: 'XAUUSD', timeframe: '5m' });
  assert.strictEqual(r.direction, 'SELL');
  assert.deepStrictEqual(r.setupNote.levels.map(l => l.label), ['Vào', 'SL', 'TP1', 'TP2', 'TP3']);
  assert.strictEqual(r.setupNote.header, 'H1, M15, M5 cùng BÁN');
  assert(/quá 10 phút chưa khớp/.test(r.setupNote.cancel), r.setupNote.cancel);
  assert(Math.abs(r.validUntil - Date.now() - 600000) < 5000, 'lệnh có hạn đúng 10 phút');
  assert(r.conclusion.split('\n').length <= 12, 'bản chữ phải gọn');
  assert(!/thanh khoản|dòng tiền/.test(r.conclusion));
  console.log('  ✓ lệnh có hướng trả về ghi chú gọn đủ năm mức giá');
  console.log('\n2 kiểm thử ghi chú lệnh đạt');
})().catch(err => { console.error('✗', err.message); process.exitCode = 1; });
