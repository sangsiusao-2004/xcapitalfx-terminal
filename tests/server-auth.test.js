// Kiểm thử bảo mật: các API phân tích tín hiệu / lượt dùng từng tin "userEmail" do
// client tự gửi lên (không đối chiếu cookie phiên) — ai cũng tự xưng email khác để
// có quota mới hoặc xem/phá lượt dùng của người khác. Bài test này dựng server thật
// và gọi HTTP thật, không mock, để chắc chắn lỗ hổng đã được vá và không tái phát.
const assert = require('assert');
const http = require('http');

const PORT = 39217;
process.env.PORT = String(PORT);

const { server } = require('../backend/server.js');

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
          resolve({ status: res.statusCode, data, raw });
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
    const res = await request('/api/market/ticker24h');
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

(async () => {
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
