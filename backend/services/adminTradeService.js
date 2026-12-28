// Trang admin: ai đang nối MT5 và lãi/lỗ thật của các lệnh đặt từ web.
// Chỉ dùng số sàn đã báo về (sổ lệnh do cloudService ghi). Số nào chưa đọc được từ sàn thì đếm riêng, không ước lượng.
const api = require('./metaApiClient');
const store = require('../repositories/tradeStore');

const CHECK_MS = 5000;
const r2 = v => Math.round(v * 100) / 100;
const lower = v => String(v || '').trim().toLowerCase();

// Trạng thái ghi trong sổ có thể đã cũ (không ai xem thì web không hỏi lại sàn), nên hỏi thẳng máy chạy MT5.
async function liveState(conn) {
  if (conn.cloud.phase !== 'ready' || !api.free()) return conn.cloud.phase === 'ready' && !conn.cloud.troubleSince;
  let timer;
  try {
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('quá lâu')), CHECK_MS); });
    const a = await Promise.race([api.readAccount(conn.cloud.accountId), late]);
    return a.state === 'DEPLOYED' && a.connectionStatus === 'CONNECTED';
  } catch (err) { return err.status === 404 ? false : null; } finally { clearTimeout(timer); }
}

function connectionView(conn, live) {
  const { phase } = conn.cloud;
  const [state, note] = !api.enabled() ? ['off', 'Máy chủ đang tắt chức năng MT5']
    : phase === 'ready' ? (live ? ['on', ''] : live === null ? ['unknown', 'Chưa hỏi được máy chạy MT5'] : ['lost', 'Đang mất kết nối với sàn, web tự nối lại'])
      : phase === 'sleeping' ? ['on', 'Đang tạm nghỉ, tự nối lại khi khách mở trang']
        : phase === 'failed' || phase === 'blocked' ? ['off', conn.cloud.message || 'Lần nối gần nhất bị lỗi']
          : ['wait', ''];
  const login = String(conn.info?.account || '');
  return {
    state, note, server: conn.info?.server || conn.cloud.server || '', login: login && `••${login.slice(-3)}`,
    demo: typeof conn.info?.demo === 'boolean' ? conn.info.demo : null,
  };
}

// Mỗi khách: tách riêng tiền thật / demo và từng loại tiền, vì cộng chung sẽ ra số không có thật.
function profitOf(orders, connections) {
  const groups = new Map();
  for (const o of orders) {
    const closed = String(o.status).startsWith('closed');
    if (!o.cloud || !(closed || ['filled', 'detached', 'checking'].includes(o.status))) continue;
    const conn = connections.find(c => c.id === o.connectionId);
    const demo = typeof o.demo === 'boolean' ? o.demo : typeof conn?.info?.demo === 'boolean' ? conn.info.demo : null;
    const currency = o.currency || conn?.info?.currency || '';
    const key = `${demo}|${currency}`;
    if (!groups.has(key)) groups.set(key, { demo, currency, closed: 0, closedCount: 0, floating: 0, openCount: 0, unread: 0 });
    const g = groups.get(key);
    if (closed) {
      if (Number.isFinite(o.profit)) { g.closed += o.profit; g.closedCount += 1; } else g.unread += 1;
      continue;
    }
    if (Number.isFinite(o.realized)) g.closed += o.realized; // phần đã đóng của lệnh còn chạy
    const fresh = o.status === 'filled' && conn && !conn.revoked && conn.cloud?.phase === 'ready' && !conn.cloud.troubleSince;
    if (fresh && Number.isFinite(o.profit)) { g.floating += o.profit; g.openCount += 1; }
    if (!fresh || !Number.isFinite(o.profit) || o.realizedLot !== o.lot) g.unread += 1;
  }
  return [...groups.values()].map(g => ({ ...g, closed: r2(g.closed), floating: r2(g.floating) }))
    .sort((a, b) => (a.demo === true) - (b.demo === true));
}

async function overview() {
  const db = store.load();
  const orders = new Map();
  for (const o of db.orders) { const k = lower(o.email); if (!orders.has(k)) orders.set(k, []); orders.get(k).push(o); }
  const users = {};
  await Promise.all(Object.entries(db.users).map(async ([email, u]) => {
    const conn = u.connections.find(c => c.type === 'cloud' && !c.revoked);
    const mine = orders.get(lower(email)) || [];
    if (!conn && !mine.length) return;
    const live = conn && api.enabled() ? await liveState(conn) : false;
    users[lower(email)] = { connection: conn ? connectionView(conn, live) : null, profit: profitOf(mine, u.connections) };
  }));
  return { users };
}

module.exports = { overview, _profitOf: profitOf };
