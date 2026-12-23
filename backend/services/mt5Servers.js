// Danh bạ máy chủ MT5 của các sàn: danh sách công khai của MetaQuotes (dùng cho MT5 bản web), làm mới mỗi ngày.
// Không tải được thì dùng bản lưu sẵn trong mã nguồn.
const URL_DEFAULT = 'https://metatraderweb.app/trade/servers?version=5';
const DAY = 86400000;
const NAME = /^[\p{L}\p{N} ._\-()&]{3,60}$/u; // cùng quy tắc với lúc kết nối

// 10 sàn phổ biến tại Việt Nam: gom mọi công ty con về một mục; extra = máy chủ có thật nhưng thiếu trong danh sách bản web
const BRANDS = require('../utils/mt5Brands.json').map(b => ({ ...b, re: new RegExp(b.match, 'i') }));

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

// Mỗi sàn: { broker, key, alias, popular, groups: [{ name, servers }] } — groups là từng công ty con của sàn.
function catalog() {
  if (index) return index;
  const known = new Set(names.map(s => s.toLowerCase()));
  const all = [...names, ...BRANDS.flatMap(b => b.extra).filter(s => !known.has(s.toLowerCase()))];
  const by = new Map();
  for (const s of all) {
    const brand = BRANDS.find(b => b.re.test(s));
    const unit = brokerOf(s);
    const key = brand ? squash(brand.name) : squash(unit);
    if (!by.has(key)) by.set(key, { broker: brand?.name || unit, key, alias: brand?.alias || [key], popular: Boolean(brand), units: new Map() });
    const g = by.get(key);
    if (!g.units.has(squash(unit))) g.units.set(squash(unit), { name: unit, servers: [] });
    g.units.get(squash(unit)).servers.push(s);
  }
  const list = [...by.values()].map(({ units, ...b }) => ({
    ...b, groups: [...units.values()].map(u => ({ ...u, servers: u.servers.sort(byName) })).sort((a, c) => c.servers.length - a.servers.length || a.name.localeCompare(c.name)),
  }));
  index = { list, total: all.length, popular: BRANDS.map(b => list.find(x => x.broker === b.name)).filter(Boolean) };
  return index;
}

const byName = (a, b) => isDemo(b) - isDemo(a) || a.localeCompare(b, 'en', { numeric: true });
const count = b => b.groups.reduce((n, g) => n + g.servers.length, 0);
const view = ({ broker, popular, groups }) => ({ broker, popular, count: count({ groups }), groups });

// extra: kết quả của MetaApi [{ broker: tên công ty, server }], gộp vào và bỏ tên trùng.
function search(q, extra = [], limit = 40) {
  refresh();
  const words = String(q || '').toLowerCase().split(/[\s\-_.]+/).map(squash).filter(Boolean);
  const { list, total, popular } = catalog();
  if (!words.length) return { total, brokers: popular.map(view) };
  const joined = words.join('');
  const hit = s => { const t = squash(s); return t.includes(joined) || words.every(w => t.includes(w)); };
  const seen = new Set();
  const out = [];
  const exact = new Set(); // sàn trùng tên với chữ khách gõ: hiện đủ mọi máy chủ
  for (const b of list) {
    const whole = b.alias.some(a => a.startsWith(joined)) || (!b.popular && b.key.includes(joined));
    if (whole) exact.add(b.key);
    const groups = whole ? b.groups : b.groups.map(g => ({ ...g, servers: g.servers.filter(hit) })).filter(g => g.servers.length);
    if (groups.length) { groups.forEach(g => g.servers.forEach(s => seen.add(s.toLowerCase()))); out.push({ ...b, groups }); }
  }
  for (const { broker, server } of extra) {
    if (!NAME.test(server) || seen.has(server.toLowerCase())) continue;
    seen.add(server.toLowerCase());
    const brand = BRANDS.find(b => b.re.test(server));
    const name = brand?.name || broker; const unit = brokerOf(server);
    let b = out.find(x => x.broker === name);
    if (!b) { b = { broker: name, key: squash(name), alias: [], popular: Boolean(brand), groups: [] }; out.push(b); }
    const i = b.groups.findIndex(g => g.name === unit);
    if (i < 0) b.groups = [...b.groups, { name: unit, servers: [server] }];
    else b.groups = b.groups.map((g, n) => (n === i ? { ...g, servers: [...g.servers, server].sort(byName) } : g)); // không sửa vào danh bạ gốc
  }
  const rank = b => (exact.has(b.key) && b.popular ? 0 : b.key === joined ? 1 : b.popular ? 2 : b.key.startsWith(joined) ? 3 : 4);
  out.sort((a, b) => rank(a) - rank(b) || a.broker.localeCompare(b.broker));
  return { total, found: out.length, brokers: out.slice(0, limit).map(view) };
}

module.exports = { search, refresh };
