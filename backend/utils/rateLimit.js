const { HttpError } = require('./jsonResponse');

const buckets = new Map();

function clientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || (req.socket && req.socket.remoteAddress) || 'unknown';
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
