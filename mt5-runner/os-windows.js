// Phần riêng của Windows: mã hoá mật khẩu bằng DPAPI, đóng MT5, tìm sàn, biên dịch công cụ.
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

const dataDir = () => path.join(process.env.LOCALAPPDATA || '.', 'XCapitalMT5');
const mt5Home = 'C:\\Program Files\\MetaTrader 5';

function ps(args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], { windowsHide: true, timeout: 90000 }, (err, out) => (err ? reject(new Error('powershell: ' + (err.killed ? 'quá giờ' : `mã ${err.code}`))) : resolve(out.trim())));
    child.stdin.end(input || '');
  });
}
// Mật khẩu được Windows mã hoá theo đúng người dùng của máy này (DPAPI); chép tệp sang máy khác không mở được.
const DPAPI = mode => `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${mode}($b,$null,'CurrentUser'))`;
const seal = async text => ps(['-Command', DPAPI('Protect')], Buffer.from(text, 'utf8').toString('base64'));
const unseal = async box => Buffer.from(await ps(['-Command', DPAPI('Unprotect')], box), 'base64').toString('utf8');

// Chỉ người dùng Windows đang chạy và hệ thống được đọc thư mục này (khoá kết nối, mật khẩu đã mã hoá).
function lockFolder(dir) {
  return new Promise((resolve, reject) => {
    const me = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
    execFile('icacls', [dir, '/inheritance:r', '/grant:r', `${me}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F'], { windowsHide: true, timeout: 60000 }, err => (err ? reject(new Error('không đặt được quyền thư mục dữ liệu')) : resolve()));
  });
}

// Biên dịch công cụ bằng MetaEditor có sẵn trong MT5.
async function compile(home, src, out, log) {
  const copy = out.replace(/\.ex5$/, '.mq5');
  fs.copyFileSync(src, copy);
  await new Promise(r => { execFile(path.join(home, 'MetaEditor64.exe'), [`/compile:${copy}`, `/log:${log}`], { windowsHide: true, timeout: 90000 }, r); });
}

// Tìm theo thư mục chứ không theo mã tiến trình: MT5 tự cập nhật thì tắt đi rồi tự mở lại bằng tiến trình khác.
// Đóng êm để MT5 ghi nốt nhật ký; không chịu tắt thì mới buộc dừng. Chỉ đụng tới MT5 nằm trong đúng thư mục được giao.
const CLOSE = `$d=[Console]::In.ReadToEnd().Trim()
if (-not $d.EndsWith('\\')) { exit 2 }
for ($i=0; $i -lt 4; $i++) {
  $all=@(Get-Process terminal64 -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($d, [StringComparison]::OrdinalIgnoreCase) })
  if ($all.Count -eq 0) { break }
  foreach ($p in $all) { $null = taskkill /PID $p.Id 2>&1 }
  foreach ($p in $all) { if (-not $p.WaitForExit(12000)) { $p.Kill(); $null=$p.WaitForExit(3000) } }
  Start-Sleep -Milliseconds 700
}
exit 0`;
const closeUnder = dir => ps(['-Command', CLOSE], dir + path.sep);

const findBroker = (dir, queries) => ps(['-File', path.join(__dirname, 'find-broker.ps1'), '-Dir', dir, '-Queries', queries.join('|')]);

const iniPath = dir => path.join(dir, 'start.ini');
function open(dir, ini) {
  const child = spawn(path.join(dir, 'terminal64.exe'), ['/portable', `/config:${ini}`], { cwd: dir, stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
  child.unref();
}

module.exports = { name: 'windows', dataDir, mt5Home, needsLicense: true, slots: 2, waits: [25000, 50000], ready: async () => {}, seal, unseal, lockFolder, compile, closeUnder, findBroker, iniPath, open };
