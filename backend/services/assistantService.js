// Trợ lý phân tích X Capital: trả lời theo MẪU với SỐ LIỆU THẬT lấy ngay lúc hỏi
// (giá, xu hướng, tín hiệu, lịch kinh tế, tin tức, thống kê backtest). Không bịa nhận định.
// Câu hỏi ngoài mẫu: nếu bật Claude thì hỏi Claude kèm số liệu thật; nếu không thì trả lời bằng
// ảnh chụp thị trường hiện tại và mời liên hệ người hỗ trợ.
const { CONFIG } = require('../config');
const marketService = require('./marketService');
const feedService = require('./feedService');
const signalService = require('./signalServiceV2');
const STATS = require('./backtestStats');

const SUPPORT = 'Telegram @VipLEVIATHANFX';
const SUPPORT_LINE = `Cần trao đổi kỹ hơn, bạn nhắn người hỗ trợ qua ${SUPPORT} nhé.`;
const DISCLAIMER = 'Chỉ là phân tích tham khảo, không phải lời khuyên đầu tư. Luôn đặt dừng lỗ.';
const OZ_PER_LOT = 100; // XAUUSD: 1 lot = 100 oz → giá đi 1 USD = 100 USD mỗi lot
const CONTEXT_TIMEOUT_MS = 9000;

const TF_LABEL = { '1m': 'M1', '5m': 'M5', '15m': 'M15', '30m': 'M30', '1h': 'H1', '4h': 'H4', '1d': 'D1' };
const normalize = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'd').toLowerCase();
const fmt = (n, d = 2) => (Number.isFinite(Number(n)) ? Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '--');
const timeVN = iso => new Date(iso).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });

function withTimeout(promise, ms = CONTEXT_TIMEOUT_MS) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);
}
const safe = p => withTimeout(p).catch(() => null);

// ----------------------------------------------------------------------------
// Nhận diện ý định (không dấu, nhiều cách hỏi). Điểm cao nhất thắng.
// ----------------------------------------------------------------------------
const INTENTS = [
  { id: 'level', re: [/bat (day|dinh)|(mua|ban|buy|sell|vao|canh|cho) (o|tai|quanh|vung|muc)? ?(gia )?\d{3,6}/, /(vung|muc|moc|gia) \d{3,6}/] },
  { id: 'greeting', re: [/^(xin )?chao\b|^hello\b|^hi\b|^hey\b|^alo\b/, /ban (la ai|lam duoc gi)|giup (duoc )?gi/] },
  { id: 'lot', re: [/\blot\b|khoi luong|vao bao nhieu|danh bao nhieu|quan ly von|size lenh|position size/, /\brisk\b|rui ro bao nhieu|\d+ ?%/, /(von|tai khoan|account)\s*\$?\d/] },
  { id: 'pip', re: [/\bpips?\b|\bgia la gi\b|1 gia\b|bao nhieu (do|usd) (la|=)/] },
  { id: 'winrate', re: [/ti le thang|ty le thang|win ?rate|chinh xac|backtest|uy tin|co lua|hieu qua|lai that/] },
  { id: 'timeframe', re: [/khung nao|khung gio|scalp|luot song|\bhold\b|giu lenh|swing|danh ngan|dai han|ngan han/] },
  { id: 'standAside', re: [/dung ngoai|khong nen vao|khi nao (nghi|tranh)|tranh giao dich|nen nghi/] },
  { id: 'scenario', re: [/kich ban|\blong\b|\bshort\b|nen mua|nen ban|\bbuy\b|\bsell\b|vao lenh|diem vao|\bentry\b|tin hieu|setup|\btp\b|\bsl\b|chot loi|dung lo|cat lo/] },
  { id: 'calendar', re: [/lich|tin kinh te|\bcpi\b|\bnfp\b|non ?farm|fomc|\bfed\b|lai suat|lam phat|viec lam|\bppi\b|\bgdp\b|sap ra tin|tin gio/] },
  { id: 'news', re: [/tin tuc|tin moi|\bnews\b|bao chi|dien bien|co tin gi/] },
  { id: 'structure', re: [/cau truc|xu huong|\btrend\b|thi truong (dang|the nao|ra sao)|tom tat|nhan dinh|phan tich|tang hay giam|di ngang/] },
  { id: 'price', re: [/\bgia\b|bao nhieu tien|\bprice\b|dang o dau|hien tai/] },
  { id: 'account', re: [/\bgoi\b|\bvip\b|premium|\bpro\b|nang cap|gia han|\bluot\b|quota|tai khoan|mat khau|dang nhap|thanh toan|phi dich vu|dang ky/] },
  { id: 'psychology', re: [/tam ly|chay (tai khoan|tk)|gong lo|\bfomo\b|tra thu|thua (\d+ )?lenh (lien|lien tiep)|thua lien tiep|thua hoai|ky luat|so hai|tham lam|nan|chan nan/] },
  { id: 'howto', re: [/huong dan|cach dung|su dung|dung the nao|lam sao de|bat dau/] },
];

function detectIntent(question) {
  const q = normalize(question);
  let best = null;
  INTENTS.forEach((intent, order) => {
    const score = intent.re.reduce((n, re) => n + (re.test(q) ? 1 : 0), 0);
    if (score && (!best || score > best.score || (score === best.score && order < best.order))) best = { id: intent.id, score, order };
  });
  return best ? best.id : null;
}

// ----------------------------------------------------------------------------
// Thu thập số liệu thật (song song, có hạn giờ; nguồn nào lỗi thì bỏ qua).
// ----------------------------------------------------------------------------
async function gatherContext(symbol, timeframe, needs) {
  const want = k => needs.includes(k);
  const [ticker, structure, structureH4, signal, calendar, news] = await Promise.all([
    want('price') ? safe(marketService.getTicker24h(symbol)) : null,
    want('structure') ? safe(marketService.getMarketStructure(symbol, '1h')) : null,
    want('structure') ? safe(marketService.getMarketStructure(symbol, '4h')) : null,
    want('signal') ? safe(signalService.analyzeSignal({ symbol, timeframe })) : null,
    want('calendar') ? safe(feedService.getCalendar()) : null,
    want('news') ? safe(feedService.getNews(symbol)) : null,
  ]);
  return { symbol, timeframe, ticker, structure, structureH4, signal, calendar, news };
}

const NEEDS = {
  greeting: [], lot: ['signal'], pip: [], winrate: [], timeframe: [], account: [], psychology: [], howto: [],
  level: ['signal', 'structure', 'price'], standAside: ['calendar', 'structure'], scenario: ['signal', 'calendar'], calendar: ['calendar'],
  news: ['news'], structure: ['structure', 'price'], price: ['price', 'structure'],
  fallback: ['price', 'structure', 'signal', 'calendar', 'news'],
};

// ----------------------------------------------------------------------------
// Các đoạn dựng câu trả lời từ số liệu
// ----------------------------------------------------------------------------
const TREND_VI = { Uptrend: 'TĂNG', Downtrend: 'GIẢM', Sideway: 'ĐI NGANG', Sideways: 'ĐI NGANG', Range: 'ĐI NGANG' };
const trendVi = t => TREND_VI[t] || t || '--';

function priceLine(ctx) {
  const t = ctx.ticker;
  const p = t?.price ?? ctx.structure?.price ?? ctx.signal?.price;
  if (!Number.isFinite(Number(p))) return null;
  const ch = Number(t?.changePercent ?? t?.change ?? ctx.structure?.change);
  return `Giá ${ctx.symbol} hiện tại: ${fmt(p)}${Number.isFinite(ch) ? ` (${ch >= 0 ? '+' : ''}${ch.toFixed(2)}% trong 24h)` : ''}.`;
}

function structureLines(ctx) {
  const out = [];
  for (const [label, s] of [['H1', ctx.structure], ['H4', ctx.structureH4]]) {
    if (!s) continue;
    const adxText = Number.isFinite(s.adx) ? (s.adx >= 25 ? `ADX ${s.adx} (xu hướng mạnh)` : s.adx >= 20 ? `ADX ${s.adx} (xu hướng vừa)` : `ADX ${s.adx} (yếu, dễ đi ngang)`) : '';
    out.push(`• ${label}: các đường EMA xếp ${trendVi(s.trend)}, ${adxText}, RSI ${s.rsi}, biến động ${s.volatility === 'High' ? 'cao' : s.volatility === 'Low' ? 'thấp' : 'bình thường'}.`);
  }
  return out;
}

function nextHighImpact(cal, hours = 48) {
  if (!cal) return [];
  const now = Date.now();
  return cal.events.filter(e => e.impact === 'High' && e.country === 'USD' && new Date(e.date).getTime() > now && new Date(e.date).getTime() < now + hours * 3600000);
}
function releasedToday(cal) {
  if (!cal) return [];
  const now = Date.now();
  return cal.events.filter(e => e.country === 'USD' && e.actual && (e.impact === 'High' || e.impact === 'Medium') && now - new Date(e.date).getTime() < 24 * 3600000 && new Date(e.date).getTime() <= now);
}

function newsTally(news) {
  if (!news?.items?.length) return null;
  const recent = news.items.slice(0, 12);
  const pos = recent.filter(i => i.tone === 'Tích cực').length;
  const neg = recent.filter(i => i.tone === 'Tiêu cực').length;
  const lean = pos > neg + 1 ? 'nghiêng TĂNG' : neg > pos + 1 ? 'nghiêng GIẢM' : 'lẫn lộn, chưa rõ hướng';
  return { pos, neg, total: recent.length, lean };
}

function signalSummary(sig) {
  if (!sig) return null;
  const tf = TF_LABEL[sig.timeframe] || sig.timeframe;
  if (sig.direction === 'BUY' || sig.direction === 'SELL') {
    return `Tín hiệu ${tf}: ${sig.direction === 'BUY' ? 'MUA' : 'BÁN'} quanh ${fmt(sig.entry)}, dừng lỗ ${fmt(sig.stopLoss)}, chốt lời ${fmt(sig.takeProfit1)}${sig.validUntil ? `, hiệu lực tới ${timeVN(sig.validUntil)}` : ''}.`;
  }
  return `Tín hiệu ${tf}: ĐỨNG NGOÀI. ${String(sig.structure || sig.conclusion || '').split('\n')[0]}`;
}

function statLine(tf) {
  const s = STATS[tf];
  if (!s) return null;
  const tierText = { proven: 'có lợi thế rõ (khoảng tin cậy 95% trên 0)', promising: 'dương ở mọi giai đoạn', neutral: 'hoà vốn sau phí', losing: 'THUA sau phí' }[s.tier] || s.tier;
  return `${s.label}: ${s.trades} lệnh (${s.data}), thắng ${s.winRate}%, trung bình ${s.expectancyR >= 0 ? '+' : ''}${s.expectancyR}R/lệnh → ${tierText}.`;
}

function parseLotNumbers(question) {
  const q = normalize(question).replace(/,/g, '');
  const num = re => { const m = q.match(re); return m ? Number(m[1]) : null; };
  const cap = q.match(/(?:von|tai khoan|account|balance)\D{0,8}(\d+(?:\.\d+)?)\s*(k)?\b/)
    || q.match(/\$\s*(\d+(?:\.\d+)?)\s*(k)?\b/)
    || q.match(/(\d+(?:\.\d+)?)\s*(k)?\s*(?:usd\b|do\b|\$)/);
  const capital = cap ? Number(cap[1]) * (cap[2] ? 1000 : 1) : null;
  const riskPct = num(/(\d+(?:\.\d+)?)\s*%/);
  let sl = null;
  const slPip = q.match(/(?:sl|stop|dung lo|cat lo)\D{0,12}(\d+(?:\.\d+)?)\s*pips?/) || q.match(/(\d+(?:\.\d+)?)\s*pips?/);
  if (slPip) sl = Number(slPip[1]) / 10;
  else { const slUsd = q.match(/(?:sl|stop|dung lo|cat lo)\D{0,12}(\d+(?:\.\d+)?)/); if (slUsd) sl = Number(slUsd[1]); }
  return { capital, riskPct, sl };
}

// ----------------------------------------------------------------------------
// Mẫu trả lời
// ----------------------------------------------------------------------------
function levelFromQuestion(question, price) {
  const nums = (normalize(question).replace(/,/g, '').match(/\d+(?:\.\d+)?/g) || []).map(Number);
  if (!Number.isFinite(price)) return nums[0] || null;
  // lấy con số gần giá hiện tại nhất (tránh nhầm "5 lệnh", "100 pip")
  const near = nums.filter(n => n > price * 0.5 && n < price * 1.5);
  return near.sort((a, b) => Math.abs(a - price) - Math.abs(b - price))[0] || null;
}

const ANSWERS = {
  level: (ctx, question) => {
    const price = Number(ctx.ticker?.price ?? ctx.signal?.price ?? ctx.structure?.price);
    const lvl = levelFromQuestion(question, price);
    if (!lvl || !Number.isFinite(price)) return fallbackAnswer(ctx, question);
    const q = normalize(question);
    const wantsBuy = /bat day|mua|buy|long/.test(q) || (!/bat dinh|ban|sell|short/.test(q) && lvl < price);
    const dist = lvl - price;
    const lines = [`Giá hiện tại ${fmt(price)}. Mức ${fmt(lvl)} cách giá ${dist >= 0 ? '+' : ''}${fmt(dist)} USD (${Math.round(Math.abs(dist) * 10)} pip).`];
    const w = ctx.signal?.watch;
    let outsideChannel = false;
    if (w && Number.isFinite(w.low) && Number.isFinite(w.high)) {
      outsideChannel = (wantsBuy && lvl < w.low) || (!wantsBuy && lvl > w.high);
      if (wantsBuy && lvl < w.low) lines.push(`${fmt(lvl)} nằm DƯỚI đáy kênh ${fmt(w.low)}: nếu giá xuống tới đó nghĩa là đã thủng kênh, hệ thống sẽ nghiêng BÁN chứ không mua. Bắt đáy ở đây là đánh ngược xu hướng.`);
      else if (!wantsBuy && lvl > w.high) lines.push(`${fmt(lvl)} nằm TRÊN đỉnh kênh ${fmt(w.high)}: nếu giá lên tới đó nghĩa là đã phá kênh, hệ thống sẽ nghiêng MUA. Bắt đỉnh ở đây là đánh ngược xu hướng.`);
      else lines.push(`${fmt(lvl)} nằm trong kênh giá ${fmt(w.low)} – ${fmt(w.high)}. Trong kênh chưa có lợi thế theo hệ thống; vào ở đây là cược đảo chiều, cần dừng lỗ chặt.`);
    }
    const s = ctx.structure;
    // Mức nằm ngoài kênh thì xu hướng HIỆN TẠI không còn nói lên gì cho lúc giá tới đó, tránh nói ngược câu trên.
    if (s && /Up|Down/.test(s.trend) && !outsideChannel) {
      const withTrend = (wantsBuy && /Up/.test(s.trend)) || (!wantsBuy && /Down/.test(s.trend));
      lines.push(withTrend ? `EMA H1 đang xếp ${trendVi(s.trend)}: ${wantsBuy ? 'mua' : 'bán'} là THUẬN xu hướng nền.` : `EMA H1 đang xếp ${trendVi(s.trend)}: ${wantsBuy ? 'mua' : 'bán'} là NGƯỢC xu hướng nền, rủi ro cao hơn.`);
    }
    lines.push('Nếu vẫn muốn đặt lệnh chờ ở mức này: chờ nến đóng xác nhận (rút chân/đảo chiều) thay vì đặt sẵn, dừng lỗ 100–150 pip ngoài mức, rủi ro tối đa 1% vốn.', DISCLAIMER);
    return lines.join('\n');
  },

  greeting: () => [
    'Chào bạn, mình là X Capital Agent. Mình trả lời bằng số liệu thật lấy ngay lúc bạn hỏi:',
    '• Giá và xu hướng hiện tại (H1, H4).',
    '• Kịch bản mua/bán theo tín hiệu của hệ thống.',
    '• Tin kinh tế sắp ra và tin vừa công bố (CPI, NFP, Fed...).',
    '• Tin tức mới nhất và thiên hướng của chúng.',
    '• Tính khối lượng lệnh (lot) theo vốn và dừng lỗ.',
    '• Tỉ lệ thắng thật của bot theo từng khung.',
    'Bạn có thể bấm các câu hỏi mẫu phía trên hoặc gõ câu hỏi.',
  ].join('\n'),

  price: ctx => {
    const lines = [priceLine(ctx) || `Chưa lấy được giá ${ctx.symbol} lúc này, bạn thử lại sau ít giây.`];
    const t = ctx.ticker;
    if (t && Number.isFinite(Number(t.high)) && Number.isFinite(Number(t.low))) lines.push(`Biên độ 24h: thấp ${fmt(t.low)} – cao ${fmt(t.high)}.`);
    lines.push(...structureLines(ctx));
    return lines.join('\n');
  },

  structure: ctx => {
    const lines = [];
    const p = priceLine(ctx); if (p) lines.push(p);
    const s = structureLines(ctx);
    if (!s.length) return `Chưa lấy được dữ liệu cấu trúc ${ctx.symbol} lúc này. ${SUPPORT_LINE}`;
    lines.push('Cấu trúc thị trường:', ...s);
    const h1 = ctx.structure, h4 = ctx.structureH4;
    if (h1 && h4) {
      const weak = !(h1.adx >= 20);
      if (h1.trend === h4.trend && /Up|Down/.test(h1.trend)) {
        lines.push(weak
          ? `→ Xu hướng nền H1/H4 ${trendVi(h1.trend)} nhưng lực H1 yếu (ADX dưới 20): giá dễ giằng co trong kênh. Chờ phá vỡ rõ rồi mới vào, ưu tiên chiều ${trendVi(h1.trend)}.`
          : `→ H1 và H4 cùng ${trendVi(h1.trend)} và có lực: ưu tiên giao dịch thuận chiều, tránh bắt đỉnh/đáy.`);
      } else lines.push('→ H1 và H4 chưa đồng thuận: thị trường dễ giằng co, nên giảm khối lượng hoặc chờ phá vỡ rõ.');
      lines.push('(Xu hướng ở đây đo bằng EMA20/50/200; tín hiệu vào lệnh của hệ thống đo bằng phá vỡ kênh 20 nến, nên có lúc EMA đã nghiêng một phía mà tín hiệu vẫn ĐỨNG NGOÀI.)');
    }
    if (h1?.opportunity !== undefined) lines.push(`Điểm cơ hội (H1): ${h1.opportunity}/100 — ${h1.opportunityLabel}.`);
    return lines.join('\n');
  },

  scenario: ctx => {
    const sig = ctx.signal;
    if (!sig) return `Chưa chạy được phân tích ${ctx.symbol} lúc này. Bạn bấm "Phân tích" ở Bản tín hiệu để thử lại. ${SUPPORT_LINE}`;
    const lines = [signalSummary(sig)];
    if (sig.watch && Number.isFinite(sig.watch.high) && Number.isFinite(sig.watch.low)) {
      const tf = TF_LABEL[sig.timeframe] || sig.timeframe;
      lines.push('Kịch bản theo kênh giá:',
        `• LONG: khi một nến ${tf} ĐÓNG trên ${fmt(sig.watch.high)} (phá đỉnh kênh). Hệ thống đặt dừng lỗ 2 ATR, chốt lời 3 lần rủi ro.`,
        `• SHORT: khi một nến ${tf} ĐÓNG dưới ${fmt(sig.watch.low)} (thủng đáy kênh).`,
        `• Giữa ${fmt(sig.watch.low)} và ${fmt(sig.watch.high)}: chưa có lợi thế, đứng ngoài.`);
    }
    const ev = nextHighImpact(ctx.calendar, 24)[0];
    if (ev) lines.push(`Lưu ý: ${ev.title} (USD, tác động mạnh) lúc ${timeVN(ev.date)} giờ VN — tránh vào lệnh 30 phút trước tới 60 phút sau tin.`);
    const st = statLine(sig.timeframe); if (st) lines.push(`Lịch sử khung ${st}`);
    lines.push(DISCLAIMER);
    return lines.join('\n');
  },

  standAside: ctx => {
    const lines = ['Nên ĐỨNG NGOÀI khi:',
      '1. 30 phút trước tới 60 phút sau tin USD tác động mạnh (CPI, NFP, FOMC...): giá giật mạnh, spread giãn.',
      '2. Hệ thống báo WAIT: giá đang trong kênh, chưa có phá vỡ.',
      '3. ADX dưới 20: thị trường đi ngang, lệnh phá vỡ dễ bị quét.',
      '4. Đã thua 2–3 lệnh liên tiếp trong ngày: dừng để tránh giao dịch trả thù.',
      '5. Cuối tuần, đầu phiên Á thanh khoản mỏng, hoặc spread sàn bất thường.'];
    const evs = nextHighImpact(ctx.calendar, 48);
    if (evs.length) lines.push('', 'Tin mạnh sắp tới (giờ VN):', ...evs.slice(0, 5).map(e => `• ${timeVN(e.date)} — ${e.title}${e.forecast ? ` (dự báo ${e.forecast})` : ''}`));
    if (ctx.structure && Number.isFinite(ctx.structure.adx)) lines.push('', `Hiện tại H1: ADX ${ctx.structure.adx}${ctx.structure.adx < 20 ? ' → đang yếu, cân nhắc đứng ngoài.' : '.'}`);
    return lines.join('\n');
  },

  calendar: (ctx, question) => {
    const cal = ctx.calendar;
    if (!cal) return `Chưa tải được lịch kinh tế lúc này. Bạn xem mục Lịch kinh tế hoặc thử lại sau. ${SUPPORT_LINE}`;
    const lines = [];
    const done = releasedToday(cal);
    if (done.length) {
      lines.push('Tin USD đã công bố (24h qua):');
      done.slice(-6).forEach(e => lines.push(`• ${e.title}: thực tế ${e.actual} / dự báo ${e.forecast || '--'} → vàng ${e.bias.xau}`));
    }
    const topic = calendarTopic(question);
    let evs = nextHighImpact(cal, 72);
    if (topic) {
      const only = cal.events.filter(e => e.country === 'USD' && topic.re.test(e.title) && new Date(e.date).getTime() > Date.now() - 12 * 3600000).slice(0, 8);
      if (only.length) {
        lines.push(`Tin ${topic.name} (giờ VN):`);
        only.forEach(e => lines.push(`• ${timeVN(e.date)} — ${e.title}: ${e.actual ? `thực tế ${e.actual} / ` : ''}dự báo ${e.forecast || '--'}, kỳ trước ${e.previous || '--'}${e.actual ? ` → vàng ${e.bias.xau}` : ''}`));
        lines.push(topic.hint);
        return lines.join('\n');
      }
      lines.push(`Tuần này chưa thấy lịch tin ${topic.name} của Mỹ.`);
    }
    lines.push(evs.length ? 'Tin USD tác động mạnh sắp tới (giờ VN):' : 'Không có tin USD tác động mạnh trong 3 ngày tới.');
    evs.slice(0, 6).forEach(e => lines.push(`• ${timeVN(e.date)} — ${e.title}${e.forecast ? ` (dự báo ${e.forecast}, kỳ trước ${e.previous || '--'})` : ''}`));
    lines.push('Cách đọc: số thực tế CAO hơn dự báo (lạm phát, việc làm) thường làm USD mạnh → vàng giảm; thấp hơn → vàng tăng. Riêng thất nghiệp/trợ cấp thất nghiệp thì ngược lại.');
    lines.push(`Thiên hướng tổng hợp tuần này cho vàng: ${cal.bias.xau}.`);
    return lines.join('\n');
  },

  news: ctx => {
    const n = ctx.news;
    if (!n?.items?.length) return `Chưa tải được tin tức lúc này. ${SUPPORT_LINE}`;
    const tally = newsTally(n);
    const lines = [`Tin mới nhất về ${ctx.symbol} (${n.source}):`];
    n.items.slice(0, 6).forEach(i => lines.push(`• [${i.tone}] ${i.title} — ${i.source}${i.publishedAt ? `, ${timeVN(i.publishedAt)}` : ''}`));
    lines.push(`Tổng hợp ${tally.total} tin gần nhất: ${tally.pos} tích cực, ${tally.neg} tiêu cực → ${tally.lean}.`);
    lines.push('Tin tức chỉ là bối cảnh; vào lệnh vẫn theo tín hiệu kỹ thuật và quản lý rủi ro.');
    return lines.join('\n');
  },

  lot: (ctx, question) => {
    const { capital, riskPct, sl } = parseLotNumbers(question);
    const sigSl = ctx.signal && Number.isFinite(ctx.signal.stopLoss) && Number.isFinite(ctx.signal.entry) ? Math.abs(ctx.signal.entry - ctx.signal.stopLoss) : null;
    const slUsd = sl || sigSl || 10;
    const pct = riskPct || 1;
    const lines = ['Công thức cho XAUUSD (1 lot = 100 oz, giá chạy 1 USD = 100 USD mỗi lot):',
      'Lot = Số tiền chấp nhận lỗ ÷ (Khoảng dừng lỗ tính bằng USD × 100).'];
    if (capital) {
      const riskUsd = capital * pct / 100;
      const lot = riskUsd / (slUsd * OZ_PER_LOT);
      lines.push(`Với vốn ${fmt(capital, 0)} USD, rủi ro ${pct}% = ${fmt(riskUsd)} USD, dừng lỗ ${fmt(slUsd)} USD (${Math.round(slUsd * 10)} pip):`,
        `→ Lot ≈ ${fmt(riskUsd)} ÷ (${fmt(slUsd)} × 100) = ${lot.toFixed(3)} lot. Làm tròn XUỐNG theo bước lot của sàn (thường 0.01).`);
      if (lot < 0.01) lines.push('Kết quả nhỏ hơn 0.01 lot: vốn quá nhỏ cho dừng lỗ này, nên nới vốn hoặc bỏ lệnh thay vì tăng rủi ro.');
    } else {
      lines.push(`Ví dụ: vốn 1,000 USD, rủi ro ${pct}% = ${fmt(10 * pct)} USD, dừng lỗ ${fmt(slUsd)} USD → ${(10 * pct / (slUsd * 100)).toFixed(3)} lot.`,
        'Bạn gõ dạng: "vốn 2000, risk 1%, sl 100 pip" để mình tính đúng con số.');
    }
    if (!sl && sigSl) lines.push(`(Dừng lỗ ${fmt(sigSl)} USD lấy từ tín hiệu hiện tại của hệ thống.)`);
    lines.push('Khuyến nghị: mỗi lệnh rủi ro 0.5–2% vốn. Bot luôn có chuỗi thua, rủi ro lớn hơn dễ cháy tài khoản.');
    return lines.join('\n');
  },

  pip: () => [
    'Quy ước phổ biến cho vàng XAUUSD:',
    '• 1 pip = 0.1 USD giá. 10 pip = 1 USD ("1 giá"). 100 pip = 10 USD.',
    '• Ví dụ giá đi từ 3,780.00 lên 3,790.00 = +10 USD = 100 pip.',
    '• Lãi/lỗ: 1 lot (100 oz) × 1 USD = 100 USD; 0.01 lot × 100 pip (10 USD) = 10 USD.',
    'Một số sàn đếm pip khác (1 pip = 0.01), bạn kiểm tra thông số hợp đồng của sàn đang dùng.',
  ].join('\n'),

  winrate: ctx => {
    const lines = ['Số liệu backtest THẬT của thuật toán đang chạy (phí 0.4 USD/lệnh, không chỉnh tham số theo từng khung):'];
    ['1m', '5m', '15m', '30m', '1h', '4h', '1d'].forEach(tf => { const l = statLine(tf); if (l) lines.push(`• ${l}`); });
    lines.push('Đây là chiến lược theo xu hướng: tỉ lệ thắng 30–45% nhưng lệnh thắng lớn hơn lệnh thua.',
      'Tỉ lệ thắng cao chưa chắc có lãi: ví dụ chốt lời 10 USD, dừng lỗ 20 USD thì vào lệnh ngẫu nhiên cũng thắng ~65%, nhưng vẫn lỗ sau phí.',
      `Khung bạn đang xem (${TF_LABEL[ctx.timeframe] || ctx.timeframe}): ${statLine(ctx.timeframe) || 'chưa có thống kê'}`);
    return lines.join('\n');
  },

  timeframe: () => {
    const good = Object.entries(STATS).filter(([, s]) => s.tier === 'proven' || s.tier === 'promising').map(([, s]) => s.label);
    const bad = Object.entries(STATS).filter(([, s]) => s.tier === 'losing').map(([, s]) => s.label);
    return [
      'Chọn khung theo phong cách:',
      '• Lướt sóng (vài phút – vài giờ): M15, M30. Nhanh nhưng phí/spread ăn nhiều lợi nhuận.',
      '• Giữ lệnh trong ngày – vài ngày (swing): H1, H4.',
      '• Giữ dài (vài ngày – vài tuần): D1.',
      `Theo backtest thật, khung có lợi thế: ${good.join(', ') || '--'}. Khung thua sau phí: ${bad.join(', ') || '--'} (bot chỉ nêu thiên hướng, không đưa điểm vào).`,
      'Mẹo: xem xu hướng ở khung lớn (H4/D1), chỉ vào lệnh ở khung nhỏ CÙNG chiều khung lớn.',
    ].join('\n');
  },

  account: () => [
    'Các gói X Capital AI:',
    '• Free: 5 lượt phân tích/ngày.',
    '• Pro: 50 lượt/ngày.',
    '• Premium / VIP: không giới hạn lượt.',
    'Lượt còn lại hiển thị ở góc trái dưới màn hình. Đổi mật khẩu: nút "Đổi mật khẩu" trong X Capital Hub.',
    `Nâng cấp, gia hạn, quên mật khẩu hoặc mở khoá tài khoản: liên hệ người hỗ trợ qua ${SUPPORT}.`,
  ].join('\n'),

  psychology: () => [
    'Vài nguyên tắc giữ kỷ luật:',
    '• Đặt dừng lỗ TRƯỚC khi vào lệnh, không dời dừng lỗ ra xa khi giá đi ngược.',
    '• Rủi ro cố định 0.5–2% mỗi lệnh. Thua 3 lệnh trong ngày thì nghỉ hết ngày.',
    '• Không "gồng lỗ", không nhồi lệnh để gỡ. Thị trường luôn còn cơ hội khác.',
    '• Ghi nhật ký từng lệnh: lý do vào, kết quả, cảm xúc. Xem lại mỗi tuần.',
    '• Bot có chuỗi thua dài (có khung tới 9–17 lệnh liên tiếp). Chỉ dùng số vốn bạn chịu được chuỗi đó.',
    `Nếu đang áp lực tâm lý lớn, hãy dừng giao dịch và trao đổi với người hỗ trợ qua ${SUPPORT}.`,
  ].join('\n'),

  howto: () => [
    'Cách dùng nhanh:',
    '1. Chọn mã (Vàng XAUUSD) và khung thời gian ở thanh trên cùng.',
    '2. Vào "Bản tín hiệu" → bấm "Phân tích" để nhận BUY/SELL/WAIT kèm Entry, SL, TP.',
    '3. Xem "Lịch kinh tế" trước khi vào lệnh để tránh giờ ra tin mạnh.',
    '4. "Cấu trúc thị trường" cho biết xu hướng, biến động; "Radar tin tức" cho bối cảnh.',
    '5. Hỏi mình để tính lot theo vốn, hoặc xem kịch bản mua/bán.',
    `Cần hỗ trợ thêm: ${SUPPORT}.`,
  ].join('\n'),
};

const CAL_TOPICS = [
  { key: /\bcpi\b|lam phat|inflation/, name: 'lạm phát CPI', re: /CPI|Inflation/i, hint: 'CPI cao hơn dự báo → Fed khó nới lỏng → USD mạnh, vàng thường GIẢM; thấp hơn dự báo → vàng thường TĂNG. Giá hay giật mạnh 2 chiều trong 15 phút đầu.' },
  { key: /\bnfp\b|non ?farm|bang luong|viec lam|payroll/, name: 'việc làm (NFP)', re: /Non ?Farm|Payroll|Unemployment|Employment/i, hint: 'Việc làm tăng mạnh hơn dự báo → USD mạnh, vàng thường GIẢM; thất nghiệp tăng → vàng thường TĂNG.' },
  { key: /fomc|\bfed\b|lai suat|interest rate|powell/, name: 'Fed / lãi suất', re: /FOMC|Fed|Interest Rate|Powell/i, hint: 'Fed tăng lãi suất hoặc phát tín hiệu thắt chặt → vàng thường GIẢM; hạ lãi suất/nới lỏng → vàng thường TĂNG. Biến động mạnh nhất lúc công bố và lúc họp báo.' },
  { key: /\bppi\b/, name: 'PPI', re: /PPI/i, hint: 'PPI cao hơn dự báo báo hiệu lạm phát → thường bất lợi cho vàng.' },
  { key: /\bgdp\b|tang truong/, name: 'GDP', re: /GDP/i, hint: 'GDP mạnh hơn dự báo → USD mạnh, vàng thường giảm nhẹ.' },
  { key: /that nghiep|tro cap|jobless|claims/, name: 'trợ cấp thất nghiệp', re: /Jobless|Claims/i, hint: 'Đơn trợ cấp thất nghiệp CAO hơn dự báo → kinh tế yếu → vàng thường TĂNG.' },
];
function calendarTopic(question) { const q = normalize(question); return CAL_TOPICS.find(t => t.key.test(q)) || null; }

// Câu hỏi không liên quan giao dịch: từ chối nhẹ nhàng, không đưa số liệu thị trường.
const TRADING_WORDS = /vang|gold|xau|bac|silver|dau|oil|btc|bitcoin|crypto|forex|usd|gia|lenh|trade|giao dich|san|chart|bieu do|nen|ema|rsi|macd|atr|fibo|ho tro|khang cu|sideway|breakout|pha vo|dinh|day|lai|lo\b|von|lot|pip|tin hieu|phan tich|thi truong|dau tu/;

// Câu hỏi ngoài mẫu: trả lời bằng ảnh chụp thị trường thật + mời liên hệ hỗ trợ.
function fallbackAnswer(ctx, question = '') {
  if (!TRADING_WORDS.test(normalize(question))) {
    return ['Mình là trợ lý chuyên về phân tích giao dịch (vàng, bạc, dầu, crypto), nên chưa trả lời được câu này.',
      'Bạn có thể hỏi: giá và xu hướng hiện tại, kịch bản mua/bán, lịch tin kinh tế, tin tức mới, cách tính lot, tỉ lệ thắng của bot, nên chọn khung nào.',
      `Câu hỏi khác về dịch vụ, bạn liên hệ người hỗ trợ qua ${SUPPORT} nhé.`].join('\n');
  }
  const lines = ['Câu này mình chưa có mẫu trả lời chính xác, nên gửi bạn ảnh chụp thị trường hiện tại để tham khảo:'];
  const p = priceLine(ctx); if (p) lines.push(p);
  lines.push(...structureLines(ctx));
  const s = signalSummary(ctx.signal); if (s) lines.push(s);
  const ev = nextHighImpact(ctx.calendar, 24)[0]; if (ev) lines.push(`Tin mạnh kế tiếp: ${ev.title} lúc ${timeVN(ev.date)} giờ VN.`);
  const t = newsTally(ctx.news); if (t) lines.push(`Tin tức gần đây ${t.lean} (${t.pos} tích cực / ${t.neg} tiêu cực).`);
  lines.push('', 'Bạn có thể hỏi theo các chủ đề: giá, xu hướng, kịch bản mua/bán, lịch tin, tin tức, tính lot, tỉ lệ thắng, chọn khung.',
    `Để được giải đáp riêng câu hỏi này, bạn liên hệ người hỗ trợ qua ${SUPPORT} nhé.`);
  return lines.join('\n');
}

function contextForClaude(ctx) {
  return [priceLine(ctx), ...structureLines(ctx), signalSummary(ctx.signal),
    ...nextHighImpact(ctx.calendar, 48).slice(0, 4).map(e => `Tin sắp ra: ${e.title} ${timeVN(e.date)}`),
    ...(ctx.news?.items || []).slice(0, 5).map(i => `Tin: [${i.tone}] ${i.title}`)].filter(Boolean).join('\n');
}

async function askClaude(question, ctx) {
  const anthropicRepository = require('../repositories/anthropicRepository');
  const data = await anthropicRepository.createMessage({
    model: CONFIG.anthropicModel,
    max_tokens: 700,
    system: `Bạn là X Capital Agent, trợ lý phân tích giao dịch, trả lời bằng tiếng Việt, ngắn gọn (tối đa 6 câu).
Chỉ dùng số liệu trong phần DỮ LIỆU THẬT bên dưới; không bịa giá, không hứa lợi nhuận, không khuyên dồn vốn.
Nếu câu hỏi nằm ngoài giao dịch/thị trường hoặc bạn không chắc, nói rõ và mời liên hệ ${SUPPORT}.
DỮ LIỆU THẬT (${new Date().toISOString()}):
${contextForClaude(ctx)}`,
    messages: [{ role: 'user', content: question }],
  });
  const text = data?.content?.[0]?.text;
  if (!text) throw new Error('empty');
  return `${text.trim()}\n${SUPPORT_LINE}`;
}

async function answer({ question, symbol, timeframe }) {
  const q = String(question || '').trim().slice(0, 600);
  if (!q) throw new Error('question is required');
  const sym = String(symbol || 'XAUUSD').toUpperCase();
  const tf = TF_LABEL[timeframe] ? timeframe : '1h';
  const intent = detectIntent(q);
  const offTopic = !intent && !TRADING_WORDS.test(normalize(q));
  const ctx = await gatherContext(sym, tf, offTopic ? [] : NEEDS[intent || 'fallback']);

  if (intent && ANSWERS[intent]) return { answer: ANSWERS[intent](ctx, q), intent, source: 'template' };

  if (CONFIG.enableClaudeChat && CONFIG.anthropicApiKey) {
    try { return { answer: await askClaude(q, ctx), intent: null, source: 'claude' }; }
    catch (err) { console.warn('[assistant] Claude lỗi, dùng câu trả lời dự phòng:', err.message); }
  }
  return { answer: fallbackAnswer(ctx, q), intent: null, source: 'fallback' };
}

module.exports = { answer, detectIntent, parseLotNumbers, _answers: ANSWERS, _fallbackAnswer: fallbackAnswer };
