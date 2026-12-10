// Kiểm thử giai đoạn 3: bộ điều phối 6 Agent, bỏ qua AI khi không có kế hoạch hợp lệ, ngân sách, lịch theo
// giờ đóng nến, chạy nền một lượt mỗi lúc, và API (người dùng chỉ đọc; admin mới chạy được).
// AI là bản giả trả JSON mẫu: không gọi mạng, không tốn tiền.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.PORT = '39231';
process.env.SESSION_SECRET = 'kiem-thu-doi-agent-0123456789abcdef0123456789';
process.env.AGENT_PERSIST = 'off';

const AG = p => path.join(__dirname, '..', 'backend', 'agents', p);
// Cho phép ép "cả hai kế hoạch không hợp lệ" trong một bài kiểm thử (vá trước khi orchestrator nạp levels).
const levels = require(AG('levels.js'));
const realCompute = levels.computeLevels;
let forceInvalid = false;
let forceValidBuy = false;
levels.computeLevels = args => {
  const lv = realCompute(args);
  if (forceInvalid) for (const p of Object.values(lv.plans)) { p.valid = false; p.invalidReasons = ['R:R tới TP1 chỉ 0.8 (< 1.2)']; }
  if (forceValidBuy) { lv.plans.BUY.valid = true; lv.plans.BUY.rr = [1.8, 3]; lv.plans.BUY.invalidReasons = []; }
  return lv;
};
const { runAnalysis } = require(AG('orchestrator.js'));
const { createAgentService, dueTimeframes, setAgentServiceForTests } = require(AG('index.js'));
const { loadAgentConfig } = require(AG('config.js'));
const { createUsageTracker } = require(AG('llmClient.js'));
const { createStore } = require(AG('store.js'));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'xc-agents-'));
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

function makeCandles(n, { drift = 0.6, vol = 3, seed = 11, start = 3000, step = 36e5 } = {}) {
  let s = seed; const rnd = () => (s = s * 48271 % 2147483647) / 2147483647;
  const out = []; let p = start; const t0 = Date.UTC(2026, 0, 5);
  for (let i = 0; i < n; i++) { const o = p; const c = o + drift + (rnd() - 0.5) * 2 * vol; out.push({ t: t0 + i * step, o, h: Math.max(o, c) + rnd() * vol, l: Math.min(o, c) - rnd() * vol, c }); p = c; }
  return out;
}
const fakeData = async tf => {
  const candles = makeCandles(320, { step: tf === '1h' ? 36e5 : 144e5 });
  return { timeframe: tf, price: candles[candles.length - 1].c, basis: -3, source: 'giả lập', candles, htfCandles: makeCandles(260, { step: 144e5, seed: 5 }) };
};
const fakeMacro = async () => ({ generatedAt: 'x', missing: [], dxy: { price: 104.9, changePct: -0.3 }, yields: { us10y: 4.92, us10yChangeBp: -9 }, calendar: { upcoming: [], released: [], nextHighImpactMinutes: null }, headlines: [] });

// AI giả: nhận diện Agent qua system prompt, trả JSON hợp lệ.
const ANSWERS = {
  'Bạn là Chuyên gia Phân tích Kỹ thuật': { bias_tf: 'TĂNG', bias_htf: 'TĂNG', alignment: 'ĐỒNG THUẬN', momentum: 'RSI 58', key_levels: 'hỗ trợ gần', plan_buy_technical: 'TỐT: thuận xu hướng', plan_sell_technical: 'KÉM: ngược xu hướng', summary: 'Xu hướng tăng, ADX 26.' },
  'Bạn là Chuyên gia Vĩ mô': { usd_dxy: 'DXY -0.3%', yields: 'US10Y 4.92%, -9bp', fed_policy: 'trung tính', data_surprises: 'không có', geopolitics_risk: 'thấp', event_risk: 'THẤP', event_risk_reason: 'không có tin mạnh 24 giờ', macro_bias_gold: 'TĂNG', summary: 'USD yếu, lợi suất giảm 9bp hỗ trợ vàng.' },
  'Bạn là Nhà nghiên cứu phe MUA': { thesis: 'Thuận xu hướng', evidence: ['EMA tăng, ADX 26', 'US10Y -9bp'], weaknesses: ['RSI 58 gần vùng cao'], strength: 'MẠNH' },
  'Bạn là Nhà nghiên cứu phe BÁN': { thesis: 'Ngược xu hướng', evidence: ['RSI 58', 'kháng cự gần'], weaknesses: ['khung lớn tăng'], strength: 'YẾU' },
  'Bạn là Trader trưởng': { decision: 'BUY', plan_id: 'PLAN_BUY', reasoning: 'Thuận xu hướng H1/H4, R:R 1.8.', debate_summary: 'Phe MUA mạnh hơn.', invalidation: 'Nến H1 đóng dưới SL.' },
  'Bạn là Trưởng bộ phận Quản trị Rủi ro': { final_decision: 'BUY', scored_plan: 'PLAN_BUY', downgrade_reason: null, scores: { trend_alignment: { score: 25, reason: 'H1 và H4 tăng, ADX 26' }, structure_momentum: { score: 15, reason: 'HH/HL, RSI 58' }, macro_alignment: { score: 15, reason: 'DXY -0.3%, US10Y -9bp' }, event_risk: { score: 15, reason: 'không tin mạnh trong 1440 phút' } }, risk_warnings: ['spread có thể giãn'], risk_management: 'Rủi ro 1% vốn mỗi lệnh.' },
};
function fakeTransport(log) {
  return async (tier, system) => {
    const key = Object.keys(ANSWERS).find(k => system.includes(k));
    log.push({ model: tier.model, agent: key });
    return { text: `\`\`\`json\n${JSON.stringify(ANSWERS[key])}\n\`\`\``, tokensIn: 3000, tokensOut: 500 };
  };
}
const cfgOn = () => ({ ...loadAgentConfig({ AGENTS_ENABLED: 'true', AGENT_T1_API_KEY: 'a', AGENT_T2_API_KEY: 'b', AGENT_T1_MODEL: 'cheap', AGENT_T2_MODEL: 'deep', AGENT_MONTHLY_BUDGET_USD: '8' }) });
const tracker = () => createUsageTracker(path.join(TMP, `usage-${Math.random()}.json`));

// ---------------------------------------------------------------- điều phối
test('một lượt đầy đủ: 4 lần model rẻ + 2 lần model sâu, kết quả JSON chuẩn, chi phí được tính', async () => {
  forceValidBuy = true;
  const log = [];
  const r = await runAnalysis({ timeframe: '1h', cfg: cfgOn(), tracker: tracker() }, { getCandles: fakeData, getMacro: fakeMacro, transport: fakeTransport(log) });
  forceValidBuy = false;
  assert.strictEqual(log.length, 6);
  assert.strictEqual(log.filter(x => x.model === 'cheap').length, 4);
  assert.deepStrictEqual(log.filter(x => x.model === 'deep').map(x => x.agent), ['Bạn là Trader trưởng', 'Bạn là Trưởng bộ phận Quản trị Rủi ro']);
  assert.strictEqual(r.decision, 'BUY');
  assert.strictEqual(r.symbol, 'XAUUSD'); assert.strictEqual(r.timeframe, 'H1');
  assert(Number.isFinite(r.stop_loss) && r.entry_zone && r.take_profit.length === 2);
  assert(r.confidence_score >= 60 && r.confidence_score <= 100);
  assert.strictEqual(r.meta.mode, 'agents');
  assert(r.meta.costUsd > 0);
  assert.deepStrictEqual(r.meta.warnings, []);
  assert(r.meta.steps.length >= 5);
});

test('cả hai kế hoạch không hợp lệ → WAIT ngay, KHÔNG gọi AI, chi phí 0', async () => {
  forceInvalid = true;
  const log = [];
  const r = await runAnalysis({ timeframe: '4h', cfg: cfgOn(), tracker: tracker() }, { getCandles: fakeData, getMacro: fakeMacro, transport: fakeTransport(log) });
  forceInvalid = false;
  assert.strictEqual(log.length, 0);
  assert.strictEqual(r.decision, 'WAIT');
  assert.strictEqual(r.meta.mode, 'formula-only');
  assert.strictEqual(r.meta.costUsd, 0);
  assert(r.watch_plan && r.agent_reports.risk_management.includes('Đứng ngoài'));
});

test('AI trả JSON sai thang/thiếu lý do → điểm không được công nhận → tự hạ WAIT; cảnh báo được ghi lại', async () => {
  forceValidBuy = true;
  const saved = ANSWERS['Bạn là Trưởng bộ phận Quản trị Rủi ro'];
  ANSWERS['Bạn là Trưởng bộ phận Quản trị Rủi ro'] = { ...saved, scores: { trend_alignment: { score: 25, reason: 'tốt' }, structure_momentum: { score: 99, reason: 'RSI 58' }, macro_alignment: { score: 15, reason: 'ok' }, event_risk: { score: 15, reason: 'ổn' } } };
  const r = await runAnalysis({ timeframe: '1h', cfg: cfgOn(), tracker: tracker() }, { getCandles: fakeData, getMacro: fakeMacro, transport: fakeTransport([]) });
  ANSWERS['Bạn là Trưởng bộ phận Quản trị Rủi ro'] = saved; forceValidBuy = false;
  assert.strictEqual(r.decision, 'WAIT');
  assert(r.meta.warnings.some(w => /riskJudge/.test(w)));
  assert(r.confidence_score < 60);
});

// ---------------------------------------------------------------- lịch chạy
test('lịch: chạy sau khi nến đóng 2 phút, không chạy lại cùng nến, nghỉ cuối tuần, H1 chỉ trong giờ thanh khoản', () => {
  const cfg = { timeframes: ['1h', '4h'], h1ActiveHoursUtc: [6, 21] };
  const at = (d, h, m) => Date.UTC(2026, 11, d, h, m);       // 7/12/2026 là thứ hai
  assert.deepStrictEqual(dueTimeframes(at(8, 8, 1), cfg, {}), [], 'chưa đủ 2 phút sau khi nến đóng');
  assert.deepStrictEqual(dueTimeframes(at(8, 8, 3), cfg, {}), ['1h', '4h'], '08:00 UTC: cả nến H1 và H4 vừa đóng');
  assert.deepStrictEqual(dueTimeframes(at(8, 8, 30), cfg, { '1h': at(8, 8, 0), '4h': at(8, 8, 0) }), [], 'đã chạy nến này rồi');
  assert.deepStrictEqual(dueTimeframes(at(8, 9, 3), cfg, { '1h': at(8, 8, 0), '4h': at(8, 8, 0) }), ['1h'], '09:00: chỉ H1');
  assert.deepStrictEqual(dueTimeframes(at(8, 23, 5), cfg, { '4h': at(8, 20, 0) }), [], '23:05 UTC: ngoài giờ H1, H4 chưa tới');
  assert.deepStrictEqual(dueTimeframes(at(12, 10, 5), cfg, {}), [], 'thứ bảy: vàng nghỉ');
});

// ---------------------------------------------------------------- dịch vụ chạy nền
function makeService(over = {}) {
  const log = [];
  const svc = createAgentService({
    cfg: over.cfg || cfgOn(),
    store: createStore({ dir: TMP, persist: false }),
    tracker: over.tracker || tracker(),
    deps: () => ({ getCandles: fakeData, getMacro: fakeMacro, transport: over.transport || fakeTransport(log) }),
  });
  return { svc, log };
}

test('dịch vụ: đang TẮT thì không chạy; mỗi lúc chỉ một lượt; xong thì lưu bản mới nhất', async () => {
  const off = createAgentService({ cfg: loadAgentConfig({}), store: createStore({ persist: false }), tracker: tracker(), deps: () => ({}) });
  assert.throws(() => off.startRun('1h'), /TẮT/);
  forceValidBuy = true;
  const { svc } = makeService();
  const a = svc.startRun('1h');
  const b = svc.startRun('4h');
  assert.strictEqual(b.alreadyRunning, true);
  assert.strictEqual(b.id, a.id);
  await svc.waitForJob();
  forceValidBuy = false;
  assert.strictEqual(svc.latest('1h').decision, 'BUY');
  assert.strictEqual(svc.status().history[0].ok, true);
  assert.strictEqual(svc.currentJob(), null);
});

test('vượt ngân sách: lượt chạy dừng, GIỮ NGUYÊN bản phân tích trước, lỗi hiện trong trạng thái', async () => {
  forceValidBuy = true;
  const tr = tracker();
  const { svc } = makeService({ tracker: tr });
  svc.startRun('1h'); await svc.waitForJob();
  const before = svc.latest('1h');
  tr.record('t2', { costUsd: 100, tokensIn: 0, tokensOut: 0 });   // giả lập đã tiêu hết
  svc.startRun('1h'); await svc.waitForJob();
  forceValidBuy = false;
  assert.strictEqual(svc.latest('1h'), before);
  assert(/ngân sách/.test(svc.status().history[0].error));
});

// ---------------------------------------------------------------- API
test('API: người dùng chỉ đọc bản đã lưu (401 nếu chưa đăng nhập); chỉ admin mới chạy/xem trạng thái', async () => {
  const repo = require(path.join(__dirname, '..', 'backend', 'repositories', 'authRepository.js'));
  const store = new Map();
  repo.getUserByEmail = async e => store.get(String(e).toLowerCase()) || null;
  repo.saveUser = async (e, u) => { store.set(String(e).toLowerCase(), { ...u }); return u; };
  const { CONFIG } = require(path.join(__dirname, '..', 'backend', 'config.js'));
  CONFIG.supabaseUrl = ''; CONFIG.supabaseServiceRoleKey = ''; CONFIG.adminPlanKey = '';
  const auth = require(path.join(__dirname, '..', 'backend', 'services', 'authService.js'));
  await auth.createUser({ name: 'A', email: 'admin', role: 'admin', plan: 'VIP', password: 'Admin-mat-khau-dai-1' });
  await auth.createUser({ name: 'K', email: 'khach', plan: 'Free', password: 'Khach-mat-khau-dai-1' });
  const { svc, log } = makeService();
  setAgentServiceForTests(svc);
  const { server } = require(path.join(__dirname, '..', 'backend', 'server.js'));
  const req = (method, p, body, cookie) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: 39231, path: p, method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) } }, res => {
      let raw = ''; res.on('data', c => { raw += c; }); res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(raw || '{}'), cookie: ((res.headers['set-cookie'] || [])[0] || '').split(';')[0] }));
    });
    r.on('error', reject); if (body) r.write(JSON.stringify(body)); r.end();
  });
  try {
    assert.strictEqual((await req('GET', '/api/agents/latest?tf=1h')).status, 401);
    const guest = (await req('POST', '/api/auth/login', { user: 'khach', password: 'Khach-mat-khau-dai-1' })).cookie;
    const admin = (await req('POST', '/api/auth/login', { user: 'admin', password: 'Admin-mat-khau-dai-1' })).cookie;
    const empty = await req('GET', '/api/agents/latest?tf=1h', null, guest);
    assert.strictEqual(empty.status, 200); assert.strictEqual(empty.data.data.result, null);
    assert.strictEqual((await req('POST', '/api/agents/run', { tf: '1h' }, guest)).status, 403, 'khách không được kích hoạt AI');
    assert.strictEqual((await req('GET', '/api/agents/status', null, guest)).status, 403);
    forceValidBuy = true;
    const run = await req('POST', '/api/agents/run', { tf: '1h' }, admin);
    assert.strictEqual(run.status, 202);
    await svc.waitForJob();
    forceValidBuy = false;
    const got = await req('GET', '/api/agents/latest?tf=1h', null, guest);
    assert.strictEqual(got.data.data.result.decision, 'BUY');
    assert.strictEqual(log.length, 6);
    for (let i = 0; i < 5; i++) await req('GET', '/api/agents/latest?tf=1h', null, guest);
    assert.strictEqual(log.length, 6, 'người dùng đọc nhiều lần cũng KHÔNG gọi thêm AI');
    const st = await req('GET', '/api/agents/status', null, admin);
    assert.strictEqual(st.status, 200); assert(st.data.data.budget.spentUsd > 0);
    assert.strictEqual((await req('POST', '/api/agents/run', { tf: '15m' }, admin)).status, 400);
  } finally { server.close(); }
});

(async () => {
  let passed = 0;
  for (const { name, fn } of tests) { await fn(); passed++; console.log('  ✓', name); }
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${passed} kiểm thử điều phối & API đội Agent đạt`);
})().catch(err => { console.error('✗', err.message); process.exitCode = 1; setTimeout(() => process.exit(1), 50); });
