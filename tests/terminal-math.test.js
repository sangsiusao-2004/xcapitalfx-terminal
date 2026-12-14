// Kiểm thử các hàm tính toán trong js/terminal.js (lấy đúng mã nguồn, chạy trong sandbox).
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const src = fs.readFileSync(require('path').join(__dirname, '..', 'js', 'terminal.js'), 'utf8').replace(/\r\n/g, '\n');

function grab(name) {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) throw new Error('not found ' + name);
  let i = src.indexOf('{', start), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    if (src[i] === '}' && --depth === 0) break;
  }
  return src.slice(start, i + 1);
}
function grabConst(name) {
  const m = src.match(new RegExp(`const ${name} = [^\\n]*(\\n(?!const |function |//)[^\\n]*)*`));
  if (!m) throw new Error('const ' + name);
  return m[0];
}

const ctx = {
  console, Date, Math, Number, Array, JSON,
  prefs: { balance: 1000, risk: 1, symbol: 'XAUUSD' },
  state: { history: [] },
  SYMBOLS: { XAUUSD: { digits: 2 }, BTCUSDT: { digits: 2 } },
  dayKeyVN: d => new Date(d).toISOString().slice(0, 10),
  saveHistory() {}, renderHistory() {}, renderSignalCard() {}, updateResultCard() {},
};
vm.createContext(ctx);
const code = [
  grabConst('num'), grab('fmt'),
  grabConst('LADDER_CYCLE_MS'), grabConst('LADDER_LEGS'), grabConst('PENDING_EXPIRE_MS'),
  grab('calculateRiskPlan'), grab('buildLadder'), grab('trackLadder'), grab('pendingDeadline'), grab('trackHistory'), grab('sizeText'),
  grabConst('CONTRACT'), grabConst('rrOf'), grab('planState'),
].join('\n');
vm.runInContext(code + '\nthis.api = { calculateRiskPlan, buildLadder, trackLadder, trackHistory, sizeText, rrOf, fmt, planState };', ctx);
const api = ctx.api;
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

function makeSignal(dir, entry, sl, tp1, extra = {}) {
  const s = { id: Math.random().toString(), symbol: 'XAUUSD', direction: dir, orderType: `${dir} LIMIT`, entry, stopLoss: sl,
    takeProfit1: tp1, takeProfit2: tp1 + (dir === 'BUY' ? 5 : -5), takeProfit3: tp1 + (dir === 'BUY' ? 10 : -10),
    createdAt: new Date().toISOString(), status: 'pending', ...extra };
  s.riskPlan = api.calculateRiskPlan(s);
  return s;
}

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('  ✓', name); };

console.log('Risk plan (lệnh đơn)');
test('risk 1% của $1000 = $10, khối lượng = risk / khoảng SL', () => {
  const s = makeSignal('BUY', 3786.27, 3780.27, 3793.27);
  assert(near(s.riskPlan.riskAmount, 10));
  assert(near(s.riskPlan.positionSize, 10 / 6));
  assert(near(s.riskPlan.positionSize * 6, 10)); // lỗ khi chạm SL đúng bằng $10
});
test('WAIT không có risk plan', () => {
  assert.strictEqual(api.calculateRiskPlan({ direction: 'WAIT', entry: 1, stopLoss: null }), null);
});

console.log('Chuỗi lệnh');
for (const dir of ['SELL', 'BUY']) {
  const entry = 3857.94;
  const sl = dir === 'SELL' ? 3868.94 : 3846.94;
  const tp = dir === 'SELL' ? 3850.94 : 3864.94;
  const s = makeSignal(dir, entry, sl, tp);
  const L = api.buildLadder(s);
  test(`${dir}: 3 tầng, L1 = entry thuật toán, các tầng đi về phía SL`, () => {
    assert.strictEqual(L.legs.length, 3);
    assert.strictEqual(L.legs[0].price, entry);
    const toward = dir === 'SELL' ? 1 : -1;
    assert(Math.sign(L.legs[1].price - L.legs[0].price) === toward);
    assert(Math.sign(L.legs[2].price - L.legs[1].price) === toward);
  });
  test(`${dir}: tầng cuối vẫn nằm trước SL`, () => {
    const last = L.legs[2].price;
    assert(dir === 'SELL' ? last < sl : last > sl);
  });
  test(`${dir}: đủ 3 lệnh cùng chạm SL thì lỗ đúng bằng số tiền risk ($10), không vượt`, () => {
    const loss = L.legs.reduce((sum, leg) => sum + Math.abs(leg.price - sl) * L.size, 0);
    assert(near(loss, 10, 1e-9), `loss=${loss}`);
  });
  test(`${dir}: chỉ khớp L1 rồi chạm SL thì lỗ nhỏ hơn risk`, () => {
    assert(Math.abs(L.legs[0].price - sl) * L.size < 10);
  });
}

test('không đặt vốn/risk thì không tính volume (không đoán)', () => {
  ctx.prefs.balance = 0;
  const s = makeSignal('SELL', 3857.94, 3868.94, 3850.94);
  ctx.prefs.balance = 1000;
  assert.strictEqual(s.riskPlan, null);
  assert.strictEqual(api.buildLadder(s).size, null);
});
test('WAIT không tạo chuỗi', () => {
  assert.strictEqual(api.buildLadder({ direction: 'WAIT', entry: 1, stopLoss: null, createdAt: new Date().toISOString() }), null);
});

console.log('Theo dõi trạng thái chuỗi (SELL)');
function freshSell() {
  const s = makeSignal('SELL', 3857.94, 3868.94, 3850.94);
  s.ladder = api.buildLadder(s);
  ctx.state.history = [s];
  return s;
}
test('giá chưa tới L1: vẫn chờ khớp', () => {
  const s = freshSell();
  api.trackHistory('XAUUSD', 3855);
  assert.strictEqual(s.status, 'pending');
  assert.strictEqual(s.ladder.legs.filter(l => l.filled).length, 0);
});
test('giá lên L1 rồi L2: khớp 2/3, đang chạy', () => {
  const s = freshSell();
  api.trackHistory('XAUUSD', s.ladder.legs[0].price);
  api.trackHistory('XAUUSD', s.ladder.legs[1].price + 0.01);
  assert.strictEqual(s.status, 'running');
  assert.strictEqual(s.ladder.legs.filter(l => l.filled).length, 2);
});
test('giá vọt thẳng qua cả 3 tầng trong một tick: khớp đủ 3', () => {
  const s = freshSell();
  api.trackHistory('XAUUSD', s.ladder.legs[2].price + 0.5);
  assert.strictEqual(s.ladder.legs.filter(l => l.filled).length, 3);
  assert.strictEqual(s.status, 'running');
});
test('chạm SL sau khi khớp: trạng thái SL, không khớp thêm tầng', () => {
  const s = freshSell();
  api.trackHistory('XAUUSD', s.ladder.legs[0].price);
  api.trackHistory('XAUUSD', 3869);
  assert.strictEqual(s.status, 'sl');
  const filledAfter = s.ladder.legs.filter(l => l.filled).length;
  api.trackHistory('XAUUSD', 3870);
  assert.strictEqual(s.ladder.legs.filter(l => l.filled).length, filledAfter);
});
test('chạm TP1: các tầng chưa khớp coi như huỷ, giá quay lại không khớp thêm', () => {
  const s = freshSell();
  api.trackHistory('XAUUSD', s.ladder.legs[0].price);
  api.trackHistory('XAUUSD', 3850.5);
  assert.strictEqual(s.status, 'tp1');
  api.trackHistory('XAUUSD', s.ladder.legs[2].price + 1);
  assert.strictEqual(s.ladder.legs.filter(l => l.filled).length, 1);
  assert.strictEqual(s.status, 'tp1');
});
test('chưa khớp L1 mà giá đã chạm vùng TP: không tính là thắng', () => {
  const s = freshSell();
  api.trackHistory('XAUUSD', 3849);
  assert.strictEqual(s.status, 'pending');
});
test('hết 10 phút chưa khớp: hết hạn', () => {
  const s = freshSell();
  s.ladder.expiresAt = new Date(Date.now() - 1000).toISOString();
  api.trackHistory('XAUUSD', 3855);
  assert.strictEqual(s.status, 'expired');
  api.trackHistory('XAUUSD', s.ladder.legs[0].price);
  assert.strictEqual(s.ladder.legs.filter(l => l.filled).length, 0);
});
test('tín hiệu mã khác không bị ảnh hưởng', () => {
  const s = freshSell();
  api.trackHistory('BTCUSDT', 99999);
  assert.strictEqual(s.status, 'pending');
});

console.log('Lệnh đơn (không chuỗi)');
test('BUY LIMIT: khớp khi giá xuống entry, chạm TP1 khi lên', () => {
  const s = makeSignal('BUY', 3786.27, 3780.27, 3793.27);
  ctx.state.history = [s];
  api.trackHistory('XAUUSD', 3790);
  assert.strictEqual(s.status, 'pending');
  api.trackHistory('XAUUSD', 3786.2);
  assert.strictEqual(s.status, 'running');
  api.trackHistory('XAUUSD', 3793.5);
  assert.strictEqual(s.status, 'tp1');
});
test('BUY: chạm SL', () => {
  const s = makeSignal('BUY', 3786.27, 3780.27, 3793.27);
  ctx.state.history = [s];
  api.trackHistory('XAUUSD', 3786);
  api.trackHistory('XAUUSD', 3780);
  assert.strictEqual(s.status, 'sl');
});

console.log('Quy đổi lot');
test('XAUUSD: 1.6667 oz ≈ 0.017 lot', () => {
  const t = api.sizeText('XAUUSD', 10 / 6);
  assert(t.includes('1.67 oz') && t.includes('0.017 lot'), t);
});
test('R:R lệnh đơn', () => {
  assert(near(api.rrOf({ entry: 3786.27, stopLoss: 3780.27, takeProfit1: 3793.27 }), 7 / 6));
});

console.log('Thuật toán v2: không có TP2/TP3 (giá trống)');
test('BUY không có TP2/TP3: không bị báo chạm TP2/TP3 vì giá trống không phải 0', () => {
  const s = makeSignal('BUY', 3826.1, 3786.4, 3945.2, { engine: 'v2', orderType: 'BUY', takeProfit2: null, takeProfit3: null, status: 'running' });
  ctx.state.history = [s];
  api.trackHistory('XAUUSD', 3830);
  assert.strictEqual(s.status, 'running');
  api.trackHistory('XAUUSD', 3946);
  assert.strictEqual(s.status, 'tp1');
});
test('SELL không có TP2/TP3: vẫn đang chạy khi giá chưa tới TP1', () => {
  const s = makeSignal('SELL', 3826.1, 3865.8, 3707, { engine: 'v2', orderType: 'SELL', takeProfit2: null, takeProfit3: null, status: 'running' });
  ctx.state.history = [s];
  api.trackHistory('XAUUSD', 3800);
  assert.strictEqual(s.status, 'running');
});
test('giá trống hiển thị "--", không phải "0.00"', () => {
  assert.strictEqual(api.fmt(null, 2), '--');
  assert.strictEqual(api.fmt('', 2), '--');
  assert.strictEqual(api.fmt(0, 2), '0.00');
});

test('kế hoạch hết hạn, chạm SL hoặc đã tới TP1 thì không còn dùng được', () => {
  const now = 1000000;
  const sell = { direction: 'SELL', validUntil: now + 1000, stopLoss: 3758, takeProfit1: 3684, priceAtPlan: 3721 };
  assert.strictEqual(api.planState(sell, 3721, now).dead, false);
  assert.strictEqual(api.planState({ ...sell, validUntil: now - 1 }, 3721, now).dead, true);
  assert.strictEqual(api.planState(sell, 3759, now).dead, true);
  assert.strictEqual(api.planState(sell, 3683, now).dead, true);
  // lệnh chờ hồi lập khi giá đã ở trên TP1: không được coi là hết hiệu lực ngay
  const pullback = { direction: 'BUY', validUntil: now + 1000, stopLoss: 3712.72, takeProfit1: 3727.16, priceAtPlan: 3727.2 };
  assert.strictEqual(api.planState(pullback, 3727.2, now).dead, false);
  assert.strictEqual(api.planState({ ...pullback, priceAtPlan: undefined }, 3730, now).dead, false);
  const buy = { direction: 'BUY', validUntil: new Date(now + 1000).toISOString(), stopLoss: 3700, takeProfit1: 3750 };
  assert.strictEqual(api.planState(buy, 3699, now).dead, true);
  assert.strictEqual(api.planState(buy, null, now).dead, false);
  assert.match(api.planState({ ...buy, validUntil: null }, 3720, now).label, /không ghi hạn/);
});

console.log(`\n${passed} kiểm thử đạt`);
