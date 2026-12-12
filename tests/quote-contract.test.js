// Hợp đồng dữ liệu giá: mọi khung nhận cùng một bản ghi; thị trường nghỉ không bị gắn nhãn trực tiếp.
const assert = require('assert');
const path = require('path');
const tv = require(path.join(__dirname, '..', 'backend', 'repositories', 'tradingViewRepository.js'));
let calls = 0;
tv.getQuotes = async tickers => {
  calls++;
  return { data: tickers.map(s => ({ s, d: ['X', 3732.06 + calls, 0.5, 3700, 3750, 3690, 10, 'streaming'] })) };
};
const M = require(path.join(__dirname, '..', 'backend', 'services', 'marketService.js'));

(async () => {
  const one = await M.getTicker24h('XAUUSD');
  const [many] = await M.getTickers24h('XAUUSD');
  assert.strictEqual(many, one, 'cùng một bản ghi (giá + giờ nhận) cho header và thanh giá');
  assert.strictEqual(calls, 1, 'không gọi nguồn lần hai trong 2 giây');
  for (const k of ['symbol', 'sourceSymbol', 'source', 'price', 'receivedAt', 'status', 'changeBasis']) assert(one[k] !== undefined, `thiếu ${k}`);
  assert.strictEqual(one.sourceSymbol, 'OANDA:XAUUSD');
  console.log('  ✓ các khung dùng chung một bản ghi giá có đủ nguồn, giờ nhận, trạng thái');

  const at = iso => M.quoteStatus('XAUUSD', 'streaming', new Date(iso));
  assert.strictEqual(at('2026-12-12T10:00:00Z'), 'closed');   // thứ Bảy
  assert.strictEqual(at('2026-12-11T22:30:00Z'), 'closed');   // thứ Sáu tối
  assert.strictEqual(at('2026-12-13T21:00:00Z'), 'closed');   // Chủ nhật trước giờ mở
  assert.strictEqual(at('2026-12-13T22:30:00Z'), 'live');
  assert.strictEqual(M.quoteStatus('XAUUSD', 'delayed_streaming_900', new Date('2026-12-09T10:00:00Z')), 'delayed');
  assert.strictEqual(M.quoteStatus('BTCUSDT', '', new Date('2026-12-12T10:00:00Z')), 'live');
  console.log('  ✓ nghỉ cuối tuần và dữ liệu trễ không được gắn nhãn trực tiếp');
  console.log('\n2 kiểm thử hợp đồng giá đạt');
})().catch(err => { console.error('✗', err.message); process.exitCode = 1; });
