// Adapter dữ liệu vĩ mô cho đội Agent, lấy từ hệ thống/API sẵn có của web + nguồn chính thức:
//  - DXY: báo giá TVC:DXY qua bộ quét TradingView mà web đang dùng cho giá vàng.
//  - Lợi suất trái phiếu Mỹ 2 năm / 10 năm: Bộ Tài chính Mỹ (treasury.gov, số liệu chính thức theo ngày).
//  - Lịch kinh tế, tin tức: feedService của web (Forex Factory + Myfxbook, Google News + Fed + Investing).
// Nguồn nào lỗi thì để null và ghi vào `missing`; Agent được dặn không suy đoán phần thiếu.
const tradingViewRepository = require('../repositories/tradingViewRepository');
const feedService = require('../services/feedService');

const TREASURY_URL = 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value_month=';
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  return value;
}
const r2 = v => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

async function getDxy() {
  return cached('dxy', 5 * 60e3, async () => {
    const raw = await tradingViewRepository.getQuotes(['TVC:DXY']);
    const d = raw?.data?.[0]?.d;
    if (!d || !Number.isFinite(Number(d[1]))) throw new Error('không có báo giá DXY');
    return { price: r2(Number(d[1])), changePct: r2(Number(d[2])), source: 'TradingView TVC:DXY' };
  });
}

function parseTreasury(xml) {
  const rows = [];
  for (const entry of String(xml).match(/<m:properties>[\s\S]*?<\/m:properties>/g) || []) {
    const date = (entry.match(/<d:NEW_DATE[^>]*>([^<]+)</) || [])[1];
    const y2 = Number((entry.match(/<d:BC_2YEAR[^>]*>([^<]+)</) || [])[1]);
    const y10 = Number((entry.match(/<d:BC_10YEAR[^>]*>([^<]+)</) || [])[1]);
    if (date && Number.isFinite(y10)) rows.push({ date: date.slice(0, 10), y2: Number.isFinite(y2) ? y2 : null, y10 });
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

async function getTreasuryYields(now = new Date()) {
  return cached('ust', 60 * 60e3, async () => {
    const months = [now, new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15))]
      .map(d => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
    let rows = [];
    for (const m of months) {
      const res = await fetch(TREASURY_URL + m, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; XCapitalTerminal/1.0)' }, signal: AbortSignal.timeout(12000) });
      if (!res.ok) throw new Error(`treasury HTTP ${res.status}`);
      rows = parseTreasury(await res.text()).concat(rows);
      if (rows.length >= 6) break;
    }
    rows.sort((a, b) => a.date.localeCompare(b.date));
    if (rows.length < 2) throw new Error('thiếu dữ liệu lợi suất');
    const last = rows[rows.length - 1]; const prev = rows[rows.length - 2]; const week = rows[Math.max(0, rows.length - 6)];
    return {
      date: last.date,
      us10y: last.y10, us2y: last.y2,
      us10yChangeBp: Math.round((last.y10 - prev.y10) * 100),
      us10yChange5dBp: Math.round((last.y10 - week.y10) * 100),
      curve2s10sBp: last.y2 !== null ? Math.round((last.y10 - last.y2) * 100) : null,
      source: 'U.S. Treasury (chính thức, số liệu theo ngày)',
    };
  });
}

// Tiêu đề tin là DỮ LIỆU từ bên ngoài: cắt ký tự điều khiển, dấu ngoặc nhọn, giới hạn độ dài
// để không ai chèn được "lệnh" vào prompt của Agent.
function sanitizeHeadline(text) {
  return String(text || '').replace(/[\u0000-\u001f\u007f<>{}`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);
}

async function getCalendarRisk(nowMs = Date.now()) {
  const cal = await feedService.getCalendar();
  const usd = cal.events.filter(e => e.country === 'USD');
  const upcoming = usd.filter(e => (e.impact === 'High' || e.impact === 'Medium') && new Date(e.date).getTime() > nowMs && new Date(e.date).getTime() < nowMs + 36 * 3600e3)
    .slice(0, 10).map(e => ({ time: e.date, title: sanitizeHeadline(e.title), impact: e.impact, forecast: e.forecast || null, previous: e.previous || null, minutesAway: Math.round((new Date(e.date).getTime() - nowMs) / 60000) }));
  const released = usd.filter(e => e.actual && new Date(e.date).getTime() <= nowMs && nowMs - new Date(e.date).getTime() < 36 * 3600e3)
    .slice(-10).map(e => ({ time: e.date, title: sanitizeHeadline(e.title), impact: e.impact, actual: e.actual, forecast: e.forecast || null, goldBias: e.bias?.xau || null }));
  const nextHigh = upcoming.find(e => e.impact === 'High') || null;
  return { upcoming, released, nextHighImpactMinutes: nextHigh ? nextHigh.minutesAway : null, weeklyGoldBias: cal.bias?.xau || null, source: cal.source };
}

async function getHeadlines() {
  const news = await feedService.getNews('XAUUSD');
  return news.items.slice(0, 12).map(i => ({ time: i.publishedAt, source: sanitizeHeadline(i.source).slice(0, 40), title: sanitizeHeadline(i.title), keywordTone: i.tone, official: Boolean(i.official) }));
}

async function buildMacroContext(nowMs = Date.now()) {
  const jobs = { dxy: getDxy(), yields: getTreasuryYields(new Date(nowMs)), calendar: getCalendarRisk(nowMs), headlines: getHeadlines() };
  const keys = Object.keys(jobs);
  const settled = await Promise.allSettled(Object.values(jobs));
  const out = { generatedAt: new Date(nowMs).toISOString(), missing: [] };
  settled.forEach((s, i) => {
    if (s.status === 'fulfilled') out[keys[i]] = s.value;
    else { out[keys[i]] = null; out.missing.push(`${keys[i]}: ${s.reason?.message || 'lỗi'}`); }
  });
  return out;
}

module.exports = { buildMacroContext, getDxy, getTreasuryYields, getCalendarRisk, getHeadlines, parseTreasury, sanitizeHeadline };
