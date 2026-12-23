// Mã xác thực 6 số theo thời gian (RFC 6238, dùng được với Google Authenticator, Authy, Microsoft Authenticator).
const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SEC = 30;

function base32Encode(buf) {
  let bits = 0; let value = 0; let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(text) {
  let bits = 0; let value = 0; const out = [];
  for (const ch of String(text).toUpperCase().replace(/[^A-Z2-7]/g, '')) {
    value = (value << 5) | ALPHABET.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

function codeAt(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const num = (h.readUInt32BE(off) & 0x7fffffff) % 1000000;
  return String(num).padStart(6, '0');
}

// Trả về số bước thời gian đã khớp (để chặn dùng lại cùng một mã), hoặc null nếu sai. Cho lệch ±30 giây.
function verify(secret, code, nowMs = Date.now(), lastStep = 0) {
  const clean = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(clean)) return null;
  const now = Math.floor(nowMs / 1000 / STEP_SEC);
  for (const step of [now, now - 1, now + 1]) {
    if (step <= lastStep) continue;
    if (crypto.timingSafeEqual(Buffer.from(codeAt(secret, step)), Buffer.from(clean))) return step;
  }
  return null;
}

const newSecret = () => base32Encode(crypto.randomBytes(20));
const currentCode = (secret, nowMs = Date.now()) => codeAt(secret, Math.floor(nowMs / 1000 / STEP_SEC));
const otpauthUri = (secret, account) => `otpauth://totp/${encodeURIComponent(`X Capital:${account}`)}?secret=${secret}&issuer=${encodeURIComponent('X Capital')}`;

module.exports = { newSecret, verify, currentCode, otpauthUri, base32Encode, base32Decode };
