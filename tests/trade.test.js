// Đặt lệnh MT5: mã PIN, mở khoá theo thiết bị, ghép nối EA, kiểm tra lệnh, và luồng qua HTTP với EA giả.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xc-trade-'));
process.env.TRADE_STORE_FILE = path.join(tmp, 'trade.json');
// không đặt SESSION_SECRET: phải chạy được bằng khoá lưu trong data/ như khi thử trên máy
delete process.env.SESSION_SECRET;
process.env.TRADE_SECRET = 'khoa-thu-nghiem-khong-dung-that-0123456789';
process.env.PORT = '39224';
process.env.TRADE_EA_ENABLED = 'true'; // cách nối EA đang ẩn, vẫn giữ kiểm thử cho lúc bật lại
const at = p => require(path.join(__dirname, '..', 'backend', p));
const T = at('services/tradeService.js');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

let now = Date.UTC(2026, 11, 14, 3, 0, 0);
const A = 'khach-a';
const PIN = '482913';
let token; let eaKey; let connId;
const sigInput = (extra = {}) => ({ direction: 'SELL', symbol: 'XAUUSD', orderType: 'SELL LIMIT', entry: 3720, stopLoss: 3726, takeProfit1: 3712, takeProfit2: 3705, takeProfit3: 3696, confidence: 80, validUntil: now + 30 * 60000, timeframe: '5m', quality: [], ...extra });
const eaState = (extra = {}) => ({ account: '900123', server: 'GTCFX-Demo', broker: 'GTC', name: 'Test', currency: 'USD', symbol: 'XAUUSD', demo: true, autoTrading: true, balance: 10000, equity: 10000, bid: 3715, ask: 3715.3, valuePerPrice: 100, minLot: 0.01, lotStep: 0.01, maxLot: 50, ...extra });
const order = (signalId, extra = {}) => ({ signalId, connectionId: connId, tpChoice: '1', riskPercent: 1, accept: true, ...extra });
const ctx = () => ({ price: 3715, marketStatus: 'live', now });
const beat = (extra = {}) => T.heartbeat(eaKey, eaState(extra), { price: 3715, now });

test('tạo PIN mở khoá 15 phút đúng thiết bị; PIN và khoá thiết bị không lưu dạng chữ thường', () => {
  token = T.setPin(A, PIN, now).token;
  const raw = fs.readFileSync(process.env.TRADE_STORE_FILE, 'utf8');
  assert(!raw.includes(PIN) && !raw.includes(token), 'chỉ lưu băm');
  assert(T.unlockedUntil(A, token, now) > now);
  assert.strictEqual(T.unlockedUntil(A, 'thiet-bi-khac', now), 0);
  assert.strictEqual(T.unlockedUntil(A, token, now + 16 * 60000), 0);
  assert.strictEqual(T.unlockedUntil('khach-b', token, now), 0);
  assert.throws(() => T.unlock(A, '000001', now), /không đúng/);
});

test('ghép nối EA cần mở khoá; mã dùng một lần; lần ghép thêm phải chờ 24 giờ', () => {
  assert.throws(() => T.createPairing(A, 'sai', now), /mã PIN/);
  const { code } = T.createPairing(A, token, now);
  const out = T.pairEa({ code, account: '900123', server: 'GTCFX-Demo' }, now);
  eaKey = out.key; connId = out.connectionId;
  assert.strictEqual(out.activeAt, now);
  assert.throws(() => T.pairEa({ code }, now), /sai hoặc đã hết hạn/);
  assert(!fs.readFileSync(process.env.TRADE_STORE_FILE, 'utf8').includes(eaKey), 'chỉ lưu băm của khoá EA');
  const second = T.pairEa({ code: T.createPairing(A, token, now).code }, now);
  assert.strictEqual(second.activeAt, now + 24 * 3600000);
  T.revokeConnection(A, second.connectionId);
  assert.throws(() => T.heartbeat(second.key, eaState(), { now }), /thu hồi/);
  assert.throws(() => T.heartbeat('khoa-bia', eaState(), { now }), /không hợp lệ/);
});

test('chỉ đặt được khi đủ mọi điều kiện', () => {
  const id = T.recordSignal(A, sigInput(), now);
  assert.throws(() => T.createOrder(A, token, order(id), ctx()), /EA không phản hồi/);
  beat();
  assert.throws(() => T.createOrder(A, 'sai', order(id), ctx()), /mã PIN/);
  assert.throws(() => T.createOrder(A, token, order(id, { accept: false }), ctx()), /đồng ý/);
  assert.throws(() => T.createOrder(A, token, order(id, { riskPercent: 0 }), ctx()), /Rủi ro/);
  assert.throws(() => T.createOrder(A, token, order(id, { tpChoice: 'custom', customTp: 3725 }), ctx()), /TP phải thấp hơn/);
  assert.throws(() => T.createOrder(A, token, order(id, { tpChoice: 'custom', customTp: 'abc' }), ctx()), /hợp lệ/);
  assert.throws(() => T.createOrder(A, token, order(id), { price: 3727, marketStatus: 'live', now }), /dừng lỗ/);
  assert.throws(() => T.createOrder(A, token, order(id), { price: 3715, marketStatus: 'closed', now }), /nghỉ/);
  beat({ demo: false });
  assert.throws(() => T.createOrder(A, token, order(id), ctx()), /DEMO/);
  beat({ autoTrading: false });
  assert.throws(() => T.createOrder(A, token, order(id), ctx()), /AutoTrading/);
  // không giới hạn mức lỗ: vốn nhỏ vẫn đặt được lot nhỏ nhất và thấy đúng % vốn; TP gần hay xa đều được
  beat({ equity: 100 });
  const small = T.preview(A, order(id), ctx());
  assert.deepStrictEqual([small.lot, small.lossAtSl, small.riskPercent], [0.01, 6, 6]);
  beat();
  assert.strictEqual(T.preview(A, order(id, { riskPercent: 20 }), ctx()).riskPercent > 19, true);
  for (const customTp of [3718, 3500]) assert.strictEqual(T.preview(A, order(id, { tpChoice: 'custom', customTp }), ctx()).takeProfit, customTp);
  beat();
  assert.throws(() => T.preview('khach-b', order(id), ctx()), /Không tìm thấy tín hiệu/);
  const low = T.recordSignal(A, sigInput({ confidence: 49 }), now);
  assert.throws(() => T.createOrder(A, token, order(low), ctx()), /thấp hơn mức/);
  // từ 50 là đặt được; dưới 70 chỉ kèm lời nhắc, và cài đặt cũ còn sót trong .env không chặn nữa
  process.env.TRADE_MIN_QUALITY = '70';
  for (const [q, warn] of [[50, true], [69, true], [70, false]]) {
    const sid = T.recordSignal(A, sigInput({ confidence: q }), now);
    const v = T.preview(A, order(sid), ctx());
    assert.deepStrictEqual([v.quality, v.lowQuality], [q, warn]);
  }
  delete process.env.TRADE_MIN_QUALITY;
  const news = T.recordSignal(A, sigInput({ quality: [{ label: 'Rủi ro tin tức' }] }), now);
  assert.throws(() => T.createOrder(A, token, order(news), ctx()), /tin mạnh/);
  assert.throws(() => T.createOrder(A, token, order(id), { price: 3715, marketStatus: 'live', now: now + 31 * 60000 }), /hết hạn|mã PIN|phản hồi/);
});

test('lot theo vốn và rủi ro; một tín hiệu chỉ một lệnh; EA nhận đúng một lần', () => {
  const id = T.recordSignal(A, sigInput(), now);
  token = T.unlock(A, PIN, now).token;
  beat();
  const p = T.preview(A, order(id, { tpChoice: '2' }), ctx());
  assert.strictEqual(p.lot, 0.16); // 1% của 10.000 = 100; SL 6 giá × 100 = 600 mỗi lot
  assert.strictEqual(p.lossAtSl, 96);
  assert.strictEqual(p.takeProfit, 3705);
  const o = T.createOrder(A, token, order(id), ctx());
  assert.strictEqual(o.status, 'queued');
  assert.throws(() => T.createOrder(A, token, order(id), ctx()), /đã được đặt lệnh/);
  const first = beat();
  assert.strictEqual(first.commands.length, 1);
  assert.strictEqual(first.commands[0].webPrice, 3715);
  assert.strictEqual(beat().commands.length, 0, 'không gửi lại lệnh đã gửi');
  T.report(eaKey, { orderId: o.id, status: 'placed', ticket: '555', lot: 0.16 });
  assert.strictEqual(T.status(A, token, now).orders[0].status, 'placed');
  assert.throws(() => T.report(eaKey, { orderId: o.id, status: 'queued' }), /không hợp lệ/);
});

test('dừng khẩn cấp: huỷ lệnh đang chờ, khoá lại, không gửi thêm cho tới khi mở bằng mã', () => {
  const id = T.recordSignal(A, sigInput(), now);
  beat();
  const o = T.createOrder(A, token, order(id), ctx());
  T.stopAll(A);
  assert.strictEqual(T.status(A, token, now).orders.find(x => x.id === o.id).status, 'cancelled');
  assert.strictEqual(beat().stop, true);
  assert.strictEqual(T.unlockedUntil(A, token, now), 0);
  token = T.unlock(A, PIN, now).token;
  beat();
  assert.throws(() => T.createOrder(A, token, order(id), ctx()), /DỪNG KHẨN CẤP/);
  T.resume(A, token, now);
  assert.strictEqual(beat().stop, false);
});

test('HTTP: chưa đăng nhập bị từ chối; EA ghép nối và hỏi lệnh bằng khoá riêng', async () => {
  const { server } = at('server.js');
  if (!server.listening) await new Promise(r => server.once('listening', r));
  const req = (method, p, body, headers = {}) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: 39224, path: p, method, headers: { 'Content-Type': 'application/json', ...headers } }, res => {
      let raw = ''; res.on('data', c => { raw += c; }); res.on('end', () => resolve({ status: res.statusCode, body: raw }));
    });
    r.on('error', reject); if (body) r.write(JSON.stringify(body)); r.end();
  });
  try {
    assert.strictEqual((await req('GET', '/api/trade/status')).status, 401);
    assert.strictEqual((await req('POST', '/api/trade/orders', {})).status, 401);
    assert.strictEqual((await req('POST', '/api/ea/poll', {}, { 'x-ea-key': 'bia' })).status, 401);
    assert.strictEqual((await req('POST', '/api/ea/pair', { code: 'SAI' })).status, 401);
    const bad = await req('POST', '/api/ea/report', { orderId: 'x', status: 'placed' });
    assert.strictEqual(bad.status, 401);
  } finally { server.close(); }
});

(async () => {
  let passed = 0;
  for (const { name, fn } of tests) { await fn(); passed++; console.log('  ✓', name); }
  console.log(`\n${passed} kiểm thử đặt lệnh MT5 đạt`);
  fs.rmSync(tmp, { recursive: true, force: true });
})().catch(err => { console.error('✗', err.stack || err.message); process.exitCode = 1; });
