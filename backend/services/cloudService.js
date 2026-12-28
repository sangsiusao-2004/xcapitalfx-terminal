// Kết nối MT5: khách chọn máy chủ sàn, nhập số tài khoản và mật khẩu; máy chạy MT5 (mt5-runner) đăng nhập hộ.
// Các pha: creating → waiting_login → connecting → ready ⇄ sleeping; failed / blocked khi có lỗi.
// Nguyên tắc lệnh: ghi "đã gửi" TRƯỚC khi gọi mạng; không rõ kết quả thì dò trên sàn, KHÔNG BAO GIỜ gửi lại.
const api = require('./metaApiClient');
const rules = require('./cloudRules');
const trade = require('./tradeService');
const store = require('../repositories/tradeStore');
const directory = require('./mt5Servers');
const { HttpError } = require('../utils/jsonResponse');

const SEC = 1000; const MIN = 60 * SEC; const HOUR = 60 * MIN;
const MAGIC = 26121401;
const num = (v, d) => (Number.isFinite(Number(v)) && String(v ?? '').trim() !== '' ? Number(v) : d);
const cfg = () => ({
  maxAccounts: num(process.env.METAAPI_MAX_ACCOUNTS, 20),   // mỗi tài khoản đang chạy đều tốn phí
  idleHours: num(process.env.METAAPI_IDLE_HOURS, 24),       // không ai xem và không có lệnh: tạm ngủ cho đỡ phí
  region: String(process.env.METAAPI_REGION || '').trim(),
});
const LOGIN_WAIT_MS = 2 * HOUR;      // tạo rồi bỏ dở quá lâu thì dọn
const CONNECT_LIMIT_MS = 5 * MIN;    // quá lâu không vào được sàn: dừng để khỏi tốn phí
const TROUBLE_LIMIT_MS = 24 * HOUR;  // sàn hay bảo trì cuối tuần: đừng xoá kết nối của khách quá sớm
const WATCH_MS = 45 * SEC;           // coi là đang xem nếu vừa hỏi trạng thái
const LIVE = new Set(['sent', 'checking', 'placed', 'filled']);

const bad = (msg, status = 400) => new HttpError(status, msg);
const acct = conn => ({ accountId: conn.cloud.accountId, region: conn.cloud.region, real: conn.info.demo === false });
const clientId = o => `XC_XAU_${o.id}`;
const ordersOf = conn => store.load().orders.filter(o => o.connectionId === conn.id && o.cloud);
const liveOrders = conn => ordersOf(conn).filter(o => LIVE.has(o.status));

const watching = new Map(); // email → lần xem gần nhất
const links = new Map();    // connectionId → { url, until } (không ghi xuống đĩa)
const creds = new Map();    // connectionId → { login, password }: CHỈ trong bộ nhớ, xoá ngay khi máy chạy MT5 nhận xong
const wrongLogins = new Map(); // băm của lần đăng nhập sai, để không gửi lại đúng thông tin sai đó (có thể bị tính phí)
const nextAt = new Map();   // connectionId → lúc xử lý tiếp
const busy = new Set();
const chains = new Map();   // connectionId → hàng đợi: đồng bộ, đặt, huỷ không chạy chồng nhau

function withLock(id, fn) {
  const run = (chains.get(id) || Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => {});
  chains.set(id, tail);
  tail.then(() => { if (chains.get(id) === tail) chains.delete(id); });
  return run;
}

const isWatched = email => Date.now() - (watching.get(email) || 0) < WATCH_MS;
const soon = id => nextAt.set(id, 0);

function setPhase(email, conn, phase, message = '') {
  if (conn.cloud.phase !== phase) {
    conn.cloud.phase = phase;
    conn.cloud.phaseAt = Date.now();
    trade.audit(email, `cloud_${phase}`, { connectionId: conn.id });
  }
  conn.cloud.message = message;
  if (phase !== 'waiting_login') links.delete(conn.id);
  if (phase !== 'creating') creds.delete(conn.id);
  store.save();
}

const allCloud = () => Object.entries(store.load().users).flatMap(([email, u]) => u.connections.filter(c => c.type === 'cloud' && !c.revoked).map(conn => ({ email, u, conn })));
const cloudOf = (email, id) => {
  const conn = trade.userOf(email).connections.find(c => c.type === 'cloud' && !c.revoked && (!id || c.id === id));
  if (!conn) throw bad('Không tìm thấy kết nối.', 404);
  return conn;
};

// ---------------------------------------------------------------- dọn tài khoản trên đám mây (còn sót là còn tốn phí)
async function removeRemote(conn) {
  const id = conn.cloud.accountId;
  conn.cloud.accountId = '';
  if (!id) return;
  store.load().cloudTrash.push(id);
  store.save();
  await emptyTrash();
}
async function emptyTrash() {
  const db = store.load();
  for (const id of [...db.cloudTrash]) {
    try { await api.removeAccount(id); } catch (err) { if (err.status !== 404) { console.error('[cloud] chưa xoá được tài khoản, sẽ thử lại:', err.code || err.message); continue; } }
    db.cloudTrash = db.cloudTrash.filter(x => x !== id);
    store.save();
  }
}

// Tạo tài khoản mà chưa nghe trả lời: MetaApi có thể đã tạo và tính phí. Dò đúng tên riêng của kết nối đó rồi xoá.
async function sweepLost() {
  const db = store.load();
  for (const name of [...(db.cloudLost || [])]) {
    try {
      for (const id of await api.findAccounts(name)) if (!db.cloudTrash.includes(id)) db.cloudTrash.push(id);
      db.cloudLost = db.cloudLost.filter(x => x !== name);
      store.save();
    } catch (err) { console.error('[cloud] chưa dò được tài khoản bỏ dở:', err.code || err.message); }
  }
}
function markLost(conn) {
  const db = store.load();
  db.cloudLost = [...(db.cloudLost || []), `xc-${conn.id}`];
  store.save();
}

function ensureCapacity(except) {
  const running = allCloud().filter(x => x.conn.id !== except && !['sleeping', 'failed', 'blocked'].includes(x.conn.cloud.phase)).length;
  if (running >= cfg().maxAccounts) throw bad('Hệ thống kết nối đang đủ số tài khoản tối đa. Vui lòng liên hệ hỗ trợ.', 503);
}

// ---------------------------------------------------------------- các bước kết nối
const crypto = require('crypto');
const loginKey = (server, c) => crypto.createHash('sha256').update([server.toLowerCase(), c.login, c.password].join('\n')).digest('hex');
function readCreds({ login, password }, server) {
  if (login === undefined && password === undefined) return null; // khách chọn đăng nhập trên trang của MetaApi
  const c = { login: String(login ?? '').trim(), password: String(password ?? '') };
  if (!/^\d{3,20}$/.test(c.login)) throw bad('Số tài khoản MT5 chỉ gồm chữ số.');
  if (!c.password || c.password.length > 100) throw bad('Hãy nhập mật khẩu giao dịch MT5.');
  if ((wrongLogins.get(loginKey(server, c)) || 0) > Date.now()) throw bad('Thông tin này vừa bị sàn từ chối. Hãy kiểm tra lại số tài khoản, mật khẩu và máy chủ.');
  return c;
}

const serverCache = new Map();
async function searchServers(q) {
  const query = trade.clean(q, 40).trim();
  if (query.length < 2) return directory.search('');
  return directory.search(query, await metaSearch(query));
}
// MetaApi có tên công ty và vài máy chủ ngoài danh bạ; lỗi hoặc chưa có khoá thì danh bạ vẫn đủ dùng
async function metaSearch(query) {
  if (!api.enabled()) return [];
  const key = query.toLowerCase();
  const hit = serverCache.get(key);
  if (hit && hit.until > Date.now()) return hit.list;
  let found;
  try { found = await api.searchServers(query); } catch (err) { console.error('[cloud] tìm máy chủ:', err.code || err.message); return []; }
  const list = Object.entries(found || {}).flatMap(([broker, servers]) => (Array.isArray(servers) ? servers : []).map(server => ({ broker, server })));
  if (serverCache.size > 500) serverCache.clear();
  serverCache.set(key, { list, until: Date.now() + HOUR });
  return list;
}

async function createRemote(email, conn) {
  const c = conn.cloud;
  const { region } = cfg();
  const login = creds.get(conn.id);
  if (c.direct && !login) { markLost(conn); setPhase(email, conn, 'failed', 'Máy chủ vừa khởi động lại. Hãy đăng nhập lại.'); return; }
  const body = { name: `xc-${conn.id}`, server: c.server, platform: 'mt5', type: 'cloud-g2', magic: MAGIC, ...(login || {}), ...(c.broker ? { keywords: [c.broker] } : {}), ...(region ? { region } : {}) };
  let out;
  try { out = await api.createAccount(body, c.txId); } catch (err) {
    if (!err.definite || err.status === 429) { // chưa rõ: gọi lại cùng mã giao dịch thì không bị tạo trùng
      nextAt.set(conn.id, Math.max(err.retryAt || 0, Date.now() + 15 * SEC));
      if (Date.now() - c.phaseAt > 10 * MIN) markLost(conn);
      if (Date.now() - c.phaseAt > 10 * MIN) setPhase(email, conn, 'failed', rules.setupErrorText(err));
      return;
    }
    if (err.code === 'E_RESOURCE_SLOTS' && (c.roomTries || 0) < 2) {
      c.roomTries = (c.roomTries || 0) + 1;
      if (await makeRoom(conn)) { nextAt.set(conn.id, Date.now() + SEC); return; }
    }
    const byBroker = err.details?.serversByBrokers || {};
    if (login && ['E_AUTH', 'E_TRADING_ACCOUNT_DISABLED'].includes(err.code)) {
      if (wrongLogins.size > 1000) wrongLogins.clear();
      wrongLogins.set(loginKey(c.server, login), Date.now() + HOUR);
    }
    c.suggestions = Object.values(byBroker).flat().map(s => trade.clean(s)).slice(0, 8);
    setPhase(email, conn, 'failed', rules.setupErrorText(err));
    return;
  }
  if (out.pending) { nextAt.set(conn.id, out.retryAt); return; }
  if (conn.revoked) { c.accountId = out.id; await removeRemote(conn); return; }
  c.accountId = out.id;
  if (login) { c.deployTried = false; setPhase(email, conn, 'connecting'); return; }
  setPhase(email, conn, 'waiting_login');
  await loginLink(conn).catch(err => console.error('[cloud] chưa lấy được trang đăng nhập:', err.code || err.message));
}

async function loginLink(conn) {
  const hit = links.get(conn.id);
  if (hit && hit.until > Date.now()) return hit.url;
  const url = await api.configurationLink(conn.cloud.accountId, 1);
  links.set(conn.id, { url, until: Date.now() + 20 * HOUR });
  return url;
}

const newCloud = (server, broker) => ({ server, broker, txId: api.newTransactionId(), accountId: '', region: '', phase: 'creating', phaseAt: Date.now(), message: '', lastActive: Date.now(), troubleSince: 0, spec: null });

async function connect(email, token, { server, broker, login, password }) {
  if (!api.enabled()) throw bad('Máy chủ chưa bật kết nối MT5.', 503);
  trade.requireUnlocked(email, token, Date.now());
  const name = String(server || '').trim();
  if (!/^[\p{L}\p{N} ._\-()&]{3,60}$/u.test(name)) throw bad('Tên máy chủ không hợp lệ. Hãy chép đúng tên ghi trong MT5, ví dụ ICMarketsSC-Demo.');
  const secret = readCreds({ login, password }, name);
  if (!secret && api.free()) throw bad('Hãy nhập số tài khoản và mật khẩu MT5.');
  const u = trade.userOf(email);
  if (u.connections.some(c => c.type === 'cloud' && !c.revoked)) throw bad('Bạn đã có một kết nối. Hãy ngắt kết nối đó trước khi nối tài khoản khác.', 409);
  ensureCapacity();
  const now = Date.now();
  const conn = { id: trade.randomId(6), type: 'cloud', createdAt: now, activeAt: now, revoked: false, lastSeen: 0, info: { server: name, broker: trade.clean(broker), ...(secret ? { account: secret.login } : {}) }, candles: [], cloud: { ...newCloud(name, trade.clean(broker)), direct: Boolean(secret) } };
  if (secret) creds.set(conn.id, secret);
  u.connections.push(conn);
  trade.audit(email, 'cloud_connect', { connectionId: conn.id, server: name });
  store.save();
  watching.set(email, now);
  // sàn có thể trả lời rất chậm: trả lời trình duyệt sau tối đa 8 giây, phần còn lại chạy nền và trang tự cập nhật
  await Promise.race([step(email, conn), new Promise(r => { setTimeout(r, 8 * SEC).unref(); })]);
  return { connectionId: conn.id };
}

async function link(email, connectionId) {
  const conn = cloudOf(email, connectionId);
  if (conn.cloud.phase !== 'waiting_login') throw bad('Kết nối này không ở bước đăng nhập.');
  try { return await loginLink(conn); } catch (err) { throw bad(rules.setupErrorText(err), 503); }
}

async function checkLogin(email, conn) {
  const a = await api.readAccount(conn.cloud.accountId);
  if (a.region) conn.cloud.region = a.region;
  if (a.state === 'DRAFT') {
    if (Date.now() - conn.cloud.phaseAt > LOGIN_WAIT_MS) {
      await removeRemote(conn);
      setPhase(email, conn, 'failed', 'Bạn chưa đăng nhập trong 2 giờ nên bước này đã đóng. Hãy đăng nhập lại.');
    } else if (isWatched(email)) await loginLink(conn); // máy chủ khởi động lại thì đường dẫn trong bộ nhớ đã mất
    return;
  }
  conn.cloud.deployTried = false;
  setPhase(email, conn, 'connecting');
  await checkConnecting(email, conn, a);
}

// Máy MT5 chỉ chạy được vài tài khoản cùng lúc: cho tài khoản lâu không dùng nhất tạm nghỉ để nhường chỗ.
// Không bao giờ đụng tới khách đang xem hoặc đang có lệnh; họ mở lại trang là tự nối lại.
const NAP_AFTER_MS = 10 * MIN;
async function makeRoom(except) {
  if (!api.free()) return false;
  const quietFor = x => Date.now() - Math.max(watching.get(x.email) || 0, x.conn.cloud.lastActive || 0);
  const canNap = x => !x.conn.revoked && x.conn.cloud.phase === 'ready' && quietFor(x) > NAP_AFTER_MS && !ordersOf(x.conn).some(o => LIVE.has(o.status) || o.status === 'queued');
  const list = allCloud().filter(x => x.conn.id !== except.id && canNap(x)).sort((a, b) => quietFor(b) - quietFor(a));
  for (const x of list) {
    const done = await withLock(x.conn.id, async () => {
      if (!canNap(x)) return false; // vừa quay lại trong lúc chờ
      await api.undeploy(x.conn.cloud.accountId);
      setPhase(x.email, x.conn, 'sleeping', NAP_TEXT);
      return true;
    }).catch(err => { console.error('[cloud] chưa nhường được chỗ:', err.code || err.message); return false; });
    if (done) return true;
  }
  return false;
}
const NAP_TEXT = 'Tạm nghỉ vì lâu không dùng. Mở trang này là tự kết nối lại.';

// Tài khoản từng nối được mà lúc này chưa vào được (hết chỗ, sàn bảo trì): giữ nguyên và tự thử tiếp, không bắt khách nhập lại mật khẩu.
async function keepTrying(email, conn, message) {
  conn.cloud.deployTried = false;
  if (!isWatched(email)) { await api.undeploy(conn.cloud.accountId); setPhase(email, conn, 'sleeping', NAP_TEXT); return; }
  conn.cloud.phaseAt = Date.now();
  conn.cloud.message = message;
  store.save();
}

async function giveUp(email, conn, message) {
  // dừng hẳn trên đám mây: mỗi lần thử đăng nhập sai đều có thể bị tính phí
  await removeRemote(conn);
  setPhase(email, conn, 'failed', message);
}

async function checkConnecting(email, conn, known) {
  const c = conn.cloud;
  const a = known || await api.readAccount(c.accountId);
  if (a.region) c.region = a.region;
  if (['UNDEPLOYED', 'CREATED'].includes(a.state) && !c.deployTried) {
    c.deployTried = true;
    try { await api.deploy(c.accountId); } catch (err) {
      if (err.code === 'E_RESOURCE_SLOTS') {
        if (await makeRoom(conn)) { c.deployTried = false; return undefined; }
        return keepTrying(email, conn, 'Hệ thống đang đủ khách kết nối cùng lúc. Web tự nối lại ngay khi có chỗ.');
      }
      if (err.definite && err.status !== 429) return giveUp(email, conn, rules.setupErrorText(err));
      c.deployTried = false;
      throw err;
    }
    return undefined;
  }
  if (a.state === 'DEPLOY_FAILED') return giveUp(email, conn, 'Chưa khởi động được kết nối. Hãy đăng nhập lại.');
  if (a.state === 'DEPLOYED' && a.connectionStatus === 'CONNECTED') return becomeReady(email, conn);
  if (Date.now() - c.phaseAt > CONNECT_LIMIT_MS) {
    if (c.spec && api.free() && a.connectionStatus !== 'DISCONNECTED_FROM_BROKER') return keepTrying(email, conn, 'Sàn chưa trả lời, web đang tự thử lại.');
    return giveUp(email, conn, a.connectionStatus === 'DISCONNECTED_FROM_BROKER'
      ? 'Không đăng nhập được vào sàn. Hãy kiểm tra số tài khoản, mật khẩu và tên máy chủ rồi đăng nhập lại.'
      : 'Kết nối quá lâu không xong. Hãy đăng nhập lại.');
  }
  return undefined;
}

async function becomeReady(email, conn) {
  const a = acct(conn);
  const info = await api.accountInformation(a);
  if (info.type !== 'ACCOUNT_TRADE_MODE_DEMO' && !rules.realAllowed()) {
    await removeRemote(conn); // không giữ đường vào tài khoản thật
    conn.info = { ...conn.info, account: trade.clean(info.login, 20), demo: false };
    setPhase(email, conn, 'blocked', 'Đăng nhập đúng, nhưng đây là tài khoản tiền thật nên web đã ngắt ngay và xoá mật khẩu. Bản này chỉ nhận tài khoản demo: hãy mở tài khoản demo trong ứng dụng MT5 rồi nối lại.');
    return;
  }
  const same = allCloud().find(x => x.conn.id !== conn.id && ['ready', 'sleeping'].includes(x.conn.cloud.phase) && x.conn.info.account === String(info.login) && String(x.conn.info.server).toLowerCase() === String(info.server).toLowerCase());
  if (same) {
    await removeRemote(conn);
    setPhase(email, conn, 'blocked', 'Tài khoản MT5 này đang được nối với một tài khoản web khác.');
    return;
  }
  const names = rules.goldCandidates(await api.symbols(a));
  let spec = null;
  for (const name of names.slice(0, 8)) {
    const s = rules.specOf(name, await api.specification(a, name));
    if (s.tradable && ['', 'USD', 'USC'].includes(s.profitCurrency.toUpperCase())) { spec = s; break; }
  }
  if (!spec) { await giveUp(email, conn, 'Tài khoản này không có mã vàng (XAUUSD) giao dịch được. Hãy dùng tài khoản khác.'); return; }
  conn.cloud.spec = spec;
  await readInfo(conn, info);
  conn.cloud.troubleSince = 0;
  adopt(email, conn);
  setPhase(email, conn, 'ready');
}
// Nối lại đúng tài khoản MT5 cũ: nhận lại các lệnh từng đặt từ web để khách tiếp tục sửa, đóng được.
function adopt(email, conn) {
  const key = `${conn.info.account}@${conn.info.server}`.toLowerCase();
  for (const o of store.load().orders) {
    if (o.email !== email || !o.cloud || o.status !== 'detached' || o.accountKey !== key) continue;
    o.connectionId = conn.id;
    delete o.goneSince; delete o.cancelWanted;
    trade.setStatus(o, 'checking', 'Đã nối lại tài khoản, đang đọc lại lệnh từ sàn.');
    trade.audit(email, 'order_adopted', { orderId: o.id });
  }
}

// ---------------------------------------------------------------- đọc tài khoản và giá của sàn
async function readInfo(conn, known, withPrice = true) {
  const a = acct(conn);
  const { spec } = conn.cloud;
  const [info, fresh] = await Promise.all([known || api.accountInformation(a), withPrice ? api.price(a, spec.symbol) : null]);
  const q = fresh || {};
  const perTick = Number(q.lossTickValue) || 0;
  const blockedWhy = info.investorMode === true ? 'Bạn đã đăng nhập bằng mật khẩu chỉ xem (investor). Hãy ngắt kết nối và nối lại bằng mật khẩu giao dịch.'
    : info.tradeAllowed === false ? 'Sàn đang không cho tài khoản này đặt lệnh.' : '';
  conn.info = {
    account: trade.clean(info.login, 20), server: trade.clean(info.server), broker: trade.clean(info.broker), name: trade.clean(info.name),
    currency: trade.clean(info.currency, 8), symbol: spec.symbol, demo: info.type === 'ACCOUNT_TRADE_MODE_DEMO', autoTrading: !blockedWhy, blockedWhy, guarded: !api.free() || Number(info.guard) === rules.GUARD,
    balance: Number(info.balance) || 0, equity: Number(info.equity) || 0, hedging: info.marginMode !== 'ACCOUNT_MARGIN_MODE_RETAIL_NETTING' && info.marginMode !== 'ACCOUNT_MARGIN_MODE_EXCHANGE',
    ...(fresh ? { bid: Number(q.bid) || null, ask: Number(q.ask) || null, quoteAt: Date.parse(q.time) || 0, valuePerPrice: perTick > 0 ? perTick / spec.tick : null } : { bid: conn.info.bid, ask: conn.info.ask, quoteAt: conn.info.quoteAt, valuePerPrice: conn.info.valuePerPrice }),
    margin: Number(info.margin) || 0, freeMargin: Number(info.freeMargin) || 0, marginLevel: Number(info.marginLevel) || 0, leverage: Number(info.leverage) || 0,
    minLot: spec.minLot, lotStep: spec.lotStep, maxLot: Math.min(spec.maxLot || Infinity, rules.cloudLimits().maxLot),
  };
  conn.lastSeen = Date.now();
  if (fresh) conn.priceAt = Date.now();
}

// Trước khi xem trước hoặc đặt lệnh: lấy số liệu mới từ sàn (dùng lại nếu vừa đọc xong).
async function refresh(email, connectionId, maxAgeMs = 5000) {
  const conn = trade.userOf(email).connections.find(c => c.id === connectionId && !c.revoked);
  if (conn?.type !== 'cloud' || conn.cloud.phase !== 'ready') return;
  watching.set(email, Date.now());
  if (!conn.cloud.troubleSince && Date.now() - (conn.priceAt || 0) <= maxAgeMs) return;
  try { await readInfo(conn); conn.cloud.troubleSince = 0; conn.cloud.message = ''; } catch (err) { console.error('[cloud] chưa đọc được tài khoản:', err.code || err.message); }
}

// ---------------------------------------------------------------- đặt, huỷ, đóng lệnh
async function dispatch(email, orderId) {
  const order = store.load().orders.find(o => o.id === orderId && o.email === email);
  const u = trade.userOf(email);
  const conn = u.connections.find(c => c.id === order?.connectionId);
  if (!order?.cloud || !conn) return order;
  await withLock(conn.id, async () => {
    if (order.status !== 'queued') return;
    const now = Date.now();
    if (u.stopped || conn.revoked) { trade.setStatus(order, 'cancelled', u.stopped ? 'Dừng khẩn cấp' : 'Kết nối đã ngắt'); store.save(); return; }
    if (now >= order.validUntil || now - Date.parse(order.createdAt) > 10 * SEC) { trade.setStatus(order, 'expired', 'Máy chủ đang bận nên lệnh chưa được gửi. Hãy đặt lại.'); store.save(); return; }
    trade.setStatus(order, 'sent');
    order.sentAt = now;
    trade.audit(email, 'order_sent', { orderId: order.id });
    store.save();
    const buy = order.direction === 'BUY';
    const r = await api.trade(acct(conn), {
      actionType: order.pending ? (buy ? 'ORDER_TYPE_BUY_LIMIT' : 'ORDER_TYPE_SELL_LIMIT') : (buy ? 'ORDER_TYPE_BUY' : 'ORDER_TYPE_SELL'),
      symbol: order.brokerSymbol, volume: order.lot, stopLoss: order.brokerSl, takeProfit: order.brokerTp, clientId: clientId(order),
      ...(order.pending ? { openPrice: order.brokerEntry, ...(conn.cloud.spec.expiry ? { expiration: { type: 'ORDER_TIME_SPECIFIED', time: new Date(order.validUntil).toISOString() } } : {}) } : { slippage: Math.max(1, Math.round(0.5 / conn.cloud.spec.point)) }),
      // MT5 tự kiểm lại lần cuối: giá không chạy xa mức khách xác nhận, lỗ tại SL không cao hơn con số khách đã xem
      ...(api.free() ? { refPrice: order.brokerEntry, maxDrift: Math.max(0.5, Math.abs(order.brokerEntry - order.brokerSl) * 0.1), maxLoss: Math.round((order.lossAtSl * 1.15 + 0.01) * 100) / 100 } : {}),
    });
    if (r.ticket) order.ticket = trade.clean(r.ticket, 24);
    if (r.result === 'failed') trade.setStatus(order, 'failed', rules.tradeErrorText(r));
    else if (r.result === 'unsure' || !r.ticket || (!order.pending && r.code === 'TRADE_RETCODE_PLACED')) trade.setStatus(order, 'checking', 'Đang kiểm tra với sàn, không cần đặt lại.');
    else trade.setStatus(order, order.pending ? 'placed' : 'filled');
    if (order.status === 'placed' && u.stopped) order.cancelWanted = 'cancelled';
    trade.audit(email, `order_${order.status}`, { orderId: order.id, code: r.code });
    store.save();
  });
  soon(conn.id);
  return order;
}

async function cancelPending(email, conn, order) {
  const r = await api.trade(acct(conn), { actionType: 'ORDER_CANCEL', orderId: order.ticket });
  if (r.result !== 'ok') { delete order.cancelNote; return false; }
  const expired = order.cancelWanted === 'expired';
  trade.setStatus(order, expired ? 'expired' : 'cancelled', expired ? 'Hết hạn chờ khớp' : order.cancelNote || 'Dừng khẩn cấp');
  delete order.cancelWanted;
  trade.audit(email, `order_${order.status}`, { orderId: order.id });
  store.save();
  return true;
}

function openOrder(email, token, orderId) {
  trade.requireUnlocked(email, token, Date.now());
  const order = store.load().orders.find(o => o.id === orderId && o.email === email && o.cloud);
  if (!order) throw bad('Không tìm thấy lệnh.', 404);
  const conn = cloudOf(email, order.connectionId);
  if (conn.cloud.phase !== 'ready') throw bad('Tài khoản MT5 chưa sẵn sàng. Bạn có thể quản lý lệnh ngay trong ứng dụng MT5.');
  if (conn.info.blockedWhy) throw bad(conn.info.blockedWhy);
  return { order, conn };
}

// Khách xoá lệnh chờ, hoặc đóng hết / đóng một phần lệnh đang chạy.
async function closeOrder(email, token, orderId, volume) {
  const { order, conn } = openOrder(email, token, orderId);
  await withLock(conn.id, async () => {
    if (order.status === 'placed') {
      order.cancelNote = 'Bạn đã huỷ';
      if (!(await cancelPending(email, conn, order))) throw bad('Sàn chưa huỷ được lệnh. Có thể lệnh vừa khớp, đợi vài giây để cập nhật.');
    } else if (order.status === 'filled') {
      const part = rules.closeVolume(volume, order.lot, conn.cloud.spec);
      // lần đóng trước chưa rõ kết quả thì không gửi thêm, tránh đóng hai lần
      if (Date.now() - (order.closeUnsureAt || 0) < 30 * SEC) throw bad('Yêu cầu đóng trước đang được kiểm tra với sàn. Đợi khoảng 30 giây rồi xem lại.');
      const r = await api.trade(acct(conn), part ? { actionType: 'POSITION_PARTIAL', positionId: order.ticket, volume: part } : { actionType: 'POSITION_CLOSE_ID', positionId: order.ticket });
      trade.audit(email, part ? 'order_close_part' : 'order_close', { orderId: order.id, code: r.code, ...(part ? { volume: part } : {}) });
      if (r.result === 'failed') throw bad(rules.tradeErrorText(r).replace('nhận lệnh', 'nhận yêu cầu đóng lệnh'));
      // đóng một phần đã được sàn nhận thì vị thế còn lại chạy bình thường, không treo câu chờ
      if (r.result === 'unsure') order.closeUnsureAt = Date.now(); else delete order.closeUnsureAt;
      order.message = part && r.result === 'ok' ? '' : 'Đã gửi yêu cầu đóng, đang chờ sàn xác nhận.';
      store.save();
    } else throw bad('Lệnh này không còn mở.');
    await syncOrders(email, conn).catch(() => {}); // hiện kết quả ngay; chưa đọc được thì vòng lặp nền đọc tiếp
  });
  soon(conn.id);
}

// Sửa SL/TP của lệnh đang chạy, hoặc giá vào/SL/TP của lệnh chờ.
async function modifyOrder(email, token, input) {
  const { order, conn } = openOrder(email, token, input.orderId);
  await refresh(email, conn.id, 2000);
  await withLock(conn.id, async () => {
    if (!['placed', 'filled'].includes(order.status)) throw bad('Lệnh này không còn mở.');
    if (Date.now() - (conn.priceAt || 0) > 15 * SEC) throw bad('Chưa đọc được giá mới nhất từ sàn nên chưa sửa được. Thử lại sau vài giây.');
    const next = rules.checkModify(order, input, { info: conn.info, spec: conn.cloud.spec, maxRiskPercent: trade.limits().maxRiskPercent });
    // luôn gửi cả SL và TP: thiếu một mức có thể bị sàn hiểu là xoá mức đó
    const r = await api.trade(acct(conn), order.status === 'placed'
      ? { actionType: 'ORDER_MODIFY', orderId: order.ticket, openPrice: next.price, stopLoss: next.stopLoss, takeProfit: next.takeProfit }
      : { actionType: 'POSITION_MODIFY', positionId: order.ticket, stopLoss: next.stopLoss, takeProfit: next.takeProfit });
    trade.audit(email, 'order_modify', { orderId: order.id, code: r.code });
    if (r.result === 'failed') throw bad(rules.tradeErrorText(r).replace('nhận lệnh', 'nhận thay đổi'));
    if (r.result === 'unsure') { store.save(); throw bad('Chưa rõ sàn đã nhận thay đổi chưa. Web đang đọc lại lệnh, xem lại sau vài giây.'); }
    Object.assign(order, { brokerEntry: next.price, brokerSl: next.stopLoss, brokerTp: next.takeProfit, message: '' });
    order.lossAtSl = Math.round(Math.max(0, (next.price - next.stopLoss) * (order.direction === 'BUY' ? 1 : -1)) * conn.info.valuePerPrice * order.lot * 100) / 100;
    store.save();
  }).finally(() => soon(conn.id));
}

// Thao tác hàng loạt như menu "···" của MT5. Lệnh nào lỗi thì để nguyên và báo lại số lượng.
async function bulk(email, token, kind) {
  trade.requireUnlocked(email, token, Date.now());
  const pick = { positions: o => o.status === 'filled', profit: o => o.status === 'filled' && o.profit > 0, loss: o => o.status === 'filled' && o.profit < 0, orders: o => o.status === 'placed' }[kind];
  if (!pick) throw bad('Thao tác không hợp lệ.');
  const conn = cloudOf(email);
  const list = liveOrders(conn).filter(pick);
  let failed = 0;
  for (const o of list) { try { await closeOrder(email, token, o.id); } catch { failed += 1; } }
  return { done: list.length - failed, failed };
}

// Đọc lại ngay tài khoản, vị thế và lệnh (khi khách đang mở cửa sổ đóng/sửa lệnh).
async function syncNow(email) {
  const conn = allCloud().find(x => x.email === email && x.conn.cloud.phase === 'ready')?.conn;
  if (!conn || Date.now() - (conn.priceAt || 0) < 4000) return;
  watching.set(email, Date.now());
  await withLock(conn.id, async () => { await readInfo(conn); await syncOrders(email, conn); }).catch(err => console.error('[cloud] chưa đọc lại được:', err.code || err.message));
}

// Dừng khẩn cấp: huỷ ngay các lệnh chờ trên sàn, cái nào chưa được thì vòng lặp nền thử tiếp.
async function flushCancels(email) {
  let left = 0;
  for (const { conn } of allCloud().filter(x => x.email === email && x.conn.cloud.phase === 'ready')) {
    await withLock(conn.id, async () => {
      for (const o of liveOrders(conn).filter(x => x.cancelWanted)) if (!(await cancelPending(email, conn, o))) left += 1;
    });
    soon(conn.id);
  }
  return left;
}

async function disconnect(email, connectionId) {
  const conn = cloudOf(email, connectionId);
  return withLock(conn.id, async () => {
    let notCancelled = 0; let open = 0;
    for (const o of ordersOf(conn).filter(x => LIVE.has(x.status) || x.status === 'queued')) {
      if (o.status === 'queued') { trade.setStatus(o, 'cancelled', 'Kết nối đã ngắt'); continue; }
      if (o.status === 'placed' && conn.cloud.phase === 'ready') {
        o.cancelNote = 'Huỷ khi ngắt kết nối';
        if (await cancelPending(email, conn, o)) continue;
      }
      if (o.status === 'filled') open += 1; else notCancelled += 1;
      trade.setStatus(o, 'detached', o.status === 'filled' ? 'Đã ngắt kết nối. Lệnh vẫn chạy trên sàn với SL và TP đã đặt.' : 'Đã ngắt kết nối khi chưa huỷ được. Hãy kiểm tra lệnh chờ trong MT5.');
    }
    if (conn.cloud.phase === 'creating' && !conn.cloud.accountId) markLost(conn);
    conn.revoked = true;
    links.delete(conn.id); nextAt.delete(conn.id); creds.delete(conn.id);
    trade.audit(email, 'cloud_disconnect', { connectionId: conn.id });
    store.save();
    await removeRemote(conn);
    return { open, notCancelled };
  });
}

// ---------------------------------------------------------------- theo dõi lệnh trên sàn
const idOf = v => String(v ?? '');
// Chưa có mã lệnh (mất mạng đúng lúc gửi) và sàn không giữ ghi chú của web: nhận diện bằng dấu riêng của công cụ,
// đúng mã, chiều, khối lượng, mở sau lúc gửi. Thà nhận nhầm là "đã vào" còn hơn báo "chưa vào" để khách đặt lại lần nữa.
const looksLike = (o, x) => !o.ticket && Number(x.magic) === MAGIC && x.symbol === o.brokerSymbol && String(x.type || '').includes(o.direction)
  && Math.abs(Number(x.volume) - o.lot) < 1e-9 && Date.parse(x.time) >= (o.sentAt || 0) - MIN && Date.parse(x.time) <= (o.sentAt || 0) + 2 * MIN
  && !store.load().orders.some(z => z !== o && z.connectionId === o.connectionId && z.ticket && [idOf(x.id), idOf(x.positionId), idOf(x.orderId)].includes(z.ticket));
const matches = (o, x) => looksLike(o, x) || (o.ticket && [idOf(x.id), idOf(x.positionId)].includes(o.ticket)) || (o.positionId && idOf(x.id) === o.positionId) || idOf(x.clientId) === clientId(o);

async function syncOrders(email, conn) {
  const live = liveOrders(conn).filter(o => o.status !== 'sent' || Date.now() - (o.sentAt || 0) > MIN);
  const watched = isWatched(email);
  if (!live.length && !watched) return;
  const a = acct(conn);
  const [open, pendings] = await Promise.all([api.positions(a), watched || live.some(o => o.status !== 'filled') ? api.orders(a) : []]);
  // lệnh khách mở ngoài web: chỉ hiện để tổng số khớp với tài khoản, web không can thiệp
  const mine = ordersOf(conn);
  conn.external = [...open.map(x => outside(x, false)), ...pendings.map(x => outside(x, true))].filter(x => !mine.some(o => matches(o, x.raw))).slice(0, 50).map(({ raw, ...x }) => x);
  for (const o of live) {
    const pos = open.find(x => matches(o, x));
    const pend = pos ? null : pendings.find(x => matches(o, x));
    if (pos) { await onPosition(email, conn, o, pos); await readRealized(conn, o); }
    else if (pend) {
      if (o.status !== 'placed') { trade.setStatus(o, 'placed'); trade.audit(email, 'order_placed', { orderId: o.id }); }
      o.ticket = idOf(pend.id);
      delete o.goneSince;
      // mức đang có trên sàn mới là đúng (khách có thể sửa trong ứng dụng MT5)
      o.brokerEntry = Number(pend.openPrice) || o.brokerEntry;
      o.brokerSl = Number(pend.stopLoss) || o.brokerSl;
      o.brokerTp = Number(pend.takeProfit) || o.brokerTp;
      o.lot = Number(pend.currentVolume ?? pend.volume) || o.lot;
      if (trade.userOf(email).stopped) o.cancelWanted = 'cancelled';
      else if (Date.now() >= o.validUntil && !o.cancelWanted) o.cancelWanted = 'expired';
      if (o.cancelWanted) await cancelPending(email, conn, o);
    } else await onGone(email, conn, o);
  }
  store.save();
}

const outside = (x, pending) => ({
  raw: x, pending, ticket: idOf(x.id), symbol: trade.clean(x.symbol, 20), type: String(x.type || '').replace(/^(POSITION|ORDER)_TYPE_/, '').toLowerCase().replace(/_/g, ' '),
  lot: Number(x.currentVolume ?? x.volume) || 0, open: Number(x.openPrice) || null, current: Number(x.currentPrice) || null, stopLoss: Number(x.stopLoss) || null, takeProfit: Number(x.takeProfit) || null,
  profit: pending ? null : Math.round(((Number(x.profit) || 0) + (Number(x.swap) || 0)) * 100) / 100, time: x.time || '',
});

const NO_STOPS = 'CHÚ Ý: trên sàn, lệnh này đang thiếu SL hoặc TP. Hãy đặt lại ngay.';
async function onPosition(email, conn, o, pos) {
  const first = o.status !== 'filled';
  if (first) { trade.setStatus(o, 'filled'); trade.audit(email, 'order_filled', { orderId: o.id }); }
  delete o.cancelWanted; delete o.goneSince;
  o.ticket = idOf(pos.id);
  o.brokerEntry = Number(pos.openPrice) || o.brokerEntry;
  o.lot = Number(pos.volume) || o.lot;
  o.currentPrice = Number(pos.currentPrice) || null;
  o.swap = Number(pos.swap) || 0;
  o.openedAt = pos.time || o.openedAt || new Date().toISOString();
  o.profit = Math.round(((Number(pos.profit) || 0) + (Number(pos.swap) || 0)) * 100) / 100;
  // khớp xong mà sàn bỏ mất SL/TP thì gắn lại đúng một lần
  if (!o.protected) {
    o.protected = true;
    if (!(pos.stopLoss > 0) || !(pos.takeProfit > 0)) {
      const r = await api.trade(acct(conn), { actionType: 'POSITION_MODIFY', positionId: o.ticket, stopLoss: o.brokerSl, takeProfit: o.brokerTp });
      if (r.result !== 'ok') { o.message = 'CHÚ Ý: sàn chưa gắn SL/TP cho lệnh này. Hãy mở MT5 và đặt ngay.'; }
      return;
    }
  }
  // khách tự gỡ SL/TP trong ứng dụng MT5: web nhắc, không tự ý gắn lại
  const bare = !(pos.stopLoss > 0) || !(pos.takeProfit > 0);
  if (bare) o.message = NO_STOPS; else if (o.message === NO_STOPS || o.message.startsWith('CHÚ Ý: sàn chưa gắn')) o.message = '';
  if (pos.stopLoss > 0) o.brokerSl = Number(pos.stopLoss);
  if (pos.takeProfit > 0) o.brokerTp = Number(pos.takeProfit);
}

// Lệnh còn chạy nhưng đã đóng một phần: lãi/lỗ của phần đó chỉ có trong lịch sử của sàn. Đọc lại mỗi khi khối lượng đổi.
async function readRealized(conn, o) {
  if (o.realizedLot === o.lot || Date.now() - (o.realizedTryAt || 0) < 30 * SEC) return;
  o.realizedTryAt = Date.now();
  try {
    const deals = await api.dealsByPosition(acct(conn), o.positionId || o.ticket);
    const outs = deals.filter(d => OUT.has(d.entryType));
    const vol = list => list.reduce((s, d) => s + (Number(d.volume) || 0), 0);
    if (Math.abs(vol(deals.filter(d => d.entryType === 'DEAL_ENTRY_IN')) - vol(outs) - o.lot) > 1e-6) return; // sàn ghi lịch sử chậm: lượt sau đọc lại
    o.realized = outs.length ? Math.round(100 * deals.reduce((s, d) => s + (Number(d.profit) || 0) + (Number(d.swap) || 0) + (Number(d.commission) || 0), 0)) / 100 : 0;
    o.realizedLot = o.lot;
  } catch (err) { console.error('[cloud] chưa đọc được phần đã đóng:', err.code || err.message); }
}

const OUT = new Set(['DEAL_ENTRY_OUT', 'DEAL_ENTRY_OUT_BY', 'DEAL_ENTRY_INOUT']);
async function onGone(email, conn, o) {
  const a = acct(conn);
  o.goneSince = o.goneSince || Date.now();
  if (!o.ticket) { // chưa rõ sàn có nhận không: tìm theo mã của web
    if (Date.now() - o.sentAt < 90 * SEC) return;
    const range = [o.sentAt - 2 * MIN, Date.now() + MIN];
    const [deals, hist] = await Promise.all([api.dealsByTime(a, ...range), api.historyOrdersByTime(a, ...range)]);
    const hit = [...deals, ...hist].find(x => idOf(x.clientId) === clientId(o)) || [...deals.filter(d => d.entryType === 'DEAL_ENTRY_IN'), ...hist].find(x => looksLike(o, x));
    if (!hit) { trade.setStatus(o, 'failed', 'Sàn không nhận được lệnh này. Hãy xem lại trong ứng dụng MT5 trước khi đặt lại.'); trade.audit(email, 'order_failed', { orderId: o.id, code: 'NOT_FOUND' }); return; }
    o.ticket = idOf(hit.positionId || hit.orderId || hit.id);
  }
  const deals = await api.dealsByPosition(a, o.positionId || o.ticket);
  const outs = deals.filter(d => OUT.has(d.entryType));
  if (outs.length) {
    const last = outs[outs.length - 1];
    const vol = outs.reduce((s, d) => s + (Number(d.volume) || 0), 0);
    if (vol > 0) o.closePrice = Math.round(100 * outs.reduce((s, d) => s + Number(d.price) * Number(d.volume), 0) / vol) / 100;
    const entry = deals.find(d => d.entryType === 'DEAL_ENTRY_IN');
    if (entry?.price > 0) o.brokerEntry = Number(entry.price);
    o.profit = Math.round(100 * deals.reduce((s, d) => s + (Number(d.profit) || 0) + (Number(d.swap) || 0) + (Number(d.commission) || 0), 0)) / 100;
    const sum = k => Math.round(100 * deals.reduce((s, d) => s + (Number(d[k]) || 0), 0)) / 100;
    o.swap = sum('swap'); o.commission = sum('commission');
    o.lot = Math.round(vol * 100) / 100 || o.lot; // gồm cả các lần đóng một phần
    o.openedAt = o.openedAt || entry?.time;
    o.closedAt = new Date(Date.parse(last.time) || Date.now()).toISOString();
    trade.setStatus(o, last.reason === 'DEAL_REASON_TP' ? 'closed_tp' : last.reason === 'DEAL_REASON_SL' ? 'closed_sl' : 'closed');
    delete o.cancelWanted;
    trade.audit(email, `order_${o.status}`, { orderId: o.id });
    return;
  }
  if (!deals.length) {
    const h = await api.historyOrder(a, o.ticket);
    const end = { ORDER_STATE_CANCELED: ['cancelled', 'Đã huỷ trên sàn'], ORDER_STATE_EXPIRED: ['expired', 'Hết hạn chờ khớp'], ORDER_STATE_REJECTED: ['failed', 'Sàn từ chối lệnh.'] }[h?.state];
    if (end) {
      const expired = end[0] === 'cancelled' && Date.now() >= o.validUntil;
      trade.setStatus(o, expired ? 'expired' : end[0], expired ? 'Hết hạn chờ khớp' : end[1]);
      delete o.cancelWanted;
      trade.audit(email, `order_${o.status}`, { orderId: o.id });
      return;
    }
    if (h?.positionId && idOf(h.positionId) !== o.ticket) o.positionId = idOf(h.positionId);
  }
  // sàn thường ghi lịch sử chậm vài giây: để lượt sau đọc lại
  if (Date.now() - o.goneSince > HOUR) trade.setStatus(o, 'detached', 'Không đọc được lịch sử lệnh này. Hãy xem trong MT5.');
}

async function syncReady(email, conn) {
  const live = liveOrders(conn);
  const watched = isWatched(email);
  if (!watched && !live.length) {
    if (Date.now() - conn.cloud.lastActive > cfg().idleHours * HOUR) {
      await api.undeploy(conn.cloud.accountId);
      setPhase(email, conn, 'sleeping', NAP_TEXT);
    }
    nextAt.set(conn.id, Date.now() + 5 * MIN);
    return;
  }
  try {
    if (watched) await readInfo(conn, null, false); // giá chỉ đọc khi cần (đặt, sửa, đóng) để đỡ tốn hạn mức
    await syncOrders(email, conn);
    if (conn.cloud.troubleSince) { conn.cloud.troubleSince = 0; conn.cloud.message = ''; }
    store.save();
  } catch (err) {
    if (err.status === 429) { nextAt.set(conn.id, Math.max(err.retryAt || 0, Date.now() + MIN)); return; }
    conn.cloud.troubleSince = conn.cloud.troubleSince || Date.now();
    conn.cloud.message = 'Đang mất kết nối với sàn, web tự thử lại.';
    store.save();
    if (Date.now() - conn.cloud.troubleSince > TROUBLE_LIMIT_MS) {
      await giveUp(email, conn, 'Mất kết nối với sàn quá lâu. Nếu bạn vừa đổi mật khẩu MT5, hãy đăng nhập lại.');
      return;
    }
    throw err;
  }
  // mỗi lần đọc đều có hạn mức: xem thì 30 giây, chỉ canh lệnh thì 60 giây
  nextAt.set(conn.id, Date.now() + (api.free() ? (watched ? 3 : 15) : live.some(o => o.status === 'checking') ? 15 : watched ? 30 : 60) * SEC);
}

// Một bước xử lý của một kết nối.
async function step(email, conn) {
  if (busy.has(conn.id) || conn.revoked) return;
  busy.add(conn.id);
  const c = conn.cloud;
  const before = c.phase;
  const quick = isWatched(email);
  const delay = { creating: 15 * SEC, waiting_login: quick ? 5 * SEC : 2 * MIN, connecting: quick ? 5 * SEC : 20 * SEC }[c.phase] || 5 * MIN;
  nextAt.set(conn.id, Date.now() + delay);
  try {
    await withLock(conn.id, async () => {
      if (conn.revoked) return;
      if (c.phase === 'creating') await createRemote(email, conn);
      else if (c.phase === 'waiting_login') await checkLogin(email, conn);
      else if (c.phase === 'connecting') await checkConnecting(email, conn);
      else if (c.phase === 'ready') await syncReady(email, conn);
    });
    if (['waiting_login', 'connecting'].includes(conn.cloud.phase) && conn.cloud.phase !== before) soon(conn.id);
  } catch (err) {
    if (err.status === 404 && ['waiting_login', 'connecting'].includes(conn.cloud.phase)) { // đã bị xoá phía đám mây
      conn.cloud.accountId = '';
      setPhase(email, conn, 'failed', 'Kết nối này không còn trên máy chạy MT5. Hãy đăng nhập lại.');
    }
    console.error(`[cloud] ${conn.id} ${conn.cloud.phase}:`, err.code || err.message);
    nextAt.set(conn.id, Math.max(err.retryAt || 0, Date.now() + 15 * SEC));
  } finally {
    busy.delete(conn.id);
  }
}

// Khách đang mở trang MT5 hoặc bảng đặt lệnh: cập nhật nhanh hơn, và đánh thức nếu đang ngủ.
function watch(email) {
  if (!api.enabled()) return;
  const now = Date.now();
  const before = watching.get(email) || 0;
  watching.set(email, now);
  for (const { conn } of allCloud().filter(x => x.email === email)) {
    const c = conn.cloud;
    if (now - c.lastActive > 10 * MIN) { c.lastActive = now; store.save(); }
    if (now - before > WATCH_MS) soon(conn.id);
    if (c.phase === 'sleeping') {
      try { ensureCapacity(conn.id); } catch (err) { c.message = err.message; continue; }
      c.deployTried = false;
      setPhase(email, conn, 'connecting', 'Đang đánh thức kết nối, khoảng một phút.');
      soon(conn.id);
    }
  }
}

let ticking = false;
async function tick() {
  if (ticking || !api.enabled()) return;
  ticking = true;
  try {
    const now = Date.now();
    const due = allCloud().filter(x => !busy.has(x.conn.id) && (nextAt.get(x.conn.id) || 0) <= now && !['failed', 'blocked', 'sleeping'].includes(x.conn.cloud.phase));
    due.forEach(x => { step(x.email, x.conn); }); // mỗi kết nối tự chạy, một cái chậm không giữ cái khác
    if ((store.load().cloudTrash.length || store.load().cloudLost?.length) && now > (nextAt.get('trash') || 0)) { nextAt.set('trash', now + MIN); await sweepLost(); await emptyTrash(); }
  } catch (err) { console.error('[cloud] vòng lặp:', err.message); } finally { ticking = false; }
}

let timer = null;
function start() {
  if (timer) return;
  // máy chủ vừa khởi động lại giữa lúc đặt lệnh: lệnh chưa gửi thì bỏ, lệnh đã gửi thì dò với sàn
  let changed = false;
  for (const o of store.load().orders) {
    if (!o.cloud) continue;
    if (o.status === 'queued') { trade.setStatus(o, 'expired', 'Máy chủ khởi động lại trước khi gửi. Hãy đặt lại.'); changed = true; }
    if (o.status === 'sent') { trade.setStatus(o, 'checking', 'Đang kiểm tra với sàn, không cần đặt lại.'); changed = true; }
  }
  if (changed) store.save();
  timer = setInterval(tick, 2 * SEC);
  timer.unref();
}

const CANDLE_MS = 30 * SEC;
const FRAMES = new Set(['1m', '5m', '15m', '1h', '4h', '1d']);
async function candles(email, connectionId, frame = '5m') {
  const conn = cloudOf(email, connectionId);
  const tf = FRAMES.has(frame) ? frame : '5m';
  if (conn.candlesTf !== tf) { conn.candles = []; conn.candlesAt = 0; conn.candlesTf = tf; }
  if (conn.cloud.phase === 'ready' && Date.now() - (conn.candlesAt || 0) > CANDLE_MS) {
    conn.candlesAt = Date.now();
    try {
      const rows = await api.candles(acct(conn), conn.cloud.spec.symbol, tf, 300);
      const list = rows.map(r => [Date.parse(r.time) / 1000, +r.open, +r.high, +r.low, +r.close]).filter(r => r.every(Number.isFinite)).sort((x, y) => x[0] - y[0]);
      if (list.length && conn.candlesTf === tf) conn.candles = list;
    } catch (err) { console.error('[cloud] chưa đọc được nến:', err.code || err.message); }
  }
  return { candles: conn.candles, symbol: conn.info.symbol || '', digits: conn.cloud.spec?.digits ?? 2 };
}

// Phần thêm vào trạng thái trả cho giao diện.
function statusExtra(email) {
  const conn = allCloud().find(x => x.email === email)?.conn;
  return {
    enabled: api.enabled(),
    simulated: process.env.MT5_SIMULATED === 'true', // bản xem thử: phải ghi rõ là sàn giả lập
    link: conn && conn.cloud.phase === 'waiting_login' ? links.get(conn.id)?.url || '' : '',
    suggestions: conn?.cloud.phase === 'failed' ? conn.cloud.suggestions || [] : [],
    limits: rules.cloudLimits(),
  };
}

module.exports = { connect, link, disconnect, refresh, dispatch, closeOrder, modifyOrder, bulk, syncNow, flushCancels, searchServers, watch, tick, step, start, candles, statusExtra };
