// Đi trọn luồng của khách qua HTTP thật với sàn giả lập, và thử các kiểu tấn công thường gặp.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createFake } = require('./fakeMetaApi');

const PORT = 39288;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xc-http-'));
Object.assign(process.env, {
  PORT: String(PORT), SESSION_SECRET: 'khoa-phien-thu-nghiem-khong-dung-that', TRADE_SECRET: 'khoa-giao-dich-thu-nghiem', ADMIN_PLAN_KEY: 'x',
  TRADE_STORE_FILE: path.join(tmp, 'trade.json'), METAAPI_TOKEN: 'token-gia-lap', MT5_SERVERS_URL: 'off',
});
const at = p => require(path.join(__dirname, '..', 'backend', p));
// kho người dùng trong bộ nhớ: không bao giờ chạm dữ liệu thật
const repository = at('repositories/authRepository.js');
const users = {};
repository.getUserByEmail = async e => users[repository.normalizeEmail(e)] || null;
repository.saveUser = async (e, u) => { const k = repository.normalizeEmail(e); users[k] = { ...u, email: k }; return users[k]; };
repository.listUsers = async () => Object.values(users);
at('services/marketService.js').getTicker24h = async () => ({ price: 3715, status: 'live' });
const auth = at('services/authService.js');
const T = at('services/tradeService.js');
const C = at('services/cloudService.js');
const store = at('repositories/tradeStore.js');
const { server } = at('server.js');
const realError = console.error; console.error = () => {};

const fake = createFake();
const jar = {};
function call(who, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: { 'Content-Type': 'application/json', Cookie: Object.entries(jar[who] || {}).map(([k, v]) => `${k}=${v}`).join('; '), ...headers } }, res => {
      let raw = ''; res.on('data', c => { raw += c; }); res.on('end', () => {
        for (const c of res.headers['set-cookie'] || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); (jar[who] ??= {})[kv.slice(0, i)] = kv.slice(i + 1); }
        let json = null; try { json = JSON.parse(raw); } catch { /* không phải JSON */ }
        resolve({ status: res.statusCode, data: json?.data, message: json?.error?.message || '', raw, headers: res.headers });
      });
    });
    r.on('error', reject); if (payload) r.write(payload); r.end();
  });
}
const post = (who, p, body = {}, h) => call(who, 'POST', `/api/trade/${p}`, p === 'orders' && body && typeof body === 'object' ? { confirm: true, ...body } : body, h);
const status = async who => (await call(who, 'GET', '/api/trade/status?watch=1')).data;
const ok = r => { assert.strictEqual(r.status, 200, r.message); return r.data; };
const signal = (x = {}) => ({ direction: 'BUY', symbol: 'XAUUSD', orderType: 'BUY', entry: 3715, stopLoss: 3709, takeProfit1: 3723, takeProfit2: 3728, takeProfit3: 3735, confidence: 80, validUntil: Date.now() + 1800000, timeframe: '5m', quality: [], ...x });
const A = 'khach-a@vidu.com'; const B = 'khach-b@vidu.com';
const tests = []; const test = (name, fn) => tests.push({ name, fn });
const ROUTES = ['terms', 'cloud/connect', 'cloud/link', 'consent', 'lock', 'pin/set', 'pin/change', 'pin/reset', 'unlock', 'revoke', 'preview', 'orders', 'orders/close', 'orders/modify', 'orders/bulk', 'sync', 'stop', 'resume'];
let connA; let orderId;
const settle = async who => { for (let i = 0; i < 4; i++) { const u = T.userOf(who); const c = u.connections.find(x => !x.revoked); await C.step(who, c); } };

test('chưa đăng nhập: mọi đường dẫn giao dịch đều bị từ chối', async () => {
  for (const p of ROUTES) assert.strictEqual((await post('nguoi-la', p)).status, 401, p);
  for (const p of ['status', 'candles', 'cloud/servers?q=gtc']) assert.strictEqual((await call('nguoi-la', 'GET', `/api/trade/${p}`)).status, 401, p);
});

test('trang web khác không gửi hộ được lệnh bằng phiên của khách', async () => {
  for (const site of ['cross-site', 'same-site']) assert.strictEqual((await post(A, 'stop', {}, { 'Sec-Fetch-Site': site })).status, 403);
  assert.strictEqual((await call(A, 'POST', '/api/trade/orders', '{"a":1}', { 'Content-Type': 'text/plain' })).status, 415);
  assert.strictEqual((await status(A)).stopped, false);
});

test('dữ liệu bậy không làm sập và không lộ lỗi nội bộ', async () => {
  for (const body of ['null', '[]', '"x"', '{"signalId":{"a":1},"connectionId":["x"]}', '{"signalId":"__proto__","connectionId":"__proto__"}']) {
    for (const p of ['preview', 'orders', 'orders/close', 'orders/modify', 'unlock', 'revoke']) {
      const r = await post(A, p, body);
      assert(r.status >= 400 && r.status < 500, `${p} ${body} → ${r.status} ${r.message}`);
      assert(!/undefined|Cannot read|TypeError|at \w+/.test(r.message), `${p}: ${r.message}`);
    }
  }
  assert.strictEqual((await call(A, 'POST', '/api/trade/orders', '{hong')).status, 400);
});

test('EA đang ẩn: cổng của nó cũng khoá', async () => {
  for (const p of ['/api/ea/pair', '/api/ea/poll', '/api/ea/report']) assert.strictEqual((await call(A, 'POST', p, {})).status, 404);
  assert.strictEqual((await post(A, 'pair-code')).status, 404);
  assert.strictEqual((await call(A, 'GET', '/api/trade/ea-file')).status, 404);
});

test('phải đồng ý cảnh báo rủi ro và có PIN mới nối được tài khoản', async () => {
  const body = { server: 'GTCGlobalTrade-Demo', broker: 'GTCFX', login: '900123', password: 'Mat-Khau-Sieu-Mat' };
  assert.match((await post(A, 'cloud/connect', body)).message, /cảnh báo rủi ro/);
  assert.strictEqual((await post(A, 'consent', {})).status, 400);
  ok(await post(A, 'consent', { agree: true }));
  assert.match((await post(A, 'cloud/connect', body)).message, /PIN/);
  const set = await post(A, 'pin/set', { pin: '482913' });
  ok(set);
  const cookie = set.headers['set-cookie'].join(';');
  assert(/HttpOnly/.test(cookie) && /SameSite=Strict/.test(cookie) && /Path=\/api\/trade/.test(cookie), cookie);
  assert(!set.raw.includes(jar[A].xc_trade), 'khoá thiết bị không nằm trong nội dung trả về');
  ok(await post(A, 'cloud/connect', body));
  await settle(A);
  const s = await status(A);
  connA = s.connections[0];
  assert.strictEqual(connA.phase, 'ready');
  const everywhere = JSON.stringify(s) + fs.readFileSync(process.env.TRADE_STORE_FILE, 'utf8');
  for (const secret of ['Mat-Khau-Sieu-Mat', 'token-gia-lap', '482913']) assert(!everywhere.includes(secret), secret);
  assert(!JSON.stringify(s).includes(T.userOf(A).connections[0].cloud.accountId), 'không lộ mã tài khoản đám mây');
});

test('ĐÚNG LỆNH: khối lượng, chiều, giá, SL, TP khách thấy = thứ MT5 nhận được', async () => {
  for (const [sig, input] of [
    [signal(), { tpChoice: '2', lot: 0.05 }],
    [signal({ direction: 'SELL', orderType: 'SELL LIMIT', entry: 3720, stopLoss: 3726, takeProfit1: 3712, takeProfit2: 3705, takeProfit3: 3696 }), { tpChoice: 'custom', customTp: 3708.4, tpIsBroker: true, riskPercent: 0.5 }],
    [signal({ entry: 3710, orderType: 'BUY LIMIT', stopLoss: 3704, takeProfit1: 3718 }), { tpChoice: '1', riskPercent: 2 }],
  ]) {
    const req = { signalId: T.recordSignal(A, sig), connectionId: connA.id, ...input };
    const seen = ok(await post(A, 'preview', req));
    const o = ok(await post(A, 'orders', { ...req, entry: 1, stopLoss: 1, direction: 'BUY', symbol: 'EURUSD', brokerSl: 1 })); // số bịa từ trình duyệt phải bị bỏ qua
    const got = fake.calls.filter(c => c.path.endsWith('/trade')).pop().body;
    assert.strictEqual(got.actionType, `ORDER_TYPE_${sig.direction}${/LIMIT/.test(sig.orderType) ? '_LIMIT' : ''}`);
    assert.deepStrictEqual([got.symbol, got.volume, got.stopLoss, got.takeProfit], ['XAUUSDm', seen.lot, seen.broker.stopLoss, seen.broker.takeProfit]);
    if (got.openPrice) assert.strictEqual(got.openPrice, seen.broker.price);
    if (input.lot) assert.strictEqual(got.volume, input.lot);
    if (input.customTp) assert.strictEqual(got.takeProfit, input.customTp);
    const acc = [...fake.accounts.values()].find(a => a.login === '900123');
    const real = [...acc.positions, ...acc.orders].find(x => x.id === o.ticket);
    assert.deepStrictEqual([real.volume, real.stopLoss, real.takeProfit], [seen.lot, seen.broker.stopLoss, seen.broker.takeProfit]);
    orderId ??= o.id;
  }
});

test('giá nhích sau khi khách xem: MT5 vẫn nhận đúng các mức đã hiện; lệch xa thì bắt xem lại', async () => {
  const look = async x => { const req = { signalId: T.recordSignal(A, signal({ entry: 3710, orderType: 'BUY LIMIT', stopLoss: 3704, takeProfit1: 3718 })), connectionId: connA.id, tpChoice: '1', riskPercent: 1, ...x }; fake.price = { bid: 3714.9, ask: 3715.1 }; T.userOf(A).connections[0].priceAt = 0; return { req, seen: ok(await post(A, 'preview', req)) }; };
  const one = await look();
  fake.price = { bid: 3715.2, ask: 3715.4 }; T.userOf(A).connections[0].priceAt = 0;
  ok(await post(A, 'orders', { ...one.req, quoteId: one.seen.quoteId }));
  const got = fake.calls.filter(c => c.path.endsWith('/trade')).pop().body;
  assert.deepStrictEqual([got.volume, got.openPrice, got.stopLoss, got.takeProfit], [one.seen.lot, one.seen.broker.price, one.seen.broker.stopLoss, one.seen.broker.takeProfit]);
  const two = await look();
  const n = fake.calls.filter(c => c.path.endsWith('/trade')).length;
  assert.match((await post(A, 'orders', { ...one.req, signalId: two.req.signalId, quoteId: one.seen.quoteId })).message, /đã cũ/, 'bản xem của tín hiệu khác');
  assert.match((await post(A, 'orders', { ...two.req, quoteId: 'bia' })).message, /đã cũ/);
  fake.price = { bid: 3717.4, ask: 3717.6 }; T.userOf(A).connections[0].priceAt = 0;
  assert.match((await post(A, 'orders', { ...two.req, quoteId: two.seen.quoteId })).message, /Giá vừa thay đổi/);
  assert.strictEqual(fake.calls.filter(c => c.path.endsWith('/trade')).length, n);
  fake.price = { bid: 3714.9, ask: 3715.1 }; T.userOf(A).connections[0].priceAt = 0;
});

test('bấm đặt liên tục 5 lần cùng lúc: MT5 chỉ nhận đúng một lệnh', async () => {
  const before = fake.calls.filter(c => c.path.endsWith('/trade')).length;
  const req = { signalId: T.recordSignal(A, signal()), connectionId: connA.id, tpChoice: '1', lot: 0.01 };
  const all = await Promise.all(Array.from({ length: 5 }, () => post(A, 'orders', req)));
  assert.strictEqual(all.filter(r => r.status === 200).length, 1);
  assert.strictEqual(fake.calls.filter(c => c.path.endsWith('/trade')).length, before + 1);
});

test('khách khác không xem, sửa, đóng, ngắt hay dùng tín hiệu của mình được', async () => {
  ok(await post(B, 'consent', { agree: true })); ok(await post(B, 'pin/set', { pin: '719305' }));
  const s = await status(B);
  assert.deepStrictEqual([s.connections, s.orders], [[], []]);
  const n = fake.calls.length;
  const signalId = T.recordSignal(A, signal());
  for (const [p, body] of [['orders/close', { orderId }], ['orders/modify', { orderId, stopLoss: 1, takeProfit: 1 }], ['revoke', { connectionId: connA.id }], ['cloud/link', { connectionId: connA.id }], ['orders/bulk', { kind: 'positions' }], ['orders', { signalId, connectionId: connA.id, tpChoice: '1', lot: 0.01 }]]) {
    const r = await post(B, p, body); assert(r.status >= 400, p);
  }
  assert((await call(B, 'GET', `/api/trade/candles?connectionId=${connA.id}`)).status >= 400);
  assert.strictEqual(fake.calls.length, n, 'không được chạm tới tài khoản của khách A');
  // lấy được khoá thiết bị của người khác cũng vô dụng
  const own = jar[B].xc_trade; jar[B].xc_trade = jar[A].xc_trade;
  assert.strictEqual((await status(B)).unlockedUntil, 0); jar[B].xc_trade = own;
});

test('chỉ có phiên web mà không có PIN thì không đặt, sửa, đóng được', async () => {
  const own = jar[A].xc_trade; delete jar[A].xc_trade;
  for (const [p, body] of [['orders/close', { orderId }], ['orders/modify', { orderId, stopLoss: 3700, takeProfit: 3730 }], ['orders/bulk', { kind: 'positions' }], ['resume', {}], ['orders', { signalId: T.recordSignal(A, signal()), connectionId: connA.id, tpChoice: '1', lot: 0.01 }]]) {
    const r = await post(A, p, body); assert.strictEqual(r.status, 403, p); assert.match(r.message, /PIN/);
  }
  jar[A].xc_trade = own;
});

test('sửa, đóng một phần, đóng hết: MT5 làm đúng theo web', async () => {
  const acc = [...fake.accounts.values()].find(a => a.login === '900123');
  const o = (await status(A)).orders.find(x => x.id === orderId);
  const pos = () => acc.positions.find(x => x.id === o.ticket);
  ok(await post(A, 'orders/modify', { orderId, stopLoss: 3711.25, takeProfit: 3731.5 }));
  assert.deepStrictEqual([pos().stopLoss, pos().takeProfit], [3711.25, 3731.5]);
  ok(await post(A, 'orders/close', { orderId, volume: 0.02 }));
  assert.strictEqual(pos().volume, 0.03);
  ok(await post(A, 'orders/close', { orderId }));
  assert.strictEqual(pos(), undefined);
  assert.strictEqual((await status(A)).orders.find(x => x.id === orderId).status, 'closed');
});

test('trang MT5 khoá bằng PIN: chưa nhập thì máy chủ không trả số tài khoản, số dư hay lệnh', async () => {
  const open = await status(A); assert(open.connections.length && open.orders.length && !open.locked);
  const own = jar[A].xc_trade;
  for (const bad of [undefined, 'sai', 'x'.repeat(48)]) {
    if (bad) jar[A].xc_trade = bad; else delete jar[A].xc_trade;
    const r = await call(A, 'GET', '/api/trade/status?watch=1');
    assert.strictEqual(r.data.locked, true); assert.deepStrictEqual([r.data.connections, r.data.orders], [[], []]);
    for (const secret of ['900123', 'GTCGlobalTrade', 'balance']) assert(!r.raw.includes(secret), secret);
    assert.strictEqual((await call(A, 'GET', `/api/trade/candles?connectionId=${connA.id}&tf=5m`)).status, 403);
    for (const p of ['sync', 'preview', 'orders', 'orders/close', 'orders/modify']) assert((await post(A, p, { connectionId: connA.id, orderId: 'x' })).status >= 400, p);
  }
  jar[A].xc_trade = own; assert(!(await status(A)).locked);
  // hết 15 phút: vẫn xem được, nhưng đặt lệnh phải nhập lại PIN; hết 60 phút thì khoá hẳn
  const later = Date.now() + 16 * 60000;
  assert.strictEqual(T.canView(A, own, later), true); assert.throws(() => T.requireUnlocked(A, own, later), /PIN/);
  assert.strictEqual(T.canView(A, own, Date.now() + 61 * 60000), false);
});

test('điều khoản tín hiệu: phải bấm đồng ý, máy chủ ghi lại', async () => {
  assert.strictEqual((await status(A)).termsAccepted, false);
  assert.strictEqual((await post(A, 'terms', {})).status, 400);
  ok(await post(A, 'terms', { agree: true }));
  assert.strictEqual((await status(A)).termsAccepted, true); assert(T.userOf(A).terms.at);
});

test('đặt thêm cùng tín hiệu: phải tích chọn, bấm trùng không dư lệnh, báo tổng rủi ro', async () => {
  const req = { signalId: T.recordSignal(A, signal()), connectionId: connA.id, tpChoice: '1', lot: 0.01 };
  const mine = () => store.load().orders.filter(o => o.signalId === req.signalId).length;
  assert.strictEqual(ok(await post(A, 'preview', req)).duplicate, null);
  const first = ok(await post(A, 'orders', req));
  const seen = ok(await post(A, 'preview', req));
  assert.deepStrictEqual(seen.duplicate, { count: 1, open: 1, lot: 0.01, lossAtSl: first.lossAtSl });
  for (const again of [undefined, true, '1', 2, 0]) assert.strictEqual((await post(A, 'orders', { ...req, again })).status, 409, String(again));
  assert.strictEqual(mine(), 1);
  const all = await Promise.all(Array.from({ length: 5 }, () => post(A, 'orders', { ...req, again: 1, quoteId: seen.quoteId })));
  assert.deepStrictEqual(all.map(r => r.status).sort(), [200, 409, 409, 409, 409]); assert.strictEqual(mine(), 2);
  const two = all.find(r => r.status === 200).data; assert.notStrictEqual(two.ticket, first.ticket);
  assert.strictEqual(ok(await post(A, 'preview', req)).duplicate.count, 2);
  T.userOf(A).connections.find(c => c.id === connA.id).info.hedging = false;
  assert.throws(() => T.preview(A, req, { price: 3715, marketStatus: 'live' }), /Netting/);
  T.userOf(A).connections.find(c => c.id === connA.id).info.hedging = true;
});

test('đặt lệnh phải có bước xác nhận, máy chủ ghi lại', async () => {
  const req = { signalId: T.recordSignal(A, signal()), connectionId: connA.id, tpChoice: '1', lot: 0.01 };
  const n = store.load().orders.length;
  for (const confirm of [false, 'true', null]) { const r = await post(A, 'orders', { ...req, confirm }); assert.strictEqual(r.status, 400); assert.match(r.message, /xác nhận/); }
  assert.strictEqual(store.load().orders.length, n, 'chưa xác nhận thì không có lệnh nào được tạo');
  assert(store.load().audit.some(x => x.action === 'order_confirmed' && x.orderId), 'các lệnh trước đã được ghi lần xác nhận');
});

test('khoá lại và đăng xuất đều tắt quyền giao dịch ngay', async () => {
  ok(await post(A, 'lock'));
  assert.strictEqual((await status(A)).unlockedUntil, 0);
  ok(await post(A, 'unlock', { pin: '482913' }));
  assert((await status(A)).unlockedUntil > 0);
  const keep = { ...jar[A] };
  await call(A, 'POST', '/api/auth/logout', {});
  jar[A] = keep;
  assert.strictEqual(T.unlockedUntil(A, keep.xc_trade), 0);
});

test('dừng khẩn cấp luôn bấm được dù đã hết lượt thao tác', async () => {
  let limited = false;
  for (let i = 0; i < 950 && !limited; i += 50) limited = (await Promise.all(Array.from({ length: 50 }, () => call(A, 'GET', '/api/trade/status')))).some(r => r.status === 429);
  assert(limited, 'phải có giới hạn chống dồn dập');
  ok(await post(A, 'stop'));
  const acc = [...fake.accounts.values()].find(a => a.login === '900123');
  assert.strictEqual(acc.orders.length, 0, 'mọi lệnh chờ đã bị xoá trên sàn');
  assert.strictEqual(T.userOf(A).stopped, true);
});

test('tệp dữ liệu và mã nguồn không tải được từ web', async () => {
  for (const p of ['/data/trade-store.json', '/.env', '/.env.example', '/backend/services/cloudService.js', '/tests/fakeMetaApi.js', '/mt5/README.md', '/mt5-runner/runner.js', '/..%2f.env', '/js/..%2f..%2f.env']) {
    const r = await call(B, 'GET', p); assert(r.status >= 400, `${p} ${r.status}`);
  }
});

(async () => {
  const base = await fake.listen(0);
  process.env.METAAPI_PROVISIONING_URL = base; process.env.METAAPI_CLIENT_URL = base; process.env.METAAPI_MARKET_URL = base;
  if (!server.listening) await new Promise(r => server.once('listening', r));
  for (const e of [A, B]) {
    const made = await auth.createUser({ name: 'Khach', email: e, plan: 'VIP' });
    await auth.changePassword({ email: e, currentPassword: made.tempPassword, newPassword: 'Mat-khau-thu-12345' });
    const r = await call(e, 'POST', '/api/auth/login', { email: e, password: 'Mat-khau-thu-12345' });
    assert.strictEqual(r.status, 200, r.message);
  }
  let passed = 0;
  for (const { name, fn } of tests) { try { await fn(); } catch (err) { console.log('✗', name); throw err; } passed++; console.log('  ✓', name); }
  console.log(`\n${passed} kiểm thử luồng khách và bảo mật giao dịch đạt`);
  console.error = realError; store.reset();
  server.closeAllConnections(); server.close(); await fake.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(0);
})().catch(err => { console.log(err.stack || err.message); process.exit(1); });
