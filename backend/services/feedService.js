// Lịch kinh tế (Forex Factory weekly JSON) và radar tin tức (Google News RSS), có cache trong bộ nhớ.
const CALENDAR_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const CALENDAR_TTL_MS = 15 * 60 * 1000; // nguồn chặn nếu gọi dày, nên cache lâu
const NEWS_TTL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 12000;

const cache = new Map();

async function cached(key, ttlMs, loader) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  try {
    const value = await loader();
    cache.set(key, { at: Date.now(), value });
    return value;
  } catch (err) {
    // Nguồn lỗi tạm thời: trả bản cũ nếu có, để giao diện không trống.
    if (hit) return { ...hit.value, stale: true };
    throw err;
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

// ---------- Lịch kinh tế ----------
function parseNumber(value) {
  if (value === undefined || value === null) return NaN;
  const text = String(value).trim();
  if (!text) return NaN;
  const match = text.replace(/,/g, '').match(/^(-?\d+(?:\.\d+)?)([KMBT%]?)/i);
  if (!match) return NaN;
  const mult = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 }[match[2].toUpperCase()] || 1;
  return Number(match[1]) * mult;
}

// Tin "tốt cho USD" thường gây áp lực lên vàng/BTC. Với thất nghiệp, số cao hơn là xấu cho USD.
const INVERTED_TITLES = /unemployment|jobless|claims|deficit/i;

function eventBias(event) {
  if (event.country !== 'USD') return { xau: 'Chưa xác định', btc: 'Chưa xác định' };
  const actual = parseNumber(event.actual);
  const forecast = parseNumber(event.forecast);
  if (!Number.isFinite(actual) || !Number.isFinite(forecast) || actual === forecast) {
    return { xau: 'Chưa xác định', btc: 'Chưa xác định' };
  }
  let usdStrong = actual > forecast;
  if (INVERTED_TITLES.test(event.title || '')) usdStrong = !usdStrong;
  return usdStrong
    ? { xau: 'Giảm', btc: 'Giảm' }
    : { xau: 'Tăng', btc: 'Tăng' };
}

const IMPACT_LABEL = { High: 'Đỏ', Medium: 'Cam', Low: 'Vàng', Holiday: 'Xám', 'Non-Economic': 'Xám' };

function summarizeBias(events, key) {
  let up = 0;
  let down = 0;
  events.forEach(event => {
    if (event.bias[key] === 'Tăng') up += event.impact === 'High' ? 2 : 1;
    if (event.bias[key] === 'Giảm') down += event.impact === 'High' ? 2 : 1;
  });
  if (!up && !down) return 'Chưa xác định';
  if (up === down) return 'Trung tính';
  return up > down ? 'Tăng' : 'Giảm';
}

async function getCalendar() {
  return cached('calendar', CALENDAR_TTL_MS, async () => {
    const raw = JSON.parse(await fetchText(CALENDAR_URL));
    if (!Array.isArray(raw)) throw new Error('Invalid calendar payload');
    const events = raw
      .map(item => {
        const event = {
          title: String(item.title || ''),
          country: String(item.country || ''),
          date: new Date(item.date).toISOString(),
          impact: String(item.impact || 'Low'),
          forecast: String(item.forecast || ''),
          previous: String(item.previous || ''),
          actual: String(item.actual || ''),
        };
        event.impactLabel = IMPACT_LABEL[event.impact] || 'Xám';
        event.bias = eventBias(event);
        return event;
      })
      .filter(event => !Number.isNaN(new Date(event.date).getTime()))
      .sort((a, b) => new Date(a.date) - new Date(b.date));

    return {
      events,
      bias: { xau: summarizeBias(events, 'xau'), btc: summarizeBias(events, 'btc') },
      source: 'Forex Factory',
      fetchedAt: new Date().toISOString(),
    };
  });
}

// ---------- Radar tin tức ----------
const NEWS_QUERIES = {
  XAUUSD: 'gold price OR XAUUSD when:2d',
  XAGUSD: 'silver price OR XAGUSD when:2d',
  USOIL: 'crude oil price OR WTI when:2d',
  BTCUSDT: 'bitcoin price when:2d',
};

const POSITIVE = /(surge|soar|rall(y|ies)|jump|gain|climb|record high|rise|rises|rising|bull|rebound|strong demand|buying|up \d)/i;
const NEGATIVE = /(fall|falls|drop|slump|plunge|tumble|decline|slide|bear|sell-?off|pressure|weak|lower|down \d|loss)/i;

function decodeEntities(text) {
  return String(text || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function tag(xml, name) {
  const match = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return match ? decodeEntities(match[1]).trim() : '';
}

// Điểm tâm lý 0–100 dựa trên từ khoá tiêu đề (50 = trung tính). Chỉ để tham khảo.
function sentimentScore(title) {
  let score = 50;
  const pos = (title.match(new RegExp(POSITIVE.source, 'gi')) || []).length;
  const neg = (title.match(new RegExp(NEGATIVE.source, 'gi')) || []).length;
  score += pos * 8 - neg * 8;
  return Math.min(95, Math.max(5, score));
}

async function getNews(symbol) {
  const key = String(symbol || 'XAUUSD').toUpperCase();
  const query = NEWS_QUERIES[key] || NEWS_QUERIES.XAUUSD;
  return cached(`news:${key}`, NEWS_TTL_MS, async () => {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
    const xml = await fetchText(url);
    const items = (xml.match(/<item>[\s\S]*?<\/item>/g) || []).slice(0, 18).map(itemXml => {
      const rawTitle = tag(itemXml, 'title');
      const source = tag(itemXml, 'source') || 'Google News';
      const title = rawTitle.endsWith(` - ${source}`) ? rawTitle.slice(0, -(source.length + 3)) : rawTitle;
      const link = tag(itemXml, 'link');
      const pubDate = new Date(tag(itemXml, 'pubDate'));
      const score = sentimentScore(title);
      return {
        title,
        source,
        link: /^https?:\/\//i.test(link) ? link : '',
        publishedAt: Number.isNaN(pubDate.getTime()) ? null : pubDate.toISOString(),
        score,
        tone: score >= 56 ? 'Tích cực' : score <= 44 ? 'Tiêu cực' : 'Trung tính',
      };
    });
    items.sort((a, b) => new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0));
    return { symbol: key, items, source: 'Google News', fetchedAt: new Date().toISOString() };
  });
}

module.exports = { getCalendar, getNews };
