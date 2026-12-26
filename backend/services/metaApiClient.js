// Gọi máy chạy MT5 của X Capital (mt5-runner, miễn phí) qua MT5_RUNNER_URL. Cùng mẫu với dịch vụ trả phí MetaApi;
// MetaApi chỉ bật khi đặt rõ METAAPI_PAID=true. Khoá kết nối chỉ nằm trong .env: không trả về trình duyệt, không ghi nhật ký.
const crypto = require('crypto');

const runner = () => String(process.env.MT5_RUNNER_URL || '').trim().replace(/\/+$/, '');
// mật khẩu MT5 của khách đi qua đường này: ngoài cùng một máy thì bắt buộc https
const runnerSafe = () => { const u = URL.canParse(runner()) ? new URL(runner()) : null; return Boolean(u && (u.protocol === 'https:' || ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname))); };
const token = () => String((runner() ? process.env.MT5_RUNNER_TOKEN : process.env.METAAPI_TOKEN) || '').trim();
const enabled = () => Boolean(token()) && (runner() ? runnerSafe() : Boolean(process.env.METAAPI_PROVISIONING_URL) || process.env.METAAPI_PAID === 'true');
const free = () => Boolean(runner()); // máy của mình: đọc thường xuyên hơn không tốn thêm tiền
const DEFAULT_REGION = 'new-york';
const trimUrl = u => u.replace(/\/+$/, '');
const provisioningBase = () => trimUrl(runner() || process.env.METAAPI_PROVISIONING_URL || 'https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai');
const byRegion = (template, region) => {
  const r = region || DEFAULT_REGION;
  if (!/^[a-z0-9-]{2,40}$/.test(r)) throw new CloudError('Vùng máy chủ đám mây không hợp lệ.', { definite: true });
  return trimUrl(template.replace('{region}', r));
};
const clientBase = r => byRegion(runner() || process.env.METAAPI_CLIENT_URL || 'https://mt-client-api-v1.{region}.agiliumtrade.ai', r);
const marketBase = r => byRegion(runner() || process.env.METAAPI_MARKET_URL || 'https://mt-market-data-client-api-v1.{region}.agiliumtrade.ai', r);

// definite = chắc chắn yêu cầu KHÔNG được thực hiện (được phép coi là thất bại, không phải đi dò lại).
class CloudError extends Error {
  constructor(message, { status = 0, code = '', details = null, definite = false, retryAt = 0 } = {}) {
    super(message);
    Object.assign(this, { name: 'CloudError', status, code, details, definite, retryAt });
  }
}

const retryTime = json => Date.parse(json?.metadata?.recommendedRetryTime) || 0;

async function call(method, url, { body, headers = {}, timeoutMs = 20000 } = {}) {
  if (!enabled()) throw new CloudError('Máy chủ chưa bật kết nối đám mây.', { definite: true });
  let res; let text;
  try {
    res = await fetch(url, {
      method,
      headers: { Accept: 'application/json', 'auth-token': token(), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error', // không để khoá đi theo chuyển hướng sang máy chủ khác
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await res.text();
  } catch (err) {
    throw new CloudError('Chưa liên lạc được dịch vụ đám mây.', { code: err.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK' });
  }
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* thân không phải JSON */ }
  if (!res.ok) {
    const code = typeof json?.details === 'string' ? json.details : json?.details?.code || json?.error || '';
    if (res.status === 401 || res.status === 403) console.error(`[cloud] dịch vụ từ chối khoá kết nối (${res.status})`);
    throw new CloudError(String(json?.message || `HTTP ${res.status}`).slice(0, 300), {
      status: res.status, code, details: json?.details, definite: res.status >= 400 && res.status < 500 && res.status !== 408, retryAt: retryTime(json),
    });
  }
  return { status: res.status, json };
}

const acc = id => {
  if (!/^[\w-]{1,64}$/.test(String(id))) throw new CloudError('Mã tài khoản đám mây không hợp lệ.', { definite: true });
  return `/users/current/accounts/${id}`;
};
const e = encodeURIComponent;
const get = async (url, opts) => (await call('GET', url, opts)).json;
const list = async (url, opts) => { const out = await get(url, opts); return Array.isArray(out) ? out : []; };

// ---- quản lý tài khoản
const newTransactionId = () => crypto.randomBytes(16).toString('hex');
async function createAccount(body, transactionId) {
  const { status, json } = await call('POST', `${provisioningBase()}/users/current/accounts`, { body, headers: { 'transaction-id': transactionId }, timeoutMs: 60000 });
  if (status === 202) return { pending: true, retryAt: retryTime(json) || Date.now() + 30000 };
  if (!json?.id) throw new CloudError('Dịch vụ đám mây trả lời không đúng mẫu.');
  return { id: json.id, state: json.state };
}
const readAccount = id => get(`${provisioningBase()}${acc(id)}`);
const deploy = id => call('POST', `${provisioningBase()}${acc(id)}/deploy`, { timeoutMs: 60000 });
const undeploy = id => call('POST', `${provisioningBase()}${acc(id)}/undeploy`, { timeoutMs: 60000 });
const removeAccount = id => call('DELETE', `${provisioningBase()}${acc(id)}?executeForAllReplicas=true`, { timeoutMs: 60000 });
// Tìm đúng tài khoản theo tên do web đặt (xc-...). Không bao giờ trả về tài khoản có tên khác.
async function findAccounts(name) {
  const out = await get(`${provisioningBase()}/users/current/accounts?limit=20&query=${e(name)}`);
  const list = Array.isArray(out) ? out : out?.items || [];
  return list.filter(a => a.name === name).map(a => String(a._id || a.id));
}
async function configurationLink(id, ttlInDays = 1) {
  const { json } = await call('PUT', `${provisioningBase()}${acc(id)}/configuration-link?ttlInDays=${ttlInDays}`);
  const link = String(json?.configurationLink || '');
  // chỉ đưa khách tới đúng trang của MetaApi (hoặc máy giả lập khi kiểm thử trên máy)
  const u = URL.canParse(link) ? new URL(link) : null;
  const local = process.env.METAAPI_PROVISIONING_URL && u && u.host === new URL(provisioningBase()).host;
  if (!u || !(local || (u.protocol === 'https:' && (u.hostname === 'metaapi.cloud' || u.hostname.endsWith('.metaapi.cloud'))))) {
    throw new CloudError('Dịch vụ đám mây trả về địa chỉ đăng nhập lạ.');
  }
  return link;
}
const searchServers = q => get(`${provisioningBase()}/known-mt-servers/5/search?query=${e(q)}`);

// ---- tài khoản MT5 đang chạy
const rest = (a, p) => `${clientBase(a.region)}${acc(a.accountId)}${p}`;
const accountInformation = a => get(rest(a, '/account-information'));
const positions = a => list(rest(a, '/positions'));
const orders = a => list(rest(a, '/orders'));
const symbols = a => list(rest(a, '/symbols'));
const specification = (a, s) => get(rest(a, `/symbols/${e(s)}/specification`));
const price = (a, s) => get(rest(a, `/symbols/${e(s)}/current-price?keepSubscription=true`));
const dealsByPosition = (a, id) => list(rest(a, `/history-deals/position/${e(id)}`));
const dealsByTime = (a, from, to) => list(rest(a, `/history-deals/time/${e(new Date(from).toISOString())}/${e(new Date(to).toISOString())}`));
const historyOrder = async (a, id) => (await list(rest(a, `/history-orders/ticket/${e(id)}`)))[0] || null;
const historyOrdersByTime = (a, from, to) => list(rest(a, `/history-orders/time/${e(new Date(from).toISOString())}/${e(new Date(to).toISOString())}`));
const candles = (a, s, tf, limit) => list(`${marketBase(a.region)}${acc(a.accountId)}/historical-market-data/symbols/${e(s)}/timeframes/${tf}/candles?limit=${limit}`);

const OK_CODES = new Set(['ERR_NO_ERROR', 'TRADE_RETCODE_PLACED', 'TRADE_RETCODE_DONE', 'TRADE_RETCODE_DONE_PARTIAL', 'TRADE_RETCODE_NO_CHANGES']);
// Không rõ sàn đã nhận hay chưa: tuyệt đối không gửi lại, phải dò trong danh sách lệnh.
const UNSURE_CODES = new Set(['TRADE_RETCODE_DISCONNECTED_DURING_TRADE', 'TRADE_RETCODE_TIMEOUT', 'TRADE_RETCODE_UNKNOWN', 'ERR_TRADE_TIMEOUT', 'ERR_COMMON_ERROR', '']);

// Kết quả: { result: 'ok' | 'failed' | 'unsure', code, message, ticket }
async function trade(a, body) {
  let json;
  // máy chạy MT5 từ chối tài khoản tiền thật trừ khi web nói rõ: hai bên phải cùng hiểu đây là tiền thật
  if (a.real && free()) body = { ...body, allowReal: true };
  try {
    ({ json } = await call('POST', rest(a, '/trade'), { body, timeoutMs: 45000 }));
  } catch (err) {
    return { result: err.definite ? 'failed' : 'unsure', code: err.code || (err.status ? `HTTP_${err.status}` : ''), message: err.message, ticket: '' };
  }
  const code = String(json?.stringCode || '');
  const ticket = String(json?.positionId || json?.orderId || '');
  return { result: OK_CODES.has(code) ? 'ok' : UNSURE_CODES.has(code) ? 'unsure' : 'failed', code, message: String(json?.message || '').slice(0, 200), ticket };
}

module.exports = {
  CloudError, enabled, free, newTransactionId, createAccount, readAccount, deploy, undeploy, removeAccount, findAccounts, configurationLink, searchServers,
  accountInformation, positions, orders, symbols, specification, price, dealsByPosition, dealsByTime, historyOrder, historyOrdersByTime, candles, trade,
};
