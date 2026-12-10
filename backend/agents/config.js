// Cấu hình đội Agent phân tích vàng: 2 tầng model, đặt hoàn toàn qua biến môi trường (.env).
//
// Tầng 1 (rẻ, nhanh): Technical Analyst, Macro & News Analyst, Bull, Bear  → ~80% token
// Tầng 2 (suy luận sâu): Trader, Risk Judge                              → ~20% token
//
// provider:
//   "openai"    — mọi API tương thích OpenAI (DeepSeek, Gemini OpenAI-compat, OpenRouter, OpenAI...)
//   "anthropic" — Claude (dùng key Anthropic sẵn có)
//
// Ví dụ .env (KHÔNG commit file .env):
//   AGENTS_ENABLED=true
//   AGENT_T1_PROVIDER=openai
//   AGENT_T1_BASE_URL=https://api.deepseek.com/v1
//   AGENT_T1_MODEL=deepseek-chat
//   AGENT_T1_API_KEY=sk-...
//   AGENT_T1_PRICE_IN=0.27         # USD / 1 triệu token đầu vào (điền theo bảng giá hiện hành)
//   AGENT_T1_PRICE_OUT=1.10        # USD / 1 triệu token đầu ra
//   AGENT_T2_PROVIDER=openai
//   AGENT_T2_BASE_URL=https://api.deepseek.com/v1
//   AGENT_T2_MODEL=deepseek-reasoner
//   AGENT_T2_JSON_MODE=false       # một số model suy luận không hỗ trợ response_format
//   AGENT_MONTHLY_BUDGET_USD=8     # vượt ngân sách tháng → tự dừng chạy, web dùng bản phân tích gần nhất
const DEFAULTS = {
  t1: { provider: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', priceIn: 0.27, priceOut: 1.1, maxTokens: 900, temperature: 0.2, jsonMode: true },
  t2: { provider: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-reasoner', priceIn: 0.55, priceOut: 2.19, maxTokens: 2500, temperature: 0.1, jsonMode: false },
};

const num = (v, d) => (v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
const bool = (v, d) => (v === undefined || v === '' ? d : String(v).toLowerCase() === 'true');

function tier(prefix, def, env) {
  const provider = String(env[`${prefix}_PROVIDER`] || def.provider).toLowerCase();
  const anthropic = provider === 'anthropic';
  return {
    provider,
    baseUrl: String(env[`${prefix}_BASE_URL`] || (anthropic ? 'https://api.anthropic.com/v1' : def.baseUrl)).replace(/\/+$/, ''),
    model: String(env[`${prefix}_MODEL`] || def.model),
    // Tầng dùng Anthropic mà không đặt key riêng thì lấy ANTHROPIC_API_KEY sẵn có.
    apiKey: String(env[`${prefix}_API_KEY`] || (anthropic ? env.ANTHROPIC_API_KEY || '' : '')),
    priceIn: num(env[`${prefix}_PRICE_IN`], def.priceIn),
    priceOut: num(env[`${prefix}_PRICE_OUT`], def.priceOut),
    maxTokens: num(env[`${prefix}_MAX_TOKENS`], def.maxTokens),
    temperature: num(env[`${prefix}_TEMPERATURE`], def.temperature),
    jsonMode: anthropic ? false : bool(env[`${prefix}_JSON_MODE`], def.jsonMode),
    timeoutMs: num(env[`${prefix}_TIMEOUT_MS`], 90000),
  };
}

function loadAgentConfig(env = process.env) {
  const t1 = tier('AGENT_T1', DEFAULTS.t1, env);
  const t2 = tier('AGENT_T2', DEFAULTS.t2, env);
  return {
    enabled: bool(env.AGENTS_ENABLED, false),
    tiers: { t1, t2 },
    monthlyBudgetUsd: num(env.AGENT_MONTHLY_BUDGET_USD, 8),
    // Khung chạy theo lịch đóng nến. H1 chỉ chạy trong giờ có thanh khoản (UTC) để tiết kiệm.
    timeframes: String(env.AGENT_TIMEFRAMES || '1h,4h').split(',').map(s => s.trim()).filter(Boolean),
    h1ActiveHoursUtc: String(env.AGENT_H1_HOURS_UTC || '6-21').split('-').map(Number),
    // Ngưỡng điểm tin cậy tối thiểu để giữ lệnh BUY/SELL; thấp hơn → hạ xuống WAIT.
    minConfidence: num(env.AGENT_MIN_CONFIDENCE, 60),
    usageFile: String(env.AGENT_USAGE_FILE || ''),
  };
}

// Kiểm tra cấu hình trước khi chạy: thiếu key thì báo rõ, không gọi API.
function validateConfig(cfg) {
  const problems = [];
  for (const [name, t] of Object.entries(cfg.tiers)) {
    if (!['openai', 'anthropic'].includes(t.provider)) problems.push(`${name}: provider "${t.provider}" không hỗ trợ (chỉ openai | anthropic)`);
    if (!t.apiKey) problems.push(`${name}: thiếu API key (AGENT_${name.toUpperCase()}_API_KEY)`);
    if (!/^https:\/\//.test(t.baseUrl)) problems.push(`${name}: BASE_URL phải là https`);
    if (!t.model) problems.push(`${name}: thiếu tên model`);
  }
  if (!(cfg.monthlyBudgetUsd > 0)) problems.push('AGENT_MONTHLY_BUDGET_USD phải > 0');
  return problems;
}

module.exports = { loadAgentConfig, validateConfig, DEFAULTS };
