// Docker gọi mỗi 30 giây để biết máy chạy MT5 còn trả lời không.
const token = require('fs').readFileSync('/data/token.txt', 'utf8').trim();
fetch(`http://127.0.0.1:${process.env.MT5_RUNNER_PORT}/health`, { headers: { 'auth-token': token }, signal: AbortSignal.timeout(4000) }).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1));
