// Nến đủ sau cuối tuần, thiếu nến thì đứng ngoài (không đưa mức giá ước lượng, không trừ lượt). Không gọi mạng.
const assert = require('assert');
const http = require('http');
const path = require('path');
process.env.PORT = '39223'; // server.js tự mở cổng khi được nạp; đặt trước khi config.js đọc
const at = p => require(path.join(__dirname, '..', 'backend', p));

const MONDAY = Date.parse('2026-12-14T01:03:00Z'); // 08:03 sáng thứ Hai giờ Việt Nam
const MS = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '4h': 144e5, '1d': 864e5, '1w': 6048e5 };

// Binance giả: hợp đồng giao dịch 24/7, tôn trọng limit (tối đa 1500) và endTime.
let calls = [];
let historyBars = Infinity; // giới hạn lịch sử sàn có, để dựng cảnh thiếu dữ liệu
let clock = MONDAY;
global.fetch = async url => {
  const u = new URL(url);
  const interval = u.searchParams.get('interval');
  const ms = MS[interval];
  const limit = Math.min(Number(u.searchParams.get('limit')), 1500);
  const end = Number(u.searchParams.get('endTime') || clock);
  calls.push({ interval, limit, older: u.searchParams.has('endTime') });
  const last = Math.floor(end / ms) * ms;
  const oldest = Math.floor(clock / ms) * ms - (historyBars - 1) * ms;
  const rows = [];
  for (let t = last - (limit - 1) * ms; t <= last; t += ms) {
    if (t < oldest) continue;
    const k = Math.floor(t / ms);
    const o = 3700 + Math.sin(k / 9) * 8; const c = 3700 + Math.sin((k + 1) / 9) * 8;
    rows.push([t, String(o), String(Math.max(o, c) + 1), String(Math.min(o, c) - 1), String(c), '100', t + ms - 1, '0', 1, '55']);
  }
  return { ok: true, status: 200, json: async () => rows };
};

const marketService = at('services/marketService.js');
const feedService = at('services/feedService.js');
marketService.getTicker24h = async () => ({ symbol: 'XAUUSD', price: 3736, open: 3730, high: 3740, low: 3720, change: 0.1, volume: 1 });
feedService.getCalendar = async () => ({ events: [] });
const P = at('services/proAnalysis.js');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('sáng thứ Hai: M1 và M5 lùi đủ nến qua cuối tuần, không lấy nến lúc vàng nghỉ', async () => {
  for (const tf of ['1m', '5m']) {
    calls = [];
    const d = await P.analyze({ symbol: 'XAUUSD', timeframe: tf, nowMs: MONDAY });
    assert.strictEqual(d.timeframe, tf);
    assert(calls.some(c => c.older && c.interval === tf), `${tf} phải tải thêm trang cũ`);
    const plan = await P.planFor({ symbol: 'XAUUSD', timeframe: tf, direction: 'BUY', nowMs: MONDAY });
    assert(plan.setup.stopLoss < plan.setup.entry && plan.setup.entry < plan.setup.takeProfit[0]);
  }
});

test('khung đã đủ nến (H1) không phải tải thêm trang cũ', async () => {
  calls = [];
  await P.analyze({ symbol: 'XAUUSD', timeframe: '1h', nowMs: MONDAY });
  assert(!calls.some(c => c.older && c.interval === '1h'), JSON.stringify(calls));
});

test('sàn không đủ lịch sử: báo rõ khung và số nến, không dựng kế hoạch', async () => {
  historyBars = 120;
  clock = MONDAY + 4 * 3600e3; // mốc khác để không dùng bản nhớ tạm
  await assert.rejects(P.analyze({ symbol: 'XAUUSD', timeframe: '15m', nowMs: clock }), /Chưa đủ dữ liệu nến M15 để phân tích \(có \d+\/210 nến\)/);
  await assert.rejects(P.planFor({ symbol: 'XAUUSD', timeframe: '30m', direction: 'BUY', nowMs: clock }), /M30/);
  historyBars = Infinity; clock = MONDAY;
});

// ---- nút "Phân tích": chỉ báo có hướng nhưng không dựng được mốc giá ----
const tv = at('repositories/tradingViewRepository.js');
tv.getTechnicals = async () => ({ data: [{ s: 'OANDA:XAUUSD', d: ['XAUUSD', 3736, 0.4, 0.6, 0.7, 0.5, 60, 55, 4, 2, 3730, 3720, 3700, 30, 60, 55, 80, 5, 6] }] });
const ai = at('services/aiService.js');

test('thiếu nến: nút Phân tích đứng ngoài, không Entry/SL/TP ước lượng, đánh dấu dataMissing', async () => {
  const real = P.planFor;
  P.planFor = async () => { throw new Error('Chưa đủ dữ liệu nến M5 để phân tích (có 36/210 nến).'); };
  try {
    const r = await ai.analyzeSignal({ symbol: 'XAUUSD', timeframe: '5m' });
    assert.strictEqual(r.direction, 'WAIT');
    assert.strictEqual(r.dataMissing, true);
    for (const k of ['entry', 'stopLoss', 'takeProfit1', 'takeProfit2', 'takeProfit3', 'confidence']) assert.strictEqual(r[k], null, k);
    assert(/36\/210/.test(r.conclusion) && /không bị trừ/.test(r.conclusion));
  } finally { P.planFor = real; }
});

test('POST /api/ai/signal: thiếu dữ liệu thì không trừ lượt, có lệnh thì trừ đúng 1', async () => {
  const repo = at('repositories/authRepository.js');
  const store = new Map();
  repo.getUserByEmail = async e => store.get(String(e).toLowerCase()) || null;
  repo.saveUser = async (e, u) => { store.set(String(e).toLowerCase(), { ...u }); return u; };
  const { CONFIG } = at('config.js');
  CONFIG.supabaseUrl = ''; CONFIG.supabaseServiceRoleKey = '';
  const quota = at('services/signalQuotaService.js');
  let recorded = 0;
  quota.assertCanAnalyze = async () => ({});
  quota.recordUsage = async () => { recorded++; return {}; };
  quota.getUsageStatus = async () => ({ remaining: 5 });
  await at('services/authService.js').createUser({ name: 'K', email: 'khach-nen', plan: 'Free', password: 'Mat-khau-dai-de-thu-1' });
  let missing = true;
  ai.analyzeSignal = async () => (missing ? { direction: 'WAIT', dataMissing: true } : { direction: 'BUY' });
  const { server } = at('server.js');
  if (!server.listening) await new Promise(resolve => server.once('listening', resolve));
  const req = (p, body, cookie) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: 39223, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) } }, res => {
      let raw = ''; res.on('data', c => { raw += c; }); res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(raw || '{}'), cookie: ((res.headers['set-cookie'] || [])[0] || '').split(';')[0] }));
    });
    r.on('error', reject); r.write(JSON.stringify(body)); r.end();
  });
  try {
    const { cookie } = await req('/api/auth/login', { user: 'khach-nen', password: 'Mat-khau-dai-de-thu-1' });
    const a = await req('/api/ai/signal', { symbol: 'XAUUSD', timeframe: '5m' }, cookie);
    assert.strictEqual(a.status, 200);
    assert.strictEqual(a.data.data.usage.remaining, 5);
    assert.strictEqual(recorded, 0);
    missing = false;
    await req('/api/ai/signal', { symbol: 'XAUUSD', timeframe: '5m' }, cookie);
    assert.strictEqual(recorded, 1);
  } finally { server.close(); }
});

(async () => {
  let passed = 0;
  for (const { name, fn } of tests) { await fn(); passed++; console.log('  ✓', name); }
  console.log(`\n${passed} kiểm thử lịch sử nến đạt`);
})().catch(err => { console.error('✗', err.stack || err.message); process.exitCode = 1; });
