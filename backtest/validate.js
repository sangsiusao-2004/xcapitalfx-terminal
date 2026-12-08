// So chỉ báo tự tính với số TradingView trả về cùng thời điểm.
const { technicals } = require('./engine');
(async () => {
  for (const sym of [['api.binance.com/api/v3', 'BTCUSDT', 'crypto', 'BINANCE:BTCUSDT'], ['api.binance.com/api/v3', 'ETHUSDT', 'crypto', 'BINANCE:ETHUSDT'], ['api.binance.com/api/v3', 'SOLUSDT', 'crypto', 'BINANCE:SOLUSDT']]) {
    for (const [tf, sfx] of [['5m', '5'], ['15m', '15'], ['1h', '60']]) {
      const cols = ['Recommend.All', 'Recommend.MA', 'Recommend.Other', 'RSI', 'MACD.macd', 'MACD.signal', 'EMA20', 'EMA50', 'EMA200', 'ADX'].map(c => `${c}|${sfx}`);
      const [k, tv] = await Promise.all([
        fetch(`https://${sym[0]}/klines?symbol=${sym[1]}&interval=${tf}&limit=700`).then(r => r.json()),
        fetch(`https://scanner.tradingview.com/${sym[2]}/scan`, { method: 'POST', body: JSON.stringify({ symbols: { tickers: [sym[3]] }, columns: cols }) }).then(r => r.json()),
      ]);
      const t = technicals(k.map(r => [r[0], +r[1], +r[2], +r[3], +r[4], +r[5]]));
      const d = tv.data[0].d;
      const mine = [t.recommendAll, t.recommendMa, t.recommendOther, t.rsi, t.macd, t.macdSignal, t.ema20, t.ema50, t.ema200, t.adx];
      console.log(sym[1], tf, cols.map((c, i) => `${c.split('|')[0].replace('Recommend', 'Rec')} ${(+mine[i]).toFixed(2)}/${(+d[i]).toFixed(2)}`).join(' | '));
    }
  }
})();
