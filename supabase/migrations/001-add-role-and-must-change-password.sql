-- XCapital — migration 001: nâng cấp bảng xcapital_users ĐÃ TỒN TẠI lên phiên bản có
-- phân quyền (role) và bắt đổi mật khẩu tạm (must_change_password).
--
-- Vì sao cần: supabase/schema.sql chỉ dùng "create table if not exists", nên với bảng cũ
-- nó KHÔNG thêm cột mới. Thiếu cột thì đăng nhập/cấp tài khoản của bản mới sẽ lỗi.
--
-- Cách chạy: Supabase Dashboard → SQL Editor → New query → dán toàn bộ → Run.
-- An toàn: chỉ THÊM cột/ràng buộc, không xoá hay sửa dữ liệu; chạy lại nhiều lần không sao.
-- Tài khoản cũ giữ nguyên, trở thành role='user' và must_change_password=false.

alter table public.xcapital_users
  add column if not exists role text not null default 'user';

alter table public.xcapital_users
  add column if not exists must_change_password boolean not null default false;

-- Chỉ cho phép role hợp lệ (bỏ qua nếu đã có ràng buộc này).
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.xcapital_users'::regclass
      and conname = 'xcapital_users_role_check'
  ) then
    alter table public.xcapital_users
      add constraint xcapital_users_role_check check (role in ('user', 'admin'));
  end if;
end $$;

-- Bản mới có thêm gói VIP. Ràng buộc gói cũ (nếu chỉ liệt kê Free/Pro/Premium) sẽ chặn
-- việc nâng lên VIP, nên thay bằng ràng buộc đủ 4 gói. Tên ràng buộc cũ có thể khác nhau
-- tuỳ cách bảng được tạo, nên tìm theo nội dung thay vì đoán tên.
do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.xcapital_users'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%plan%'
      and conname <> 'xcapital_users_plan_check_v2'
  loop
    execute format('alter table public.xcapital_users drop constraint %I', c.conname);
  end loop;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.xcapital_users'::regclass
      and conname = 'xcapital_users_plan_check_v2'
  ) then
    alter table public.xcapital_users
      add constraint xcapital_users_plan_check_v2
      check (plan in ('Free', 'Pro', 'Premium', 'VIP'));
  end if;
end $$;

create index if not exists xcapital_users_role_idx on public.xcapital_users (role);

-- Giữ bảo mật như schema gốc (chạy lại không hại): RLS bật, không policy, thu quyền khoá công khai.
alter table public.xcapital_users enable row level security;
alter table public.signal_usage   enable row level security;
revoke all on public.xcapital_users from anon, authenticated;
revoke all on public.signal_usage   from anon, authenticated;

-- Kiểm tra sau khi chạy: phải thấy 2 dòng role và must_change_password.
select column_name, data_type, column_default
from information_schema.columns
where table_schema = 'public' and table_name = 'xcapital_users'
  and column_name in ('role', 'must_change_password')
order by column_name;
