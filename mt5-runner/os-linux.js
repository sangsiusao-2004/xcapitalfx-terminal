// Phần riêng của Ubuntu: chạy MT5 qua Wine trên màn hình ảo. Xem ubuntu/README.md.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const sleep = ms => new Promise(r => { setTimeout(r, ms); });
const dataDir = () => path.join(os.homedir(), 'xcapital-mt5');
const mt5Home = '/opt/mt5';
const HELPER = process.env.MT5_HELPER || '/opt/mt5/helper.exe';
const DISPLAY = process.env.MT5_DISPLAY || ':77';
const PREFIX = process.env.WINEPREFIX || path.join(os.homedir(), 'wine');
// Chỉ đưa cho Wine và MT5 các biến cần thiết: khoá kết nối của runner không lọt sang đó
const env = () => ({
  PATH: process.env.PATH, HOME: os.homedir(), USER: os.userInfo().username, TZ: process.env.TZ || 'UTC', LC_ALL: 'C.UTF-8',
  DISPLAY, WINEPREFIX: PREFIX, WINEDEBUG: '-all', WINEDLLOVERRIDES: 'mscoree,mshtml=;winemenubuilder.exe=d;winedbg.exe=d', // không có winedbg thì MT5 sập là tắt hẳn, không để lại xác
});
const win = p => `Z:${path.resolve(p).replace(/\//g, '\\')}`; // Wine thấy ổ đĩa Linux là ổ Z:

function wine(args, timeout) {
  return new Promise((resolve, reject) => {
    execFile('wine', args, { env: env(), cwd: os.homedir(), timeout, killSignal: 'SIGKILL' }, (err, out) => (err ? reject(new Error(`wine: ${err.killed ? 'quá giờ' : `mã ${err.code}`} ${String(out).trim()}`.trim())) : resolve(String(out).trim())));
  });
}

// ---------------------------------------------------------------- màn hình ảo
let screen = null;
function startScreen() {
  const n = DISPLAY.slice(1);
  for (const f of [`/tmp/.X${n}-lock`, `/tmp/.X11-unix/X${n}`]) fs.rmSync(f, { force: true });
  screen = spawn('Xvfb', [DISPLAY, '-screen', '0', '1024x768x16', '-nolisten', 'tcp'], { stdio: 'ignore', env: env() });
  screen.on('error', err => console.error('[mt5] không mở được màn hình ảo:', err.message));
  // màn hình ảo hỏng thì MT5 tắt theo; dựng lại để bộ canh mở lại MT5
  screen.on('exit', () => { console.error('[mt5] màn hình ảo vừa tắt, đang dựng lại'); setTimeout(startScreen, 2000); });
}
async function ready() {
  if (!fs.existsSync(HELPER)) throw new Error(`Thiếu ${HELPER}`);
  // hai runner dùng chung một màn hình ảo và một Wine sẽ phá nhau: cổng đã được giữ trước nên ở đây chỉ còn bản cũ sót lại
  if (!screen) startScreen();
  for (let i = 0; i < 50 && !fs.existsSync(`/tmp/.X11-unix/X${DISPLAY.slice(1)}`); i += 1) await sleep(100);
  if (!fs.existsSync(path.join(PREFIX, 'system.reg'))) {
    console.log('[mt5] chuẩn bị Wine lần đầu, khoảng nửa phút');
    await wine(['wineboot', '-i'], 240000);
  }
}

// ---------------------------------------------------------------- mật khẩu: AES-256-GCM, khoá nằm ở tệp riêng chỉ runner đọc được
let keyFile = '';
function key() {
  if (!keyFile) throw new Error('chưa khoá thư mục dữ liệu');
  if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(32), { mode: 0o600, flag: 'wx' });
  const k = fs.readFileSync(keyFile);
  if (k.length !== 32) throw new Error(`Tệp khoá ${keyFile} bị hỏng`);
  return k;
}
async function seal(text) {
  const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return `v1.${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')}`;
}
async function unseal(box) {
  const b = Buffer.from(String(box).replace(/^v1\./, ''), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12), { authTagLength: 16 });
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}
async function lockFolder(dir) {
  if (process.getuid() === 0) throw new Error('Không chạy máy MT5 bằng quyền root.');
  process.umask(0o077);
  fs.chmodSync(dir, 0o700);
  keyFile = process.env.MT5_RUNNER_KEY_FILE || path.join(dir, 'seal.key');
}

// Ubuntu không có MetaEditor: công cụ được biên dịch sẵn trên Windows rồi đóng gói kèm (ubuntu/dong-goi.ps1)
async function compile(home, src, out) {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(src)).digest('hex');
  const ready = path.join(home, 'XCapitalWorker.ex5'); const mark = path.join(home, 'worker.sha256');
  if (!fs.existsSync(ready) || !fs.existsSync(mark) || fs.readFileSync(mark, 'utf8').trim() !== hash) throw new Error('Gói MT5 không khớp với mã nguồn công cụ. Hãy đóng gói lại trên Windows.');
  fs.copyFileSync(ready, out);
}

// ---------------------------------------------------------------- tiến trình
// Dòng lệnh có đường dẫn đầy đủ của MT5: chỉ nhận đúng MT5 nằm trong thư mục được giao.
// Ta mở thì Wine giữ đường dẫn Linux (/data/...), MT5 tự mở lại thì thành đường dẫn Windows (Z:\\data\\...). Phải nhận cả hai,
// nếu không MT5 của khách đã ngắt kết nối vẫn chạy và vẫn đăng nhập.
const isMt5 = (exe, dir) => { const e = String(exe).replace(/^z:/i, '').replace(/\\/g, '/').toLowerCase(); return e.startsWith(`${path.posix.resolve('/', dir.replace(/\\/g, '/')).toLowerCase()}/`) && e.endsWith('/terminal64.exe'); };
function pidsUnder(dir) {
  return fs.readdirSync('/proc').filter(p => /^\d+$/.test(p)).filter(p => {
    try { return isMt5(fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').split('\0')[0], dir); } catch { return false; }
  }).map(Number);
}
async function closeUnder(dir) {
  if (!pidsUnder(dir).length) return;
  await wine([HELPER, 'close', win(dir)], 60000).catch(err => console.error('[mt5] đóng êm chưa được:', err.message));
  for (let i = 0; i < 5; i += 1) { // Wine treo thì vẫn phải dừng được
    const left = pidsUnder(dir);
    if (!left.length) return;
    for (const p of left) { try { process.kill(p, 'SIGKILL'); } catch { /* vừa tắt */ } }
    await sleep(500);
  }
  if (pidsUnder(dir).length) throw new Error('không dừng được MT5');
}

const findBroker = (dir, queries) => wine([HELPER, 'find', win(dir), queries.join('|')], 150000);

// Tệp có mật khẩu để trong bộ nhớ (/dev/shm), không chạm ổ đĩa
const iniPath = dir => `/dev/shm/xc-${path.basename(dir)}.ini`;
// MT5 tự tải bản mới về đây rồi cài ở lần mở sau. Bản mới có thể không chạy được với Wine đang cài, nên xoá trước mỗi lần mở.
function dropUpdates() {
  const base = path.join(PREFIX, 'drive_c', 'users', os.userInfo().username, 'AppData', 'Roaming', 'MetaQuotes', 'Terminal');
  let dirs = []; try { dirs = fs.readdirSync(base); } catch { return; }
  for (const d of dirs) if (/^[0-9A-F]{32}$/.test(d)) fs.rmSync(path.join(base, d, 'liveupdate'), { recursive: true, force: true });
}
function open(dir, ini) {
  dropUpdates();
  const child = spawn('wine', [path.join(dir, 'terminal64.exe'), '/portable', `/config:${win(ini)}`], { cwd: dir, env: env(), stdio: 'ignore', detached: true });
  child.on('error', err => console.error('[mt5] không mở được Wine:', err.message));
  child.unref();
}

module.exports = { name: 'linux', dataDir, mt5Home, needsLicense: false, pinned: true, slots: 1, waits: [45000, 90000], ready, seal, unseal, lockFolder, compile, closeUnder, findBroker, iniPath, open, pidsUnder, isMt5, win, env };
