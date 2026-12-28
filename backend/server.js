const { loadEnvFile } = require('./utils/loadEnv');
loadEnvFile();

const { CONFIG } = require('./config');
const marketService = require('./services/marketService');
const aiService = require('./services/aiService');
const signalServiceV2 = require('./services/signalServiceV2');
// Mặc định: phân tích bằng dây chỉ báo đa khung (EMA, RSI, MACD, ADX, ATR, tổng hợp TradingView, thanh khoản).
// Đặt SIGNAL_ENGINE=v2 để dùng thuật toán phá vỡ kênh + lệnh chờ theo xu hướng + phân tích chuyên sâu.
const signalEngine = process.env.SIGNAL_ENGINE === 'v2' ? signalServiceV2 : aiService;
const authService = require('./services/authService');
const sessionService = require('./services/sessionService');
const { rateLimit, clientIp } = require('./utils/rateLimit');
const signalQuotaService = require('./services/signalQuotaService');
const quoteStream = require('./services/quoteStream');
const chartService = require('./services/chartService');
const feedService = require('./services/feedService');
const assistantService = require('./services/assistantService');
const agents = require('./agents');
const proAnalysis = require('./services/proAnalysis');
const tradeService = require('./services/tradeService');
const cloudService = require('./services/cloudService');
const { handleTrade, handleEa } = require('./tradeRoutes');
const adminTradeService = require('./services/adminTradeService');
const { HttpError, sendJson, sendSuccess, sendError } = require('./utils/jsonResponse');
const crypto = require('crypto');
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
  ['/home/mt5', 'index.html'],
  ['/trang-chu', 'index.html'],
  ['/trang chu', 'index.html'],
  ['/trang-chủ', 'index.html'],
  ['/trang chủ', 'index.html'],
  ['/admin', 'admin.html'],
  ['/admin/dashboard', 'admin.html'],
]);

const MIN = 60 * 1000;

// Header an toàn cho mọi trang tĩnh: không cho nhúng vào iframe của trang khác
// (chống clickjacking, quan trọng với /admin), không đoán MIME, không rò Referer.
// CSP: cho phép đúng nguồn web cần (biểu đồ TradingView, phông, ảnh); chặn khung ngoài nhúng trang này.
// 'unsafe-inline' cho script vì trang chèn một đoạn bootstrap nội tuyến; style cũng nội tuyến nhiều chỗ.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://s3.tradingview.com https://www.tradingview.com https://www.tradingview-widget.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: https:",
  "connect-src 'self' https: wss:",
  "frame-src 'self' https://www.tradingview.com https://s.tradingview.com https://www.tradingview-widget.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');
const SECURITY_HEADERS = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': CSP,
  // Trang khác mở/nhúng trang này không giữ được tham chiếu cửa sổ để dòm ngó.
  'Cross-Origin-Opener-Policy': 'same-origin',
  // Tắt hẳn các quyền trình duyệt mà web không dùng: nếu sau này lỡ có XSS cũng không bật được.
  'Permissions-Policy': 'geolocation=(), camera=(), microphone=(), payment=(), usb=(), magnetometer=(), accelerometer=(), gyroscope=(), browsing-topics=()',
  // Bật HSTS khi chạy sau HTTPS (sau proxy): trình duyệt luôn dùng https về sau.
  ...(process.env.TRUST_PROXY_HOPS ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
};

// Giới hạn theo IP và theo email/tài khoản để chống dò mật khẩu & OTP.
function limitAuth(req, scope, body, ipLimit, idLimit, windowMs) {
  const ip = clientIp(req);
  rateLimit(`${scope}:ip:${ip}`, ipLimit, windowMs);
  const id = String((body && (body.email || body.user)) || '').trim().toLowerCase();
  if (id) rateLimit(`${scope}:id:${id}`, idLimit, windowMs);
}

// Bắt buộc có cookie phiên hợp lệ và trả về email thật của người đang đăng nhập.
// Không bao giờ lấy email từ body/query do client tự gửi lên: trước đây các API
// phân tích tín hiệu tin thẳng `userEmail` trong request, nên ai cũng tự xưng email
// khác để có quota mới hoặc xem/phá lượt dùng của người khác. Đây là lỗ hổng thật
// cần vá trước, không phải việc làm rối mã phía trình duyệt (xem ghi chú cuối file).
// Ngoài cookie còn kiểm tra tài khoản còn tồn tại và cookie chưa bị thu hồi (đổi mật khẩu → cookie
// cũ chết), và chặn tài khoản còn dùng mật khẩu tạm: phải đổi mật khẩu trước khi dùng tính năng khác.
async function requireSession(req, { allowPasswordChange = false } = {}) {
  const user = await authService.getSessionUser(sessionService.getSession(req));
  if (!user) {
    throw new HttpError(401, 'Chưa đăng nhập hoặc phiên đã hết hạn. Vui lòng đăng nhập lại.');
  }
  if (user.mustChangePassword && !allowPasswordChange) {
    throw new HttpError(403, 'Bạn đang dùng mật khẩu tạm. Hãy đổi mật khẩu trước khi tiếp tục.');
  }
  return user.email;
}

// Giới hạn theo IP cho các API đọc công khai (không cần đăng nhập), để không ai
// biến server của mình thành proxy xịt dữ liệu miễn phí hoặc gây quá tải/bị chặn
// bởi Binance, TradingView, Forex Factory, Google News ở phía sau.
function limitPublic(req, scope, limit, windowMs) {
  rateLimit(`${scope}:ip:${clientIp(req)}`, limit, windowMs);
}

// So khoá quản trị bằng thời gian cố định (băm trước rồi so độ dài bằng nhau) để
// chống dò khoá qua độ trễ phản hồi (timing attack) thay vì so sánh chuỗi `!==` thường.
function safeKeyEquals(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// Cổng cho mọi thao tác quản trị. Ưu tiên PHIÊN ADMIN: đăng nhập bằng tài khoản có
// role='admin' (trang /admin dùng cách này — hiện đại, không phải dán khoá). Nếu không
// có phiên admin thì chấp nhận Admin Key qua header (cho automation/bootstrap), có giới
// hạn tần suất + so khoá thời gian cố định để chống dò khoá. Sai hết -> 403, không lộ gì.
async function assertAdmin(req, scope) {
  const user = await authService.getSessionUser(sessionService.getSession(req));
  if (user && user.role === 'admin' && !user.mustChangePassword) return user.email;
  rateLimit(`${scope}:ip:${clientIp(req)}`, 10, 15 * MIN);
  const providedKey = String(req.headers['x-admin-plan-key'] || '').trim();
  const expectedKey = String(CONFIG.adminPlanKey || '').trim();
  if (expectedKey && safeKeyEquals(providedKey, expectedKey)) return null;
  throw new HttpError(403, 'Bạn không có quyền thực hiện thao tác quản trị này.');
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

  if (req.method === 'POST' && url.pathname === '/api/auth/login') {
    const body = await readRequestBody(req);
    limitAuth(req, 'login', body, 30, 8, 15 * MIN);
    const data = await authService.login(body);
    sessionService.setSessionCookie(req, res, data.email, await authService.getSessionVersion(data.email));
    sendSuccess(res, data, 'Đăng nhập thành công');
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/auth/me') {
    limitPublic(req, 'auth-me', 120, 5 * MIN);
    const user = await authService.getSessionUser(sessionService.getSession(req));
    if (!user) {
      sessionService.clearSessionCookie(req, res);
      sendError(res, 401, 'Chưa đăng nhập hoặc phiên đã hết hạn');
      return;
    }
    sendSuccess(res, user);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
    const leaving = await authService.getSessionUser(sessionService.getSession(req)).catch(() => null);
    if (leaving) tradeService.lock(leaving.email); // đăng xuất thì khoá luôn quyền giao dịch
    sessionService.clearSessionCookie(req, res);
    sendSuccess(res, null, 'Đã đăng xuất');
    return;
  }

  // Người dùng tự đổi mật khẩu: email lấy từ phiên (không tin body), cần đúng mật khẩu hiện tại.
  if (req.method === 'POST' && url.pathname === '/api/auth/change-password') {
    const email = await requireSession(req, { allowPasswordChange: true });
    rateLimit(`change-pw:ip:${clientIp(req)}`, 20, 15 * MIN);
    const body = await readRequestBody(req);
    const data = await authService.changePassword({
      email,
      currentPassword: body.currentPassword,
      newPassword: body.newPassword,
    });
    // Mật khẩu đổi → cookie cũ đã chết; cấp cookie mới cho chính phiên đang đổi.
    sessionService.setSessionCookie(req, res, email, await authService.getSessionVersion(email));
    sendSuccess(res, data, 'Đổi mật khẩu thành công');
    return;
  }

  // Admin tự cấp tài khoản cho khách (thay cho tự đăng ký email/OTP đã bỏ). Trả về
  // mật khẩu tạm MỘT LẦN để admin đưa khách; khách bị bắt đổi khi đăng nhập.
  if (req.method === 'POST' && url.pathname === '/api/auth/admin/create-user') {
    await assertAdmin(req, 'admin-create');
    const body = await readRequestBody(req);
    // CHỈ nhận các trường hồ sơ/gói. KHÔNG bao giờ nhận `role`/`password` từ client: nếu
    // không, bất kỳ ai có khoá admin (hoặc XSS trong phiên admin) tự cấp được admin mới.
    const { name, email, plan, durationDays, expiresAt } = body;
    const data = await authService.createUser({ name, email, plan, durationDays, expiresAt });
    sendSuccess(res, data, 'Đã cấp tài khoản');
    return;
  }

  // Admin đặt lại mật khẩu cho khách (thay cho quên-mật-khẩu qua email cũ).
  if (req.method === 'POST' && url.pathname === '/api/auth/admin/reset-password') {
    await assertAdmin(req, 'admin-reset');
    const body = await readRequestBody(req);
    const data = await authService.adminResetPassword({ email: body.email });
    sendSuccess(res, data, 'Đã đặt lại mật khẩu');
    return;
  }

  // Admin khoá / mở khoá tài khoản khách. Khoá có hiệu lực ngay với mọi phiên đang mở.
  if (req.method === 'POST' && url.pathname === '/api/auth/admin/set-locked') {
    await assertAdmin(req, 'admin-lock');
    const body = await readRequestBody(req);
    const data = await authService.setLocked({ email: body.email, locked: body.locked });
    sendSuccess(res, data, data.locked ? 'Đã khoá tài khoản' : 'Đã mở khoá tài khoản');
    return;
  }

  // Danh sách tài khoản cho bảng điều khiển admin (không bao giờ trả passwordHash).
  if (req.method === 'GET' && url.pathname === '/api/auth/admin/users') {
    await assertAdmin(req, 'admin-list');
    const data = await authService.listUsers();
    sendSuccess(res, data);
    return;
  }

  // Lượt phân tích của từng khách. Tách khỏi danh sách tài khoản để phần này lỗi thì danh sách vẫn hiện.
  if (req.method === 'GET' && url.pathname === '/api/auth/admin/usage') {
    await assertAdmin(req, 'admin-usage');
    sendSuccess(res, await signalQuotaService.getUsageOverview());
    return;
  }

  // Kết nối MT5 và lãi/lỗ thật của từng khách (số do sàn báo về).
  if (req.method === 'GET' && url.pathname === '/api/auth/admin/trading') {
    await assertAdmin(req, 'admin-trading');
    sendSuccess(res, await adminTradeService.overview());
    return;
  }

  // Nâng/hạ gói, gia hạn cho khách. Chỉ nhận trường gói/hạn — không nhận role/hash.
  if (req.method === 'POST' && url.pathname === '/api/auth/admin/set-plan') {
    await assertAdmin(req, 'admin-plan');
    const body = await readRequestBody(req);
    const { email, plan, durationDays, expiresAt, telegramVerified } = body;
    const data = await authService.updatePlan({ email, plan, durationDays, expiresAt, telegramVerified });
    sendSuccess(res, data, 'Đã cập nhật gói');
    return;
  }

  // Giữ endpoint cũ cho tương thích (admin.html cũ / script đang dùng): vẫn qua cổng admin.
  if (req.method === 'POST' && url.pathname === '/api/auth/update-plan') {
    await assertAdmin(req, 'admin-plan');
    const body = await readRequestBody(req);
    const { email, plan, durationDays, expiresAt, telegramVerified } = body;
    const data = await authService.updatePlan({ email, plan, durationDays, expiresAt, telegramVerified });
    sendSuccess(res, data);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/signal/usage') {
    const email = await requireSession(req);
    const data = await signalQuotaService.getUsageStatus(email);
    sendJson(res, 200, { ok: true, data });
    return;
  }

  // Luồng giá đẩy: một kết nối cho mỗi tab, thay cho việc hỏi giá liên tục.
  if (req.method === 'GET' && url.pathname === '/api/market/stream') {
    limitPublic(req, 'stream', 200, 5 * MIN);
    quoteStream.subscribe(req, res, clientIp(req));
    return;
  }

  // Nến cho biểu đồ lệnh (cùng nguồn với chỗ tính Entry/SL/TP).
  if (req.method === 'GET' && url.pathname === '/api/market/candles') {
    limitPublic(req, 'market', 1500, 5 * MIN);
    const pending = chartService.getCandles(url.searchParams.get('symbol'), url.searchParams.get('interval'), url.searchParams.get('bars'));
    if (!pending) throw new HttpError(400, 'Biểu đồ lệnh chưa hỗ trợ mã hoặc khung này.');
    const data = await pending.catch(err => { throw new HttpError(502, err.message); });
    sendJson(res, 200, { ok: true, data });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/market/klines') {
    limitPublic(req, 'klines', 120, 5 * MIN);
    const data = await marketService.getKlines(
      url.searchParams.get('symbol'),
      url.searchParams.get('interval')
    );
    sendJson(res, 200, { ok: true, data });
    return;
  }

  // Giá và cấu trúc có bộ nhớ đệm nên nguồn không bị hỏi dồn; giới hạn chỉ để chống phá, đủ cho nhiều người chung mạng.
  if (req.method === 'GET' && url.pathname === '/api/market/ticker24h') {
    limitPublic(req, 'market', 1500, 5 * MIN);
    const data = await marketService.getTicker24h(url.searchParams.get('symbol'));
    sendJson(res, 200, { ok: true, data });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/market/tickers24h') {
    limitPublic(req, 'market', 1500, 5 * MIN);
    const data = await marketService.getTickers24h(url.searchParams.get('symbols'));
    sendJson(res, 200, { ok: true, data });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/market/technical-summary') {
    limitPublic(req, 'summary', 120, 5 * MIN);
    const data = await marketService.getTechnicalSummary(
      url.searchParams.get('symbol'),
      url.searchParams.get('interval')
    );
    sendJson(res, 200, { ok: true, data });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/market/structure') {
    limitPublic(req, 'market', 1500, 5 * MIN);
    const data = await marketService.getMarketStructure(
      url.searchParams.get('symbol'),
      url.searchParams.get('interval')
    );
    sendJson(res, 200, { ok: true, data });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/feed/calendar') {
    limitPublic(req, 'feed', 60, 10 * MIN);
    const data = await feedService.getCalendar();
    sendJson(res, 200, { ok: true, data });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/feed/news') {
    limitPublic(req, 'feed', 60, 10 * MIN);
    const data = await feedService.getNews(url.searchParams.get('symbol'));
    sendJson(res, 200, { ok: true, data });
    return;
  }

  // Phân tích kỹ thuật chuyên sâu (nhiều chỉ báo, thời gian thực). Không trừ lượt; giới hạn tần suất.
  if (req.method === 'GET' && url.pathname === '/api/analysis/pro') {
    const email = await requireSession(req);
    rateLimit(`pro:user:${email}`, 90, 5 * MIN);
    try {
      sendSuccess(res, await proAnalysis.analyze({ symbol: url.searchParams.get('symbol') || 'XAUUSD', timeframe: url.searchParams.get('tf') || '1h' }));
    } catch (err) { throw new HttpError(400, err.message); }
    return;
  }

  // ---- Đội Agent phân tích vàng ----
  // Người dùng chỉ ĐỌC bản phân tích đã lưu (không bao giờ kích hoạt AI → chi phí không tăng theo số người).
  if (req.method === 'GET' && url.pathname === '/api/agents/latest') {
    await requireSession(req);
    const tf = agents.SUPPORTED_TF.includes(url.searchParams.get('tf')) ? url.searchParams.get('tf') : '1h';
    const service = agents.getAgentService();
    const running = service.currentJob();
    sendSuccess(res, { timeframe: tf, result: service.latest(tf), running: running && running.tf === tf ? running : null });
    return;
  }
  // Admin: trạng thái, chi phí tháng, lịch sử lượt chạy.
  if (req.method === 'GET' && url.pathname === '/api/agents/status') {
    await assertAdmin(req, 'agents-status');
    sendSuccess(res, agents.getAgentService().status());
    return;
  }
  // Admin: nhật ký quyết định (để đối chiếu kết quả thật).
  if (req.method === 'GET' && url.pathname === '/api/agents/decisions') {
    await assertAdmin(req, 'agents-decisions');
    sendSuccess(res, agents.getAgentService().decisions(Math.min(500, Number(url.searchParams.get('limit')) || 100)));
    return;
  }
  // Admin: hiệu quả THẬT — chấm lại nhật ký quyết định bằng giá thực tế sau đó.
  if (req.method === 'GET' && url.pathname === '/api/agents/performance') {
    await assertAdmin(req, 'agents-performance');
    sendSuccess(res, await agents.getAgentService().performance({ force: url.searchParams.get('force') === '1' }));
    return;
  }
  // Admin: chạy tay một lượt (nền). Trả 202 ngay, theo dõi bằng /api/agents/status hoặc /latest.
  if (req.method === 'POST' && url.pathname === '/api/agents/run') {
    await assertAdmin(req, 'agents-run');
    rateLimit(`agents-run:ip:${clientIp(req)}`, 6, 60 * MIN);
    const body = await readRequestBody(req);
    let job;
    try { job = agents.getAgentService().startRun(String(body.tf || '1h'), 'admin'); }
    catch (err) { throw new HttpError(err.status || 400, err.message); }
    sendJson(res, 202, { ok: true, success: true, message: job.alreadyRunning ? 'Đang có lượt chạy' : 'Đã bắt đầu chạy nền', data: job });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/ai/chat') {
    const email = await requireSession(req);
    // Trợ lý KHÔNG trừ lượt phân tích tín hiệu (trả lời theo mẫu + số liệu công khai); chỉ giới hạn tần suất.
    rateLimit(`ai-chat:ip:${clientIp(req)}`, 60, 10 * MIN);
    rateLimit(`ai-chat:user:${email}`, 30, 10 * MIN);
    const body = await readRequestBody(req);
    const data = await assistantService.answer({ question: body.question, symbol: body.symbol, timeframe: body.timeframe });
    sendJson(res, 200, { ok: true, data });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/ai/signal') {
    const email = await requireSession(req);
    rateLimit(`ai-signal:ip:${clientIp(req)}`, 60, 10 * MIN);
    const body = await readRequestBody(req);
    // Tab còn mở của tài khoản A nhưng trình duyệt đã đăng nhập B: không chạy, kẻo trừ lượt của B và ghi lệnh vào A.
    if (body.userEmail && String(body.userEmail).trim().toLowerCase() !== String(email).toLowerCase()) {
      throw new HttpError(409, 'Trình duyệt đã đổi sang tài khoản khác. Đang tải lại trang.');
    }
    await signalQuotaService.assertCanAnalyze(email);
    const signal = await signalEngine.analyzeSignal({ ...body, userEmail: email });
    // thiếu dữ liệu nến nên không ra được lệnh: không tính lượt của khách
    const usage = signal.dataMissing
      ? await signalQuotaService.getUsageStatus(email)
      : await signalQuotaService.recordUsage(email);
    // máy chủ giữ lại mức giá của tín hiệu để nút "Trade ngay" không phải tin số do trình duyệt gửi
    let tradeSignalId = null;
    try { tradeSignalId = tradeService.recordSignal(email, signal); } catch (err) { console.error('[trade] không ghi được tín hiệu:', err.message); }
    const data = { ...signal, usage, tradeSignalId };
    sendJson(res, 200, { ok: true, data });
    return;
  }

  if (url.pathname.startsWith('/api/ea/')) return handleEa(req, res, url, readRequestBody);
  if (url.pathname.startsWith('/api/trade/')) return handleTrade(req, res, url, { requireSession, readBody: readRequestBody });

  sendError(res, 404, 'API endpoint not found');
}

// Trang terminal chỉ phục vụ khi có cookie phiên hợp lệ; chưa đăng nhập thì chuyển về /auth/login.
async function sendProtectedApp(req, res, filePath) {
  try {
    const user = await authService.getSessionUser(sessionService.getSession(req));
    if (!user) {
      sessionService.clearSessionCookie(req, res);
      res.writeHead(302, { Location: '/auth/login', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    // Còn dùng mật khẩu tạm: đưa tới màn đổi mật khẩu thay vì vào ứng dụng.
    if (user.mustChangePassword) {
      res.writeHead(302, { Location: '/auth/login?change=1', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    // Đồng bộ sessionStorage (theo từng tab) với phiên cookie để code client hiện có hoạt động.
    const bootstrap = '<script>try{sessionStorage.setItem("tx_auth","1");sessionStorage.setItem("tx_user",'
      + JSON.stringify(JSON.stringify(user)).replace(/</g, String.fromCharCode(92) + "u003c")
      + ');}catch(e){}</script>';
    const html = withAssetVersions(await fs.promises.readFile(filePath, 'utf8')).replace(/<head[^>]*>/i, m => m + bootstrap);
    const buf = Buffer.from(html, 'utf8');
    res.writeHead(200, {
      'Content-Type': MIME_TYPES['.html'],
      'Content-Length': buf.length,
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
  } catch (err) {
    console.error('[server] protected page error:', err);
    sendError(res, 500, 'Lỗi máy chủ. Vui lòng thử lại sau.');
  }
}

// Ưu tiên bản JS/CSS đã gộp + nén (xem scripts/build.js) nếu `npm run build` đã
// tạo ra dist/; nếu chưa build hoặc build lỗi thì tự quay lại phục vụ mã nguồn gốc
// (vẫn chạy đúng, chỉ là không được gộp/nén) — route cho trình duyệt không đổi.
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const DIST_ASSETS = new Map([
  ['js/terminal.js', 'terminal.js'],
  ['css/terminal.css', 'terminal.css'],
]);
function resolveAssetPath(relativePath) {
  const distName = DIST_ASSETS.get(relativePath);
  if (distName) {
    const distPath = path.join(DIST_DIR, distName);
    if (fs.existsSync(distPath)) return distPath;
  }
  return path.resolve(ROOT_DIR, relativePath);
}

// Số phiên bản (?v=) của JS/CSS tự lấy theo nội dung file đang có, không phải sửa tay: file đổi là địa chỉ đổi,
// nên trình duyệt được phép giữ bản cũ thật lâu mà vẫn luôn nhận bản mới ngay sau khi cập nhật.
const fileTag = stat => `${Math.floor(stat.mtimeMs).toString(36)}-${stat.size.toString(36)}`;
function withAssetVersions(html) {
  return html.replace(/\/((?:js\/terminal\.js|css\/terminal\.css))\?v=[\w-]+/g, (match, rel) => {
    try { return `/${rel}?v=${fileTag(fs.statSync(resolveAssetPath(rel)))}`; } catch { return match; }
  });
}

// Allow-list để KHÔNG bao giờ phục vụ file nhạy cảm qua HTTP. Trước đây static server
// trả về bất kỳ file nào nằm dưới thư mục gốc (chỉ chặn `../` ra ngoài), nên ai cũng
// tải được `/.env`, `/data/session-secret` (giả mạo được cookie đăng nhập của mọi
// người), `/data/auth-store.json` (hash mật khẩu), `/backend/...` (mã nguồn). Giờ chỉ
// các file HTML công khai ở gốc và các thư mục tài nguyên tĩnh mới được phục vụ; mọi
// thứ khác -> 404 (dùng 404, không phải 403, để không lộ ra file có tồn tại hay không).
const PUBLIC_ROOT_FILES = new Set(
  ['index.html', 'login.html', 'admin.html', 'login_gold.html', 'favicon.ico', 'robots.txt']
    .map(name => path.join(ROOT_DIR, name))
);
const PUBLIC_DIRS = ['css', 'js', 'assets', 'dist']
  .map(dir => path.join(ROOT_DIR, dir) + path.sep);

function isPublicAsset(filePath) {
  if (PUBLIC_ROOT_FILES.has(filePath)) return true;
  return PUBLIC_DIRS.some(dir => filePath.startsWith(dir));
}

function sendStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendError(res, 405, 'Method not allowed');
    return;
  }

  const requestedPath = decodeURIComponent(url.pathname);
  const relativePath = STATIC_ALIASES.get(requestedPath)
    || requestedPath.replace(/^\/+/, '');
  const filePath = resolveAssetPath(relativePath);

  if (!filePath.startsWith(ROOT_DIR + path.sep)) {
    sendError(res, 403, 'Forbidden');
    return;
  }

  // Ngoài allow-list -> coi như không tồn tại (chặn .env, data/, backend/, node_modules/,
  // package.json, .git/, tests/, scripts/, ... bị lộ qua HTTP).
  if (!isPublicAsset(filePath)) {
    sendError(res, 404, 'File not found');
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
    // Có ?v= thì giữ một năm; không có thì trình duyệt hỏi lại, chưa đổi trả 304 (không tải lại nội dung).
    const etag = `W/"${fileTag(stat)}"`;
    const headers = {
      'Cache-Control': url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'no-cache',
      ETag: etag,
      ...SECURITY_HEADERS,
    };
    if (String(req.headers['if-none-match'] || '').split(',').map(t => t.trim()).includes(etag)) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': stat.size, ...headers });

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

// HOST=127.0.0.1 khi chạy sau Nginx trên VPS: chỉ nhận kết nối từ chính máy chủ,
// bên ngoài không gọi thẳng được vào cổng Node (bỏ qua Nginx/HTTPS).
const HOST = process.env.HOST || undefined;
server.listen(CONFIG.port, HOST, () => {
  console.log(`TradeX backend listening on http://${HOST || 'localhost'}:${CONFIG.port}`);
  // Lịch chạy đội Agent chỉ bật khi chạy máy chủ thật (không bật khi kiểm thử nạp file này).
  if (require.main === module) {
    agents.getAgentService().startScheduler();
    cloudService.start(); // theo dõi các tài khoản MT5 nối qua đám mây
  }
});

// Xuất ra để test (tests/server-auth.test.js) có thể đóng server sau khi kiểm tra xong.
module.exports = { server };
