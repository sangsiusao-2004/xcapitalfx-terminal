// Nhiều khách hơn số chỗ của máy MT5: người lâu không dùng nhường chỗ, người đang xem hoặc có lệnh thì không; không ai phải nhập lại mật khẩu.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xc-slots-'));
const TOKEN = 'k'.repeat(40);
Object.assign(process.env, { MT5_RUNNER_DATA: tmp, MT5_RUNNER_MAX: '2', MT5_RUNNER_TOKEN: TOKEN, TRADE_STORE_FILE: path.join(tmp, 'trade.json'), TRADE_SECRET: 'khoa-thu-nghiem-0123456789-abcdef', MT5_SERVERS_URL: 'off' });
const T = require('../mt5-runner/terminal');
const live = new Map(); let down = false; let launchFail = null;
Object.assign(T, {
  learnBroker: async () => true, seal: async () => 'HOP', unseal: async () => 'mk',
  launch: async a => { if (launchFail) throw new T.RunnerError(400, launchFail); fs.mkdirSync(T.dirOf(a.id), { recursive: true }); live.set(a.id, a.login); },
  stop: async id => { live.delete(id); },
  beat: id => (live.has(id) ? { connected: !down, login: live.get(id) } : null),
  ask: async (id, f) => ({
    account: { login: Number(live.get(id)), server: 'GTC-Demo', broker: 'GTC', currency: 'USD', type: 'ACCOUNT_TRADE_MODE_DEMO', balance: 1000, equity: 1000, tradeAllowed: true, guard: 3 },
    symbols: ['XAUUSD'], positions: [], orders: [],
    spec: { digits: 2, tickSize: 0.01, point: 0.01, minVolume: 0.01, maxVolume: 50, volumeStep: 0.01, contractSize: 100, profitCurrency: 'USD', tradeMode: 'SYMBOL_TRADE_MODE_FULL' },
    price: { bid: 3715, ask: 3715.2, lossTickValue: 1, time: new Date().toISOString() },
  }[f.op] ?? []),
});
const R = require('../mt5-runner/runner');
const server = http.createServer((q, s) => R.handle(q, s, crypto.createHash('sha256').update(TOKEN).digest()));
const Tr = require('../backend/services/tradeService');
const C = require('../backend/services/cloudService');
const store = require('../backend/repositories/tradeStore');
const realNow = Date.now; let shift = 0; Date.now = () => realNow() + shift;
const later = min => { shift += min * 60000; };
const conn = e => Tr.userOf(e).connections.find(c => !c.revoked);
const phase = e => conn(e).cloud.phase;
const stateOf = e => R.list().find(a => a.id === conn(e).cloud.accountId)?.state;
const steps = async (e, n = 4) => { for (let i = 0; i < n; i += 1) await C.step(e, conn(e)); };
const pins = {};
async function join(e, login) {
  pins[e] = Tr.setPin(e, '482913').token;
  await C.connect(e, pins[e], { server: 'GTC-Demo', login, password: 'mk' });
  await steps(e);
}

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  process.env.MT5_RUNNER_URL = `http://127.0.0.1:${server.address().port}`;
  const err = console.error; console.error = () => {};

  await join('a', '100001'); await join('b', '100002');
  assert.deepStrictEqual([phase('a'), phase('b')], ['ready', 'ready']);
  await join('c', '100003');
  assert.strictEqual(phase('c'), 'failed'); assert.match(conn('c').cloud.message, /đủ số khách/);
  assert.deepStrictEqual([phase('a'), phase('b')], ['ready', 'ready']);
  await C.disconnect('c', conn('c').id);
  console.log('ok - hết chỗ mà ai cũng đang xem: không đuổi ai, báo đúng lý do');

  later(15);
  store.load().orders.push({ id: 'x', email: 'a', cloud: true, connectionId: conn('a').id, status: 'filled', createdAt: new Date().toISOString() });
  await C.connect('c', Tr.unlock('c', '482913').token, { server: 'GTC-Demo', login: '100003', password: 'mk' }); await steps('c');
  assert.deepStrictEqual([phase('a'), phase('b'), phase('c')], ['ready', 'sleeping', 'ready']);
  assert.strictEqual(stateOf('b'), 'UNDEPLOYED'); assert.strictEqual(live.size, 2);
  assert(!fs.existsSync(T.dirOf(conn('b').cloud.accountId)));
  console.log('ok - người lâu không dùng nhường chỗ, người có lệnh được giữ, tài khoản nghỉ không chiếm ổ đĩa');

  C.watch('c'); C.watch('b'); assert.strictEqual(phase('b'), 'connecting');
  await steps('b', 2);
  assert.strictEqual(phase('b'), 'connecting'); assert.match(conn('b').cloud.message, /tự nối lại ngay khi có chỗ/); assert(conn('b').cloud.accountId);
  store.load().orders.length = 0; later(15); C.watch('b');
  await steps('b', 4); assert.strictEqual(phase('b'), 'ready'); assert.strictEqual(live.size, 2);
  console.log('ok - quay lại lúc hết chỗ thì chờ và tự vào, không phải nhập lại mật khẩu');

  // sàn bảo trì lúc khách quay lại
  const back = ['a', 'c'].find(e => phase(e) === 'sleeping'); const other = back === 'a' ? 'c' : 'a';
  await C.disconnect(other, conn(other).id);
  down = true; C.watch(back); await steps(back, 3); later(6); C.watch(back); await steps(back, 2);
  assert.strictEqual(phase(back), 'connecting'); assert.match(conn(back).cloud.message, /Sàn chưa trả lời/);
  later(6); await steps(back, 2); assert.strictEqual(phase(back), 'sleeping'); assert(conn(back).cloud.accountId);
  down = false; C.watch(back); await steps(back, 4); assert.strictEqual(phase(back), 'ready');
  console.log('ok - sàn bảo trì: giữ kết nối, sàn mở lại là vào được');

  // khách đổi mật khẩu ở sàn: MT5 mở lại bị từ chối thì báo rõ để đăng nhập lại
  later(15); const cAcc = conn(back).cloud.accountId;
  await fetch(`${process.env.MT5_RUNNER_URL}/users/current/accounts/${cAcc}/undeploy`, { method: 'POST', headers: { 'auth-token': TOKEN } });
  conn(back).cloud.phase = 'sleeping'; launchFail = 'E_AUTH'; C.watch(back); await steps(back, 2); later(6); C.watch(back); await steps(back, 1);
  assert.strictEqual(phase(back), 'failed'); assert.match(conn(back).cloud.message, /mật khẩu/);
  console.log('ok - sai mật khẩu vẫn dừng hẳn, không thử mãi');

  console.error = err; server.closeAllConnections(); server.close(); fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(0);
})().catch(e => { console.log(e.stack); process.exit(1); });
