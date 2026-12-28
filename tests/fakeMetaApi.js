// Máy chủ MetaApi GIẢ LẬP cho kiểm thử và xem thử giao diện trên máy. Theo tài liệu công khai của MetaApi.
// Chạy riêng: node tests/fakeMetaApi.js 39401
const http = require('http');
const crypto = require('crypto');

function createFake({ token = 'token-gia-lap' } = {}) {
  const S = {
    accounts: new Map(), byTx: new Map(), calls: [], base: '', price: { bid: 3714.9, ask: 3715.1 }, quoteAgeMs: 0, nextId: 50000,
    symbols: ['EURUSD', 'XAUEUR', 'GOLDMINER', 'XAUUSDm'], specPatch: {}, creates: 0,
    fail: {}, // ví dụ { trade: 'drop-after' | 'drop-before' | 'TRADE_RETCODE_NO_MONEY', create: {...}, deploy: {...} }
    follow: null, // hàm trả giá web hiện tại khi chạy xem thử
  };
  const newId = () => String(S.nextId++);

  // khách điền số tài khoản trên trang của MetaApi
  S.login = (id, { login = '900123', type = 'ACCOUNT_TRADE_MODE_DEMO', broken = false, investor = false, balance = 10000 } = {}) => {
    const a = S.accounts.get(id);
    Object.assign(a, { login, type, broken, investor, state: 'UNDEPLOYED', balance, positions: [], orders: [], deals: [], history: [] });
  };
  S.fill = (id, orderId) => { // lệnh chờ khớp
    const a = S.accounts.get(id); const i = a.orders.findIndex(o => o.id === orderId); const [o] = a.orders.splice(i, 1);
    a.positions.push({ id: o.id, type: o.type.includes('BUY') ? 'POSITION_TYPE_BUY' : 'POSITION_TYPE_SELL', symbol: o.symbol, volume: o.volume, openPrice: o.openPrice, currentPrice: o.openPrice, stopLoss: o.stopLoss, takeProfit: o.takeProfit, profit: 0, swap: 0, clientId: o.clientId, time: new Date().toISOString() });
    a.history.push({ ...o, state: 'ORDER_STATE_FILLED', positionId: o.id });
    a.deals.push({ id: newId(), positionId: o.id, orderId: o.id, entryType: 'DEAL_ENTRY_IN', price: o.openPrice, volume: o.volume, profit: 0, swap: 0, commission: 0, clientId: o.clientId, time: new Date().toISOString() });
  };
  S.close = (id, posId, reason = 'DEAL_REASON_TP', price) => {
    const a = S.accounts.get(id); const i = a.positions.findIndex(p => p.id === posId); const [p] = a.positions.splice(i, 1);
    const at = price || (reason === 'DEAL_REASON_TP' ? p.takeProfit : reason === 'DEAL_REASON_SL' ? p.stopLoss : p.type.endsWith('BUY') ? S.price.bid : S.price.ask);
    const profit = Math.round((p.type.endsWith('BUY') ? at - p.openPrice : p.openPrice - at) * 100 * p.volume * 100) / 100;
    a.balance += profit;
    a.deals.push({ id: newId(), positionId: p.id, entryType: 'DEAL_ENTRY_OUT', reason, price: at, volume: p.volume, profit, swap: 0, commission: 0, time: new Date().toISOString() });
  };

  function trade(a, b) {
    const done = extra => ({ numericCode: 10009, stringCode: 'TRADE_RETCODE_DONE', message: 'Request completed', ...extra });
    if (/^ORDER_TYPE_(BUY|SELL)(_LIMIT)?$/.test(b.actionType)) {
      const id = newId(); const buy = b.actionType.includes('BUY');
      const o = { id, type: b.actionType, symbol: b.symbol, volume: b.volume, openPrice: b.openPrice || (buy ? S.price.ask : S.price.bid), stopLoss: S.fail.noStops ? 0 : b.stopLoss, takeProfit: b.takeProfit, clientId: b.clientId, state: 'ORDER_STATE_PLACED', time: new Date().toISOString() };
      a.orders.push(o);
      if (!b.actionType.includes('LIMIT')) S.fill(a._id, id);
      return done({ orderId: id });
    }
    if (b.actionType === 'ORDER_CANCEL') {
      const i = a.orders.findIndex(o => o.id === b.orderId);
      if (i < 0) return { numericCode: 10013, stringCode: 'TRADE_RETCODE_INVALID', message: 'Order not found' };
      const [o] = a.orders.splice(i, 1); a.history.push({ ...o, state: 'ORDER_STATE_CANCELED' });
      return done({ orderId: b.orderId });
    }
    if (b.actionType === 'POSITION_CLOSE_ID') {
      if (!a.positions.some(p => p.id === b.positionId)) return { numericCode: 10036, stringCode: 'TRADE_RETCODE_POSITION_CLOSED', message: 'Position closed' };
      S.close(a._id, b.positionId, 'DEAL_REASON_EXPERT'); return done({ positionId: b.positionId });
    }
    if (b.actionType === 'POSITION_PARTIAL') {
      const p = a.positions.find(x => x.id === b.positionId); const rest = Math.round((p.volume - b.volume) * 100) / 100;
      const copy = { ...p, volume: rest }; p.volume = b.volume; S.close(a._id, p.id, 'DEAL_REASON_EXPERT'); a.positions.push(copy); return done({ positionId: b.positionId });
    }
    if (b.actionType === 'ORDER_MODIFY') { const o = a.orders.find(x => x.id === b.orderId); Object.assign(o, { openPrice: b.openPrice, stopLoss: b.stopLoss, takeProfit: b.takeProfit }); return done({ orderId: b.orderId }); }
    if (b.actionType === 'POSITION_MODIFY') { const p = a.positions.find(x => x.id === b.positionId); Object.assign(p, { stopLoss: b.stopLoss, takeProfit: b.takeProfit }); return done({ positionId: b.positionId }); }
    return { numericCode: 10013, stringCode: 'TRADE_RETCODE_INVALID', message: 'Invalid request' };
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    let raw = ''; for await (const c of req) raw += c;
    const send = (status, json) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(json === undefined ? '' : JSON.stringify(json)); };
    const p = decodeURIComponent(url.pathname);

    // trang nhập mật khẩu (giả), không cần khoá
    const page = p.match(/^\/secure-login\/([\w-]+)$/);
    if (page) {
      if (req.method === 'POST') { const f = new URLSearchParams(raw); S.login(page[1], { login: f.get('login') || '900123', type: f.get('type'), broken: f.get('broken') === '1' }); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(req.method === 'POST' ? '<h2>Trang giả lập: đã nhận. Quay lại web X Capital.</h2>'
        : '<h2>TRANG GIẢ LẬP (thay cho MetaApi)</h2><form method="post"><input name="login" placeholder="Số tài khoản" value="900123"><select name="type"><option value="ACCOUNT_TRADE_MODE_DEMO">demo</option><option value="ACCOUNT_TRADE_MODE_REAL">thật</option></select><label><input type="checkbox" name="broken" value="1">sai mật khẩu</label><button>Kết nối</button></form>');
      return;
    }
    const body = raw ? JSON.parse(raw) : null;
    S.calls.push({ method: req.method, path: p, body });
    if (req.headers['auth-token'] !== token) return send(401, { error: 'UnauthorizedError', message: 'bad token' });
    if (S.fail.all) return send(S.fail.all, { error: 'X', message: 'lỗi giả lập' });
    if (p === '/known-mt-servers/5/search') {
      const all = { 'Vi Du Ltd': ['ViDuGoc-Demo', 'ICMarketsSC-Demo'] };
      const q = url.searchParams.get('query').toLowerCase();
      return send(200, Object.fromEntries(Object.entries(all).filter(([b, s]) => `${b} ${s}`.toLowerCase().includes(q))));
    }
    if (p === '/users/current/accounts' && req.method === 'GET') return send(200, [...S.accounts.values()].filter(x => JSON.stringify([x.name, x.server, x.login]).includes(url.searchParams.get('query') || '')));
    if (p === '/users/current/accounts' && req.method === 'POST') {
      if (S.fail.create) return send(S.fail.create.status || 400, S.fail.create);
      if (body.login && body.password === 'sai') return send(400, { error: 'ValidationError', message: 'We failed to authenticate', details: 'E_AUTH' });
      const tx = req.headers['transaction-id'];
      if (S.fail.createLost) { const id = crypto.randomUUID(); S.accounts.set(id, { name: body.name, server: body.server, _id: id, state: 'DEPLOYED' }); return res.destroy(); }
      if (S.fail.accept202 > 0) { S.fail.accept202 -= 1; return send(202, { error: 'AcceptedError', metadata: { recommendedRetryTime: new Date().toISOString() } }); }
      if (!S.byTx.has(tx)) { const id = crypto.randomUUID(); S.creates += 1; S.byTx.set(tx, id); const { password, ...rest } = body; S.accounts.set(id, { ...rest, _id: id, state: 'DRAFT', region: 'vint-hill' });
        if (body.login) S.login(id, { login: body.login, type: body.login.startsWith('777') ? 'ACCOUNT_TRADE_MODE_REAL' : undefined }); }
      return send(201, { id: S.byTx.get(tx), state: S.accounts.get(S.byTx.get(tx)).state });
    }
    const m = p.match(/^\/users\/current\/accounts\/([\w-]+)(\/.*)?$/);
    const a = m && S.accounts.get(m[1]);
    if (!a) return send(404, { error: 'NotFoundError', message: 'Trading account not found' });
    const sub = m[2] || '';
    if (sub === '' && req.method === 'GET') return send(200, { _id: a._id, login: a.login, server: a.server, state: a.state, region: a.region, connectionStatus: a.state === 'DEPLOYED' ? (a.broken ? 'DISCONNECTED_FROM_BROKER' : 'CONNECTED') : 'DISCONNECTED' });
    if (sub === '' && req.method === 'DELETE') { if (S.fail.remove) return send(500, { error: 'X' }); S.accounts.delete(a._id); return send(204); }
    if (sub === '/configuration-link') return send(200, { configurationLink: S.badLink || `${S.base}/secure-login/${a._id}` });
    if (sub === '/deploy') { if (S.fail.deploy) return send(400, S.fail.deploy); a.state = 'DEPLOYED'; return send(204); }
    if (sub === '/undeploy') { a.state = 'UNDEPLOYED'; return send(204); }
    if (a.state !== 'DEPLOYED' || a.broken) return send(404, { error: 'NotFoundError', message: 'not connected' });
    if (S.follow) { const mid = S.follow() || 3715; S.price = { bid: mid - 0.1, ask: mid + 0.1 };
      // xem thử: lệnh chờ tự khớp, chạm SL/TP tự đóng
      for (const o of [...a.orders]) if (o.type.includes('BUY') ? S.price.ask <= o.openPrice : S.price.bid >= o.openPrice) S.fill(a._id, o.id);
      for (const x of [...a.positions]) { const buy = x.type.endsWith('BUY'); const p = buy ? S.price.bid : S.price.ask;
        if (buy ? p >= x.takeProfit : p <= x.takeProfit) S.close(a._id, x.id, 'DEAL_REASON_TP'); else if (buy ? p <= x.stopLoss : p >= x.stopLoss) S.close(a._id, x.id, 'DEAL_REASON_SL'); } }
    for (const x of a.positions) { x.currentPrice = x.type.endsWith('BUY') ? S.price.bid : S.price.ask; x.profit = Math.round((x.type.endsWith('BUY') ? x.currentPrice - x.openPrice : x.openPrice - x.currentPrice) * 100 * x.volume * 100) / 100; }
    const floating = a.positions.reduce((s, x) => s + x.profit, 0);
    if (sub === '/account-information') return send(200, { platform: 'mt5', broker: 'GTC Global Trade Capital', currency: 'USD', server: a.server, balance: a.balance, equity: a.balance + floating, leverage: 100, margin: a.positions.length ? 107.6 : 0, freeMargin: a.balance + floating - (a.positions.length ? 107.6 : 0), marginMode: 'ACCOUNT_MARGIN_MODE_RETAIL_HEDGING', marginLevel: a.positions.length ? (a.balance + floating) / 1.076 : 0, tradeAllowed: true, investorMode: a.investor, name: 'Khach Thu', guard: 3, login: Number(a.login), type: a.type });
    if (sub === '/positions') return send(200, a.positions);
    if (sub === '/orders') return send(200, a.orders);
    if (sub === '/symbols') return send(200, S.symbols);
    if (sub.endsWith('/specification')) return send(200, { symbol: sub.split('/')[2], tickSize: 0.01, point: 0.01, digits: 2, minVolume: 0.01, maxVolume: 50, volumeStep: 0.01, contractSize: 100, profitCurrency: 'USD', tradeMode: 'SYMBOL_TRADE_MODE_FULL', stopsLevel: 0, allowedExpirationModes: ['SYMBOL_EXPIRATION_GTC', 'SYMBOL_EXPIRATION_SPECIFIED'], ...S.specPatch });
    if (sub.endsWith('/current-price')) return send(200, { ...S.price, profitTickValue: 1, lossTickValue: 1, time: new Date(Date.now() - S.quoteAgeMs).toISOString() });
    if (sub.endsWith('/candles')) {
      const mid = S.price.bid; const t0 = Math.floor(Date.now() / 300000) * 300000; let c = mid; const out = [];
      for (let i = 0; i < 150; i++) { const o = c + Math.sin(i * 1.7) * 1.4; out.unshift({ time: new Date(t0 - i * 300000).toISOString(), open: o, close: c, high: Math.max(o, c) + 0.8, low: Math.min(o, c) - 0.8 }); c = o; }
      return send(200, out);
    }
    let h = sub.match(/^\/history-deals\/position\/(.+)$/); if (h) return send(200, a.deals.filter(d => d.positionId === h[1]));
    h = sub.match(/^\/history-orders\/ticket\/(.+)$/); if (h) return send(200, a.history.filter(o => o.id === h[1]));
    if (sub.startsWith('/history-deals/time/')) return send(200, a.deals);
    if (sub.startsWith('/history-orders/time/')) return send(200, a.history);
    if (sub === '/trade') {
      const f = S.fail.trade;
      if (f === 'drop-before') return res.destroy();
      if (f === 'http-500') return send(500, { error: 'InternalError', message: 'x' });
      if (f && f !== 'drop-after') return send(200, { numericCode: 1, stringCode: f, message: f });
      const out = trade(a, body);
      if (f === 'drop-after') return res.destroy(); // sàn đã nhận nhưng web không nghe được trả lời
      return send(200, out);
    }
    return send(404, { error: 'NotFoundError', message: `no ${sub}` });
  }

  const server = http.createServer((req, res) => handle(req, res).catch(err => { console.error('[fake]', err); res.destroy(); }));
  S.listen = port => new Promise(r => server.listen(port, '127.0.0.1', () => { S.base = `http://127.0.0.1:${server.address().port}`; r(S.base); }));
  S.stop = () => { server.closeAllConnections(); return new Promise(r => server.close(r)); };
  return S;
}

module.exports = { createFake };

if (require.main === module) {
  const S = createFake();
  let web = 0;
  S.follow = () => web;
  const pull = () => fetch(`${process.env.WEB_URL || 'http://127.0.0.1:39331'}/api/market/ticker24h?symbol=XAUUSD`).then(r => r.json()).then(j => { web = Number(j.data?.price ?? j.price ?? j.lastPrice ?? j.data?.lastPrice) || web; }).catch(() => {});
  setInterval(pull, 3000); pull();
  S.listen(Number(process.argv[2]) || 39401).then(u => console.log('MetaApi giả lập:', u));
}
