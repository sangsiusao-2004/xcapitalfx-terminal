// Lưu kết quả đội Agent: bản mới nhất cho từng khung (đọc chung cho mọi người dùng, giữ được khi khởi
// động lại) + NHẬT KÝ QUYẾT ĐỊNH (mỗi lần chạy một dòng JSON) để đo hiệu quả thật ở giai đoạn 4.
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.AGENT_DATA_DIR || path.join(__dirname, '..', '..', 'data');

function createStore({ dir = DATA_DIR, persist = process.env.AGENT_PERSIST !== 'off' } = {}) {
  const latestFile = path.join(dir, 'agent-latest.json');
  const logFile = path.join(dir, 'agent-decisions.jsonl');
  let latest = {};
  if (persist) { try { latest = JSON.parse(fs.readFileSync(latestFile, 'utf8')) || {}; } catch { latest = {}; } }

  const write = () => {
    if (!persist) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(`${latestFile}.tmp`, JSON.stringify(latest));
      fs.renameSync(`${latestFile}.tmp`, latestFile);
    } catch (err) { console.warn('[agents] không ghi được kết quả:', err.message); }
  };

  return {
    getLatest(tf) { return latest[tf] || null; },
    allLatest() { return { ...latest }; },
    save(tf, result) { latest[tf] = result; write(); },
    // Một dòng tóm tắt mỗi lần chạy: đủ để chấm lại kết quả thật sau này (giá, kế hoạch, quyết định, điểm).
    logDecision(result) {
      if (!persist) return;
      const row = {
        at: result.generated_at, tf: result.timeframe, decision: result.decision, confidence: result.confidence_score,
        price: result.price_at_analysis, entry_zone: result.entry_zone, stop_loss: result.stop_loss, take_profit: result.take_profit,
        valid_until: result.valid_until, watch_plan: result.watch_plan, engine: result.meta?.mode, cost_usd: result.meta?.costUsd,
        // độ lệch giá OANDA − nguồn nến lúc phân tích: để chấm lại kết quả bằng nến nguồn sau này
        basis: result.meta?.basis ?? 0,
      };
      try { fs.mkdirSync(dir, { recursive: true }); fs.appendFileSync(logFile, `${JSON.stringify(row)}\n`); }
      catch (err) { console.warn('[agents] không ghi được nhật ký quyết định:', err.message); }
    },
    readDecisions(limit = 200) {
      try {
        return fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).slice(-limit).map(l => JSON.parse(l));
      } catch { return []; }
    },
  };
}

module.exports = { createStore };
