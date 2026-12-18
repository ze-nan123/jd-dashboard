#requires -Version 5.1
param(
  [string]$Root = '',
  [string]$Payload = '',
  [int]$Port = 8787,
  [switch]$NoKill,
  [switch]$NoStart,
  [switch]$NoOpen,
  [switch]$Quiet
)

$ErrorActionPreference = 'Continue'
$script:Diag = New-Object System.Collections.ArrayList
$script:IsWin = ($env:OS -eq 'Windows_NT')

function Add-Diag([string]$Line) { [void]$script:Diag.Add($Line) }

function Get-LocalVersion([string]$Dir) {
  $f = Join-Path $Dir 'VERSION.txt'
  if (-not (Test-Path -LiteralPath $f)) { return '' }
  try {
    $m = [regex]::Match((Get-Content -LiteralPath $f -Raw -Encoding UTF8), '版本号[:：]\s*v?([0-9]+(\.[0-9]+)+)')
    if ($m.Success) { return $m.Groups[1].Value }
  } catch { }
  return ''
}

function Compare-Ver([string]$A, [string]$B) {
  $pa = (($A -replace '^[vV]', '').Trim()).Split('.')
  $pb = (($B -replace '^[vV]', '').Trim()).Split('.')
  $n = [Math]::Max($pa.Length, $pb.Length)
  for ($i = 0; $i -lt $n; $i++) {
    $x = 0; $y = 0
    if ($i -lt $pa.Length) { [void][int]::TryParse(($pa[$i] -replace '[^0-9].*$', ''), [ref]$x) }
    if ($i -lt $pb.Length) { [void][int]::TryParse(($pb[$i] -replace '[^0-9].*$', ''), [ref]$y) }
    if ($x -gt $y) { return 1 }
    if ($x -lt $y) { return -1 }
  }
  return 0
}

function Get-ApiVersion {
  try {
    $r = Invoke-RestMethod -Uri ('http://127.0.0.1:' + $Port + '/api/version') -TimeoutSec 3
    return [string]$r.version
  } catch { return '' }
}

function Test-Port {
  try {
    $c = New-Object System.Net.Sockets.TcpClient
    $c.Connect('127.0.0.1', $Port)
    $c.Close()
    return $true
  } catch { return $false }
}

function Get-PortOwners {
  $ids = @()
  try {
    if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
      $ids = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
    } else {
      $lines = & netstat -ano 2>$null | Select-String (':' + $Port + '\s')
      foreach ($line in $lines) {
        $p = ($line.ToString().Trim() -split '\s+')
        if ($p.Length -ge 5) {
          $id = 0
          if ([int]::TryParse($p[$p.Length - 1], [ref]$id) -and $id -gt 0) { $ids += $id }
        }
      }
    }
  } catch { }
  $out = @()
  foreach ($id in ($ids | Select-Object -Unique)) {
    $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
    if (-not $proc) { continue }
    $path = ''
    try { $path = [string]$proc.Path } catch { }
    $cmd = ''
    try {
      $c = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $id) -ErrorAction SilentlyContinue
      if ($c) { $cmd = [string]$c.CommandLine }
    } catch { }
    $out += [pscustomobject]@{ Pid = $id; Name = $proc.ProcessName; Path = $path; CommandLine = $cmd }
  }
  return $out
}

function Test-InstallRoot([string]$Dir) {
  if (-not $Dir) { return $false }
  if (Test-Path -LiteralPath (Join-Path $Dir '启动.exe')) { return $true }
  if (Test-Path -LiteralPath (Join-Path (Join-Path $Dir 'server') 'server.js')) { return $true }
  return $false
}

function Get-InstallDirs {
  $list = New-Object System.Collections.ArrayList
  $add = {
    param($p)
    if (-not $p) { return }
    try {
      if (Test-Path -LiteralPath $p) {
        $full = (Resolve-Path -LiteralPath $p).Path
        if (Test-InstallRoot $full) { [void]$list.Add($full) }
      }
    } catch { }
  }
  if ($env:LOCALAPPDATA) { & $add (Join-Path $env:LOCALAPPDATA 'JztDashboard') }
  if ($Root) { & $add $Root }
  $cfgPath = ''
  if ($env:LOCALAPPDATA) { $cfgPath = Join-Path (Join-Path (Join-Path $env:LOCALAPPDATA 'JztDashboard') 'config') 'update.json' }
  if ($cfgPath -and (Test-Path -LiteralPath $cfgPath)) {
    try { & $add ([string](Get-Content -LiteralPath $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json).installDir) } catch { }
  }
  & $add $PSScriptRoot
  if ($PSScriptRoot) { & $add (Split-Path -Parent $PSScriptRoot) }
  $desktops = @()
  try { $d = [Environment]::GetFolderPath('Desktop'); if ($d) { $desktops += $d } } catch { }
  if ($env:USERPROFILE) { $desktops += (Join-Path $env:USERPROFILE 'Desktop'); $desktops += (Join-Path $env:USERPROFILE '桌面') }
  if ($env:HOME) { $desktops += (Join-Path $env:HOME 'Desktop') }
  foreach ($d in ($desktops | Select-Object -Unique)) {
    if (-not $d -or -not (Test-Path -LiteralPath $d)) { continue }
    & $add $d
    foreach ($sub in (Get-ChildItem -LiteralPath $d -Directory -ErrorAction SilentlyContinue)) { & $add $sub.FullName }
  }
  $seen = @{}
  $out = @()
  foreach ($p in $list) {
    $k = $p.ToLowerInvariant()
    if (-not $seen.ContainsKey($k)) { $seen[$k] = $true; $out += $p }
  }
  return $out
}

function Get-OwnerRoot($Owner) {
  $p = [string]$Owner.Path
  $c = [string]$Owner.CommandLine
  $m = [regex]::Match($c + ' ' + $p, '(?i)([A-Za-z]:\\[^"'']+?)\\server\\server\.js')
  if ($m.Success) { return $m.Groups[1].Value }
  if ($p -match '(?i)^(.+?)\\server\\server\.js$') { return $matches[1] }
  if ($p -match '(?i)^(.+?)\\runtime\\node\.exe$') { return $matches[1] }
  return ''
}

function Stop-PortOwners($Owners) {
  if ($NoKill) { Add-Diag '（-NoKill）跳过结束进程'; return $true }
  foreach ($o in $Owners) {
    $isNode = ([string]$o.Name -match '^(node|nodejs)$')
    $known = $false
    foreach ($d in (Get-InstallDirs)) {
      if ($o.Path -and $o.Path.ToLowerInvariant().StartsWith($d.ToLowerInvariant())) { $known = $true }
    }
    if (-not $isNode -and -not $known) {
      Add-Diag ('拒绝结束非 Node 进程：PID ' + $o.Pid + ' ' + $o.Name + ' ' + $o.Path)
      continue
    }
    try {
      Start-Process -FilePath 'taskkill.exe' -ArgumentList ('/PID ' + $o.Pid + ' /F') -WindowStyle Hidden -Wait | Out-Null
    } catch {
      try { Stop-Process -Id $o.Pid -Force -ErrorAction Stop } catch { }
    }
    Add-Diag ('已结束 PID ' + $o.Pid + '（' + $o.Name + '）路径：' + $o.Path)
  }
  for ($i = 0; $i -lt 25; $i++) {
    Start-Sleep -Milliseconds 400
    if ((Get-PortOwners).Count -eq 0) { return $true }
  }
  return ((Get-PortOwners).Count -eq 0)
}

function Copy-UpdateTree([string]$Source, [string]$Target, [bool]$IsRoot) {
  if (-not (Test-Path -LiteralPath $Target)) { New-Item -ItemType Directory -Path $Target -Force | Out-Null }
  foreach ($item in (Get-ChildItem -LiteralPath $Source -Force)) {
    $name = $item.Name
    if ($IsRoot -and ($name -eq 'data' -or $name -eq 'logs' -or $name -eq 'applied')) { continue }
    if ($name -match '\.(db|db-wal|db-shm|log)$') { continue }
    if ($name -eq 'dashboard.json' -or $name -eq 'cpolar.authtoken.txt' -or $name -eq 'update.json' -or $name -eq 'updater-status.json') { continue }
    if ($item.PSIsContainer) { Copy-UpdateTree -Source $item.FullName -Target (Join-Path $Target $name) -IsRoot $false }
    else { Copy-Item -LiteralPath $item.FullName -Destination (Join-Path $Target $name) -Force }
  }
}

function Write-Config([string]$Path, [string]$RootDir) {
  $cfg = $null
  if (Test-Path -LiteralPath $Path) {
    try { $cfg = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $cfg = $null }
  }
  if (-not $cfg) { $cfg = [pscustomobject]@{} }
  $token = [string]$cfg.token
  if ($token.Trim().StartsWith('<')) { $token = '' }
  $obj = [ordered]@{
    mode = 'github'
    owner = 'ze-nan123'
    repo = 'jd-dashboard'
    token = $token
    channel = 'stable'
    intervalMinutes = 30
    enabled = $true
    installDir = $RootDir
  }
  New-Item -ItemType Directory -Path (Split-Path -Parent $Path) -Force | Out-Null
  $enc = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($Path, ($obj | ConvertTo-Json -Depth 6), $enc)
}

function Redact-Config([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return '（不存在）' }
  try {
    $c = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($c.PSObject.Properties['token'] -and $c.token) { $c.token = '***' }
    return ($c | ConvertTo-Json -Depth 6)
  } catch { return '（读取失败）' }
}

$diagPath = ''
try {
  $desktop = [Environment]::GetFolderPath('Desktop')
  if (-not $desktop -and $env:USERPROFILE) { $desktop = Join-Path $env:USERPROFILE 'Desktop' }
  if (-not $desktop) { $desktop = $PSScriptRoot }
  $diagPath = Join-Path $desktop '看板诊断.txt'
} catch { $diagPath = Join-Path $PSScriptRoot '看板诊断.txt' }

Add-Diag '京东自动化看板 · 一键修复诊断'
Add-Diag ('时间：' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'))
Add-Diag ('脚本目录：' + $PSScriptRoot)
Add-Diag ('系统：' + [Environment]::OSVersion.VersionString)

$owners = @(Get-PortOwners)
Add-Diag ('端口 ' + $Port + ' 监听进程数：' + $owners.Count)
foreach ($o in $owners) {
  Add-Diag ('  PID=' + $o.Pid + ' 名称=' + $o.Name + ' 路径=' + $o.Path)
  Add-Diag ('  命令行=' + $o.CommandLine)
}
$beforeVer = Get-ApiVersion
Add-Diag ('修复前 /api/version：' + $(if ($beforeVer) { $beforeVer } else { '（无响应）' }))

$dirs = @(Get-InstallDirs)
Add-Diag '发现的安装目录：'
foreach ($d in $dirs) {
  $v = Get-LocalVersion $d
  $hasExe = Test-Path -LiteralPath (Join-Path $d '启动.exe')
  $hasServer = Test-Path -LiteralPath (Join-Path (Join-Path $d 'server') 'server.js')
  Add-Diag ('  ' + $d + ' | VERSION=' + $(if ($v) { 'v' + $v } else { '?' }) + ' | 启动.exe=' + $hasExe + ' | server=' + $hasServer)
}

$target = ''
if ($Root -and (Test-InstallRoot $Root)) { $target = (Resolve-Path -LiteralPath $Root).Path }
if (-not $target) {
  foreach ($o in $owners) {
    $r = Get-OwnerRoot $o
    if ($r -and (Test-InstallRoot $r)) { $target = (Resolve-Path -LiteralPath $r).Path; break }
  }
}
if (-not $target) {
  $bestVer = ''
  foreach ($d in $dirs) {
    if (-not (Test-Path -LiteralPath (Join-Path (Join-Path $d 'server') 'server.js'))) { continue }
    $v = Get-LocalVersion $d
    if (-not $target -or (Compare-Ver $v $bestVer) -gt 0) { $target = $d; $bestVer = $v }
  }
}
if (-not $target -and $dirs.Count -gt 0) { $target = $dirs[0] }
Add-Diag ('目标安装目录：' + $(if ($target) { $target } else { '（未找到）' }))
if (-not $target) {
  Add-Diag '结果：失败，未找到含 server\server.js 或 启动.exe 的安装目录'
  Set-Content -LiteralPath $diagPath -Value ($script:Diag -join "`r`n") -Encoding UTF8
  Write-Host ('未找到看板安装目录，诊断已写入：' + $diagPath)
  exit 1
}

$cfgPath = ''
if ($env:LOCALAPPDATA) { $cfgPath = Join-Path (Join-Path (Join-Path $env:LOCALAPPDATA 'JztDashboard') 'config') 'update.json' }
else { $cfgPath = Join-Path (Join-Path $target 'config') 'update.json' }
Add-Diag ('update.json：' + $cfgPath)
Add-Diag (Redact-Config $cfgPath)

$logPath = ''
if ($env:LOCALAPPDATA) { $logPath = Join-Path (Join-Path (Join-Path $env:LOCALAPPDATA 'JztDashboard') 'logs') 'update.log' }
else { $logPath = Join-Path (Join-Path $target 'logs') 'update.log' }
Add-Diag ('update.log 末尾 30 行（' + $logPath + '）：')
if (Test-Path -LiteralPath $logPath) {
  foreach ($l in (Get-Content -LiteralPath $logPath -Tail 30 -Encoding UTF8)) { Add-Diag ('  ' + $l) }
} else { Add-Diag '  （不存在）' }

try {
  if ($owners.Count -gt 0) {
    if (-not (Stop-PortOwners $owners)) { throw '无法结束占用 8787 的进程' }
    Start-Sleep -Seconds 1
  }
  if (Test-Port) { throw ('端口 ' + $Port + ' 仍被占用') }

  $zip = $Payload
  if (-not $zip) {
    $payloadDir = Join-Path $PSScriptRoot 'payload'
    $z = @(Get-ChildItem -LiteralPath $payloadDir -File -Filter 'jzt-update-v*.zip' -ErrorAction SilentlyContinue | Sort-Object Name -Descending)
    if ($z.Count -gt 0) { $zip = $z[0].FullName }
  }
  if (-not $zip -or -not (Test-Path -LiteralPath $zip)) { throw '缺少修复用更新包 payload\jzt-update-v*.zip' }
  Add-Diag ('修复包：' + $zip)

  $dataDir = Join-Path $target 'data'
  if (Test-Path -LiteralPath (Join-Path $dataDir 'jzt.db')) {
    $bak = Join-Path (Join-Path $dataDir 'backup') (Get-Date -Format 'yyyyMMdd-HHmmss')
    New-Item -ItemType Directory -Path $bak -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $dataDir 'jzt.db') -Destination $bak -Force
    Add-Diag ('已备份数据库：' + $bak)
  }

  $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ('jzt-repair-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp -Force | Out-Null
  Expand-Archive -LiteralPath $zip -DestinationPath $tmp -Force
  $src = $tmp
  if (-not (Test-Path -LiteralPath (Join-Path $src 'server'))) {
    $subs = @(Get-ChildItem -LiteralPath $tmp -Directory)
    if ($subs.Count -eq 1) { $src = $subs[0].FullName }
  }
  if (-not (Test-Path -LiteralPath (Join-Path $src 'server'))) { throw '修复包结构异常：缺少 server 目录' }
  Copy-UpdateTree -Source $src -Target $target -IsRoot $true
  if (Test-Path -LiteralPath (Join-Path $src 'VERSION.txt')) {
    Copy-Item -LiteralPath (Join-Path $src 'VERSION.txt') -Destination (Join-Path $target 'VERSION.txt') -Force
  }
  foreach ($extra in @('updater.ps1', 'install-updater.ps1', '更新器.exe')) {
    $from = Join-Path $PSScriptRoot $extra
    if (Test-Path -LiteralPath $from) { Copy-Item -LiteralPath $from -Destination (Join-Path $target $extra) -Force }
  }
  Write-Config -Path $cfgPath -RootDir $target
  Add-Diag '已写入 GitHub 模式配置并修正 installDir'
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue

  $installer = Join-Path $PSScriptRoot 'install-updater.ps1'
  if ((Test-Path -LiteralPath $installer) -and -not $NoKill) {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $installer -InstallDir $target -Quiet
  }

  if (-not $NoStart) {
    $exe = Join-Path $target '启动.exe'
    if (-not (Test-Path -LiteralPath $exe)) { throw '启动.exe 不存在' }
    Start-Process -FilePath $exe -WorkingDirectory $target | Out-Null
    $runVer = ''
    for ($i = 0; $i -lt 45; $i++) {
      Start-Sleep -Seconds 2
      $runVer = Get-ApiVersion
      if ($runVer) { break }
    }
    if (-not $runVer) { throw '启动后 90 秒内 /api/version 无响应' }
    $localVer = Get-LocalVersion $target
    Add-Diag ('修复后 /api/version：' + $runVer)
    Add-Diag ('本机 VERSION.txt：' + $(if ($localVer) { 'v' + $localVer } else { '?' }))
    if ((Compare-Ver $runVer $localVer) -ne 0) { throw ('版本不一致：端口 ' + $runVer + '，本机 ' + $localVer) }
    if (-not $NoOpen) { Start-Process ('http://127.0.0.1:' + $Port + '/#/home') | Out-Null }
  } else {
    Add-Diag '（-NoStart）跳过启动与版本校验'
  }
  Add-Diag '结果：成功'
  Write-Host '修复完成。'
  Write-Host ('诊断文件：' + $diagPath)
  $code = 0
} catch {
  Add-Diag ('结果：失败 - ' + $_.Exception.Message)
  Write-Host ('修复失败：' + $_.Exception.Message)
  Write-Host ('诊断文件：' + $diagPath)
  $code = 1
} finally {
  try { Set-Content -LiteralPath $diagPath -Value ($script:Diag -join "`r`n") -Encoding UTF8 } catch { }
}
exit $code
