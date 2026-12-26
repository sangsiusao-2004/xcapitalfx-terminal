// Nạp trước mọi bài kiểm thử (xem "test" trong package.json): update.sh chạy kiểm thử ngay trên VPS,
// nên bài thử không được dùng .env thật hay nối vào MT5 thật của khách.
process.env.XC_NO_ENV_FILE = '1';
for (const k of Object.keys(process.env)) if (/^(MT5_|TRADE_|METAAPI_|TRUST_PROXY_)/.test(k)) delete process.env[k];
