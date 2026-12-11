// Gọi model AI cho đội Agent: hỗ trợ API tương thích OpenAI (DeepSeek, Gemini, OpenRouter...) và Anthropic.
// - Luôn yêu cầu trả JSON; tự bóc JSON kể cả khi model bọc trong ```json ... ``` hoặc kèm phần suy luận.
// - Đếm token & chi phí theo bảng giá trong .env; ghi tổng theo tháng để chặn vượt ngân sách.
const fs = require('fs');
const path = require('path');

const DEFAULT_USAGE_FILE = path.join(__dirname, '..', '..', 'data', 'agent-usage.json');

class BudgetExceededError extends Error {}

// ---------------------------------------------------------------- chi phí theo tháng
function monthKey(d = new Date()) { return d.toISOString().slice(0, 7); }

function createUsageTracker(file = DEFAULT_USAGE_FILE) {
  let data = null;
  const load = () => {
    if (data) return data;
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { data = {}; }
    return data;
  };
  const save = () => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 1));
      fs.renameSync(`${file}.tmp`, file);
    } catch (err) { console.warn('[agents] không ghi được thống kê chi phí:', err.message); }
  };
  return {
    spentThisMonth() { const m = load()[monthKey()]; return m ? m.costUsd : 0; },
    record(tierName, usage) {
      const all = load();
      const m = (all[monthKey()] ||= { costUsd: 0, calls: 0, tokensIn: 0, tokensOut: 0, byTier: {} });
      m.costUsd += usage.costUsd; m.calls += 1; m.tokensIn += usage.tokensIn; m.tokensOut += usage.tokensOut;
      const t = (m.byTier[tierName] ||= { costUsd: 0, calls: 0 });
      t.costUsd += usage.costUsd; t.calls += 1;
      save();
    },
    summary() { return load()[monthKey()] || { costUsd: 0, calls: 0, tokensIn: 0, tokensOut: 0, byTier: {} }; },
  };
}

// ---------------------------------------------------------------- bóc JSON
function extractJson(text) {
  const raw = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : raw;
  const start = candidate.indexOf('{');
  if (start < 0) throw new Error('model không trả JSON');
  // tìm dấu } đóng khớp với { đầu tiên (bỏ qua ngoặc nằm trong chuỗi)
  let depth = 0; let inStr = false; let esc = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return JSON.parse(candidate.slice(start, i + 1));
  }
  throw new Error('JSON của model bị cắt cụt');
}

// ---------------------------------------------------------------- gọi API
async function postJson(url, headers, body, timeoutMs) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    // không in nội dung yêu cầu/khoá ra log, chỉ mã lỗi và thông báo ngắn
    const msg = (() => {
      try {
        const parsed = JSON.parse(text);
        const j = Array.isArray(parsed) ? parsed[0] || {} : parsed;
        return String(j.error?.message || j.message || j.error?.status || '').slice(0, 200);
      } catch { return text.slice(0, 160); }
    })() || res.statusText || 'không rõ lý do';
    const err = new Error(`AI API ${res.status}: ${msg}`);
    err.status = res.status;
    throw err;
  }
  return JSON.parse(text);
}

async function callOpenAICompatible(t, system, user) {
  const body = {
    model: t.model,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    max_tokens: t.maxTokens,
    temperature: t.temperature,
  };
  if (t.jsonMode) body.response_format = { type: 'json_object' };
  const data = await postJson(`${t.baseUrl}/chat/completions`, { Authorization: `Bearer ${t.apiKey}` }, body, t.timeoutMs);
  return {
    text: data.choices?.[0]?.message?.content || '',
    tokensIn: data.usage?.prompt_tokens || 0,
    tokensOut: data.usage?.completion_tokens || 0,
  };
}

async function callAnthropic(t, system, user) {
  const data = await postJson(`${t.baseUrl}/messages`, { 'x-api-key': t.apiKey, 'anthropic-version': '2023-06-01' }, {
    model: t.model,
    system,
    max_tokens: t.maxTokens,
    temperature: t.temperature,
    messages: [{ role: 'user', content: user }],
  }, t.timeoutMs);
  return {
    text: (data.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n'),
    tokensIn: data.usage?.input_tokens || 0,
    tokensOut: data.usage?.output_tokens || 0,
  };
}

/**
 * Gọi một tầng model và trả về JSON đã bóc.
 * opts: { tierName, tier, system, user, tracker, budgetUsd, transport? (để kiểm thử) }
 */
// Lỗi tạm thời đáng thử lại: 429 (quá nhiều yêu cầu), 500/502/503/504 (máy chủ AI quá tải), lỗi mạng/hết giờ.
const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);
const DEFAULT_RETRY_DELAYS = [3000, 8000, 15000];
const sleep = ms => new Promise(r => setTimeout(r, ms));
function isTransient(err) {
  return RETRY_STATUS.has(err?.status) || err?.name === 'TimeoutError' || err?.name === 'AbortError' || /fetch failed|ECONNRESET|ETIMEDOUT|socket hang up/i.test(String(err?.message));
}
async function sendWithRetry(send, tier, system, prompt, delays) {
  for (let i = 0; ; i++) {
    try { return await send(tier, system, prompt); }
    catch (err) {
      if (!isTransient(err) || i >= delays.length) {
        if (i > 0) err.message = `${err.message} (đã thử lại ${i} lần)`;
        throw err;
      }
      await sleep(delays[i]);
    }
  }
}

async function callAgent({ tierName, tier, system, user, tracker, budgetUsd, transport, retryDelays = DEFAULT_RETRY_DELAYS }) {
  if (tracker && budgetUsd > 0 && tracker.spentThisMonth() >= budgetUsd) {
    throw new BudgetExceededError(`Đã dùng hết ngân sách AI tháng này (${budgetUsd} USD).`);
  }
  const send = transport || (tier.provider === 'anthropic' ? callAnthropic : callOpenAICompatible);
  let attempt = 0; let lastErr;
  let prompt = user;
  while (attempt < 2) {
    attempt++;
    const out = await sendWithRetry(send, tier, system, prompt, retryDelays);
    const usage = {
      tokensIn: out.tokensIn,
      tokensOut: out.tokensOut,
      costUsd: (out.tokensIn * tier.priceIn + out.tokensOut * tier.priceOut) / 1e6,
    };
    if (tracker) tracker.record(tierName, usage);
    try {
      return { json: extractJson(out.text), usage, raw: out.text };
    } catch (err) {
      lastErr = err;
      // thử lại MỘT lần, nhắc chỉ trả JSON
      prompt = `${user}\n\nLƯU Ý: lần trước bạn không trả về JSON hợp lệ. Chỉ trả về MỘT object JSON đúng cấu trúc yêu cầu, không thêm chữ nào khác.`;
    }
  }
  throw new Error(`Model ${tier.model} không trả JSON hợp lệ: ${lastErr.message}`);
}

module.exports = { callAgent, extractJson, createUsageTracker, BudgetExceededError };
