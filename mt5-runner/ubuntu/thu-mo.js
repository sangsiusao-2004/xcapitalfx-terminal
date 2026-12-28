// Mở thử MT5 (không đăng nhập tài khoản nào) để biết máy này chạy được nó không. chay.sh gọi trước khi thay bản đang chạy.
const fs = require('fs');
const path = require('path');
const L = require('./os-linux');

const dir = '/tmp/thu-mo';
const log = () => { try { return fs.readdirSync(path.join(dir, 'logs')).map(f => fs.readFileSync(path.join(dir, 'logs', f), 'utf16le')).join('\n'); } catch { return ''; } };
(async () => {
  await L.ready();
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(L.mt5Home, 'terminal64.exe'), path.join(dir, 'terminal64.exe'));
  const ini = path.join(dir, 'start.ini'); fs.writeFileSync(ini, '[Common]\r\nNewsEnable=0\r\n');
  const t0 = Date.now(); L.open(dir, ini);
  let ok = false;
  while (!ok && Date.now() - t0 < 90000) {
    await new Promise(r => { setTimeout(r, 500); });
    ok = /MetaTrader 5 .*started/.test(log());
    if (!ok && Date.now() - t0 > 30000 && !L.pidsUnder(dir).length) break;
  }
  const s = Math.round((Date.now() - t0) / 1000);
  await L.closeUnder(dir).catch(() => {});
  if (ok) { console.log(`[thử máy] MT5 mở được trên máy này (${s} giây)`); process.exit(0); }
  const flags = (fs.readFileSync('/proc/cpuinfo', 'utf8').match(/^flags.*$/m) || [''])[0].split(' ');
  console.error(`[thử máy] KHÔNG mở được MT5 trên máy này. CPU ${['sse4_2', 'avx', 'avx2', 'bmi2'].map(f => `${f}: ${flags.includes(f) ? 'có' : 'không'}`).join(', ')}. Chưa thay đổi gì.`);
  process.exit(1);
})().catch(err => { console.error('[thử máy] lỗi:', err.message); process.exit(1); });
