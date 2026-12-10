const crypto = require('crypto');
const repository = require('../repositories/authRepository');
const { HttpError } = require('../utils/jsonResponse');
const sessionService = require('./sessionService');

// Tên đăng nhập tự do: 3–32 ký tự, chỉ gồm chữ thường a-z, số, dấu . _ - và @ (để các tài
// khoản cũ dạng email vẫn hợp lệ). Phải bắt đầu bằng chữ hoặc số, không có khoảng trắng.
// Không phân biệt hoa/thường ("Ryan" và "ryan" là một tài khoản) vì đã chuẩn hoá về chữ thường.
const USERNAME_RE = /^[a-z0-9][a-z0-9._@-]{2,31}$/;
const MIN_PASSWORD = 8;
const ALLOWED_PLANS = new Set(['Free', 'Pro', 'Premium', 'VIP']);

const badRequest = message => new HttpError(400, message);
const unauthorized = message => new HttpError(401, message);

function publicUser(user) {
  return {
    name: user.name,
    email: user.email,
    plan: user.plan || 'Free',
    planExpiresAt: user.planExpiresAt || null,
    role: user.role === 'admin' ? 'admin' : 'user',
    verified: Boolean(user.verified),
    // Bắt đổi mật khẩu lần đăng nhập đầu khi admin vừa cấp/đặt lại mật khẩu tạm.
    mustChangePassword: Boolean(user.mustChangePassword),
    // Tài khoản bị admin khoá: không đăng nhập được, mọi phiên đang mở bị thu hồi ngay.
    locked: Boolean(user.locked),
    telegramId: user.telegramId || '',
    telegramUsername: user.telegramUsername || '',
    telegramVerified: Boolean(user.telegramVerified),
    createdAt: user.createdAt,
  };
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, hash] = storedHash.split(':');
  const candidate = Buffer.from(hashPassword(password, salt).split(':')[1], 'hex');
  const expected = Buffer.from(hash, 'hex');
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

// Mật khẩu tạm mạnh (~72 bit ngẫu nhiên) cho tài khoản admin vừa cấp. Vì backend
// KHÔNG còn tự cho đăng ký, mật khẩu do admin cấp là lớp phòng thủ chính — phải
// ngẫu nhiên, không theo khuôn mẫu đoán được.
function generateTempPassword() {
  return crypto.randomBytes(9).toString('base64url');
}

function validateEmail(email) {
  const normalized = repository.normalizeEmail(email);
  if (!USERNAME_RE.test(normalized)) {
    throw badRequest('Tên đăng nhập 3–32 ký tự, chỉ gồm chữ không dấu, số và các dấu . _ - (không có khoảng trắng)');
  }
  return normalized;
}

async function getPublicUser(email) {
  const user = await repository.getUserByEmail(email);
  return user ? publicUser(user) : null;
}

// Người dùng ứng với một cookie phiên, hoặc null nếu tài khoản không còn tồn tại hay mật khẩu đã
// đổi/đặt lại kể từ lúc cấp cookie (phiên cũ bị thu hồi).
async function getSessionUser(session) {
  if (!session || !session.email) return null;
  const user = await repository.getUserByEmail(session.email);
  if (!user || user.locked || !sessionService.matchesVersion(session, user.passwordHash)) return null;
  return publicUser(user);
}

// Giá trị "phiên bản" để gắn vào cookie mới (gọi sau khi đăng nhập hoặc đổi mật khẩu thành công).
async function getSessionVersion(email) {
  const user = await repository.getUserByEmail(email);
  return user ? sessionService.versionFor(user.passwordHash) : null;
}

async function login({ user, email, password } = {}) {
  const identifier = repository.normalizeEmail(user || email);
  if (!identifier || !password) throw badRequest('Vui lòng nhập đầy đủ thông tin');

  const existingUser = await repository.getUserByEmail(identifier);
  if (!existingUser || !verifyPassword(String(password || ''), existingUser.passwordHash)) {
    throw unauthorized('Sai tên đăng nhập hoặc mật khẩu');
  }
  // Chỉ báo "bị khoá" SAU khi mật khẩu đúng, để người ngoài không dò được tài khoản nào đang bị khoá.
  if (existingUser.locked) {
    throw new HttpError(403, 'Tài khoản của bạn đã bị khoá. Vui lòng liên hệ admin.');
  }

  return publicUser(existingUser);
}

function resolvePlanExpiry({ plan, durationDays, expiresAt }) {
  if (plan === 'Free') return null;

  if (expiresAt) {
    const parsed = new Date(expiresAt);
    if (Number.isNaN(parsed.getTime())) throw badRequest('Ngày hết hạn không hợp lệ');
    return parsed.toISOString();
  }

  const days = Number(durationDays || 0);
  if (Number.isFinite(days) && days > 0) {
    return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
  }

  return null;
}

// Admin tự cấp tài khoản cho khách (thay cho luồng tự đăng ký bằng email/OTP đã bỏ).
// Sinh mật khẩu tạm, trả về MỘT LẦN cho admin đưa khách; khách bị bắt đổi khi đăng nhập.
async function createUser({ name, email, plan, durationDays, expiresAt, role, password } = {}) {
  const normalizedEmail = validateEmail(email);
  const cleanName = String(name || '').trim();
  if (!cleanName) throw badRequest('Vui lòng nhập họ và tên');

  const requestedPlan = String(plan || 'Free').trim() || 'Free';
  if (!ALLOWED_PLANS.has(requestedPlan)) throw badRequest('Gói tài khoản không hợp lệ');
  if (await repository.getUserByEmail(normalizedEmail)) throw badRequest('Email này đã được cấp tài khoản');

  // Mật khẩu: caller tin cậy (script bootstrap admin) có thể truyền sẵn → dùng luôn, không
  // bắt đổi. Qua HTTP thì không truyền → sinh mật khẩu tạm ngẫu nhiên, bắt khách đổi lần đầu.
  const providedPassword = password && String(password).length >= MIN_PASSWORD ? String(password) : null;
  const finalPassword = providedPassword || generateTempPassword();
  const now = new Date().toISOString();
  const user = {
    name: cleanName,
    email: normalizedEmail,
    passwordHash: hashPassword(finalPassword),
    plan: requestedPlan,
    planExpiresAt: resolvePlanExpiry({ plan: requestedPlan, durationDays, expiresAt }),
    // role chỉ được đặt từ caller tin cậy (bootstrap). Route HTTP KHÔNG truyền role → luôn 'user'.
    role: role === 'admin' ? 'admin' : 'user',
    verified: true,
    mustChangePassword: !providedPassword,
    telegramId: '',
    telegramUsername: '',
    // Admin tự cấp = đã bảo chứng khách → mở full quyền lợi gói ngay (bỏ bước verify Telegram cũ).
    telegramVerified: true,
    createdAt: now,
    updatedAt: now,
  };
  await repository.saveUser(normalizedEmail, user);
  return { user: publicUser(user), tempPassword: providedPassword ? null : finalPassword };
}

// Admin đặt lại mật khẩu (thay cho luồng quên-mật-khẩu qua email cũ): cấp mật khẩu tạm mới.
async function adminResetPassword({ email } = {}) {
  const normalizedEmail = validateEmail(email);
  const existingUser = await repository.getUserByEmail(normalizedEmail);
  if (!existingUser) throw badRequest('Không tìm thấy tài khoản');

  const tempPassword = generateTempPassword();
  const updatedUser = {
    ...existingUser,
    passwordHash: hashPassword(tempPassword),
    mustChangePassword: true,
    updatedAt: new Date().toISOString(),
  };
  await repository.saveUser(normalizedEmail, updatedUser);
  return { user: publicUser(updatedUser), tempPassword };
}

// Người dùng tự đổi mật khẩu — bắt buộc đang đăng nhập (email lấy từ phiên, không từ body)
// và phải nhập đúng mật khẩu hiện tại.
async function changePassword({ email, currentPassword, newPassword } = {}) {
  const normalizedEmail = repository.normalizeEmail(email);
  const existingUser = await repository.getUserByEmail(normalizedEmail);
  if (!existingUser) throw unauthorized('Phiên đăng nhập không hợp lệ. Vui lòng đăng nhập lại.');

  if (!verifyPassword(String(currentPassword || ''), existingUser.passwordHash)) {
    throw badRequest('Mật khẩu hiện tại không đúng');
  }
  if (!newPassword || String(newPassword).length < MIN_PASSWORD) {
    throw badRequest(`Mật khẩu mới tối thiểu ${MIN_PASSWORD} ký tự`);
  }
  if (String(newPassword) === String(currentPassword)) {
    throw badRequest('Mật khẩu mới phải khác mật khẩu hiện tại');
  }

  const updatedUser = {
    ...existingUser,
    passwordHash: hashPassword(String(newPassword)),
    mustChangePassword: false,
    updatedAt: new Date().toISOString(),
  };
  await repository.saveUser(normalizedEmail, updatedUser);
  return publicUser(updatedUser);
}

async function updatePlan({ email, plan, durationDays, expiresAt, telegramVerified } = {}) {
  const normalizedEmail = validateEmail(email);
  const requestedPlan = String(plan || '').trim();

  if (requestedPlan && !ALLOWED_PLANS.has(requestedPlan)) {
    throw badRequest('Gói tài khoản không hợp lệ');
  }

  const existingUser = await repository.getUserByEmail(normalizedEmail);
  if (!existingUser) throw badRequest('Không tìm thấy tài khoản');
  const nextPlan = requestedPlan || existingUser.plan || 'Free';
  const shouldUpdateExpiry = Boolean(requestedPlan || durationDays || expiresAt);

  const updatedUser = {
    ...existingUser,
    plan: nextPlan,
    planExpiresAt: shouldUpdateExpiry
      ? resolvePlanExpiry({ plan: nextPlan, durationDays, expiresAt })
      : (existingUser.planExpiresAt || null),
    telegramVerified: typeof telegramVerified === 'boolean'
      ? telegramVerified
      : Boolean(existingUser.telegramVerified),
    updatedAt: new Date().toISOString(),
  };
  await repository.saveUser(normalizedEmail, updatedUser);
  return publicUser(updatedUser);
}

// Danh sách tài khoản cho bảng điều khiển admin. Đi qua publicUser() nên không lộ passwordHash.
// Admin khoá / mở khoá tài khoản khách. Khoá có hiệu lực ngay: getSessionUser trả null cho tài khoản
// bị khoá nên mọi phiên đang mở (kể cả trên thiết bị khác) bị đá ra ở lần gọi API kế tiếp.
async function setLocked({ email, locked } = {}) {
  const normalizedEmail = validateEmail(email);
  if (typeof locked !== 'boolean') throw badRequest('Thiếu trạng thái khoá (locked = true/false)');
  const existingUser = await repository.getUserByEmail(normalizedEmail);
  if (!existingUser) throw badRequest('Không tìm thấy tài khoản');
  // Không cho khoá admin: tránh tự khoá mình hoặc khoá hết admin rồi không ai vào được trang quản trị.
  if (existingUser.role === 'admin') throw badRequest('Không thể khoá tài khoản admin.');

  await repository.saveUser(normalizedEmail, {
    ...existingUser,
    locked,
    updatedAt: new Date().toISOString(),
  });

  // Đọc lại để chắc chắn trạng thái đã thật sự được lưu. Bảng Supabase cũ chưa có cột `locked` thì
  // lệnh lưu vẫn "thành công" nhưng bỏ qua cột đó: phải báo lỗi, không được để admin tưởng đã khoá.
  const saved = await repository.getUserByEmail(normalizedEmail);
  if (!saved || Boolean(saved.locked) !== locked) {
    throw new HttpError(500, 'Chưa lưu được trạng thái khoá. Hãy chạy file supabase/migrations/002-add-locked.sql trên Supabase rồi thử lại.');
  }
  return publicUser(saved);
}

async function listUsers() {
  const users = await repository.listUsers();
  return users.map(publicUser);
}

module.exports = {
  getPublicUser,
  getSessionUser,
  getSessionVersion,
  listUsers,
  login,
  createUser,
  adminResetPassword,
  changePassword,
  updatePlan,
  setLocked,
};
