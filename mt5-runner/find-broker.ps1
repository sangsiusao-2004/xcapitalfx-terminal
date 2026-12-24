# Mở một bản MT5 trống, gõ tên sàn vào cửa sổ "Open an Account" để MT5 tự tải địa chỉ máy chủ của sàn đó
# về tệp Config\servers.dat. Không đăng nhập, không mở tài khoản. In ra số công ty tìm được thêm.
param([string]$Dir, [string]$Queries)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public class Win {
  delegate bool E(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(E e, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, int m, IntPtr w, string s);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, int m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, E e, IntPtr l);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
  public static IntPtr Child(IntPtr top, int id) { IntPtr r = IntPtr.Zero; EnumChildWindows(top, (h, l) => { if (GetDlgCtrlID(h) == id) { r = h; return false; } return true; }, IntPtr.Zero); return r; }
  // cửa sổ hộp thoại của tiến trình có ô tìm sàn (10814)
  public static IntPtr Dialog(uint pid) { IntPtr r = IntPtr.Zero; EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p != pid) return true; var c = new StringBuilder(50); GetClassName(h, c, 50); if (c.ToString() == "#32770" && Child(h, 10814) != IntPtr.Zero) { r = h; return false; } return true; }, IntPtr.Zero); return r; }
}
'@
$z = [IntPtr]::Zero
Remove-Item "$Dir\Config\accounts.dat" -ErrorAction SilentlyContinue   # chưa có tài khoản thì MT5 tự mở cửa sổ tìm sàn
$p = Start-Process "$Dir\terminal64.exe" -ArgumentList '/portable' -WindowStyle Minimized -PassThru
try {
  $dlg = $z
  for ($i = 0; $i -lt 60 -and $dlg -eq $z; $i++) { Start-Sleep -Milliseconds 500; $dlg = [Win]::Dialog([uint32]$p.Id) }
  if ($dlg -eq $z) { throw 'khong thay cua so tim san' }
  Start-Sleep 2
  $list = [Win]::Child($dlg, 10729); $edit = [Win]::Child($dlg, 10814); $button = [Win]::Child($dlg, 10815)
  $before = [int][Win]::SendMessage($list, 0x1004, $z, $z); $first = $before
  foreach ($q in $Queries.Split('|')) {
    $null = [Win]::SendMessage($edit, 12, $z, $q)
    $null = [Win]::PostMessage($dlg, 0x111, [IntPtr]10815, $button)
    $now = $before
    for ($i = 0; $i -lt 16 -and $now -le $before; $i++) { Start-Sleep -Milliseconds 500; $now = [int][Win]::SendMessage($list, 0x1004, $z, $z) }
    if ($now -gt $before) { Start-Sleep -Milliseconds 800; $before = [int][Win]::SendMessage($list, 0x1004, $z, $z); break }
  }
  $null = [Win]::PostMessage($dlg, 0x111, [IntPtr]2, $z)
  Start-Sleep -Milliseconds 700
  "found=$($before - $first)"
} finally {
  $null = $p.CloseMainWindow()
  if (-not $p.WaitForExit(15000)) { $p.Kill() }
}
