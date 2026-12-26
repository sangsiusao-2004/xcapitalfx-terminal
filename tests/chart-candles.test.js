// Nến của biểu đồ lệnh: quy về giá OANDA, bỏ lúc vàng nghỉ, đủ nến sau cuối tuần. Không gọi mạng.
const assert = require('assert');
const path = require('path');
const at = p => require(path.join(__dirname, '..', 'backend', p));
const MS = { '1m': 6e4, '1h': 36e5, '4h': 144e5, '1d': 864e5 };
const realNow = Date.now;
let clock = 0;
Date.now = () => clock;

let calls = 0, down = false, oanda = 3705;
global.fetch = async url => {
  calls++;
  if (down) return { ok: false, status: 500 };
  const q = new URL(url).searchParams;
  const ms = MS[q.get('interval')];
  const limit = Number(q.get('limit'));
  const end = Math.floor(Number(q.get('endTime') || clock) / ms) * ms;
  const rows = Array.from({ length: limit }, (_, i) => { const t = end - (limit - 1 - i) * ms; return [t, '3700', '3702', '3698', '3701', '1']; });
  return { ok: true, json: async () => rows };
};
at('services/marketService.js').getTicker24h = async () => ({ price: oanda });
const { getCandles, goldOpen, _cache } = at('services/chartService.js');

(async () => {
  // mùa đông New York đóng 22:00 UTC, mở lại 23:00 UTC Chủ nhật; mùa hè sớm hơn một giờ
  assert.deepStrictEqual(['2026-12-18T21:59Z', '2026-12-18T22:00Z', '2026-12-20T22:59Z', '2026-12-20T23:00Z'].map(d => goldOpen(Date.parse(d))), [true, false, false, true]);
  assert.deepStrictEqual(['2026-07-17T20:59Z', '2026-07-17T21:00Z', '2026-07-19T21:59Z', '2026-07-19T22:00Z'].map(d => goldOpen(Date.parse(d))), [true, false, false, true]);
  console.log('  ✓ giờ nghỉ cuối tuần đúng cả mùa đông lẫn mùa hè');

  clock = Date.parse('2026-12-22T07:12:00Z');
  const [a, b] = await Promise.all([getCandles('XAUUSD', '1h'), getCandles('xauusd', '1h')]);
  assert.strictEqual(calls, 1); assert.strictEqual(a, b);
  const end = a.bars[a.bars.length - 1];
  assert.strictEqual(end[0] * 1000, Date.parse('2026-12-22T07:00Z'), 'giữ nến đang chạy');
  assert.deepStrictEqual(end.slice(1), [3704, 3706, 3702, 3705], 'nến cuối đóng đúng giá OANDA');
  assert.strictEqual(a.basis, 4);
  assert(a.bars.every(r => goldOpen(r[0] * 1000)) && a.bars.length === 500);
  console.log('  ✓ quy đổi giá OANDA, bỏ nến cuối tuần, khách cùng lúc dùng chung một lượt hỏi');

  clock = Date.parse('2026-12-20T12:00:00Z'); _cache.clear();
  const sun = await getCandles('XAUUSD', '1m');
  assert.strictEqual(sun.bars[sun.bars.length - 1][0] * 1000, Date.parse('2026-12-18T21:59Z'), 'cuối tuần dừng ở nến chốt phiên');
  assert.strictEqual(sun.bars.length, 500);
  for (let i = 1; i < sun.bars.length; i++) assert(sun.bars[i][0] > sun.bars[i - 1][0], 'nến phải tăng dần');
  console.log('  ✓ mở web cuối tuần vẫn đủ nến M1');

  const btc = await getCandles('BTCUSDT', '1h');
  assert.strictEqual(btc.basis, 0);
  assert.strictEqual(btc.bars[btc.bars.length - 1][0] * 1000, clock, 'Bitcoin chạy cả cuối tuần');
  assert.strictEqual((await getCandles('BTCUSDT', '1m', '5000')).bars.length, 5000, 'đủ nến 1 phút cho 3 ngày');
  assert.strictEqual((await getCandles('BTCUSDT', '1m', '999999')).bars.length, 500, 'số nến lạ thì dùng mặc định');
  for (const [s, t] of [['XAGUSD', '1h'], ['XAUUSD', '1w'], ['XAUUSD', 'x'], ['constructor', '1h'], [null, null]]) assert.strictEqual(getCandles(s, t), null);

  _cache.clear(); oanda = NaN;
  await assert.rejects(getCandles('XAUUSD', '1h'), /OANDA/);
  oanda = 3705; down = true; _cache.clear();
  await assert.rejects(getCandles('XAUUSD', '1h'), /Không lấy được nến/);
  down = false;
  await getCandles('XAUUSD', '1h');
  console.log('  ✓ thiếu giá hoặc nguồn lỗi thì báo lỗi, không vẽ nến lệch; lần sau thử lại được');
  Date.now = realNow;
  console.log('\n4 kiểm thử nến biểu đồ lệnh đạt');
  process.exit(0);
})().catch(err => { console.error('✗', err.stack); process.exit(1); });
