// Phần riêng của Ubuntu trong máy chạy MT5: mã hoá mật khẩu, đường dẫn, không để lộ khoá sang Wine. Không cần Wine.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xc-ubuntu-'));
process.env.MT5_RUNNER_KEY_FILE = path.join(tmp, 'seal.key');
process.env.MT5_RUNNER_TOKEN = 'khoa-ket-noi-bi-mat-khong-duoc-lo';
if (!process.getuid) process.getuid = () => 1000; // chạy được cả trên Windows
const L = require('../mt5-runner/os-linux');
const W = require('../mt5-runner/os-windows');
const tests = []; const test = (n, f) => tests.push([n, f]);

test('hai hệ điều hành có đủ cùng một bộ chức năng', () => {
  for (const k of ['name', 'dataDir', 'mt5Home', 'slots', 'waits', 'ready', 'seal', 'unseal', 'lockFolder', 'compile', 'closeUnder', 'findBroker', 'iniPath', 'open']) {
    assert.strictEqual(typeof L[k], typeof W[k], k); assert.notStrictEqual(typeof L[k], 'undefined', k);
  }
});
test('mật khẩu mã hoá: mở lại đúng, không lặp lại, sửa một byte là bị từ chối', async () => {
  await L.lockFolder(tmp);
  const pass = 'Mật-khẩu "đặc biệt" = [x];\\ 😀';
  const a = await L.seal(pass); const b = await L.seal(pass);
  assert.notStrictEqual(a, b); assert.strictEqual(await L.unseal(a), pass); assert.strictEqual(await L.unseal(b), pass);
  assert(!a.includes('khẩu') && !Buffer.from(a.slice(3), 'base64').toString('utf8').includes('khẩu'));
  const raw = Buffer.from(a.slice(3), 'base64'); raw[raw.length - 1] ^= 1;
  await assert.rejects(L.unseal(`v1.${raw.toString('base64')}`));
  await assert.rejects(L.unseal('v1.'));
});
test('mất hoặc hỏng tệp khoá: báo lỗi, không âm thầm tạo khoá mới đè lên', async () => {
  const box = await L.seal('abc'); const good = fs.readFileSync(process.env.MT5_RUNNER_KEY_FILE);
  fs.writeFileSync(process.env.MT5_RUNNER_KEY_FILE, 'hong'); await assert.rejects(L.unseal(box), /hỏng/); await assert.rejects(L.seal('x'), /hỏng/);
  fs.writeFileSync(process.env.MT5_RUNNER_KEY_FILE, good); assert.strictEqual(await L.unseal(box), 'abc');
});
test('không chạy bằng quyền root', async () => {
  const real = process.getuid; process.getuid = () => 0;
  await assert.rejects(L.lockFolder(tmp), /root/); process.getuid = real;
});
test('khoá kết nối và biến lạ không lọt sang Wine hay MT5', () => {
  const e = L.env(); assert(!JSON.stringify(e).includes(process.env.MT5_RUNNER_TOKEN));
  assert.deepStrictEqual(Object.keys(e).sort(), ['DISPLAY', 'HOME', 'LC_ALL', 'PATH', 'TZ', 'USER', 'WINEDEBUG', 'WINEDLLOVERRIDES', 'WINEPREFIX']);
});
test('tệp có mật khẩu nằm trong bộ nhớ, không nằm trong thư mục khách', () => {
  assert.strictEqual(L.iniPath('/data/accounts/00ff00ff00ff00ff'), '/dev/shm/xc-00ff00ff00ff00ff.ini');
});

test('nhận ra MT5 của khách ở cả hai kiểu đường dẫn, không nhận nhầm khách khác', () => {
  const d = '/data/accounts/aa11';
  for (const e of ['/data/accounts/aa11/terminal64.exe', 'Z:\\data\\accounts\\aa11\\terminal64.exe', 'z:\\DATA\\accounts\\aa11\\Terminal64.exe']) assert(L.isMt5(e, d), e);
  for (const e of ['/data/accounts/aa112/terminal64.exe', 'Z:\\data\\accounts\\bb22\\terminal64.exe', '/data/accounts/aa11/MetaEditor64.exe', 'C:\\windows\\explorer.exe', '']) assert(!L.isMt5(e, d), e);
  assert(L.isMt5('/data/accounts/aa11/terminal64.exe', '/data/'));
});
test('mở thử MT5 trước khi thay khu đang chạy, và tệp thử có trong gói', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', 'mt5-runner', 'ubuntu', f), 'utf8');
  const sh = read('chay.sh'); assert(sh.indexOf('thu-mo.js') > 0 && sh.indexOf('thu-mo.js') < sh.indexOf('docker stop'));
  assert(read('Dockerfile').includes('thu-mo.js') && read('dong-goi.ps1').includes("'thu-mo.js'"));
  assert(fs.readFileSync(path.join(__dirname, '..', 'backend', 'services', 'cloudRules.js'), 'utf8').includes('E_MT5_START:'));
});

(async () => {
  for (const [n, f] of tests) { try { await f(); } catch (err) { console.log('✗', n); throw err; } console.log('  ✓', n); }
  console.log(`\n${tests.length} kiểm thử phần Ubuntu đạt`); fs.rmSync(tmp, { recursive: true, force: true });
})().catch(err => { console.log(err.stack); process.exit(1); });
