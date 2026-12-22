// Lượt phân tích trên trang admin: cộng đúng theo ngày Việt Nam, lấy đủ mọi trang của Supabase, chỉ admin xem được.
const assert = require('assert');
const path = require('path');
process.env.PORT = '39223';
process.env.SESSION_SECRET = 'khoa-kiem-thu-luot-phan-tich-0123456789-abcdef';
const at = p => path.join(__dirname, '..', 'backend', p);
const { CONFIG } = require(at('config.js'));
CONFIG.supabaseUrl = 'https://gia-lap.test';
CONFIG.supabaseServiceRoleKey = 'khoa-gia';
CONFIG.adminPlanKey = '';
const repository = require(at('repositories/authRepository.js'));
const sessionService = require(at('services/sessionService.js'));
const authService = require(at('services/authService.js'));
const quota = require(at('services/signalQuotaService.js'));
const { server } = require(at('server.js'));

(async () => {
  const row = (email, usageDate, count, lastUsedAt = null) => ({ email, usageDate, count, lastUsedAt });
  const s = quota._summarizeUsage([
    row('A@x', '2026-12-22', 3, '2026-12-22T03:00:00Z'),
    row('a@x', '2026-12-16', 2, '2026-12-16T03:00:00Z'),   // ngày thứ 7, vẫn trong 7 ngày
    row('a@x', '2026-12-15', 4),                            // ngoài 7 ngày
    row('a@x', '2026-11-23', 5),                            // ngày thứ 30
    row('a@x', '2026-11-22', 7),                            // ngoài 30 ngày
    row('b@x', '2026-12-22', 0),
  ], '2026-12-22');
  const a = s.users['a@x'];
  assert.deepStrictEqual([a.today, a.week, a.month, a.total, a.activeDays], [3, 5, 14, 21, 4]);
  assert.strictEqual(a.lastUsedAt, '2026-12-22T03:00:00Z');
  assert.strictEqual(s.days.length, 14); assert.strictEqual(s.days[0], '2026-12-09'); assert.strictEqual(s.days[13], '2026-12-22');
  assert.strictEqual(a.daily[13], 3); assert.strictEqual(a.daily[7], 2); assert.strictEqual(a.daily[6], 4);
  assert.strictEqual(s.users['b@x'], undefined);
  console.log('ok - cộng đúng hôm nay, 7 ngày, 30 ngày, tổng');

  const realFetch = global.fetch;
  const db = Array.from({ length: 2300 }, (_, i) => ({ email: 'khach' + (i % 23), usage_date: '2026-01-01', count: 1, last_used_at: null }));
  let broken = false;
  global.fetch = async (url, opts) => {
    if (!String(url).startsWith('https://gia-lap.test')) return realFetch(url, opts);
    if (broken) return { ok: false, text: async () => 'hong' };
    const q = new URL(url).searchParams; const from = Number(q.get('offset'));
    // máy chủ có thể trả ít hơn số xin (giới hạn 500 dòng): vẫn phải lấy đủ
    return { ok: true, text: async () => JSON.stringify(db.slice(from, from + Math.min(500, Number(q.get('limit'))))) };
  };
  const all = await quota.getUsageOverview();
  assert.strictEqual(Object.values(all.users).reduce((n, u) => n + u.total, 0), 2300);
  console.log('ok - lấy đủ mọi trang');

  const users = {
    admin: { id: '1', name: 'Admin', email: 'admin', role: 'admin', plan: 'VIP', passwordHash: 'x' },
    khach: { id: '2', name: 'Khách', email: 'khach', role: 'user', plan: 'VIP', passwordHash: 'x' },
  };
  repository.getUserByEmail = async e => users[e] || null;
  let who = null;
  authService.getSessionUser = async () => who;
  sessionService.getSession = () => null;
  if (!server.listening) await new Promise(r => server.once('listening', r));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/auth/admin/usage';
  assert.strictEqual((await realFetch(url)).status, 403);
  who = users.khach; assert.strictEqual((await realFetch(url)).status, 403);
  who = users.admin; const res = await realFetch(url); assert.strictEqual(res.status, 200);
  assert.strictEqual((await res.json()).data.users.khach0.total, 100);
  broken = true; assert.ok((await realFetch(url)).status >= 400);
  console.log('ok - chỉ admin xem được');
  process.exit(0);
})().catch(err => { console.error(err); process.exit(1); });
