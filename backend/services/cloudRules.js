// Quy tắc thuần (không gọi mạng) cho lệnh đặt qua đám mây: chọn mã vàng, dời mức giá sang giá của sàn, câu báo lỗi.
const { HttpError } = require('../utils/jsonResponse');

const bad = msg => new HttpError(400, msg);
const num = (v, d) => (Number.isFinite(Number(v)) && String(v ?? '').trim() !== '' ? Number(v) : d);
const cloudLimits = () => ({
  maxPriceOffset: num(process.env.TRADE_MAX_PRICE_OFFSET, 5),   // giá sàn lệch giá web tối đa (USD)
  maxSpread: num(process.env.TRADE_MAX_SPREAD, 1),
  maxLot: num(process.env.TRADE_CLOUD_MAX_LOT, 1),
  maxDailyLossPercent: num(process.env.TRADE_MAX_DAILY_LOSS_PERCENT, 5),
});
const QUOTE_STALE_MS = 2 * 60000;

// XAUUSD, XAUUSDm, XAUUSD.r, GOLD, GOLD#... Bỏ qua mã khác như XAUEUR, GOLDMINER.
function goldCandidates(symbols) {
  const score = s => {
    if (/^XAUUSD$/i.test(s)) return 0;
    if (/^GOLD$/i.test(s)) return 1;
    if (/^XAUUSD([._\-#+!]?[a-z0-9]{0,5}|[._\-#+!])$/i.test(s)) return 2 + s.length / 100;
    if (/^GOLD([._\-#+!][a-z0-9]{0,5}|[a-z]|USD)$/i.test(s)) return 3 + s.length / 100;
    return Infinity;
  };
  return symbols.map(String).filter(s => score(s) < Infinity).sort((a, b) => score(a) - score(b));
}

const TRADABLE = mode => !mode || mode === 'SYMBOL_TRADE_MODE_FULL';

function specOf(symbol, s) {
  return {
    symbol, digits: Number(s.digits) || 2, tick: Number(s.tickSize) || Number(s.point) || 0.01, point: Number(s.point) || 10 ** -(Number(s.digits) || 2),
    contract: Number(s.contractSize) || 0, minLot: Number(s.minVolume) || 0, maxLot: Number(s.maxVolume) || 0, lotStep: Number(s.volumeStep) || 0,
    stops: Number(s.stopsLevel) || 0, tradable: TRADABLE(s.tradeMode), profitCurrency: String(s.profitCurrency || ''),
    expiry: Array.isArray(s.allowedExpirationModes) && s.allowedExpirationModes.includes('SYMBOL_EXPIRATION_SPECIFIED'),
  };
}

// Giá sàn khác giá web: dời cả ba mức theo độ lệch hiện tại, giữ nguyên khoảng cách SL/TP. Từ chối thay vì cố đặt.
function plan({ direction, pending, entry, stopLoss, takeProfit }, { info, spec, webPrice, now }) {
  const lim = cloudLimits();
  const { bid, ask, quoteAt } = info;
  if (!(bid > 0 && ask > 0)) throw bad('Chưa lấy được giá vàng của sàn. Thử lại sau vài giây.');
  if (!quoteAt || now - quoteAt > QUOTE_STALE_MS) throw bad('Giá vàng của sàn đang đứng yên (sàn nghỉ hoặc mất kết nối), chưa đặt được lệnh.');
  if (!Number.isFinite(webPrice) || webPrice <= 0) throw bad('Chưa lấy được giá trên web để đối chiếu. Thử lại sau vài giây.');
  if (ask - bid > lim.maxSpread) throw bad(`Chênh lệch mua bán của sàn đang quá rộng (${(ask - bid).toFixed(2)}). Đợi thị trường ổn định rồi thử lại.`);
  const offset = (bid + ask) / 2 - webPrice;
  if (Math.abs(offset) > lim.maxPriceOffset) throw bad(`Giá của sàn đang lệch giá web ${Math.abs(offset).toFixed(2)}, vượt mức an toàn ${lim.maxPriceOffset}.`);
  const round = p => Number((Math.round((p + offset) / spec.tick) * spec.tick).toFixed(spec.digits));
  const buy = direction === 'BUY';
  const market = buy ? ask : bid;
  const out = { entry: round(entry), stopLoss: round(stopLoss), takeProfit: round(takeProfit), offset: Math.round(offset * 100) / 100 };
  out.price = pending ? out.entry : market;
  const side = buy ? 1 : -1;
  if ((out.price - out.stopLoss) * side <= 0 || (out.takeProfit - out.price) * side <= 0) throw bad('Giá trên sàn đã vượt qua mức SL hoặc TP. Hãy phân tích lại.');
  if (!pending && Math.abs(market - out.entry) > Math.abs(out.entry - out.stopLoss) * 0.5) throw bad('Giá trên sàn đã chạy quá xa điểm vào. Hãy phân tích lại.');
  if (pending && (buy ? out.entry >= ask : out.entry <= bid)) throw bad('Giá trên sàn đã tới vùng vào nên không đặt được lệnh chờ nữa. Hãy phân tích lại.');
  const gap = spec.stops * spec.point;
  const near = [out.price - out.stopLoss, out.takeProfit - out.price, ...(pending ? [market - out.entry] : [])].some(d => Math.abs(d) < gap);
  if (gap > 0 && near) throw bad(`Sàn yêu cầu giá vào, SL và TP cách nhau ít nhất ${gap.toFixed(2)}. Hãy chọn mức khác.`);
  return out;
}

const SETUP_ERRORS = {
  E_SRV_NOT_FOUND: 'Không tìm thấy máy chủ này. Hãy chép đúng tên máy chủ ghi trong MT5.',
  E_AUTH: 'Sai số tài khoản, mật khẩu hoặc máy chủ. Hãy nhập lại.',
  E_SERVER_TIMEZONE: 'Chưa đọc được cấu hình của sàn. Hãy thử lại sau ít phút.',
  E_RESOURCE_SLOTS: 'Tài khoản này cần nhiều tài nguyên hơn mức cho phép. Hãy dùng tài khoản khác hoặc liên hệ hỗ trợ.',
  E_NO_SYMBOLS: 'Tài khoản này chưa được sàn cấp mã giao dịch nào. Hãy dùng tài khoản khác.',
  ERR_OTP_REQUIRED: 'Tài khoản MT5 đang bật mã OTP. Hãy tắt OTP trong ứng dụng MT5 rồi nhập lại.',
  E_PASSWORD_CHANGE_REQUIRED: 'Sàn yêu cầu đổi mật khẩu MT5. Hãy đổi mật khẩu rồi nhập lại.',
  E_TRADING_ACCOUNT_DISABLED: 'Sàn báo tài khoản này đã bị khoá hoặc hết hạn. Hãy tạo tài khoản demo mới.',
};
function setupErrorText(err) {
  if (SETUP_ERRORS[err?.code]) return SETUP_ERRORS[err.code];
  if ([401, 403].includes(err?.status)) return 'Dịch vụ kết nối đám mây đang bị từ chối. Hãy báo cho quản trị viên.';
  if (err?.status === 429) return 'Dịch vụ kết nối đang quá tải. Thử lại sau ít phút.';
  return 'Dịch vụ kết nối đang bận. Thử lại sau ít phút.';
}

const TRADE_ERRORS = {
  TRADE_RETCODE_NO_MONEY: 'Tài khoản không đủ ký quỹ cho lệnh này.',
  TRADE_RETCODE_MARKET_CLOSED: 'Sàn đang đóng cửa.',
  TRADE_RETCODE_INVALID_STOPS: 'Sàn không nhận mức SL hoặc TP này.',
  TRADE_RETCODE_INVALID_VOLUME: 'Sàn không nhận khối lượng này.',
  TRADE_RETCODE_INVALID_PRICE: 'Sàn không nhận mức giá này.',
  TRADE_RETCODE_REQUOTE: 'Giá đã thay đổi trước khi khớp. Hãy đặt lại nếu vẫn muốn.',
  TRADE_RETCODE_PRICE_CHANGED: 'Giá đã thay đổi trước khi khớp. Hãy đặt lại nếu vẫn muốn.',
  TRADE_RETCODE_PRICE_OFF: 'Sàn chưa có giá để khớp lệnh.',
  TRADE_RETCODE_REJECT: 'Sàn từ chối lệnh.',
  TRADE_RETCODE_TRADE_DISABLED: 'Tài khoản này không được phép giao dịch.',
  TRADE_RETCODE_CLIENT_DISABLES_AT: 'Tài khoản này không cho phép đặt lệnh tự động.',
  TRADE_RETCODE_SERVER_DISABLES_AT: 'Sàn không cho phép đặt lệnh tự động.',
  TRADE_RETCODE_DISCONNECTED_BEFORE_TRADE: 'Mất kết nối với sàn trước khi gửi, lệnh chưa được đặt.',
  HTTP_429: 'Dịch vụ kết nối đang quá tải, lệnh chưa được đặt.',
  TooManyRequestsError: 'Dịch vụ kết nối đang quá tải, lệnh chưa được đặt.',
};
const tradeErrorText = r => TRADE_ERRORS[r.code] || `Sàn không nhận lệnh${r.code ? ` (${r.code})` : ''}.`;

module.exports = { cloudLimits, goldCandidates, specOf, plan, setupErrorText, tradeErrorText };
