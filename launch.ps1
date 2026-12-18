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

function Test-Http {
  try {
    Add-Type -AssemblyName System.Net.Http | Out-Null
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.UseProxy = $false
    $client = New-Object System.Net.Http.HttpClient($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(2)
    try {
      $resp = $client.GetAsync($healthUrl).Result
      if ([int]$resp.StatusCode -eq 200) { return $true }
      return $false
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

function Open-Browser {
  if (-not $IsWin) { Write-Log ('（非 Windows：跳过打开浏览器 ' + $homeUrl + '）'); return }
  try { Start-Process $homeUrl | Out-Null } catch { Write-Log ('打开浏览器失败：' + $_.Exception.Message) }
}

function Get-PortOwner {
  $netstat = Get-Command netstat -ErrorAction SilentlyContinue
  if (-not $netstat) { return '未知（无 netstat）' }
  $lines = & netstat -ano 2>$null | Select-String (':' + $Port + '\s')
  foreach ($l in $lines) {
    $parts = ($l.ToString().Trim() -split '\s+')
    $t = $parts[$parts.Length - 1]
    if ($t -match '^\d+$' -and [int]$t -gt 0) {
      $p = Get-Process -Id ([int]$t) -ErrorAction SilentlyContinue
      if ($p) { return ($p.ProcessName + ' (PID ' + $t + ')') }
      return ('PID ' + $t)
    }
  }
  return '未找到监听进程'
}

function Stop-Port {
  $pids = @()
  $netstat = Get-Command netstat -ErrorAction SilentlyContinue
  if ($netstat) {
    $lines = & netstat -ano 2>$null | Select-String (':' + $Port + '\s')
    foreach ($l in $lines) {
      $parts = ($l.ToString().Trim() -split '\s+')
      $t = $parts[$parts.Length - 1]
      if ($t -match '^\d+$' -and [int]$t -gt 0 -and $pids -notcontains [int]$t) { $pids += [int]$t }
    }
  }
  $taskkill = Get-Command taskkill -ErrorAction SilentlyContinue
  foreach ($id in $pids) {
    if ($taskkill) { & taskkill /PID $id /F 2>&1 | Out-Null } else { try { Stop-Process -Id $id -Force -ErrorAction Stop } catch { } }
    Write-Log ('已结束占用 ' + $Port + ' 的进程 PID=' + $id)
  }
  Start-Sleep -Milliseconds 600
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
    $patterns = @('jzt-update-v*.zip', 'update*.zip')
    foreach ($pat in $patterns) {
      $found = Get-ChildItem -LiteralPath $d -File -Filter $pat -ErrorAction SilentlyContinue
      foreach ($f in $found) { $files += $f }
    }
  }
  if ($files.Count -eq 0) { return $null }
  $sorted = $files | Sort-Object LastWriteTime -Descending
  return $sorted[0]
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
    & robocopy $From $To /E /IS /NFL /NDL /NJH /NJS /NP /XD data logs applied /XF '*.log' 2>&1 | Out-Null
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
    if ($item.Name -like '*.log') { continue }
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
    $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ('jzt-apply-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    New-Item -ItemType Directory -Path $tmp -Force | Out-Null
    Expand-Archive -LiteralPath $zip.FullName -DestinationPath $tmp -Force
    $src = Resolve-PackageRoot -Dir $tmp
    Backup-Database
    if (Test-Http) { Write-Log '服务运行中，先停止以便覆盖文件'; Stop-Port }
    Copy-Update -From $src -To $Root
    $applied = Join-Path $Root 'applied'
    New-Item -ItemType Directory -Path $applied -Force | Out-Null
    $destZip = Join-Path $applied $zip.Name
    if (Test-Path -LiteralPath $destZip) {
      $destZip = Join-Path $applied ((Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + $zip.Name)
    }
    Move-Item -LiteralPath $zip.FullName -Destination $destZip -Force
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
$baseUrl = 'http://127.0.0.1:' + $Port
$healthUrl = $baseUrl + '/api/health'
$homeUrl = $baseUrl + '/#/home'

try {
  Write-Result -Status RUNNING -Message ''
  Write-Log '==== 启动检查 ===='
  if (-not $Root) { $Root = $PSScriptRoot }
  $Root = (Resolve-Path -LiteralPath $Root).Path
  $serverLog = Join-Path $Root 'logs\server.log'
  Write-Log ('程序目录：' + $Root)
  Write-Log ('健康检查地址：' + $healthUrl + '（固定 IPv4，127.0.0.1）')
  Write-Log ('浏览器打开地址：' + $homeUrl + '（每次从首页进入，忽略上次 hash）')
  Write-Log ('日志文件：' + $log)
  Write-Log ('服务日志：' + $serverLog)

  $applied = Apply-Update
  Prune-Applied

  if (-not $applied) {
    if (Test-Http) {
      Write-Log 'HTTP 健康检查通过，服务已在运行，直接打开浏览器'
      Open-Browser
      Write-Result -Status RUNNING -Message 'already-running'
      exit 0
    }
    if (Test-Tcp) {
      Write-Log ('WARN: 端口 ' + $Port + ' 有进程监听但 /api/health 不通（可能 IPv6/代理/其它程序），按已在运行处理')
      Write-Log ('监听进程：' + (Get-PortOwner))
      Open-Browser
      Write-Result -Status WARN -Message 'port-open-health-failed'
      exit 0
    }
  } else {
    Write-Log '更新已应用，继续启动服务'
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
  if ($IsWin) {
    $cmdArgs = '/c cd /d "' + $Root + '" && "' + $node + '" server\server.js >> "' + $serverLog + '" 2>&1'
    $proc = Start-Process -FilePath $env:ComSpec -ArgumentList $cmdArgs -WindowStyle Hidden -PassThru
  } else {
    $proc = Start-Process -FilePath $node -ArgumentList 'server/server.js' -WorkingDirectory $Root -RedirectStandardOutput $serverLog -RedirectStandardError (Join-Path $Root 'logs\server.err.log') -PassThru
  }
  Write-Log ('已启动服务进程 PID=' + $proc.Id + '，最多等待 ' + $TimeoutSec + ' 秒（每秒重试）')

  $ok = $false
  $earlyExit = $false
  for ($i = 0; $i -lt $TimeoutSec; $i++) {
    Start-Sleep -Seconds 1
    if (Test-Http) { $ok = $true; break }
    if ($proc.HasExited) { $earlyExit = $true; break }
  }

  if ($earlyExit) {
    $code = $proc.ExitCode
    Write-Log ('服务进程提前退出，退出码 ' + $code + '，server.log 最后 20 行：')
    foreach ($line in (Get-ServerTail 20)) { Write-Log ('  ' + $line) }
    throw ('服务进程启动后立即退出（退出码 ' + $code + '），端口 ' + $Port + ' 监听进程：' + (Get-PortOwner))
  }

  if (-not $ok) {
    Write-Log ('等待超时，server.log 最后 20 行：')
    foreach ($line in (Get-ServerTail 20)) { Write-Log ('  ' + $line) }
    throw ('服务启动后 ' + $TimeoutSec + ' 秒内无法访问 ' + $healthUrl + '。端口 ' + $Port + ' 监听进程：' + (Get-PortOwner))
  }

  Write-Log 'HTTP 健康检查通过'
  Open-Browser
  Write-Result -Status OK -Message 'ok'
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
