// Kiểm thử thuật toán v2 (backend/services/trendEngine.js) bằng dữ liệu dựng sẵn.
const assert = require('assert');
const path = require('path');
const E = require(path.join(__dirname, '..', 'backend', 'services', 'trendEngine.js'));

const H = 3600000;
const H4 = 4 * H;
// Thứ Hai 00:00 UTC, vàng đang mở cửa
const START = Date.UTC(2026, 0, 5, 0, 0, 0);

// Dựng nến giờ từ danh sách giá đóng 4H: mỗi nến 4H gồm 4 nến giờ đi thẳng tới giá đóng.
function hourlyFrom(closes4h, width = 1) {
  const out = [];
  let t = START;
  let prev = closes4h[0];
  const bucketOpen = s => [0, 1, 2, 3].every(k => E.goldOpen(s + k * H));
  for (const c of closes4h) {
    while (!bucketOpen(t)) t += H4; // mỗi giá đóng chiếm trọn một nến 4H đang mở cửa
    for (let k = 0; k < 4; k++) {
      const o = prev + ((c - prev) * k) / 4;
      const cl = prev + ((c - prev) * (k + 1)) / 4;
      out.push({ t, o, h: Math.max(o, cl) + width / 2, l: Math.min(o, cl) - width / 2, c: cl });
      t += H;
    }
    prev = c;
  }
  return out;
}
const sideways = n => Array.from({ length: n }, (_, i) => 100 + (i % 2 ? 1 : -1));
const closeTimeOf = hourly => Math.floor(hourly[hourly.length - 1].t / H4) * H4 + H4;

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('  ✓', name); };

console.log('Thuật toán v2 (theo xu hướng 4H)');

test('thị trường đi ngang: WAIT, trả về kênh đỉnh/đáy để theo dõi', () => {
  const hourly = hourlyFrom(sideways(80));
  const now = closeTimeOf(hourly) + 10 * 60000;
  const d = E.decide(hourly, 100, now);
  assert.strictEqual(d.direction, 'WAIT');
  assert.strictEqual(d.state, 'flat');
  assert(d.channelHigh > d.channelLow);
});

test('nến 4H vừa đóng vượt đỉnh 20 nến: BUY, SL dưới giá, TP = 3R', () => {
  const hourly = hourlyFrom([...sideways(80), 110]);
  const now = closeTimeOf(hourly) + 30 * 60000;
  const d = E.decide(hourly, 110, now);
  assert.strictEqual(d.direction, 'BUY');
  assert(d.stopLoss < 110 && d.takeProfit > 110);
  assert(Math.abs((d.takeProfit - d.signalEntry) - 3 * (d.signalEntry - d.stopLoss)) < 1e-9);
  assert(d.validUntil > now);
});

test('phá vỡ xuống: SELL đối xứng', () => {
  const hourly = hourlyFrom([...sideways(80), 90]);
  const d = E.decide(hourly, 90, closeTimeOf(hourly) + 60000);
  assert.strictEqual(d.direction, 'SELL');
  assert(d.stopLoss > 90 && d.takeProfit < 90);
});

test('quá 4 giờ sau phá vỡ: không vào đuổi (WAIT)', () => {
  const hourly = hourlyFrom([...sideways(80), 110]);
  const d = E.decide(hourly, 110, closeTimeOf(hourly) + 4 * H + 60000);
  assert.strictEqual(d.direction, 'WAIT');
});

test('giá đã chạy quá 1 ATR so với điểm phá vỡ: WAIT', () => {
  const hourly = hourlyFrom([...sideways(80), 110]);
  const d0 = E.decide(hourly, 110, closeTimeOf(hourly) + 60000);
  const d = E.decide(hourly, 110 + 1.5 * d0.atr, closeTimeOf(hourly) + 60000);
  assert.strictEqual(d.direction, 'WAIT');
  assert.strictEqual(d.state, 'chased');
});

test('giá hiện tại đã thủng dừng lỗ: WAIT', () => {
  const hourly = hourlyFrom([...sideways(80), 110]);
  const d0 = E.decide(hourly, 110, closeTimeOf(hourly) + 60000);
  const d = E.decide(hourly, d0.stopLoss - 0.1, closeTimeOf(hourly) + 60000);
  assert.strictEqual(d.direction, 'WAIT');
  assert.strictEqual(d.state, 'stopped');
});

test('nến 4H chưa đóng không được dùng (không nhìn trước)', () => {
  const hourly = hourlyFrom([...sideways(80), 110]);
  // thời điểm giữa nến 4H cuối: nến phá vỡ chưa đóng → chưa có tín hiệu
  const mid = Math.floor(hourly[hourly.length - 1].t / H4) * H4 + 2 * H;
  const d = E.decide(hourly.filter(k => k.t < mid), 105, mid);
  assert.strictEqual(d.direction, 'WAIT');
});

test('dời dừng lỗ theo đáy 10 nến khi giá tiếp tục tăng', () => {
  const closes = [...sideways(80), 110, ...Array.from({ length: 12 }, (_, k) => 110.5 + k * 0.5)];
  const sys = E.replay(E.toClosed4h(hourlyFrom(closes), Date.now() * 2));
  assert(sys.position, 'vẫn đang giữ lệnh');
  assert(sys.position.stop > sys.position.initialStop, 'dừng lỗ phải được dời lên');
});

test('chạm cả SL và TP trong cùng nến: tính là SL', () => {
  const closes = [...sideways(80), 110];
  const hourly = hourlyFrom(closes);
  const bars = E.toClosed4h(hourly, Date.now() * 2);
  const pos = E.replay(bars).position;
  const t = bars[bars.length - 1].t + H4;
  bars.push({ t, o: 110, h: pos.target + 1, l: pos.stop - 1, c: 110 });
  const sys = E.replay(bars);
  assert.strictEqual(sys.lastClosed.result, 'stop');
});

console.log(`\n${passed} kiểm thử v2 đạt`);
