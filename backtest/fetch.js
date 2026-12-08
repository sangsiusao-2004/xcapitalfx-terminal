// Tải nến 1 phút công khai từ Binance (không gửi thông tin người dùng).
const fs = require('fs');
const DAY = 86400000;
async function pull(base, symbol, limit, from, to) {
  const out = [];
  let t = from;
  while (t < to) {
    const url = `${base}?symbol=${symbol}&interval=1m&startTime=${t}&limit=${limit}`;
    let res;
    for (let i = 0; i < 5; i++) {
      res = await fetch(url).catch(() => null);
      if (res && res.ok) break;
      await new Promise(r => setTimeout(r, 3000 * (i + 1)));
    }
    if (!res || !res.ok) throw new Error('fetch failed ' + url);
    const rows = await res.json();
    if (!rows.length) break;
    for (const r of rows) out.push([r[0], +r[1], +r[2], +r[3], +r[4], +r[5]]);
    t = rows[rows.length - 1][0] + 60000;
    await new Promise(r => setTimeout(r, 120));
  }
  fs.writeFileSync(`${__dirname}/${symbol}.json`, JSON.stringify(out));
  console.log(symbol, out.length, new Date(out[0][0]).toISOString(), new Date(out.at(-1)[0]).toISOString());
}
(async () => {
  const to = Date.now();
  await pull('https://fapi.binance.com/fapi/v1/klines', 'XAUUSDT', 1000, to - 365 * DAY, to);
  await pull('https://api.binance.com/api/v3/klines', 'BTCUSDT', 1000, to - 365 * DAY, to);
})().catch(e => { console.error(e.message); process.exit(1); });
