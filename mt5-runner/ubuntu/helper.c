// Trợ thủ chạy bên trong Wine, làm hai việc mà bản Windows dùng PowerShell:
//   helper.exe close <thư mục>            đóng êm mọi MT5 nằm trong thư mục đó (để MT5 ghi nốt nhật ký), quá 12 giây thì buộc dừng
//   helper.exe find <thư mục> <sàn|sàn>   mở MT5 trống, gõ tên sàn vào cửa sổ "Open an Account" để lấy địa chỉ máy chủ
// Không đăng nhập, không đặt lệnh. Biên dịch: x86_64-w64-mingw32-gcc -municode -DUNICODE -D_UNICODE -O2 -s -o helper.exe helper.c -lpsapi
#define _WIN32_WINNT 0x0601
#include <windows.h>
#include <tlhelp32.h>
#include <stdio.h>
#include <wchar.h>

static wchar_t root[MAX_PATH];
static DWORD pids[256]; static int npids;

static void slashes(wchar_t *s) { for (; *s; s++) if (*s == L'/') *s = L'\\'; }

// Chỉ nhận đúng terminal64.exe nằm dưới thư mục được giao
static void scan(void) {
  npids = 0;
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  PROCESSENTRY32W e; e.dwSize = sizeof e;
  if (snap == INVALID_HANDLE_VALUE) return;
  for (BOOL ok = Process32FirstW(snap, &e); ok && npids < 256; ok = Process32NextW(snap, &e)) {
    if (_wcsicmp(e.szExeFile, L"terminal64.exe")) continue;
    HANDLE p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, e.th32ProcessID);
    if (!p) continue;
    wchar_t path[MAX_PATH * 2]; DWORD n = MAX_PATH * 2;
    if (QueryFullProcessImageNameW(p, 0, path, &n) && !_wcsnicmp(path, root, wcslen(root))) pids[npids++] = e.th32ProcessID;
    CloseHandle(p);
  }
  CloseHandle(snap);
}

static BOOL CALLBACK close_top(HWND h, LPARAM pid) {
  DWORD own; GetWindowThreadProcessId(h, &own);
  if (own == (DWORD)pid && !GetWindow(h, GW_OWNER)) PostMessageW(h, WM_CLOSE, 0, 0);
  return TRUE;
}

static int close_all(void) {
  int seen = 0;
  for (int round = 0; round < 4; round++) { // MT5 tự cập nhật thì có thể tự mở lại một lần
    scan();
    if (!npids) break;
    seen += npids;
    HANDLE h[256]; int n = npids;
    for (int i = 0; i < n; i++) { h[i] = OpenProcess(SYNCHRONIZE | PROCESS_TERMINATE, FALSE, pids[i]); EnumWindows(close_top, pids[i]); }
    DWORD end = GetTickCount() + 12000;
    for (int i = 0; i < n; i++) {
      if (!h[i]) continue;
      LONG left = (LONG)(end - GetTickCount());
      if (WaitForSingleObject(h[i], left > 0 ? left : 0) != WAIT_OBJECT_0) { TerminateProcess(h[i], 1); WaitForSingleObject(h[i], 3000); }
      CloseHandle(h[i]);
    }
    Sleep(500);
  }
  scan();
  printf("closed=%d left=%d\n", seen, npids);
  return npids ? 1 : 0;
}

static HWND found; static int want;
static BOOL CALLBACK child_cb(HWND h, LPARAM l) { (void)l; if (GetDlgCtrlID(h) == want) { found = h; return FALSE; } return TRUE; }
static HWND child(HWND top, int id) { found = NULL; want = id; EnumChildWindows(top, child_cb, 0); return found; }
static HWND dialog;
static BOOL CALLBACK dialog_cb(HWND h, LPARAM pid) {
  DWORD own; wchar_t cls[50];
  GetWindowThreadProcessId(h, &own);
  if (own != (DWORD)pid) return TRUE;
  GetClassNameW(h, cls, 50);
  if (!wcscmp(cls, L"#32770") && child(h, 10814)) { dialog = h; return FALSE; }
  return TRUE;
}
static LRESULT ask(HWND h, UINT m, WPARAM w, LPARAM l) { DWORD_PTR r = 0; SendMessageTimeoutW(h, m, w, l, SMTO_ABORTIFHUNG, 5000, &r); return (LRESULT)r; }

static int find(wchar_t *queries) {
  wchar_t cmd[MAX_PATH * 2]; STARTUPINFOW si = { sizeof si }; PROCESS_INFORMATION pi;
  swprintf(cmd, MAX_PATH * 2, L"%lsConfig\\accounts.dat", root); DeleteFileW(cmd); // chưa có tài khoản thì MT5 tự mở cửa sổ tìm sàn
  swprintf(cmd, MAX_PATH * 2, L"\"%lsterminal64.exe\" /portable", root);
  if (!CreateProcessW(NULL, cmd, NULL, NULL, FALSE, 0, NULL, root, &si, &pi)) { printf("error=start %lu\n", GetLastError()); return 1; }
  for (int i = 0; i < 90 && !dialog; i++) { Sleep(500); scan(); for (int k = 0; k < npids && !dialog; k++) EnumWindows(dialog_cb, pids[k]); }
  int first = 0, before = 0, rc = 0;
  if (!dialog) { printf("error=no-dialog\n"); rc = 1; }
  else {
    Sleep(4000); // MT5 vừa mở cần nối mạng xong mới tìm được
    HWND list = child(dialog, 10729), edit = child(dialog, 10814), button = child(dialog, 10815);
    first = before = (int)ask(list, 0x1004, 0, 0);
    wchar_t *ctx = NULL;
    for (wchar_t *q = wcstok_s(queries, L"|", &ctx); q; q = wcstok_s(NULL, L"|", &ctx)) {
      ask(edit, WM_SETTEXT, 0, (LPARAM)q);
      PostMessageW(dialog, WM_COMMAND, 10815, (LPARAM)button);
      int now = before;
      for (int i = 0; i < 16 && now <= before; i++) { Sleep(500); now = (int)ask(list, 0x1004, 0, 0); }
      if (now > before) { Sleep(800); before = (int)ask(list, 0x1004, 0, 0); break; }
    }
    PostMessageW(dialog, WM_COMMAND, IDCANCEL, 0);
    Sleep(700);
    printf("found=%d\n", before - first);
  }
  CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
  return close_all() || rc;
}

int wmain(int argc, wchar_t **argv) {
  if (argc < 3 || wcslen(argv[2]) < 6 || wcslen(argv[2]) > MAX_PATH - 40) return 2; // không nhận thư mục gốc
  wcscpy(root, argv[2]); slashes(root);
  if (root[wcslen(root) - 1] != L'\\') wcscat(root, L"\\");
  if (!wcscmp(argv[1], L"close")) return close_all();
  if (!wcscmp(argv[1], L"find") && argc > 3) return find(argv[3]);
  return 2;
}
