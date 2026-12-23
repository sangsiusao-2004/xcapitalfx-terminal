// Hợp đồng dữ liệu giá: mọi khung nhận cùng một bản ghi; thị trường nghỉ không bị gắn nhãn trực tiếp.
const assert = require('assert');
const path = require('path');
const tv = require(path.join(__dirname, '..', 'backend', 'repositories', 'tradingViewRepository.js'));
const bn = require(path.join(__dirname, '..', 'backend', 'repositories', 'binanceRepository.js'));
bn.getGoldPrice = async () => { throw new Error('không gọi mạng thật khi kiểm thử'); };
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

  // OANDA đổi số thưa: giữa hai lần đổi, giá đi theo Binance; có số OANDA mới thì về đúng số đó.
  const bridge = M.createGoldBridge();
  const q = (price, status = 'live') => ({ symbol: 'XAUUSD', price, change: 1, high: price + 1, low: price - 1, status, conversion: null });
  assert.strictEqual(bridge(q(4000), 4005, 0).conversion, null, 'lần đầu chưa biết OANDA đổi số lúc nào');
  assert.strictEqual(bridge(q(4000), 4007, 2000).price, 4000);
  const anchored = bridge(q(4002), 4007, 4000);
  assert.strictEqual(anchored.price, 4002); assert.strictEqual(anchored.conversion.basis, -5);
  const moved = bridge(q(4002), 4009.5, 6000);
  assert.strictEqual(moved.price, 4004.5); assert.strictEqual(moved.high, 4004.5); assert.strictEqual(moved.conversion.anchorPrice, 4002);
  assert(Math.abs(moved.change - ((4004.5 / (4002 / 1.01)) - 1) * 100) < 1e-9);
  assert.strictEqual(bridge(q(4002), NaN, 8000).price, 4002, 'Binance lỗi thì dùng nguyên giá OANDA');
  assert.strictEqual(bridge(q(4004), 4009.5, 10000).price, 4004, 'mốc OANDA mới');
  assert.strictEqual(bridge(q(4004, 'closed'), 4020, 12000).price, 4004, 'thị trường nghỉ: giá đứng yên');
  assert.strictEqual(bridge(q(4004), 4020, 10000 + 121000).price, 4004, 'OANDA đứng quá lâu: không tự chạy');
  assert.strictEqual(bridge(q(4010), 4021, 200000).conversion, null, 'sau quãng ngừng hỏi phải chờ mốc mới');
  const b2 = M.createGoldBridge();
  b2(q(4000), 4005, 0); b2(q(4001), 4005, 5000);
  const echo = b2(q(4000), 4006, 7000);
  assert.strictEqual(echo.price, 4002, 'nguồn trả lại số cũ: giữ mốc mới');
  assert.strictEqual(b2(q(4001), 4006, 60000, false).price, 4002, 'nguồn lỗi: chạy tiếp từ mốc cuối');
  assert.strictEqual(b2(q(4003), 4009, 62000).conversion, null, 'nguồn lỗi lâu rồi sống lại: không biết số đổi lúc nào, chờ mốc sau');
  console.log('  ✓ giá vàng nối nhịp bằng Binance, luôn về lại đúng giá OANDA');

  // nguồn TradingView bị chặn: vàng vẫn chạy, bạc và dầu bỏ ra chứ không đưa số cũ; hỏi thưa lại
  const realNow = Date.now; let t = realNow() + 1e6; Date.now = () => t;
  let price = 4000, down = false, asked = 0, live = 4010;
  tv.getQuotes = async tickers => { asked++; if (down) throw new Error('403'); return { data: tickers.map(s => ({ s, d: ['X', price, 0.5, 3990, 4050, 3980, 10, 'streaming'] })) }; };
  bn.getGoldPrice = async () => live;
  const realStatus = new Date(t).getUTCDay();
  const get = async () => (await M.getTickers24h('XAUUSD,XAGUSD')).map(x => x.symbol + ':' + x.price);
  if (![0, 5, 6].includes(realStatus)) { // ngày nghỉ thì giá đứng yên, phần này không áp dụng
    await get(); t += 5100; price = 4001; await get();
    const before = asked; t += 2100; live = 4012;
    assert.deepStrictEqual(await get(), ['XAUUSD:4003', 'XAGUSD:4001']); assert.strictEqual(asked, before, 'trong 5 giây không hỏi TradingView lại');
    down = true; t += 5100; live = 4013;
    assert.deepStrictEqual(await get(), ['XAUUSD:4004']);
    const failed = asked; t += 5100; await get(); assert.strictEqual(asked, failed, 'nguồn lỗi thì nghỉ 30 giây');
    t += 130000; await assert.rejects(get(), /Nguồn giá đang bận/);
  }
  Date.now = realNow;
  console.log('  ✓ TradingView bị chặn: vàng chạy tiếp tối đa 2 phút, không đưa số cũ ra như số mới');
  console.log('\n4 kiểm thử hợp đồng giá đạt');
})().catch(err => { console.error('✗', err.message); process.exitCode = 1; });
