// Máy chạy MT5: kiểm tra phần HTTP và cách web hiểu kết quả, với bản MT5 giả (không mở MT5 thật).
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xc-runner-'));
process.env.MT5_RUNNER_DATA = tmp;
const T = require('../mt5-runner/terminal');
const TOKEN = 'k'.repeat(40); const SECRET = 'Mat-khau-bi-mat-9';
const S = { launches: 0, live: new Set(), asked: [], fail: null, launchError: null };
Object.assign(T, {
  learnBroker: async () => true,
  launch: async a => { S.launches += 1; if (S.launchError) throw new T.RunnerError(400, S.launchError); S.live.add(a.id); },
  stop: async id => { S.live.delete(id); }, seal: async () => 'HOP-MA-HOA', unseal: async () => SECRET,
  beat: id => (S.live.has(id) ? { connected: true, login: '900123' } : null),
  ask: async (id, f) => { S.asked.push(f); if (S.fail) throw S.fail; return f.op === 'trade' ? { stringCode: 'TRADE_RETCODE_DONE', orderId: '77', positionId: '77' } : f.op === 'symbols' ? ['XAUUSD'] : []; },
});
const R = require('../mt5-runner/runner');
const api = require('../backend/services/metaApiClient');
const server = http.createServer((q, s) => R.handle(q, s, crypto.createHash('sha256').update(TOKEN).digest()));
const tests = []; const test = (n, f) => tests.push([n, f]);
const quiet = async fn => { const e = console.error; console.error = () => {}; try { await fn(); } finally { console.error = e; } };
const body = { name: 'xc-1', server: 'GTCGlobalTrade-Demo', login: '900123', password: SECRET };
const tx = 'a'.repeat(32); let id;

test('chỉ bật khi có đủ địa chỉ và khoá; ngoài cùng máy phải là https; MetaApi trả phí không tự bật', async () => {
  const url = process.env.MT5_RUNNER_URL;
  assert.strictEqual(api.enabled(), true);
  process.env.MT5_RUNNER_URL = 'http://10.0.0.5:39500'; assert.strictEqual(api.enabled(), false);
  process.env.MT5_RUNNER_URL = 'https://mt5.vidu.com'; assert.strictEqual(api.enabled(), true);
  process.env.MT5_RUNNER_URL = ''; process.env.METAAPI_TOKEN = 'x'; assert.strictEqual(api.enabled(), false);
  delete process.env.METAAPI_TOKEN; process.env.MT5_RUNNER_URL = url;
});
test('sai khoá kết nối thì bị chặn', () => quiet(async () => {
  process.env.MT5_RUNNER_TOKEN = 'sai';
  await assert.rejects(api.findAccounts('xc-1'), { status: 401 });
  process.env.MT5_RUNNER_TOKEN = TOKEN;
}));
test('sai mật khẩu: trả đúng mã lỗi, không giữ lại gì', async () => {
  S.launchError = 'E_AUTH';
  await assert.rejects(api.createAccount(body, 'b'.repeat(32)), { code: 'E_AUTH', definite: true });
  S.launchError = null; assert.strictEqual(R.list().length, 0);
});
test('gọi lại cùng mã giao dịch không tạo tài khoản thứ hai', async () => {
  const n = S.launches;
  const [a, b] = await Promise.all([api.createAccount(body, tx), api.createAccount(body, tx)]);
  id = a.id; assert.strictEqual(a.id, b.id); assert.strictEqual(S.launches, n + 1);
  assert.deepStrictEqual(await api.findAccounts('xc-1'), [id]);
  assert.strictEqual((await api.readAccount(id)).connectionStatus, 'CONNECTED');
});
test('mật khẩu không nằm trong sổ hay câu trả lời', async () => {
  assert(!fs.readFileSync(R.file, 'utf8').includes(SECRET));
  const v = JSON.stringify(await api.readAccount(id)); assert(!v.includes(SECRET) && !v.includes('HOP-MA-HOA'));
});
test('đặt lệnh: gửi đúng từng mức, hạn lệnh đổi sang giây', async () => {
  const r = await api.trade({ accountId: id }, { actionType: 'ORDER_TYPE_BUY_LIMIT', symbol: 'XAUUSD', volume: 0.02, openPrice: 3700.12, stopLoss: 3694.5, takeProfit: 3712.75, clientId: 'XC_XAU_1', expiration: { type: 'ORDER_TIME_SPECIFIED', time: '2026-12-24T10:00:00.000Z' }, la: 'x' });
  assert.strictEqual(r.result, 'ok'); assert.strictEqual(r.ticket, '77');
  assert.deepStrictEqual(S.asked.at(-1), { op: 'trade', actionType: 'ORDER_TYPE_BUY_LIMIT', symbol: 'XAUUSD', volume: 0.02, openPrice: 3700.12, stopLoss: 3694.5, takeProfit: 3712.75, clientId: 'XC_XAU_1', expires: Date.UTC(2026, 11, 24, 10) / 1000 });
});
test('tài khoản tiền thật: web phải nói rõ thì máy chạy MT5 mới cho đặt', async () => {
  await api.trade({ accountId: id }, { actionType: 'ORDER_TYPE_BUY' }); assert.strictEqual(S.asked.at(-1).allowReal, undefined);
  await api.trade({ accountId: id, real: true }, { actionType: 'ORDER_TYPE_BUY' }); assert.strictEqual(S.asked.at(-1).allowReal, true);
  const mq = fs.readFileSync(path.join(__dirname, '../mt5-runner/XCapitalWorker.mq5'), 'utf8'); assert(mq.includes('if(!IsDemo() && Arg("allowReal") != "true")'));
});
test('số bản chốt chặn ở web và trong MT5 phải trùng nhau', () => {
  const mq = fs.readFileSync(path.join(__dirname, '../mt5-runner/XCapitalWorker.mq5'), 'utf8');
  assert.strictEqual(Number(mq.match(/#define GUARD (\d+)/)[1]), require('../backend/services/cloudRules').GUARD);
});
test('chốt chặn trong MT5: đủ ba điều kiện, nằm trước lúc gửi; web hiểu đó là chưa đặt', async () => {
  const mq = fs.readFileSync(path.join(__dirname, '../mt5-runner/XCapitalWorker.mq5'), 'utf8');
  const send = mq.indexOf('      return Send(q);'); for (const k of ['XC_PRICE_MOVED', 'XC_RISK_UNKNOWN', 'XC_RISK_LIMIT', 'SL hoac TP sai phia']) assert(mq.indexOf(k) > 0 && mq.indexOf(k) < send, k);
  await api.trade({ accountId: id }, { actionType: 'ORDER_TYPE_BUY', refPrice: 3700, maxDrift: 0.5, maxLoss: 12.3 }); const f = S.asked.at(-1); assert.deepStrictEqual([f.refPrice, f.maxDrift, f.maxLoss], [3700, 0.5, 12.3]);
  const ask = T.ask; for (const k of ['XC_PRICE_MOVED', 'XC_RISK_LIMIT', 'XC_RISK_UNKNOWN']) { T.ask = async () => ({ stringCode: k, orderId: '' }); assert.strictEqual((await api.trade({ accountId: id }, {})).result, 'failed'); } T.ask = ask;
});
test('MT5 chắc chắn chưa nhận: báo thất bại; không rõ: phải dò lại, không coi là thất bại', async () => {
  S.fail = new T.RunnerError(503, 'NOT_RUN'); assert.strictEqual((await api.trade({ accountId: id }, { actionType: 'ORDER_TYPE_BUY' })).result, 'failed');
  S.fail = new T.RunnerError(504, 'NO_ANSWER'); assert.strictEqual((await api.trade({ accountId: id }, { actionType: 'ORDER_TYPE_BUY' })).result, 'unsure');
  S.fail = null;
});
test('MT5 tự tắt thì mở lại; sai mật khẩu thì ngừng thử để khỏi khoá tài khoản khách', () => quiet(async () => {
  const wait = () => new Promise(r => { setTimeout(r, 30); });
  S.live.clear(); let n = S.launches; R.supervise(); await wait(); assert.strictEqual(S.launches, n + 1); assert(S.live.has(id));
  S.live.clear(); S.launchError = 'E_AUTH'; R.supervise(); await wait();
  n = S.launches; R.list()[0].retryAt = 0; R.supervise(); await wait(); assert.strictEqual(S.launches, n); S.launchError = null;
  assert.strictEqual((await api.readAccount(id)).connectionStatus, 'DISCONNECTED_FROM_BROKER');
}));
test('ngắt kết nối: đóng MT5, xoá khỏi sổ và xoá thư mục', async () => {
  fs.mkdirSync(T.dirOf(id), { recursive: true });
  await api.removeAccount(id);
  assert.strictEqual(R.list().length, 0); assert(!fs.existsSync(T.dirOf(id))); assert.strictEqual(fs.readFileSync(R.file, 'utf8'), '[]');
  await assert.rejects(api.readAccount(id), { status: 404 });
});
test('đọc đúng nhật ký của MT5', () => {
  const L = m => [`KI\t2\t13:13:01.450\tNetwork\t'900123': ${m}`];
  assert.deepStrictEqual(T.verdict(L('authorization on X-Demo failed (Invalid account)'), '900123'), { kind: 'error', code: 'E_AUTH' });
  assert.strictEqual(T.verdict(L('authorization on X-Demo failed (Account disabled)'), '900123').code, 'E_TRADING_ACCOUNT_DISABLED');
  assert.strictEqual(T.verdict(L('authorization on X-Demo failed (No connection)'), '900123').kind, 'no-connection');
  assert.strictEqual(T.verdict(L('authorized on X-Demo through Access Server 1'), '900123').kind, 'no-chart');
  assert.strictEqual(T.verdict([], '900123').kind, 'no-server');
});

test('đọc tên mã thật của sàn từ tệp Market Watch của MT5, vàng đứng trước; tệp hỏng thì bỏ qua', () => {
  const make = names => { const b = Buffer.alloc(428 + 1046 * names.length); names.forEach((x, k) => { b.write(x, 428 + 1046 * k, 'utf16le'); b.write(`Metals\\${x}`, 492 + 1046 * k, 'utf16le'); }); return b; };
  assert.deepStrictEqual(T.parseSelected(make(['EURUSD.x', 'US30', 'XAUUSD.x'])), ['XAUUSD.x', 'EURUSD.x', 'US30']);
  assert.deepStrictEqual(T.parseSelected(make(['GOLD#'])), ['GOLD#']);
  assert.deepStrictEqual(T.parseSelected(Buffer.alloc(100)), []); assert.deepStrictEqual(T.parseSelected(require('crypto').randomBytes(5000)), []);
});

(async () => {
  await new Promise(r => { server.listen(0, '127.0.0.1', r); });
  process.env.MT5_RUNNER_URL = `http://127.0.0.1:${server.address().port}`; process.env.MT5_RUNNER_TOKEN = TOKEN;
  for (const [n, f] of tests) { try { await f(); } catch (err) { console.log('✗', n); throw err; } console.log('  ✓', n); }
  console.log(`\n${tests.length} kiểm thử máy chạy MT5 đạt`);
  server.closeAllConnections(); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(0);
})().catch(err => { console.log(err.stack); process.exit(1); });
