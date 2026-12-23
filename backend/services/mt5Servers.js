// Danh bạ máy chủ MT5 của các sàn: danh sách công khai của MetaQuotes (dùng cho MT5 bản web), làm mới mỗi ngày.
// Không tải được thì dùng bản lưu sẵn trong mã nguồn.
const URL_DEFAULT = 'https://metatraderweb.app/trade/servers?version=5';
const DAY = 86400000;
const NAME = /^[\p{L}\p{N} ._\-()&]{3,60}$/u; // cùng quy tắc với lúc kết nối

let names = require('../utils/mt5Servers.json');
let nextTry = 0;
let index = null;

const squash = s => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
// "ICMarkets-MT5-2" → sàn "ICMarkets"; tên không có gạch nối thì chính nó là tên sàn
const brokerOf = s => s.split('-')[0].trim();
const isDemo = s => /demo|trial/i.test(s);

async function refresh() {
  const url = process.env.MT5_SERVERS_URL || URL_DEFAULT;
  if (url === 'off' || Date.now() < nextTry) return;
  nextTry = Date.now() + 3600000;
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const list = [...new Set(((await res.json()).mt5 || []).filter(s => typeof s === 'string' && NAME.test(s)))];
    if (list.length < 1000) throw new Error(`chỉ có ${list.length} máy chủ`); // danh sách cụt thì giữ bản cũ
    names = list; index = null; nextTry = Date.now() + DAY;
  } catch (err) { console.error('[mt5] chưa cập nhật được danh sách máy chủ, dùng bản cũ:', err.message); }
}

function groups() {
  if (index) return index;
  const by = new Map();
  for (const s of names) { const b = brokerOf(s); const k = squash(b); if (!by.has(k)) by.set(k, { broker: b, key: k, servers: [] }); by.get(k).servers.push(s); }
  index = [...by.values()];
  return index;
}

const byName = (a, b) => isDemo(b) - isDemo(a) || a.localeCompare(b, 'en', { numeric: true });
const HINTS = ['GTCGlobalSA', 'GTCFX', 'Exness', 'ICMarketsSC', 'XMGlobal', 'VantageMarkets', 'HFMarketsGlobal', 'FBS', 'Pepperstone', 'RoboForex', 'Tickmill', 'FxPro'].map(squash);

// extra: kết quả của MetaApi [{ broker: tên công ty, server }], gộp vào và bỏ tên trùng.
function search(q, extra = [], limit = 40) {
  refresh();
  const words = String(q || '').toLowerCase().split(/[\s\-_.]+/).map(squash).filter(Boolean);
  const total = names.length;
  if (!words.length) return { total, brokers: HINTS.map(h => groups().find(g => g.key === h)).filter(Boolean).map(g => ({ broker: g.broker, servers: [...g.servers].sort(byName) })) };
  const joined = words.join('');
  const hit = s => { const t = squash(s); return t.includes(joined) || words.every(w => t.includes(w)); };
  const seen = new Set();
  const out = [];
  for (const g of groups()) {
    const servers = hit(g.key) ? g.servers : g.servers.filter(hit);
    if (servers.length) { servers.forEach(s => seen.add(s.toLowerCase())); out.push({ broker: g.broker, key: g.key, servers: [...servers].sort(byName) }); }
  }
  const more = new Map();
  for (const { broker, server } of extra) if (NAME.test(server) && !seen.has(server.toLowerCase())) { seen.add(server.toLowerCase()); more.set(broker, [...(more.get(broker) || []), server]); }
  for (const [broker, servers] of more) out.push({ broker, key: squash(broker), servers: servers.sort(byName) });
  const rank = g => (g.key === joined ? 0 : g.key.startsWith(joined) || g.key.startsWith(words[0]) ? 1 : 2);
  out.sort((a, b) => rank(a) - rank(b) || a.broker.localeCompare(b.broker));
  return { total, found: out.length, brokers: out.slice(0, limit).map(({ key, ...g }) => g) };
}

module.exports = { search, refresh };
