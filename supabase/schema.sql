-- XCapital — schema Supabase sạch cho mô hình "admin tự cấp tài khoản".
-- Chạy MỘT LẦN trong: Supabase Dashboard → SQL Editor → New query → dán toàn bộ → Run.
-- Có thể chạy lại an toàn (IF NOT EXISTS).

-- 1) Tài khoản người dùng -------------------------------------------------------------
create table if not exists public.xcapital_users (
  email                text primary key,                       -- tên đăng nhập (chữ thường)
  name                 text        not null default '',
  password_hash        text        not null,                   -- scrypt "salt:hash", không bao giờ lưu mật khẩu thô
  plan                 text        not null default 'Free'
                       check (plan in ('Free', 'Pro', 'Premium', 'VIP')),
  plan_expires_at      timestamptz,                            -- null = không hết hạn / Free
  role                 text        not null default 'user'
                       check (role in ('user', 'admin')),
  verified             boolean     not null default true,
  must_change_password boolean     not null default false,     -- true = bắt đổi MK ở lần đăng nhập đầu
  locked               boolean     not null default false,     -- true = admin đã khoá, không đăng nhập được
  telegram_id          text,
  telegram_username    text,
  telegram_verified    boolean     not null default false,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

create index if not exists xcapital_users_created_at_idx on public.xcapital_users (created_at desc);
create index if not exists xcapital_users_role_idx       on public.xcapital_users (role);

-- 2) Lượt dùng phân tích tín hiệu theo ngày --------------------------------------------
create table if not exists public.signal_usage (
  email         text        not null,
  usage_date    date        not null,
  count         integer     not null default 0,
  last_used_at  timestamptz,
  updated_at    timestamptz not null default now(),
  primary key (email, usage_date)                              -- backend upsert với on_conflict=email,usage_date
);

-- 3) BẢO MẬT: bật Row Level Security, KHÔNG tạo policy nào --------------------------------
-- Khoá `publishable` (anon) có thể nằm công khai trong trình duyệt → với RLS bật và không có
-- policy, nó KHÔNG đọc/ghi được gì. Chỉ backend dùng khoá `secret` (sb_secret_...) mới truy cập
-- được vì khoá secret bỏ qua RLS. Đừng bao giờ thêm policy "using (true)" cho 2 bảng này.
alter table public.xcapital_users enable row level security;
alter table public.signal_usage   enable row level security;

-- Thu hồi quyền mặc định của các vai trò công khai cho chắc chắn (phòng thủ nhiều lớp).
revoke all on public.xcapital_users from anon, authenticated;
revoke all on public.signal_usage   from anon, authenticated;
