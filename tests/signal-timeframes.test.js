// Kiểm thử: bot phân tích ĐÚNG khung người dùng chọn (trước đây luôn chạy 4H dù chọn M5).
// Chạy dịch vụ tín hiệu thật, chỉ thay nguồn dữ liệu mạng bằng nến dựng sẵn (không gọi mạng).
const assert = require('assert');
const path = require('path');

const svcDir = path.join(__dirname, '..', 'backend', 'services');
const engine = require(path.join(svcDir, 'trendEngine.js'));
const STATS = require(path.join(svcDir, 'backtestStats.js'));
const marketService = require(path.join(svcDir, 'marketService.js'));
const feedService = require(path.join(svcDir, 'feedService.js'));

// Thứ Tư 09/12/2026 10:00:30 UTC: vàng đang mở cửa.
const NOW = Date.UTC(2026, 11, 9, 10, 0, 30);
const realNow = Date.now;
Date.now = () => NOW;

const INTERVAL_MS = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '30m': 1800e3, '1h': 3600e3 };
let livePrice = 110.2;
let lastRequestedInterval = null;

// Nến đi ngang quanh 100 rồi nến vừa đóng phá vỡ lên 110; nến cuối đang chạy.
function synthetic(interval, count) {
  const iv = INTERVAL_MS[interval];
  const current = Math.floor(NOW / iv) * iv;
  const rows = [];
  for (let i = count - 1; i >= 0; i--) {
    const t = current - i * iv;
    let o = 100, c = i % 2 ? 101 : 99;
    if (i === 1) { o = 100; c = 110; }
    if (i === 0) { o = 110; c = livePrice; }
    rows.push([t, String(o), String(Math.max(o, c) + 0.5), String(Math.min(o, c) - 0.5), String(c), '1']);
  }
  return rows;
}

global.fetch = async url => {
  const u = new URL(url);
  const interval = u.searchParams.get('interval');
  lastRequestedInterval = interval;
  const limit = Number(u.searchParams.get('limit'));
  const rows = u.searchParams.get('endTime') ? [] : synthetic(interval, limit);
  return { ok: true, status: 200, json: async () => rows };
};
marketService.getTicker24h = async () => ({ price: livePrice });
feedService.getCalendar = async () => ({ events: [] });

const svc = require(path.join(svcDir, 'signalServiceV2.js'));

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

for (const tf of ['1m', '5m', '15m', '30m', '1h', '4h', '1d']) {
  test(`khung ${tf}: trả về đúng khung đã chọn, số liệu backtest của chính khung đó`, async () => {
    const r = await svc.analyzeCore({ symbol: 'XAUUSD', timeframe: tf });
    assert.strictEqual(r.timeframe, tf);
    assert.strictEqual(r.backtest.winRate, STATS[tf].winRate);
    assert.strictEqual(lastRequestedInterval, engine.paramsFor(tf).source, 'phải tải đúng loại nến gốc của khung');
  });
}

test('M5 (backtest thua sau phí): vẫn nêu thiên hướng TĂNG nhưng không đưa Entry/SL/TP', async () => {
  const r = await svc.analyzeCore({ symbol: 'XAUUSD', timeframe: '5m' });
  assert.strictEqual(STATS['5m'].tier, 'losing');
  assert.strictEqual(r.direction, 'WAIT');
  assert.strictEqual(r.stopLoss, null);
  assert.strictEqual(r.takeProfit1, null);
  assert.strictEqual(r.mtf.bias, 'BUY');
  assert(/không đưa Entry\/SL\/TP/.test(r.conclusion));
});

test('M30 (có lợi thế): phá vỡ vừa đóng → BUY đủ Entry/SL/TP, hết hiệu lực sau đúng 1 nến M30', async () => {
  const r = await svc.analyzeCore({ symbol: 'XAUUSD', timeframe: '30m' });
  assert.strictEqual(r.direction, 'BUY');
  assert(r.stopLoss < r.entry && r.entry < r.takeProfit1);
  const barStart = Math.floor(NOW / 1800e3) * 1800e3;
  assert.strictEqual(r.validUntil, barStart + 1800e3);
});

test('lớp ngoài: v2 ở M5 không đưa Entry → chuyển sang phân tích chuyên sâu; nếu có lệnh thì SL/TP đúng phía và R:R ≥ 1.2', async () => {
  const r = await svc.analyzeSignal({ symbol: 'XAUUSD', timeframe: '5m' });
  assert.strictEqual(r.timeframe, '5m');
  if (r.direction === 'WAIT') {
    assert(/Thiên hướng M5/.test(r.conclusion), 'đứng ngoài thì vẫn phải có nhận định chuyên sâu');
  } else {
    assert.strictEqual(r.engine, 'pro');
    const buy = r.direction === 'BUY';
    assert(buy ? r.stopLoss < r.entry && r.entry < r.takeProfit1 : r.stopLoss > r.entry && r.entry > r.takeProfit1);
    assert(Math.abs(r.takeProfit1 - r.entry) / Math.abs(r.entry - r.stopLoss) >= 1.2 - 1e-9);
  }
});

test('lớp ngoài: v2 đã có lệnh (M30 vừa phá vỡ) thì giữ nguyên lệnh của v2', async () => {
  const r = await svc.analyzeSignal({ symbol: 'XAUUSD', timeframe: '30m' });
  assert.strictEqual(r.engine, 'v2');
  assert.strictEqual(r.direction, 'BUY');
});

test('khung không hợp lệ hoặc thiếu: mặc định 4H, không lỗi', async () => {
  const r = await svc.analyzeCore({ symbol: 'XAUUSD', timeframe: 'abc' });
  assert.strictEqual(r.timeframe, '4h');
});

test('nến ngày vàng tính từ 22:00 UTC (lúc thị trường mở lại), không gộp nhầm cuối tuần', () => {
  const p = engine.paramsFor('1d');
  const hourly = [];
  for (let t = Date.UTC(2026, 11, 7, 0); t < Date.UTC(2026, 11, 9, 0); t += 3600e3) hourly.push({ t, o: 1, h: 2, l: 0.5, c: 1 });
  const bars = engine.toClosedBars(hourly, Date.UTC(2026, 11, 9, 0), p);
  assert(bars.every(b => new Date(b.end).getUTCHours() === 22), 'nến ngày phải đóng lúc 22:00 UTC');
});

(async () => {
  for (const { name, fn } of tests) {
    await fn();
    passed++;
    console.log('  ✓', name);
  }
  console.log(`\n${passed} kiểm thử đa khung đạt`);
  Date.now = realNow;
})().catch(err => {
  console.error('✗', err.message);
  process.exitCode = 1;
});
