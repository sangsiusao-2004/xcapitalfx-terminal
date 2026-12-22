// Lịch kinh tế và radar tin tức từ NGUỒN CÔNG KHAI, có cache trong bộ nhớ.
//
// Lịch kinh tế:
//  - Forex Factory (JSON tuần): lịch cả tuần, có dự báo/kỳ trước nhưng KHÔNG có số thực tế.
//  - Myfxbook (RSS trong ngày): có số THỰC TẾ ngay khi tin công bố.
//  Ngày nào có dữ liệu Myfxbook thì dùng Myfxbook (đủ số thực tế), ngày còn lại dùng Forex Factory.
//  Số thực tế đã thấy được lưu vào data/calendar-actuals.json để các ngày trước trong tuần không bị trống.
//
// Tin tức: Google News (gom Reuters, CNBC, FXEmpire...), thông cáo chính sách tiền tệ của Fed (chính thức,
// sớm nhất cho tin lãi suất) và Investing.com hàng hoá. Loại tin trùng, chấm thiên hướng theo TỪNG tài sản.
const fs = require('fs');
const path = require('path');

const FF_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const MYFXBOOK_URL = 'https://www.myfxbook.com/rss/forex-economic-calendar-events';
const FED_URL = 'https://www.federalreserve.gov/feeds/press_all.xml';
const INVESTING_COMMODITIES_URL = 'https://www.investing.com/rss/news_11.rss';

const FF_TTL_MS = 15 * 60 * 1000;        // nguồn chặn nếu gọi dày
const MYFXBOOK_TTL_MS = 3 * 60 * 1000;   // số thực tế cần cập nhật nhanh
const NEWS_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 12000;
const ARCHIVE_DAYS = 10;
const ARCHIVE_FILE = process.env.CALENDAR_ARCHIVE_FILE || path.join(__dirname, '..', '..', 'data', 'calendar-actuals.json');

const RETRY_MS = 60 * 1000;               // nguồn vừa lỗi thì một phút sau mới hỏi lại, khỏi bắt khách chờ
const cache = new Map();
const failures = new Map();              // nguồn đang lỗi: { at, err }

const usable = (hit, err) => {
  if (!hit) throw err;
  // danh sách phải giữ nguyên là danh sách; nơi gọi xem failures để biết đây là bản cũ
  return Array.isArray(hit.value) ? hit.value : { ...hit.value, stale: true };
};

async function cached(key, ttlMs, loader) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const failed = failures.get(key);
  if (failed && Date.now() - failed.at < RETRY_MS) return usable(hit, failed.err);
  try {
    const value = await loader();
    cache.set(key, { at: Date.now(), value });
    failures.delete(key);
    return value;
  } catch (err) {
    // Nguồn lỗi tạm thời: trả bản cũ nếu có, để giao diện không trống.
    failures.set(key, { at: Date.now(), err });
    return usable(hit, err);
  }
}

async function fetchText(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; XCapitalTerminal/1.0)', Accept: '*/*' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  return res.text();
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&reg;/g, '®')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function tag(xml, name) {
  const match = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return match ? decodeEntities(match[1]).trim() : '';
}

const items = xml => xml.match(/<item>[\s\S]*?<\/item>/g) || [];

// ======================================================================
// LỊCH KINH TẾ
// ======================================================================
function parseNumber(value) {
  if (value === undefined || value === null) return NaN;
  const text = String(value).trim().replace(/[$€£¥]/g, '').replace(/,/g, '');
  if (!text) return NaN;
  const match = text.match(/^(-?\d+(?:\.\d+)?)([KMBT%]?)/i);
  if (!match) return NaN;
  const mult = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 }[match[2].toUpperCase()] || 1;
  return Number(match[1]) * mult;
}

// Tin "tốt cho USD" thường gây áp lực lên vàng/BTC. Với thất nghiệp/trợ cấp, số cao hơn là xấu cho USD.
const INVERTED_TITLES = /unemployment|jobless|claims|deficit/i;
// Đấu thầu và mua tín phiếu: "dự báo" không phải kỳ vọng thị trường về kinh tế nên không suy ra thiên hướng.
const NOT_A_SURPRISE = /\b(auction|bill purchases)\b/i;
// Thống kê vị thế của người dùng Myfxbook nằm lẫn trong RSS, không phải tin kinh tế.
const NOT_NEWS = /^myfxbook\b/i;
const IMPACT_WEIGHT = { High: 2, Medium: 1 }; // tin mức thấp không tính vào thiên hướng chung

function eventBias(event) {
  if (event.country !== 'USD' || NOT_A_SURPRISE.test(event.title || '')) return { xau: 'Chưa xác định', btc: 'Chưa xác định' };
  const actual = parseNumber(event.actual);
  const forecast = parseNumber(event.forecast);
  if (!Number.isFinite(actual) || !Number.isFinite(forecast) || actual === forecast) {
    return { xau: 'Chưa xác định', btc: 'Chưa xác định' };
  }
  let usdStrong = actual > forecast;
  if (INVERTED_TITLES.test(event.title || '')) usdStrong = !usdStrong;
  return usdStrong ? { xau: 'Giảm', btc: 'Giảm' } : { xau: 'Tăng', btc: 'Tăng' };
}

const IMPACT_LABEL = { High: 'Cao', Medium: 'Trung bình', Low: 'Thấp', Holiday: 'Nghỉ lễ', 'Non-Economic': 'Khác' };

function summarizeBias(events, key) {
  let up = 0;
  let down = 0;
  events.forEach(event => {
    const weight = IMPACT_WEIGHT[event.impact] || 0;
    if (event.bias[key] === 'Tăng') up += weight;
    if (event.bias[key] === 'Giảm') down += weight;
  });
  if (!up && !down) return 'Chưa xác định';
  if (up === down) return 'Trung tính';
  return up > down ? 'Tăng' : 'Giảm';
}

function finishEvent(event) {
  event.impactLabel = IMPACT_LABEL[event.impact] || 'Khác';
  event.bias = eventBias(event);
  return event;
}

async function fetchForexFactory() {
  return cached('cal:ff', FF_TTL_MS, async () => {
    const raw = JSON.parse(await fetchText(FF_URL));
    if (!Array.isArray(raw)) throw new Error('Invalid Forex Factory payload');
    return raw
      .map(item => ({
        title: String(item.title || ''),
        country: String(item.country || ''),
        date: new Date(item.date).toISOString(),
        impact: String(item.impact || 'Low'),
        forecast: String(item.forecast || ''),
        previous: String(item.previous || ''),
        actual: String(item.actual || ''),
        source: 'Forex Factory',
      }))
      .filter(event => !Number.isNaN(new Date(event.date).getTime()));
  });
}

// Myfxbook ghi tên nước, Forex Factory ghi mã tiền tệ: chỉ giữ các nền kinh tế lớn (cùng phạm vi Forex Factory).
const COUNTRY_CCY = {
  'United States': 'USD', 'Euro Area': 'EUR', Germany: 'EUR', France: 'EUR', Italy: 'EUR', Spain: 'EUR',
  'United Kingdom': 'GBP', Japan: 'JPY', Canada: 'CAD', Australia: 'AUD', 'New Zealand': 'NZD',
  Switzerland: 'CHF', China: 'CNY',
};
const MFX_IMPACT = { high: 'High', medium: 'Medium', low: 'Low' };

function parseMyfxbook(xml) {
  const out = [];
  for (const itemXml of items(xml)) {
    const fullTitle = tag(itemXml, 'title');
    const country = Object.keys(COUNTRY_CCY).find(name => fullTitle.startsWith(`${name} `));
    if (!country) continue;
    const date = new Date(tag(itemXml, 'pubDate'));
    const title = fullTitle.slice(country.length + 1).trim();
    if (Number.isNaN(date.getTime()) || NOT_NEWS.test(title)) continue;
    const desc = decodeEntities(tag(itemXml, 'description'));
    const cells = [...desc.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(m => m[1].replace(/<[^>]+>/g, '').trim());
    const impactKey = (desc.match(/sprite-(\w+)-impact/) || [])[1];
    out.push({
      title,
      country: COUNTRY_CCY[country],
      date: date.toISOString(),
      impact: MFX_IMPACT[impactKey] || 'Low',
      previous: cells[2] || '',
      forecast: cells[3] || '',
      actual: cells[4] || '',
      source: 'Myfxbook',
    });
  }
  return out;
}

async function fetchMyfxbook() {
  return cached('cal:mfx', MYFXBOOK_TTL_MS, async () => parseMyfxbook(await fetchText(MYFXBOOK_URL)));
}

// ---- Kho lưu số thực tế (để các ngày đã qua trong tuần vẫn có số) ----
let archive = null;
const eventKey = e => `${e.date}|${e.country}|${e.title}`;

function loadArchive() {
  if (archive) return archive;
  archive = new Map();
  try {
    const rows = JSON.parse(fs.readFileSync(ARCHIVE_FILE, 'utf8'));
    if (Array.isArray(rows)) rows.forEach(e => { if (e && e.date && e.title && !NOT_NEWS.test(e.title)) archive.set(eventKey(e), e); });
  } catch { /* chưa có file: bắt đầu trống */ }
  return archive;
}

function saveArchive() {
  if (process.env.CALENDAR_ARCHIVE === 'off') return;
  try {
    fs.mkdirSync(path.dirname(ARCHIVE_FILE), { recursive: true });
    const tmp = `${ARCHIVE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify([...archive.values()]));
    fs.renameSync(tmp, ARCHIVE_FILE);
  } catch (err) {
    console.warn('[calendar] không ghi được kho số thực tế:', err.message);
  }
}

function rememberEvents(events) {
  const store = loadArchive();
  let changed = false;
  for (const e of events) {
    const k = eventKey(e);
    const old = store.get(k);
    // không bao giờ xoá số thực tế đã có bằng ô trống
    const next = old && old.actual && !e.actual ? { ...e, actual: old.actual } : e;
    if (!old || old.actual !== next.actual || old.forecast !== next.forecast || old.impact !== next.impact) {
      store.set(k, next);
      changed = true;
    }
  }
  const cutoff = Date.now() - ARCHIVE_DAYS * 86400000;
  for (const [k, e] of store) if (new Date(e.date).getTime() < cutoff) { store.delete(k); changed = true; }
  if (changed) saveArchive();
  return store;
}

const utcDay = iso => String(iso).slice(0, 10);

// Khử trùng: cùng tiền tệ + cùng tên (bỏ hoa thường, dấu câu) + lệch nhau không quá 15 phút là MỘT sự kiện
// (nguồn hay xê dịch giờ 1 phút nên bản lưu và bản mới nằm cạnh nhau). KHÔNG gộp khi số thực tế hoặc kỳ trước
// của hai bản đều có và khác nhau (hai kỳ công bố thật). Bản thắng: có số thực tế, rồi bản đến sau (mới hơn).
const DEDUPE_WINDOW_MS = 15 * 60 * 1000;
const titleKey = t => String(t || '').toLowerCase().replace(/[^a-z0-9%]+/g, ' ').trim();
const differs = (a, b) => Boolean(a) && Boolean(b) && a !== b;

function dedupeEvents(events) {
  const out = [];
  const seen = new Map();
  for (const e of events) {
    const key = `${e.country}|${titleKey(e.title)}`;
    const list = seen.get(key) || [];
    const t = new Date(e.date).getTime();
    const hit = list.find(i => Math.abs(new Date(out[i].date).getTime() - t) <= DEDUPE_WINDOW_MS
      && !differs(out[i].actual, e.actual) && !differs(out[i].previous, e.previous));
    if (hit === undefined) { list.push(out.length); seen.set(key, list); out.push(e); continue; }
    const old = out[hit];
    out[hit] = old.actual && !e.actual ? old : { ...e, forecast: e.forecast || old.forecast, previous: e.previous || old.previous };
  }
  return out;
}

// ---- Hai nguồn ghi lệch ngày cùng một tin ----
// Hai nguồn đặt tên khác nhau; quy về một tên chung. Chỉ kết luận "cùng một tin" khi trùng cả tên, tiền tệ VÀ số kỳ trước.
const SAME_TITLE = {
  'unemployment claims': 'initial jobless claims',
  'non farm employment change': 'non farm payrolls',
  'adp non farm employment change': 'adp employment change',
  'adp weekly employment change': 'adp employment change weekly',
  'cpi mom': 'inflation rate mom', 'cpi yoy': 'inflation rate yoy',
  'core cpi mom': 'core inflation rate mom', 'core cpi yoy': 'core inflation rate yoy',
  'gdp qoq': 'gdp growth rate qoq', 'gdp yoy': 'gdp growth rate yoy',
  'core durable goods orders mom': 'durable goods orders ex transp mom',
  'core retail sales mom': 'retail sales ex autos mom',
  'crude oil inventories': 'eia crude oil stocks change',
  'empire state manufacturing index': 'ny empire state manufacturing index',
  'philly fed manufacturing index': 'philadelphia fed manufacturing index',
  'uom consumer sentiment': 'michigan consumer sentiment',
};
function commonTitle(title) {
  const t = titleKey(String(title || '').replace(/\b([mqy])\/([mqy])\b/gi, '$1o$2'))
    .replace(/\b(final|prelim|prel|flash|revised|advance|adv|2nd est)\b/g, '').replace(/\s+/g, ' ').trim();
  return SAME_TITLE[t] || t;
}
// "181K" và "181.0K" là một; so theo độ chính xác của số ghi thô hơn.
function sameFigure(a, b) {
  const x = parseNumber(a); const y = parseNumber(b);
  if (!Number.isFinite(x) || !Number.isFinite(y) || /%/.test(a) !== /%/.test(b)) return false;
  const step = text => {
    const m = String(text).match(/\d+(?:\.(\d+))?\s*([KMBT]?)/i);
    return ({ K: 1e3, M: 1e6, B: 1e9, T: 1e12 }[m[2].toUpperCase()] || 1) / 10 ** (m[1] || '').length;
  };
  return Math.abs(x - y) <= Math.max(step(a), step(b)) / 2 + 1e-9;
}
const CONFLICT_MS = 72 * 3600 * 1000;

// Lệch ngày: giữ dòng của Myfxbook (lịch trong ngày, có số thực tế), ghi rõ Forex Factory ghi lúc nào, bỏ dòng trùng.
function reconcileDates(ffRows, mfxRows) {
  const rows = mfxRows.map(e => ({ ...e }));
  const kept = ffRows.filter(f => {
    const same = rows.filter(m => m.country === f.country && commonTitle(m.title) === commonTitle(f.title)
      && Math.abs(new Date(m.date) - new Date(f.date)) <= CONFLICT_MS && sameFigure(m.previous, f.previous));
    if (same.length !== 1) return true;
    same[0].otherDate = { source: f.source, date: f.date };
    return false;
  });
  return [...kept, ...rows];
}

// Gộp: ngày nào có dữ liệu Myfxbook (hôm nay + kho lưu) thì dùng Myfxbook cho cả ngày đó.
function mergeCalendar(ffEvents, mfxEvents, archived) {
  const byKey = new Map();
  archived.forEach(e => byKey.set(eventKey(e), e));
  mfxEvents.forEach(e => byKey.set(eventKey(e), e));
  const mfxAll = [...byKey.values()];

  let from = -Infinity;
  let to = Infinity;
  if (ffEvents.length) {
    const times = ffEvents.map(e => new Date(e.date).getTime());
    const first = new Date(Math.min(...times));
    from = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), first.getUTCDate());
    to = Math.max(...times) + 86400000;
  } else {
    from = Date.now() - 7 * 86400000;
  }
  const inRange = e => { const t = new Date(e.date).getTime(); return t >= from && t <= to; };
  const mfxInRange = mfxAll.filter(inRange);
  const coveredDays = new Set(mfxInRange.map(e => utcDay(e.date)));
  const events = reconcileDates(ffEvents.filter(e => !coveredDays.has(utcDay(e.date))), mfxInRange);
  return dedupeEvents(events).map(e => finishEvent({ ...e })).sort((a, b) => new Date(a.date) - new Date(b.date));
}

async function getCalendar() {
  const [ff, mfx] = await Promise.allSettled([fetchForexFactory(), fetchMyfxbook()]);
  if (ff.status === 'rejected' && mfx.status === 'rejected') {
    throw new Error(`Không tải được lịch kinh tế (${ff.reason?.message}; ${mfx.reason?.message})`);
  }
  const ffEvents = ff.status === 'fulfilled' ? ff.value : [];
  const mfxEvents = mfx.status === 'fulfilled' ? mfx.value : [];
  const actualsDown = failures.has('cal:mfx');
  const stored = rememberEvents(mfxEvents);
  const events = mergeCalendar(ffEvents, mfxEvents, [...stored.values()]);
  const sources = [ffEvents.length ? 'Forex Factory' : null, mfxEvents.length || stored.size ? 'Myfxbook (số thực tế)' : null].filter(Boolean);
  const withActual = events.filter(e => e.actual).length;
  return {
    events,
    bias: { xau: summarizeBias(events, 'xau'), btc: summarizeBias(events, 'btc') },
    source: sources.join(' + '),
    withActual,
    stale: failures.has('cal:ff') || actualsDown || undefined,
    actualsDown: actualsDown || undefined, // giao diện mở bảng TradingView thay thế
    fetchedAt: new Date().toISOString(),
  };
}

// ======================================================================
// RADAR TIN TỨC
// ======================================================================
const NEWS_QUERIES = {
  XAUUSD: 'gold price OR XAUUSD OR "gold futures" when:2d',
  XAGUSD: 'silver price OR XAGUSD when:2d',
  USOIL: 'crude oil price OR WTI OR Brent when:2d',
  BTCUSDT: 'bitcoin price when:2d',
};

// Tin hàng hoá Investing.com chỉ giữ tin đúng tài sản.
const ASSET_RE = {
  XAUUSD: /\bgold\b|xau|bullion|precious metal/i,
  XAGUSD: /\bsilver\b|xag|precious metal/i,
  USOIL: /\boil\b|crude|wti|brent|opec/i,
  BTCUSDT: /bitcoin|btc|crypto/i,
};

// Thiên hướng theo TỪNG tài sản. Vàng/bạc: Fed nới lỏng, USD yếu, căng thẳng địa chính trị → tăng;
// Fed thắt chặt, USD/lợi suất tăng → giảm. Dầu: OPEC cắt giảm, tồn kho giảm → tăng. BTC: dòng tiền ETF...
const LEXICON = {
  metal: {
    up: [/\b(gold|silver|bullion|prices?)\b[^.]{0,40}\b(rises?|rising|rose|gains?|climbs?|jumps?|surges?|soars?|rall(y|ies|ied)|rebounds?|hits? (a )?(record|high)|higher|up)\b/i,
      /record high|all-time high|safe[- ]haven (demand|bid|buying)|rate cuts?|dovish|weaker dollar|dollar (falls|slips|weakens|drops)|yields? (fall|drop|slip|ease)|central bank (buying|purchases)|geopolitical|tensions|war\b|bullish/i],
    down: [/\b(gold|silver|bullion|prices?)\b[^.]{0,40}\b(falls?|fell|drops?|slips?|slides?|declines?|tumbles?|plunges?|sinks?|retreats?|eases?|lower|down)\b/i,
      /rate hikes?|hawkish|stronger dollar|dollar (rises|gains|firms|strengthens|jumps)|yields? (rise|jump|climb|surge)|profit[- ]taking|sell-?off|bearish|worst (year|week|month)/i],
  },
  oil: {
    up: [/\b(oil|crude|brent|wti|prices?)\b[^.]{0,40}\b(rises?|rose|gains?|climbs?|jumps?|surges?|rall(y|ies|ied)|higher|up)\b/i, /supply cut|opec\+? (cuts?|extends)|inventor(y|ies) (draw|fall|drop)|sanctions|disruption|bullish/i],
    down: [/\b(oil|crude|brent|wti|prices?)\b[^.]{0,40}\b(falls?|fell|drops?|slips?|slides?|declines?|tumbles?|plunges?|lower|down)\b/i, /inventor(y|ies) (build|rise)|supply (glut|growth|rises)|demand (worries|concerns|slows)|bearish|downward pressure/i],
  },
  crypto: {
    up: [/\b(bitcoin|btc|crypto)\b[^.]{0,40}\b(rises?|rose|gains?|climbs?|jumps?|surges?|soars?|rall(y|ies|ied)|rebounds?|record|higher|up)\b/i, /etf inflows?|rate cuts?|dovish|adoption|bullish|all-time high/i],
    down: [/\b(bitcoin|btc|crypto)\b[^.]{0,40}\b(falls?|fell|drops?|slips?|slides?|declines?|tumbles?|plunges?|crash(es)?|lower|down)\b/i, /etf outflows?|hack|liquidations?|rate hikes?|hawkish|bearish|sell-?off/i],
  },
};
// Mẫu chung cho mọi tài sản: thủng/giữ mốc giá.
const COMMON_UP = /\b(breaks?|climbs?|jumps?|surges?|pushes?) above\b|\breclaims?\b|\bholds? (onto )?gains?\b|\bcracks? \$/i;
const COMMON_DOWN = /\bfails? to hold\b|\b(slips?|drops?|falls?|breaks?|sinks?|dips?) below\b|\bloses? \$/i;
const ASSET_GROUP = { XAUUSD: 'metal', XAGUSD: 'metal', USOIL: 'oil', BTCUSDT: 'crypto' };

// Điểm 0–100 (50 = trung tính) theo tiêu đề, cho đúng tài sản đang xem. Chỉ để tham khảo.
function assessHeadline(title, symbol) {
  const lex = LEXICON[ASSET_GROUP[symbol] || 'metal'];
  const down = lex.down.reduce((n, re) => n + (re.test(title) ? 1 : 0), 0) + (COMMON_DOWN.test(title) ? 1 : 0);
  // "không giữ được mốc" lấn át các từ tăng trong cùng tiêu đề (vd: Bitcoin fails to hold $50,000 ... near record)
  const up = COMMON_DOWN.test(title) && /fails? to hold/i.test(title) ? 0
    : lex.up.reduce((n, re) => n + (re.test(title) ? 1 : 0), 0) + (COMMON_UP.test(title) ? 1 : 0);
  const score = Math.min(90, Math.max(10, 50 + (up - down) * 18));
  return { score, tone: score > 50 ? 'Tích cực' : score < 50 ? 'Tiêu cực' : 'Trung tính' };
}

function parseDate(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  // Investing.com: "2026-12-10 07:07:30" (giờ GMT, không ghi múi giờ)
  const d = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw) ? new Date(`${raw.replace(' ', 'T')}Z`) : new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function cleanLink(link) { return /^https?:\/\//i.test(link) ? link : ''; }

async function googleNews(symbol) {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(NEWS_QUERIES[symbol])}&hl=en-US&gl=US&ceid=US:en`;
  const xml = await fetchText(url);
  return items(xml).slice(0, 30).map(itemXml => {
    const rawTitle = tag(itemXml, 'title');
    const source = tag(itemXml, 'source') || 'Google News';
    const title = rawTitle.endsWith(` - ${source}`) ? rawTitle.slice(0, -(source.length + 3)) : rawTitle;
    return { title, source, link: cleanLink(tag(itemXml, 'link')), publishedAt: parseDate(tag(itemXml, 'pubDate')) };
  });
}

// Thông cáo chính sách tiền tệ của Fed: ảnh hưởng mạnh tới vàng, bạc, BTC.
async function fedReleases() {
  const xml = await fetchText(FED_URL);
  return items(xml)
    .filter(itemXml => /monetary policy/i.test(tag(itemXml, 'category')) || /FOMC|monetary policy|interest rate|discount rate/i.test(tag(itemXml, 'title')))
    .slice(0, 6)
    .map(itemXml => ({
      title: tag(itemXml, 'title'),
      source: 'Federal Reserve (chính thức)',
      link: cleanLink(tag(itemXml, 'link')),
      publishedAt: parseDate(tag(itemXml, 'pubDate')),
      official: true,
    }));
}

async function investingCommodities(symbol) {
  const xml = await fetchText(INVESTING_COMMODITIES_URL);
  const re = ASSET_RE[symbol];
  return items(xml)
    .map(itemXml => ({
      title: tag(itemXml, 'title'),
      source: tag(itemXml, 'author') ? `Investing.com · ${tag(itemXml, 'author')}` : 'Investing.com',
      link: cleanLink(tag(itemXml, 'link')),
      publishedAt: parseDate(tag(itemXml, 'pubDate')),
    }))
    .filter(item => re.test(item.title));
}

// Tin không nhắc tới tài sản hay yếu tố vĩ mô chi phối nó thì bỏ (kết quả tìm kiếm hay lẫn tin không liên quan).
const MACRO_RE = /\bfed\b|fomc|federal reserve|dollar|yields?\b|treasur|inflation|\bcpi\b|payrolls?|interest rates?|rate (cut|hike)/i;
const isRelevant = (item, symbol) => item.official || ASSET_RE[symbol].test(item.title) || MACRO_RE.test(item.title);

const normTitle = t => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 70);

function combineNews(symbol, lists, now = Date.now()) {
  const seen = new Set();
  const out = [];
  const maxAge = 3 * 86400000;
  for (const item of lists.flat()) {
    if (!item || !item.title || !isRelevant(item, symbol)) continue;
    const key = normTitle(item.title);
    if (seen.has(key)) continue;
    seen.add(key);
    const t = item.publishedAt ? new Date(item.publishedAt).getTime() : 0;
    // thông cáo Fed giữ tới 14 ngày (quyết định lãi suất còn chi phối thị trường lâu)
    if (t && now - t > (item.official ? 14 * 86400000 : maxAge)) continue;
    out.push({ ...item, ...assessHeadline(item.title, symbol) });
  }
  out.sort((a, b) => new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0));
  return out.slice(0, 24);
}

async function getNews(symbol) {
  const key = NEWS_QUERIES[String(symbol || '').toUpperCase()] ? String(symbol).toUpperCase() : 'XAUUSD';
  return cached(`news:${key}`, NEWS_TTL_MS, async () => {
    const jobs = [
      ['Google News', googleNews(key)],
      ['Federal Reserve', key === 'USOIL' ? Promise.resolve([]) : fedReleases()],
      ['Investing.com', key === 'BTCUSDT' ? Promise.resolve([]) : investingCommodities(key)],
    ];
    const settled = await Promise.allSettled(jobs.map(j => j[1]));
    const ok = settled.map((s, i) => (s.status === 'fulfilled' ? jobs[i][0] : null)).filter(Boolean);
    if (!ok.length) throw new Error('Không tải được nguồn tin nào');
    const lists = settled.map(s => (s.status === 'fulfilled' ? s.value : []));
    return { symbol: key, items: combineNews(key, lists), source: ok.join(' + '), fetchedAt: new Date().toISOString() };
  });
}

module.exports = {
  getCalendar,
  getNews,
  // xuất cho kiểm thử
  _parseMyfxbook: parseMyfxbook,
  _mergeCalendar: mergeCalendar,
  _assessHeadline: assessHeadline,
  _combineNews: combineNews,
  _eventBias: eventBias,
  _summarizeBias: summarizeBias,
};
