// Nghiên cứu v3: lệnh lướt chốt lời CỐ ĐỊNH 100 pip vàng (= 10 USD, quy ước 1 pip = 0.1 USD).
//
// Mục tiêu người dùng: tín hiệu thắng ~100 pip, không cần giữ lệnh xa, tỉ lệ thắng cao.
// Cách làm trung thực:
//  - Thử các chiến lược phổ biến ngoài thị trường với tham số MẶC ĐỊNH sách vở (không mò số).
//  - Thực thi trên nến 1 PHÚT: vào lệnh ở giá mở phút kế tiếp sau khi nến tín hiệu đóng;
//    trong cùng 1 phút chạm cả SL và TP thì tính là THUA (bi quan).
//  - Phí mỗi lệnh 0.40 USD/oz (spread + trượt giá, mức bảo thủ cho vàng).
//  - Năm 1 (PAXG 12/2024 → 12/2025) để CHỌN. Năm 2 (XAUUSDT 12/2025 → 12/2026) chỉ mở để KIỂM TRA.
//  - Đối chứng: vào lệnh NGẪU NHIÊN cùng TP/SL. Chiến lược phải hơn đối chứng mới tính là có lợi thế.
//
// Chạy: DATA_DIR=<thư mục chứa PAXGUSDT.json, XAUUSDT.json> node backtest/v3/scalp100.js
const fs = require('fs');
const path = require('path');
const L = require('./lib3');

const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const TP = 10;          // 100 pip
const COST = 0.4;       // USD/oz mỗi lệnh
const MAX_HOLD_MIN = 12 * 60;
const SLS = [10, 15, 20];

const STRATS = require('./strategies3');

function runAll(file) {
  const m1 = L.loadMinutes(path.join(DATA, file));
  const ctx = L.buildContext(m1);
  const out = {};
  for (const [name, fn] of Object.entries(STRATS)) {
    const sigs = fn(ctx);
    out[name] = {};
    for (const sl of SLS) {
      const trades = L.execute(m1, sigs, { tp: TP, sl, cost: COST, maxHoldMin: MAX_HOLD_MIN });
      out[name][sl] = L.summary(trades, sl);
    }
  }
  return out;
}

const which = process.argv[2] || 'both';
const result = {};
if (which !== 'test') result.train = runAll('PAXGUSDT.json');
if (which !== 'train') result.test = runAll('XAUUSDT.json');

for (const [period, res] of Object.entries(result)) {
  console.log(`\n===== ${period === 'train' ? 'NĂM 1 (chọn chiến lược) PAXG 12/2024–12/2025' : 'NĂM 2 (kiểm tra) XAUUSDT 12/2025–12/2026'} =====`);
  console.log('chiến lược'.padEnd(26), SLS.map(s => `SL ${s}$: lệnh/thắng%/kỳ vọng$/KTC95$`.padEnd(46)).join(''));
  for (const [name, bySl] of Object.entries(res)) {
    console.log(name.padEnd(26), SLS.map(s => {
      const x = bySl[s];
      return (x.n ? `${x.n} / ${x.win}% / ${x.exp} / ${x.ci}` : '-').padEnd(46);
    }).join(''));
  }
}
fs.writeFileSync(path.join(__dirname, 'scalp100-result.json'), JSON.stringify({ tp: TP, cost: COST, maxHoldMin: MAX_HOLD_MIN, result }, null, 1));
