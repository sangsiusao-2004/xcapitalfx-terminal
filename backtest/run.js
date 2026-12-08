// Sinh tín hiệu tại mỗi mốc đóng nến 5 phút bằng đúng thuật toán của dự án.
const fs = require('fs');
const { loadAlgo, technicals, makeAgg, TF, goldOpen } = require('./engine');
const A = loadAlgo();
const risk = { balance: 1000, riskPercent: 1 };
const sym = process.argv[2];
const gold = sym === 'XAUUSDT';
let K = JSON.parse(fs.readFileSync(`${__dirname}/${sym}.json`));
if (gold) K = K.filter(k => goldOpen(k[0]));

const aggs = { '5m': makeAgg(TF['5m']), '15m': makeAgg(TF['15m']), '1h': makeAgg(TF['1h']) };
const DAY = 86400000;
let day = null, dayHi, dayLo, dayOpen, prevClose = null, lastClose = null;
let q = [];          // cửa sổ 24h cho BTC
const out = [];

function contextBTC(tf, price) {
  const candles = aggs[tf].window(tf === '5m' ? 200 : 300).map(b => ({ time: b[0] / 1000, open: b[1], high: b[2], low: b[3], close: b[4], volume: b[5] }));
  const closes = candles.map(c => c.close);
  let high = -Infinity, low = Infinity; for (const k of q) { if (k[2] > high) high = k[2]; if (k[3] < low) low = k[3]; }
  const open = q[0][1];
  const t = {
    ema20: A.ema(closes.slice(-120), 20), ema50: A.ema(closes.slice(-180), 50), ema200: A.ema(closes.slice(-260), 200),
    rsi: A.rsi(closes), atr: A.atr(candles),
    macd: A.ema(closes.slice(-120), 12) - A.ema(closes.slice(-120), 26),
    macdSignal: A.ema(closes.slice(-80).map((_, idx, arr) => {
      const s = closes.slice(Math.max(0, closes.length - arr.length + idx - 26), closes.length - arr.length + idx + 1);
      return A.ema(s, 12) - A.ema(s, 26);
    }), 9),
  };
  return { price, open, high, low, change: (price - open) / open * 100, volume: 0, range: Math.max(high - low, price * 0.002), candles, technicals: t };
}

for (let i = 0; i < K.length; i++) {
  const k = K[i];
  const d = Math.floor((k[0] + 2 * 3600000) / DAY);  // ngày giao dịch đổi lúc 22:00 UTC
  if (d !== day) { if (day !== null) prevClose = lastClose; day = d; dayOpen = k[1]; dayHi = k[2]; dayLo = k[3]; }
  else { dayHi = Math.max(dayHi, k[2]); dayLo = Math.min(dayLo, k[3]); }
  lastClose = k[4];
  for (const a of Object.values(aggs)) a.add(k);
  if (!gold) { q.push(k); if (q.length > 1440) q.shift(); }
  if ((k[0] + 60000) % TF['5m'] !== 0) continue;
  if (aggs['1h'].size() < 300 || prevClose === null) continue;

  const price = k[4];
  const analyses = {};
  for (const tf of ['1h', '15m', '5m']) {
    let ctx;
    if (gold) {
      const t = technicals(aggs[tf].window(450));
      ctx = { price, open: dayOpen, high: dayHi, low: dayLo, change: (price - prevClose) / prevClose * 100, volume: 0,
        range: Math.max(dayHi - dayLo, price * 0.002), candles: [], technicals: t };
    } else ctx = contextBTC(tf, price);
    analyses[tf] = A.analyzeMarketContext(ctx, risk);
  }
  analyses.selected = analyses['5m'];
  const s = A.applyMultiTimeframeFilter(analyses);
  out.push({ i, t: k[0] + 60000, price, dir: s.direction, entry: s.entry, sl: s.stopLoss, tp: [s.takeProfit1, s.takeProfit2, s.takeProfit3], conf: s.confidence, aligned: s.mtf.aligned });
}
fs.writeFileSync(`${__dirname}/signals-${sym}.json`, JSON.stringify(out));
const c = out.reduce((m, s) => ((m[s.dir] = (m[s.dir] || 0) + 1), m), {});
console.log(sym, out.length, c);
