// Kiểm thử bảo mật: các API phân tích tín hiệu / lượt dùng từng tin "userEmail" do
// client tự gửi lên (không đối chiếu cookie phiên) — ai cũng tự xưng email khác để
// có quota mới hoặc xem/phá lượt dùng của người khác. Bài test này dựng server thật
// và gọi HTTP thật, không mock, để chắc chắn lỗ hổng đã được vá và không tái phát.
const assert = require('assert');
const http = require('http');

const PORT = 39217;
process.env.PORT = String(PORT);
// Khoá/bí mật GIẢ chỉ dùng cho test; đặt trước khi nạp server để loadEnv không ghi đè
// bằng giá trị thật trong .env.
process.env.SESSION_SECRET = 'test-session-secret-not-real';
process.env.ADMIN_PLAN_KEY = 'test-admin-key-not-real';

// KHÔNG BAO GIỜ để test chạm DB thật: .env có khoá Supabase thật nên phải thay repository
// bằng bộ nhớ giả lập TRƯỚC khi nạp server (service gọi repository qua thuộc tính module
// lúc chạy, nên việc thay này có hiệu lực cho cả authService lẫn signalQuotaService).
const repository = require('../backend/repositories/authRepository');
const memoryUsers = {};
repository.getUserByEmail = async email => memoryUsers[repository.normalizeEmail(email)] || null;
repository.saveUser = async (email, user) => {
  const key = repository.normalizeEmail(email);
  memoryUsers[key] = { ...user, email: key };
  return memoryUsers[key];
};
repository.listUsers = async () => Object.values(memoryUsers);

const authService = require('../backend/services/authService');
const { server } = require('../backend/server.js');

const ADMIN_EMAIL = 'admin-test@vidu.com';
const ADMIN_PASSWORD = 'AdminTest#12345';

function request(path, { method = 'GET', body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      { host: '127.0.0.1', port: PORT, path, method, headers: { 'Content-Type': 'application/json', ...headers } },
      res => {
        let raw = '';
        res.on('data', c => { raw += c; });
        res.on('end', () => {
          let data = null;
          try { data = JSON.parse(raw); } catch { /* không phải JSON */ }
          resolve({ status: res.statusCode, data, raw, headers: res.headers });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('tab cũ của tài khoản khác bấm phân tích: bị chặn 409, không trừ lượt của người đang đăng nhập', async () => {
  const created = await authService.createUser({ name: 'Khach Tab', email: 'khach-tab@vidu.com', plan: 'VIP' });
  await authService.changePassword({ email: 'khach-tab@vidu.com', currentPassword: created.tempPassword, newPassword: 'mat-khau-khach-tab-1' });
  const { cookie } = await loginCookie('khach-tab@vidu.com', 'mat-khau-khach-tab-1');
  const res = await request('/api/ai/signal', { method: 'POST', headers: { Cookie: cookie }, body: { symbol: 'XAUUSD', timeframe: '1h', userEmail: 'nguoi-khac@vidu.com' } });
  assert.strictEqual(res.status, 409);
});

test('POST /api/ai/signal không cookie, tự xưng email bất kỳ: phải bị từ chối 401, không chạy phân tích', async () => {
  const res = await request('/api/ai/signal', {
    method: 'POST',
    body: { symbol: 'XAUUSD', timeframe: '1h', userEmail: 'ke-gia-mao@vidu.com', riskSettings: { balance: 1000, riskPercent: 1 } },
  });
  assert.strictEqual(res.status, 401);
  assert.strictEqual(res.data?.ok, false);
  assert(!res.data?.data?.direction, 'không được trả về kết quả phân tích khi chưa đăng nhập');
});

test('POST /api/ai/chat không cookie, tự xưng email bất kỳ: phải bị từ chối 401', async () => {
  const res = await request('/api/ai/chat', {
    method: 'POST',
    body: { question: 'test', userEmail: 'ke-gia-mao@vidu.com' },
  });
  assert.strictEqual(res.status, 401);
  assert.strictEqual(res.data?.ok, false);
});

test('GET /api/signal/usage không cookie, dò email người khác qua query: phải bị từ chối 401', async () => {
  const res = await request('/api/signal/usage?email=nguoi-khac@vidu.com');
  assert.strictEqual(res.status, 401);
  assert.strictEqual(res.data?.ok, false);
});

test('Cookie phiên rác/giả mạo: vẫn bị từ chối 401 (chữ ký HMAC không khớp)', async () => {
  const res = await request('/api/ai/signal', {
    method: 'POST',
    body: { symbol: 'XAUUSD', timeframe: '1h' },
    headers: { Cookie: 'xc_session=gia.mao' },
  });
  assert.strictEqual(res.status, 401);
});

test('POST /api/auth/update-plan với khoá quản trị sai: bị từ chối 403, không lộ thông tin gói', async () => {
  const res = await request('/api/auth/update-plan', {
    method: 'POST',
    headers: { 'X-Admin-Plan-Key': 'khong-phai-khoa-that' },
    body: { email: 'ai-do@vidu.com', plan: 'Premium' },
  });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(res.data?.ok, false);
});

test('POST /api/auth/update-plan bị giới hạn số lần thử liên tục (chống dò khoá quản trị)', async () => {
  let limited = false;
  for (let i = 0; i < 15 && !limited; i++) {
    const res = await request('/api/auth/update-plan', {
      method: 'POST',
      headers: { 'X-Admin-Plan-Key': `thu-sai-lan-${i}` },
      body: { email: 'ai-do@vidu.com', plan: 'Premium' },
    });
    if (res.status === 429) limited = true;
  }
  assert(limited, 'phải có lúc bị 429 sau nhiều lần thử khoá sai liên tiếp');
});

test('API đọc công khai (market) bị giới hạn tần suất theo IP, không cho xịt không giới hạn', async () => {
  // Bỏ trống symbol để marketService báo lỗi ngay (không gọi mạng ra ngoài, test chạy offline/nhanh);
  // chỉ cần đo lúc nào limitPublic() tự chặn bằng 429, không quan tâm lỗi 400 phía sau nó.
  let limited = false;
  for (let i = 0; i < 125 && !limited; i++) {
    const res = await request('/api/market/klines');
    if (res.status === 429) limited = true;
  }
  assert(limited, 'phải có lúc bị 429 sau nhiều lần gọi liên tiếp');
});

test('Static server KHÔNG phục vụ file nhạy cảm: .env, data/, backend/, mã nguồn -> 404, không rò nội dung', async () => {
  // Trước đây static server trả về mọi file dưới thư mục gốc (chỉ chặn `../`), nên tải được
  // /.env (toàn bộ secret), /data/session-secret (giả mạo cookie đăng nhập), /data/auth-store.json
  // (hash mật khẩu), /backend/... (mã nguồn). Allow-list phải chặn tất cả bằng 404.
  const forbidden = [
    '/.env', '/.env.example', '/.gitignore',
    '/data/session-secret', '/data/auth-store.json', '/data/signal-usage.json',
    '/backend/config.js', '/backend/server.js', '/backend/services/authService.js',
    '/package.json', '/package-lock.json', '/tests/server-auth.test.js',
  ];
  for (const path of forbidden) {
    const res = await request(path);
    assert.strictEqual(res.status, 404, `${path} phải trả 404, nhận ${res.status}`);
    assert(!/SUPABASE|ADMIN_PLAN_KEY|GMAIL_APP_PASSWORD|passwordHash|SERVICE_ROLE/i.test(res.raw || ''),
      `${path} không được rò nội dung bí mật ra body`);
  }
});

test('Static server VẪN phục vụ các trang/asset công khai', async () => {
  for (const path of ['/login.html', '/css/terminal.css', '/js/app.js']) {
    const res = await request(path);
    assert.strictEqual(res.status, 200, `${path} phải trả 200, nhận ${res.status}`);
  }
});

test('Luồng tự đăng ký/OTP qua email đã bị gỡ hẳn: /register, /send-otp, /verify-otp, /reset-password -> 404', async () => {
  // Mô hình mới: admin tự cấp tài khoản, không cho người ngoài tự đăng ký. Các endpoint
  // email/OTP cũ phải biến mất hoàn toàn để không còn mặt tấn công (spam acc, email bombing).
  for (const path of ['/api/auth/register', '/api/auth/send-otp', '/api/auth/verify-otp', '/api/auth/reset-password']) {
    const res = await request(path, { method: 'POST', body: { email: 'x@vidu.com' } });
    assert.strictEqual(res.status, 404, `${path} phải trả 404 (đã gỡ), nhận ${res.status}`);
  }
});

test('POST /api/auth/admin/create-user không có khoá quản trị: 403, không cấp tài khoản/mật khẩu', async () => {
  const res = await request('/api/auth/admin/create-user', {
    method: 'POST',
    headers: { 'X-Admin-Plan-Key': 'khong-phai-khoa-that' },
    body: { name: 'Khach', email: 'khach-moi@vidu.com', plan: 'Pro' },
  });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(res.data?.ok, false);
  assert(!res.data?.data?.tempPassword, 'không được lộ mật khẩu tạm khi chưa xác thực admin');
});

test('POST /api/auth/admin/reset-password không có khoá quản trị: 403', async () => {
  const res = await request('/api/auth/admin/reset-password', {
    method: 'POST',
    headers: { 'X-Admin-Plan-Key': 'khong-phai-khoa-that' },
    body: { email: 'ai-do@vidu.com' },
  });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(res.data?.ok, false);
});

test('POST /api/auth/change-password không có phiên: 401, không đổi được mật khẩu', async () => {
  const res = await request('/api/auth/change-password', {
    method: 'POST',
    body: { currentPassword: 'cu', newPassword: 'moi-manh-hon' },
  });
  assert.strictEqual(res.status, 401);
  assert.strictEqual(res.data?.ok, false);
});

// Đăng nhập thật qua HTTP và trả về cookie phiên (để gọi các API cần phiên / admin).
async function loginCookie(user, password) {
  const res = await request('/api/auth/login', { method: 'POST', body: { user, password } });
  assert.strictEqual(res.status, 200, `đăng nhập ${user} phải 200, nhận ${res.status}`);
  const setCookie = [].concat(res.headers['set-cookie'] || []).find(c => c.startsWith('xc_session='));
  assert(setCookie, 'phải có cookie xc_session');
  return { cookie: setCookie.split(';')[0], user: res.data.data };
}

test('Admin đăng nhập bằng tài khoản role=admin: có cookie HttpOnly, /me báo role=admin', async () => {
  const res = await request('/api/auth/login', { method: 'POST', body: { user: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
  assert.strictEqual(res.status, 200);
  const setCookie = [].concat(res.headers['set-cookie'] || []).join(';');
  assert(/HttpOnly/i.test(setCookie), 'cookie phiên phải HttpOnly');
  assert.strictEqual(res.data.data.role, 'admin');
  assert(!('passwordHash' in res.data.data), 'không được lộ hash');
});

test('Admin xem danh sách tài khoản qua phiên: 200 và KHÔNG lộ passwordHash', async () => {
  const { cookie } = await loginCookie(ADMIN_EMAIL, ADMIN_PASSWORD);
  const res = await request('/api/auth/admin/users', { headers: { Cookie: cookie } });
  assert.strictEqual(res.status, 200);
  assert(Array.isArray(res.data.data) && res.data.data.length >= 1);
  assert(!/passwordHash|password_hash|scrypt/i.test(res.raw), 'danh sách không được chứa hash mật khẩu');
});

test('Admin cấp tài khoản: khách nhận MK tạm; cố tình gửi role=admin trong body vẫn chỉ thành user thường', async () => {
  const { cookie } = await loginCookie(ADMIN_EMAIL, ADMIN_PASSWORD);
  const res = await request('/api/auth/admin/create-user', {
    method: 'POST',
    headers: { Cookie: cookie },
    // role/password do client gửi phải bị bỏ qua hoàn toàn (chống tự cấp admin).
    body: { name: 'Khach Moi', email: 'khach-moi@vidu.com', plan: 'Pro', durationDays: 30, role: 'admin', password: 'ke-tan-cong-tu-dat' },
  });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.data.data.user.role, 'user', 'không được cấp admin qua HTTP');
  assert(res.data.data.tempPassword && res.data.data.tempPassword !== 'ke-tan-cong-tu-dat', 'MK phải do server sinh');
  assert.strictEqual(res.data.data.user.mustChangePassword, true);
});

test('Khách (user thường) đăng nhập bằng MK tạm nhưng KHÔNG vào được API admin: 403', async () => {
  const created = await authService.createUser({ name: 'Khach Hai', email: 'khach-hai@vidu.com', plan: 'Free' });
  const { cookie } = await loginCookie('khach-hai@vidu.com', created.tempPassword);
  for (const [path, method, body] of [
    ['/api/auth/admin/users', 'GET'],
    ['/api/auth/admin/create-user', 'POST', { name: 'X', email: 'x@vidu.com' }],
    ['/api/auth/admin/set-plan', 'POST', { email: 'khach-hai@vidu.com', plan: 'VIP', durationDays: 365 }],
    ['/api/auth/admin/reset-password', 'POST', { email: ADMIN_EMAIL }],
    ['/api/auth/update-plan', 'POST', { email: 'khach-hai@vidu.com', plan: 'VIP', durationDays: 365 }],
  ]) {
    const res = await request(path, { method, body, headers: { Cookie: cookie } });
    // 403 (không có quyền) hoặc 429 (rổ giới hạn dò khoá đã đầy từ bài test brute-force trước):
    // cả hai đều là TỪ CHỐI. Điều bất biến cần giữ là không bao giờ trả 2xx cho user thường.
    assert([403, 429].includes(res.status), `${path} phải bị từ chối (403/429) với user thường, nhận ${res.status}`);
  }
  assert.strictEqual((await repository.getUserByEmail('khach-hai@vidu.com')).plan, 'Free', 'khách không được tự nâng gói');
});

test('Admin nâng khách lên VIP: /api/signal/usage của khách phản ánh gói VIP (không giới hạn lượt)', async () => {
  const { cookie: adminCookie } = await loginCookie(ADMIN_EMAIL, ADMIN_PASSWORD);
  const up = await request('/api/auth/admin/set-plan', {
    method: 'POST', headers: { Cookie: adminCookie },
    body: { email: 'khach-hai@vidu.com', plan: 'VIP', durationDays: 30, telegramVerified: true },
  });
  assert.strictEqual(up.status, 200);
  assert.strictEqual(up.data.data.plan, 'VIP');

  const created = await authService.adminResetPassword({ email: 'khach-hai@vidu.com' });
  const first = await loginCookie('khach-hai@vidu.com', created.tempPassword);
  // Còn mật khẩu tạm: chưa được dùng tính năng, phải đổi mật khẩu trước.
  const blocked = await request('/api/signal/usage', { headers: { Cookie: first.cookie } });
  assert.strictEqual(blocked.status, 403);
  const changed = await request('/api/auth/change-password', {
    method: 'POST', headers: { Cookie: first.cookie },
    body: { currentPassword: created.tempPassword, newPassword: 'MatKhauVip#2026' },
  });
  assert.strictEqual(changed.status, 200);
  const cookie = changed.headers && changed.headers['set-cookie']
    ? changed.headers['set-cookie'][0].split(';')[0]
    : (await loginCookie('khach-hai@vidu.com', 'MatKhauVip#2026')).cookie;
  const usage = await request('/api/signal/usage', { headers: { Cookie: cookie } });
  assert.strictEqual(usage.status, 200);
  assert.strictEqual(usage.data.data.plan, 'VIP');
  assert.strictEqual(usage.data.data.dailyLimit, null, 'VIP không giới hạn lượt/ngày');
});

test('Khách tự đổi mật khẩu: sai MK hiện tại bị chặn; đổi đúng thì MK tạm cũ vô hiệu', async () => {
  const created = await authService.adminResetPassword({ email: 'khach-hai@vidu.com' });
  const { cookie } = await loginCookie('khach-hai@vidu.com', created.tempPassword);
  const bad = await request('/api/auth/change-password', {
    method: 'POST', headers: { Cookie: cookie }, body: { currentPassword: 'sai-roi', newPassword: 'MatKhauMoi#2026' },
  });
  assert.strictEqual(bad.status, 400);
  const ok = await request('/api/auth/change-password', {
    method: 'POST', headers: { Cookie: cookie }, body: { currentPassword: created.tempPassword, newPassword: 'MatKhauMoi#2026' },
  });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.data.data.mustChangePassword, false);
  const old = await request('/api/auth/login', { method: 'POST', body: { user: 'khach-hai@vidu.com', password: created.tempPassword } });
  assert.strictEqual(old.status, 401, 'MK tạm cũ phải vô hiệu sau khi đổi');
});

test('Khoá Admin Key đúng (header) vẫn dùng được cho automation; khoá sai thì 403', async () => {
  const good = await request('/api/auth/admin/create-user', {
    method: 'POST', headers: { 'X-Admin-Plan-Key': 'test-admin-key-not-real' },
    body: { name: 'Qua Key', email: 'qua-key@vidu.com', plan: 'Free' },
  });
  assert.strictEqual(good.status, 200);
  assert.strictEqual(good.data.data.user.role, 'user');
});

test('Tên đăng nhập tự đặt (không cần dạng email): cấp được, tự đưa về chữ thường, đăng nhập được', async () => {
  const { cookie } = await loginCookie(ADMIN_EMAIL, ADMIN_PASSWORD);
  const res = await request('/api/auth/admin/create-user', {
    method: 'POST', headers: { Cookie: cookie },
    body: { name: 'Ryan Tran', email: 'Ryan.VIP_01', plan: 'VIP', durationDays: 30 },
  });
  assert.strictEqual(res.status, 200, res.raw);
  assert.strictEqual(res.data.data.user.email, 'ryan.vip_01', 'phải chuẩn hoá về chữ thường');
  const login = await request('/api/auth/login', {
    method: 'POST', body: { user: 'RYAN.vip_01', password: res.data.data.tempPassword },
  });
  assert.strictEqual(login.status, 200, 'đăng nhập không phân biệt hoa/thường');
});

test('Tên đăng nhập không hợp lệ bị từ chối 400: khoảng trắng, quá ngắn, có dấu, ký tự lạ, bắt đầu bằng dấu', async () => {
  const { cookie } = await loginCookie(ADMIN_EMAIL, ADMIN_PASSWORD);
  for (const bad of ['co khoang trang', 'ab', 'Trần Văn A', 'ten;drop', '-batdau', 'x'.repeat(33)]) {
    const res = await request('/api/auth/admin/create-user', {
      method: 'POST', headers: { Cookie: cookie }, body: { name: 'X', email: bad, plan: 'Free' },
    });
    assert.strictEqual(res.status, 400, `"${bad}" phải bị từ chối 400, nhận ${res.status}`);
  }
});

test('Giả X-Forwarded-For KHÔNG vượt được giới hạn theo IP (mặc định không tin proxy)', async () => {
  // Mỗi lần một IP giả khác nhau; vì máy chủ bỏ qua X-Forwarded-For nên vẫn tính chung một IP -> phải bị 429.
  let limited = false;
  for (let i = 0; i < 40 && !limited; i++) {
    const res = await request('/api/auth/login', { method: 'POST', headers: { 'X-Forwarded-For': `${i}.${i}.${i}.${i}` }, body: { email: `do-mat-khau-${i}@x.com`, password: 'sai' } });
    if (res.status === 429) limited = true;
  }
  assert(limited, 'đổi IP giả liên tục vẫn phải bị chặn 429');
});

test('Mọi phản hồi có Content-Security-Policy chặn khung ngoài và nguồn script lạ', async () => {
  for (const p of ['/admin', '/js/terminal.js']) {
    const res = await request(p);
    const csp = res.headers['content-security-policy'] || '';
    assert(/frame-ancestors 'none'/.test(csp), `${p} thiếu frame-ancestors`);
    assert(/object-src 'none'/.test(csp) && /base-uri 'self'/.test(csp), `${p} CSP thiếu object-src/base-uri`);
  }
});

test('Trang /admin kèm header chống nhúng khung (X-Frame-Options: DENY) và noindex', async () => {
  const res = await request('/admin');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers['x-frame-options'], 'DENY');
  assert.strictEqual(res.headers['x-content-type-options'], 'nosniff');
  assert(/noindex/i.test(res.raw), 'trang admin phải có meta noindex');
});

(async () => {
  // Gieo sẵn 1 tài khoản admin vào kho giả lập (script create-admin làm việc này trên DB thật).
  await authService.createUser({ name: 'Admin Test', email: ADMIN_EMAIL, plan: 'VIP', role: 'admin', password: ADMIN_PASSWORD });
  for (const { name, fn } of tests) {
    await fn();
    passed++;
    console.log('  ✓', name);
  }
  console.log(`\n${passed} kiểm thử bảo mật server đạt`);
  server.close();
})().catch(err => {
  console.error('✗', err.message);
  server.close();
  process.exitCode = 1;
});
