// =========================================================
//  XCAPITAL AI TERMINAL — điều khiển giao diện
//  Thuật toán phân tích nằm ở backend (/api/ai/signal) và giữ nguyên.
// =========================================================
import { checkAuth, logout } from './auth.js';
import { getJson, postJson } from './request/apiClient.js';
import { CONFIG } from './config.js';
import { buildTicker } from './watchlist.js';
import { startQuotes } from './quotes.js';
import { createPlanChart } from './planChart.js';
import { initTrade, refreshTrade, tradeButtonHtml } from './trade.js';

checkAuth();

// ---------- hằng số ----------
const SYMBOLS = {
  XAUUSD: { name: 'Vàng', pair: 'Vàng/Dollar', short: 'XAU', digits: 2, analyzable: true, tv: { tv: 'TVC:GOLD', oanda: 'OANDA:XAUUSD', auto: 'OANDA:XAUUSD' }, feed: 'TradingView OANDA' },
  XAGUSD: { name: 'Bạc', pair: 'Bạc/Dollar', short: 'XAG', digits: 3, analyzable: false, tv: { tv: 'TVC:SILVER', oanda: 'OANDA:XAGUSD', auto: 'TVC:SILVER' }, feed: 'TradingView TVC' },
  USOIL: { name: 'Dầu WTI', pair: 'Dầu WTI/Dollar', short: 'USOIL', digits: 2, analyzable: false, tv: { tv: 'TVC:USOIL', oanda: 'OANDA:WTICOUSD', auto: 'FX:USOIL' }, feed: 'TradingView FX' },
  BTCUSDT: { name: 'Bitcoin', pair: 'Bitcoin/USDT', short: 'BTC', digits: 2, analyzable: true, tv: { tv: 'BINANCE:BTCUSDT', oanda: 'BINANCE:BTCUSDT', auto: 'BINANCE:BTCUSDT' }, feed: 'Binance' },
};
const TF_LABEL = { '1m': 'M1', '5m': 'M5', '15m': 'M15', '30m': 'M30', '1h': '1H', '4h': '4H', '1d': '1D' };
const TV_INTERVAL = { '1m': '1', '5m': '5', '15m': '15', '30m': '30', '1h': '60', '4h': '240', '1d': 'D' };
const SOURCE_FEED = { auto: 'Khớp nguồn giá', oanda: 'OANDA', tv: 'TVC' };
// Mã của nguồn giá chuẩn (trùng backend/services/marketService.js). Biểu đồ khác mã này chỉ để tham chiếu.
const QUOTE_SYMBOL = { XAUUSD: 'OANDA:XAUUSD', XAGUSD: 'TVC:SILVER', USOIL: 'FX:USOIL', BTCUSDT: 'BINANCE:BTCUSDT' };
const STATUS_TEXT = { live: 'trực tiếp', delayed: 'dữ liệu trễ', closed: 'thị trường nghỉ' };
const chartFeedText = () => {
  if (usePlanChart()) return prefs.symbol === 'XAUUSD' ? 'Nến Binance XAUUSDT · quy về giá OANDA' : 'Nến Binance BTCUSDT · cùng nguồn giá';
  const chart = SYMBOLS[prefs.symbol].tv[prefs.source];
  return chart === QUOTE_SYMBOL[prefs.symbol] ? `Biểu đồ ${chart} · cùng nguồn giá` : `Biểu đồ ${chart} · khác nguồn giá (${QUOTE_SYMBOL[prefs.symbol]}), chỉ tham chiếu`;
};
const VIEWS = ['chart', 'signals', 'structure', 'calendar', 'news', 'assistant', 'realtime', 'mt5'];
const VIEW_PATH = {
  chart: '/home/chartrealtime',
  signals: '/home/signals',
  structure: '/home/structure',
  calendar: '/home/calendar',
  news: '/home/news',
  assistant: '/home/assistant',
  realtime: '/home/realtime',
  mt5: '/home/mt5',
};
const VIEW_TITLE = {
  chart: 'Bản biểu đồ', signals: 'Bản tín hiệu', structure: 'Cấu trúc thị trường', calendar: 'Lịch kinh tế',
  news: 'Radar tin tức', assistant: 'Trợ lý phân tích', realtime: 'Cửa sổ realtime', mt5: 'Kết nối MT5',
};
const PREFS_KEY = `xc_prefs_v1:${getUser().email}`; // mỗi tài khoản một bộ cài đặt, một lịch sử lệnh
const SHARED_PREFS_KEY = 'xc_prefs_v1'; // bản cũ dùng chung cho mọi tài khoản trên trình duyệt
const HISTORY_KEY = `xc_signal_history_v2:${getUser().email}`;
const COOLDOWN_KEY = `xc_cooldown_until:${getUser().email}`;
const WELCOME_KEY = 'xc_welcome_hidden';
const SEEN_KEY = `xc_track_seen:${getUser().email}`;
const HISTORY_LIMIT = 300;
const HISTORY_DAYS = 3; // giữ hôm nay và 2 ngày trước, cũ hơn thì tự xoá
const STRUCTURE_REFRESH_MS = 60000;
const CAL_REFRESH_MS = 180000; // số thực tế vừa ra tự hiện, khỏi bấm làm mới
const PENDING_EXPIRE_MS = 10 * 60 * 1000; // sau 10 phút không khớp Entry thì lệnh bị huỷ (backend/services/aiService.js: SIGNAL_VALID_MINUTES)
const TRACK_GAP_MS = 20000; // không thấy giá lâu hơn mức này thì dò lại bằng nến 1 phút
const CATCHUP_RETRY_MS = 30000;
const TELEGRAM_URL = 'https://t.me/VipLEVIATHANFX';
const PIPE_STEP_MS = 650;
const LADDER_CYCLE_MS = 10 * 60 * 1000; // một nhịp chuỗi lệnh: 10 phút chờ khớp L1
const LADDER_LEGS = 3;

// ---------- trạng thái ----------
const prefs = loadPrefs();
const state = {
  view: 'chart',
  price: null,
  prevPrice: null,
  ticker: null,
  structure: null,
  usage: null,
  history: loadHistory(),
  scanning: false,
  card: { open: false, id: null, typer: null },
  cooldownUntil: Number(localStorage.getItem(COOLDOWN_KEY) || 0),
  calendar: null,
  calLoadedAt: 0,
  calFilter: 'all',
  calScrolled: false,
  news: null,
  chatBusy: false,
  charts: { main: '', rt: '' },
};
const user = getUser();
const $ = (sel, root = document) => root.querySelector(sel);
// Number(null) = 0 nên phải đổi giá trống thành NaN trước khi tính hay so sánh giá.
const num = v => (v === null || v === undefined || v === '' ? NaN : Number(v));
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------- tiện ích ----------
function loadPrefs() {
  const defaults = { symbol: 'XAUUSD', tf: '1h', source: 'auto', mode: 'native', balance: 1000, risk: 1, ladder: false };
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || sharedPrefs() || '{}');
    const merged = { ...defaults, ...saved };
    // Mặc định cũ 'tv' làm biểu đồ (TVC) lệch với giá (OANDA): chuyển một lần sang nguồn khớp.
    if (!saved.v && saved.source === 'tv') merged.source = 'auto';
    // Mở hoặc tải lại trang luôn vào TradingView; biểu đồ lệnh chỉ hiện khi khách bấm chọn hoặc vừa phân tích.
    if (merged.mode === 'plan') merged.mode = merged.tvMode;
    merged.v = 3;
    if (!SYMBOLS[merged.symbol]) merged.symbol = defaults.symbol;
    if (!TF_LABEL[merged.tf]) merged.tf = defaults.tf;
    if (!SOURCE_FEED[merged.source]) merged.source = defaults.source;
    if (!['native', 'hybrid'].includes(merged.mode)) merged.mode = defaults.mode;
    return merged;
  } catch {
    return defaults;
  }
}
// Cài đặt dùng chung kiểu cũ (có cả vốn và % rủi ro) chỉ chuyển sang khi chắc chắn là của người này:
// trình duyệt mới có lịch sử của đúng một tài khoản. Không chắc thì bắt đầu bằng mặc định.
function sharedPrefs() {
  const owners = Object.keys(localStorage).filter(k => k.startsWith('xc_signal_history_v2:'));
  return owners.length === 1 && owners[0] === HISTORY_KEY ? localStorage.getItem(SHARED_PREFS_KEY) : null;
}
function savePrefs() { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); }

function getUser() {
  try {
    const u = JSON.parse(sessionStorage.getItem('tx_user') || '{}');
    return { name: u.name || 'Trader', email: u.email || '', plan: u.plan || 'Free' };
  } catch {
    return { name: 'Trader', email: '', plan: 'Free' };
  }
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function fmt(value, digits) {
  const n = num(value);
  if (!Number.isFinite(n)) return '--';
  const d = digits ?? (Math.abs(n) >= 1000 ? 2 : Math.abs(n) >= 10 ? 3 : 4);
  return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}
const fmtSym = (value, sym = prefs.symbol) => fmt(value, SYMBOLS[sym]?.digits);
const timeVN = (date = new Date()) => new Date(date).toLocaleTimeString('vi-VN', { hour12: false, timeZone: 'Asia/Ho_Chi_Minh' });
const dateTimeVN = date => {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return '--';
  const p = n => String(n).padStart(2, '0');
  const local = new Date(d.toLocaleString('en-US', { timeZone: 'Asia/Ho_Chi_Minh' }));
  return `${p(local.getHours())}:${p(local.getMinutes())} ${p(local.getDate())}/${p(local.getMonth() + 1)}/${local.getFullYear()}`;
};
const dayKeyVN = date => new Date(date).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });

function toast(message, isError = false) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = message;
  el.classList.toggle('err', isError);
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 3200);
}

// Khung chờ có hình dạng gần giống nội dung sắp hiện.
const skeleton = lines => `<div class="sk" role="status" aria-label="Đang tải">${'<i></i>'.repeat(lines)}</div>`;

function bindText(key, value) {
  $$(`[data-bind-text="${key}"]`).forEach(el => { if (el.textContent !== value) el.textContent = value; });
}

// ---------- điều hướng ----------
function viewFromPath() {
  const path = location.pathname.replace(/\/+$/, '');
  return Object.keys(VIEW_PATH).find(v => VIEW_PATH[v] === path) || 'chart';
}

function setView(view, { push = true } = {}) {
  if (!VIEWS.includes(view)) view = 'chart';
  state.view = view;
  $('#content').dataset.screen = view;
  $$('[data-view-panel]').forEach(p => p.classList.toggle('active', p.dataset.viewPanel === view));
  $$('[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  document.title = `${VIEW_TITLE[view]} · X Capital AI`;
  if (push && location.pathname !== VIEW_PATH[view]) history.pushState({ view }, '', VIEW_PATH[view]);
  closeSheets();
  $('#content')?.scrollTo({ top: 0 });
  onViewShown(view);
}

function onViewShown(view) {
  if (view === 'chart') mountChart('main');
  if (view === 'realtime') { mountChart('rt'); loadStructure(); }
  if (view === 'signals') { renderHistory(); loadPro(); loadTrend(); }
  if (view === 'structure') { loadStructure(); loadTimeframeStrip(); }
  if (view === 'calendar') loadCalendar();
  if (view === 'news') loadNews();
  if (view === 'mt5') refreshTrade();
  // điện thoại: không tự đặt con trỏ, kẻo bàn phím bật lên che khung chat
  if (view === 'assistant' && window.matchMedia('(pointer: fine)').matches) setTimeout(() => $('#chat-input')?.focus(), 50);
}

// ---------- điều khiển (mã, khung, nguồn, chế độ) ----------
function syncControls() {
  $$('[data-bind="symbol"]').forEach(s => { s.value = prefs.symbol; });
  $$('[data-bind="tf"]').forEach(s => { s.value = prefs.tf; });
  $$('[data-bind="source"]').forEach(s => { s.value = prefs.source; });
  $$('[data-bind="mode"]').forEach(s => { s.value = prefs.mode; });
  bindText('symtf', `${prefs.symbol} · ${TF_LABEL[prefs.tf]}`);
  bindText('symbolName', `${prefs.symbol}`);
  bindText('feed', chartFeedText());
  bindText('pairName', SYMBOLS[prefs.symbol].pair);
  $$('[data-chart-mode]').forEach(b => {
    const planBtn = b.dataset.chartMode === 'plan';
    b.setAttribute('aria-pressed', String(planBtn === usePlanChart()));
    if (planBtn) {
      b.disabled = !SYMBOLS[prefs.symbol].analyzable;
      b.title = b.disabled ? 'Biểu đồ lệnh có cho Vàng và Bitcoin' : '';
    }
  });
  $$('[data-action="scan"]').forEach(b => {
    if (b.classList.contains('scan-btn')) b.textContent = `Quét phân tích ${prefs.symbol}`;
    else if (b.closest('.page-head')) b.textContent = `Phân tích ${prefs.symbol}`;
  });
  $('#struct-title').textContent = `Trạng thái thị trường (${prefs.symbol})`;
  updateScanButtons();
}

function onControlChange(key, value) {
  if (prefs[key] === value) return;
  if (key === 'mode' && prefs.mode !== 'plan') prefs.tvMode = prefs.mode; // nhớ kiểu TradingView để quay lại
  prefs[key] = value;
  savePrefs();
  syncControls();
  if (key === 'symbol') {
    state.price = null;
    state.prevPrice = null;
    state.ticker = null;
    state.structure = null;
    state.news = null;
    bindText('price', '--');
    bindText('updated', 'Đang kết nối...');
    showPrice();
  }
  if (key === 'symbol' || key === 'tf') {
    state.structure = null;
    loadStructure();
    if (state.view === 'structure') loadTimeframeStrip();
    if (state.view === 'news' && key === 'symbol') loadNews();
    if (state.view === 'signals' && (key === 'symbol' || key === 'tf')) loadPro(true);
    if (state.view === 'signals' && key === 'symbol') loadTrend();
  }
  renderSignalCard();
  if (key === 'symbol') closeResultCard();
  state.charts.main = '';
  state.charts.rt = '';
  if (state.view === 'chart') mountChart('main');
  if (state.view === 'realtime') mountChart('rt');
}

// ---------- biểu đồ TradingView ----------
const usePlanChart = () => prefs.mode === 'plan' && SYMBOLS[prefs.symbol].analyzable;
function chartConfigKey() { return `${prefs.symbol}|${prefs.tf}|${prefs.source}|${prefs.mode}`; }

// Thư viện biểu đồ nằm ở máy chủ TradingView: tải song song để trang hiện ngay, không phải chờ nó.
let tvLibrary = null;
function loadTradingView() {
  if (window.TradingView) return Promise.resolve();
  tvLibrary ??= new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = 'https://s3.tradingview.com/tv.js';
    el.onload = resolve;
    el.onerror = () => { tvLibrary = null; el.remove(); reject(new Error('tv.js')); };
    document.head.append(el);
  });
  return tvLibrary;
}

async function mountChart(slot) {
  const key = chartConfigKey();
  if (state.charts[slot] === key) return;
  const containerId = slot === 'main' ? 'tv-chart-main' : 'tv-chart-rt';
  const loading = $(slot === 'main' ? '#tv-loading-main' : '#tv-loading-rt');
  const container = document.getElementById(containerId);
  if (!container) return;
  if (slot === 'main') {
    const own = usePlanChart();
    container.classList.toggle('hidden', own);
    $('#plan-chart').classList.toggle('hidden', !own);
    if (own) {
      state.charts.main = key;
      container.innerHTML = ''; // gỡ khung TradingView để máy khỏi chạy hai biểu đồ
      planChart ??= createPlanChart($('#plan-chart'), { formatPrice: v => fmtSym(v), onStatus: renderPlanStatus, onBar: renderPlanBar });
      syncPlanChart();
      planChart.show({ symbol: prefs.symbol, tf: prefs.tf, digits: SYMBOLS[prefs.symbol].digits });
      return;
    }
    planChart?.hide();
  }
  try { await loadTradingView(); } catch {
    if (loading) { loading.textContent = 'Không tải được thư viện TradingView. Kiểm tra kết nối mạng rồi tải lại trang.'; loading.classList.remove('hidden'); }
    return;
  }
  // trong lúc chờ, người dùng có thể đã đổi mã/khung (lượt gọi sau sẽ lo) hoặc lượt khác đã vẽ xong
  if (key !== chartConfigKey() || state.charts[slot] === key) return;
  state.charts[slot] = key;
  container.innerHTML = '';
  loading?.classList.remove('hidden');
  if (loading) loading.textContent = 'Đang tải biểu đồ TradingView...';

  const symbol = SYMBOLS[prefs.symbol].tv[prefs.source];
  const full = slot === 'rt' || prefs.mode === 'hybrid';
  const dark = true; // cùng tông với trang, bớt chói
  const options = {
    container_id: containerId,
    width: '100%',
    height: '100%',
    symbol,
    interval: TV_INTERVAL[prefs.tf] || '60',
    timezone: 'Asia/Ho_Chi_Minh',
    theme: dark ? 'dark' : 'light',
    style: '1',
    locale: 'vi_VN',
    enable_publishing: false,
    allow_symbol_change: false,
    hide_top_toolbar: false,
    hide_legend: false,
    hide_side_toolbar: !full,
    withdateranges: true,
    save_image: true,
    details: false,
    calendar: false,
    studies: full ? ['MAExp@tv-basicstudies'] : [],
  };
  if (dark) Object.assign(options, { backgroundColor: '#0a0a0a', gridColor: 'rgba(38,50,68,0.35)', toolbar_bg: '#0a0a0a' });

  // Ẩn lớp "đang tải" khi iframe của TradingView đã sẵn sàng.
  const observer = new MutationObserver(() => {
    const frame = container.querySelector('iframe');
    if (!frame) return;
    observer.disconnect();
    frame.addEventListener('load', () => loading?.classList.add('hidden'), { once: true });
    setTimeout(() => loading?.classList.add('hidden'), 4000);
  });
  observer.observe(container, { childList: true, subtree: true });

  try {
    // eslint-disable-next-line no-new
    new window.TradingView.widget(options);
  } catch (err) {
    observer.disconnect();
    state.charts[slot] = '';
    if (loading) loading.textContent = 'Không khởi tạo được biểu đồ. Thử tải lại trang.';
  }
}

// ---------- biểu đồ lệnh (js/planChart.js) ----------
let planChart = null;

function renderPlanStatus({ loading, error, stale }) {
  const box = $('#tv-loading-main');
  box.classList.toggle('hidden', !loading && !error);
  if (loading) box.textContent = 'Đang tải biểu đồ lệnh...';
  if (error) box.innerHTML = `<div class="pc-error"><span>${esc(error)}</span><button class="btn" data-action="plan-retry" type="button">Thử lại</button></div>`;
  $('#pc-stale').textContent = stale ? `Nến chưa cập nhật từ ${timeVN(stale)}` : '';
}

function renderPlanBar(bar) {
  $('#pc-ohlc').innerHTML = bar
    ? [['Mở', bar.open], ['Cao', bar.high], ['Thấp', bar.low], ['Đóng', bar.close]].map(([k, v]) => `<span>${k} <b class="${bar.close >= bar.open ? 'up' : 'down'}">${fmtSym(v)}</b></span>`).join('')
    : '';
}

// Đổi tín hiệu gần nhất thành các mức để vẽ.
function planFromSignal(s) {
  if (!s || s.direction === 'WAIT' || !Number.isFinite(num(s.entry))) return null;
  const sec = v => Math.floor(new Date(v).getTime() / 1000);
  const dead = isPlanDead(s);
  const ended = !dead ? null : s.closedAt ? sec(s.closedAt) : s.status === 'pending' || s.status === 'expired' ? Math.min(sec(Date.now()), Math.floor(pendingDeadline(s) / 1000)) : null;
  const risk = Math.abs(num(s.entry) - num(s.stopLoss));
  return {
    id: s.id,
    dead,
    from: sec(s.createdAt),
    to: ended,
    entries: s.ladder
      ? s.ladder.legs.map((leg, i) => ({ price: num(leg.price), label: `L${i + 1}`, filled: leg.filled }))
      : [{ price: num(s.entry), label: 'Entry', filled: s.status !== 'pending' }],
    sl: num(s.stopLoss),
    tps: [s.takeProfit1, s.takeProfit2, s.takeProfit3].map(num)
      .map((price, i) => ({ price, label: `TP${i + 1}${risk > 0 ? ` · 1:${(Math.abs(price - num(s.entry)) / risk).toFixed(1)}` : ''}` }))
      .filter(t => Number.isFinite(t.price)),
  };
}

function syncPlanChart() {
  if (!planChart || !usePlanChart()) return;
  const s = latestSignal();
  const busy = state.scanning === prefs.symbol; // đang phân tích thì cất lệnh cũ, khỏi nhầm với lệnh sắp ra
  const plan = busy ? null : planFromSignal(s);
  planChart.setPlan(plan);
  const el = $('#pc-plan');
  const text = busy ? `Đang phân tích ${prefs.symbol}...`
    : !s ? 'Chưa có lệnh. Quét phân tích để vẽ Entry, SL, TP.'
    : !plan ? 'Lần phân tích gần nhất: đứng ngoài, không có lệnh để vẽ.'
      : `${s.orderType || s.direction} · ${plan.dead && s.status === 'pending' ? 'Hết hiệu lực' : (STATUS[s.status] || ['--'])[0]}${s.timeframe !== prefs.tf ? ` · lệnh khung ${TF_LABEL[s.timeframe] || s.timeframe}` : ''}`;
  if (el.textContent !== text) el.textContent = text;
  el.className = `pc-plan ${!plan || plan.dead ? '' : s.direction === 'BUY' ? 'up' : 'down'}`;
}

// ---------- giá realtime ----------
// Máy chủ đẩy giá mọi mã qua một kết nối (js/quotes.js). Đổi mã là có giá ngay, không phải hỏi lại.
const quotes = {};
const watchPrices = quotes; // dải giá, trạng thái lệnh và phần đầu trang dùng chung một bản ghi
const calmMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let feedState = { state: 'connecting', at: null, stale: [] };

function flashPrice(el, up) {
  if (calmMotion.matches || !el.offsetParent) return;
  el.animate([{ backgroundColor: up ? 'rgba(45,212,191,.28)' : 'rgba(251,113,133,.28)' }, { backgroundColor: 'transparent' }], { duration: 380, easing: 'ease-out' });
}

function onQuotes(list) {
  for (const q of list) quotes[q.symbol] = { ...q, price: Number(q.price), change: Number(q.change) };
  buildTicker(CONFIG.WATCH_SYMBOLS, watchPrices);
  feedAt = Date.now();
  for (const q of list) if (SYMBOLS[q.symbol]) settle(q.symbol);
  for (const q of list) planChart?.tick(q.symbol, Number(q.price), q.status);
  if (list.some(q => q.symbol === prefs.symbol)) showPrice();
}

function showPrice() {
  const t = quotes[prefs.symbol];
  if (!t) return;
  state.ticker = t;
  state.prevPrice = state.price;
  state.price = t.price;
  const moved = state.prevPrice !== null && state.price !== state.prevPrice;
  bindText('price', fmtSym(state.price));
  if (moved) {
    const up = state.price > state.prevPrice;
    $$('[data-bind-text="price"]').forEach(el => {
      el.classList.toggle('up', up);
      el.classList.toggle('down', !up);
      flashPrice(el, up);
    });
  }
  renderTickerSide();
  renderFeedState();
  updateResultCard();
}

// Luôn nói rõ giá đang mới hay cũ, không để số cũ trông như đang chạy.
function renderFeedState() {
  const t = quotes[prefs.symbol];
  const stale = feedState.stale.includes(prefs.symbol);
  const ok = !stale && (feedState.state === 'live' || feedState.state === 'polling');
  if (t) {
    bindText('updated', ok
      ? `${t.conversion ? 'OANDA + Binance' : t.sourceSymbol} · ${STATUS_TEXT[t.status] || t.status} · ${timeVN(feedState.at)}`
      : `${t.sourceSymbol} · giá lúc ${timeVN(t.receivedAt)}`);
  }
  $('#stream-dot')?.classList.toggle('off', !ok || t?.status !== 'live');
  const banner = $('#net-banner');
  const message = feedState.state === 'offline' ? 'Mất kết nối. Đang tự nối lại, giá đang hiện là giá cũ.'
    : stale ? `Nguồn giá ${prefs.symbol} đang chậm, giá đang hiện là giá cũ.` : '';
  if (banner && banner.textContent !== message) { banner.textContent = message; banner.hidden = !message; }
}

function renderTickerSide() {
  const t = state.ticker;
  if (!t) return;
  const change = Number(t.change);
  const ch = $('#rt-change');
  if (ch) {
    ch.textContent = Number.isFinite(change) ? `${change >= 0 ? '+' : ''}${change.toFixed(2)}% (${t.changeBasis === 'prev_close' ? 'so với đóng cửa phiên trước' : 'trong 24 giờ'})` : '--';
    ch.className = `rt-change ${change >= 0 ? 'up' : 'down'}`;
  }
  $('#rt-open').textContent = fmtSym(t.open);
  $('#rt-high').textContent = fmtSym(t.high);
  $('#rt-low').textContent = fmtSym(t.low);
  $('#rt-range').textContent = Number.isFinite(t.high - t.low) ? fmtSym(t.high - t.low) : '--';
}

// ---------- cấu trúc thị trường ----------
async function loadStructure(force = false) {
  const sym = prefs.symbol;
  const tf = prefs.tf;
  if (!force && state.structure && state.structure.symbol === sym && state.structure.interval === tf
      && Date.now() - state.structure.loadedAt < STRUCTURE_REFRESH_MS) {
    renderStructure();
    return;
  }
  try {
    const data = await getJson(`/api/market/structure?symbol=${encodeURIComponent(sym)}&interval=${encodeURIComponent(tf)}`);
    if (sym !== prefs.symbol || tf !== prefs.tf) return;
    state.structure = { ...data, loadedAt: Date.now() };
    $('#st-error').hidden = true;
  } catch (err) {
    state.structure = null;
    $('#st-error').textContent = `Không lấy được dữ liệu cấu trúc: ${err.message}`;
    $('#st-error').hidden = false;
  }
  renderStructure();
  renderSignalCard();
}

// Máy chủ trả nhãn tiếng Anh (dùng cho logic); giao diện chỉ hiện tiếng Việt.
const VI_LABEL = {
  Uptrend: 'Tăng', Downtrend: 'Giảm', Sideway: 'Đi ngang', Low: 'Thấp', Normal: 'Bình thường', High: 'Cao',
  'Volume thấp': 'Thấp', 'Volume trung bình': 'Trung bình', 'Volume cao': 'Cao',
  'High opportunity': 'Cơ hội cao', 'Moderate opportunity': 'Cơ hội vừa', 'Low opportunity': 'Cơ hội thấp',
};
const vi = label => VI_LABEL[label] || label;
const trendClass = t => (t === 'Uptrend' ? 'up' : t === 'Downtrend' ? 'down' : 'flat');

function renderStructure() {
  const s = state.structure;
  if (!s) return;
  const trendEl = $('#st-trend');
  trendEl.textContent = vi(s.trend);
  trendEl.className = `struct-val ${trendClass(s.trend)}`;
  $('#st-trend-sub').textContent = `${s.trendAtr >= 0 ? '+' : ''}${s.trendAtr} ATR so với EMA50 · ADX ${s.adx}`;
  $('#st-vol').textContent = vi(s.volatility);
  $('#st-vol-sub').textContent = s.volRatio !== null ? `${s.volRatio} lần mức kỳ vọng` : 'Không đủ dữ liệu';
  $('#st-volume').textContent = vi(s.volumeLabel);
  $('#st-volume-sub').textContent = s.volumeRatio !== null ? `${s.volumeRatio} lần trung bình (nến đang chạy)` : 'Nguồn không có volume';
  $('#st-opp').textContent = `${s.opportunity}/100`;
  $('#st-opp-bar').style.width = `${s.opportunity}%`;
  $('#struct-label').textContent = vi(s.opportunityLabel);

  // thẻ bên cửa sổ realtime
  const rt = $('#rt-trend');
  rt.textContent = vi(s.trend);
  rt.className = `struct-val ${trendClass(s.trend)}`;
  $('#rt-opp-bar').style.width = `${s.opportunity}%`;
  $('#rt-opp').textContent = `${s.opportunity}/100`;
  $('#rt-adx').textContent = Number.isFinite(s.adx) ? s.adx : '--';
  $('#rt-rsi').textContent = Number.isFinite(s.rsi) ? s.rsi : '--';
  $('#rt-vol').textContent = vi(s.volatility);
}

async function loadTimeframeStrip() {
  const strip = $('#tf-strip');
  if (!strip) return;
  const sym = prefs.symbol;
  const tfs = ['5m', '15m', '1h', '4h'];
  strip.innerHTML = tfs.map(tf => `<div class="card tf-cell"><div class="k">${TF_LABEL[tf]}</div><div class="tf-trend" style="color:var(--muted)">...</div></div>`).join('');
  const results = await Promise.allSettled(tfs.map(tf => getJson(`/api/market/structure?symbol=${sym}&interval=${tf}`)));
  if (sym !== prefs.symbol) return;
  strip.innerHTML = results.map((r, i) => {
    if (r.status !== 'fulfilled') return `<div class="card tf-cell"><div class="k">${TF_LABEL[tfs[i]]}</div><div class="tf-trend" style="color:var(--muted)">--</div></div>`;
    const s = r.value;
    return `<div class="card tf-cell"><div class="k">${TF_LABEL[tfs[i]]} · ${s.opportunity}/100</div><div class="tf-trend ${trendClass(s.trend)}">${esc(vi(s.trend))}</div><div class="struct-sub">RSI ${s.rsi} · ADX ${s.adx}</div></div>`;
  }).join('');
}

// ---------- tín hiệu ----------
function loadHistory() {
  try {
    const items = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    return Array.isArray(items) ? items.filter(i => i && i.id) : [];
  } catch {
    return [];
  }
}
function saveHistory() {
  state.history = state.history.slice(0, HISTORY_LIMIT);
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(state.history)); } catch (err) { console.warn('Không lưu được lịch sử:', err.message); }
}

function normalizeSignal(raw) {
  const direction = raw.direction || 'WAIT';
  return {
    ...raw,
    id: raw.id || `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    createdAt: raw.createdAt || new Date().toISOString(),
    symbol: raw.symbol || prefs.symbol,
    timeframe: raw.timeframe || prefs.tf,
    direction,
    status: raw.status || (direction === 'WAIT' ? 'wait' : /LIMIT|STOP/.test(raw.orderType || '') ? 'pending' : 'running'),
  };
}

function calculateRiskPlan(signal) {
  const balance = Number(prefs.balance) || 0;
  const riskPercent = Number(prefs.risk) || 0;
  const entry = num(signal.entry);
  const stopLoss = num(signal.stopLoss);
  const takeProfit1 = num(signal.takeProfit1);
  if (signal.direction === 'WAIT' || !balance || !riskPercent || !Number.isFinite(entry) || !Number.isFinite(stopLoss)) return null;
  const riskAmount = balance * riskPercent / 100;
  const stopDistance = Math.abs(entry - stopLoss);
  if (!stopDistance) return null;
  const rewardDistance = Number.isFinite(takeProfit1) ? Math.abs(takeProfit1 - entry) : 0;
  const rr = rewardDistance ? rewardDistance / stopDistance : 0;
  return { balance, riskPercent, riskAmount, stopDistance, positionSize: riskAmount / stopDistance, rr, rewardAmount1: riskAmount * rr };
}

const rrOf = s => {
  const e = num(s.entry); const sl = num(s.stopLoss); const tp = num(s.takeProfit1);
  if (![e, sl, tp].every(Number.isFinite) || e === sl) return null;
  return Math.abs(tp - e) / Math.abs(e - sl);
};
const gradeOf = s => {
  if (s.direction === 'WAIT' || s.engine === 'pro') return '--';
  const c = Number(s.confidence) || 0;
  return c >= 80 ? 'A' : c >= 70 ? 'B' : c >= 55 ? 'C' : 'D';
};
// Màu điểm chất lượng: từ 50 trở lên xanh (như chữ Buy), dưới 50 đỏ; chưa có điểm thì giữ màu thường.
const qualityClass = q => (Number.isFinite(q) ? (q >= 50 ? 'q-good' : 'q-low') : '');

function qualityHtml(s) {
  if (s.engine === 'pro') return `<div class="k">Điểm hội tụ</div><div class="quality-num">${Math.abs(Number(s.score) || 0)}<small>/100</small></div><div class="quality-grade">${esc(s.bias || '')}</div>`;
  const q = s.direction === 'WAIT' || s.confidence === null || s.confidence === undefined ? '--' : Number(s.confidence);
  return `<div class="k">Trade<br>Quality</div><div class="quality-num ${qualityClass(q)}">${q}<small>/100</small></div><div class="quality-grade">Grade ${gradeOf(s)}</div>`;
}

const STATUS = {
  pending: ['Chờ khớp', 'live'],
  running: ['Đang chạy', 'live'],
  tp1: ['Chạm TP1', 'win'],
  tp2: ['Chạm TP2', 'win'],
  tp3: ['Chạm TP3', 'win'],
  sl: ['Chạm SL', 'loss'],
  expired: ['Đã huỷ', 'muted'],
  wait: ['Đứng ngoài', 'wait'],
};

const STAT_GROUP = { tp1: 'win', tp2: 'win', tp3: 'win', sl: 'loss', expired: 'cancel', pending: 'open', running: 'open', wait: 'wait' };
const STAT_TEXT = [['win', 'win'], ['loss', 'loss'], ['cancel', 'huỷ'], ['open', 'đang mở'], ['wait', 'đứng ngoài']];
// "22 tín hiệu ( 20 win, 1 loss, 1 huỷ )"; lệnh đang mở và lần đứng ngoài chỉ ghi khi có, để cộng lại luôn đủ tổng.
function statsHtml(items) {
  const n = {};
  items.forEach(s => { const g = STAT_GROUP[s.status] || 'wait'; n[g] = (n[g] || 0) + 1; });
  const parts = STAT_TEXT.filter(([g]) => n[g] || ['win', 'loss', 'cancel'].includes(g)).map(([g, text]) => `<span class="st-${g}">${n[g] || 0} ${text}</span>`);
  return `<b>${items.length}</b> tín hiệu ( ${parts.join(', ')} )`;
}

// Tự xoá theo ngày giờ Việt Nam: luôn còn đủ trọn hôm nay và 2 ngày trước.
function pruneHistory() {
  const oldest = dayKeyVN(Date.now() - (HISTORY_DAYS - 1) * 86400000);
  const keep = state.history.filter(s => dayKeyVN(s.createdAt) >= oldest);
  if (keep.length === state.history.length) return false;
  state.history = keep;
  saveHistory();
  return true;
}

// Hạn chờ khớp: 10 phút kể từ lúc phân tích.
function pendingDeadline(item) {
  return item.ladder ? new Date(item.ladder.expiresAt).getTime() : new Date(item.createdAt).getTime() + PENDING_EXPIRE_MS;
}

// Một bước giá của một lệnh: chờ khớp → đang chạy → TP cao nhất đã chạm, hoặc SL. Trả về true nếu có thay đổi.
// Đã chạm TP rồi quay đầu về SL thì lệnh kết thúc nhưng vẫn ghi nhận TP cao nhất.
function stepSignal(item, price, at) {
  if (item.closedAt || ['wait', 'sl', 'tp3', 'expired'].includes(item.status)) return false;
  const buy = item.direction === 'BUY';
  const entry = num(item.entry);
  const sl = num(item.stopLoss);
  const when = new Date(at).toISOString();
  if (item.status === 'pending' && at >= pendingDeadline(item)) { item.status = 'expired'; return true; }
  let changed = Boolean(item.ladder) && trackLadder(item, price, at);
  if (item.status === 'pending' && !item.ladder) {
    const isLimit = /LIMIT/.test(item.orderType || '');
    const filled = buy ? (isLimit ? price <= entry : price >= entry) : (isLimit ? price >= entry : price <= entry);
    if (filled) { item.status = 'running'; item.filledAt = when; changed = true; }
  }
  if (item.status === 'pending') return changed;
  if (Number.isFinite(sl) && (buy ? price <= sl : price >= sl)) {
    if (item.status === 'running') item.status = 'sl';
    item.closedAt = when;
    return true;
  }
  const rank = { running: -1, tp1: 0, tp2: 1 }[item.status] ?? -1;
  const tps = [item.takeProfit1, item.takeProfit2, item.takeProfit3].map(num);
  for (let i = 2; i > rank; i -= 1) {
    if (!Number.isFinite(tps[i]) || (buy ? price < tps[i] : price > tps[i])) continue;
    item.status = `tp${i + 1}`;
    if (i === 2) item.closedAt = when;
    return true;
  }
  return changed;
}

function historyChanged() {
  saveHistory();
  renderHistory();
  renderSignalCard();
}

function trackHistory(sym, price, at = Date.now()) {
  if (!Number.isFinite(price)) return;
  let changed = false;
  state.history.forEach(item => { if (item.symbol === sym && stepSignal(item, price, at)) changed = true; });
  if (changed) historyChanged();
}

// Dò lại một lệnh bằng nến 1 phút cho quãng không nhìn thấy giá. bars: [giây, mở, cao, thấp, đóng].
// Một nến chạm cả SL lẫn TP thì không biết bên nào trước, nên tính SL (không ghi thắng khi chưa chắc).
function replaySignal(item, bars, from, now = Date.now()) {
  const buy = item.direction === 'BUY';
  let changed = false;
  const step = (price, at) => { if (stepSignal(item, price, at)) changed = true; };
  for (const [sec, open, high, low, close] of bars) {
    const t = sec * 1000;
    const end = Math.min(t + 59999, now);
    if (t + 60000 <= from || t > now) continue;
    if (t < from) { step(close, end); continue; } // nến dở dang: chỉ giá đóng chắc chắn nằm sau mốc
    const waiting = item.status === 'pending';
    if (waiting && pendingDeadline(item) < t + 60000) { step(open, t); step(close, end); continue; }
    step(buy ? low : high, t);
    // vừa khớp trong nến này: đỉnh/đáy phía TP có thể xảy ra trước lúc khớp nên không tính
    if (!waiting || item.status === 'pending') step(buy ? high : low, t);
    step(close, end);
  }
  return changed;
}

let feedAt = 0; // lần gần nhất máy chủ báo giá còn sống
let seen = loadSeen(); // mã → lần cuối theo dõi được giá, để biết đã bỏ lỡ quãng nào
let seenSavedAt = 0;
const catchUpAfter = {}; // mã → sớm nhất lúc nào được dò lại
function loadSeen() { try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') || {}; } catch { return {}; } }
function saveSeen() { seenSavedAt = Date.now(); try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch { /* hết chỗ lưu */ } }

const trackedFrom = item => Math.max(seen[item.symbol] || 0, new Date(item.createdAt).getTime(), item.filledAt ? new Date(item.filledAt).getTime() : 0);
const openSignals = sym => state.history.filter(s => s.symbol === sym && !s.closedAt && ['pending', 'running', 'tp1', 'tp2'].includes(s.status));

// Có giá mới thì theo dõi tiếp; vừa bỏ lỡ một quãng thì dò lại quãng đó trước. Mất kết nối thì chờ, không đoán.
function settle(sym) {
  const now = Date.now();
  if (document.hidden || now - feedAt > 10000 || feedState.stale.includes(sym) || !quotes[sym]) return;
  if (openSignals(sym).some(s => now - trackedFrom(s) > TRACK_GAP_MS)) { catchUp(sym); return; }
  seen[sym] = now;
  trackHistory(sym, quotes[sym].price, now);
}

async function catchUp(sym) {
  if (Date.now() < (catchUpAfter[sym] || 0)) return;
  catchUpAfter[sym] = Infinity;
  try {
    const minutes = (Date.now() - Math.min(...openSignals(sym).map(trackedFrom))) / 60000;
    const data = await getJson(`/api/market/candles?symbol=${sym}&interval=1m&bars=${minutes < 480 ? 500 : minutes < 1440 ? 1500 : 5000}`);
    const now = Date.now();
    const changed = openSignals(sym).filter(s => replaySignal(s, data.bars, trackedFrom(s), now)).length > 0;
    seen[sym] = now;
    saveSeen();
    catchUpAfter[sym] = 0;
    if (changed) historyChanged();
  } catch {
    catchUpAfter[sym] = Date.now() + CATCHUP_RETRY_MS;
  }
}

// Mỗi giây: huỷ lệnh quá 10 phút kể cả khi giá đứng yên, và xoá lịch sử quá hạn.
let historyDay = '';
function settleAll() {
  new Set(state.history.map(s => s.symbol)).forEach(settle);
  if (Date.now() - seenSavedAt > 5000) saveSeen();
  const day = dayKeyVN(new Date());
  if (day !== historyDay) { historyDay = day; pruneHistory(); renderHistory(); renderSignalCard(); }
}

// ---------- chuỗi lệnh (L1/L2/L3) ----------
// Hướng, Entry, SL, TP lấy nguyên từ thuật toán. Chỉ chia entry thành 3 tầng theo hướng bất lợi,
// khoảng cách mỗi tầng = |Entry - SL| / 5.5 (vẫn nằm trước SL), volume chia đều sao cho
// tổng lỗ khi chạm SL với đủ 3 lệnh = số tiền risk đã nhập.
function buildLadder(s) {
  if (s.direction === 'WAIT' || s.engine === 'v2') return null;
  const entry = num(s.entry);
  const sl = num(s.stopLoss);
  if (!Number.isFinite(entry) || !Number.isFinite(sl) || entry === sl) return null;
  const digits = SYMBOLS[s.symbol]?.digits ?? 2;
  const round = v => Math.round(v * 10 ** digits) / 10 ** digits;
  const step = round(Math.abs(entry - sl) / 5.5);
  if (!step) return null;
  const adverse = s.direction === 'SELL' ? 1 : -1;
  const legs = Array.from({ length: LADDER_LEGS }, (_, i) => ({ price: round(entry + adverse * step * i), filled: false, filledAt: null }));
  const lossPerUnit = legs.reduce((sum, leg) => sum + Math.abs(leg.price - sl), 0);
  const riskAmount = s.riskPlan?.riskAmount || 0;
  const size = riskAmount && lossPerUnit ? riskAmount / lossPerUnit : null;
  const avgEntry = legs.reduce((sum, leg) => sum + leg.price, 0) / legs.length;
  const today = dayKeyVN(new Date());
  const cycle = state.history.filter(h => h.ladder && h.symbol === s.symbol && dayKeyVN(h.createdAt) === today).length + 1;
  return {
    legs,
    step,
    size,
    riskAmount,
    avgEntry: round(avgEntry),
    cycle,
    expiresAt: new Date(new Date(s.createdAt).getTime() + LADDER_CYCLE_MS).toISOString(),
  };
}

function trackLadder(item, price, at) {
  const sell = item.direction === 'SELL';
  let changed = false;
  item.ladder.legs.forEach(leg => {
    if (leg.filled || !['pending', 'running'].includes(item.status)) return;
    if (sell ? price >= leg.price : price <= leg.price) {
      leg.filled = true;
      leg.filledAt = new Date(at).toISOString();
      changed = true;
    }
  });
  if (item.status === 'pending') {
    if (item.ladder.legs.some(leg => leg.filled)) {
      item.status = 'running';
      item.filledAt = new Date(at).toISOString();
      changed = true;
    }
  }
  return changed;
}

// Hợp đồng chuẩn phổ biến; mỗi sàn có thể khác nên luôn ghi chú để người dùng kiểm tra lại.
const CONTRACT = { XAUUSD: { size: 100, unit: 'oz' }, XAGUSD: { size: 5000, unit: 'oz' }, USOIL: { size: 1000, unit: 'thùng' }, BTCUSDT: { size: 1, unit: 'BTC' } };
function sizeText(sym, units) {
  const n = Number(units);
  if (!Number.isFinite(n) || n <= 0) return '--';
  const c = CONTRACT[sym];
  if (!c) return `${n.toFixed(4)} đơn vị`;
  const lots = n / c.size;
  return c.size === 1
    ? `${n.toFixed(4)} ${c.unit}`
    : `${n.toFixed(2)} ${c.unit} ≈ ${lots.toFixed(lots < 0.1 ? 3 : 2)} lot (1 lot = ${c.size.toLocaleString('en-US')} ${c.unit})`;
}

const ladderFilled = s => (s.ladder ? s.ladder.legs.filter(leg => leg.filled).length : 0);

function latestSignal(sym = prefs.symbol) {
  return state.history.find(item => item.symbol === sym) || null;
}

// Lệnh đã xong, bị huỷ, hoặc còn chờ mà giá đã chạy khỏi kế hoạch. Lệnh đã khớp thì hạn 10 phút không còn tác dụng.
function isPlanDead(s) {
  if (s.closedAt || ['expired', 'sl', 'tp3'].includes(s.status)) return true;
  return s.status === 'pending' && planState({ direction: s.direction, validUntil: pendingDeadline(s), stopLoss: s.stopLoss, takeProfit1: s.takeProfit1, priceAtPlan: s.priceAtPlan }, currentPrice(s.symbol)).dead;
}

function renderSignalCard() {
  syncPlanChart();
  const s = latestSignal();
  const st = state.structure && state.structure.symbol === prefs.symbol ? state.structure : null;
  const action = $('#sig-action');
  $('#sig-meta').textContent = `${prefs.symbol} · ${TF_LABEL[s?.timeframe] || TF_LABEL[prefs.tf]}`;
  $('#sig-opp').textContent = st ? `${st.opportunity}` : '--';
  // chưa phân tích hoặc đứng ngoài thì không bày các ô giá trống
  $('#signal-card').classList.toggle('empty', !s);
  $('#signal-card').classList.toggle('no-plan', s?.direction === 'WAIT');

  if (!s) {
    $('#sig-badge').textContent = `Chưa phân tích - ${prefs.tf}`;
    action.textContent = 'Chưa phân tích';
    action.className = 'sig-action';
    $('#sig-quality').innerHTML = '--<small>/100</small>';
    $('#sig-quality').className = 'quality-num';
    $('#sig-grade').textContent = '--';
    $('#sig-trade').innerHTML = '';
    ['#sig-rr', '#sig-entry', '#sig-sl', '#sig-tp', '#sig-tp2', '#sig-tp3'].forEach(id => { $(id).textContent = '--'; });
    ['#sig-order', '#sig-sl-sub', '#sig-tp-sub'].forEach(id => { $(id).innerHTML = '&nbsp;'; });
    return;
  }

  const dir = s.direction;
  const [statusText] = STATUS[s.status] || ['--'];
  const dead = isPlanDead(s);
  $('.levels')?.classList.toggle('plan-dead', dead);
  $('#sig-badge').textContent = `${dead && s.status === 'pending' ? 'Hết hiệu lực' : statusText} · ${relTime(s.createdAt)}`;
  action.textContent = dir === 'WAIT' ? 'WAIT' : (s.orderType || dir);
  action.className = `sig-action ${dir === 'BUY' ? 'buy' : dir === 'SELL' ? 'sell' : ''} ${String(action.textContent).length > 8 ? 'small' : ''}`;
  $('#sig-quality').innerHTML = `${s.direction === 'WAIT' || s.confidence === null || s.confidence === undefined ? '--' : Number(s.confidence)}<small>/100</small>`;
  $('#sig-quality').className = `quality-num ${qualityClass(s.direction === 'WAIT' || s.confidence === null || s.confidence === undefined ? NaN : Number(s.confidence))}`;
  $('#sig-grade').textContent = `Grade ${gradeOf(s)}`;
  $('#sig-trade').innerHTML = tradeButtonHtml(s);
  const rr = rrOf(s);
  $('#sig-rr').textContent = rr ? `1:${rr.toFixed(2)}` : '--';
  $('#sig-entry').textContent = fmtSym(s.entry, s.symbol);
  $('#sig-order').textContent = dir === 'WAIT' ? 'Không vào lệnh'
    : s.ladder ? `Chuỗi ${LADDER_LEGS} lệnh · đã khớp ${ladderFilled(s)}/${LADDER_LEGS}` : (s.orderType || dir);
  $('#sig-sl').textContent = fmtSym(s.stopLoss, s.symbol);
  $('#sig-sl-sub').textContent = s.riskPlan ? `-$${s.riskPlan.riskAmount.toFixed(2)}` : ' ';
  $('#sig-tp').textContent = fmtSym(s.takeProfit1, s.symbol);
  $('#sig-tp-sub').innerHTML = Number.isFinite(num(s.takeProfit1)) ? 'Chốt lời 1' : '&nbsp;';
  $('#sig-tp2').textContent = fmtSym(s.takeProfit2, s.symbol);
  $('#sig-tp3').textContent = fmtSym(s.takeProfit3, s.symbol);
}

function renderHistory() {
  const body = $('#history-body');
  if (!body) return;
  const today = dayKeyVN(new Date());
  const byDay = {};
  state.history.forEach(s => { (byDay[dayKeyVN(s.createdAt)] ??= []).push(s); });
  $('#history-count').innerHTML = `Hôm nay: ${statsHtml(byDay[today] || [])}`;
  const view = $('#btn-result');
  if (view) view.disabled = !state.history.length;
  if (!state.history.length) {
    body.innerHTML = '<tr class="empty"><td colspan="10">Chưa có tín hiệu. Bấm “Phân tích” để tạo tín hiệu đầu tiên.</td></tr>';
    return;
  }
  let lastDay = '';
  body.innerHTML = state.history.map(s => {
    const day = dayKeyVN(s.createdAt);
    const dayRow = day === lastDay ? '' : `<tr class="day-row"><td colspan="10">${day === today ? 'Hôm nay, ' : ''}${day.split('-').reverse().join('/')}${day === today ? '' : `: ${statsHtml(byDay[day])}`}</td></tr>`;
    lastDay = day;
    const dir = (s.direction || 'WAIT').toLowerCase();
    const [statusText, statusCls] = STATUS[s.status] || ['--', 'muted'];
    const rr = rrOf(s);
    return `${dayRow}<tr data-id="${esc(s.id)}">
      <td>${esc(dateTimeVN(s.createdAt))}</td>
      <td>${esc(s.symbol)} · ${esc(TF_LABEL[s.timeframe] || s.timeframe)} <span class="tag ${dir}">${esc(s.direction === 'WAIT' ? 'WAIT' : (s.orderType || s.direction))}</span>${s.ladder ? ` <span class="tag live">Chuỗi ${ladderFilled(s)}/${LADDER_LEGS}</span>` : ''}</td>
      <td data-k="Entry">${s.direction === 'WAIT' ? '--' : fmtSym(s.entry, s.symbol)}</td>
      <td data-k="SL">${fmtSym(s.stopLoss, s.symbol)}</td>
      <td data-k="TP" class="tp">${fmtSym(s.takeProfit1, s.symbol)}</td>
      <td data-k="R:R">${rr ? `1:${rr.toFixed(2)}` : '--'}</td>
      <td>${s.riskPlan ? `$${Number(s.riskPlan.riskAmount).toFixed(2)}` : '--'}</td>
      <td data-k="Quality" class="${qualityClass(s.direction === 'WAIT' ? NaN : Number(s.confidence))}">${Number(s.confidence) || 0}</td>
      <td>${gradeOf(s)}</td>
      <td><span class="tag ${statusCls}">${statusText}</span></td>
    </tr>`;
  }).join('');
}

function showResult(id) {
  const s = id ? state.history.find(item => item.id === id) : latestSignal() || state.history[0];
  if (!s) { toast('Chưa có kết quả. Hãy chạy phân tích trước.'); return; }
  const dirCls = s.direction === 'BUY' ? 'buy' : s.direction === 'SELL' ? 'sell' : '';
  const rr = rrOf(s);
  const rp = s.riskPlan;
  const [statusText, statusCls] = STATUS[s.status] || ['--', 'muted'];
  $('#result-title').textContent = `Kết quả phân tích · ${s.symbol} · ${TF_LABEL[s.timeframe] || s.timeframe}`;
  $('#result-body').innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap">
      <div><div class="k">${esc(dateTimeVN(s.createdAt))}</div><div class="sig-action ${dirCls}" style="font-family:var(--mono)">${esc(s.direction === 'WAIT' ? 'WAIT' : (s.orderType || s.direction))}</div></div>
      <div style="text-align:right;font-family:var(--mono)">${qualityHtml(s)}<span class="tag ${statusCls}">${statusText}</span></div>
    </div>
    ${s.direction === 'WAIT' ? '' : `
    <div class="detail-grid">
      <div class="level"><div class="k">Entry</div><div class="level-val">${fmtSym(s.entry, s.symbol)}</div></div>
      <div class="level sl"><div class="k">Stop loss</div><div class="level-val">${fmtSym(s.stopLoss, s.symbol)}</div></div>
      <div class="level"><div class="k">R:R</div><div class="level-val">${rr ? `1:${rr.toFixed(2)}` : '--'}</div></div>
      <div class="level tp"><div class="k">TP1</div><div class="level-val">${fmtSym(s.takeProfit1, s.symbol)}</div></div>
      <div class="level tp"><div class="k">TP2</div><div class="level-val">${fmtSym(s.takeProfit2, s.symbol)}</div></div>
      <div class="level tp"><div class="k">TP3</div><div class="level-val">${fmtSym(s.takeProfit3, s.symbol)}</div></div>
    </div>`}
    ${rp ? `<div class="callout mono" style="font-size:11px;flex-wrap:wrap;gap:14px"><span>Vốn $${rp.balance}</span><span>Risk ${rp.riskPercent}% = $${rp.riskAmount.toFixed(2)}</span><span>Khối lượng ≈ ${rp.positionSize.toFixed(rp.positionSize < 1 ? 4 : 2)} đơn vị</span><span>Lãi TP1 ≈ $${rp.rewardAmount1.toFixed(2)}</span></div>` : ''}
    ${s.mtf?.reason ? `<div class="k" style="margin-top:12px">Đa khung (MTF)</div><div class="detail-text">${esc(s.mtf.reason)}</div>` : ''}
    ${s.conclusion ? `<div class="k" style="margin-top:12px">Nhận định AI</div><div class="detail-text">${esc(s.conclusion)}</div>` : ''}
    ${s.liquidity ? `<div class="k" style="margin-top:12px">Thanh khoản</div><div class="detail-text">${esc(s.liquidity)}</div>` : ''}
    <div class="ref-note" role="note" style="margin-top:12px"><b>Tín hiệu chỉ để tham khảo.</b> Không phải lời khuyên đầu tư, bạn tự chịu trách nhiệm. <button type="button" data-trade="risk-info">Miễn trừ trách nhiệm</button></div>
    <div class="hint" style="margin-top:8px">Lúc bạn đóng trang, web dò lại trạng thái bằng nến 1 phút khi bạn quay lại.</div>`;
  openModal('result-modal');
}

// ---------- thẻ kết quả trên trang Bản tín hiệu ----------
function openResultCard(id, { type = false } = {}) {
  const s = id ? state.history.find(item => item.id === id) : latestSignal();
  if (!s) { toast('Chưa có kết quả cho mã này. Hãy chạy phân tích trước.'); return; }
  clearInterval(state.card.typer);
  state.card = { open: true, id: s.id, typer: null };
  const wait = s.direction === 'WAIT';
  const dirCls = s.direction === 'BUY' ? 'buy' : s.direction === 'SELL' ? 'sell' : 'wait';
  const rr = rrOf(s);
  const rp = s.riskPlan;
  const reason = s.conclusion || s.entryReason || s.structure || '';
  const price = v => fmtSym(v, s.symbol);
  const box = $('#result-card');
  box.innerHTML = `
    <div class="rc-brand"><b>X CAPITAL AI</b><span>TRADE INTELLIGENCE ENGINE</span></div>
    <div class="rc-top">
      <div>
        <div class="rc-sym">${esc(s.symbol)} · ${esc(TF_LABEL[s.timeframe] || s.timeframe)} · <span class="chip">${esc(wait ? 'Đứng ngoài' : s.ladder ? 'Chuỗi lệnh' : s.orderType || s.direction)}</span></div>
        <div class="rc-dir ${dirCls}">${wait ? 'Wait' : s.direction === 'BUY' ? 'Buy' : 'Sell'}</div>
        <div class="rc-status ${dirCls}" id="rc-status"></div>
      </div>
      <div class="quality">${qualityHtml(s)}${tradeButtonHtml(s)}</div>
    </div>
    <div class="rc-lines">
      ${s.ladder ? `<div>Hướng chuỗi: ${esc(s.direction)} · Nhịp #${s.ladder.cycle}</div>` : ''}
      <div>${esc(s.mtf?.reason || 'Tín hiệu mới theo thuật toán đa khung.')}</div>
      <div id="rc-timer"></div>
    </div>
    ${wait ? '' : `
    ${s.ladder ? ladderBox(s, price) : `<div class="rc-box">
      <div class="k">Entry</div>
      <div class="rc-val">${price(s.entry)}</div>
      <div class="rc-sub">${esc(s.orderType || s.direction)} · lấy lúc ${timeVN(s.createdAt)}</div>
    </div>`}
    <div class="rc-box"><div class="k">Stop loss</div><div class="rc-val down">${price(s.stopLoss)}</div></div>
    <div class="rc-box">
      <div class="k">Take profit</div>
      <div class="rc-val tp">${price(s.takeProfit1)}</div>
      <div class="rc-split"><div><div class="k">TP2 · mở rộng</div><div class="rc-val small tp">${price(s.takeProfit2)}</div></div><div><div class="k">TP3 · mở rộng</div><div class="rc-val small tp">${price(s.takeProfit3)}</div></div></div>
    </div>
    <div class="rc-box">
      <div class="k">R:R</div>
      <div class="rc-val">${rr ? `1 : ${rr.toFixed(2)}` : '--'}</div>
      ${s.ladder ? `<div class="rc-sub">R:R tính theo L1. Nếu khớp đủ ${LADDER_LEGS} lệnh (giá TB ${price(s.ladder.avgEntry)}): ${ladderRr(s)}</div>` : ''}
      <div class="rc-sub">${s.ladder ? 'Tổng risk của chuỗi = số tiền risk bên dưới (khi đủ 3 lệnh cùng chạm SL).<br>' : ''}${rp ? `Risk $${rp.riskAmount.toFixed(2)}${s.ladder ? ' cho cả chuỗi' : ` · khối lượng ${sizeText(s.symbol, rp.positionSize)} · lãi TP1 ≈ $${rp.rewardAmount1.toFixed(2)}`}` : 'Tính theo TP1'}</div>
    </div>`}
    <div class="rc-live" id="rc-live"></div>
    <div class="rc-box">
      <div class="rc-reason-head"><span class="k">Lý do thiết lập</span><span class="rc-sub">${esc(s.source || SYMBOLS[s.symbol]?.feed || '')}</span></div>
      <div class="rc-reason" id="rc-reason"></div>
      <div class="rc-sub">Tham khảo, không phải khuyến nghị đầu tư. Giá, phí và lot trên sàn của bạn có thể khác.</div>
    </div>
    <button class="btn rc-again" data-action="scan" type="button">Phân tích lại ${esc(s.symbol)}</button>`;
  box.classList.remove('hidden');
  $('#pipeline').classList.add('hidden');
  $('#btn-result').textContent = 'Làm mới';

  const target = $('#rc-reason');
  if (s.setupNote) {
    target.classList.add('sn-wrap');
    target.innerHTML = setupNoteHtml(s.setupNote, price);
  } else if (type && reason) {
    let i = 0;
    target.classList.add('typing-caret');
    state.card.typer = setInterval(() => {
      i += 4;
      target.textContent = reason.slice(0, i);
      if (i >= reason.length) { clearInterval(state.card.typer); target.classList.remove('typing-caret'); }
    }, 30);
  } else {
    target.textContent = reason;
  }
  updateResultCard();
  updateScanButtons();
}

// "Lý do thiết lập" dạng bảng gọn.
function setupNoteHtml(n, price) {
  const rows = n.levels.map(l => `<tr class="${/^TP/.test(l.label) ? 'sn-tp' : ''}"><th>${esc(l.label)}</th><td class="sn-price">${l.price === undefined ? `${esc(price(l.from))} – ${esc(price(l.to))}` : esc(price(l.price))}</td><td>${esc(l.basis)}</td></tr>`).join('');
  return `<div class="sn">
    <div class="sn-head">${esc(n.header)}</div>
    <div>${esc(n.signals)}</div>
    <table class="sn-table"><tbody>${rows}</tbody></table>
    <div><b>Huỷ lệnh:</b> ${esc(n.cancel)}</div>
    ${n.warnings.map(w => `<div class="sn-warn">⚠ ${esc(w)}</div>`).join('')}
    <div class="sn-quality"><b>Trade Quality ${esc(n.quality.score)}/100:</b> ${esc(n.quality.parts)}</div>
  </div>`;
}

function ladderRr(s) {
  const avg = Number(s.ladder.avgEntry);
  const sl = Number(s.stopLoss);
  const tp = Number(s.takeProfit1);
  if (![avg, sl, tp].every(Number.isFinite) || avg === sl) return '--';
  const reward = s.direction === 'SELL' ? avg - tp : tp - avg;
  return reward > 0 ? `1 : ${(reward / Math.abs(avg - sl)).toFixed(2)}` : 'TP1 không còn lợi nhuận so với giá TB';
}

function ladderBox(s, price) {
  const L = s.ladder;
  const prices = L.legs.map(leg => leg.price);
  const unit = L.size ? `${sizeText(s.symbol, L.size)} mỗi lệnh` : 'nhập vốn & risk để tính volume';
  return `<div class="rc-box">
      <div class="rc-reason-head"><span class="k">Entry</span><span class="rc-sub" id="rc-ladder-fill"></span></div>
      <div class="rc-val">${price(Math.min(...prices))} - ${price(Math.max(...prices))}</div>
      <div class="rc-legs">${L.legs.map((leg, i) => `<div class="rc-leg" id="rc-leg-${i}"><span>[ L${i + 1} ]</span><b>${price(leg.price)}</b></div>`).join('')}</div>
      <div class="rc-sub">Chia đều volume: ${unit} · mỗi tầng cách ${price(L.step)} giá<br>L1 lấy lúc ${timeVN(s.createdAt)} · ${esc(SYMBOLS[s.symbol]?.feed || '')}</div>
    </div>`;
}

function closeResultCard() {
  clearInterval(state.card.typer);
  state.card = { open: false, id: null, typer: null };
  $('#result-card')?.classList.add('hidden');
  $('#pipeline')?.classList.remove('hidden');
  const btn = $('#btn-result');
  if (btn) btn.textContent = 'Xem kết quả';
}

function toggleResultCard() {
  if (state.card.open) { closeResultCard(); setPipe(0, 'reset'); return; }
  openResultCard();
}

// Cập nhật phần thay đổi theo thời gian: trạng thái, đếm ngược, giá đối chiếu.
function updateResultCard() {
  if (!state.card.open) return;
  const s = state.history.find(item => item.id === state.card.id);
  if (!s) return;
  $('#rc-status').textContent = `● ${(STATUS[s.status] || ['--'])[0].toUpperCase()}`;
  if (s.ladder) {
    s.ladder.legs.forEach((leg, i) => $(`#rc-leg-${i}`)?.classList.toggle('filled', leg.filled));
    const fillEl = $('#rc-ladder-fill');
    if (fillEl) fillEl.textContent = `Đã khớp ${ladderFilled(s)}/${LADDER_LEGS}`;
  }
  const until = s.validUntil && !s.ladder && s.status === 'running' && !/LIMIT/.test(s.orderType || '') && Date.now() < s.validUntil;
  $('#rc-timer').textContent = s.status === 'pending'
    ? `Thời gian chờ khớp còn lại: ${fmtDuration(Math.max(0, Math.ceil((pendingDeadline(s) - Date.now()) / 1000)))}. Sau 10 phút không khớp thì lệnh bị huỷ.`
    : s.status === 'expired' ? 'Lệnh đã huỷ: quá 10 phút mà giá chưa chạm Entry. Bấm “Phân tích lại” để lấy lệnh mới.'
    : until ? `Tín hiệu còn hiệu lực tới ${dateTimeVN(s.validUntil)}; sau đó không vào đuổi.`
    : `Tạo lúc ${dateTimeVN(s.createdAt)}${s.filledAt ? ` · khớp lúc ${dateTimeVN(s.filledAt)}` : ''}`;
  const live = $('#rc-live');
  if (s.symbol !== prefs.symbol || state.price === null) { live.textContent = 'Đang chờ giá đối chiếu...'; return; }
  const diff = state.price - Number(s.entry);
  const diffText = s.direction === 'WAIT' || !Number.isFinite(diff) ? '' : ` · Chênh so với entry: ${diff >= 0 ? '+' : ''}${diff.toFixed(2)} giá`;
  live.innerHTML = `Giá đối chiếu hiện tại: <b>${fmtSym(state.price, s.symbol)}</b> · ${timeVN()} · ${esc(SYMBOLS[s.symbol].feed)}${diffText}<br><span class="rc-sub">Các mức Entry/SL/TP giữ cố định; lúc bạn đóng trang, web dò lại trạng thái bằng nến 1 phút khi bạn quay lại.</span>`;
}

// ---------- quét phân tích ----------
function cooldownLeft() { return Math.max(0, Math.ceil((state.cooldownUntil - Date.now()) / 1000)); }

function fmtDuration(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h) return `${h} giờ ${m} phút`;
  if (m) return `${m} phút ${s}s`;
  return `${s}s`;
}

function updateScanButtons() {
  $('#signal-card').classList.toggle('is-busy', state.scanning === prefs.symbol);
  const left = cooldownLeft();
  const supported = SYMBOLS[prefs.symbol].analyzable;
  $$('[data-action="scan"]').forEach(btn => {
    btn.disabled = state.scanning || left > 0 || !supported;
    if (btn.classList.contains('scan-btn')) {
      btn.textContent = state.scanning ? 'Đang phân tích...' : left > 0 ? `Chờ ${fmtDuration(left)} để quét tiếp` : `Quét phân tích ${prefs.symbol}`;
    }
  });
  const note = !supported
    ? `AI Signal hiện phân tích Vàng (XAUUSD) và Bitcoin (BTCUSDT). ${prefs.symbol} chỉ xem chart & cấu trúc.`
    : left > 0 ? 'Đang trong thời gian chờ giữa hai lần phân tích.' : '';
  bindText('scanNote', note);
}

function setPipe(step, mode) {
  $$('#pipe-steps .pipe-step').forEach(el => {
    const i = Number(el.dataset.step);
    el.classList.remove('run', 'done', 'fail');
    const stateEl = $('.pipe-state', el);
    if (mode === 'reset') { stateEl.textContent = ''; return; }
    if (i < step || mode === 'done') { el.classList.add('done'); stateEl.textContent = 'OK'; }
    else if (i === step) { el.classList.add(mode === 'fail' ? 'fail' : 'run'); stateEl.textContent = mode === 'fail' ? 'LỖI' : 'ĐANG CHẠY'; }
    else stateEl.textContent = '';
  });
  const titles = ['Lấy dữ liệu thị trường', 'Đọc cấu trúc & vùng phản ứng', 'Đo động lượng và volatility', 'Tính Entry / SL / TP', 'Khoá quyết định'];
  const title = $('#pipe-title');
  if (title) {
    if (mode === 'done') title.textContent = 'Hoàn tất · đã khoá quyết định';
    else if (mode === 'fail') title.textContent = 'Phân tích không thành công';
    else if (mode === 'reset') title.textContent = 'Sẵn sàng phân tích';
    else title.textContent = titles[step] || titles[0];
  }
}

async function runScan() {
  if (state.scanning) return;
  const sym = prefs.symbol;
  if (!SYMBOLS[sym].analyzable) { toast('AI Signal hiện phân tích Vàng (XAUUSD) và Bitcoin (BTCUSDT).', true); return; }
  if (cooldownLeft() > 0) { toast(`Vui lòng chờ ${fmtDuration(cooldownLeft())} trước khi phân tích tiếp.`); return; }
  if (state.usage && state.usage.dailyLimit !== null && state.usage.remaining <= 0) { openQuotaModal(); return; }

  readRiskInputs();
  closeResultCard();
  state.scanning = sym;
  updateScanButtons();
  // Bấm phân tích ở đâu cũng về biểu đồ lệnh để thấy lệnh được vẽ ra.
  if (prefs.mode !== 'plan') onControlChange('mode', 'plan');
  setView('chart');
  syncPlanChart();
  let step = 0;
  setPipe(step, 'run');
  const ticker = setInterval(() => { if (step < 3) { step += 1; setPipe(step, 'run'); } }, PIPE_STEP_MS);

  try {
    const result = await postJson('/api/ai/signal', {
      symbol: sym,
      timeframe: prefs.tf,
      userEmail: user.email,
      riskSettings: { balance: Number(prefs.balance) || 0, riskPercent: Number(prefs.risk) || 0 },
    });
    clearInterval(ticker);
    setPipe(4, 'run');
    const signal = normalizeSignal({ ...result, symbol: result.symbol || sym, id: null, createdAt: null, status: null });
    if (signal.direction !== 'WAIT') signal.validUntil = pendingDeadline(signal);
    signal.riskPlan = calculateRiskPlan(signal);
    if (prefs.ladder) signal.ladder = buildLadder(signal);
    delete signal.usage;
    state.history = [signal, ...state.history];
    saveHistory();
    state.scanning = false;
    if (result.usage) {
      state.usage = result.usage;
      if (result.usage.cooldownSec) setCooldown(result.usage.cooldownSec);
    }
    await new Promise(r => setTimeout(r, 350));
    setPipe(5, 'done');
    renderSignalCard();
    renderHistory();
    renderQuota();
    settle(sym);
    if (sym === prefs.symbol) openResultCard(signal.id, { type: true });
    toast(`Đã phân tích ${sym}: ${signal.direction === 'WAIT' ? 'WAIT – đứng ngoài' : signal.orderType || signal.direction}`);
  } catch (err) {
    clearInterval(ticker);
    setPipe(step, 'fail');
    handleApiError(err);
  } finally {
    state.scanning = false;
    updateScanButtons();
    syncPlanChart(); // lỗi thì vẽ lại lệnh trước đó
    loadUsage();
  }
}

function handleApiError(err) {
  const message = String(err?.message || err || 'Lỗi không xác định');
  if (/đổi sang tài khoản khác/.test(message)) { window.location.reload(); return; }
  const plain = message.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  // Cookie phiên hết hạn hoặc bị server từ chối: quay lại trang đăng nhập thay vì
  // để người dùng kẹt trên trang đã mất quyền truy cập.
  if (/chua dang nhap|phien da het han/.test(plain)) { logout(); return; }
  // Còn dùng mật khẩu tạm: máy chủ chặn tính năng cho tới khi đổi mật khẩu.
  if (/doi mat khau truoc|mat khau tam/.test(plain)) { window.location.href = '/auth/login?change=1'; return; }
  if (/het luot|nang cap|limit|quota/.test(plain)) { openQuotaModal(message); return; }
  const wait = plain.match(/cho them (\d+) giay/);
  if (wait) { setCooldown(Number(wait[1])); toast(message); return; }
  toast(message === 'Failed to fetch' ? 'Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.' : message, true);
}

// Tài khoản khác vừa đăng nhập ở tab khác: tải lại để tab này không hiện tiếp màn hình của người trước.
async function checkAccount() {
  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (res.status === 401) { logout(); return; }
    const me = (await res.json()).data;
    if (me?.email && me.email !== user.email) window.location.reload();
  } catch { /* mất mạng: lần sau kiểm tra lại */ }
}

function setCooldown(seconds) {
  state.cooldownUntil = Date.now() + seconds * 1000;
  localStorage.setItem(COOLDOWN_KEY, String(state.cooldownUntil));
  updateScanButtons();
}

function readRiskInputs() {
  const b = Number($('#risk-balance')?.value);
  const r = Number($('#risk-percent')?.value);
  if (Number.isFinite(b) && b >= 0) prefs.balance = b;
  if (Number.isFinite(r) && r > 0 && r <= 10) prefs.risk = r;
  savePrefs();
}

// ---------- lượt dùng ----------
async function loadUsage() {
  if (!user.email) return;
  try {
    // Server lấy email từ cookie phiên, không còn tin tham số ?email= do trình duyệt tự gửi.
    state.usage = await getJson('/api/signal/usage');
  } catch {
    // giữ số cũ nếu lỗi mạng
  }
  renderQuota();
}

function quotaText() {
  const u = state.usage;
  if (!u) return 'Quota: --';
  if (u.dailyLimit === null) return `Quota: ${u.accessLevel || u.plan} không giới hạn`;
  return `Quota: ${u.remaining}/${u.dailyLimit} lượt hôm nay`;
}

function renderQuota() {
  $('#status-user').textContent = `${user.name}${user.email ? ` · ${user.email}` : ''}`;
  $('#status-quota').textContent = quotaText();
  const u = state.usage;
  $('#welcome-quota').textContent = !u ? 'Hiện còn: -- lượt'
    : u.dailyLimit === null ? `Hiện còn: không giới hạn — gói ${u.accessLevel || u.plan}.`
      : `Hiện còn: ${u.remaining} lượt — reset vào ngày mai.`;
}

// ---------- lịch kinh tế ----------
async function loadCalendar(force = false) {
  if (state.calendar) renderCalendar();
  if (state.calendar && !force && Date.now() - state.calLoadedAt < CAL_REFRESH_MS) return;
  if (!state.calendar) $('#cal-meta').textContent = 'Đang tải lịch kinh tế...';
  try {
    state.calendar = await getJson('/api/feed/calendar');
    state.calLoadedAt = Date.now();
    renderCalendar();
  } catch (err) {
    if (state.calendar) { $('#cal-meta').textContent = `Chưa làm mới được, đang xem bản lúc ${dateTimeVN(state.calendar.fetchedAt)}: ${err.message}`; return; }
    $('#cal-meta').textContent = `Không tải được lịch kinh tế: ${err.message}`;
    $('#cal-body').innerHTML = '<tr class="empty"><td colspan="9">Không có dữ liệu. Bấm “Làm mới dữ liệu” để thử lại.</td></tr>';
  }
}

// Bảng lịch chính thức của TradingView (loại cho phép nhúng), có số thực tế riêng: dự phòng khi Myfxbook lỗi.
let calTvByUser = null; // khách tự mở/đóng thì theo ý khách
function showCalTv(open) {
  const box = $('#cal-tv');
  if (open && !box.firstChild) {
    const holder = document.createElement('div');
    holder.className = 'tradingview-widget-container';
    const script = document.createElement('script');
    script.src = 'https://s3.tradingview.com/external-embedding/embed-widget-events.js';
    script.async = true;
    script.textContent = JSON.stringify({ colorTheme: 'dark', isTransparent: true, width: '100%', height: '520', locale: 'vi_VN', importanceFilter: '0,1', countryFilter: 'us,eu,gb,jp,au,ca,nz,ch,cn' });
    holder.innerHTML = '<div class="tradingview-widget-container__widget"></div>';
    holder.append(script);
    box.append(holder);
  }
  if (!open) box.textContent = '';
  box.hidden = !open;
  $('#cal-tv-btn').textContent = open ? 'Đóng bảng TradingView' : 'Mở bảng TradingView';
  $('#cal-tv-btn').setAttribute('aria-expanded', String(open));
}

function nextEvent() {
  const now = Date.now();
  return state.calendar?.events.find(e => new Date(e.date).getTime() > now) || null;
}

const biasClass = b => (b === 'Tăng' ? 'bias-up' : b === 'Giảm' ? 'bias-down' : b === 'Trung tính' ? 'bias-flat' : '');

function renderCalendar() {
  const cal = state.calendar;
  if (!cal) return;
  $('#cal-down').hidden = !cal.actualsDown;
  const wantTv = calTvByUser ?? Boolean(cal.actualsDown);
  if (wantTv === $('#cal-tv').hidden) showCalTv(wantTv);
  const now = Date.now();
  const todayKey = dayKeyVN(new Date());
  $('#cal-meta').textContent = `${cal.events.length} sự kiện trong tuần · ${cal.withActual || 0} tin đã có số thực tế · giờ Việt Nam (UTC+7) · nguồn ${cal.source} · cập nhật: ${dateTimeVN(cal.fetchedAt)}${cal.stale ? ' · (một nguồn đang lỗi, dùng bản lưu tạm)' : ''}`;
  const next = nextEvent();
  $('#cal-next').textContent = next ? `${next.country} · ${next.title}` : 'Hết sự kiện trong tuần';
  ['xau', 'btc'].forEach(k => {
    const el = $(`#cal-bias-${k}`);
    el.textContent = cal.bias[k];
    el.className = `cal-big ${biasClass(cal.bias[k])}`;
  });
  updateCountdown();

  const f = state.calFilter;
  const rows = cal.events.filter(e => {
    if (f === 'usd') return e.country === 'USD';
    if (f === 'high') return e.impact === 'High';
    if (f === 'today') return dayKeyVN(e.date) === todayKey;
    if (f === 'upcoming') return new Date(e.date).getTime() > now;
    return true;
  });
  if (!rows.length) { $('#cal-body').innerHTML = '<tr class="empty"><td colspan="9">Không có sự kiện phù hợp bộ lọc.</td></tr>'; return; }
  let lastDay = '';
  $('#cal-body').innerHTML = rows.map(e => {
    const day = dayKeyVN(e.date);
    const dayRow = day !== lastDay
      ? `<tr class="day-row"><td colspan="9">${new Date(e.date).toLocaleDateString('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' })}${day === todayKey ? ' · HÔM NAY' : ''}</td></tr>`
      : '';
    lastDay = day;
    const t = new Date(e.date).getTime();
    const cls = next && e === next ? 'next' : t < now ? 'past' : '';
    return `${dayRow}<tr class="${cls}" ${cls === 'next' ? 'id="cal-next-row"' : ''}>
      <td>${esc(dateTimeVN(e.date))}${e.otherDate ? `<span class="cal-other">${esc(e.otherDate.source)} ghi ${esc(dateTimeVN(e.otherDate.date))}</span>` : ''}</td>
      <td>${esc(e.country)}</td>
      <td style="text-align:left"><span class="impact ${esc(e.impact)}"><i></i>${esc(e.impactLabel)}</span></td>
      <td>${esc(e.title)}</td>
      <td>${e.actual ? esc(e.actual) : t < now && (e.forecast || e.previous) ? '<span class="hint">Chưa có số</span>' : '—'}</td>
      <td>${esc(e.forecast || '—')}</td>
      <td>${esc(e.previous || '—')}</td>
      <td class="${biasClass(e.bias.xau)}">${esc(e.bias.xau)}</td>
      <td class="${biasClass(e.bias.btc)}">${esc(e.bias.btc)}</td>
    </tr>`;
  }).join('');
}

function updateCountdown() {
  const el = $('#cal-countdown');
  if (!el || !state.calendar) return;
  const next = nextEvent();
  if (!next) { el.textContent = '--'; return; }
  let diff = Math.max(0, Math.floor((new Date(next.date).getTime() - Date.now()) / 1000));
  const d = Math.floor(diff / 86400); diff %= 86400;
  const h = Math.floor(diff / 3600); diff %= 3600;
  const m = Math.floor(diff / 60); const s = diff % 60;
  el.textContent = `${d ? `${d} ngày ` : ''}${h} giờ ${m} phút ${s} giây`;
  if (h === 0 && m === 0 && s === 0 && !d) setTimeout(renderCalendar, 1200);
}

// ---------- phân tích chuyên sâu (nhiều chỉ báo, thời gian thực) ----------
const PRO_SYMBOLS = ['XAUUSD', 'BTCUSDT'];
const proPx = v => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '--');

async function loadPro(force = false) {
  const box = $('#pro-card');
  if (!box) return;
  const sym = PRO_SYMBOLS.includes(prefs.symbol) ? prefs.symbol : 'XAUUSD';
  const key = `${sym}:${prefs.tf}`;
  if (state.pro && state.pro.key === key && !force) { renderPro(); return; }
  if (!state.pro || state.pro.key !== key) box.innerHTML = skeleton(4);
  try {
    const data = await getJson(`/api/analysis/pro?symbol=${encodeURIComponent(sym)}&tf=${encodeURIComponent(prefs.tf)}`);
    if (`${sym}:${prefs.tf}` !== key) return;
    state.pro = { key, data };
    renderPro();
  } catch (err) {
    box.innerHTML = `<div class="hint">Không phân tích được: ${esc(err.message)}</div>`;
  }
}

// Kế hoạch còn dùng được không: quá hạn, hoặc giá hiện tại đã chạm dừng lỗ / chốt lời 1.
// Chỉ so được với giá đang thấy (không dựng lại đường đi của giá), nên đây là kiểm tra tối thiểu.
function planState(plan, price, now = Date.now()) {
  const { direction, validUntil, stopLoss, takeProfit1 } = plan;
  const until = validUntil ? new Date(validUntil).getTime() : NaN;
  if (Number.isFinite(until) && now >= until) return { dead: true, label: 'ĐÃ HẾT HẠN — không vào lệnh theo kế hoạch này.' };
  const p = num(price); const sl = num(stopLoss); const tp = num(takeProfit1);
  const buy = direction === 'BUY';
  if (Number.isFinite(p) && Number.isFinite(sl) && (buy ? p <= sl : p >= sl)) return { dead: true, label: 'KHÔNG CÒN HIỆU LỰC — giá đã chạm mức dừng lỗ.' };
  // Lệnh chờ hồi có thể đặt TP1 ngay dưới giá hiện tại; luật TP1 chỉ áp dụng khi lúc LẬP kế hoạch giá chưa tới TP1.
  const p0 = num(plan.priceAtPlan);
  const notYet = Number.isFinite(p0) && (buy ? p0 < tp : p0 > tp);
  if (notYet && Number.isFinite(p) && (buy ? p >= tp : p <= tp)) return { dead: true, label: 'KHÔNG CÒN HIỆU LỰC — giá đã đi tới chốt lời 1, không vào đuổi.' };
  if (!Number.isFinite(until)) return { dead: false, label: 'Kế hoạch không ghi hạn dùng.' };
  return { dead: false, label: '' };
}
const currentPrice = sym => (prefs.symbol === sym && state.price ? state.price : watchPrices[sym]?.price);
// Khối kế hoạch: tuổi + trạng thái ngay cạnh mức giá; hết hiệu lực thì làm mờ.
function planBlock(levelsHtml, st, createdAt) {
  return `<div class="plan-status${st.dead ? ' dead' : ''}">${st.label ? `<b>${esc(st.label)}</b> ` : ''}Lập ${esc(relTime(createdAt))} (${esc(dateTimeVN(createdAt))})</div><div class="${st.dead ? 'plan-dead' : ''}">${levelsHtml}</div>`;
}

function proSetupHtml(d) {
  const s = d.setup;
  if (s) {
    const buy = s.direction === 'BUY';
    return `<div class="pro-setup ${buy ? 'buy' : 'sell'}">
      <div class="pro-setup-head"><b>${buy ? 'KẾ HOẠCH MUA' : 'KẾ HOẠCH BÁN'}</b><span class="chip">${esc(s.orderType)}</span>${s.good ? '' : '<span class="chip warn">R:R thấp</span>'}</div>
      <div class="agent-levels">
        <div><span class="k">Vùng vào</span><b>${esc(proPx(s.entryZone.from))} – ${esc(proPx(s.entryZone.to))}</b><small>${esc(s.confluence.join(' + '))}</small></div>
        <div><span class="k">Dừng lỗ</span><b class="neg">${esc(proPx(s.stopLoss))}</b><small>${d.symbol === 'XAUUSD' ? `${esc(s.riskPips)} pip` : `cách vào ${esc(proPx(s.riskUsd))} USD`}</small></div>
        <div><span class="k">Chốt lời 1</span><b class="pos">${esc(proPx(s.takeProfit[0]))}</b><small>R:R ${esc(s.rr[0])}</small></div>
        <div><span class="k">Chốt lời 2</span><b class="pos">${esc(proPx(s.takeProfit[1]))}</b><small>R:R ${esc(s.rr[1])}</small></div>
      </div>
      <div class="hint">${esc(s.invalidation)} Hiệu lực tới ${esc(dateTimeVN(s.validUntil))}.</div>
    </div>`;
  }
  if (d.scenarios) {
    return `<div class="pro-setup">
      <div class="pro-setup-head"><b>CHƯA NGHIÊNG RÕ — 2 KỊCH BẢN PHÁ VỠ</b></div>
      ${d.scenarios.map(x => `<div class="pro-scen ${x.direction === 'BUY' ? 'buy' : 'sell'}"><b>${x.direction === 'BUY' ? 'MUA' : 'BÁN'}</b> khi ${esc(x.trigger)} → vào ${esc(proPx(x.entry))}, SL ${esc(proPx(x.stopLoss))}, TP <b class="tp">${esc(proPx(x.takeProfit[0]))} / ${esc(proPx(x.takeProfit[1]))}</b></div>`).join('')}
    </div>`;
  }
  return '';
}

// Chỉ hiện kết luận, điểm hội tụ và kế hoạch; chi tiết từng chỉ báo vẫn được tính ở máy chủ nhưng không bày ra màn hình.
function renderPro() {
  const box = $('#pro-card');
  const d = state.pro?.data;
  if (!box || !d) return;
  const cls = d.score >= 20 ? 'buy' : d.score <= -20 ? 'sell' : 'wait';
  const pct = Math.round((d.score + 100) / 2);
  box.innerHTML = `
    <div class="agent-head">
      <div>
        <div class="k">${esc(d.symbol)} · ${esc(d.label)} · giá ${esc(proPx(d.price))}</div>
        <div class="agent-decision ${cls}">${esc(d.bias)}</div>
      </div>
      <div class="agent-conf">
        <div class="k">Điểm hội tụ chỉ báo</div>
        <div class="agent-conf-val">${d.score > 0 ? '+' : ''}${esc(d.score)}<small>/100</small></div>
        <div class="pro-gauge"><i style="left:${pct}%"></i></div>
      </div>
    </div>
    ${d.setup ? planBlock(proSetupHtml(d), planState({ direction: d.setup.direction, validUntil: d.setup.validUntil, stopLoss: d.setup.stopLoss, takeProfit1: d.setup.takeProfit?.[0], priceAtPlan: d.price }, currentPrice(d.symbol)), d.updatedAt) : proSetupHtml(d)}`;
}

// ---------- xu hướng gọn (Hội đồng AI vẫn chạy ngầm ở máy chủ, không vẽ lên trang khách) ----------
const TREND_TEXT = { Uptrend: 'TĂNG', Downtrend: 'GIẢM', Sideway: 'ĐI NGANG' };
async function loadTrend() {
  const box = $('#trend-bar');
  if (!box) return;
  const sym = prefs.symbol;
  const tfs = ['1h', '4h'];
  const results = await Promise.allSettled(tfs.map(tf => getJson(`/api/market/structure?symbol=${encodeURIComponent(sym)}&interval=${tf}`)));
  if (sym !== prefs.symbol) return;
  const cells = results.map((r, i) => {
    const t = r.status === 'fulfilled' ? r.value.trend : null;
    return `<span class="trend-cell">${TF_LABEL[tfs[i]]} <b class="${t ? trendClass(t) : 'flat'}">${t ? esc(TREND_TEXT[t] || t) : '--'}</b></span>`;
  }).join('');
  box.innerHTML = `<span class="k">Xu hướng ${esc(sym)}</span>${cells}<span class="hint">theo chỉ báo kỹ thuật · ${esc(timeVN())}</span>`;
}

// ---------- tin tức ----------
async function loadNews(force = false) {
  const sym = prefs.symbol;
  if (state.news && state.news.symbol === sym && !force) { renderNews(); return; }
  $('#news-grid').innerHTML = `<div class="card news-card">${skeleton(3)}</div>`.repeat(6);
  try {
    const data = await getJson(`/api/feed/news?symbol=${encodeURIComponent(sym)}`);
    if (sym !== prefs.symbol) return;
    state.news = data;
    renderNews();
  } catch (err) {
    $('#news-grid').innerHTML = `<div class="card news-card"><div class="news-title">Không tải được tin tức</div><div class="news-tone">${esc(err.message)}</div></div>`;
  }
}

function relTime(iso) {
  if (!iso) return '';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'vừa xong';
  if (mins < 60) return `${mins} phút trước`;
  const h = Math.round(mins / 60);
  return h < 24 ? `${h} giờ trước` : `${Math.round(h / 24)} ngày trước`;
}

const TONE_TEXT = {
  'Tích cực': 'Từ khoá trong tiêu đề nghiêng về TĂNG giá.',
  'Tiêu cực': 'Từ khoá trong tiêu đề nghiêng về GIẢM giá.',
  'Trung tính': 'Tiêu đề không có từ khoá nghiêng rõ về hướng nào.',
};

function renderNews() {
  const n = state.news;
  if (!n) return;
  $('#news-meta').textContent = `${n.items.length} tin · ${n.source} · lấy lúc ${timeVN(n.fetchedAt)} · nhãn thiên hướng chỉ dò từ khoá tiêu đề, không phải phân tích nội dung`;
  if (!n.items.length) { $('#news-grid').innerHTML = '<div class="card news-card"><div class="news-title">Chưa có tin mới.</div></div>'; return; }
  $('#news-grid').innerHTML = n.items.map(item => {
    const cls = item.tone === 'Tích cực' ? 'pos' : item.tone === 'Tiêu cực' ? 'neg' : '';
    const tag = item.link ? 'a' : 'div';
    const href = item.link ? ` href="${esc(item.link)}" target="_blank" rel="noopener noreferrer"` : '';
    return `<${tag} class="card news-card"${href}>
      <div class="news-top">${item.official ? '<span class="chip" style="margin-right:6px">CHÍNH THỨC</span>' : ''}<span class="score ${cls}">${esc(item.tone)}</span><span class="news-src">${esc(item.source)}</span><span class="news-time">${esc(relTime(item.publishedAt))}</span></div>
      <div class="news-title">${esc(item.title)}</div>
      <div class="news-tone">${esc(TONE_TEXT[item.tone] || '')}</div>
    </${tag}>`;
  }).join('');
}

// ---------- trợ lý ----------
function addBubble(kind, text, meta) {
  const log = $('#chat-log');
  const div = document.createElement('div');
  div.className = `bubble ${kind}`;
  div.innerHTML = `${meta ? `<div class="meta">${esc(meta)}</div>` : ''}${esc(text)}`;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
  return div;
}

async function askAssistant(question) {
  const q = String(question || '').trim();
  if (!q || state.chatBusy) return;
  state.chatBusy = true;
  $('#chat-send').disabled = true;
  addBubble('me', q, user.name);
  const typing = addBubble('bot', '', 'X Capital Agent');
  typing.insertAdjacentHTML('beforeend', '<span class="typing"><span></span><span></span><span></span></span>');
  try {
    const data = await postJson('/api/ai/chat', { question: q, symbol: SYMBOLS[prefs.symbol].analyzable ? prefs.symbol : 'XAUUSD', timeframe: prefs.tf, userEmail: user.email });
    typing.innerHTML = `<div class="meta">X Capital Agent · ${timeVN()}</div>${esc(data.answer || 'Chưa có câu trả lời.')}`;
    if (data.usage) { state.usage = data.usage; renderQuota(); }
  } catch (err) {
    typing.classList.add('err');
    typing.innerHTML = `<div class="meta">Lỗi</div>${esc(err.message === 'Failed to fetch' ? 'Không kết nối được máy chủ.' : err.message)}`;
    handleApiError(err);
  } finally {
    state.chatBusy = false;
    $('#chat-send').disabled = false;
    $('#chat-log').scrollTop = $('#chat-log').scrollHeight;
  }
}

// ---------- modal, hub, sheet ----------
function openModal(id) { document.getElementById(id)?.classList.add('open'); }
function closeModals() {
  $$('.modal-backdrop.open').forEach(m => {
    if (m.id === 'welcome-modal' && $('#welcome-hide')?.checked) localStorage.setItem(`${WELCOME_KEY}:${user.email}`, '1');
    m.classList.remove('open');
  });
}
function openQuotaModal(message) {
  if (message) $('#quota-text').textContent = message;
  openModal('quota-modal');
}

function openHub() {
  closeSheets();
  $('#hub-user').textContent = `${user.name}${user.email ? ` · ${user.email}` : ''}`;
  $('#hub-quota').textContent = quotaText();
  const s = latestSignal();
  $('#hub-signal').textContent = s
    ? `${s.symbol} ${TF_LABEL[s.timeframe] || s.timeframe} · ${s.direction === 'WAIT' ? 'WAIT' : s.orderType || s.direction} @ ${fmtSym(s.entry, s.symbol)} · ${(STATUS[s.status] || ['--'])[0]}`
    : 'Chưa có tín hiệu cho mã đang chọn.';
  const ev = nextEvent();
  $('#hub-event').textContent = ev ? `${dateTimeVN(ev.date)} · ${ev.country} · ${ev.title}` : 'Mở “Lịch kinh tế” để tải dữ liệu.';
  if (!state.calendar) loadCalendar().then(() => {
    const e = nextEvent();
    if (e) $('#hub-event').textContent = `${dateTimeVN(e.date)} · ${e.country} · ${e.title}`;
  });
  $('#hub').classList.add('open');
  $('#hub-backdrop').classList.add('open');
}
function closeHub() { $('#hub')?.classList.remove('open'); $('#hub-backdrop')?.classList.remove('open'); }
function closeSheets() { $('#m-more')?.classList.remove('open'); $('#sheet-backdrop')?.classList.remove('open'); }

// Mở chat Telegram với admin, ô nhập đã soạn sẵn tin nhắn (tham số ?text= của Telegram).
// Tự điền tên, tài khoản và gói hiện tại để admin tra cứu nhanh.
function telegramLink(kind = 'support') {
  const who = `Mình là ${user.name || 'khách hàng'} (tài khoản: ${user.email || '--'}, gói hiện tại: ${state.usage?.plan || user.plan || 'Free'}).`;
  const ask = kind === 'upgrade'
    ? 'Mình muốn được hỗ trợ nâng cấp / gia hạn tài khoản Bot AI Phân tích X Capital.'
    : 'Mình muốn được hỗ trợ về tài khoản Bot AI Phân tích X Capital.';
  return `${TELEGRAM_URL}?text=${encodeURIComponent(`Xin chào admin X Capital! ${who} ${ask} Cảm ơn admin!`)}`;
}
function openTelegram(kind) { window.open(telegramLink(kind), '_blank', 'noopener'); }

function maybeShowWelcome() {
  if (localStorage.getItem(`${WELCOME_KEY}:${user.email}`) === '1') return;
  if (sessionStorage.getItem('xc_welcome_shown') === '1') return;
  sessionStorage.setItem('xc_welcome_shown', '1');
  setTimeout(() => openModal('welcome-modal'), 600);
}

// ---------- sự kiện ----------
function handleAction(action, el) {
  switch (action) {
    case 'scan': runScan(); break;
    case 'show-result': toggleResultCard(); break;
    case 'refresh-structure': loadStructure(true); loadTimeframeStrip(); break;
    case 'refresh-calendar': state.calScrolled = false; loadCalendar(true); break;
    case 'toggle-cal-tv': calTvByUser = $('#cal-tv').hidden; showCalTv(calTvByUser); break;
    case 'refresh-news': loadNews(true); break;
    case 'refresh-pro': loadPro(true); break;
    case 'chart-mode': {
      const next = el.dataset.chartMode === 'plan' ? 'plan' : prefs.tvMode || 'native';
      if (el.dataset.chartMode === 'plan' || prefs.mode === 'plan') onControlChange('mode', next);
      break;
    }
    case 'plan-retry': state.charts.main = ''; mountChart('main'); break;
    case 'plan-reset': planChart?.resetView(); break;
    case 'popout': {
      const url = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(SYMBOLS[prefs.symbol].tv[prefs.source])}&interval=${encodeURIComponent(TV_INTERVAL[prefs.tf])}`;
      window.open(url, '_blank', 'noopener');
      break;
    }
    case 'open-hub': openHub(); break;
    case 'close-hub': closeHub(); break;
    case 'open-more': $('#m-more').classList.add('open'); $('#sheet-backdrop').classList.add('open'); break;
    case 'close-sheets': closeSheets(); break;
    case 'settings-mobile': closeSheets(); openModal('settings-modal'); break;
    case 'telegram': openTelegram(el?.dataset.tg); break;
    case 'show-welcome': closeHub(); openModal('welcome-modal'); break;
    case 'change-password': window.location.href = '/auth/login?change=1'; break;
    case 'close-modal': closeModals(); break;
    case 'logout': el.disabled = true; logout(); break;
    default: break;
  }
}

function bindEvents() {
  document.addEventListener('click', event => {
    const viewBtn = event.target.closest('[data-view]');
    if (viewBtn) { closeHub(); setView(viewBtn.dataset.view); return; }
    const actionEl = event.target.closest('[data-action]');
    if (actionEl) { event.preventDefault(); handleAction(actionEl.dataset.action, actionEl); return; }
    const row = event.target.closest('#history-body tr[data-id]');
    if (row) { showResult(row.dataset.id); return; }
    const promptBtn = event.target.closest('[data-prompt]');
    if (promptBtn) { askAssistant(promptBtn.dataset.prompt); return; }
    if (event.target.classList.contains('modal-backdrop')) closeModals();
  });

  $$('[data-bind]').forEach(sel => sel.addEventListener('change', () => onControlChange(sel.dataset.bind, sel.value)));
  $('#cal-filters').addEventListener('click', event => {
    const btn = event.target.closest('[data-filter]');
    if (!btn) return;
    state.calFilter = btn.dataset.filter;
    $$('#cal-filters .filter-btn').forEach(b => b.classList.toggle('active', b === btn));
    renderCalendar();
  });
  $('#chat-form').addEventListener('submit', event => {
    event.preventDefault();
    const input = $('#chat-input');
    const q = input.value;
    input.value = '';
    askAssistant(q);
  });
  ['#risk-balance', '#risk-percent'].forEach(id => $(id).addEventListener('change', readRiskInputs));
  $('#ladder-toggle').addEventListener('change', event => {
    prefs.ladder = event.target.checked;
    savePrefs();
    toast(prefs.ladder ? 'Đã bật chuỗi lệnh 3 tầng cho lần phân tích tiếp theo.' : 'Đã tắt chuỗi lệnh.');
  });

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') { closeModals(); closeHub(); closeSheets(); return; }
    const tag = (event.target.tagName || '').toLowerCase();
    if (['input', 'textarea', 'select'].includes(tag) || event.ctrlKey || event.metaKey || event.altKey) return;
    if (/^[1-7]$/.test(event.key)) setView(VIEWS[Number(event.key) - 1]);
    else if (event.key.toLowerCase() === 's') runScan();
    else if (event.key.toLowerCase() === 'h') openHub();
  });

  window.addEventListener('popstate', () => setView(viewFromPath(), { push: false }));
  window.addEventListener('pageshow', event => { if (event.persisted) loadUsage(); });
}

// ---------- đồng hồ ----------
function updateTickerClock() {
  const el = document.getElementById('tb-clock');
  if (el) el.textContent = timeVN();
}

// ---------- khởi động ----------
function init() {
  $('#risk-balance').value = prefs.balance;
  $('#risk-percent').value = prefs.risk;
  $('#ladder-toggle').checked = Boolean(prefs.ladder);
  pruneHistory();
  syncControls();
  bindEvents();
  renderQuota();
  renderSignalCard();
  renderHistory();
  setView(viewFromPath(), { push: false });
  if (location.pathname !== VIEW_PATH[state.view]) history.replaceState({ view: state.view }, '', VIEW_PATH[state.view]);

  buildTicker(CONFIG.WATCH_SYMBOLS, watchPrices);
  startQuotes({
    symbols: [...new Set([...CONFIG.WATCH_SYMBOLS.map(w => w.sym), ...Object.keys(SYMBOLS)])],
    onQuotes,
    onState: next => { feedState = next; if (next.state !== 'offline') feedAt = Date.now(); renderFeedState(); },
  });
  loadStructure();
  loadUsage();
  initTrade({
    esc,
    toast,
    price: v => fmt(v, 2),
    go: view => setView(view),
    findSignal: id => state.history.find(item => item.tradeSignalId === id),
    latestSignal: () => state.history.find(item => ['BUY', 'SELL'].includes(item.direction) && String(item.symbol).startsWith('XAU')),
    onData: () => renderSignalCard(),
  });
  updateTickerClock();
  setInterval(() => { if (!document.hidden) loadStructure(); }, STRUCTURE_REFRESH_MS);
  setInterval(() => { if (!document.hidden && state.view === 'calendar') loadCalendar(); }, 30000);
  // Xu hướng và phân tích chuyên sâu: làm mới mỗi phút khi đang xem Bản tín hiệu.
  setInterval(() => { if (!document.hidden && state.view === 'signals') { loadTrend(); loadPro(true); } }, 60000);
  setInterval(() => {
    updateCountdown();
    updateTickerClock();
    settleAll();
    updateResultCard();
    if (state.cooldownUntil && cooldownLeft() >= 0) updateScanButtons();
  }, 1000);
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveSeen(); else checkAccount(); });
  window.addEventListener('pagehide', saveSeen);
  // tab khác vừa ghi lịch sử: lấy bản mới, kẻo tab này ghi đè làm mất lệnh
  window.addEventListener('storage', e => { if (e.key === HISTORY_KEY) { state.history = loadHistory(); renderHistory(); renderSignalCard(); } });
  window.addEventListener('focus', checkAccount);
  window.addEventListener('pageshow', e => { if (e.persisted) checkAccount(); });
  maybeShowWelcome();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
