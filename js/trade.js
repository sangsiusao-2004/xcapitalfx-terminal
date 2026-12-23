// Nút "Trade ngay", bảng xác nhận đặt lệnh và trang "Kết nối MT5".
import { getJson, postJson } from './request/apiClient.js';
import { CONFIG } from './config.js';

const STATUS_TEXT = {
  queued: ['Chờ MT5 nhận', 'wait'], checking: ['Đang kiểm tra với sàn', 'wait'], detached: ['Ngừng theo dõi', 'muted'], sent: ['Đã gửi tới MT5', 'wait'], placed: ['Đã đặt, chờ khớp', 'live'], filled: ['Đang chạy', 'live'],
  closed_tp: ['Chạm TP', 'win'], closed_sl: ['Chạm SL', 'loss'], closed: ['Đã đóng', 'muted'],
  rejected: ['MT5 từ chối', 'loss'], failed: ['Sàn từ chối', 'loss'], cancelled: ['Đã huỷ', 'muted'], expired: ['Hết hạn', 'muted'],
};

let ui;               // { esc, toast, price, findSignal }
let data = null;      // bản trạng thái mới nhất từ máy chủ
let modal = null;     // { signalId }
let previewTimer = null;
let chartConn = '';
let dialog = null;    // hộp hỏi PIN hoặc xác nhận đang mở
let picked = { server: '', broker: '' };
let searchTimer = null;
let hintedPhase = '';
let tab = 'live';
let draft = { login: '', server: '' }; // giữ lại chữ đã gõ khi đăng nhập lỗi (không giữ mật khẩu)

const $ = sel => document.querySelector(sel);
const unlockedLeft = () => Math.max(0, (data?.unlockedUntil || 0) - Date.now());
const timeText = ms => new Date(ms).toLocaleString('vi-VN', { hour12: false, timeZone: 'Asia/Ho_Chi_Minh' });

const viewOpen = () => Boolean($('[data-view-panel="mt5"]')?.classList.contains('active'));
const cloudConn = () => data?.connections.find(c => c.type === 'cloud');

export async function refreshTrade() {
  const first = !data;
  const watch = viewOpen() || modal ? '?watch=1' : '';
  try { data = await getJson(`/api/trade/status${watch}`); } catch { return; }
  if (first) ui.onData();
  const phase = cloudConn()?.phase || '';
  if (phase === 'ready' && hintedPhase === 'connecting') ui.toast('Đã kết nối tài khoản MT5.');
  hintedPhase = phase;
  renderView();
}

// Chỉ vẽ lại khi nội dung đổi, và không vẽ đè lên ô đang gõ.
const drawn = new WeakMap();
function setHtml(sel, html) {
  const el = $(sel);
  if (!el || drawn.get(el) === html) return;
  const active = document.activeElement;
  if (el.contains(active) && active.matches('input, select')) return;
  drawn.set(el, html);
  el.innerHTML = html;
}

// ---------- hộp hỏi PIN / xác nhận (dùng chung khung với bảng đặt lệnh) ----------
function openDialog({ title, html, ok, danger, run }) {
  closeModal();
  return new Promise(resolve => {
    dialog = { resolve, run };
    $('#trade-modal-title').textContent = title;
    $('#trade-modal-body').innerHTML = `${html}<div class="tm-error" id="tm-error" role="alert"></div>
      <button class="mt-go${danger ? ' mt-danger' : ''}" type="button" data-trade="dialog-ok">${ui.esc(ok)}</button>`;
    $('#trade-modal').classList.add('open');
    $('#trade-modal-body input')?.focus();
  });
}
async function dialogOk(btn) {
  const d = dialog;
  btn.disabled = true;
  try {
    if (d.run) await d.run();
    if (dialog !== d) return;
    dialog = null;
    closeModal();
    d.resolve(true);
  } catch (err) {
    const box = $('#tm-error');
    if (box) box.textContent = err.message;
    btn.disabled = false;
  }
}
const pinInput = (id, label) => `<div class="mt-field"><label for="${id}">${label}</label><input class="input" id="${id}" type="password" inputmode="numeric" autocomplete="off" maxlength="6" placeholder="••••••"></div>`;

// Mở quyền giao dịch 15 phút trên thiết bị này; lần đầu thì tạo PIN.
async function needPin() {
  if (unlockedLeft()) return true;
  if (!data.pinSet) {
    return openDialog({
      title: 'Tạo mã PIN giao dịch', ok: 'Tạo mã PIN',
      html: `<p class="tm-text">Mã PIN 6 số bảo vệ việc đặt lệnh. Người khác biết mật khẩu web vẫn không đặt lệnh được nếu không có mã này.</p>
        <div class="tm-pins">${pinInput('tm-pin1', 'Mã PIN mới')}${pinInput('tm-pin2', 'Nhập lại mã PIN')}</div>`,
      run: async () => {
        if ($('#tm-pin1').value !== $('#tm-pin2').value) throw new Error('Hai lần nhập chưa giống nhau.');
        data.unlockedUntil = (await postJson('/api/trade/pin/set', { pin: $('#tm-pin1').value })).unlockedUntil;
        data.pinSet = true;
      },
    });
  }
  return openDialog({
    title: 'Nhập mã PIN giao dịch', ok: 'Tiếp tục',
    html: `<p class="tm-text">Mở quyền giao dịch 15 phút trên thiết bị này.</p><div class="tm-pins">${pinInput('tm-pin1', 'Mã PIN')}</div>`,
    run: async () => { data.unlockedUntil = (await postJson('/api/trade/unlock', { pin: $('#tm-pin1').value })).unlockedUntil; },
  });
}

// ---------- nút trên thẻ tín hiệu ----------
export function tradeButtonHtml(s) {
  // trang vẽ thẻ tín hiệu trước khi phần MT5 khởi tạo xong: khi đó chưa vẽ nút (onData sẽ vẽ lại)
  if (!ui) return '';
  if (!s || !['BUY', 'SELL'].includes(s.direction) || !String(s.symbol).startsWith('XAU')) return '';
  const min = data?.limits?.minQuality ?? 70;
  let why = '';
  if (!s.tradeSignalId) why = 'Hãy phân tích lại để đặt lệnh';
  else if (s.validUntil && Date.now() >= s.validUntil) why = 'Tín hiệu đã hết hạn';
  else if (Number(s.confidence) < min) why = `Cần Trade Quality từ ${min}`;
  return `<button class="trade-btn" type="button" data-trade="open" data-signal="${ui.esc(s.tradeSignalId || '')}"${why ? ' disabled' : ''}>Trade ngay</button>${why ? `<div class="trade-why">${ui.esc(why)}</div>` : ''}`;
}

// ---------- bảng xác nhận ----------
async function openModal(signalId) {
  await refreshTrade();
  if (!data) { ui.toast('Không tải được trạng thái MT5.', true); return; }
  const online = data.connections.filter(c => c.online);
  if (!online.length) {
    const c = cloudConn();
    ui.toast(!c ? 'Hãy kết nối tài khoản MT5 trước.' : c.message || 'Tài khoản MT5 đang kết nối, đợi một chút.', true);
    ui.go('mt5');
    return;
  }
  if (!data.pinSet && !(await needPin())) return;
  modal = { signalId };
  const s = ui.findSignal(signalId);
  const radio = (v, label) => `<label class="tm-tp"><input type="radio" name="tm-tp" value="${v}"${v === '1' ? ' checked' : ''}> ${label}</label>`;
  $('#trade-modal-title').textContent = 'Đặt lệnh trên MT5 (demo)';
  $('#trade-modal-body').innerHTML = `
    <div class="tm-row"><span class="k">Tài khoản MT5</span>
      <select class="select" id="tm-conn">${online.map(c => `<option value="${ui.esc(c.id)}">${ui.esc(c.account)} · ${ui.esc(c.server)}${c.demo ? '' : ' · KHÔNG PHẢI DEMO'}</option>`).join('')}</select></div>
    <div class="tm-row"><span class="k">Chốt lời</span><div class="tm-tps">
      ${radio('1', `TP1 ${ui.price(s?.takeProfit1)}`)}${radio('2', `TP2 ${ui.price(s?.takeProfit2)}`)}${radio('3', `TP3 ${ui.price(s?.takeProfit3)}`)}${radio('custom', 'Tự nhập')}
      <input class="input" id="tm-custom" type="number" step="0.01" inputmode="decimal" placeholder="Giá TP của bạn" disabled></div></div>
    <div class="tm-row"><span class="k">Rủi ro (% vốn)</span><input class="input" id="tm-risk" type="number" min="0.1" max="${data.limits.maxRiskPercent}" step="0.1" value="${Math.min(1, data.limits.maxRiskPercent)}"></div>
    <div class="tm-preview" id="tm-preview">Đang tính...</div>
    <label class="tm-accept"><input type="checkbox" id="tm-accept"><span>Đây chỉ là phân tích tham khảo, <b>không cam kết lợi nhuận</b>. Tôi đã đọc, tự quyết định và tự chịu trách nhiệm về lệnh này.</span></label>
    ${unlockedLeft() ? `<div class="hint">Đã mở quyền giao dịch trên thiết bị này tới ${ui.esc(timeText(data.unlockedUntil))}.</div>`
    : pinInput('tm-pin', 'Mã PIN giao dịch')}
    <div class="tm-error" id="tm-error" role="alert"></div>
    <button class="trade-btn" type="button" id="tm-submit" data-trade="submit" disabled>Đặt lệnh</button>`;
  $('#trade-modal').classList.add('open');
  updatePreview();
}

const closeModal = () => {
  modal = null;
  const d = dialog; dialog = null;
  $('#trade-modal')?.classList.remove('open');
  d?.resolve(false);
};

function formInput() {
  const tpChoice = document.querySelector('input[name="tm-tp"]:checked')?.value;
  return { signalId: modal.signalId, connectionId: $('#tm-conn').value, tpChoice, customTp: $('#tm-custom').value, riskPercent: Number($('#tm-risk').value), accept: $('#tm-accept').checked };
}

let previewSeq = 0;
function updatePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async () => {
    if (!modal) return;
    const seq = ++previewSeq;
    const box = $('#tm-preview');
    try {
      const p = await postJson('/api/trade/preview', formInput());
      if (seq !== previewSeq || !modal) return;
      box.dataset.ok = '1';
      box.innerHTML = `<div><b class="${p.direction === 'BUY' ? 'up' : 'down'}">${p.direction === 'BUY' ? 'MUA' : 'BÁN'}${p.pending ? ' LIMIT' : ''}</b> XAUUSD · <b>${ui.esc(p.lot)} lot</b></div>
        <div>Vào ${ui.esc(ui.price(p.broker?.price ?? p.entry))} · SL ${ui.esc(ui.price(p.broker?.stopLoss ?? p.stopLoss))} · TP <b class="tp">${ui.esc(ui.price(p.broker?.takeProfit ?? p.takeProfit))}</b> · R:R 1:${ui.esc(p.rr)}</div>
        <div class="tm-loss">Nếu chạm SL, bạn mất khoảng <b>${ui.esc(p.lossAtSl)} ${ui.esc(p.currency)}</b> (chưa tính spread, phí, trượt giá)</div>
        <div>Nếu chạm TP: khoảng ${ui.esc(p.gainAtTp)} ${ui.esc(p.currency)}. ${p.broker ? `Mức giá trên là giá của sàn${Math.abs(p.broker.offset) >= 0.01 ? ` (lệch giá web ${ui.esc(p.broker.offset > 0 ? '+' : '')}${ui.esc(p.broker.offset)})` : ''}.` : 'Giá trên sàn được điều chỉnh theo độ lệch so với giá web.'}</div>`;
    } catch (err) {
      if (seq !== previewSeq || !modal) return;
      box.dataset.ok = '';
      box.innerHTML = `<div class="tm-error">${ui.esc(err.message)}</div>`;
    }
    updateSubmit();
  }, 300);
}

function updateSubmit() {
  const btn = $('#tm-submit');
  if (!btn) return;
  const pin = $('#tm-pin');
  btn.disabled = !($('#tm-preview').dataset.ok && $('#tm-accept').checked && (!pin || /^\d{6}$/.test(pin.value)));
}

async function submit() {
  const btn = $('#tm-submit');
  btn.disabled = true; // chặn bấm hai lần
  try {
    if ($('#tm-pin')) data.unlockedUntil = (await postJson('/api/trade/unlock', { pin: $('#tm-pin').value })).unlockedUntil;
    btn.textContent = 'Đang gửi tới sàn...';
    const order = await postJson('/api/trade/orders', formInput());
    closeModal();
    const done = { placed: 'Đã đặt lệnh chờ trên MT5.', filled: 'Lệnh đã khớp trên MT5.', checking: 'Đã gửi. Web đang kiểm tra với sàn, không cần đặt lại.' }[order.status];
    ui.toast(done || order.message || 'Đã gửi lệnh tới MT5.', ['failed', 'rejected', 'expired', 'cancelled'].includes(order.status));
    ui.go('mt5');
    refreshTrade();
  } catch (err) {
    const box = $('#tm-error');
    if (box) box.textContent = err.message;
    btn.textContent = 'Đặt lệnh';
    // PIN đã đúng thì không hỏi lại ở lần bấm sau
    if (unlockedLeft()) $('#tm-pin')?.closest('.mt-field').remove();
    updateSubmit();
  }
}

// ---------- trang Kết nối MT5 ----------
const waiting = text => `<div class="mt-wait" role="status"><i class="mt-spin"></i><span>${text}</span></div>`;
const cancelBtn = (c, text = 'Huỷ') => `<button class="btn ghost" type="button" data-trade="revoke" data-conn="${ui.esc(c.id)}">${text}</button>`;
const frame = (title, body, chip = '') => `<div class="m5-bar"><span>${title}</span>${chip}</div>${body}`;

// Bảng đăng nhập: số tài khoản, mật khẩu, máy chủ, như cửa sổ đăng nhập của MT5.
function loginForm(c) {
  const sug = c?.phase === 'failed' ? data.cloud.suggestions || [] : [];
  return frame('Đăng nhập tài khoản MT5', `<div class="m5-form">
    ${c?.message ? `<div class="mt-warn err" role="alert">${ui.esc(c.message)}</div>` : ''}
    <div class="m5-row"><label for="mt-login">Số tài khoản</label><input class="input" id="mt-login" inputmode="numeric" autocomplete="off" maxlength="20" placeholder="Ví dụ: 5012345" value="${ui.esc(c?.account || draft.login)}"></div>
    <div class="m5-row"><label for="mt-pass">Mật khẩu</label><div class="m5-pass"><input class="input" id="mt-pass" type="password" autocomplete="off" maxlength="100" placeholder="Mật khẩu giao dịch"><button type="button" data-trade="show-pass">Hiện</button></div></div>
    <div class="m5-row"><label for="mt-server">Máy chủ</label><input class="input" id="mt-server" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="60" placeholder="Gõ tên sàn, ví dụ GTC" value="${ui.esc(c?.requestedServer || draft.server)}">
      <div class="mt-servers" id="mt-servers">${sug.map(s => `<button type="button" data-trade="pick-server" data-server="${ui.esc(s)}" data-broker="">${ui.esc(s)}</button>`).join('')}</div></div>
    <div class="m5-foot"><button class="mt-go" type="button" data-trade="connect">Đăng nhập</button></div></div>
    <div class="m5-note">Chỉ nhận tài khoản demo. X Capital không lưu mật khẩu: web chuyển thẳng cho MetaApi, đơn vị giữ mật khẩu để chạy MT5 cho bạn.<br><button class="m5-link" type="button" data-trade="connect-link">Tôi muốn nhập mật khẩu trên trang của MetaApi</button></div>`);
}

function connectHtml() {
  const c = cloudConn();
  if (!c && !data.cloud.enabled) return frame('Kết nối tự động đang được chuẩn bị', '<div class="m5-form"><p>Tính năng này chưa mở trên máy chủ. Bạn vẫn có thể dùng EA ở cuối trang.</p></div>');
  if (!c || c.phase === 'failed' || c.phase === 'blocked') return loginForm(c);
  const server = `<b>${ui.esc(c.requestedServer)}</b>`;
  const box = (title, body) => frame(title, `<div class="m5-form">${body}</div>`);
  if (c.phase === 'creating') return box('Đang đăng nhập', `${waiting(`Đang gửi thông tin tới ${server}...`)}<div class="mt-actions">${cancelBtn(c)}</div>`);
  if (c.phase === 'waiting_login') {
    return box('Đăng nhập trên trang MetaApi', `<p>Nhập số tài khoản và <b>mật khẩu giao dịch</b> (không phải mật khẩu chỉ xem) trên trang vừa mở.</p>
      <div class="mt-actions">${data.cloud.link ? `<a class="mt-go" href="${ui.esc(data.cloud.link)}" target="_blank" rel="noopener noreferrer">Mở trang đăng nhập</a>` : '<button class="mt-go" type="button" data-trade="get-link">Lấy trang đăng nhập</button>'}${cancelBtn(c)}</div>
      ${waiting('Đăng nhập xong hãy quay lại đây, web sẽ tự nhận.')}`);
  }
  if (c.phase === 'connecting') return box('Đang kết nối', `${waiting(c.message ? ui.esc(c.message) : `Đang vào ${server}, thường mất khoảng một phút.`)}<div class="mt-actions">${cancelBtn(c)}</div>`);
  if (c.phase === 'sleeping') return box(ui.esc(c.broker || c.requestedServer), `<p>${ui.esc(c.message)}</p><div class="mt-actions">${cancelBtn(c, 'Ngắt kết nối')}</div>`);
  const row = (k, v) => `<div>${k}:<b>${ui.esc(v)}</b></div>`;
  const floating = Math.round((c.equity - c.balance) * 100) / 100;
  return frame(`<span class="mt-acc-head"><i class="mt-dot ${c.trouble ? '' : 'on'}"></i>${c.trouble ? 'Mất kết nối tạm thời' : 'Đã kết nối'}</span>`, `
    <div class="m5-acc"><div><div class="mt-title">${ui.esc(c.name || c.broker)}</div><div class="hint">${ui.esc(c.account)} · ${ui.esc(c.server)}<br>${ui.esc(c.broker)}${c.leverage ? ` · Đòn bẩy 1:${ui.esc(c.leverage)}` : ''}</div></div>
      <div class="m5-total ${m5Cls(floating)}">${ui.esc(money(floating))} <small>${ui.esc(c.currency)}</small></div></div>
    <div class="m5-sum">${row('Số dư', ui.price(c.balance))}${row('Vốn', ui.price(c.equity))}${row('Ký quỹ', ui.price(c.margin || 0))}${row('Ký quỹ còn lại', ui.price(c.freeMargin || 0))}${c.marginLevel ? row('Mức ký quỹ (%)', ui.price(c.marginLevel)) : ''}${row(c.symbol, c.bid ? `${ui.price(c.bid)} / ${ui.price(c.ask)}` : '--')}</div>
    ${c.trouble || c.blockedWhy ? `<div class="m5-form"><div class="mt-warn">${ui.esc(c.trouble ? c.message : c.blockedWhy)}</div></div>` : ''}
    <div class="m5-note mt-actions"><button class="mt-go" type="button" data-trade="go-signals">Phân tích và đặt lệnh</button>${cancelBtn(c, 'Ngắt kết nối')}</div>`, '<span class="chip">DEMO</span>');
}

function securityHtml() {
  if (!data.pinSet && !data.connections.length) {
    const max = data.cloud.limits;
    return `<div class="k">Giới hạn bảo vệ bạn</div><ul class="mt-ol"><li>Chỉ nhận tài khoản demo.</li><li>Rủi ro tối đa ${data.limits.maxRiskPercent}% vốn mỗi lệnh.</li><li>Tối đa ${data.limits.maxOrdersPerDay} lệnh mỗi ngày.</li><li>Lỗ ${max.maxDailyLossPercent}% trong ngày thì web ngừng nhận lệnh mới.</li><li>Mọi lệnh đều có SL và TP.</li></ul>`;
  }
  const left = unlockedLeft();
  return `<div class="k">Bảo vệ giao dịch</div>
    ${data.stopped ? '<div class="mt-warn err">Đang dừng khẩn cấp: web không nhận lệnh mới.</div><button class="btn" type="button" data-trade="resume">Cho đặt lệnh lại</button>'
    : `<p>${left ? `Đang mở quyền giao dịch tới <b>${ui.esc(timeText(data.unlockedUntil))}</b> trên thiết bị này.` : 'Mỗi lần đặt lệnh cần mã PIN. Nhập một lần dùng được 15 phút trên thiết bị này.'}</p>
      <button class="btn mt-stop" type="button" data-trade="stop">DỪNG KHẨN CẤP</button>
      <p class="hint">Huỷ mọi lệnh chờ và chặn lệnh mới. Lệnh đang chạy vẫn giữ SL và TP.</p>`}
    <div class="mt-actions">${data.pinSet ? '<button class="btn ghost" type="button" data-trade="pin-change">Đổi PIN</button><button class="btn ghost" type="button" data-trade="pin-forgot">Quên PIN</button>' : ''}</div>`;
}

const money = v => `${v > 0 ? '+' : ''}${ui.price(v)}`;
const m5Cls = v => (v > 0 ? 'm5-buy' : v < 0 ? 'm5-sell' : '');
const OPEN = ['queued', 'sent', 'checking', 'placed', 'filled'];
const sideHtml = o => `<span class="sym">${ui.esc(o.brokerSymbol || o.symbol)}, <span class="${o.direction === 'BUY' ? 'm5-buy' : 'm5-sell'}">${o.direction === 'BUY' ? 'mua' : 'bán'}${o.pending && o.status !== 'filled' && !o.closePrice ? ' chờ' : ''} ${ui.esc(o.lot)}</span></span>`;
const levels = o => `S/L: ${ui.esc(ui.price(o.brokerSl || o.stopLoss))} · T/P: ${ui.esc(ui.price(o.brokerTp || o.takeProfit))}`;

function liveHtml() {
  const open = data.orders.filter(o => OPEN.includes(o.status));
  if (!open.length) return '<div class="m5-empty">Chưa có lệnh nào đang mở.</div>';
  const item = o => {
    const [text, cls] = STATUS_TEXT[o.status] || [o.status, 'muted'];
    const running = o.status === 'filled';
    const right = running && Number.isFinite(o.profit) ? `<span class="pl ${m5Cls(o.profit)}">${ui.esc(money(o.profit))}</span>` : `<span class="r"><span class="tag ${cls}">${ui.esc(text)}</span></span>`;
    const action = o.cloud && ['placed', 'filled'].includes(o.status) ? `<button class="btn ghost" type="button" data-trade="close-order" data-order="${ui.esc(o.id)}" data-kind="${ui.esc(o.status)}">${running ? 'Đóng lệnh' : 'Huỷ lệnh'}</button>` : '';
    return `<div class="m5-item">${sideHtml(o)}${right}
      <span class="sub">${ui.esc(ui.price(o.brokerEntry || o.entry))}${running && o.currentPrice ? ` → ${ui.esc(ui.price(o.currentPrice))}` : ''}<br>${levels(o)}${o.ticket ? `<br>#${ui.esc(o.ticket)}` : ''}</span><span class="r">${action}</span>
      ${o.message ? `<span class="sub wide">${ui.esc(o.message)}</span>` : ''}</div>`;
  };
  const group = (title, list) => (list.length ? `<div class="m5-sec">${title}</div>${list.map(item).join('')}` : '');
  return group('Vị thế', open.filter(o => o.status === 'filled')) + group('Lệnh chờ', open.filter(o => o.status !== 'filled'));
}

function eaListHtml() {
  return data.connections.filter(c => c.type !== 'cloud').map(c => `<div class="card mt-acc">
      <div class="mt-acc-head"><span class="mt-dot ${c.online ? 'on' : ''}"></span><b>${ui.esc(c.broker || 'Sàn chưa gửi tên')}</b><span class="chip">${c.demo ? 'DEMO' : c.demo === false ? 'TÀI KHOẢN THẬT, KHÔNG ĐẶT LỆNH' : '--'}</span></div>
      <div>${ui.esc(c.account)} · ${ui.esc(c.server)} · Vốn ${ui.esc(ui.price(c.equity))} ${ui.esc(c.currency || '')}</div>
      <div class="hint">${c.online ? (c.autoTrading ? 'Đang kết nối' : 'AutoTrading đang TẮT') : c.lastSeen ? `Mất kết nối từ ${ui.esc(timeText(c.lastSeen))}` : 'Chưa từng kết nối'}${Date.now() < c.activeAt ? ` · dùng được từ ${ui.esc(timeText(c.activeAt))}` : ''}</div>
      <button class="btn ghost" type="button" data-trade="revoke" data-conn="${ui.esc(c.id)}">Thu hồi</button>
    </div>`).join('');
}

function ordersHtml() {
  const past = data.orders.filter(o => !OPEN.includes(o.status));
  if (!past.length) return '<div class="m5-empty">Chưa có lệnh nào đã kết thúc.</div>';
  return past.map(o => {
    const [text, cls] = STATUS_TEXT[o.status] || [o.status, 'muted'];
    return `<div class="m5-item">${sideHtml(o)}${o.closePrice && Number.isFinite(o.profit) ? `<span class="pl ${m5Cls(o.profit)}">${ui.esc(money(o.profit))}</span>` : '<span></span>'}
      <span class="sub">${ui.esc(ui.price(o.brokerEntry || o.entry))}${o.closePrice ? ` → ${ui.esc(ui.price(o.closePrice))}` : ''}<br>${levels(o)}</span>
      <span class="sub r">${ui.esc(timeText(Date.parse(o.closedAt || o.createdAt)))}<br><span class="tag ${cls}">${ui.esc(text)}</span></span>
      ${o.message ? `<span class="sub wide">${ui.esc(o.message)}</span>` : ''}</div>`;
  }).join('');
}

function showTab() {
  document.querySelectorAll('.m5-tabs [data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  document.querySelectorAll('[data-m5]').forEach(p => { p.hidden = p.dataset.m5 !== tab; });
}

function renderView() {
  if (!viewOpen() || !data) return;
  setHtml('#mt-connect', connectHtml());
  setHtml('#mt-security', securityHtml());
  setHtml('#mt-live', liveHtml());
  setHtml('#mt-orders', ordersHtml());
  setHtml('#mt-ea-list', eaListHtml());
  const feeds = data.connections.filter(c => c.type !== 'cloud' || c.phase === 'ready');
  $('#mt-connect').classList.add('m5-login');
  $('#mt-panel').hidden = !feeds.length && !data.orders.length;
  showTab();
  if (!feeds.some(c => c.id === chartConn)) chartConn = feeds[0]?.id || '';
  setHtml('#mt-chart-conn', feeds.map(c => `<option value="${ui.esc(c.id)}"${c.id === chartConn ? ' selected' : ''}>${ui.esc(c.account)} · ${ui.esc(c.server)}</option>`).join(''));
  $('#mt-chart-conn').hidden = feeds.length < 2;
  const feed = feeds.find(c => c.id === chartConn);
  $('#mt-chart-name').textContent = feed ? `${feed.symbol || 'Vàng'}, M5` : '';
  if (tab === 'chart') drawChart();
}

function searchServers() {
  clearTimeout(searchTimer);
  picked = { server: '', broker: '' };
  searchTimer = setTimeout(async () => {
    const q = $('#mt-server')?.value.trim() || '';
    const box = $('#mt-servers');
    if (!box) return;
    if (q.length < 2) { box.innerHTML = ''; return; }
    let servers = [];
    try { servers = (await getJson(`/api/trade/cloud/servers?q=${encodeURIComponent(q)}`)).servers; } catch { /* vẫn gõ tay được */ }
    if (($('#mt-server')?.value.trim() || '') !== q || picked.server) return;
    box.innerHTML = servers.map(s => `<button type="button" data-trade="pick-server" data-server="${ui.esc(s.server)}" data-broker="${ui.esc(s.broker)}">${ui.esc(s.server)}<span>${ui.esc(s.broker)}</span></button>`).join('');
  }, 350);
}

// ---------- biểu đồ giá của sàn kèm đường lệnh ----------
async function drawChart() {
  const canvas = $('#mt-chart');
  if (!canvas) return;
  let feed = { candles: [] };
  if (chartConn) { try { feed = await getJson(`/api/trade/candles?connectionId=${encodeURIComponent(chartConn)}`); } catch { /* giữ trống */ } }
  const w = canvas.clientWidth; const h = canvas.clientHeight; const dpr = window.devicePixelRatio || 1;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const g = canvas.getContext('2d');
  g.scale(dpr, dpr);
  g.font = '11px sans-serif';
  const candles = feed.candles.slice(-Math.max(20, Math.floor((w - 70) / 6)));
  if (!candles.length) { g.fillStyle = '#94a3b8'; g.fillText('Đang chờ giá từ sàn...', 12, 24); return; }
  const open = (data?.orders || []).filter(o => o.connectionId === chartConn && ['placed', 'filled'].includes(o.status));
  const lines = open.flatMap(o => [
    { price: o.brokerEntry || o.entry, color: '#60a5fa', label: `${o.direction} ${o.lot}${o.status === 'placed' ? ' chờ' : ''}` },
    { price: o.brokerSl || o.stopLoss, color: '#fb7185', label: 'SL' },
    { price: o.brokerTp || o.takeProfit, color: '#2dd4bf', label: 'TP' },
  ]);
  const values = candles.flatMap(c => [c[2], c[3]]).concat(lines.map(l => l.price));
  const max = Math.max(...values); const min = Math.min(...values); const pad = (max - min) * 0.06 || 1;
  const y = p => 8 + (h - 24) * (max + pad - p) / (max - min + 2 * pad);
  const step = (w - 70) / candles.length;
  candles.forEach((c, i) => {
    const [, o, hi, lo, close] = c; const x = i * step + step / 2;
    g.strokeStyle = g.fillStyle = close >= o ? '#2dd4bf' : '#fb7185';
    g.beginPath(); g.moveTo(x, y(hi)); g.lineTo(x, y(lo)); g.stroke();
    g.fillRect(x - step * 0.35, y(Math.max(o, close)), step * 0.7, Math.max(1, Math.abs(y(o) - y(close))));
  });
  const tag = (price, color, label) => {
    g.strokeStyle = g.fillStyle = color; g.setLineDash([5, 4]);
    g.beginPath(); g.moveTo(0, y(price)); g.lineTo(w - 70, y(price)); g.stroke(); g.setLineDash([]);
    g.fillText(price.toFixed(2), w - 64, y(price) + 4);
    if (label) g.fillText(label, 6, y(price) - 4);
  };
  lines.forEach(l => tag(l.price, l.color, l.label));
  if (feed.bid) tag(feed.bid, '#94a3b8', '');
}

// direct = nhập mật khẩu ngay tại đây; không thì mở trang của MetaApi
async function connect(direct) {
  const server = $('#mt-server').value.trim();
  const login = $('#mt-login').value.trim();
  const password = $('#mt-pass').value;
  const broker = picked.server === server ? picked.broker : '';
  draft = { login, server };
  if (direct && !/^\d{3,20}$/.test(login)) throw new Error('Hãy nhập số tài khoản MT5 (chỉ gồm chữ số).');
  if (direct && !password) throw new Error('Hãy nhập mật khẩu giao dịch MT5.');
  if (!server) throw new Error('Hãy nhập hoặc chọn máy chủ của sàn.');
  if (!(await needPin())) return;
  const old = cloudConn();
  if (old) await postJson('/api/trade/revoke', { connectionId: old.id });
  await postJson('/api/trade/cloud/connect', { server, broker, ...(direct ? { login, password } : {}) });
  const box = $('#mt-pass');
  if (box) box.value = '';
}

async function act(name, el) {
  const conn = el.dataset.conn;
  if (name === 'open') return openModal(el.dataset.signal);
  if (name === 'close') return closeModal();
  if (name === 'submit') return submit();
  if (name === 'dialog-ok') return dialogOk(el);
  if (name === 'go-signals') return ui.go('chart');
  if (name === 'pick-server') {
    picked = { server: el.dataset.server, broker: el.dataset.broker };
    $('#mt-server').value = picked.server;
    $('#mt-servers').innerHTML = '';
    return undefined;
  }
  if (name === 'show-pass') {
    const box = $('#mt-pass');
    box.type = box.type === 'password' ? 'text' : 'password';
    el.textContent = box.type === 'password' ? 'Hiện' : 'Ẩn';
    return undefined;
  }
  if (name === 'tab') { tab = el.dataset.tab; return renderView(); }
  const slow = ['connect', 'connect-link', 'get-link'].includes(name);
  if (slow) el.disabled = true;
  try {
    if (name === 'connect' || name === 'connect-link') await connect(name === 'connect');
    if (name === 'get-link') data.cloud.link = (await postJson('/api/trade/cloud/link', { connectionId: cloudConn().id })).link;
    if (name === 'resume') { if (!(await needPin())) return; await postJson('/api/trade/resume', {}); }
    if (name === 'stop') {
      if (!(await openDialog({ title: 'Dừng khẩn cấp', ok: 'Dừng ngay', danger: true, html: '<p class="tm-text">Huỷ mọi lệnh chờ và chặn lệnh mới. Lệnh đang chạy vẫn giữ nguyên với SL và TP đã đặt.</p>' }))) return;
      const out = await postJson('/api/trade/stop', {});
      ui.toast(out.notCancelled ? `Đã chặn lệnh mới. Còn ${out.notCancelled} lệnh chờ chưa huỷ được, web đang thử tiếp.` : 'Đã dừng khẩn cấp.', Boolean(out.notCancelled));
    }
    if (name === 'close-order') {
      const pending = el.dataset.kind === 'placed';
      if (!(await openDialog({ title: pending ? 'Huỷ lệnh chờ' : 'Đóng lệnh', ok: pending ? 'Huỷ lệnh' : 'Đóng ngay', danger: true, html: `<p class="tm-text">${pending ? 'Lệnh chờ này sẽ bị xoá khỏi MT5.' : 'Lệnh sẽ được đóng theo giá thị trường hiện tại của sàn.'}</p>` }))) return;
      if (!(await needPin())) return;
      await postJson('/api/trade/orders/close', { orderId: el.dataset.order });
      ui.toast(pending ? 'Đã huỷ lệnh chờ.' : 'Đã gửi yêu cầu đóng lệnh.');
    }
    if (name === 'revoke') {
      const cloud = cloudConn()?.id === conn;
      const active = !cloud || ['ready', 'sleeping'].includes(cloudConn().phase);
      if (active && !(await openDialog({ title: 'Ngắt kết nối MT5', ok: 'Ngắt kết nối', danger: true, html: `<p class="tm-text">${cloud ? 'Web xoá tài khoản này khỏi dịch vụ đám mây và huỷ các lệnh chờ. Lệnh đang chạy vẫn ở trên sàn với SL và TP đã đặt, bạn tự quản lý trong MT5.' : 'EA trên máy đó sẽ không dùng được nữa.'}</p>` }))) return;
      const out = await postJson('/api/trade/revoke', { connectionId: conn });
      if (out.notCancelled) ui.toast(`Đã ngắt. Còn ${out.notCancelled} lệnh chờ chưa huỷ được, hãy huỷ trong MT5.`, true);
      else if (active) ui.toast('Đã ngắt kết nối MT5.');
    }
    if (name === 'pin-change') {
      const ok = await openDialog({
        title: 'Đổi mã PIN', ok: 'Đổi mã PIN',
        html: `<div class="tm-pins">${pinInput('tm-pin0', 'Mã PIN hiện tại')}${pinInput('tm-pin1', 'Mã PIN mới')}${pinInput('tm-pin2', 'Nhập lại mã PIN mới')}</div>`,
        run: async () => {
          if ($('#tm-pin1').value !== $('#tm-pin2').value) throw new Error('Hai lần nhập mã mới chưa giống nhau.');
          await postJson('/api/trade/pin/change', { oldPin: $('#tm-pin0').value, pin: $('#tm-pin1').value });
        },
      });
      if (!ok) return;
      ui.toast('Đã đổi mã PIN.');
    }
    if (name === 'pin-forgot') {
      if (!(await openDialog({ title: 'Quên mã PIN', ok: 'Ngắt kết nối và xoá PIN', danger: true, html: '<p class="tm-text">Để an toàn, web sẽ ngắt mọi kết nối MT5 rồi xoá mã PIN. Sau đó bạn kết nối lại và tạo mã mới. Lệnh đang chạy không bị đóng.</p>' }))) return;
      await postJson('/api/trade/pin/reset', {});
      ui.toast('Đã xoá mã PIN. Hãy kết nối lại MT5.');
    }
    if (name === 'pair') {
      if (!(await needPin())) return;
      const out = await postJson('/api/trade/pair-code', {});
      $('#mt-pair').innerHTML = `Mã ghép nối: <code>${ui.esc(out.code)}</code> (dùng một lần, hết hạn ${ui.esc(timeText(out.until))}). Dán vào ô <b>PairCode</b> của EA.`;
    }
    document.activeElement?.blur();
  } catch (err) {
    ui.toast(err.message, true);
  } finally {
    if (slow) el.disabled = false;
  }
  await refreshTrade();
  return undefined;
}

export function initTrade(helpers) {
  ui = helpers;
  document.addEventListener('click', event => {
    const el = event.target.closest('[data-trade]');
    if (el && !el.disabled) act(el.dataset.trade, el);
  });
  document.addEventListener('input', event => {
    if (event.target.id === 'mt-server') return searchServers();
    if (!modal || !event.target.closest('#trade-modal')) return;
    if (event.target.name === 'tm-tp') $('#tm-custom').disabled = event.target.value !== 'custom';
    if (['tm-accept', 'tm-pin'].includes(event.target.id)) updateSubmit();
    else { $('#tm-preview').dataset.ok = ''; updateSubmit(); updatePreview(); }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && $('#trade-modal')?.classList.contains('open')) closeModal();
    if (event.key !== 'Enter' || !event.target.matches?.('input')) return;
    if (dialog && event.target.closest('#trade-modal')) $('[data-trade="dialog-ok"]').click();
    else if (['mt-server', 'mt-login', 'mt-pass'].includes(event.target.id)) $('[data-trade="connect"]').click();
  });
  // quay lại từ trang đăng nhập MT5: cập nhật ngay
  document.addEventListener('visibilitychange', () => { if (!document.hidden && viewOpen()) refreshTrade(); });
  $('#mt-chart-conn')?.addEventListener('change', event => { chartConn = event.target.value; drawChart(); });
  const link = $('#mt-ea-link');
  if (link) link.href = `${CONFIG.API_BASE_URL}/api/trade/ea-file`;
  refreshTrade();
  // trạng thái lệnh cập nhật khi đang xem trang MT5
  setInterval(() => { if (!document.hidden && $('[data-view-panel="mt5"]')?.classList.contains('active')) refreshTrade(); }, 4000);
}
