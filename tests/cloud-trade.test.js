// Kết nối MT5 qua đám mây với máy chủ MetaApi giả lập: nối, đặt, khớp, đóng, mất mạng giữa chừng, dừng khẩn cấp.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createFake } = require('./fakeMetaApi');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xc-cloud-'));
process.env.TRADE_STORE_FILE = path.join(tmp, 'trade.json');
process.env.TRADE_SECRET = 'khoa-thu-nghiem-khong-dung-that-0123456789';
process.env.METAAPI_TOKEN = 'token-gia-lap';
process.env.MT5_SERVERS_URL = 'off'; // kiểm thử dùng bản lưu sẵn, không gọi mạng
const at = p => require(path.join(__dirname, '..', 'backend', p));
const T = at('services/tradeService.js');
const C = at('services/cloudService.js');
const R = at('services/cloudRules.js');
const store = at('repositories/tradeStore.js');
console.error = () => {}; // các lỗi mạng dưới đây là cố ý

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const fake = createFake();
const A = 'khach-a@vi.du';
let token; let conn;
const web = { price: 3715, marketStatus: 'live' };
const sig = (extra = {}) => ({ direction: 'SELL', symbol: 'XAUUSD', orderType: 'SELL LIMIT', entry: 3720, stopLoss: 3726, takeProfit1: 3712, takeProfit2: 3705, takeProfit3: 3696, confidence: 80, validUntil: Date.now() + 30 * 60000, timeframe: '5m', quality: [], ...extra });
const market = (extra = {}) => sig({ orderType: 'BUY', direction: 'BUY', entry: 3715, stopLoss: 3709, takeProfit1: 3723, takeProfit2: 3728, takeProfit3: 3735, ...extra });
const connOf = email => T.userOf(email).connections.filter(c => c.type === 'cloud' && !c.revoked)[0];
const remote = (c = conn) => fake.accounts.get(c.cloud.accountId);
const orderOf = id => store.load().orders.find(o => o.id === id);
const run = (email = A, c = conn) => C.step(email, c);
async function place(signal, extra = {}, email = A, tk = token, c = conn) {
  const signalId = T.recordSignal(email, signal);
  await C.refresh(email, c.id, 0);
  const o = T.createOrder(email, tk, { signalId, connectionId: c.id, tpChoice: '1', riskPercent: 1, accept: true, ...extra }, web);
  await C.dispatch(email, o.id);
  return orderOf(o.id);
}
async function connectReady(email, login) {
  const tk = T.setPin(email, '482913').token;
  await C.connect(email, tk, { server: 'GTCGlobalTrade-Demo', broker: 'GTC' });
  const c = connOf(email);
  fake.login(c.cloud.accountId, login);
  await run(email, c); await run(email, c);
  return { tk, c };
}

test('mã PIN: chặn mã dễ đoán, sai 5 lần thì khoá, không lưu mã thường', () => {
  const B = 'pin@vi.du';
  for (const p of ['111111', '123456', '654321', '12345', 'abcdef']) assert.throws(() => T.setPin(B, p), /PIN/);
  const t0 = Date.now();
  T.setPin(B, '482913', t0);
  assert.throws(() => T.setPin(B, '592817', t0), /đã có/);
  for (let i = 0; i < 4; i++) assert.throws(() => T.unlock(B, '000001', t0), /còn \d lần/);
  assert.throws(() => T.unlock(B, '000001', t0), /khoá 15 phút/);
  assert.throws(() => T.unlock(B, '482913', t0 + 60000), /Thử lại sau/);
  assert(T.unlock(B, '482913', t0 + 16 * 60000).token);
  const raw = fs.readFileSync(process.env.TRADE_STORE_FILE, 'utf8');
  assert(!raw.includes('482913'));
  const { token: tk } = T.changePin(B, '482913', '592817', t0 + 17 * 60000);
  assert(T.unlockedUntil(B, tk, t0 + 17 * 60000));
  T.clearPin(B);
  assert.strictEqual(T.status(B, '').pinSet, false);
});

test('chọn đúng mã vàng của sàn', () => {
  assert.deepStrictEqual(R.goldCandidates(['EURUSD', 'XAUEUR', 'GOLDMINER', 'GOLD', 'XAUUSD.r', 'XAUUSD']), ['XAUUSD', 'GOLD', 'XAUUSD.r']);
  assert.deepStrictEqual(R.goldCandidates(['XAUUSDm', 'XAUUSD#']), ['XAUUSDm', 'XAUUSD#'].sort((a, b) => a.length - b.length || 0));
  assert.deepStrictEqual(R.goldCandidates(['BTCUSD']), []);
});

test('nối tài khoản: cần PIN, tạo bản nháp, chờ khách đăng nhập, tự nhận khi xong', async () => {
  await assert.rejects(C.connect(A, 'sai', { server: 'GTCGlobalTrade-Demo' }), /mã PIN/);
  token = T.setPin(A, '482913').token;
  await assert.rejects(C.connect(A, token, { server: 'http://x/<b>' }), /không hợp lệ/);
  const all = async q => (await C.searchServers(q)).brokers.flatMap(b => b.groups.flatMap(g => g.servers));
  assert.deepStrictEqual(await C.searchServers(''), { brokers: [] }, 'chưa gõ gì thì không hiện danh sách');
  const gtc = await all('gtc');
  assert(gtc.includes('GTCFX-Live4') && gtc.includes('GTCGlobalSA-Server 2') && gtc.length >= 11);
  assert(!gtc.includes('GTCGlobalSA-Server'), 'không hiện tên máy chủ không có trong MT5');
  assert.strictEqual(gtc[0], 'GTCGlobalTrade-Demo', 'máy chủ demo nằm đầu tiên');
  for (const [k, name, count] of [['vt', 'VT Markets', 10], ['hotforex', 'HFM (HotForex)', 67], ['xm', 'XM', 49], ['vantage', 'Vantage', 33], ['Exness', 'Exness', 192]]) {
    const top = (await C.searchServers(k)).brokers[0];
    assert.strictEqual(top.broker, name);
    assert.strictEqual(top.count, count, `gõ ${k} phải ra đủ máy chủ`);
  }
  assert((await all('ic markets')).includes('ICMENA-MT5-Demo'));
  assert((await all('ic markets')).includes('ICMarketsSC-Demo'), 'gõ có dấu cách vẫn ra');
  assert((await all('exness')).length > 150, 'không cắt bớt máy chủ của một sàn');
  assert((await all('exness real10')).includes('Exness-MT5Real10') && (await all('exness real10')).length < 12);
  assert((await all('vidu')).includes('ViDuGoc-Demo'), 'gộp thêm máy chủ chỉ MetaApi có');
  assert.strictEqual((await all('khong-co-san-nay')).length, 0);
  fake.fail.accept202 = 1;
  await C.connect(A, token, { server: 'GTCGlobalTrade-Demo', broker: 'GTC' });
  conn = connOf(A);
  assert.strictEqual(conn.cloud.phase, 'creating');
  await run();
  assert.strictEqual(conn.cloud.phase, 'waiting_login');
  assert.strictEqual(fake.creates, 1, 'gọi lại không được tạo trùng tài khoản');
  assert(C.statusExtra(A).link.includes('/secure-login/'));
  await assert.rejects(C.connect(A, token, { server: 'ICMarketsSC-Demo' }), /đã có một kết nối/);
  const sent = fake.calls.find(c => c.method === 'POST' && c.path.endsWith('/accounts')).body;
  assert(!JSON.stringify(sent).includes('khach-a') && !('password' in sent), 'không gửi email hay mật khẩu sang đám mây');
  await run();
  assert.strictEqual(conn.cloud.phase, 'waiting_login');
  fake.login(conn.cloud.accountId);
  await run(); // thấy đã đăng nhập → khởi động
  assert.strictEqual(conn.cloud.phase, 'connecting');
  await run();
  assert.strictEqual(conn.cloud.phase, 'ready');
  assert.strictEqual(conn.info.symbol, 'XAUUSDm');
  assert.strictEqual(conn.info.valuePerPrice, 100);
  const s = T.status(A, token).connections[0];
  assert.deepStrictEqual([s.type, s.online, s.demo, s.balance], ['cloud', true, true, 10000]);
  assert(!JSON.stringify({ ...T.status(A, token), cloud: C.statusExtra(A) }).includes('token-gia-lap'));
  assert(!fs.readFileSync(process.env.TRADE_STORE_FILE, 'utf8').includes('token-gia-lap'));
  assert(!fs.readFileSync(process.env.TRADE_STORE_FILE, 'utf8').includes('secure-login'), 'không ghi đường dẫn đăng nhập xuống đĩa');
});

test('đăng nhập ngay trong web: mật khẩu không ghi ra đĩa, sai thì báo và không gửi lại thông tin sai', async () => {
  const B = 'truc-tiep@vi.du'; const tk = T.setPin(B, '482913').token;
  const go = (login, password) => C.connect(B, tk, { server: 'GTCGlobalTrade-Demo', broker: 'GTC', login, password });
  await assert.rejects(go('abc', 'x'), /chữ số/);
  await assert.rejects(go('8800', ''), /mật khẩu/);
  await go('8800', 'sai');
  assert.strictEqual(connOf(B).cloud.phase, 'failed');
  assert.match(connOf(B).cloud.message, /Sai số tài khoản/);
  await C.disconnect(B, connOf(B).id);
  const n = fake.calls.length;
  await assert.rejects(go('8800', 'sai'), /vừa bị sàn từ chối/);
  assert.strictEqual(fake.calls.length, n);
  fake.fail.accept202 = 1;
  await go('8800', 'Mk-Bi-Mat-88');
  const c = connOf(B);
  assert.strictEqual(c.cloud.phase, 'creating');
  const leaked = () => (fs.readFileSync(process.env.TRADE_STORE_FILE, 'utf8') + JSON.stringify([T.status(B, tk), C.statusExtra(B)])).includes('Mk-Bi-Mat-88');
  assert(!leaked());
  await run(B, c); await run(B, c); await run(B, c);
  assert.strictEqual(c.cloud.phase, 'ready');
  assert.strictEqual(c.info.account, '8800');
  assert(!leaked());
  await C.disconnect(B, c.id);
});

test('đường dẫn đăng nhập lạ bị chặn', async () => {
  const B = 'link@vi.du';
  fake.badLink = 'https://trang-gia.example/login';
  await C.connect(B, T.setPin(B, '482913').token, { server: 'GTCGlobalTrade-Demo' });
  assert.strictEqual(C.statusExtra(B).link, '');
  await assert.rejects(C.link(B, connOf(B).id), /bận/);
  fake.badLink = null;
  assert((await C.link(B, connOf(B).id)).includes('/secure-login/'));
  await C.disconnect(B, connOf(B).id);
});

test('đặt TRADE_ACCOUNTS=demo: tài khoản thật bị ngắt ngay và xoá khỏi đám mây', async () => {
  process.env.TRADE_ACCOUNTS = 'demo';
  const { c } = await connectReady('that@vi.du', { login: '777', type: 'ACCOUNT_TRADE_MODE_REAL' });
  delete process.env.TRADE_ACCOUNTS;
  assert.strictEqual(c.cloud.phase, 'blocked');
  assert.strictEqual(c.cloud.accountId, '');
  assert.strictEqual(fake.accounts.size, 1);
});

test('tài khoản tiền thật: nối được, nhưng phải đồng ý riêng mới đặt lệnh; ngắt rồi nối lại thì hỏi lại', async () => {
  const B = 'tienthat@vi.du';
  const { tk, c } = await connectReady(B, { login: '777001', type: 'ACCOUNT_TRADE_MODE_REAL', balance: 5000 });
  assert.strictEqual(c.cloud.phase, 'ready'); assert.strictEqual(c.info.demo, false);
  const input = { signalId: T.recordSignal(B, market()), connectionId: c.id, tpChoice: '1', lot: 0.01 };
  T.giveConsent(B);
  const c0 = { price: 3715, marketStatus: 'live' };
  assert.throws(() => T.preview(B, input, c0), /tiền thật/); assert.throws(() => T.createOrder(B, tk, input, c0), /tiền thật/);
  assert.throws(() => T.acceptReal(B, 'sai', c.id), /PIN/); assert.throws(() => T.acceptReal('la@vi.du', T.setPin('la@vi.du', '482913').token, c.id), /Không tìm thấy/);
  T.acceptReal(B, tk, c.id); assert.strictEqual(T.status(B, tk).connections[0].realAccepted, true);
  const o = T.createOrder(B, tk, input, c0); await C.dispatch(B, o.id); assert.strictEqual(o.status, 'filled');
  await C.disconnect(B, c.id);
  await C.connect(B, tk, { server: 'GTCGlobalTrade-Demo', broker: 'GTC' });
  const again = connOf(B); assert(!again.realAcceptedAt, 'kết nối mới phải hỏi lại'); await C.disconnect(B, again.id);
});

test('mất mạng lúc gửi và sàn xoá ghi chú: vẫn nhận ra lệnh đã vào, không báo khách đặt lại', async () => {
  const B = 'matghichu@vi.du'; const { tk, c } = await connectReady(B, { login: '880001' }); T.giveConsent(B);
  fake.fail.trade = 'drop-after';
  const o = await place(market(), { lot: 0.03 }, B, tk, c); fake.fail.trade = null;
  assert.strictEqual(o.status, 'checking'); assert.strictEqual(o.ticket, '');
  const [p] = remote(c).positions; p.clientId = ''; p.magic = 26121401;
  // vị thế khác khối lượng hoặc khách tự mở thì không được nhận nhầm
  remote(c).positions.unshift({ ...p, id: '1', magic: 0 }, { ...p, id: '2', volume: 0.04 });
  await run(B, c); assert.strictEqual(o.status, 'filled'); assert.strictEqual(o.ticket, p.id);
  await C.disconnect(B, c.id);
});

test('MT5 còn công cụ cũ thiếu chốt chặn: không cho đặt lệnh mới', async () => {
  const B = 'congcucu@vi.du'; const { tk, c } = await connectReady(B, { login: '880003' }); T.giveConsent(B);
  const input = { signalId: T.recordSignal(B, market()), connectionId: c.id, tpChoice: '1', lot: 0.01 };
  assert.strictEqual(c.info.guarded, true); c.info.guarded = undefined; assert.throws(() => T.createOrder(B, tk, input, web), /chưa được cập nhật/); c.info.guarded = false;
  assert.throws(() => T.createOrder(B, tk, input, web), /chưa được cập nhật/);
  await C.disconnect(B, c.id);
});

test('Netting: đang có lệnh vàng thì không cho đặt thêm, kể cả lệnh khách tự mở', async () => {
  const B = 'netting@vi.du'; const { tk, c } = await connectReady(B, { login: '880002' }); T.giveConsent(B);
  c.info.hedging = false; c.external = [{ symbol: c.info.symbol }];
  const input = { signalId: T.recordSignal(B, market()), connectionId: c.id, tpChoice: '1', lot: 0.01 };
  assert.throws(() => T.preview(B, input, web), /Netting/); assert.throws(() => T.createOrder(B, tk, input, web), /Netting/);
  c.external = [{ symbol: 'EURUSD' }]; assert(T.preview(B, input, web).lot > 0);
  await C.disconnect(B, c.id);
});

test('sổ lệnh đầy: chỉ bỏ lệnh đã kết thúc, lệnh đang mở của khách khác còn nguyên', () => {
  const src = fs.readFileSync(path.join(__dirname, '../backend/services/tradeService.js'), 'utf8');
  const line = src.match(/if \(db\.orders\.length > MAX_ORDERS\) \{.*\}/)[0];
  const prune = new Function('db', 'MAX_ORDERS', 'isOver', line);
  const db = { orders: ['filled', 'closed', 'placed', 'cancelled', 'closed_tp', 'checking'].map((status, id) => ({ id, status })) };
  prune(db, 4, o => /^(closed|cancelled)/.test(o.status)); assert.deepStrictEqual(db.orders.map(o => o.id), [0, 2, 4, 5]);
  prune(db, 1, o => /^(closed|cancelled)/.test(o.status)); assert.deepStrictEqual(db.orders.map(o => o.id), [0, 2, 5]);
});

test('mã vàng của tài khoản cent, raw, pro, tiền tố lạ đều nhận ra; bỏ qua mã không phải vàng/USD', () => {
  for (const s of ['XAUUSD', 'XAUUSDm', 'XAUUSDc', 'XAUUSD.raw', 'XAUUSD.pro', 'XAUUSD-ECN', 'XAUUSD+', 'XAUUSD#', 'GOLD', 'GOLD#', 'GOLD.i', 'mXAUUSD', '#XAUUSD', 'xauusd.a']) assert.deepStrictEqual(R.goldCandidates([s]), [s], s);
  for (const s of ['XAUEUR', 'XAUAUD', 'BTCXAU', 'GOLDJ24', 'GOLDMANS.', 'XAGUSD', 'GOLDMINER']) assert.deepStrictEqual(R.goldCandidates([s]), [], s);
  assert.strictEqual(R.goldCandidates(['mXAUUSD', 'XAUUSD.raw', 'XAUUSD'])[0], 'XAUUSD');
});

test('một tài khoản MT5 không nối được với hai tài khoản web', async () => {
  const { c } = await connectReady('trung@vi.du', { login: '900123' });
  assert.strictEqual(c.cloud.phase, 'blocked');
  assert.match(c.cloud.message, /tài khoản web khác/);
  assert.strictEqual(fake.accounts.size, 1);
});

test('sai mật khẩu: dừng sau 5 phút, xoá bản trên đám mây, đăng nhập lại được', async () => {
  const B = 'saimk@vi.du';
  const { tk, c } = await connectReady(B, { login: '555', broken: true });
  assert.strictEqual(c.cloud.phase, 'connecting');
  c.cloud.phaseAt -= 6 * 60000;
  await run(B, c);
  assert.strictEqual(c.cloud.phase, 'failed');
  assert.match(c.cloud.message, /mật khẩu/);
  assert.strictEqual(fake.accounts.size, 1);
  await C.disconnect(B, c.id);
  await C.connect(B, tk, { server: 'GTCGlobalTrade-Demo' });
  const c2 = connOf(B);
  fake.login(c2.cloud.accountId, { login: '555' });
  await run(B, c2); await run(B, c2);
  assert.strictEqual(c2.cloud.phase, 'ready');
  await C.disconnect(B, c2.id);
  assert.strictEqual(fake.accounts.size, 1);
});

test('sai tên máy chủ: báo lỗi và gợi ý tên đúng', async () => {
  const B = 'saiserver@vi.du';
  fake.fail.create = { error: 'ValidationError', message: 'x', details: { code: 'E_SRV_NOT_FOUND', serversByBrokers: { GTC: ['GTCGlobalTrade-Demo'] } } };
  await C.connect(B, T.setPin(B, '482913').token, { server: 'GTC-Sai' });
  fake.fail.create = null;
  assert.strictEqual(connOf(B).cloud.phase, 'failed');
  assert.deepStrictEqual(C.statusExtra(B).suggestions, ['GTCGlobalTrade-Demo']);
  await C.disconnect(B, connOf(B).id);
});

test('lệnh chờ: dời theo giá sàn, khớp, chạm TP, ghi đúng lãi', async () => {
  fake.price = { bid: 3716.9, ask: 3717.1 }; // sàn cao hơn web 2 giá
  const o = await place(sig());
  assert.strictEqual(o.status, 'placed');
  const r = remote().orders[0];
  assert.deepStrictEqual([r.type, r.symbol, r.openPrice, r.stopLoss, r.takeProfit, r.volume], ['ORDER_TYPE_SELL_LIMIT', 'XAUUSDm', 3722, 3728, 3714, 0.16]);
  const body = fake.calls.filter(c => c.path.endsWith('/trade')).pop().body;
  assert.strictEqual(body.expiration.type, 'ORDER_TIME_SPECIFIED');
  assert(body.clientId.length <= 26);
  await run();
  assert.strictEqual(o.status, 'placed');
  fake.fill(conn.cloud.accountId, o.ticket);
  await run();
  assert.strictEqual(o.status, 'filled');
  fake.close(conn.cloud.accountId, o.ticket, 'DEAL_REASON_TP');
  await run();
  assert.strictEqual(o.status, 'closed_tp');
  assert.strictEqual(o.profit, 128); // 8 giá × 100 × 0,16 lot
  assert.strictEqual(o.closePrice, 3714);
  fake.price = { bid: 3714.9, ask: 3715.1 };
});

test('lệnh vào ngay: khớp, một tín hiệu chỉ một lệnh, đóng từ web', async () => {
  const signalId = T.recordSignal(A, market());
  const input = { signalId, connectionId: conn.id, tpChoice: '1', riskPercent: 1, accept: true };
  await C.refresh(A, conn.id, 0);
  const p = T.preview(A, input, web);
  assert.strictEqual(p.broker.price, 3715.1);
  assert.strictEqual(p.lot, 0.16);
  assert.strictEqual(p.lossAtSl, 97.6);
  const o = orderOf(T.createOrder(A, token, input, web).id);
  assert.throws(() => T.createOrder(A, token, input, web), /đã được đặt/);
  const before = fake.calls.filter(c => c.path.endsWith('/trade')).length;
  await Promise.all([C.dispatch(A, o.id), C.dispatch(A, o.id)]); // bấm hai lần
  assert.strictEqual(fake.calls.filter(c => c.path.endsWith('/trade')).length, before + 1);
  assert.strictEqual(o.status, 'filled');
  await assert.rejects(C.closeOrder(A, 'sai', o.id), /mã PIN/);
  await assert.rejects(C.closeOrder('khach-b', token, o.id), /mã PIN|Không tìm thấy/);
  await C.closeOrder(A, token, o.id);
  await run();
  assert.strictEqual(o.status, 'closed');
  assert(Number.isFinite(o.profit));
});

test('chọn khối lượng theo lot và gõ TP theo giá sàn', async () => {
  fake.price = { bid: 3716.9, ask: 3717.1 };
  const signalId = T.recordSignal(A, market());
  const input = { signalId, connectionId: conn.id, tpChoice: '1', lot: 0.05, accept: true };
  await C.refresh(A, conn.id, 0);
  assert.strictEqual(T.preview(A, input, web).lot, 0.05);
  assert.throws(() => T.preview(A, { ...input, lot: 0.055 }, web), /theo bước/);
  assert.strictEqual(T.preview(A, { ...input, lot: 20 }, web).lot, 20); // không giới hạn mức lỗ
  assert.throws(() => T.preview(A, { ...input, lot: 51 }, web), /Sàn chỉ nhận tối đa 50 lot/);
  assert.strictEqual(T.preview(A, { ...input, tpChoice: 'custom', customTp: 3726.37, tpIsBroker: true }, web).broker.takeProfit, 3726.37);
  fake.price = { bid: 3714.9, ask: 3715.1 };
});

test('sửa lệnh: ràng buộc như MT5, luôn giữ SL và TP, không giới hạn mức lỗ', async () => {
  const o = await place(market({ takeProfit1: 3724 }));
  const mod = x => C.modifyOrder(A, token, { orderId: o.id, stopLoss: o.brokerSl, takeProfit: o.brokerTp, ...x });
  await assert.rejects(C.modifyOrder(A, 'sai', { orderId: o.id }), /mã PIN/);
  await assert.rejects(mod({}), /chưa thay đổi/);
  await assert.rejects(mod({ stopLoss: 3716 }), /SL của lệnh buy phải thấp hơn/);
  await assert.rejects(mod({ takeProfit: 3710 }), /TP của lệnh buy phải cao hơn/);
  await assert.rejects(mod({ stopLoss: '' }), /hợp lệ/);
  await mod({ stopLoss: 3600 }); assert.strictEqual(remote().positions[0].stopLoss, 3600);
  await mod({ stopLoss: 3712.5, takeProfit: 3730 });
  assert.deepStrictEqual([remote().positions[0].stopLoss, remote().positions[0].takeProfit], [3712.5, 3730]);
  await run();
  assert.deepStrictEqual([o.brokerSl, o.brokerTp], [3712.5, 3730]);
  const p = await place(sig());
  await assert.rejects(C.modifyOrder(A, token, { orderId: p.id, price: 3710, stopLoss: 3726, takeProfit: 3700 }), /sell limit phải đặt cao hơn/);
  await C.modifyOrder(A, token, { orderId: p.id, price: 3721, stopLoss: 3727, takeProfit: 3711 });
  assert.strictEqual(remote().orders[0].openPrice, 3721);
  await C.closeOrder(A, token, p.id);
  // đóng một phần
  await assert.rejects(C.closeOrder(A, token, o.id, 0.155), /theo bước/);
  await C.closeOrder(A, token, o.id, 0.06);
  assert.strictEqual(o.status, 'filled');
  assert.strictEqual(o.lot, 0.1);
  assert.strictEqual(o.message, '');
  await C.closeOrder(A, token, o.id);
  assert.strictEqual(o.status, 'closed');
  assert.strictEqual(o.lot, 0.16);
});

test('đóng hàng loạt; lệnh mở ngoài web chỉ hiện, không đụng tới', async () => {
  remote().positions.push({ id: '777', type: 'POSITION_TYPE_BUY', symbol: 'EURUSD', volume: 1, openPrice: 1.1, currentPrice: 1.1, profit: 5, swap: 0 });
  const a1 = await place(market()); const a2 = await place(sig());
  C.watch(A);
  await run();
  const ext = T.status(A, token).connections[0].external;
  assert.deepStrictEqual(ext.map(x => [x.ticket, x.symbol, x.type]), [['777', 'EURUSD', 'buy']]);
  await assert.rejects(C.bulk(A, token, 'la'), /không hợp lệ/);
  assert.deepStrictEqual(await C.bulk(A, token, 'orders'), { done: 1, failed: 0 });
  assert.deepStrictEqual(await C.bulk(A, token, 'positions'), { done: 1, failed: 0 });
  assert.deepStrictEqual([a1.status, a2.status], ['closed', 'cancelled']);
  assert.deepStrictEqual(remote().positions.map(x => x.id), ['777']);
  remote().positions.length = 0;
});

test('mất mạng sau khi sàn đã nhận: không gửi lại, dò ra lệnh thật', async () => {
  fake.fail.trade = 'drop-after';
  const before = remote().positions.length;
  const o = await place(market());
  assert.strictEqual(o.status, 'checking');
  fake.fail.trade = null;
  await run();
  assert.strictEqual(o.status, 'filled');
  assert.strictEqual(remote().positions.length, before + 1);
  await C.closeOrder(A, token, o.id); await run();
});

test('mất mạng trước khi sàn nhận: chỉ báo thất bại sau khi đã dò lịch sử', async () => {
  fake.fail.trade = 'drop-before';
  const o = await place(market());
  fake.fail.trade = null;
  await run();
  assert.strictEqual(o.status, 'checking', 'chưa đủ thời gian thì chưa kết luận');
  o.sentAt -= 2 * 60000;
  await run();
  assert.strictEqual(o.status, 'failed');
  assert.match(o.message, /đặt lại/);
});

test('sàn từ chối: báo rõ lý do', async () => {
  fake.fail.trade = 'TRADE_RETCODE_NO_MONEY';
  const o = await place(market());
  fake.fail.trade = null;
  assert.strictEqual(o.status, 'failed');
  assert.match(o.message, /ký quỹ/);
});

test('sàn bỏ mất SL thì gắn lại', async () => {
  fake.fail.noStops = true;
  const o = await place(market());
  fake.fail.noStops = false;
  await run();
  assert.strictEqual(remote().positions[0].stopLoss, o.brokerSl);
  remote().positions[0].stopLoss = 0; // khách tự gỡ trong ứng dụng MT5
  await run();
  assert.match(o.message, /thiếu SL/);
  remote().positions[0].stopLoss = o.brokerSl; await run();
  assert.strictEqual(o.message, '');
  await C.closeOrder(A, token, o.id); await run();
});

test('không đặt khi giá sàn đứng yên, lệch xa, chênh lệch rộng hoặc giá đã chạy', async () => {
  const reject = async (re, signal = sig()) => assert.rejects(place(signal), re);
  fake.quoteAgeMs = 5 * 60000; await reject(/đứng yên/); fake.quoteAgeMs = 0;
  fake.price = { bid: 3725, ask: 3725.2 }; await reject(/lệch giá web/);
  fake.price = { bid: 3714, ask: 3716 }; await reject(/quá rộng/);
  fake.price = { bid: 3714.9, ask: 3715.1 };
  fake.specPatch = {}; conn.cloud.spec.stops = 1000; await reject(/ít nhất/); conn.cloud.spec.stops = 0;
  await reject(/chạy quá xa|phân tích lại|R:R/, market({ entry: 3711.5, stopLoss: 3708, takeProfit1: 3722 }));
  conn.info.balance = 10000;
  store.load().orders.push({ id: 'lo', email: A, cloud: true, connectionId: 'ket-noi-cu', status: 'closed_sl', profit: -2000, closedAt: new Date().toISOString(), createdAt: '2020-01-01' });
  // đã lỗ nhiều trong ngày và đặt nhiều lệnh: vẫn đặt tiếp được
  for (let i = 0; i < 30; i += 1) store.load().orders.push({ id: `nhieu${i}`, email: A, cloud: true, connectionId: 'ket-noi-cu', status: 'closed_sl', profit: -500, closedAt: new Date().toISOString(), createdAt: new Date().toISOString() });
  const more = await place(market()); assert.strictEqual(more.status, 'filled');
  await C.closeOrder(A, token, more.id);
  store.load().orders = store.load().orders.filter(x => x.connectionId !== 'ket-noi-cu');
});

test('mật khẩu chỉ xem: không cho đặt và nói rõ cách sửa', async () => {
  remote().investor = true;
  await assert.rejects(place(market()), /investor/);
  remote().investor = false;
});

test('dừng khẩn cấp huỷ lệnh chờ trên sàn, chưa được thì thử tiếp', async () => {
  const o = await place(sig());
  assert.strictEqual(o.status, 'placed');
  fake.fail.trade = 'http-500';
  T.stopAll(A);
  assert.strictEqual(await C.flushCancels(A), 1);
  fake.fail.trade = null;
  await run();
  assert.strictEqual(o.status, 'cancelled');
  assert.strictEqual(remote().orders.length, 0);
  token = T.unlock(A, '482913').token;
  await assert.rejects(place(sig()), /DỪNG KHẨN CẤP/);
  T.resume(A, token);
});

test('lệnh chờ hết hạn thì huỷ trên sàn; khách huỷ tay trong MT5 cũng nhận ra', async () => {
  const o = await place(sig());
  o.validUntil = Date.now() - 1;
  await run();
  assert.strictEqual(o.status, 'expired');
  assert.strictEqual(remote().orders.length, 0);
  const o2 = await place(sig());
  const [gone] = remote().orders.splice(0, 1); remote().history.push({ ...gone, state: 'ORDER_STATE_CANCELED' });
  await run();
  assert.strictEqual(o2.status, 'cancelled');
});

test('mất kết nối với sàn thì báo, có lại thì tự hết', async () => {
  C.watch(A);
  fake.fail.all = 500; conn.lastSeen = 0;
  await run();
  assert(conn.cloud.troubleSince && conn.cloud.message);
  await assert.rejects(place(market()), /Chưa đọc được/);
  fake.fail.all = 0;
  await run();
  assert.strictEqual(conn.cloud.message, '');
});

test('máy chủ khởi động lại giữa lúc đặt: chưa gửi thì bỏ, đã gửi thì dò', () => {
  const base = { email: A, connectionId: conn.id, cloud: true, createdAt: '2020-01-01' };
  store.load().orders.push({ ...base, id: 'q1', status: 'queued' }, { ...base, id: 's1', status: 'sent' });
  C.start();
  assert.strictEqual(orderOf('q1').status, 'expired');
  assert.strictEqual(orderOf('s1').status, 'checking');
  store.load().orders.splice(-2);
});

test('lâu không dùng thì ngủ; còn lệnh mở thì không ngủ; mở trang thì tự dậy', async () => {
  const other = 'ngu@vi.du';
  const { tk, c } = await connectReady(other, { login: '321' });
  c.cloud.lastActive -= 25 * 3600000;
  const realNow = Date.now;
  const o = await place(market(), {}, other, tk, c);
  c.cloud.lastActive = 0;
  Date.now = () => realNow() + 60000; // qua thời gian coi là đang xem
  try {
    await run(other, c);
    assert.strictEqual(c.cloud.phase, 'ready');
    fake.close(c.cloud.accountId, o.ticket);
    await run(other, c); await run(other, c);
    assert.strictEqual(o.status, 'closed_tp');
    assert.strictEqual(c.cloud.phase, 'sleeping');
    assert.strictEqual(remote(c).state, 'UNDEPLOYED');
  } finally { Date.now = realNow; }
  C.watch(other);
  await new Promise(r => setTimeout(r, 20));
  C.watch(other);
  assert.strictEqual(c.cloud.phase, 'connecting');
  await run(other, c); await run(other, c);
  assert.strictEqual(c.cloud.phase, 'ready');
  await C.disconnect(other, c.id);
});

test('ngắt rồi nối lại đúng tài khoản: nhận lại lệnh đang chạy, giới hạn ngày không bị xoá', async () => {
  const B = 'noilai@vi.du';
  const { tk, c } = await connectReady(B, { login: '654' });
  const o = await place(market(), {}, B, tk, c);
  await run(B, c);
  const kept = remote(c);
  await C.disconnect(B, c.id);
  assert.strictEqual(o.status, 'detached');
  await C.connect(B, tk, { server: 'GTCGlobalTrade-Demo' });
  const c2 = connOf(B);
  fake.login(c2.cloud.accountId, { login: '654' });
  Object.assign(remote(c2), { positions: kept.positions, deals: kept.deals, history: kept.history });
  await run(B, c2); await run(B, c2);
  C.watch(B);
  await run(B, c2);
  assert.deepStrictEqual([o.status, o.connectionId], ['filled', c2.id]);
  await C.closeOrder(B, tk, o.id);
  assert.strictEqual(o.status, 'closed');
  await C.disconnect(B, c2.id);
});

test('MetaApi đã tạo tài khoản nhưng web không nghe được: vẫn dò ra và xoá, không đụng tài khoản khác', async () => {
  const B = 'mocoi@vi.du';
  const n = fake.accounts.size;
  fake.fail.createLost = true;
  await C.connect(B, T.setPin(B, '482913').token, { server: 'GTCGlobalTrade-Demo', login: '9911', password: 'x' });
  fake.fail.createLost = false;
  assert.strictEqual(fake.accounts.size, n + 1);
  await C.disconnect(B, connOf(B).id);
  const realNow = Date.now; Date.now = () => realNow() + 120000;
  try { await C.tick(); } finally { Date.now = realNow; }
  assert.strictEqual(fake.accounts.size, n);
});

test('giá sàn chưa đọc mới thì không cho đặt, dù tài khoản vẫn đang đọc được', async () => {
  const signalId = T.recordSignal(A, market());
  await C.refresh(A, conn.id, 0);
  conn.priceAt = Date.now() - 20000; conn.lastSeen = Date.now();
  assert.throws(() => T.preview(A, { signalId, connectionId: conn.id, tpChoice: '1', riskPercent: 1 }, web), /mới nhất/);
});

test('giới hạn tổng số tài khoản đang chạy', async () => {
  process.env.METAAPI_MAX_ACCOUNTS = '1';
  const B = 'day@vi.du';
  await assert.rejects(C.connect(B, T.setPin(B, '482913').token, { server: 'GTCGlobalTrade-Demo' }), /tối đa/);
  delete process.env.METAAPI_MAX_ACCOUNTS;
});

test('ngắt kết nối: huỷ lệnh chờ, để nguyên lệnh đang chạy, xoá trên đám mây dù lần đầu lỗi', async () => {
  const running = await place(market());
  const waiting = await place(sig());
  const id = conn.cloud.accountId;
  assert.throws(() => T.clearPin(A), /ngắt mọi kết nối/);
  fake.fail.remove = true;
  const out = await C.disconnect(A, conn.id);
  assert.deepStrictEqual(out, { open: 1, notCancelled: 0 });
  assert.deepStrictEqual([running.status, waiting.status], ['detached', 'cancelled']);
  assert.strictEqual(fake.accounts.get(id).positions.length, 1);
  assert.deepStrictEqual(store.load().cloudTrash, [id]);
  fake.fail.remove = false;
  const realNow = Date.now; Date.now = () => realNow() + 600000;
  try { await C.tick(); } finally { Date.now = realNow; }
  assert.strictEqual(fake.accounts.size, 0);
  assert.deepStrictEqual(store.load().cloudTrash, []);
  assert.strictEqual(T.status(A, token).connections.length, 0);
});

test('chưa có khoá thì tắt hẳn, không gọi mạng', async () => {
  const n = fake.calls.length;
  delete process.env.METAAPI_TOKEN;
  assert.strictEqual(C.statusExtra(A).enabled, false);
  await assert.rejects(C.connect(A, token, { server: 'GTCGlobalTrade-Demo' }), /chưa bật/);
  assert.strictEqual(fake.calls.length, n);
});

(async () => {
  const base = await fake.listen(0);
  process.env.METAAPI_PROVISIONING_URL = base; process.env.METAAPI_CLIENT_URL = base; process.env.METAAPI_MARKET_URL = base;
  let passed = 0;
  for (const { name, fn } of tests) {
    try { await fn(); } catch (err) { console.log('✗', name); throw err; }
    passed++; console.log('  ✓', name);
  }
  console.log(`\n${passed} kiểm thử kết nối đám mây đạt`);
  await fake.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
})().catch(err => { console.log(err.stack || err.message); process.exit(1); });
