// Trang admin: kết nối MT5 và lợi nhuận phải đúng số sàn báo về, không cộng lẫn demo/tiền thật, không đoán.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createFake } = require('./fakeMetaApi');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xc-admin-'));
Object.assign(process.env, { PORT: '39226', SESSION_SECRET: 'khoa-kiem-thu-admin-mt5-0123456789-abcdef', TRADE_SECRET: 'khoa-thu-nghiem-0123456789-abcdef', TRADE_STORE_FILE: path.join(tmp, 'trade.json'), MT5_SERVERS_URL: 'off', MT5_RUNNER_TOKEN: 'token-gia-lap-0123456789-0123456789' });
const at = p => require(path.join(__dirname, '..', 'backend', p));
const fake = createFake({ token: process.env.MT5_RUNNER_TOKEN });

(async () => {
  process.env.MT5_RUNNER_URL = await fake.listen(0);
  const { CONFIG } = at('config.js'); CONFIG.adminPlanKey = '';
  const T = at('services/tradeService.js'); const C = at('services/cloudService.js'); const store = at('repositories/tradeStore.js');
  const authService = at('services/authService.js'); const sessionService = at('services/sessionService.js');
  const { overview, _profitOf } = at('services/adminTradeService.js');
  const { server } = at('server.js');
  const errors = console.error; console.error = () => {};
  const A = 'khach@vi.du'; const LOGIN = '900123';

  assert.deepStrictEqual((await overview()).users, {});
  T.setPin('pin@vi.du', '482913');
  assert.strictEqual((await overview()).users['pin@vi.du'], undefined);

  const token = T.setPin(A, '482913').token;
  await C.connect(A, token, { server: 'GTCGlobalTrade-Demo', broker: 'GTC', login: LOGIN, password: 'mat-khau-bi-mat' });
  const conn = T.userOf(A).connections[0];
  assert.strictEqual((await overview()).users[A].connection.state, conn.cloud.phase === 'ready' ? 'on' : 'wait');
  for (let i = 0; i < 6 && conn.cloud.phase !== 'ready'; i += 1) await C.step(A, conn);
  assert.strictEqual(conn.cloud.phase, 'ready', conn.cloud.message);
  conn.info.guarded = true;
  let c = (await overview()).users[A].connection;
  assert.deepStrictEqual([c.state, c.demo, c.login], ['on', true, '••123']);
  console.log('ok - nối xong mới hiện đã kết nối');

  const remote = fake.accounts.get(conn.cloud.accountId);
  remote.broken = true; assert.strictEqual((await overview()).users[A].connection.state, 'lost');
  remote.broken = false; fake.fail.all = 500; assert.strictEqual((await overview()).users[A].connection.state, 'unknown');
  delete fake.fail.all;
  console.log('ok - sổ ghi sẵn sàng nhưng sàn đã rớt thì không hiện đã kết nối');

  const place = async () => {
    const signalId = T.recordSignal(A, { direction: 'BUY', symbol: 'XAUUSD', orderType: 'BUY', entry: 3715, stopLoss: 3709, takeProfit1: 3723, takeProfit2: 3728, takeProfit3: 3735, confidence: 80, validUntil: Date.now() + 30 * 60000, timeframe: '5m', quality: [] });
    await C.refresh(A, conn.id, 0); conn.info.guarded = true;
    const o = T.createOrder(A, token, { signalId, connectionId: conn.id, tpChoice: '1', riskPercent: 1, accept: true }, { price: 3715, marketStatus: 'live' });
    await C.dispatch(A, o.id); await C.step(A, conn);
    return store.load().orders.find(x => x.id === o.id);
  };
  const start = remote.balance;
  const o = await place();
  assert.strictEqual(o.status, 'filled'); assert.strictEqual(o.demo, true);
  fake.price = { bid: 3718.1, ask: 3718.3 };
  await C.step(A, conn);
  let p = (await overview()).users[A].profit;
  assert.strictEqual(p.length, 1);
  assert.strictEqual(p[0].closedCount, 0); assert.strictEqual(p[0].closed, 0); assert.strictEqual(p[0].floating, o.profit); assert(o.profit > 0);

  o.realizedTryAt = 0;
  await C.closeOrder(A, token, o.id, 0.06);
  o.realizedTryAt = 0; await C.step(A, conn);
  p = (await overview()).users[A].profit[0];
  assert.strictEqual(p.closed, Math.round((remote.balance - start) * 100) / 100);
  assert(p.closed > 0); assert.strictEqual(p.unread, 0); assert.strictEqual(p.openCount, 1);
  console.log('ok - phần đã đóng của lệnh còn chạy khớp số dư trên sàn');

  await C.closeOrder(A, token, o.id);
  p = (await overview()).users[A].profit[0];
  assert.deepStrictEqual([p.closed, p.closedCount, p.openCount, p.floating], [Math.round((remote.balance - start) * 100) / 100, 1, 0, 0]);
  console.log('ok - lãi đã chốt khớp số dư trên sàn, không tính hai lần');

  await place();
  await C.disconnect(A, conn.id);
  const u = (await overview()).users[A];
  assert.strictEqual(u.connection, null);
  assert.deepStrictEqual([u.profit[0].closedCount, u.profit[0].floating, u.profit[0].unread], [1, 0, 1]);
  console.log('ok - ngắt rồi thì hết kết nối, lệnh không còn đọc được không tính vào lãi');

  const row = (profit, extra) => ({ cloud: true, status: 'closed', currency: 'USD', connectionId: 'x', profit, ...extra });
  const g = _profitOf([row(10, { demo: true }), row(-4, { demo: false }), row(7, { demo: false, currency: 'USC' }), row(99, { status: 'failed', demo: false }), row(null, { demo: false }), row(3)], []);
  assert.deepStrictEqual(g.map(x => [x.demo, x.currency, x.closed, x.unread]), [[false, 'USD', -4, 1], [false, 'USC', 7, 0], [null, 'USD', 3, 0], [true, 'USD', 10, 0]]);
  console.log('ok - không cộng lẫn demo, tiền thật và loại tiền');

  let who = null;
  authService.getSessionUser = async () => who; sessionService.getSession = () => null;
  if (!server.listening) await new Promise(r => server.once('listening', r));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/auth/admin/trading';
  assert.strictEqual((await fetch(url)).status, 403);
  who = { email: 'khach', role: 'user' }; assert.strictEqual((await fetch(url)).status, 403);
  who = { email: 'admin', role: 'admin' }; const res = await fetch(url); assert.strictEqual(res.status, 200);
  const raw = await res.text();
  assert(raw.includes(A)); for (const s of [LOGIN, 'mat-khau-bi-mat', '482913', 'accountId']) assert(!raw.includes(s), s);
  console.log('ok - chỉ admin xem được, không lộ số tài khoản đầy đủ hay mật khẩu');
  console.error = errors;
  await fake.stop(); fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(0);
})().catch(err => { console.log(err.stack || err); process.exit(1); });
