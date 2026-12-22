// Nhận giá từ luồng đẩy của máy chủ. Luồng đứt thì tạm hỏi thường (thưa dần khi lỗi) và tự nối lại.
import { CONFIG } from './config.js';
import { getJson } from './request/apiClient.js';

const SILENT_MS = 10000;     // im quá lâu coi như luồng đứt
const RECONNECT_MS = 20000;
const POLL_MIN_MS = 4000;
const POLL_MAX_MS = 30000;

// onQuotes(danh sách giá) · onState({ state: 'live' | 'polling' | 'offline', at, stale: [mã] })
export function startQuotes({ symbols, onQuotes, onState }) {
  let source = null;
  let lastEvent = 0;
  let pollTimer = null;
  let pollDelay = POLL_MIN_MS;
  let retryAt = 0;

  const alive = (at, stale) => { lastEvent = Date.now(); onState({ state: 'live', at, stale }); };

  function connect() {
    source?.close();
    lastEvent = Date.now();
    source = new EventSource(`${CONFIG.API_BASE_URL}/api/market/stream`);
    source.addEventListener('quotes', e => { stopPolling(); lastEvent = Date.now(); onQuotes(JSON.parse(e.data)); });
    source.addEventListener('ping', e => { stopPolling(); const d = JSON.parse(e.data); alive(d.at, d.stale); });
    source.onerror = () => startPolling();
  }

  function stopPolling() { clearTimeout(pollTimer); pollTimer = null; pollDelay = POLL_MIN_MS; }

  function startPolling() {
    if (pollTimer || document.hidden) return;
    const tick = async () => {
      try {
        const list = await getJson(`/api/market/tickers24h?symbols=${encodeURIComponent(symbols.join(','))}`);
        if (!pollTimer) return;
        pollDelay = POLL_MIN_MS;
        onQuotes(list);
        onState({ state: 'polling', at: new Date().toISOString(), stale: [] });
      } catch {
        if (!pollTimer) return;
        pollDelay = Math.min(POLL_MAX_MS, pollDelay * 2);
        onState({ state: 'offline', at: null, stale: symbols });
      }
      if (pollTimer) pollTimer = setTimeout(tick, pollDelay);
    };
    pollTimer = setTimeout(tick, 0);
  }

  setInterval(() => {
    if (document.hidden || Date.now() - lastEvent < SILENT_MS) return;
    startPolling();
    if (Date.now() >= retryAt) { retryAt = Date.now() + RECONNECT_MS; connect(); }
  }, 2000);

  // Tab ẩn thì ngắt để đỡ tốn pin và dữ liệu; mở lại thì nối ngay.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { source?.close(); source = null; stopPolling(); } else connect();
  });
  window.addEventListener('online', connect);
  connect();
}
