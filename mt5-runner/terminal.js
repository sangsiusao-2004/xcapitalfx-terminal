// Điều khiển từng bản MT5 riêng (Windows, hoặc Ubuntu qua Wine): chuẩn bị thư mục, tự đăng nhập, đọc lỗi, gửi yêu cầu cho công cụ bên trong.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const OS = require(process.platform === 'win32' ? './os-windows' : './os-linux');

const sleep = ms => new Promise(r => { setTimeout(r, ms); });
const DATA = path.resolve(process.env.MT5_RUNNER_DATA || OS.dataDir());
const MT5_HOME = process.env.MT5_HOME || OS.mt5Home;
const BEAT_FRESH_MS = 15000;
const EXPERT = 'XCapitalWorker';
// Mỗi sàn đặt tên mã khác nhau; công cụ cần một biểu đồ của mã có thật để chạy
const CHARTS = ['EURUSD', 'XAUUSD', 'EURUSDm', 'XAUUSDm', 'GOLD', 'EURUSD.r', 'EURUSDc', 'EURUSD+', 'EURUSD.', 'XAUUSD+', 'XAUUSDc', 'XAUUSD.', 'XAUUSD.r', 'EURUSD.raw', 'XAUUSD.raw', 'EURUSD.pro', 'EURUSD.ecn', 'EURUSD-ECN', 'EURUSDz', 'EURUSD#', 'GOLD#', 'EURUSD.i', 'EURUSD.s'];
// Mã đã chạy được ở sàn nào thì lần sau thử mã đó trước
const chartsFile = () => p('charts.json');
// Sàn đặt tên mã khác nhau (XAUUSDm, GOLD#...). Vào được sàn một lần là MT5 lưu các mã sàn cho sẵn trong Market Watch vào tệp này:
// mỗi mã một ô 1046 byte, tên ở đầu ô, đường dẫn (kết thúc bằng chính tên đó) cách 64 byte. Đọc ra để khỏi đoán từng tên.
function parseSelected(buf) {
  const str = at => { const s = buf.toString('utf16le', at, Math.min(at + 128, buf.length)); const e = s.indexOf('\0'); return e < 0 ? s : s.slice(0, e); };
  const out = [];
  for (let at = 428; at + 192 <= buf.length; at += 1046) { const n = str(at); if (/^[\x21-\x7e]{2,31}$/.test(n) && (str(at + 64) === n || str(at + 64).endsWith(`\\${n}`))) out.push(n); }
  const rank = n => (/^XAUUSD/i.test(n) ? 0 : /XAUUSD|^GOLD/i.test(n) ? 1 : /^EURUSD/i.test(n) ? 2 : 3);
  return out.sort((a, b) => rank(a) - rank(b));
}
function brokerSymbols(id) {
  const base = path.join(dirOf(id), 'bases'); const out = [];
  try {
    for (const s of fs.readdirSync(base)) {
      const dir = path.join(base, s, 'symbols');
      if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) if (/^selected-.*\.dat$/i.test(f)) out.push(...parseSelected(fs.readFileSync(path.join(dir, f))));
    }
  } catch { /* chưa vào sàn lần nào */ }
  return out;
}
const MAX_CHARTS = 5; // mỗi tên sai mất gần một phút và giữ chỗ của khách khác
const readCharts = () => { try { return JSON.parse(fs.readFileSync(chartsFile(), 'utf8')); } catch { return {}; } };

class RunnerError extends Error { constructor(status, code, message) { super(message || code); Object.assign(this, { status, code }); } }

const p = (...x) => path.join(DATA, ...x);
const dirOf = id => p('accounts', id);
const commOf = id => path.join(dirOf(id), 'MQL5', 'Files', 'xc');
const rm = f => fs.rmSync(f, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });

// ---------------------------------------------------------------- chuẩn bị
// Trên Ubuntu, bản MT5 mới có thể không chạy được với Wine đang cài. Vì vậy luôn mở đúng bản đã thử:
// MT5 có tự cập nhật thì lần mở sau được trả về bản cũ. Muốn lên bản mới thì đóng gói lại và thử trước.
const exeHash = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
let pinnedHash = '';
function restorePinned(dir) {
  const exe = path.join(dir, 'terminal64.exe');
  if (!fs.existsSync(exe)) return;
  pinnedHash = pinnedHash || exeHash(path.join(MT5_HOME, 'terminal64.exe'));
  if (exeHash(exe) === pinnedHash) return;
  console.log('[mt5] MT5 đã tự đổi phiên bản, trả về bản đã thử');
  rm(exe);
}
// Danh bạ địa chỉ các sàn đi kèm gói cài: chép vào lần đầu
function seedLibrary() {
  const from = path.join(MT5_HOME, 'library');
  if (!fs.existsSync(p('library')) && fs.existsSync(from)) fs.cpSync(from, p('library'), { recursive: true });
}
function prepareCopy(dir) {
  fs.mkdirSync(path.join(dir, 'Config'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'MQL5', 'Experts'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'MQL5', 'Files'), { recursive: true });
  if (OS.pinned) restorePinned(dir);
  if (!fs.existsSync(path.join(dir, 'terminal64.exe'))) {
    fs.copyFileSync(path.join(MT5_HOME, 'terminal64.exe'), path.join(dir, 'terminal64.exe'));
    const lic = path.join(MT5_HOME, 'Config', 'terminal.lic');
    if (OS.needsLicense && fs.existsSync(lic)) fs.copyFileSync(lic, path.join(dir, 'Config', 'terminal.lic'));
  }
}

// Chỉ biên dịch lại công cụ khi mã nguồn đổi.
async function compileExpert() {
  const src = path.join(__dirname, `${EXPERT}.mq5`);
  const hash = crypto.createHash('sha256').update(fs.readFileSync(src)).digest('hex');
  const out = p('build', `${EXPERT}.ex5`); const mark = p('build', 'hash.txt');
  if (fs.existsSync(out) && fs.existsSync(mark) && fs.readFileSync(mark, 'utf8') === hash) return;
  fs.mkdirSync(p('build'), { recursive: true });
  rm(out);
  await OS.compile(MT5_HOME, src, out, p('build', 'compile.log'));
  if (!fs.existsSync(out)) throw new Error(`Không biên dịch được ${EXPERT}. Xem ${p('build', 'compile.log')}`);
  fs.writeFileSync(mark, hash);
}

// ---------------------------------------------------------------- danh bạ máy chủ của các sàn
const COMPANIES = require('./companies.json'); // tiền tố máy chủ → tên công ty đúng như trong MT5
const brokersFile = () => p('brokers.json');
const readBrokers = () => { try { return JSON.parse(fs.readFileSync(brokersFile(), 'utf8')); } catch { return {}; } };
// Danh bạ địa chỉ quét sẵn (library/index.json: tiền tố → tệp .dat): khỏi hỏi MetaQuotes, họ chặn tạm nếu hỏi dồn dập
const libraryFile = () => p('library', 'index.json');
const readLibrary = () => { try { return JSON.parse(fs.readFileSync(libraryFile(), 'utf8')); } catch { return {}; } };
const prefix = server => server.split('-')[0].trim().toLowerCase();
function addressBook(server) {
  const hit = readLibrary()[prefix(server)];
  const file = /^[\w-]+\.dat$/.test(hit || '') ? p('library', hit) : p('finder', 'Config', 'servers.dat');
  return fs.existsSync(file) ? file : p('finder', 'Config', 'servers.dat');
}
let finding = Promise.resolve();
function learnBroker(server, broker) {
  const key = server.split('-')[0].trim();
  const run = finding.then(async () => {
    if (readLibrary()[prefix(server)]) return false;
    const known = readBrokers();
    if (known[key.toLowerCase()]) return false; // đã học từ trước
    prepareCopy(p('finder'));
    // "ICMarketsSC" → thêm "IC Markets SC": MT5 tìm theo tên công ty lẫn tên máy chủ
    const words = key.replace(/([a-z])([A-Z])/g, '$1 $2');
    const queries = [...new Set([COMPANIES[key.toLowerCase()], key, words, broker].map(x => String(x || '').replace(/[^\p{L}\p{N} .&()-]/gu, '').trim()).filter(x => x.length >= 2))];
    const out = await OS.findBroker(p('finder'), queries);
    const found = Number(/found=(\d+)/.exec(out)?.[1]) || 0;
    console.log(`[mt5] tìm sàn ${key}: thêm ${found} công ty`);
    if (found) fs.writeFileSync(brokersFile(), JSON.stringify({ ...readBrokers(), [key.toLowerCase()]: Date.now() }, null, 1));
    return true; // vừa hỏi MT5 xong, hỏi lại cũng vậy
  });
  finding = run.catch(() => {});
  return run;
}
const forgetBroker = server => { const all = readBrokers(); delete all[server.split('-')[0].trim().toLowerCase()]; fs.writeFileSync(brokersFile(), JSON.stringify(all, null, 1)); };

// ---------------------------------------------------------------- tiến trình
async function stop(id) {
  await OS.closeUnder(dirOf(id));
  fs.rmSync(path.join(commOf(id), 'beat.json'), { force: true });
}
// Runner tắt đột ngột thì MT5 cũ có thể còn chạy
const closeLeftovers = () => OS.closeUnder(DATA);

function beat(id) {
  try {
    const f = path.join(commOf(id), 'beat.json');
    if (Date.now() - fs.statSync(f).mtimeMs > BEAT_FRESH_MS) return null;
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch { return null; }
}

const logFile = id => { const d = new Date(); const n = v => String(v).padStart(2, '0'); return path.join(dirOf(id), 'logs', `${d.getFullYear()}${n(d.getMonth() + 1)}${n(d.getDate())}.log`); };
const readLog = id => { try { return fs.readFileSync(logFile(id), 'utf16le').split(/\r?\n/); } catch { return []; } };

// Đọc nhật ký của MT5 sau khi đóng để biết chính xác vì sao chưa vào được.
function verdict(lines, login) {
  const net = lines.filter(l => l.includes('\tNetwork\t') && l.includes(login));
  const fail = net.filter(l => /failed/i.test(l)).pop() || '';
  if (net.some(l => /authorized on/i.test(l))) return { kind: 'no-chart' };
  if (/one.?time|otp/i.test(fail)) return { kind: 'error', code: 'ERR_OTP_REQUIRED' };
  if (/change.*password|password.*change/i.test(fail)) return { kind: 'error', code: 'E_PASSWORD_CHANGE_REQUIRED' };
  if (/old version|version.*(old|not supported)/i.test(fail)) return { kind: 'error', code: 'E_MT5_OLD' };
  if (/disabled|expired/i.test(fail)) return { kind: 'error', code: 'E_TRADING_ACCOUNT_DISABLED' };
  if (/invalid|password|not found|unknown account/i.test(fail)) return { kind: 'error', code: 'E_AUTH' };
  if (net.length) return { kind: 'no-connection' };
  return { kind: 'no-server' };
}

// Mở MT5 một lần. Trả về khi công cụ bên trong đã báo đúng tài khoản, hoặc lý do chưa vào được.
async function launchOnce(acc, password, chart, waitMs) {
  const dir = dirOf(acc.id);
  const ini = OS.iniPath(dir);
  const day = logFile(acc.id); const skip = readLog(acc.id).length;
  prepareCopy(dir);
  fs.copyFileSync(p('build', `${EXPERT}.ex5`), path.join(dir, 'MQL5', 'Experts', `${EXPERT}.ex5`));
  const dat = addressBook(acc.server);
  if (fs.existsSync(dat)) fs.copyFileSync(dat, path.join(dir, 'Config', 'servers.dat'));
  rm(commOf(acc.id));
  // MT5 bản mới tự mở một cổng điều khiển trên máy (MCP); ta không dùng nên tắt
  fs.writeFileSync(path.join(dir, 'Config', 'assistant.ini'), '\ufeff[MCP.MetaEditor]\r\nEnable=0\r\n[MCP.MetaTrader]\r\nEnable=0\r\n', 'utf16le');
  fs.writeFileSync(ini, ['[Common]', `Login=${acc.login}`, `Password=${password}`, `Server=${acc.server}`, 'KeepPrivate=0', 'NewsEnable=0', 'CertInstall=0',
    '[Experts]', 'AllowLiveTrading=1', 'AllowDllImport=0', 'Enabled=1', 'Account=0', 'Profile=0', '[StartUp]', `Expert=${EXPERT}`, `Symbol=${chart}`, 'Period=M5', ''].join('\r\n'), /[^\x20-\x7e]/.test(password) ? 'utf16le' : 'latin1');
  fs.chmodSync(ini, 0o600);
  const written = () => readLog(acc.id).slice(logFile(acc.id) === day ? skip : 0);
  const fresh = () => verdict(written(), acc.login); const silent = () => !written().some(l => l.trim());
  OS.open(dir, ini);
  let nextLook = 0; let inSince = 0; let crashed = false; const born = Date.now();
  try {
    const end = Date.now() + waitMs;
    while (Date.now() < end && !acc.removed) {
      const b = beat(acc.id);
      if (b?.connected && b.login === acc.login) return { kind: 'ok' };
      // nhật ký đã ghi rõ sàn từ chối thì báo ngay, không chờ hết giờ
      if (Date.now() > nextLook) { nextLook = Date.now() + 1500; const k = fresh().kind; if (k === 'error') break;
        if (k === 'no-chart') { inSince = inSince || Date.now(); if (Date.now() - inSince > 15000) break; } } // đã vào sàn mà công cụ chưa chạy: sàn không có mã này
      // MT5 tắt mà chưa ghi được dòng nào: nó không chạy nổi trên máy này (thường do CPU thiếu lệnh), chờ thêm cũng vô ích
      if (OS.pidsUnder && Date.now() - born > 30000 && !OS.pidsUnder(dir).length && silent()) { crashed = true; break; }
      await sleep(250);
    }
  } finally { rm(ini); } // tệp có mật khẩu chỉ tồn tại trong lúc MT5 khởi động
  await stop(acc.id);
  if (acc.removed) return { kind: 'removed' };
  if (crashed) return { kind: 'error', code: 'E_MT5_START' };
  return silent() ? { kind: 'silent' } : fresh(); // không ghi dòng nào: MT5 treo hoặc máy quá chậm, không phải lỗi máy chủ của sàn
}

let slots = OS.slots; const queue = []; // mở nhiều bản cùng lúc sẽ nghẽn máy
async function withSlot(fn) {
  if (slots > 0) slots -= 1; else await new Promise(r => { queue.push(r); });
  try { return await fn(); } finally { const next = queue.shift(); if (next) next(); else slots += 1; }
}

const launch = (acc, password, justSearched = false) => withSlot(async () => {
  const charts = [...new Set([acc.chart, readCharts()[acc.server.toLowerCase()], ...CHARTS].filter(Boolean))];
  let retried = 0;
  for (let i = 0; i < Math.min(charts.length, MAX_CHARTS);) {
    const r = await launchOnce(acc, password, charts[i], OS.waits[retried ? 1 : 0]);
    console.log(`[mt5] ${acc.id}: ${r.kind}${r.code ? ` ${r.code}` : ''}`); // không ghi số tài khoản hay mật khẩu
    if (r.kind === 'ok') { acc.chart = charts[i]; fs.writeFileSync(chartsFile(), JSON.stringify({ ...readCharts(), [acc.server.toLowerCase()]: charts[i] }, null, 1)); return; }
    if (r.kind === 'removed') throw new RunnerError(404, 'NotFoundError');
    if (r.kind === 'error') throw new RunnerError(400, r.code);
    if (r.kind === 'no-chart') { // đã vào sàn nhưng sàn không có mã vừa thử: lấy tên thật sàn đang dùng
      i += 1;
      const real = brokerSymbols(acc.id).filter(n => !charts.slice(0, i).includes(n)).slice(0, 2);
      charts.splice(i, charts.length, ...new Set([...real, ...charts.slice(i)]));
      continue;
    }
    if (retried++ >= 1 || (r.kind === 'no-server' && justSearched)) throw new RunnerError(400, { 'no-server': 'E_SRV_NOT_FOUND', silent: 'E_MT5_START' }[r.kind] || 'E_NO_CONNECTION');
    // có sẵn trong danh bạ thì chỉ là sàn trả lời chậm: thử lại lâu hơn, không đi tìm lại
    if (r.kind === 'no-server' && !readLibrary()[prefix(acc.server)]) { forgetBroker(acc.server); await learnBroker(acc.server, acc.broker).catch(err => console.error('[mt5] tìm sàn:', err.message)); }
  }
  throw new RunnerError(400, 'E_NO_SYMBOLS');
});

// ---------------------------------------------------------------- hỏi công cụ trong MT5
async function ask(id, fields, timeoutMs = 10000) {
  if (!beat(id)) throw new RunnerError(503, 'NOT_CONNECTED', 'MT5 chưa sẵn sàng');
  const name = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.txt`;
  const inFile = path.join(commOf(id), 'in', name); const outFile = path.join(commOf(id), 'out', name);
  const text = Object.entries({ until: Math.floor((Date.now() + 8000) / 1000), ...fields }).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => `${k}=${String(v).replace(/[\r\n]/g, ' ')}`).join('\r\n');
  fs.writeFileSync(`${inFile}.tmp`, text);
  fs.renameSync(`${inFile}.tmp`, inFile);
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (fs.existsSync(outFile)) {
      let out; try { out = fs.readFileSync(outFile, 'utf8'); } catch { await sleep(20); continue; }
      fs.rm(outFile, { force: true }, () => {});
      const json = JSON.parse(out);
      if (json.expired) throw new RunnerError(503, 'NOT_RUN', 'MT5 nhận quá trễ nên đã bỏ qua');
      if (json.notConnected) throw new RunnerError(503, 'NOT_CONNECTED', 'MT5 đang mất kết nối với sàn');
      if (json.notFound) throw new RunnerError(404, 'NotFoundError');
      return json;
    }
    await sleep(25);
  }
  // rút lại được yêu cầu nghĩa là MT5 chắc chắn chưa làm
  try { fs.unlinkSync(inFile); } catch { throw new RunnerError(504, 'NO_ANSWER', 'MT5 chưa trả lời'); }
  throw new RunnerError(503, 'NOT_RUN', 'MT5 chưa nhận yêu cầu');
}

module.exports = { DATA, MT5_HOME, RunnerError, sleep, seal: OS.seal, unseal: OS.unseal, compileExpert, ready: OS.ready, seedLibrary, lockFolder: () => OS.lockFolder(DATA), learnBroker, launch, stop, closeLeftovers, beat, ask, dirOf, rm, verdict, parseSelected };
