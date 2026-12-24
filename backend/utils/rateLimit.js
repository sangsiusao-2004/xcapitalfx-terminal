const { HttpError } = require('./jsonResponse');

// Số tầng proxy tin cậy trước máy chủ (0 = không có; sau Caddy/Nginx đặt 1). Chỉ đọc một lần khi khởi động.
const TRUST_HOPS = Math.max(0, Math.floor(Number(process.env.TRUST_PROXY_HOPS) || 0));

const buckets = new Map();

// IP thật của client. Mặc định dùng địa chỉ kết nối trực tiếp (không thể giả). X-Forwarded-For do client gửi
// nên chỉ tin đúng số tầng proxy đã khai báo: lấy phần tử cách bên phải TRUST_HOPS vị trí (phần do proxy ngoài
// cùng của mình ghi), các phần bên trái có thể do client bịa nên bỏ qua.
function clientIp(req) {
  const direct = (req.socket && req.socket.remoteAddress) || 'unknown';
  if (!TRUST_HOPS) return direct;
  const chain = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
  return chain[chain.length - TRUST_HOPS] || direct;
}

// Cửa sổ trượt đơn giản trong bộ nhớ: tối đa `limit` lần / `windowMs` cho mỗi key.
function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const hits = (buckets.get(key) || []).filter(t => now - t < windowMs);
  if (hits.length >= limit) {
    const retrySec = Math.ceil((windowMs - (now - hits[0])) / 1000);
    buckets.set(key, hits);
    throw new HttpError(429, `Bạn thao tác quá nhanh. Vui lòng thử lại sau ${retrySec} giây.`);
  }
  hits.push(now);
  buckets.set(key, hits);
}

setInterval(() => {
  const now = Date.now();
  for (const [key, hits] of buckets) {
    if (!hits.length || now - hits[hits.length - 1] > 60 * 60 * 1000) buckets.delete(key);
  }
}, 10 * 60 * 1000).unref();

module.exports = { rateLimit, clientIp };
