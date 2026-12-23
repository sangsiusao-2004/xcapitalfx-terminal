// Độ bền: hàng trăm thao tác ngẫu nhiên, mạng rớt ngẫu nhiên trước hoặc sau khi sàn nhận lệnh.
// Sau mỗi vòng, sổ lệnh của web phải khớp với sàn: không trùng, không sót, không sai khối lượng/SL/TP.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createFake } = require('./fakeMetaApi');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xc-chaos-'));
Object.assign(process.env, { TRADE_STORE_FILE: path.join(tmp, 't.json'), TRADE_SECRET: 'khoa-thu', METAAPI_TOKEN: 'token-gia-lap', MT5_SERVERS_URL: 'off', TRADE_MAX_ORDERS_PER_DAY: '100000', TRADE_MAX_DAILY_LOSS_PERCENT: '1000' });
const at = p => require(path.join(__dirname, '..', 'backend', p));
const T = at('services/tradeService.js'); const C = at('services/cloudService.js'); const store = at('repositories/tradeStore.js');
const realError = console.error; console.error = () => {};
// ngẫu nhiên có hạt giống: lỗi nào cũng chạy lại được y hệt
let seed = Number(process.env.CHAOS_SEED) || 20261223;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = a => a[Math.floor(rnd() * a.length)];
const E = 'ben@vi.du'; const web = { price: 3715, marketStatus: 'live' };
const signal = () => pick([
  { direction: 'BUY', orderType: 'BUY', entry: 3715, stopLoss: 3709, takeProfit1: 3723, takeProfit2: 3728, takeProfit3: 3735 },
  { direction: 'SELL', orderType: 'SELL', entry: 3715, stopLoss: 3721, takeProfit1: 3707, takeProfit2: 3702, takeProfit3: 3695 },
  { direction: 'SELL', orderType: 'SELL LIMIT', entry: 3720, stopLoss: 3726, takeProfit1: 3712, takeProfit2: 3705, takeProfit3: 3696 },
  { direction: 'BUY', orderType: 'BUY LIMIT', entry: 3710, stopLoss: 3704, takeProfit1: 3718, takeProfit2: 3724, takeProfit3: 3730 },
]);

(async () => {
  const fake = createFake(); const base = await fake.listen(0);
  process.env.METAAPI_PROVISIONING_URL = base; process.env.METAAPI_CLIENT_URL = base; process.env.METAAPI_MARKET_URL = base;
  let tk = T.setPin(E, '482913').token;
  await C.connect(E, tk, { server: 'GTCGlobalTrade-Demo', login: '1234', password: 'x' });
  const conn = T.userOf(E).connections[0];
  for (let i = 0; i < 3; i++) await C.step(E, conn);
  assert.strictEqual(conn.cloud.phase, 'ready');
  const acc = [...fake.accounts.values()][0];
  const orders = () => store.load().orders;
  const plans = new Map(); let drops = 0; let refused = 0;
  const settle = async () => {
    fake.fail = {};
    for (const o of orders()) { if (o.sentAt) o.sentAt -= 200000; delete o.closeUnsureAt; }
    conn.priceAt = 0; C.watch(E);
    for (let i = 0; i < 3; i++) await C.step(E, conn);
  };
  for (let round = 0; round < 260; round++) {
    fake.fail = rnd() < 0.3 ? { trade: pick(['drop-after', 'drop-before', 'http-500', 'TRADE_RETCODE_REQUOTE', 'TRADE_RETCODE_TIMEOUT']) } : {};
    if (fake.fail.trade) drops++;
    const mid = 3715 + (rnd() - 0.5) * 2; fake.price = { bid: +(mid - 0.1).toFixed(2), ask: +(mid + 0.1).toFixed(2) };
    web.price = +(mid + (rnd() - 0.5)).toFixed(2);
    const live = orders().filter(o => ['placed', 'filled'].includes(o.status)); const o = live.length ? pick(live) : null;
    const act = rnd();
    try {
      if (act < 0.5 || !o) {
        const signalId = T.recordSignal(E, { symbol: 'XAUUSD', confidence: 80, validUntil: Date.now() + 1800000, timeframe: '5m', quality: [], ...signal() });
        await C.refresh(E, conn.id, 0);
        const made = T.createOrder(E, tk, { signalId, connectionId: conn.id, tpChoice: pick(['1', '2', '3']), accept: true, lot: +(0.01 + Math.floor(rnd() * 8) / 100).toFixed(2) }, web);
        plans.set(made.id, { lot: made.lot, sl: made.brokerSl, tp: made.brokerTp });
        await Promise.all([C.dispatch(E, made.id), C.dispatch(E, made.id)]);
      } else if (act < 0.62) {
        const d = o.direction === 'BUY' ? 1 : -1; const sl = +(o.brokerSl - d * 0.3).toFixed(2); const tp = +(o.brokerTp + d * 0.5).toFixed(2);
        await C.modifyOrder(E, tk, { orderId: o.id, stopLoss: sl, takeProfit: tp }); Object.assign(plans.get(o.id), { sl, tp });
      } else if (act < 0.72 && o.status === 'filled' && o.lot > 0.02) { await C.closeOrder(E, tk, o.id, 0.01); } else if (act < 0.85) await C.closeOrder(E, tk, o.id);
      else if (o.status === 'placed') fake.fill(acc._id, o.ticket);
      else fake.close(acc._id, o.ticket, pick(['DEAL_REASON_TP', 'DEAL_REASON_SL']));
    } catch (err) {
      assert(err.statusCode, `lỗi lạ ở vòng ${round}: ${err.stack}`); refused++;
      // sửa lệnh mà rớt mạng: lấy đúng mức đang có trên sàn làm chuẩn
      const r = o && [...acc.positions, ...acc.orders].find(x => x.id === o.ticket);
      if (r) Object.assign(plans.get(o.id), { sl: r.stopLoss, tp: r.takeProfit });
    }
    await settle();
    // ---- đối chiếu
    const all = [...acc.positions.map(x => ({ ...x, k: 'filled' })), ...acc.orders.map(x => ({ ...x, k: 'placed' }))];
    const open = orders().filter(x => ['placed', 'filled', 'checking', 'sent', 'queued'].includes(x.status));
    assert.strictEqual(open.length, all.length, `vòng ${round}: web có ${open.length} lệnh mở, sàn có ${all.length}`);
    for (const x of all) {
      const mine = open.filter(y => y.ticket === x.id);
      assert.strictEqual(mine.length, 1, `vòng ${round}: lệnh ${x.id} khớp ${mine.length} dòng`);
      assert.deepStrictEqual([mine[0].status, mine[0].lot, mine[0].brokerSl, mine[0].brokerTp], [x.k, x.volume, x.stopLoss, x.takeProfit], `vòng ${round}`);
      const p = plans.get(mine[0].id); assert.deepStrictEqual([p.sl, p.tp], [x.stopLoss, x.takeProfit], `vòng ${round}: SL/TP`);
    }
    const sent = [...acc.history, ...acc.orders].map(x => x.clientId); // mỗi tín hiệu tới sàn tối đa một lần
    const ids = new Set(sent); for (const id of ids) assert(sent.filter(x => x === id).length <= 2 && acc.deals.filter(d => d.clientId === id && d.entryType === 'DEAL_ENTRY_IN').length <= 1, `vòng ${round}: gửi trùng ${id}`);
    if (round % 40 === 39) tk = T.unlock(E, '482913').token;
  }
  const total = orders().length; const done = orders().filter(o => o.status.startsWith('closed'));
  const profit = done.reduce((s, o) => s + o.profit, 0); const book = acc.balance - 10000; const partial = orders().filter(o => o.status === 'filled').length;
  if (!partial) assert(Math.abs(profit - book) < 0.05 * done.length, `lãi lỗ web ${profit} khác sàn ${book}`);
  assert(!fs.readFileSync(process.env.TRADE_STORE_FILE, 'utf8').includes('token-gia-lap'));
  console.log(`\n260 vòng, ${total} lệnh, ${drops} lần rớt mạng/sàn lỗi, ${refused} lần từ chối đúng: web và sàn luôn khớp`);
  console.error = realError; await fake.stop(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(0);
})().catch(err => { console.log(err.stack || err.message); process.exit(1); });
