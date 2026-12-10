// Bộ điều phối đội Agent vàng: chạy một lượt phân tích cho một khung và trả về JSON chuẩn.
//
//  Bước 0 (miễn phí): nến đã đóng → levels.js tính PLAN_BUY / PLAN_SELL; lấy dữ liệu vĩ mô.
//          Nếu CẢ HAI kế hoạch không hợp lệ → kết luận WAIT ngay, KHÔNG gọi AI (tiết kiệm chi phí).
//  Bước 1 (tầng 1, song song): Technical Analyst + Macro & News Analyst.
//  Bước 2 (tầng 1, song song): Bull Researcher + Bear Researcher.
//  Bước 3 (tầng 2, tuần tự):   Trader → Risk Judge.
//  Bước 4: schema.assembleResult ép luật an toàn và ghép kết quả.
// Lỗi API/ngân sách ở bất kỳ bước nào → ném lỗi; nơi gọi giữ nguyên bản phân tích trước đó.
const { computeLevels } = require('./levels');
const { SYSTEM, USER, TIER_OF } = require('./prompts');
const { validateAgent, assembleResult } = require('./schema');
const { callAgent } = require('./llmClient');
const STATS = require('../services/backtestStats');

const TF_LABEL = { '1h': 'H1', '4h': 'H4' };

function technicalSummaryNoAi(lv) {
  const f = lv.features; const h = lv.htf;
  return `${TF_LABEL[lv.timeframe]}: EMA xếp ${f.trendEma}, cấu trúc ${f.structure}, ADX ${f.adx14}, RSI ${f.rsi14}. `
    + `${h ? `Khung lớn: EMA ${h.trendEma}, ADX ${h.adx14}. ` : ''}`
    + `Hỗ trợ gần: ${lv.supportZones[0] ? `${lv.supportZones[0].from}–${lv.supportZones[0].to}` : '—'}; kháng cự gần: ${lv.resistanceZones[0] ? `${lv.resistanceZones[0].from}–${lv.resistanceZones[0].to}` : '—'}.`;
}

// Kết quả khi không cần gọi AI: cả hai kế hoạch có R:R dưới chuẩn → chắc chắn đứng ngoài.
function formulaOnlyResult(lv, macro, meta) {
  const reasons = `MUA: ${lv.plans.BUY.invalidReasons.join('; ')}. BÁN: ${lv.plans.SELL.invalidReasons.join('; ')}.`;
  const better = lv.plans.BUY.rr[0] >= lv.plans.SELL.rr[0] ? lv.plans.BUY : lv.plans.SELL;
  return {
    symbol: 'XAUUSD',
    timeframe: TF_LABEL[lv.timeframe],
    decision: 'WAIT',
    confidence_score: null,
    confidence_scope: 'không chấm: không có kế hoạch đạt chuẩn R:R',
    price_at_analysis: lv.price,
    entry_zone: null, entry_type: null, stop_loss: null, take_profit: [], risk_pips: null, reward_risk: null, valid_until: null, invalidation: null,
    watch_plan: { direction: better.direction, entry_zone: better.entryZone, stop_loss: better.stopLoss, take_profit: better.takeProfit, valid: false, invalid_reasons: better.invalidReasons, valid_until: better.validUntil },
    score_breakdown: null,
    agent_reports: {
      technical_analysis: technicalSummaryNoAi(lv),
      macro_and_news: macro.dxy || macro.yields
        ? `DXY ${macro.dxy?.price ?? '—'} (${macro.dxy?.changePct ?? '—'}%), US10Y ${macro.yields?.us10y ?? '—'}% (${macro.yields?.us10yChangeBp ?? '—'}bp).`
        : 'thiếu dữ liệu vĩ mô',
      bull_vs_bear_debate: 'Không tổ chức tranh luận: giá đang kẹt giữa hỗ trợ và kháng cự, không còn đủ khoảng cho lệnh có lợi.',
      risk_management: `Đứng ngoài. ${reasons} Chờ giá về gần vùng hỗ trợ/kháng cự hoặc phá vỡ rõ ràng.`,
    },
    trader_reasoning: null,
    safety_notes: ['Bỏ qua AI: cả hai kế hoạch không đạt R:R tối thiểu 1.2.'],
    data_snapshot: { dxy: macro.dxy, yields: macro.yields, next_high_impact_minutes: macro.calendar?.nextHighImpactMinutes ?? null, missing: macro.missing },
    generated_at: new Date().toISOString(),
    disclaimer: 'Phân tích tham khảo, không phải lời khuyên đầu tư.',
    meta: { ...meta, mode: 'formula-only', costUsd: 0 },
  };
}

/**
 * Chạy một lượt phân tích.
 * @param {object} p { timeframe: '1h'|'4h', cfg (loadAgentConfig), tracker, onProgress?(step) }
 * @param {object} deps phụ thuộc (để kiểm thử): getCandles, getMacro, getSystemSignal, transport, now
 */
async function runAnalysis({ timeframe, cfg, tracker, onProgress = () => {} }, deps) {
  const started = Date.now();
  const nowMs = deps.now ? deps.now() : Date.now();
  const steps = [];
  const step = name => { steps.push({ name, at: new Date().toISOString() }); onProgress(name); };
  let cost = 0;
  const warnings = [];

  step('Lấy nến & dữ liệu vĩ mô');
  const [data, macro, systemSignal] = await Promise.all([
    deps.getCandles(timeframe, nowMs),
    deps.getMacro(nowMs),
    deps.getSystemSignal ? deps.getSystemSignal(timeframe).catch(() => null) : null,
  ]);
  const lv = computeLevels({ candles: data.candles, htfCandles: data.htfCandles, price: data.price, timeframe, nowMs });
  const meta = { engine: 'xau-agents-v1', source: data.source, basis: data.basis, startedAt: new Date(started).toISOString() };

  if (!lv.plans.BUY.valid && !lv.plans.SELL.valid) {
    step('Không có kế hoạch đạt chuẩn — bỏ qua AI');
    return formulaOnlyResult(lv, macro, { ...meta, steps, durationMs: Date.now() - started });
  }

  const ask = async (name, input) => {
    const tierName = TIER_OF[name];
    const r = await callAgent({ tierName, tier: cfg.tiers[tierName], system: SYSTEM[name], user: USER[name](input), tracker, budgetUsd: cfg.monthlyBudgetUsd, transport: deps.transport });
    cost += r.usage.costUsd;
    const v = validateAgent(name, r.json);
    if (v.errors.length) warnings.push(`${name}: ${v.errors.join('; ')}`);
    return v.value;
  };

  step('Tầng 1: Phân tích kỹ thuật + Vĩ mô & tin tức');
  const [technical, macroReport] = await Promise.all([ask('technical', { levels: lv }), ask('macro', { macro })]);

  step('Tầng 1: Tranh luận phe MUA ↔ phe BÁN');
  const [bull, bear] = await Promise.all([
    ask('bull', { levels: lv, technical, macroReport }),
    ask('bear', { levels: lv, technical, macroReport }),
  ]);

  const sys = systemSignal ? { direction: systemSignal.direction, note: String(systemSignal.structure || '').slice(0, 300) } : null;
  step('Tầng 2: Trader ra quyết định');
  const trader = await ask('trader', { levels: lv, technical, macroReport, bull, bear, systemSignal: sys });

  step('Tầng 2: Risk Judge duyệt & chấm điểm');
  const riskJudge = await ask('riskJudge', { levels: lv, technical, macroReport, bull, bear, trader });

  step('Ghép kết quả & kiểm tra an toàn');
  const result = assembleResult({
    levels: lv,
    reports: { technical, macro: macroReport, bull, bear, trader, riskJudge },
    backtestTier: STATS[timeframe]?.tier,
    minConfidence: cfg.minConfidence,
    macro,
  });
  if (warnings.length) result.safety_notes.push(`${warnings.length} Agent trả kết quả không đúng chuẩn; phần đó không được tính điểm (xem meta.warnings).`);
  if (!trader?.decision) result.safety_notes.push('Trader không đưa ra quyết định hợp lệ → đứng ngoài.');
  result.meta = {
    ...meta, mode: 'agents', steps, warnings, durationMs: Date.now() - started,
    costUsd: Math.round(cost * 10000) / 10000,
    models: { t1: cfg.tiers.t1.model, t2: cfg.tiers.t2.model },
    debate: { bull, bear },
  };
  return result;
}

module.exports = { runAnalysis, formulaOnlyResult };
