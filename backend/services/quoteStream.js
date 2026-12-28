// Luồng giá đẩy từ máy chủ xuống trình duyệt (Server-Sent Events).
// Trước đây mỗi tab tự hỏi giá ~250 lần/5 phút và bị chặn sau ~2,5 phút. Giờ máy chủ hỏi nguồn MỘT lần mỗi 2 giây
// cho tất cả mọi người, chỉ gửi mã nào đổi giá; không có ai xem thì dừng hỏi.
const marketService = require('./marketService');
const { HttpError } = require('../utils/jsonResponse');

const GROUPS = [
  ['XAUUSD', 'XAGUSD', 'USOIL'],
  ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT'],
];
const POLL_MS = 2000;
const RETRY_MS = 1000;   // lỗi thì hỏi lại sớm hơn
const PING_MS = 4000;
const STALE_MS = 10000;
const SOURCE_MS = 6000;  // nguồn không trả lời trong ngần này thì bỏ lượt, hỏi lại ngay
const MAX_PER_IP = 30;
const MAX_TOTAL = 3000;

const clients = new Set();   // { res, ip }
const latest = new Map();    // mã -> bản ghi giá
const okAt = new Map();      // mã -> lần lấy được gần nhất
const timers = new Map();    // nhóm mã -> hẹn giờ lượt sau
let pinger = null;

const send = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
const broadcast = (event, data) => { for (const c of clients) send(c.res, event, data); };
const pingData = now => ({ at: new Date(now).toISOString(), stale: GROUPS.flat().filter(s => now - (okAt.get(s) || 0) > STALE_MS) });
const changed = (a, b) => !a || a.price !== b.price || a.change !== b.change || a.status !== b.status || a.high !== b.high || a.low !== b.low;

// Mỗi nhóm một vòng riêng: nguồn vàng chậm không làm giá coin đứng lại, và ngược lại.
async function poll(group) {
  let late;
  const limit = new Promise((_, no) => { late = setTimeout(() => no(new Error('nguồn giá trả lời quá chậm')), SOURCE_MS); });
  try {
    const list = await Promise.race([marketService.getTickers24h(group.join(',')), limit]);
    const updates = [];
    for (const q of list) {
      okAt.set(q.symbol, Date.now());
      if (changed(latest.get(q.symbol), q)) updates.push(q);
      latest.set(q.symbol, q);
    }
    if (updates.length) broadcast('quotes', updates);
  } finally { clearTimeout(late); }
}

async function loop(group) {
  let wait = POLL_MS;
  try { await poll(group); } catch (err) { wait = RETRY_MS; console.warn('[stream] lỗi lấy giá:', err.message); }
  if (clients.size) timers.set(group, setTimeout(loop, wait, group)); else timers.delete(group);
}
const ping = () => { if (clients.size) broadcast('ping', pingData(Date.now())); else { clearInterval(pinger); pinger = null; } };

function subscribe(req, res, ip) {
  if (clients.size >= MAX_TOTAL) throw new HttpError(503, 'Máy chủ đang đông, vui lòng thử lại sau.');
  if ([...clients].filter(c => c.ip === ip).length >= MAX_PER_IP) throw new HttpError(429, 'Quá nhiều cửa sổ đang mở từ mạng này.');
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform', // không cho proxy nén/gom, giá phải tới ngay
    'X-Accel-Buffering': 'no',
    Connection: 'keep-alive',
  });
  res.write('retry: 3000\n\n');
  const client = { res, ip };
  clients.add(client);
  // giá đã cũ (lúc không ai xem máy chủ ngừng hỏi) thì không gửi, chờ lượt lấy mới
  const now = Date.now();
  const fresh = [...latest.values()].filter(q => now - (okAt.get(q.symbol) || 0) <= STALE_MS);
  if (fresh.length) send(res, 'quotes', fresh);
  const drop = () => clients.delete(client);
  req.on('close', drop);
  res.on('error', drop);
  if (!timers.size && !fresh.length) latest.clear();
  for (const g of GROUPS) if (!timers.has(g)) { timers.set(g, true); loop(g); }
  if (!pinger) pinger = setInterval(ping, PING_MS);
  setTimeout(() => { if (clients.has(client)) send(res, 'ping', pingData(Date.now())); }, 1200).unref(); // báo tình trạng ngay sau lượt lấy đầu
}

module.exports = { subscribe, _clients: clients, _symbols: GROUPS.flat(), _okAt: okAt };
