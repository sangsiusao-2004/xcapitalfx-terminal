const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Plan-Key',
};

class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
  }
}

// `ok` được giữ lại để tương thích với js/request/apiClient.js; `success` là key chuẩn mới.
function sendJson(res, statusCode, payload) {
  if (res.headersSent) return;
  const body = statusCode === 204 ? '' : JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...CORS_HEADERS,
  });
  res.end(body);
}

function sendSuccess(res, data, message = '') {
  sendJson(res, 200, { ok: true, success: true, message, data: data === undefined ? null : data });
}

function sendError(res, statusCode, message) {
  sendJson(res, statusCode, {
    ok: false,
    success: false,
    message,
    data: null,
    error: { message },
  });
}

module.exports = {
  HttpError,
  sendJson,
  sendSuccess,
  sendError,
};
