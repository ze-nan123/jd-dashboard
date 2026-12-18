param(
  [string]$Source = ''
)
$log = Join-Path $PSScriptRoot 'install.log'
"=== START $(Get-Date -Format o) ===" | Out-File -FilePath $log -Encoding utf8
$tmpDir = $env:TEMP
if (-not $tmpDir) { $tmpDir = [System.IO.Path]::GetTempPath() }
$resultFile = Join-Path $tmpDir 'jzt-install-result.txt'

function Write-Log {
  param([string]$Message)
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $Message
  try { Add-Content -LiteralPath $log -Value $line -Encoding UTF8 } catch { }
  Write-Host $line
}

function Write-Result {
  param([string]$Status, [string]$Version, [string]$Message)
  try {
    $text = 'STATUS=' + $Status + "`r`n" + 'VERSION=' + $Version + "`r`n" + 'LOG=' + $log + "`r`n" + 'MESSAGE=' + $Message + "`r`n"
    $enc = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($resultFile, $text, $enc)
  } catch { }
}

function Stop-Port {
  $pids = @()
  $netstat = Get-Command netstat -ErrorAction SilentlyContinue
  if ($netstat) {
    $lines = & netstat -ano 2>$null | Select-String ':8787\s'
    foreach ($l in $lines) {
      $parts = ($l.ToString().Trim() -split '\s+')
      $t = $parts[$parts.Length - 1]
      if ($t -match '^\d+$' -and [int]$t -gt 0 -and $pids -notcontains [int]$t) { $pids += [int]$t }
    }
  }
  $taskkill = Get-Command taskkill -ErrorAction SilentlyContinue
  foreach ($id in $pids) {
    if ($taskkill) { & taskkill /PID $id /F 2>&1 | Out-Null } else { try { Stop-Process -Id $id -Force -ErrorAction Stop } catch { } }
    Write-Log ('已结束占用 8787 的进程 PID=' + $id)
  }
  if ($pids.Count -eq 0) { Write-Log '8787 端口当前无监听进程' }
  Start-Sleep -Milliseconds 600
}

function Backup-Database {
  param([string]$Dest)
  $db = Join-Path $Dest 'data\jzt.db'
  if (-not (Test-Path -LiteralPath $db)) { Write-Log '目标目录暂无数据库，跳过备份'; return }
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $bak = Join-Path $Dest ('data\backup\' + $stamp)
  New-Item -ItemType Directory -Path $bak -Force | Out-Null
  Copy-Item -LiteralPath $db -Destination (Join-Path $bak 'jzt.db') -Force
  $extras = @('jzt.db-wal', 'jzt.db-shm')
  foreach ($x in $extras) {
    $p = Join-Path $Dest ('data\' + $x)
    if (Test-Path -LiteralPath $p) { Copy-Item -LiteralPath $p -Destination (Join-Path $bak $x) -Force }
  }
  Write-Log ('数据库已备份到 data\backup\' + $stamp)
}

function Remove-OldInstall {
  param([string]$Dest)
  $dirs = @('server', 'public', 'config', 'jzt-pipeline', 'runtime')
  foreach ($d in $dirs) {
    $p = Join-Path $Dest $d
    if (Test-Path -LiteralPath $p) {
      try { Remove-Item -LiteralPath $p -Recurse -Force; Write-Log ('已删除旧目录：' + $d) }
      catch { Write-Log ('旧目录删除失败：' + $d) }
    }
  }
  $patterns = @('*.vbs', '*.bat')
  foreach ($pat in $patterns) {
    $files = Get-ChildItem -LiteralPath $Dest -File -Filter $pat -ErrorAction SilentlyContinue
    foreach ($f in $files) {
      try { Remove-Item -LiteralPath $f.FullName -Force; Write-Log ('已删除旧脚本：' + $f.Name) }
      catch { Write-Log ('旧脚本删除失败：' + $f.Name) }
    }
  }
  Write-Log '旧版本清理完成（data 与日志保留）'
}

function Prune-Applied {
  param([string]$Dest)
  $applied = Join-Path $Dest 'applied'
  if (-not (Test-Path -LiteralPath $applied)) { return }
  $zips = Get-ChildItem -LiteralPath $applied -File -Filter '*.zip' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending
  if ($zips.Count -le 5) { return }
  foreach ($f in $zips) {
    if ($zips.IndexOf($f) -ge 5) {
      try { Remove-Item -LiteralPath $f.FullName -Force; Write-Log ('已清理旧更新包：' + $f.Name) } catch { }
    }
  }
}

function Copy-Payload {
  param([string]$From, [string]$To)
  New-Item -ItemType Directory -Path $To -Force | Out-Null
  $hasDb = Test-Path -LiteralPath (Join-Path $To 'data\jzt.db')
  $robocopy = Get-Command robocopy -ErrorAction SilentlyContinue
  if ($robocopy -and $IsWin) {
    $extra = @('/XF', 'install.log', 'update.log', '*.vbs', '*.bat', '/XD', 'logs', 'applied')
    if ($hasDb) { $extra += @('/XD', 'data') }
    & robocopy $From $To /E /IS /NFL /NDL /NJH /NJS /NP $extra 2>&1 | Out-Null
    $code = $LASTEXITCODE
    Write-Log ('robocopy 退出码 ' + $code)
    if ($code -ge 8) { throw ('文件复制失败，robocopy 退出码 ' + $code) }
    return
  }
  $skip = @('install.log', 'update.log', 'logs', 'applied')
  if ($hasDb) { $skip += 'data' }
  Merge-Tree -From $From -To $To -IsRoot $true -Skip $skip
  Write-Log '已用逐层合并方式完成复制（未找到 robocopy）'
}

function Merge-Tree {
  param([string]$From, [string]$To, [bool]$IsRoot, [string[]]$Skip)
  New-Item -ItemType Directory -Path $To -Force | Out-Null
  $items = Get-ChildItem -LiteralPath $From -Force
  foreach ($item in $items) {
    if ($IsRoot -and ($Skip -contains $item.Name)) { continue }
    if ($item.Name -like '*.log') { continue }
    if ($item.PSIsContainer) {
      Merge-Tree -From $item.FullName -To (Join-Path $To $item.Name) -IsRoot $false -Skip $Skip
    } else {
      $ext = $item.Extension.ToLower()
      if ($ext -eq '.vbs' -or $ext -eq '.bat') { continue }
      Copy-Item -LiteralPath $item.FullName -Destination (Join-Path $To $item.Name) -Force
    }
  }
}

function New-Shortcut {
  param([string]$Dest)
  if (-not $IsWin) { Write-Log '（非 Windows：跳过快捷方式）'; return }
  $desktop = [Environment]::GetFolderPath('Desktop')
  if (-not $desktop) { $desktop = Join-Path $env:USERPROFILE 'Desktop' }
  $lnk = Join-Path $desktop '京东自动化看板.lnk'
  $w = New-Object -ComObject WScript.Shell
  $sc = $w.CreateShortcut($lnk)
  $sc.TargetPath = Join-Path $Dest '启动.exe'
  $sc.WorkingDirectory = $Dest
  $icon = Join-Path $Dest 'public\favicon.ico'
  if (Test-Path -LiteralPath $icon) { $sc.IconLocation = $icon + ',0' }
  $sc.Description = '京东自动化看板'
  $sc.Save()
  Write-Log ('已创建桌面快捷方式：' + $lnk)

  $dirs = @($desktop)
  $common = [Environment]::GetFolderPath('CommonDesktopDirectory')
  if ($common) { $dirs += $common }
  foreach ($d in $dirs) {
    if (-not (Test-Path -LiteralPath $d)) { continue }
    $links = Get-ChildItem -LiteralPath $d -Filter '*.lnk' -File -ErrorAction SilentlyContinue
    foreach ($f in $links) {
      if ($f.FullName -eq $lnk) { continue }
      if ($f.Name -match '看板|jzt') {
        try { Remove-Item -LiteralPath $f.FullName -Force; Write-Log ('已清理旧快捷方式：' + $f.Name) } catch { }
      }
    }
  }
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
  param([string]$BaseUrl)
  try {
    Add-Type -AssemblyName System.Net.Http | Out-Null
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.UseProxy = $false
    $client = New-Object System.Net.Http.HttpClient($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(2)
    try {
      $text = $client.GetStringAsync($BaseUrl + '/api/version').Result
      $obj = $text | ConvertFrom-Json
      if ($obj -and $obj.version) { return (Normalize-Version $obj.version) }
    } finally { $client.Dispose() }
  } catch { }
  return ''
}

function Get-PortOwners {
  param([int]$Port)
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
        try {
          $p = Get-Process -Id $procId -ErrorAction Stop
          $name = $p.ProcessName
          try { $exe = $p.Path } catch { }
        } catch { }
        try { $exe = [System.IO.File]::ResolveLinkTarget(('/proc/' + $procId + '/exe'), $false).FullName } catch { }
        $list += [pscustomobject]@{ Pid = $procId; Name = $name; Path = $exe }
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
    try {
      $ci = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $procId) -ErrorAction Stop
      if ($ci) { $name = $ci.Name; $exe = $ci.ExecutablePath }
    } catch { }
    if (-not $name) {
      $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
      if ($p) { $name = $p.ProcessName; try { $exe = $p.Path } catch { } }
    }
    $list += [pscustomobject]@{ Pid = $procId; Name = $name; Path = $exe }
  }
  return $list
}

function Stop-PortOwners {
  param([int]$Port, $Owners)
  $taskkill = Get-Command taskkill -ErrorAction SilentlyContinue
  foreach ($o in $Owners) {
    if ($taskkill) { & taskkill /PID $o.Pid /F 2>&1 | Out-Null }
    else { try { Stop-Process -Id $o.Pid -Force -ErrorAction Stop } catch { } }
    Write-Log ('已结束占用 ' + $Port + ' 的进程 ' + $o.Name + ' (PID ' + $o.Pid + ') 路径：' + $o.Path)
  }
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 400
    if ((Get-PortOwners -Port $Port).Count -eq 0) { return $true }
  }
  return ((Get-PortOwners -Port $Port).Count -eq 0)
}

function Invoke-InstallSelfCheck {
  param([string]$Dir, [int]$Port = 8787, [int]$TimeoutSec = 45)
  $baseUrl = 'http://127.0.0.1:' + $Port
  $owners = Get-PortOwners -Port $Port
  if ($owners.Count -gt 0) {
    if (-not (Stop-PortOwners -Port $Port -Owners $owners)) {
      $detail = ($owners | ForEach-Object { $_.Name + ' (PID ' + $_.Pid + ') 路径：' + $_.Path }) -join '；'
      throw ('自检前无法结束端口 ' + $Port + ' 的进程：' + $detail)
    }
  }
  $node = Join-Path $Dir 'runtime\node.exe'
  if (-not (Test-Path -LiteralPath $node)) {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { $node = $cmd.Source } else { throw ('自检失败：缺少 Node 运行时 ' + (Join-Path $Dir 'runtime\node.exe')) }
  }
  $logs = Join-Path $Dir 'logs'
  New-Item -ItemType Directory -Path $logs -Force | Out-Null
  $serverLog = Join-Path $logs 'server.log'
  $serverJs = Join-Path $Dir 'server\server.js'
  if ($IsWin) {
    $args2 = '/c cd /d "' + $Dir + '" && "' + $node + '" "' + $serverJs + '" >> "' + $serverLog + '" 2>&1'
    Start-Process -FilePath $env:ComSpec -ArgumentList $args2 -WindowStyle Hidden | Out-Null
  } else {
    Start-Process -FilePath $node -ArgumentList ('"' + $serverJs + '"') -WorkingDirectory $Dir -RedirectStandardOutput $serverLog -RedirectStandardError (Join-Path $logs 'server.err.log') | Out-Null
  }
  $runVer = ''
  for ($i = 0; $i -lt $TimeoutSec; $i++) {
    Start-Sleep -Seconds 1
    $runVer = Get-ApiVersion -BaseUrl $baseUrl
    if ($runVer) { break }
  }
  if (-not $runVer) {
    throw ('自检失败：启动后 ' + $TimeoutSec + ' 秒内无法读取 ' + $baseUrl + '/api/version')
  }
  $localVer = Get-LocalVersion $Dir
  if ((Compare-Version $runVer $localVer) -ne 0) {
    $now = Get-PortOwners -Port $Port
    $detail = ($now | ForEach-Object { $_.Name + ' (PID ' + $_.Pid + ') 路径：' + $_.Path }) -join '；'
    throw ('自检失败：端口上运行的是 v' + $runVer + '，本机安装的是 v' + $localVer + '，版本不一致。监听进程：' + $detail)
  }
  Write-Log ('自检通过：端口 v' + $runVer + ' = 本机 v' + $localVer + '，服务已启动')
  return $localVer
}


$IsWin = ($env:OS -eq 'Windows_NT')

try {
  Write-Result -Status RUNNING -Version '' -Message ''
  Write-Log '==== 安装开始 ===='
  if (-not $Source) { $Source = $PSScriptRoot }
  $Source = (Resolve-Path -LiteralPath $Source).Path
  Write-Log ('安装包目录：' + $Source)

  $localApp = $env:LOCALAPPDATA
  if (-not $localApp) { $localApp = Join-Path $env:USERPROFILE 'AppData\Local' }
  $Dest = Join-Path $localApp 'JztDashboard'
  Write-Log ('安装目录：' + $Dest)
  New-Item -ItemType Directory -Path $Dest -Force | Out-Null

  $required = @('VERSION.txt', 'server\server.js', 'runtime\node.exe', 'data\jzt.db')
  $missing = @()
  foreach ($r in $required) {
    if (-not (Test-Path -LiteralPath (Join-Path $Source $r))) { $missing += $r }
  }
  if ($missing.Count -gt 0) {
    throw ('安装包不完整，缺少：' + ($missing -join '、') + '。请重新解压完整整包后再运行 安装.exe。')
  }

  $isUpgrade = Test-Path -LiteralPath (Join-Path $Dest 'server\server.js')
  if ($isUpgrade) {
    Write-Log '检测到已安装，先停服务并备份数据库'
    Stop-Port
    Backup-Database -Dest $Dest
    Remove-OldInstall -Dest $Dest
  } else {
    Write-Log '未检测到已安装版本，按全新安装处理'
  }

  Copy-Payload -From $Source -To $Dest
  Prune-Applied -Dest $Dest

  $missing2 = @()
  foreach ($r in $required) {
    if (-not (Test-Path -LiteralPath (Join-Path $Dest $r))) { $missing2 += $r }
  }
  if ($missing2.Count -gt 0) {
    throw ('安装后校验失败，缺少：' + ($missing2 -join '、') + '。安装目录：' + $Dest)
  }

  $verLine = Select-String -LiteralPath (Join-Path $Dest 'VERSION.txt') -Pattern 'v?\d+\.\d+\.\d+' | Select-Object -First 1
  $ver = ''
  if ($verLine) { $ver = $verLine.Matches.Value }
  Write-Log '关键文件校验通过：VERSION.txt / server\server.js / runtime\node.exe / data\jzt.db'
  Write-Log ('当前版本：' + $ver)

  Write-Log '==== 安装后自检：启动服务并核对 /api/version ===='
  $checked = Invoke-InstallSelfCheck -Dir $Dest
  if ((Compare-Version $checked $ver) -ne 0) {
    throw ('自检失败：VERSION.txt 为 v' + $ver + '，服务返回 v' + $checked)
  }
  $ver = $checked

  New-Shortcut -Dest $Dest

  Write-Result -Status OK -Version ('v' + $ver) -Message ('已生效：v' + $ver + '。无需解压重装，以后下载更新包后点桌面图标即可自动升级。')
  Write-Log '==== 安装结束 ===='
  exit 0
} catch {
  $msg = $_.Exception.Message
  $pos = ''
  if ($_.InvocationInfo) { $pos = $_.InvocationInfo.PositionMessage }
  Write-Log ('FATAL: ' + $msg)
  if ($pos) { Write-Log $pos }
  $detail = $msg
  if ($pos) { $detail = $msg + ' @ ' + ($pos -replace "`r?`n", ' | ') }
  Write-Result -Status FAILED -Version '' -Message $detail
  exit 1
}
