// Gộp + làm rối mã JS/CSS phía trình duyệt cho bản chạy thật (production).
//
// LƯU Ý QUAN TRỌNG (đọc trước khi dựa vào đây để "bảo mật"):
// Đây KHÔNG phải một lớp bảo mật thật. Trình duyệt luôn phải tải mã nguồn JS về
// mới chạy được, nên bất kỳ ai mở DevTools, đặt breakpoint hoặc đọc tab Network/
// Sources đều xem được logic thật và toàn bộ request/response — việc gộp file,
// đổi tên biến, nén dòng chỉ làm chậm một người tò mò vài phút, không chặn được
// người có kỹ thuật thật sự cố ý sao chép. Thứ bảo vệ THẬT nằm ở server:
//   - Thuật toán phân tích tín hiệu (backend/services/trendEngine.js,
//     signalServiceV2.js) không nằm trong gói này, không gửi xuống trình duyệt.
//   - Giới hạn lượt dùng / phiên đăng nhập được server xác thực qua cookie
//     (backend/server.js: requireSession), không tin bất kỳ giá trị nào client gửi lên.
// Bước này chỉ nên coi là: giảm dung lượng tải trang + gây khó chịu nhẹ cho việc
// "xem rồi copy nguyên văn", không hơn.
//
// Không bao giờ chặn được build nếu lỗi: nếu esbuild lỗi (thiếu mạng khi cài gói,
// máy không hỗ trợ...), server vẫn phải chạy được bằng mã nguồn gốc chưa nén
// (xem phần "ưu tiên bản đã gộp, nếu không có thì dùng bản gốc" trong backend/server.js).

const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

async function run() {
  let esbuild;
  try {
    esbuild = require('esbuild');
  } catch (err) {
    console.warn('[build] Không có esbuild (bỏ qua bước gộp/nén). Server sẽ tự phục vụ mã nguồn gốc. Lý do:', err.message);
    return;
  }

  fs.mkdirSync(DIST, { recursive: true });

  try {
    await esbuild.build({
      entryPoints: [path.join(ROOT, 'js', 'terminal.js')],
      bundle: true,
      minify: true,
      format: 'esm',
      target: 'es2020',
      legalComments: 'none',
      sourcemap: false,
      outfile: path.join(DIST, 'terminal.js'),
    });
    console.log('[build] Đã gộp + nén js/terminal.js (cùng auth.js, apiClient.js, config.js, watchlist.js, marketService.js) -> dist/terminal.js');
  } catch (err) {
    console.warn('[build] Gộp JS thất bại, server sẽ dùng mã nguồn gốc:', err.message);
  }

  try {
    await esbuild.build({
      entryPoints: [path.join(ROOT, 'css', 'terminal.css')],
      minify: true,
      sourcemap: false,
      outfile: path.join(DIST, 'terminal.css'),
    });
    console.log('[build] Đã nén css/terminal.css -> dist/terminal.css');
  } catch (err) {
    console.warn('[build] Nén CSS thất bại, server sẽ dùng mã nguồn gốc:', err.message);
  }
}

run().catch(err => {
  // Không bao giờ để bước này làm hỏng `npm install`/deploy: chỉ cảnh báo rồi thoát 0.
  console.warn('[build] Lỗi không mong đợi, bỏ qua bước gộp/nén:', err.message);
});
