// Trade Quality (0–100) của MỘT lệnh cụ thể, chấm từ số đo thật lúc phân tích — không có điểm nền cố định.
// Mỗi mục trả về số điểm + lý do kèm con số, để người dùng thấy vì sao lệnh được điểm cao hay thấp.
//
//  A. Đồng thuận đa khung          tối đa 30
//  B. Sức mạnh tín hiệu chỉ báo     tối đa 25
//  C. Chất lượng điểm vào           tối đa 30  (R:R thật tới TP1, số mốc hội tụ, vị trí trong vùng giá, SL so với ATR)
//  D. Động lượng phù hợp            tối đa 15  (RSI không quá đà, MACD cùng chiều)
//  Trừ điểm: tin USD mạnh sát giờ, phân kỳ RSI ngược chiều, ADX quá yếu.
const r1 = v => Math.round(v * 10) / 10;
const vi = d => (d === 'BUY' ? 'MUA' : d === 'SELL' ? 'BÁN' : 'ĐỨNG NGOÀI');

function scoreQuality({ direction, mtf, labels, indicatorScore, indicators = {}, zone, setup, divergence, adx, news }) {
  const buy = direction === 'BUY';
  const parts = [];
  const add = (label, points, max, reason) => parts.push({ label, points: Math.round(points), max, reason });

  // A. đa khung
  const tfPts = (d, full, half) => (d === direction ? full : d === 'WAIT' ? half : 0);
  const a = tfPts(mtf.bias, 12, 5) + tfPts(mtf.setup, 10, 4) + tfPts(mtf.entry, 8, 0);
  add('Đồng thuận đa khung', a, 30, `${labels.higher} ${vi(mtf.bias)}, ${labels.setup} ${vi(mtf.setup)}, ${labels.entry} ${vi(mtf.entry)}`);

  // B. sức mạnh chỉ báo (điểm phiếu của thuật toán chỉ báo trên khung vào lệnh, tối đa khoảng ±10)
  const sig = Math.min(25, Math.abs(Number(indicatorScore) || 0) * 2.5);
  add('Sức mạnh tín hiệu chỉ báo', sig, 25, `${Math.abs(Number(indicatorScore) || 0)} phiếu chỉ báo cùng chiều ${vi(direction)} (EMA, MACD, RSI, vị trí giá, đánh giá TradingView)`);

  // C. điểm vào
  let c = 0; const why = [];
  const rr = Number(setup?.rr?.[0]);
  const rrPts = rr >= 2 ? 12 : rr >= 1.5 ? 9 : rr >= 1.2 ? 5 : 0; c += rrPts; why.push(`R:R tới TP1 = 1:${Number.isFinite(rr) ? rr : '--'}`);
  const conf = setup?.entryType === 'pullback' ? (setup.confluenceCount ?? (setup.confluence || []).length) : 0;
  const confPts = conf >= 3 ? 8 : conf === 2 ? 5 : conf === 1 ? 2 : 0; c += confPts;
  why.push(conf ? `vùng vào hội tụ ${conf} mốc (${setup.confluence.join(' + ')})` : 'vào theo giá hiện tại, không có vùng hội tụ');
  const goodZone = buy ? zone === 'discount' : zone === 'premium';
  const badZone = buy ? zone === 'premium' : zone === 'discount';
  const zonePts = goodZone ? 6 : badZone ? 0 : 3; c += zonePts;
  why.push(`${buy ? 'mua' : 'bán'} ở vùng ${zone === 'premium' ? 'premium (giá cao)' : zone === 'discount' ? 'discount (giá thấp)' : 'cân bằng'}`);
  const slAtr = Number(setup?.stopAtr);
  const slPts = slAtr >= 1.2 && slAtr <= 2.5 ? 4 : slAtr >= 1 && slAtr < 1.2 ? 2 : 0; c += slPts;
  why.push(`SL = ${Number.isFinite(slAtr) ? slAtr : '--'} ATR`);
  add('Chất lượng điểm vào', c, 30, why.join('; '));

  // D. động lượng
  let d = 0; const dwhy = [];
  const rsi = Number(indicators.rsi);
  if (Number.isFinite(rsi)) {
    const ok = buy ? rsi >= 50 && rsi <= 68 : rsi <= 50 && rsi >= 32;
    const edge = buy ? (rsi > 45 && rsi < 50) || (rsi > 68 && rsi <= 72) : (rsi < 55 && rsi > 50) || (rsi < 32 && rsi >= 28);
    d += ok ? 8 : edge ? 4 : 0;
    dwhy.push(`RSI ${r1(rsi)}${buy && rsi > 72 ? ' quá mua' : !buy && rsi < 28 ? ' quá bán' : ''}`);
  }
  const macd = Number(indicators.macd), macdSig = Number(indicators.macdSignal);
  if (Number.isFinite(macd) && Number.isFinite(macdSig)) {
    const agree = buy ? macd > macdSig : macd < macdSig;
    d += agree ? 7 : 0;
    dwhy.push(`MACD ${macd > macdSig ? 'trên' : 'dưới'} đường tín hiệu${agree ? '' : ' (ngược chiều lệnh)'}`);
  }
  add('Động lượng phù hợp', d, 15, dwhy.join('; ') || 'thiếu dữ liệu RSI/MACD');

  // Trừ điểm
  if (news && news.minutes > -30 && news.minutes < 60) {
    add('Rủi ro tin tức', -15, 0, `tin USD mạnh "${news.title}" ${news.minutes >= 0 ? `sau ${news.minutes} phút` : `vừa ra ${-news.minutes} phút trước`}`);
  }
  if (divergence && ((buy && divergence.type === 'bearish') || (!buy && divergence.type === 'bullish'))) {
    add('Phân kỳ ngược chiều', -8, 0, divergence.text);
  }
  if (Number.isFinite(Number(adx)) && Number(adx) < 18) add('Xu hướng yếu', -5, 0, `ADX ${r1(Number(adx))} dưới 18`);

  const total = Math.max(0, Math.min(100, parts.reduce((s, p) => s + p.points, 0)));
  return { score: total, parts };
}

function qualityLines(q) {
  return q.parts.map(p => (p.max ? `${p.label}: ${p.points}/${p.max} — ${p.reason}` : `${p.label}: ${p.points} — ${p.reason}`));
}

module.exports = { scoreQuality, qualityLines };
