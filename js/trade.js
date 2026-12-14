// Nút "Trade ngay", bảng xác nhận đặt lệnh và trang "Kết nối MT5".
import { getJson, postJson } from './request/apiClient.js';
import { CONFIG } from './config.js';

const STATUS_TEXT = {
  queued: ['Chờ MT5 nhận', 'wait'], sent: ['Đã gửi tới MT5', 'wait'], placed: ['Đã đặt, chờ khớp', 'live'], filled: ['Đang chạy', 'live'],
  closed_tp: ['Chạm TP', 'win'], closed_sl: ['Chạm SL', 'loss'], closed: ['Đã đóng', 'muted'],
  rejected: ['MT5 từ chối', 'loss'], failed: ['Sàn từ chối', 'loss'], cancelled: ['Đã huỷ', 'muted'], expired: ['Hết hạn', 'muted'],
};

let ui;               // { esc, toast, price, findSignal }
let data = null;      // bản trạng thái mới nhất từ máy chủ
let modal = null;     // { signalId }
let previewTimer = null;
let chartConn = '';
let setupInfo = null; // khoá thiết lập mã xác thực đang hiển thị

const $ = sel => document.querySelector(sel);
const unlockedLeft = () => Math.max(0, (data?.unlockedUntil || 0) - Date.now());
const timeText = ms => new Date(ms).toLocaleString('vi-VN', { hour12: false, timeZone: 'Asia/Ho_Chi_Minh' });

export async function refreshTrade() {
  const first = !data;
  try { data = await getJson('/api/trade/status'); } catch { return; }
  if (first) ui.onData();
  renderView();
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
  if (!data.totpEnabled || !online.length) {
    ui.toast(!data.totpEnabled ? 'Hãy bật mã xác thực và kết nối MT5 trước.' : 'MT5 chưa kết nối. Mở MT5 và bật EA.', true);
    ui.go('mt5');
    return;
  }
  modal = { signalId };
  const s = ui.findSignal(signalId);
  const radio = (v, label) => `<label class="tm-tp"><input type="radio" name="tm-tp" value="${v}"${v === '1' ? ' checked' : ''}> ${label}</label>`;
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
    : '<div class="tm-row"><span class="k">Mã xác thực 6 số</span><input class="input" id="tm-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000"></div>'}
    <div class="tm-error" id="tm-error" role="alert"></div>
    <button class="trade-btn" type="button" id="tm-submit" data-trade="submit" disabled>Đặt lệnh</button>`;
  $('#trade-modal').classList.add('open');
  updatePreview();
}

const closeModal = () => { modal = null; $('#trade-modal')?.classList.remove('open'); };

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
        <div>Vào ${ui.esc(ui.price(p.entry))} · SL ${ui.esc(ui.price(p.stopLoss))} · TP <b class="tp">${ui.esc(ui.price(p.takeProfit))}</b> · R:R 1:${ui.esc(p.rr)}</div>
        <div class="tm-loss">Nếu chạm SL, bạn mất khoảng <b>${ui.esc(p.lossAtSl)} ${ui.esc(p.currency)}</b> (chưa tính spread, phí, trượt giá)</div>
        <div>Nếu chạm TP: khoảng ${ui.esc(p.gainAtTp)} ${ui.esc(p.currency)}. Giá trên sàn được điều chỉnh theo độ lệch so với giá web.</div>`;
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
  const code = $('#tm-code');
  btn.disabled = !($('#tm-preview').dataset.ok && $('#tm-accept').checked && (!code || /^\d{6}$/.test(code.value)));
}

async function submit() {
  const btn = $('#tm-submit');
  btn.disabled = true; // chặn bấm hai lần
  try {
    if ($('#tm-code')) data.unlockedUntil = (await postJson('/api/trade/unlock', { code: $('#tm-code').value })).unlockedUntil;
    await postJson('/api/trade/orders', formInput());
    closeModal();
    ui.toast('Đã gửi lệnh. Theo dõi trạng thái ở mục Kết nối MT5.');
    ui.go('mt5');
    refreshTrade();
  } catch (err) {
    const box = $('#tm-error');
    if (box) box.textContent = err.message;
    updateSubmit();
  }
}

// ---------- trang Kết nối MT5 ----------
function securityHtml() {
  if (!data.totpEnabled) {
    return `<div class="k">Bảo vệ giao dịch — bắt buộc</div>
      <p class="hint">Mã 6 số trên điện thoại (Google Authenticator, Microsoft Authenticator...). Lộ mật khẩu web thì người khác vẫn không đặt được lệnh.</p>
      ${setupInfo ? `<div class="mt-secret">Khoá thiết lập: <code>${ui.esc(setupInfo.secret)}</code></div>
        <p class="hint">Trong ứng dụng chọn "Nhập khoá thiết lập", loại "Theo thời gian". Trên điện thoại có thể <a href="${ui.esc(setupInfo.uri)}">mở thẳng ứng dụng</a>. Không gửi khoá này cho ai.</p>
        <div class="mt-inline"><input class="input" id="mt-code" inputmode="numeric" maxlength="6" placeholder="Mã 6 số"><button class="btn" type="button" data-trade="confirm">Bật mã xác thực</button></div>`
    : '<button class="btn" type="button" data-trade="setup">Thiết lập mã xác thực</button>'}`;
  }
  const left = unlockedLeft();
  return `<div class="k">Quyền giao dịch trên thiết bị này</div>
    ${left ? `<p>Đang mở tới <b>${ui.esc(timeText(data.unlockedUntil))}</b>.</p>`
    : '<div class="mt-inline"><input class="input" id="mt-code" inputmode="numeric" maxlength="6" placeholder="Mã 6 số"><button class="btn" type="button" data-trade="unlock">Mở 15 phút</button></div>'}
    <div class="mt-inline">${data.stopped
    ? '<b class="mt-stopped">ĐANG DỪNG KHẨN CẤP</b><button class="btn" type="button" data-trade="resume">Cho đặt lệnh lại</button>'
    : '<button class="btn mt-stop" type="button" data-trade="stop">DỪNG KHẨN CẤP</button>'}</div>
    <p class="hint">Dừng khẩn cấp huỷ lệnh chờ và chặn lệnh mới. Vị thế đã khớp cần đóng trong MT5.</p>`;
}

function connectionsHtml() {
  const rows = data.connections.map(c => `<div class="card mt-acc">
      <div class="mt-acc-head"><span class="mt-dot ${c.online ? 'on' : ''}"></span><b>${ui.esc(c.broker || 'Sàn chưa gửi tên')}</b><span class="chip">${c.demo ? 'DEMO' : c.demo === false ? 'TÀI KHOẢN THẬT — KHÔNG ĐẶT LỆNH' : '—'}</span></div>
      <div>${ui.esc(c.account)} · ${ui.esc(c.server)}</div>
      <div class="mt-money">Số dư <b>${ui.esc(ui.price(c.balance))}</b> · Vốn thực <b>${ui.esc(ui.price(c.equity))}</b> ${ui.esc(c.currency || '')}</div>
      <div class="hint">${ui.esc(c.symbol || '')} ${c.bid ? `· giá sàn ${ui.esc(ui.price(c.bid))}` : ''} · ${c.online ? (c.autoTrading ? 'đang kết nối' : 'AutoTrading đang TẮT') : c.lastSeen ? `mất kết nối từ ${ui.esc(timeText(c.lastSeen))}` : 'chưa từng kết nối'}${Date.now() < c.activeAt ? ` · dùng được từ ${ui.esc(timeText(c.activeAt))}` : ''}</div>
      <button class="btn ghost" type="button" data-trade="revoke" data-conn="${ui.esc(c.id)}">Thu hồi</button>
    </div>`).join('');
  return rows || '<div class="card mt-acc"><div class="hint">Chưa có kết nối MT5 nào.</div></div>';
}

function ordersHtml() {
  if (!data.orders.length) return '<tr class="empty"><td colspan="8">Chưa có lệnh nào đặt từ web.</td></tr>';
  return data.orders.map(o => {
    const [text, cls] = STATUS_TEXT[o.status] || [o.status, 'muted'];
    return `<tr><td>${ui.esc(timeText(Date.parse(o.createdAt)))}</td><td><span class="tag ${o.direction.toLowerCase()}">${o.direction}${o.pending ? ' LIMIT' : ''}</span></td>
      <td>${ui.esc(o.lot)}</td><td>${ui.esc(ui.price(o.brokerEntry || o.entry))}</td><td>${ui.esc(ui.price(o.brokerSl || o.stopLoss))}</td>
      <td class="tp">${ui.esc(ui.price(o.brokerTp || o.takeProfit))}</td><td>${ui.esc(o.ticket || '--')}</td>
      <td><span class="tag ${cls}">${ui.esc(text)}</span>${o.message ? `<div class="hint">${ui.esc(o.message)}</div>` : ''}</td></tr>`;
  }).join('');
}

function renderView() {
  const view = $('[data-view-panel="mt5"]');
  if (!view || !view.classList.contains('active') || !data) return;
  // đang gõ mã thì không vẽ lại, tránh mất chữ
  const typing = document.activeElement?.id === 'mt-code';
  if (!typing) $('#mt-security').innerHTML = securityHtml();
  $('#mt-accounts').innerHTML = connectionsHtml();
  $('#mt-orders').innerHTML = ordersHtml();
  const select = $('#mt-chart-conn');
  if (!data.connections.some(c => c.id === chartConn)) chartConn = data.connections[0]?.id || '';
  select.innerHTML = data.connections.map(c => `<option value="${ui.esc(c.id)}"${c.id === chartConn ? ' selected' : ''}>${ui.esc(c.account)} · ${ui.esc(c.server)}</option>`).join('');
  drawChart();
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
  if (!candles.length) { g.fillStyle = '#94a3b8'; g.fillText('Chưa có nến từ MT5. Kết nối EA để xem giá của sàn và các đường lệnh.', 12, 24); return; }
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

async function act(name, el) {
  const code = $('#mt-code')?.value || '';
  if (name === 'open') return openModal(el.dataset.signal);
  if (name === 'close') return closeModal();
  if (name === 'submit') return submit();
  try {
    if (name === 'setup') setupInfo = await postJson('/api/trade/totp/setup', {});
    if (name === 'confirm') { await postJson('/api/trade/totp/confirm', { code }); setupInfo = null; ui.toast('Đã bật mã xác thực.'); }
    if (name === 'unlock') await postJson('/api/trade/unlock', { code });
    if (name === 'resume') { if (!unlockedLeft()) throw new Error('Hãy mở quyền giao dịch bằng mã 6 số trước.'); await postJson('/api/trade/resume', {}); }
    if (name === 'stop') { if (!window.confirm('Huỷ mọi lệnh chờ và chặn lệnh mới?')) return; await postJson('/api/trade/stop', {}); ui.toast('Đã dừng khẩn cấp.'); }
    if (name === 'revoke') { if (!window.confirm('Thu hồi kết nối này? EA trên máy đó sẽ không dùng được nữa.')) return; await postJson('/api/trade/revoke', { connectionId: el.dataset.conn }); }
    if (name === 'pair') {
      const out = await postJson('/api/trade/pair-code', {});
      $('#mt-pair').innerHTML = `Mã ghép nối: <code>${ui.esc(out.code)}</code> (dùng một lần, hết hạn ${ui.esc(timeText(out.until))}). Dán vào ô <b>PairCode</b> của EA.`;
    }
    document.activeElement?.blur();
    await refreshTrade();
  } catch (err) {
    ui.toast(err.message, true);
  }
}

export function initTrade(helpers) {
  ui = helpers;
  document.addEventListener('click', event => {
    const el = event.target.closest('[data-trade]');
    if (el && !el.disabled) act(el.dataset.trade, el);
  });
  document.addEventListener('input', event => {
    if (!modal || !event.target.closest('#trade-modal')) return;
    if (event.target.name === 'tm-tp') $('#tm-custom').disabled = event.target.value !== 'custom';
    if (['tm-accept', 'tm-code'].includes(event.target.id)) updateSubmit();
    else { $('#tm-preview').dataset.ok = ''; updateSubmit(); updatePreview(); }
  });
  $('#mt-chart-conn')?.addEventListener('change', event => { chartConn = event.target.value; drawChart(); });
  const link = $('#mt-ea-link');
  if (link) link.href = `${CONFIG.API_BASE_URL}/api/trade/ea-file`;
  refreshTrade();
  // trạng thái lệnh cập nhật khi đang xem trang MT5
  setInterval(() => { if (!document.hidden && $('[data-view-panel="mt5"]')?.classList.contains('active')) refreshTrade(); }, 4000);
}
