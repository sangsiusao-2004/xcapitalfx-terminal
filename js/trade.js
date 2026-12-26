// Nút "Trade ngay" và trang Kết nối MT5. Bố cục và trình tự thao tác theo tài liệu MetaTrader 5 trên điện thoại:
// chọn sàn → đăng nhập; tab Giao dịch / Biểu đồ / Lịch sử / Tài khoản; chạm một dòng để xem chi tiết và thao tác;
// nút xác nhận bị khoá tới khi thông số hợp lệ; kết quả hiện ngay trong cửa sổ lệnh.
import { getJson, postJson } from './request/apiClient.js';
import { createMt5Chart } from './mt5Chart.js';

const STATUS = {
  queued: 'đang gửi', sent: 'đang gửi', checking: 'đang kiểm tra', placed: 'placed', filled: 'filled', detached: 'ngừng theo dõi',
  closed_tp: 'chốt lời (TP)', closed_sl: 'dừng lỗ (SL)', closed: 'đã đóng', rejected: 'bị từ chối', failed: 'bị từ chối', cancelled: 'canceled', expired: 'expired',
};
const OPEN = ['queued', 'sent', 'checking', 'placed', 'filled'];
const CLOSED = ['closed', 'closed_tp', 'closed_sl'];
const FRAMES = [['1m', 'M1'], ['5m', 'M5'], ['15m', 'M15'], ['1h', 'H1'], ['4h', 'H4'], ['1d', 'D1']];

// Tạm đóng phần MT5: trang Kết nối MT5 chỉ hiện "Coming soon", nút Trade ngay không bấm được. Đổi thành false để mở lại.
const MT5_SOON = true;
const SOON_ALLOWED = new Set(['risk-info', 'dialog-ok', 'dialog-cancel']); // hộp miễn trừ trách nhiệm vẫn dùng

let ui;                 // tiện ích của terminal.js: esc, toast, price, go, findSignal, latestSignal, onData
let data = null;        // trạng thái mới nhất từ máy chủ
let updatedAt = 0;
const offline = () => updatedAt && Date.now() - updatedAt > 15000; // đang mất liên lạc với máy chủ
let tab = 'live';
let sheet = null;       // cửa sổ lệnh đang mở: { type, ... }
let dialog = null;      // hộp hỏi PIN / xác nhận, nằm trên cửa sổ lệnh
let picked = null;      // máy chủ đã chọn ở bước 1: { server, broker }
let loginDrawn = '';
let draftLogin = '';    // giữ số tài khoản khi đăng nhập lỗi (không bao giờ giữ mật khẩu)
let hintedPhase = '';
let searchTimer = null;
let previewTimer = null;
let sheetTimer = null;
let period = 'all';
let historyKind = 'positions';
let frame = '5m';
let chart = null;

const $ = sel => document.querySelector(sel);
const esc = v => ui.esc(v);
const unlockedLeft = () => Math.max(0, (data?.unlockedUntil || 0) - Date.now());
const viewOpen = () => !MT5_SOON && Boolean($('[data-view-panel="mt5"]')?.classList.contains('active'));
const cloudConn = () => data?.connections.find(c => c.type === 'cloud');
const mainConn = () => { const c = cloudConn(); return c?.phase === 'ready' ? c : data?.connections.find(x => x.type !== 'cloud') || null; };
const connOf = o => data.connections.find(c => c.id === o.connectionId);
const orderById = id => data.orders.find(o => o.id === id);

// ---------- định dạng như MT5: tiền cách hàng nghìn bằng dấu cách, giá không ngắt nhóm ----------
const money = v => (Number.isFinite(Number(v)) ? Number(v).toFixed(2).replace(/\B(?=(\d{3})+\.)/g, ' ') : '--');
const digitsOf = o => (o && connOf(o)?.digits) ?? 2;
const px = (v, d = 2) => (Number(v) > 0 ? Number(v).toFixed(d) : '--');
const lots = v => Number(v).toFixed(2);
const tone = v => (v > 0 ? 'm5-buy' : v < 0 ? 'm5-sell' : '');
const stamp = v => {
  const t = typeof v === 'number' ? v : Date.parse(v);
  if (!t) return '--';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(t).map(x => [x.type, x.value]));
  return `${p.year}.${p.month}.${p.day} ${p.hour}:${p.minute}:${p.second}`;
};
const clock = ms => stamp(ms).slice(11);
// giá lớn hai số cuối như bảng giá của MT5
const bigPrice = (v, d = 2) => { const s = px(v, d); return s === '--' ? s : `${esc(s.slice(0, -2))}<b>${esc(s.slice(-2))}</b>`; };

const symbolOf = o => o.brokerSymbol || connOf(o)?.symbol || o.symbol;
const sideOf = o => (o.direction === 'BUY' ? 'buy' : 'sell');
const typeOf = o => `${sideOf(o)}${o.pending && !o.openedAt && !CLOSED.includes(o.status) && o.status !== 'filled' ? ' limit' : ''}`;
const describe = o => `#${o.ticket || '--'} ${typeOf(o)} ${lots(o.lot)} ${symbolOf(o)}`;

export async function refreshTrade() {
  const first = !data;
  try { data = await getJson(`/api/trade/status${viewOpen() || sheet ? '?watch=1' : ''}`); } catch { if (data && offline()) renderView(); return; }
  applied(first);
}
function applied(first) {
  updatedAt = Date.now();
  if (first) { ui.onData(); askTerms(); }
  if (data.locked && sheet) closeSheet();
  const phase = cloudConn()?.phase || '';
  if (phase === 'ready' && hintedPhase === 'connecting') { tab = 'live'; picked = null; draftLogin = ''; ui.toast('Đã kết nối tài khoản MT5.'); }
  hintedPhase = phase;
  renderView();
}
// Đọc lại ngay từ sàn: dùng khi cửa sổ đóng/sửa lệnh đang mở.
async function syncNow() {
  try { data = await postJson('/api/trade/sync', {}); applied(false); } catch { /* lượt sau đọc lại */ }
}

// Chỉ vẽ lại khi nội dung đổi, và không vẽ đè lên ô đang gõ.
const drawn = new WeakMap();
function setHtml(el, html, force) {
  if (!el || (!force && drawn.get(el) === html)) return;
  const active = document.activeElement;
  if (!force && el.contains(active) && active.matches('input, select')) return;
  drawn.set(el, html);
  el.innerHTML = html;
}

// ---------- hộp thoại nhỏ: PIN, đồng ý, xác nhận ----------
function ask({ title, html, ok, danger, run, cancel = 'Huỷ', must = false }) {
  closeDialog(false);
  return new Promise(resolve => {
    dialog = { resolve, run, must, back: document.activeElement };
    const box = $('#trade-dialog');
    box.innerHTML = `<div class="m5-dialog" role="alertdialog" aria-modal="true" aria-label="${esc(title)}"><h3>${esc(title)}</h3><div class="m5-dialog-body">${html}</div>
      <div class="tm-error" id="dlg-error" role="alert"></div>
      <div class="m5-dialog-foot">${cancel ? `<button type="button" data-trade="dialog-cancel">${esc(cancel)}</button>` : ''}<button type="button" class="${danger ? 'danger' : 'ok'}" data-trade="dialog-ok">${esc(ok)}</button></div></div>`;
    box.classList.add('open');
    (box.querySelector('input') || box.querySelector('[data-trade="dialog-ok"]')).focus();
  });
}
function closeDialog(result) {
  const d = dialog;
  if (!d) return;
  dialog = null;
  $('#trade-dialog').classList.remove('open');
  $('#trade-dialog').innerHTML = '';
  if (d.back?.isConnected) d.back.focus();
  d.resolve(result);
}
async function dialogOk(btn) {
  const d = dialog;
  btn.disabled = true;
  try {
    if (d.run) await d.run();
    if (dialog === d) closeDialog(true);
  } catch (err) {
    if ($('#dlg-error')) $('#dlg-error').textContent = err.message;
    btn.disabled = false;
  }
}
const pinInput = (id, label) => `<label class="m5-pin">${label}<input class="input" id="${id}" type="password" inputmode="numeric" autocomplete="off" maxlength="6" placeholder="••••••"></label>`;

// Quyền giao dịch: mở 15 phút trên thiết bị này; lần đầu thì tạo PIN.
async function needPin() {
  if (unlockedLeft()) return true;
  if (!data.pinSet) {
    return ask({
      title: 'Tạo mật khẩu MT5 (mã PIN 6 số)', ok: 'Tạo mã PIN',
      html: `<p>Đây là mật khẩu riêng của trang MT5, khác mật khẩu web và khác mật khẩu sàn. Người biết mật khẩu web vẫn không xem được tài khoản hay đặt lệnh nếu không có mã này.</p>${pinInput('tm-pin1', 'Mã PIN mới')}${pinInput('tm-pin2', 'Nhập lại mã PIN')}`,
      run: async () => {
        if ($('#tm-pin1').value !== $('#tm-pin2').value) throw new Error('Hai lần nhập chưa giống nhau.');
        data.unlockedUntil = (await postJson('/api/trade/pin/set', { pin: $('#tm-pin1').value })).unlockedUntil;
        data.pinSet = true;
      },
    });
  }
  return ask({
    title: 'Nhập mã PIN MT5', ok: 'Tiếp tục',
    html: `<p>Mở quyền giao dịch 15 phút trên thiết bị này.</p>${pinInput('tm-pin1', 'Mã PIN')}`,
    run: async () => { data.unlockedUntil = (await postJson('/api/trade/unlock', { pin: $('#tm-pin1').value })).unlockedUntil; },
  });
}
// Cảnh báo rủi ro: phải đồng ý trước khi nối tài khoản hoặc đặt lệnh, máy chủ ghi lại ngày giờ.
const RISK_HTML = `<ul class="m5-risk"><li>Web là <b>công cụ hỗ trợ phân tích và nhắc nhở</b>, không phải lời khuyên đầu tư, không cam kết lợi nhuận.</li>
  <li>Giao dịch ký quỹ rủi ro cao, bạn có thể mất toàn bộ số vốn. Kết quả trước đây không bảo đảm cho tương lai.</li>
  <li>Bạn tự quyết định và tự chịu trách nhiệm về mọi lệnh, kể cả lệnh đặt qua nút "Trade ngay". X Capital không chịu trách nhiệm cho khoản lỗ phát sinh.</li>
  <li>Lệnh phụ thuộc mạng, máy chạy MT5 của X Capital và sàn: có thể chậm, trượt giá hoặc bị từ chối. Hãy luôn kiểm tra lại trong ứng dụng MT5.</li>
  <li>Mật khẩu MT5 của bạn được mã hoá và lưu trên máy chạy MT5 của X Capital để giữ kết nối. Ngắt kết nối là xoá ngay.</li>
  <li>Dùng được với tài khoản demo và tài khoản tiền thật. Với <b>tài khoản tiền thật</b>, mọi khoản lãi lỗ đều là tiền của bạn.</li></ul>`;
const kindChip = c => (c.demo ? '<span class="chip">Demo</span>' : '<span class="chip real">Tiền thật</span>');
// Tài khoản tiền thật: hỏi riêng một lần cho mỗi kết nối, máy chủ ghi lại và bắt buộc có
async function needReal(c) {
  if (c.demo || c.realAccepted) return true;
  if (!(await needPin())) return false;
  const answer = ask({
    title: 'Giao dịch bằng tiền thật', ok: 'Tôi hiểu, tiếp tục', cancel: 'Để sau',
    html: `<p>Tài khoản <b>${esc(c.account)}</b> là tài khoản <b>tiền thật</b>, số dư ${money(c.balance)} ${esc(c.currency)}. Lệnh đặt từ web sẽ dùng tiền của bạn và có thể thua lỗ.</p><p>Nếu chưa quen, hãy thử trước bằng tài khoản demo.</p>`,
    run: async () => { await postJson('/api/trade/real-consent', { connectionId: c.id, agree: true }); c.realAccepted = true; },
  });
  $('[data-trade="dialog-cancel"]').focus();
  return answer;
}
const RISK_LINE = 'Công cụ hỗ trợ phân tích và nhắc nhở, không phải lời khuyên đầu tư. Bạn tự quyết định và tự chịu trách nhiệm về lệnh của mình.';
const refBox = extra => `<div class="ref-note" role="note"><b>Chỉ để tham khảo.</b> ${extra} <button type="button" data-trade="risk-info">Xem miễn trừ trách nhiệm</button></div>`;
// Vào web lần đầu: phải đồng ý rằng tín hiệu chỉ để tham khảo. Máy chủ ghi lại, không hỏi lại.
const TERMS_HTML = `<ul class="m5-risk"><li>Mọi tín hiệu, mức giá vào, SL, TP, điểm Trade Quality và nhận định AI trên web <b>chỉ để tham khảo</b>, không phải lời khuyên đầu tư và có thể sai.</li>
  <li>X Capital <b>không cam kết lợi nhuận</b>. Giao dịch vàng, forex, crypto có ký quỹ rủi ro cao, bạn có thể mất toàn bộ số vốn.</li>
  <li>Bạn tự quyết định và <b>tự chịu trách nhiệm</b> về mọi giao dịch. X Capital không chịu trách nhiệm cho khoản lỗ phát sinh khi dùng thông tin trên web.</li>
  <li>Giá và dữ liệu có thể chậm hoặc khác giá trên sàn của bạn.</li></ul>`;
function askTerms() {
  if (data.termsAccepted || dialog) return;
  ask({ title: 'Miễn trừ trách nhiệm', ok: 'Tôi đã đọc và đồng ý', cancel: '', must: true, html: TERMS_HTML, run: async () => { await postJson('/api/trade/terms', { agree: true }); data.termsAccepted = true; } });
}
async function needConsent() {
  if (data.consented) return true;
  return ask({
    title: 'Cảnh báo rủi ro', ok: 'Tôi đã đọc và đồng ý', html: RISK_HTML,
    run: async () => { await postJson('/api/trade/consent', { agree: true }); data.consented = true; },
  });
}

// ---------- nút trên thẻ tín hiệu ----------
export function tradeButtonHtml(s) {
  // trang vẽ thẻ tín hiệu trước khi phần MT5 khởi tạo xong: khi đó chưa vẽ nút (onData sẽ vẽ lại)
  if (!ui) return '';
  if (!s || !['BUY', 'SELL'].includes(s.direction) || !String(s.symbol).startsWith('XAU')) return '';
  if (MT5_SOON) return '<button class="trade-btn" type="button" disabled>Trade ngay</button><div class="trade-why soon">Coming soon</div>';
  const why = signalBlock(s);
  return `<button class="trade-btn" type="button" data-trade="open" data-signal="${esc(s.tradeSignalId || '')}"${why ? ' disabled' : ''}>Trade ngay</button><div class="trade-why">${esc(why || 'Tham khảo, bạn tự quyết định')}</div>`;
}
function signalBlock(s) {
  const min = data?.limits?.minQuality ?? 70;
  if (!s.tradeSignalId) return 'Hãy phân tích lại để đặt lệnh';
  if (s.validUntil && Date.now() >= s.validUntil) return 'Tín hiệu đã hết hạn';
  if (Number(s.confidence) < min) return `Cần Trade Quality từ ${min}`;
  return '';
}

// ---------- cửa sổ lệnh (trượt từ dưới lên trên điện thoại) ----------
function openSheet(next) {
  closeSheet();
  sheet = next;
  $('#trade-modal').classList.add('open');
  drawSheet(true);
  // đang mở cửa sổ đóng/sửa/đặt thì giá phải mới: đọc lại mỗi 5 giây, tối đa 2 phút
  const until = Date.now() + 120000;
  sheetTimer = setInterval(() => {
    if (!sheet || sheet.busy || document.hidden || Date.now() > until) return;
    if (sheet.type === 'order' && !sheet.result) loadPreview();
    else if (['close', 'modify', 'detail'].includes(sheet.type) && sheet.id && orderById(sheet.id)?.cloud) syncNow();
  }, 5000);
  if (['close', 'modify'].includes(next.type)) syncNow();
}
function closeSheet() {
  clearInterval(sheetTimer); clearTimeout(previewTimer);
  sheet = null;
  $('#trade-modal')?.classList.remove('open');
}
const SHEETS = { order: orderSheet, detail: detailSheet, close: closeSheetHtml, modify: modifySheet, bulk: bulkSheet, outside: outsideSheet };
function drawSheet(first) {
  if (!sheet) return;
  const out = SHEETS[sheet.type]();
  if (!out) { closeSheet(); return; }
  $('#trade-modal-title').innerHTML = `${esc(out.title)}${out.sub ? `<small>${out.sub}</small>` : ''}`;
  setHtml($('#trade-modal-body'), out.html, first);
  out.after?.();
}

const menu = items => `<div class="m5-menu">${items.filter(Boolean).map(([act, label, cls = '', attrs = '']) => `<button type="button" class="${cls}" data-trade="${act}" ${attrs}>${label}</button>`).join('')}</div>`;
const pair = (k, v, cls = '') => `<div><span>${k}</span><b class="${cls}">${v}</b></div>`;
const stepper = (id, value, step, cls, label, extra = '') => `<div class="m5-step ${cls}"><span>${label}</span><div><button type="button" data-trade="step" data-for="${id}" data-by="-${step}" aria-label="Giảm ${label}">−</button><input id="${id}" inputmode="decimal" autocomplete="off" value="${esc(value)}" aria-label="${label}" ${extra}><button type="button" data-trade="step" data-for="${id}" data-by="${step}" aria-label="Tăng ${label}">+</button></div><em id="${id}-note"></em></div>`;
const volumeRow = (value, step) => `<div class="m5-vol"><button type="button" data-trade="step" data-for="m5-lot" data-by="-${step * 10}">−${(step * 10).toFixed(1)}</button><button type="button" data-trade="step" data-for="m5-lot" data-by="-${step}">−${step}</button><input id="m5-lot" inputmode="decimal" autocomplete="off" value="${esc(value)}" aria-label="Khối lượng (lot)"><button type="button" data-trade="step" data-for="m5-lot" data-by="${step}">+${step}</button><button type="button" data-trade="step" data-for="m5-lot" data-by="${step * 10}">+${(step * 10).toFixed(1)}</button></div>`;
const quoteRow = (bid, ask, d) => `<div class="m5-quote" id="m5-quote"><div class="m5-sell">${bigPrice(bid, d)}</div><div class="m5-buy">${bigPrice(ask, d)}</div></div>`;
const setText = (sel, text, cls) => { const el = $(sel); if (el) { el.textContent = text; if (cls !== undefined) el.className = cls; } };
const numIn = id => Number(String($(`#${id}`)?.value ?? '').replace(',', '.').trim() || NaN);

// ===== đặt lệnh theo tín hiệu
async function openOrder(signalId) {
  await refreshTrade();
  if (!data) { ui.toast('Không tải được trạng thái MT5.', true); return; }
  if (data.locked) { if (!(await needPin())) return; await refreshTrade(); }
  const online = data.connections.filter(c => c.online);
  if (!online.length) {
    const c = cloudConn();
    ui.toast(!c ? 'Hãy kết nối tài khoản MT5 trước.' : c.message || 'Tài khoản MT5 đang kết nối, đợi một chút.', true);
    ui.go('mt5');
    return;
  }
  const c = online.find(x => x.type === 'cloud') || online[0];
  if (c.blockedWhy) { ask({ title: 'Chưa đặt được lệnh', ok: 'Đã hiểu', cancel: '', html: `<p>${esc(c.blockedWhy)}</p>` }); return; }
  if (!(await needReal(c))) return;
  openSheet({ type: 'order', signalId, connectionId: c.id, tp: '1', risk: Math.min(1, data.limits.maxRiskPercent), lot: null, preview: null, error: '', again: 0 });
  loadPreview();
}
function orderSheet() {
  const s = ui.findSignal(sheet.signalId);
  const c = data.connections.find(x => x.id === sheet.connectionId);
  if (!s || !c) return null;
  if (sheet.result) return resultSheet(c);
  const d = c.digits ?? 2;
  const pending = /LIMIT/.test(s.orderType || '');
  const side = s.direction === 'BUY' ? 'buy' : 'sell';
  const p = sheet.preview;
  const online = data.connections.filter(x => x.online);
  const chips = [0.5, 1, 2].filter(r => r <= data.limits.maxRiskPercent);
  return {
    title: c.symbol || 'XAUUSD', sub: `Vàng / đô la Mỹ · ${esc(c.account)}`,
    html: `${online.length > 1 ? `<select class="select" id="m5-conn" aria-label="Tài khoản MT5">${online.map(x => `<option value="${esc(x.id)}"${x.id === c.id ? ' selected' : ''}>${esc(x.account)} · ${esc(x.server)}</option>`).join('')}</select>` : ''}
      <div class="m5-kind"><b class="${side === 'buy' ? 'm5-buy' : 'm5-sell'}">${side === 'buy' ? 'Buy' : 'Sell'}${pending ? ' Limit' : ''}</b><span>${pending ? 'Lệnh chờ' : 'Khớp theo giá thị trường'} · tín hiệu ${esc(s.tf || s.timeframe || '')}</span></div>
      ${volumeRow(p ? lots(p.lot) : '', c.lotStep || 0.01)}
      <div class="m5-chips"><span>Rủi ro</span>${chips.map(r => `<button type="button" data-trade="risk" data-risk="${r}" aria-pressed="${sheet.lot === null && sheet.risk === r}">${r}%</button>`).join('')}<em id="m5-risk"></em></div>
      ${quoteRow(p?.bid ?? c.bid, p?.ask ?? c.ask, d)}
      ${pending ? `<div class="m5-line"><span>Giá vào</span><b id="m5-entry">${px(p?.broker?.price ?? p?.entry ?? s.entry, d)}</b></div>` : ''}
      <div class="m5-two"><div class="m5-step sl"><span>SL theo tín hiệu</span><div class="ro"><b id="m5-sl">${px(p?.broker?.stopLoss ?? s.stopLoss, d)}</b></div><em id="m5-sl-note"></em></div>
        ${stepper('m5-tp', px(p?.broker?.takeProfit ?? s.takeProfit1, d), 0.1, 'tp', 'TP')}</div>
      <div class="m5-chips"><span>Chốt lời</span>${['1', '2', '3'].map(n => `<button type="button" data-trade="tp" data-tp="${n}" aria-pressed="${sheet.tp === n}">TP${n}</button>`).join('')}<em id="m5-rr"></em></div>
      ${pending ? `<div class="m5-line"><span>Hết hạn</span><b>${esc(stamp(s.validUntil).slice(0, 16))}</b></div>` : ''}
      <p class="m5-att">${pending ? 'Lệnh chờ tự xoá khi hết hạn. ' : 'Lệnh khớp theo giá thị trường của sàn, giá khớp có thể khác giá đang hiện. '}SL và TP luôn được gửi kèm.</p>
      <div class="m5-again" id="m5-again" hidden><p id="m5-again-note"></p><label><input type="checkbox" id="m5-again-box" data-trade="again"><span>Tôi muốn đặt thêm một lệnh theo tín hiệu này</span></label></div>
      <div class="tm-error" id="tm-error" role="alert"></div>
      <button class="m5-main ${side}" type="button" data-trade="submit" disabled>${pending ? `Đặt ${side === 'buy' ? 'Buy' : 'Sell'} Limit` : `${side === 'buy' ? 'Buy' : 'Sell'} theo thị trường`}</button>`,
    after: paintPreview,
  };
}
// Cập nhật số trong cửa sổ mà không vẽ lại ô đang gõ.
function paintPreview() {
  const p = sheet?.preview; const btn = $('[data-trade="submit"]');
  if (!sheet || sheet.type !== 'order' || !btn) return;
  const d = data.connections.find(x => x.id === sheet.connectionId)?.digits ?? 2;
  const typing = document.activeElement?.id;
  document.querySelectorAll('[data-trade="risk"]').forEach(b => b.setAttribute('aria-pressed', String(sheet.lot === null && Number(b.dataset.risk) === sheet.risk)));
  document.querySelectorAll('[data-trade="tp"]').forEach(b => b.setAttribute('aria-pressed', String(sheet.tp === b.dataset.tp)));
  if (p) {
    $('#m5-quote').outerHTML = quoteRow(p.bid, p.ask, d);
    if (typing !== 'm5-lot' && sheet.lot === null) $('#m5-lot').value = lots(p.lot);
    if (typing !== 'm5-tp' && sheet.tp !== 'custom') $('#m5-tp').value = px(p.broker?.takeProfit ?? p.takeProfit, d);
    setText('#m5-entry', px(p.broker?.price ?? p.entry, d));
    setText('#m5-sl', px(p.broker?.stopLoss ?? p.stopLoss, d));
    setText('#m5-risk', `${p.riskPercent}% vốn`);
    setText('#m5-rr', `R:R 1:${p.rr}`);
    setText('#m5-sl-note', `−${money(p.lossAtSl)} ${p.currency}`);
    setText('#m5-tp-note', `+${money(p.gainAtTp)} ${p.currency}`);
  }
  // thông số sai: xoá số tiền cũ để không bị hiểu nhầm là của khối lượng vừa gõ
  if (sheet.error) ['#m5-risk', '#m5-rr', '#m5-sl-note', '#m5-tp-note'].forEach(k => setText(k, ''));
  setText('#tm-error', sheet.error);
  const dup = p?.duplicate; const agreed = Boolean(dup) && sheet.again === dup.count;
  $('#m5-again').hidden = !dup;
  if (dup) { setText('#m5-again-note', dupText(dup)); $('#m5-again-box').checked = agreed; }
  btn.disabled = Boolean(sheet.busy || sheet.error || !p || sheet.stale || (dup && !agreed));
}
const dupText = d => `Bạn đã đặt ${d.count} lệnh từ tín hiệu này${d.open ? `, đang mở ${lots(d.lot)} lot` : ''}.`;
const orderInput = quoteId => ({
  ...(quoteId ? { quoteId } : {}),
  signalId: sheet.signalId, connectionId: sheet.connectionId, accept: true,
  tpChoice: sheet.tp, ...(sheet.tp === 'custom' ? { customTp: numIn('m5-tp'), tpIsBroker: true } : {}),
  ...(sheet.lot === null ? { riskPercent: sheet.risk } : { lot: sheet.lot }),
  ...(sheet.again ? { again: sheet.again } : {}),
});
let previewSeq = 0;
function loadPreview(wait = 0) {
  clearTimeout(previewTimer);
  if (wait) sheet.stale = true; // vừa đổi thông số: khoá nút tới khi máy chủ kiểm tra xong
  previewTimer = setTimeout(async () => {
    if (sheet?.type !== 'order') return;
    const mine = sheet; const seq = ++previewSeq;
    try { const p = await postJson('/api/trade/preview', orderInput()); if (seq !== previewSeq) return; mine.preview = p; mine.error = ''; } catch (err) { if (seq !== previewSeq) return; mine.error = err.answered ? err.message : 'Mất kết nối tới máy chủ. Đang thử lại...'; }
    mine.stale = false;
    if (sheet === mine) paintPreview();
  }, wait);
}
// Bước cuối trước khi gửi: nhắc lại đúng lệnh sắp đặt, khách bấm đồng ý thì mới gửi. Máy chủ ghi lại lần xác nhận này.
function confirmOrder(p) {
  const c = data.connections.find(x => x.id === sheet.connectionId);
  const d = c?.digits ?? 2;
  const buy = p.direction === 'BUY';
  const line = (k, v, note = '') => `<div><span>${k}</span><b>${v}${note ? ` <small>${note}</small>` : ''}</b></div>`;
  const answer = ask({
    title: 'Xác nhận đặt lệnh', ok: 'Đồng ý, đặt lệnh', cancel: 'Xem lại',
    html: `<div class="m5-confirm"><strong class="${buy ? 'm5-buy' : 'm5-sell'}">${buy ? 'Buy' : 'Sell'}${p.pending ? ' Limit' : ''} ${lots(p.lot)} ${esc(p.symbol || 'XAUUSD')}</strong>${c ? kindChip(c) : ''}
      ${line(p.pending ? 'Giá vào' : 'Giá hiện tại', px(p.broker?.price ?? p.entry, d))}${line('SL', px(p.broker?.stopLoss ?? p.stopLoss, d), `−${money(p.lossAtSl)} ${esc(p.currency)}`)}${line('TP', px(p.broker?.takeProfit ?? p.takeProfit, d), `+${money(p.gainAtTp)} ${esc(p.currency)}`)}${p.duplicate?.open ? line('Tổng rủi ro', `−${money(p.duplicate.lossAtSl + p.lossAtSl)} ${esc(p.currency)}`, `${p.duplicate.open + 1} lệnh`) : ''}</div>
      <p>Tín hiệu chỉ để tham khảo, không phải lời khuyên đầu tư. Bạn tự quyết định đặt lệnh này và chịu trách nhiệm về kết quả.</p>`,
  });
  $('[data-trade="dialog-cancel"]').focus(); // lỡ nhấn Enter hai lần thì không thành đặt lệnh
  return answer;
}
async function submitOrder() {
  const mine = sheet; const seen = mine.preview;
  const before = new Set(data.orders.map(o => o.id)); // rớt mạng thì chỉ tìm lệnh MỚI, không nhầm với lệnh cũ cùng tín hiệu
  const input = { ...orderInput(seen.quoteId), confirm: true }; // đúng bản khách đang nhìn lúc bấm, giá đổi trong lúc hỏi cũng không đổi theo
  if (!(await needConsent()) || !(await needPin()) || sheet !== mine || !(await confirmOrder(seen)) || sheet !== mine) return;
  mine.busy = true;
  const btn = $('[data-trade="submit"]');
  btn.disabled = true; btn.textContent = 'Đang gửi tới sàn...';
  try {
    mine.result = await postJson('/api/trade/orders', input);
  } catch (err) { mine.result = err.answered ? { error: err.message } : await findSent(mine.signalId, mine.connectionId, before); }
  mine.busy = false;
  if (sheet === mine) drawSheet(true);
  refreshTrade();
}
// Rớt mạng sau khi bấm đặt: máy chủ có thể đã gửi lệnh. Hỏi lại máy chủ rồi mới kết luận, không bao giờ tự gửi lại.
async function findSent(signalId, connectionId, before) {
  for (let i = 0; i < 6; i += 1) {
    await new Promise(r => { setTimeout(r, 2500); });
    try {
      data = await getJson('/api/trade/status?watch=1');
      updatedAt = Date.now();
      const o = data.orders.find(x => x.signalId === signalId && x.connectionId === connectionId && !before.has(x.id));
      if (o && !['queued', 'sent'].includes(o.status)) return o;
      if (!o && i > 1) return { error: 'Mất mạng khi gửi và máy chủ chưa nhận được lệnh này. Bạn có thể đặt lại.' };
    } catch { /* mạng chưa có lại, hỏi tiếp */ }
  }
  return { status: 'checking' };
}
function resultSheet(c) {
  const r = sheet.result;
  const ok = ['placed', 'filled', 'queued', 'sent'].includes(r.status);
  const wait = r.status === 'checking';
  const title = r.error || !(ok || wait) ? 'Lệnh không được đặt' : wait ? 'Đang kiểm tra với sàn' : r.status === 'filled' ? 'Lệnh đã khớp' : r.status === 'placed' ? 'Đã đặt lệnh chờ' : 'Đã gửi tới MT5';
  return {
    title: c.symbol || 'XAUUSD', sub: `Vàng / đô la Mỹ · ${esc(c.account)}`,
    html: `<div class="m5-result ${ok ? 'ok' : wait ? '' : 'bad'}"><h3>${title}</h3>
      <p>${r.error || !(ok || wait) ? esc(r.error || r.message) : wait ? 'Lệnh có thể đã tới sàn nhưng web chưa nghe trả lời. Đừng đặt lại. Hãy xem tab Giao dịch hoặc ứng dụng MT5.' : `${esc(describe(r))} tại ${px(r.brokerEntry || r.entry, c.digits)}<br>SL ${px(r.brokerSl || r.stopLoss, c.digits)} · TP ${px(r.brokerTp || r.takeProfit, c.digits)}`}</p></div>
      ${ok || wait ? '<button class="m5-main" type="button" data-trade="to-trade">Xem ở tab Giao dịch</button>' : '<button class="m5-main" type="button" data-trade="retry">Quay lại</button>'}`,
  };
}

// ===== chi tiết một dòng lệnh, kèm thao tác
const canTrade = o => o.cloud && ['placed', 'filled'].includes(o.status) && connOf(o)?.phase === 'ready' && !connOf(o)?.blockedWhy;
function detailSheet() {
  const o = orderById(sheet.id);
  if (!o) return null;
  const d = digitsOf(o); const point = 10 ** -d;
  const running = o.status === 'filled'; const closed = CLOSED.includes(o.status);
  const entry = o.brokerEntry || o.entry; const now = closed ? o.closePrice : running ? o.currentPrice : null;
  const move = now ? (now - entry) * (o.direction === 'BUY' ? 1 : -1) : null;
  const act = canTrade(o); const id = `data-order="${esc(o.id)}"`;
  return {
    title: `${symbolOf(o)}, ${typeOf(o)} ${lots(o.lot)}`, sub: `Vàng / đô la Mỹ${o.ticket ? ` · #${esc(o.ticket)}` : ''}`,
    html: `<div class="m5-det-head"><div><b>${px(entry, d)}${now ? ` → ${px(now, d)}` : ''}</b>${move === null ? '' : `<span class="${tone(move)}">Δ = ${Math.round(move / point)} (${(100 * move / entry).toFixed(2)}%)</span>`}</div>
        ${(running || closed) && Number.isFinite(o.profit) ? `<strong class="${tone(o.profit)}">${money(o.profit)}</strong>` : `<strong class="m5-state">${esc(STATUS[o.status] || o.status)}</strong>`}</div>
      <div class="m5-det">${pair('S/L', px(o.brokerSl || o.stopLoss, d))}${pair('T/P', px(o.brokerTp || o.takeProfit, d))}
        ${running || closed ? pair('Swap', money(o.swap || 0)) : ''}${closed ? pair('Phí', money(o.commission || 0)) : ''}
        ${pair(o.openedAt ? 'Mở lúc' : 'Đặt lúc', esc(stamp(o.openedAt || o.createdAt)))}${o.closedAt ? pair('Đóng lúc', esc(stamp(o.closedAt))) : ''}
        ${o.status === 'placed' ? pair('Hết hạn', esc(stamp(o.validUntil))) : ''}${closed ? pair('Kết quả', esc(STATUS[o.status])) : ''}</div>
      ${o.message ? `<p class="m5-att">${esc(o.message)}</p>` : ''}
      ${menu([
    act && running && ['to-close', 'Đóng vị thế', '', id], act && !running && ['delete', 'Xoá lệnh', '', id],
    act && ['to-modify', running ? 'Sửa vị thế' : 'Sửa lệnh', '', id],
    connOf(o) && ['to-chart', 'Biểu đồ'], act && ['to-bulk', 'Thao tác hàng loạt…', '', `data-kind="${running ? 'positions' : 'orders'}"`],
  ])}
      ${!act && OPEN.includes(o.status) && !o.cloud ? '<p class="m5-att">Lệnh này chạy qua EA trên máy tính của bạn. Hãy sửa hoặc đóng trong MT5.</p>' : ''}`,
  };
}
function outsideSheet() {
  const x = cloudConn()?.external?.find(e => e.ticket === sheet.ticket);
  if (!x) return null;
  return {
    title: `${x.symbol}, ${x.type} ${lots(x.lot)}`, sub: `#${esc(x.ticket)}`,
    html: `<div class="m5-det-head"><div><b>${esc(x.open ?? '--')}${!x.pending && x.current ? ` → ${esc(x.current)}` : ''}</b></div>${x.pending ? '<strong class="m5-state">placed</strong>' : `<strong class="${tone(x.profit)}">${money(x.profit)}</strong>`}</div>
      <div class="m5-det">${pair('S/L', esc(x.stopLoss ?? '-'))}${pair('T/P', esc(x.takeProfit ?? '-'))}${pair(x.pending ? 'Đặt lúc' : 'Mở lúc', esc(stamp(x.time)))}</div>
      <p class="m5-att">Lệnh này không đặt từ web nên web chỉ hiển thị. Hãy sửa hoặc đóng trong ứng dụng MT5.</p>`,
  };
}

// ===== đóng vị thế: chọn khối lượng, nút ghi rõ lãi hay lỗ
function closeSheetHtml() {
  const o = orderById(sheet.id);
  if (!o || o.status !== 'filled') { ui.toast(o && CLOSED.includes(o.status) ? `Vị thế đã đóng: ${money(o.profit)} ${o.currency}.` : 'Vị thế không còn mở.'); return null; }
  const c = connOf(o); const d = digitsOf(o);
  return {
    title: `Đóng vị thế #${o.ticket}`, sub: `${esc(typeOf(o))} ${lots(o.lot)} ${esc(symbolOf(o))} tại ${px(o.brokerEntry, d)}`,
    html: `${volumeRow(lots(sheet.lot ?? o.lot), c.lotStep || 0.01)}${quoteRow(c.bid, c.ask, d)}
      <div class="m5-two"><div class="m5-step sl"><span>SL</span><div class="ro"><b>${px(o.brokerSl, d)}</b></div></div><div class="m5-step tp"><span>TP</span><div class="ro"><b>${px(o.brokerTp, d)}</b></div></div></div>
      <p class="m5-att">Lệnh đóng theo giá thị trường của sàn, kết quả có thể khác số đang hiện.</p>
      <div class="tm-error" id="tm-error" role="alert"></div><button class="m5-main close" type="button" data-trade="do-close"></button>`,
    after: paintClose,
  };
}
function paintClose() {
  const o = orderById(sheet?.id); const btn = $('[data-trade="do-close"]');
  if (!o || !btn || sheet.busy) return;
  const c = connOf(o); const d = digitsOf(o);
  if ($('#m5-quote')) $('#m5-quote').outerHTML = quoteRow(c.bid, c.ask, d);
  const v = numIn('m5-lot'); const step = c.lotStep || 0.01; const left = o.lot - v;
  let err = '';
  if (!(v >= c.minLot - 1e-9) || v > o.lot + 1e-9 || Math.abs(v / step - Math.round(v / step)) > 1e-6) err = `Khối lượng từ ${c.minLot} đến ${lots(o.lot)}, theo bước ${step}.`;
  else if (left > 1e-9 && left < c.minLot - 1e-9) err = `Phần còn lại phải từ ${c.minLot} lot.`;
  setText('#tm-error', sheet.error || err);
  btn.disabled = Boolean(err);
  const part = Number.isFinite(o.profit) && v > 0 ? o.profit * v / o.lot : NaN;
  btn.textContent = err || !Number.isFinite(part) ? 'Đóng vị thế' : `${left > 1e-9 ? `Đóng ${lots(v)} lot` : 'Đóng'} với ${part >= 0 ? 'lãi' : 'lỗ'} ${money(part)}`;
}

// ===== sửa vị thế / lệnh chờ: nút Lưu chỉ sáng khi có thay đổi hợp lệ
function modifySheet() {
  const o = orderById(sheet.id);
  if (!o || !['placed', 'filled'].includes(o.status)) { ui.toast('Lệnh không còn mở.'); return null; }
  const c = connOf(o); const d = digitsOf(o); const pending = o.status === 'placed';
  return {
    title: `${pending ? 'Sửa lệnh' : 'Sửa vị thế'} #${o.ticket}`, sub: `${esc(typeOf(o))} ${lots(o.lot)} ${esc(symbolOf(o))} tại ${px(o.brokerEntry, d)}`,
    html: `${quoteRow(c.bid, c.ask, d)}
      ${pending ? stepper('m5-price', px(o.brokerEntry, d), 0.1, 'full', 'Giá vào') : ''}
      <div class="m5-two">${stepper('m5-sl2', px(o.brokerSl, d), 0.1, 'sl', 'SL')}${stepper('m5-tp2', px(o.brokerTp, d), 0.1, 'tp', 'TP')}</div>
      <p class="m5-att">SL không được làm lỗ quá ${esc(data.limits.maxRiskPercent)}% vốn. Lệnh từ web luôn cần cả SL và TP.</p>
      <div class="tm-error" id="tm-error" role="alert"></div><button class="m5-main" type="button" data-trade="do-modify" disabled>Lưu thay đổi</button>`,
    after: paintModify,
  };
}
function paintModify() {
  const o = orderById(sheet?.id); const btn = $('[data-trade="do-modify"]');
  if (!o || !btn || sheet.busy) return;
  const c = connOf(o); const d = digitsOf(o); const pending = o.status === 'placed';
  if ($('#m5-quote')) $('#m5-quote').outerHTML = quoteRow(c.bid, c.ask, d);
  const buy = o.direction === 'BUY'; const side = buy ? 1 : -1; const name = `${sideOf(o)}`;
  const price = pending ? numIn('m5-price') : o.brokerEntry; const sl = numIn('m5-sl2'); const tp = numIn('m5-tp2');
  const same = (a, b) => px(a, d) === px(b, d);
  const changed = !(same(price, o.brokerEntry) && same(sl, o.brokerSl) && same(tp, o.brokerTp));
  const market = pending ? price : (buy ? c.bid : c.ask); const ref = pending ? 'giá vào' : 'giá hiện tại';
  const cash = level => (level - price) * side * c.valuePerPrice * o.lot;
  const wrong = { price: false, sl: false, tp: false };
  let err = '';
  if (![price, sl, tp].every(v => v > 0)) { err = 'Các mức giá phải là số hợp lệ.'; wrong.price = !(price > 0); wrong.sl = !(sl > 0); wrong.tp = !(tp > 0); }
  else if (pending && (buy ? price >= c.ask : price <= c.bid)) { err = `Lệnh ${name} limit phải đặt ${buy ? 'thấp' : 'cao'} hơn giá hiện tại.`; wrong.price = true; }
  else if ((market - sl) * side <= 0) { err = `SL phải ${buy ? 'thấp' : 'cao'} hơn ${ref}.`; wrong.sl = true; }
  else if ((tp - market) * side <= 0) { err = `TP phải ${buy ? 'cao' : 'thấp'} hơn ${ref}.`; wrong.tp = true; }
  else if (-cash(sl) > c.equity * data.limits.maxRiskPercent / 100 * 1.01) { err = `SL này vượt giới hạn rủi ro ${data.limits.maxRiskPercent}% vốn.`; wrong.sl = true; }
  $('#m5-price')?.toggleAttribute('aria-invalid', wrong.price);
  $('#m5-sl2').toggleAttribute('aria-invalid', wrong.sl);
  $('#m5-tp2').toggleAttribute('aria-invalid', wrong.tp);
  const show = v => (Number.isFinite(v) ? `${v > 0 ? '+' : ''}${money(v)} ${c.currency}` : '');
  setText('#m5-sl2-note', show(cash(sl)), tone(cash(sl)));
  setText('#m5-tp2-note', show(cash(tp)), tone(cash(tp)));
  setText('#tm-error', changed ? err || sheet.error || '' : '');
  btn.disabled = !changed || Boolean(err);
}

// ===== menu "···": thao tác hàng loạt
function bulkSheet() {
  const has = k => data.orders.some(k);
  const pos = o => o.cloud && o.status === 'filled';
  return {
    title: 'Thao tác hàng loạt', sub: sheet.kind === 'orders' ? 'Lệnh chờ' : 'Vị thế',
    html: menu(sheet.kind === 'orders' ? [['bulk', 'Xoá tất cả lệnh chờ', '', 'data-kind="orders"']] : [
      has(pos) && ['bulk', 'Đóng tất cả vị thế', '', 'data-kind="positions"'],
      has(o => pos(o) && o.profit > 0) && ['bulk', 'Đóng các vị thế đang lãi', '', 'data-kind="profit"'],
      has(o => pos(o) && o.profit < 0) && ['bulk', 'Đóng các vị thế đang lỗ', '', 'data-kind="loss"'],
    ]) + '<p class="m5-att">Chỉ áp dụng cho lệnh đặt từ web.</p>',
  };
}

// ---------- trang MT5 ----------
const waiting = text => `<div class="mt-wait" role="status"><i class="mt-spin"></i><span>${text}</span></div>`;
const row = (k, v, cls = '') => `<div><span>${k}</span><b class="${cls}">${v}</b></div>`;

// Bước 1: chọn sàn. Bước 2: số tài khoản và mật khẩu.
function lockHtml() {
  return `<div class="m5-pad m5-lock"><svg class="ico" aria-hidden="true" viewBox="0 0 24 24"><rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg><h3>Trang MT5 đang khoá</h3><p class="m5-att">Nhập mã PIN 6 số để xem tài khoản và đặt lệnh trên thiết bị này.</p>
    ${pinInput('mt-pin', 'Mã PIN MT5')}<div class="tm-error" id="mt-pin-error" role="alert"></div>
    <button class="m5-main" type="button" data-trade="open-mt5">Mở khoá</button><button class="m5-link" type="button" data-trade="pin-forgot">Quên mã PIN?</button>
    ${data.stopped ? '' : '<button class="m5-link danger" type="button" data-trade="stop">Dừng khẩn cấp</button>'}</div>`;
}
function loginHtml() {
  const c = cloudConn();
  if (!c && !data.cloud.enabled) return '<div class="m5-pad"><h3>Kết nối tự động chưa mở</h3><p class="m5-att">Tính năng này chưa được bật trên máy chủ. Hãy liên hệ quản trị viên.</p></div>';
  const cancel = c ? `<button class="m5-link" type="button" data-trade="revoke" data-conn="${esc(c.id)}">Huỷ</button>` : '';
  const server = c ? `<b>${esc(c.requestedServer)}</b>` : '';
  if (c?.phase === 'creating') return `<div class="m5-pad">${waiting(`Đang mở MT5 và đăng nhập vào ${server}, thường dưới một phút.`)}${cancel}</div>`;
  if (c?.phase === 'connecting') return `<div class="m5-pad">${waiting(c.message ? esc(c.message) : `Đang vào ${server}, đang mở MT5 cho bạn.`)}${cancel}</div>`;
  if (c?.phase === 'waiting_login') {
    return `<div class="m5-pad"><h3>Đăng nhập trên trang MetaApi</h3><p class="m5-att">Nhập số tài khoản và mật khẩu giao dịch trên trang vừa mở, rồi quay lại đây.</p>
      ${data.cloud.link ? `<a class="m5-main" href="${esc(data.cloud.link)}" target="_blank" rel="noopener noreferrer">Mở trang đăng nhập</a>` : '<button class="m5-main" type="button" data-trade="get-link">Lấy trang đăng nhập</button>'}${waiting('Web tự nhận khi bạn đăng nhập xong.')}${cancel}</div>`;
  }
  const failed = c && ['failed', 'blocked'].includes(c.phase);
  const sug = failed ? data.cloud.suggestions || [] : [];
  const chosen = picked || (failed && !sug.length ? { server: c.requestedServer, broker: '' } : null);
  const error = failed ? `<div class="mt-warn err" role="alert">${esc(c.message)}</div>` : '';
  if (!chosen) {
    return `<div class="m5-bar"><span>Chọn sàn của bạn</span></div>${error}
      <div class="m5-search"><svg class="ico" aria-hidden="true" viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg><input id="mt-server" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="60" placeholder="Tìm sàn, ví dụ GTC" aria-label="Tìm sàn"></div>
      <div class="m5-brokers" id="mt-servers">${sug.length ? brokersHtml([{ broker: 'Có phải máy chủ này?', count: sug.length, groups: [{ name: '', servers: sug }] }], true) : ''}</div>`;
  }
  return `<div class="m5-bar"><button type="button" class="m5-back" data-trade="change-server" aria-label="Quay lại chọn sàn">‹</button><span>${esc(chosen.broker || chosen.server)}</span></div>${error}
    <h3 class="m5-h">Đăng nhập tài khoản đang có</h3>
    <div class="m5-form"><label><span>Số tài khoản</span><input id="mt-login" inputmode="numeric" autocomplete="off" maxlength="20" value="${esc(draftLogin || (failed ? c.account || '' : ''))}"></label>
      <label><span>Mật khẩu</span><input id="mt-pass" type="password" autocomplete="off" maxlength="100"><button type="button" data-trade="show-pass">Hiện</button></label>
      <button type="button" class="m5-pick" data-trade="change-server"><span>Máy chủ</span><b>${esc(chosen.server)}</b><i aria-hidden="true">⌄</i></button></div>
    <div class="m5-pad"><button class="m5-link" type="button" data-trade="forgot">Quên mật khẩu?</button>
      <button class="m5-main" type="button" data-trade="connect" disabled>Đăng nhập</button>
      ${refBox('Tín hiệu và công cụ trên web không phải lời khuyên đầu tư. Bạn tự chịu trách nhiệm về lệnh của mình.')}
      <p class="m5-att">Dùng được tài khoản demo và tài khoản thật. Mới dùng lần đầu, bạn nên thử bằng demo. Mật khẩu được mã hoá và lưu trên máy chạy MT5 của X Capital để giữ kết nối cho bạn, xoá ngay khi bạn ngắt kết nối.</p></div>`;
}
const pickBtn = (s, broker) => `<button type="button" data-trade="pick-server" data-server="${esc(s)}" data-broker="${esc(broker)}">${esc(s)}${/demo|trial/i.test(s) ? '<i class="m5-demo">Demo</i>' : ''}</button>`;
// Sàn → công ty con → máy chủ. Nhiều máy chủ thì gập lại, chạm để mở, khỏi phải cuộn qua hàng trăm dòng.
function brokersHtml(list, open) {
  return list.map(({ broker, count, groups }) => {
    const buttons = g => g.servers.map(s => pickBtn(s, broker)).join('');
    const inner = groups.length === 1 || count <= 12 ? groups.map(buttons).join('')
      : groups.map(g => `<details class="m5-unit"${open && count <= 40 ? ' open' : ''}><summary><b>${esc(g.name)}</b><span>${g.servers.length}</span></summary>${buttons(g)}</details>`).join('');
    return count > 4 ? `<details class="m5-broker"${open ? ' open' : ''}><summary><b>${esc(broker)}</b><span>${count} máy chủ</span></summary>${inner}</details>`
      : `<div class="m5-broker"><b>${esc(broker)}</b>${inner}</div>`;
  }).join('');
}
const checkLoginForm = () => { const b = $('[data-trade="connect"]'); if (b) b.disabled = !(/^\d{3,20}$/.test($('#mt-login').value.trim()) && $('#mt-pass').value); };

// ----- tab Giao dịch
function liveHtml() {
  const c = mainConn();
  const open = data.orders.filter(o => OPEN.includes(o.status));
  const ext = cloudConn()?.external || [];
  const pos = open.filter(o => o.status === 'filled'); const pend = open.filter(o => o.status !== 'filled');
  const line = o => {
    const d = digitsOf(o); const run = o.status === 'filled';
    return `<button type="button" class="m5-item${o.status === 'checking' ? ' wait' : ''}" data-trade="detail" data-order="${esc(o.id)}"><span class="a"><b>${esc(symbolOf(o))},</b> <i class="${o.direction === 'BUY' ? 'm5-buy' : 'm5-sell'}">${typeOf(o)}${run ? ` ${lots(o.lot)}` : ''}</i></span>
      <span class="b">${run ? `${px(o.brokerEntry || o.entry, d)}${o.currentPrice ? ` → ${px(o.currentPrice, d)}` : ''}` : `${lots(o.lot)} / 0.00 tại ${px(o.brokerEntry || o.entry, d)}`}</span>
      ${run && Number.isFinite(o.profit) ? `<strong class="${tone(o.profit)}">${money(o.profit)}</strong>` : `<strong class="m5-state">${esc(STATUS[o.status])}</strong>`}</button>`;
  };
  const other = x => `<button type="button" class="m5-item" data-trade="outside" data-ticket="${esc(x.ticket)}"><span class="a"><b>${esc(x.symbol)},</b> <i class="${x.type.startsWith('buy') ? 'm5-buy' : 'm5-sell'}">${esc(x.type)}${x.pending ? '' : ` ${lots(x.lot)}`}</i></span>
      <span class="b">${x.pending ? `${lots(x.lot)} / 0.00 tại ${esc(x.open)}` : `${esc(x.open)}${x.current ? ` → ${esc(x.current)}` : ''}`}</span>${x.pending ? '<strong class="m5-state">placed</strong>' : `<strong class="${tone(x.profit)}">${money(x.profit)}</strong>`}</button>`;
  const section = (title, kind, mine, others) => (mine.length + others.length ? `<div class="m5-sec"><span>${title}</span>${c && !c.blockedWhy && mine.some(o => canTrade(o)) ? `<button type="button" data-trade="to-bulk" data-kind="${kind}" aria-label="Thao tác hàng loạt">···</button>` : ''}</div>${mine.map(line).join('')}${others.map(other).join('')}` : '');
  const rows = c ? `<div class="m5-sum">${row('Số dư:', money(c.balance))}${row('Vốn:', money(c.equity))}${c.type === 'cloud' ? `${row('Ký quỹ:', money(c.margin))}${row('Ký quỹ còn lại:', money(c.freeMargin))}${c.margin > 0 ? row('Mức ký quỹ (%):', money(c.marginLevel), c.marginLevel < 100 ? 'm5-sell' : '') : ''}` : ''}</div>` : '';
  return `${rows}${c?.trouble ? `<div class="mt-warn">${esc(c.message)}</div>` : ''}${c?.blockedWhy ? `<div class="mt-warn">${esc(c.blockedWhy)}</div>` : ''}${data.stopped ? '<div class="mt-warn err">Đang dừng khẩn cấp: web không nhận lệnh mới. Mở lại ở tab Tài khoản.</div>' : ''}
    ${section('Vị thế', 'positions', pos, ext.filter(x => !x.pending))}${section('Lệnh', 'orders', pend, ext.filter(x => x.pending))}
    ${open.length + ext.length ? '' : '<div class="m5-empty">Chưa có vị thế hay lệnh chờ.<br>Bấm dấu + để đặt lệnh theo tín hiệu mới nhất.</div>'}`;
}

// ----- tab Lịch sử
const dayStart = back => { const t = new Date(Date.now() + 7 * 3600000); return Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() - back) - 7 * 3600000; };
const PERIODS = { day: ['Hôm nay', () => dayStart(0)], week: ['7 ngày', () => dayStart(6)], month: ['30 ngày', () => dayStart(29)], all: ['Tất cả', () => 0] };
function historyHtml() {
  const from = PERIODS[period][1]();
  const at = o => Date.parse(o.closedAt || o.updatedAt || o.createdAt);
  const list = data.orders.filter(o => at(o) >= from && (historyKind === 'positions' ? CLOSED.includes(o.status) : !OPEN.includes(o.status)));
  const total = k => list.reduce((s, o) => s + (Number(o[k]) || 0), 0);
  const head = `<div class="m5-seg" role="group" aria-label="Kiểu xem"><button type="button" data-trade="hist" data-kind="positions" aria-pressed="${historyKind === 'positions'}">Vị thế</button><button type="button" data-trade="hist" data-kind="orders" aria-pressed="${historyKind === 'orders'}">Lệnh</button></div>
    <div class="m5-periods">${Object.entries(PERIODS).map(([k, [label]]) => `<button type="button" data-trade="period" data-period="${k}" aria-pressed="${period === k}">${label}</button>`).join('')}</div>`;
  const items = list.map(o => {
    const d = digitsOf(o); const done = CLOSED.includes(o.status);
    const mark = o.status === 'closed_tp' ? ' tp' : o.status === 'closed_sl' ? ' sl' : '';
    return `<button type="button" class="m5-item${mark}" data-trade="detail" data-order="${esc(o.id)}"><span class="a"><b>${esc(symbolOf(o))},</b> <i class="${o.direction === 'BUY' ? 'm5-buy' : 'm5-sell'}">${historyKind === 'orders' && o.pending ? `${sideOf(o)} limit` : `${sideOf(o)} ${lots(o.lot)}`}</i></span><span class="t">${esc(stamp(at(o)))}</span>
      <span class="b">${historyKind === 'orders' ? `${lots(o.lot)} tại ${px(o.brokerEntry || o.entry, d)}` : `${px(o.brokerEntry || o.entry, d)} → ${px(o.closePrice, d)}`}</span><strong class="${historyKind === 'orders' ? 'm5-state' : tone(o.profit)}">${historyKind === 'orders' ? (done ? 'filled' : esc(STATUS[o.status])) : money(o.profit)}</strong></button>`;
  }).join('');
  const sum = historyKind === 'positions' && list.length ? `<div class="m5-sum">${row('Lãi/lỗ:', money(total('profit') - total('swap') - total('commission')), '')}${row('Swap:', money(total('swap')))}${row('Phí:', money(total('commission')))}${row('Tổng:', money(total('profit')), tone(total('profit')))}</div>` : '';
  return `${head}${sum}${items || '<div class="m5-empty">Không có lệnh nào trong khoảng này.</div>'}<p class="m5-att m5-pad">Chỉ gồm lệnh đặt từ web. Lịch sử đầy đủ nằm trong ứng dụng MT5.</p>`;
}

// ----- tab Tài khoản
function accountHtml() {
  const c = mainConn(); const left = unlockedLeft();
  const set = [
    left ? ['lock', 'Khoá trang MT5 ngay', `đang mở tới ${clock(data.unlockedUntil).slice(0, 5)}`] : data.pinSet ? ['unlock', 'Quyền giao dịch', 'đang khoá'] : null,
    data.pinSet && ['pin-change', 'Đổi mã PIN'], data.pinSet && ['pin-forgot', 'Quên mã PIN'],
    ['risk-info', 'Cảnh báo rủi ro và miễn trừ trách nhiệm'],
    data.stopped ? ['resume', 'Cho đặt lệnh lại', 'đang dừng'] : ['stop', 'Dừng khẩn cấp', '', 'danger'],
    c?.type === 'cloud' && ['revoke', 'Ngắt kết nối tài khoản', '', 'danger', `data-conn="${esc(c.id)}"`],
  ].filter(Boolean);
  const list = (k, v) => `<div class="m5-row"><span>${k}</span><b>${v}</b></div>`;
  return `${c ? `<div class="m5-card">${kindChip(c)}<h3>${esc(c.name || c.account)}</h3><p>${esc(c.broker)}</p><p class="dim">${esc(c.account)} — ${esc(c.server)}${c.type === 'cloud' ? `, ${c.hedging ? 'Hedge' : 'Netting'}` : ', qua EA'}</p><strong>${money(c.balance)} <small>${esc(c.currency || '')}</small></strong></div>
    <div class="m5-list">${list('Công ty', esc(c.broker))}${list('Số tài khoản', esc(c.account))}${list('Máy chủ', esc(c.server))}${c.leverage ? list('Đòn bẩy', `1:${esc(c.leverage)}`) : ''}${list('Mã vàng', esc(c.symbol || '--'))}${list('Quyền', c.blockedWhy ? 'Chỉ xem' : 'Được giao dịch')}</div>` : ''}
    <div class="m5-list">${set.map(([act, label, note = '', cls = '', attrs = '']) => (act ? `<button type="button" class="m5-row ${cls}" data-trade="${act}" ${attrs}><span>${label}</span><b>${esc(note)}</b><i aria-hidden="true">›</i></button>` : `<div class="m5-row"><span>${label}</span><b>${esc(note)}</b></div>`)).join('')}</div>
    <div class="m5-list">${list('Rủi ro tối đa mỗi lệnh', `${esc(data.limits.maxRiskPercent)}% vốn`)}${list('Số lệnh tối đa mỗi ngày', esc(data.limits.maxOrdersPerDay))}${list('Lỗ tối đa trong ngày', `${esc(data.cloud.limits.maxDailyLossPercent)}%`)}</div>`;
}

let feedOf = { id: '', at: 0, data: null };
async function renderChart() {
  const c = mainConn(); const box = $('#mt-chart');
  if (!c || !box?.offsetParent) return;
  setHtml($('#mt-chart-tools'), `<b>${esc(c.symbol || 'Vàng')}</b>${c.type === 'cloud' ? FRAMES.map(([k, label]) => `<button type="button" data-trade="frame" data-frame="${k}" aria-pressed="${frame === k}">${label}</button>`).join('') : '<span>M5</span>'}`);
  const id = `${c.id}|${frame}`;
  if (feedOf.id !== id || Date.now() - feedOf.at > (feedOf.data?.candles.length ? 30000 : 4000)) {
    feedOf = { id, at: Date.now(), data: feedOf.id === id ? feedOf.data : null };
    try { const got = await getJson(`/api/trade/candles?connectionId=${encodeURIComponent(c.id)}&tf=${frame}`); if (feedOf.id === id) feedOf.data = got; } catch { /* giữ nến cũ */ }
    if (feedOf.id !== id) return; // khách đã đổi khung trong lúc chờ
  }
  const feed = feedOf.data;
  if (!feed) return;
  $('#mt-chart-empty').hidden = Boolean(feed.candles.length);
  if (!feed.candles.length || !box.offsetParent) return;
  const levels = data.orders.filter(o => o.connectionId === c.id && ['placed', 'filled'].includes(o.status)).flatMap(o => {
    const entry = o.brokerEntry || o.entry; const sl = o.brokerSl || o.stopLoss; const tp = o.brokerTp || o.takeProfit; const side = o.direction === 'BUY' ? 1 : -1;
    const cash = v => (c.valuePerPrice ? `, ${v > entry === side > 0 ? '+' : '−'}${money(Math.abs(v - entry) * c.valuePerPrice * o.lot)}` : '');
    return [
      { price: entry, kind: sideOf(o), title: `${typeOf(o).toUpperCase()} ${lots(o.lot)}${o.status === 'filled' && Number.isFinite(o.profit) ? `, ${money(o.profit)}` : ''}` },
      { price: sl, kind: 'sl', title: `SL${cash(sl)}` }, { price: tp, kind: 'tp', title: `TP${cash(tp)}` },
    ];
  });
  chart ??= createMt5Chart(box);
  chart.draw({ id: `${c.id}|${frame}`, digits: feed.digits ?? 2, candles: feed.candles, levels }).catch(err => { $('#mt-chart-empty').hidden = false; $('#mt-chart-empty').textContent = err.message; });
}

const wide = () => window.matchMedia('(min-width: 1180px)').matches;
function renderView() {
  if (MT5_SOON) return;
  if (sheet) { if (sheet.type === 'order') paintPreview(); else if (['close', 'modify'].includes(sheet.type)) { const o = orderById(sheet.id); if (!o || !OPEN.includes(o.status)) drawSheet(); else (sheet.type === 'close' ? paintClose : paintModify)(); } else drawSheet(); }
  if (!viewOpen() || !data) return;
  const c = mainConn(); const cloud = cloudConn();
  const connected = Boolean(c) || cloud?.phase === 'sleeping';
  if (tab === 'chart' && wide()) tab = 'live';
  const app = $('#m5');
  app.classList.toggle('off', !connected);
  // chưa đăng nhập thì chỉ có màn đăng nhập, như MT5
  $('#mt-login-view').hidden = connected && cloud?.phase === 'ready' || (Boolean(c) && !cloud);
  if (!$('#mt-login-view').hidden) {
    if (data.locked) { setHtml($('#mt-login-view'), lockHtml()); loginDrawn = 'locked'; }
    else if (cloud?.phase === 'sleeping') setHtml($('#mt-login-view'), `<div class="m5-pad">${waiting(esc(cloud.message))}</div>`);
    else {
      // đổi bước (đang nối → lỗi) thì phải vẽ lại dù ô mật khẩu đang được chọn, nếu không khách không thấy câu báo lỗi
      const now = `mo|${picked?.server || ''}|${cloud?.id || ''}|${cloud?.phase || ''}|${cloud?.message || ''}`;
      setHtml($('#mt-login-view'), loginHtml(), now !== loginDrawn);
      loginDrawn = now;
      checkLoginForm();
    }
  }
  const float = c ? c.equity - c.balance : 0;
  app.classList.toggle('simulated', Boolean(data.cloud.simulated));
  setHtml($('#mt-head'), c ? `<div><small>${c.demo ? 'Demo' : '<i class="m5-real">Tiền thật</i>'} · ${esc(c.account)} · ${esc(c.broker)}</small><b class="${tone(Math.round(float * 100))}">${money(float)} ${esc(c.currency || '')}</b></div>
    <button type="button" class="m5-time" data-trade="reload" aria-label="Cập nhật lại"><i class="mt-dot ${c.online && !c.trouble && !offline() ? 'on' : ''}"></i>${offline() ? 'mất mạng' : clock(updatedAt)}</button><button type="button" class="m5-plus" data-trade="new" aria-label="Đặt lệnh mới">+</button>` : '');
  document.querySelectorAll('#m5 [data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  document.querySelectorAll('#m5 [data-m5]').forEach(p => p.classList.toggle('on', p.dataset.m5 === tab));
  if (connected) {
    setHtml($('[data-m5="live"]'), liveHtml());
    setHtml($('[data-m5="history"]'), historyHtml());
    setHtml($('[data-m5="account"]'), accountHtml());
    if (tab === 'chart' || wide()) renderChart();
  }
}

async function loadServers() {
  const value = () => $('#mt-server')?.value.trim() || '';
  const q = value(); const box = $('#mt-servers');
  if (!box) return;
  if (q.length < 2) { box.innerHTML = ''; return; } // chưa gõ thì chỉ có ô tìm kiếm
  let out;
  try { out = await getJson(`/api/trade/cloud/servers?q=${encodeURIComponent(q)}`); } catch { out = { brokers: [] }; }
  if (value() !== q || !$('#mt-servers')) return;
  const has = out.brokers.some(b => b.groups.flatMap(g => g.servers).some(s => s.toLowerCase() === q.toLowerCase()));
  const extra = out.found > out.brokers.length ? `<p class="m5-att m5-count">Còn ${out.found - out.brokers.length} sàn nữa. Gõ thêm chữ để thu hẹp.</p>` : '';
  $('#mt-servers').innerHTML = `${brokersHtml(out.brokers, out.brokers.length <= 2)}${extra}${q.length > 2 && !has && (!out.brokers.length || q.includes('-')) ? `<div class="m5-broker"><b>${out.brokers.length ? 'Không thấy máy chủ của bạn?' : 'Không tìm thấy trong danh sách'}</b><span class="m5-att">Mở MT5, xem tên máy chủ cạnh số tài khoản rồi gõ đúng từng chữ.</span><button type="button" data-trade="pick-server" data-server="${esc(q)}" data-broker="">Dùng đúng tên “${esc(q)}”</button></div>` : ''}`;
}
function searchServers() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadServers, 300);
}

// ---------- thao tác ----------
async function connect(direct) {
  const c = cloudConn();
  const target = picked || { server: c?.requestedServer || '', broker: '' };
  const login = $('#mt-login').value.trim(); const password = $('#mt-pass').value;
  draftLogin = login;
  if (!(await needConsent()) || !(await needPin())) return;
  if (c) await postJson('/api/trade/revoke', { connectionId: c.id });
  picked = target;
  await postJson('/api/trade/cloud/connect', { ...target, ...(direct ? { login, password } : {}) });
  if ($('#mt-pass')) $('#mt-pass').value = '';
}
async function sendSheet(btn, label, path, body, done) {
  if (!(await needPin()) || !sheet) return;
  const mine = sheet;
  mine.busy = true; mine.error = ''; btn.disabled = true; btn.textContent = label;
  try {
    await postJson(path, body);
    if (sheet === mine) closeSheet();
    ui.toast(done);
  } catch (err) {
    const why = err.answered ? err.message : 'Mất mạng khi gửi. Hãy xem lại lệnh ở tab Giao dịch trước khi thử lại.';
    mine.busy = false; mine.error = why;
    if (sheet === mine) { btn.textContent = mine.type === 'modify' ? 'Lưu thay đổi' : 'Đóng vị thế'; if (mine.type === 'modify') paintModify(); else paintClose(); setText('#tm-error', why); }
  }
  await refreshTrade();
}

const ACTIONS = {
  open: el => openOrder(el.dataset.signal),
  close: () => closeSheet(),
  'dialog-ok': el => dialogOk(el),
  'dialog-cancel': () => closeDialog(false),
  submit: () => submitOrder(),
  retry: () => { sheet.result = null; drawSheet(true); loadPreview(); },
  'to-trade': () => { closeSheet(); tab = 'live'; ui.go('mt5'); refreshTrade(); },
  tab: el => { tab = el.dataset.tab; renderView(); $('#m5').scrollIntoView({ block: 'nearest' }); },
  hist: el => { historyKind = el.dataset.kind; renderView(); },
  period: el => { period = el.dataset.period; renderView(); },
  frame: el => { frame = el.dataset.frame; renderChart(); },
  detail: el => openSheet({ type: 'detail', id: el.dataset.order }),
  outside: el => openSheet({ type: 'outside', ticket: el.dataset.ticket }),
  'to-close': el => openSheet({ type: 'close', id: el.dataset.order }),
  'to-modify': el => openSheet({ type: 'modify', id: el.dataset.order }),
  'to-bulk': el => openSheet({ type: 'bulk', kind: el.dataset.kind }),
  'to-chart': () => { closeSheet(); tab = 'chart'; ui.go('mt5'); renderView(); },
  reload: () => syncNow(),
  risk: el => { sheet.risk = Number(el.dataset.risk); sheet.lot = null; loadPreview(1); paintPreview(); },
  tp: el => { sheet.tp = el.dataset.tp; loadPreview(1); paintPreview(); },
  again: async el => {
    const mine = sheet; const p = mine.preview; const d = p.duplicate;
    if (!el.checked) { mine.again = 0; paintPreview(); return; }
    el.checked = false; // chỉ được tích khi khách đồng ý trong bảng nhắc
    const sum = d.open ? `<p>Rủi ro sẽ cộng dồn: nếu tất cả cùng chạm SL, bạn có thể mất khoảng <b>${money(d.lossAtSl + p.lossAtSl)} ${esc(p.currency)}</b>.</p>` : '';
    const ok = ask({ title: 'Đặt thêm lệnh cùng tín hiệu?', ok: 'Đồng ý, đặt thêm', cancel: 'Không', html: `<p>${dupText(d)} Bạn có muốn đặt thêm một lệnh nữa không?</p>${sum}` });
    $('[data-trade="dialog-cancel"]').focus();
    if (await ok && sheet === mine) mine.again = d.count;
    if (sheet === mine) paintPreview();
  },
  step: el => {
    const box = $(`#${el.dataset.for}`); const by = Number(el.dataset.by);
    box.value = Math.max(0, (Number(String(box.value).replace(',', '.')) || 0) + by).toFixed(2);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  },
  new: () => {
    const c = mainConn();
    if (c?.blockedWhy) { ask({ title: 'Chưa đặt được lệnh', ok: 'Đã hiểu', cancel: '', html: `<p>${esc(c.blockedWhy)}</p>` }); return undefined; }
    const s = ui.latestSignal(); const why = s ? signalBlock(s) : 'Chưa có tín hiệu nào';
    if (!why) return openOrder(s.tradeSignalId);
    return ask({ title: 'Cần tín hiệu trước', ok: 'Đi phân tích', html: `<p>Web đặt lệnh theo mức giá của tín hiệu. ${esc(why)}. Hãy quét phân tích vàng rồi bấm "Trade ngay".</p>` }).then(ok => { if (ok) ui.go('chart'); });
  },
  'do-close': async el => {
    const o = orderById(sheet.id); const v = numIn('m5-lot');
    await sendSheet(el, 'Đang gửi tới sàn...', '/api/trade/orders/close', { orderId: o.id, ...(v < o.lot - 1e-9 ? { volume: v } : {}) }, 'Đã gửi lệnh đóng tới sàn.');
  },
  'do-modify': async el => {
    await sendSheet(el, 'Đang gửi tới sàn...', '/api/trade/orders/modify', { orderId: sheet.id, stopLoss: numIn('m5-sl2'), takeProfit: numIn('m5-tp2'), ...($('#m5-price') ? { price: numIn('m5-price') } : {}) }, 'Đã sửa lệnh.');
  },
  delete: async el => {
    const o = orderById(el.dataset.order);
    if (!(await ask({ title: 'Xoá lệnh', ok: 'Xoá', danger: true, html: `<p>Xoá lệnh ${esc(describe(o))} tại ${px(o.brokerEntry, digitsOf(o))}?</p>` })) || !(await needPin())) return;
    await postJson('/api/trade/orders/close', { orderId: o.id });
    closeSheet(); ui.toast('Đã xoá lệnh chờ.');
  },
  bulk: async el => {
    const { kind } = el.dataset;
    if (!(await ask({ title: el.textContent, ok: 'Thực hiện', danger: true, html: '<p>Web gửi lần lượt từng lệnh tới sàn theo giá thị trường. Thao tác này không hoàn lại được.</p>' })) || !(await needPin())) return;
    const out = await postJson('/api/trade/orders/bulk', { kind });
    closeSheet(); ui.toast(out.failed ? `Xong ${out.done} lệnh, còn ${out.failed} lệnh chưa được. Hãy thử lại.` : `Đã xử lý ${out.done} lệnh.`, Boolean(out.failed));
  },
  'pick-server': el => { picked = { server: el.dataset.server, broker: el.dataset.broker === 'Có phải máy chủ này?' ? '' : el.dataset.broker }; el.blur(); document.activeElement?.blur(); renderView(); $('#mt-login')?.focus(); },
  'change-server': async () => {
    draftLogin = $('#mt-login')?.value.trim() || draftLogin; picked = null;
    const c = cloudConn();
    if (c) { await postJson('/api/trade/revoke', { connectionId: c.id }); await refreshTrade(); }
    renderView(); $('#mt-server')?.focus();
  },
  'show-pass': el => { const box = $('#mt-pass'); box.type = box.type === 'password' ? 'text' : 'password'; el.textContent = box.type === 'password' ? 'Hiện' : 'Ẩn'; },
  forgot: () => ask({ title: 'Quên mật khẩu MT5', ok: 'Đã hiểu', cancel: '', html: '<p>Mật khẩu MT5 do sàn cấp. Hãy đặt lại trong trang khách hàng của sàn hoặc liên hệ hỗ trợ của sàn. X Capital không đặt lại được mật khẩu này.</p>' }),
  connect: () => connect(true),
  'get-link': async () => { data.cloud.link = (await postJson('/api/trade/cloud/link', { connectionId: cloudConn().id })).link; },
  unlock: () => needPin(),
  'open-mt5': async el => {
    const box = $('#mt-pin'); setText('#mt-pin-error', '');
    if (!/^\d{6}$/.test(box.value)) { setText('#mt-pin-error', 'Mã PIN gồm 6 chữ số.'); box.focus(); return; }
    el.disabled = true;
    try { await postJson('/api/trade/unlock', { pin: box.value }); box.blur(); } catch (err) { box.value = ''; setText('#mt-pin-error', err.answered ? err.message : 'Mất kết nối tới máy chủ. Thử lại.'); el.disabled = false; box.focus(); return; }
    await refreshTrade();
  },
  lock: async () => { await postJson('/api/trade/lock', {}); ui.toast('Đã khoá trang MT5 trên mọi thiết bị.'); },
  'risk-info': () => ask({ title: 'Miễn trừ trách nhiệm', ok: 'Đã hiểu', cancel: '', html: TERMS_HTML + RISK_HTML }),
  resume: async () => { if (await needPin()) await postJson('/api/trade/resume', {}); },
  stop: async () => {
    if (!(await ask({ title: 'Dừng khẩn cấp', ok: 'Dừng ngay', danger: true, html: '<p>Xoá mọi lệnh chờ và chặn lệnh mới. Vị thế đang chạy vẫn giữ nguyên với SL và TP đã đặt.</p>' }))) return;
    const out = await postJson('/api/trade/stop', {});
    ui.toast(out.notCancelled ? `Đã chặn lệnh mới. Còn ${out.notCancelled} lệnh chờ chưa xoá được, web đang thử tiếp.` : 'Đã dừng khẩn cấp.', Boolean(out.notCancelled));
  },
  revoke: async el => {
    const { conn } = el.dataset; const c = data.connections.find(x => x.id === conn); const cloud = c?.type === 'cloud';
    const active = !cloud || ['ready', 'sleeping'].includes(c.phase);
    if (active && !(await ask({ title: 'Ngắt kết nối tài khoản', ok: 'Ngắt kết nối', danger: true, html: `<p>${cloud ? 'Web đóng MT5 của tài khoản này, xoá mật khẩu đã lưu và xoá các lệnh chờ. Vị thế đang chạy vẫn ở trên sàn với SL và TP đã đặt, bạn tự quản lý trong MT5.' : 'EA trên máy đó sẽ không dùng được nữa.'}</p>` }))) return;
    const out = await postJson('/api/trade/revoke', { connectionId: conn });
    picked = null;
    if (out.notCancelled) ui.toast(`Đã ngắt. Còn ${out.notCancelled} lệnh chờ chưa xoá được, hãy xoá trong MT5.`, true);
    else if (active) ui.toast('Đã ngắt kết nối MT5.');
  },
  'pin-change': async () => {
    const ok = await ask({
      title: 'Đổi mã PIN', ok: 'Đổi mã PIN',
      html: `${pinInput('tm-pin0', 'Mã PIN hiện tại')}${pinInput('tm-pin1', 'Mã PIN mới')}${pinInput('tm-pin2', 'Nhập lại mã PIN mới')}`,
      run: async () => {
        if ($('#tm-pin1').value !== $('#tm-pin2').value) throw new Error('Hai lần nhập mã mới chưa giống nhau.');
        await postJson('/api/trade/pin/change', { oldPin: $('#tm-pin0').value, pin: $('#tm-pin1').value });
      },
    });
    if (ok) ui.toast('Đã đổi mã PIN.');
  },
  'pin-forgot': async () => {
    if (!(await ask({ title: 'Quên mã PIN', ok: 'Ngắt và xoá PIN', danger: true, html: '<p>Để an toàn, web sẽ ngắt mọi kết nối MT5 rồi xoá mã PIN. Sau đó bạn đăng nhập lại và tạo mã mới. Vị thế đang chạy không bị đóng.</p>' }))) return;
    await postJson('/api/trade/pin/reset', {});
    ui.toast('Đã xoá mã PIN. Hãy đăng nhập lại MT5.');
  },
};
// các thao tác chỉ đổi giao diện, không cần tải lại trạng thái
const LOCAL = new Set(['open-mt5', 'again', 'risk-info', 'open', 'close', 'dialog-ok', 'dialog-cancel', 'submit', 'retry', 'to-trade', 'tab', 'hist', 'period', 'frame', 'detail', 'outside', 'to-close', 'to-modify', 'to-bulk', 'to-chart', 'risk', 'tp', 'step', 'new', 'do-close', 'do-modify', 'pick-server', 'show-pass', 'forgot', 'reload', 'change-server']);
const SLOW = new Set(['connect', 'get-link', 'change-server']);

async function act(name, el) {
  if (MT5_SOON && !SOON_ALLOWED.has(name)) return;
  const slow = SLOW.has(name);
  if (slow) el.disabled = true;
  try { await ACTIONS[name]?.(el); } catch (err) { ui.toast(err.answered || err.message.length > 40 ? err.message : 'Mất kết nối tới máy chủ. Hãy kiểm tra mạng rồi thử lại.', true); } finally { if (slow && el.isConnected) el.disabled = false; }
  if (!LOCAL.has(name)) await refreshTrade();
}

export function initTrade(helpers) {
  ui = helpers;
  $('[data-view-panel="mt5"]').classList.toggle('soon', MT5_SOON);
  $('#m5').inert = MT5_SOON; // nằm dưới lớp màn thì không bấm hay Tab tới được
  document.addEventListener('click', event => {
    if (event.target.id === 'trade-modal' && !sheet?.busy) { closeSheet(); return; }
    const el = event.target.closest('[data-trade]');
    if (el && !el.disabled) act(el.dataset.trade, el);
  });
  document.addEventListener('input', event => {
    const { id } = event.target;
    if (id === 'mt-server') searchServers();
    if (id === 'mt-login' || id === 'mt-pass') checkLoginForm();
    if (!sheet) return;
    sheet.error = '';
    if (sheet.type === 'order') {
      if (id === 'm5-lot') sheet.lot = numIn('m5-lot');
      if (id === 'm5-tp') sheet.tp = 'custom';
      if (id === 'm5-lot' || id === 'm5-tp') { loadPreview(300); paintPreview(); }
    } else if (sheet.type === 'close') { sheet.lot = numIn('m5-lot'); paintClose(); } else if (sheet.type === 'modify') paintModify();
  });
  document.addEventListener('change', event => {
    if (event.target.id === 'm5-conn' && sheet) { sheet.connectionId = event.target.value; sheet.preview = null; drawSheet(true); loadPreview(); }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') { if (dialog) { if (!dialog.must) closeDialog(false); } else if (sheet && !sheet.busy) closeSheet(); }
    if (event.key !== 'Enter' || !event.target.matches?.('input')) return;
    if (dialog) $('[data-trade="dialog-ok"]').click();
    else if (event.target.id === 'mt-pin') $('[data-trade="open-mt5"]').click();
    else if (['mt-login', 'mt-pass'].includes(event.target.id)) $('[data-trade="connect"]').click();
  });
  // quay lại từ trang đăng nhập MT5: cập nhật ngay
  document.addEventListener('visibilitychange', () => { if (!document.hidden && viewOpen()) refreshTrade(); });
  refreshTrade();
  // trạng thái lệnh cập nhật khi đang xem trang MT5
  setInterval(() => { if (!document.hidden && viewOpen() && !dialog) refreshTrade(); }, 4000);
}
