param(
  [string]$Root = '',
  [int]$TimeoutSec = 45,
  [int]$Port = 8787
)
$log = Join-Path $PSScriptRoot 'update.log'
"=== START $(Get-Date -Format o) ===" | Out-File -FilePath $log -Encoding utf8
$tmpDir = $env:TEMP
if (-not $tmpDir) { $tmpDir = [System.IO.Path]::GetTempPath() }
$resultFile = Join-Path $tmpDir 'jzt-launch-result.txt'

function Write-Log {
  param([string]$Message)
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $Message
  try { Add-Content -LiteralPath $log -Value $line -Encoding UTF8 } catch { }
  Write-Host $line
}

function Write-Result {
  param([string]$Status, [string]$Message)
  try {
    $text = 'STATUS=' + $Status + "`r`n" + 'LOG=' + $log + "`r`n" + 'MESSAGE=' + $Message + "`r`n"
    $enc = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($resultFile, $text, $enc)
  } catch { }
}

function Normalize-Version {
  param([string]$Value)
  if (-not $Value) { return '' }
  return ($Value.Trim() -replace '^[vV]', '')
}

function Compare-Version {
  param([string]$A, [string]$B)
  $na = Normalize-Version $A
  $nb = Normalize-Version $B
  try { return ([version]$na).CompareTo([version]$nb) } catch { if ($na -eq $nb) { return 0 } else { return 1 } }
}

function Get-LocalVersion {
  param([string]$Dir)
  $file = Join-Path $Dir 'VERSION.txt'
  if (-not (Test-Path -LiteralPath $file)) { return '' }
  $m = Select-String -LiteralPath $file -Pattern '(\d+\.\d+\.\d+)' | Select-Object -First 1
  if ($m) { return $m.Matches[0].Groups[1].Value }
  return ''
}

function Get-ApiVersion {
  try {
    Add-Type -AssemblyName System.Net.Http | Out-Null
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.UseProxy = $false
    $client = New-Object System.Net.Http.HttpClient($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(2)
    try {
      $text = $client.GetStringAsync($baseUrl + '/api/version').Result
      $obj = $text | ConvertFrom-Json
      if ($obj -and $obj.version) { return (Normalize-Version $obj.version) }
    } finally { $client.Dispose() }
  } catch { }
  return ''
}

function Test-Http {
  try {
    Add-Type -AssemblyName System.Net.Http | Out-Null
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.UseProxy = $false
    $client = New-Object System.Net.Http.HttpClient($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(2)
    try {
      $resp = $client.GetAsync($baseUrl + '/api/health').Result
      return ([int]$resp.StatusCode -eq 200)
    } finally { $client.Dispose() }
  } catch { return $false }
}

function Test-Tcp {
  try {
    $c = New-Object System.Net.Sockets.TcpClient
    $iar = $c.BeginConnect('127.0.0.1', $Port, $null, $null)
    $done = $iar.AsyncWaitHandle.WaitOne(800)
    if (-not $done) { $c.Close(); return $false }
    $c.EndConnect($iar)
    $ok = $c.Connected
    $c.Close()
    return $ok
  } catch { return $false }
}

function Get-PortOwners {
  $list = @()
  $seen = @()
  $netstat = Get-Command netstat -ErrorAction SilentlyContinue
  if (-not $netstat) {
    $ss = Get-Command ss -ErrorAction SilentlyContinue
    if ($ss) {
      $lines = & ss -ltnp ('sport = :' + $Port) 2>$null
      foreach ($l in $lines) {
        $m = [regex]::Match($l.ToString(), 'pid=(\d+)')
        if (-not $m.Success) { continue }
        $procId = [int]$m.Groups[1].Value
        if ($procId -le 0 -or $seen -contains $procId) { continue }
        $seen += $procId
        $name = ''
        $exe = ''
        $cmd = ''
        try {
          $p = Get-Process -Id $procId -ErrorAction Stop
          $name = $p.ProcessName
          try { $exe = $p.Path } catch { }
        } catch { }
        try { $exe = [System.IO.File]::ResolveLinkTarget(('/proc/' + $procId + '/exe'), $false).FullName } catch { }
        try { $cmd = ([System.IO.File]::ReadAllText(('/proc/' + $procId + '/cmdline')) -replace "`0", ' ').Trim() } catch { }
        $list += [pscustomobject]@{ Pid = $procId; Name = $name; Path = $exe; CommandLine = $cmd }
      }
    }
    return $list
  }
  $lines = & netstat -ano 2>$null | Select-String (':' + $Port + '\s')
  foreach ($l in $lines) {
    $txt = $l.ToString().Trim()
    if ($txt -notmatch 'LISTENING') { continue }
    $parts = $txt -split '\s+'
    $t = $parts[$parts.Length - 1]
    if ($t -notmatch '^\d+$') { continue }
    $procId = [int]$t
    if ($procId -le 0 -or $seen -contains $procId) { continue }
    $seen += $procId
    $name = ''
    $exe = ''
    $cmd = ''
    try {
      $ci = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $procId) -ErrorAction Stop
      if ($ci) {
        $name = $ci.Name
        $exe = $ci.ExecutablePath
        $cmd = $ci.CommandLine
      }
    } catch { }
    if (-not $name) {
      $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
      if ($p) {
        $name = $p.ProcessName
        try { $exe = $p.Path } catch { }
      }
    }
    $list += [pscustomobject]@{ Pid = $procId; Name = $name; Path = $exe; CommandLine = $cmd }
  }
  return $list
}

function Format-Owners {
  param($Owners)
  if (-not $Owners -or $Owners.Count -eq 0) { return '未找到监听进程' }
  $items = @()
  foreach ($o in $Owners) {
    $n = $o.Name
    if (-not $n) { $n = '未知进程' }
    $p = $o.Path
    if (-not $p) { $p = '路径未知' }
    $items += ($n + ' (PID ' + $o.Pid + ') 路径：' + $p)
  }
  return ($items -join '；')
}

function Test-OwnedByRoot {
  param($Owner, [string]$Dir)
  $rootNorm = $Dir.TrimEnd('\').TrimEnd('/')
  if ($Owner.Path) {
    if ($Owner.Path.StartsWith($rootNorm + '\', [System.StringComparison]::OrdinalIgnoreCase)) { return $true }
    if ($Owner.Path.StartsWith($rootNorm + '/', [System.StringComparison]::OrdinalIgnoreCase)) { return $true }
  }
  if ($Owner.CommandLine) {
    if ($Owner.CommandLine.IndexOf($rootNorm + '\server\server.js', [System.StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
    if ($Owner.CommandLine.IndexOf($rootNorm + '/server/server.js', [System.StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
  }
  return $false
}

function Stop-Owners {
  param($Owners)
  $taskkill = Get-Command taskkill -ErrorAction SilentlyContinue
  foreach ($o in $Owners) {
    if ($taskkill) { & taskkill /PID $o.Pid /F 2>&1 | Out-Null }
    else { try { Stop-Process -Id $o.Pid -Force -ErrorAction Stop } catch { } }
    Write-Log ('已结束占用端口 ' + $Port + ' 的进程 ' + $o.Name + ' (PID ' + $o.Pid + ') 路径：' + $o.Path)
  }
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 400
    $left = Get-PortOwners
    if ($left.Count -eq 0 -and -not (Test-Tcp)) { return $true }
  }
  return ((Get-PortOwners).Count -eq 0 -and -not (Test-Tcp))
}

function Open-Browser {
  if (-not $IsWin) { Write-Log ('（非 Windows：跳过打开浏览器 ' + $homeUrl + '）'); return }
  try { Start-Process $homeUrl | Out-Null } catch { Write-Log ('打开浏览器失败：' + $_.Exception.Message) }
}

function Start-UpdaterCheck {
  if (-not $IsWin) { return }
  $updater = Join-Path $Root 'updater.ps1'
  if (-not (Test-Path -LiteralPath $updater)) { return }
  try {
    $arg = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $updater + '" -Quiet'
    Start-Process -FilePath 'powershell.exe' -ArgumentList $arg -WindowStyle Hidden | Out-Null
    Write-Log '已触发后台更新检查（updater.ps1）'
  } catch {
    Write-Log ('触发后台更新检查失败：' + $_.Exception.Message)
  }
}

function Show-UpdaterAttention {
  if (-not $IsWin) { return }
  $logBase = $Root
  if ($env:LOCALAPPDATA) { $logBase = Join-Path $env:LOCALAPPDATA 'JztDashboard' }
  $statusFile = Join-Path (Join-Path $logBase 'logs') 'updater-status.json'
  if (-not (Test-Path -LiteralPath $statusFile)) { return }
  try {
    $st = Get-Content -LiteralPath $statusFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $st.needsAttention) { return }
    Add-Type -AssemblyName System.Windows.Forms | Out-Null
    $msg = '上次自动更新失败：' + [string]$st.message + "`r`n`r`n" +
      '日志：' + [string]$st.logPath + "`r`n`r`n" +
      '可双击安装目录下的「更新器.exe」重试，或查看桌面「修复或配置更新.txt」。'
    [System.Windows.Forms.MessageBox]::Show($msg, '京东自动化看板 · 更新提示', 'OK', 'Warning') | Out-Null
    Write-Log ('已提示上次自动更新失败：' + [string]$st.message)
  } catch {
    Write-Log ('读取更新器状态失败：' + $_.Exception.Message)
  }
}

function Backup-Database {
  $db = Join-Path $Root 'data\jzt.db'
  if (-not (Test-Path -LiteralPath $db)) { return }
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $bak = Join-Path $Root ('data\backup\' + $stamp)
  New-Item -ItemType Directory -Path $bak -Force | Out-Null
  Copy-Item -LiteralPath $db -Destination (Join-Path $bak 'jzt.db') -Force
  $extras = @('jzt.db-wal', 'jzt.db-shm')
  foreach ($x in $extras) {
    $p = Join-Path $Root ('data\' + $x)
    if (Test-Path -LiteralPath $p) { Copy-Item -LiteralPath $p -Destination (Join-Path $bak $x) -Force }
  }
  Write-Log ('应用更新前已备份数据库：data\backup\' + $stamp)
}

function Find-UpdateZip {
  $dirs = @()
  $home2 = $env:USERPROFILE
  if (-not $home2) { $home2 = $env:HOME }
  if ($home2) {
    $dirs += (Join-Path $home2 'Downloads')
    $dirs += (Join-Path $home2 '下载')
  }
  try {
    $d = [Environment]::GetFolderPath('Desktop')
    if ($d) { $dirs += $d }
  } catch { }
  if ($home2) {
    $dirs += (Join-Path $home2 'Desktop')
    $dirs += (Join-Path $home2 '桌面')
  }
  $files = @()
  foreach ($d in ($dirs | Select-Object -Unique)) {
    if (-not $d) { continue }
    if (-not (Test-Path -LiteralPath $d)) { continue }
    $found = Get-ChildItem -LiteralPath $d -File -Filter 'jzt-update-v*.zip' -ErrorAction SilentlyContinue
    foreach ($f in $found) { $files += $f }
  }
  if ($files.Count -eq 0) { return $null }
  $sorted = $files | Sort-Object LastWriteTime -Descending
  return $sorted[0]
}

function Get-ZipVersion {
  param([string]$ZipPath)
  try {
    Add-Type -AssemblyName System.IO.Compression.FileSystem | Out-Null
    $zip = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
    try {
      $e = $zip.GetEntry('version.json')
      if ($e) {
        $sr = New-Object System.IO.StreamReader($e.Open())
        try {
          $obj = $sr.ReadToEnd() | ConvertFrom-Json
          if ($obj -and $obj.version) { return (Normalize-Version $obj.version) }
        } finally { $sr.Dispose() }
      }
      $e2 = $zip.GetEntry('VERSION.txt')
      if ($e2) {
        $sr2 = New-Object System.IO.StreamReader($e2.Open())
        try {
          $m = [regex]::Match($sr2.ReadToEnd(), '(\d+\.\d+\.\d+)')
          if ($m.Success) { return $m.Groups[1].Value }
        } finally { $sr2.Dispose() }
      }
    } finally { $zip.Dispose() }
  } catch { }
  return ''
}

function Move-ZipToApplied {
  param([string]$ZipPath, [string]$Prefix)
  $applied = Join-Path $Root 'applied'
  New-Item -ItemType Directory -Path $applied -Force | Out-Null
  $name = [System.IO.Path]::GetFileName($ZipPath)
  if ($Prefix) { $name = $Prefix + '-' + $name }
  $dest = Join-Path $applied $name
  if (Test-Path -LiteralPath $dest) {
    $dest = Join-Path $applied ((Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + $name)
  }
  Move-Item -LiteralPath $ZipPath -Destination $dest -Force
  return $dest
}

function Resolve-PackageRoot {
  param([string]$Dir)
  if (Test-Path -LiteralPath (Join-Path $Dir 'server')) { return $Dir }
  $subs = Get-ChildItem -LiteralPath $Dir -Directory
  if ($subs.Count -eq 1) {
    if (Test-Path -LiteralPath (Join-Path $subs[0].FullName 'server')) { return $subs[0].FullName }
  }
  foreach ($s in $subs) {
    if (Test-Path -LiteralPath (Join-Path $s.FullName 'server')) { return $s.FullName }
  }
  throw '更新包结构异常：未找到 server 目录'
}

function Copy-Update {
  param([string]$From, [string]$To)
  $robocopy = Get-Command robocopy -ErrorAction SilentlyContinue
  if ($robocopy -and $IsWin) {
    & robocopy $From $To /E /IS /NFL /NDL /NJH /NJS /NP /XD data logs applied /XF '*.log' '*.db' '*.db-wal' '*.db-shm' 'dashboard.json' 'cpolar.authtoken.txt' 2>&1 | Out-Null
    if ($LASTEXITCODE -ge 8) { throw ('覆盖失败，robocopy 退出码 ' + $LASTEXITCODE) }
    return
  }
  Merge-Tree -From $From -To $To -IsRoot $true
}

function Merge-Tree {
  param([string]$From, [string]$To, [bool]$IsRoot)
  New-Item -ItemType Directory -Path $To -Force | Out-Null
  $items = Get-ChildItem -LiteralPath $From -Force
  foreach ($item in $items) {
    if ($IsRoot -and ($item.Name -eq 'data' -or $item.Name -eq 'logs' -or $item.Name -eq 'applied')) { continue }
    if ($item.Name -like '*.log' -or $item.Name -like '*.db' -or $item.Name -like '*.db-wal' -or $item.Name -like '*.db-shm') { continue }
    if ($item.Name -eq 'dashboard.json' -or $item.Name -eq 'cpolar.authtoken.txt') { continue }
    if ($item.PSIsContainer) {
      Merge-Tree -From $item.FullName -To (Join-Path $To $item.Name) -IsRoot $false
    } else {
      Copy-Item -LiteralPath $item.FullName -Destination (Join-Path $To $item.Name) -Force
    }
  }
}

function Apply-Update {
  try {
    $zip = Find-UpdateZip
    if (-not $zip) { Write-Log '未发现待应用的更新包'; return $null }
    Write-Log ('发现更新包：' + $zip.FullName)
    $localVer = Get-LocalVersion $Root
    $zipVer = Get-ZipVersion $zip.FullName
    if (-not $zipVer) {
      Write-Log '更新包缺少可识别的版本号，跳过应用'
      Move-ZipToApplied -ZipPath $zip.FullName -Prefix 'skipped' | Out-Null
      return $null
    }
    Write-Log ('更新包版本：v' + $zipVer + '，本机版本：v' + $localVer)
    if ((Compare-Version $zipVer $localVer) -le 0) {
      Write-Log '更新包版本不高于本机，跳过应用（包已移入 applied）'
      Move-ZipToApplied -ZipPath $zip.FullName -Prefix 'skipped' | Out-Null
      return $null
    }
    $owners = Get-PortOwners
    if ($owners.Count -gt 0) {
      Write-Log ('应用更新前结束端口占用：' + (Format-Owners $owners))
      if (-not (Stop-Owners $owners)) {
        throw ('无法结束占用端口 ' + $Port + ' 的进程，更新未应用。进程：' + (Format-Owners (Get-PortOwners)))
      }
    }
    if (Test-Tcp) {
      throw ('端口 ' + $Port + ' 仍被占用，无法安全覆盖文件。进程：' + (Format-Owners (Get-PortOwners)))
    }
    Backup-Database
    $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ('jzt-apply-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    New-Item -ItemType Directory -Path $tmp -Force | Out-Null
    Expand-Archive -LiteralPath $zip.FullName -DestinationPath $tmp -Force
    $src = Resolve-PackageRoot -Dir $tmp
    Copy-Update -From $src -To $Root
    $destZip = Move-ZipToApplied -ZipPath $zip.FullName -Prefix ''
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    Write-Log ('更新包已应用，原包移动到 applied\' + (Split-Path -Leaf $destZip))
    return $zip.Name
  } catch {
    Write-Log ('更新包应用失败：' + $_.Exception.Message)
    Write-Result -Status WARN -Message ('更新包未应用：' + $_.Exception.Message)
    return 'ERR'
  }
}

function Prune-Applied {
  $applied = Join-Path $Root 'applied'
  if (-not (Test-Path -LiteralPath $applied)) { return }
  $zips = Get-ChildItem -LiteralPath $applied -File -Filter '*.zip' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending
  if ($zips.Count -le 5) { return }
  for ($i = 5; $i -lt $zips.Count; $i++) {
    try { Remove-Item -LiteralPath $zips[$i].FullName -Force; Write-Log ('已清理旧更新包：' + $zips[$i].Name) } catch { }
  }
}

function Get-ServerTail {
  param([int]$Count = 20)
  if (-not (Test-Path -LiteralPath $serverLog)) { return @('（server.log 不存在）') }
  try { return @(Get-Content -LiteralPath $serverLog -Tail $Count -Encoding UTF8) } catch { return @('（server.log 读取失败）') }
}

$IsWin = ($env:OS -eq 'Windows_NT')

try {
  Write-Result -Status RUNNING -Message ''
  Write-Log '==== 启动检查 ===='
  if (-not $Root) { $Root = $PSScriptRoot }
  $Root = (Resolve-Path -LiteralPath $Root).Path
  $serverLog = Join-Path $Root 'logs\server.log'
  $baseUrl = 'http://127.0.0.1:' + $Port
  $homeUrl = $baseUrl + '/#/home'
  Write-Log ('程序目录：' + $Root)
  Write-Log ('版本检查地址：' + $baseUrl + '/api/version')
  Write-Log ('浏览器打开地址：' + $homeUrl)
  Write-Log ('日志文件：' + $log)
  Write-Log ('服务日志：' + $serverLog)

  Show-UpdaterAttention

  $localVer = Get-LocalVersion $Root
  Write-Log ('本机安装版本：v' + $localVer)

  $applied = Apply-Update
  Prune-Applied
  $localVer = Get-LocalVersion $Root
  if ($applied) { Write-Log ('更新已应用，当前本机版本：v' + $localVer) }

  # 端口已有服务：只有「属于本目录 + 版本一致」才直接打开，否则结束并重启
  $owners = Get-PortOwners
  if ($owners.Count -gt 0) {
    $runVer = Get-ApiVersion
    $allOwned = $true
    foreach ($o in $owners) {
      if (-not (Test-OwnedByRoot -Owner $o -Dir $Root)) { $allOwned = $false }
    }
    if ($allOwned -and $runVer -and ((Compare-Version $runVer $localVer) -eq 0)) {
      Write-Log ('端口 ' + $Port + ' 由本目录服务占用，版本 v' + $runVer + ' 一致，直接打开浏览器')
      Open-Browser
      Write-Result -Status RUNNING -Message ('已在运行 v' + $localVer + '，已打开浏览器')
      Start-UpdaterCheck
      exit 0
    }
    Write-Log ('端口 ' + $Port + ' 上的服务不可复用（本目录=' + $allOwned + '，端口版本=v' + $runVer + '，本机=v' + $localVer + '）：' + (Format-Owners $owners))
    if (-not (Stop-Owners $owners)) {
      throw ('无法结束占用端口 ' + $Port + ' 的进程，请手动结束后重试。进程：' + (Format-Owners (Get-PortOwners)))
    }
    Write-Log ('端口 ' + $Port + ' 已释放')
  }

  $node = $null
  $runtime = Join-Path $Root 'runtime\node.exe'
  if (Test-Path -LiteralPath $runtime) {
    $node = $runtime
  } else {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) {
      $node = $cmd.Source
      Write-Log ('未找到 runtime\node.exe，改用系统 node：' + $node)
    }
  }
  if (-not $node) {
    throw ('缺少 Node 运行时：' + $runtime + ' 不存在，系统 PATH 里也没有 node。请重新安装完整整包。')
  }

  New-Item -ItemType Directory -Path (Join-Path $Root 'logs') -Force | Out-Null
  $proc = $null
  $serverJs = Join-Path $Root 'server\server.js'
  if ($IsWin) {
    $cmdArgs = '/c cd /d "' + $Root + '" && "' + $node + '" "' + $serverJs + '" >> "' + $serverLog + '" 2>&1'
    $proc = Start-Process -FilePath $env:ComSpec -ArgumentList $cmdArgs -WindowStyle Hidden -PassThru
  } else {
    $proc = Start-Process -FilePath $node -ArgumentList ('"' + $serverJs + '"') -WorkingDirectory $Root -RedirectStandardOutput $serverLog -RedirectStandardError (Join-Path $Root 'logs\server.err.log') -PassThru
  }
  Write-Log ('已启动服务进程 PID=' + $proc.Id + '，最多等待 ' + $TimeoutSec + ' 秒（每秒重试）')

  $runVer = ''
  $earlyExit = $false
  for ($i = 0; $i -lt $TimeoutSec; $i++) {
    Start-Sleep -Seconds 1
    $runVer = Get-ApiVersion
    if ($runVer) { break }
    if ($proc.HasExited) { $earlyExit = $true; break }
  }

  if ($earlyExit) {
    $code = $proc.ExitCode
    Write-Log ('服务进程提前退出，退出码 ' + $code + '，server.log 最后 20 行：')
    foreach ($line in (Get-ServerTail 20)) { Write-Log ('  ' + $line) }
    throw ('服务进程启动后立即退出（退出码 ' + $code + '），端口 ' + $Port + ' 监听进程：' + (Format-Owners (Get-PortOwners)))
  }

  if (-not $runVer) {
    Write-Log ('等待超时，server.log 最后 20 行：')
    foreach ($line in (Get-ServerTail 20)) { Write-Log ('  ' + $line) }
    throw ('服务启动后 ' + $TimeoutSec + ' 秒内无法读取 ' + $baseUrl + '/api/version。端口 ' + $Port + ' 监听进程：' + (Format-Owners (Get-PortOwners)))
  }

  if ((Compare-Version $runVer $localVer) -ne 0) {
    $ownersNow = Get-PortOwners
    $detail = Format-Owners $ownersNow
    Stop-Owners $ownersNow | Out-Null
    throw ('端口上运行的是 v' + $runVer + '，本机安装的是 v' + $localVer + '，已尝试重启仍不一致。监听进程：' + $detail)
  }

  Write-Log ('版本一致：端口 v' + $runVer + '，本机 v' + $localVer)
  Open-Browser
  Write-Result -Status OK -Message ('v' + $localVer + ' 已生效（无需解压重装；以后下载更新包后点图标即可）')
  Start-UpdaterCheck
  exit 0
} catch {
  $msg = $_.Exception.Message
  $pos = ''
  if ($_.InvocationInfo) { $pos = $_.InvocationInfo.PositionMessage }
  Write-Log ('FATAL: ' + $msg)
  if ($pos) { Write-Log $pos }
  if ($serverLog -and (Test-Path -LiteralPath $serverLog)) {
    Write-Log 'server.log 最后 20 行：'
    foreach ($line in (Get-ServerTail 20)) { Write-Log ('  ' + $line) }
  }
  $detail = $msg
  if ($pos) { $detail = $msg + ' @ ' + ($pos -replace "`r?`n", ' | ') }
  if ($serverLog) { $detail = $detail + ' | 服务日志：' + $serverLog }
  Write-Result -Status FAILED -Message $detail
  exit 1
}
