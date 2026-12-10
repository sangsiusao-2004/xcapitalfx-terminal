// Dịch vụ đội Agent vàng: chạy nền (không bắt người dùng chờ 30–90 giây), lịch theo giờ đóng nến,
// mỗi lúc chỉ MỘT lượt chạy, kết quả lưu chung cho mọi người dùng đọc. Người dùng KHÔNG thể kích hoạt AI;
// chỉ lịch tự động và admin mới chạy được, nên chi phí không phụ thuộc số người dùng.
const crypto = require('crypto');
const { loadAgentConfig, validateConfig } = require('./config');
const { createUsageTracker } = require('./llmClient');
const { createStore } = require('./store');
const { runAnalysis } = require('./orchestrator');
const { goldOpen, BAR_MS } = require('./candles');
const { createEvaluator } = require('./evaluator');

const SUPPORTED_TF = ['1h', '4h'];
const DELAY_AFTER_CLOSE_MS = 2 * 60e3;   // chờ 2 phút sau khi nến đóng để nguồn dữ liệu cập nhật

// Hàm thuần: những khung nào tới lượt chạy tại thời điểm nowMs.
function dueTimeframes(nowMs, cfg, lastBar = {}) {
  if (!goldOpen(nowMs)) return [];
  const hour = new Date(nowMs).getUTCHours();
  return cfg.timeframes.filter(tf => SUPPORTED_TF.includes(tf)).filter(tf => {
    const barStart = Math.floor(nowMs / BAR_MS[tf]) * BAR_MS[tf];   // nến mới bắt đầu = nến trước vừa đóng
    if (nowMs - barStart < DELAY_AFTER_CLOSE_MS) return false;
    if (lastBar[tf] === barStart) return false;
    if (tf === '1h') {
      const [from, to] = cfg.h1ActiveHoursUtc;
      if (Number.isFinite(from) && Number.isFinite(to) && (hour < from || hour > to)) return false;
    }
    return true;
  });
}

function createAgentService({ cfg = loadAgentConfig(), store = createStore(), tracker = createUsageTracker(cfg.usageFile || undefined), deps, evaluator = createEvaluator() } = {}) {
  let perfCache = null;
  let job = null;               // lượt đang chạy
  let history = [];             // 20 lượt gần nhất (thành công/lỗi)
  const lastBar = {};
  let timer = null;

  function problems() {
    if (!cfg.enabled) return ['Đội Agent đang TẮT (đặt AGENTS_ENABLED=true trong .env để bật).'];
    return validateConfig(cfg);
  }

  function startRun(tf, trigger = 'admin') {
    if (!SUPPORTED_TF.includes(tf)) { const e = new Error('Khung không hỗ trợ (chỉ 1h, 4h).'); e.status = 400; throw e; }
    const p = problems();
    if (p.length) { const e = new Error(p.join(' ')); e.status = 409; throw e; }
    if (job) return { ...publicJob(job), alreadyRunning: true };
    job = { id: crypto.randomUUID(), tf, trigger, startedAt: new Date().toISOString(), step: 'Bắt đầu' };
    const current = job;
    current.promise = runAnalysis({ timeframe: tf, cfg, tracker, onProgress: s => { current.step = s; } }, deps())
      .then(result => {
        store.save(tf, result);
        store.logDecision(result);
        history.unshift({ id: current.id, tf, trigger, ok: true, decision: result.decision, mode: result.meta?.mode, costUsd: result.meta?.costUsd, at: result.generated_at });
      })
      .catch(err => {
        console.warn(`[agents] lượt ${tf} lỗi:`, err.message);
        history.unshift({ id: current.id, tf, trigger, ok: false, error: err.message, at: new Date().toISOString() });
      })
      .finally(() => { history = history.slice(0, 20); job = null; });
    return publicJob(current);
  }

  function publicJob(j) { return j ? { id: j.id, tf: j.tf, trigger: j.trigger, startedAt: j.startedAt, step: j.step } : null; }

  function tick(nowMs = Date.now()) {
    if (job || problems().length) return null;
    const due = dueTimeframes(nowMs, cfg, lastBar);
    if (!due.length) return null;
    const tf = due[due.length - 1];                    // ưu tiên khung lớn khi cả hai cùng tới lượt; khung còn lại chạy ở phút sau
    lastBar[tf] = Math.floor(nowMs / BAR_MS[tf]) * BAR_MS[tf];   // không thử lại cùng một nến nếu lỗi (tránh tốn tiền lặp)
    return startRun(tf, 'schedule');
  }

  return {
    startRun,
    tick,
    currentJob: () => publicJob(job),
    waitForJob: () => (job ? job.promise : Promise.resolve()),
    latest: tf => store.getLatest(tf),
    decisions: limit => store.readDecisions(limit),
    // Chấm lại nhật ký bằng giá thật (nhớ tạm 10 phút để không tải nến lặp lại).
    async performance({ force = false } = {}) {
      if (!force && perfCache && Date.now() - perfCache.at < 10 * 60e3) return perfCache.value;
      const value = await evaluator(store.readDecisions(500));
      perfCache = { at: Date.now(), value };
      return value;
    },
    status() {
      const usage = tracker.summary();
      return {
        enabled: cfg.enabled,
        problems: problems(),
        models: { t1: `${cfg.tiers.t1.provider}:${cfg.tiers.t1.model}`, t2: `${cfg.tiers.t2.provider}:${cfg.tiers.t2.model}` },
        timeframes: cfg.timeframes,
        h1ActiveHoursUtc: cfg.h1ActiveHoursUtc,
        minConfidence: cfg.minConfidence,
        budget: { monthlyUsd: cfg.monthlyBudgetUsd, spentUsd: Math.round(usage.costUsd * 10000) / 10000, calls: usage.calls, byTier: usage.byTier },
        running: publicJob(job),
        history,
        latest: Object.fromEntries(SUPPORTED_TF.map(tf => { const r = store.getLatest(tf); return [tf, r ? { decision: r.decision, confidence: r.confidence_score, at: r.generated_at, mode: r.meta?.mode } : null]; })),
        schedulerActive: Boolean(timer),
      };
    },
    startScheduler(intervalMs = 60e3) {
      if (timer) return;
      timer = setInterval(() => { try { tick(); } catch (err) { console.warn('[agents] lịch lỗi:', err.message); } }, intervalMs);
      timer.unref?.();
      console.log(`[agents] lịch chạy theo giờ đóng nến: ${cfg.enabled ? `BẬT (${cfg.timeframes.join(', ')})` : 'đội Agent đang TẮT'}`);
    },
    stopScheduler() { if (timer) clearInterval(timer); timer = null; },
  };
}

// ---- bản dùng chung cho máy chủ (phụ thuộc thật, nạp lười để kiểm thử thay được) ----
let shared = null;
function realDeps() {
  const { getAnalysisCandles } = require('./candles');
  const { buildMacroContext } = require('./macroData');
  const signalService = require('../services/signalServiceV2');
  return {
    getCandles: getAnalysisCandles,
    getMacro: buildMacroContext,
    getSystemSignal: tf => signalService.analyzeSignal({ symbol: 'XAUUSD', timeframe: tf }),
  };
}
function getAgentService() {
  if (!shared) shared = createAgentService({ deps: realDeps });
  return shared;
}
// Chỉ dùng trong kiểm thử: thay dịch vụ dùng chung.
function setAgentServiceForTests(service) { shared = service; }

module.exports = { createAgentService, getAgentService, setAgentServiceForTests, dueTimeframes, SUPPORTED_TF };
