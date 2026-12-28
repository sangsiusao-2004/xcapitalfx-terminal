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
// Mặc định nhận mọi loại tài khoản; đặt TRADE_ACCOUNTS=demo để chỉ nhận tài khoản demo
const realAllowed = () => process.env.TRADE_ACCOUNTS !== 'demo';
const GUARD = 3; // phải khớp GUARD trong mt5-runner/XCapitalWorker.mq5
const QUOTE_STALE_MS = 2 * 60000;

// XAUUSD, XAUUSDm, XAUUSD.r, GOLD, GOLD#... Bỏ qua mã khác như XAUEUR, GOLDMINER.
function goldCandidates(symbols) {
  const score = s => {
    if (/^XAUUSD$/i.test(s)) return 0;
    if (/^GOLD$/i.test(s)) return 1;
    if (/^XAUUSD([._\-#+!]?[a-z0-9]{0,5}|[._\-#+!])$/i.test(s)) return 2 + s.length / 100;
    if (/^GOLD([._\-#+!][a-z0-9]{0,5}|[a-z]|USD)$/i.test(s)) return 3 + s.length / 100;
    if (/^[#.]?[a-z]{0,2}XAUUSD([._\-#+!]?[a-z0-9]{0,5}|[._\-#+!])$/i.test(s)) return 4 + s.length / 100; // mXAUUSD, #XAUUSD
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
function plan({ direction, pending, entry, stopLoss, takeProfit }, { info, spec, webPrice, now, seenOffset = null }) {
  const lim = cloudLimits();
  const { bid, ask, quoteAt } = info;
  if (!(bid > 0 && ask > 0)) throw bad('Chưa lấy được giá vàng của sàn. Thử lại sau vài giây.');
  if (!quoteAt || now - quoteAt > QUOTE_STALE_MS) throw bad('Giá vàng của sàn đang đứng yên (sàn nghỉ hoặc mất kết nối), chưa đặt được lệnh.');
  if (!Number.isFinite(webPrice) || webPrice <= 0) throw bad('Chưa lấy được giá trên web để đối chiếu. Thử lại sau vài giây.');
  if (ask - bid > lim.maxSpread) throw bad(`Chênh lệch mua bán của sàn đang quá rộng (${(ask - bid).toFixed(2)}). Đợi thị trường ổn định rồi thử lại.`);
  const live = (bid + ask) / 2 - webPrice;
  // Khách đã xem trước: giữ đúng các mức đã hiện trên màn hình; giá lệch quá xa thì bắt xem lại, không tự đổi
  if (seenOffset !== null && Math.abs(live - seenOffset) > Math.max(0.5, Math.abs(entry - stopLoss) * 0.1)) throw bad('Giá vừa thay đổi nhiều so với lúc bạn xem. Hãy kiểm tra lại các mức rồi bấm đặt lần nữa.');
  const offset = seenOffset ?? live;
  if (Math.abs(offset) > lim.maxPriceOffset) throw bad(`Giá của sàn đang lệch giá web ${Math.abs(offset).toFixed(2)}, vượt mức an toàn ${lim.maxPriceOffset}.`);
  const round = p => Number((Math.round((p + offset) / spec.tick) * spec.tick).toFixed(spec.digits));
  const buy = direction === 'BUY';
  const market = buy ? ask : bid;
  const out = { entry: round(entry), stopLoss: round(stopLoss), takeProfit: round(takeProfit), offset: Math.round(offset * 100) / 100, rawOffset: offset };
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

// Sửa lệnh: cùng ràng buộc như MT5 (đúng phía so với giá, đủ khoảng cách sàn yêu cầu, phải có thay đổi),
// thêm hai điều của web: luôn có SL và TP, và SL mới không được làm lỗ vượt mức rủi ro cho phép.
function checkModify(order, input, { info, spec, maxRiskPercent }) {
  const round = v => Number((Math.round(Number(v) / spec.tick) * spec.tick).toFixed(spec.digits));
  const pending = order.status === 'placed';
  const next = { price: pending ? round(input.price ?? order.brokerEntry) : order.brokerEntry, stopLoss: round(input.stopLoss), takeProfit: round(input.takeProfit) };
  if (!Object.values(next).every(v => Number.isFinite(v) && v > 0)) throw bad('Giá vào, SL và TP phải là mức giá hợp lệ. Lệnh từ web luôn cần cả SL và TP.');
  if (next.price === round(order.brokerEntry) && next.stopLoss === round(order.brokerSl) && next.takeProfit === round(order.brokerTp)) throw bad('Bạn chưa thay đổi gì.');
  if (!(info.bid > 0 && info.ask > 0) || !info.quoteAt || Date.now() - info.quoteAt > QUOTE_STALE_MS) throw bad('Chưa có giá mới của sàn nên chưa sửa được lệnh.');
  const buy = order.direction === 'BUY'; const side = buy ? 1 : -1;
  const market = pending ? next.price : (buy ? info.bid : info.ask); // giá sẽ dùng để đóng lệnh
  if (pending && (buy ? next.price >= info.ask : next.price <= info.bid)) throw bad(`Lệnh ${buy ? 'buy' : 'sell'} limit phải đặt ${buy ? 'thấp' : 'cao'} hơn giá hiện tại.`);
  if ((market - next.stopLoss) * side <= 0) throw bad(`SL của lệnh ${buy ? 'buy' : 'sell'} phải ${buy ? 'thấp' : 'cao'} hơn ${pending ? 'giá vào' : 'giá hiện tại'}.`);
  if ((next.takeProfit - market) * side <= 0) throw bad(`TP của lệnh ${buy ? 'buy' : 'sell'} phải ${buy ? 'cao' : 'thấp'} hơn ${pending ? 'giá vào' : 'giá hiện tại'}.`);
  const gap = spec.stops * spec.point;
  if (gap > 0 && [market - next.stopLoss, next.takeProfit - market, ...(pending ? [next.price - (buy ? info.ask : info.bid)] : [])].some(d => Math.abs(d) < gap)) throw bad(`Sàn yêu cầu các mức giá cách nhau ít nhất ${gap.toFixed(2)}.`);
  const loss = Math.max(0, (next.price - next.stopLoss) * side) * info.valuePerPrice * order.lot;
  if (loss > info.equity * maxRiskPercent / 100 * 1.01) throw bad(`SL này có thể làm mất ${loss.toFixed(2)} ${info.currency}, vượt giới hạn ${maxRiskPercent}% vốn mỗi lệnh.`);
  return next;
}

// Khối lượng đóng: đúng bước của sàn, phần còn lại không nhỏ hơn mức tối thiểu. Trả null nếu đóng hết.
function closeVolume(volume, lot, spec) {
  if (volume === undefined || volume === null || volume === '') return null;
  const v = Number(volume); const steps = v / spec.lotStep;
  if (!Number.isFinite(v) || v < spec.minLot - 1e-9 || v > lot + 1e-9 || Math.abs(steps - Math.round(steps)) > 1e-6) throw bad(`Khối lượng đóng phải từ ${spec.minLot} đến ${lot}, theo bước ${spec.lotStep}.`);
  const left = lot - v;
  if (left < 1e-9) return null;
  if (left < spec.minLot - 1e-9) throw bad(`Phần còn lại nhỏ hơn mức tối thiểu ${spec.minLot} của sàn. Hãy đóng hết hoặc đóng ít hơn.`);
  return Math.round(v * 100) / 100;
}

const SETUP_ERRORS = {
  E_SRV_NOT_FOUND: 'Không tìm thấy máy chủ này. Hãy chép đúng tên máy chủ ghi trong MT5.',
  E_AUTH: 'Sai số tài khoản, mật khẩu hoặc máy chủ. Hãy nhập lại.',
  E_NO_CONNECTION: 'Chưa vào được máy chủ của sàn. Sàn có thể đang bảo trì, hãy thử lại sau ít phút.',
  E_MT5_START: 'Máy chạy MT5 đang gặp sự cố, không phải do tài khoản của bạn. Hãy báo cho quản trị viên.',
  E_MT5_OLD: 'Sàn yêu cầu bản MT5 mới hơn. Hãy báo cho quản trị viên.',
  E_SERVER_TIMEZONE: 'Chưa đọc được cấu hình của sàn. Hãy thử lại sau ít phút.',
  E_RESOURCE_SLOTS: 'Hệ thống đang đủ số khách kết nối cùng lúc. Tài khoản của bạn không có lỗi, hãy thử lại sau ít phút.',
  E_NO_SYMBOLS: 'Tài khoản này chưa được sàn cấp mã giao dịch nào. Hãy dùng tài khoản khác.',
  ERR_OTP_REQUIRED: 'Tài khoản MT5 đang bật mã OTP. Hãy tắt OTP trong ứng dụng MT5 rồi nhập lại.',
  E_PASSWORD_CHANGE_REQUIRED: 'Sàn yêu cầu đổi mật khẩu MT5. Hãy đổi mật khẩu rồi nhập lại.',
  E_TRADING_ACCOUNT_DISABLED: 'Sàn báo tài khoản này đã bị khoá hoặc hết hạn. Hãy kiểm tra lại với sàn hoặc dùng tài khoản khác.',
};
function setupErrorText(err) {
  if (SETUP_ERRORS[err?.code]) return SETUP_ERRORS[err.code];
  if ([401, 403].includes(err?.status)) return 'Dịch vụ kết nối MT5 đang bị từ chối. Hãy báo cho quản trị viên.';
  if (err?.status === 429) return 'Dịch vụ kết nối đang quá tải. Thử lại sau ít phút.';
  return 'Dịch vụ kết nối đang bận. Thử lại sau ít phút.';
}

const TRADE_ERRORS = {
  XC_PRICE_MOVED: 'Giá vừa chạy khỏi mức bạn xác nhận nên lệnh chưa được đặt. Hãy xem lại giá rồi đặt lại.',
  XC_RISK_LIMIT: 'Theo số liệu của sàn, mức lỗ khi chạm SL cao hơn con số bạn đã xem. Lệnh chưa được đặt.',
  XC_RISK_UNKNOWN: 'Chưa tính được mức lỗ theo số liệu của sàn nên lệnh chưa được đặt.',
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

module.exports = { GUARD, cloudLimits, realAllowed, goldCandidates, specOf, plan, checkModify, closeVolume, setupErrorText, tradeErrorText };
