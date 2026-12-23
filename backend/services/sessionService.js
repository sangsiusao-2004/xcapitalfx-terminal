const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const COOKIE_NAME = 'xc_session';
const SESSION_TTL_SEC = 7 * 24 * 60 * 60;
const SECRET_PATH = path.resolve(__dirname, '..', '..', 'data', 'session-secret');

let cachedSecret = null;

// Ưu tiên SESSION_SECRET trong env; nếu không có thì sinh một lần và lưu vào data/
// để phiên không bị mất mỗi lần restart server.
function getSecret() {
  if (cachedSecret) return cachedSecret;
  if (process.env.SESSION_SECRET) {
    cachedSecret = process.env.SESSION_SECRET;
    return cachedSecret;
  }
  try {
    cachedSecret = fs.readFileSync(SECRET_PATH, 'utf8').trim();
  } catch (err) {
    cachedSecret = '';
  }
  if (!cachedSecret) {
    if (process.env.NODE_ENV === 'production') {
      console.warn('[session] Chưa đặt SESSION_SECRET trong môi trường: đang dùng khoá lưu trong data/session-secret. Hãy đặt SESSION_SECRET riêng trong .env.');
    }
    cachedSecret = crypto.randomBytes(32).toString('hex');
    try {
      fs.mkdirSync(path.dirname(SECRET_PATH), { recursive: true });
      fs.writeFileSync(SECRET_PATH, cachedSecret, { mode: 0o600 });
    } catch (err) {
      console.warn('[session] Không lưu được session secret, phiên sẽ mất khi restart:', err.message);
    }
  }
  return cachedSecret;
}

function sign(payload) {
  return crypto.createHmac('sha256', getSecret()).update(payload).digest('base64url');
}

// "Phiên bản phiên" gắn với mật khẩu hiện tại của tài khoản (băm HMAC, không lộ mật khẩu).
// Đổi hoặc đặt lại mật khẩu thì giá trị này đổi theo, nên mọi cookie đăng nhập cũ (kể cả cookie
// bị đánh cắp) mất hiệu lực ngay, không phải chờ hết 7 ngày.
function versionFor(passwordHash) {
  return crypto.createHmac('sha256', getSecret()).update('sv1:' + String(passwordHash || '')).digest('base64url').slice(0, 22);
}

// Cookie có đúng phiên bản của mật khẩu hiện tại không? Cookie không có phiên bản coi là không hợp lệ.
function matchesVersion(session, passwordHash) {
  if (!session || typeof session.v !== 'string' || !session.v) return false;
  const expected = Buffer.from(versionFor(passwordHash));
  const actual = Buffer.from(session.v);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function createToken(email, version) {
  const payload = Buffer.from(JSON.stringify({
    email,
    v: version,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC,
  })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

function verifyToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, signature] = token.split('.');
  const expected = Buffer.from(sign(payload));
  const actual = Buffer.from(String(signature || ''));
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.email || !data.exp || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch (err) {
    return null;
  }
}

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx < 0) return;
    const key = part.slice(0, idx).trim();
    if (key) out[key] = decodeURIComponent(part.slice(idx + 1).trim());
  });
  return out;
}

function isSecureRequest(req) {
  return Boolean(req.socket && req.socket.encrypted)
    || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function buildCookie(req, value, maxAgeSec) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  return parts.join('; ');
}

function setSessionCookie(req, res, email, version) {
  res.setHeader('Set-Cookie', buildCookie(req, createToken(email, version), SESSION_TTL_SEC));
}

function clearSessionCookie(req, res) {
  res.setHeader('Set-Cookie', buildCookie(req, '', 0));
}

// Trả về { email } nếu request có cookie phiên hợp lệ, ngược lại null.
function getSession(req) {
  return verifyToken(parseCookies(req.headers.cookie)[COOKIE_NAME]);
}

module.exports = {
  getSecret,
  versionFor,
  matchesVersion,
  setSessionCookie,
  clearSessionCookie,
  getSession,
};
