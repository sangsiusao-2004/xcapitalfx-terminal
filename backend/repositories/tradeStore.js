// Kho dữ liệu cho phần đặt lệnh MT5 (một tệp JSON trên máy chủ, ghi kiểu thay thế để không hỏng tệp).
const fs = require('fs');
const path = require('path');

const FILE = () => process.env.TRADE_STORE_FILE || path.resolve(__dirname, '..', '..', 'data', 'trade-store.json');

let cache = null;

function empty() { return { signals: {}, users: {}, orders: [], audit: [], cloudTrash: [], cloudLost: [] }; }

function load() {
  if (cache) return cache;
  try {
    cache = { ...empty(), ...JSON.parse(fs.readFileSync(FILE(), 'utf8')) };
  } catch (err) {
    // tệp hỏng thì dừng hẳn, không được âm thầm xoá cài đặt bảo mật của người dùng
    if (err.code !== 'ENOENT') throw new Error(`Không đọc được kho lệnh: ${err.message}`);
    cache = empty();
  }
  return cache;
}

function save() {
  const file = FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeSync(fd, JSON.stringify(cache)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

function reset() { cache = null; }

module.exports = { load, save, reset };
