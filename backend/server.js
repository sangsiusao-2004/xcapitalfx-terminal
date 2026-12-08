const { loadEnvFile } = require('./utils/loadEnv');
loadEnvFile();

const { CONFIG } = require('./config');
const marketService = require('./services/marketService');
const aiService = require('./services/aiService');
const signalServiceV2 = require('./services/signalServiceV2');
// v2 = theo xu hướng 4H đã backtest; đặt SIGNAL_ENGINE=v1 để quay về thuật toán cũ.
const signalEngine = process.env.SIGNAL_ENGINE === 'v1' ? aiService : signalServiceV2;
const authService = require('./services/authService');
const sessionService = require('./services/sessionService');
const { rateLimit, clientIp } = require('./utils/rateLimit');
const signalQuotaService = require('./services/signalQuotaService');
const feedService = require('./services/feedService');
const { HttpError, sendJson, sendSuccess, sendError } = require('./utils/jsonResponse');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};
const STATIC_ALIASES = new Map([
  ['/login', 'login.html'],
  ['/auth/login', 'login.html'],
  ['/dang-nhap', 'login.html'],
  ['/dang nhap', 'login.html'],
  ['/đăng-nhập', 'login.html'],
  ['/đăng nhập', 'login.html'],
  ['/register', 'login.html'],
  ['/auth/register', 'login.html'],
  ['/auth/forgot-password', 'login.html'],
  ['/dang-ky', 'login.html'],
  ['/dang ky', 'login.html'],
  ['/đăng-ký', 'login.html'],
  ['/đăng ký', 'login.html'],
  ['/home/aidesk', 'index.html'],
  ['/home/chartrealtime', 'index.html'],
  ['/home/signals', 'index.html'],
  ['/home/structure', 'index.html'],
  ['/home/calendar', 'index.html'],
  ['/home/news', 'index.html'],
  ['/home/assistant', 'index.html'],
  ['/home/realtime', 'index.html'],
  ['/trang-chu', 'index.html'],
  ['/trang chu', 'index.html'],
  ['/trang-chủ', 'index.html'],
  ['/trang chủ', 'index.html'],
  ['/admin', 'admin.html'],
  ['/admin/dashboard', 'admin.html'],
]);

const MIN = 60 * 1000;

// Giới hạn theo IP và theo email/tài khoản để chống dò mật khẩu & OTP.
function limitAuth(req, scope, body, ipLimit, idLimit, windowMs) {
  const ip = clientIp(req);
  rateLimit(`${scope}:ip:${ip}`, ipLimit, windowMs);
  const id = String((body && (body.email || body.user)) || '').trim().toLowerCase();
  if (id) rateLimit(`${scope}:id:${id}`, idLimit, windowMs);
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new HttpError(413, 'Dữ liệu gửi lên quá lớn'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new HttpError(400, 'Dữ liệu gửi lên không phải JSON hợp lệ'));
      }
    });
    req.on('error', reject);
  });
}

async function routeApi(req, res, url) {
  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {});
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/health') {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/send-otp') {
    const body = await readRequestBody(req);
    limitAuth(req, 'send-otp', body, 15, 5, 10 * MIN);
    const data = await authService.sendOtp(body);
    sendSuccess(res, data, 'Đã gửi mã xác thực');
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/register') {
    const body = await readRequestBody(req);
    limitAuth(req, 'register', body, 30, 10, 10 * MIN);
    const data = await authService.register(body);
    sendSuccess(res, data, 'Đăng ký thành công');
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/login') {
    const body = await readRequestBody(req);
    limitAuth(req, 'login', body, 30, 8, 15 * MIN);
    const data = await authService.login(body);
    sessionService.setSessionCookie(req, res, data.email);
    sendSuccess(res, data, 'Đăng nhập thành công');
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/auth/me') {
    const session = sessionService.getSession(req);
    const user = session ? await authService.getPublicUser(session.email) : null;
    if (!user) {
      sessionService.clearSessionCookie(req, res);
      sendError(res, 401, 'Chưa đăng nhập hoặc phiên đã hết hạn');
      return;
    }
    sendSuccess(res, user);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
    sessionService.clearSessionCookie(req, res);
    sendSuccess(res, null, 'Đã đăng xuất');
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/verify-otp') {
    const body = await readRequestBody(req);
    limitAuth(req, 'verify-otp', body, 30, 10, 10 * MIN);
    const data = await authService.verifyOtp(body);
    sendSuccess(res, data, 'Xác minh thành công');
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/reset-password') {
    const body = await readRequestBody(req);
    limitAuth(req, 'reset-password', body, 30, 10, 10 * MIN);
    const data = await authService.resetPassword(body);
    sendSuccess(res, data, 'Cập nhật mật khẩu thành công');
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/update-plan') {
    const providedKey = String(req.headers['x-admin-plan-key'] || '').trim();
    const expectedKey = String(CONFIG.adminPlanKey || '').trim();
    if (!expectedKey || providedKey !== expectedKey) {
      sendError(res, 403, 'Bạn không có quyền thay đổi gói tài khoản.');
      return;
    }

    const body = await readRequestBody(req);
    const data = await authService.updatePlan(body);
    sendSuccess(res, data);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/signal/usage') {
    const data = await signalQuotaService.getUsageStatus(url.searchParams.get('email'));
    sendJson(res, 200, { ok: true, data });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/market/klines') {
    const data = await marketService.getKlines(
      url.searchParams.get('symbol'),
      url.searchParams.get('interval')
    );
    sendJson(res, 200, { ok: true, data });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/market/ticker24h') {
    const data = await marketService.getTicker24h(url.searchParams.get('symbol'));
    sendJson(res, 200, { ok: true, data });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/market/tickers24h') {
    const data = await marketService.getTickers24h(url.searchParams.get('symbols'));
    sendJson(res, 200, { ok: true, data });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/market/technical-summary') {
    const data = await marketService.getTechnicalSummary(
      url.searchParams.get('symbol'),
      url.searchParams.get('interval')
    );
    sendJson(res, 200, { ok: true, data });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/market/structure') {
    const data = await marketService.getMarketStructure(
      url.searchParams.get('symbol'),
      url.searchParams.get('interval')
    );
    sendJson(res, 200, { ok: true, data });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/feed/calendar') {
    const data = await feedService.getCalendar();
    sendJson(res, 200, { ok: true, data });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/feed/news') {
    const data = await feedService.getNews(url.searchParams.get('symbol'));
    sendJson(res, 200, { ok: true, data });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/ai/chat') {
    const body = await readRequestBody(req);
    await signalQuotaService.assertCanAnalyze(body.userEmail);
    const data = await aiService.askTradingAssistant(body);
    const usage = await signalQuotaService.recordUsage(body.userEmail);
    sendJson(res, 200, { ok: true, data: { ...data, usage } });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/ai/signal') {
    const body = await readRequestBody(req);
    await signalQuotaService.assertCanAnalyze(body.userEmail);
    const signal = await signalEngine.analyzeSignal(body);
    const usage = await signalQuotaService.recordUsage(body.userEmail);
    const data = { ...signal, usage };
    sendJson(res, 200, { ok: true, data });
    return;
  }

  sendError(res, 404, 'API endpoint not found');
}

// Trang terminal chỉ phục vụ khi có cookie phiên hợp lệ; chưa đăng nhập thì chuyển về /auth/login.
async function sendProtectedApp(req, res, filePath) {
  try {
    const session = sessionService.getSession(req);
    const user = session ? await authService.getPublicUser(session.email) : null;
    if (!user) {
      sessionService.clearSessionCookie(req, res);
      res.writeHead(302, { Location: '/auth/login', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    // Đồng bộ sessionStorage (theo từng tab) với phiên cookie để code client hiện có hoạt động.
    const bootstrap = '<script>try{sessionStorage.setItem("tx_auth","1");sessionStorage.setItem("tx_user",'
      + JSON.stringify(JSON.stringify(user)).replace(/</g, String.fromCharCode(92) + "u003c")
      + ');}catch(e){}</script>';
    const html = (await fs.promises.readFile(filePath, 'utf8')).replace(/<head[^>]*>/i, m => m + bootstrap);
    const buf = Buffer.from(html, 'utf8');
    res.writeHead(200, {
      'Content-Type': MIME_TYPES['.html'],
      'Content-Length': buf.length,
      'Cache-Control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
  } catch (err) {
    console.error('[server] protected page error:', err);
    sendError(res, 500, 'Lỗi máy chủ. Vui lòng thử lại sau.');
  }
}

function sendStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendError(res, 405, 'Method not allowed');
    return;
  }

  const requestedPath = decodeURIComponent(url.pathname);
  const relativePath = STATIC_ALIASES.get(requestedPath)
    || requestedPath.replace(/^\/+/, '');
  const filePath = path.resolve(ROOT_DIR, relativePath);

  if (!filePath.startsWith(ROOT_DIR + path.sep)) {
    sendError(res, 403, 'Forbidden');
    return;
  }

  fs.stat(filePath, (statErr, stat) => {
    if (statErr || !stat.isFile()) {
      sendError(res, 404, 'File not found');
      return;
    }

    if (filePath === path.join(ROOT_DIR, 'index.html')) {
      sendProtectedApp(req, res, filePath);
      return;
    }

    const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Cache-Control': 'no-store',
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  try {
    if (url.pathname.startsWith('/api/')) {
      await routeApi(req, res, url);
      return;
    }

    if (url.pathname === '/' || url.pathname === '/home' || url.pathname === '/home/') {
      res.writeHead(302, { Location: '/home/chartrealtime' });
      res.end();
      return;
    }

    sendStatic(req, res, url);
  } catch (err) {
    if (err instanceof HttpError) {
      sendError(res, err.statusCode, err.message);
      return;
    }
    console.error(`[server] ${req.method} ${url.pathname}:`, err);
    // Lỗi không lường trước (Supabase, mạng, ...) không được lộ chi tiết nội bộ ra client.
    if (url.pathname.startsWith('/api/auth/')) {
      sendError(res, 500, 'Lỗi máy chủ. Vui lòng thử lại sau.');
      return;
    }
    sendError(res, 400, err.message || 'Unexpected server error');
  }
});

server.listen(CONFIG.port, () => {
  console.log(`TradeX backend listening on http://localhost:${CONFIG.port}`);
});
