// Biểu đồ lệnh: nến thật + vùng lời/lỗ và các đường Entry, SL, TP của tín hiệu gần nhất.
// Thư viện Lightweight Charts (Apache-2.0) nằm sẵn trên máy chủ mình, chỉ tải khi mở biểu đồ này.
import { getJson } from './request/apiClient.js';

const LIB = '/js/vendor/lightweight-charts-5.4.0.js?v=5.4.0';
const BAR_SEC = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400 };
const VN = 7 * 3600;           // thư viện hiện giờ UTC nên dời sẵn sang giờ Việt Nam
const REFRESH_MS = 60000;
const STALE_MS = 180000;
const RIGHT_GAP = 10;
const COLOR = { entry: '#60a5fa', sl: '#fb7185', tp: '#2dd4bf', dim: '#64748b', up: '#22ab94', down: '#f23645' };

let library = null;
export function loadLibrary() {
  if (window.LightweightCharts) return Promise.resolve(window.LightweightCharts);
  library ??= new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = LIB;
    el.onload = () => resolve(window.LightweightCharts);
    el.onerror = () => { library = null; el.remove(); reject(new Error('Không tải được thư viện biểu đồ.')); };
    document.head.append(el);
  });
  return library;
}

// Hai vùng màu nằm dưới nến: xanh từ Entry tới TP xa nhất, đỏ từ Entry tới SL.
class PlanZone {
  constructor() {
    this.plan = null;
    this.barAt = () => null;
    this.views = [{ zOrder: () => 'bottom', renderer: () => ({ draw: target => this.draw(target) }) }];
  }
  attached({ chart, series, requestUpdate }) { this.chart = chart; this.series = series; this.requestUpdate = requestUpdate; }
  paneViews() { return this.views; }
  draw(target) {
    const { plan } = this;
    if (!plan) return;
    const scale = this.chart.timeScale();
    const x = sec => { const t = this.barAt(sec); return t === null ? 0 : scale.timeToCoordinate(t) ?? 0; };
    const y = price => this.series.priceToCoordinate(price);
    target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      const left = Math.max(0, x(plan.from));
      const right = plan.to ? Math.max(left + 6, x(plan.to)) : bitmapSize.width / hr;
      const band = (a, b, color) => {
        const ya = y(a), yb = y(b);
        if (ya === null || yb === null || right <= 0) return;
        ctx.fillStyle = color;
        ctx.fillRect(left * hr, Math.min(ya, yb) * vr, (right - left) * hr, Math.abs(yb - ya) * vr);
      };
      const entry = plan.entries[0].price;
      const a = plan.dead ? 0.05 : 0.09;
      if (Number.isFinite(plan.sl)) band(entry, plan.sl, `rgba(251,113,133,${a * 1.4})`);
      // vùng tới mỗi TP chồng lên nhau: càng gần Entry càng đậm
      plan.tps.forEach(tp => band(entry, tp.price, `rgba(45,212,191,${a * 0.7})`));
    });
  }
}

// root: khung chứa; formatPrice(giá); onStatus({ loading, error, note, source })
export function createPlanChart(root, { formatPrice, onStatus, onBar }) {
  let LWC = null, chart = null, series = null, zone = null, lines = [];
  let bars = [];               // giờ đã dời sang Việt Nam
  let key = '', symbol = '', tf = '', digits = 2;
  let plan = null, planKey = '';
  let loadedAt = 0, active = false, loading = null;
  let viewingOld = false;      // đang rê chuột trên nến cũ
  let autoView = true;         // khách tự kéo hoặc phóng thì thôi tự căn

  const last = () => bars[bars.length - 1];
  const bucket = sec => Math.floor(sec / BAR_SEC[tf]) * BAR_SEC[tf] + VN;

  // nến gần nhất không muộn hơn thời điểm sec; null nếu cũ hơn cả nến đầu
  function barAt(sec) {
    const t = bucket(sec);
    let lo = 0, hi = bars.length - 1, found = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].time <= t) { found = bars[mid].time; lo = mid + 1; } else hi = mid - 1;
    }
    return found;
  }

  // Kéo thang giá để thấy SL/TP, nhưng không ép nến bẹp dí khi mức giá quá xa.
  function autoscale(original) {
    const info = original();
    if (!info?.priceRange || !plan || plan.dead || !bars.length) return info;
    const range = chart.timeScale().getVisibleRange();
    const from = barAt(plan.from);
    if (range && from !== null && range.to < from) return info;
    let { minValue: min, maxValue: max } = info.priceRange;
    const cap = Math.max(max - min, last().close * 0.0005) * 5;
    [...plan.entries.map(e => e.price), plan.sl, ...plan.tps.map(t => t.price)]
      .filter(Number.isFinite)
      .sort((a, b) => Math.abs(a - last().close) - Math.abs(b - last().close))
      .forEach(price => {
        const lo = Math.min(min, price), hi = Math.max(max, price);
        if (hi - lo <= cap) { min = lo; max = hi; }
      });
    return { ...info, priceRange: { minValue: min, maxValue: max } };
  }

  function build() {
    const canvas = root.querySelector('.pc-canvas');
    const narrow = window.matchMedia('(max-width: 767px)').matches;
    chart = LWC.createChart(canvas, {
      autoSize: true,
      layout: { background: { color: '#0a0a0a' }, textColor: '#94a3b8', fontFamily: '"Be Vietnam Pro", "Segoe UI", sans-serif', fontSize: narrow ? 10 : 12, attributionLogo: true },
      grid: { vertLines: { color: 'rgba(38,50,68,.35)' }, horzLines: { color: 'rgba(38,50,68,.35)' } },
      crosshair: { mode: LWC.CrosshairMode.Normal },
      rightPriceScale: { borderColor: '#263244', scaleMargins: { top: narrow ? 0.22 : 0.14, bottom: 0.08 } },
      timeScale: { borderColor: '#263244', rightOffset: RIGHT_GAP, secondsVisible: false },
      localization: { locale: 'vi-VN', priceFormatter: formatPrice },
      // trên điện thoại vuốt dọc vẫn cuộn trang, vuốt ngang mới kéo biểu đồ
      handleScroll: { vertTouchDrag: false },
    });
    series = chart.addSeries(LWC.CandlestickSeries, {
      upColor: COLOR.up, downColor: COLOR.down, wickUpColor: COLOR.up, wickDownColor: COLOR.down, borderVisible: false,
      autoscaleInfoProvider: autoscale,
    });
    zone = new PlanZone();
    zone.barAt = barAt;
    series.attachPrimitive(zone);
    // khung chứa đổi cỡ (vừa mở trang, xoay điện thoại): căn lại, vì thư viện giữ nguyên độ rộng nến cũ
    chart.timeScale().subscribeSizeChange(() => { if (autoView) resetView(); });
    for (const type of ['pointerdown', 'wheel']) canvas.addEventListener(type, () => { autoView = false; }, { passive: true, capture: true });
    chart.subscribeCrosshairMove(p => {
      const bar = p.seriesData?.get(series);
      viewingOld = Boolean(bar && last() && bar.time !== last().time);
      onBar(viewingOld ? bar : last() || null);
    });
  }

  function drawPlan() {
    if (!series) return;
    lines.forEach(line => series.removePriceLine(line));
    lines = [];
    zone.plan = bars.length ? plan : null;
    if (zone.plan) {
      const add = (price, title, color, { dashed = false, width = 1 } = {}) => {
        if (!Number.isFinite(price)) return;
        const c = plan.dead ? COLOR.dim : color;
        lines.push(series.createPriceLine({ price, title, color: c, lineWidth: width, lineStyle: dashed ? LWC.LineStyle.Dashed : LWC.LineStyle.Solid, axisLabelVisible: true, axisLabelColor: c, axisLabelTextColor: '#0a0a0a' }));
      };
      plan.entries.forEach(e => add(e.price, e.label, COLOR.entry, { dashed: !e.filled, width: 2 }));
      add(plan.sl, 'SL', COLOR.sl, { width: 2 });
      plan.tps.forEach(t => add(t.price, t.label, COLOR.tp));
    }
    zone.requestUpdate?.();
    // đổi lại đúng giá trị cũ để thư viện tính lại thang giá theo các mức mới
    series.applyOptions({ autoscaleInfoProvider: autoscale });
  }

  function resetView() {
    autoView = true;
    if (!chart || !bars.length) return;
    const live = plan && !plan.dead;
    const width = chart.timeScale().width() || root.clientWidth;
    let count = Math.round(Math.min(110, Math.max(40, width / 6)));   // màn hẹp thì ít nến hơn để còn nhìn rõ
    if (live) {
      const from = barAt(plan.from);
      const index = bars.findIndex(b => b.time === from);
      if (index >= 0) count = Math.min(250, Math.max(count, bars.length - index + 20));
    }
    chart.priceScale('right').applyOptions({ autoScale: true });
    chart.timeScale().setVisibleLogicalRange({ from: bars.length - count, to: bars.length + (live ? Math.round(count * 0.35) : RIGHT_GAP) }); // có lệnh thì chừa chỗ để thấy vùng lời/lỗ
  }

  function load(first) {
    const wanted = key;
    if (loading?.key === wanted) return loading.promise;
    const job = { key: wanted };
    loading = job;
    if (first) onStatus({ loading: true });
    job.promise = (async () => {
      try {
        const [lib, data] = await Promise.all([loadLibrary(), getJson(`/api/market/candles?symbol=${symbol}&interval=${tf}`)]);
        if (wanted !== key || !active) return;
        LWC = lib;
        if (!chart) build();
        bars = data.bars.map(([t, open, high, low, close]) => ({ time: t + VN, open, high, low, close }));
        loadedAt = Date.now();
        if (first) {
          series.applyOptions({ priceFormat: { type: 'price', precision: digits, minMove: 1 / 10 ** digits } });
          chart.applyOptions({ timeScale: { timeVisible: tf !== '1d' } });
        }
        series.setData(bars);
        drawPlan();
        if (first) resetView();
        if (!viewingOld) onBar(last());
        onStatus({ source: data.source, basis: data.basis });
      } catch (err) {
        if (wanted !== key || !active) return;
        if (first || !bars.length) onStatus({ error: err.message });
        else if (Date.now() - loadedAt > STALE_MS) onStatus({ stale: loadedAt });
      } finally {
        if (loading === job) loading = null;
      }
    })();
    return job.promise;
  }

  setInterval(() => { if (active && !document.hidden && root.offsetParent) load(!bars.length); }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (active && !document.hidden) load(!bars.length); });

  return {
    show(next) {
      const nextKey = `${next.symbol}|${next.tf}`;
      active = true;
      if (nextKey === key && bars.length) { load(false); return; }
      ({ symbol, tf, digits } = next);
      key = nextKey;
      bars = [];
      viewingOld = false;
      if (series) { series.setData([]); drawPlan(); }
      load(true);
    },
    hide() { active = false; key = ''; },
    // giá đẩy từ máy chủ: cập nhật nến đang chạy
    tick(sym, price, status) {
      if (!active || sym !== symbol || !bars.length || !Number.isFinite(price) || status === 'closed' || loading?.key === key) return;
      const t = bucket(Date.now() / 1000);
      let bar = last();
      if (t < bar.time) return;
      if (t > bar.time) {
        // sang nến mới: mở bằng giá đang có rồi lấy lại nến chuẩn từ máy chủ
        bar = { time: t, open: price, high: price, low: price, close: price };
        bars.push(bar);
        setTimeout(() => { if (active) load(false); }, 11000);
      } else {
        bar.close = price;
        bar.high = Math.max(bar.high, price);
        bar.low = Math.min(bar.low, price);
      }
      series.update(bar);
      if (!viewingOld) onBar(bar);
    },
    setPlan(next) {
      const nextKey = JSON.stringify(next);
      if (nextKey === planKey) return;
      const fresh = next && next.id !== plan?.id;
      plan = next;
      planKey = nextKey;
      drawPlan();
      if (fresh) resetView();
    },
    resetView,
  };
}
