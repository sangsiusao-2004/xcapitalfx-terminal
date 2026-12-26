// Đường dẫn /api/trade/* (người dùng web, cần đăng nhập) và /api/ea/* (EA trong MT5, dùng khoá ghép nối).
const fs = require('fs');
const trade = require('./services/tradeService');
const cloud = require('./services/cloudService');
const marketService = require('./services/marketService');
const { rateLimit, clientIp } = require('./utils/rateLimit');
const { HttpError, sendSuccess } = require('./utils/jsonResponse');

const MIN = 60 * 1000;
const COOKIE = 'xc_trade';

const readCookie = req => {
  const hit = String(req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(`${COOKIE}=`));
  return hit ? hit.slice(COOKIE.length + 1) : '';
};

function setUnlockCookie(req, res, token, until) {
  const secure = req.socket?.encrypted || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/api/trade; HttpOnly; SameSite=Strict; Max-Age=${Math.round((until - Date.now()) / 1000)}${secure ? '; Secure' : ''}`);
}

async function marketContext() {
  const q = await marketService.getTicker24h('XAUUSD').catch(() => null);
  return { price: Number(q?.price), marketStatus: q?.status };
}

// EA đọc bằng MQL5 (không có sẵn JSON) nên trả lời dạng văn bản từng dòng.
function sendText(res, lines, status = 200) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(lines.join('\n'));
}

const orderLine = o => ['order', o.id, o.direction, o.pending ? 'LIMIT' : 'MARKET', o.entry, o.stopLoss, o.takeProfit, o.webPrice, o.riskPercent, Math.floor(o.validUntil / 1000)].join(';');

const eaEnabled = () => process.env.TRADE_EA_ENABLED === 'true'; // cách nối bằng EA đang ẩn: khoá luôn cổng của nó

async function handleEa(req, res, url, readBody) {
  if (!eaEnabled()) throw new HttpError(404, 'API endpoint not found');
  if (req.method !== 'POST') throw new HttpError(404, 'API endpoint not found');
  const body = await readBody(req);
  if (url.pathname === '/api/ea/pair') {
    rateLimit(`ea-pair:ip:${clientIp(req)}`, 10, 15 * MIN);
    const out = trade.pairEa(body);
    return sendText(res, ['ok=1', `key=${out.key}`, `activeAt=${Math.floor(out.activeAt / 1000)}`]);
  }
  const key = String(req.headers['x-ea-key'] || '');
  rateLimit(`ea:${key.slice(0, 16) || clientIp(req)}`, 300, 5 * MIN);
  if (url.pathname === '/api/ea/poll') {
    const { price } = await marketContext();
    const out = trade.heartbeat(key, body, { price });
    return sendText(res, ['ok=1', `stop=${out.stop ? 1 : 0}`, `active=${out.active ? 1 : 0}`, ...out.commands.map(orderLine)]);
  }
  if (url.pathname === '/api/ea/report') {
    trade.report(key, body);
    return sendText(res, ['ok=1']);
  }
  throw new HttpError(404, 'API endpoint not found');
}

const isCloud = (email, id) => trade.userOf(email).connections.some(c => c.id === id && c.type === 'cloud' && !c.revoked);

// Lệnh chỉ nhận từ chính trang web này: chặn trang khác gửi hộ yêu cầu bằng phiên đăng nhập của khách.
function sameSiteOnly(req) {
  if (req.method !== 'POST') return;
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') throw new HttpError(403, 'Yêu cầu không hợp lệ.');
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) throw new HttpError(415, 'Yêu cầu không hợp lệ.');
}

// Lỗi ngoài dự kiến không được lộ chi tiết nội bộ ra trình duyệt.
async function handleTrade(...args) {
  try { return await route(...args); } catch (err) {
    if (err instanceof HttpError) throw err;
    console.error(`[trade] ${args[0].method} ${args[2].pathname}:`, err.code || err.stack || err.message);
    throw new HttpError(500, 'Máy chủ gặp lỗi. Nếu vừa đặt, sửa hoặc đóng lệnh, hãy xem lại tab Giao dịch trước khi làm lại.');
  }
}

async function route(req, res, url, { requireSession, readBody }) {
  sameSiteOnly(req);
  const email = await requireSession(req);
  // Dừng khẩn cấp và khoá lại luôn phải bấm được, kể cả khi mở nhiều tab
  if (!['/api/trade/stop', '/api/trade/lock'].includes(url.pathname)) rateLimit(`trade:user:${email}`, 900, 5 * MIN);
  const token = readCookie(req);
  const path = `${req.method} ${url.pathname.slice('/api/trade/'.length)}`;
  const body = req.method === 'POST' ? await readBody(req) : {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Dữ liệu gửi lên không hợp lệ.');
  const withUnlock = out => { setUnlockCookie(req, res, out.token, out.viewUntil); return sendSuccess(res, { unlockedUntil: out.until }); };

  if (path === 'GET ea-file' && eaEnabled()) {
    const file = fs.readFileSync(`${__dirname}/../mt5/XCapitalBridge.mq5`);
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="XCapitalBridge.mq5"', 'Cache-Control': 'no-store' });
    return res.end(file);
  }

  // Có PIN mà chưa nhập trên thiết bị này: không trả số tài khoản, số dư hay lệnh nào
  const locked = !trade.canView(email, token);
  if (locked && ['GET candles', 'POST sync', 'POST preview', 'POST cloud/link'].includes(path)) throw new HttpError(403, 'Hãy nhập mã PIN để mở trang MT5.');
  const view = () => {
    const s = trade.status(email, token); const c = cloud.statusExtra(email);
    return locked ? { locked: true, pinSet: true, consented: s.consented, termsAccepted: s.termsAccepted, stopped: s.stopped, limits: s.limits, unlockedUntil: 0, connections: [], orders: [], cloud: { enabled: c.enabled, simulated: c.simulated, limits: c.limits, link: '', suggestions: [] } } : { ...s, cloud: c };
  };

  switch (path) {
    case 'GET status':
      if (url.searchParams.get('watch') === '1') cloud.watch(email);
      return sendSuccess(res, view());
    case 'GET candles': {
      const id = url.searchParams.get('connectionId');
      return sendSuccess(res, isCloud(email, id) ? await cloud.candles(email, id, url.searchParams.get('tf')) : trade.candles(email, id));
    }
    case 'GET cloud/servers':
      rateLimit(`cloud-search:${email}`, 120, 5 * MIN);
      return sendSuccess(res, await cloud.searchServers(url.searchParams.get('q')));
    case 'POST cloud/connect':
      trade.requireConsent(email);
      rateLimit(`cloud-connect:${email}`, 8, 60 * MIN);
      return sendSuccess(res, await cloud.connect(email, token, body));
    case 'POST cloud/link': return sendSuccess(res, { link: await cloud.link(email, body.connectionId) });
    case 'POST consent':
      if (body.agree !== true) throw new HttpError(400, 'Bạn cần đồng ý cảnh báo rủi ro.');
      trade.giveConsent(email);
      return sendSuccess(res, {});
    case 'POST real-consent':
      if (body.agree !== true) throw new HttpError(400, 'Bạn cần đồng ý giao dịch bằng tiền thật.');
      trade.acceptReal(email, token, body.connectionId);
      return sendSuccess(res, {});
    case 'POST terms':
      if (body.agree !== true) throw new HttpError(400, 'Bạn cần đồng ý điều khoản sử dụng tín hiệu.');
      trade.acceptTerms(email);
      return sendSuccess(res, {});
    case 'POST lock': trade.lock(email); return sendSuccess(res, {});
    case 'POST pin/set': return withUnlock(trade.setPin(email, body.pin));
    case 'POST pin/change':
      rateLimit(`trade-pin:${email}`, 10, 15 * MIN);
      return withUnlock(trade.changePin(email, body.oldPin, body.pin));
    case 'POST pin/reset':
      for (const c of trade.status(email, token).connections) {
        if (c.type === 'cloud') await cloud.disconnect(email, c.id); else trade.revokeConnection(email, c.id);
      }
      trade.clearPin(email);
      return sendSuccess(res, {});
    case 'POST unlock':
      rateLimit(`trade-pin:${email}`, 10, 15 * MIN);
      return withUnlock(trade.unlock(email, body.pin));
    case 'POST pair-code':
      if (!eaEnabled()) throw new HttpError(404, 'API endpoint not found');
      return sendSuccess(res, trade.createPairing(email, token));
    case 'POST revoke':
      if (isCloud(email, body.connectionId)) return sendSuccess(res, await cloud.disconnect(email, body.connectionId));
      trade.revokeConnection(email, body.connectionId);
      return sendSuccess(res, {});
    case 'POST preview': {
      const [ctx] = await Promise.all([marketContext(), cloud.refresh(email, body.connectionId)]);
      return sendSuccess(res, trade.preview(email, body, ctx));
    }
    case 'POST orders': {
      if (body.confirm !== true) throw new HttpError(400, 'Hãy bấm xác nhận trước khi đặt lệnh.');
      const [ctx] = await Promise.all([marketContext(), cloud.refresh(email, body.connectionId, 2000)]);
      const { id } = trade.createOrder(email, token, { ...body, accept: false }, ctx); // phải đồng ý cảnh báo từ trước, không nhận kèm trong lệnh
      trade.audit(email, 'order_confirmed', { orderId: id, text: 'c1' }); // khách đã xem lại lệnh và tự nhận trách nhiệm
      const { email: _, ...order } = await cloud.dispatch(email, id);
      return sendSuccess(res, order);
    }
    case 'POST orders/close':
      await cloud.closeOrder(email, token, body.orderId, body.volume);
      return sendSuccess(res, {});
    case 'POST orders/modify':
      await cloud.modifyOrder(email, token, body);
      return sendSuccess(res, {});
    case 'POST orders/bulk': return sendSuccess(res, await cloud.bulk(email, token, body.kind));
    case 'POST sync':
      await cloud.syncNow(email);
      return sendSuccess(res, view());
    case 'POST stop':
      trade.stopAll(email);
      return sendSuccess(res, { notCancelled: await cloud.flushCancels(email) });
    case 'POST resume': trade.resume(email, token); return sendSuccess(res, {});
    default: throw new HttpError(404, 'API endpoint not found');
  }
}

module.exports = { handleEa, handleTrade };
