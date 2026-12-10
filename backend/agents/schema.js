// Kiểm tra JSON của từng Agent và ghép KẾT QUẢ CUỐI theo định dạng chuẩn.
// Các luật an toàn được ÉP ở đây (không tin vào lời AI):
//  - Entry/SL/TP luôn lấy từ kế hoạch do levels.js tính; AI không sửa được con số.
//  - Không chọn kế hoạch không hợp lệ; Risk Judge chỉ được giữ nguyên hoặc hạ về WAIT, không đổi chiều.
//  - Điểm tin cậy = tổng các mục có lý do (AI chấm 4 mục) + 2 mục hệ thống tự tính (R:R, lịch sử backtest).
//    Thiếu lý do hoặc điểm ngoài thang → mục đó bị coi là 0. Điểm thấp hơn ngưỡng → hạ về WAIT.
const ENUM = {
  bias: ['TĂNG', 'GIẢM', 'ĐI NGANG'],
  biasHtf: ['TĂNG', 'GIẢM', 'ĐI NGANG', 'THIẾU DỮ LIỆU'],
  alignment: ['ĐỒNG THUẬN', 'XUNG ĐỘT', 'TRUNG TÍNH'],
  eventRisk: ['CAO', 'TRUNG BÌNH', 'THẤP'],
  macroBias: ['TĂNG', 'GIẢM', 'TRUNG TÍNH'],
  strength: ['MẠNH', 'VỪA', 'YẾU'],
  decision: ['BUY', 'SELL', 'WAIT'],
  plan: ['PLAN_BUY', 'PLAN_SELL'],
};
const SCORE_MAX = { trend_alignment: 25, structure_momentum: 20, macro_alignment: 20, event_risk: 15 };

const str = (v, max = 600) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const up = v => str(v, 40).toUpperCase();
function pick(v, allowed, field, errors) {
  const s = up(v);
  const hit = allowed.find(a => s === a || s.startsWith(`${a}:`) || s.startsWith(`${a} `));
  if (!hit) errors.push(`${field}: "${str(v, 40)}" không hợp lệ`);
  return hit || null;
}
const list = (v, n = 5) => (Array.isArray(v) ? v.map(x => str(x, 300)).filter(Boolean).slice(0, n) : []);

// ---------------------------------------------------------------- từng Agent
const VALIDATORS = {
  technical(o) {
    const e = [];
    const out = {
      bias_tf: pick(o.bias_tf, ENUM.bias, 'bias_tf', e),
      bias_htf: pick(o.bias_htf, ENUM.biasHtf, 'bias_htf', e),
      alignment: pick(o.alignment, ENUM.alignment, 'alignment', e),
      momentum: str(o.momentum), key_levels: str(o.key_levels),
      plan_buy_technical: str(o.plan_buy_technical), plan_sell_technical: str(o.plan_sell_technical),
      summary: str(o.summary, 900),
    };
    if (!out.summary) e.push('summary trống');
    return { value: out, errors: e };
  },
  macro(o) {
    const e = [];
    const out = {
      usd_dxy: str(o.usd_dxy), yields: str(o.yields), fed_policy: str(o.fed_policy), data_surprises: str(o.data_surprises),
      geopolitics_risk: str(o.geopolitics_risk),
      event_risk: pick(o.event_risk, ENUM.eventRisk, 'event_risk', e),
      event_risk_reason: str(o.event_risk_reason),
      macro_bias_gold: pick(o.macro_bias_gold, ENUM.macroBias, 'macro_bias_gold', e),
      summary: str(o.summary, 900),
    };
    if (!out.summary) e.push('summary trống');
    return { value: out, errors: e };
  },
  bull(o) { return VALIDATORS.side(o); },
  bear(o) { return VALIDATORS.side(o); },
  side(o) {
    const e = [];
    const out = { thesis: str(o.thesis), evidence: list(o.evidence), weaknesses: list(o.weaknesses, 3), strength: pick(o.strength, ENUM.strength, 'strength', e) };
    if (!out.thesis) e.push('thesis trống');
    if (out.evidence.length < 2) e.push('cần ít nhất 2 bằng chứng');
    return { value: out, errors: e };
  },
  trader(o) {
    const e = [];
    const decision = pick(o.decision, ENUM.decision, 'decision', e);
    const out = { decision, plan_id: decision === 'BUY' ? 'PLAN_BUY' : decision === 'SELL' ? 'PLAN_SELL' : null, reasoning: str(o.reasoning, 900), debate_summary: str(o.debate_summary, 900), invalidation: str(o.invalidation) };
    if (o.plan_id && out.plan_id && up(o.plan_id) !== out.plan_id) e.push('plan_id không khớp decision');
    if (!out.reasoning) e.push('reasoning trống');
    return { value: out, errors: e };
  },
  riskJudge(o) {
    const e = [];
    const scores = {};
    for (const [k, max] of Object.entries(SCORE_MAX)) {
      const s = o.scores && o.scores[k];
      const n = Number(s && s.score);
      const reason = str(s && s.reason, 300);
      // Không có lý do có nội dung (ít nhất 12 ký tự và có chữ số) → không công nhận điểm.
      const ok = Number.isFinite(n) && n >= 0 && n <= max && Number.isInteger(n) && reason.length >= 12 && /\d/.test(reason);
      if (!ok) e.push(`điểm ${k} không hợp lệ hoặc thiếu lý do có số liệu`);
      scores[k] = { score: ok ? n : 0, max, reason: reason || 'không có lý do', accepted: ok };
    }
    const out = {
      final_decision: pick(o.final_decision, ENUM.decision, 'final_decision', e),
      scored_plan: pick(o.scored_plan, ENUM.plan, 'scored_plan', e),
      downgrade_reason: str(o.downgrade_reason) || null,
      scores,
      risk_warnings: list(o.risk_warnings, 5),
      risk_management: str(o.risk_management, 900),
    };
    if (!out.risk_management) e.push('risk_management trống');
    return { value: out, errors: e };
  },
};

function validateAgent(name, obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { value: null, errors: ['không phải object JSON'] };
  return VALIDATORS[name](obj);
}

// ---------------------------------------------------------------- điểm do hệ thống tự tính
function rewardRiskScore(plan) {
  const rr = plan && plan.rr ? plan.rr[0] : 0;
  return Math.max(0, Math.min(10, Math.round((rr - 1) * 10)));   // R:R 1.2 → 2 điểm; ≥ 2.0 → 10 điểm
}
const EDGE_SCORE = { proven: 10, promising: 7, neutral: 3, losing: 0 };
function historicalEdgeScore(tier) { return EDGE_SCORE[tier] ?? 0; }

// ---------------------------------------------------------------- kết quả cuối
const TF_LABEL = { '15m': 'M15', '30m': 'M30', '1h': 'H1', '4h': 'H4', '1d': 'D1' };

/**
 * Ghép kết quả cuối. Mọi luật an toàn áp dụng tại đây.
 * input: { levels, reports: {technical, macro, bull, bear, trader, riskJudge}, backtestTier, minConfidence, macro }
 */
function assembleResult({ levels, reports, backtestTier, minConfidence = 60, macro }) {
  const notes = [];
  const { technical, macro: macroReport, bull, bear, trader, riskJudge } = reports;
  let decision = trader?.decision || 'WAIT';

  // 1) Không được chọn kế hoạch không hợp lệ
  const planOf = d => (d === 'BUY' ? levels.plans.BUY : d === 'SELL' ? levels.plans.SELL : null);
  if (decision !== 'WAIT' && !planOf(decision).valid) { notes.push(`Trader chọn ${decision} nhưng kế hoạch không hợp lệ (${planOf(decision).invalidReasons.join('; ')}) → WAIT.`); decision = 'WAIT'; }

  // 2) Risk Judge chỉ được giữ hoặc hạ, không đổi chiều
  const judged = riskJudge?.final_decision;
  if (judged && judged !== decision) {
    if (judged === 'WAIT') { notes.push(`Risk Judge hạ xuống WAIT: ${riskJudge.downgrade_reason || 'không nêu lý do'}.`); decision = 'WAIT'; }
    else notes.push(`Risk Judge đề xuất ${judged} khác Trader (${decision}) — bỏ qua vì không được đổi chiều.`);
  }

  // 3) Điểm tin cậy cho kế hoạch được chấm
  const scoredDir = decision !== 'WAIT' ? decision : (riskJudge?.scored_plan === 'PLAN_SELL' ? 'SELL' : 'BUY');
  const scoredPlan = planOf(scoredDir);
  const s = riskJudge?.scores || {};
  const breakdown = {
    trend_alignment: s.trend_alignment || { score: 0, max: 25, reason: 'thiếu', accepted: false },
    structure_momentum: s.structure_momentum || { score: 0, max: 20, reason: 'thiếu', accepted: false },
    macro_alignment: s.macro_alignment || { score: 0, max: 20, reason: 'thiếu', accepted: false },
    event_risk: s.event_risk || { score: 0, max: 15, reason: 'thiếu', accepted: false },
    reward_risk: { score: rewardRiskScore(scoredPlan), max: 10, reason: `R:R tới TP1 = ${scoredPlan.rr[0]} (hệ thống tự tính)`, accepted: true },
    historical_edge: { score: historicalEdgeScore(backtestTier), max: 10, reason: `Lịch sử backtest khung ${TF_LABEL[levels.timeframe] || levels.timeframe}: ${backtestTier || 'chưa có'} (hệ thống tự tính)`, accepted: true },
  };
  const confidence = Object.values(breakdown).reduce((a, b) => a + b.score, 0);

  // 4) Rủi ro sự kiện CAO hoặc điểm thấp → WAIT
  if (decision !== 'WAIT' && macroReport?.event_risk === 'CAO') { notes.push('Rủi ro tin tức CAO → WAIT.'); decision = 'WAIT'; }
  if (decision !== 'WAIT' && confidence < minConfidence) { notes.push(`Điểm tin cậy ${confidence} < ngưỡng ${minConfidence} → WAIT.`); decision = 'WAIT'; }

  const plan = planOf(decision);
  const shown = plan || scoredPlan;
  return {
    symbol: 'XAUUSD',
    timeframe: TF_LABEL[levels.timeframe] || levels.timeframe.toUpperCase(),
    decision,
    confidence_score: confidence,
    confidence_scope: decision === 'WAIT' ? `điểm của kế hoạch ${scoredDir} (chưa đủ điều kiện vào lệnh)` : `điểm của lệnh ${decision}`,
    price_at_analysis: levels.price,
    entry_zone: plan ? plan.entryZone : null,
    entry_type: plan ? plan.entryType : null,
    stop_loss: plan ? plan.stopLoss : null,
    take_profit: plan ? plan.takeProfit : [],
    risk_pips: plan ? plan.riskPips : null,
    reward_risk: plan ? plan.rr : null,
    valid_until: plan ? plan.validUntil : null,
    invalidation: plan ? (trader?.invalidation || plan.invalidation) : null,
    watch_plan: plan ? null : { direction: scoredDir, entry_zone: shown.entryZone, stop_loss: shown.stopLoss, take_profit: shown.takeProfit, valid: shown.valid, invalid_reasons: shown.invalidReasons, valid_until: shown.validUntil },
    score_breakdown: breakdown,
    agent_reports: {
      technical_analysis: technical?.summary || 'không có',
      macro_and_news: macroReport?.summary || 'không có',
      bull_vs_bear_debate: trader?.debate_summary || [bull?.thesis, bear?.thesis].filter(Boolean).join(' | ') || 'không có',
      risk_management: [riskJudge?.risk_management, ...(riskJudge?.risk_warnings || [])].filter(Boolean).join(' ') || 'không có',
    },
    trader_reasoning: trader?.reasoning || null,
    safety_notes: notes,
    data_snapshot: macro ? { dxy: macro.dxy, yields: macro.yields, next_high_impact_minutes: macro.calendar?.nextHighImpactMinutes ?? null, missing: macro.missing } : null,
    generated_at: new Date().toISOString(),
    disclaimer: 'Phân tích tham khảo, không phải lời khuyên đầu tư. Điểm tin cậy là điểm chấm theo tiêu chí, KHÔNG phải xác suất thắng.',
  };
}

module.exports = { validateAgent, assembleResult, rewardRiskScore, historicalEdgeScore, SCORE_MAX, ENUM };
