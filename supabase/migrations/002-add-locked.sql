-- XCapital — migration 002: thêm cột khoá tài khoản (locked) cho bảng xcapital_users đã có.
--
-- Cách chạy: Supabase Dashboard → SQL Editor → New query → dán toàn bộ → Run.
-- An toàn: chỉ THÊM cột, không xoá/sửa dữ liệu; chạy lại nhiều lần không sao.
-- Mọi tài khoản hiện có mặc định KHÔNG bị khoá (locked = false).

alter table public.xcapital_users
  add column if not exists locked boolean not null default false;

-- Kiểm tra sau khi chạy: phải thấy 1 dòng "locked".
select column_name, data_type, column_default
from information_schema.columns
where table_schema = 'public' and table_name = 'xcapital_users' and column_name = 'locked';
