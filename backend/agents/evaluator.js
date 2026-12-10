// Đo hiệu quả THẬT của đội Agent: chấm lại từng dòng trong nhật ký quyết định bằng giá thật xảy ra sau đó.
//
// Mỗi quyết định có một kế hoạch:
//  - "Lệnh AI duyệt": decision BUY/SELL với vùng vào, SL, TP.
//  - "Kế hoạch AI từ chối": decision WAIT nhưng kế hoạch theo dõi HỢP LỆ (R:R đạt chuẩn) — tức AI đã chọn
//    đứng ngoài. Nếu nhóm này lãi hơn nhóm được duyệt, AI đang làm hại chứ không giúp.
//  - Kế hoạch không hợp lệ (công thức tự loại) thì không chấm.
// Quy tắc chấm (giống backtest): lệnh giới hạn ở giữa vùng vào, chờ khớp tới valid_until (giá phải đi qua
// vùng vào trước khi tới SL, nên nến chạm cả hai = khớp rồi thua); khớp rồi thì tới SL hoặc TP1, cùng một nến chạm cả hai → tính THUA; quá 48 giờ → tính theo giá đóng.
const MAX_HOLD_MS = 48 * 3600e3;
const COST = 0.4;
const FUTURES = 'https://fapi.binance.com/fapi/v1/klines';

function planOf(row) {
  if ((row.decision === 'BUY' || row.decision === 'SELL') && row.entry_zone && Number.isFinite(row.stop_loss)) {
    return { group: 'approved', dir: row.decision, from: row.entry_zone.from, to: row.entry_zone.to, sl: row.stop_loss, tp: row.take_profit?.[0], validUntil: row.valid_until };
  }
  const w = row.watch_plan;
  if (row.decision === 'WAIT' && w && w.valid && w.entry_zone && w.valid_until && row.engine === 'agents') {
    return { group: 'rejected', dir: w.direction, from: w.entry_zone.from, to: w.entry_zone.to, sl: w.stop_loss, tp: w.take_profit?.[0], validUntil: w.valid_until };
  }
  return null;
}

/**
 * Chấm một kế hoạch trên dãy nến (cùng thang giá với kế hoạch), bắt đầu SAU thời điểm phân tích.
 * Trả về { status: 'pending'|'not_filled'|'win'|'loss'|'timeout'|'invalid', r }.
 */
function evaluatePlan(plan, bars, nowMs = Date.now()) {
  const buy = plan.dir === 'BUY';
  const entry = (plan.from + plan.to) / 2;
  const R = Math.abs(entry - plan.sl);
  const expire = new Date(plan.validUntil).getTime();
  if (!(R > 0) || !Number.isFinite(plan.tp)) return { status: 'invalid', r: null };
  let i = 0; let filledAt = -1;
  for (; i < bars.length && bars[i].t <= expire; i++) {
    const b = bars[i];
    if (buy ? b.l <= entry : b.h >= entry) { filledAt = i; break; }
  }
  if (filledAt < 0) return { status: nowMs < expire ? 'pending' : 'not_filled', r: 0 };
  const end = bars[filledAt].t + MAX_HOLD_MS;
  for (i = filledAt; i < bars.length && bars[i].t <= end; i++) {
    const b = bars[i];
    const hitSl = buy ? b.l <= plan.sl : b.h >= plan.sl;
    const hitTp = buy ? b.h >= plan.tp : b.l <= plan.tp;
    if (hitSl) return { status: 'loss', r: (-R - COST) / R };
    if (hitTp) return { status: 'win', r: (Math.abs(plan.tp - entry) - COST) / R };
  }
  if (nowMs < end) return { status: 'pending', r: null };
  const last = bars[Math.min(i, bars.length) - 1];
  return { status: 'timeout', r: (((last.c - entry) * (buy ? 1 : -1)) - COST) / R };
}

function summarize(items) {
  const done = items.filter(x => ['win', 'loss', 'timeout'].includes(x.status));
  const wins = done.filter(x => x.r > 0).length;
  const total = done.reduce((a, x) => a + x.r, 0);
  return {
    plans: items.length,
    filled: done.length,
    notFilled: items.filter(x => x.status === 'not_filled').length,
    pending: items.filter(x => x.status === 'pending').length,
    wins, losses: done.length - wins,
    winRate: done.length ? Math.round(1000 * wins / done.length) / 10 : null,
    avgR: done.length ? Math.round(1000 * total / done.length) / 1000 : null,
    totalR: Math.round(100 * total) / 100,
  };
}

async function fetchBars(startMs, endMs) {
  const out = []; let from = startMs;
  while (from < endMs && out.length < 6000) {
    const url = `${FUTURES}?symbol=XAUUSDT&interval=5m&startTime=${from}&endTime=${endMs}&limit=1500`;
    const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rows = await res.json();
    if (!Array.isArray(rows) || !rows.length) break;
    rows.forEach(r => out.push({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4] }));
    from = rows[rows.length - 1][0] + 1;
    if (rows.length < 1500) break;
  }
  return out;
}

function createEvaluator({ getBars = fetchBars, now = () => Date.now() } = {}) {
  const resolved = new Map();   // dòng đã có kết quả cuối thì không chấm lại
  return async function performance(rows) {
    const items = [];
    for (const row of rows) {
      const plan = planOf(row);
      if (!plan) continue;
      const key = `${row.at}|${row.tf}`;
      let res = resolved.get(key);
      if (!res) {
        const basis = Number(row.basis) || 0;
        const p = { ...plan, from: plan.from - basis, to: plan.to - basis, sl: plan.sl - basis, tp: plan.tp - basis };   // về thang giá nguồn nến
        const start = new Date(row.at).getTime();
        const end = Math.min(now(), new Date(plan.validUntil).getTime() + MAX_HOLD_MS);
        try {
          const bars = (await getBars(start, end)).filter(b => b.t >= start);
          res = evaluatePlan(p, bars, now());
        } catch (err) { res = { status: 'pending', r: null, error: err.message }; }
        if (!['pending'].includes(res.status)) resolved.set(key, res);
      }
      items.push({ at: row.at, tf: row.tf, group: plan.group, dir: plan.dir, confidence: row.confidence, ...res });
    }
    return {
      approved: summarize(items.filter(x => x.group === 'approved')),
      rejected: summarize(items.filter(x => x.group === 'rejected')),
      byTimeframe: Object.fromEntries(['H1', 'H4'].map(tf => [tf, summarize(items.filter(x => x.group === 'approved' && x.tf === tf))])),
      recent: items.slice(-30).reverse(),
      note: 'approved = lệnh AI duyệt; rejected = kế hoạch hợp lệ nhưng AI chọn đứng ngoài. Cần ít nhất 30–50 lệnh đã khớp mới có ý nghĩa thống kê.',
      evaluatedAt: new Date(now()).toISOString(),
    };
  };
}

module.exports = { evaluatePlan, planOf, summarize, createEvaluator, fetchBars };
