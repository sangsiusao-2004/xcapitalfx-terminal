// Kiểm thử lịch kinh tế (gộp Forex Factory + Myfxbook, lưu số thực tế), radar tin tức và trợ lý phân tích.
// Không gọi mạng thật: fetch được thay bằng dữ liệu mẫu.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'xc-feed-'));
process.env.CALENDAR_ARCHIVE_FILE = path.join(TMP, 'calendar-actuals.json');
// đặt trước khi nạp bất kỳ module backend nào (config đọc biến môi trường lúc nạp)
process.env.PORT = '39221';
process.env.SESSION_SECRET = 'kiem-thu-tro-ly-0123456789abcdef0123456789';

const FEED = path.join(__dirname, '..', 'backend', 'services', 'feedService.js');
const freshFeed = () => { delete require.cache[require.resolve(FEED)]; return require(FEED); };

const iso = (d, h, m = 0) => new Date(Date.UTC(2026, 11, d, h, m)).toISOString();
const rssDate = (d, h, m = 0) => new Date(Date.UTC(2026, 11, d, h, m)).toUTCString().replace(':00 GMT', ' GMT');
const mfxItem = (title, date, impact, prev, cons, act) => `<item><title>${title}</title><link>https://x</link><pubDate>${date}</pubDate><description>
&#60;table&#62;&#60;tr&#62;&#60;td&#62;-1 seconds&#60;/td&#62;&#60;td&#62;&#60;span class=&#34;sprite sprite-common sprite-${impact}-impact&#34;&#62;&#60;/span&#62;&#60;/td&#62;&#60;td&#62;${prev}&#60;/td&#62;&#60;td&#62;${cons}&#60;/td&#62;&#60;td&#62;${act}&#60;/td&#62;&#60;/tr&#62;&#60;/table&#62;
</description></item>`;

const FF = [
  { title: 'CPI m/m', country: 'USD', date: iso(9, 13, 30), impact: 'High', forecast: '0.2%', previous: '0.3%' },
  { title: 'FOMC Statement', country: 'USD', date: iso(9, 19), impact: 'High', forecast: '', previous: '' },
  { title: 'Unemployment Claims', country: 'USD', date: iso(10, 13, 30), impact: 'High', forecast: '191K', previous: '181K' },
  { title: 'Retail Sales m/m', country: 'USD', date: iso(11, 13, 30), impact: 'High', forecast: '0.4%', previous: '0.1%' },
];
let mfxXml = '';
function mockFetch() {
  global.fetch = async url => {
    const u = String(url);
    const body = u.includes('faireconomy') ? JSON.stringify(FF) : u.includes('myfxbook') ? `<rss><channel>${mfxXml}</channel></rss>` : '';
    return { ok: true, status: 200, text: async () => body };
  };
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ---------------------------------------------------------------- LỊCH
test('Myfxbook: đọc đủ số thực tế/dự báo/kỳ trước, đổi tên nước → mã tiền tệ, bỏ nước ngoài phạm vi', () => {
  const f = freshFeed();
  const xml = mfxItem('United States Inflation Rate MoM', rssDate(10, 13, 30), 'high', '0.4%', '-0.1%', '0.3%')
    + mfxItem('Iraq Anniversary of Victory', rssDate(10, 0), 'low', '', '', '')
    + mfxItem('Euro Area Eurogroup Meeting', rssDate(10, 9), 'medium', '', '', '');
  const ev = f._parseMyfxbook(`<rss>${xml}</rss>`);
  assert.strictEqual(ev.length, 2, 'Iraq phải bị loại');
  assert.deepStrictEqual(
    { title: ev[0].title, country: ev[0].country, impact: ev[0].impact, prev: ev[0].previous, cons: ev[0].forecast, act: ev[0].actual },
    { title: 'Inflation Rate MoM', country: 'USD', impact: 'High', prev: '0.4%', cons: '-0.1%', act: '0.3%' });
  assert.strictEqual(ev[1].country, 'EUR');
});

test('thiên hướng: lạm phát cao hơn dự báo → vàng GIẢM; trợ cấp thất nghiệp cao hơn → vàng TĂNG; số có ký hiệu $ vẫn đọc được', () => {
  const f = freshFeed();
  assert.strictEqual(f._eventBias({ country: 'USD', title: 'Inflation Rate MoM', actual: '0.3%', forecast: '-0.1%' }).xau, 'Giảm');
  assert.strictEqual(f._eventBias({ country: 'USD', title: 'Initial Jobless Claims', actual: '220.0K', forecast: '191.0K' }).xau, 'Tăng');
  assert.strictEqual(f._eventBias({ country: 'USD', title: 'Monthly Budget Statement', actual: '$-300.0B', forecast: '$-257.5B' }).xau, 'Tăng');
  assert.strictEqual(f._eventBias({ country: 'EUR', title: 'CPI', actual: '3%', forecast: '2%' }).xau, 'Chưa xác định');
});

test('gộp lịch: ngày có Myfxbook dùng Myfxbook (có số thực tế), ngày khác giữ Forex Factory, không trùng lặp', () => {
  const f = freshFeed();
  const mfx = f._parseMyfxbook(`<rss>${mfxItem('United States Initial Jobless Claims', rssDate(10, 13, 30), 'high', '181.0K', '191.0K', '230.0K')}</rss>`);
  const merged = f._mergeCalendar(FF.map(e => ({ ...e, actual: '' })), mfx, []);
  const day10 = merged.filter(e => e.date.startsWith('2026-12-10'));
  assert.strictEqual(day10.length, 1);
  assert.strictEqual(day10[0].source, 'Myfxbook');
  assert.strictEqual(day10[0].actual, '230.0K');
  assert.strictEqual(day10[0].bias.xau, 'Tăng');
  assert.strictEqual(merged.filter(e => e.date.startsWith('2026-12-09')).length, 2, 'ngày 9 vẫn từ Forex Factory');
  assert.strictEqual(merged.filter(e => e.date.startsWith('2026-12-11')).length, 1);
});

test('lưu số thực tế: hôm sau Myfxbook không còn tin hôm trước nhưng lịch vẫn giữ số thực tế đã thấy', async () => {
  // kho chỉ giữ 10 ngày: cố định "hôm nay" để test không tự hỏng theo thời gian
  const realNow = Date.now;
  Date.now = () => Date.UTC(2026, 11, 11, 15);
  try { await archiveKeepsActual(); } finally { Date.now = realNow; }
});

async function archiveKeepsActual() {
  mockFetch();
  mfxXml = mfxItem('United States Initial Jobless Claims', rssDate(10, 13, 30), 'high', '181.0K', '191.0K', '230.0K');
  let cal = await freshFeed().getCalendar();
  assert(fs.existsSync(process.env.CALENDAR_ARCHIVE_FILE), 'phải ghi kho số thực tế');
  // hôm sau: Myfxbook chỉ còn tin ngày 11, máy chủ khởi động lại (mất cache trong bộ nhớ)
  mfxXml = mfxItem('United States Retail Sales MoM', rssDate(11, 13, 30), 'high', '0.1%', '0.4%', '');
  cal = await freshFeed().getCalendar();
  const claims = cal.events.find(e => e.title === 'Initial Jobless Claims');
  assert(claims, 'tin ngày 10 vẫn còn');
  assert.strictEqual(claims.actual, '230.0K');
  assert(cal.withActual >= 1);
  assert(/Myfxbook/.test(cal.source) && /Forex Factory/.test(cal.source));
}

test('khử trùng lịch: lệch 1 phút và trùng hệt thì gộp; khác kỳ hoặc khác tiền tệ thì giữ', () => {
  const f = freshFeed();
  const ev = (date, title, extra = {}) => ({ date, title, country: 'USD', impact: 'Low', forecast: '', previous: '', actual: '', ...extra });
  const run = list => f._mergeCalendar([], list, []).length;
  const day = m => new Date(Date.now() - 3600000 + m * 60000).toISOString();
  assert.strictEqual(run([ev(day(0), 'ANZ Business Confidence', { country: 'NZD', previous: '64' }), ev(day(1), 'ANZ Business Confidence', { country: 'NZD', previous: '64', actual: '60' })]), 1);
  const merged = f._mergeCalendar([], [ev(day(0), 'ADP Employment Change', { actual: '40K' }), ev(day(5), 'adp employment change')], []);
  assert.strictEqual(merged.length, 1);
  assert.strictEqual(merged[0].actual, '40K', 'giữ bản có số thực tế');
  assert.strictEqual(run([ev(day(0), 'NIESR GDP Tracker', { previous: '0.1%' }), ev(day(5), 'NIESR GDP Tracker', { previous: '0.3%' })]), 2, 'kỳ trước khác nhau → hai kỳ công bố');
  assert.strictEqual(run([ev(day(0), 'CPI YoY'), ev(day(40), 'CPI YoY')]), 2, 'cách nhau quá 15 phút');
  assert.strictEqual(run([ev(day(0), 'CPI YoY'), ev(day(0), 'CPI YoY', { country: 'EUR' })]), 2);
});

test('một nguồn lịch lỗi: vẫn trả dữ liệu nguồn còn lại, đánh dấu stale', async () => {
  global.fetch = async url => (String(url).includes('myfxbook')
    ? { ok: false, status: 503, text: async () => '' }
    : { ok: true, status: 200, text: async () => JSON.stringify(FF) });
  const cal = await freshFeed().getCalendar();
  assert(cal.events.length >= FF.length);
  assert.strictEqual(cal.stale, true);
});

test('Myfxbook lỗi sau khi đã chạy tốt: vẫn đủ lịch từ bản cũ, có cờ báo, không hỏi dồn nguồn đang lỗi', async () => {
  const realNow = Date.now;
  let clock = Date.UTC(2026, 11, 10, 15);
  Date.now = () => clock;
  try {
    mockFetch();
    mfxXml = mfxItem('United States Initial Jobless Claims', rssDate(10, 13, 30), 'high', '181.0K', '191.0K', '230.0K');
    const f = freshFeed();
    assert.strictEqual((await f.getCalendar()).actualsDown, undefined);
    const good = global.fetch;
    let asked = 0;
    global.fetch = async url => { if (!String(url).includes('myfxbook')) return good(url); asked++; return { ok: false, status: 503 }; };
    clock += 4 * 60000;
    const cal = await f.getCalendar();
    assert.strictEqual(cal.actualsDown, true); assert.strictEqual(cal.stale, true);
    assert.strictEqual(cal.events.find(e => e.title === 'Initial Jobless Claims').actual, '230.0K');
    await f.getCalendar(); assert.strictEqual(asked, 1, 'trong một phút không hỏi lại');
    global.fetch = good; clock += 61000;
    assert.strictEqual((await f.getCalendar()).actualsDown, undefined, 'nguồn sống lại thì hết báo');
  } finally { Date.now = realNow; }
});

test('bỏ dòng Sentiment; đấu thầu tín phiếu và tin mức thấp không kéo thiên hướng chung', () => {
  const f = freshFeed();
  const xml = mfxItem('Australia Myfxbook AUDUSD Sentiment', rssDate(9, 8), 'low', '', '', '82.0%')
    + mfxItem('United States Chicago Fed National Activity Index', rssDate(9, 13, 30), 'medium', '0.0', '0.2', '-0.15')
    + mfxItem('United States 3-Month Bill Auction', rssDate(9, 16, 30), 'high', '4.28%', '4.2087%', '4.345%')
    + mfxItem('United States Redbook YoY', rssDate(9, 14), 'low', '9.8', '9.0', '9.9');
  const ev = f._mergeCalendar(FF, f._parseMyfxbook(`<rss>${xml}</rss>`), []);
  assert(!ev.some(e => /sentiment/i.test(e.title)));
  assert.strictEqual(ev.find(e => /Auction/.test(e.title)).bias.xau, 'Chưa xác định');
  assert.strictEqual(f._summarizeBias(ev, 'xau'), 'Tăng', 'chỉ còn Chicago Fed (mức trung bình) quyết định');
});

test('hai nguồn lệch ngày: một dòng, ghi rõ ngày của nguồn kia; khác số kỳ trước thì không gộp', () => {
  const f = freshFeed();
  const claims = prev => f._parseMyfxbook(`<rss>${mfxItem('United States Initial Jobless Claims', rssDate(9, 13, 30), 'high', prev, '191.0K', '')}</rss>`);
  const one = f._mergeCalendar(FF.map(e => ({ ...e, source: 'Forex Factory' })), claims('181.0K'), []).filter(e => /claims/i.test(e.title));
  assert.strictEqual(one.length, 1);
  assert.strictEqual(one[0].date, iso(9, 13, 30));
  assert.deepStrictEqual(one[0].otherDate, { source: 'Forex Factory', date: iso(10, 13, 30) });
  assert.strictEqual(f._mergeCalendar(FF, claims('199.0K'), []).filter(e => /claims/i.test(e.title)).length, 2);
});

// ---------------------------------------------------------------- TIN TỨC
test('chấm tiêu đề theo đúng tài sản (tiêu đề thật)', () => {
  const f = freshFeed();
  const cases = [
    ['Spot gold slips below $3,800 after Fed rate hike, signals of more tightening', 'XAUUSD', 'Tiêu cực'],
    ['Gold (XAU/USD) Price Forecast: Bullish Momentum Targets Key Resistance', 'XAUUSD', 'Tích cực'],
    ['Gold hits record high as Fed signals rate cuts', 'XAUUSD', 'Tích cực'],
    ['Bitcoin Fails To Hold $50,000: Speculative Long Positioning In BTC Futures Near Record', 'BTCUSDT', 'Tiêu cực'],
    ['As Bitcoin Cracks $50,000 Long Positions Approach Record Highs', 'BTCUSDT', 'Tích cực'],
    ['Oil little changed, growth in supply exerts downward pressure', 'USOIL', 'Tiêu cực'],
    ['Gold price in India: Rates on December 10', 'XAUUSD', 'Trung tính'],
  ];
  for (const [title, sym, tone] of cases) assert.strictEqual(f._assessHeadline(title, sym).tone, tone, title);
});

test('gộp tin: loại tin trùng giữa các nguồn, bỏ tin quá cũ, thông cáo Fed giữ lâu hơn, mới nhất lên đầu', () => {
  const f = freshFeed();
  const now = Date.UTC(2026, 11, 10, 8);
  const h = n => new Date(now - n * 3600000).toISOString();
  const items = f._combineNews('XAUUSD', [
    [{ title: 'Gold falls from 3-week high as markets assess Fed decision', source: 'Reuters', publishedAt: h(2) },
      { title: 'Gold falls from 3-week high as markets assess Fed decision', source: 'CNBC', publishedAt: h(1) },
      { title: 'Old gold story', source: 'X', publishedAt: h(24 * 5) }],
    [{ title: 'Federal Reserve issues FOMC statement', source: 'Federal Reserve (chính thức)', publishedAt: h(24 * 6), official: true }],
    [{ title: 'Gold rises on safe-haven demand', source: 'Investing.com', publishedAt: h(0.5) }],
  ], now);
  assert.strictEqual(items.filter(i => /3-week high/.test(i.title)).length, 1, 'tin trùng chỉ giữ 1');
  assert(!items.some(i => i.title === 'Old gold story'), 'tin 5 ngày trước bị bỏ');
  assert(items.some(i => i.official), 'thông cáo Fed 6 ngày vẫn giữ');
  assert.strictEqual(items[0].title, 'Gold rises on safe-haven demand');
});

// ---------------------------------------------------------------- TRỢ LÝ
const A = require(path.join(__dirname, '..', 'backend', 'services', 'assistantService.js'));

test('nhận đúng ý định với nhiều cách hỏi (có dấu, không dấu)', () => {
  const cases = {
    'Tóm tắt cấu trúc thị trường hiện tại': 'structure', 'xu huong vang the nao': 'structure',
    'Đưa ra kịch bản Long/Short với vùng giá cụ thể': 'scenario', 'giờ có nên mua không': 'scenario',
    'Khi nào nên đứng ngoài thị trường?': 'standAside', 'tối nay CPI ra thì sao': 'calendar', 'fed họp khi nào': 'calendar',
    'tin tức vàng hôm nay': 'news', 'giá vàng bao nhiêu': 'price', 'vốn 1000 usd sl 50 pip': 'lot',
    'có 500$ đánh bao nhiêu lot': 'lot', '100 pip là bao nhiêu': 'pip', 'bot có chính xác không': 'winrate',
    'nên scalp hay hold': 'timeframe', 'làm sao nâng cấp vip': 'account', 'hôm qua tôi thua 5 lệnh liền': 'psychology',
    'có nên bắt đáy ở 3700 không': 'level', 'chào bạn': 'greeting', 'hướng dẫn sử dụng': 'howto',
    'bạn có biết nấu phở không': null,
  };
  for (const [q, want] of Object.entries(cases)) assert.strictEqual(A.detectIntent(q), want, q);
});

test('tính lot đúng công thức XAUUSD (1 lot = 100 oz)', () => {
  const ans = A._answers.lot({ signal: null }, 'vốn 2000, risk 1%, sl 100 pip');
  assert(/0\.020 lot/.test(ans), ans);           // 20 USD / (10 USD × 100) = 0.02
  const ans2 = A._answers.lot({ signal: null }, 'tài khoản 5k rủi ro 2% dừng lỗ 15');
  assert(/0\.067 lot/.test(ans2), ans2);         // 100 / (15 × 100)
  const tiny = A._answers.lot({ signal: null }, 'vốn 50, risk 1%, sl 200 pip');
  assert(/nhỏ hơn 0\.01 lot/.test(tiny), 'vốn quá nhỏ phải cảnh báo');
});

test('câu hỏi ngoài lề: từ chối nhẹ nhàng, KHÔNG đưa số liệu thị trường, mời liên hệ hỗ trợ', async () => {
  const r = await A.answer({ question: 'bạn có biết nấu phở không', symbol: 'XAUUSD', timeframe: '1h' });
  assert.strictEqual(r.source, 'fallback');
  assert(/@VipLEVIATHANFX/.test(r.answer));
  assert(!/Giá XAUUSD/.test(r.answer));
});

test('câu hỏi giao dịch ngoài mẫu: trả ảnh chụp thị trường + mời liên hệ hỗ trợ', () => {
  const ctx = { symbol: 'XAUUSD', ticker: { price: 3775.5, change: -1.2 }, structure: { trend: 'Uptrend', adx: 18, rsi: 47, volatility: 'Normal' }, signal: null, calendar: null, news: null };
  const out = A._fallbackAnswer(ctx, 'vàng có bị thao túng giá không');
  assert(/3,775\.50/.test(out));
  assert(/@VipLEVIATHANFX/.test(out));
});

test('hỏi CPI: chỉ liệt kê tin CPI/lạm phát kèm cách đọc, không lẫn tin khác', () => {
  const soon = new Date(Date.now() + 3 * 3600000).toISOString();
  const ev = (title) => ({ title, country: 'USD', impact: 'High', date: soon, forecast: '0.2%', previous: '0.3%', actual: '', bias: { xau: 'Chưa xác định' } });
  const ctx = { calendar: { events: [ev('Initial Jobless Claims'), ev('Core Inflation Rate MoM'), ev('CPI')], bias: { xau: 'Chưa xác định' } } };
  const out = A._answers.calendar(ctx, 'tối nay CPI ra thì sao');
  assert(/Core Inflation Rate MoM/.test(out) && /— CPI/.test(out));
  assert(!/Jobless/.test(out));
  assert(/vàng thường GIẢM/.test(out));
});

test('hỏi mức giá: mức nằm dưới đáy kênh thì cảnh báo bắt đáy là đánh ngược', () => {
  const ctx = { ticker: { price: 3775 }, signal: { price: 3775, watch: { low: 3718, high: 3854 } }, structure: { trend: 'Uptrend' } };
  const out = A._answers.level(ctx, 'có nên bắt đáy ở 3700 không');
  assert(/DƯỚI đáy kênh/.test(out), out);
  assert(/750 pip/.test(out));
});

// ---------------------------------------------------------------- máy chủ
test('POST /api/ai/chat: không trừ lượt phân tích tín hiệu, không phiên thì 401', async () => {
  const http = require('http');
  const repo = require(path.join(__dirname, '..', 'backend', 'repositories', 'authRepository.js'));
  const store = new Map();
  repo.getUserByEmail = async e => store.get(String(e).toLowerCase()) || null;
  repo.saveUser = async (e, u) => { store.set(String(e).toLowerCase(), { ...u }); return u; };
  const { CONFIG } = require(path.join(__dirname, '..', 'backend', 'config.js'));
  CONFIG.supabaseUrl = ''; CONFIG.supabaseServiceRoleKey = '';
  const quota = require(path.join(__dirname, '..', 'backend', 'services', 'signalQuotaService.js'));
  let recorded = 0;
  quota.recordUsage = async () => { recorded++; return {}; };
  quota.assertCanAnalyze = async () => { throw new Error('không được gọi kiểm tra lượt'); };
  const auth = require(path.join(__dirname, '..', 'backend', 'services', 'authService.js'));
  await auth.createUser({ name: 'K', email: 'khach-chat', plan: 'Free', password: 'Mat-khau-dai-de-thu-1' });
  const { server } = require(path.join(__dirname, '..', 'backend', 'server.js'));
  const req = (p, body, cookie) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: 39221, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) } }, res => {
      let raw = ''; res.on('data', c => { raw += c; }); res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(raw || '{}'), cookie: ((res.headers['set-cookie'] || [])[0] || '').split(';')[0] }));
    });
    r.on('error', reject); r.write(JSON.stringify(body)); r.end();
  });
  try {
    assert.strictEqual((await req('/api/ai/chat', { question: 'chào bạn' })).status, 401);
    const { cookie } = await req('/api/auth/login', { user: 'khach-chat', password: 'Mat-khau-dai-de-thu-1' });
    for (let i = 0; i < 7; i++) {
      const r = await req('/api/ai/chat', { question: 'chào bạn' }, cookie);
      assert.strictEqual(r.status, 200, `câu thứ ${i + 1} (gói Free chỉ 5 lượt tín hiệu) vẫn phải trả lời`);
      assert(/X Capital Agent/.test(r.data.data.answer));
    }
    assert.strictEqual(recorded, 0, 'không được trừ lượt');
  } finally { server.close(); }
});

(async () => {
  const realFetch = global.fetch;
  let passed = 0;
  for (const { name, fn } of tests) {
    await fn();
    passed++;
    console.log('  ✓', name);
  }
  global.fetch = realFetch;
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${passed} kiểm thử lịch, tin tức, trợ lý đạt`);
})().catch(err => {
  console.error('✗', err.message);
  process.exitCode = 1;
  setTimeout(() => process.exit(1), 50);
});
