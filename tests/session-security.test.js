// Kiểm thử bảo mật phiên đăng nhập, chạy trên server thật qua HTTP thật:
//  1) Đổi mật khẩu hoặc admin đặt lại mật khẩu → mọi cookie đăng nhập cũ (kể cả bị đánh cắp) chết ngay.
//  2) Tài khoản còn dùng mật khẩu tạm bị chặn dùng tính năng khác cho tới khi đổi mật khẩu.
//  3) Cookie giả phiên bản / thiếu phiên bản / mượn phiên bản của người khác đều bị từ chối.
// Kho tài khoản là bộ nhớ giả: bài test KHÔNG đọc/ghi cơ sở dữ liệu thật và không tạo file trong data/.
const assert = require('assert');
const http = require('http');
const path = require('path');

const PORT = 39218;
process.env.PORT = String(PORT);
process.env.SESSION_SECRET = 'khoa-bi-mat-chi-dung-de-kiem-thu-0123456789abcdef';

const root = path.join(__dirname, '..', 'backend');
const repository = require(path.join(root, 'repositories', 'authRepository.js'));
const store = new Map();
const norm = email => String(email || '').trim().toLowerCase();
repository.getUserByEmail = async email => (store.has(norm(email)) ? { ...store.get(norm(email)) } : null);
repository.saveUser = async (email, user) => { store.set(norm(email), { ...user }); return user; };
repository.listUsers = async () => [...store.values()];

const { CONFIG } = require(path.join(root, 'config.js'));
CONFIG.supabaseUrl = '';            // chắc chắn không bao giờ gọi Supabase thật
CONFIG.supabaseServiceRoleKey = '';

const authService = require(path.join(root, 'services', 'authService.js'));
const sessionService = require(path.join(root, 'services', 'sessionService.js'));
const { server } = require(path.join(root, 'server.js'));

function request(urlPath, { method = 'GET', body, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (cookie) headers.Cookie = cookie;
    const req = http.request({ host: '127.0.0.1', port: PORT, path: urlPath, method, headers }, res => {
      let raw = '';
      res.on('data', c => { raw += c; });
      res.on('end', () => {
        let data = null;
        try { data = JSON.parse(raw); } catch { /* không phải JSON */ }
        const setCookie = (res.headers['set-cookie'] || [])[0] || '';
        resolve({ status: res.statusCode, data, raw, location: res.headers.location, cookie: setCookie.split(';')[0] });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const login = (user, password) => request('/api/auth/login', { method: 'POST', body: { user, password } });
const me = cookie => request('/api/auth/me', { cookie });

// Tạo cookie có chữ ký hợp lệ nhưng phiên bản tuỳ ý (giả lập kẻ biết khoá nhưng sai phiên bản, hoặc cookie đời cũ).
function forgeCookie(email, version) {
  const res = { setHeader(_k, v) { this.value = v; } };
  sessionService.setSessionCookie({ headers: {}, socket: {} }, res, email, version);
  return res.value.split(';')[0];
}

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const STRONG = 'Mat-khau-dai-an-toan-1';
const NEW_STRONG = 'Mat-khau-moi-khac-hoan-toan-2';

test('đổi mật khẩu → cookie cũ chết ngay, cookie mới (do server cấp) dùng được', async () => {
  await authService.createUser({ name: 'Khach A', email: 'khach-a', plan: 'Free', password: STRONG });
  const first = await login('khach-a', STRONG);
  assert.strictEqual(first.status, 200);
  assert.strictEqual((await me(first.cookie)).status, 200);

  const changed = await request('/api/auth/change-password', {
    method: 'POST', cookie: first.cookie, body: { currentPassword: STRONG, newPassword: NEW_STRONG },
  });
  assert.strictEqual(changed.status, 200);
  assert(changed.cookie.startsWith('xc_session='), 'server phải cấp cookie mới');
  assert.strictEqual((await me(first.cookie)).status, 401, 'cookie cũ phải bị thu hồi');
  assert.strictEqual((await me(changed.cookie)).status, 200, 'cookie mới phải dùng được');
  assert.strictEqual((await login('khach-a', STRONG)).status, 401, 'mật khẩu cũ không đăng nhập được nữa');
});

test('một cookie bị đánh cắp mất hiệu lực khi chủ tài khoản đổi mật khẩu từ thiết bị khác', async () => {
  await authService.createUser({ name: 'Khach B', email: 'khach-b', plan: 'Free', password: STRONG });
  const stolen = (await login('khach-b', STRONG)).cookie;            // kẻ xấu giữ bản này
  const owner = (await login('khach-b', STRONG)).cookie;             // chủ tài khoản đăng nhập thiết bị khác
  await request('/api/auth/change-password', { method: 'POST', cookie: owner, body: { currentPassword: STRONG, newPassword: NEW_STRONG } });
  assert.strictEqual((await me(stolen)).status, 401);
});

test('admin đặt lại mật khẩu → phiên cũ của khách bị thu hồi, đăng nhập lại bằng mật khẩu tạm', async () => {
  await authService.createUser({ name: 'Khach C', email: 'khach-c', plan: 'Free', password: STRONG });
  const oldCookie = (await login('khach-c', STRONG)).cookie;
  assert.strictEqual((await me(oldCookie)).status, 200);
  const { tempPassword } = await authService.adminResetPassword({ email: 'khach-c' });
  assert.strictEqual((await me(oldCookie)).status, 401, 'phiên cũ phải chết sau khi đặt lại mật khẩu');
  const again = await login('khach-c', tempPassword);
  assert.strictEqual(again.status, 200);
  assert.strictEqual((await me(again.cookie)).data.data.mustChangePassword, true);
});

test('mật khẩu tạm: bị chặn dùng API tính năng và trang ứng dụng, chỉ được đổi mật khẩu', async () => {
  const { tempPassword } = await authService.createUser({ name: 'Khach D', email: 'khach-d', plan: 'Free' });
  const session = await login('khach-d', tempPassword);
  assert.strictEqual(session.status, 200);
  for (const [method, p] of [['GET', '/api/signal/usage'], ['POST', '/api/ai/signal'], ['POST', '/api/ai/chat']]) {
    const res = await request(p, { method, cookie: session.cookie, body: method === 'POST' ? { symbol: 'XAUUSD' } : undefined });
    assert.strictEqual(res.status, 403, `${p} phải bị chặn khi còn mật khẩu tạm, nhận ${res.status}`);
    assert(/đổi mật khẩu/i.test(res.data?.message || ''), `${p} phải báo cần đổi mật khẩu`);
  }
  const page = await request('/home/chartrealtime', { cookie: session.cookie });
  assert.strictEqual(page.status, 302);
  assert.strictEqual(page.location, '/auth/login?change=1');
  assert.strictEqual((await me(session.cookie)).status, 200, 'vẫn xem được hồ sơ để biết cần đổi mật khẩu');
});

test('đổi mật khẩu tạm xong: được vào ứng dụng bình thường', async () => {
  const { tempPassword } = await authService.createUser({ name: 'Khach E', email: 'khach-e', plan: 'Free' });
  const s = await login('khach-e', tempPassword);
  const changed = await request('/api/auth/change-password', {
    method: 'POST', cookie: s.cookie, body: { currentPassword: tempPassword, newPassword: NEW_STRONG },
  });
  assert.strictEqual(changed.status, 200);
  assert.strictEqual((await me(changed.cookie)).data.data.mustChangePassword, false);
  const page = await request('/home/chartrealtime', { cookie: changed.cookie });
  assert.strictEqual(page.status, 200, 'sau khi đổi mật khẩu phải vào được ứng dụng');
});

test('đổi mật khẩu sai mật khẩu hiện tại, hoặc mật khẩu mới yếu/giống cũ: bị từ chối', async () => {
  await authService.createUser({ name: 'Khach F', email: 'khach-f', plan: 'Free', password: STRONG });
  const { cookie } = await login('khach-f', STRONG);
  const attempt = body => request('/api/auth/change-password', { method: 'POST', cookie, body });
  assert.strictEqual((await attempt({ currentPassword: 'sai-mat-khau', newPassword: NEW_STRONG })).status, 400);
  assert.strictEqual((await attempt({ currentPassword: STRONG, newPassword: 'ngan' })).status, 400);
  assert.strictEqual((await attempt({ currentPassword: STRONG, newPassword: STRONG })).status, 400);
  assert.strictEqual((await me(cookie)).status, 200, 'cookie vẫn nguyên vì chưa đổi được');
});

test('cookie thiếu phiên bản, sai phiên bản, hoặc mượn phiên bản của người khác: đều bị từ chối', async () => {
  await authService.createUser({ name: 'Khach G', email: 'khach-g', plan: 'Free', password: STRONG });
  await authService.createUser({ name: 'Khach H', email: 'khach-h', plan: 'Free', password: NEW_STRONG });
  const versionH = await authService.getSessionVersion('khach-h');
  assert.strictEqual((await me(forgeCookie('khach-g', undefined))).status, 401, 'thiếu phiên bản (cookie đời cũ)');
  assert.strictEqual((await me(forgeCookie('khach-g', 'phien-ban-bua'))).status, 401, 'sai phiên bản');
  assert.strictEqual((await me(forgeCookie('khach-g', versionH))).status, 401, 'mượn phiên bản của tài khoản khác');
  assert.strictEqual((await me(forgeCookie('khach-g', await authService.getSessionVersion('khach-g')))).status, 200, 'đúng phiên bản thì vào được');
  assert.strictEqual((await me(forgeCookie('khong-ton-tai', versionH))).status, 401, 'tài khoản không tồn tại');
});

test('phiên bản phiên không lộ mật khẩu và khác nhau giữa các mật khẩu', () => {
  const a = sessionService.versionFor('salt:hash-a');
  const b = sessionService.versionFor('salt:hash-b');
  assert.notStrictEqual(a, b);
  assert(!a.includes('hash-a'));
  assert.strictEqual(a, sessionService.versionFor('salt:hash-a'), 'cùng mật khẩu thì cùng phiên bản (ổn định)');
});

(async () => {
  for (const { name, fn } of tests) {
    await fn();
    passed++;
    console.log('  ✓', name);
  }
  console.log(`\n${passed} kiểm thử bảo mật phiên đạt`);
  server.close();
})().catch(err => {
  console.error('✗', err.message);
  server.close();
  process.exitCode = 1;
});
