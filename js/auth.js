// ========== AUTH ==========
// Phiên thật nằm ở cookie httpOnly do server cấp; sessionStorage chỉ là bản sao cho code client.

export function checkAuth() {
  if (!sessionStorage.getItem('tx_auth')) {
    window.location.href = '/auth/login';
  }
}

export async function logout() {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } catch (err) {
    // Mất mạng vẫn cho đăng xuất phía client; cookie sẽ hết hạn theo thời gian.
  }
  sessionStorage.removeItem('tx_auth');
  sessionStorage.removeItem('tx_user');
  window.location.href = '/auth/login';
}
