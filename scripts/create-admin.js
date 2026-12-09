#!/usr/bin/env node
// Tạo (hoặc nâng lên) tài khoản ADMIN đầu tiên để đăng nhập trang /admin.
//
// Dùng:
//   node scripts/create-admin.js <email> "<Họ tên>"
//   node scripts/create-admin.js <email> "<Họ tên>" --promote   (nâng tài khoản đã có lên admin)
//
// Mật khẩu: nếu đặt biến môi trường ADMIN_PASSWORD (>= 8 ký tự) thì dùng nó; nếu không,
// script sinh mật khẩu ngẫu nhiên mạnh và in ra terminal ĐÚNG MỘT LẦN. Mật khẩu không
// bao giờ đi qua HTTP hay được ghi vào file/log. Chạy trên máy bạn, dùng .env hiện có
// (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY) nên tạo thẳng vào DB Supabase.
const { loadEnvFile } = require('../backend/utils/loadEnv');
loadEnvFile();

const crypto = require('crypto');
const repository = require('../backend/repositories/authRepository');
const authService = require('../backend/services/authService');

async function main() {
  const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
  const promote = process.argv.includes('--promote');
  const [emailArg, nameArg] = args;
  if (!emailArg) {
    console.error('Thiếu email. Dùng: node scripts/create-admin.js <email> "<Họ tên>" [--promote]');
    process.exit(1);
  }
  const email = repository.normalizeEmail(emailArg);
  const existing = await repository.getUserByEmail(email);

  if (existing) {
    if (!promote) {
      console.error(`Tài khoản ${email} đã tồn tại. Thêm --promote nếu muốn nâng nó lên admin.`);
      process.exit(1);
    }
    await repository.saveUser(email, {
      ...existing,
      role: 'admin',
      plan: 'VIP',
      planExpiresAt: null,
      telegramVerified: true,
      updatedAt: new Date().toISOString(),
    });
    console.log(`Đã nâng ${email} lên ADMIN (giữ nguyên mật khẩu hiện tại).`);
    return;
  }

  const envPassword = process.env.ADMIN_PASSWORD;
  const password = envPassword && envPassword.length >= 8
    ? envPassword
    : crypto.randomBytes(12).toString('base64url');
  const generated = !(envPassword && envPassword.length >= 8);

  await authService.createUser({
    name: nameArg || 'Admin',
    email,
    plan: 'VIP',
    role: 'admin',
    password,
  });

  console.log(`Đã tạo ADMIN: ${email}`);
  if (generated) {
    console.log('Mật khẩu (chỉ hiện lần này, hãy lưu vào trình quản lý mật khẩu):');
    console.log(`  ${password}`);
  } else {
    console.log('Mật khẩu = giá trị ADMIN_PASSWORD bạn đã đặt.');
  }
}

main().catch(err => {
  console.error('Lỗi:', err.message);
  process.exit(1);
});
