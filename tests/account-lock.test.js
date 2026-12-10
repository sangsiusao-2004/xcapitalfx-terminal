// Kiểm thử chức năng KHOÁ TÀI KHOẢN, chạy trên server thật qua HTTP thật.
// Kho tài khoản là bộ nhớ giả: không đọc/ghi cơ sở dữ liệu thật, không tạo file trong data/.
const assert = require('assert');
const http = require('http');
const path = require('path');

const PORT = 39219;
process.env.PORT = String(PORT);
process.env.SESSION_SECRET = 'khoa-kiem-thu-chuc-nang-khoa-tai-khoan-0123456789';

const root = path.join(__dirname, '..', 'backend');
const repository = require(path.join(root, 'repositories', 'authRepository.js'));
const store = new Map();
let dropLockedColumn = false;   // giả lập bảng Supabase cũ chưa có cột `locked`
const norm = e => String(e || '').trim().toLowerCase();
repository.getUserByEmail = async e => (store.has(norm(e)) ? { ...store.get(norm(e)) } : null);
repository.saveUser = async (e, u) => {
  const row = { ...u };
  if (dropLockedColumn) row.locked = store.get(norm(e))?.locked || false;
  store.set(norm(e), row);
  return u;
};
repository.listUsers = async () => [...store.values()];

const { CONFIG } = require(path.join(root, 'config.js'));
CONFIG.supabaseUrl = '';
CONFIG.supabaseServiceRoleKey = '';

const authService = require(path.join(root, 'services', 'authService.js'));
const { server } = require(path.join(root, 'server.js'));

function request(urlPath, { method = 'GET', body, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { 'Content-Type': 'application/json' };
    if (cookie) headers.Cookie = cookie;
    const req = http.request({ host: '127.0.0.1', port: PORT, path: urlPath, method, headers }, res => {
      let raw = '';
      res.on('data', c => { raw += c; });
      res.on('end', () => {
        let data = null;
        try { data = JSON.parse(raw); } catch { /* không phải JSON */ }
        resolve({ status: res.statusCode, data, location: res.headers.location, cookie: ((res.headers['set-cookie'] || [])[0] || '').split(';')[0] });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}
const login = (user, password) => request('/api/auth/login', { method: 'POST', body: { user, password } });
const me = cookie => request('/api/auth/me', { cookie });
const setLocked = (cookie, email, locked) => request('/api/auth/admin/set-locked', { method: 'POST', cookie, body: { email, locked } });

const ADMIN_PW = 'Admin-mat-khau-dai-1';
const GUEST_PW = 'Khach-mat-khau-dai-1';
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
let adminCookie;

test('chuẩn bị: admin và khách đăng nhập được', async () => {
  await authService.createUser({ name: 'Admin', email: 'admin', role: 'admin', plan: 'VIP', password: ADMIN_PW });
  await authService.createUser({ name: 'Khach', email: 'khach', plan: 'VIP', durationDays: 30, password: GUEST_PW });
  adminCookie = (await login('admin', ADMIN_PW)).cookie;
  assert.strictEqual((await me(adminCookie)).status, 200);
  assert.strictEqual((await login('khach', GUEST_PW)).status, 200);
});

test('khoá khách: phiên đang mở của khách bị đá ra NGAY, trang ứng dụng chuyển về đăng nhập', async () => {
  const guest = (await login('khach', GUEST_PW)).cookie;
  assert.strictEqual((await me(guest)).status, 200);
  const res = await setLocked(adminCookie, 'khach', true);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.data.data.locked, true);
  assert.strictEqual((await me(guest)).status, 401, 'phiên cũ của khách phải chết ngay');
  assert.strictEqual((await request('/api/signal/usage', { cookie: guest })).status, 401);
  const page = await request('/home/chartrealtime', { cookie: guest });
  assert.strictEqual(page.status, 302);
  assert.strictEqual(page.location, '/auth/login');
});

test('tài khoản bị khoá: đúng mật khẩu thì báo "đã bị khoá", sai mật khẩu thì KHÔNG lộ là bị khoá', async () => {
  const right = await login('khach', GUEST_PW);
  assert.strictEqual(right.status, 403);
  assert(/bị khoá/.test(right.data.message), 'phải báo tài khoản bị khoá');
  assert(!right.cookie, 'không được cấp cookie phiên');
  const wrong = await login('khach', 'sai-mat-khau-hoan-toan');
  assert.strictEqual(wrong.status, 401);
  assert(!/khoá/.test(wrong.data.message), 'sai mật khẩu không được lộ trạng thái khoá');
});

test('danh sách admin hiển thị trạng thái khoá', async () => {
  const list = await request('/api/auth/admin/users', { cookie: adminCookie });
  const guest = list.data.data.find(u => u.email === 'khach');
  assert.strictEqual(guest.locked, true);
  assert(!('passwordHash' in guest));
});

test('admin đặt lại mật khẩu cho tài khoản bị khoá: vẫn bị khoá (không tự mở)', async () => {
  const { tempPassword } = await authService.adminResetPassword({ email: 'khach' });
  assert.strictEqual((await login('khach', tempPassword)).status, 403);
  // đưa mật khẩu về như cũ cho các bài sau
  const u = store.get('khach');
  const fresh = await authService.createUser.call(null, { name: 'tmp', email: 'tmp-hash', plan: 'Free', password: GUEST_PW });
  store.set('khach', { ...u, passwordHash: store.get('tmp-hash').passwordHash, mustChangePassword: false });
  store.delete('tmp-hash');
  assert(fresh);
});

test('mở khoá: khách đăng nhập lại được bằng mật khẩu hiện tại', async () => {
  const res = await setLocked(adminCookie, 'khach', false);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.data.data.locked, false);
  const again = await login('khach', GUEST_PW);
  assert.strictEqual(again.status, 200);
  assert.strictEqual((await me(again.cookie)).status, 200);
});

test('không thể khoá tài khoản admin (chống tự khoá mình)', async () => {
  const res = await setLocked(adminCookie, 'admin', true);
  assert.strictEqual(res.status, 400);
  assert.strictEqual((await me(adminCookie)).status, 200, 'admin vẫn đăng nhập bình thường');
});

test('khách (không phải admin) không khoá được ai; không phiên thì 403', async () => {
  const guest = (await login('khach', GUEST_PW)).cookie;
  assert.strictEqual((await setLocked(guest, 'khach', true)).status, 403);
  assert.strictEqual((await setLocked(undefined, 'khach', true)).status, 403);
  assert.strictEqual(store.get('khach').locked, false);
});

test('locked phải là true/false thật, chuỗi "true" hay thiếu đều bị từ chối', async () => {
  assert.strictEqual((await setLocked(adminCookie, 'khach', 'true')).status, 400);
  assert.strictEqual((await setLocked(adminCookie, 'khach', undefined)).status, 400);
  assert.strictEqual((await setLocked(adminCookie, 'khong-ton-tai', true)).status, 400);
});

test('bảng Supabase chưa có cột locked: báo lỗi rõ ràng, KHÔNG giả vờ đã khoá; đăng nhập vẫn chạy', async () => {
  dropLockedColumn = true;
  try {
    const res = await setLocked(adminCookie, 'khach', true);
    assert.strictEqual(res.status, 500);
    assert(/002-add-locked\.sql/.test(res.data.message), 'phải chỉ đúng file migration cần chạy');
    assert.strictEqual((await login('khach', GUEST_PW)).status, 200, 'khách chưa bị khoá thì vẫn vào được');
  } finally {
    dropLockedColumn = false;
  }
});

(async () => {
  let passed = 0;
  for (const { name, fn } of tests) {
    await fn();
    passed++;
    console.log('  ✓', name);
  }
  console.log(`\n${passed} kiểm thử khoá tài khoản đạt`);
  server.close();
})().catch(err => {
  console.error('✗', err.message);
  server.close();
  process.exitCode = 1;
});
