// Biểu đồ giá của sàn trong trang MT5: nến thật của tài khoản và các đường lệnh, SL, TP kèm số tiền.
import { loadLibrary } from './planChart.js';

const VN = 7 * 3600;
const COLOR = { up: '#26a69a', down: '#ef5350', buy: '#3b9dff', sell: '#ff5a5f', sl: '#f59e0b', tp: '#22c55e' };

export function createMt5Chart(root) {
  let chart = null; let series = null; let lines = []; let key = ''; let lineKey = '';

  function build(LWC) {
    chart = LWC.createChart(root, {
      autoSize: true,
      layout: { background: { color: '#0b0d11' }, textColor: '#94a3b8', fontFamily: '"Be Vietnam Pro", "Segoe UI", sans-serif', fontSize: 11, attributionLogo: true },
      grid: { vertLines: { color: 'rgba(100,116,139,.16)', style: LWC.LineStyle.Dashed }, horzLines: { color: 'rgba(100,116,139,.16)', style: LWC.LineStyle.Dashed } },
      rightPriceScale: { borderColor: '#263244', scaleMargins: { top: 0.12, bottom: 0.08 } },
      timeScale: { borderColor: '#263244', rightOffset: 6, timeVisible: true, secondsVisible: false },
      localization: { locale: 'vi-VN' },
      handleScroll: { vertTouchDrag: false },
    });
    series = chart.addSeries(LWC.CandlestickSeries, {
      upColor: COLOR.up, downColor: COLOR.down, wickUpColor: COLOR.up, wickDownColor: COLOR.down, borderVisible: false,
      // nới thang giá để thấy SL/TP, nhưng không ép nến bẹp dí khi mức giá quá xa
      autoscaleInfoProvider: original => {
        const info = original();
        if (!info?.priceRange) return info;
        let { minValue: min, maxValue: max } = info.priceRange;
        const cap = (max - min || 1) * 4;
        for (const { price } of lines.map(l => l.options())) {
          const lo = Math.min(min, price); const hi = Math.max(max, price);
          if (hi - lo <= cap) { min = lo; max = hi; }
        }
        return { ...info, priceRange: { minValue: min, maxValue: max } };
      },
    });
  }

  return {
    // levels: [{ price, title, kind: 'buy' | 'sell' | 'sl' | 'tp' }]
    async draw({ id, digits, candles, levels }) {
      const LWC = await loadLibrary();
      if (!chart) build(LWC);
      const fresh = id !== key;
      if (fresh) { key = id; series.applyOptions({ priceFormat: { type: 'price', precision: digits, minMove: 1 / 10 ** digits } }); }
      series.setData(candles.map(([t, open, high, low, close]) => ({ time: t + VN, open, high, low, close })));
      const next = JSON.stringify(levels);
      if (next !== lineKey) {
        lineKey = next;
        lines.forEach(l => series.removePriceLine(l));
        lines = levels.map(l => series.createPriceLine({ price: l.price, title: l.title, color: COLOR[l.kind], lineWidth: 1, lineStyle: ['buy', 'sell'].includes(l.kind) ? LWC.LineStyle.Dashed : LWC.LineStyle.Solid, axisLabelVisible: true, axisLabelColor: COLOR[l.kind], axisLabelTextColor: '#0b0d11' }));
      }
      if (fresh) chart.timeScale().setVisibleLogicalRange({ from: candles.length - (root.clientWidth < 520 ? 55 : 110), to: candles.length + 6 });
    },
  };
}
