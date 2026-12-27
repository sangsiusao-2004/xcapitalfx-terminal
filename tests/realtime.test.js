// Luồng giá đẩy, giới hạn không làm giá đứng hình, và bộ nhớ đệm file tĩnh. Không gọi mạng ngoài.
const assert = require('assert');
const http = require('http');
const path = require('path');
const at = p => require(path.join(__dirname, '..', 'backend', p));

const PORT = 39226;
process.env.PORT = String(PORT);
const market = at('services/marketService.js');
let calls = 0;
let binanceDown = false;
let price = 3700;
let goldHangs = false;
market.getTickers24h = async list => {
  calls++;
  if (goldHangs && list.includes('XAU')) return new Promise(() => {});
  if (binanceDown && list.includes('BTC')) throw new Error('nguồn lỗi');
  return list.split(',').map(symbol => ({ symbol, price: symbol === 'XAUUSD' ? price : 1, change: 0, high: 1, low: 1, status: 'live', receivedAt: new Date().toISOString() }));
};
market.getTicker24h = async symbol => ({ symbol, price });
const { server } = at('server.js');
const stream = at('services/quoteStream.js');
const wait = ms => new Promise(r => setTimeout(r, ms));

const get = (p, headers = {}) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port: PORT, path: p, headers }, res => { let raw = ''; res.on('data', c => { raw += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, raw })); }).on('error', reject);
});
const open = () => new Promise((resolve, reject) => {
  const client = { text: '' };
  client.req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/market/stream' }, res => { client.headers = res.headers; res.on('data', c => { client.text += c; }); res.on('error', () => {}); resolve(client); });
  client.req.on('error', err => { if (!client.headers) reject(err); });
});

(async () => {
  if (!server.listening) await new Promise(r => server.once('listening', r));

  for (let i = 0; i < 300; i++) assert.strictEqual((await get('/api/market/ticker24h?symbol=XAUUSD')).status, 200, `lượt ${i + 1} bị chặn`);
  console.log('  ✓ 300 lượt hỏi giá trong 5 phút (một tab bình thường) không bị chặn');

  calls = 0;
  const a = await open(); const b = await open(); const c = await open();
  await wait(300);
  assert(/text\/event-stream/.test(a.headers['content-type']) && /no-transform/.test(a.headers['cache-control']));
  for (const x of [a, b, c]) assert(/event: quotes/.test(x.text) && /XAUUSD/.test(x.text), 'mở là có giá ngay');
  assert(calls <= 2, `ba khách chỉ tốn một lượt hỏi nguồn (2 nhóm mã), thực tế ${calls}`);
  a.text = '';
  price = 3701; binanceDown = true;
  await wait(2300);
  const sent = JSON.parse(a.text.match(/event: quotes\ndata: (.*)/)[1]);
  assert.deepStrictEqual(sent.map(q => q.symbol), ['XAUUSD'], 'chỉ gửi mã đổi giá, và Binance lỗi không chặn giá vàng');
  console.log('  ✓ nhiều khách dùng chung một lượt hỏi; chỉ gửi mã đổi giá; một nguồn lỗi không kéo nguồn kia');

  goldHangs = true; binanceDown = false; await wait(2100); // lượt vàng kế tiếp treo hẳn
  const btc = () => stream._okAt.get('BTCUSDT'); const xau = () => stream._okAt.get('XAUUSD');
  const [b0, x0] = [btc(), xau()];
  await wait(2500);
  assert(btc() > b0 && xau() === x0, 'nguồn vàng treo thì giá coin vẫn chạy');
  goldHangs = false; await wait(6500);
  assert(xau() > x0, 'nguồn vàng treo thì bỏ lượt và tự lấy lại');
  console.log('  ✓ nguồn vàng treo không kéo giá coin; quá giờ thì tự lấy lại');

  [a, b, c].forEach(x => x.req.destroy());
  await wait(2300);
  assert.strictEqual(stream._clients.size, 0);
  calls = 0;
  await wait(2300);
  assert.strictEqual(calls, 0, 'không ai xem thì ngừng hỏi nguồn');
  console.log('  ✓ đóng hết cửa sổ thì máy chủ ngừng hỏi giá');

  const v = await get('/css/terminal.css?v=1');
  assert(/immutable/.test(v.headers['cache-control']));
  const plain = await get('/css/terminal.css');
  assert.strictEqual(plain.headers['cache-control'], 'no-cache');
  const again = await get('/css/terminal.css', { 'if-none-match': plain.headers.etag });
  assert.strictEqual(again.status, 304);
  assert.strictEqual(again.raw, '');
  assert.strictEqual((await get('/.env?v=1')).status, 404);
  console.log('  ✓ file có ?v= được giữ lâu, file khác hỏi lại bằng ETag, file nhạy cảm vẫn 404');

  console.log('\n5 kiểm thử giá trực tiếp và bộ nhớ đệm đạt');
  server.close(); server.closeAllConnections?.();
})().catch(err => { console.error('✗', err.stack || err.message); process.exit(1); });
