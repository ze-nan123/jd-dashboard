param(
  [string]$InstallDir = '',
  [switch]$NoTask,
  [switch]$Quiet
)

# 第一条可执行语句：ASCII 日志，避免 PS 5.1 中文编码问题导致无输出
try { Add-Content -LiteralPath ([System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), 'jzt-updater-install-bootstrap.log')) -Value ('install-updater start ' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')) -Encoding ASCII } catch { }

$ErrorActionPreference = 'Stop'
$script:TaskName = 'JztUpdater'
$script:LogPath = ''

function Write-Log {
  param([string]$Message)
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $Message
  if ($script:LogPath) {
    try { Add-Content -LiteralPath $script:LogPath -Value $line -Encoding UTF8 } catch { }
  }
  if (-not $Quiet) { Write-Host $line }
}

function Get-DesktopDir {
  $d = ''
  try { $d = [Environment]::GetFolderPath('Desktop') } catch { $d = '' }
  if ($d) { return $d }
  if ($env:USERPROFILE) {
    $p = Join-Path $env:USERPROFILE 'Desktop'
    if (Test-Path -LiteralPath $p) { return $p }
  }
  if ($env:HOME) {
    $p = Join-Path $env:HOME 'Desktop'
    if (Test-Path -LiteralPath $p) { return $p }
  }
  return ''
}

function Test-InstallRoot {
  param([string]$Dir)
  if (-not $Dir) { return $false }
  if (-not (Test-Path -LiteralPath $Dir)) { return $false }
  if (Test-Path -LiteralPath (Join-Path $Dir '启动.exe')) { return $true }
  if (Test-Path -LiteralPath (Join-Path (Join-Path $Dir 'server') 'server.js')) { return $true }
  return $false
}

function Resolve-InstallRoot {
  param([string]$Preferred)
  if ($Preferred -and (Test-InstallRoot $Preferred)) { return (Resolve-Path -LiteralPath $Preferred).Path }
  if ($InstallDir -and (Test-InstallRoot $InstallDir)) { return (Resolve-Path -LiteralPath $InstallDir).Path }
  if (Test-InstallRoot $PSScriptRoot) { return (Resolve-Path -LiteralPath $PSScriptRoot).Path }
  if ($env:LOCALAPPDATA) {
    $p = Join-Path $env:LOCALAPPDATA 'JztDashboard'
    if (Test-InstallRoot $p) { return (Resolve-Path -LiteralPath $p).Path }
  }
  try {
    $desktop = Get-DesktopDir
    if ($desktop -and (Test-Path -LiteralPath $desktop)) {
      foreach ($d in (Get-ChildItem -LiteralPath $desktop -Directory -ErrorAction SilentlyContinue)) {
        if (Test-InstallRoot $d.FullName) { return $d.FullName }
      }
    }
  } catch { }
  return ''
}

function Write-DesktopNote {
  param([string]$Root, [string]$ConfigPath, [string]$LogPath)
  try {
    $desktop = Get-DesktopDir
    if (-not $desktop) { return '' }
    $file = Join-Path $desktop '修复或配置更新.txt'
    $text = @(
      '京东自动化看板 · 更新器配置说明',
      '',
      '安装目录：' + $Root,
      '配置文件：' + $ConfigPath,
      '日志文件：' + $LogPath,
      '结果文件：' + (Join-Path (Split-Path $LogPath -Parent) 'updater-status.json'),
      '',
      '1. 当前配置',
      '   默认 GitHub 模式：owner=ze-nan123，repo=jd-dashboard。',
      '   公开仓库 token 留空即可；仓库改私有后把 token 填成 GitHub classic token。',
      '   若改用自建源：把 "mode" 改为 "feed"，并填写 feedUrl。',
      '',
      '2. 立即检查一次',
      '   powershell -NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $Root 'updater.ps1') + '" -Force',
      '   或双击安装目录下的「更新器.exe」。',
      '',
      '3. 查看结果',
      '   打开日志：' + $LogPath,
      '   应用内顶栏「检查更新」会读取 updater-status.json，不再自行下载。',
      '',
      '4. 停用或卸载计划任务',
      '   schtasks /Delete /TN ' + $script:TaskName + ' /F',
      '   或在 PowerShell 执行：Unregister-ScheduledTask -TaskName ' + $script:TaskName + ' -Confirm:$false',
      '',
      '5. 临时停用（不删任务）',
      '   把配置文件里的 "enabled" 改为 false，更新器会静默跳过。',
      '',
      '计划任务：' + $script:TaskName + '（登录时 + 每 30 分钟，当前用户权限）'
    ) -join "`r`n"
    $enc = New-Object System.Text.UTF8Encoding($true)
    [System.IO.File]::WriteAllText($file, $text, $enc)
    return $file
  } catch {
    return ''
  }
}

function Register-UpdaterTask {
  param([string]$Root)
  if ($NoTask -or $env:OS -ne 'Windows_NT') {
    Write-Log '非 Windows 或 -NoTask：跳过计划任务注册'
    return 'skipped'
  }
  $ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  if (-not (Test-Path -LiteralPath $ps)) { $ps = 'powershell.exe' }
  $scriptPath = Join-Path $Root 'updater.ps1'
  $arg = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $scriptPath + '" -Quiet'

  try {
    if (Get-Command Register-ScheduledTask -ErrorAction SilentlyContinue) {
      $action = New-ScheduledTaskAction -Execute $ps -Argument $arg
      $tLogon = New-ScheduledTaskTrigger -AtLogOn
      $tRepeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 30) -RepetitionDuration (New-TimeSpan -Days 3650)
      $principal = New-ScheduledTaskPrincipal -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
      $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew
      Register-ScheduledTask -TaskName $script:TaskName -Action $action -Trigger @($tLogon, $tRepeat) -Settings $settings -Principal $principal -Force | Out-Null
      Write-Log ('计划任务已注册（当前用户）：' + $script:TaskName)
      return 'registered'
    }
  } catch {
    Write-Log ('Register-ScheduledTask 失败：' + $_.Exception.Message + '，改用 schtasks')
  }

  try {
    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $start = (Get-Date).AddMinutes(1).ToString('yyyy-MM-ddTHH:mm:ss')
    $xmlPs = [System.Security.SecurityElement]::Escape($ps)
    $xmlArg = [System.Security.SecurityElement]::Escape($arg)
    $xml = @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>京东自动化看板常驻更新器（登录时 + 每30分钟）</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
    </LogonTrigger>
    <CalendarTrigger>
      <StartBoundary>$start</StartBoundary>
      <Enabled>true</Enabled>
      <Repetition>
        <Interval>PT30M</Interval>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
      <ScheduleByDay>
        <DaysInterval>1</DaysInterval>
      </ScheduleByDay>
    </CalendarTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>$sid</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT1H</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>$xmlPs</Command>
      <Arguments>$xmlArg</Arguments>
    </Exec>
  </Actions>
</Task>
"@
    $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ('jzt-updater-task-' + [guid]::NewGuid().ToString('N') + '.xml')
    [System.IO.File]::WriteAllText($tmp, $xml, [System.Text.Encoding]::Unicode)
    & schtasks.exe /Create /TN $script:TaskName /XML $tmp /F | Out-Null
    if ($LASTEXITCODE -ne 0) { throw ('schtasks 退出码 ' + $LASTEXITCODE) }
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
    Write-Log ('计划任务已注册（schtasks 当前用户）：' + $script:TaskName)
    return 'registered'
  } catch {
    Write-Log ('计划任务注册失败：' + $_.Exception.Message)
    return 'failed'
  }
}

# ---------- 主流程 ----------

$root = Resolve-InstallRoot -Preferred $InstallDir
if (-not $root) {
  $checked = @()
  if ($InstallDir) { $checked += $InstallDir }
  $checked += $PSScriptRoot
  if ($env:LOCALAPPDATA) { $checked += (Join-Path $env:LOCALAPPDATA 'JztDashboard') }
  $checked += (Get-DesktopDir)
  $msg = '未找到看板安装目录，请先安装看板。' + "`r`n`r`n" + '已检查：' + "`r`n  - " + ($checked -join "`r`n  - ")
  if ($env:OS -eq 'Windows_NT') {
    try {
      Add-Type -AssemblyName System.Windows.Forms | Out-Null
      [System.Windows.Forms.MessageBox]::Show($msg, '安装更新器', 'OK', 'Error') | Out-Null
    } catch { Write-Host $msg }
  } else {
    Write-Host $msg
  }
  exit 1
}

$logBase = $root
if ($env:LOCALAPPDATA) { $logBase = Join-Path $env:LOCALAPPDATA 'JztDashboard' }
$logDir = Join-Path $logBase 'logs'
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
$script:LogPath = Join-Path $logDir 'install-updater.log'
Write-Log ('安装目录：' + $root)

# 把 updater.ps1 / 更新器.exe 放进安装目录，保证计划任务有脚本可跑
foreach ($name in @('updater.ps1', '更新器.exe')) {
  $src = Join-Path $PSScriptRoot $name
  $dst = Join-Path $root $name
  if ((Test-Path -LiteralPath $src) -and ($src -ne $dst)) {
    Copy-Item -LiteralPath $src -Destination $dst -Force
    Write-Log ('已复制 ' + $name + ' 到安装目录')
  }
}
if (-not (Test-Path -LiteralPath (Join-Path $root 'updater.ps1'))) {
  Write-Log '安装目录缺少 updater.ps1，无法继续'
  exit 1
}

$configDir = $root
if ($env:LOCALAPPDATA) { $configDir = Join-Path (Join-Path $env:LOCALAPPDATA 'JztDashboard') 'config' }
New-Item -ItemType Directory -Path $configDir -Force | Out-Null
$configPath = Join-Path $configDir 'update.json'

if (Test-Path -LiteralPath $configPath) {
  try {
    $cfg = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($cfg.PSObject.Properties['installDir']) {
      if (-not $cfg.installDir) { $cfg.installDir = $root }
    } else {
      $cfg | Add-Member -NotePropertyName installDir -NotePropertyValue $root
    }
    if (-not $cfg.PSObject.Properties['enabled']) { $cfg | Add-Member -NotePropertyName enabled -NotePropertyValue $true }
    if (-not $cfg.PSObject.Properties['intervalMinutes']) { $cfg | Add-Member -NotePropertyName intervalMinutes -NotePropertyValue 30 }
    $json = $cfg | ConvertTo-Json -Depth 6
    $enc = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($configPath, $json, $enc)
    Write-Log ('已更新配置：' + $configPath)
  } catch {
    Write-Log ('现有配置无法解析，保留原文件：' + $_.Exception.Message)
  }
} else {
  $tplCandidates = @(
    (Join-Path (Join-Path $PSScriptRoot 'config') 'update.json'),
    (Join-Path (Join-Path $PSScriptRoot 'config') 'update.github.json')
  )
  $tplPath = $null
  foreach ($candidate in $tplCandidates) {
    if (Test-Path -LiteralPath $candidate) { $tplPath = $candidate; break }
  }
  if ($tplPath) {
    try {
      $tpl = Get-Content -LiteralPath $tplPath -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($tpl.PSObject.Properties['installDir']) { $tpl.installDir = $root }
      else { $tpl | Add-Member -NotePropertyName installDir -NotePropertyValue $root }
      $json = $tpl | ConvertTo-Json -Depth 6
      $enc = New-Object System.Text.UTF8Encoding($false)
      [System.IO.File]::WriteAllText($configPath, $json, $enc)
      Write-Log ('已写入 GitHub 模式配置模板：' + $configPath)
      $tpl = $null
    } catch {
      Write-Log ('GitHub 配置模板无法解析，改用空白模板：' + $_.Exception.Message)
      $tpl = $null
    }
  }
  if (-not (Test-Path -LiteralPath $configPath)) {
    $tpl = [ordered]@{
      feedUrl = ''
      token = ''
      channel = 'stable'
      intervalMinutes = 30
      enabled = $true
      installDir = $root
    }
    $json = $tpl | ConvertTo-Json -Depth 6
    $enc = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($configPath, $json, $enc)
    Write-Log ('已写入配置模板：' + $configPath)
  }
}

$task = Register-UpdaterTask -Root $root
$note = Write-DesktopNote -Root $root -ConfigPath $configPath -LogPath (Join-Path $logDir 'update.log')
if ($note) { Write-Log ('已创建桌面说明：' + $note) }

$mode = 'feed'
$feed = ''
$owner = ''
$repo = ''
try {
  $installedCfg = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($installedCfg.mode) { $mode = ([string]$installedCfg.mode).Trim().ToLowerInvariant() }
  $feed = [string]$installedCfg.feedUrl
  $owner = [string]$installedCfg.owner
  $repo = [string]$installedCfg.repo
} catch { }
$sourceReady = $true
if ($mode -eq 'github') {
  if ($owner -and $repo) {
    Write-Log ('更新源：GitHub ' + $owner + '/' + $repo)
  } else {
    $sourceReady = $false
    Write-Log '提示：GitHub 模式缺少 owner/repo，更新器会跳过；请编辑配置文件补全。'
  }
} elseif (-not $feed) {
  $sourceReady = $false
  Write-Log '提示：feed 模式 feedUrl 为空，更新器会跳过；请编辑配置文件填写 feedUrl。'
}

Write-Log ('完成：task=' + $task + '，config=' + $configPath)
if (-not $Quiet) {
  Write-Host ''
  Write-Host '更新器安装完成'
  Write-Host ('  安装目录：' + $root)
  Write-Host ('  配置文件：' + $configPath)
  Write-Host ('  日志文件：' + (Join-Path $logDir 'update.log'))
  if ($task -eq 'skipped') { Write-Host '  计划任务：本次跳过（-NoTask 或非 Windows）' }
  elseif ($task -eq 'failed') { Write-Host '  计划任务：注册失败，请用管理员 PowerShell 重新运行本脚本' }
  else { Write-Host ('  计划任务：' + $script:TaskName + '（登录时 + 每 30 分钟）') }
  if ($mode -eq 'github' -and $owner -and $repo) { Write-Host ('  更新源：GitHub ' + $owner + '/' + $repo) }
  elseif (-not $sourceReady) {
    if ($mode -eq 'github') { Write-Host '  下一步：编辑配置文件补全 owner 与 repo' }
    else { Write-Host '  下一步：编辑配置文件填写 feedUrl' }
  }
}
exit 0
