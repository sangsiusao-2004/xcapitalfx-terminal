// Đường dẫn /api/trade/* (người dùng web, cần đăng nhập) và /api/ea/* (EA trong MT5, dùng khoá ghép nối).
const fs = require('fs');
const path = require('path');
const trade = require('./services/tradeService');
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

async function handleEa(req, res, url, readBody) {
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

async function handleTrade(req, res, url, { requireSession, readBody }) {
  const email = await requireSession(req);
  rateLimit(`trade:user:${email}`, 300, 5 * MIN);
  const token = readCookie(req);
  const route = `${req.method} ${url.pathname.slice('/api/trade/'.length)}`;
  const body = req.method === 'POST' ? await readBody(req) : {};
  const withUnlock = out => { setUnlockCookie(req, res, out.token, out.until); return sendSuccess(res, { unlockedUntil: out.until }); };

  if (route === 'GET ea-file') {
    const file = fs.readFileSync(path.join(__dirname, '..', 'mt5', 'XCapitalBridge.mq5'));
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="XCapitalBridge.mq5"', 'Cache-Control': 'no-store' });
    return res.end(file);
  }

  switch (route) {
    case 'GET status': return sendSuccess(res, trade.status(email, token));
    case 'GET candles': return sendSuccess(res, trade.candles(email, url.searchParams.get('connectionId')));
    case 'POST totp/setup': return sendSuccess(res, trade.setupTotp(email));
    case 'POST totp/confirm':
      rateLimit(`trade-code:${email}`, 8, 15 * MIN);
      return withUnlock(trade.confirmTotp(email, body.code));
    case 'POST unlock':
      rateLimit(`trade-code:${email}`, 8, 15 * MIN);
      return withUnlock(trade.unlock(email, body.code));
    case 'POST pair-code': return sendSuccess(res, trade.createPairing(email, token));
    case 'POST revoke': trade.revokeConnection(email, body.connectionId); return sendSuccess(res, {});
    case 'POST preview': return sendSuccess(res, trade.preview(email, body, await marketContext()));
    case 'POST orders': return sendSuccess(res, trade.createOrder(email, token, body, await marketContext()));
    case 'POST stop': trade.stopAll(email); return sendSuccess(res, {});
    case 'POST resume': trade.resume(email, token); return sendSuccess(res, {});
    default: throw new HttpError(404, 'API endpoint not found');
  }
}

module.exports = { handleEa, handleTrade };
