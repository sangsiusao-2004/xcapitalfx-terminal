const fs = require('fs');
const path = require('path');
const { CONFIG } = require('../config');
const { HttpError } = require('../utils/jsonResponse');

const STORE_PATH = path.resolve(__dirname, '..', '..', 'data', 'auth-store.json');
const USERS_TABLE = 'xcapital_users';

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function useSupabase() {
  return Boolean(CONFIG.supabaseUrl && CONFIG.supabaseServiceRoleKey);
}

function supabaseBaseUrl() {
  return CONFIG.supabaseUrl.replace(/\/+$/, '');
}

async function supabaseRequest(method, table, query = '', body) {
  const url = `${supabaseBaseUrl()}/rest/v1/${table}${query}`;
  const headers = {
    apikey: CONFIG.supabaseServiceRoleKey,
    'Content-Type': 'application/json',
  };
  if (!CONFIG.supabaseServiceRoleKey.startsWith('sb_secret_')) {
    headers.Authorization = `Bearer ${CONFIG.supabaseServiceRoleKey}`;
  }

  if (method === 'POST') {
    headers.Prefer = 'resolution=merge-duplicates,return=representation';
  } else if (method === 'PATCH') {
    headers.Prefer = 'return=representation';
  }

  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    // Không kết nối được Supabase (DNS, mạng, timeout, project bị xoá/pause...).
    const reason = err?.cause?.code || err?.name || 'UNKNOWN';
    console.error(`[supabase] Không kết nối được ${supabaseBaseUrl()} (${reason}):`, err?.cause?.message || err.message);
    throw new HttpError(503, 'Hệ thống đang gián đoạn kết nối cơ sở dữ liệu. Vui lòng thử lại sau ít phút.');
  }

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Supabase error: ${text}`);
  }

  if (res.status === 204) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// Các cột "tuỳ chọn" có thể chưa tồn tại trên schema Supabase cũ. Nếu thiếu cột nào
// (PGRST204) thì tự bỏ ĐÚNG cột đó rồi thử lại, nên việc tạo/sửa tài khoản không bao
// giờ gãy khi schema chưa thêm cột mới (vd must_change_password). Thêm cột vào bảng để
// giá trị được lưu lại đầy đủ: ALTER TABLE xcapital_users ADD COLUMN must_change_password boolean DEFAULT false;
// `locked` cũng là tuỳ chọn để bản mới không làm gãy đăng nhập khi chưa chạy migration 002; riêng thao
// tác khoá thì authService.setLocked đọc lại để chắc chắn đã lưu, chưa có cột thì báo lỗi rõ ràng.
const OPTIONAL_USER_COLUMNS = ['telegram_id', 'telegram_username', 'telegram_verified', 'must_change_password', 'locked'];

async function upsertUserRow(row) {
  let attempt = { ...row };
  for (let i = 0; i <= OPTIONAL_USER_COLUMNS.length; i++) {
    try {
      return await supabaseRequest('POST', USERS_TABLE, '?on_conflict=email', attempt);
    } catch (err) {
      const message = String(err?.message || '');
      const missing = OPTIONAL_USER_COLUMNS.find(
        col => message.includes('PGRST204') && message.includes(`'${col}' column`) && (col in attempt)
      );
      if (!missing) throw err;
      attempt = { ...attempt };
      delete attempt[missing];
    }
  }
  throw new Error('Supabase upsert thất bại sau khi đã bỏ các cột tuỳ chọn còn thiếu');
}

function toDbUser(user) {
  return {
    name: user.name,
    email: normalizeEmail(user.email),
    password_hash: user.passwordHash,
    plan: user.plan || 'Free',
    plan_expires_at: user.planExpiresAt || null,
    role: user.role === 'admin' ? 'admin' : 'user',
    verified: Boolean(user.verified),
    must_change_password: Boolean(user.mustChangePassword),
    locked: Boolean(user.locked),
    telegram_id: user.telegramId || null,
    telegram_username: user.telegramUsername || null,
    telegram_verified: Boolean(user.telegramVerified),
    created_at: user.createdAt || new Date().toISOString(),
    updated_at: user.updatedAt || new Date().toISOString(),
  };
}

function fromDbUser(row) {
  if (!row) return null;
  return {
    name: row.name,
    email: row.email,
    passwordHash: row.password_hash,
    plan: row.plan || 'Free',
    planExpiresAt: row.plan_expires_at,
    role: row.role === 'admin' ? 'admin' : 'user',
    verified: Boolean(row.verified),
    mustChangePassword: Boolean(row.must_change_password),
    locked: Boolean(row.locked),
    telegramId: row.telegram_id || '',
    telegramUsername: row.telegram_username || '',
    telegramVerified: Boolean(row.telegram_verified),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function ensureStore() {
  if (!fs.existsSync(STORE_PATH)) {
    fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
    fs.writeFileSync(STORE_PATH, JSON.stringify({ users: {} }, null, 2));
  }
}

function readStore() {
  ensureStore();
  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf8').replace(/^﻿/, '');
    const parsed = JSON.parse(raw);
    return { users: parsed.users || {} };
  } catch (err) {
    return { users: {} };
  }
}

function writeStore(store) {
  fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2));
}

async function getUserByEmail(email) {
  const normalizedEmail = normalizeEmail(email);

  if (useSupabase()) {
    const rows = await supabaseRequest(
      'GET',
      USERS_TABLE,
      `?email=eq.${encodeURIComponent(normalizedEmail)}&select=*&limit=1`
    );
    return fromDbUser(rows?.[0]);
  }

  const store = readStore();
  return store.users[normalizedEmail] || null;
}

async function saveUser(email, user) {
  const normalizedEmail = normalizeEmail(email);
  const normalizedUser = { ...user, email: normalizedEmail };

  if (useSupabase()) {
    const rows = await upsertUserRow(toDbUser(normalizedUser));
    return fromDbUser(rows?.[0]) || normalizedUser;
  }

  const store = readStore();
  store.users[normalizedEmail] = normalizedUser;
  writeStore(store);
  return normalizedUser;
}

async function listUsers() {
  if (useSupabase()) {
    const rows = await supabaseRequest(
      'GET',
      USERS_TABLE,
      '?select=*&order=created_at.desc&limit=1000'
    );
    return (rows || []).map(fromDbUser);
  }

  const store = readStore();
  return Object.values(store.users).sort(
    (a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  );
}

module.exports = {
  normalizeEmail,
  getUserByEmail,
  saveUser,
  listUsers,
};
