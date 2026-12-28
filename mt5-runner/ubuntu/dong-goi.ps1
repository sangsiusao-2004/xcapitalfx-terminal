# Gom những thứ máy chạy MT5 trên Ubuntu cần vào một thư mục. Chạy trên máy Windows đã cài MT5.
# KHÔNG đưa thư mục này lên GitHub: terminal64.exe là phần mềm của MetaQuotes. Không chứa mật khẩu hay khoá nào.
param([string]$Out = "$PSScriptRoot\goi", [string]$Mt5 = 'C:\Program Files\MetaTrader 5',
  # terminal64.exe bản thường (x64). KHÔNG lấy từ máy này: MT5 cài trên CPU mới là bản AVX2, sập ngay trên VPS CPU cũ. Xem README.
  [Parameter(Mandatory)][string]$Terminal)
$ErrorActionPreference = 'Stop'
$runner = Split-Path $PSScriptRoot
New-Item -ItemType Directory -Force "$Out\mt5", "$Out\runner", "$Out\build" | Out-Null
Copy-Item "$runner\XCapitalWorker.mq5" "$Out\build\" -Force
Remove-Item "$Out\build\XCapitalWorker.ex5" -ErrorAction SilentlyContinue
Start-Process "$Mt5\MetaEditor64.exe" -ArgumentList "/compile:`"$Out\build\XCapitalWorker.mq5`"", "/log:`"$Out\build\compile.log`"" -Wait
if (-not (Test-Path "$Out\build\XCapitalWorker.ex5")) { throw "Khong bien dich duoc, xem $Out\build\compile.log" }
Move-Item "$Out\build\XCapitalWorker.ex5" "$Out\mt5\" -Force
(Get-FileHash "$runner\XCapitalWorker.mq5" -Algorithm SHA256).Hash.ToLower() | Set-Content "$Out\mt5\worker.sha256" -NoNewline
if ((Get-AuthenticodeSignature $Terminal).Status -ne 'Valid') { throw "Chu ky cua $Terminal khong hop le" }
Copy-Item $Terminal "$Out\mt5\terminal64.exe" -Force
$lib = "$env:LOCALAPPDATA\XCapitalMT5\library"
if (Test-Path $lib) { New-Item -ItemType Directory -Force "$Out\mt5\library" | Out-Null; Copy-Item "$lib\*" "$Out\mt5\library\" -Force }
Copy-Item "$runner\runner.js", "$runner\terminal.js", "$runner\os-linux.js", "$runner\companies.json", "$runner\XCapitalWorker.mq5" "$Out\runner\" -Force
foreach ($f in 'helper.c', 'Dockerfile', 'kiem-tra.js', 'thu-mo.js', 'chay.sh') { [IO.File]::WriteAllText("$Out\$f", ([IO.File]::ReadAllText("$PSScriptRoot\$f") -replace "`r`n", "`n")) }
# Khoá ký của WineHQ và Node.js: tải một lần, Dockerfile tự đối chiếu mã kiểm tra
if (-not (Test-Path "$Out\winehq.key")) { Invoke-WebRequest 'https://dl.winehq.org/wine-builds/winehq.key' -OutFile "$Out\winehq.key" }
if (-not (Test-Path "$Out\node.tar.xz")) { Invoke-WebRequest 'https://nodejs.org/dist/v22.24.0/node-v22.24.0-linux-x64.tar.xz' -OutFile "$Out\node.tar.xz" }
Remove-Item "$Out\build" -Recurse -Force
"MT5 $((Get-Item "$Out\mt5\terminal64.exe").VersionInfo.FileVersion), $([math]::Round((Get-ChildItem $Out -Recurse -File | Measure-Object Length -Sum).Sum/1MB)) MB, tai $Out"
