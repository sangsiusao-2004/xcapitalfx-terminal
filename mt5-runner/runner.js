// Máy chạy MT5 của X Capital: thay cho dịch vụ trả phí. Chạy trên Windows, mỗi khách một bản MT5 riêng.
// Trả lời cùng mẫu với metaApiClient.js nên phần web không phải đổi. Xem mt5-runner/README.md.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const T = require('./terminal');

const { RunnerError, sleep, DATA } = T;
const PORT = Number(process.env.MT5_RUNNER_PORT) || 39500;
// Trong Docker phải nghe 0.0.0.0 của khu riêng đó; cổng ra ngoài vẫn chỉ mở cho 127.0.0.1 của máy chủ
const HOST = process.env.MT5_RUNNER_HOST || '127.0.0.1';
const MAX = Number(process.env.MT5_RUNNER_MAX) || 10; // mỗi bản MT5 tốn khoảng 200 MB RAM
const KEEP = MAX * 10; // tài khoản tạm nghỉ không chạy MT5 và không chiếm ổ đĩa, chỉ giữ mật khẩu đã mã hoá
const FILE = path.join(DATA, 'accounts.json');
const TOKEN_FILE = path.join(DATA, 'token.txt');

function loadToken() {
  const env = String(process.env.MT5_RUNNER_TOKEN || '').trim();
  if (env) { if (env.length < 32) throw new Error('MT5_RUNNER_TOKEN phải dài ít nhất 32 ký tự'); return env; }
  if (!fs.existsSync(TOKEN_FILE)) fs.writeFileSync(TOKEN_FILE, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(TOKEN_FILE, 'utf8').trim();
}

// ---------------------------------------------------------------- sổ tài khoản (mật khẩu đã mã hoá)
let accounts = [];
const persist = () => {
  const list = accounts.filter(a => a.secret).map(({ removed, launching, retryAt, wait, ...a }) => a);
  fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(list, null, 1), { mode: 0o600 });
  fs.renameSync(`${FILE}.tmp`, FILE);
};
const find = id => { const a = accounts.find(x => x.id === id); if (!a) throw new RunnerError(404, 'NotFoundError', 'Trading account not found'); return a; };
const connected = a => { const b = T.beat(a.id); return Boolean(b?.connected && b.login === a.login); };
const view = a => ({ _id: a.id, name: a.name, login: a.login, server: a.server, region: 'local', state: a.state, connectionStatus: connected(a) ? 'CONNECTED' : a.badLogin ? 'DISCONNECTED_FROM_BROKER' : 'DISCONNECTED' });

const full = () => accounts.filter(a => a.state !== 'UNDEPLOYED').length >= MAX; // chỉ tính tài khoản đang chạy MT5

const jobs = new Map(); // mã giao dịch → { promise }: web gọi lại cùng mã thì không tạo trùng
function create(tx, body) {
  const old = accounts.find(a => a.tx === tx && a.secret);
  if (old) return Promise.resolve(old);
  if (jobs.has(tx)) return jobs.get(tx);
  const login = String(body.login || ''); const server = String(body.server || '').trim(); const password = String(body.password || '');
  if (!/^\d{3,20}$/.test(login) || !password || password.length > 100 || /[\r\n\0]/.test(password) || !/^[\p{L}\p{N} ._\-()&]{3,60}$/u.test(server)) throw new RunnerError(400, 'E_AUTH', 'thiếu thông tin đăng nhập');
  if (full() || accounts.length >= KEEP) throw new RunnerError(400, 'E_RESOURCE_SLOTS', 'đủ số tài khoản');
  const a = { id: crypto.randomBytes(8).toString('hex'), tx, name: String(body.name || '').slice(0, 60), login, server, broker: String(body.keywords?.[0] || '').slice(0, 60), state: 'DEPLOYING', launching: true };
  accounts.push(a);
  const job = (async () => {
    try {
      const searched = await T.learnBroker(server, a.broker).catch(err => { console.error('[mt5] tìm sàn:', err.message); return false; });
      await T.launch(a, password, searched);
      a.secret = await T.seal(password);
      if (a.removed) throw new RunnerError(404, 'NotFoundError');
      a.state = 'DEPLOYED'; a.launching = false;
      persist();
      return a;
    } catch (err) {
      accounts = accounts.filter(x => x !== a);
      await T.stop(a.id);
      T.rm(T.dirOf(a.id));
      throw err;
    }
  })();
  job.catch(() => {});
  jobs.set(tx, job);
  const forget = () => { setTimeout(() => jobs.delete(tx), 10 * 60000).unref(); };
  job.then(forget, forget);
  return job;
}

// Tạm nghỉ: đóng MT5 và xoá bản MT5 riêng (khoảng 200 MB). Lần sau mở lại từ sổ tài khoản.
async function nap(a) { await T.stop(a.id); T.rm(T.dirOf(a.id)); }

async function start(a) {
  if (a.launching || a.removed) return;
  a.launching = true;
  try {
    await T.stop(a.id);
    await T.launch(a, await T.unseal(a.secret));
    a.wait = 0; a.badLogin = false;
    if (a.state !== 'DEPLOYED') await nap(a); // vừa bị cho ngủ trong lúc đang mở
    persist();
  } catch (err) {
    // sai mật khẩu thì không thử lại nữa, tránh bị sàn khoá tài khoản của khách
    if (['E_AUTH', 'E_TRADING_ACCOUNT_DISABLED', 'E_PASSWORD_CHANGE_REQUIRED', 'ERR_OTP_REQUIRED'].includes(err.code)) { a.badLogin = true; if (!a.removed) persist(); }
    a.wait = Math.min((a.wait || 15000) * 2, 10 * 60000);
    a.retryAt = Date.now() + a.wait;
    console.error(`[mt5] ${a.id}: chưa mở lại được (${err.code || err.message})`);
  } finally { a.launching = false; }
}

// Tắt êm khi cập nhật: ngừng nhận việc mới, chờ yêu cầu đang làm xong (nhất là lệnh vừa gửi), rồi mới đóng MT5.
let closing = false; let working = 0;
async function shutdown(server) {
  if (closing) return;
  closing = true;
  console.log('[mt5] đang tắt, chờ việc dở dang xong');
  server.close();
  for (let i = 0; i < 80 && working > 0; i += 1) await sleep(250);
  await T.closeLeftovers().catch(err => console.error('[mt5] đóng MT5:', err.message));
  process.exit(0);
}

function supervise() {
  if (closing) return;
  for (const a of accounts) if (a.state === 'DEPLOYED' && a.secret && !a.badLogin && !a.launching && !T.beat(a.id) && Date.now() > (a.retryAt || 0)) start(a);
}

async function remove(a) {
  a.removed = true;
  accounts = accounts.filter(x => x !== a);
  persist();
  await T.stop(a.id);
  T.rm(T.dirOf(a.id));
}

// ---------------------------------------------------------------- đọc và đặt lệnh
// Vừa đăng nhập xong, MT5 cần vài giây mới có danh sách mã và giá
async function eventually(fn, ok, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    let out; let error;
    try { out = await fn(); if (ok(out)) return out; } catch (err) { if (err.status !== 404) throw err; error = err; }
    if (Date.now() > end) { if (error) throw error; return out; }
    await sleep(400);
  }
}
const sec = iso => { const t = Date.parse(iso); if (!Number.isFinite(t)) throw new RunnerError(400, 'ValidationError'); return Math.floor(t / 1000); };
const FIELDS = ['actionType', 'symbol', 'volume', 'openPrice', 'stopLoss', 'takeProfit', 'clientId', 'slippage', 'orderId', 'positionId', 'allowReal', 'refPrice', 'maxDrift', 'maxLoss'];

async function trade(a, body) {
  const fields = { op: 'trade' };
  for (const k of FIELDS) if (body?.[k] !== undefined) fields[k] = body[k];
  if (body?.expiration?.time) fields.expires = sec(body.expiration.time);
  try { return await T.ask(a.id, fields, 30000); } catch (err) {
    // chắc chắn chưa gửi tới sàn thì nói rõ; còn lại trả lỗi 5xx để web tự dò, không gửi lại
    if (['NOT_CONNECTED', 'NOT_RUN'].includes(err.code)) return { stringCode: 'TRADE_RETCODE_DISCONNECTED_BEFORE_TRADE', message: err.message };
    throw err;
  }
}

async function account(a, method, sub, url, body) {
  if (method === 'GET' && sub === '') return view(a);
  if (method === 'DELETE' && sub === '') { await remove(a); return null; }
  if (method === 'POST' && sub === '/deploy') { if (a.state === 'UNDEPLOYED' && full()) throw new RunnerError(400, 'E_RESOURCE_SLOTS', 'đủ số tài khoản'); a.state = 'DEPLOYED'; a.badLogin = false; a.retryAt = 0; persist(); if (!T.beat(a.id)) start(a); return null; }
  if (method === 'POST' && sub === '/undeploy') { a.state = 'UNDEPLOYED'; persist(); if (!a.launching) { a.launching = true; try { await nap(a); } finally { a.launching = false; } } return null; }
  if (method === 'POST' && sub === '/trade') return trade(a, body);
  if (method !== 'GET') throw new RunnerError(404, 'NotFoundError');
  if (sub === '/account-information') return T.ask(a.id, { op: 'account' });
  if (sub === '/positions') return T.ask(a.id, { op: 'positions' });
  if (sub === '/orders') return T.ask(a.id, { op: 'orders' });
  if (sub === '/symbols') return eventually(() => T.ask(a.id, { op: 'symbols' }), x => x.length > 0);
  let m = sub.match(/^\/symbols\/([^/]+)\/(specification|current-price)$/);
  if (m) return m[2] === 'specification'
    ? eventually(() => T.ask(a.id, { op: 'spec', symbol: m[1] }), x => x.minVolume > 0)
    : eventually(() => T.ask(a.id, { op: 'price', symbol: m[1] }), x => x.bid > 0 && x.lossTickValue > 0);
  m = sub.match(/^\/historical-market-data\/symbols\/([^/]+)\/timeframes\/(\w+)\/candles$/);
  if (m) return eventually(() => T.ask(a.id, { op: 'candles', symbol: m[1], tf: m[2], limit: Number(url.searchParams.get('limit')) || 300 }), x => x.length > 0, 5000);
  m = sub.match(/^\/history-deals\/position\/(\d+)$/); if (m) return T.ask(a.id, { op: 'deals-position', id: m[1] });
  m = sub.match(/^\/history-orders\/ticket\/(\d+)$/); if (m) return T.ask(a.id, { op: 'order-ticket', id: m[1] });
  m = sub.match(/^\/history-(deals|orders)\/time\/([^/]+)\/([^/]+)$/);
  if (m) return T.ask(a.id, { op: `${m[1]}-time`, from: sec(m[2]), to: sec(m[3]) });
  throw new RunnerError(404, 'NotFoundError');
}

async function route(req, res, url, body) {
  const pathName = decodeURIComponent(url.pathname);
  if (pathName === '/health') return { ok: true, accounts: accounts.length, max: MAX };
  if (pathName === '/known-mt-servers/5/search') return {}; // web đã có danh bạ riêng
  if (pathName === '/users/current/accounts') {
    if (req.method === 'GET') { const q = url.searchParams.get('query') || ''; return accounts.filter(a => a.name === q).map(view); }
    const tx = String(req.headers['transaction-id'] || '');
    if (req.method !== 'POST' || !/^\w{16,64}$/.test(tx)) throw new RunnerError(400, 'ValidationError');
    const a = await Promise.race([create(tx, body || {}), sleep(40000)]);
    if (!a) { res.statusCode = 202; return { error: 'AcceptedError', metadata: { recommendedRetryTime: new Date(Date.now() + 2000).toISOString() } }; }
    res.statusCode = 201;
    return { id: a.id, state: a.state };
  }
  const m = pathName.match(/^\/users\/current\/accounts\/(\w{1,64})(\/.*)?$/);
  if (!m) throw new RunnerError(404, 'NotFoundError');
  return account(find(m[1]), req.method, m[2] || '', url, body);
}

async function handle(req, res, token) {
  const given = crypto.createHash('sha256').update(String(req.headers['auth-token'] || '')).digest();
  let status = 200; let out;
  if (closing) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end('{"error":"NOT_RUN","message":"đang tắt"}'); return; }
  working += 1;
  try {
    if (!crypto.timingSafeEqual(given, token)) throw new RunnerError(401, 'UnauthorizedError');
    let raw = '';
    for await (const c of req) { raw += c; if (raw.length > 20000) throw new RunnerError(413, 'TooLarge'); }
    let body = null; try { body = raw ? JSON.parse(raw) : null; } catch { throw new RunnerError(400, 'ValidationError'); }
    out = await route(req, res, new URL(req.url, 'http://x'), body);
    status = res.statusCode;
  } catch (err) {
    status = err.status || 500;
    if (!err.status) console.error('[mt5]', err.stack);
    out = { error: err.code || 'InternalError', details: err.code || '', message: err.status ? err.message : 'lỗi nội bộ' };
  }
  working -= 1;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(out ?? null));
}

async function main() {
  if (!['win32', 'linux'].includes(process.platform)) throw new Error('Máy chạy MT5 chỉ chạy trên Windows hoặc Ubuntu.');
  if (!fs.existsSync(path.join(T.MT5_HOME, 'terminal64.exe'))) throw new Error(`Chưa thấy MT5 ở ${T.MT5_HOME}. Hãy cài MetaTrader 5 hoặc đặt MT5_HOME.`);
  fs.mkdirSync(DATA, { recursive: true });
  await T.lockFolder();
  const token = crypto.createHash('sha256').update(loadToken()).digest();
  const server = http.createServer((req, res) => handle(req, res, token));
  // chiếm cổng trước: lỡ mở hai runner thì bản thứ hai dừng ngay, không đụng vào MT5 của bản đầu
  await new Promise((ok, no) => { server.once('error', no); server.listen(PORT, HOST, ok); });
  await T.ready();
  await T.closeLeftovers();
  await T.compileExpert();
  T.seedLibrary();
  try { accounts = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  const dir = path.join(DATA, 'accounts');
  for (const d of fs.existsSync(dir) ? fs.readdirSync(dir) : []) if (/^[0-9a-f]{16}$/.test(d) && !accounts.some(a => a.id === d)) T.rm(path.join(dir, d)); // bản mở dở lần trước
  supervise();
  setInterval(supervise, 5000);
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => shutdown(server));
  // học trước địa chỉ các sàn hay dùng để khách đầu tiên khỏi chờ thêm nửa phút
  for (const s of String(process.env.MT5_WARM_BROKERS ?? 'GTCGlobalSA,GTCGlobalTrade').split(',').map(x => x.trim()).filter(Boolean)) T.learnBroker(s, '').catch(err => console.error('[mt5] tìm sàn:', err.message));
  console.log(`[mt5] sẵn sàng tại http://${HOST}:${PORT}, tối đa ${MAX} tài khoản. Khoá kết nối: ${process.env.MT5_RUNNER_TOKEN ? 'biến MT5_RUNNER_TOKEN' : TOKEN_FILE}`);
}

module.exports = { handle, supervise, list: () => accounts, file: FILE };

if (require.main === module) main().catch(err => { console.error('[mt5] không khởi động được:', err.message); process.exit(1); });
