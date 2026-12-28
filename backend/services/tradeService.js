// Đặt lệnh trên MT5 của khách, qua đám mây (cloudService) hoặc EA chạy trên máy khách. Web KHÔNG giữ mật khẩu sàn.
// Nguyên tắc: máy chủ tự giữ mức giá của tín hiệu (không tin số do trình duyệt gửi), đặt lệnh phải mở khoá
// bằng mã PIN (15 phút, đúng thiết bị), có giới hạn rủi ro và số lệnh. Tài khoản tiền thật cần thêm một lần đồng ý riêng.
const crypto = require('crypto');
const sessionService = require('./sessionService');
const store = require('../repositories/tradeStore');
const cloudRules = require('./cloudRules');
const { HttpError } = require('../utils/jsonResponse');

const num = (v, d) => (Number.isFinite(Number(v)) && String(v ?? '').trim() !== '' ? Number(v) : d);
const limits = () => ({
  // dưới minQuality: không cho đặt; dưới warnQuality: vẫn đặt bình thường, chỉ nhắc thêm một dòng.
  // (Biến cũ TRADE_MIN_QUALITY không còn dùng, để giá trị 70 còn sót trong .env không chặn khách nữa.)
  minQuality: num(process.env.TRADE_BLOCK_QUALITY, 50),
  warnQuality: num(process.env.TRADE_WARN_QUALITY, 70),
  minRr: num(process.env.TRADE_MIN_RR, 1),
  maxRiskPercent: num(process.env.TRADE_MAX_RISK_PERCENT, 2),
  maxOrdersPerDay: num(process.env.TRADE_MAX_ORDERS_PER_DAY, 10),
  pairDelayHours: num(process.env.TRADE_PAIR_DELAY_HOURS, 24),
});

const UNLOCK_MS = 15 * 60 * 1000;
const VIEW_MS = 60 * 60 * 1000; // sau khi nhập PIN: xem tài khoản 60 phút, đặt lệnh 15 phút
const PIN_TRIES = 5;
const PIN_LOCK_MS = 15 * 60 * 1000;
const PAIR_CODE_MS = 10 * 60 * 1000;
const ONLINE_MS = 30 * 1000;
const FRESH_MS = 15 * 1000; // đám mây: giá của sàn phải vừa đọc xong mới được dùng để đặt lệnh
const SIGNAL_KEEP_MS = 2 * 86400000;
const DEAD_STATUS = new Set(['rejected', 'cancelled', 'expired', 'failed']);
const MAX_ORDERS = Number(process.env.TRADE_MAX_ORDERS_KEPT) || 20000;
const isOver = o => DEAD_STATUS.has(o.status) || String(o.status).startsWith('closed');
const EA_STATUS = new Set(['placed', 'filled', 'closed_tp', 'closed_sl', 'closed', 'rejected', 'cancelled', 'expired', 'failed']);

const sha = v => crypto.createHash('sha256').update(String(v)).digest('hex');
const randomId = (bytes = 12) => crypto.randomBytes(bytes).toString('hex');
const clean = (v, max = 60) => String(v ?? '').replace(/[\r\n;|]/g, ' ').slice(0, max);
const bad = (msg, status = 400) => new HttpError(status, msg);

// PIN chỉ có 6 số nên trộn thêm khoá bí mật của máy chủ (TRADE_SECRET, không thì khoá phiên đăng nhập):
// lộ riêng tệp dữ liệu thì vẫn không dò ra được PIN.
function pinHash(pin, salt) {
  const secret = process.env.TRADE_SECRET || sessionService.getSecret();
  if (!secret) throw bad('Máy chủ chưa có khoá bí mật nên chưa bật được chức năng đặt lệnh.', 503);
  const mixed = crypto.createHmac('sha256', `trade-pin:${secret}`).update(String(pin)).digest();
  return crypto.scryptSync(mixed, salt, 32).toString('hex');
}

function userOf(email) {
  const db = store.load();
  if (!db.users[email]) db.users[email] = { pin: null, unlocks: [], stopped: false, pairing: null, connections: [] };
  return db.users[email];
}

function audit(email, action, detail = {}) {
  const db = store.load();
  db.audit.push({ at: new Date().toISOString(), email, action, ...detail });
  if (db.audit.length > 2000) db.audit.splice(0, db.audit.length - 2000);
}

// ---------------------------------------------------------------- mã PIN & mở khoá theo thiết bị
function newPin(pin) {
  const p = String(pin ?? '');
  if (!/^\d{6}$/.test(p)) throw bad('Mã PIN phải đúng 6 chữ số.');
  if (/^(\d)\1{5}$/.test(p) || '01234567890'.includes(p) || '09876543210'.includes(p)) throw bad('Mã PIN này quá dễ đoán. Hãy chọn mã khác.');
  const salt = randomId(16);
  return { salt, hash: pinHash(p, salt), fails: 0, lockedUntil: 0 };
}

function checkPin(email, pin, now) {
  const u = userOf(email);
  if (!u.pin) throw bad('Bạn chưa tạo mã PIN giao dịch.');
  if (u.pin.lockedUntil > now) throw bad(`Nhập sai quá ${PIN_TRIES} lần. Thử lại sau ${Math.ceil((u.pin.lockedUntil - now) / 60000)} phút.`, 429);
  const ok = crypto.timingSafeEqual(Buffer.from(pinHash(String(pin ?? '').slice(0, 20), u.pin.salt), 'hex'), Buffer.from(u.pin.hash, 'hex'));
  if (!ok) {
    u.pin.fails += 1;
    const left = PIN_TRIES - u.pin.fails;
    if (left <= 0) { u.pin.fails = 0; u.pin.lockedUntil = now + PIN_LOCK_MS; }
    audit(email, 'pin_wrong');
    store.save();
    throw bad(left > 0 ? `Mã PIN không đúng, còn ${left} lần thử.` : 'Nhập sai quá nhiều lần. Mã PIN bị khoá 15 phút.', 401);
  }
  u.pin.fails = 0;
  return u;
}

function issueUnlock(u, now) {
  const token = randomId(24);
  u.unlocks = [...u.unlocks.filter(x => (x.viewUntil || x.until) > now).slice(-4), { hash: sha(token), until: now + UNLOCK_MS, viewUntil: now + VIEW_MS }];
  return { token, until: now + UNLOCK_MS, viewUntil: now + VIEW_MS };
}

function setPin(email, pin, now = Date.now()) {
  const u = userOf(email);
  if (u.pin) throw bad('Bạn đã có mã PIN rồi.');
  u.pin = newPin(pin);
  const out = issueUnlock(u, now);
  audit(email, 'pin_set');
  store.save();
  return out;
}

function changePin(email, oldPin, pin, now = Date.now()) {
  const u = checkPin(email, oldPin, now);
  u.pin = newPin(pin);
  u.unlocks = [];
  const out = issueUnlock(u, now);
  audit(email, 'pin_changed');
  store.save();
  return out;
}

// Quên PIN: chỉ xoá được khi không còn kết nối nào, nên người lấy được phiên web không dùng đường này để đặt lệnh.
function clearPin(email) {
  const u = userOf(email);
  if (u.connections.some(c => !c.revoked)) throw bad('Hãy ngắt mọi kết nối MT5 trước khi tạo lại mã PIN.');
  u.pin = null;
  u.unlocks = [];
  u.pairing = null;
  audit(email, 'pin_cleared');
  store.save();
}

function unlock(email, pin, now = Date.now()) {
  const out = issueUnlock(checkPin(email, pin, now), now);
  audit(email, 'unlock');
  store.save();
  return out;
}

function unlockedUntil(email, token, now = Date.now()) {
  if (!token) return 0;
  const hit = userOf(email).unlocks.find(x => x.hash === sha(token) && x.until > now);
  return hit ? hit.until : 0;
}

// Xem số dư, lệnh, biểu đồ của tài khoản MT5: đã tạo PIN thì phải nhập PIN trên đúng thiết bị này.
function canView(email, token, now = Date.now()) {
  const u = userOf(email);
  return !u.pin || Boolean(token && u.unlocks.some(x => x.hash === sha(token) && (x.viewUntil || x.until) > now));
}

function requireUnlocked(email, token, now) {
  if (!unlockedUntil(email, token, now)) throw bad('Cần nhập mã PIN để mở quyền giao dịch (hiệu lực 15 phút trên thiết bị này).', 403);
}

// ---------------------------------------------------------------- ghép nối EA
function createPairing(email, token, now = Date.now()) {
  requireUnlocked(email, token, now);
  const code = crypto.randomBytes(5).toString('hex').toUpperCase();
  userOf(email).pairing = { hash: sha(code), until: now + PAIR_CODE_MS };
  audit(email, 'pair_code');
  store.save();
  return { code, until: now + PAIR_CODE_MS };
}

function pairEa({ code, account, server, broker }, now = Date.now()) {
  const db = store.load();
  const hash = sha(String(code || '').trim().toUpperCase());
  const email = Object.keys(db.users).find(e => db.users[e].pairing?.hash === hash && db.users[e].pairing.until > now);
  if (!email) throw bad('Mã ghép nối sai hoặc đã hết hạn.', 401);
  const u = db.users[email];
  u.pairing = null;
  const key = randomId(32);
  // Lần ghép đầu dùng được ngay; ghép thêm hoặc đổi máy phải chờ, để chủ tài khoản kịp phát hiện nếu không phải mình.
  const activeAt = u.connections.length ? now + limits().pairDelayHours * 3600000 : now;
  const conn = { id: randomId(6), keyHash: sha(key), createdAt: now, activeAt, revoked: false, lastSeen: 0, info: { account: clean(account, 20), server: clean(server), broker: clean(broker) }, candles: [] };
  u.connections.push(conn);
  audit(email, 'ea_paired', { connectionId: conn.id, account: conn.info.account, server: conn.info.server });
  store.save();
  return { key, connectionId: conn.id, activeAt, email };
}

function findByKey(key) {
  const db = store.load();
  const hash = sha(key || '');
  for (const [email, u] of Object.entries(db.users)) {
    const conn = u.connections.find(c => c.keyHash && c.keyHash === hash && !c.revoked);
    if (conn) return { email, u, conn };
  }
  throw bad('Khoá EA không hợp lệ hoặc đã bị thu hồi.', 401);
}

function revokeConnection(email, id) {
  const conn = userOf(email).connections.find(c => c.id === id && !c.revoked);
  if (!conn) throw bad('Không tìm thấy kết nối.', 404);
  conn.revoked = true;
  for (const o of store.load().orders) if (o.connectionId === id && o.status === 'queued') setStatus(o, 'cancelled', 'Kết nối đã bị thu hồi');
  audit(email, 'ea_revoked', { connectionId: id });
  store.save();
}

// ---------------------------------------------------------------- tín hiệu & lệnh
function setStatus(order, status, message = '') {
  order.status = status;
  order.message = clean(message, 200);
  order.updatedAt = new Date().toISOString();
}

// Máy chủ ghi lại tín hiệu vừa phân tích; lệnh chỉ được lập từ bản ghi này.
function recordSignal(email, signal, now = Date.now()) {
  if (!['BUY', 'SELL'].includes(signal.direction) || !String(signal.symbol).startsWith('XAU')) return null;
  const tps = [signal.takeProfit1, signal.takeProfit2, signal.takeProfit3].map(Number);
  if (![signal.entry, signal.stopLoss, ...tps].every(v => Number.isFinite(Number(v)) && Number(v) > 0)) return null;
  const db = store.load();
  for (const [id, s] of Object.entries(db.signals)) if (now - s.createdAt > SIGNAL_KEEP_MS) delete db.signals[id];
  const id = randomId(8);
  db.signals[id] = {
    email, symbol: 'XAUUSD', timeframe: clean(signal.timeframe, 4), direction: signal.direction,
    pending: /LIMIT/.test(signal.orderType || ''), entry: Number(signal.entry), stopLoss: Number(signal.stopLoss), tps,
    validUntil: Number(signal.validUntil) || now + 30 * 60000, quality: Number(signal.confidence) || 0,
    newsRisk: Array.isArray(signal.quality) && signal.quality.some(p => p.label === 'Rủi ro tin tức'), createdAt: now,
  };
  store.save();
  return id;
}

function resolveTp(sig, tpChoice, customTp) {
  if (['1', '2', '3'].includes(String(tpChoice))) return sig.tps[Number(tpChoice) - 1];
  if (tpChoice !== 'custom') throw bad('Hãy chọn TP1, TP2, TP3 hoặc nhập TP của bạn.');
  const tp = Number(customTp);
  if (!Number.isFinite(tp) || tp <= 0) throw bad('TP tự nhập phải là một mức giá hợp lệ.');
  return Math.round(tp * 100) / 100;
}

// Ngày theo giờ Việt Nam: giới hạn trong ngày tính lại lúc 0 giờ, không phải 7 giờ sáng
const dayOf = t => new Date((typeof t === 'number' ? t : Date.parse(t) || 0) + 7 * 3600000).toISOString().slice(0, 10);

// Lãi/lỗ hôm nay của các lệnh đặt từ web qua đám mây (đã đóng hôm nay + đang mở).
function checkDailyLoss(email, conn, now) {
  const max = cloudRules.cloudLimits().maxDailyLossPercent;
  const today = dayOf(now);
  const total = store.load().orders
    // tính theo khách, không theo kết nối: ngắt rồi nối lại không làm mất giới hạn
    .filter(o => o.email === email && o.cloud && Number.isFinite(o.profit) && (o.status === 'filled' || (o.closedAt && dayOf(o.closedAt) === today)))
    .reduce((sum, o) => sum + o.profit + (o.status === 'filled' ? Number(o.realized) || 0 : 0), 0); // gồm phần đã đóng của lệnh còn chạy
  if (total <= -(conn.info.balance * max) / 100) throw bad(`Hôm nay các lệnh từ web đã lỗ ${Math.abs(total).toFixed(2)} ${conn.info.currency}, chạm giới hạn ${max}% một ngày. Hãy nghỉ tới ngày mai.`);
}

// Bản xem trước khách đang nhìn: máy chủ tự giữ (không tin số trình duyệt gửi) để lệnh gửi đi đúng y như trên màn hình.
const QUOTE_MS = 2 * 60 * 1000;
const quotes = new Map();
function keepQuote(email, input, e) {
  if (!e.broker) return null;
  const now = Date.now();
  for (const [k, q] of quotes) if (now - q.at > QUOTE_MS) quotes.delete(k);
  if (quotes.size > 5000) quotes.delete(quotes.keys().next().value);
  const id = randomId(9);
  quotes.set(id, { email, at: now, signalId: input.signalId, connectionId: e.conn.id, tp: e.rawTp, lot: e.lot, offset: e.broker.rawOffset });
  return id;
}
function quoteOf(email, input) {
  if (!input.quoteId) return null;
  const q = quotes.get(String(input.quoteId));
  if (!q || q.email !== email || q.signalId !== input.signalId || q.connectionId !== input.connectionId || Date.now() - q.at > QUOTE_MS) throw bad('Bản xem trước đã cũ. Hãy kiểm tra lại các mức rồi bấm đặt lần nữa.');
  return q;
}

// Kiểm tra mọi điều kiện và tính lot; dùng chung cho xem trước và đặt thật.
function evaluate(email, input, { price, marketStatus, now, previewing = false }) {
  const cfg = limits();
  const db = store.load();
  const u = userOf(email);
  const sig = db.signals[input.signalId];
  if (!sig || sig.email !== email) throw bad('Không tìm thấy tín hiệu. Hãy phân tích lại.', 404);
  if (u.stopped) throw bad('Bạn đang bật DỪNG KHẨN CẤP. Mở lại ở trang kết nối MT5 trước khi đặt lệnh.');
  if (now >= sig.validUntil) throw bad('Tín hiệu đã hết hạn. Hãy phân tích lại.');
  if (sig.quality < cfg.minQuality) throw bad(`Trade Quality ${sig.quality}/100 thấp hơn mức cho phép đặt lệnh (${cfg.minQuality}).`);
  if (sig.newsRisk) throw bad('Sắp có tin mạnh: không cho đặt lệnh từ web lúc này.');
  if (marketStatus === 'closed') throw bad('Thị trường đang nghỉ.');
  const buy = sig.direction === 'BUY';
  if (Number.isFinite(price) && (buy ? price <= sig.stopLoss : price >= sig.stopLoss)) throw bad('Giá đã chạm mức dừng lỗ: tín hiệu không còn hiệu lực.');

  const seen = quoteOf(email, input);
  if (seen) input = { ...input, lot: seen.lot };
  const chosen = u.connections.find(c => c.id === input.connectionId && !c.revoked);
  // TP khách gõ là giá của sàn: quy về giá web để kiểm tra, lúc gửi sẽ ra lại đúng mức đã gõ
  const shift = input.tpIsBroker && chosen?.type === 'cloud' && chosen.info.bid > 0 && Number.isFinite(price) ? (chosen.info.bid + chosen.info.ask) / 2 - price : 0;
  const tp = seen ? seen.tp : resolveTp(sig, input.tpChoice, input.customTp) - (input.tpChoice === 'custom' ? shift : 0);
  if (buy ? tp <= sig.entry : tp >= sig.entry) throw bad(`Lệnh ${buy ? 'MUA' : 'BÁN'}: TP phải ${buy ? 'cao' : 'thấp'} hơn giá vào ${sig.entry}.`);
  // lệnh vào ngay: TP còn phải nằm đúng phía so với giá hiện tại
  if (!sig.pending && Number.isFinite(price) && (buy ? tp <= price : tp >= price)) throw bad('Giá đã đi qua mức TP này. Hãy chọn TP xa hơn hoặc phân tích lại.');
  const distance = Math.abs(sig.entry - sig.stopLoss);
  const rr = Math.round(100 * Math.abs(tp - sig.entry) / distance) / 100;
  if (rr < cfg.minRr) throw bad(`TP quá gần: R:R 1:${rr}, tối thiểu 1:${cfg.minRr}.`);
  if (rr > 20) throw bad('TP quá xa (R:R trên 1:20). Hãy kiểm tra lại mức giá.');

  const conn = chosen;
  if (!conn) throw bad('Hãy chọn một kết nối MT5.');
  if (now < conn.activeAt) throw bad(`Kết nối mới đang trong thời gian chờ bảo vệ, dùng được từ ${new Date(conn.activeAt).toISOString()}.`);
  const info = conn.info;
  const isCloud = conn.type === 'cloud';
  if (isCloud && conn.cloud.phase !== 'ready') throw bad(conn.cloud.message || 'Tài khoản MT5 chưa sẵn sàng. Mở trang Kết nối MT5 để xem.');
  if (isCloud ? conn.cloud.troubleSince || now - (conn.priceAt || 0) > FRESH_MS : now - conn.lastSeen > ONLINE_MS) throw bad(isCloud ? 'Chưa đọc được giá và tài khoản mới nhất từ sàn. Thử lại sau vài giây.' : 'MT5 chưa kết nối (EA không phản hồi). Mở MT5 và kiểm tra EA.');
  if (info.demo !== true) {
    if (!isCloud || !cloudRules.realAllowed()) throw bad('Bản này chỉ cho đặt lệnh trên tài khoản DEMO.');
    if (!conn.realAcceptedAt) throw bad('Đây là tài khoản tiền thật. Bạn cần đồng ý giao dịch bằng tiền thật trước.');
  }
  // công cụ trong MT5 là bản cũ thì thiếu chốt chặn cuối: thà không đặt còn hơn đặt thiếu bảo vệ (vẫn sửa, đóng lệnh được)
  if (isCloud && info.guarded !== true) throw bad('Máy chạy MT5 chưa được cập nhật nên tạm thời chưa đặt lệnh mới được. Hãy báo cho quản trị viên.', 503);
  if (info.autoTrading !== true) throw bad(isCloud ? (info.blockedWhy || 'Tài khoản này đang không được phép đặt lệnh.') : 'MT5 đang tắt AutoTrading nên EA không đặt được lệnh.');

  const byLot = input.lot !== undefined && input.lot !== null && input.lot !== '';
  let risk = byLot ? cfg.maxRiskPercent : Number(input.riskPercent);
  if (!Number.isFinite(risk) || risk < 0.1 || risk > cfg.maxRiskPercent) throw bad(`Rủi ro mỗi lệnh phải từ 0.1% đến ${cfg.maxRiskPercent}%.`);
  const { equity, valuePerPrice, minLot, lotStep, maxLot } = info;
  if (![equity, valuePerPrice, minLot, lotStep].every(v => Number.isFinite(v) && v > 0)) throw bad('Chưa nhận đủ thông số tài khoản. Đợi vài giây rồi thử lại.');
  // đám mây: máy chủ tự dời mức giá sang giá của sàn (EA thì tự làm việc này trên máy khách)
  const broker = isCloud ? cloudRules.plan({ direction: sig.direction, pending: sig.pending, entry: sig.entry, stopLoss: sig.stopLoss, takeProfit: tp }, { info, spec: conn.cloud.spec, webPrice: price, now, seenOffset: seen ? seen.offset : null }) : null;
  const lossDistance = broker ? Math.abs(broker.price - broker.stopLoss) : distance;
  const gainDistance = broker ? Math.abs(broker.takeProfit - broker.price) : Math.abs(tp - sig.entry);
  if (broker && gainDistance / lossDistance < cfg.minRr) throw bad(`Theo giá hiện tại của sàn, R:R chỉ còn 1:${(gainDistance / lossDistance).toFixed(2)}. Hãy chọn TP xa hơn hoặc phân tích lại.`);
  if (isCloud) checkDailyLoss(email, conn, now);
  const lossPerLot = lossDistance * valuePerPrice;
  let lot = Math.floor((equity * risk / 100) / lossPerLot / lotStep + 1e-9) * lotStep;
  lot = Math.min(Math.round(lot * 100) / 100, maxLot || Infinity);
  const lotLimit = lot; // lot lớn nhất trong mức rủi ro (khi khách tự chọn khối lượng)
  if (byLot) {
    const want = Number(input.lot); const steps = want / lotStep;
    if (!Number.isFinite(want) || want < minLot - 1e-9 || Math.abs(steps - Math.round(steps)) > 1e-6) throw bad(`Khối lượng phải từ ${minLot} lot, theo bước ${lotStep}.`);
    if (lotLimit >= minLot && want > lotLimit + 1e-9) throw bad(`Khối lượng tối đa cho lệnh này là ${lotLimit} lot (rủi ro ${cfg.maxRiskPercent}% vốn).`);
    if (lotLimit >= minLot) lot = Math.round(want * 100) / 100;
    risk = Math.round(10000 * lot * lossPerLot / equity) / 100;
  }
  if (lot < minLot) {
    const atMin = Math.round(lossPerLot * minLot * 100) / 100;
    throw bad(`Vốn và mức rủi ro này nhỏ hơn lot tối thiểu ${minLot}. Ở lot ${minLot}, chạm SL sẽ mất khoảng ${atMin} ${info.currency || ''} (${Math.round(1000 * atMin / equity) / 10}% vốn).`);
  }

  // Netting gộp mọi lệnh cùng mã thành một vị thế: lệnh từ web sẽ cộng hoặc trừ vào vị thế khách đang có
  if (info.hedging === false && (db.orders.some(o => o.connectionId === conn.id && !isOver(o)) || (conn.external || []).some(x => x.symbol === info.symbol))) throw bad('Tài khoản Netting đang có lệnh vàng. Hãy đóng lệnh đó trước, vì sàn sẽ gộp chung với lệnh mới.', 409);
  // Đặt thêm từ cùng một tín hiệu: khách phải tích chọn, và gửi kèm đúng số lệnh đã có mà khách nhìn thấy.
  // Bấm trùng hoặc gửi lại do rớt mạng thì số này không còn khớp, nên không bao giờ dư lệnh ngoài ý muốn.
  const same = db.orders.filter(o => o.email === email && o.signalId === input.signalId && o.connectionId === conn.id && !DEAD_STATUS.has(o.status));
  if (same.length) {
    if (info.hedging === false) throw bad('Tín hiệu này đã được đặt lệnh rồi. Tài khoản Netting gộp chung vị thế nên không đặt thêm được từ cùng tín hiệu.', 409);
    if (!previewing && input.again !== same.length) throw bad(input.again ? 'Số lệnh của tín hiệu này vừa thay đổi. Hãy xem lại tab Giao dịch rồi chọn đặt thêm lần nữa.' : 'Tín hiệu này đã được đặt lệnh rồi. Hãy tích chọn đặt thêm nếu bạn vẫn muốn.', 409);
  }
  const open = same.filter(o => !String(o.status).startsWith('closed'));
  const total = k => Math.round(100 * open.reduce((s, o) => s + (Number(o[k]) || 0), 0)) / 100;
  const today = dayOf(now);
  if (db.orders.filter(o => o.email === email && dayOf(o.createdAt) === today && !DEAD_STATUS.has(o.status)).length >= cfg.maxOrdersPerDay) {
    throw bad(`Đã đủ ${cfg.maxOrdersPerDay} lệnh hôm nay.`);
  }
  return {
    duplicate: same.length ? { count: same.length, open: open.length, lot: total('lot'), lossAtSl: total('lossAtSl') } : null,
    sig, conn, rawTp: tp, tp: Math.round(tp * 100) / 100, lot, risk: byLot ? risk : Math.round(10000 * lot * lossPerLot / equity) / 100, broker,
    rr: broker ? Math.round(100 * gainDistance / lossDistance) / 100 : rr,
    lossAtSl: Math.round(lossPerLot * lot * 100) / 100,
    gainAtTp: Math.round(gainDistance * valuePerPrice * lot * 100) / 100,
    currency: info.currency || '',
  };
}

const previewOut = e => ({ duplicate: e.duplicate, quality: e.sig.quality, lowQuality: e.sig.quality < limits().warnQuality, direction: e.sig.direction, pending: e.sig.pending, entry: e.sig.entry, stopLoss: e.sig.stopLoss, takeProfit: e.tp, tps: e.sig.tps, rr: e.rr, lot: e.lot, riskPercent: e.risk, lossAtSl: e.lossAtSl, gainAtTp: e.gainAtTp, currency: e.currency, validUntil: e.sig.validUntil, account: e.conn.info.account, server: e.conn.info.server, broker: e.broker, symbol: e.conn.info.symbol, bid: e.conn.info.bid, ask: e.conn.info.ask, minLot: e.conn.info.minLot, lotStep: e.conn.info.lotStep });

function preview(email, input, ctx) {
  const e = evaluate(email, { ...input, quoteId: undefined }, { now: Date.now(), ...ctx, previewing: true });
  return { ...previewOut(e), quoteId: keepQuote(email, input, e) };
}

const CONSENT_VERSION = 'v4'; // v4: nhận cả tài khoản tiền thật; v3: mật khẩu được mã hoá và lưu trên máy chạy MT5 của X Capital
function giveConsent(email, now = Date.now()) {
  const u = userOf(email);
  if (u.consent?.version === CONSENT_VERSION) return;
  u.consent = { version: CONSENT_VERSION, at: new Date(now).toISOString() };
  audit(email, 'consent', { version: CONSENT_VERSION });
  store.save();
}
// Đồng ý rằng tín hiệu chỉ để tham khảo: hỏi một lần khi vào web, ghi lại ngày giờ.
const TERMS_VERSION = 't1';
function acceptTerms(email, now = Date.now()) {
  const u = userOf(email);
  if (u.terms?.version === TERMS_VERSION) return;
  u.terms = { version: TERMS_VERSION, at: new Date(now).toISOString() };
  audit(email, 'terms', { version: TERMS_VERSION });
  store.save();
}
function requireConsent(email) {
  if (userOf(email).consent?.version !== CONSENT_VERSION) throw bad('Bạn cần đọc và đồng ý cảnh báo rủi ro trước.');
}
// Tài khoản tiền thật: khách đồng ý riêng cho đúng kết nối đó, ngắt rồi nối lại thì hỏi lại.
function acceptReal(email, token, connectionId, now = Date.now()) {
  requireUnlocked(email, token, now);
  const conn = userOf(email).connections.find(c => c.id === connectionId && !c.revoked && c.type === 'cloud');
  if (!conn || conn.info.demo !== false) throw bad('Không tìm thấy tài khoản tiền thật.', 404);
  if (conn.realAcceptedAt) return;
  conn.realAcceptedAt = new Date(now).toISOString();
  audit(email, 'real_accepted', { connectionId, account: conn.info.account, server: conn.info.server });
  store.save();
}
// Khoá lại quyền giao dịch ngay (mọi thiết bị), không đợi hết 15 phút.
function lock(email) {
  const u = userOf(email);
  if (!u.unlocks.length) return;
  u.unlocks = [];
  audit(email, 'lock');
  store.save();
}

function createOrder(email, token, input, ctx) {
  const now = ctx.now || Date.now();
  requireUnlocked(email, token, now);
  const u = userOf(email);
  if (input.accept !== true && u.consent?.version !== CONSENT_VERSION) throw bad('Bạn cần đọc và đồng ý điều kiện đặt lệnh trước.');
  const e = evaluate(email, input, { ...ctx, now });
  giveConsent(email, now);
  const order = {
    id: randomId(8), email, signalId: input.signalId, connectionId: e.conn.id,
    symbol: e.sig.symbol, timeframe: e.sig.timeframe, direction: e.sig.direction, pending: e.sig.pending,
    entry: e.sig.entry, stopLoss: e.sig.stopLoss, takeProfit: e.tp, tpChoice: String(input.tpChoice),
    riskPercent: e.risk, lot: e.lot, lossAtSl: e.lossAtSl, currency: e.currency, validUntil: e.sig.validUntil,
    ...(e.broker ? { cloud: true, demo: e.conn.info.demo === true, accountKey: `${e.conn.info.account}@${e.conn.info.server}`.toLowerCase(), brokerSymbol: e.conn.cloud.spec.symbol, brokerEntry: e.broker.price, brokerSl: e.broker.stopLoss, brokerTp: e.broker.takeProfit } : {}),
    status: 'queued', message: '', ticket: '', createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
  };
  const db = store.load();
  db.orders.push(order);
  // sổ quá dài thì chỉ bỏ lệnh cũ đã kết thúc, không bao giờ bỏ lệnh còn đang mở của bất kỳ ai
  if (db.orders.length > MAX_ORDERS) { let extra = db.orders.length - MAX_ORDERS; db.orders = db.orders.filter(o => !(extra > 0 && isOver(o) && (extra -= 1, true))); }
  audit(email, 'order_created', { orderId: order.id, consent: CONSENT_VERSION, lossAtSl: order.lossAtSl, lot: order.lot, demo: e.conn.info.demo === true, ...(e.duplicate ? { again: e.duplicate.count } : {}) });
  store.save();
  return order;
}

function stopAll(email) {
  const u = userOf(email);
  u.stopped = true;
  u.unlocks = [];
  for (const o of store.load().orders) {
    if (o.email !== email) continue;
    if (o.status === 'queued') setStatus(o, 'cancelled', 'Dừng khẩn cấp');
    else if (o.cloud && o.status === 'placed') o.cancelWanted = 'cancelled'; // cloudService huỷ trên sàn, thử tới khi được
  }
  audit(email, 'stop_all');
  store.save();
}

function resume(email, token, now = Date.now()) {
  requireUnlocked(email, token, now);
  userOf(email).stopped = false;
  audit(email, 'resume');
  store.save();
}

// ---------------------------------------------------------------- phần dành cho EA
const posNum = v => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);

function heartbeat(key, body, { price, now = Date.now() } = {}) {
  const { email, u, conn } = findByKey(key);
  conn.lastSeen = now;
  conn.info = {
    account: clean(body.account, 20), server: clean(body.server), broker: clean(body.broker), name: clean(body.name),
    currency: clean(body.currency, 8), symbol: clean(body.symbol, 20), demo: body.demo === true, autoTrading: body.autoTrading === true,
    balance: Number(body.balance) || 0, equity: Number(body.equity) || 0, bid: posNum(body.bid), ask: posNum(body.ask),
    valuePerPrice: posNum(body.valuePerPrice), minLot: posNum(body.minLot), lotStep: posNum(body.lotStep), maxLot: posNum(body.maxLot),
  };
  if (Array.isArray(body.candles) && body.candles.length) {
    conn.candles = body.candles.slice(-150).map(c => c.slice(0, 5).map(Number)).filter(c => c.length === 5 && c.every(Number.isFinite));
  }
  const commands = [];
  const active = now >= conn.activeAt && !u.stopped;
  for (const o of store.load().orders) {
    if (o.email !== email || o.connectionId !== conn.id) continue;
    if (o.status === 'queued' && now >= o.validUntil) setStatus(o, 'expired', 'Hết hạn trước khi EA nhận');
    else if (o.status === 'queued' && active && Number.isFinite(price)) {
      setStatus(o, 'sent');
      commands.push({ ...o, webPrice: price });
      audit(email, 'order_sent', { orderId: o.id });
    }
  }
  store.save();
  return { stop: u.stopped, active, commands };
}

function report(key, { orderId, status, ticket, message, lot, price, sl, tp }) {
  const { email, conn } = findByKey(key);
  const order = store.load().orders.find(o => o.id === orderId && o.email === email && o.connectionId === conn.id);
  if (!order) throw bad('Không tìm thấy lệnh.', 404);
  if (!EA_STATUS.has(status)) throw bad('Trạng thái không hợp lệ.');
  setStatus(order, status, message);
  if (ticket) order.ticket = clean(ticket, 20);
  if (posNum(lot)) order.lot = Number(lot);
  // mức giá thật trên sàn (lệch giá web): dùng để vẽ trên biểu đồ
  if (posNum(price)) order[status.startsWith('closed') ? 'closePrice' : 'brokerEntry'] = Number(price);
  if (posNum(sl)) order.brokerSl = Number(sl);
  if (posNum(tp)) order.brokerTp = Number(tp);
  audit(email, `order_${status}`, { orderId });
  store.save();
}

// ---------------------------------------------------------------- cho giao diện
function status(email, token, now = Date.now()) {
  const u = userOf(email);
  return {
    pinSet: Boolean(u.pin),
    consented: u.consent?.version === CONSENT_VERSION,
    termsAccepted: u.terms?.version === TERMS_VERSION,
    unlockedUntil: unlockedUntil(email, token, now),
    stopped: u.stopped,
    limits: limits(),
    connections: u.connections.filter(c => !c.revoked).map(c => ({
      id: c.id, type: c.type || 'ea', ...c.info, lastSeen: c.lastSeen, activeAt: c.activeAt,
      online: c.type === 'cloud' ? c.cloud.phase === 'ready' : now - c.lastSeen <= ONLINE_MS,
      ...(c.type === 'cloud' ? { phase: c.cloud.phase, message: c.cloud.message, trouble: Boolean(c.cloud.troubleSince), requestedServer: c.cloud.server, realAccepted: Boolean(c.realAcceptedAt), digits: c.cloud.spec?.digits ?? 2, external: c.external || [] } : {}),
    })),
    orders: store.load().orders.filter(o => o.email === email).slice(-200).reverse().map(({ email: _, ...o }) => o),
  };
}

function candles(email, connectionId) {
  const conn = userOf(email).connections.find(c => c.id === connectionId && !c.revoked);
  if (!conn) throw bad('Không tìm thấy kết nối.', 404);
  return { candles: conn.candles, symbol: conn.info.symbol || '', bid: conn.info.bid };
}

module.exports = {
  setPin, changePin, clearPin, unlock, unlockedUntil, canView, requireUnlocked, createPairing, pairEa, revokeConnection,
  recordSignal, preview, createOrder, giveConsent, acceptReal, acceptTerms, requireConsent, lock, stopAll, resume, heartbeat, report, status, candles, limits,
  userOf, audit, setStatus, clean, randomId,
};
