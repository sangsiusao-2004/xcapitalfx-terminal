// Dịch vụ tín hiệu v2: phân tích ĐÚNG khung thời gian người dùng chọn (M1 → 1D),
// lấy dữ liệu, chạy trendEngine, lọc tin mạnh, trả về đúng định dạng giao diện đang dùng.
const engine = require('./trendEngine');
const marketService = require('./marketService');
const feedService = require('./feedService');
const STATS = require('./backtestStats');
const { trendPullbackPlan, PULLBACK_STATS } = require('./pullbackSignal');
const proAnalysis = require('./proAnalysis');

/*
 Cho phép ra Entry/SL/TP ở khung nào, dựa trên backtest riêng từng khung (backtestStats.js):
 - proven / promising: ra lệnh bình thường.
 - neutral: ra lệnh, kèm cảnh báo lịch sử hoà vốn.
 - losing: vẫn phân tích, nêu thiên hướng, nhưng KHÔNG đưa Entry/SL/TP vì backtest cho thấy
   lệnh ở khung này thua chắc sau phí. Muốn vẫn cho ra lệnh thì đổi thành true (tự chịu rủi ro).
*/
const TRADE_ON_LOSING_TIMEFRAMES = false;

const NEWS_BEFORE_MS = 30 * 60000;
const NEWS_AFTER_MS = 60 * 60000;
const CACHE_MS = 30000;
const cache = new Map();

// Nguồn nến: XAUUSDT (hợp đồng vàng) ưu tiên, PAXG dự phòng (kể cả máy chủ bị chặn Binance chính).
function sourcesFor(interval) {
  return [
    { name: 'Binance XAUUSDT', base: 'https://fapi.binance.com/fapi/v1/klines', symbol: 'XAUUSDT', max: 1500 },
    { name: 'Binance PAXGUSDT', base: 'https://api.binance.com/api/v3/klines', symbol: 'PAXGUSDT', max: 1000 },
    { name: 'Binance PAXGUSDT', base: 'https://data-api.binance.vision/api/v3/klines', symbol: 'PAXGUSDT', max: 1000 },
  ].map(s => ({ ...s, interval }));
}

// Số nến gốc cần tải để dựng đủ nến của khung (vàng nghỉ cuối tuần nên lấy dư).
function sourceCountFor(params) {
  const sourceMs = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '30m': 1800e3, '1h': 3600e3 }[params.source];
  const perBar = Math.max(1, Math.round(params.barMs / sourceMs));
  const weekendGap = Math.ceil((50 * 3600e3) / sourceMs); // vàng nghỉ ~49 giờ cuối tuần
  return Math.min(Math.ceil(params.replayBars * perBar * 1.45) + weekendGap, 7000);
}

async function fetchPage(src, limit, endTime) {
  const url = `${src.base}?symbol=${src.symbol}&interval=${src.interval}&limit=${limit}${endTime ? `&endTime=${endTime}` : ''}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rows = await res.json();
  if (!Array.isArray(rows)) throw new Error('dữ liệu không hợp lệ');
  return rows.map(r => ({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4] }));
}

async function fetchSource(params) {
  const want = sourceCountFor(params);
  const key = `${params.source}:${want}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  let lastErr;
  for (const src of sourcesFor(params.source)) {
    try {
      let rows = [];
      let endTime = null;
      while (rows.length < want) {
        const page = await fetchPage(src, Math.min(src.max, want - rows.length), endTime);
        if (!page.length) break;
        rows = page.concat(rows);
        endTime = page[0].t - 1;
        if (page.length < Math.min(src.max, want)) break;
      }
      if (rows.length < 200) throw new Error('không đủ nến');
      const value = { candles: rows, live: rows[rows.length - 1].c, source: src.name };
      cache.set(key, { at: Date.now(), value });
      return value;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`Không lấy được dữ liệu nến vàng (${lastErr?.message || 'lỗi mạng'})`);
}

const timeVN = ms => new Date(ms).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', hour12: false });
const r2 = v => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const fmt = v => (Number.isFinite(v) ? v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '--');
function durationText(ms) {
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} phút`;
  if (min < 1440) return `${Math.round(min / 60)} giờ`;
  return `${Math.round(min / 1440)} ngày`;
}

async function upcomingHighImpactUsd(now) {
  try {
    const cal = await feedService.getCalendar();
    return cal.events.find(e => e.country === 'USD' && e.impact === 'High'
      && new Date(e.date).getTime() - now <= NEWS_BEFORE_MS
      && now - new Date(e.date).getTime() <= NEWS_AFTER_MS) || null;
  } catch {
    return null; // lịch lỗi: không chặn tín hiệu
  }
}

// Gói số liệu backtest của khung để giao diện hiển thị (thắng lịch sử, kỳ vọng...).
function backtestFor(tf) {
  const s = STATS[tf];
  if (!s) return null;
  return {
    timeframe: tf,
    period: /1H/.test(s.data) ? '2020–2026' : '2024–2026',
    data: s.data,
    trades: s.trades,
    perYear: s.perYear,
    winRate: s.winRate,
    expectancyR: s.expectancyR,
    ci95: s.ci95,
    avgWinR: s.avgWinR,
    maxDrawdownR: s.maxDrawdownR,
    longestLosingStreak: s.longestLosingStreak,
    tier: s.tier,
  };
}

function historyLine(tf) {
  const s = STATS[tf];
  if (!s) return '';
  const sign = s.expectancyR >= 0 ? '+' : '';
  const verdict = {
    proven: 'có lợi thế thống kê rõ',
    promising: 'các giai đoạn đều dương nhưng chưa đủ chắc chắn',
    neutral: 'lịch sử hoà vốn — chưa chứng minh được lợi thế',
    losing: 'lịch sử THUA sau phí',
  }[s.tier];
  return `Lịch sử khung ${s.label} (${s.data}): ${s.trades} lệnh, thắng ${s.winRate}%, trung bình ${sign}${s.expectancyR}R mỗi lệnh sau phí — ${verdict}. `
    + `Có lúc thua ${s.longestLosingStreak} lệnh liên tiếp.`;
}

// Gợi ý khung gần nhất có lợi thế cho người muốn lướt sóng / giữ lệnh.
function betterTimeframe(tf) {
  const order = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];
  const i = order.indexOf(tf);
  const good = order.filter(k => ['proven', 'promising'].includes(STATS[k]?.tier));
  return good.sort((a, b) => Math.abs(order.indexOf(a) - i) - Math.abs(order.indexOf(b) - i))[0] || '4h';
}

// Nến đã đóng (thang giá OANDA) đủ dài cho lệnh chờ theo xu hướng (cần ≥ 210 nến của khung).
async function pullbackBars(params, now, basis) {
  const data = await fetchSource({ ...params, replayBars: 280 });
  return engine.toClosedBars(data.candles, now, params).map(b => ({ t: b.t, o: b.o + basis, h: b.h + basis, l: b.l + basis, c: b.c + basis }));
}

function pullbackResponse({ sym, tf, params, pb, priceNow, common, contextLine }) {
  const { plan, dir, stats } = pb;
  const buy = dir === 'BUY';
  const dirText = buy ? 'MUA' : 'BÁN';
  const L = params.label;
  const limit = plan.entryType === 'pullback';
  const orderName = buy ? 'BUY LIMIT' : 'SELL LIMIT';
  const f = pb.levels.features;
  const trigger = `Xu hướng ${L} ${buy ? 'TĂNG' : 'GIẢM'}: EMA50 ${buy ? 'trên' : 'dưới'} EMA200, cấu trúc ${f.structure.toLowerCase()}, ADX ${f.adx14}, RSI ${f.rsi14}. `
    + (limit
      ? `Chờ giá hồi về vùng ${buy ? 'hỗ trợ' : 'kháng cự'} ${fmt(plan.entryZone.from)} – ${fmt(plan.entryZone.to)} rồi ${dirText} theo xu hướng.`
      : `Không có vùng hồi gần: chờ giá nhích ${buy ? 'xuống' : 'lên'} nhẹ (khoảng 0.1 ATR) rồi ${dirText} theo xu hướng, không đuổi giá.`);
  const planText = `Đặt lệnh chờ ${orderName} tại ${fmt(plan.entry)} (giữa vùng ${fmt(plan.entryZone.from)} – ${fmt(plan.entryZone.to)}). `
    + `Dừng lỗ ${fmt(plan.stopLoss)} (${plan.riskPips} pip, sau ${buy ? 'đáy' : 'đỉnh'} cấu trúc). Chốt lời 1 ${fmt(plan.takeProfit[0])} (R:R ${plan.rr[0]}), chốt lời 2 ${fmt(plan.takeProfit[1])} (R:R ${plan.rr[1]}). `
    + `Lệnh chờ hết hiệu lực lúc ${timeVN(Date.parse(plan.validUntil))}; quá hạn chưa khớp thì huỷ. Chạm TP1 thì dời dừng lỗ về giá vào.`;
  return {
    engine: 'v2',
    setup: 'trend-pullback',
    symbol: sym,
    timeframe: tf,
    style: params.style,
    direction: dir,
    orderType: `${dir} LIMIT`,
    confidence: Math.round(stats.winRate),
    entry: plan.entry,
    entryZone: plan.entryZone,
    stopLoss: plan.stopLoss,
    takeProfit1: plan.takeProfit[0],
    takeProfit2: plan.takeProfit[1],
    takeProfit3: null,
    validUntil: Date.parse(plan.validUntil),
    price: priceNow,
    source: common.source,
    watch: common.watch,
    nextCheckAt: common.nextCheckAt,
    structure: trigger,
    entryReason: planText,
    conclusion: `${trigger}\n${planText}${contextLine ? `\n${contextLine}` : ''}\n${pb.statsLine}`,
    mtf: { bias: dir, setup: dir, entry: dir, aligned: true, reason: trigger },
    backtest: {
      timeframe: tf, period: '2024–2026', data: 'XAUUSDT/PAXG nến 1 phút 12/2024–12/2026 (lệnh chờ theo xu hướng)',
      trades: stats.trades, perYear: stats.perYear, winRate: stats.winRate, expectancyR: stats.expectancyR, tier: 'promising',
    },
  };
}

function waitResponse(symbol, tf, reason, extra = {}) {
  return {
    engine: 'v2',
    symbol,
    timeframe: tf,
    direction: 'WAIT',
    orderType: 'WAIT',
    confidence: 0,
    entry: extra.price ?? null,
    stopLoss: null,
    takeProfit1: null,
    takeProfit2: null,
    takeProfit3: null,
    structure: reason,
    conclusion: reason,
    entryReason: reason,
    mtf: { bias: 'WAIT', setup: 'WAIT', entry: 'WAIT', aligned: false, reason },
    backtest: backtestFor(tf),
    ...extra,
  };
}

async function analyzeCore({ symbol, timeframe }) {
  const sym = String(symbol || '').trim().toUpperCase();
  const tf = engine.normalizeTf(timeframe);
  const params = engine.paramsFor(tf);
  const L = params.label;
  if (sym !== 'XAUUSD') {
    return waitResponse(sym || '--', tf, `Chưa có thuật toán đã kiểm chứng cho ${sym || 'mã này'}. Hiện chỉ phát tín hiệu cho XAUUSD; mã khác luôn ĐỨNG NGOÀI để bảo vệ vốn.`);
  }

  const now = Date.now();
  const [data, oanda, news] = await Promise.all([
    fetchSource(params),
    marketService.getTicker24h('XAUUSD').catch(() => null),
    upcomingHighImpactUsd(now),
  ]);

  // Nến lấy từ Binance; quy đổi mọi mức giá sang giá OANDA bằng chênh lệch hiện tại.
  const oandaPrice = Number(oanda?.price);
  const basis = Number.isFinite(oandaPrice) ? oandaPrice - data.live : 0;
  const px = v => r2(v + basis);
  const d = engine.decide(data.candles, data.live, now, params);
  const priceNow = Number.isFinite(oandaPrice) ? r2(oandaPrice) : r2(data.live);
  const sourceTf = params.source === tf ? L : `${params.source.toUpperCase()}→${L}`;
  const source = `${data.source} ${sourceTf}${basis ? `, quy đổi giá OANDA (${basis >= 0 ? '+' : ''}${basis.toFixed(2)})` : ''}`;
  const common = { price: priceNow, source, style: params.style, watch: { high: px(d.channelHigh), low: px(d.channelLow) }, nextCheckAt: d.nextBarClose };

  if (d.state === 'no-data') return waitResponse(sym, tf, d.reason, common);

  const channelText = `Kênh 20 nến ${L}: đỉnh ${fmt(px(d.channelHigh))} – đáy ${fmt(px(d.channelLow))}.`;
  const nextText = `Nến ${L} kế tiếp đóng lúc ${timeVN(d.nextBarClose)}.`;
  const tier = STATS[tf]?.tier;
  const better = betterTimeframe(tf);
  const betterText = `Muốn ${tf === '1m' || tf === '5m' || tf === '15m' ? 'lướt sóng' : 'giao dịch'} có lợi thế hơn, hãy chọn khung ${engine.paramsFor(better).label}.`;

  if (d.direction !== 'WAIT' && news) {
    const reason = `Có tín hiệu ${d.direction === 'BUY' ? 'MUA' : 'BÁN'} trên ${L} nhưng sắp/đang có tin USD tác động mạnh: ${news.title} lúc ${timeVN(new Date(news.date).getTime())}. `
      + 'Đứng ngoài từ 30 phút trước đến 60 phút sau tin vì giá có thể giật mạnh và giãn spread.';
    return waitResponse(sym, tf, reason, common);
  }

  // Thiên hướng hiện tại của hệ thống ở khung này (để mọi khung đều có nhận định).
  const biasDir = d.direction !== 'WAIT' ? d.direction : d.running?.dir || null;
  const biasText = biasDir ? `Thiên hướng ${L}: ${biasDir === 'BUY' ? 'TĂNG' : 'GIẢM'}.` : `Thiên hướng ${L}: đi ngang, chưa rõ xu hướng.`;

  if (d.direction === 'WAIT') {
    let reason;
    if (d.state === 'flat') {
      reason = `${biasText} Chưa có phá vỡ. ${channelText} MUA khi một nến ${L} đóng trên ${fmt(px(d.channelHigh))}, BÁN khi đóng dưới ${fmt(px(d.channelLow))}. ${nextText}`;
    } else {
      const run = d.running;
      const dirText = run.dir === 'BUY' ? 'MUA' : 'BÁN';
      const why = d.state === 'stopped' ? 'giá đã chạm dừng lỗ của lệnh này'
        : d.state === 'chased' ? 'giá đã chạy quá 1 ATR so với điểm phá vỡ'
          : `tín hiệu đã quá ${durationText(params.freshBars * params.barMs)}`;
      reason = `${biasText} Hệ thống đang theo lệnh ${dirText} mở lúc ${timeVN(run.openedAt)} (giá vào ${fmt(px(run.entry))}, dừng lỗ hiện tại ${fmt(px(run.stop))}, chốt lời ${fmt(px(run.target))}). `
        + `Không vào đuổi vì ${why}. Chờ phá vỡ mới. ${nextText}`;
    }
    // Không có phá vỡ mới → thử nguồn Entry thứ hai: lệnh chờ theo xu hướng (khung đã kiểm chứng).
    let pbNote = '';
    if (PULLBACK_STATS[tf]) {
      if (news) {
        pbNote = `Lệnh chờ theo xu hướng: tạm dừng vì sắp/đang có tin USD mạnh (${news.title} lúc ${timeVN(new Date(news.date).getTime())}).`;
      } else {
        try {
          const bars = await pullbackBars(params, now, basis);
          const pb = trendPullbackPlan({ bars, tf, price: priceNow, nowMs: now, runningDir: d.running && d.state !== 'stopped' ? d.running.dir : null });
          if (pb && !pb.none) {
            const contextLine = d.state === 'flat' ? `Kênh 20 nến ${L}: ${fmt(px(d.channelLow))} – ${fmt(px(d.channelHigh))}.` : `Lệnh phá vỡ kênh ${d.running.dir === 'BUY' ? 'MUA' : 'BÁN'} mở lúc ${timeVN(d.running.openedAt)} vẫn đang chạy cùng chiều.`;
            return pullbackResponse({ sym, tf, params, pb, priceNow, common, contextLine });
          }
          if (pb && pb.none) pbNote = `Lệnh chờ theo xu hướng: ${pb.reason}`;
        } catch (err) {
          pbNote = '';
        }
      }
    } else if (tf === '1m' || tf === '5m') {
      pbNote = 'Khung này chưa có cách vào lệnh nào có lãi sau phí trong backtest. Muốn có điểm vào thường xuyên hơn, chọn M15 hoặc M30 (khoảng 2–3 lệnh chờ mỗi ngày).';
    }
    const fullReason = pbNote ? `${reason}\n${pbNote}` : reason;
    return waitResponse(sym, tf, fullReason, { ...common, conclusion: `${fullReason}\n${historyLine(tf)}`, mtf: { bias: biasDir || 'WAIT', setup: 'WAIT', entry: 'WAIT', aligned: false, reason } });
  }

  const buy = d.direction === 'BUY';
  const dirText = buy ? 'MUA' : 'BÁN';
  const trigger = `Nến ${L} đóng lúc ${timeVN(d.openedAt)} ${buy ? 'vượt lên trên đỉnh' : 'thủng xuống dưới đáy'} 20 nến trước (${fmt(px(buy ? d.channelHigh : d.channelLow))}) → phá vỡ ${dirText} theo xu hướng.`;

  // Khung có lịch sử thua sau phí: vẫn báo nhận định nhưng không đưa điểm vào lệnh.
  if (tier === 'losing' && !TRADE_ON_LOSING_TIMEFRAMES) {
    const reason = `${biasText} ${trigger} Tuy nhiên backtest khung ${L} cho thấy lệnh phá vỡ ở tốc độ này THUA sau phí `
      + `(dừng lỗ chỉ khoảng ${STATS[tf].medianRiskUsd} USD nên spread ăn phần lớn lợi nhuận), nên không đưa Entry/SL/TP. ${betterText}`;
    return waitResponse(sym, tf, reason, { ...common, conclusion: `${reason}\n${historyLine(tf)}`, mtf: { bias: d.direction, setup: 'WAIT', entry: 'WAIT', aligned: false, reason } });
  }

  const entry = priceNow;
  const stopLoss = px(d.stopLoss);
  const takeProfit = px(d.takeProfit);
  if (!(buy ? stopLoss < entry && takeProfit > entry : stopLoss > entry && takeProfit < entry)) {
    return waitResponse(sym, tf, `Mức giá hiện tại đã vượt khỏi vùng an toàn của tín hiệu. ${channelText} ${nextText}`, common);
  }
  const plan = `Vào lệnh thị trường quanh ${fmt(entry)}. Dừng lỗ ${fmt(stopLoss)} (2 ATR ${L}). Chốt lời ${fmt(takeProfit)} (3 lần rủi ro). `
    + `Sau mỗi nến ${L}, dời dừng lỗ theo ${buy ? 'đáy' : 'đỉnh'} 10 nến gần nhất (bấm phân tích lại để xem mức mới). `
    + `Tín hiệu hết hiệu lực lúc ${timeVN(d.validUntil)}; sau thời điểm đó không vào đuổi.`;
  const warn = tier === 'neutral' ? `\nLưu ý: khung ${L} lịch sử hoà vốn sau phí. ${betterText}` : '';
  return {
    engine: 'v2',
    symbol: sym,
    timeframe: tf,
    style: params.style,
    direction: d.direction,
    orderType: buy ? 'BUY' : 'SELL',
    confidence: Math.round(STATS[tf]?.winRate || 0),
    entry,
    stopLoss,
    takeProfit1: takeProfit,
    takeProfit2: null,
    takeProfit3: null,
    validUntil: d.validUntil,
    price: priceNow,
    source,
    watch: common.watch,
    nextCheckAt: d.nextBarClose,
    structure: trigger,
    entryReason: plan,
    conclusion: `${trigger}\n${plan}${warn}\n${historyLine(tf)}`,
    mtf: { bias: d.direction, setup: d.direction, entry: d.direction, aligned: true, reason: trigger },
    backtest: backtestFor(tf),
  };
}

// Tín hiệu từ PHÂN TÍCH CHUYÊN SÂU (hội tụ nhiều chỉ báo) khi hai thuật toán đã kiểm chứng đang đứng ngoài.
function proResponse(pro, base) {
  const s = pro.setup;
  const buy = s.direction === 'BUY';
  const plan = `${s.entryType === 'pullback' ? `Đặt ${s.orderType} tại ${fmt(s.entry)} (vùng hội tụ ${s.confluence.join(' + ')}: ${fmt(s.entryZone.from)} – ${fmt(s.entryZone.to)})` : `Vào ${buy ? 'MUA' : 'BÁN'} quanh ${fmt(s.entry)}`}. `
    + `Dừng lỗ ${fmt(s.stopLoss)} (${s.riskPips} pip). Chốt lời 1 ${fmt(s.takeProfit[0])} (R:R ${s.rr[0]}), chốt lời 2 ${fmt(s.takeProfit[1])} (R:R ${s.rr[1]}). ${s.invalidation} Chạm TP1 thì dời dừng lỗ về giá vào.`;
  const warn = pro.warnings.length ? `\nLưu ý: ${pro.warnings.join(' ')}` : '';
  const ctx = base && base.structure ? `\nThuật toán phá vỡ kênh: ${String(base.structure).split('\n')[0]}` : '';
  return {
    engine: 'pro', setup: 'pro-confluence', symbol: pro.symbol, timeframe: pro.timeframe, style: base?.style,
    direction: s.direction, orderType: s.orderType, confidence: Math.abs(pro.score), score: pro.score, bias: pro.bias,
    entry: s.entry, entryZone: s.entryZone, stopLoss: s.stopLoss, takeProfit1: s.takeProfit[0], takeProfit2: s.takeProfit[1], takeProfit3: null,
    validUntil: s.validUntil, price: pro.price, source: pro.source, watch: base?.watch, nextCheckAt: base?.nextCheckAt,
    structure: pro.summary, entryReason: plan,
    conclusion: `${pro.summary}\n${plan}${warn}${ctx}`,
    mtf: { bias: s.direction, setup: s.direction, entry: s.direction, aligned: true, reason: pro.summary },
    backtest: null,
  };
}

const PRO_ONLY = new Set(['BTCUSDT']);

async function analyzeSignal({ symbol, timeframe }) {
  const sym = String(symbol || '').trim().toUpperCase();
  const tf = engine.normalizeTf(timeframe);
  const base = PRO_ONLY.has(sym) ? null : await analyzeCore({ symbol: sym, timeframe: tf });
  if (base && base.direction !== 'WAIT') return base;
  if (!proAnalysis.SYMBOLS[sym]) return base;
  // Đứng ngoài khi có tin USD mạnh (30 phút trước → 60 phút sau), giống luật của thuật toán chính.
  if (sym === 'XAUUSD' && await upcomingHighImpactUsd(Date.now())) return base;
  let pro;
  try { pro = await proAnalysis.analyze({ symbol: sym, timeframe: tf }); }
  catch (err) { return base || waitResponse(sym, tf, `Chưa lấy được dữ liệu để phân tích ${sym}: ${err.message}`); }
  if (pro.setup && pro.setup.good) return proResponse(pro, base);
  // Không đủ điều kiện vào lệnh: vẫn trả nhận định chuyên sâu + kịch bản thay cho câu "Wait" trống.
  const scen = pro.scenarios ? pro.scenarios.map(x => `${x.direction === 'BUY' ? 'MUA' : 'BÁN'} khi ${x.trigger}: vào ${fmt(x.entry)}, SL ${fmt(x.stopLoss)}, TP ${fmt(x.takeProfit[0])}`).join('. ') : '';
  const extra = [pro.summary, scen && `Kịch bản: ${scen}.`, pro.warnings.length && `Lưu ý: ${pro.warnings.join(' ')}`].filter(Boolean).join('\n');
  if (base) return { ...base, conclusion: `${base.conclusion}\n${extra}`, proBias: pro.bias, proScore: pro.score };
  return waitResponse(sym, tf, extra, { price: pro.price, source: pro.source });
}

module.exports = { analyzeSignal, analyzeCore, TRADE_ON_LOSING_TIMEFRAMES };
