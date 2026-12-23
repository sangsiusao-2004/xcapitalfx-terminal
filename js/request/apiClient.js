import { CONFIG } from '../config.js';

async function parseJsonResponse(res) {
  const data = await res.json();
  if (!res.ok || data.ok === false) {
    const err = new Error(data.error?.message || 'API error');
    err.answered = true; // máy chủ đã trả lời rõ, khác với rớt mạng giữa chừng
    throw err;
  }
  return data.data;
}

export async function getJson(path) {
  const res = await fetch(CONFIG.API_BASE_URL + path);
  return parseJsonResponse(res);
}

export async function postJson(path, body) {
  const res = await fetch(CONFIG.API_BASE_URL + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return parseJsonResponse(res);
}
